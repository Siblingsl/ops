'use strict';
// RC-25 缺陷 B 回归：socket 关闭握手空窗期，ai-worker 迟到消息不得触发
// 主进程未捕获异常「桌面通道未连接」，且 pending 必须同步清理。

const assert = require('node:assert/strict');
const test = require('node:test');
const EventEmitter = require('node:events');
const Module = require('node:module');

class FakeWebSocket extends EventEmitter {
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static last = null;

  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    this.readyState = FakeWebSocket.OPEN;
    this.bufferedAmount = 0;
    this.sent = [];
    this.closeCalls = [];
    FakeWebSocket.last = this;
  }

  send(data) {
    this.sent.push(data);
  }

  close(code, reason) {
    this.closeCalls.push([code, reason]);
    if (this.readyState === FakeWebSocket.OPEN) this.readyState = FakeWebSocket.CLOSING;
  }
}

function loadChannelModule() {
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { safeStorage: {}, utilityProcess: {} };
    if (request === 'ws') return FakeWebSocket;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require('../.build/client/channel.js');
  } finally {
    Module._load = originalLoad;
  }
}

const { ChannelMixin } = loadChannelModule();

class TestClient extends ChannelMixin {
  businessSession = { resolveProxy: async () => 'DIRECT' };
  apiOrigin = 'http://127.0.0.1:8123';
  appliedRouteRevision = 1;
  decrypt() { return ''; }
  async request() { return {}; }
  async getAuthInfo() { throw new Error('unused'); }
  async getWorkspace() { throw new Error('unused'); }
  async ensureDevice() { throw new Error('unused'); }
  async signedRequest() { throw new Error('unused'); }
  async saveConfig() {}
}

const REQUEST_ID = '00000003-1111-4111-8111-111111111111';

test('RC-25 B: socket 非 OPEN 时五类迟到 worker 消息均安全丢弃并清理 pending', () => {
  for (const readyState of [FakeWebSocket.CLOSING, FakeWebSocket.CLOSED, null]) {
    const client = new TestClient();
    const posted = [];
    client.worker = { postMessage: (message) => posted.push(message), kill() {} };
    client.socket = readyState === null
      ? null
      : { readyState, send() { throw new Error('closed socket must not send'); }, close() {} };

    for (const type of ['request-consumed', 'response-headers', 'response-data', 'response-end', 'request-error']) {
      posted.length = 0;
      client.pending.set(REQUEST_ID, { id: REQUEST_ID });
      assert.doesNotThrow(() => client.handleWorkerMessage({
        type, requestId: REQUEST_ID, status: 200, data: Buffer.from('late'), code: 'offline',
      }), `readyState=${readyState} type=${type} 不得抛出未捕获异常`);
      assert.equal(client.pending.has(REQUEST_ID), false, `${type} 的 pending 应被清理`);
      assert.ok(posted.some((m) => m.type === 'request-cancel' && m.requestId === REQUEST_ID),
        `${type} 应向 worker 发送 request-cancel`);
    }
  }
});

test('RC-25 B: 乱序 request.end 触发协议错后 pending 同步清空，迟到消息不崩溃', async () => {
  const client = new TestClient();
  const posted = [];
  client.worker = { postMessage: (message) => posted.push(message), kill() {} };
  client.pending.set(REQUEST_ID, {
    id: REQUEST_ID, requestEnded: false, nextRequestSequence: 0, receivedBytes: 0, bodyLength: 0,
  });

  const channelPromise = client.openChannel('ticket', 1, 1, []).catch((error) => error);
  await new Promise((resolve) => setImmediate(resolve));
  const socket = FakeWebSocket.last;
  assert.ok(socket, 'openChannel 应创建测试 WebSocket');

  assert.doesNotThrow(() => socket.emit('message', Buffer.from(JSON.stringify({
    type: 'request.end', request_id: REQUEST_ID, sequence: 1,
  })), false));
  assert.equal(client.pending.size, 0, '协议错后 pending 必须同步清空');
  assert.equal(client.channelState, 'error');

  const error = await channelPromise;
  assert.ok(error instanceof Error, 'openChannel 应拒绝而不是悬挂');

  assert.doesNotThrow(() => client.handleWorkerMessage({
    type: 'request-consumed', requestId: REQUEST_ID,
  }), '迟到 worker 消息不得再触发桌面通道未连接异常');
  assert.ok(!posted.some((m) => m.type === 'credit'), '关闭后不得再向 socket 发 credit');
});
