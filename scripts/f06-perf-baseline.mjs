#!/usr/bin/env node
// F-06 / UF-06-2/3：RC-21 性能基线复跑脚本（Node 22 标准库，无第三方依赖）。
//
// 四种模式：
//   --mode=api      对运行中的本地 API 跑 7 项 API P95（对齐 RC-21 口径）。
//   --mode=soak     定时采 healthz / 进程 RSS / 错误计数，写 JSONL。
//                   完整 ≥8h 长跑不在本会话执行；本机只跑短冒烟（--hours=0.05 --interval-sec=60）。
//   --mode=outage   停服 → 探测 → 重启 → 探测恢复框架（支持 5–10s 缩比，需注明）。
//   --mode=chat     对本地 mock 模型跑 N 轮对话直发，记录 TTFT / 总耗时 / 499 / 错误。
//                   仅测量模拟模型传输路径，不代表真实模型效果，不替代 NFR-08 真实模型 5 秒首字。
//
// 环境变量：
//   BASE_URL                 API 基址，默认 http://127.0.0.1:8080
//   F06_USER / F06_PASSWORD  登录凭据（回退 OPS_SYSTEM_ADMIN_USER / OPS_SYSTEM_ADMIN_PASSWORD）
//   F06_ACCOUNT_ID           指定账号；缺省取登录后第一个账号
//
// 不修改 product 代码、路由与测试基线；不新增依赖。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- 参数解析 ----------

function parseArgs(argv) {
  const args = { mode: 'api' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const eq = a.indexOf('=');
    if (eq > 0) {
      args[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const API_PREFIX = '/api/v1';
const USER = process.env.F06_USER || process.env.OPS_SYSTEM_ADMIN_USER || '';
const PASSWORD = process.env.F06_PASSWORD || process.env.OPS_SYSTEM_ADMIN_PASSWORD || '';
const ACCOUNT_ID = process.env.F06_ACCOUNT_ID || args['account-id'] || '';

const SAMPLES = Number(args.samples || 40);        // 30–50 次采样
const WARMUP = Number(args.warmup || 2);
const HOURS = Number(args.hours || 8);
const INTERVAL_SEC = Number(args['interval-sec'] || 3600);
const ROUNDS = Number(args.rounds || 105);
const HOLD_SEC = Number(args['hold-sec'] || 65);
const OUT = args.out ? path.resolve(ROOT, args.out) : '';

// ---------- 统计 ----------

function percentile(sorted, pct) {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((pct / 100) * sorted.length);
  const idx = Math.min(Math.max(rank - 1, 0), sorted.length - 1);
  return sorted[idx];
}

function stats(samples) {
  const ms = samples.map((s) => s.ms).filter((v) => typeof v === 'number');
  const sorted = [...ms].sort((a, b) => a - b);
  const errors = samples.filter((s) => s.error || (s.status && s.status >= 400));
  return {
    n: samples.length,
    min: ms.length ? Math.min(...ms) : null,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: ms.length ? Math.max(...ms) : null,
    error_count: errors.length,
    statuses: samples.map((s) => s.status),
  };
}

// ---------- HTTP 客户端 ----------

const state = { cookie: '', csrf: '', errorCount: 0, statusCount: new Map() };

function recordStatus(status) {
  state.statusCount.set(status, (state.statusCount.get(status) || 0) + 1);
  if (status === 499 || status >= 500) state.errorCount += 1;
}

async function call(method, p, body) {
  const url = BASE_URL + p;
  const headers = { Accept: 'application/json' };
  if (state.cookie) headers.Cookie = state.cookie;
  if (state.csrf) headers['X-CSRF-Token'] = state.csrf;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const start = performance.now();
  let res;
  let text = '';
  let json = null;
  let error = null;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    text = await res.text();
    recordStatus(res.status);
    if (text) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
  } catch (err) {
    error = String(err && err.message ? err.message : err);
    recordStatus(0);
  }
  const ms = performance.now() - start;
  return { status: res ? res.status : 0, ms, json, text, error };
}

// fetch 在 Node 22 不自动回传/保存 Set-Cookie；登录单独走原始请求并解析 ops_session Cookie。
async function loginWithCookie() {
  if (!USER || !PASSWORD) {
    throw new Error('缺少登录凭据：请设置 F06_USER/F06_PASSWORD（或 OPS_SYSTEM_ADMIN_USER/OPS_SYSTEM_ADMIN_PASSWORD）');
  }
  const start = performance.now();
  let res;
  let text = '';
  try {
    res = await fetch(BASE_URL + `${API_PREFIX}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ username: USER, password: PASSWORD }),
    });
    text = await res.text();
    const setCookie = res.headers.get('set-cookie') || '';
    const m = /(ops_session=[^;]+)/.exec(setCookie);
    if (m) state.cookie = m[1];
  } catch (err) {
    throw new Error(`登录请求异常：${err && err.message ? err.message : err}`);
  }
  const ms = performance.now() - start;
  const me = await call('GET', `${API_PREFIX}/auth/me`);
  if (me.status !== 200) throw new Error(`auth/me 失败：HTTP ${me.status} ${text.slice(0, 120)}`);
  state.csrf = me.json?.csrf_token || '';
  return { me: me.json, login_ms: ms };
}

// ---------- 通用取数 ----------

async function pickAccount() {
  if (ACCOUNT_ID) return ACCOUNT_ID;
  const res = await call('GET', `${API_PREFIX}/accounts`);
  if (res.status !== 200 || !Array.isArray(res.json) || res.json.length === 0) {
    throw new Error(`未取到账号列表：HTTP ${res.status}`);
  }
  return res.json[0].id;
}

async function listWorks(accountId) {
  const res = await call('GET', `${API_PREFIX}/accounts/${accountId}/works?limit=40`);
  if (res.status !== 200 || !Array.isArray(res.json) || res.json.length === 0) {
    throw new Error(`未取到作品列表：HTTP ${res.status}`);
  }
  return res.json;
}

// 跨多篇作品收集段落 id 作为 section_save 采样池（每篇 4 段，避免单篇段落被重复保存触发 409）。
async function collectSectionPool(works, poolSize) {
  const pool = [];
  for (const w of works) {
    if (pool.length >= poolSize) break;
    const r = await call('GET', `${API_PREFIX}/works/${w.id}`);
    for (const s of (r.json?.sections || [])) {
      pool.push(s.id);
      if (pool.length >= poolSize) break;
    }
  }
  return pool;
}

// ---------- 模式 A：API P95 ----------

async function runApiMode() {
  await loginWithCookie();
  const accountId = await pickAccount();
  const works = await listWorks(accountId);
  const workId = works[0].id;
  // 预热消耗独立的一次性段落，避免预热把采样段落的版本号顶高导致采样 409。
  const warmupPool = [];
  const samplePool = [];
  const allSections = await collectSectionPool(works, SAMPLES + WARMUP * 2);
  for (const s of allSections) {
    if (warmupPool.length < WARMUP * 2) warmupPool.push(s);
    else samplePool.push(s);
  }
  const sectionIds = samplePool.length ? samplePool : warmupPool;

  if (sectionIds.length === 0) throw new Error('种子作品下没有段落，无法跑 section_save');

  const endpoints = {
    works_list: () => call('GET', `${API_PREFIX}/accounts/${accountId}/works?limit=40`),
    search: () => call('GET', `${API_PREFIX}/search?q=${encodeURIComponent(process.env.F06_SEARCH_Q || '运营')}&limit=40`),
    editor_open: () => call('GET', `${API_PREFIX}/works/${workId}`),
    section_save: (sid) => call('PATCH', `${API_PREFIX}/sections/${sid}`, {
      heading: `F06 段标题 ${sid.slice(0, 8)}`,
      base_revision: 1,
    }),
    review_board: () => call('GET', `${API_PREFIX}/accounts/${accountId}/board`),
    review_reports: () => call('GET', `${API_PREFIX}/accounts/${accountId}/reviews`),
    push_preview: () => call('GET', `${API_PREFIX}/works/${workId}/wechat/push-preview`),
  };

  // 预热（不计入；section_save 只消耗预热专用段落池）
  for (let w = 0; w < WARMUP; w += 1) {
    for (const [name, fn] of Object.entries(endpoints)) {
      if (name === 'section_save') await fn(warmupPool[(w * 2) % warmupPool.length]);
      else await fn();
    }
  }

  const raw = Object.fromEntries(Object.keys(endpoints).map((k) => [k, []]));
  for (let i = 0; i < SAMPLES; i += 1) {
    for (const [name, fn] of Object.entries(endpoints)) {
      const r = name === 'section_save'
        ? await fn(sectionIds[i % sectionIds.length])
        : await fn();
      raw[name].push({ i, status: r.status, ms: Number(r.ms.toFixed(2)), error: r.error });
    }
  }

  const metrics = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, stats(v)]));

  return {
    mode: 'api',
    generated_at: new Date().toISOString(),
    environment: {
      base_url: BASE_URL,
      node: process.version,
      platform: `${os.platform()} ${os.release()}`,
      arch: process.arch,
    },
    dataset: { account_id: accountId, work_id: workId, sections_pooled: sectionIds.length },
    samples: { rounds: SAMPLES, warmup: WARMUP, metrics },
    raw_samples: raw,
    notes: [
      'API 口径为服务端往返毫秒；与 RC-21 同为 nearest-rank 百分位。',
      'section_save 每段仅保存一次（base_revision=1），避免重复提交触发 409 版本冲突。',
    ],
  };
}

// ---------- 模式 B：长跑 soak ----------

function readRssMb(pid) {
  if (!pid) return null;
  try {
    if (os.platform() === 'win32') {
      const out = execSync(`powershell -NoProfile -Command "(Get-Process -Id ${pid}).WorkingSet64"`, {
        stdio: ['ignore', 'pipe', 'ignore'],
      }).toString().trim();
      return Number((Number(out) / 1024 / 1024).toFixed(2));
    }
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    return m ? Number((Number(m[1]) / 1024).toFixed(2)) : null;
  } catch {
    return null;
  }
}

async function sleep(sec) {
  return new Promise((resolve) => setTimeout(resolve, sec * 1000));
}

async function runSoakMode() {
  await loginWithCookie();
  const pid = Number(args.pid || process.env.F06_SERVER_PID || 0) || null;
  const startedAt = Date.now();
  const deadline = startedAt + HOURS * 3600 * 1000;
  const samples = [];
  const jsonlPath = OUT || path.join(ROOT, 'docs/42-evidence/RC-21/2026-12-21', 'soak-samples.jsonl');

  let first = null;
  let last = null;

  while (Date.now() < deadline) {
    const started = Date.now();
    const health = await call('GET', '/healthz');
    const rssMb = readRssMb(pid);
    const sample = {
      ts: new Date().toISOString(),
      elapsed_min: Number(((Date.now() - startedAt) / 60000).toFixed(2)),
      healthz_status: health.status,
      healthz_ms: Number(health.ms.toFixed(2)),
      server_rss_mb: rssMb,
      cumulative_errors: state.errorCount,
      status_counts: Object.fromEntries(state.statusCount),
    };
    samples.push(sample);
    fs.appendFileSync(jsonlPath, JSON.stringify(sample) + '\n');
    if (!first) first = sample;
    last = sample;

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(INTERVAL_SEC, remaining / 1000));
  }

  return {
    mode: 'soak',
    generated_at: new Date().toISOString(),
    planned_hours: HOURS,
    interval_sec: INTERVAL_SEC,
    sample_count: samples.length,
    server_pid: pid,
    first_sample: first,
    last_sample: last,
    cumulative_errors: state.errorCount,
    status_counts: Object.fromEntries(state.statusCount),
    jsonl: path.relative(ROOT, jsonlPath),
    run_state: HOURS >= 8
      ? 'full_8h_executed'
      : 'short_smoke_only（完整 ≥8h 长跑未运行，待 8h 窗口）',
    notes: [
      'RSS 为服务进程工作集；Windows 经 Get-Process WorkingSet64 读取，读不到记 null。',
      '错误计数为本客户端会话累计的 499/5xx，不代表服务端全量错误。',
    ],
  };
}

// ---------- 模式 C：断服自愈 ----------

async function stopPid(pid) {
  if (os.platform() === 'win32') {
    execSync(`taskkill /PID ${pid} /T /F`, { stdio: ['ignore', 'pipe', 'ignore'] });
  } else {
    process.kill(pid, 'SIGTERM');
  }
}

async function probeDown(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = 0;
  while (Date.now() < deadline) {
    const r = await call('GET', '/healthz');
    lastStatus = r.status;
    if (r.status === 0) return { down: true, lastStatus };
    await sleep(1);
  }
  return { down: false, lastStatus };
}

async function runOutageMode() {
  await loginWithCookie();
  const pid = Number(args.pid || process.env.F06_SERVER_PID || 0) || null;
  const restartCmd = args['restart-cmd'] || process.env.F06_RESTART_CMD || '';
  const frameworkOnly = !pid || !restartCmd;

  const pre = await call('GET', '/healthz');
  const record = {
    mode: 'outage',
    generated_at: new Date().toISOString(),
    hold_seconds: HOLD_SEC,
    scaled_down: HOLD_SEC < 65,
    healthz_before: pre.status,
    server_pid_before: pid,
    framework_only: frameworkOnly,
    outage_series: [],
  };
  const startedAt = Date.now();
  const tick = (phase, status) => {
    record.outage_series.push({
      phase,
      ts: new Date().toISOString(),
      elapsed_ms: Number((Date.now() - startedAt).toFixed(2)),
      healthz_status: status,
    });
  };
  tick('before', pre.status);

  if (frameworkOnly) {
    record.note = '未提供 --pid 与 --restart-cmd，仅交付停服→探测→重启→恢复框架；本次未执行真实停服。';
    return record;
  }

  // 1) 停服并确认下线（逐秒采样，记录下线状态序列）
  await stopPid(pid);
  const down = await probeDown(pid, 15000);
  record.stop_confirmed_down = down.down;
  record.down_health_status = down.lastStatus;
  tick('down', down.lastStatus);

  // 2) 保持断服时长（缩比时在证据注明）
  await sleep(HOLD_SEC);
  tick('hold_end', record.down_health_status);

  // 3) 重启（由外部命令拉起隔离服务端）
  let restartOk = false;
  let restartError = null;
  try {
    execSync(restartCmd, { stdio: ['ignore', 'pipe', 'pipe'], shell: true });
    restartOk = true;
  } catch (err) {
    restartError = String(err && err.message ? err.message : err);
  }
  record.restart_ok = restartOk;
  record.restart_error = restartError;

  // 4) 探测恢复：healthz 200 后再探业务 API（作品列表）
  const recoverStart = performance.now();
  let after = { status: 0 };
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    after = await call('GET', '/healthz');
    tick('recover_probe', after.status);
    if (after.status === 200) break;
    await sleep(1);
  }
  record.healthz_recovery_ms = Number((performance.now() - recoverStart).toFixed(2));
  record.healthz_status_after_recovery = after.status;

  const me = await call('GET', `${API_PREFIX}/auth/me`);
  record.auth_me_after = me.status;
  const accountId = await pickAccount();
  const works = await call('GET', `${API_PREFIX}/accounts/${accountId}/works?limit=1`);
  record.works_after = works.status;
  record.works_recovery_ms = Number(works.ms.toFixed(2));
  record.route_note = '作品列表真实路由为 /accounts/{accountId}/works（不存在 /works 列表路由，对齐 RC-21 探针偏差披露）。';
  return record;
}

// ---------- 模式 D：长对话 ----------

async function openConversation(accountId) {
  const res = await call('POST', `${API_PREFIX}/agent/conversations`, {
    title: 'F06 基线对话',
    account_id: accountId,
  });
  if (res.status !== 200) throw new Error(`创建对话失败：HTTP ${res.status} ${res.text.slice(0, 120)}`);
  return res.json;
}

// 读取 SSE 流；返回 { ttft_ms, total_ms, done_status, event_count }
async function runSse(convId, round) {
  const res = await fetch(BASE_URL + `${API_PREFIX}/agent/conversations/${convId}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(state.cookie ? { Cookie: state.cookie } : {}),
      ...(state.csrf ? { 'X-CSRF-Token': state.csrf } : {}),
    },
    body: JSON.stringify({ text: `F06 基线第 ${round} 轮：请用一句话总结公众号选题方法。` }),
  });

  if (res.status !== 200) {
    const text = await res.text();
    return { http: res.status, ttft_ms: null, total_ms: null, done_status: 'http_error', error: text.slice(0, 160) };
  }

  const start = performance.now();
  let ttftMs = null;
  let doneStatus = 'stream_end';
  let eventCount = 0;
  let currentEvent = '';
  let buf = '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  const handleLine = (line) => {
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      eventCount += 1;
      if (currentEvent === 'delta' && ttftMs === null) ttftMs = performance.now() - start;
      if (currentEvent === 'done') doneStatus = 'done';
    }
  };

  while (true) {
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
  };
}

async function runChatMode() {
  await loginWithCookie();
  const accountId = await pickAccount();
  const conv = await openConversation(accountId);
  const convId = conv?.id;
  if (!convId) throw new Error('对话创建响应缺少 id');

  const perRound = [];
  for (let i = 1; i <= ROUNDS; i += 1) {
    const r = await runSse(convId, i);
    perRound.push({ round: i, ok: r.http === 200 && r.done_status === 'done', ...r });
  }

  const ok = perRound.filter((r) => r.ok);
  const failed = perRound.filter((r) => !r.ok);
  const ttft = ok.map((r) => ({ ms: r.ttft_ms }));
  const total = ok.map((r) => ({ ms: r.total_ms }));

  return {
    mode: 'chat',
    generated_at: new Date().toISOString(),
    conversation_id: convId,
    requested_rounds: ROUNDS,
    completed_rounds: ok.length,
    failed_rounds: failed.length,
    http_499_count: state.statusCount.get(499) || 0,
    ttft_ms: stats(ttft),
    total_ms: stats(total),
    per_round: perRound,
    disclaimer: [
      '本模式直连本地 OPS_DEV=1 模拟模型（mock LLM），测量的是产品 API → 模拟模型的传输路径。',
      'TTFT/总耗时不代表真实模型推理质量与速度，不替代 NFR-08「单段 AI 流式首字 ≤5 秒」的真实模型验收。',
      '未单独采集 Electron 控制台错误/FPS/JS Heap；如需 UI 口径请走桌面 E2E。',
    ],
  };
}

// ---------- 入口 ----------

async function main() {
  let result;
  switch (args.mode) {
    case 'api': result = await runApiMode(); break;
    case 'soak': result = await runSoakMode(); break;
    case 'outage': result = await runOutageMode(); break;
    case 'chat': result = await runChatMode(); break;
    default: throw new Error(`未知模式：${args.mode}`);
  }

  const json = JSON.stringify(result, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, json + '\n');
    console.log(`F06 结果已写入 ${path.relative(ROOT, OUT)}`);
  }
  console.log(json);
}

main().catch((err) => {
  console.error(`F06 基线脚本失败：${err && err.message ? err.message : err}`);
  process.exit(1);
});
