// W16 B-14 正向多形态转换真实本机网关抽样（隔离 OPS API，非外部官方 API）。
// 只做逐篇 预览→确认；不批量、不发布。密钥只从环境读取，日志/样本不落密钥。
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';

const BASE = process.env.OPS_BASE || 'http://127.0.0.1:18068/api/v1';
const USER = process.env.OPS_USER || 'skyeder';
const PASS = process.env.OPS_PASS;
const OUT = process.env.OPS_OUT;
if (!PASS) throw new Error('missing OPS_PASS');
if (!OUT) throw new Error('missing OPS_OUT');
mkdirSync(OUT, { recursive: true });
const SAMPLES = join(OUT, '..', 'samples', 'b14');
mkdirSync(SAMPLES, { recursive: true });

const PLACEHOLDER_RE = /【待补充|【待核实|TODO|TBD/;

const out = {
  sampled_at: new Date().toISOString(),
  base: BASE,
  gateway_note: '本机网关 127.0.0.1:3425（非外部官方 API）；路由 default/agent_chat → auto/deepseek-v4.1-flash',
  items: [],
};

let cookie = '';
let csrf = '';

async function req(method, path, body) {
  const headers = { Cookie: cookie };
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const started = Date.now();
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  return { status: r.status, json, text, elapsed_ms: Date.now() - started };
}

async function login() {
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  if (r.status !== 200) throw new Error(`login ${r.status} ${await r.text()}`);
  const setCookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  cookie = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  const me = await (await fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } })).json();
  csrf = me.csrf_token;
  out.workspace_id = me.workspace?.id;
  out.user_id = me.user_id;
}

function assertOk(r, label) {
  if (r.status < 200 || r.status >= 300) throw new Error(`${label} HTTP ${r.status}: ${r.text.slice(0, 300)}`);
  return r.json;
}

async function ensureAccount(platform, name) {
  const accounts = assertOk(await req('GET', '/accounts'), 'accounts');
  let acc = accounts.find((a) => a.platform === platform);
  if (!acc) {
    acc = assertOk(await req('POST', '/accounts', { platform, name }), 'create account');
  }
  return acc;
}

async function createSourceWork(accountId, title, viewpoint, contentFormat, sections) {
  const created = assertOk(await req('POST', `/accounts/${accountId}/works`, { title, content_format: contentFormat }), 'create work');
  const wid = created.id;
  assertOk(await req('PATCH', `/works/${wid}`, { viewpoint, base_revision: created.revision }), 'patch viewpoint');
  const work = assertOk(await req('GET', `/works/${wid}`), 'get work');
  const items = sections.map((s) => ({ heading: s.heading, key_point: s.key_point }));
  assertOk(await req('PUT', `/works/${wid}/outline`, { confirm: true, base_revision: work.revision, items }), 'save outline');
  const afterOutline = assertOk(await req('GET', `/works/${wid}`), 'get work after outline');
  for (let i = 0; i < sections.length; i += 1) {
    const sec = afterOutline.sections?.[i];
    if (!sec) throw new Error(`section ${i} missing`);
    assertOk(await req('PATCH', `/sections/${sec.id}`, { content_md: sections[i].content, base_revision: sec.revision }), 'patch section');
  }
  const final = assertOk(await req('GET', `/works/${wid}`), 'get final source');
  return { id: wid, title: final.title, sections: final.sections || [], content_format: contentFormat };
}

// 矩阵条目（与 server/internal/app/conversion_matrix.go 对齐）。
const EDGES = [
  // allowed: long_article 源
  { source: 'long_article', platform: 'wechat_mp', format: 'qa_article', klass: 'allowed' },
  { source: 'long_article', platform: 'wechat_mp', format: 'briefing', klass: 'allowed' },
  { source: 'long_article', platform: 'wechat_mp', format: 'card_post', klass: 'allowed' },
  { source: 'long_article', platform: 'wechat_mp', format: 'script', klass: 'allowed' },
  { source: 'long_article', platform: 'xhs', format: 'list_note', klass: 'allowed' },
  { source: 'long_article', platform: 'xhs', format: 'card_post', klass: 'allowed' },
  { source: 'long_article', platform: 'xhs', format: 'script', klass: 'allowed' },
  // allowed: script 源
  { source: 'script', platform: 'wechat_mp', format: 'long_article', klass: 'allowed' },
  { source: 'script', platform: 'xhs', format: 'image_note', klass: 'allowed' },
  { source: 'script', platform: 'xhs', format: 'list_note', klass: 'allowed' },
  // delegated: 既有 C-01 / D-05 承接，本工单不重复造
  { source: 'long_article', platform: 'toutiao', format: 'long_article', klass: 'delegated' },
  { source: 'long_article', platform: 'toutiao', format: 'micro_post', klass: 'delegated' },
  { source: 'script', platform: 'wechat_channels', format: 'long_video', klass: 'delegated' },
  // planned: 反向/更多组合，待 owner 勾选（pending_owner_decision）
  { source: 'qa_article', platform: 'wechat_mp', format: 'long_article', klass: 'planned' },
  { source: 'briefing', platform: 'wechat_mp', format: 'long_article', klass: 'planned' },
  { source: 'list_note', platform: 'xhs', format: 'long_article', klass: 'planned' },
  { source: 'image_note', platform: 'xhs', format: 'long_article', klass: 'planned' },
];

async function runEdge(edge, sourceWork, nonceBase) {
  const item = {
    source_format: edge.source,
    target_platform: edge.platform,
    target_format: edge.format,
    klass: edge.klass,
  };
  const preview = await req('POST', `/works/${sourceWork.id}/conversions/preview`, {
    target_platform: edge.platform,
    target_format: edge.format,
    nonce: `${nonceBase}-${edge.platform}-${edge.format}`,
  });
  item.preview_status = preview.status;
  item.preview_elapsed_ms = preview.elapsed_ms;
  if (preview.status >= 300) {
    item.blocked = true;
    item.error_code = preview.json?.error?.code || preview.json?.error_code || null;
    item.error_text = (preview.json?.error?.message || preview.json?.error_text || preview.text || '').slice(0, 300);
    out.items.push(item);
    return;
  }
  const created = await req('POST', `/works/${sourceWork.id}/conversions`, {
    preview_id: preview.json.preview_id,
    nonce: `${nonceBase}-${edge.platform}-${edge.format}`,
    target_platform: edge.platform,
    target_format: edge.format,
  });
  item.create_status = created.status;
  item.create_elapsed_ms = created.elapsed_ms;
  if (created.status >= 300) {
    item.blocked = true;
    item.error_code = created.json?.error?.code || created.json?.error_code || null;
    item.error_text = (created.json?.error?.message || created.json?.error_text || created.text || '').slice(0, 300);
    out.items.push(item);
    return;
  }
  const cj = created.json || {};
  const targetId = cj.target_work_id || cj.conversion?.target_work_id || null;
  item.target_work_id = targetId;
  item.target_title = cj.target_title || cj.conversion?.target_title || null;
  item.needs_review = cj.conversion?.needs_review ?? null;
  item.unverified = cj.conversion?.unverified || [];
  if (targetId) {
    const tw = await req('GET', `/works/${targetId}`);
    if (tw.status === 200 && tw.json) {
      const secs = tw.json.sections || [];
      item.target_sections = secs.length;
      item.has_placeholder = PLACEHOLDER_RE.test(JSON.stringify(tw.json));
      const md = `# ${tw.json.title || item.target_title || ''}\n\n- 来源形态：${edge.source}\n- 目标：${edge.platform} / ${edge.format}\n\n` +
        secs.map((s) => `## ${s.heading || ''}\n\n${s.content_md || ''}`).join('\n\n');
      const fname = `${edge.source}__${edge.platform}__${edge.format}.md`;
      writeFileSync(join(SAMPLES, fname), md, 'utf8');
      item.sample_file = `samples/b14/${fname}`;
    }
  } else {
    item.target_sections = (cj.conversion?.sections || []).length;
    item.has_placeholder = PLACEHOLDER_RE.test(created.text);
  }
  out.items.push(item);
}

await login();
const accWx = await ensureAccount('wechat_mp', 'W16 B14 公众号');
const accXhs = await ensureAccount('xhs', 'W16 B14 小红书');

const article = await createSourceWork(
  accWx.id,
  'W16 B14 源作品：谨慎使用 AI 写作工具',
  '面向内容团队负责人，讲清 AI 写作工具的三个实际限制：事实边界、风格一致、人工确认。',
  'long_article',
  [
    { heading: '事实边界', key_point: '模型不能补写材料里没有的数据和案例', content: '模型只能依据给定材料组织表达；材料里没有的数字、案例、引语不能凭空补写，遇到缺口应标注待核实，而不是编造。' },
    { heading: '风格一致', key_point: '去 AI 味需要保留作者原有口吻', content: '工具应保留作者原本更短、更具体的表达习惯，只提供候选和提示，不替作者把句子写满、把话说绝。' },
    { heading: '人工确认', key_point: '每次写入都要逐段由作者确认', content: '定时任务只做只读采集和建议，外部发布必须回到作者逐段确认，工具不绕过确认闸门。' },
  ],
);

const script = await createSourceWork(
  accXhs.id,
  'W16 B14 源脚本：三句话讲清 AI 工具边界',
  '口播脚本：开场点题，三点依次展开，结尾收束到人工确认。',
  'script',
  [
    { heading: '开场', key_point: '点题：AI 写作有三条边界', content: '今天用三分钟讲清，为什么 AI 写作工具只能当助手，不能替你负责。' },
    { heading: '三点', key_point: '事实、风格、确认逐条讲', content: '第一，不补写材料外的数据；第二，保留你的口吻；第三，发不发由你逐段确认。' },
    { heading: '收束', key_point: '结尾回到人工确认', content: '工具提效，判断兜底；最后按下发布键的，应该是人。' },
  ],
);

const articleEdges = EDGES.filter((e) => e.source === 'long_article');
const scriptEdges = EDGES.filter((e) => e.source === 'script');
const otherEdges = EDGES.filter((e) => e.source !== 'long_article' && e.source !== 'script');

for (const e of articleEdges) await runEdge(e, article, 'art');
for (const e of scriptEdges) await runEdge(e, script, 'scr');
// planned 源形态在本栈没有对应源作品，用 article 占位调用以记录服务端拒绝口径（规则校验优先于来源形态）。
for (const e of otherEdges) await runEdge(e, article, 'pln');

writeFileSync(join(OUT, 'b14-sampling.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ items: out.items.length, ok: out.items.filter((i) => i.create_status >= 200 && i.create_status < 300).length, blocked: out.items.filter((i) => i.blocked).length }, null, 2));
