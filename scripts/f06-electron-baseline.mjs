#!/usr/bin/env node
// F-06 / UF-06-2：Electron /works 冷启动首屏、FPS、JS Heap 基线脚本。
//
// 复用仓库既有 Playwright Electron 能力（与 renderer/e2e/*-electron.spec.ts 同口径）：
//   - executablePath: desktop/node_modules/electron/dist/electron.exe
//   - 主进程入口:     desktop/.build/main.js
//   - 渲染来源:       OPS_DESKTOP_DEV_URL（本机 Vite dev server，/api 代理到隔离 dev API）
//
// 口径与免责（必须随结果一并保留）：
//   - 每轮使用全新临时 --user-data-dir；会话在页内登录建立，不模拟生产「已登录热会话冷启动」。
//   - 首屏计时为「Electron 进程启动 → /a/{accountId}/works 首屏内容可见」；
//     含应用壳启动、路由与首屏渲染，不是单条 SQL 往返。
//   - FPS 为 works 页 3 秒 rAF 帧计数；JS Heap 取自 renderer performance.memory.usedJSHeapSize。
//   - 本脚本不修改 product 代码、路由与测试基线；不新增 npm 依赖（仅复用 renderer 已装的 @playwright/test）。
//
// 环境变量：
//   F06_USER / F06_PASSWORD  登录凭据（回退 OPS_SYSTEM_ADMIN_USER / OPS_SYSTEM_ADMIN_PASSWORD）
//   F06_ACCOUNT_ID           指定账号；缺省取登录后第一个账号
//
// 参数：
//   --samples=N     计入统计的采样轮数（默认 8）
//   --warmup=N      预热轮数（不计入，默认 2）
//   --vite-url=URL  渲染来源基址（默认 http://127.0.0.1:5290）
//   --out=path      结果 JSON 输出路径

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
const VITE_URL = (args['vite-url'] || process.env.F06_VITE_URL || 'http://127.0.0.1:5290').replace(/\/+$/, '');
const SAMPLES = Number(args.samples || 8);
const WARMUP = Number(args.warmup || 2);
const OUT = args.out ? path.resolve(ROOT, args.out) : '';

const USER = process.env.F06_USER || process.env.OPS_SYSTEM_ADMIN_USER || '';
const PASSWORD = process.env.F06_PASSWORD || process.env.OPS_SYSTEM_ADMIN_PASSWORD || '';
const ACCOUNT_ID = process.env.F06_ACCOUNT_ID || args['account-id'] || '';

const ELECTRON_EXE = path.join(ROOT, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe');
const MAIN_JS = path.join(ROOT, 'desktop', '.build', 'main.js');

function percentile(sorted, pct) {
  if (!sorted.length) return null;
  const rank = Math.ceil((pct / 100) * sorted.length);
  return sorted[Math.min(Math.max(rank - 1, 0), sorted.length - 1)];
}

function summarize(samples) {
  const ms = samples.map((s) => s.ms).filter((v) => typeof v === 'number');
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

async function loginAndResolveAccount() {
  if (!USER || !PASSWORD) throw new Error('缺少登录凭据：设置 F06_USER/F06_PASSWORD（或 OPS_SYSTEM_ADMIN_USER/OPS_SYSTEM_ADMIN_PASSWORD）');
  const loginRes = await fetch(`${VITE_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username: USER, password: PASSWORD }),
  });
  if (loginRes.status !== 200) throw new Error(`登录失败：HTTP ${loginRes.status}`);
  const setCookie = loginRes.headers.get('set-cookie') || '';
  const cookieMatch = /(ops_session=[^;]+)/.exec(setCookie);
  const cookie = cookieMatch ? cookieMatch[1] : '';

  const headers = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const me = await fetch(`${VITE_URL}/api/v1/auth/me`, { headers });
  if (me.status !== 200) throw new Error(`auth/me 失败：HTTP ${me.status}`);

  let accountId = ACCOUNT_ID;
  if (!accountId) {
    const accounts = await (await fetch(`${VITE_URL}/api/v1/accounts`, { headers })).json();
    if (!Array.isArray(accounts) || !accounts.length) throw new Error('未取到账号列表');
    accountId = accounts[0].id;
  }
  return { cookie, accountId };
}

// 在 works 页采集 FPS 与 JS Heap。返回 { fps, frames, heap_used_mb, heap_total_mb }。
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
    // 窗口被遮挡/后台时 rAF 可能停摆；硬超时兜底，避免整轮挂死。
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

async function runSample(index, accountId, warmup) {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'ops-f06-electron-'));
  const consoleErrors = [];
  const pageErrors = [];
  let app = null;
  const record = {
    index,
    warmup,
    user_data_dir: '<temp>',
    launch_to_window_ms: null,
    first_screen_ms: null,
    fps: null,
    frames: null,
    heap_used_mb: null,
    heap_total_mb: null,
    console_errors: 0,
    page_errors: 0,
    error_samples: [],
    status: 'ok',
    note: '',
  };

  const t0 = performance.now();
  const stage = (s) => process.stderr.write(`[f06-electron] sample#${index} ${s}\n`);
  try {
    stage('launch:start');
    const env = { ...process.env, OPS_DESKTOP_DEV_URL: VITE_URL };
    // 宿主常注入 ELECTRON_RUN_AS_NODE=1，会让 electron.exe 退化为 Node 解释器，必须清除。
    delete env.ELECTRON_RUN_AS_NODE;

    app = await _electron.launch({
      executablePath: ELECTRON_EXE,
      args: [`--user-data-dir=${userDataDir}`, MAIN_JS],
      env,
      timeout: 60_000,
    });
    stage('launched:wait-first-window');
    const page = await app.firstWindow();
    record.launch_to_window_ms = Number((performance.now() - t0).toFixed(2));
    stage(`first-window:${record.launch_to_window_ms}ms`);

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
        if (record.error_samples.length < 5) record.error_samples.push({ kind: 'console', text: msg.text().slice(0, 160) });
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err && err.message ? err.message : err));
      if (record.error_samples.length < 5) record.error_samples.push({ kind: 'pageerror', text: String(err).slice(0, 160) });
    });

    // 页内登录（全新 user-data-dir 无既有会话），再进入 works 路由。
    await page.goto(`${VITE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    stage('goto-login');
    const loginStatus = await page.evaluate(async ({ u, p }) => {
      const r = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: p }),
      });
      return r.status;
    }, { u: USER, p: PASSWORD });
    if (loginStatus !== 200) throw new Error(`页内登录失败：HTTP ${loginStatus}`);
    stage(`logged-in:${loginStatus}`);

    await page.goto(`${VITE_URL}/a/${accountId}/works`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    stage('goto-works');
    // 首屏内容可见：作品行 / 作品搜索框 / 「作品」标题，任一出现即视为首屏就绪。
    await page.waitForSelector(
      '.desktop-work-row, .desktop-works-search, h1:has-text("作品"), [role="heading"]:has-text("作品")',
      { timeout: 30_000 },
    );
    stage('works-visible');
    record.first_screen_ms = Number((performance.now() - t0).toFixed(2));

    const metrics = await probeRenderMetrics(page);
    record.fps = metrics.fps;
    record.frames = metrics.frames;
    record.heap_used_mb = metrics.heap_used_mb;
    record.heap_total_mb = metrics.heap_total_mb;
  } catch (err) {
    record.status = 'failed';
    record.note = String(err && err.message ? err.message : err).slice(0, 300);
  } finally {
    record.console_errors = consoleErrors.length;
    record.page_errors = pageErrors.length;
    // 与仓库 e2e 同口径：先经主进程 exit(0)，绕过 before-quit 的确认弹窗，再 close。
    try {
      if (app) {
        await Promise.race([
          app.evaluate(({ app: electron }) => electron.exit(0)).catch(() => undefined),
          new Promise((done) => setTimeout(done, 2_000)),
        ]);
        await app.close().catch(() => undefined);
      }
    } catch { /* 忽略关闭异常 */ }
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
  return record;
}

async function main() {
  if (!fs.existsSync(ELECTRON_EXE)) throw new Error(`未找到 Electron 可执行文件：${ELECTRON_EXE}`);
  if (!fs.existsSync(MAIN_JS)) throw new Error(`未找到主进程入口：${MAIN_JS}`);

  const { accountId } = await loginAndResolveAccount();
  const all = [];
  for (let i = 1; i <= WARMUP + SAMPLES; i += 1) {
    const warmup = i <= WARMUP;
    // eslint-disable-next-line no-await-in-loop
    const r = await runSample(i, accountId, warmup);
    all.push(r);
  }

  const measured = all.filter((r) => !r.warmup);
  const fpsValues = measured.map((r) => r.fps).filter((v) => typeof v === 'number');
  const heapValues = measured.map((r) => r.heap_used_mb).filter((v) => typeof v === 'number');

  const result = {
    mode: 'electron_cold_start',
    generated_at: new Date().toISOString(),
    environment: {
      vite_url: VITE_URL,
      electron_exe: 'desktop/node_modules/electron/dist/electron.exe',
      main_js: 'desktop/.build/main.js',
      node: process.version,
      platform: `${os.platform()} ${os.release()}`,
      arch: process.arch,
    },
    dataset: { account_id: accountId },
    samples: { requested: SAMPLES, warmup: WARMUP, measured: measured.length },
    first_screen_ms: summarize(measured.map((r) => ({ ms: r.first_screen_ms }))),
    launch_to_window_ms: summarize(measured.map((r) => ({ ms: r.launch_to_window_ms }))),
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
    console_errors_total: measured.reduce((a, r) => a + r.console_errors, 0),
    page_errors_total: measured.reduce((a, r) => a + r.page_errors, 0),
    per_sample: all,
    disclaimer: [
      '每轮全新临时 user-data-dir；会话在页内登录建立，未模拟生产「已登录热会话冷启动」。',
      '首屏计时含应用壳启动、路由与首屏渲染，不是单条 SQL 往返；本机 dev/隔离库口径，不代表生产性能。',
      'FPS 为 works 页 3 秒 rAF 帧计数；JS Heap 取自 renderer performance.memory.usedJSHeapSize。',
      '未在真实打包 .exe 上测量；未采集主进程 RSS/私有内存（如需要另接 app.getAppMetrics）。',
    ],
  };

  const json = JSON.stringify(result, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, json + '\n');
    console.log(`F06 Electron 基线已写入 ${path.relative(ROOT, OUT)}`);
  }
  console.log(json);
}

main().catch((err) => {
  console.error(`F06 Electron 基线脚本失败：${err && err.message ? err.message : err}`);
  process.exit(1);
});
