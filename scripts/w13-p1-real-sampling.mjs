// W13 P1 真实模型抽检脚本（本机网关，非外部官方 API）。
// 通过隔离 OPS API 调用 B-05 / B-14 / D-05(脚本形态) / B-07 / B-06 的真实模型路径；
// 密钥只存在于服务进程内，由已有 provider 配置读取，本脚本不读取、不输出密钥。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.OPS_W13_API || 'http://localhost:18067/api/v1';
const USERNAME = process.env.OPS_W13_USER || 'skyeder';
const PASSWORD = process.env.OPS_W13_PASSWORD;
const OUT = process.env.OPS_W13_OUT;
if (!PASSWORD) throw new Error('missing OPS_W13_PASSWORD');
if (!OUT) throw new Error('missing OPS_W13_OUT');
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = {
  sampled_at: new Date().toISOString(),
  base: BASE,
  gateway_note: '本机网关 127.0.0.1:3425 / 文本 gpt/auto / agent_chat workbuddy-ai/deepseek-v4.1-flash（非外部官方 API）',
  items: {},
};

async function makeSession(username, password) {
  const login = await fetch(`${BASE}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (login.status !== 200) throw new Error(`login ${username} ${login.status} ${await login.text()}`);
  const setCookies = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie() : [login.headers.get('set-cookie') || ''];
  const cookie = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  const me = await (await fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } })).json();
  return { cookie, csrf: me.csrf_token, me };
}

async function refreshMe(session) {
  const r = await fetch(`${BASE}/auth/me`, { headers: { Cookie: session.cookie } });
  const j = await r.json();
  session.me = j;
  session.csrf = j.csrf_token;
  return j;
}

const owner = await makeSession(USERNAME, PASSWORD);
out.workspace_id = owner.me?.workspace?.id;
out.user_id = owner.me?.user_id;

async function req(session, method, path, body) {
  const started = Date.now();
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { Cookie: session.cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-CSRF-Token': session.csrf } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  return { status: r.status, json, text, elapsed_ms: Date.now() - started };
}

function assertOk(r, label) {
  if (r.status < 200 || r.status >= 300) throw new Error(`${label} HTTP ${r.status}: ${r.text.slice(0, 500)}`);
  return r.json;
}

async function createWork(session, accountId, title, viewpoint, contentFormat, templateId) {
  const body = { title };
  if (contentFormat) body.content_format = contentFormat;
  if (templateId) body.template_id = templateId;
  let work = assertOk(await req(session, 'POST', `/accounts/${accountId}/works`, body), 'create work');
  if (viewpoint) {
    assertOk(await req(session, 'PATCH', `/works/${work.id}`, { viewpoint, base_revision: work.revision }), 'patch viewpoint');
    work = assertOk(await req(session, 'GET', `/works/${work.id}`), 'get work');
  }
  return work;
}

async function addOutline(session, workId, items) {
  let work = assertOk(await req(session, 'GET', `/works/${workId}`), 'get work before outline');
  const saved = assertOk(await req(session, 'PUT', `/works/${workId}/outline`, { confirm: true, base_revision: work.revision, items }), 'save outline');
  return saved;
}

async function patchSectionForWork(session, workId, sectionId, contentMd) {
  const w = assertOk(await req(session, 'GET', `/works/${workId}`), 'get work');
  const sec = (w.sections || []).find((s) => s.id === sectionId);
  if (!sec) throw new Error('section not found');
  assertOk(await req(session, 'PATCH', `/sections/${sectionId}`, { content_md: contentMd, base_revision: sec.revision }), 'patch section');
}

const accounts = assertOk(await req(owner, 'GET', '/accounts'), 'accounts');
const wechat = accounts.find((a) => a.platform === 'wechat_mp') || accounts[0];
if (!wechat) throw new Error('no account');
const runId = Date.now().toString(36);

// ---------- 共用源作品：B-05 自然化 + B-14 转换 + D-05 视频脚本态 ----------
const source = await createWork(owner, wechat.id, `W13 P1 源作品 ${runId}`,
  '用可信材料讲清楚 AI 写作工具的三个实际限制：事实边界、风格一致、人工确认。听众是内容团队负责人。', 'long_article');
const sourceId = source.id;
const outline = await addOutline(owner, sourceId, [
  { heading: '事实边界', key_point: '模型不能补写材料里没有的数据和案例' },
  { heading: '风格一致', key_point: '去 AI 味需要保留作者原有口吻' },
  { heading: '人工确认', key_point: '写入必须由作者逐段确认' },
]);
const srcSecs = outline.sections || assertOk(await req(owner, 'GET', `/works/${sourceId}`), 'source work').sections || [];
const cliche = '首先，随着新媒体的发展，我们非常重视内容质量。其次，AI 工具能够提升写作效率，这是一个不争的事实。最后，综上所述，人工确认是内容生产的重要环节。';
await patchSectionForWork(owner, sourceId, srcSecs[0].id, cliche + '（数据：42% 为假设示例，不作为事实）');
await patchSectionForWork(owner, sourceId, srcSecs[1].id, '作者原有口吻常常更短、更具体。工具应该只做提示和候选，不应该替作者把句子写满、把话说绝，也不应该生成材料里没有的数字。');
await patchSectionForWork(owner, sourceId, srcSecs[2].id, '每一次写入都要逐段确认；定时任务只读采集和建议，不做外部发布。');
out.items.source_work = { work_id: sourceId, title: source.title, sections: srcSecs.length, account_id: wechat.id };

// ---------- B-05 自然化改写：analyze 规则 + suggest 真实模型 ----------
try {
  const analyze = assertOk(await req(owner, 'POST', `/works/${sourceId}/naturalize/analyze`, {}), 'naturalize analyze');
  const findings = analyze.findings || [];
  const finding = findings.find((f) => f.section_id && f.section_id === srcSecs[0].id) || findings[0] || {};
  const ruleId = finding.rule_id || 'transition_overload';
  const excerpt = finding.excerpt || '首先';
  const sectionId = finding.section_id || srcSecs[0].id;
  const suggest = await req(owner, 'POST', `/works/${sourceId}/naturalize/suggest`, { section_id: sectionId, rule_id: ruleId, excerpt });
  const sj = suggest.json || {};
  out.items['B-05'] = {
    status: suggest.status, elapsed_ms: suggest.elapsed_ms,
    analyze_status: 200, finding_count: findings.length,
    rule_id: ruleId, excerpt,
    suggestion_count: (sj.suggestions || []).length,
    ai_call_id: sj.ai_call_id || null,
    first_suggestion: sj.suggestions?.[0] ? { label: sj.suggestions[0].label, text: (sj.suggestions[0].text || '').slice(0, 300), note: sj.suggestions[0].note || '' } : null,
    error: suggest.status >= 300 ? suggest.text.slice(0, 400) : undefined,
  };
} catch (e) {
  out.items['B-05'] = { status: 'error', error: String(e) };
}

// ---------- B-14 正向多形态转换（真实模型） ----------
async function convert(targetPlatform, targetFormat, key) {
  try {
    const nonce = `w13-${runId}-${key}`;
    const preview = assertOk(await req(owner, 'POST', `/works/${sourceId}/conversions/preview`, { target_platform: targetPlatform, target_format: targetFormat, nonce }), 'conversion preview');
    const created = await req(owner, 'POST', `/works/${sourceId}/conversions`, { preview_id: preview.preview_id, nonce, target_platform: targetPlatform, target_format: targetFormat });
    const cj = created.json || {};
    const targetId = cj.target_work_id || cj.work_id || null;
    const placeholderRe = /【待补充|【待核实|TODO|TBD/;
    let targetWork = null;
    if (targetId) {
      const tw = await req(owner, 'GET', `/works/${targetId}`);
      if (tw.status === 200 && tw.json) {
        targetWork = {
          status: tw.status,
          title: tw.json.title || null,
          sections: (tw.json.sections || []).length,
          content_sample: (tw.json.sections || []).map((s) => `${s.heading || ''}:${(s.content_md || '').slice(0, 160)}`).join(' | ').slice(0, 1200),
          has_placeholder: placeholderRe.test(JSON.stringify(tw.json)),
        };
      }
    }
    out.items[key] = {
      status: created.status,
      preview_id: preview.preview_id,
      target_platform: targetPlatform, target_format: targetFormat,
      elapsed_ms: created.elapsed_ms,
      result: {
        conversion_id: cj.id || cj.conversion_id || null,
        target_work_id: targetId,
        title: cj.title || cj.target_title || null,
        sections: (cj.sections || []).length,
        fidelity: cj.fidelity || cj.review_detail || null,
        status_field: cj.status || null,
      },
      response_has_placeholder: placeholderRe.test(created.text),
      target_work: targetWork,
      raw_keys: Object.keys(cj),
      body_sample: created.status >= 300 ? created.text.slice(0, 500) : JSON.stringify(cj).slice(0, 1200),
    };
  } catch (e) {
    out.items[key] = { status: 'error', error: String(e) };
  }
}
await convert('wechat_mp', 'qa_article', 'B-14');
// D-05：视频派生接口本身为确定性本地规则，无独立模型调用；真实模型抽检取 B-14 的“口播脚本”目标形态，
// 并单独记录 D-05 的派生目标接口输出。
await convert('wechat_mp', 'script', 'D-05');
try {
  const dt = await req(owner, 'GET', `/works/${sourceId}/derive-targets`);
  out.items['D-05'].derive_targets = { status: dt.status, targets: (dt.json?.targets || []).map((t) => ({ platform: t.platform || t.target_platform, format: t.format || t.target_format, status: t.status })) };
} catch (e) {
  out.items['D-05'].derive_targets = { status: 'error', error: String(e) };
}

// ---------- B-07 创作模板 + 真实模型大纲 ----------
try {
  const templates = assertOk(await req(owner, 'GET', '/creation-templates'), 'creation templates');
  const list = Array.isArray(templates) ? templates : (templates.templates || templates.items || []);
  const tpl = list.find((t) => t.platform === 'wechat_mp' && t.content_format === 'qa_article') || list.find((t) => t.platform === 'wechat_mp') || list[0];
  if (!tpl) throw new Error('no creation template');
  const tplWork = await createWork(owner, wechat.id, `W13 P1 模板作品 ${runId}`, '用模板生成一篇问答体文章，主题是内容团队如何谨慎使用 AI 写作工具。', undefined, tpl.id);
  const outlineRes = await req(owner, 'POST', `/works/${tplWork.id}/outline/generate`, undefined);
  const oj = outlineRes.json || {};
  out.items['B-07'] = {
    template: { id: tpl.id, name: tpl.name, platform: tpl.platform, content_format: tpl.content_format, builtin: tpl.builtin, prompt_addon_chars: (tpl.prompt_addon || '').length },
    work_id: tplWork.id, work_template_id: tplWork.template_id || null,
    outline_status: outlineRes.status, elapsed_ms: outlineRes.elapsed_ms,
    outline_items: (oj.items || []).length,
    outline_sample: (oj.items || []).slice(0, 2).map((i) => ({ heading: i.heading, key_point: i.key_point })),
    error: outlineRes.status >= 300 ? outlineRes.text.slice(0, 400) : undefined,
  };
} catch (e) {
  out.items['B-07'] = { status: 'error', error: String(e) };
}

// ---------- B-06 对话共享/导出：真实模型消息 + 多成员只读导出与撤销 ----------
try {
  // 对话消息要求 agent_chat 模型已通过 capability 自检；只对指向本机网关 3425 的 provider 自检，不触碰其它 provider。
  const providers = assertOk(await req(owner, 'GET', '/model-providers'), 'model providers');
  const plist = Array.isArray(providers) ? providers : (providers.providers || providers.items || []);
  const gwProvider = plist.find((p) => String(p.base_url || '').includes('127.0.0.1:3425'));
  if (!gwProvider) throw new Error('本机网关 provider 未找到');
  const agentModel = process.env.OPS_W13_AGENT_MODEL || 'workbuddy-ai/deepseek-v4.1-flash';
  const stRes = await req(owner, 'POST', `/model-providers/${gwProvider.id}/selftest`, { model: agentModel });
  const selftest = {
    provider_id: gwProvider.id, provider_name: gwProvider.name, model: agentModel,
    status: stRes.status, elapsed_ms: stRes.elapsed_ms,
    tools_probe: ((stRes.json || {}).results || []).find((p) => p.key === 'tools') || null,
    raw_sample: stRes.text.slice(0, 900),
  };
  if (stRes.status < 200 || stRes.status >= 300) throw new Error(`provider selftest HTTP ${stRes.status}: ${stRes.text.slice(0, 300)}`);
  if (!selftest.tools_probe?.ok) throw new Error(`agent 模型工具自检未通过: ${stRes.text.slice(0, 400)}`);
  const convRes = await req(owner, 'POST', '/agent/conversations', { title: `W13 P1 共享旅程 ${runId}`, account_id: wechat.id });
  const conv = assertOk(convRes, 'create conversation');
  // SSE 消息：手动读取流，记录首包与总耗时。
  const started = Date.now();
  const sendRes = await fetch(`${BASE}/agent/conversations/${conv.id}/messages`, {
    method: 'POST',
    headers: { Cookie: owner.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': owner.csrf },
    body: JSON.stringify({ text: '请只回答一句中文：你好，这是 W13 B-06 真实模型消息。不要调用工具。' }),
  });
  const reader = sendRes.body.getReader();
  let firstChunkMs = null; let bytes = 0; let sseText = '';
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (firstChunkMs == null) firstChunkMs = Date.now() - started;
    bytes += value.byteLength;
    sseText += decoder.decode(value, { stream: true });
  }
  const sendTotalMs = Date.now() - started;
  let active = true;
  for (let i = 0; i < 30; i++) {
    const detail = assertOk(await req(owner, 'GET', `/agent/conversations/${conv.id}`), 'get conversation');
    if (!detail.active_run) { active = false; break; }
    await sleep(1000);
  }
  const invite = assertOk(await req(owner, 'POST', '/workspaces/current/invites', { role: 'editor', max_uses: 1, days: 1 }), 'create invite');
  const editorUsername = `w13-editor-${runId}`;
  const editorPassword = 'W13EditorPass-2026!';
  const reg = await fetch(`${BASE}/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: editorUsername, password: editorPassword, invite_code: invite.code }) });
  if (reg.status !== 200 && reg.status !== 201) throw new Error(`editor register ${reg.status} ${await reg.text()}`);
  const editor = await makeSession(editorUsername, editorPassword);
  const joinRes = await req(editor, 'POST', '/workspaces/join', { code: invite.code, switch: true });
  if (joinRes.status < 200 || joinRes.status >= 300) throw new Error(`editor join HTTP ${joinRes.status}: ${joinRes.text.slice(0, 300)}`);
  await refreshMe(editor);
  const editorWorkspaceId = editor.me?.workspace?.id || null;
  const sharedBefore = assertOk(await req(editor, 'GET', '/agent/shared-conversations'), 'shared before');
  const deniedBefore = await req(editor, 'GET', `/agent/conversations/${conv.id}/export?format=markdown`);
  const share = await req(owner, 'POST', `/agent/conversations/${conv.id}/shares`, { shared_with_user_id: editor.me.user_id, permission: 'readonly' });
  const shareJson = assertOk(share, 'create share');
  const sharedList = assertOk(await req(editor, 'GET', '/agent/shared-conversations'), 'shared list');
  const md = await req(editor, 'GET', `/agent/conversations/${conv.id}/export?format=markdown`);
  const js = await req(editor, 'GET', `/agent/conversations/${conv.id}/export?format=json`);
  const revoke = await req(owner, 'DELETE', `/agent/conversation-shares/${shareJson.id}`, {});
  const deniedAfter = await req(editor, 'GET', `/agent/conversations/${conv.id}/export?format=markdown`);
  out.items['B-06'] = {
    conversation_id: conv.id,
    provider_selftest: selftest,
    editor_workspace_id: editorWorkspaceId,
    editor_joined_owner_workspace: editorWorkspaceId === out.workspace_id,
    send_http_status: sendRes.status,
    send_ttft_ms: firstChunkMs,
    send_total_ms: sendTotalMs,
    sse_bytes: bytes,
    sse_sample: sseText.slice(0, 500),
    run_finished: !active,
    editor_username: editorUsername,
    shared_before: Array.isArray(sharedBefore) ? sharedBefore.length : null,
    denied_before_status: deniedBefore.status,
    share_status: share.status, share_id: shareJson.id,
    shared_permission: (sharedList || []).find((x) => x.conversation_id === conv.id)?.permission || null,
    export_markdown_status: md.status, export_markdown_has_reply: md.text.includes('你好'),
    export_markdown_sample: md.text.slice(0, 500),
    export_json_status: js.status, export_json_messages: (js.json?.messages || []).length,
    export_json_sample: js.text.slice(0, 500),
    revoke_status: revoke.status,
    denied_after_status: deniedAfter.status,
    error: [sendRes.status, share.status, md.status, js.status, revoke.status].some((s) => s >= 300) ? 'non-2xx in flow' : undefined,
  };
} catch (e) {
  out.items['B-06'] = { status: 'error', error: String(e) };
}

writeFileSync(join(OUT, 'p1-sampling.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));

