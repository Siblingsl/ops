#!/usr/bin/env node
'use strict';

/**
 * 夹具，不是真机；不得用于真机验收。
 *
 * phonebeam-mock CLI 垫片（Node 零依赖），兼容 phonebeam 命令行行为：
 *  - `list --json`
 *      → `{devices:[{platform,id,name,state,connection?}]}`（§2.2）
 *  - `phonebeam <android|ios> --port 0 [--serial <id>] [--max-size N] [--bit-rate bps] [--fps N]`
 *      → 起本地 HTTP + WS；stdout 一行
 *        `{"event":"ready","platform","id","device","port","url","embed","ws","health"}`；
 *      结束打印 `{"event":"ended","reason"}`；支持 SIGTERM / SIGINT 停止。
 *
 * 测试钩子（环境变量，详见 README）：
 *  PB_MOCK_REJECT=1            拒绝启动：非零退出 + stderr
 *  PB_MOCK_READY_DELAY_MS=N   延迟 ready
 *  PB_MOCK_EMBED_404=1         /embed.js 404
 *  PB_MOCK_WS_DROP=1           /ws 建立后短时间断开
 *  PB_MOCK_FPS=N               指定 fps（默认 30；命令行 --fps 优先）
 *  PB_MOCK_DEVICE_MODE=…       列表模式：default|none|android-offline|ios-unpaired
 *  PB_MOCK_ANDROID_STATE / PB_MOCK_IOS_STATE  覆盖列表 state
 *
 * 本文件不经业务代码引用；仅由 PHONEBEAM_EXE / 测试注入指向。
 */

const { listDevices, startSession } = require('./mock-runtime.cjs');

function parseArgs(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        opts[key] = 'true';
      } else {
        opts[key] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, opts };
}

function readHooks(opts) {
  const fps = Number(opts.fps || process.env.PB_MOCK_FPS || 30);
  return {
    embed404: process.env.PB_MOCK_EMBED_404 === '1',
    wsDrop: process.env.PB_MOCK_WS_DROP === '1',
    fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    readyDelayMs: Number(process.env.PB_MOCK_READY_DELAY_MS || 0),
  };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positional, opts } = parseArgs(rest);

  if (cmd === 'list') {
    const { devices } = listDevices();
    process.stdout.write(JSON.stringify({ devices }) + '\n');
    return;
  }

  if (cmd !== 'android' && cmd !== 'ios') {
    process.stderr.write(
      'phonebeam-mock: 未知命令（夹具，不是真机；不得用于真机验收）\n' +
      '用法: phonebeam-mock list --json | phonebeam-mock <android|ios> --port 0 [--serial <id>] [--fps N]\n',
    );
    process.exit(1);
  }

  // 钩子：拒绝启动（非零退出 + stderr）
  if (process.env.PB_MOCK_REJECT === '1') {
    process.stderr.write('phonebeam-mock: reject-start hook triggered (fixture, not real device)\n');
    process.exit(2);
  }

  const platform = cmd;
  const hooks = readHooks(opts);
  const serial = opts.serial || undefined;

  let session = null;
  let ended = false;
  function shutdown(reason) {
    if (ended) return;
    ended = true;
    try {
      if (session) session.stop();
    } catch {
      /* ignore */
    }
    process.stdout.write(JSON.stringify({ event: 'ended', reason: String(reason) }) + '\n');
    process.exit(0);
  }

  try {
    session = await startSession(platform, {
      serial,
      hooks,
      stopRequest: (reason) => shutdown(reason || 'http-stop'),
    });
  } catch (err) {
    process.stderr.write(`phonebeam-mock: 启动失败（夹具）: ${String(err && err.message || err)}\n`);
    process.exit(3);
  }

  const ready = {
    event: 'ready',
    platform: session.platform,
    id: session.id,
    device: session.device,
    port: session.port,
    url: session.url,
    embed: session.embed,
    ws: session.ws,
    health: session.health,
  };
  process.stdout.write(JSON.stringify(ready) + '\n');

  process.on('SIGTERM', () => shutdown('signal'));
  process.on('SIGINT', () => shutdown('signal'));
  session.onEnded((reason) => shutdown(reason || 'session'));
}

main().catch((err) => {
  process.stderr.write(`phonebeam-mock: 未捕获错误（夹具）: ${String(err && err.message || err)}\n`);
  process.exit(1);
});
