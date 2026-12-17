/**
 * DEV-DC06-F1 真机/环境探针（可复现，只读 + 本地短会话，不留运行会话）。
 * 运行：cd F:\code\project\OPS\desktop; node ..\docs\42-evidence\DEV-DC06\probe.cjs
 *
 * 范围（只做本机可真实完成的项，不伪造真机目视结果）：
 *  1. 设备发现（adb + phonebeam list，serial/UDID 脱敏）；
 *  2. Android 会话 health / WS 出帧统计（协议层，非业务窗目视）；
 *  3. 进程残留复核（stop 后 phonebeam.exe 计数）；
 *  4. iOS 会话启动尝试（记录真实结果，缺真机则阻塞）。
 * 不做：业务窗投屏目视、帧率人工判读、AI 闭环、打包态真机启动（见 README 阻塞清单）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const DESKTOP = path.resolve(__dirname, '..', '..', '..', 'desktop');
const pb = require(path.join(DESKTOP, 'node_modules', 'phonebeam'));
const WebSocket = require(path.join(DESKTOP, 'node_modules', 'ws'));

const EVID = __dirname;

function maskId(s) {
  if (s == null) return s;
  const str = String(s);
  if (str.length <= 8) return `${str.slice(0, 4)}…${str.slice(-2)}`;
  return `${str.slice(0, 4)}…${str.slice(-4)}`;
}

function sanitize(text) {
  return String(text)
    .replace(/\b[0-9a-f]{8}\b/gi, (m) => maskId(m))
    .replace(/\b[0-9A-F]{8}-[0-9A-F]{16}\b/g, (m) => maskId(m));
}

function write(name, content) {
  fs.writeFileSync(path.join(EVID, name), sanitize(content), 'utf8');
  console.log(`[probe] wrote ${name}`);
}

function phonebeamProcesses() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq phonebeam.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    const lines = out.split(/\r?\n/).filter((l) => l.includes('phonebeam.exe'));
    return { count: lines.length, pids: lines.map((l) => (l.match(/"(PID|[0-9]+)"|\d+(?=,)/) || [])[0]) };
  } catch (e) {
    return { count: -1, error: String(e && e.message || e) };
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function wsSample(wsUrl, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    const out = { open: false, closed: false, binaryFrames: 0, textMessages: [], error: null, closeCode: null };
    const timer = setTimeout(() => { try { ws.terminate(); } catch {}; resolve(out); }, timeoutMs);
    ws.on('open', () => { out.open = true; });
    ws.on('message', (data, isBinary) => {
      if (isBinary) { out.binaryFrames += 1; return; }
      out.textMessages.push(String(data).slice(0, 600));
    });
    ws.on('close', (code) => { out.closed = true; out.closeCode = code; clearTimeout(timer); resolve(out); });
    ws.on('error', (err) => { out.error = String(err && err.message || err); clearTimeout(timer); resolve(out); });
  });
}

async function main() {
  const startedAt = new Date().toISOString();
  const pkg = require(path.join(DESKTOP, 'node_modules', 'phonebeam', 'package.json'));
  const before = phonebeamProcesses();

  // 1) adb 原生状态（脱敏）
  let adbRaw = '';
  try {
    adbRaw = execFileSync('adb', ['devices', '-l'], { encoding: 'utf8' });
  } catch (e) {
    adbRaw = `adb 调用失败：${e.message}`;
  }
  write('01-adb-devices.txt', `# ${startedAt}\n${adbRaw}`);

  // 2) phonebeam 设备发现（脱敏）
  let list;
  try {
    list = await pb.listPhoneDevices();
  } catch (e) {
    list = { devices: [], error: String(e && e.message || e) };
  }
  const masked = {
    package: { name: pkg.name, version: pkg.version },
    resolvedExe: pb.resolveExe(),
    devices: (list.devices || []).map((d) => ({
      platform: d.platform, name: d.name, state: d.state, connection: d.connection, id: maskId(d.id),
    })),
    error: list.error || null,
  };
  write('01-device-list.json', JSON.stringify(masked, null, 2) + '\n');

  // 3) Android 会话：health + 8s WS 出帧抽样
  let android = { attempted: true, ready: false, reason: null };
  let session = null;
  try {
    session = await pb.startPhoneBeam('android', { port: 0, window: false, open: false, log: false });
    android.ready = true;
    android.platform = session.platform;
    android.id = maskId(session.id);
    android.port = session.port;
    const h = await fetch(session.health);
    const healthText = await h.text();
    android.healthHttp = h.status;
    let healthJson = null;
    try { healthJson = JSON.parse(healthText); } catch {}
    android.health = healthJson ? {
      ok: healthJson.ok, state: healthJson.state, codec: healthJson.codec, mime: healthJson.mime,
      width: healthJson.width, height: healthJson.height, frames: healthJson.frames,
      keyframes: healthJson.keyframes, fps: healthJson.fps, error: healthJson.error,
    } : healthText.slice(0, 400);
    const sample = await wsSample(session.ws, { timeoutMs: 8000 });
    android.ws = { open: sample.open, binaryFrames: sample.binaryFrames, textMessages: sample.textMessages.slice(0, 3), error: sample.error, closeCode: sample.closeCode };
    write('02-android-session.json', JSON.stringify(android, null, 2) + '\n');
  } catch (e) {
    android.reason = String(e && e.message || e);
    write('02-android-session.json', JSON.stringify(android, null, 2) + '\n');
  }

  // 4) 断连与进程残留复核
  if (session) {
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
    const after = phonebeamProcesses();
    write('03-process-residual.txt',
      `# ${new Date().toISOString()}\nstop 前 phonebeam.exe 计数：${before.count}（${JSON.stringify(before.pids || [])}）\n`
      + `session.stop() 后子进程已退出：${exited}（exitCode=${session.child.exitCode}）\n/health 断连后状态：${healthAfter}\n`
      + `stop 后 phonebeam.exe 计数：${after.count}（${JSON.stringify(after.pids || [])}）\n`);
  } else {
    write('03-process-residual.txt', `# ${new Date().toISOString()}\nAndroid 会话未启动，无本进程可回收；stop 前计数：${before.count}\n`);
  }

  // 5) iOS 启动尝试（缺真机则记录阻塞）
  let ios = { attempted: true, ready: false, reason: null };
  try {
    const iosSession = await pb.startPhoneBeam('ios', { port: 0, window: false, open: false, log: false });
    ios.ready = true;
    ios.device = maskId(iosSession.device);
    const h = await fetch(iosSession.health);
    const t = await h.text();
    ios.healthHttp = h.status;
    let j = null;
    try { j = JSON.parse(t); } catch {}
    ios.health = j ? { state: j.state, codec: j.codec, mime: j.mime, width: j.width, height: j.height, frames: j.frames, error: j.error } : t.slice(0, 300);
    const iosWs = await wsSample(iosSession.ws, { timeoutMs: 5000 });
    ios.ws = { open: iosWs.open, binaryFrames: iosWs.binaryFrames, textMessages: iosWs.textMessages.slice(0, 2), error: iosWs.error, closeCode: iosWs.closeCode };
    iosSession.stop();
  } catch (e) {
    ios.reason = String(e && e.message || e);
  }
  write('04-ios-attempt.json', JSON.stringify(ios, null, 2) + '\n');
  console.log('[probe] ios:', JSON.stringify(ios));
}

main().catch((e) => { console.error('[probe] fatal', e); process.exit(1); });
