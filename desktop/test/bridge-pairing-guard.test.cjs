// D-243（O12 / EXT-01 保守边界）本地守卫回归：
//  1. 配对短码一次性消费：确认成功后标记已用，重复确认被拒绝；
//  2. 5 分钟 TTL：过期配对拒绝确认并清空；
//  3. 绑定来源白名单 / 控制端口来源守卫；
//  4. 日志/错误诊断脱敏：会话密钥、HKDF 盐、令牌、nonce、长 base64、短码明文不落日志事件。
//
// 不加载真 Chrome、不接真站、不做外部写入；走本机回环 socket + 纯函数守卫。
'use strict';

const net = require('node:net');
const test = require('node:test');
const assert = require('node:assert/strict');
const bridge = require('../.build/browser-bridge.js');

async function startBridge(t, opts = {}) {
  const ledger = new bridge.CommandLedger(null);
  const lines = [];
  const b = new bridge.BrowserBridge(ledger, {
    port: 0,
    controlPort: null,
    actionTimeoutMs: 500,
    log: (line) => lines.push(line),
    ...opts,
  });
  await b.start();
  const address = b.server.address();
  t.after(() => b.stop());

  const socket = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => socket.once('connect', resolve).once('error', reject));
  const outbound = [];
  let waiter = null;
  socket.on('data', (chunk) => {
    let s = (socket.__buf || '') + chunk.toString('utf8');
    let idx;
    while ((idx = s.indexOf('\n')) >= 0) {
      const line = s.slice(0, idx);
      s = s.slice(idx + 1);
      const msg = JSON.parse(line);
      outbound.push(msg);
      if (waiter) { const w = waiter; waiter = null; w(msg); }
    }
    socket.__buf = s;
  });
  const next = () => new Promise((resolve) => { waiter = resolve; });
  const send = (obj) => socket.write(`${JSON.stringify(obj)}\n`);
  return { b, ledger, socket, send, next, outbound, lines };
}

async function hello(ctx) {
  ctx.send({
    v: 1,
    type: 'hello',
    payload: { host_instance_id: 'host-a', pid: 1, crypto_versions: [2] },
  });
  await ctx.next(); // 对端 hello -> 桥回 pairing_start
}

function eventText(ctx) {
  const fromEvents = ctx.b.events.map((e) => `${e.kind}:${e.message}`);
  return [...fromEvents, ...ctx.lines].join('\n');
}

test('D-243 配对：确认成功后短码被一次性消费，重复确认被拒绝', async (t) => {
  const ctx = await startBridge(t);
  await hello(ctx);
  assert.equal(ctx.b.state, 'pairing');
  assert.ok(ctx.b.pairing, 'hello 后应有待确认配对记录');
  assert.equal(ctx.b.pairing.consumedAt, null, '首次确认前未被消费');

  const first = ctx.b.confirmPairing();
  assert.equal(first.ok, true, '首次确认成功');
  assert.notEqual(ctx.b.pairing, null);
  assert.notEqual(ctx.b.pairing.consumedAt, null, '确认成功后应标记 consumedAt');
  assert.equal(ctx.b.state, 'paired');

  const second = ctx.b.confirmPairing();
  assert.equal(second.ok, false, '同一配对记录不可再次确认');
  assert.notEqual(second.reason, 'pairing expired', '重复确认不是过期分支');
});

test('D-243 配对：超过 5 分钟 TTL 拒绝确认并清空待确认记录', async (t) => {
  const ctx = await startBridge(t);
  await hello(ctx);
  assert.ok(ctx.b.pairing);
  ctx.b.pairing.expires_at = Date.now() - 1;

  const result = ctx.b.confirmPairing();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'pairing expired');
  assert.equal(ctx.b.pairing, null, '过期后清空待确认配对记录');
  assert.equal(ctx.b.state, 'unpaired');
});

test('D-243 配对：撤销后待确认记录清空，不可再确认', async (t) => {
  const ctx = await startBridge(t);
  await hello(ctx);
  ctx.b.revoke('test');
  assert.equal(ctx.b.pairing, null);
  const result = ctx.b.confirmPairing();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'not pairing');
});

test('D-243 脱敏：配对短码、会话密钥/盐/令牌/nonce 不进入日志事件', async (t) => {
  const ctx = await startBridge(t);
  await hello(ctx);
  const code = ctx.b.pairing ? ctx.b.pairing.code : '';

  // 注入一条携带敏感字段的 error 信封，模拟对端错误回传（未配对免签）。
  ctx.send({
    v: 1,
    type: 'error',
    payload: {
      reason: 'mock error',
      session_key: 'c2Vzc2lvbi1rZXktc2VjcmV0LWJhc2U2NA==',
      hkdf_salt: 'aGFuZGZfc2FsdC1zZWNyZXQtYmFzZTY0',
      nonce: 'nonce-secret-123456',
      token: 'tok-secret-abcdef',
      note: 'plain note must survive',
      blob: 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=',
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  ctx.b.confirmPairing();

  const joined = eventText(ctx);
  assert.ok(code, '测试前提：存在待确认短码');
  assert.ok(!joined.includes(code), '短码明文不得出现在任何日志/事件消息中');
  assert.ok(!joined.includes('c2Vzc2lvbi1rZXktc2VjcmV0LWJhc2U2NA=='), 'session_key 值不得落日志');
  assert.ok(!joined.includes('aGFuZGZfc2FsdC1zZWNyZXQtYmFzZTY0'), 'hkdf_salt 值不得落日志');
  assert.ok(!joined.includes('nonce-secret-123456'), 'nonce 值不得落日志');
  assert.ok(!joined.includes('tok-secret-abcdef'), 'token 值不得落日志');
  assert.ok(!joined.includes('AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA='), '长 base64 串不得落日志');
  assert.ok(joined.includes('plain note must survive'), '普通文案不应被误脱敏');
  assert.ok(joined.includes('[redacted]'), '敏感字段应被替换为 [redacted]');
});

test('D-243 脱敏：redactBridgeLogValue 递归剔除敏感字段与长 base64/hex 串', () => {
  const redact = bridge.redactBridgeLogValue;
  const out = redact({
    session_key: 'keep-me-out',
    nested: { hkdf_salt: 'salt-out', ok: 'visible' },
    arr: [{ token: 't' }, 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA='],
    plain: 'https://example.com/path',
  });
  assert.equal(out.session_key, '[redacted]');
  assert.equal(out.nested.hkdf_salt, '[redacted]');
  assert.equal(out.nested.ok, 'visible');
  assert.equal(out.arr[0].token, '[redacted]');
  assert.equal(out.arr[1], '[redacted]');
  assert.equal(out.plain, 'https://example.com/path');
});

test('D-243 来源：normalizeBindingOrigin 只保留 http(s) origin', () => {
  const norm = bridge.normalizeBindingOrigin;
  assert.equal(norm('https://Example.com/a?b=1'), 'https://example.com');
  assert.equal(norm('example.com/path'), 'https://example.com');
  assert.equal(norm('ftp://example.com'), '');
  assert.equal(norm('chrome-extension://abcdefghijklmnop/'), '');
  assert.equal(norm(''), '');
});

test('D-243 来源：合法 chrome-extension 来源识别，非法形态拒绝', () => {
  const valid = 'pljfmphjdcjebpopmehdomkchfemdkgb';
  assert.equal(bridge.isChromeExtensionOrigin(`chrome-extension://${valid}/`), true);
  assert.equal(bridge.isChromeExtensionOrigin(`chrome-extension://${valid}`), true);
  assert.equal(bridge.isChromeExtensionOrigin('https://example.com'), false);
  assert.equal(bridge.isChromeExtensionOrigin('chrome-extension://1234567890abcdef/'), false);
  assert.equal(bridge.isChromeExtensionOrigin(''), false);
});

test('D-243 来源：绑定白名单只放行已授权 origin，未授权拒绝', () => {
  const allowlist = ['https://wechat.example.com', 'https://xhs.example.com'];
  assert.equal(bridge.isAllowedBindingOrigin('https://wechat.example.com', allowlist), true);
  assert.equal(bridge.isAllowedBindingOrigin('https://evil.example.com', allowlist), false);
  assert.equal(bridge.isAllowedBindingOrigin('', allowlist), false);
  assert.equal(bridge.isAllowedBindingOrigin('https://wechat.example.com', []), false);
});

test('D-243 来源：控制端口只放行回环来源，外部 web 来源拒绝', () => {
  const allow = bridge.isControlOriginAllowed;
  assert.equal(allow('https://evil.example.com'), false);
  assert.equal(allow('http://127.0.0.1:8766'), true);
  assert.equal(allow('http://localhost:8766'), true);
  assert.equal(allow(''), true); // 本机 curl / IPC 转发不带 Origin
  assert.equal(allow('null'), true);
});

test('D-243 导航：未授权 origin 仍被白名单守卫拒绝（不破坏既有协议）', async (t) => {
  const ctx = await startBridge(t, { allowedOrigins: ['https://wechat.example.com'] });
  await hello(ctx);
  ctx.b.confirmPairing();

  const denied = ctx.b.dispatch('navigate', { url: 'https://evil.example.com' }, 'req-1');
  assert.equal(denied.accepted, false);
  assert.equal(denied.error_code, 'browser_origin_not_allowed');

  const allowed = ctx.b.dispatch('navigate', { url: 'https://wechat.example.com' }, 'req-2');
  // 允许进入派发队列（无对端 socket），不应被白名单守卫拦截。
  assert.notEqual(allowed.error_code, 'browser_origin_not_allowed');
});
