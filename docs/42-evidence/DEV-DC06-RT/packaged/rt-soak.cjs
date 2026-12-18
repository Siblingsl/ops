/**
 * DEV-DC06-RT 打包态 R-11 · 10 分钟空闲浸泡实测（docs/45 §10.6 R-11）。
 *
 * 口径：在打包产物 OPS Desktop.exe 上启动过 Android + iOS 会话，关闭界面后空闲
 * 10 分钟，再枚举 phonebeam.exe 进程数；结果写入 r11-10min-soak.json，标注打包态。
 * 不注入夹具、不用模拟模型；本脚本不改业务源码、不做 git 提交。
 *
 * 运行（仓库根 renderer/）：
 *   $env:OPS_RT_ADMIN_PASSWORD='<本地超管口令>'
 *   node ..\docs\42-evidence\DEV-DC06-RT\packaged\rt-soak.cjs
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
  sleep,
  requirePlaywright,
} = C;

const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';
const SOAK_MINUTES = 10;
const SAMPLE_MINUTES = [0, 5, 10];

function iso() { return new Date().toISOString(); }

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
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-soak-'));
  fs.mkdirSync(C.EVID_ROOT, { recursive: true });

  const result = {
    measured_at: iso(),
    environment: 'packaged',
    packaged_exe: PACKAGED_EXE,
    api_base: API_BASE,
    business_origin: BUSINESS_ORIGIN,
    soak_minutes: SOAK_MINUTES,
    sessions_started: [],
    samples: [],
    after_app_exit: null,
    notes: [],
  };

  try {
    const launchEnv = { ...process.env };
    delete launchEnv.PHONEBEAM_EXE;
    delete launchEnv.PHONE_BRIDGE_EXE;
    delete launchEnv.ELECTRON_RUN_AS_NODE;
    launchEnv.OPS_DESKTOP_ALLOW_LOCAL_API = '1';
    launchEnv.OPS_DESKTOP_DEV_URL = API_BASE;

    app = await _electron.launch({
      executablePath: PACKAGED_EXE,
      args: [`--user-data-dir=${profile}`],
      env: launchEnv,
      timeout: 60000,
    });
    result.electron_pid = app.process().pid;
    page = await app.firstWindow();
    await page.waitForURL(/^(ops-desktop|https?):\/\//, { timeout: 30000 }).catch(() => undefined);

    if (!ADMIN_PASS) throw new Error('未设置 OPS_RT_ADMIN_PASSWORD，无法登录');
    await page.goto(BUSINESS_ORIGIN + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
    await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForFunction(async (apiBase) => (await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' })).status === 200, API_BASE, { timeout: 20000 });

    await bridgeCall(page, 'deviceSetSettings', { enabled: true, aiConsent: true });
    await sleep(1500);

    const list = await bridgeCall(page, 'deviceList');
    const rows = (list && list.ok ? list.devices : []).map((d) => ({
      deviceKey: d.deviceKey, platform: d.platform, name: d.name, state: d.state, maskedId: d.maskedId,
    }));
    result.discovered_devices = rows;

    // 启动两个会话并确认 live
    for (const row of rows) {
      const start = await bridgeCall(page, 'deviceStartSession', row.deviceKey, { quality: 'balanced' });
      if (start && start.ok !== false) {
        const state = await waitSessionLive(page, start.sessionId);
        result.sessions_started.push({ platform: row.platform, maskedId: row.maskedId, session_state: state.state, embed_url: start.embedUrl });
      } else {
        result.sessions_started.push({ platform: row.platform, maskedId: row.maskedId, start_failed: true });
      }
    }

    const countAfterStart = phonebeamProcesses();
    result.after_sessions_started = countAfterStart;
    result.notes.push(`会话启动后 phonebeam.exe 计数=${countAfterStart.count}`);

    // 关闭所有界面（业务窗）；主进程若随最后窗口退出，phonebeam 子进程一并回收。
    const windows = app.windows();
    for (const win of windows) {
      await win.close().catch(() => undefined);
    }
    await sleep(2000);
    result.ui_closed_at = iso();
    result.main_process_alive = app.process().pid ? true : false;

    // 10 分钟浸泡：在 0 / 5 / 10 分钟采样 phonebeam 计数。
    const startedAt = Date.now();
    for (const minute of SAMPLE_MINUTES) {
      const waitMs = minute * 60 * 1000 - (Date.now() - startedAt);
      if (waitMs > 0) await sleep(waitMs);
      const sample = {
        elapsed_minutes: minute,
        sampled_at: iso(),
        phonebeam: phonebeamProcesses(),
      };
      result.samples.push(sample);
      writeJson('r12', 'r11-10min-soak.json', result);
    }
  } catch (error) {
    result.error = String(error && error.message || error);
    writeText('r12', 'r11-soak-error.txt', `R-11 浸泡异常：${error && error.stack || error}`);
  } finally {
    // 兜底退出主进程并计数。
    try {
      if (app) {
        const pid = app.process().pid;
        await Promise.race([app.close().catch(() => undefined), sleep(3000)]);
        try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* 已退出 */ }
      }
    } catch { /* 忽略清理失败 */ }
    await sleep(2000);
    result.after_app_exit = phonebeamProcesses();
    writeJson('r12', 'r11-10min-soak.json', result);
    await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
}

main().catch((error) => {
  console.error('[rt-soak] fatal', error);
  writeText('logs', 'rt-soak-fatal.txt', String(error && error.stack || error));
  process.exit(1);
});
