/**
 * DEV-DC00 P0 实测脚本（可复现）。
 * 运行：cd F:\code\project\OPS\desktop; node ..\docs\42-evidence\DEV-DC00\measure.cjs
 *
 * 仅做本地离线/USB 可测项：设备发现、/health、内嵌页/组件契约、多 WS 客户端、
 * Origin 行为、输入闭环、本机监听审计、会话断连；最后尝试一次 iOS 启动并记录
 * 真实结果（不保留运行中的会话）。
 * 脱敏：设备 id / serial / UDID 写入证据时截断，不写完整值；不写任何密钥。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const DESKTOP = path.resolve(__dirname, '..', '..', '..', 'desktop');
const pb = require(path.join(DESKTOP, 'node_modules', 'phonebeam'));
const WebSocket = require(path.join(DESKTOP, 'node_modules', 'ws'));

const EVID = path.join(__dirname);

function maskId(s) {
  if (s == null) return s;
  const str = String(s);
  if (str.length <= 8) return `${str.slice(0, 4)}…${str.slice(-2)}`;
  return `${str.slice(0, 4)}…${str.slice(-4)}`;
}

/** 从任意响应体里二次脱敏：8 位十六进制 serial、25 位 UDID 形态。 */
function sanitize(text) {
  return String(text)
    .replace(/\b[0-9a-f]{8}\b/gi, (m) => maskId(m))
    .replace(/\b[0-9A-F]{8}-[0-9A-F]{16}\b/g, (m) => maskId(m));
}

function write(name, content) {
  fs.writeFileSync(path.join(EVID, name), sanitize(content), 'utf8');
  console.log(`[measure] wrote ${name}`);
}

async function httpGet(url) {
  const res = await fetch(url);
  const text = await res.text();
  return { status: res.status, body: text };
}

function wsConnect(wsUrl, { origin, timeoutMs = 8000, label = 'client' } = {}) {
  return new Promise((resolve) => {
    const opts = origin ? { headers: { Origin: origin } } : {};
    const ws = new WebSocket(wsUrl, opts);
    const out = { label, origin: origin || null, open: false, closed: false, closeCode: null, closeReason: null, messages: [], binaryFrames: 0, error: null };
    const timer = setTimeout(() => { try { ws.terminate(); } catch {}; resolve(out); }, timeoutMs);
    ws.on('open', () => { out.open = true; });
    ws.on('message', (data, isBinary) => {
      if (isBinary) { out.binaryFrames += 1; return; }
      out.messages.push(String(data).slice(0, 400));
    });
    ws.on('close', (code, reason) => { out.closed = true; out.closeCode = code; out.closeReason = String(reason || '').slice(0, 200); clearTimeout(timer); resolve(out); });
    ws.on('error', (err) => { out.error = String(err && err.message || err); clearTimeout(timer); resolve(out); });
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function sessionHealth(session) {
  const h = await httpGet(session.health);
  let parsed = null;
  try { parsed = JSON.parse(h.body); } catch {}
  return { httpStatus: h.status, body: h.body, parsed };
}

async function main() {
  const exe = pb.resolveExe();
  write('01-exe-resolve.txt', `resolveExe() => ${exe}\n`);
  console.log('[measure] exe =', exe);

  // 1) 设备发现（脱敏）
  const list = await pb.listPhoneDevices();
  const masked = {
    devices: (list.devices || []).map((d) => ({
      platform: d.platform,
      name: d.name,
      state: d.state,
      connection: d.connection,
      id: maskId(d.id),
    })),
  };
  write('01-device-list.json', JSON.stringify(masked, null, 2) + '\n');

  // 2) 启动 Android 会话（不弹窗、不开浏览器）
  let session;
  try {
    session = await pb.startPhoneBeam('android', { port: 0, window: false, open: false, log: false });
  } catch (e) {
    write('02-android-start.txt', `Android 会话启动失败：${e.message}\n`);
    console.error('[measure] android start failed:', e.message);
    return;
  }

  const sessionInfo = {
    platform: session.platform,
    id: maskId(session.id),
    port: session.port,
    url: session.url,
    embed: session.embed,
    ws: session.ws,
    health: session.health,
  };
  write('02-session.json', JSON.stringify(sessionInfo, null, 2) + '\n');
  console.log('[measure] session:', JSON.stringify(sessionInfo));

  // 3) HTTP 端点探测：health / 内嵌页 / 候选组件脚本路径
  const health = await sessionHealth(session);
  write('02-health.txt', `GET ${session.health}\nHTTP ${health.httpStatus}\n${health.body}\n`);

  const embedPage = await httpGet(session.embed);
  write('03-embed-page.html', embedPage.body);
  write('03-embed-page.txt', `GET ${session.embed}\nHTTP ${embedPage.status}；bytes=${Buffer.byteLength(embedPage.body)}\n`);

  const probePaths = ['/embed.js', '/component.js', '/phonebeam.js', '/index.html', '/demo.html'];
  const probeReport = [];
  for (const p of probePaths) {
    try {
      const r = await httpGet(`${session.url}${p}`);
      probeReport.push({ path: p, http: r.status, bytes: Buffer.byteLength(r.body), head: r.body.slice(0, 60) });
    } catch (e) {
      probeReport.push({ path: p, error: String(e && e.message || e) });
    }
  }
  write('03-script-probe.json', JSON.stringify(probeReport, null, 2) + '\n');

  // 4) WS：无 Origin / 伪造 Origin / 三客户端并发
  await sleep(500);
  const noOrigin = await wsConnect(session.ws, { label: 'no-origin' });
  const evilOrigin = await wsConnect(session.ws, { label: 'evil-origin', origin: 'http://evil.example' });

  const three = await Promise.all([
    wsConnect(session.ws, { label: 'c1', timeoutMs: 4000 }),
    wsConnect(session.ws, { label: 'c2', timeoutMs: 4000 }),
    wsConnect(session.ws, { label: 'c3', timeoutMs: 4000 }),
  ]);

  const wsReport = {
    note: '1006 关闭码为本脚本超时 terminate 清理所致，非服务端拒绝；请结合 open/messages/binaryFrames 判断握手是否被拒。',
    noOrigin: { open: noOrigin.open, closed: noOrigin.closed, closeCode: noOrigin.closeCode, messages: noOrigin.messages, binaryFrames: noOrigin.binaryFrames, error: noOrigin.error },
    evilOrigin: { open: evilOrigin.open, closed: evilOrigin.closed, closeCode: evilOrigin.closeCode, closeReason: evilOrigin.closeReason, messages: evilOrigin.messages, binaryFrames: evilOrigin.binaryFrames, error: evilOrigin.error },
    concurrent: three.map((c) => ({ label: c.label, open: c.open, closed: c.closed, closeCode: c.closeCode, binaryFrames: c.binaryFrames, messages: c.messages.slice(0, 2) })),
  };
  write('04-ws-clients.json', JSON.stringify(wsReport, null, 2) + '\n');

  // 5) 输入闭环：tap / scroll / home 键 / 中文文本（在同一连接上发送）
  const inputWs = new WebSocket(session.ws);
  const inputLog = [];
  inputWs.on('message', (data, isBinary) => { if (!isBinary) inputLog.push(`recv ${String(data).slice(0, 300)}`); });
  await new Promise((resolve) => inputWs.on('open', resolve));
  const commands = [
    { type: 'tap', x: 0.5, y: 0.5 },
    { type: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: -1 },
    { type: 'key', name: 'home' },
    { type: 'text', text: '你好 phonebeam' },
  ];
  for (const cmd of commands) {
    inputWs.send(JSON.stringify(cmd));
    inputLog.push(`sent ${JSON.stringify(cmd)}`);
    await sleep(300);
  }
  await sleep(800);
  try { inputWs.close(); } catch {}
  write('05-input-loop.txt', inputLog.join('\n') + '\n');

  // 6) 本机监听审计：只看该子进程的 TCP 连接
  const pid = session.child.pid;
  let netstat = '';
  try {
    const { execFileSync } = require('node:child_process');
    netstat = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' });
  } catch (e) { netstat = `netstat 失败：${e.message}`; }
  const lines = netstat.split(/\r?\n/).filter((l) => l.trim() && l.endsWith(` ${pid}`));
  const foreign = lines.map((l) => l.trim()).filter((l) => !/127\.0\.0\.1|::1|\[::1\]/.test(l));
  write('06-network-audit.txt', `phonebeam PID=${pid}\n本机相关 TCP 连接：\n${lines.join('\n') || '(无)'}\n\n非回环连接：\n${foreign.join('\n') || '(无)'}\n`);

  // 7) 断连：等待子进程退出并复核 /health 不可达
  session.stop();
  let exited = false;
  for (let i = 0; i < 10; i += 1) {
    await sleep(500);
    if (session.child.exitCode !== null) { exited = true; break; }
  }
  let healthAfter = '不可达';
  try {
    const r = await fetch(session.health, { signal: AbortSignal.timeout(1500) });
    healthAfter = `HTTP ${r.status}`;
  } catch {}
  write('07-disconnect.txt', `session.stop() 后子进程已退出：${exited}（exitCode=${session.child.exitCode}）\n/health 断连后状态：${healthAfter}\n`);

  // 8) iOS 启动尝试：记录 health / WS 码流，结束后不留会话
  let ios = { attempted: true, ready: false, reason: null };
  try {
    const iosSession = await pb.startPhoneBeam('ios', { port: 0, window: false, open: false, log: false });
    ios.ready = true;
    ios.port = iosSession.port;
    ios.device = maskId(iosSession.device);
    const iosHealth = await sessionHealth(iosSession);
    ios.health = iosHealth.parsed ? {
      ok: iosHealth.parsed.ok, state: iosHealth.parsed.state, codec: iosHealth.parsed.codec,
      mime: iosHealth.parsed.mime, width: iosHealth.parsed.width, height: iosHealth.parsed.height,
      frames: iosHealth.parsed.frames, keyframes: iosHealth.parsed.keyframes, error: iosHealth.parsed.error,
    } : { httpStatus: iosHealth.httpStatus, body: iosHealth.body.slice(0, 300) };
    const iosWs = await wsConnect(iosSession.ws, { label: 'ios-ws', timeoutMs: 5000 });
    ios.ws = { open: iosWs.open, binaryFrames: iosWs.binaryFrames, messages: iosWs.messages, error: iosWs.error };
    iosSession.stop();
  } catch (e) {
    ios.reason = String(e && e.message || e);
  }
  write('08-ios-attempt.json', JSON.stringify(ios, null, 2) + '\n');
  console.log('[measure] ios attempt:', JSON.stringify(ios));
}

main().catch((e) => { console.error('[measure] fatal', e); process.exit(1); });
