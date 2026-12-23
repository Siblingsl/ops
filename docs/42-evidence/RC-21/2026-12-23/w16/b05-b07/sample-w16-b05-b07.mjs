// W16 B-05 / B-07 本地真实模型验收采样。
// 密钥只从环境变量读取：OPS_ADMIN_PASS（本地 e2e 管理员密码）、OPS_GATEWAY_KEY（本机网关 key）。
// 本脚本不落任何密钥；证据 JSON 只记录 provider id/name/base_url/models 与模型名。
// 用法：
//   $env:OPS_ADMIN_PASS='local-e2e-admin-pass-456'; $env:OPS_GATEWAY_KEY='<本机网关 key>'
//   node sample-w16-b05-b07.mjs
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.OPS_BASE || 'http://127.0.0.1:18067/api/v1';
const GATEWAY = process.env.OPS_GATEWAY_BASE || 'http://127.0.0.1:3425/v1';
const adminUser = process.env.OPS_ADMIN_USER || 'skyeder';
const adminPass = process.env.OPS_ADMIN_PASS;
const gatewayKey = process.env.OPS_GATEWAY_KEY;
if (!adminPass) throw new Error('缺少环境变量 OPS_ADMIN_PASS');
if (!gatewayKey) throw new Error('缺少环境变量 OPS_GATEWAY_KEY');

const OUT_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

let cookie = '';
let csrf = '';

async function login() {
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: adminUser, password: adminPass }),
  });
  if (r.status !== 200) throw new Error(`login ${r.status}`);
  const setCookie = r.headers.get('set-cookie') || '';
  cookie = (/(ops_session=[^;]+)/.exec(setCookie) || [])[1];
  if (!cookie) throw new Error('no session cookie');
  const me = await (await fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } })).json();
  csrf = me.csrf_token;
  return me;
}

async function api(method, p, body) {
  const started = Date.now();
  const headers = { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };
  const r = await fetch(`${BASE}${p}`, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  return { status: r.status, json, text, elapsed_ms: Date.now() - started };
}

const MODEL_TEXT = 'gpt/auto';
const MODEL_CHAT = 'workbuddy-ai/deepseek-v4.1-flash';
const MODEL_IMAGE = 'gpt/gpt-image-2.6';

// ---------- 供应商与路由 ----------
async function setupProvider() {
  const providers = (await api('GET', '/model-providers')).json || [];
  let provider = providers.find((p) => p.name === 'W16 本机网关');
  let created = false;
  if (!provider) {
    const r = await api('POST', '/model-providers', {
      name: 'W16 本机网关',
      base_url: `${GATEWAY}`,
      api_key: gatewayKey,
      models: [MODEL_TEXT, MODEL_CHAT, MODEL_IMAGE],
      assign: { default: MODEL_TEXT, metric_screenshot: MODEL_TEXT },
    });
    if (r.status !== 200 && r.status !== 201) throw new Error(`create provider ${r.status} ${r.text}`);
    provider = r.json;
    created = true;
  }
  const routes = [
    { task_type: 'default', provider_id: provider.id, model: MODEL_TEXT },
    { task_type: 'title', provider_id: provider.id, model: MODEL_TEXT },
    { task_type: 'outline', provider_id: provider.id, model: MODEL_TEXT },
    { task_type: 'section_draft', provider_id: provider.id, model: MODEL_TEXT },
    { task_type: 'organize_notes', provider_id: provider.id, model: MODEL_TEXT },
    { task_type: 'metric_screenshot', provider_id: provider.id, model: MODEL_TEXT },
    { task_type: 'naturalize_suggest', provider_id: provider.id, model: MODEL_TEXT },
    { task_type: 'agent_chat', provider_id: provider.id, model: MODEL_CHAT },
  ];
  const routeRes = await api('PUT', '/model-routes', routes);
  if (routeRes.status !== 200) throw new Error(`routes ${routeRes.status} ${routeRes.text}`);
  return {
    provider: { id: provider.id, name: provider.name, base_url: provider.base_url, models: provider.models, created },
    routes,
  };
}

// ---------- 账号 ----------
async function ensureAccount(name, platform, contentFormat) {
  const accounts = (await api('GET', '/accounts')).json || [];
  let acc = accounts.find((a) => a.name === name);
  if (!acc) {
    const r = await api('POST', '/accounts', { platform, name, content_format: contentFormat });
    if (r.status !== 200) throw new Error(`create account ${r.status} ${r.text}`);
    acc = r.json;
  }
  return acc;
}

// ---------- B-05 自然化采样 ----------
const B05_CASES = [
  {
    title: 'W16-B05 自然化采样一',
    cliche: '首先，随着新媒体的发展，我们非常重视内容质量。这是态度，是观点，更是立场。其次，AI 工具确实提升了效率，综上所述，人工确认仍然必要。',
  },
  {
    title: 'W16-B05 自然化采样二',
    cliche: '在这个信息爆炸的时代，大家都在说 AI 赋能写作。值得注意的是，这套方法论不仅提升了产出，还降低了成本，甚至改变了团队协作方式。',
  },
  {
    title: 'W16-B05 自然化采样三',
    cliche: '众所周知，优质内容离不开扎实的素材。完美的选题、出色的结构、丰富的案例是写作的三板斧。最后，希望这篇文章对你有帮助。',
  },
];

async function buildWork(account, title, cliche) {
  const created = await api('POST', `/accounts/${account.id}/works`, { title });
  if (created.status !== 200) return { error: `create work ${created.status} ${created.text}` };
  const work = created.json;
  await api('PATCH', `/works/${work.id}`, { viewpoint: '围绕可信材料，把具体做法和限制讲清楚，不堆套话', base_revision: work.revision });
  const got = await api('GET', `/works/${work.id}`);
  const w = got.json;
  const outline = await api('PUT', `/works/${w.id}/outline`, {
    confirm: true, base_revision: w.revision,
    items: [{ heading: '开场', key_point: '先交代背景与观点' }, { heading: '展开', key_point: '给出具体做法' }],
  });
  if (outline.status !== 200) return { work_id: w.id, error: `outline ${outline.status} ${outline.text}` };
  const after = await api('GET', `/works/${w.id}`);
  const sections = after.json.sections || [];
  if (!sections.length) return { work_id: w.id, error: '大纲确认后无段落' };
  const sec = sections[0];
  const patch = await api('PATCH', `/sections/${sec.id}`, { content_md: cliche, base_revision: sec.revision });
  if (patch.status !== 200) return { work_id: w.id, section_id: sec.id, error: `section patch ${patch.status} ${patch.text}` };
  return { work_id: w.id, section_id: sec.id };
}

async function sampleB05(account) {
  const batches = [];
  for (let i = 0; i < B05_CASES.length; i += 1) {
    const c = B05_CASES[i];
    const batch = { batch: i + 1, title: c.title, source_excerpt: c.cliche };
    const built = await buildWork(account, c.title, c.cliche);
    if (built.error) { batch.error = built.error; batches.push(batch); continue; }
    batch.work_id = built.work_id;
    const analyze = await api('POST', `/works/${built.work_id}/naturalize/analyze`, {});
    batch.analyze_status = analyze.status;
    if (analyze.status !== 200) { batch.error = `analyze ${analyze.status} ${analyze.text}`; batches.push(batch); continue; }
    const findings = (analyze.json && analyze.json.findings) || [];
    batch.finding_count = findings.length;
    batch.summary = analyze.json.summary;
    const target = findings[0];
    if (!target) { batch.error = '规则分析未命中任何线索'; batches.push(batch); continue; }
    batch.rule_id = target.rule_id;
    batch.excerpt = target.excerpt;
    batch.section_id = target.section_id;
    const started = Date.now();
    const suggest = await api('POST', `/works/${built.work_id}/naturalize/suggest`, {
      section_id: target.section_id, rule_id: target.rule_id, excerpt: target.excerpt,
    });
    batch.suggest_elapsed_ms = Date.now() - started;
    batch.suggest_status = suggest.status;
    if (suggest.status !== 200) {
      batch.error = `suggest ${suggest.status} ${suggest.text}`;
      batches.push(batch); continue;
    }
    const suggestions = (suggest.json && suggest.json.suggestions) || [];
    batch.suggestion_count = suggestions.length;
    batch.ai_call_id = suggest.json.ai_call_id || '';
    batch.first_suggestion = suggestions[0] || null;
    batches.push(batch);
  }
  return batches;
}

// ---------- B-07 模板卡片 / 推荐链路 ----------
async function sampleB07(account) {
  const out = { account_id: account.id, account_platform: account.platform, account_format: account.content_format };
  const tplRes = await api('GET', '/creation-templates');
  out.templates_status = tplRes.status;
  const templates = tplRes.json || [];
  out.builtin_templates = templates.map((t) => ({
    id: t.id, name: t.name, platform: t.platform, content_format: t.content_format,
    builtin: !!t.builtin, tags: t.tags || [], revision: t.revision,
  }));

  // 画像推荐（只读）
  const rec = await api('GET', `/creation-templates/recommended?account_id=${account.id}`);
  out.recommended_status = rec.status;
  out.recommended = (rec.json || []).map((r) => ({
    template_id: r.template.id, name: r.template.name, platform: r.template.platform,
    content_format: r.template.content_format, tag_overlap: r.tag_overlap,
    matches_platform: r.matches_platform, matches_format: r.matches_format,
    score: r.score, reasons: r.reasons || [],
  }));

  // 选一个与账号形态匹配的模板做真实模型大纲生成
  const tpl = templates.find((t) => t.content_format === 'long_article') || templates[0];
  if (!tpl) { out.error = '无可用模板'; return out; }
  out.selected_template = { id: tpl.id, name: tpl.name, content_format: tpl.content_format, tags: tpl.tags || [] };

  // 效果归因
  const impact = await api('GET', `/creation-templates/impact?template_id=${tpl.id}`);
  out.impact_status = impact.status;
  out.impact = impact.json;

  // 建作品并绑定模板，跑真实模型大纲
  const created = await api('POST', `/accounts/${account.id}/works`, { title: 'W16-B07 模板作品', template_id: tpl.id });
  if (created.status !== 200) { out.error = `create work ${created.status} ${created.text}`; return out; }
  const work = created.json;
  await api('PATCH', `/works/${work.id}`, { viewpoint: 'AI 辅助写作要把事实边界、风格一致和人工确认三件事讲具体', base_revision: work.revision });
  const got = await api('GET', `/works/${work.id}`);
  const w = got.json;
  const started = Date.now();
  const outline = await api('POST', `/works/${w.id}/outline/generate`, {});
  out.outline_elapsed_ms = Date.now() - started;
  out.outline_status = outline.status;
  if (outline.status !== 200) {
    out.error = `outline generate ${outline.status} ${outline.text}`;
    return out;
  }
  out.ai_call_id = outline.json.ai_call_id || '';
  out.outline_items = (outline.json.items || []).map((it) => ({ heading: it.heading, key_point: it.key_point, material_ids: it.material_ids || [] }));
  out.refs = outline.json.refs || {};

  // 复制模板 + 版本快照
  const copy = await api('POST', `/creation-templates/${tpl.id}/copy`, {});
  out.copy_status = copy.status;
  if (copy.status === 200) {
    out.copy = { id: copy.json.id, name: copy.json.name, revision: copy.json.revision, tags: copy.json.tags || [] };
    const versions = await api('GET', `/creation-templates/${copy.json.id}/versions`);
    out.versions_status = versions.status;
    out.versions = (versions.json || []).map((v) => ({ revision: v.revision, snapshot_name: v.snapshot && v.snapshot.name, created_at: v.created_at }));
  }
  return out;
}

// ---------- 网关直连 TTFT 探针（stream=true，测首字时延） ----------
async function gatewayProbe(model, messages, maxTokens) {
  const started = Date.now();
  const r = await fetch(`${GATEWAY}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gatewayKey}` },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, stream: true }),
  });
  if (r.status !== 200) {
    const text = await r.text();
    return { model, status: r.status, error: text.slice(0, 300) };
  }
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let firstByteMs = null;
  let totalBytes = 0;
  let chunks = 0;
  let contentSample = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (firstByteMs === null) firstByteMs = Date.now() - started;
    chunks += 1;
    totalBytes += value.length;
    contentSample += decoder.decode(value, { stream: true });
  }
  return {
    model, status: r.status,
    first_byte_ms: firstByteMs, total_ms: Date.now() - started,
    sse_chunks: chunks, bytes: totalBytes,
    content_type: r.headers.get('content-type'),
    content_sample: contentSample.replace(/\s+/g, ' ').slice(0, 200),
  };
}

async function main() {
  await login();
  const provider = await setupProvider();

  const b05Account = await ensureAccount('W16-B05 自然化账号', 'wechat_mp', 'long_article');
  const b07Account = await ensureAccount('W16-B07 模板账号', 'wechat_mp', 'long_article');

  const b05 = await sampleB05(b05Account);
  const b07 = await sampleB07(b07Account);

  const latency = {
    measured_at: new Date().toISOString(),
    gateway: GATEWAY,
    note: '本机网关，非外部官方 API；TTFT 为直连 stream=true 首 chunk 时延。产品 suggest/outline 接口为非流式聚合，未在 HTTP 层暴露 TTFT。',
    samples: [],
  };
  for (let i = 0; i < 3; i += 1) {
    latency.samples.push(await gatewayProbe(MODEL_TEXT, [{ role: 'user', content: '用一句话确认你已收到请求。' }], 32));
  }
  latency.samples.push(await gatewayProbe(MODEL_CHAT, [{ role: 'user', content: '用一句话确认你已收到请求。' }], 32));

  const report = {
    sampled_at: new Date().toISOString(),
    base: BASE,
    gateway_note: '本机网关 127.0.0.1:3425；文本 gpt/auto；agent_chat workbuddy-ai/deepseek-v4.1-flash；image_gen gpt/gpt-image-2.6（本批未走图片生成链路）',
    provider,
    accounts: [
      { id: b05Account.id, name: b05Account.name, platform: b05Account.platform, content_format: b05Account.content_format },
      { id: b07Account.id, name: b07Account.name, platform: b07Account.platform, content_format: b07Account.content_format },
    ],
    B05: b05,
    B07: b07,
  };

  fs.writeFileSync(path.join(OUT_DIR, 'b05-sampling.json'), JSON.stringify({ ...report, B07: undefined }, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'b07-sampling.json'), JSON.stringify({ ...report, B05: undefined }, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'gateway-latency.json'), JSON.stringify(latency, null, 2));
  console.log(JSON.stringify({
    b05_batches: b05.length,
    b05_failures: b05.filter((b) => b.error).length,
    b07_status: b07.outline_status,
    latency_samples: latency.samples.length,
    out_dir: OUT_DIR,
  }, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });
