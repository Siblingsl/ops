const assert = require('node:assert/strict');
const test = require('node:test');

const {
  CONVERSATION_EXPORT_PDF_CHANNEL,
  registerConversationShareIpcHandlers,
} = require('../.build/ipc/conversation-share.js');

// B-06 / D-238：对话导出 PDF IPC 守卫。
// 1) 只有业务窗口主框架能调；2) 空 HTML / 超 256 KiB 在本机拦截，不进入 BrowserWindow/printToPDF；
// 真正的 PDF 生成与保存对话框需 Electron 运行时，不在本单测内展开。

const APP_URL = 'https://ops.example/app';

function hostAndEvent({ destroyed = false, frameUrl = APP_URL, pageUrl = APP_URL, sameFrame = true, senderOverride } = {}) {
  const mainFrame = { url: frameUrl };
  const sender = { getURL: () => pageUrl, mainFrame };
  const host = { webContents: sender, isDestroyed: () => destroyed };
  return { host, event: { sender: senderOverride ?? sender, senderFrame: sameFrame ? sender.mainFrame : { url: frameUrl } } };
}

function registerHarness(deps) {
  const handlers = new Map();
  registerConversationShareIpcHandlers({ ipcHandle: (ch, h) => handlers.set(ch, h), ...deps });
  return handlers;
}

test('B-06: 非业务窗口一律拒调（宿主缺失/已销毁/不同 webContents/非主框架/非业务 URL）', async () => {
  const missing = registerHarness({ businessWindow: () => null, isBusinessUrl: () => true });
  const missingResult = await missing.get(CONVERSATION_EXPORT_PDF_CHANNEL)(hostAndEvent().event, { title: 'x', html: '<p>y</p>' });
  assert.deepEqual(missingResult, { ok: false, code: 'not_business_window', message: '不允许此窗口发起对话导出。' });

  const cases = [
    { label: '宿主已销毁', make: () => hostAndEvent({ destroyed: true }) },
    { label: '不同 webContents', make: () => hostAndEvent({ senderOverride: { getURL: () => APP_URL, mainFrame: { url: APP_URL } } }) },
    { label: 'senderFrame 非主框架', make: () => hostAndEvent({ sameFrame: false }) },
    { label: 'senderFrame URL 非业务站', make: () => hostAndEvent({ frameUrl: 'https://evil.example/x' }) },
    { label: '页面 URL 非业务站', make: () => hostAndEvent({ pageUrl: 'https://evil.example/x' }) },
  ];
  for (const item of cases) {
    const { host, event } = item.make();
    const handlers = registerHarness({ businessWindow: () => host, isBusinessUrl: (url) => url === APP_URL });
    const result = await handlers.get(CONVERSATION_EXPORT_PDF_CHANNEL)(event, { title: 'x', html: '<p>y</p>' });
    assert.equal(result.ok, false, item.label);
    assert.equal(result.code, 'not_business_window', item.label);
  }
});

test('B-06: 空 HTML / 超 256KiB 在本机拦截，不进入 PDF 生成', async () => {
  const { host, event } = hostAndEvent();
  const handlers = registerHarness({ businessWindow: () => host, isBusinessUrl: (url) => url === APP_URL });
  for (const html of ['', ' '.repeat(256 * 1024 + 1)]) {
    const result = await handlers.get(CONVERSATION_EXPORT_PDF_CHANNEL)(event, { title: 'x', html });
    assert.deepEqual(result, { ok: false, code: 'invalid_input', message: '导出内容无效或超出大小限制。' });
  }
});
