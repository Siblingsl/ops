/**
 * R-3 Android 反控复测（修复后，独立脚本）：经桌面桥下发 home/recents/back/vol/tap/swipe/text，
 * adb 作为独立 oracle（dumpsys 焦点/ResumedActivity + 截图 sha256 前后差 + uiautomator dump）。
 * 不注入 mock 夹具；不改业务源码；不做 git 提交。
 *
 * 运行：
 *   $env:OPS_RT_ADMIN_PASSWORD='<本地超管口令>'
 *   cd F:\code\project\OPS\renderer
 *   node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r3.cjs
 */
'use strict';

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, DESKTOP, writeJson, writeText, sleep, requirePlaywright } = C;

const ADB = process.env.ADB_PATH || 'F:\\environment\\ToolEnvironment\\adb\\platform-tools-latest-windows\\platform-tools\\adb.exe';
const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';

function adbShell(args) {
  try { return execFileSync(ADB, ['shell', ...args], { encoding: 'utf8', timeout: 8000 }).trim(); }
  catch (error) { return `adb 调用失败：${error && error.message || error}`; }
}
function adbFocus() {
  return adbShell(['dumpsys', 'window']).split(/\r?\n/).filter((l) => l.includes('mCurrentFocus') || l.includes('mFocusedApp')).map((l) => l.trim()).join(' | ') || 'no focus line';
}
function adbResumedActivity() {
  const out = adbShell(['dumpsys', 'activity', 'activities']);
  const line = out.split(/\r?\n/).find((l) => l.includes('ResumedActivity'));
  return line ? line.trim() : 'no ResumedActivity line';
}
function adbScreenHash() {
  try {
    const r = spawnSync(ADB, ['exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 8000 });
    if (r.status !== 0 || !r.stdout || !r.stdout.length) return `adb 截图失败：${(r.stderr || '').toString().slice(0, 120)}`;
    return crypto.createHash('sha256').update(r.stdout).digest('hex').slice(0, 16);
  } catch (error) { return `adb 截图失败：${error && error.message || error}`; }
}

async function bridgeCall(page, method, ...args) {
  return page.evaluate(
    async ({ method, args }) => {
      const api = window.opsDesktopUI;
      if (!api || typeof api[method] !== 'function') return { ok: false, code: 'bridge_missing' };
      return api[method](...args);
    },
    { method, args },
  );
}

async function main() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-r3-'));
  const env = { ...process.env };
  delete env.PHONEBEAM_EXE; delete env.PHONE_BRIDGE_EXE; delete env.ELECTRON_RUN_AS_NODE;
  env.OPS_DESKTOP_DEV_URL = BASE_URL;

  const app = await _electron.launch({
    executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`],
    env, timeout: 60000,
  });
  const page = await app.firstWindow();
  await page.waitForURL(/^https?:\/\//, { timeout: 30000 }).catch(() => undefined);
  await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
  await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForFunction(async () => (await fetch('/api/v1/auth/me')).status === 200, { timeout: 20000 });

  await page.evaluate(async () => { await window.opsDesktopUI.deviceSetSettings({ enabled: true, aiConsent: true }); });
  await sleep(1200);

  const list = await bridgeCall(page, 'deviceList');
  const devices = (list && list.ok ? list.devices : []);
  const android = devices.find((d) => d.platform === 'android');
  if (!android) throw new Error('工作区未列出 Android 真机');

  let session = await bridgeCall(page, 'deviceStartSession', android.deviceKey, { quality: 'balanced' });
  if (session && session.ok !== false) {
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const st = await bridgeCall(page, 'deviceSessionState', session.sessionId);
      if (st && (st.state === 'live' || st.state === 'disconnected' || st.state === 'ended')) break;
      await sleep(700);
    }
  }

  // 基线：前台切到设置页
  adbShell(['am', 'start', '-a', 'android.settings.SETTINGS']);
  await sleep(1800);
  const baseline = { focus: adbFocus(), resumed: adbResumedActivity(), screen_hash: adbScreenHash() };
  const actions = [];

  const homeRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'home' });
  await sleep(1300);
  actions.push({ action: 'home', result: homeRes, focus_after: adbFocus(), resumed_after: adbResumedActivity(), hash_after: adbScreenHash() });
  await page.screenshot({ path: path.join(C.EVID_ROOT, 'r3-android-control', '01-home.png') }).catch(() => undefined);

  const recentsRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'recents' });
  await sleep(1300);
  actions.push({ action: 'recents', result: recentsRes, focus_after: adbFocus(), resumed_after: adbResumedActivity(), hash_after: adbScreenHash() });
  await page.screenshot({ path: path.join(C.EVID_ROOT, 'r3-android-control', '02-recents.png') }).catch(() => undefined);

  const backRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'back' });
  await sleep(1100);
  actions.push({ action: 'back', result: backRes, focus_after: adbFocus(), resumed_after: adbResumedActivity(), hash_after: adbScreenHash() });
  await page.screenshot({ path: path.join(C.EVID_ROOT, 'r3-android-control', '03-back.png') }).catch(() => undefined);

  const volUp = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'volume_up' });
  await sleep(500);
  const volDown = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'volume_down' });
  actions.push({ action: 'volume_up', result: volUp }, { action: 'volume_down', result: volDown });

  const hashTapBefore = adbScreenHash();
  const tapRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'tap', x: 0.5, y: 0.5 });
  await sleep(1100);
  actions.push({ action: 'tap', result: tapRes, hash_before: hashTapBefore, hash_after: adbScreenHash(), focus_after: adbFocus() });
  await page.screenshot({ path: path.join(C.EVID_ROOT, 'r3-android-control', '04-tap.png') }).catch(() => undefined);

  const hashSwipeBefore = adbScreenHash();
  const swipeRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'swipe', x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.3, duration_ms: 300 });
  await sleep(1100);
  actions.push({ action: 'swipe', result: swipeRes, hash_before: hashSwipeBefore, hash_after: adbScreenHash(), focus_after: adbFocus() });
  await page.screenshot({ path: path.join(C.EVID_ROOT, 'r3-android-control', '05-swipe.png') }).catch(() => undefined);

  const textPayload = { type: 'text', text: 'ops-rt 验收 中文输入' };
  const textRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, textPayload);
  await sleep(1000);
  let uiDump = '';
  let textInDump = false;
  try {
    adbShell(['uiautomator', 'dump', '/sdcard/opsrt-ui.xml']);
    uiDump = adbShell(['cat', '/sdcard/opsrt-ui.xml']);
    textInDump = uiDump.includes('ops-rt') || uiDump.includes('验收');
  } catch (e) {
    uiDump = `uiautomator dump 失败：${e && e.message || e}`;
  }
  actions.push({ action: 'text', result: textRes, text_in_ui_dump: textInDump, note: '设备无聚焦可编辑框时，文本落地以 uiautomator dump 为准；未命中则记未验证。' });

  writeJson('r3-android-control', 'r3-android-control.json', {
    device: android, baseline, actions, text_dump_excerpt: uiDump.slice(0, 400),
  });

  await app.close().catch(() => undefined);
  try {
    execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='phonebeam.exe'\" | Where-Object { $_.CommandLine -like '*desktop\\node_modules\\phonebeam*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"],
      { encoding: 'utf8', timeout: 10000 });
  } catch { /* 兜底清理失败忽略 */ }
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  console.log('R3_DONE', JSON.stringify({ actions: actions.length, baseline, actions }, null, 2));
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
