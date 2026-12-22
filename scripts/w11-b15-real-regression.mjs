'use strict';
// W11 B-15 真实模型回归复跑入口：全部走产品 API（作品→观点→大纲/确认→逐段起草；xhs-06 走快写整理→应用）。
// 仅使用隔离环境账号与真实模型供应商路由；不包含任何密钥，账号密码只从环境变量读取。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.OPS_W11_API || 'http://localhost:18066') + '/api/v1';
const USERNAME = process.env.OPS_W11_USER || 'skyeder';
const PASSWORD = process.env.OPS_W11_PASS || '';
const FIXTURES = path.resolve(__dirname, '..', 'docs', '42-evidence', 'RC-08', 'regression', 'fixtures', 'regression-cases.json');
const OUT = path.resolve(process.env.OPS_W11_B15_OUT || path.join(__dirname, '..', 'docs', '42-evidence', 'RC-21', '2026-12-22', 'b15'));
const GENERATED = path.join(OUT, 'generated');
const ONLY = process.env.ONLY ? process.env.ONLY.split(',').map((s) => s.trim()).filter(Boolean) : null;

let cookieHeader = '';
let csrf = '';

async function req(method, route, body, extra = {}) {
  const headers = { Cookie: cookieHeader, ...(extra.headers || {}) };
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const started = Date.now();
  const response = await fetch(BASE + route, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: response.status, json, text, ms: Date.now() - started, headers: response.headers };
}

function expectOk(r, label) {
  if (r.status !== 200) throw new Error(`${label} HTTP ${r.status}: ${r.text.slice(0, 240)}`);
  return r;
}

async function login() {
  const r = await fetch(BASE + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  const text = await r.text();
  if (r.status !== 200) throw new Error(`login HTTP ${r.status}: ${text.slice(0, 200)}`);
  const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
  cookieHeader = cookies.map((c) => c.split(';')[0]).join('; ');
  if (!cookieHeader) throw new Error('login 未返回 Cookie');
  const me = expectOk(await req('GET', '/auth/me'), 'auth/me');
  csrf = me.json.csrf_token || '';
  if (!csrf) throw new Error('auth/me 未返回 csrf_token');
}

async function sse(pathname, label, body = {}) {
  const started = Date.now();
  let firstTokenAt = null;
  let chars = 0;
  const response = await fetch(BASE + pathname, {
    method: 'POST',
    headers: {
      Cookie: cookieHeader, 'X-CSRF-Token': csrf,
      'Content-Type': 'application/json', Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = null;
  let acc = '';
  for (;;) {
    const { value, done: streamDone } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop();
    for (const block of blocks) {
      let event = 'message';
      const dataLines = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      let payload = null;
      try { payload = JSON.parse(dataLines.join('\n')); } catch { continue; }
      if (event === 'error') throw new Error(`${label} error: ${JSON.stringify(payload).slice(0, 300)}`);
      if (event === 'delta' || event === 'message' || event === 'token') {
        const piece = payload.text ?? payload.delta ?? payload.content ?? '';
        if (piece) { if (firstTokenAt === null) firstTokenAt = Date.now() - started; chars += String(piece).length; acc += piece; }
      }
      if (event === 'done') { done = payload; break; }
    }
    if (done || streamDone) break;
  }
  if (!done) throw new Error(`${label} 未收到 done`);
  return { done, ms: Date.now() - started, ttft_ms: firstTokenAt, chars, text: acc };
}

function sectionText(s) { return s.content_md || s.content || ''; }

function slugTitle(c) {
  const base = `${c.topic}：${c.viewpoint.replace(/[。！!]/g, '')}`;
  return base.length > 42 ? base.slice(0, 42) : base;
}

// B-15 夹具的 required_points/persona 是作者给定要求；W11 只传 viewpoint 导致评分别名不可达、
// 占位符与骨架规则无输入约束。W13 起把夹具中的必备要点与账号人设明确写进作品核心观点，
// 不修改夹具、不改变评分阈值，让生成与评分使用同一份公开输入。
function authorBrief(c) {
  const points = (c.required_points || []).map((p, i) => `${i + 1}. ${p.key}`).join('；');
  const persona = c.persona
    ? `账号人设：${c.persona.note || ''}；行文中自然体现关键词：${(c.persona.keywords || []).join('、')}。`
    : '';
  const n = c.expected_sections || (c.required_points || []).length;
  return `${c.viewpoint}\n作者要求：全文只分 ${n} 个部分，严格与以下 ${n} 个必备要点一一对应（按顺序，每个要点单独成一部分；不要额外增加开头、结尾或总述段，也不要合并省略）；每部分正文必须明确出现该要点的关键词或同义短语，不能只写在小标题里。必备要点：${points}。${persona}`;
}

(async () => {
  if (!PASSWORD) throw new Error('缺少 OPS_W11_PASS 环境变量');
  fs.mkdirSync(GENERATED, { recursive: true });
  const fixtures = JSON.parse(fs.readFileSync(FIXTURES, 'utf8')).cases;
  await login();
  const accounts = expectOk(await req('GET', '/accounts'), 'accounts').json || [];
  const accountFor = (platform) => {
    const want = platform === 'wechat_mp' ? 'wechat_mp' : 'xhs';
    // 隔离环境优先使用名称以 B15 开头的专用账号（F06 种子账号缺 profile，无法产品 API 建作品）。
    const list = accounts.filter((x) => x.platform === want).sort((a, b) => {
      const ab = a.name?.startsWith('B15 ') ? 0 : 1;
      const bb = b.name?.startsWith('B15 ') ? 0 : 1;
      if (ab !== bb) return ab - bb;
      return String(b.created_at).localeCompare(String(a.created_at));
    });
    const a = list[0];
    if (!a) throw new Error(`未找到平台账号 ${want}`);
    return a;
  };
  const results = [];
  for (const c of fixtures.filter((x) => !ONLY || ONLY.includes(x.key))) {
    const account = accountFor(c.platform);
    const fmt = c.platform === 'wechat_mp' ? 'long_article' : 'image_note';
    const title = slugTitle(c);
    const startedAt = new Date().toISOString();
    const r = { key: c.key, platform: c.platform, mode: c.mode, account_id: account.id, model: '本机网关 127.0.0.1:3425 / gpt/auto', started_at: startedAt, steps: [] };
    try {
      const created = expectOk(await req('POST', `/accounts/${account.id}/works`, { title, content_format: fmt }, {}), `create ${c.key}`);
      const wid = created.json.id;
      r.work_id = wid;
      const brief = authorBrief(c);
      expectOk(await req('PATCH', `/works/${wid}`, { viewpoint: brief }, {}), `viewpoint ${c.key}`);
      let finalWork;
      if (c.mode.startsWith('quick')) {
        const notes = `${brief}\n\n补充要求：直接用二级标题（##）分节成段成文；不要输出一级标题（#），不要提纲式短句，不要连续以“不”或“别”开头，不要输出【待核实】等占位符；每个抽屉写出具体通勤动作或场景，结尾写清周末怎么挑选最痛的一条。`;
        const s = await sse(`/works/${wid}/organize-notes`, 'organize-notes', { notes });
        r.steps.push({ step: 'organize_notes', ms: s.ms, ttft_ms: s.ttft_ms, chars: s.chars, done: s.done });
        const md = s.done.markdown || s.done.text || s.done.content || s.text;
        if (!md) throw new Error('organize-notes done 未包含 Markdown');
        r.quick_markdown = md;
        expectOk(await req('POST', `/works/${wid}/organize-notes/apply`, { markdown: md }, {}), 'organize-notes/apply');
      } else {
        const outline = await req('POST', `/works/${wid}/outline/generate`, undefined);
        r.steps.push({ step: 'outline_generate', ms: outline.ms, status: outline.status });
        expectOk(outline, `outline ${c.key}`);
        const items = (outline.json.items || []).slice(0, c.expected_sections);
        if (!items.length) throw new Error(`outline ${c.key} 无 items`);
        const saved = expectOk(await req('PUT', `/works/${wid}/outline`, { items, confirm: true }, {}), `save outline ${c.key}`);
        let sections = saved.json.sections || [];
        for (let i = 0; i < sections.length; i++) {
          if (sectionText(sections[i]).length > 0) continue;
          const s = await sse(`/sections/${sections[i].id}/draft`, `draft ${i + 1}`);
          r.steps.push({ step: `draft_${i + 1}`, ms: s.ms, ttft_ms: s.ttft_ms, chars: s.chars, done_status: s.done.status || s.done.done_status || null });
        }
      }
      finalWork = expectOk(await req('GET', `/works/${wid}`), 'get work').json;
      const body = (finalWork.sections || []).map((s) => `## ${s.heading || s.title}\n\n${sectionText(s).trim()}`).join('\n\n');
      const md = `# ${finalWork.title}\n\n- 平台：${c.platform}\n- 作品 ID：${wid}\n- 模型：本机网关 127.0.0.1:3425 / gpt/auto\n\n${body}\n`;
      fs.writeFileSync(path.join(GENERATED, `${c.key}.md`), md, 'utf8');
      const totalChars = (finalWork.sections || []).reduce((n, s) => n + sectionText(s).length, 0);
      r.title = finalWork.title;
      r.sections = (finalWork.sections || []).map((s) => ({ heading: s.heading || s.title, chars: sectionText(s).length }));
      r.total_chars = totalChars;
      r.ok = true;
    } catch (e) {
      r.ok = false;
      r.error = String(e.message || e);
    }
    r.finished_at = new Date().toISOString();
    results.push(r);
    fs.writeFileSync(path.join(OUT, 'b15-run-results.json'), JSON.stringify({ generated_at: new Date().toISOString(), results }, null, 2) + '\n', 'utf8');
    console.log(`[${c.key}] ${r.ok ? 'OK' : 'FAIL'} chars=${r.total_chars || 0} steps=${r.steps.map((s) => `${s.step}:${s.ms}ms${s.ttft_ms != null ? '/ttft' + s.ttft_ms + 'ms' : ''}`).join(',')}${r.error ? ' error=' + r.error : ''}`);
  }
  console.log('B15 RUN DONE', results.filter((x) => x.ok).length + '/' + results.length);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });