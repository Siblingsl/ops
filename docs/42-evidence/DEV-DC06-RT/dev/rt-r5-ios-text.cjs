/**
 * R-5 iOS 文本落字 oracle 探索脚本（开发用，最终结论以 rt-r45-ios.cjs 为准）。
 * 目标：在 iOS 上找到可复现的文本框（Spotlight），验证 deviceSendInput text 是否真落字（ASCII 与中文分别试）。
 * 运行：OPS_RT_TARGET=packaged OPS_RT_ADMIN_PASSWORD=... node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r5-ios-text.cjs
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkdtemp } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, DESKTOP, sleep, requirePlaywright } = C;

const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';
const TARGET = process.env.OPS_RT_TARGET === 'packaged' ? 'packaged' : 'dev';
const PACKAGED_EXE = path.join(DESKTOP, 'out', 'OPS Desktop-win32-x64', 'OPS Desktop.exe');
const OUT = path.join(C.EVID_ROOT, 'r45-ios', 'probe');
fs.mkdirSync(OUT, { recursive: true });

async function bridgeCall(page, method, ...args) {
  return page.evaluate(async ({ method, args }) => {
    const api = window.opsDesktopUI;
    if (!api || typeof api[method] !== 'function') return { ok: false, code: 'bridge_missing' };
    return api[method](...args);
  }, { method, args });
}
async function cap(frame, name) {
  const snap = await frame.evaluate(() => {
    const src = document.querySelector('canvas') || document.querySelector('video');
    if (!src) return { error: 'no_surface' };
    const c = document.createElement('canvas');
    c.width = src.width || src.videoWidth;
    c.height = src.height || src.videoHeight;
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return { dataUrl: c.toDataURL('image/png') };
  }).catch((e) => ({ error: String(e && e.message || e) }));
  if (!snap.dataUrl) return { error: snap.error };
  const buf = Buffer.from(snap.dataUrl.split(',')[1], 'base64');
  fs.writeFileSync(path.join(OUT, `${name}.png`), buf);
  return { file: `${name}.png`, bytes: buf.length };
}
const findEmbed = (page) => page.frames().find((f) => f.url() !== page.url() && /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(f.url()));

(async () => {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-r5text-'));
  const env = { ...process.env };
  delete env.PHONEBEAM_EXE; delete env.PHONE_BRIDGE_EXE; delete env.ELECTRON_RUN_AS_NODE;
  let app;
  if (TARGET === 'packaged') {
    env.OPS_DESKTOP_ALLOW_LOCAL_API = '1'; env.OPS_DESKTOP_DEV_URL = 'http://localhost:8080';
    app = await _electron.launch({ executablePath: PACKAGED_EXE, args: [`--user-data-dir=${profile}`], env, timeout: 90000 });
  } else {
    env.OPS_DESKTOP_DEV_URL = BASE_URL;
    app = await _electron.launch({ executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'), args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`], env, timeout: 60000 });
  }
  const appPid = app.process().pid;
  const page = await app.firstWindow();
  const origin = TARGET === 'packaged' ? 'ops-desktop://business' : BASE_URL;
  const probe = TARGET === 'packaged' ? 'http://localhost:8080' : BASE_URL;
  let session = null;
  try {
    await page.goto(origin + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
    await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    for (let i = 0; i < 40; i += 1) {
      const ok = await page.evaluate(async (b) => (await fetch(b + '/api/v1/auth/me', { credentials: 'include' })).status === 200, probe).catch(() => false);
      if (ok) break; await sleep(500);
    }
    await bridgeCall(page, 'deviceSetSettings', { enabled: true, aiConsent: true });
    const l = await bridgeCall(page, 'deviceList');
    const ios = (l.devices || []).find((d) => d.platform === 'ios');
    await page.goto(origin + '/agent/devices', { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    await page.getByTestId(`device-row-${ios.maskedId}`).click({ timeout: 12000 }).catch(() => {});
    await sleep(1200);
    session = await bridgeCall(page, 'deviceStartSession', ios.deviceKey, { quality: 'balanced' });
    for (let i = 0; i < 25; i += 1) { const st = await bridgeCall(page, 'deviceSessionState', session.sessionId); if (st.state === 'live') break; await sleep(600); }
    await sleep(2500);
    const frame = findEmbed(page);

    // 1) 回主页
    await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'home' });
    await sleep(1800); console.log('home', JSON.stringify(await cap(frame, '1-home')));
    // 2) 底部 Dock 第 2 个图标（Safari）→ 打开浏览器，地址栏是稳定可聚焦文本框
    await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'tap', x: 0.36, y: 0.93 });
    await sleep(4200); console.log('safari', JSON.stringify(await cap(frame, '2-safari')));
    // 3) 点地址栏
    await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'tap', x: 0.45, y: 0.94 });
    await sleep(2500); console.log('addrbar', JSON.stringify(await cap(frame, '3-addrbar')));
    // 4) 依次试 ASCII / 中文
    await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'text', text: 'OPSRT' });
    await sleep(2500); console.log('ascii', JSON.stringify(await cap(frame, '4-ascii')));
    await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'text', text: '中文测试' });
    await sleep(2600); console.log('cjk', JSON.stringify(await cap(frame, '5-cjk')));
    console.log('state', JSON.stringify(await bridgeCall(page, 'deviceSessionState', session.sessionId)));
  } catch (e) {
    console.log('ERR', String(e && e.stack || e));
  } finally {
    try { if (session) await bridgeCall(page, 'deviceStopSession', session.sessionId); } catch { /* ignore */ }
    await sleep(600);
    try { await Promise.race([app.close(), sleep(6000)]); } catch { /* ignore */ }
    try { spawnSync('taskkill', ['/PID', String(appPid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 }); } catch { /* ignore */ }
    await sleep(500);
    try {
      spawnSync('powershell', ['-NoProfile', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='phonebeam.exe'\" | Where-Object { $_.CommandLine -match 'OPS\\\\desktop' -or $_.CommandLine -match 'app.asar.unpacked' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"], { stdio: 'ignore', timeout: 12000 });
    } catch { /* ignore */ }
  }
  process.exit(0);
})();

