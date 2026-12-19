/**
 * DEV-DC06-RT 真机 AI 闭环复验（REAL 视觉模型 + REAL phonebeam + 物理设备，禁止任何 mock）。
 *
 * 覆盖：
 *   R-6 Android：真实模型 observe → 确认卡 → 用户逐张确认 tap → adb oracle 页面变化 → 再次 observe 后截图确认
 *   R-7 iOS：真实模型 observe → 确认卡 → 用户逐张确认 tap → 再次 observe 确认画面变化（快照 sha256 对比）
 *   R-8 人工接管 / 确认卡取消：
 *       ① 待确认卡点「取消」→ 已取消、不建命令
 *       ② AI 等待确认时点「人工接管」→ human_owned、租约 revoked、待确认卡状态
 *       ③ O-4 复核：正常点击「我知道了」后隐私说明遮罩是否消失、device-handoff 是否可正常点击（含 elementFromPoint 命中）
 *
 * 目标：
 *   --target=dev      开发态 Electron（desktop/.build/bootstrap.js + Vite http://localhost:5173）
 *   --target=packaged 打包产物 `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe`
 * 环境变量：
 *   OPS_RT_ADMIN_PASSWORD（本地验收超管口令，必须由环境变量提供，不写入仓库）
 *   EVID_SUBDIR（默认 model-r678；打包态用 packaged/evidence-r12 时通过 --evid 传）
 *   OPS_RT_ITEMS（默认 R6,R7,R8）
 *
 * 运行（cwd=renderer）：node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r678-ai.cjs --target=dev
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, API_BASE, DESKTOP, REPO_ROOT, sleep, requirePlaywright, phonebeamProcesses } = C;

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)=(.*)$/); return m ? [m[1], m[2]] : [a.replace(/^--/, ''), '1'];
}));
const TARGET = args.target || 'dev';
const EVID_SUBDIR = args.evid || (TARGET === 'packaged' ? '../packaged/evidence-r12' : 'model-r678');
const ITEMS = (args.items || process.env.OPS_RT_ITEMS || 'R6,R7,R8').split(',').map((s) => s.trim().toUpperCase());
const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';
const ADB = process.env.ADB_PATH || 'F:\\environment\\ToolEnvironment\\adb\\platform-tools-latest-windows\\platform-tools\\adb.exe';
const PACKAGED_EXE = path.join(DESKTOP, 'out', 'OPS Desktop-win32-x64', 'OPS Desktop.exe');
const BUSINESS_ORIGIN = TARGET === 'packaged' ? 'ops-desktop://business' : BASE_URL;
// 打包态渲染器 bundle 注入的 API 基址为 http://localhost:8080；登录 Cookie 是 host-only（localhost），
// 页面内 fetch 必须使用同一 host，否则 127.0.0.1 不带 Cookie 返回 401。
const PAGE_API = TARGET === 'packaged' ? 'http://localhost:8080' : API_BASE;
const PSQL = 'F:\\database\\postgresql\\bin\\psql.exe';

const EVID_ABS = path.join(C.EVID_ROOT, EVID_SUBDIR);
function evidDir(sub) {
  const dir = path.join(EVID_ABS, sub);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function writeEvid(sub, name, data) {
  const dir = evidDir(sub);
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(C.sanitize(data), null, 2) + '\n', 'utf8');
  return file;
}
function writeEvidText(sub, name, text) {
  const dir = evidDir(sub);
  const file = path.join(dir, name);
  fs.writeFileSync(file, C.sanitizeText(text), 'utf8');
  return file;
}

// ---------- adb oracle（仅 Android） ----------

function adbShell(a) {
  try {
    return execFileSync(ADB, ['shell', ...a], { encoding: 'utf8', timeout: 10000 }).trim();
  } catch (e) { return `adb_err:${e && e.message || e}`; }
}
function adbFocus() {
  const out = adbShell(['dumpsys', 'window']);
  return out.split(/\r?\n/).filter((l) => l.includes('mCurrentFocus') || l.includes('mFocusedApp')).map((l) => l.trim()).join(' | ') || 'no_focus';
}
function adbResumed() {
  const out = adbShell(['dumpsys', 'activity', 'activities']);
  const line = out.split(/\r?\n/).find((l) => l.includes('ResumedActivity'));
  return line ? line.trim() : 'no_resumed';
}
function adbScreencap(dest) {
  try {
    const r = spawnSync(ADB, ['exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 24 * 1024 * 1024, timeout: 10000 });
    if (r.status !== 0 || !r.stdout || r.stdout.length < 1000) return { ok: false, sha256: '', bytes: 0 };
    fs.writeFileSync(dest, r.stdout);
    return { ok: true, sha256: crypto.createHash('sha256').update(r.stdout).digest('hex'), bytes: r.stdout.length };
  } catch (e) { return { ok: false, sha256: '', bytes: 0, error: String(e && e.message || e) }; }
}
function adbStartSettings() {
  adbShell(['am', 'start', '-a', 'android.settings.SETTINGS']);
}

// ---------- DB oracle（只读） ----------

function pgRows(sql) {
  const env = { ...process.env, PGPASSWORD: process.env.OPS_DB_PASSWORD || '' };
  const r = spawnSync(PSQL, ['-h', '127.0.0.1', '-p', '5440', '-U', 'ops', '-d', 'ops', '-tAc', sql], { encoding: 'utf8', env, timeout: 10000 });
  if (r.status !== 0) return [];
  return (r.stdout || '').split(/\r?\n/).filter(Boolean);
}
function pgJson(sql) {
  const lines = pgRows(sql);
  return lines.map((l) => { try { return JSON.parse(l); } catch { return l; } });
}

// ---------- API / bridge ----------

async function apiCall(page, method, apiPath, body) {
  return page.evaluate(async ({ method, apiPath, body, apiBase, target }) => {
    const me = await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json()).catch(() => ({}));
    const headers = { 'Content-Type': 'application/json' };
    if (me.csrf_token) headers['X-CSRF-Token'] = me.csrf_token;
    const res = await fetch(apiBase + '/api/v1' + apiPath, {
      method, credentials: 'include', headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }, { method, apiPath, body, apiBase: TARGET === 'packaged' ? PAGE_API : '', target: TARGET });
}

async function bridgeCall(page, method, ...a) {
  return page.evaluate(async ({ method, args: a }) => {
    const api = window.opsDesktopUI;
    if (!api || typeof api[method] !== 'function') return { ok: false, code: 'bridge_missing', message: `opsDesktopUI.${method} 不可用` };
    return api[method](...a);
  }, { method, args: a });
}

async function waitFor(page, fn, timeoutMs = 30000, intervalMs = 700, label = 'condition') {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const v = await fn();
      last = v;
      if (v) return { ok: true, value: v, waited_ms: Date.now() - started };
    } catch (e) { last = String(e && e.message || e); }
    await sleep(intervalMs);
  }
  return { ok: false, value: last, waited_ms: Date.now() - started, label };
}

async function detail(page, conversationId) {
  const r = await apiCall(page, 'GET', `/agent/conversations/${conversationId}`);
  return r.status === 200 ? r.body : null;
}

function slimMessages(detailBody) {
  const msgs = (detailBody && detailBody.messages) || [];
  return msgs.map((m) => ({
    seq: m.seq, role: m.role, content: String(m.content || '').slice(0, 1200),
    tool_name: m.tool_name || null,
    tool_call_id: m.tool_call_id || null,
    tool_calls: Array.isArray(m.tool_calls)
      ? m.tool_calls.map((t) => ({ id: t.id || null, name: t.name || (t.function && t.function.name) || null, arguments: String((t.arguments ?? (t.function && t.function.arguments)) || '').slice(0, 400) }))
      : [],
    attachments: Array.isArray(m.attachments) ? m.attachments.length : 0,
  }));
}
function slimActions(detailBody) {
  const acts = (detailBody && detailBody.actions) || [];
  return acts.map((a) => ({
    id: a.id, tool_name: a.tool_name, status: a.status, target_name: a.target && a.target.name,
    error: a.error || null, result_summary: String(a.result_summary || '').slice(0, 200),
    created_at: a.created_at,
  }));
}

// ---------- Electron 启动/登录 ----------

async function launch() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), `ops-rt-${TARGET}-`));
  const launchEnv = { ...process.env };
  delete launchEnv.PHONEBEAM_EXE;
  delete launchEnv.PHONE_BRIDGE_EXE;
  delete launchEnv.ELECTRON_RUN_AS_NODE;
  const opts = { env: launchEnv, timeout: 60000 };
  if (TARGET === 'packaged') {
    launchEnv.OPS_DESKTOP_ALLOW_LOCAL_API = '1';
    launchEnv.OPS_DESKTOP_DEV_URL = PAGE_API;
    opts.executablePath = PACKAGED_EXE;
    opts.args = [`--user-data-dir=${profile}`];
  } else {
    launchEnv.OPS_DESKTOP_DEV_URL = BASE_URL;
    opts.executablePath = path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe');
    opts.args = [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`];
  }
  const app = await _electron.launch(opts);
  const page = await app.firstWindow();
  await page.waitForURL(/^(ops-desktop|https?):\/\//, { timeout: 30000 }).catch(() => undefined);
  return { app, page, profile };
}

async function login(page) {
  await page.goto(BUSINESS_ORIGIN + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
  await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  const loginWait = await waitFor(page, async () => page.evaluate(async (apiBase) => (await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' })).status === 200, TARGET === 'packaged' ? PAGE_API : ''), 20000, 500, 'login');
  if (!loginWait.ok) throw new Error('登录失败：/auth/me 未返回 200');
}

/**
 * 撤销本人全部 pending/active 设备租约（只撤销，不删历史证据）。
 * 服务端 §4.4 互斥：同一用户同时只允许一个活动 act 租约、同一设备只允许一个活动租约；
 * 连续跑 R6→R7→R8 时若上一项租约仍 active，下一项在设备选择器提交会 409 device_foreground_busy（表现为 grant=null）。
 */
async function revokeAllActiveGrants(page) {
  const convs = await apiCall(page, 'GET', '/agent/conversations?limit=100');
  const items = (convs.body && convs.body.items) || [];
  let revoked = 0;
  for (const c of items) {
    const g = await apiCall(page, 'GET', `/agent/conversations/${c.id}/device-grants`);
    for (const grant of (g.body && g.body.grants) || []) {
      if (grant.state === 'pending' || grant.state === 'active') {
        const d = await apiCall(page, 'DELETE', `/agent/device-grants/${grant.id}`);
        if (d.status === 200) revoked += 1;
      }
    }
  }
  return revoked;
}

async function prepare(page, evid) {
  await apiCall(page, 'PUT', '/admin/system-settings', { agent_feature: { name: 'device_connector', enabled: true } });
  // RT_PHONEBEAM_EXE：可选，指定「高级覆盖 exePath」（排障路径，正常留空）。
  // 用途：本机存在外部清理守卫按进程名 phonebeam.exe 杀随包运行时时，用同哈希改名副本走覆盖 exePath 复验。
  const overrideExe = process.env.RT_PHONEBEAM_EXE || '';
  const conn = await bridgeCall(page, 'deviceSetSettings', overrideExe
    ? { enabled: true, aiConsent: true, exePath: overrideExe }
    : { enabled: true, aiConsent: true });
  // 清理遗留 pending/active 租约（只撤销，不删除历史证据）
  const revoked = await revokeAllActiveGrants(page);
  await sleep(2500);
  await page.goto(BUSINESS_ORIGIN + '/agent', { waitUntil: 'domcontentloaded' });
  const accSetup = await page.evaluate(async (apiBase) => {
    const me = await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json());
    const raw = await fetch(apiBase + '/api/v1/accounts', { credentials: 'include' }).then((r) => r.json());
    const list = Array.isArray(raw) ? raw : (raw.items || raw.accounts || []);
    const acc = list[0];
    if (acc) localStorage.setItem(`ops.currentAccount.v2:${me.user_id ?? me.username}:${me.workspace.id}`, acc.id);
    return { user_key: me.user_id ?? me.username, workspace_id: me.workspace && me.workspace.id, account_id: acc && acc.id, account_name: acc && acc.name, account_count: list.length };
  }, TARGET === 'packaged' ? API_BASE : '');
  writeEvid('env', 'account-selection.json', { target: TARGET, ...accSetup, set_at: new Date().toISOString() });
  await sleep(300);
  const caps = await apiCall(page, 'GET', '/agent/device/capabilities');
  writeEvid('env', 'model-capabilities.json', {
    target: TARGET,
    connector_settings: conn,
    runtime_override_exe: overrideExe || null,
    account_selection: accSetup,
    revoked_stale_grants: revoked,
    capabilities: caps.body,
    checked_at: new Date().toISOString(),
  });
  return { conn, caps: caps.body, revoked, account: accSetup, runtime_override_exe: overrideExe || null };
}

// ---------- 页面交互 ----------

/** O-4 复核：等待隐私说明弹窗（若出现），正常点击「我知道了」，确认遮罩消失且不复发。 */
async function dismissPrivacyAndAudit(page) {
  const audit = { dialog_seen: false, clicked_ok: false, hidden_after_click: null, stays_hidden_after_2500ms: null, overlays_after: [] };
  const dialog = page.locator('[role="dialog"]').filter({ hasText: '智能体隐私说明' }).first();
  const appeared = await dialog.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false);
  audit.dialog_seen = appeared;
  const btn = page.getByRole('button', { name: '我知道了', exact: true });
  if (appeared || await btn.isVisible().catch(() => false)) {
    await btn.click({ timeout: 3000 }).catch((e) => { audit.click_error = String(e && e.message || e).slice(0, 160); });
    await btn.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => undefined);
    await dialog.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => undefined);
    audit.hidden_after_click = !(await dialog.isVisible().catch(() => false));
    await sleep(2500);
    audit.stays_hidden_after_2500ms = !(await dialog.isVisible().catch(() => false));
    audit.overlays_after = await page.evaluate(() => [...document.querySelectorAll('.animate-dialog-backdrop-in')]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length);
  } else {
    audit.hidden_after_click = true;
    audit.stays_hidden_after_2500ms = true;
  }
  return audit;
}

function rowsDump(page) {
  return page.evaluate(() => [...document.querySelectorAll('.device-picker-row')].map((el) => ({
    testid: el.getAttribute('data-testid'), disabled: el.disabled, ariaChecked: el.getAttribute('aria-checked'),
    text: (el.textContent || '').trim().slice(0, 100),
  })));
}

/** 新建对话 + ?pick=1 打开选择器 → 选择指定平台行 → 提交 → 等租约 active + observing。 */
async function openConversationWithDevice(page, title, platformWanted) {
  const out = { platform_wanted: platformWanted, checks: {} };
  const conv = await apiCall(page, 'POST', '/agent/conversations', { title });
  out.conversation_id = conv.body && conv.body.id;
  if (!out.conversation_id) throw new Error(`创建对话失败 HTTP ${conv.status}`);
  await page.goto(BUSINESS_ORIGIN + `/agent/c/${out.conversation_id}?pick=1`, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  out.privacy_audit = await dismissPrivacyAndAudit(page);

  const picker = page.getByTestId('device-picker');
  const pickerSeen = await picker.waitFor({ state: 'visible', timeout: 20000 }).then(() => true).catch(() => false);
  out.picker_seen = pickerSeen;
  if (!pickerSeen) {
    // 也许隐私弹窗刚关或 pick=1 尚未触发；尝试通过设备坞按钮打开
    await page.getByTestId('agent-device-toggle').click({ timeout: 5000 }).catch(() => undefined);
    await page.getByTestId('device-dock-pick').click({ timeout: 5000 }).catch(() => undefined);
    await picker.waitFor({ state: 'visible', timeout: 12000 }).catch(() => undefined);
  }
  out.picker_rows = await rowsDump(page);
  await picker.waitFor({ state: 'visible', timeout: 15000 });
  const consent = picker.getByTestId('device-picker-consent');
  if (!(await consent.isChecked().catch(() => false))) await consent.check();

  const enabledRows = picker.locator('[data-testid^="device-picker-row-"]:not([disabled])');
  await enabledRows.first().waitFor({ state: 'visible', timeout: 15000 });
  const allEnabled = await enabledRows.all();
  let targetRow = null;
  for (const r of allEnabled) {
    const txt = ((await r.textContent().catch(() => '')) || '').toLowerCase();
    if (txt.includes(platformWanted)) { targetRow = r; break; }
  }
  if (!targetRow) targetRow = allEnabled[0];
  out.target_row_testid = await targetRow.getAttribute('data-testid').catch(() => null);
  out.target_row_text = ((await targetRow.textContent().catch(() => '')) || '').trim().slice(0, 100);
  await targetRow.click({ timeout: 10000 });
  const submit = picker.getByTestId('device-picker-submit');
  await waitFor(page, async () => submit.isEnabled().catch(() => false), 8000, 400, 'submit-enabled');
  await submit.click();
  // 选择器应随授权创建自动关闭；超时则取消关闭（避免遮罩拦截）
  const closed = await picker.waitFor({ state: 'hidden', timeout: 6000 }).then(() => true).catch(() => false);
  if (!closed) {
    await picker.getByTestId('device-picker-cancel').click({ timeout: 2000 }).catch(() => undefined);
    await picker.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => undefined);
  }
  out.picker_auto_closed = closed;

  // 找租约并等 active
  let grant = null;
  const waitGrant = await waitFor(page, async () => {
    const gs = await apiCall(page, 'GET', `/agent/conversations/${out.conversation_id}/device-grants`);
    const list = (gs.body && gs.body.grants) || [];
    grant = list.find((g) => g.state === 'pending' || g.state === 'active') || null;
    return grant && grant.state === 'active' ? grant : null;
  }, 30000, 800, 'grant-active');
  out.grant = grant;
  out.grant_wait = { ok: waitGrant.ok, waited_ms: waitGrant.waited_ms };
  await sleep(1500);

  // 打开设备坞（若收起）并等待观察态
  if (!(await page.getByTestId('device-handoff').isVisible().catch(() => false))) {
    await page.getByTestId('agent-device-toggle').click({ timeout: 8000 }).catch(() => undefined);
    await sleep(800);
  }
  const phase = await waitFor(page, async () => page.evaluate(() => {
    const el = document.querySelector('[data-testid="device-control-state"]');
    return el ? el.getAttribute('data-phase') : null;
  }), 20000, 600, 'phase');
  out.phase_after_grant = phase.value;
  out.phase_wait = { ok: phase.ok, waited_ms: phase.waited_ms };
  return out;
}

async function sendMessage(page, text) {
  const composer = page.getByRole('textbox', { name: '发送消息' }).or(page.locator('textarea').last());
  await composer.waitFor({ state: 'visible', timeout: 15000 });
  await waitFor(page, async () => composer.isEnabled().catch(() => false), 20000, 500, 'composer-enabled');
  await composer.click();
  await composer.fill(text);
  const sendBtn = page.getByRole('button', { name: '发送', exact: true });
  await sendBtn.click({ timeout: 10000 });
  return { sent_at: new Date().toISOString(), text };
}

// ---------- 上游瞬时失败重试（不改变验收口径：仍是真实模型 + 真实设备，仅对失败 run 重发同一条消息） ----------
// 背景（2026-12-19 第七轮复验）：Magpie 免费 WorkBuddy 账号偶发 403 "restricted this account for unusual activity"，
// 服务端把上游 401/403 统一映射为 ai_key_invalid 并终结本次 run；等待后重发同一提示即可成功（上游账号恢复/轮换）。
const MODEL_RETRY_MAX = Math.max(1, Number(process.env.OPS_RT_MODEL_RETRY_MAX || 12));
const MODEL_RETRY_GAP_MS = Math.max(0, Number(process.env.OPS_RT_MODEL_RETRY_GAP_MS || 15000));
function isTransientRunFailure(run) {
  if (!run || run.status !== 'failed') return false;
  const code = String(run.error_code || '');
  return ['ai_key_invalid', 'ai_rate', 'ai_upstream', 'ai_network', 'ai_timeout', 'ai_unavailable', 'ai_service'].some((p) => code.startsWith(p));
}
function runKeyOf(run) { return run ? `${run.id || ''}|${run.started_at || ''}` : ''; }

/** 发送提示并等新的待确认卡；若新 run 因上游瞬时失败终结则等待后重发同一提示（最多 MODEL_RETRY_MAX 次）。 */
async function sendPromptForCard(page, conversationId, knownCardIds, text, timeoutMs = 150000) {
  const attempts = [];
  let lastPrompt = null;
  let lastCard = null;
  for (let i = 1; i <= MODEL_RETRY_MAX; i += 1) {
    const pre = await detail(page, conversationId);
    const preRunKey = runKeyOf(pre && pre.last_run);
    const prompt = await sendMessage(page, text);
    lastPrompt = prompt;
    const res = await waitFor(page, async () => {
      const d = await detail(page, conversationId);
      if (!d) return null;
      const pending = (d.actions || []).find((a) => a.tool_name === 'device_command' && a.status === 'pending' && !knownCardIds.has(a.id));
      if (pending) return { kind: 'card' };
      const lr = d.last_run;
      if (!d.active_run && lr && runKeyOf(lr) !== preRunKey && lr.status === 'failed') return { kind: 'run_failed', run: lr };
      return null;
    }, timeoutMs, 1500, 'pending-card');
    if (res.ok && res.value && res.value.kind === 'card') {
      // 卡已出现：沿用原 waitForNewPendingCard 的 DOM 可见性确认（API 立即命中）
      lastCard = await waitForNewPendingCard(page, conversationId, knownCardIds, 3000);
      if (lastCard.ok && lastCard.pending) return { prompt: lastPrompt, card: lastCard, retry: attempts };
      attempts.push({ attempt: i, sent_at: prompt.sent_at, outcome: 'card_not_visible', waited_ms: res.waited_ms });
      break;
    }
    if (res.ok && res.value && res.value.kind === 'run_failed') {
      const lr = res.value.run;
      attempts.push({ attempt: i, sent_at: prompt.sent_at, outcome: 'run_failed', error_code: lr.error_code || '', error_message: String(lr.error_message || '').slice(0, 160), waited_ms: res.waited_ms });
      if (!isTransientRunFailure(lr)) break;
      if (i < MODEL_RETRY_MAX) await sleep(MODEL_RETRY_GAP_MS);
      continue;
    }
    attempts.push({ attempt: i, sent_at: prompt.sent_at, outcome: 'timeout', waited_ms: res.waited_ms });
    break;
  }
  if (!lastCard) lastCard = await waitForNewPendingCard(page, conversationId, knownCardIds, 3000);
  return { prompt: lastPrompt, card: lastCard, retry: attempts };
}

/** 发送提示并等新的 assistant 文本回复；若新 run 因上游瞬时失败终结则等待后重发同一提示（最多 MODEL_RETRY_MAX 次）。 */
async function sendPromptForReply(page, conversationId, baselineMsgCount, text, timeoutMs = 120000) {
  const attempts = [];
  let lastPrompt = null;
  for (let i = 1; i <= MODEL_RETRY_MAX; i += 1) {
    const pre = await detail(page, conversationId);
    const preRunKey = runKeyOf(pre && pre.last_run);
    const prompt = await sendMessage(page, text);
    lastPrompt = prompt;
    const res = await waitFor(page, async () => {
      const d = await detail(page, conversationId);
      if (!d || d.active_run) return null;
      const msgs = d.messages || [];
      const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant' && String(m.content || '').trim());
      if (lastAssistant && msgs.length > baselineMsgCount && msgs.indexOf(lastAssistant) >= baselineMsgCount) {
        return { kind: 'reply', content: String(lastAssistant.content || '').trim(), detail: d };
      }
      const lr = d.last_run;
      if (lr && runKeyOf(lr) !== preRunKey && lr.status === 'failed') return { kind: 'run_failed', run: lr, detail: d };
      return null;
    }, timeoutMs, 1500, 'assistant-reply');
    if (res.ok && res.value && res.value.kind === 'reply') {
      return { prompt: lastPrompt, reply: { ok: true, waited_ms: res.waited_ms, content: res.value.content, detail: res.value.detail }, retry: attempts };
    }
    if (res.ok && res.value && res.value.kind === 'run_failed') {
      const lr = res.value.run;
      attempts.push({ attempt: i, sent_at: prompt.sent_at, outcome: 'run_failed', error_code: lr.error_code || '', error_message: String(lr.error_message || '').slice(0, 160), waited_ms: res.waited_ms });
      if (!isTransientRunFailure(lr)) return { prompt: lastPrompt, reply: { ok: false, waited_ms: res.waited_ms, content: '', detail: res.value.detail }, retry: attempts };
      if (i < MODEL_RETRY_MAX) await sleep(MODEL_RETRY_GAP_MS);
      continue;
    }
    attempts.push({ attempt: i, sent_at: prompt.sent_at, outcome: 'timeout', waited_ms: res.waited_ms });
    return { prompt: lastPrompt, reply: { ok: false, waited_ms: res.waited_ms, content: '', detail: await detail(page, conversationId) }, retry: attempts };
  }
  return { prompt: lastPrompt, reply: { ok: false, waited_ms: 0, content: '', detail: await detail(page, conversationId) }, retry: attempts };
}

/** 等待某对话新增一张 pending 的 device_command 卡（优先以 API 为准，再确认 DOM 卡可见）。 */
async function waitForNewPendingCard(page, conversationId, knownCardIds, timeoutMs = 120000) {
  const res = await waitFor(page, async () => {
    const d = await detail(page, conversationId);
    const acts = (d && d.actions) || [];
    const pending = acts.find((a) => a.tool_name === 'device_command' && a.status === 'pending' && !knownCardIds.has(a.id));
    return pending ? { detail: d, pending } : null;
  }, timeoutMs, 1500, 'pending-card');
  if (!res.ok || !res.value) return { ok: false, waited_ms: res.waited_ms, detail: await detail(page, conversationId) };
  const { pending, detail: d } = res.value;
  // DOM 卡出现
  const domVisible = await waitFor(page, async () => {
    const cards = page.getByTestId('device-action-card');
    const n = await cards.count();
    for (let i = n - 1; i >= 0; i -= 1) {
      const c = cards.nth(i);
      if (!(await c.isVisible().catch(() => false))) continue;
      const stateTxt = ((await c.getByTestId('device-action-card-state').textContent().catch(() => '')) || '').trim();
      const txt = ((await c.textContent().catch(() => '')) || '');
      if (stateTxt.includes('待确认')) return { index: i, text: txt.trim().slice(0, 400), state: stateTxt };
    }
    return null;
  }, 15000, 600, 'card-dom');
  return { ok: true, waived_ms: res.waited_ms, pending, detail: d, dom: domVisible.value, dom_ok: domVisible.ok };
}

/** 等待对话里出现新的 assistant 最终文本且 run 结束。 */
async function waitForAssistantReply(page, conversationId, baselineMsgCount, timeoutMs = 120000) {
  const res = await waitFor(page, async () => {
    const d = await detail(page, conversationId);
    if (!d) return null;
    const msgs = d.messages || [];
    const active = d.active_run;
    if (active) return null;
    if (msgs.length <= baselineMsgCount) return null;
    const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant' && String(m.content || '').trim());
    if (!lastAssistant) return null;
    // 确认最后一个 assistant 在我们基线之后
    const idx = msgs.indexOf(lastAssistant);
    if (idx < baselineMsgCount) return null;
    return { detail: d, content: String(lastAssistant.content || '').trim() };
  }, timeoutMs, 1500, 'assistant-reply');
  return { ok: res.ok, waited_ms: res.waited_ms, content: res.value && res.value.content || '', detail: res.value && res.value.detail || null };
}

async function waitCommandSucceeded(page, conversationId, cardId, timeoutMs = 30000) {
  const res = await waitFor(page, async () => {
    const r = await apiCall(page, 'GET', `/agent/device/commands?conversation_id=${conversationId}`);
    const cmds = (r.body && r.body.commands) || [];
    const c = cmds.find((x) => x.card_id === cardId);
    return c && (c.state === 'succeeded' || c.state === 'failed' || c.state === 'expired' || c.state === 'timeout' || c.state === 'unknown_outcome') ? c : null;
  }, timeoutMs, 800, 'command-terminal');
  return { ok: res.ok, waited_ms: res.waited_ms, command: res.value || null };
}

async function snapshotsOf(conversationId) {
  return pgJson(`SELECT json_build_object('id',id,'width',width,'height',height,'sha256',sha256,'created_at',created_at) FROM agent_device_snapshot WHERE conversation_id='${conversationId}' ORDER BY created_at ASC`);
}

// ---------- R-6 Android ----------

async function runR6(page) {
  const sub = 'r6-android-ai';
  const out = { started_at: new Date().toISOString(), platform: 'android', checks: {} };
  adbStartSettings();
  await sleep(1800);
  out.adb_before = { focus: adbFocus(), resumed: adbResumed(), screen: adbScreencap(path.join(evidDir(sub), 'android-before.png')) };
  const conv = await openConversationWithDevice(page, 'DC06-RT R-6 Android AI闭环（真模型）', 'android');
  out.conversation = conv;
  out.checks.no_vision_false = out.conversation.phase_after_grant !== 'no_vision';
  const baseline = (await detail(page, out.conversation.conversation_id)).messages.length;
  const knownCards = new Set();
  const r6Prompt = await sendPromptForCard(page, out.conversation.conversation_id, knownCards, '请先查看当前手机画面，然后点按屏幕上的「WLAN 和互联网」这个设置项（只点这一下，点完先停下，不要做其他操作）。', 150000);
  out.prompt = r6Prompt.prompt;
  out.prompt_retry = r6Prompt.retry;
  const card = r6Prompt.card;
  out.card = { ok: card.ok, waited_ms: card.waited_ms, pending: card.pending || null, dom: card.dom || null, dom_ok: card.dom_ok || false };
  out.detail_at_card = card.detail ? { messages: slimMessages(card.detail), actions: slimActions(card.detail), last_run: card.detail.last_run || null } : null;
  const cardShot = path.join(evidDir(sub), 'r6-android-card-pending.png');
  await page.screenshot({ path: cardShot, fullPage: false }).catch(() => undefined);
  out.card_screenshot = `docs/42-evidence/DEV-DC06-RT/${EVID_SUBDIR}/${sub}/r6-android-card-pending.png`;
  if (!card.ok || !card.pending) {
    out.verdict = 'FAIL';
    out.reason = '未生成待确认卡';
    out.finished_at = new Date().toISOString();
    return out;
  }
  knownCards.add(card.pending.id);
  // 确认前校验：只有这一张待确认卡、没有批量按钮
  out.redline = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-testid="device-action-card"]')];
    const pending = cards.filter((c) => ((c.querySelector('[data-testid="device-action-card-state"]') || {}).textContent || '').includes('待确认'));
    const buttons = [...document.querySelectorAll('button, a')].map((b) => (b.textContent || '').trim());
    return { card_count: cards.length, pending_count: pending.length, batch_hits: buttons.filter((t) => /全部执行|批量执行|一键/.test(t)).length };
  });

  // 点击确认（逐张）
  const cardEl = page.getByTestId('device-action-card').filter({ hasText: '待确认' }).last();
  await cardEl.getByTestId('device-action-card-confirm').click({ timeout: 10000 });
  const cmd = await waitCommandSucceeded(page, out.conversation.conversation_id, card.pending.id, 30000);
  out.command_after_confirm = cmd;
  const stateAfter = await waitFor(page, async () => page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-testid="device-action-card-state"]')];
    return els.map((e) => (e.textContent || '').trim());
  }).then((arr) => (arr.length && arr[arr.length - 1].includes('已执行') ? arr[arr.length - 1] : null)), 15000, 600, 'card-executed');
  out.card_state_after_confirm = stateAfter.value;
  const postShot = path.join(evidDir(sub), 'r6-android-card-executed.png');
  await page.screenshot({ path: postShot, fullPage: false }).catch(() => undefined);
  out.card_executed_screenshot = `docs/42-evidence/DEV-DC06-RT/${EVID_SUBDIR}/${sub}/r6-android-card-executed.png`;

  // adb oracle：等页面变化（最多 20s）
  const adbWait = await waitFor(page, async () => {
    const f = adbFocus();
    const changed = out.adb_before.focus && !/SettingsHomepageActivity/.test(f) && /Wlan|NetworkDashboard|Settings/.test(f);
    return changed ? { focus: adbFocus(), resumed: adbResumed() } : null;
  }, 20000, 1000, 'adb-page-change');
  out.adb_after = { ...(adbWait.value || { focus: adbFocus(), resumed: adbResumed() }), screen: adbScreencap(path.join(evidDir(sub), 'android-after.png')), waited_ms: adbWait.waited_ms };
  out.checks.page_changed = Boolean(adbWait.ok);
  out.checks.screen_hash_changed = out.adb_before.screen.sha256 !== out.adb_after.screen.sha256;

  // 后观察确认：再发一条让模型 observe 当前画面并描述
  const beforeObserveCount = ((await detail(page, out.conversation.conversation_id)).messages || []).length;
  const r6Follow = await sendPromptForReply(page, out.conversation.conversation_id, beforeObserveCount, '请再次查看手机当前画面，并用一句话告诉我现在显示的是哪个页面。', 120000);
  out.followup_prompt = r6Follow.prompt;
  out.followup_retry = r6Follow.retry;
  const reply = r6Follow.reply;
  out.followup_reply = { ok: reply.ok, waited_ms: reply.waited_ms, content: reply.content };
  const finalDetail = reply.detail || await detail(page, out.conversation.conversation_id);
  out.transcript = { messages: slimMessages(finalDetail), actions: slimActions(finalDetail), last_run: finalDetail.last_run || null };
  out.snapshots = await snapshotsOf(out.conversation.conversation_id);
  out.checks.observe_after_confirm = out.snapshots.length >= 2 && out.snapshots.some((s) => s.sha256 !== out.snapshots[0].sha256);
  out.checks.model_tool_calls = (out.transcript.messages || []).some((m) => m.tool_name === 'device_observe' || (m.tool_calls || []).some((t) => t.name === 'device_observe'))
    && (out.transcript.messages || []).some((m) => m.tool_name === 'device_tap' || (m.tool_calls || []).some((t) => t.name === 'device_tap'));
  out.checks.observe_image_attached = (out.transcript.messages || []).some((m) => m.tool_name === 'device_observe' && m.attachments > 0);
  out.verdict = (out.card.ok && out.checks.page_changed && out.checks.screen_hash_changed && out.checks.observe_after_confirm && out.checks.model_tool_calls) ? 'PASS' : 'PARTIAL';
  out.finished_at = new Date().toISOString();
  writeEvid(sub, 'r6-android-ai.json', out);
  return out;
}

// ---------- R-7 iOS ----------

async function runR7(page) {
  const sub = 'r7-ios-ai';
  const out = { started_at: new Date().toISOString(), platform: 'ios' };
  const conv = await openConversationWithDevice(page, 'DC06-RT R-7 iOS AI闭环（真模型）', 'ios');
  out.conversation = conv;
  const baseline = (await detail(page, out.conversation.conversation_id)).messages.length;
  const knownCards = new Set();
  const r7Prompt = await sendPromptForCard(page, out.conversation.conversation_id, knownCards, '请先查看当前手机画面，然后点按屏幕上一个清晰可辨认的按钮或图标（例如某个应用图标或设置项），让画面发生变化；只点一次，点完先停下，不要做其他操作。', 150000);
  out.prompt = r7Prompt.prompt;
  out.prompt_retry = r7Prompt.retry;
  const card = r7Prompt.card;
  out.card = { ok: card.ok, waited_ms: card.waited_ms, pending: card.pending || null, dom: card.dom || null, dom_ok: card.dom_ok || false };
  out.detail_at_card = card.detail ? { messages: slimMessages(card.detail), actions: slimActions(card.detail), last_run: card.detail.last_run || null } : null;
  const cardShot = path.join(evidDir(sub), 'r7-ios-card-pending.png');
  await page.screenshot({ path: cardShot, fullPage: false }).catch(() => undefined);
  out.card_screenshot = `docs/42-evidence/DEV-DC06-RT/${EVID_SUBDIR}/${sub}/r7-ios-card-pending.png`;
  if (!card.ok || !card.pending) {
    out.verdict = 'FAIL';
    out.reason = '未生成待确认卡';
    out.finished_at = new Date().toISOString();
    writeEvid(sub, 'r7-ios-ai.json', out);
    return out;
  }
  knownCards.add(card.pending.id);
  const preSnapshots = await snapshotsOf(out.conversation.conversation_id);
  out.snapshots_before_confirm = preSnapshots;

  const cardEl = page.getByTestId('device-action-card').filter({ hasText: '待确认' }).last();
  await cardEl.getByTestId('device-action-card-confirm').click({ timeout: 10000 });
  const cmd = await waitCommandSucceeded(page, out.conversation.conversation_id, card.pending.id, 30000);
  out.command_after_confirm = cmd;
  const stateAfter = await waitFor(page, async () => page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-testid="device-action-card-state"]')];
    return els.map((e) => (e.textContent || '').trim());
  }).then((arr) => (arr.length && arr[arr.length - 1].includes('已执行') ? arr[arr.length - 1] : null)), 15000, 600, 'card-executed');
  out.card_state_after_confirm = stateAfter.value;
  const postShot = path.join(evidDir(sub), 'r7-ios-card-executed.png');
  await page.screenshot({ path: postShot, fullPage: false }).catch(() => undefined);
  out.card_executed_screenshot = `docs/42-evidence/DEV-DC06-RT/${EVID_SUBDIR}/${sub}/r7-ios-card-executed.png`;

  // 后观察确认
  const beforeObserveCount = ((await detail(page, out.conversation.conversation_id)).messages || []).length;
  const r7Follow = await sendPromptForReply(page, out.conversation.conversation_id, beforeObserveCount, '请再次查看当前手机屏幕，描述现在显示的内容，并确认画面是否与点击前不同。', 120000);
  out.followup_prompt = r7Follow.prompt;
  out.followup_retry = r7Follow.retry;
  const reply = r7Follow.reply;
  out.followup_reply = { ok: reply.ok, waited_ms: reply.waited_ms, content: reply.content };
  const finalDetail = reply.detail || await detail(page, out.conversation.conversation_id);
  out.transcript = { messages: slimMessages(finalDetail), actions: slimActions(finalDetail), last_run: finalDetail.last_run || null };
  out.snapshots = await snapshotsOf(out.conversation.conversation_id);
  out.checks = {
    observe_after_confirm: out.snapshots.length >= 2 && out.snapshots.some((s) => s.sha256 !== out.snapshots[0].sha256),
    model_tool_calls: (out.transcript.messages || []).some((m) => m.tool_name === 'device_observe' || (m.tool_calls || []).some((t) => t.name === 'device_observe'))
      && (out.transcript.messages || []).some((m) => m.tool_name === 'device_tap' || (m.tool_calls || []).some((t) => t.name === 'device_tap')),
    observe_image_attached: (out.transcript.messages || []).some((m) => m.tool_name === 'device_observe' && m.attachments > 0),
  };
  out.verdict = (out.card.ok && cmd.ok && cmd.command && cmd.command.state === 'succeeded' && out.checks.observe_after_confirm && out.checks.model_tool_calls) ? 'PASS' : 'PARTIAL';
  out.finished_at = new Date().toISOString();
  writeEvid(sub, 'r7-ios-ai.json', out);
  return out;
}

// ---------- R-8 人工接管 / 确认卡取消 / O-4 ----------

async function runR8(page) {
  const sub = 'r8-handoff-model';
  const out = { started_at: new Date().toISOString(), platform: 'android' };
  adbStartSettings();
  await sleep(1600);
  const conv = await openConversationWithDevice(page, 'DC06-RT R-8 人工接管与确认卡取消（真模型）', 'android');
  out.conversation = conv;
  out.checks = { privacy_ok: conv.privacy_audit && conv.privacy_audit.stays_hidden_after_2500ms === true };

  // ---- ① 确认卡取消 ----
  const r8Cancel = await sendPromptForCard(page, out.conversation.conversation_id, new Set(), '请先查看当前手机画面，然后点按屏幕上的「WLAN 和互联网」这个设置项（只点这一下，点完先停下）。', 150000);
  out.cancel_prompt = r8Cancel.prompt;
  out.cancel_prompt_retry = r8Cancel.retry;
  const card1 = r8Cancel.card;
  out.cancel_card = { ok: card1.ok, waited_ms: card1.waited_ms, pending: card1.pending || null, dom: card1.dom || null };
  if (card1.ok && card1.pending) {
    out.phase_before_cancel = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="device-control-state"]');
      return el ? { phase: el.getAttribute('data-phase'), text: el.textContent } : null;
    });
    const cardEl1 = page.getByTestId('device-action-card').filter({ hasText: '待确认' }).last();
    await cardEl1.getByTestId('device-action-card-cancel').click({ timeout: 10000 });
    const c1State = await waitFor(page, async () => page.evaluate(() => {
      const els = [...document.querySelectorAll('[data-testid="device-action-card-state"]')];
      return els.map((e) => (e.textContent || '').trim());
    }).then((arr) => (arr.length && arr[arr.length - 1].includes('已取消') ? arr[arr.length - 1] : null)), 10000, 500, 'card-cancelled');
    out.cancel_card.ui_state_after = c1State.value;
    const cmdsAfterCancel = await apiCall(page, 'GET', `/agent/device/commands?conversation_id=${out.conversation.conversation_id}`);
    out.cancel_card.commands_for_card = ((cmdsAfterCancel.body && cmdsAfterCancel.body.commands) || []).filter((c) => c.card_id === card1.pending.id).length;
    out.cancel_card.db_action_status = pgRows(`SELECT status FROM agent_action WHERE id='${card1.pending.id}'`)[0] || null;
    const ds = await detail(page, out.conversation.conversation_id);
    out.cancel_card.actions_after = slimActions(ds);
    out.checks.card_cancel_ui = Boolean(c1State.ok);
    out.checks.card_cancel_no_command = out.cancel_card.commands_for_card === 0;
    out.checks.card_cancel_db_rejected = out.cancel_card.db_action_status === 'rejected';
    const shot = path.join(evidDir(sub), 'r8-card-cancelled.png');
    await page.screenshot({ path: shot, fullPage: false }).catch(() => undefined);
    out.card_cancelled_screenshot = `docs/42-evidence/DEV-DC06-RT/${EVID_SUBDIR}/${sub}/r8-card-cancelled.png`;
  }

  // ---- ② 等待确认时点人工接管 ----
  const r8Handoff = await sendPromptForCard(page, out.conversation.conversation_id, new Set(card1.pending ? [card1.pending.id] : []), '刚才的取消不算。请再次查看当前手机画面，然后点按屏幕上的「WLAN 和互联网」这个设置项（只点这一下，点完先停下）。', 150000);
  out.handoff_prompt = r8Handoff.prompt;
  out.handoff_prompt_retry = r8Handoff.retry;
  const card2 = r8Handoff.card;
  out.handoff_card = { ok: card2.ok, waited_ms: card2.waited_ms, pending: card2.pending || null, dom: card2.dom || null };
  if (card2.ok && card2.pending) {
    out.phase_before_handoff = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="device-control-state"]');
      return el ? { phase: el.getAttribute('data-phase'), text: el.textContent } : null;
    });
    // O-4：命中测试 —— device-handoff 中心点最上层元素必须属于该按钮；隐私遮罩必须不在
    out.handoff_hit_test = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="device-handoff"]');
      if (!btn) return { found: false };
      const r = btn.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const top = document.elementFromPoint(cx, cy);
      const overlays = [...document.querySelectorAll('.animate-dialog-backdrop-in')].filter((el) => {
        const rr = el.getBoundingClientRect(); return rr.width > 0 && rr.height > 0;
      }).map((el) => ({ cls: String(el.className).slice(0, 80), text: (el.textContent || '').trim().slice(0, 60) }));
      return {
        found: true, rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        top_tag: top ? top.tagName : null, top_testid: top ? top.getAttribute('data-testid') : null,
        top_cls: top ? String(top.className).slice(0, 80) : null,
        is_button_or_descendant: Boolean(top && (top === btn || btn.contains(top))),
        overlays_visible: overlays.length, overlays,
      };
    });
    out.checks.handoff_not_blocked = out.handoff_hit_test && out.handoff_hit_test.is_button_or_descendant === true;
    const pendingShot = path.join(evidDir(sub), 'r8-before-handoff-pending.png');
    await page.screenshot({ path: pendingShot, fullPage: false }).catch(() => undefined);
    out.before_handoff_screenshot = `docs/42-evidence/DEV-DC06-RT/${EVID_SUBDIR}/${sub}/r8-before-handoff-pending.png`;

    // 正常点击（不使用 force）
    let handoffClickError = null;
    try {
      await page.getByTestId('device-handoff').click({ timeout: 8000 });
    } catch (e) { handoffClickError = String(e && e.message || e).slice(0, 300); }
    out.handoff_click_error = handoffClickError;
    const phaseWait = await waitFor(page, async () => page.evaluate(() => {
      const el = document.querySelector('[data-testid="device-control-state"]');
      return el && el.getAttribute('data-phase') === 'human_owned' ? { phase: 'human_owned', text: el.textContent } : null;
    }), 15000, 500, 'human_owned');
    out.phase_after_handoff = phaseWait.value;
    out.handoff_via = handoffClickError ? 'click_failed' : 'ui_button_normal_click';
    // 租约终态
    const grantWait = await waitFor(page, async () => {
      const gs = await apiCall(page, 'GET', `/agent/conversations/${out.conversation.conversation_id}/device-grants`);
      const g = ((gs.body && gs.body.grants) || []).find((x) => x.id === out.conversation.grant.id);
      return g && (g.state === 'revoked' || g.state === 'revoking') ? g : null;
    }, 15000, 700, 'grant-revoked');
    out.grant_after_handoff = grantWait.value;
    await sleep(1500);
    out.grant_after_handoff_final = await apiCall(page, 'GET', `/agent/conversations/${out.conversation.conversation_id}/device-grants`).then((r) => ((r.body && r.body.grants) || []).find((x) => x.id === out.conversation.grant.id) || null).catch(() => null);
    out.audit_rows = pgRows(`SELECT COALESCE((SELECT json_agg(action)::text FROM (SELECT action, success, created_at FROM audit_log WHERE target_id='${out.conversation.grant.id}' ORDER BY created_at DESC LIMIT 5) x),'[]')`)[0] || '[]';
    // 卡片状态：等 SSE 把卡片刷成「已取消」（不刷新页面），再做硬刷新复核。
    const cancelUiWait = await waitFor(page, async () => page.evaluate((cardId) => {
      const cards = [...document.querySelectorAll('[data-testid="device-action-card"]')];
      const match = cards.find((c) => (c.textContent || '').includes('手机操作确认') && (c.textContent || '').includes('已取消'));
      void cardId;
      return match ? true : null;
    }, card2.pending.id), 12000, 500, 'handoff-card-cancelled').catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    out.handoff_card.ui_state_wait_ok = Boolean(cancelUiWait.ok);
    out.handoff_card.ui_state_after = await page.evaluate(() => {
      const els = [...document.querySelectorAll('[data-testid="device-action-card-state"]')];
      return els.map((e) => (e.textContent || '').trim());
    }).catch(() => []);
    out.handoff_card.db_action_status = pgRows(`SELECT status FROM agent_action WHERE id='${card2.pending.id}'`)[0] || null;
    const cmdsAfterHandoff = await apiCall(page, 'GET', `/agent/device/commands?conversation_id=${out.conversation.conversation_id}`);
    out.handoff_card.commands_for_card = ((cmdsAfterHandoff.body && cmdsAfterHandoff.body.commands) || []).filter((c) => c.card_id === card2.pending.id).length;
    const ds = await detail(page, out.conversation.conversation_id);
    out.actions_after_handoff = slimActions(ds);
    // 硬刷新：确认「已取消」来自服务端状态映射（rejected → cancelled），而非仅本地乐观状态。
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await sleep(2500);
    out.handoff_card.ui_state_after_reload = await page.evaluate(() => {
      const els = [...document.querySelectorAll('[data-testid="device-action-card-state"]')];
      return els.map((e) => (e.textContent || '').trim());
    }).catch(() => []);
    out.checks.phase_human_owned = phaseWait.ok;
    out.checks.handoff_click_ok = handoffClickError === null;
    out.checks.grant_revoked = Boolean(out.grant_after_handoff_final && out.grant_after_handoff_final.state === 'revoked');
    out.checks.card_cancelled_on_handoff = out.handoff_card.db_action_status === 'rejected'
      && Boolean(out.handoff_card.ui_state_wait_ok)
      && (out.handoff_card.ui_state_after || []).some((x) => x.includes('已取消'))
      && (out.handoff_card.ui_state_after_reload || []).some((x) => x.includes('已取消'));
    const shot2 = path.join(evidDir(sub), 'r8-after-handoff-human_owned.png');
    await page.screenshot({ path: shot2, fullPage: false }).catch(() => undefined);
    out.after_handoff_screenshot = `docs/42-evidence/DEV-DC06-RT/${EVID_SUBDIR}/${sub}/r8-after-handoff-human_owned.png`;
  }
  out.verdict = (out.checks.card_cancel_ui && out.checks.card_cancel_no_command && out.checks.handoff_not_blocked && out.checks.handoff_click_ok && out.checks.phase_human_owned && out.checks.grant_revoked) ? (out.checks.card_cancelled_on_handoff ? 'PASS' : 'PARTIAL_CARD_NOT_CANCELLED') : 'PARTIAL';
  out.finished_at = new Date().toISOString();
  writeEvid(sub, 'r8-handoff-model.json', out);
  return out;
}

// ---------- main ----------

async function main() {
  // DB oracle 前置检查：pgRows 依赖本机 psql + OPS_DB_PASSWORD；缺失会让全部 DB oracle 静默为空（证据失真，2026-12-19 已踩过）。
  const dbProbe = pgRows("SELECT 'ok'");
  if (dbProbe[0] !== 'ok') {
    throw new Error(`DB oracle 不可用：请设置 OPS_DB_PASSWORD 并确认 ${PSQL} 可连接 127.0.0.1:5440（否则 DB oracle 会全部落空）`);
  }
  const { app, page, profile } = await launch();
  const report = { target: TARGET, started_at: new Date().toISOString(), items: ITEMS, results: {}, checks: {} };
  let fatal = null;
  try {
    await login(page);
    report.prepare = await prepare(page, 'model-r678/env');
    report.packaged_pid = app.process().pid;
    if (ITEMS.includes('R6')) {
      try { report.results.R6 = await runR6(page); } catch (e) { report.results.R6 = { fatal: String(e && e.stack || e) }; }
      // 下一项前撤销本项活动租约（§4.4 同一用户/同一设备活动租约互斥，否则下一项选择器提交 409）
      report.checks.revoked_after_R6 = await revokeAllActiveGrants(page).catch(() => -1);
      await sleep(1500);
    }
    if (ITEMS.includes('R7')) {
      try { report.results.R7 = await runR7(page); } catch (e) { report.results.R7 = { fatal: String(e && e.stack || e) }; }
      report.checks.revoked_after_R7 = await revokeAllActiveGrants(page).catch(() => -1);
      await sleep(1500);
    }
    if (ITEMS.includes('R8')) {
      try { report.results.R8 = await runR8(page); } catch (e) { report.results.R8 = { fatal: String(e && e.stack || e) }; }
    }
  } catch (e) {
    fatal = String(e && e.stack || e);
  }
  report.finished_at = new Date().toISOString();
  report.fatal = fatal;
  report.phonebeam_processes_after = phonebeamProcesses();
  writeEvid('.', `rt-r678-${TARGET}.json`, report);
  const appPid = app && app.process ? app.process().pid : null;
  await Promise.race([app.close().catch(() => undefined), sleep(4000)]);
  try { if (appPid) process.kill(appPid); } catch { /* already gone */ }
  // Playwright 的 app.close 在打包态偶发不回收子进程；按树兜底清理本次启动的进程。
  try { if (appPid) execFileSync('taskkill', ['/PID', String(appPid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 }); } catch { /* already gone */ }
  await sleep(500);
  // 仅清理本仓库/OPS 覆盖运行时派生的 phonebeam 进程（含 RT_PHONEBEAM_EXE 改名副本），不动外部 CTS phonebeam
  try {
    execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'phonebeam.exe' -or $_.Name -eq 'phonebeam-ops.exe') -and ($_.CommandLine -like '*desktop\\node_modules\\phonebeam*' -or $_.CommandLine -like '*app.asar.unpacked*phonebeam*' -or $_.CommandLine -like '*ops-rt-runtime*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"], { encoding: 'utf8', timeout: 10000 });
  } catch { /* ignore */ }
  // 打包态 Electron 主进程偶发在 taskkill(appPid) 后仍存活：按本次启动的临时 profile 名兜底清理（仅本次实例）
  try {
    const profileTag = path.basename(profile);
    if (profileTag) {
      execFileSync('powershell', ['-NoProfile', '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='OPS Desktop.exe'" | Where-Object { $_.CommandLine -like '*${profileTag}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], { encoding: 'utf8', timeout: 10000 });
    }
  } catch { /* ignore */ }
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  console.log('DONE', JSON.stringify({
    target: TARGET,
    R6: report.results.R6 && (report.results.R6.verdict || report.results.R6.fatal),
    R7: report.results.R7 && (report.results.R7.verdict || report.results.R7.fatal),
    R8: report.results.R8 && (report.results.R8.verdict || report.results.R8.fatal),
    fatal,
  }, null, 2));
  if (fatal) process.exitCode = 1;
  // Playwright/Electron 句柄可能阻止事件循环退出；证据已落盘，直接结束进程。
  process.exit(fatal ? 1 : 0);
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
