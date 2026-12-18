/**
 * DEV-DC06-RT R-4/R-5 iOS 真机复验（真机 + 真实 phonebeam，非 mock）。
 *
 * R-4：动态滑动采样 fps，双口径——phonebeam `/health` frames 增量、内嵌页 `__phoneBeam.decoded` 增量。
 * R-5：home/back/swipe/text 的「设备侧落地」oracle —— 直接读取镜像视频当前帧（canvas 取帧 PNG），
 *      前后帧哈希 + 像素平均差 + 目视截图，不用桥返回 ok 冒充落地。
 *
 * 目标：`OPS_RT_TARGET=dev`（默认，Electron + .build/bootstrap.js，前端 Vite 5173）
 *       `OPS_RT_TARGET=packaged`（打包产物 desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe）
 * 运行（cwd=renderer）：OPS_RT_ADMIN_PASSWORD=... node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r45-ios.cjs
 * 证据：docs/42-evidence/DEV-DC06-RT/evidence/r45-ios/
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
const PACKAGED_API = process.env.OPS_PKG_API || 'http://localhost:8080';
const BUSINESS_ORIGIN = 'ops-desktop://business';
const OUT = path.join(C.EVID_ROOT, 'r45-ios');
fs.mkdirSync(OUT, { recursive: true });
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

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

/** 在 embed 页内注入取帧助手：canvas 抓当前画面帧（phonebeam embed 用 <canvas> 绘制 WebCodecs 解码帧，无 <video>），
 * 并与上一次抓帧做像素平均差。 */
async function installCapture(frame) {
  return frame.evaluate(() => {
    window.__opsCap = () => {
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
          let sum = 0;
          let n = 0;
          for (let i = 0; i < data.length; i += 4) { sum += Math.abs(data[i] - prev[i]) + Math.abs(data[i + 1] - prev[i + 1]) + Math.abs(data[i + 2] - prev[i + 2]); n += 3; }
          mean = sum / n;
        }
        window.__opsPrev = new Uint8ClampedArray(data);
      } catch (e) { /* 取像素失败时仅保留 PNG */ }
      return { width: w, height: h, mean_diff: mean, dataUrl: c.toDataURL('image/png') };
    };
    return { installed: true, surface: document.querySelector('canvas') ? 'canvas' : (document.querySelector('video') ? 'video' : 'none') };
  }).catch((e) => ({ installed: false, error: String(e && e.message || e) }));
}

async function capture(frame, name) {
  const snap = await frame.evaluate(() => window.__opsCap()).catch((e) => ({ error: String(e && e.message || e) }));
  if (!snap || !snap.dataUrl) return { error: (snap && snap.error) || 'capture_failed' };
  const buf = Buffer.from(String(snap.dataUrl).split(',')[1], 'base64');
  fs.writeFileSync(path.join(OUT, `${name}.png`), buf);
  return { file: `${name}.png`, bytes: buf.length, hash: sha(buf), width: snap.width, height: snap.height, mean_diff: snap.mean_diff };
}

async function bridgeStats(frame) {
  return frame.evaluate(() => {
    const b = window.__phoneBeam || null;
    if (!b) return { error: 'no_bridge' };
    return { state: b.state, ready: b.ready, frames: b.frames, decoded: b.decoded, fps: b.fps, recvFps: b.recvFps, rotation: b.rotation };
  }).catch((e) => ({ error: String(e && e.message || e) }));
}

async function healthOf(frame, healthUrl) {
  return frame.evaluate(async (url) => {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); return { status: r.status, body: await r.json().catch(() => null) }; }
    catch (e) { return { error: String(e && e.message || e) }; }
  }, healthUrl).catch((e) => ({ error: String(e && e.message || e) }));
}

async function main() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-r45-'));
  const launchEnv = { ...process.env };
  delete launchEnv.PHONEBEAM_EXE; delete launchEnv.PHONE_BRIDGE_EXE; delete launchEnv.ELECTRON_RUN_AS_NODE;
  launchEnv.OPS_DESKTOP_DEV_URL = BASE_URL;
  const out = { started_at: new Date().toISOString(), target: TARGET, results: {} };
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
      env: launchEnv,
      timeout: 60000,
    });
  }
  const appPid = app.process().pid;
  const page = await app.firstWindow();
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
      if (ok) break;
      await sleep(500);
    }
    out.login = await page.evaluate(async (b) => (await fetch(b + '/api/v1/auth/me', { credentials: 'include' })).status, probe).catch(() => 0);
    out.settings = await bridgeCall(page, 'deviceSetSettings', { enabled: true, aiConsent: true });

    let list = null;
    for (let i = 0; i < 25; i += 1) {
      const l = await bridgeCall(page, 'deviceList');
      const devs = (l && l.devices) || [];
      if (devs.some((d) => d.platform === 'ios' && d.state === 'device')) { list = l; break; }
      await sleep(1000);
      list = l;
    }
    const ios = ((list && list.devices) || []).find((d) => d.platform === 'ios');
    out.device = ios ? { deviceKey: ios.deviceKey, platform: ios.platform, name: ios.name, state: ios.state, maskedId: ios.maskedId } : null;
    if (!ios) throw new Error('未发现 iOS 设备（state=device）');

    await page.goto(origin + '/agent/devices', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(2500);
    await page.getByTestId(`device-row-${ios.maskedId}`).click({ timeout: 12000 }).catch((e) => { out.row_click_error = String(e && e.message || e); });
    await sleep(1500);

    session = await bridgeCall(page, 'deviceStartSession', ios.deviceKey, { quality: 'balanced' });
    out.session_start = session;
    if (!session || session.ok === false) throw new Error('deviceStartSession 失败：' + JSON.stringify(session));

    let live = null;
    for (let i = 0; i < 30; i += 1) {
      const st = await bridgeCall(page, 'deviceSessionState', session.sessionId);
      if (st && st.state === 'live') { live = st; break; }
      await sleep(600);
    }
    out.session_state_live = live;

    let frame = null;
    for (let i = 0; i < 30; i += 1) {
      frame = findEmbed(page);
      if (frame) break;
      await sleep(500);
    }
    if (!frame) throw new Error('未找到内嵌投屏帧');
    out.embed_url = frame.url();
    out.capture_helper = await installCapture(frame);
    for (let i = 0; i < 25; i += 1) {
      const st = await bridgeStats(frame);
      if (st && st.ready) break;
      await sleep(500);
    }

    // ---- R-4：动态滑动 fps（双口径） ----
    const r4 = { samples: [] };
    r4.before_png = await capture(frame, 'r4-before');
    const t0 = Date.now();
    let lastH = await healthOf(frame, session.healthUrl);
    let lastB = await bridgeStats(frame);
    r4.first = { health: lastH, bridge: lastB };
    let dir = 'up';
    while (Date.now() - t0 < 11000) {
      // 交替上/下滑动：持续产生画面变化（首页翻页 / 列表滚动）
      await bridgeCall(page, 'deviceSendInput', session.sessionId, {
        type: 'swipe',
        x1: 0.5,
        y1: dir === 'up' ? 0.75 : 0.3,
        x2: 0.5,
        y2: dir === 'up' ? 0.3 : 0.75,
        duration_ms: 240,
      });
      dir = dir === 'up' ? 'down' : 'up';
      await sleep(520);
      const h = await healthOf(frame, session.healthUrl);
      const b = await bridgeStats(frame);
      const wall = Date.now() - t0;
      const hFrames = h && h.body && typeof h.body.frames === 'number' ? h.body.frames : null;
      const prevH = r4.samples.length ? r4.samples[r4.samples.length - 1].health_frames : (r4.first.health && r4.first.health.body ? r4.first.health.body.frames : null);
      const prevWall = r4.samples.length ? r4.samples[r4.samples.length - 1].wall_ms : 0;
      const prevDecoded = r4.samples.length ? r4.samples[r4.samples.length - 1].decoded : (r4.first.bridge ? r4.first.bridge.decoded : null);
      const dt = (wall - prevWall) / 1000;
      r4.samples.push({
        wall_ms: wall,
        health_frames: hFrames,
        health_fps_inst: hFrames != null && prevH != null && dt > 0 ? Number(((hFrames - prevH) / dt).toFixed(2)) : null,
        decoded: b ? b.decoded : null,
        decoded_fps_inst: b && b.decoded != null && prevDecoded != null && dt > 0 ? Number(((b.decoded - prevDecoded) / dt).toFixed(2)) : null,
        bridge_frames: b ? b.frames : null,
        bridge_state: b ? b.state : null,
      });
    }
    const dur = (Date.now() - t0) / 1000;
    const firstH = r4.first.health && r4.first.health.body ? r4.first.health.body.frames : null;
    const lastHf = r4.samples.length ? r4.samples[r4.samples.length - 1].health_frames : null;
    const firstD = r4.first.bridge ? r4.first.bridge.decoded : null;
    const lastD = r4.samples.length ? r4.samples[r4.samples.length - 1].decoded : null;
    r4.duration_s = Number(dur.toFixed(2));
    r4.health_avg_fps = firstH != null && lastHf != null ? Number(((lastHf - firstH) / dur).toFixed(2)) : null;
    r4.decoded_avg_fps = firstD != null && lastD != null ? Number(((lastD - firstD) / dur).toFixed(2)) : null;
    r4.health_last = await healthOf(frame, session.healthUrl);
    r4.after_png = await capture(frame, 'r4-after');
    r4.verdict = {
      health_ge25: r4.health_avg_fps != null && r4.health_avg_fps >= 25,
      decoded_ge25: r4.decoded_avg_fps != null && r4.decoded_avg_fps >= 25,
    };
    out.results.r4 = r4;

    // ---- R-5：设备侧落地 oracle（镜像帧取图判别） ----
    const r5 = { steps: {} };
    await capture(frame, 'r5-reset'); // 建立像素基线
    await sleep(600);

    const step = async (name, action, waitMs = 1600, pngName) => {
      const before = await capture(frame, `${pngName}-before`);
      const call = action ? await action() : null;
      await sleep(waitMs);
      const after = await capture(frame, `${pngName}-after`);
      return {
        call,
        before,
        after,
        screen_changed: Boolean(before.hash && after.hash && before.hash !== after.hash),
        mean_diff: after.mean_diff == null ? null : Number(Number(after.mean_diff).toFixed(3)),
      };
    };

    // 顺序：先 swipe（在当前 App 页滚动）→ back（返回上一级）→ home（回桌面）。
    r5.steps.swipe = await step('swipe', () => bridgeCall(page, 'deviceSendInput', session.sessionId, {
      type: 'swipe', x1: 0.5, y1: 0.72, x2: 0.5, y2: 0.28, duration_ms: 260,
    }), 1600, 'r5-swipe');
    r5.steps.back = await step('back', () => bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'back' }), 1600, 'r5-back');
    r5.steps.home = await step('home', () => bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'home' }), 1800, 'r5-home');
    // 文本落字 oracle 单独用 rt-r5-ios-text.cjs 采集（iOS 首页/Dock 布局会变，盲点坐标不稳定），
    // 结论见 evidence/r45-ios/text-oracle/（ASCII 落字、中文不落字）。这里只标注引用，不重复盲点。
    r5.text_oracle_ref = 'evidence/r45-ios/text-oracle/text-oracle.json';
    out.results.r5 = r5;

    out.health_final = await healthOf(frame, session.healthUrl);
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
    fs.writeFileSync(path.join(OUT, 'r45-ios-' + TARGET + '.json'), JSON.stringify(C.sanitize(out), null, 2) + '\n', 'utf8');
    console.log('DONE ' + JSON.stringify({
      fatal: out.fatal || null,
      target: TARGET,
      device: out.device && out.device.maskedId,
      r4: out.results.r4 && { health_fps: out.results.r4.health_avg_fps, decoded_fps: out.results.r4.decoded_avg_fps, v: out.results.r4.verdict },
      r5: out.results.r5 && Object.fromEntries(Object.entries(out.results.r5.steps).map(([k, v]) => [k, { ok: v.call && v.call.ok, changed: v.screen_changed, diff: v.mean_diff }])),
    }));
  }
  process.exit(out.fatal ? 1 : 0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });
