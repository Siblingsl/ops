/**
 * DEV-DC06-RT 打包态真机验收 harness（docs/45 §10.6 R-12）。
 *
 * 启动的是 pnpm package 产物 `OPS Desktop.exe`（非 pnpm start 开发态）；
 * 真实 phonebeam 运行时从 resources/app.asar.unpacked 启动。
 * 不设置 PHONEBEAM_EXE 夹具；不以模拟模型冒充真机/真视觉闭环。
 *
 * 前置（不要 kill/重启）：后端 API http://localhost:8080（OPS_DEV=1，
 * device_connector 特性位开，OPS_DESKTOP_PLATFORM_ENABLED=1）。
 *
 * 运行（仓库根 renderer/）：
 *   $env:OPS_RT_ADMIN_PASSWORD='<本地超管口令>'
 *   node ..\docs\42-evidence\DEV-DC06-RT\packaged\rt-packaged.cjs
 *
 * 产出：evidence/ 下 R-1/R-2/R-3/R-4/R-5/R-8/R-11 对应截图、脱敏 JSON、命令输出。
 * 本脚本不修改业务源码、不做 git 提交；发现的缺陷只记录在 README。
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const C = require('./rt-common-packaged.cjs');

const {
  BUSINESS_ORIGIN,
  API_BASE,
  PACKAGED_EXE,
  writeJson,
  writeText,
  phonebeamProcesses,
  packagedProductSnapshot,
  sleep,
  requirePlaywright,
} = C;

const ADB = process.env.ADB_PATH || 'F:\\environment\\ToolEnvironment\\adb\\platform-tools-latest-windows\\platform-tools\\adb.exe';
const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';

const report = { started_at: new Date().toISOString(), phases: {}, blockers: [], defects: [] };

function record(phase, data) {
  report.phases[phase] = { ...(report.phases[phase] || {}), ...data, recorded_at: new Date().toISOString() };
  writeJson('logs', `rt-report-${phase}.json`, report.phases[phase]);
}

function adbFocus() {
  try {
    const out = execFileSync(ADB, ['shell', 'dumpsys', 'window'], { encoding: 'utf8', timeout: 8000 });
    const lines = out.split(/\r?\n/).filter((l) => l.includes('mCurrentFocus') || l.includes('mFocusedApp'));
    return lines.map((l) => l.trim()).join(' | ') || 'no focus line';
  } catch (error) {
    return `adb 调用失败：${error && error.message || error}`;
  }
}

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

/** 页面内 API 调用（绝对 API_BASE，携带登录态 + CSRF）。 */
async function apiCall(page, method, apiPath, body) {
  return page.evaluate(
    async ({ method, apiPath, body, apiBase }) => {
      const me = await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json()).catch(() => ({}));
      const headers = { 'Content-Type': 'application/json' };
      if (me.csrf_token) headers['X-CSRF-Token'] = me.csrf_token;
      const res = await fetch(apiBase + '/api/v1' + apiPath, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'include' });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    { method, apiPath, body, apiBase: API_BASE },
  );
}

function embedFrame(page) {
  const main = page.url();
  return page.frames().find((f) => f.url() !== main && /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(f.url()));
}

function embedSnapshot(page) {
  const frame = embedFrame(page);
  if (!frame) return { frameFound: false, frames: page.frames().map((f) => f.url()) };
  return frame.evaluate(() => {
    const b = window.__phoneBeam || window.__phoneBridge || null;
    if (!b) return { frameFound: true, state: 'no_bridge' };
    return {
      frameFound: true,
      state: b.state, ready: b.ready, frames: b.frames, decoded: b.decoded,
      fps: b.fps, recvFps: b.recvFps, rotation: b.rotation, codec: b.codec,
      error: b.error || null,
      config: b.config ? { codec: b.config.codec, width: b.config.width, height: b.config.height, rotation: b.config.rotation } : null,
    };
  }).catch((error) => ({ frameFound: true, error: String(error && error.message || error) }));
}

async function fetchHealthInFrame(page, healthUrl) {
  const frame = embedFrame(page);
  if (!frame) return { error: 'embed frame not found' };
  return frame.evaluate(async (url) => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch (error) {
      return { error: String(error && error.message || error) };
    }
  }, healthUrl);
}

async function selectWorkspaceRow(page, row) {
  const rowSel = page.getByTestId(`device-row-${row.maskedId}`);
  await rowSel.click({ timeout: 10000 });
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

async function sampleMirror(page, session, seconds) {
  const samples = [];
  const started = Date.now();
  const health = await fetchHealthInFrame(page, session.healthUrl);
  while (Date.now() - started < seconds * 1000) {
    samples.push(await embedSnapshot(page));
    await sleep(1000);
  }
  const decoded = samples.map((s) => Number(s.decoded) || 0);
  const fpsSeries = samples.map((s) => Number(s.fps) || 0);
  const avg = (arr) => arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : 0;
  return {
    sampled_seconds: seconds,
    health,
    samples,
    summary: {
      states: [...new Set(samples.map((s) => s.state || s.error || 'unknown'))],
      avg_decoded_fps: avg(fpsSeries),
      avg_decoded_frames_per_sec: avg(decoded.map((d, i) => (i === 0 ? d : d - decoded[i - 1]))),
      last_decoded: decoded[decoded.length - 1] ?? null,
      frame_found: samples.some((s) => s.frameFound),
    },
  };
}

async function main() {
  const { _electron } = requirePlaywright();
  let app;
  let page;
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-packaged-'));
  fs.mkdirSync(C.EVID_ROOT, { recursive: true });

  // 打包产物基线（exe / asar.unpacked phonebeam.exe）
  const snapshot = packagedProductSnapshot();
  writeJson('env', 'packaged-product.json', snapshot);
  record('boot', { packaged_product: snapshot });

  const diag = { console: [], requests_failed: [], embed_frames: [] };

  try {
    // ---- 启动打包产物 OPS Desktop.exe（不注入夹具）----
    const launchEnv = { ...process.env };
    delete launchEnv.PHONEBEAM_EXE;
    delete launchEnv.PHONE_BRIDGE_EXE;
    delete launchEnv.ELECTRON_RUN_AS_NODE;
    // 打包态允许回环 API：仅 OPS_DESKTOP_ALLOW_LOCAL_API=1 且 devUrl 为回环时生效。
    launchEnv.OPS_DESKTOP_ALLOW_LOCAL_API = '1';
    launchEnv.OPS_DESKTOP_DEV_URL = API_BASE;
    launchEnv.userDataDir = profile;

    app = await _electron.launch({
      executablePath: PACKAGED_EXE,
      args: [`--user-data-dir=${profile}`],
      env: launchEnv,
      timeout: 60000,
    });
    report.electron_pid = app.process().pid;
    page = await app.firstWindow();
    await page.waitForURL(/^(ops-desktop|https?):\/\//, { timeout: 30000 }).catch(() => undefined);

    page.on('console', (msg) => diag.console.push({ type: msg.type(), text: msg.text() }));
    page.on('requestfailed', (req) => diag.requests_failed.push({ url: req.url(), failure: req.failure() && req.failure().errorText }));

    // ---- 登录 ----
    if (!ADMIN_PASS) throw new Error('未设置 OPS_RT_ADMIN_PASSWORD，无法登录');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await page.goto(BUSINESS_ORIGIN + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
        break;
      } catch (error) {
        if (attempt >= 2 || !/ERR_ABORTED|Timeout/i.test(String(error))) throw error;
        await sleep(500);
      }
    }
    await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
    await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForFunction(async (apiBase) => (await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' })).status === 200, API_BASE, { timeout: 20000 });
    record('boot', { login: 'ok', electron_pid: report.electron_pid, business_origin: BUSINESS_ORIGIN, api_base: API_BASE });

    // ---- 开启本机设备连接器 ----
    const settingsRes = await bridgeCall(page, 'deviceSetSettings', { enabled: true, aiConsent: true });
    record('boot', { local_settings: settingsRes });
    await sleep(1500);

    // ================= R-1 设备发现 =================
    await page.goto(BUSINESS_ORIGIN + '/settings/local/devices', { waitUntil: 'domcontentloaded' });
    await sleep(1500);
    await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', 'settings-page.png'), fullPage: true }).catch(() => undefined);
    const settingsList = await bridgeCall(page, 'deviceList');
    const settingsRuntime = await bridgeCall(page, 'deviceRuntimeStatus', false);

    await page.goto(BUSINESS_ORIGIN + '/agent/devices', { waitUntil: 'domcontentloaded' });
    await sleep(1800);
    await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', 'workspace-page.png'), fullPage: true }).catch(() => undefined);
    const workspaceList = await bridgeCall(page, 'deviceList');
    const serverDevices = await apiCall(page, 'GET', '/agent/devices');

    const rows = (workspaceList && workspaceList.ok ? workspaceList.devices : []).map((d) => ({
      deviceKey: d.deviceKey, platform: d.platform, name: d.name, state: d.state,
      connection: d.connection, maskedId: d.maskedId, online: d.state !== 'offline' && d.state !== 'unknown',
    }));
    const r1 = {
      settings_page: { ok: settingsList && settingsList.ok, count: (settingsList && settingsList.devices || []).length, runtime: settingsRuntime },
      workspace_page: { ok: workspaceList && workspaceList.ok, rows },
      server_devices: serverDevices,
      screenshot: ['settings-page.png', 'workspace-page.png'],
    };
    const hasAndroid = rows.some((r) => r.platform === 'android');
    const hasIos = rows.some((r) => r.platform === 'ios');
    r1.verdict = { android: hasAndroid, ios: hasIos, pass: hasAndroid && hasIos };
    writeJson('r12', 'r1-device-discovery.json', r1);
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
          const mirror = await sampleMirror(page, start, 12);
          diag.embed_frames = page.frames().map((f) => f.url());
          await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', 'android-live.png'), fullPage: false }).catch(() => undefined);
          writeJson('r12', 'r2-android-mirror.json', { device: androidRow, start, state, mirror, embed_frames: diag.embed_frames });
          record('r2', { device: androidRow, state, mirror_summary: mirror.summary, health: mirror.health });
        } else {
          writeJson('r12', 'r2-android-mirror.json', { device: androidRow, start, verdict: 'session_start_failed' });
          record('r2', { device: androidRow, start, verdict: 'session_start_failed' });
        }
      } catch (error) {
        writeText('r12', 'r2-android-error.txt', `R-2 异常：${error && error.stack || error}`);
        record('r2', { error: String(error && error.message || error) });
      }
    } else {
      record('r2', { verdict: 'blocked', reason: '工作区未列出 Android 真机' });
    }

    // ================= R-3 Android 反控 =================
    if (androidRow) {
      try {
        let session = await bridgeCall(page, 'deviceStartSession', androidRow.deviceKey, { quality: 'balanced' });
        if (session && session.ok !== false) await waitSessionLive(page, session.sessionId);
        const beforeFocus = adbFocus();
        const actions = [];

        const homeRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'home' });
        await sleep(1200);
        actions.push({ action: 'home', result: homeRes, focus_after: adbFocus() });
        await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', '01-home.png') }).catch(() => undefined);

        const recentsRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'recents' });
        await sleep(1200);
        actions.push({ action: 'recents', result: recentsRes, focus_after: adbFocus() });
        await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', '02-recents.png') }).catch(() => undefined);

        const backRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'back' });
        await sleep(1000);
        actions.push({ action: 'back', result: backRes, focus_after: adbFocus() });
        await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', '03-back.png') }).catch(() => undefined);

        const volUp = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'volume_up' });
        await sleep(500);
        const volDown = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'volume_down' });
        actions.push({ action: 'volume_up', result: volUp }, { action: 'volume_down', result: volDown });

        const iframe = page.locator('iframe').first();
        const box = await iframe.boundingBox().catch(() => null);
        if (box) {
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await sleep(900);
          actions.push({ action: 'tap_canvas', box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) }, focus_after: adbFocus() });
          await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', '04-tap.png') }).catch(() => undefined);
          await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.7);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3, { steps: 8 });
          await page.mouse.up();
          await sleep(900);
          actions.push({ action: 'swipe_canvas', focus_after: adbFocus() });
          await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', '05-swipe.png') }).catch(() => undefined);
        }

        const textRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'text', text: 'ops-rt 打包态验收 中文输入' });
        actions.push({ action: 'text', result: textRes, note: '设备无聚焦可编辑框时，文本落地画面无法目视确认；仅核对下发链路。' });

        writeJson('r12', 'r3-android-control.json', { device: androidRow, focus_before: beforeFocus, actions });
        record('r3', { device: androidRow, action_count: actions.length, actions });
      } catch (error) {
        writeText('r12', 'r3-android-error.txt', `R-3 异常：${error && error.stack || error}`);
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
          const mirror = await sampleMirror(page, start, 12);
          await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', 'ios-live.png'), fullPage: false }).catch(() => undefined);
          writeJson('r12', 'r4-ios-mirror.json', { device: iosRow, start, state, mirror, embed_frames: page.frames().map((f) => f.url()) });
          record('r4', { device: iosRow, state, mirror_summary: mirror.summary, health: mirror.health });
        } else {
          writeJson('r12', 'r4-ios-mirror.json', { device: iosRow, start, verdict: 'session_start_failed' });
          record('r4', { device: iosRow, start, verdict: 'session_start_failed' });
        }
      } catch (error) {
        writeText('r12', 'r4-ios-error.txt', `R-4 异常：${error && error.stack || error}`);
        record('r4', { error: String(error && error.message || error) });
      }
    } else {
      record('r4', { verdict: 'blocked', reason: '工作区未列出 iPhone 真机' });
    }

    // ================= R-5 iOS 控制面 =================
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
        let rotateRes = null;
        if (session && session.ok !== false) {
          rotateRes = await bridgeCall(page, 'deviceSendInput', session.sessionId, { type: 'key', name: 'rotate' });
        }
        await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', 'ios-control-bar.png') }).catch(() => undefined);
        writeJson('r12', 'r5-ios-control.json', { device: iosRow, visible_keys: visibleKeys, rotate_button_visible: rotateVisible, rotate_send_result: rotateRes });
        record('r5', { device: iosRow, visible_keys: visibleKeys, rotate_button_visible: rotateVisible, rotate_send_result: rotateRes });
      } catch (error) {
        writeText('r12', 'r5-ios-error.txt', `R-5 异常：${error && error.stack || error}`);
        record('r5', { error: String(error && error.message || error) });
      }
    } else {
      record('r5', { verdict: 'blocked', reason: '工作区未列出 iPhone 真机' });
    }

    // ================= R-6 / R-7 AI observe+tap（真视觉闭环）=================
    // 仅读取后端能力快照与 provider；无真实视觉模型凭据时不构造 observe/tap，不用 mock 冒充。
    try {
      const capabilities = await apiCall(page, 'GET', '/agent/device/capabilities');
      const providers = await apiCall(page, 'GET', '/model-providers');
      const visionOk = !!(capabilities.body && capabilities.body.model_vision_ok);
      writeJson('r12', 'r6-r7-ai-vision.json', {
        capabilities: capabilities.body,
        providers: providers.body,
        vision_ok: visionOk,
        observe_tap_executed: false,
        blocker: visionOk ? null : '无真实视觉模型凭据：provider 仅模拟模型（mock-writer/mock-fast/mock-embed），model_vision_ok=false；按 §10.8 不以模拟模型冒充真机/真视觉证据。',
      });
      record('r6r7', { vision_ok: visionOk, observe_tap_executed: false, blocker: visionOk ? null : '无真实视觉模型凭据' });
    } catch (error) {
      record('r6r7', { error: String(error && error.message || error), observe_tap_executed: false });
    }

    // ================= R-8 人工接管可达性 =================
    try {
      const conv = await apiCall(page, 'POST', '/agent/conversations', { title: 'DC06-RT 打包态人工接管验收' });
      const conversationId = conv.body && conv.body.id;
      if (!conversationId) throw new Error(`创建对话失败：HTTP ${conv.status}`);
      await page.goto(BUSINESS_ORIGIN + `/agent/c/${conversationId}?pick=1`, { waitUntil: 'domcontentloaded' });
      await sleep(1800);
      const dismiss = page.getByRole('button', { name: '我知道了', exact: true });
      await dismiss.click({ timeout: 2000 }).catch(() => undefined);

      const picker = page.getByTestId('device-picker');
      await picker.waitFor({ timeout: 15000 });
      const pickerRows = await picker.evaluate(() => {
        const rows = [...document.querySelectorAll('[data-testid^="device-picker-row-"]')];
        return rows.map((r) => ({ testid: r.getAttribute('data-testid'), disabled: r.disabled || r.getAttribute('aria-disabled') === 'true', text: (r.textContent || '').trim().slice(0, 80) }));
      });
      const targetRow = androidRow || iosRow;
      let pickSubmit = null;
      if (targetRow) {
        const row = picker.locator(`[data-testid="device-picker-row-${targetRow.maskedId}"]`);
        const rowDisabled = await row.isDisabled().catch(() => false);
        pickSubmit = { target_masked_id: targetRow.maskedId, row_disabled: rowDisabled };
        if (!rowDisabled) {
          await row.click({ timeout: 10000 });
          await picker.getByTestId('device-picker-submit').click();
          await picker.waitFor({ state: 'hidden', timeout: 10000 });
        }
      }
      let grant = null;
      for (let i = 0; i < 20; i += 1) {
        const grants = await apiCall(page, 'GET', `/agent/conversations/${conversationId}/device-grants`);
        grant = (grants.body && grants.body.grants || []).find((g) => g.state === 'active') || grant;
        if (grant) break;
        await sleep(800);
      }
      const handoffBtn = page.getByTestId('device-handoff');
      const handoffAvailable = await handoffBtn.count().then((n) => n > 0).catch(() => false);
      const phaseAfter = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="device-control-state"]');
        return el ? { phase: el.getAttribute('data-phase'), label: el.textContent } : null;
      });
      await page.screenshot({ path: path.join(C.EVID_ROOT, 'r12', 'handoff.png') }).catch(() => undefined);
      writeJson('r12', 'r8-handoff.json', {
        conversation_id: conversationId,
        picker_rows: pickerRows,
        pick_submit: pickSubmit,
        grant_before: grant,
        handoff_button_available: handoffAvailable,
        phase_after: phaseAfter,
        note: '无真实视觉模型，未复现「等待确认卡」时点；接管路径可达性按选择器/租约/按钮状态记录。',
      });
      record('r8', { conversation_id: conversationId, picker_rows: pickerRows, grant_before: grant, handoff_available: handoffAvailable, phase_after: phaseAfter });
    } catch (error) {
      writeText('r12', 'r8-handoff-error.txt', `R-8 异常：${error && error.stack || error}`);
      record('r8', { error: String(error && error.message || error) });
    }

    // ================= R-11 立即进程计数（10 分钟浸泡见 r11-10min-soak.json）=================
    const before = phonebeamProcesses();
    for (const row of [androidRow, iosRow].filter(Boolean)) {
      const started = await bridgeCall(page, 'deviceStartSession', row.deviceKey, { quality: 'balanced' }).catch(() => null);
      if (started && started.ok !== false && started.sessionId) {
        await bridgeCall(page, 'deviceStopSession', started.sessionId).catch(() => undefined);
      }
    }
    await sleep(3000);
    const afterSessions = phonebeamProcesses();
    writeJson('r12', 'r11-process-residual.json', { before, after_sessions_closed: afterSessions, note: '打包态立即计数；10 分钟空闲浸泡见 r11-10min-soak.json。' });
    record('r11', { before, after_sessions_closed: afterSessions });

    writeJson('logs', 'diag-packaged.json', diag);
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
    writeJson('r12', 'r11-after-app-exit.json', { after_app_exit: exitCount });
    record('r11', { after_app_exit: exitCount });
    await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    writeJson('logs', 'rt-report-final.json', report);
  }
}

main().catch((error) => {
  console.error('[rt-packaged] fatal', error);
  writeText('logs', 'rt-packaged-fatal.txt', String(error && error.stack || error));
  process.exit(1);
});
