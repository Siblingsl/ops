/**
 * DEV-DC06-RT R-5 iOS 反控验收（真机 + 真实 phonebeam 打包态，非 mock）。
 *
 * 背景（第七轮根因结论）：
 *  - phonebeam iOS `key back` = 左边缘手势 swipe（src/ios.rs: `"back" => swipe_hid(0.004,0.5 → 0.6,0.5, 200ms)`）。
 *  - 第四轮 `rt-r45-ios.cjs` 的 back 步骤是在 **iOS 桌面** 上发出的（上一步 swipe 后回到桌面），没有可返回的导航栈，
 *    mean_diff 0.621 是“无返回栈所以无变化”，不是 back 无效；`rt-r5-ios-back.cjs` 走的是照片小组件 peek（横向滑动被
 *    照片 pager 消费）；Safari 网页视图对 HID 左边缘手势不触发系统返回（iOS 26/27 行为），均非 OPS/phonebeam 缺陷。
 *  - 在标准 UIKit push 导航（设置 → 电池）实测 `key back` 生效：电池页 → 设置主列表。
 *
 * 本脚本在打包态逐项采设备侧 oracle（镜像帧取图 PNG + 像素平均差 + 目视截图）：
 *   tap（点「电池」行 → 电池页）、swipe（电池页滚动）、back（电池页 → 设置主列表）、
 *   home（→ iOS 桌面）、recents（→ 多任务切换器）、
 *   控制条显隐（iOS 隐藏 rotate/mute/notifications/quick_settings，显示 wake/keyboard/paste）、
 *   iOS rotate → device_action_not_supported（工具/桥拒绝）。
 *   文本落字 oracle 由 dev/rt-r5-ios-text.cjs 采集（evidence/r45-ios/text-oracle/，ASCII 落字 / 中文不落字）。
 *
 * 隐私遮罩：设置主列表截图含账号名/头像与 Wi-Fi 名，落盘前用白底矩形遮盖（mask 记录在 JSON，不改像素以外的任何数值）。
 * 运行（cwd=renderer）：
 *   $env:OPS_RT_TARGET='packaged'; $env:OPS_RT_ADMIN_PASSWORD='...';
 *   node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r5-ios-control.cjs
 * 证据输出：docs/42-evidence/DEV-DC06-RT/evidence/r5-ios-control/
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkdtemp } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, DESKTOP, sleep, requirePlaywright } = C;

const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';
const TARGET = process.env.OPS_RT_TARGET === 'packaged' ? 'packaged' : 'dev';
const PACKAGED_EXE = path.join(DESKTOP, 'out', 'OPS Desktop-win32-x64', 'OPS Desktop.exe');
const PACKAGED_RES = path.join(DESKTOP, 'out', 'OPS Desktop-win32-x64', 'resources');
const PACKAGED_API = process.env.OPS_PKG_API || 'http://localhost:8080';
const BUSINESS_ORIGIN = 'ops-desktop://business';
const OUT = path.join(C.EVID_ROOT, 'r5-ios-control');
fs.mkdirSync(OUT, { recursive: true });
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
function fileSha256(p) { try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase(); } catch { return null; } }
function fingerprints() {
  const out = {};
  const exe = PACKAGED_EXE, asar = path.join(PACKAGED_RES, 'app.asar'), pb = path.join(PACKAGED_RES, 'app.asar.unpacked', 'node_modules', 'phonebeam', 'npm', 'bin', 'phonebeam.exe');
  for (const [k, p] of [['exe', exe], ['app_asar', asar], ['phonebeam_exe', pb]]) {
    try { const st = fs.statSync(p); out[k] = { path: p, bytes: st.size, sha256: fileSha256(p) }; } catch { out[k] = { path: p, missing: true }; }
  }
  return out;
}

async function bridgeCall(page, method, ...args) {
  return page.evaluate(async ({ method, args }) => {
    const api = window.opsDesktopUI;
    if (!api || typeof api[method] !== 'function') return { ok: false, code: 'bridge_missing' };
    return api[method](...args);
  }, { method, args });
}

function findEmbed(page) {
  return page.frames().find((f) => f.url() !== page.url() && /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(f.url()));
}

async function installCapture() {
  // 在 embed frame 内注入：raw 像素平均差（与上一帧比）+ 可选白底遮罩（仅影响落盘 PNG，不影响 mean_diff）。
  const f = findEmbed(pageObj);
  if (!f) return { installed: false, error: 'no_embed_frame' };
  return f.evaluate(() => {
    window.__opsCap = (masks) => {
      const src = document.querySelector('canvas') || document.querySelector('video');
      if (!src) return { error: 'no_surface' };
      const w = src.width || src.videoWidth || 0;
      const h = src.height || src.videoHeight || 0;
      if (!w || !h) return { error: 'zero_size' };
      let c = window.__opsCv;
      if (!c) c = window.__opsCv = document.createElement('canvas');
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; window.__opsPrev = null; }
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(src, 0, 0, w, h);
      let mean = null;
      try {
        const data = ctx.getImageData(0, 0, w, h).data;
        const prev = window.__opsPrev;
        if (prev && prev.length === data.length) {
          let sum = 0; let n = 0;
          for (let i = 0; i < data.length; i += 4) { sum += Math.abs(data[i] - prev[i]) + Math.abs(data[i + 1] - prev[i + 1]) + Math.abs(data[i + 2] - prev[i + 2]); n += 3; }
          mean = sum / n;
        }
        window.__opsPrev = new Uint8ClampedArray(data);
      } catch (e) { /* 取像素失败时仅保留 PNG */ }
      const applied = [];
      if (Array.isArray(masks)) {
        for (const m of masks) {
          if (!Array.isArray(m) || m.length !== 4) continue;
          const x = Math.round(m[0] * w), y = Math.round(m[1] * h);
          const rw = Math.round((m[2] - m[0]) * w), rh = Math.round((m[3] - m[1]) * h);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(x, y, rw, rh);
          applied.push(m);
        }
      }
      return { width: w, height: h, mean_diff: mean, masks: applied, dataUrl: c.toDataURL('image/png') };
    };
    return { installed: true, surface: document.querySelector('canvas') ? 'canvas' : (document.querySelector('video') ? 'video' : 'none') };
  }).catch((e) => ({ installed: false, error: String(e && e.message || e) }));
}

async function capture(name, masks) {
  const f = findEmbed(pageObj);
  if (!f) return { error: 'no_embed_frame' };
  const snap = await f.evaluate((m) => (window.__opsCap ? window.__opsCap(m) : { error: 'no_cap_helper' }), masks || null).catch((e) => ({ error: String(e && e.message || e) }));
  if (!snap || !snap.dataUrl) return { error: (snap && snap.error) || 'capture_failed' };
  const buf = Buffer.from(String(snap.dataUrl).split(',')[1], 'base64');
  fs.writeFileSync(path.join(OUT, `${name}.png`), buf);
  const r = { file: `${name}.png`, bytes: buf.length, hash: sha(buf), width: snap.width, height: snap.height, mean_diff: snap.mean_diff == null ? null : Number(Number(snap.mean_diff).toFixed(3)) };
  if (snap.masks && snap.masks.length) r.masks = snap.masks;
  return r;
}

let pageObj = null;

async function main() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-r5ctl-'));
  const launchEnv = { ...process.env };
  delete launchEnv.PHONEBEAM_EXE; delete launchEnv.PHONE_BRIDGE_EXE; delete launchEnv.ELECTRON_RUN_AS_NODE;
  launchEnv.OPS_DESKTOP_DEV_URL = BASE_URL;
  const out = { started_at: new Date().toISOString(), target: TARGET, results: {} };
  out.fingerprints = fingerprints();
  let app;
  if (TARGET === 'packaged') {
    launchEnv.OPS_DESKTOP_ALLOW_LOCAL_API = '1';
    launchEnv.OPS_DESKTOP_DEV_URL = PACKAGED_API;
    app = await _electron.launch({ executablePath: PACKAGED_EXE, args: [`--user-data-dir=${profile}`], env: launchEnv, timeout: 90000 });
    out.exe = PACKAGED_EXE;
  } else {
    app = await _electron.launch({
      executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'),
      args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`],
      env: launchEnv, timeout: 60000,
    });
  }
  const appPid = app.process().pid;
  const page = await app.firstWindow();
  pageObj = page;
  let session = null;
  try {
    await page.waitForURL(/^(ops-desktop|https?):\/\//, { timeout: 30000 }).catch(() => undefined);
    const origin = TARGET === 'packaged' ? BUSINESS_ORIGIN : BASE_URL;
    await page.goto(origin + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
    await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    const probe = TARGET === 'packaged' ? PACKAGED_API : BASE_URL;
    for (let i = 0; i < 40; i += 1) {
      const ok = await page.evaluate(async (b) => (await fetch(b + '/api/v1/auth/me', { credentials: 'include' })).status === 200, probe).catch(() => false);
      if (ok) break; await sleep(500);
    }
    out.login = await page.evaluate(async (b) => (await fetch(b + '/api/v1/auth/me', { credentials: 'include' })).status, probe).catch(() => 0);
    out.settings = await bridgeCall(page, 'deviceSetSettings', { enabled: true, aiConsent: true });
    let list = null;
    for (let i = 0; i < 25; i += 1) {
      const l = await bridgeCall(page, 'deviceList');
      const devs = (l && l.devices) || [];
      if (devs.some((d) => d.platform === 'ios' && d.state === 'device')) { list = l; break; }
      await sleep(1000); list = l;
    }
    const ios = ((list && list.devices) || []).find((d) => d.platform === 'ios');
    out.device = ios ? { deviceKey: ios.deviceKey, platform: ios.platform, name: ios.name, state: ios.state, maskedId: ios.maskedId } : null;
    if (!ios) throw new Error('未发现 iOS 设备（state=device）');

    await page.goto(origin + '/agent/devices', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(2500);
    await page.getByTestId(`device-row-${ios.maskedId}`).click({ timeout: 12000 }).catch((e) => { out.row_click_error = String(e && e.message || e); });
    await sleep(1500);
    session = await bridgeCall(page, 'deviceStartSession', ios.deviceKey, { quality: 'balanced' });
    out.session_start = session && { ok: session.ok, platform: session.platform, embedMode: session.embedMode, embedUrl: session.embedUrl };
    if (!session || session.ok === false) throw new Error('deviceStartSession 失败：' + JSON.stringify(session));
    let live = null;
    for (let i = 0; i < 30; i += 1) { const st = await bridgeCall(page, 'deviceSessionState', session.sessionId); if (st && st.state === 'live') { live = st; break; } await sleep(600); }
    out.session_state_live = live;
    for (let i = 0; i < 30; i += 1) { if (findEmbed(page)) break; await sleep(500); }
    out.capture_helper = await installCapture();
    for (let i = 0; i < 25; i += 1) {
      const f = findEmbed(page);
      const ready = f ? await f.evaluate(() => Boolean(window.__phoneBeam && window.__phoneBeam.ready)).catch(() => false) : false;
      if (ready) break; await sleep(500);
    }
    await sleep(800);

    // 控制条可见性（iOS：隐藏 mute/rotate/notifications/quick_settings；显示 wake/keyboard/paste）
    out.control_bar = await page.evaluate(() => {
      const ids = Array.from(document.querySelectorAll('[data-testid^="device-control-"]')).map((el) => el.getAttribute('data-testid'));
      const keys = Array.from(new Set(ids.filter((i) => i && i !== 'device-control-bar' && !/state|detail/.test(i)))).map((i) => i.replace('device-control-', ''));
      return { keys, rotate_visible: keys.includes('rotate'), wake_visible: keys.includes('wake'), keyboard_visible: keys.includes('keyboard'), paste_visible: keys.includes('paste') };
    }).catch((e) => ({ error: String(e && e.message || e) }));
    // iOS rotate → 桥/工具拒绝 device_action_not_supported
    out.rotate_call = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'rotate' });
    await sleep(400);

    const step = async (name, action, waitMs = 2200, masks = null) => {
      const before = await capture(`${name}-before`, masks && masks.before);
      const call = action ? await action() : null;
      await sleep(waitMs);
      const after = await capture(`${name}-after`, masks && masks.after);
      return {
        call,
        before,
        after,
        screen_changed: Boolean(before.hash && after.hash && before.hash !== after.hash),
        mean_diff: after.mean_diff == null ? null : Number(Number(after.mean_diff).toFixed(3)),
      };
    };
    const send = (action) => bridgeCall(page, 'deviceSendInput', session.sessionId, action);
    // 隐私遮罩：设置主列表（账号名/头像 + Wi-Fi 名）与 iOS 桌面（照片小组件的个人照片）。
    const ROOT_MASKS = [[0.02, 0.105, 0.98, 0.255], [0.55, 0.44, 0.96, 0.53]];
    const HOME_MASKS = [[0.51, 0.085, 0.985, 0.275]];

    // 0) 回桌面（前置）
    await send({ type: 'key', name: 'home' });
    await sleep(1800);
    const r5 = { steps: {}, control_bar: out.control_bar, rotate_call: out.rotate_call, mask_rects_note: '设置主列表截图落盘前用白底矩形遮住账号名/头像与 Wi-Fi 名；mean_diff 用遮罩前像素计算' };

    // 1) Spotlight「搜索」入口 → 设置 App（tap）
    r5.steps.open_settings = await step('r5c-01-open-settings', async () => {
      await send({ type: 'tap', x: 0.50, y: 0.83 });   // 搜索 pill
      await sleep(2000);
      const r = await send({ type: 'tap', x: 0.16, y: 0.145 }); // Siri 建议里的「设置」图标
      await sleep(2600);
      return r;
    }, 400, { before: HOME_MASKS, after: ROOT_MASKS });

    // 2) tap：设置主列表 → 点「电池」行 → 电池页
    r5.steps.tap_battery = await step('r5c-02-tap-battery', () => send({ type: 'tap', x: 0.35, y: 0.72 }), 2600, { before: ROOT_MASKS });

    // 3) swipe：电池页上滑滚动
    r5.steps.swipe_scroll = await step('r5c-03-swipe-scroll', () => send({ type: 'swipe', x1: 0.5, y1: 0.70, x2: 0.5, y2: 0.35, duration_ms: 300 }), 1800);

    // 4) back：电池页 → key back（左边缘手势）→ 设置主列表
    r5.steps.back_to_settings = await step('r5c-04-back', () => send({ type: 'key', name: 'back' }), 2600, { after: ROOT_MASKS });

    // 5) home：设置 → iOS 桌面
    r5.steps.home = await step('r5c-05-home', () => send({ type: 'key', name: 'home' }), 2000, { before: ROOT_MASKS, after: HOME_MASKS });

    // 6) recents：多任务切换器（双击 Home）；卡片预览里含设置主列表的账号/头像与 Wi-Fi 名 → 遮罩
    const RECENTS_MASKS = [[0.02, 0.25, 0.98, 0.345], [0.55, 0.45, 0.98, 0.51]];
    r5.steps.recents = await step('r5c-06-recents', () => send({ type: 'key', name: 'recents' }), 2400, { before: HOME_MASKS, after: RECENTS_MASKS });

    // 收尾：回桌面
    await send({ type: 'key', name: 'home' });
    await sleep(1200);

    // oracle 判定（阈值：屏变 >= 8.0 且 hash 变化；tap/back/home/recents/swipe 同口径）
    const changed = (s) => Boolean(s && s.screen_changed && s.mean_diff != null && s.mean_diff >= 8);
    r5.verdict = {
      open_settings_changed: changed(r5.steps.open_settings),
      tap_changed: changed(r5.steps.tap_battery),
      swipe_changed: changed(r5.steps.swipe_scroll),
      back_changed: changed(r5.steps.back_to_settings),
      home_changed: changed(r5.steps.home),
      recents_changed: changed(r5.steps.recents),
      rotate_hidden: out.control_bar && out.control_bar.rotate_visible === false,
      rotate_rejected: out.rotate_call && out.rotate_call.ok === false && out.rotate_call.code === 'device_action_not_supported',
    };
    r5.verdict.all_pass = Object.values(r5.verdict).every(Boolean);
    r5.text_oracle_ref = 'evidence/r45-ios/text-oracle/text-oracle.json（rt-r5-ios-text.cjs：ASCII 落字 / 中文不落字）';
    out.results.r5 = r5;
  } catch (e) {
    out.fatal = String(e && e.stack || e);
  } finally {
    try { if (session && session.ok !== false) await bridgeCall(page, 'deviceStopSession', session.sessionId); } catch { /* ignore */ }
    await sleep(800);
    try { await Promise.race([app.close(), sleep(6000)]); } catch { /* ignore */ }
    try { if (appPid) spawnSync('taskkill', ['/PID', String(appPid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 }); } catch { /* ignore */ }
    await sleep(600);
    try {
      spawnSync('powershell', ['-NoProfile', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='phonebeam.exe'\" | Where-Object { $_.CommandLine -match 'OPS\\\\desktop' -or $_.CommandLine -match 'app.asar.unpacked' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"],
        { stdio: 'ignore', timeout: 12000 });
    } catch { /* ignore */ }
    fs.writeFileSync(path.join(OUT, 'r5-ios-control-' + TARGET + '.json'), JSON.stringify(C.sanitize(out), null, 2) + '\n', 'utf8');
    console.log('DONE ' + JSON.stringify({
      fatal: out.fatal || null, target: TARGET, device: out.device && out.device.maskedId,
      control_bar: out.control_bar, rotate_call: out.rotate_call,
      verdict: out.results.r5 && out.results.r5.verdict,
      steps: out.results.r5 && Object.fromEntries(Object.entries(out.results.r5.steps).map(([k, v]) => [k, { ok: v.call && v.call.ok, changed: v.screen_changed, diff: v.mean_diff }])),
    }));
  }
  process.exit(out.fatal ? 1 : 0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });