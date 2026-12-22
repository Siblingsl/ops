// W12 隔离库 OPS 真实生图闭环：产品 API 创建隔离账号/作品 -> POST generate-image -> 下载资产落盘并校验格式。
// 凭据只从环境变量读取；输出只含资产元数据/文件哈希，不含密钥。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BASE = (process.env.OPS_W12_API || 'http://localhost:18066/api/v1');
const username = process.env.OPS_W12_USER || 'skyeder';
const password = process.env.OPS_W12_PASSWORD;
const OUT = path.resolve(process.env.OPS_W12_IMAGE_OUT || 'docs/42-evidence/RC-21/2026-12-22/w12');
if (!password) throw new Error('missing OPS_W12_PASSWORD');

const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
});
if (login.status !== 200) throw new Error(`login ${login.status}`);
const setCookies = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie() : [login.headers.get('set-cookie') || ''];
const cookie = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
const me = await (await fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } })).json();
const csrf = me.csrf_token;
const authHeaders = { Cookie: cookie };
const headers = { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };

async function req(method, route, body) {
  const started = Date.now();
  const r = await fetch(BASE + route, { method, headers: body === undefined ? authHeaders : headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, json, text, ms: Date.now() - started };
}
function ok(r, label) { if (r.status !== 200) throw new Error(`${label} HTTP ${r.status}: ${r.text.slice(0, 300)}`); return r.json; }

const accounts = ok(await req('GET', '/accounts'), 'accounts');
let account = accounts.find((a) => a.name === 'W12 公众号');
if (!account) {
  account = ok(await req('POST', '/accounts', { name: 'W12 公众号', platform: 'wechat_mp', content_format: 'long_article' }), 'create account');
}
const work = ok(await req('POST', `/accounts/${account.id}/works`, { title: 'W12 真实生图闭环验证', content_format: 'long_article' }), 'create work');
const prompt = '一只戴耳机在窗边看书的橘猫，温暖插画风格，适合作为文章封面';
const gen = await req('POST', `/works/${work.id}/generate-image`, { prompt, size: '1024x1024' });
const summary = {
  model: '本机网关 127.0.0.1:3425 / gpt/gpt-image-2.6（非外部官方 API）',
  endpoint: `POST /api/v1/works/{id}/generate-image`,
  account_id: account.id,
  work_id: work.id,
  prompt,
  generate_http_status: gen.status,
  generate_elapsed_ms: gen.ms,
};
if (gen.status !== 200) {
  summary.error = gen.json || gen.text.slice(0, 500);
  fs.writeFileSync(path.join(OUT, 'ops-image-loop.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary, null, 2));
  process.exit(1);
}
const asset = gen.json;
summary.asset = { id: asset.id, mime: asset.mime, width: asset.width, height: asset.height, bytes: asset.bytes, ai_generated: asset.ai_generated, url: asset.url };
const fileRes = await fetch((process.env.OPS_W12_ORIGIN || 'http://localhost:18066') + asset.url, { headers: { Cookie: cookie } });
const buf = Buffer.from(await fileRes.arrayBuffer());
summary.asset_file = { http_status: fileRes.status, content_type: fileRes.headers.get('content-type'), saved_bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), magic_hex: buf.subarray(0, 8).toString('hex') };
const ext = buf[0] === 0x89 && buf[1] === 0x50 ? 'png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : 'bin';
const savedPath = path.join(OUT, `ops-generated-cover.${ext}`);
fs.writeFileSync(savedPath, buf);
summary.asset_file.saved_path = path.relative(path.resolve('.'), savedPath).replaceAll('\\', '/');
summary.ok = fileRes.status === 200 && buf.length > 0 && ['png', 'jpg'].includes(ext) && asset.mime?.startsWith('image/');
fs.writeFileSync(path.join(OUT, 'ops-image-loop.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
if (!summary.ok) process.exit(1);