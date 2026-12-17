/**
 * DEV-DC00 输入闭环补充探针（可复现）。
 * 运行：cd F:\code\project\OPS\desktop; node ..\docs\42-evidence\DEV-DC00\probe-input.cjs
 *
 * 分别对 Android / iOS 会话：打开 WS → 记录基线帧 → 发送 tap/swipe/scroll/home/text
 * → 采集服务端回执与后续帧；Android 侧用 adb 读取当前前台应用做旁证。
 * 不做真机目视判定；视觉闭环属于 R1 桌面 harness。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const DESKTOP = path.resolve(__dirname, '..', '..', '..', 'desktop');
const pb = require(path.join(DESKTOP, 'node_modules', 'phonebeam'));
const WebSocket = require(path.join(DESKTOP, 'node_modules', 'ws'));

const EVID = __dirname;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function adbFocus() {
  try {
    const out = execFileSync('adb', ['shell', 'dumpsys', 'window'], { encoding: 'utf8' });
    const focus = (out.match(/mFocusedApp=AppWindowToken\{[^}]*ActivityRecord\{[^}]* ([^ ]+)/) || [])[1];
    const cur = (out.match(/mCurrentFocus=Window\{[^}]* ([^ }]+)/) || [])[1];
    return { focus: focus || null, currentFocus: cur || null };
  } catch (e) {
    return { error: String(e && e.message || e) };
  }
}

function probeSession(platform, commands) {
  return pb.startPhoneBeam(platform, { port: 0, window: false, open: false, log: false }).then((session) => {
    const ws = new WebSocket(session.ws);
    const out = { platform, port: session.port, open: false, baselineFrames: 0, afterFrames: 0, messages: [], errors: [], ended: null };
    const timers = [];
    return new Promise((resolve) => {
      ws.on('open', () => { out.open = true; });
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          if (out.baselineFrames === undefined) out.baselineFrames = 0;
          if (out.afterStarted) out.afterFrames += 1; else out.baselineFrames += 1;
          return;
        }
        const s = String(data);
        out.messages.push(s.slice(0, 300));
        const msg = JSON.parse(s);
        if (msg.type === 'error') out.errors.push(msg.message);
        if (msg.type === 'ended') out.ended = msg.reason || true;
      });
      ws.on('close', (code) => { out.closeCode = code; cleanup(); resolve(out); });
      ws.on('error', (e) => { out.error = String(e && e.message || e); cleanup(); resolve(out); });

      function cleanup() { timers.forEach(clearTimeout); }
      timers.push(setTimeout(() => {
        out.afterStarted = true;
        for (const cmd of commands) ws.send(JSON.stringify(cmd));
      }, 1500));
      timers.push(setTimeout(() => { try { ws.close(); } catch {}; }, 6000));
    }).finally(() => { try { session.stop(); } catch {}; });
  });
}

async function main() {
  const androidCommands = [
    { type: 'tap', x: 0.5, y: 0.5 },
    { type: 'swipe', x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.3, duration_ms: 200 },
    { type: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: -1 },
    { type: 'key', name: 'home' },
    { type: 'text', text: '你好 phonebeam' },
  ];
  const iosCommands = [
    { type: 'tap', x: 0.5, y: 0.5 },
    { type: 'key', name: 'home' },
    { type: 'text', text: '你好 phonebeam' },
  ];

  const android = await probeSession('android', androidCommands);
  android.adbFocus = adbFocus();
  await sleep(500);
  const ios = await probeSession('ios', iosCommands);

  const report = { android, ios };
  fs.writeFileSync(path.join(EVID, '05b-input-probe.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('[probe-input] android', JSON.stringify({ open: android.open, baseline: android.baselineFrames, after: android.afterFrames, errors: android.errors, focus: android.adbFocus }));
  console.log('[probe-input] ios', JSON.stringify({ open: ios.open, baseline: ios.baselineFrames, after: ios.afterFrames, errors: ios.errors, ended: ios.ended }));
}

main().catch((e) => { console.error('[probe-input] fatal', e); process.exit(1); });
