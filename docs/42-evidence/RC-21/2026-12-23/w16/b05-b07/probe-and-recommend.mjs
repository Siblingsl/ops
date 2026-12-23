// W16 B-07 补测：画像标签推荐链路 + 网关 TTFT 探针（nonce 防缓存命中）。
// 密钥只从环境变量 OPS_GATEWAY_KEY 读取；不落密钥。
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.OPS_BASE || 'http://127.0.0.1:18067/api/v1';
const GATEWAY = process.env.OPS_GATEWAY_BASE || 'http://127.0.0.1:3425/v1';
const adminUser = process.env.OPS_ADMIN_USER || 'skyeder';
const adminPass = process.env.OPS_ADMIN_PASS;
const gatewayKey = process.env.OPS_GATEWAY_KEY;
if (!adminPass || !gatewayKey) throw new Error('缺少 OPS_ADMIN_PASS / OPS_GATEWAY_KEY');

const OUT_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
let cookie = '';
let csrf = '';

async function login() {
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: adminUser, password: adminPass }),
  });
  if (r.status !== 200) throw new Error(`login ${r.status}`);
  cookie = (/(ops_session=[^;]+)/.exec(r.headers.get('set-cookie') || ''))[1];
  const me = await (await fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } })).json();
  csrf = me.csrf_token;
}

async function api(method, p, body) {
  const started = Date.now();
  const headers = { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };
  const r = await fetch(`${BASE}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* noop */ }
  return { status: r.status, json, text, elapsed_ms: Date.now() - started };
}

async function gatewayProbe(model, nonce) {
  const started = Date.now();
  const r = await fetch(`${GATEWAY}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gatewayKey}` },
    body: JSON.stringify({
      model, stream: true, max_tokens: 32,
      messages: [{ role: 'user', content: `用一句话确认你已收到请求（编号 ${nonce}）。` }],
    }),
  });
  if (r.status !== 200) return { model, status: r.status, error: (await r.text()).slice(0, 300) };
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let firstByteMs = null; let bytes = 0; let chunks = 0; let raw = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (firstByteMs === null) firstByteMs = Date.now() - started;
    chunks += 1; bytes += value.length;
    raw += decoder.decode(value, { stream: true });
  }
  let id = ''; let content = '';
  for (const line of raw.split('\n')) {
    const m = /^data: (.+)$/.exec(line.trim());
    if (!m) continue;
    try {
      const j = JSON.parse(m[1]);
      id = j.id || id;
      const d = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
      if (d) content += d;
    } catch { /* keep raw */ }
  }
  return {
    model, status: r.status, nonce,
    first_byte_ms: firstByteMs, total_ms: Date.now() - started,
    sse_chunks: chunks, bytes, response_id: id,
    content_sample: content.replace(/\s+/g, ' ').slice(0, 120),
  };
}

async function main() {
  await login();

  // 定位 B07 账号并写入画像标签
  const accounts = (await api('GET', '/accounts')).json || [];
  const b07 = accounts.find((a) => a.name === 'W16-B07 模板账号');
  if (!b07) throw new Error('未找到 W16-B07 模板账号');
  const profile = await api('PUT', `/accounts/${b07.id}/profile`, {
    positioning_tags: ['观点', '职场'],
    target_audience: '关注职场写作与内容方法的读者',
    persona_tone: '平实、讲具体做法',
  });
  if (profile.status !== 200) throw new Error(`profile ${profile.status} ${profile.text}`);

  // 建一个与画像标签匹配的工作区模板
  const tpl = await api('POST', '/creation-templates', {
    platform: 'wechat_mp',
    content_format: 'long_article',
    name: 'W16 观点匹配模板',
    structure: [{ heading: '观点' }, { heading: '论据' }, { heading: '落地' }],
    prompt_addon: '围绕一个观点展开，给具体做法。',
    section_min: 3, section_max: 6, tone: '平实',
    tags: ['观点'],
  });
  if (tpl.status !== 200) throw new Error(`template ${tpl.status} ${tpl.text}`);

  const rec = await api('GET', `/creation-templates/recommended?account_id=${b07.id}`);
  const recommended = (rec.json || []).map((r) => ({
    template_id: r.template.id, name: r.template.name, platform: r.template.platform,
    content_format: r.template.content_format, tag_overlap: r.tag_overlap,
    matches_platform: r.matches_platform, matches_format: r.matches_format,
    score: r.score, reasons: r.reasons || [],
  }));

  const out = {
    sampled_at: new Date().toISOString(),
    account: { id: b07.id, name: b07.name, platform: b07.platform, content_format: b07.content_format, positioning_tags: ['观点', '职场'] },
    manual_template: { id: tpl.json.id, name: tpl.json.name, tags: tpl.json.tags || [] },
    recommended_status: rec.status,
    recommended,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'b07-recommended-tags.json'), JSON.stringify(out, null, 2));

  // 网关 TTFT 探针：3 个 gpt/auto nonce + 1 个 deepseek
  const samples = [];
  for (let i = 1; i <= 3; i += 1) samples.push(await gatewayProbe('gpt/auto', `A${i}`));
  samples.push(await gatewayProbe('workbuddy-ai/deepseek-v4.1-flash', 'D1'));
  const ids = samples.map((s) => s.response_id);
  const latency = {
    measured_at: new Date().toISOString(),
    gateway: GATEWAY,
    note: '本机网关，非外部官方 API；TTFT 为直连 stream=true 首 chunk 时延。产品 suggest/outline 接口为非流式聚合，未在 HTTP 层暴露 TTFT。nonce 用于避免相同请求命中网关缓存；response_id 重复即提示缓存命中。',
    response_id_repeated: ids.length !== new Set(ids).size,
    samples,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'gateway-latency.json'), JSON.stringify(latency, null, 2));
  console.log(JSON.stringify({ recommended: recommended.length, manual_template: tpl.json.id, latency_samples: samples.length, response_id_repeated: latency.response_id_repeated }, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });
