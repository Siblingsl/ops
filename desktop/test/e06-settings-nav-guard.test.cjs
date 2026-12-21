const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

// E-06 / UE-06-2（docs/46 E-06）：原生设置窗导航守卫。
// 背景：连接状态 / 缓存清理 / 诊断入口逐步迁入 React（Preferences 的 ClientStatusCard）；
// 原生 settings 只保留 S05 必须的原生能力（平台专用登录窗口、账号与设备、本机模型、
// 自检、任务映射、设备列表、残留目录与平台浏览器）。本守卫固定两件事：
//  1) 上述原生能力的控件不得被误删；
//  2) React 已覆盖的个人写作偏好不得在原生窗口重复实现；同时守住红线——不出现批量清理入口。
// 说明：d126 / d131 现有 E2E 仍断言原生 connection / ai / account-device / diagnostics
// 面板及其字段，面板整体摘除需待 E2E 同步批改写用例后进行，本测试不放宽既有断言。

const settingsDir = path.join(__dirname, '..', 'public', 'settings');
const settingsHtml = fs.readFileSync(path.join(settingsDir, 'index.html'), 'utf8');
const settingsScript = fs.readFileSync(path.join(settingsDir, 'settings.js'), 'utf8');

// S05 必须保留的原生能力控件（id 列表）。任一缺失即视为误删原生入口。
const RETAINED_NATIVE_CONTROLS = [
  // 平台专用登录窗口（D-131/S05；d131 驱动的对话框与步骤控件逐项锁定）
  'platform-login-dialog', 'platform-login-start', 'platform-login-status',
  'login-flow-primary', 'login-flow-secondary', 'login-flow-cancel', 'login-flow-heading',
  'login-flow-browser', 'login-flow-identity', 'login-flow-result', 'login-flow-message',
  'login-flow-account-name', 'login-flow-display-name', 'login-flow-external-key',
  'login-flow-target', 'login-flow-deadline',
  // 账号与设备 / 重新认证
  'account', 'reauth-state', 'storage-state', 'device-state', 'channel-state',
  'clear-account-data', 'password', 'reauth', 'device-list', 'device-status',
  // 本机残留配置目录（逐平台清理，禁止批量）
  'platform-orphan-count', 'platform-orphan-check', 'platform-orphan-clear', 'platform-orphan-clear-wx', 'platform-orphan-status',
  // 平台采集浏览器
  'detect-platform-browser', 'platform-browser-state',
  // 本机模型 / 能力自检 / 任务映射
  'model-form', 'model-select', 'test-model', 'route-list',
  // 连接与诊断（d126 仍断言）
  'origin', 'connection-state', 'version', 'export-diagnostics', 'about-client-version',
];

test('E-06 原生设置：S05 必须的原生能力控件全部保留', () => {
  for (const id of RETAINED_NATIVE_CONTROLS) {
    assert.match(settingsHtml, new RegExp(`\\bid="${id}"`), `原生能力控件丢失：${id}`);
  }
});

test('E-06 红线：原生设置不提供跨平台 / 批量清理入口', () => {
  // 残留目录只能逐平台清理；不得出现"全部清掉"的命令或按钮。
  assert.ok(!/clear-orphans-all|clear-all-profiles|clear-all-data/.test(settingsScript),
    '不得提供跨平台批量清理命令');
  assert.ok(!/data-clear-all|id="clear-all"|id="clear-all-data"/.test(settingsHtml),
    '不得提供跨平台批量清理按钮');
});

test('E-06 嵌入式面板白名单不变：connection / ai / account-device / diagnostics 各自只启用对应内容', () => {
  assert.match(settingsScript, /embeddedPanel === 'ai' \? \['models', 'selftest', 'routes'\]/);
  assert.match(settingsScript, /embeddedPanel === 'account-device' \? \['account'\]/);
  assert.match(settingsScript, /embeddedPanel === 'diagnostics' \? \['diagnostics'\]/);
  assert.match(settingsScript, /embeddedPanel === 'connection' \? \['connection'\]/);
});

test('E-06 React 已覆盖的个人写作偏好不在原生窗口重复实现', () => {
  // 以下偏好只属于 React Preferences（个人偏好档位）；原生设置窗不得复制这些表单行。
  const reactOnlyPrefs = ['default_variants', 'ghost_text', 'live_lint', 'ghost_key', 'use_history', 'focus_default'];
  for (const pref of reactOnlyPrefs) {
    assert.doesNotMatch(settingsHtml, new RegExp(pref), `原生窗口重复了 React 偏好：${pref}`);
  }
});

test('E-06 原生六标签页与面板一一对应，平台登录/设备入口不被导航收拢', () => {
  const tabs = [...settingsHtml.matchAll(/data-settings-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['connection', 'models', 'selftest', 'routes', 'account', 'diagnostics']);
  for (const tab of tabs) {
    assert.match(settingsHtml, new RegExp(`aria-controls="panel-${tab}"`), `缺少标签面板关联：${tab}`);
    assert.match(settingsHtml, new RegExp(`data-settings-panel="${tab}"`), `缺少标签面板：${tab}`);
  }
  // 账号与设备面板必须仍承载设备列表、重新认证、残留目录与平台浏览器；
  // 平台登录 <dialog> 是 main 的同级浮层（不在面板 section 内），整体存在性由上方保留清单断言。
  const accountStart = settingsHtml.indexOf('data-settings-panel="account"');
  const diagnosticsStart = settingsHtml.indexOf('data-settings-panel="diagnostics"');
  assert.ok(accountStart > 0 && diagnosticsStart > accountStart, '缺少账号与设备面板');
  const accountPanel = settingsHtml.slice(accountStart, diagnosticsStart);
  for (const id of ['device-list', 'reauth', 'platform-orphan-check', 'detect-platform-browser']) {
    assert.match(accountPanel, new RegExp(`id="${id}"`), `账号与设备面板缺少：${id}`);
  }
});

const srcDir = path.join(__dirname, '..', 'src');
const mainSource = fs.readFileSync(path.join(srcDir, 'main.ts'), 'utf8');
const preloadSource = fs.readFileSync(path.join(srcDir, 'business-ui-preload.ts'), 'utf8');
const clientStatusSource = fs.readFileSync(path.join(srcDir, 'ipc', 'client-status.ts'), 'utf8');

test('E-06 三通道：主进程注册、preload 白名单暴露固定意图，清理不接受任意路径', () => {
  const channels = [
    'desktop-ui:server-latency',
    'desktop-ui:local-cache-stats',
    'desktop-ui:local-cache-clear',
  ];
  for (const channel of channels) {
    assert.match(clientStatusSource, new RegExp(channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `client-status.ts 缺少通道 ${channel}`);
    assert.match(preloadSource, new RegExp(channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `preload 缺少通道 ${channel}`);
  }
  // main.ts 注册三通道 handler；preload 只暴露三个固定方法。
  assert.match(mainSource, /registerClientStatusIpcHandlers\(/);
  for (const method of ['getServerLatency', 'getLocalCacheStats', 'clearLocalCache']) {
    assert.match(preloadSource, new RegExp(`async ${method}\\(`), `preload 缺少固定意图 ${method}`);
  }
  // 清理通道只吃固定目录：handler 签名不接收路径入参，不按渲染器入参拼接目录。
  assert.match(clientStatusSource, /DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL, async \(event\)/);
  assert.doesNotMatch(clientStatusSource, /clientCacheDir\([^)]*\)\s*\+/);
});
