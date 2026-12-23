// 复查：为 image_gen 任务类型显式绑定网关图片模型，核对 DB 是否落库。只读+路由配置。
const BASE = process.env.OPS_BASE || 'http://127.0.0.1:18067/api/v1';
const adminPass = process.env.OPS_ADMIN_PASS;
if (!adminPass) throw new Error('缺少 OPS_ADMIN_PASS');

const l = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'skyeder', password: adminPass }),
});
const cookie = (/(ops_session=[^;]+)/.exec(l.headers.get('set-cookie') || ''))[1];
const me = await (await fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } })).json();
const providers = await (await fetch(`${BASE}/model-providers`, { headers: { Cookie: cookie } })).json();
const p = providers.find((x) => x.name === 'W16 本机网关');
if (!p) throw new Error('网关供应商不存在');

const before = await (await fetch(`${BASE}/model-routes`, { headers: { Cookie: cookie } })).json();
const routes = before.map((r) => ({
  task_type: r.task_type, provider_id: r.provider_id, model: r.model,
  fallback_provider_id: r.fallback_provider_id, fallback_model: r.fallback_model,
}));
let img = routes.find((r) => r.task_type === 'image_gen');
if (!img) {
  img = { task_type: 'image_gen', provider_id: null, model: '', fallback_provider_id: null, fallback_model: '' };
  routes.push(img);
}
img.provider_id = p.id;
img.model = 'gpt/gpt-image-2.6';
const body = JSON.stringify(routes);
console.error('request_body=' + body);
const up = await fetch(`${BASE}/model-routes`, {
  method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
  body,
});
const after = await up.json();
const imgRow = after.find((r) => r.task_type === 'image_gen');
console.log(JSON.stringify({ put_status: up.status, image_gen_persisted: !!imgRow, image_gen: imgRow || null }, null, 2));
