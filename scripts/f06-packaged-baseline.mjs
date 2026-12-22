#!/usr/bin/env node
// F-06 打包态基线：启动 `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe`，
// 全新临时 user-data-dir + 页内真实登录，采集打包态首屏/FPS/JS Heap/主进程 RSS、
// 连续启动稳定性与关闭清理，并可从打包页内跑一次真实网关自检/智能体对话。
//
// 前置：
//   1. 打包时必须用 OPS_API_BASE=http://localhost:18066（本地隔离 API）构建 renderer；
//      不能沿用默认生产 API 地址，否则打包页会把认证请求发往生产 API。
//   2. 本地隔离 API 需开启 OPS_CORS_ORIGINS=ops-desktop://business、OPS_COOKIE_SECURE=1、
//      OPS_COOKIE_SAMESITE=none，且监听 localhost（Secure Cookie 在 http://localhost 可用）。
//   3. ops-desktop://business 访问 http://localhost 属于跨站；本测试 harness 传入
//      --disable-features=ThirdPartyCookieBlocking 以允许真实登录会话 Cookie 发送
//      （不绕过登录/不伪造会话；生产 HTTPS 域名的三方 Cookie 行为需另行真实环境验证）。
//
// 参数：
//   --samples=N      计入统计的采样轮数（默认 3）
//   --warmup=N       预热轮数（不计入，默认 1）
//   --api-url=URL    本地 API（默认 http://localhost:18066）
//   --out=path       结果 JSON 输出路径
//   --ai=0|1         是否跑打包页内真实网关自检/对话（默认 1）
//   --provider-id=ID 真实网关供应商 UUID（默认取 F06 隔离库 W11 供应商）
// 环境变量：
//   W11_F06_USER / W11_F06_PASSWORD（回退 F06_USER/F06_PASSWORD、OPS_SYSTEM_ADMIN_USER/PASSWORD）
//   W11_GATEWAY_MODEL（默认 gpt/auto）、W11_AGENT_CHAT_MODEL（默认 workbuddy-ai/deepseek-v4.1-flash）

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromRenderer = createRequire(path.join(ROOT, 'renderer', 'node_modules', 'package.json'));
const { _electron } = requireFromRenderer('@playwright/test');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const eq = a.indexOf('=');
    if (eq > 0) args[a.slice(2, eq)] = a.slice(eq + 1);
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { args[key] = next; i += 1; }
      else args[key] = true;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const API_BASE = (args['api-url'] || process.env.W11_API_BASE || 'http://localhost:18066').replace(/\/+$/, '');
const BUSINESS = 'ops-desktop://business';
const SAMPLES = Number(args.samples || 3);
const WARMUP = Number(args.warmup || 1);
const OUT = args.out ? path.resolve(ROOT, args.out) : '';
const RUN_AI = args.ai !== '0';
const PROVIDER_ID = args['provider-id'] || process.env.W11_PROVIDER_ID || '89ca0b0c-8bec-4aeb-8c6d-196a03c8b9be';
const GATEWAY_MODEL = process.env.W11_GATEWAY_MODEL || 'gpt/auto';
const AGENT_CHAT_MODEL = process.env.W11_AGENT_CHAT_MODEL || 'workbuddy-ai/deepseek-v4.1-flash';

const USER = process.env.W11_F06_USER || process.env.F06_USER || process.env.OPS_SYSTEM_ADMIN_USER || '';
const PASSWORD = process.env.W11_F06_PASSWORD || process.env.F06_PASSWORD || process.env.OPS_SYSTEM_ADMIN_PASSWORD || '';
const EXE = path.join(ROOT, 'desktop', 'out', 'OPS Desktop-win32-x64', 'OPS Desktop.exe');
const PROFILE_PREFIX = path.join(os.tmpdir(), 'ops-f06-packaged-');

function percentile(sorted, pct) {
  if (!sorted.length) return null;
  const rank = Math.ceil((pct / 100) * sorted.length);
  return sorted[Math.min(Math.max(rank - 1, 0), sorted.length - 1)];
}

function summarize(values) {
  const ms = values.filter((v) => typeof v === 'number');
  const sorted = [...ms].sort((a, b) => a - b);
  return {
    n: ms.length,
    min: ms.length ? Math.min(...ms) : null,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: ms.length ? Math.max(...ms) : null,
  };
}

async function probeRenderMetrics(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const DURATION_MS = 3000;
    let frames = 0;
    let done = false;
    const t0 = performance.now();
    const finish = () => {
      if (done) return;
      done = true;
      const mem = performance.memory || null;
      resolve({
        fps: Number((frames / (DURATION_MS / 1000)).toFixed(2)),
        frames,
        heap_used_mb: mem ? Number((mem.usedJSHeapSize / 1024 / 1024).toFixed(2)) : null,
        heap_total_mb: mem ? Number((mem.totalJSHeapSize / 1024 / 1024).toFixed(2)) : null,
      });
    };
    setTimeout(finish, DURATION_MS + 1500);
    const tick = () => {
      if (done) return;
      frames += 1;
      if (performance.now() - t0 < DURATION_MS) requestAnimationFrame(tick);
      else finish();
    };
    requestAnimationFrame(tick);
  }));
}

function processesUnderPackage() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*OPS Desktop-win32-x64*' } | Select-Object -ExpandProperty Id",
    ], { encoding: 'utf8', timeout: 8000 });
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function runSseFromPage(page, apiBase, csrf, convId, text) {
  return page.evaluate(async ({ apiBase, csrf, convId, text }) => {
    const start = performance.now();
    const res = await fetch(`${apiBase}/api/v1/agent/conversations/${convId}/messages`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ text }),
    });
    if (res.status !== 200) {
      const error = (await res.text()).slice(0, 300);
      return { http: res.status, ttft_ms: null, total_ms: Number((performance.now() - start).toFixed(2)), done_status: 'http_error', error };
    }
    let ttftMs = null;
    let doneStatus = 'stream_end';
    let eventCount = 0;
    let currentEvent = '';
    let assistantText = '';
    let donePayload = null;
    let buf = '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const handleLine = (line) => {
      if (line.startsWith('event:')) currentEvent = line.slice(6).trim();
      else if (line.startsWith('data:')) {
        eventCount += 1;
        const raw = line.slice(5).trim();
        let data = null;
        try { data = JSON.parse(raw); } catch {}
        if (currentEvent === 'delta') {
          if (ttftMs === null) ttftMs = performance.now() - start;
          if (data && typeof data.text === 'string') assistantText += data.text;
          else if (data && typeof data.delta === 'string') assistantText += data.delta;
        }
        if (currentEvent === 'done') { doneStatus = 'done'; donePayload = data; }
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, idx).trim());
        buf = buf.slice(idx + 1);
      }
    }
    if (buf.trim()) handleLine(buf.trim());
    return {
      http: 200,
      ttft_ms: ttftMs === null ? null : Number(ttftMs.toFixed(2)),
      total_ms: Number((performance.now() - start).toFixed(2)),
      done_status: doneStatus,
      event_count: eventCount,
      assistant_text: assistantText.slice(0, 240),
      done_payload_keys: donePayload && typeof donePayload === 'object' ? Object.keys(donePayload) : [],
      done_status_value: donePayload && (donePayload.status || donePayload.done_status) || null,
    };
  }, { apiBase, csrf, convId, text });
}

async function runRound(index, accountId, warmup) {
  const profile = await mkdtemp(`${PROFILE_PREFIX}${index}-`);
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const requestLog = [];
  let app = null;
  const record = {
    index,
    warmup,
    launch_to_window_ms: null,
    first_screen_ms: null,
    works_nav_ms: null,
    fps: null,
    frames: null,
    heap_used_mb: null,
    heap_total_mb: null,
    main_rss_mb: null,
    main_private_mb: null,
    app_metrics: null,
    console_errors: 0,
    page_errors: 0,
    failed_requests: 0,
    residual_process_count: null,
    status: 'ok',
    note: '',
  };
  const t0 = performance.now();
  const stage = (s) => process.stderr.write(`[f06-packaged] round#${index} ${s}\n`);
  try {
    stage('launch:start');
    const env = { ...process.env, OPS_DESKTOP_ALLOW_LOCAL_API: '1', OPS_DESKTOP_DEV_URL: API_BASE };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.PHONEBEAM_EXE;
    app = await _electron.launch({
      executablePath: EXE,
      args: [`--user-data-dir=${profile}`, '--disable-features=ThirdPartyCookieBlocking'],
      env,
      timeout: 60000,
    });
    const page = await app.firstWindow({ timeout: 60000 });
    record.launch_to_window_ms = Number((performance.now() - t0).toFixed(2));
    stage(`first-window:${record.launch_to_window_ms}ms`);
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
        if (consoleErrors.length <= 3) requestLog.push({ console_error: msg.text().slice(0, 200) });
      }
    });
    page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err)));
    page.on('requestfailed', (req) => {
      failedRequests.push({ url: req.url().slice(0, 180), error: req.failure() && req.failure().errorText });
    });
    page.on('response', (res) => {
      const u = res.url();
      if (u.startsWith(API_BASE)) requestLog.push({ status: res.status(), path: u.slice(API_BASE.length).split('?')[0] });
    });

    await page.goto(`${BUSINESS}/login`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    stage('goto-login');
    await page.getByLabel('用户名', { exact: true }).fill(USER, { timeout: 15000 });
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD, { timeout: 15000 });
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForFunction(async (apiBase) => {
      try { return (await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' })).status === 200; } catch { return false; }
    }, API_BASE, { timeout: 25000 });
    stage('logged-in');

    let targetAccountId = accountId;
    if (!targetAccountId) {
      const accounts = await (await fetch(`${API_BASE}/api/v1/accounts`, {
        headers: { Cookie: (await page.context().cookies(API_BASE)).map((c) => `${c.name}=${c.value}`).join('; ') },
      })).json().catch(() => null);
      targetAccountId = Array.isArray(accounts) && accounts[0] ? accounts[0].id : '';
    }
    if (!targetAccountId) {
      targetAccountId = await page.evaluate(async (apiBase) => {
        const r = await fetch(apiBase + '/api/v1/accounts', { credentials: 'include' });
        const list = await r.json().catch(() => null);
        return Array.isArray(list) && list[0] ? list[0].id : '';
      }, API_BASE);
    }
    if (!targetAccountId) throw new Error('登录后未取到账号列表');

    const tWorks = performance.now();
    await page.goto(`${BUSINESS}/a/${targetAccountId}/works`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    stage('goto-works');
    await page.waitForSelector(
      '.desktop-work-row, .desktop-works-search, h1:has-text("作品"), [role="heading"]:has-text("作品")',
      { timeout: 45000 },
    );
    stage('works-visible');
    record.works_nav_ms = Number((performance.now() - tWorks).toFixed(2));
    record.first_screen_ms = Number((performance.now() - t0).toFixed(2));

    const metrics = await probeRenderMetrics(page);
    record.fps = metrics.fps;
    record.frames = metrics.frames;
    record.heap_used_mb = metrics.heap_used_mb;
    record.heap_total_mb = metrics.heap_total_mb;

    try {
      const procInfo = await app.evaluate(async () => {
        const info = await process.getProcessMemoryInfo();
        return { working_set_kb: info.workingSetSize, private_kb: info.private, shared_kb: info.shared };
      });
      record.main_rss_mb = procInfo && procInfo.working_set_kb ? Number((procInfo.working_set_kb / 1024).toFixed(2)) : null;
      record.main_private_mb = procInfo && procInfo.private_kb ? Number((procInfo.private_kb / 1024).toFixed(2)) : null;
    } catch (e) {
      record.metrics_note = `getProcessMemoryInfo 失败：${String(e && e.message || e).slice(0, 120)}`;
    }
    try {
      const metricsArr = await app.evaluate(({ app: electron }) => electron.getAppMetrics());
      record.app_metrics = (metricsArr || []).map((m) => ({
        type: m.type,
        pid: m.pid,
        working_set_mb: m.memory && typeof m.memory.workingSetSize === 'number' ? Number((m.memory.workingSetSize / 1024).toFixed(2)) : null,
        private_mb: m.memory && typeof m.memory.privateBytes === 'number' ? Number((m.memory.privateBytes / 1024).toFixed(2)) : null,
      }));
      const mainMetric = (metricsArr || []).find((m) => m.type === 'Browser');
      if (mainMetric && mainMetric.memory) {
        if (record.main_rss_mb == null && typeof mainMetric.memory.workingSetSize === 'number') {
          record.main_rss_mb = Number((mainMetric.memory.workingSetSize / 1024).toFixed(2));
        }
        if (record.main_private_mb == null && typeof mainMetric.memory.privateBytes === 'number') {
          record.main_private_mb = Number((mainMetric.memory.privateBytes / 1024).toFixed(2));
        }
      }
    } catch (e) {
      record.app_metrics_note = String(e && e.message || e).slice(0, 120);
    }

    if (!warmup && RUN_AI && index === WARMUP + 1) {
      stage('ai:start');
      const ai = { started_at: new Date().toISOString(), gateway_kind: '本机网关（非外部官方 API）', base_url: 'http://127.0.0.1:3425/v1' };
      const tSelf = performance.now();
      ai.selftest = await page.evaluate(async ({ apiBase, providerId, model }) => {
        const me = await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json()).catch(() => ({}));
        const r = await fetch(`${apiBase}/api/v1/model-providers/${providerId}/selftest`, {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token || '' },
          body: JSON.stringify({ model }),
        });
        const text = await r.text();
        let payload = null; try { payload = JSON.parse(text); } catch {}
        return { http: r.status, ok: payload && payload.ok, summary: payload && payload.summary, tools_ok: payload && payload.tools_ok, vision_ok: payload && payload.vision_ok,
          checks: (payload && payload.results || []).map((x) => ({ key: x.key, ok: x.ok, skipped: x.skipped, latency_ms: x.latency_ms, detail: String(x.detail || '').slice(0, 100) })) };
      }, { apiBase: API_BASE, providerId: PROVIDER_ID, model: GATEWAY_MODEL });
      ai.selftest_elapsed_ms = Number((performance.now() - tSelf).toFixed(2));
      ai.selftest_model = GATEWAY_MODEL;

      ai.chat = await page.evaluate(async ({ apiBase, accountId }) => {
        const me = await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json());
        const csrf = me.csrf_token || '';
        const created = await fetch(apiBase + '/api/v1/agent/conversations', {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ title: 'W11 F06 打包态网关自检', account_id: accountId }),
        });
        const conv = await created.json().catch(() => null);
        if (created.status !== 200 || !conv || !conv.id) return { create_http: created.status, error: JSON.stringify(conv).slice(0, 200) };
        return { create_http: created.status, conv_id: conv.id, csrf };
      }, { apiBase: API_BASE, accountId: targetAccountId });
      if (ai.chat && ai.chat.conv_id) {
        ai.chat = { create_http: ai.chat.create_http, conv_id: ai.chat.conv_id, ...(await runSseFromPage(page, API_BASE, ai.chat.csrf, ai.chat.conv_id, '请用一句话写一句关于冬天读书的短句。')) };
      }
      ai.chat_model = AGENT_CHAT_MODEL;
      ai.note = 'selftest 走 default/metric_screenshot 路由模型 gpt/auto；agent_chat 路由使用支持工具调用的 workbuddy-ai/deepseek-v4.1-flash（gpt/auto 实测不支持 tools）。两者均为本机 127.0.0.1:3425 网关，不冒充外部官方 API。';
      record.ai = ai;
      stage(`ai:done ttft=${ai.chat && ai.chat.ttft_ms}`);
    }
  } catch (err) {
    record.status = 'failed';
    record.note = String(err && err.message ? err.message : err).slice(0, 300);
    record.error_samples = requestLog.slice(-10);
  } finally {
    record.console_errors = consoleErrors.length;
    record.page_errors = pageErrors.length;
    record.failed_requests = failedRequests.length;
    record.failed_request_samples = failedRequests.slice(0, 3);
    try {
      if (app) {
        await Promise.race([
          app.evaluate(({ app: electron }) => electron.exit(0)).catch(() => undefined),
          new Promise((done) => setTimeout(done, 2000)),
        ]);
        await app.close().catch(() => undefined);
      }
    } catch { /* 忽略关闭异常 */ }
    for (let i = 0; i < 10; i += 1) {
      if (!processesUnderPackage().length) break;
      await sleep(300);
    }
    record.residual_process_count = processesUnderPackage().length;
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
  return record;
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error(`未找到打包产物：${EXE}`);
  if (!USER || !PASSWORD) throw new Error('缺少登录凭据：设置 W11_F06_USER/W11_F06_PASSWORD');
  const exeStat = fs.statSync(EXE);
  const before = processesUnderPackage();
  if (before.length) throw new Error(`启动前已有 OPS Desktop 残留进程：${before.join(',')}`);

  // 用 Node 直接登录取账号 ID；不保存 Cookie 到证据，仅用于选择目标账号。
  const loginRes = await fetch(`${API_BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASSWORD }),
  });
  if (loginRes.status !== 200) throw new Error(`准备账号列表登录失败：HTTP ${loginRes.status}`);
  const setCookie = loginRes.headers.get('set-cookie') || '';
  const cookie = (/(ops_session=[^;]+)/.exec(setCookie) || [])[1] || '';
  const accounts = await (await fetch(`${API_BASE}/api/v1/accounts`, { headers: cookie ? { Cookie: cookie } : {} })).json();
  const accountId = process.env.F06_ACCOUNT_ID || (Array.isArray(accounts) && accounts[0] ? accounts[0].id : '');
  if (!accountId) throw new Error('未取到账号列表');

  const all = [];
  for (let i = 1; i <= WARMUP + SAMPLES; i += 1) {
    all.push(await runRound(i, accountId, i <= WARMUP));
  }
  const measured = all.filter((r) => !r.warmup && r.status === 'ok');
  const failed = all.filter((r) => r.status !== 'ok');
  const fpsValues = measured.map((r) => r.fps).filter((v) => typeof v === 'number');
  const heapValues = measured.map((r) => r.heap_used_mb).filter((v) => typeof v === 'number');
  const rssValues = measured.map((r) => r.main_rss_mb).filter((v) => typeof v === 'number');
  const aiRound = all.find((r) => r.ai);

  const result = {
    mode: 'packaged_electron_cold_start',
    generated_at: new Date().toISOString(),
    environment: {
      exe_path: EXE,
      exe_size_bytes: exeStat.size,
      api_base: API_BASE,
      business_origin: BUSINESS,
      node: process.version,
      platform: `${os.platform()} ${os.release()}`,
      arch: process.arch,
      third_party_cookie_flag: '--disable-features=ThirdPartyCookieBlocking（仅本机跨 scheme→localhost 测试 harness；不绕过登录）',
    },
    dataset: { account_id: accountId },
    samples: { requested: SAMPLES, warmup: WARMUP, measured: measured.length, failed: failed.length },
    first_screen_ms: summarize(measured.map((r) => r.first_screen_ms)),
    launch_to_window_ms: summarize(measured.map((r) => r.launch_to_window_ms)),
    works_nav_ms: summarize(measured.map((r) => r.works_nav_ms)),
    fps: {
      n: fpsValues.length,
      avg: fpsValues.length ? Number((fpsValues.reduce((a, b) => a + b, 0) / fpsValues.length).toFixed(2)) : null,
      min: fpsValues.length ? Math.min(...fpsValues) : null,
      max: fpsValues.length ? Math.max(...fpsValues) : null,
    },
    js_heap: {
      n: heapValues.length,
      avg_used_mb: heapValues.length ? Number((heapValues.reduce((a, b) => a + b, 0) / heapValues.length).toFixed(2)) : null,
      min_used_mb: heapValues.length ? Math.min(...heapValues) : null,
      max_used_mb: heapValues.length ? Math.max(...heapValues) : null,
    },
    main_process_rss_mb: {
      n: rssValues.length,
      avg: rssValues.length ? Number((rssValues.reduce((a, b) => a + b, 0) / rssValues.length).toFixed(2)) : null,
      min: rssValues.length ? Math.min(...rssValues) : null,
      max: rssValues.length ? Math.max(...rssValues) : null,
    },
    residual_process_after_close_total: all.reduce((n, r) => n + (r.residual_process_count || 0), 0),
    console_errors_total: measured.reduce((n, r) => n + r.console_errors, 0),
    page_errors_total: measured.reduce((n, r) => n + r.page_errors, 0),
    ai_round: aiRound && aiRound.ai ? aiRound.ai : null,
    per_sample: all,
    disclaimer: [
      '每轮全新临时 user-data-dir；页内真实登录建立会话，未注入或伪造会话 Cookie。',
      '首屏计时含打包壳启动、UI 登录与路由跳转到 /a/{id}/works 首屏可见，不是单条 SQL 往返。',
      '打包态为本地隔离库 + 本机 API 口径；不是生产性能或真实外部平台结论。',
      'AI 自检/对话走本机网关 127.0.0.1:3425（非外部官方 API）；gpt/auto 实测不支持工具调用、文生图；agent_chat 使用支持工具的 workbuddy-ai/deepseek-v4.1-flash。',
      '本机测试 harness 传 --disable-features=ThirdPartyCookieBlocking 让跨 scheme→localhost 的真实会话 Cookie 正常发送；生产 HTTPS 域名的三方 Cookie 行为需另行真实环境验收。',
      '≥8h 长跑仍未执行；本轮仅连续启动稳定性采样。',
    ],
  };
  const json = JSON.stringify(result, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, json + '\n');
    console.log(`F06 打包态基线已写入 ${path.relative(ROOT, OUT)}`);
  }
  console.log(json);
  if (failed.length) process.exitCode = 2;
}

main().catch((err) => {
  console.error(`F06 打包态基线脚本失败：${err && err.message ? err.message : err}`);
  process.exit(1);
});