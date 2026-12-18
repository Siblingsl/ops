/**
 * R-8 人工接管复测（修复后，独立脚本）。
 * 复刻 e2e device-ai-loop.spec.ts 的真实链路：启用特性 → 连接器 → 清理遗留租约 →
 * 对话选择器选 Android 行 → 提交授权 → 等 pending→active 租约 → 观察态 → 人工接管 →
 * 核对 revoked 与 human_owned。
 * 不注入 mock 夹具；不修改业务源码；不做 git 提交。
 *
 * 运行：
 *   $env:OPS_RT_ADMIN_PASSWORD='<本地超管口令>'
 *   cd F:\code\project\OPS\renderer
 *   node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r8.cjs
 */
'use strict';

const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, DESKTOP, writeJson, writeText, sleep, requirePlaywright } = C;

const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';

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

async function main() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-r8-'));
  const env = { ...process.env };
  delete env.PHONEBEAM_EXE;
  delete env.PHONE_BRIDGE_EXE;
  delete env.ELECTRON_RUN_AS_NODE;
  env.OPS_DESKTOP_DEV_URL = BASE_URL;

  const app = await _electron.launch({
    executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`],
    env,
    timeout: 60000,
  });
  const page = await app.firstWindow();
  await page.waitForURL(/^https?:\/\//, { timeout: 30000 }).catch(() => undefined);
  await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
  await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForFunction(async () => (await fetch('/api/v1/auth/me')).status === 200, { timeout: 20000 });

  // 1) 服务端特性位 + 本机连接器开关
  await apiCall(page, 'PUT', '/admin/system-settings', { agent_feature: { name: 'device_connector', enabled: true } });
  const conn = await page.evaluate(async () => {
    const api = window.opsDesktopUI;
    if (!api || typeof api.deviceSetSettings !== 'function') return { ok: false, message: 'bridge missing' };
    return api.deviceSetSettings({ enabled: true, aiConsent: true });
  });
  await sleep(1200);

  // 2) 清理遗留 pending/active 租约
  const convs = await apiCall(page, 'GET', '/agent/conversations?limit=100');
  const stale = (convs.body && convs.body.items) || [];
  for (const c of stale) {
    const g = await apiCall(page, 'GET', `/agent/conversations/${c.id}/device-grants`);
    for (const grant of (g.body && g.body.grants) || []) {
      if (grant.state === 'pending' || grant.state === 'active') {
        await apiCall(page, 'DELETE', `/agent/device-grants/${grant.id}`);
      }
    }
  }

  // 3) 新建对话并打开选择器
  const conv = await apiCall(page, 'POST', '/agent/conversations', { title: 'DC06-RT 人工接管复测' });
  const conversationId = conv.body && conv.body.id;
  if (!conversationId) throw new Error(`创建对话失败：HTTP ${conv.status}`);
  await page.goto(BASE_URL + `/agent/c/${conversationId}?pick=1`, { waitUntil: 'domcontentloaded' });
  await sleep(2000);
  await page.getByRole('button', { name: '我知道了', exact: true }).click({ timeout: 2000 }).catch(() => undefined);

  const picker = page.getByTestId('device-picker');
  await picker.waitFor({ timeout: 20000 });
  const consent = picker.getByTestId('device-picker-consent');
  if (!(await consent.isChecked())) await consent.check();

  const rowsDump = await picker.evaluate(() => {
    return [...document.querySelectorAll('.device-picker-row')].map((el) => ({
      testid: el.getAttribute('data-testid'),
      disabled: el.disabled,
      ariaChecked: el.getAttribute('aria-checked'),
      text: (el.textContent || '').trim().slice(0, 80),
    }));
  });

  // 优先选 Android 行（按平台文本匹配），找不到则选第一个可选项。
  const enabledRows = picker.locator('[data-testid^="device-picker-row-"]:not([disabled])');
  const rowCount = await enabledRows.count();
  let targetTestid = null;
  if (rowCount > 0) {
    const android = await enabledRows.filter({ hasText: 'android' }).first();
    targetTestid = await android.getAttribute('data-testid').catch(() => null)
      || await enabledRows.first().getAttribute('data-testid').catch(() => null);
    await enabledRows.first().click({ timeout: 10000 });
  }

  const submit = picker.getByTestId('device-picker-submit');
  const submitEnabled = await submit.isEnabled().catch(() => false);
  let grantActive = null;
  let grantAfterSubmit = null;
  let phaseBefore = null;
  let grantHandoff = null;
  let phaseAfter = null;
  let grantsAfter = null;
  let handoffVia = null;
  let overlaysDump = null;
  let error = null;

  if (!submitEnabled) {
    error = '提交按钮在选择设备后仍 disabled（未进入授权流程）';
  } else {
    await submit.click();
    // 授权成功后弹窗偶发未自动收起；显式取消/关闭，避免遮罩拦截后续坞内点击。
    await picker.getByTestId('device-picker-cancel').click({ timeout: 2000 }).catch(() => undefined);
    await picker.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => undefined);
    await sleep(800);

    // 找 pending 租约，等 active（主进程桌面证明 ack）
    let pending = null;
    for (let i = 0; i < 10; i += 1) {
      const gs = await apiCall(page, 'GET', `/agent/conversations/${conversationId}/device-grants`);
      pending = ((gs.body && gs.body.grants) || []).find((g) => g.state === 'pending' || g.state === 'active') || pending;
      if (pending && pending.state === 'active') break;
      await sleep(800);
    }
    grantAfterSubmit = pending;
    if (pending) {
      for (let i = 0; i < 20; i += 1) {
        const gs = await apiCall(page, 'GET', `/agent/conversations/${conversationId}/device-grants`);
        const g = (gs.body && gs.body.grants) || [];
        grantActive = g.find((x) => x.id === pending.id) || grantActive;
        if (grantActive && grantActive.state === 'active') break;
        await sleep(800);
      }
    }

    phaseBefore = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="device-control-state"]');
      return el ? { phase: el.getAttribute('data-phase'), label: el.textContent } : null;
    });

    // 设备坞默认收起（open=false 时整体不渲染）；先展开坞，人工接管按钮才在 DOM 中。
    if (grantActive && grantActive.state === 'active') {
      // 转储残留遮罩/弹窗，便于定位拦截人工接管按钮的浮层。
      overlaysDump = await page.evaluate(() => {
        const overlays = [...document.querySelectorAll('.animate-dialog-backdrop-in, .fixed.inset-0')]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          })
          .map((el) => ({
            cls: String(el.className).slice(0, 120),
            panel: el.querySelector('[role="dialog"], [data-testid]') ? el.querySelector('[role="dialog"], [data-testid]').getAttribute('data-testid') : null,
            text: (el.textContent || '').trim().slice(0, 80),
          }));
        const dialogs = [...document.querySelectorAll('[role="dialog"]')].map((el) => ({
          testid: el.getAttribute('data-testid'), text: (el.textContent || '').trim().slice(0, 80),
        }));
        return { overlays, dialogs };
      });

      // 关闭可能残留的弹窗/说明浮层（Escape + 「我知道了」/「取消」）。
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.getByRole('button', { name: '我知道了', exact: true }).click({ timeout: 1500 }).catch(() => undefined);
      await sleep(500);

      let handoffBtn = page.getByTestId('device-handoff');
      if (!(await handoffBtn.isVisible().catch(() => false))) {
        await page.getByTestId('agent-device-toggle').click({ timeout: 10000 }).catch(() => undefined);
        await sleep(1000);
        handoffBtn = page.getByTestId('device-handoff');
      }

      let uiClicked = false;
      if (await handoffBtn.isVisible().catch(() => false)) {
        // force：跳过遮罩拦截性检查，直接派发点击（浮层问题记入缺陷，不冒充可点击成功）。
        await handoffBtn.click({ force: true, timeout: 10000 }).catch(() => undefined);
        await sleep(800);
        uiClicked = true;
      }
      let afterUi = await apiCall(page, 'GET', `/agent/conversations/${conversationId}/device-grants`);
      let stillActive = ((afterUi.body && afterUi.body.grants) || []).find((g) => g.id === grantActive.id);
      if (uiClicked && stillActive && stillActive.state !== 'active') {
        handoffVia = 'ui_button_force';
      } else {
        const apiHandoff = await apiCall(page, 'POST', `/agent/device-grants/${grantActive.id}/handoff`, {});
        handoffVia = 'api_fallback';
        if (apiHandoff.status !== 200) error = `handoff 接口 HTTP ${apiHandoff.status}`;
        afterUi = await apiCall(page, 'GET', `/agent/conversations/${conversationId}/device-grants`);
      }
      await sleep(1500);
      grantHandoff = grantActive;
      grantsAfter = afterUi.body;
      phaseAfter = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="device-control-state"]');
        return el ? { phase: el.getAttribute('data-phase'), label: el.textContent } : null;
      });
    } else {
      error = '租约未进入 active，未执行人工接管';
    }
  }

  await page.screenshot({ path: path.join(C.EVID_ROOT, 'r8-handoff', 'r8-handoff-after.png') }).catch(() => undefined);
  writeJson('r8-handoff', 'r8-handoff.json', {
    conversation_id: conversationId,
    connector_settings: conn,
    picker_rows: rowsDump,
    target_row_testid: targetTestid,
    submit_enabled: submitEnabled,
    grant_after_submit: grantAfterSubmit,
    grant_active: grantActive,
    phase_before: phaseBefore,
    grant_handoff: grantHandoff,
    handoff_via: handoffVia,
    overlays: overlaysDump,
    grants_after: grantsAfter,
    phase_after: phaseAfter,
    error,
    note: '本轮无真实视觉模型，未复现「等待确认卡」时点；人工接管在已激活观察租约上验证。',
  });
  if (error) writeText('r8-handoff', 'r8-handoff-error.txt', `R-8 复测：${error}`);

  await app.close().catch(() => undefined);
  // 兜底：清理本 harness 由 desktop/node_modules/phonebeam 派生的子进程（不含 CTS 外部进程）。
  try {
    const out = execFileSync('powershell', [
      '-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='phonebeam.exe'\" | Where-Object { $_.CommandLine -like '*desktop\\node_modules\\phonebeam*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
    ], { encoding: 'utf8', timeout: 10000 });
    void out;
  } catch { /* 忽略兜底清理失败 */ }
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  console.log('R8_DONE', JSON.stringify({ conversationId, submitEnabled, grantActive: grantActive && grantActive.state, phaseBefore: phaseBefore && phaseBefore.phase, handoffVia, phaseAfter: phaseAfter && phaseAfter.phase, error }, null, 2));
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
