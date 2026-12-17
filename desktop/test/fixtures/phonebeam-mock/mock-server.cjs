'use strict';

/**
 * 夹具，不是真机；不得用于真机验收。
 *
 * PhoneBeam 本地 HTTP + WS mock 运行时（零依赖，仅 node:http / node:fs / node:path + mock-ws）。
 * 契约依据 docs/45：
 *  - §2.2 设备发现 / 启动会话（ready 行字段）
 *  - §2.3 / 附录 A WS 文本与二进制帧协议
 *  - §7.4 内嵌显示面（embed.js / <phone-beam> 状态与事件）
 *  - §10.3 / §10.5 桌面单测与 E2E 夹具行为
 *
 * 测试钩子（hooks，由 CLI 从环境变量注入，见 README）：
 *  - reject        启动即非零退出 + stderr（不在本模块监听）
 *  - readyDelayMs  ready 前延迟
 *  - embed404      /embed.js 返回 404
 *  - wsDrop        WS 建立后短时间内断开
 *  - fps           假帧率（默认 30）
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { attachServerSocket, createClient } = require('./mock-ws.cjs');

const VALID_INPUT_TYPES = new Set(['tap', 'swipe', 'scroll', 'key', 'text', 'keyframe']);

function codecFor(platform) {
  if (platform === 'ios') {
    return {
      codec: 'hvc1.1.6.L93.B0',
      mime: 'video/hevc',
      width: 1170,
      height: 2532,
      description: 'fixture-hvcc-description',
    };
  }
  return {
    codec: 'avc1.640020',
    mime: 'video/avc',
    width: 720,
    height: 1600,
    description: 'fixture-avcc-description',
  };
}

function placeholderPage({ platform, device, embed }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>phonebeam-mock 占位画面</title>
<style>
  html,body{margin:0;height:100%;background:#3a3f47;color:#e6e8eb;font-family:system-ui,sans-serif}
  .stage{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:12px}
  .ph{width:min(280px,70vw);aspect-ratio:9/19;background:#565c66;border-radius:18px;display:flex;align-items:center;justify-content:center;text-align:center;padding:16px;box-sizing:border-box}
  .tag{font-size:12px;opacity:.75}
</style>
</head>
<body>
<div class="stage">
  <div class="ph">夹具占位画面<br>${platform} · ${device}</div>
  <div class="tag">夹具，不是真机；不得用于真机验收${embed ? '（iframe 兜底页）' : ''}</div>
</div>
</body>
</html>`;
}

/**
 * 创建一个 mock 会话服务。
 * @param {object} options
 * @param {'android'|'ios'} options.platform
 * @param {string} [options.serial]
 * @param {string} [options.device] 设备名
 * @param {number} [options.port] 0 / 缺省 = 临时端口
 * @param {object} [options.hooks] 钩子：embed404/wsDrop/fps/readyDelayMs
 */
function createMockServer(options = {}) {
  const platform = options.platform === 'ios' ? 'ios' : 'android';
  const serial = options.serial || (platform === 'ios' ? 'MOCK-IOS-001' : 'MOCK-ANDROID-001');
  const device = options.device || (platform === 'ios' ? 'Mock iPhone' : 'Mock Android Device');
  const hooks = options.hooks || {};
  const stopRequest = typeof options.stopRequest === 'function' ? options.stopRequest : null;
  const fps = Number.isFinite(Number(hooks.fps)) && Number(hooks.fps) > 0 ? Number(hooks.fps) : 30;
  const codec = codecFor(platform);

  const state = {
    platform,
    serial,
    device,
    codec: codec.codec,
    mime: codec.mime,
    description: codec.description,
    width: codec.width,
    height: codec.height,
    rotation: 0,
    fps,
    frames: 0,
    decoded: 0,
    idle: false,
    state: 'device',
    error: null,
    inputs: [],
  };

  const clients = new Set();
  let frameTimer = null;
  let closed = false;

  const configMessage = () => ({
    type: 'config',
    platform,
    device,
    codec: codec.codec,
    mime: codec.mime,
    description: codec.description,
    width: codec.width,
    height: codec.height,
    rotation: 0,
  });

  function sendFakeFrame(ws) {
    // 附录 A 二进制帧：u8 0x01、u8 keyframe(0|1)、u64 BE pts_us、裸样本
    const pts = BigInt(Date.now() * 1000);
    const header = Buffer.alloc(10);
    header[0] = 0x01;
    header[1] = 0x01;
    header.writeBigUInt64BE(pts, 2);
    ws.sendBinary(Buffer.concat([header, Buffer.from('fixture-frame-sample')]));
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      // §7.5 / 附录 A：health 计数随请求递增
      state.frames += 1;
      state.decoded += 1;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        codec: state.codec,
        width: state.width,
        height: state.height,
        frames: state.frames,
        fps: state.fps,
        decoded: state.decoded,
        idle: state.idle,
        state: state.state,
        platform,
        device,
        config: configMessage(),
        error: state.error,
      }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/embed.js') {
      if (hooks.embed404) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('fixture: embed.js disabled by hook');
        return;
      }
      const js = fs.readFileSync(path.join(__dirname, 'embed-fixture.js'), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(js);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/__log') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        session: { platform, serial, device },
        inputs: state.inputs,
      }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/__log/reset') {
      state.inputs = [];
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end('{"ok":true}');
      return;
    }

    // 优雅停止通道：Windows 下 SIGTERM 不投递到 Node 监听者（硬终止），
    // 主进程 / 测试经此端点触发会话停止并由 CLI 打印 ended 行。
    // 先把响应写完再触发停止，避免进程退出时在途响应被重置（ECONNRESET）。
    if (req.method === 'POST' && url.pathname === '/__stop') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end('{"ok":true}');
      res.on('finish', () => {
        if (stopRequest) stopRequest('http-stop');
      });
      return;
    }

    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(placeholderPage({ platform, device, embed: url.searchParams.get('embed') === '1' }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found (fixture)');
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const crypto = require('node:crypto');
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const ws = attachServerSocket(socket, {
      onMessage(payload) {
        let msg;
        try {
          msg = JSON.parse(payload.toString('utf8'));
        } catch {
          return;
        }
        if (!msg || !VALID_INPUT_TYPES.has(msg.type)) return;
        // 记录 {type, ...payload, at}，供测试断言
        state.inputs.push({ type: msg.type, ...msg, at: Date.now() });
      },
      onClose() {
        clients.delete(ws);
      },
    });

    clients.add(ws);
    ws.sendText(configMessage());

    if (hooks.wsDrop) {
      setTimeout(() => {
        try {
          ws.close(1000, 'fixture: ws drop hook');
        } catch {
          /* ignore */
        }
      }, 250);
    }
  });

  function start() {
    return new Promise((resolve) => {
      server.listen(options.port || 0, '127.0.0.1', () => {
        const address = server.address();
        resolve({ port: address.port });
      });
    });
  }

  function stop() {
    if (closed) return;
    closed = true;
    if (frameTimer) clearInterval(frameTimer);
    for (const ws of clients) {
      try {
        ws.close(1000, 'fixture stopped');
      } catch {
        /* ignore */
      }
    }
    clients.clear();
    server.close();
  }

  const urls = () => {
    const address = server.address();
    const port = address && address.port;
    return {
      port,
      url: `http://127.0.0.1:${port}/`,
      embed: `http://127.0.0.1:${port}/?embed=1`,
      ws: `ws://127.0.0.1:${port}/ws`,
      health: `http://127.0.0.1:${port}/health`,
      log: `http://127.0.0.1:${port}/__log`,
    };
  };

  return {
    server,
    state,
    hooks,
    start,
    stop,
    urls,
    getInputLog() {
      return state.inputs.slice();
    },
    resetInputLog() {
      state.inputs = [];
    },
  };
}

module.exports = { createMockServer, createClient };
