// W12 本机网关配置入口：创建/复用隔离环境供应商，实测 3 个模型自检，并写入含 image_gen 的路由。
// 密钥与隔离账号密码只从环境变量读取，不落盘。
const BASE = (process.env.OPS_W12_API || 'http://localhost:18066/api/v1');
const username = process.env.OPS_W12_USER || 'skyeder';
const password = process.env.OPS_W12_PASSWORD;
const gatewayKey = process.env.OPS_W12_GATEWAY_KEY;
if (!password || !gatewayKey) throw new Error('missing OPS_W12_PASSWORD / OPS_W12_GATEWAY_KEY');

const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
});
if (login.status !== 200) throw new Error(`login ${login.status}`);
const setCookies = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie() : [login.headers.get('set-cookie') || ''];
const cookie = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
if (!cookie) throw new Error('no session cookie');
const me = await (await fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } })).json();
const csrf = me.csrf_token;
const headers = { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };

const NAME = 'W12 本机网关（文本+工具+生图）';
const providerList = async () => (await (await fetch(`${BASE}/model-providers`, { headers: { Cookie: cookie } })).json());
let provider = (await providerList()).find((p) => p.name === NAME);
if (!provider) {
  const created = await fetch(`${BASE}/model-providers`, {
    method: 'POST', headers,
    body: JSON.stringify({
      name: NAME,
      base_url: 'http://127.0.0.1:3425/v1',
      api_key: gatewayKey,
      models: ['gpt/auto', 'workbuddy-ai/deepseek-v4.1-flash', 'gpt/gpt-image-2.6'],
    }),
  });
  const txt = await created.text();
  if (created.status !== 200 && created.status !== 201) throw new Error(`create provider ${created.status} ${txt}`);
  provider = txt ? JSON.parse(txt) : null;
  if (!provider?.id) provider = (await providerList()).find((p) => p.name === NAME);
}
if (!provider?.id) throw new Error('provider id missing');

const selftests = [];
for (const model of ['gpt/auto', 'workbuddy-ai/deepseek-v4.1-flash', 'gpt/gpt-image-2.6']) {
  const started = Date.now();
  const r = await fetch(`${BASE}/model-providers/${provider.id}/selftest`, {
    method: 'POST', headers, body: JSON.stringify({ model }),
  });
  const text = await r.text();
  let payload = null; try { payload = JSON.parse(text); } catch {}
  selftests.push({ model, status: r.status, elapsed_ms: Date.now() - started, payload });
  console.error(`[selftest] ${model} HTTP ${r.status} ${Date.now() - started}ms`);
}

const routes = [
  { task_type: 'default', provider_id: provider.id, model: 'gpt/auto' },
  { task_type: 'agent_chat', provider_id: provider.id, model: 'workbuddy-ai/deepseek-v4.1-flash' },
  { task_type: 'metric_screenshot', provider_id: provider.id, model: 'gpt/auto' },
  { task_type: 'title', provider_id: provider.id, model: 'gpt/auto' },
  { task_type: 'outline', provider_id: provider.id, model: 'gpt/auto' },
  { task_type: 'section_draft', provider_id: provider.id, model: 'gpt/auto' },
  { task_type: 'organize_notes', provider_id: provider.id, model: 'gpt/auto' },
  { task_type: 'image_gen', provider_id: provider.id, model: 'gpt/gpt-image-2.6' },
];
const routeRes = await fetch(`${BASE}/model-routes`, { method: 'PUT', headers, body: JSON.stringify(routes) });
const routeText = await routeRes.text();
if (routeRes.status !== 200) throw new Error(`routes ${routeRes.status} ${routeText}`);
const allProviders = await providerList();
const p = allProviders.find((x) => x.id === provider.id);
const routeList = await (await fetch(`${BASE}/model-routes`, { headers: { Cookie: cookie } })).json();
const out = {
  configured_at: new Date().toISOString(),
  gateway_note: '本机网关 127.0.0.1:3425，OpenAI 兼容；非外部官方 API',
  provider: { id: p.id, name: p.name, base_url: p.base_url, models: p.models, capabilities: p.capabilities },
  selftests,
  routes,
  route_list_after: routeList,
};
console.log(JSON.stringify(out, null, 2));