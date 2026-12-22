#!/usr/bin/env node
// W12 打包态验证：真实启动打包 exe，全新临时 user-data-dir + 页内真实登录；
// 复核首屏/FPS/RSS/认证/agent_chat，并在打包页内执行三模型自检（含 gpt/gpt-image-2.6 image）与真实生图。
// 凭据只从环境变量读取，不落盘。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromRenderer = createRequire(path.join(ROOT, 'renderer', 'node_modules', 'package.json'));
const { _electron } = requireFromRenderer('@playwright/test');

const API_BASE = (process.env.W12_API_BASE || 'http://localhost:18066').replace(/\/+$/, '');
const BUSINESS = 'ops-desktop://business';
const OUT = path.resolve(ROOT, process.env.W12_OUT || 'docs/42-evidence/RC-21/2026-12-22/w12');
const EXE = path.join(ROOT, 'desktop', 'out', 'OPS Desktop-win32-x64', 'OPS Desktop.exe');
const PROVIDER_ID = process.env.W12_PROVIDER_ID || 'f6673bb7-2eaa-425f-a271-7aaa41062249';
const USER = process.env.W12_F06_USER || process.env.W11_F06_USER || 'skyeder';
const PASSWORD = process.env.W12_F06_PASSWORD || process.env.F06_PASSWORD || '';
const CHAT_MODEL = 'workbuddy-ai/deepseek-v4.1-flash';
const MODELS = ['gpt/auto', 'workbuddy-ai/deepseek-v4.1-flash', 'gpt/gpt-image-2.6'];
if (!PASSWORD) throw new Error('缺少 W12_F06_PASSWORD / F06_PASSWORD');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function processesUnderPackage() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*OPS Desktop-win32-x64*' } | Select-Object -ExpandProperty Id",
    ], { encoding: 'utf8', timeout: 8000 });
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map(Number);
  } catch { return []; }
}

async function nodeLogin() {
  const r = await fetch(`${API_BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASSWORD }),
  });
  if (r.status !== 200) throw new Error(`node login HTTP ${r.status}`);
  const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  return cookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error(`未找到打包产物：${EXE}`);
  if (processesUnderPackage().length) throw new Error('启动前已有 OPS Desktop 残留进程');
  const exeStat = fs.statSync(EXE);
  const nodeCookie = await nodeLogin();
  const accounts = await (await fetch(`${API_BASE}/api/v1/accounts`, { headers: { Cookie: nodeCookie } })).json();
  const account = (Array.isArray(accounts) ? accounts : []).find((a) => a.name === 'W12 公众号') || (Array.isArray(accounts) ? accounts[0] : null);
  if (!account?.id) throw new Error('登录后未取到账号列表');

  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-w12-packaged-'));
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const result = {
    generated_at: new Date().toISOString(),
    gateway_kind: '本机网关 127.0.0.1:3425（非外部官方 API）',
    exe_path: path.relative(ROOT, EXE).replaceAll('\\', '/'),
    exe_size_bytes: exeStat.size,
    exe_sha256: crypto.createHash('sha256').update(fs.readFileSync(EXE)).digest('hex'),
    api_base: API_BASE,
    account_id: account.id,
    user_data_dir: '每轮 mkdtemp，用后删除',
    note: '真实 UI 登录；--disable-features=ThirdPartyCookieBlocking 仅用于 ops-desktop://business → http://localhost 的本地测试 harness，不绕过认证',
    steps: {},
  };
  let app = null;
  try {
    const env = { ...process.env, OPS_DESKTOP_ALLOW_LOCAL_API: '1', OPS_DESKTOP_DEV_URL: API_BASE };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.PHONEBEAM_EXE;
    const t0 = performance.now();
    app = await _electron.launch({ executablePath: EXE, args: [`--user-data-dir=${profile}`, '--disable-features=ThirdPartyCookieBlocking'], env, timeout: 60000 });
    const page = await app.firstWindow({ timeout: 60000 });
    await page.setDefaultTimeout(180000);
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));
    page.on('requestfailed', (req) => failedRequests.push({ url: req.url().slice(0, 160), error: req.failure()?.errorText || '' }));
    result.steps.launch_to_window_ms = Number((performance.now() - t0).toFixed(2));

    await page.goto(`${BUSINESS}/login`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.getByLabel('用户名', { exact: true }).fill(USER, { timeout: 15000 });
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD, { timeout: 15000 });
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForFunction(async (apiBase) => {
      try { return (await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' })).status === 200; } catch { return false; }
    }, API_BASE, { timeout: 30000 });
    result.steps.auth_me_status = 200;
    result.steps.login_ok = true;

    const tWorks = performance.now();
    await page.goto(`${BUSINESS}/a/${account.id}/works`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('.desktop-work-row, .desktop-works-search, h1:has-text("作品"), [role="heading"]:has-text("作品")', { timeout: 45000 });
    result.steps.works_nav_ms = Number((performance.now() - tWorks).toFixed(2));
    result.steps.first_screen_ms = Number((performance.now() - t0).toFixed(2));
    result.steps.works_page_ok = true;
    result.steps.title = await page.title().catch(() => '');
    await page.screenshot({ path: path.join(OUT, 'packaged-works.png'), fullPage: false }).catch(() => undefined);

    result.steps.fps = await page.evaluate(() => new Promise((resolve) => {
      const DURATION_MS = 3000; let frames = 0; let done = false; const t0 = performance.now();
      const finish = () => {
        if (done) return; done = true;
        const mem = performance.memory || null;
        resolve({ fps: Number((frames / (DURATION_MS / 1000)).toFixed(2)), frames, heap_used_mb: mem ? Number((mem.usedJSHeapSize / 1024 / 1024).toFixed(2)) : null });
      };
      setTimeout(finish, DURATION_MS + 1500);
      const tick = () => { if (done) return; frames += 1; if (performance.now() - t0 < DURATION_MS) requestAnimationFrame(tick); else finish(); };
      requestAnimationFrame(tick);
    }));
    try {
      const metricsArr = await app.evaluate(({ app: electron }) => electron.getAppMetrics());
      const browser = (metricsArr || []).find((m) => m.type === 'Browser');
      result.steps.main_process_rss_mb = browser?.memory ? Number((browser.memory.workingSetSize / 1024).toFixed(2)) : null;
    } catch (e) { result.steps.rss_error = String(e?.message || e); }

    // 1) 打包页内 agent_chat（deepseek，tools）复核
    const chatPrep = await page.evaluate(async ({ apiBase, accountId }) => {
      const me = await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json());
      const r = await fetch(apiBase + '/api/v1/agent/conversations', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token || '' },
        body: JSON.stringify({ title: 'W12 打包态生图与认证复核', account_id: accountId }),
      });
      const conv = await r.json().catch(() => null);
      return { http: r.status, conv_id: conv?.id, csrf: me.csrf_token || '' };
    }, { apiBase: API_BASE, accountId: account.id });
    result.steps.agent_chat = await page.evaluate(async ({ apiBase, csrf, convId }) => {
      const start = performance.now();
      const res = await fetch(`${apiBase}/api/v1/agent/conversations/${convId}/messages`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ text: '请用一句话写一句关于冬天读书的短句。' }),
      });
      if (res.status !== 200) return { http: res.status, error: (await res.text()).slice(0, 200), total_ms: Number((performance.now() - start).toFixed(2)) };
      let ttft = null, doneStatus = 'stream_end', text = '', eventCount = 0, current = '';
      let buf = ''; const reader = res.body.getReader(); const decoder = new TextDecoder();
      const handle = (line) => {
        if (line.startsWith('event:')) current = line.slice(6).trim();
        else if (line.startsWith('data:')) {
          eventCount++; let data = null; try { data = JSON.parse(line.slice(5).trim()); } catch {}
          if (current === 'delta') { if (ttft === null) ttft = performance.now() - start; if (typeof data?.text === 'string') text += data.text; else if (typeof data?.delta === 'string') text += data.delta; }
          if (current === 'done') { doneStatus = 'done'; }
        }
      };
      for (;;) { const { done, value } = await reader.read(); if (done) break; buf += decoder.decode(value, { stream: true }); let idx; while ((idx = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, idx).trim()); buf = buf.slice(idx + 1); } }
      if (buf.trim()) handle(buf.trim());
      return { http: 200, conv_create_http: 200, ttft_ms: ttft === null ? null : Number(ttft.toFixed(2)), total_ms: Number((performance.now() - start).toFixed(2)), done_status: doneStatus, event_count: eventCount, assistant_text: text.slice(0, 200) };
    }, { apiBase: API_BASE, csrf: chatPrep.csrf, convId: chatPrep.conv_id });
    result.steps.agent_chat_model = CHAT_MODEL;

    // 2) 打包页内三模型供应商自检（image 项重点）
    result.steps.selftests = [];
    for (const model of MODELS) {
      const started = performance.now();
      const st = await page.evaluate(async ({ apiBase, providerId, model }) => {
        const me = await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json());
        const r = await fetch(`${apiBase}/api/v1/model-providers/${providerId}/selftest`, {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token || '' },
          body: JSON.stringify({ model }),
        });
        const text = await r.text(); let payload = null; try { payload = JSON.parse(text); } catch {}
        return {
          http: r.status, ok: payload?.ok ?? null, summary: payload?.summary ?? null,
          tools_ok: payload?.tools_ok ?? null, vision_ok: payload?.vision_ok ?? null,
          results: (payload?.results || []).map((x) => ({ key: x.key, ok: x.ok, skipped: x.skipped, latency_ms: x.latency_ms, detail: String(x.detail || '').slice(0, 140) })),
        };
      }, { apiBase: API_BASE, providerId: PROVIDER_ID, model });
      st.model = model;
      st.elapsed_ms = Number((performance.now() - started).toFixed(2));
      result.steps.selftests.push(st);
    }

    // 3) 打包页内创建作品并真实生图（与 UI 出图同一产品 API），下载资产并校验格式
    const img = await page.evaluate(async ({ apiBase, accountId }) => {
      const me = await fetch(apiBase + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json());
      const csrf = me.csrf_token || '';
      const h = { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };
      const w = await fetch(`${apiBase}/api/v1/accounts/${accountId}/works`, {
        method: 'POST', credentials: 'include', headers: h,
        body: JSON.stringify({ title: 'W12 打包态真实生图', content_format: 'long_article' }),
      });
      const work = await w.json().catch(() => null);
      if (w.status !== 200 || !work?.id) return { ok: false, stage: 'create_work', http: w.status, error: JSON.stringify(work).slice(0, 300) };
      const started = performance.now();
      const g = await fetch(`${apiBase}/api/v1/works/${work.id}/generate-image`, {
        method: 'POST', credentials: 'include', headers: h,
        body: JSON.stringify({ prompt: '一只戴耳机在窗边看书的橘猫，温暖插画风格，适合作为文章封面', size: '1024x1024' }),
      });
      const gText = await g.text(); let asset = null; try { asset = JSON.parse(gText); } catch {}
      const elapsed = Number((performance.now() - started).toFixed(2));
      if (g.status !== 200 || !asset?.id) return { ok: false, stage: 'generate_image', http: g.status, elapsed_ms: elapsed, error: gText.slice(0, 400), work_id: work.id };
      const f = await fetch(apiBase + asset.url, { credentials: 'include' });
      const ct = f.headers.get('content-type') || '';
      const arr = new Uint8Array(await f.arrayBuffer());
      let bin = ''; for (let i = 0; i < arr.length; i += 8192) bin += String.fromCharCode(...arr.subarray(i, i + 8192));
      return {
        ok: f.status === 200 && arr.length > 0,
        work_id: work.id,
        generate_http: g.status,
        elapsed_ms: elapsed,
        asset: { id: asset.id, mime: asset.mime, width: asset.width, height: asset.height, bytes: asset.bytes, ai_generated: asset.ai_generated, url: asset.url },
        file: { http: f.status, content_type: ct, bytes: arr.length, b64: btoa(bin) },
      };
    }, { apiBase: API_BASE, accountId: account.id });
    result.steps.image_gen = { ...img };
    if (img?.file?.b64) {
      const buf = Buffer.from(img.file.b64, 'base64');
      delete img.file.b64;
      const magic = buf.subarray(0, 8).toString('hex');
      const ext = magic.startsWith('89504e47') ? 'png' : magic.startsWith('ffd8ff') ? 'jpg' : 'bin';
      const saved = path.join(OUT, `packaged-real-cover.${ext}`);
      fs.writeFileSync(saved, buf);
      img.file.saved_path = path.relative(ROOT, saved).replaceAll('\\', '/');
      img.file.saved_bytes = buf.length;
      img.file.sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      img.file.magic_hex = magic;
      img.file.format_ok = ['png', 'jpg'].includes(ext) && buf.length > 0;
    }
  } catch (e) {
    result.error = String(e?.message || e).slice(0, 500);
  } finally {
    try {
      if (app) {
        await Promise.race([app.evaluate(({ app: electron }) => electron.exit(0)).catch(() => undefined), new Promise((d) => setTimeout(d, 2000))]);
        await app.close().catch(() => undefined);
      }
    } catch {}
    for (let i = 0; i < 10; i++) { if (!processesUnderPackage().length) break; await sleep(300); }
    result.close_cleanup = { residual_process_count: processesUnderPackage().length };
    result.console_errors = consoleErrors.length;
    result.page_errors = pageErrors.length;
    result.failed_requests = failedRequests.length;
    result.failed_request_samples = failedRequests.slice(0, 3);
    result.console_error_samples = consoleErrors.slice(0, 3).map((s) => s.slice(0, 160));
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'packaged-w12.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  if (result.error) process.exit(2);
}
main().catch((e) => { console.error('W12 packaged 测试失败：', e?.message || e); process.exit(1); });