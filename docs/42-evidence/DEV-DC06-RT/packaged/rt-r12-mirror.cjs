/**
 * DEV-DC06-RT · R-12 打包态工作台投屏 + 控制条复验（真机、非 mock）。
 * 只读核验：发现两机 → 工作台点选行建立会话 → iframe 内嵌画面状态/健康 → 控制条下发（Android home/back、iOS rotate 拒绝）。
 * 产出：docs/42-evidence/DEV-DC06-RT/packaged/evidence-r12/r12-mirror/*.json|png
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mkdtemp } = require('node:fs/promises');
const C = require('../dev/rt-common.cjs');

const DESKTOP = C.DESKTOP;
const PACKAGED_EXE = path.join(DESKTOP, 'out', 'OPS Desktop-win32-x64', 'OPS Desktop.exe');
const BUSINESS_ORIGIN = 'ops-desktop://business';
const PAGE_API = 'http://localhost:8080';
const ADB = process.env.ADB_PATH || 'F:\\environment\\ToolEnvironment\\adb\\platform-tools-latest-windows\\platform-tools\\adb.exe';
// RT_EVID_OUT：可选，输出子目录（相对 packaged/ 目录），缺省 evidence-r12/r12-mirror（保持第二轮口径不变）。
const OUT = process.env.RT_EVID_OUT
  ? path.join(__dirname, process.env.RT_EVID_OUT)
  : path.join(__dirname, 'evidence-r12', 'r12-mirror');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';

function adbFocus() {
  try {
    const out = require('node:child_process').execFileSync(ADB, ['shell', 'dumpsys', 'window'], { encoding: 'utf8', timeout: 10000 });
    return out.split(/\r?\n/).filter((l) => l.includes('mCurrentFocus') || l.includes('mFocusedApp')).map((l) => l.trim()).join(' | ');
  } catch (e) { return `adb_err:${e && e.message || e}`; }
}
async function bridgeCall(page, method, ...args) {
  return page.evaluate(async ({ method, args }) => {
    const api = window.opsDesktopUI;
    if (!api || typeof api[method] !== 'function') return { ok: false, code: 'bridge_missing' };
    return api[method](...args);
  }, { method, args });
}
async function frameSnap(page) {
  const embed = page.frames().find((f) => f.url() !== page.url() && /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(f.url()));
  if (!embed) return { frame_found: false, frames: page.frames().map((f) => f.url()) };
  const snap = await embed.evaluate(() => {
    const b = window.__phoneBeam || window.__phoneBridge || null;
    return b ? { state: b.state, ready: b.ready, frames: b.frames, decoded: b.decoded, fps: b.fps, recvFps: b.recvFps, rotation: b.rotation } : { state: 'no_bridge' };
  }).catch((e) => ({ error: String(e && e.message || e) }));
  return { frame_found: true, frame_url: embed.url(), ...snap };
}
async function healthOf(page, healthUrl) {
  const embed = page.frames().find((f) => f.url() !== page.url() && /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(f.url()));
  if (!embed) return { error: 'embed frame not found' };
  return embed.evaluate(async (url) => {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); return { status: r.status, body: await r.json().catch(() => null) }; }
    catch (e) { return { error: String(e && e.message || e) }; }
  }, healthUrl).catch((e) => ({ error: String(e && e.message || e) }));
}

async function main() {
  const { _electron } = C.requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-r12-mirror-'));
  const env = { ...process.env };
  delete env.PHONEBEAM_EXE; delete env.PHONE_BRIDGE_EXE; delete env.ELECTRON_RUN_AS_NODE;
  env.OPS_DESKTOP_ALLOW_LOCAL_API = '1'; env.OPS_DESKTOP_DEV_URL = PAGE_API;
  const app = await _electron.launch({ executablePath: PACKAGED_EXE, args: [`--user-data-dir=${profile}`], env, timeout: 60000 });
  const appPid = app.process().pid;
  const page = await app.firstWindow();
  const out = { started_at: new Date().toISOString(), exe: PACKAGED_EXE, results: {} };
  try {
    await page.waitForURL(/^(ops-desktop|https?):\/\//, { timeout: 30000 }).catch(() => undefined);
    await page.goto(BUSINESS_ORIGIN + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
    await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    for (let i = 0; i < 40; i += 1) {
      const ok = await page.evaluate(async (b) => (await fetch(b + '/api/v1/auth/me', { credentials: 'include' })).status === 200, PAGE_API).catch(() => false);
      if (ok) break; await sleep(500);
    }
    out.login = await page.evaluate(async (b) => (await fetch(b + '/api/v1/auth/me', { credentials: 'include' })).status, PAGE_API).catch(() => 0);
    // 随包运行时不可用时可用 RT_PHONEBEAM_EXE 指定「高级覆盖 exePath」（排障路径，正常留空）
    const overrideExe = process.env.RT_PHONEBEAM_EXE || '';
    out.settings = await bridgeCall(page, 'deviceSetSettings', overrideExe
      ? { enabled: true, aiConsent: true, exePath: overrideExe }
      : { enabled: true, aiConsent: true });
    out.runtime_override_exe = overrideExe || null;
    await page.goto(BUSINESS_ORIGIN + '/agent/devices', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(3000);
    const list = await bridgeCall(page, 'deviceList');
    const rows = (list && list.ok ? list.devices : []).map((d) => ({ deviceKey: d.deviceKey, platform: d.platform, name: d.name, state: d.state, connection: d.connection, maskedId: d.maskedId }));
    out.discovery = { ok: list && list.ok, rows, verdict: rows.some((r) => r.platform === 'android') && rows.some((r) => r.platform === 'ios') };
    await page.screenshot({ path: path.join(OUT, 'workspace-devices.png'), fullPage: true }).catch(() => undefined);

    for (const platform of ['android', 'ios']) {
      const row = rows.find((r) => r.platform === platform);
      const r = { device: row || null };
      if (!row) { out.results[platform] = { ...r, error: 'row_missing' }; continue; }
      try {
        await page.getByTestId(`device-row-${row.maskedId}`).click({ timeout: 10000 });
        await sleep(1500);
        const start = await bridgeCall(page, 'deviceStartSession', row.deviceKey, { quality: 'balanced' });
        r.start = start;
        await sleep(2500);
        r.session_state = await bridgeCall(page, 'deviceSessionState', start.sessionId);
        const samples = [];
        for (let i = 0; i < 4; i += 1) { samples.push(await frameSnap(page)); await sleep(900); }
        r.mirror = { samples, health: await healthOf(page, start.healthUrl), frame_urls: page.frames().map((f) => f.url()) };
        await page.screenshot({ path: path.join(OUT, `${platform}-workspace.png`), fullPage: false }).catch(() => undefined);
        r.control_bar = await page.evaluate(() => {
          const bar = document.querySelector('[data-testid="device-control-bar"]');
          return bar ? [...bar.querySelectorAll('button[data-testid^="device-control-"]')].map((b) => b.getAttribute('data-testid').replace('device-control-', '')) : [];
        });
        if (platform === 'android') {
          const focusBefore = adbFocus();
          const homeRes = await bridgeCall(page, 'deviceSendInput', start.sessionId, { type: 'key', name: 'home' });
          await sleep(1400);
          const focusAfterHome = adbFocus();
          const backRes = await bridgeCall(page, 'deviceSendInput', start.sessionId, { type: 'key', name: 'back' });
          await sleep(1000);
          r.control = { focus_before: focusBefore, home: homeRes, focus_after_home: focusAfterHome, back: backRes, focus_after_back: adbFocus() };
        } else {
          const rotateRes = await bridgeCall(page, 'deviceSendInput', start.sessionId, { type: 'key', name: 'rotate' });
          r.control = { rotate_result: rotateRes };
        }
        await bridgeCall(page, 'deviceStopSession', start.sessionId).catch(() => undefined);
        r.verdict = Boolean(r.mirror.samples.some((s) => s.frame_found && s.state && s.state !== 'no_bridge' && s.state !== 'error'));
        r.verdict = r.verdict && r.control_bar.length > 0;
        if (platform === 'android') r.verdict = r.verdict && r.control.home && r.control.home.ok === true;
        if (platform === 'ios') r.verdict = r.verdict && r.control.rotate_result && r.control.rotate_result.ok === false && r.control.rotate_result.code === 'device_action_not_supported';
      } catch (e) { r.error = String(e && e.stack || e); }
      out.results[platform] = r;
    }
  } catch (e) { out.fatal = String(e && e.stack || e); }
  out.finished_at = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'r12-mirror.json'), JSON.stringify(C.sanitize(out), null, 2) + '\n', 'utf8');
  try { await Promise.race([app.close().catch(() => undefined), sleep(4000)]); } catch { /* ignore */ }
  try { if (appPid) process.kill(appPid); } catch { /* ignore */ }
  try { require('node:child_process').execFileSync('taskkill', ['/PID', String(appPid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 }); } catch { /* ignore */ }
  await sleep(500);
  try {
    require('node:child_process').execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'phonebeam.exe' -or $_.Name -eq 'phonebeam-ops.exe') -and ($_.CommandLine -like '*app.asar.unpacked*phonebeam*' -or $_.CommandLine -like '*ops-rt-runtime*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"], { encoding: 'utf8', timeout: 10000 });
  } catch { /* ignore */ }
  console.log('DONE', JSON.stringify({ discovery: out.discovery, android: out.results.android && out.results.android.verdict, ios: out.results.ios && out.results.ios.verdict, fatal: out.fatal || null }));
  process.exit(out.fatal ? 1 : 0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });
