/**
 * DEV-DC06-RT 收尾复验：R-2/R-3/O-5 Android 真机（真实 phonebeam + 真实 Electron，非 mock）。
 * 目的：区分 fps 低值口径（静态屏 Android 0 帧 / iOS standby ~20fps）与真实性能；活跃滑动窗口读解码 fps；
 *       补测 rotate 分辨率/方向、滚轮 scroll、右键 back、Chrome 地址栏中文文本输入（设备侧 adb oracle）。
 * 证据：docs/42-evidence/DEV-DC06-RT/evidence/r235-o5-android/
 * 运行（cwd=renderer）：OPS_RT_ADMIN_PASSWORD=... node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r235-o5.cjs
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, DESKTOP, sleep, requirePlaywright } = C;

const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';
const ADB = process.env.ADB_PATH || 'F:\\environment\\ToolEnvironment\\adb\\platform-tools-latest-windows\\platform-tools\\adb.exe';
const OUT = path.join(C.EVID_ROOT, 'r235-o5-android');
fs.mkdirSync(OUT, { recursive: true });
const writeJson = (name, data) => fs.writeFileSync(path.join(OUT, name), JSON.stringify(C.sanitize(data), null, 2) + '\n', 'utf8');

function adbShell(a, ms = 10000) {
  try { return execFileSync(ADB, ['shell', ...a], { encoding: 'utf8', timeout: ms }).trim(); }
  catch (e) { return `adb_err:${e && e.message || e}`; }
}
function adbScreencap(name) {
  try {
    const r = spawnSync(ADB, ['exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 24 * 1024 * 1024, timeout: 10000 });
    if (r.status !== 0 || !r.stdout || r.stdout.length < 1000) return { ok: false, sha256: '', bytes: 0 };
    const file = path.join(OUT, name);
    fs.writeFileSync(file, r.stdout);
    const w = r.stdout.length >= 24 ? r.stdout.readUInt32BE(16) : 0;
    const h = r.stdout.length >= 24 ? r.stdout.readUInt32BE(20) : 0;
    return { ok: true, sha256: crypto.createHash('sha256').update(r.stdout).digest('hex'), bytes: r.stdout.length, width: w, height: h, file: name };
  } catch (e) { return { ok: false, sha256: '', bytes: 0, error: String(e && e.message || e) }; }
}
function adbFocus() {
  const out = adbShell(['dumpsys', 'window']);
  return out.split(/\r?\n/).filter((l) => l.includes('mCurrentFocus') || l.includes('mFocusedApp')).map((l) => l.trim()).join(' | ') || 'no_focus';
}
function adbRotation() {
  const disp = adbShell(['dumpsys', 'window', 'displays']).split(/\r?\n/).filter((l) => /rotation/i.test(l)).map((l) => l.trim()).slice(0, 8);
  const inp = adbShell(['dumpsys', 'input']).split(/\r?\n/).filter((l) => /SurfaceOrientation/i.test(l)).map((l) => l.trim()).slice(0, 4);
  return { display_lines: disp, input_lines: inp };
}
function adbDumpUi() {
  adbShell(['uiautomator', 'dump', '/sdcard/ops_ui.xml'], 12000);
  // 读取文件转 UTF-8
  try {
    const r = spawnSync(ADB, ['exec-out', 'cat', '/sdcard/ops_ui.xml'], { encoding: 'utf8', timeout: 10000 });
    return r.stdout || '';
  } catch { return ''; }
}
function adbSettingsRotation() {
  return {
    accelerometer_rotation: adbShell(['settings', 'get', 'system', 'accelerometer_rotation']),
    user_rotation: adbShell(['settings', 'get', 'system', 'user_rotation']),
  };
}
function xmlNodes(xml) {
  const out = [];
  const re = /<node[^>]*>/g;
  let m;
  while ((m = re.exec(xml))) {
    const v = m[0];
    const get = (k) => { const r = new RegExp(`${k}="([^"]*)"`).exec(v); return r ? r[1] : ''; };
    out.push({ text: get('text'), desc: get('content-desc'), cls: get('class'), res: get('resource-id'), bounds: get('bounds'), focused: get('focused'), editable: /EditText/.test(v) });
  }
  return out;
}
function uiTexts(xml, limit = 40) {
  return xmlNodes(xml).filter((n) => n.text || n.desc).slice(0, limit).map((n) => n.text || n.desc);
}

async function bridgeCall(page, method, ...args) {
  return page.evaluate(async ({ method, args }) => {
    const api = window.opsDesktopUI;
    if (!api || typeof api[method] !== 'function') return { ok: false, code: 'bridge_missing', message: `opsDesktopUI.${method} 不可用` };
    return api[method](...args);
  }, { method, args });
}
async function apiCall(page, method, apiPath, body) {
  return page.evaluate(async ({ method, apiPath, body }) => {
    const me = await fetch('/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json()).catch(() => ({}));
    const headers = { 'Content-Type': 'application/json' };
    if (me.csrf_token) headers['X-CSRF-Token'] = me.csrf_token;
    const res = await fetch('/api/v1' + apiPath, { method, credentials: 'include', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  }, { method, apiPath, body });
}
function embedFrame(page) {
  return page.frames().find((f) => f.url() !== page.url() && /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(f.url()));
}
async function bridgeSnap(page) {
  const f = embedFrame(page);
  if (!f) return { frame_found: false };
  return f.evaluate(() => {
    const b = window.__phoneBeam || window.__phoneBridge || null;
    if (!b) return { frame_found: true, state: 'no_bridge' };
    return { frame_found: true, state: b.state, ready: b.ready, frames: b.frames, decoded: b.decoded, fps: b.fps, recvFps: b.recvFps, idle: b.idle, rotation: b.rotation, codec: b.codec, config: b.config ? { width: b.config.width, height: b.config.height, rotation: b.config.rotation } : null };
  }).catch((e) => ({ frame_found: true, error: String(e && e.message || e) }));
}
async function healthGet(session) {
  try {
    const res = await fetch(session.healthUrl, { signal: AbortSignal.timeout(3000) });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch (e) { return { error: String(e && e.message || e) }; }
}
async function waitFor(fn, timeoutMs = 20000, intervalMs = 500) {
  const start = Date.now(); let last = null;
  while (Date.now() - start < timeoutMs) {
    try { const v = await fn(); last = v; if (v) return { ok: true, value: v, waited_ms: Date.now() - start }; } catch (e) { last = String(e && e.message || e); }
    await sleep(intervalMs);
  }
  return { ok: false, value: last, waited_ms: Date.now() - start };
}
async function sampleWindow(page, session, ms, label, onTick) {
  const start = Date.now(); const samples = [];
  while (Date.now() - start < ms) {
    if (onTick) await onTick(start, Date.now() - start).catch(() => undefined);
    const b = await bridgeSnap(page);
    const h = await healthGet(session);
    samples.push({ at_ms: Date.now() - start, wall: new Date().toISOString(), bridge: b, health: h.body || h });
    await sleep(1000);
  }
  let prev = null; const delta = [];
  for (const s of samples) {
    const dec = Number(s.bridge && s.bridge.decoded);
    const fr = Number(s.health && s.health.frames);
    if (prev && Number.isFinite(dec) && Number.isFinite(prev.dec)) {
      const dt = (s.at_ms - prev.at) / 1000;
      delta.push({ at_ms: s.at_ms, decoded_fps: Math.round(((dec - prev.dec) / Math.max(0.2, dt)) * 10) / 10, health_frames_fps: Math.round(((fr - prev.fr) / Math.max(0.2, dt)) * 10) / 10, bridge_fps: s.bridge.fps ?? null, decoded: dec, health_frames: fr });
    }
    prev = { at: s.at_ms, dec, fr };
  }
  const avg = (arr) => arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : 0;
  const summary = { label, samples, delta, avg_decoded_fps: avg(delta.map((d) => d.decoded_fps)), avg_health_frames_fps: avg(delta.map((d) => d.health_frames_fps)), max_decoded_fps: Math.max(0, ...delta.map((d) => d.decoded_fps)), avg_bridge_reported_fps: avg(delta.map((d) => Number(d.bridge_fps) || 0)) };
  return summary;
}
async function wheelAtIframe(page, deltaY) {
  const box = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((el) => /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(el.src || ''));
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  });
  if (!box) return { ok: false, error: 'iframe_not_found' };
  await page.mouse.move(box.x, box.y);
  await page.mouse.wheel(0, deltaY);
  return { ok: true, box };
}
async function rightClickAtIframe(page) {
  const box = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((el) => /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(el.src || ''));
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  });
  if (!box) return { ok: false, error: 'iframe_not_found' };
  await page.mouse.click(box.x, box.y, { button: 'right' });
  return { ok: true, box };
}

async function main() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-r235-'));
  const launchEnv = { ...process.env };
  delete launchEnv.PHONEBEAM_EXE; delete launchEnv.PHONE_BRIDGE_EXE; delete launchEnv.ELECTRON_RUN_AS_NODE;
  launchEnv.OPS_DESKTOP_DEV_URL = BASE_URL;
  const app = await _electron.launch({ executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'), args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`], env: launchEnv, timeout: 60000 });
  const appPid = app.process().pid;
  const page = await app.firstWindow();
  const out = { started_at: new Date().toISOString(), target: 'dev', admin_user: ADMIN_USER, items: {} };
  let session = null;
  try {
    await page.waitForURL(/^(ops-desktop|https?):\/\//, { timeout: 30000 }).catch(() => undefined);
    await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
    await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    const loginWait = await waitFor(async () => page.evaluate(async () => (await fetch('/api/v1/auth/me', { credentials: 'include' })).status === 200), 20000, 500);
    if (!loginWait.ok) throw new Error('登录失败');
    await apiCall(page, 'PUT', '/admin/system-settings', { agent_feature: { name: 'device_connector', enabled: true } });
    out.settings = await bridgeCall(page, 'deviceSetSettings', { enabled: true, aiConsent: true });
    // 等待桥发现 Android
    const listWait = await waitFor(async () => {
      const l = await bridgeCall(page, 'deviceList');
      const ds = (l && l.devices) || [];
      return ds.some((d) => d.platform === 'android' && d.state === 'device') ? l : null;
    }, 25000, 1000);
    const list = listWait.ok ? listWait.value : await bridgeCall(page, 'deviceList');
    const rows = ((list && list.devices) || []).map((d) => ({ deviceKey: d.deviceKey, platform: d.platform, name: d.name, state: d.state, connection: d.connection, maskedId: d.maskedId }));
    out.discovery = { devices: rows, android: rows.some((r) => r.platform === 'android'), ios: rows.some((r) => r.platform === 'ios') };
    const android = rows.find((r) => r.platform === 'android');
    if (!android) throw new Error('未发现 Android 设备');

    await page.goto(BASE_URL + '/agent/devices', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(2500);
    await page.getByTestId(`device-row-${android.maskedId}`).click({ timeout: 10000 }).catch((e) => { out.row_click_error = String(e && e.message || e); });
    await sleep(1500);
    session = await bridgeCall(page, 'deviceStartSession', android.deviceKey, { quality: 'balanced' });
    out.session_start = session;
    if (!session || session.ok === false) throw new Error('deviceStartSession 失败：' + JSON.stringify(session));
    const live = await waitFor(async () => {
      const st = await bridgeCall(page, 'deviceSessionState', session.sessionId);
      return st && st.state === 'live' ? st : null;
    }, 20000, 600);
    out.session_state_live = live;
    const frameWait = await waitFor(async () => { const b = await bridgeSnap(page); return b.frame_found && b.ready ? b : null; }, 20000, 600);
    out.embed_base = frameWait.value || (await bridgeSnap(page));
    await page.screenshot({ path: path.join(OUT, 'workspace-android-live.png') }).catch(() => undefined);
    out.control_bar = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="device-control-bar"]');
      return bar ? [...bar.querySelectorAll('button[data-testid^="device-control-"]')].map((b) => b.getAttribute('data-testid').replace('device-control-', '')) : [];
    }).catch(() => []);

    // ---------- 1. 静止窗口 fps（验证口径） ----------
    adbShell(['am', 'start', '-n', 'com.android.settings/com.android.settings.homepage.SettingsHomepageActivity']);
    await sleep(2500);
    out.fps_idle = await sampleWindow(page, session, 6000, 'idle_static_settings');

    // ---------- 2. 活跃窗口 fps：持续来回 swipe 驱动画面变化 ----------
    let swiping = true; let swipeCount = 0; const swipeErrors = [];
    const swipeLoop = (async () => {
      while (swiping) {
        try {
          const r = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'swipe', x1: 0.5, y1: swipeCount % 2 === 0 ? 0.72 : 0.32, x2: 0.5, y2: swipeCount % 2 === 0 ? 0.32 : 0.72, duration_ms: 200 });
          if (!r || r.ok === false) swipeErrors.push(r); swipeCount += 1;
        } catch (e) { swipeErrors.push(String(e && e.message || e)); }
        await sleep(120);
      }
    })();
    out.fps_active = await sampleWindow(page, session, 11000, 'active_continuous_swipe', async () => undefined);
    swiping = false; await swipeLoop;
    out.fps_active.swipe_count = swipeCount;
    out.fps_active.swipe_errors = swipeErrors.slice(0, 3);
    out.fps_active.avg_decoded_fps_ge25 = out.fps_active.avg_decoded_fps >= 25;

    // ---------- 3. rotate：在可旋转的 Chrome 页面复测（Settings 主页可能 portrait 固定方向） ----------
    adbShell(['am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main']);
    await sleep(2800);
    const rotInitSettings = adbSettingsRotation();
    const rotBefore = { health: (await healthGet(session)).body, rotation: adbRotation(), settings: adbSettingsRotation(), screen: adbScreencap('rotate-before.png'), focus: adbFocus() };
    const rotSend = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'rotate' });
    // 设备方向切换可能耗时 >2s：每 600ms 采样一轮，最多 5 轮
    const rotPoll = [];
    try {
      for (let i = 0; i < 5; i += 1) {
        await sleep(600);
        rotPoll.push({ t_ms: (i + 1) * 600, health: (await healthGet(session)).body, rotation: adbRotation(), settings: adbSettingsRotation() });
      }
      const rotAfter = { health: (await healthGet(session)).body, rotation: adbRotation(), settings: adbSettingsRotation(), screen: adbScreencap('rotate-after.png'), focus: adbFocus() };
      const rot = { send: rotSend, before: rotBefore, poll: rotPoll, after: rotAfter, changed: false, note: '' };
      const hb = rotBefore.health, ha = rotAfter.health;
      rot.changed = Boolean(hb && ha && (hb.rotation !== ha.rotation || hb.width !== ha.width || hb.height !== ha.height));
      rot.screen_dims_changed = rotBefore.screen.width !== rotAfter.screen.width || rotBefore.screen.height !== rotAfter.screen.height;
      rot.note = '在 Chrome 页面测试（Settings 主页可能强制竖屏）；rotate 后以 health rotation/宽高交换 + adb dumpsys rotation + 截屏尺寸为准；测后恢复原 user_rotation/accelerometer_rotation';
      out.rotate = rot;
    } finally {
      // 恢复设备方向设置并确认旋转回 0
      adbShell(['settings', 'put', 'system', 'user_rotation', rotInitSettings.user_rotation]);
      adbShell(['settings', 'put', 'system', 'accelerometer_rotation', rotInitSettings.accelerometer_rotation]);
      await sleep(1200);
      out.rotate_restored = { settings: adbSettingsRotation(), rotation: adbRotation(), health: (await healthGet(session)).body };
    }

    // ---------- 4. 滚轮 scroll：iframe 内鼠标滚轮 → 设备侧列表位移 ----------
    adbShell(['am', 'start', '-n', 'com.android.settings/com.android.settings.homepage.SettingsHomepageActivity']);
    await sleep(1800);
    const scrollBeforeXml = adbDumpUi();
    const scrollBefore = { screen: adbScreencap('wheel-before.png'), ui_texts: uiTexts(scrollBeforeXml, 18) };
    const wheelRes = await wheelAtIframe(page, 480);
    await sleep(1200);
    const scrollAfterXml = adbDumpUi();
    const scrollAfter = { screen: adbScreencap('wheel-after.png'), ui_texts: uiTexts(scrollAfterXml, 18) };
    // 再反向滚动一次
    const wheelRes2 = await wheelAtIframe(page, -480);
    await sleep(1200);
    const scrollBack = { screen: adbScreencap('wheel-back.png'), ui_texts: uiTexts(adbDumpUi(), 18) };
    out.wheel_scroll = {
      wheel: wheelRes, wheel2: wheelRes2,
      before: scrollBefore, after: scrollAfter, back: scrollBack,
      screen_hash_changed: scrollBefore.screen.sha256 !== scrollAfter.screen.sha256,
      ui_texts_changed: JSON.stringify(scrollBefore.ui_texts) !== JSON.stringify(scrollAfter.ui_texts),
      back_screen_hash_changed: scrollAfter.screen.sha256 !== scrollBack.screen.sha256,
    };

    // ---------- 5. 右键返回：WLAN 子页 → 右键 iframe → 回设置主页 ----------
    adbShell(['am', 'start', '-a', 'android.settings.WIFI_SETTINGS']);
    await sleep(2200);
    const backBefore = { focus: adbFocus(), screen: adbScreencap('rightclick-before.png') };
    const rightRes = await rightClickAtIframe(page);
    await sleep(1500);
    const backAfter = { focus: adbFocus(), screen: adbScreencap('rightclick-after.png') };
    out.right_click_back = {
      click: rightRes, before: backBefore, after: backAfter,
      focus_changed: backBefore.focus !== backAfter.focus,
      returned_to_settings_home: /SettingsHomepageActivity/.test(backAfter.focus),
      screen_hash_changed: backBefore.screen.sha256 !== backAfter.screen.sha256,
    };

    // ---------- 6. 中文文本输入：Chrome 地址栏 EditText + uiautomator dump oracle ----------
    adbShell(['am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main']);
    await sleep(2800);
    // 如果 Chrome 首次启动有引导页/弹窗，记录 UI
    const chromeXml0 = adbDumpUi();
    const editNode = xmlNodes(chromeXml0).find((n) => n.editable || /EditText/.test(n.cls || ''));
    out.text_input = { chrome_ui_initial: uiTexts(chromeXml0, 12), edit_node: editNode || null };
    if (editNode && editNode.bounds) {
      const m = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(editNode.bounds);
      if (m) {
        const cx = (Number(m[1]) + Number(m[3])) / 2 / 1080; const cy = (Number(m[2]) + Number(m[4])) / 2 / 2280;
        out.text_input.tap = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'tap', x: Number(cx.toFixed(4)), y: Number(cy.toFixed(4)) });
        await sleep(1000);
        const preText = adbScreencap('text-before.png');
        const cnText = '中文输入测试';
        out.text_input.send_cn = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'text', text: cnText });
        await sleep(1800);
        const xmlAfterCn = adbDumpUi();
        const cnTexts = xmlNodes(xmlAfterCn).filter((n) => (n.text || '').includes(cnText) || (n.text || '').includes('中文输入')).map((n) => ({ text: n.text, cls: n.cls, bounds: n.bounds }));
        const postText = adbScreencap('text-after-cn.png');
        out.text_input.cn = { sent: cnText, dump_matches: cnTexts, all_editable_texts: xmlNodes(xmlAfterCn).filter((n) => n.editable).map((n) => n.text), screen_hash_changed: preText.sha256 !== postText.sha256, ui_texts: uiTexts(xmlAfterCn, 16), before: preText, after: postText };
        // 对照：ASCII 追加
        const ascii = 'OPSRT';
        out.text_input.send_ascii = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'text', text: ascii });
        await sleep(1200);
        const xmlAfterAscii = adbDumpUi();
        out.text_input.ascii = { sent: ascii, dump_matches: xmlNodes(xmlAfterAscii).filter((n) => (n.text || '').includes(ascii)).map((n) => ({ text: n.text, bounds: n.bounds })) };
        out.text_input.oracle = cnTexts.length > 0 ? 'cn_landed' : (out.text_input.ascii.dump_matches.length > 0 ? 'ascii_only' : 'no_text_detected');
      }
    } else {
      out.text_input.error = 'chrome_edittext_not_found';
    }

    // 停会话（释放 phonebeam 子进程）
    await bridgeCall(page, 'deviceStopSession', session.sessionId).catch(() => undefined);
    session = null;
    await sleep(500);
  } catch (e) {
    out.fatal = String(e && e.stack || e);
    if (session && page) { try { await bridgeCall(page, 'deviceStopSession', session.sessionId); } catch { /* ignore */ } }
  }
  out.finished_at = new Date().toISOString();
  writeJson('r235-o5-android.json', out);
  try { await Promise.race([app.close().catch(() => undefined), sleep(4000)]); } catch { /* ignore */ }
  try { if (appPid) process.kill(appPid); } catch { /* ignore */ }
  try { if (appPid) execFileSync('taskkill', ['/PID', String(appPid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 }); } catch { /* ignore */ }
  await sleep(500);
  try {
    // 仅清理本次 dev Electron 派生的 phonebeam（node_modules/phonebeam），不动打包/外部 CTS
    execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='phonebeam.exe'\" | Where-Object { $_.CommandLine -like '*OPS\\desktop\\node_modules\\phonebeam*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"], { encoding: 'utf8', timeout: 10000 });
  } catch { /* ignore */ }
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  console.log('DONE', JSON.stringify({
    idle_avg_decoded_fps: out.fps_idle && out.fps_idle.avg_decoded_fps,
    active_avg_decoded_fps: out.fps_active && out.fps_active.avg_decoded_fps,
    active_avg_health_frames_fps: out.fps_active && out.fps_active.avg_health_frames_fps,
    active_ge25: out.fps_active && out.fps_active.avg_decoded_fps_ge25,
    rotate_changed: out.rotate && out.rotate.changed,
    wheel_changed: out.wheel_scroll && out.wheel_scroll.screen_hash_changed,
    right_back_home: out.right_click_back && out.right_click_back.returned_to_settings_home,
    text_oracle: out.text_input && out.text_input.oracle,
    fatal: out.fatal || null,
  }));
  process.exit(out.fatal ? 1 : 0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });