/**
 * DEV-DC06-RT 真机验收 harness（docs/45 §10.6，修复后复测版）。
 *
 * 真实 Electron 主进程 + 真实 phonebeam 运行时 + 物理 Android/iPhone。
 * 不设置 PHONEBEAM_EXE 夹具；运行时由 desktop/node_modules/phonebeam 默认解析。
 *
 * 前置（不要 kill/重启）：
 *  - 后端 API http://127.0.0.1:8080（OPS_DEV=1，device_connector 特性位开，平台开关开）
 *  - Vite http://localhost:5173（代理 /api → 8080）
 *
 * 运行：
 *   $env:OPS_RT_ADMIN_PASSWORD='<本地超管口令>'
 *   cd F:\code\project\OPS\renderer
 *   node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-electron.cjs
 *
 * 产出：evidence/ 下 R1/R2/R3/R4/R5/R8/R10/R11 对应截图、脱敏 JSON、命令输出。
 * 本脚本不修改业务源码、不做 git 提交；发现的缺陷只记录在 README。
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const C = require('./rt-common.cjs');

const { BASE_URL, API_BASE, DESKTOP, writeJson, writeText, phonebeamProcesses, sleep, requirePlaywright } = C;

const ADB = process.env.ADB_PATH || 'F:\\environment\\ToolEnvironment\\adb\\platform-tools-latest-windows\\platform-tools\\adb.exe';
const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';

/** 各 R 项结论汇总（最后写 README 引用）。 */
const report = { started_at: new Date().toISOString(), phases: {}, blockers: [], defects: [] };

function record(phase, data) {
  report.phases[phase] = { ...(report.phases[phase] || {}), ...data, recorded_at: new Date().toISOString() };
  writeJson('logs', `rt-report-${phase}.json`, report.phases[phase]);
}

// ---------- adb 独立 oracle（仅 Android） ----------

function adbShell(args) {
  try {
    return execFileSync(ADB, ['shell', ...args], { encoding: 'utf8', timeout: 8000 }).trim();
  } catch (error) {
    return `adb 调用失败：${error && error.message || error}`;
  }
}

function adbFocus() {
  const out = adbShell(['dumpsys', 'window']);
  return out.split(/\r?\n/).filter((l) => l.includes('mCurrentFocus') || l.includes('mFocusedApp')).map((l) => l.trim()).join(' | ') || 'no focus line';
}

function adbResumedActivity() {
  const out = adbShell(['dumpsys', 'activity', 'activities']);
  const line = out.split(/\r?\n/).find((l) => l.includes('ResumedActivity'));
  return line ? line.trim() : 'no ResumedActivity line';
}

function adbScreenHash() {
  try {
    const r = spawnSync(ADB, ['exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 8000 });
    if (r.status !== 0 || !r.stdout || !r.stdout.length) {
      return `adb 截图失败：${(r.stderr || '').toString().slice(0, 120)}`;
    }
    return crypto.createHash('sha256').update(r.stdout).digest('hex').slice(0, 16);
  } catch (error) {
    return `adb 截图失败：${error && error.message || error}`;
  }
}

// ---------- 桥 / API ----------

async function bridgeCall(page, method, ...args) {
  return page.evaluate(
    async ({ method, args }) => {
      const api = window.opsDesktopUI;
      if (!api || typeof api[method] !== 'function') return { ok: false, code: 'bridge_missing', message: `opsDesktopUI.${method} 不可用` };
      return api[method](...args);
    },
    { method, args },
  );
}

async function apiCall(page, method, apiPath, body) {
  return page.evaluate(
    async ({ method, apiPath, body }) => {
      const me = await fetch('/api/v1/auth/me').then((r) => r.json()).catch(() => ({}));
      const headers = { 'Content-Type': 'application/json' };
      if (me.csrf_token) headers['X-CSRF-Token'] = me.csrf_token;
      const res = await fetch('/api/v1' + apiPath, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    { method, apiPath, body },
  );
}

// ---------- 投屏会话观测 ----------

/** Node 侧直连会话 /health（不依赖内嵌帧能否加载），返回原始计数与状态。 */
async function nodeFetchHealth(healthUrl) {
  try {
    const r = await fetch(healthUrl, { signal: AbortSignal.timeout(4000) });
    const body = await r.json().catch(() => null);
    return { status: r.status, ok: r.ok, body };
  } catch (error) {
    return { status: 0, ok: false, error: String(error && error.message || error) };
  }
}

/** 内嵌帧 / 页面 DOM 观测：帧列表、iframe 内 canvas/video、桥接对象是否可读。 */
function embedObservation(page) {
  const main = page.url();
  const frames = page.frames().map((f) => f.url());
  const embedFrame = page.frames().find((f) => f.url() !== main && /^https?:\/\/127\.0\.0\.1:\d+/.test(f.url()));
  const dom = page.evaluate(() => {
    const f = document.querySelector('iframe.device-embed-iframe');
    if (!f) return { iframe: false };
    let inner = null;
    try {
      const d = f.contentDocument;
      if (d) inner = {
        url: d.URL,
        canvas: d.querySelectorAll('canvas').length,
        video: d.querySelectorAll('video').length,
        title: d.title || '',
        readyState: d.readyState,
      };
    } catch (e) {
      inner = { access: 'SecurityError', msg: String(e) };
    }
    return { iframe: true, src: f.getAttribute('src'), inner };
  });
  let bridge = null;
  if (embedFrame) {
    bridge = embedFrame.evaluate(() => {
      const b = window.__phoneBeam || window.__phoneBridge || null;
      return b ? { hasBridge: true, state: b.state, ready: b.ready, frames: b.frames, decoded: b.decoded, fps: b.fps, rotation: b.rotation, codec: b.codec, error: b.error || null } : { hasBridge: false };
    }).catch((error) => ({ hasBridge: false, error: String(error && error.message || error) }));
  }
  return Promise.resolve(dom).then((domInfo) => ({
    frames,
    embed_frame_found: Boolean(embedFrame),
    dom: domInfo,
    bridge,
  }));
}

/** 对会话做 N 秒出帧抽样：每秒 Node 侧取 /health，记录 frames/state/尺寸/旋转/codec，并按 frames 增量估 fps。 */
async function sampleMirror(page, session, seconds) {
  const samples = [];
  const started = Date.now();
  let prev = null;
  while (Date.now() - started < seconds * 1000) {
    const health = await nodeFetchHealth(session.healthUrl);
    const b = health.body || {};
    const framesNow = Number(b.frames) || 0;
    const fps = prev ? Math.round(((framesNow - prev.frames) / Math.max(1, (Date.now() - prev.at) / 1000)) * 10) / 10 : 0;
    samples.push({
      at_ms: Date.now() - started,
      health_status: health.status,
      state: b.state ?? null,
      frames: framesNow,
      keyframes: b.keyframes ?? null,
      width: b.width ?? null,
      height: b.height ?? null,
      rotation: b.rotation ?? null,
      codec: b.codec ?? null,
      mime: b.mime ?? null,
      error: b.error ?? null,
      fps_estimated: fps,
    });
    prev = { frames: framesNow, at: Date.now() };
    await sleep(1000);
  }
  const fpsSeries = samples.map((s) => s.fps_estimated);
  const avg = (arr) => arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : 0;
  const last = samples[samples.length - 1] || {};
  return {
    sampled_seconds: seconds,
    samples,
    summary: {
      states: [...new Set(samples.map((s) => s.state || 'unknown'))],
      avg_fps_estimated: avg(fpsSeries),
      last_fps_estimated: last.fps_estimated ?? 0,
      total_frames: last.frames ?? 0,
      last_size: last.width && last.height ? `${last.width}x${last.height}` : null,
      last_rotation: last.rotation ?? null,
      last_codec: last.codec ?? null,
      frame_found: samples.length > 0,
    },
  };
}

async function selectWorkspaceRow(page, row) {
  await page.getByTestId(`device-row-${row.maskedId}`).click({ timeout: 10000 });
  await sleep(1200);
}

async function waitSessionLive(page, sessionId, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const res = await bridgeCall(page, 'deviceSessionState', sessionId);
    last = res && res.ok !== false ? res : { state: 'error', error: res && res.message };
    if (last && (last.state === 'live' || last.state === 'disconnected' || last.state === 'ended')) return last;
    await sleep(700);
  }
  return last || { state: 'timeout' };
}

async function main() {
  const { _electron } = requirePlaywright();
  let app;
  let page;
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-electron-'));
  const evidenceDir = C.EVID_ROOT;
  fs.mkdirSync(evidenceDir, { recursive: true });

  try {
    // ---- 启动真实 Electron（不注入夹具）----
    const launchEnv = { ...process.env };
    delete launchEnv.PHONEBEAM_EXE;
    delete launchEnv.PHONE_BRIDGE_EXE;
    delete launchEnv.ELECTRON_RUN_AS_NODE;
    launchEnv.OPS_DESKTOP_DEV_URL = BASE_URL;

    app = await _electron.launch({
      executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'),
      args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`],
      env: launchEnv,
      timeout: 60000,
    });
    report.electron_pid = app.process().pid;
    page = await app.firstWindow();
    await page.waitForURL(/^https?:\/\//, { timeout: 30000 }).catch(() => undefined);

    // ---- 登录 ----
    if (!ADMIN_PASS) throw new Error('未设置 OPS_RT_ADMIN_PASSWORD，无法登录');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
        break;
      } catch (error) {
        if (attempt >= 2 || !/ERR_ABORTED|Timeout/i.test(String(error))) throw error;
        await sleep(500);
      }
    }
    await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
    await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForFunction(async () => (await fetch('/api/v1/auth/me')).status === 200, { timeout: 20000 });
    record('boot', { login: 'ok', electron_pid: report.electron_pid, base_url: BASE_URL });

    const settingsRes = await bridgeCall(page, 'deviceSetSettings', { enabled: true, aiConsent: true });
    record('boot', { local_settings: settingsRes });
    await sleep(1500);

    // ================= R-1 设备发现 =================
    await page.goto(BASE_URL + '/settings/local/devices', { waitUntil: 'domcontentloaded' });
    await sleep(1500);
    await page.screenshot({ path: path.join(evidenceDir, 'r1-discovery', 'settings-page.png'), fullPage: true }).catch(() => undefined);
    const settingsList = await bridgeCall(page, 'deviceList');
    const settingsRuntime = await bridgeCall(page, 'deviceRuntimeStatus', false);

    await page.goto(BASE_URL + '/agent/devices', { waitUntil: 'domcontentloaded' });
    await sleep(1800);
    await page.screenshot({ path: path.join(evidenceDir, 'r1-discovery', 'workspace-page.png'), fullPage: true }).catch(() => undefined);
    const workspaceList = await bridgeCall(page, 'deviceList');
    const serverDevices = await apiCall(page, 'GET', '/agent/devices');

    const rows = (workspaceList && workspaceList.ok ? workspaceList.devices : []).map((d) => ({
      deviceKey: d.deviceKey, platform: d.platform, name: d.name, state: d.state,
      connection: d.connection, maskedId: d.maskedId, online: d.state !== 'offline' && d.state !== 'unknown',
    }));
    const serverRows = (serverDevices && serverDevices.body && serverDevices.body.devices) || [];
    const r1 = {
      settings_page: { ok: settingsList && settingsList.ok, count: (settingsList && settingsList.devices || []).length, runtime: settingsRuntime },
      workspace_page: { ok: workspaceList && workspaceList.ok, rows },
      server_devices: { status: serverDevices && serverDevices.status, count: serverRows.length, rows: serverRows },
      screenshot: ['settings-page.png', 'workspace-page.png'],
    };
    const hasAndroid = rows.some((r) => r.platform === 'android');
    const hasIos = rows.some((r) => r.platform === 'ios');
    r1.verdict = { android: hasAndroid, ios: hasIos, server_android: serverRows.some((s) => s.platform === 'android'), server_ios: serverRows.some((s) => s.platform === 'ios'), pass: hasAndroid && hasIos };
    writeJson('r1-discovery', 'r1-device-discovery.json', r1);
    record('r1', r1);

    const androidRow = rows.find((r) => r.platform === 'android');
    const iosRow = rows.find((r) => r.platform === 'ios');

    // ================= R-2 Android 投屏 =================
    if (androidRow) {
      try {
        await selectWorkspaceRow(page, androidRow);
        const start = await bridgeCall(page, 'deviceStartSession', androidRow.deviceKey, { quality: 'balanced' });
        if (start && start.ok !== false) {
          const state = await waitSessionLive(page, start.sessionId);
          // 健康基线（Node 侧直连）
          const healthBase = await nodeFetchHealth(start.healthUrl);
          const mirror = await sampleMirror(page, start, 12);
          // 旋转/方向复测：先记基线，发 rotate，再记对比
          const rotateBefore = mirror.summary.last_size;
          const rotateRes = await bridgeCall(page, 'deviceSendInput', start.sessionId, { type: 'key', name: 'rotate' });
          await sleep(1200);
          const rotateAfter = await nodeFetchHealth(start.healthUrl);
          const observation = await embedObservation(page);
          await page.screenshot({ path: path.join(evidenceDir, 'r2-android-mirror', 'android-live.png'), fullPage: false }).catch(() => undefined);
          writeJson('r2-android-mirror', 'r2-android-mirror.json', {
            device: androidRow, start, state,
            health_base: healthBase,
            mirror,
            rotate: { before_size: rotateBefore, send_result: rotateRes, after: rotateAfter.body, after_status: rotateAfter.status },
            embed: observation,
          });
          record('r2', { device: androidRow, state, mirror_summary: mirror.summary, embed: observation });
        } else {
          writeJson('r2-android-mirror', 'r2-android-mirror.json', { device: androidRow, start, verdict: 'session_start_failed' });
          record('r2', { device: androidRow, start, verdict: 'session_start_failed' });
        }
      } catch (error) {
        writeText('r2-android-mirror', 'r2-android-error.txt', `R-2 异常：${error && error.stack || error}`);
        record('r2', { error: String(error && error.message || error) });
      }
    } else {
      record('r2', { verdict: 'blocked', reason: '工作区未列出 Android 真机' });
    }

    // ================= R-3 Android 反控（adb 独立 oracle） =================
    if (androidRow) {
      try {
        let session = await bridgeCall(page, 'deviceStartSession', androidRow.deviceKey, { quality: 'balanced' });
        if (session && session.ok !== false) await waitSessionLive(page, session.sessionId);

        // 先把前台切到设置页，作为反控对照基线
        adbShell(['am', 'start', '-a', 'android.settings.SETTINGS']);
        await sleep(1800);
        const baseline = { focus: adbFocus(), resumed: adbResumedActivity(), screen_hash: adbScreenHash() };
        const actions = [];

        const homeRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'home' });
        await sleep(1300);
        actions.push({ action: 'home', result: homeRes, focus_after: adbFocus(), resumed_after: adbResumedActivity(), hash_after: adbScreenHash() });
        await page.screenshot({ path: path.join(evidenceDir, 'r3-android-control', '01-home.png') }).catch(() => undefined);

        const recentsRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'recents' });
        await sleep(1300);
        actions.push({ action: 'recents', result: recentsRes, focus_after: adbFocus(), resumed_after: adbResumedActivity(), hash_after: adbScreenHash() });
        await page.screenshot({ path: path.join(evidenceDir, 'r3-android-control', '02-recents.png') }).catch(() => undefined);

        const backRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'back' });
        await sleep(1100);
        actions.push({ action: 'back', result: backRes, focus_after: adbFocus(), resumed_after: adbResumedActivity(), hash_after: adbScreenHash() });
        await page.screenshot({ path: path.join(evidenceDir, 'r3-android-control', '03-back.png') }).catch(() => undefined);

        const volUp = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'volume_up' });
        await sleep(500);
        const volDown = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'volume_down' });
        actions.push({ action: 'volume_up', result: volUp }, { action: 'volume_down', result: volDown });

        // 点按（归一化坐标），前后截图哈希对比
        const hashTapBefore = adbScreenHash();
        const tapRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'tap', x: 0.5, y: 0.5 });
        await sleep(1100);
        actions.push({ action: 'tap', result: tapRes, hash_before: hashTapBefore, hash_after: adbScreenHash(), focus_after: adbFocus() });
        await page.screenshot({ path: path.join(evidenceDir, 'r3-android-control', '04-tap.png') }).catch(() => undefined);

        // 滑动
        const hashSwipeBefore = adbScreenHash();
        const swipeRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'swipe', x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.3, duration_ms: 300 });
        await sleep(1100);
        actions.push({ action: 'swipe', result: swipeRes, hash_before: hashSwipeBefore, hash_after: adbScreenHash(), focus_after: adbFocus() });
        await page.screenshot({ path: path.join(evidenceDir, 'r3-android-control', '05-swipe.png') }).catch(() => undefined);

        // 文本：best-effort。先发文本，再 uiautomator dump 核对是否出现目标串；无聚焦可编辑框则如实记未验证。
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

        writeJson('r3-android-control', 'r3-android-control.json', { device: androidRow, baseline, actions, text_dump_excerpt: uiDump.slice(0, 400) });
        record('r3', { device: androidRow, action_count: actions.length, actions });
      } catch (error) {
        writeText('r3-android-control', 'r3-android-error.txt', `R-3 异常：${error && error.stack || error}`);
        record('r3', { error: String(error && error.message || error) });
      }
    } else {
      record('r3', { verdict: 'blocked', reason: '工作区未列出 Android 真机' });
    }

    // ================= R-4 iOS 投屏 =================
    if (iosRow) {
      try {
        await selectWorkspaceRow(page, iosRow);
        const start = await bridgeCall(page, 'deviceStartSession', iosRow.deviceKey, { quality: 'balanced' });
        if (start && start.ok !== false) {
          const state = await waitSessionLive(page, start.sessionId);
          const healthBase = await nodeFetchHealth(start.healthUrl);
          const mirror = await sampleMirror(page, start, 12);
          const observation = await embedObservation(page);
          await page.screenshot({ path: path.join(evidenceDir, 'r4-ios-mirror', 'ios-live.png'), fullPage: false }).catch(() => undefined);
          writeJson('r4-ios-mirror', 'r4-ios-mirror.json', {
            device: iosRow, start, state,
            health_base: healthBase,
            mirror,
            embed: observation,
          });
          record('r4', { device: iosRow, state, mirror_summary: mirror.summary, embed: observation });
        } else {
          writeJson('r4-ios-mirror', 'r4-ios-mirror.json', { device: iosRow, start, verdict: 'session_start_failed' });
          record('r4', { device: iosRow, start, verdict: 'session_start_failed' });
        }
      } catch (error) {
        writeText('r4-ios-mirror', 'r4-ios-error.txt', `R-4 异常：${error && error.stack || error}`);
        record('r4', { error: String(error && error.message || error) });
      }
    } else {
      record('r4', { verdict: 'blocked', reason: '工作区未列出 iPhone 真机' });
    }

    // ================= R-5 iOS 反控（D-2 复测：rotate 必须拒绝） =================
    if (iosRow) {
      try {
        let session = await bridgeCall(page, 'deviceStartSession', iosRow.deviceKey, { quality: 'balanced' });
        if (session && session.ok !== false) await waitSessionLive(page, session.sessionId);
        const visibleKeys = await page.evaluate(() => {
          const bar = document.querySelector('[data-testid="device-control-bar"]');
          if (!bar) return [];
          return [...bar.querySelectorAll('button[data-testid^="device-control-"]')].map((b) => b.getAttribute('data-testid').replace('device-control-', ''));
        });
        const rotateVisible = visibleKeys.includes('rotate');

        // D-2 复测点：iOS rotate 必须 ok:false + device_action_not_supported
        const rotateRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'rotate' });
        const rotateRejected = rotateRes && rotateRes.ok === false && rotateRes.code === 'device_action_not_supported';

        // 其余 iOS 动作下发（设备侧证据受限于无 adb；记录桥结果与会话健康）
        const homeRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'home' });
        const backRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'back' });
        const swipeRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'swipe', x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.3, duration_ms: 300 });
        const textRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'text', text: 'ios-rt 文本' });
        const healthAfter = await nodeFetchHealth(session.healthUrl);

        await page.screenshot({ path: path.join(evidenceDir, 'r5-ios-control', 'ios-control-bar.png') }).catch(() => undefined);
        writeJson('r5-ios-control', 'r5-ios-control.json', {
          device: iosRow,
          visible_keys: visibleKeys,
          rotate_button_visible: rotateVisible,
          rotate_send_result: rotateRes,
          rotate_rejected_as_not_supported: rotateRejected,
          other_send: { home: homeRes, back: backRes, swipe: swipeRes, text: textRes },
          health_after: healthAfter,
        });
        record('r5', { device: iosRow, visible_keys: visibleKeys, rotate_button_visible: rotateVisible, rotate_rejected: rotateRejected, rotate_send_result: rotateRes });
      } catch (error) {
        writeText('r5-ios-control', 'r5-ios-error.txt', `R-5 异常：${error && error.stack || error}`);
        record('r5', { error: String(error && error.message || error) });
      }
    } else {
      record('r5', { verdict: 'blocked', reason: '工作区未列出 iPhone 真机' });
    }

    // ================= R-8 人工接管 =================
    try {
      const conv = await apiCall(page, 'POST', '/agent/conversations', { title: 'DC06-RT 人工接管验收' });
      const conversationId = conv.body && conv.body.id;
      if (!conversationId) throw new Error(`创建对话失败：HTTP ${conv.status}`);
      await page.goto(BASE_URL + `/agent/c/${conversationId}?pick=1`, { waitUntil: 'domcontentloaded' });
      await sleep(1800);
      const dismiss = page.getByRole('button', { name: '我知道了', exact: true });
      await dismiss.click({ timeout: 2000 }).catch(() => undefined);

      const picker = page.getByTestId('device-picker');
      await picker.waitFor({ timeout: 15000 });
      const consent = picker.getByTestId('device-picker-consent');
      if (!(await consent.isChecked())) await consent.check();

      // 读取选择器行：是否带服务端 deviceId（enabled）
      const rowsInfo = await picker.evaluate(() => {
        return [...document.querySelectorAll('.device-picker-row')].map((el) => ({
          testid: el.getAttribute('data-testid'),
          disabled: el.disabled,
          text: (el.textContent || '').trim().slice(0, 60),
        }));
      });
      const targetRow = androidRow || iosRow;
      let rowEnabled = false;
      if (targetRow) {
        const row = picker.locator(`[data-testid="device-picker-row-${targetRow.maskedId}"]`);
        rowEnabled = await row.isEnabled().catch(() => false);
        if (rowEnabled) await row.click({ timeout: 10000 });
      }
      await picker.getByTestId('device-picker-submit').click();
      await picker.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => undefined);

      // 等 active 租约（桌面 presence 通道 ack pending→active）
      let grant = null;
      for (let i = 0; i < 20; i += 1) {
        const grants = await apiCall(page, 'GET', `/agent/conversations/${conversationId}/device-grants`);
        grant = (grants.body && grants.body.grants || []).find((g) => g.state === 'active') || grant;
        if (grant) break;
        await sleep(800);
      }
      const grantBefore = grant;
      const phaseBefore = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="device-control-state"]');
        return el ? { phase: el.getAttribute('data-phase'), label: el.textContent } : null;
      });

      // 人工接管
      const handoffBtn = page.getByTestId('device-handoff');
      await handoffBtn.waitFor({ timeout: 10000 });
      await handoffBtn.click();
      await sleep(1500);
      const grantsAfter = await apiCall(page, 'GET', `/agent/conversations/${conversationId}/device-grants`);
      const phaseAfter = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="device-control-state"]');
        return el ? { phase: el.getAttribute('data-phase'), label: el.textContent } : null;
      });
      await page.screenshot({ path: path.join(evidenceDir, 'r8-handoff', 'handoff.png') }).catch(() => undefined);
      writeJson('r8-handoff', 'r8-handoff.json', {
        conversation_id: conversationId,
        picker_rows: rowsInfo,
        target_row_enabled: rowEnabled,
        grant_before: grantBefore,
        grants_after: grantsAfter.body,
        phase_before: phaseBefore,
        phase_after: phaseAfter,
        note: '本轮无真实视觉模型，未复现「等待确认卡」时点；人工接管在已激活观察租约上验证。',
      });
      record('r8', { conversation_id: conversationId, target_row_enabled: rowEnabled, grant_before: grantBefore, grants_after: grantsAfter.body, phase_after: phaseAfter });
    } catch (error) {
      writeText('r8-handoff', 'r8-handoff-error.txt', `R-8 异常：${error && error.stack || error}`);
      record('r8', { error: String(error && error.message || error) });
    }

    // ================= R-10 硬禁区 UI 扫描（服务端 Go 测试由单独命令落盘） =================
    try {
      await page.goto(BASE_URL + '/agent/devices', { waitUntil: 'domcontentloaded' });
      await sleep(1200);
      const audit = await page.evaluate(() => {
        const all = [...document.querySelectorAll('button, a, [role="button"]')];
        const hits = all
          .map((el) => ({ testid: el.getAttribute('data-testid'), text: (el.textContent || '').trim() }))
          .filter((x) => /全部|批量|一键|批量确认|全部确认/.test(x.text));
        return { scanned: all.length, hits };
      });
      writeJson('r10-redline', 'r10-ui-audit.json', audit);
      record('r10', { ui_audit: audit, note: '服务端硬禁区由 Go TestDeviceHardForbidden 覆盖，见 r10-redline/server-hard-forbidden.txt。' });
    } catch (error) {
      record('r10', { error: String(error && error.message || error) });
    }

    // ================= R-11 资源回收 =================
    const before = phonebeamProcesses();
    for (const row of [androidRow, iosRow].filter(Boolean)) {
      const started = await bridgeCall(page, 'deviceStartSession', row.deviceKey, { quality: 'balanced' }).catch(() => null);
      if (started && started.ok !== false && started.sessionId) {
        await bridgeCall(page, 'deviceStopSession', started.sessionId).catch(() => undefined);
      }
    }
    await sleep(3000);
    const afterSessions = phonebeamProcesses();
    writeJson('r11-recycle', 'r11-process-residual.json', { before, after_sessions_closed: afterSessions, note: '应用退出后计数见 after-app-exit；10 分钟空闲浸泡引用打包态证据。' });
    record('r11', { before, after_sessions_closed: afterSessions });
  } finally {
    let exitCount = null;
    try {
      if (app) {
        const pid = app.process().pid;
        await Promise.race([app.close().catch(() => undefined), sleep(3000)]);
        try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* 已退出 */ }
      }
    } catch { /* 忽略清理失败 */ }
    await sleep(2000);
    exitCount = phonebeamProcesses();
    writeJson('r11-recycle', 'r11-after-app-exit.json', { after_app_exit: exitCount });
    record('r11', { after_app_exit: exitCount });
    await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    writeJson('logs', 'rt-report-final.json', report);
  }
}

main().catch((error) => {
  console.error('[rt-electron] fatal', error);
  writeText('logs', 'rt-electron-fatal.txt', String(error && error.stack || error));
  process.exit(1);
});
