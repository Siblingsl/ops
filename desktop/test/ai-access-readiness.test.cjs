// AI-43（C04，L2 锁链第 4 棒，W8）：本机设置页顶部「前置条件清单 + 模式条」守卫。
//
// 覆盖 docs/53 §4.30 任务卡、§2.2/§2.4/§2.5/§2.6 与 docs/52 §4.3 流程 B 顶部模式条、
// §4.10 第 4/5 条、§5.2 C04、§5.4 桌面行：
//   1. 五要素：服务端全局开关 / 工作区策略 / 重新认证（5 分钟）/ 本机通道 / 当前执行模式；
//   2. 草稿/线上/授权版本可读字段展示；动作复用既有 guideToReauth/connect-ai/apply-mode/页签切换；
//   3. 静态桥无 is_system_admin：不渲染系统管理按钮，全局开关未开只给准确只读提示；
//      getPolicy 403 desktop_ai_forbidden（admin_override）显示代访只读，不出现违规入口；
//   4. applyMode / reauth / reportLocalState / 422-409 / AI-40/41/42 既有逻辑与 DOM 不回退；
//   5. 只复用既有 settings:get-policy IPC，不新增后端/IPC，不直接 fetch。
//
// 风格与 ai-access-local-routes.test.cjs 一致：静态源码断言 + vm 加载真实 settings.js。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const settingsDir = path.join(__dirname, '..', 'public', 'settings');
const settingsHtml = fs.readFileSync(path.join(settingsDir, 'index.html'), 'utf8');
const settingsScript = fs.readFileSync(path.join(settingsDir, 'settings.js'), 'utf8');
const settingsCss = fs.readFileSync(path.join(settingsDir, 'settings.css'), 'utf8');
const ipcSettingsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'ipc', 'settings.ts'), 'utf8');

// ---------- 静态 DOM 结构 ----------

test('AI-43：顶部就绪条容器、五要素与全部动作控件存在', () => {
  assert.match(settingsHtml, /id="ai-readiness-bar"[^>]*data-testid="desktop-ai-readiness"/);
  for (const key of ['global', 'policy', 'reauth', 'channel', 'mode']) {
    assert.match(settingsHtml, new RegExp(`data-readiness="${key}"`), `缺少要素 ${key}`);
    assert.match(settingsHtml, new RegExp(`data-readiness-dot="${key}"`), `缺少状态点 ${key}`);
  }
  const ids = [
    'readiness-mode-pill',
    'readiness-global-value', 'readiness-global-hint',
    'readiness-policy-value', 'readiness-policy-hint', 'readiness-policy-action',
    'readiness-reauth-value', 'readiness-reauth-hint', 'readiness-reauth-action',
    'readiness-channel-value', 'readiness-channel-hint', 'readiness-channel-action',
    'readiness-mode-value', 'readiness-mode-hint', 'readiness-mode-action',
    'readiness-versions',
  ];
  for (const id of ids) {
    assert.match(settingsHtml, new RegExp(`id="${id}"`), `缺少控件 #${id}`);
  }
  for (const label of ['服务端全局开关', '工作区策略', '重新认证（5 分钟窗口）', '本机通道连接', '当前执行模式']) {
    assert.ok(settingsHtml.includes(label), `缺少文案：${label}`);
  }
  // 版本行：授权 / 线上路由 / 草稿。
  assert.match(settingsHtml, /授权版本/);
  assert.match(settingsHtml, /线上路由版本/);
  assert.match(settingsHtml, /草稿版本/);
  // 动作按钮默认隐藏，由状态渲染决定露出（避免无状态时误点）。
  for (const id of ['readiness-policy-action', 'readiness-reauth-action', 'readiness-channel-action', 'readiness-mode-action']) {
    assert.match(settingsHtml, new RegExp(`<button[^>]*id="${id}"[^>]*\\bhidden\\b`), `#${id} 初始必须 hidden`);
  }
  // 静态桥无身份字段：本窗不得出现系统管理按钮（系统管理入口仅 renderer 侧 is_system_admin 可见）。
  assert.doesNotMatch(settingsHtml, /id="readiness-global-admin"/);
  assert.doesNotMatch(settingsHtml, /系统管理[^<]*<\/button>/);
});

test('AI-43：就绪条位于 #settings-content 顶部且在连接面板之前', () => {
  const barIdx = settingsHtml.indexOf('id="ai-readiness-bar"');
  const contentIdx = settingsHtml.indexOf('id="settings-content"');
  const connectionIdx = settingsHtml.indexOf('id="panel-connection"');
  assert.ok(contentIdx >= 0 && barIdx > contentIdx && barIdx < connectionIdx, '就绪条必须是 settings-content 第一个子块');
});

// ---------- 静态 JS 契约 ----------

test('AI-43：五要素数据来自既有 getPolicy/getInfo/getRoutes，不新增 IPC', () => {
  assert.match(settingsScript, /async function loadReadiness\(\)/);
  assert.match(settingsScript, /function renderReadiness\(\)/);
  assert.match(settingsScript, /settingsApi\.getPolicy\(\)/, '必须复用既有 settings:get-policy 桥方法');
  // 主进程 IPC 处理器已存在（AI-43 不改 desktop/src，仅复用）。
  assert.match(ipcSettingsSource, /settings:get-policy/);
  assert.match(ipcSettingsSource, /getPolicy/);
  // 字段读取。
  for (const token of [
    'global_enabled',
    'policy.authorization_revision',
    'authorization_revision',
    'reauthRequired',
    'channelState',
    'localConfigAvailable',
    'has_draft',
    'draft_revision',
    'policy_revision',
    'routeRevision',
  ]) {
    assert.ok(settingsScript.includes(token), `settings.js 缺少字段引用：${token}`);
  }
  // admin_override 代访 403 准确识别，不造权限逻辑。
  assert.match(settingsScript, /desktop_ai_forbidden/);
  assert.match(settingsScript, /系统管理员代访问工作区/);
  // 静态桥身份缺口的准确提示（不渲染越权入口）。
  assert.match(settingsScript, /本本机设置窗不提供系统管理入口/);
});

test('AI-43：顶部动作全部复用既有处理函数/控件，不另造写入链路', () => {
  assert.match(
    settingsScript,
    /getElementById\('readiness-reauth-action'\)\.addEventListener\('click', \(\) => \{\s*guideToReauth\(\);\s*\}\);/,
  );
  assert.match(
    settingsScript,
    /getElementById\('readiness-channel-action'\)\.addEventListener\('click', \(\) => \{\s*document\.getElementById\('connect-ai'\)\.click\(\);\s*\}\);/,
  );
  assert.match(
    settingsScript,
    /getElementById\('readiness-mode-action'\)\.addEventListener\('click', \(\) => \{\s*document\.getElementById\('apply-mode'\)\.click\(\);\s*\}\);/,
  );
  assert.match(
    settingsScript,
    /getElementById\('readiness-policy-action'\)\.addEventListener\('click', \(\) => \{\s*activateSettingsTab\('routes'\);\s*\}\);/,
  );
});

test('AI-43：applyMode/reauth/reportLocalState/422-409 与 AI-40/41/42 既有逻辑不回退', () => {
  // F-54 未保存守卫。
  assert.match(settingsScript, /settingsApi\.reportLocalState\(\{\s*dirty,\s*busy: activeOperations > 0 \|\| externalBusy\s*\}\)/);
  // 模式应用原 IPC 与取消分支。
  assert.match(settingsScript, /settingsApi\.applyMode\(mode\)/);
  assert.match(settingsScript, /已取消。/);
  // 重新认证 5 分钟窗口与刷新链。
  assert.match(settingsScript, /重新认证已过期（有效期 5 分钟）/);
  assert.match(settingsScript, /getElementById\('reauth'\)\.addEventListener\('click',[\s\S]*?loadInfo\(\)[\s\S]*?loadDevices\(\)[\s\S]*?loadRoutes\(\)/);
  // 任务映射错误分类。
  assert.match(settingsScript, /desktop_route_stale/);
  assert.match(settingsScript, /status === 409/);
  assert.match(settingsScript, /status === 422/);
  // AI-41 草稿/版本/批量继承与 AI-42 自检队列关键锚点保留。
  assert.match(settingsScript, /本机映射草稿已保存/);
  assert.match(settingsScript, /runBatchSelfTests/);
  assert.match(settingsScript, /结果已过期/);
  assert.match(settingsHtml, /id="test-all-models"/);
  assert.match(settingsHtml, /id="routes-advanced"/);
  assert.match(settingsHtml, /data-testid="local-model-advanced-settings"/);
  // 仍只走固定 IPC 桥，不直接发 HTTP。
  assert.doesNotMatch(settingsScript, /\bfetch\s*\(/);
  assert.doesNotMatch(settingsScript, /XMLHttpRequest/);
});

test('AI-43：就绪条样式沿用主题变量与蓝色盘，含状态点/响应式规则', () => {
  for (const selector of [
    '.readiness-bar',
    '.readiness-head',
    '.readiness-list',
    '.readiness-item',
    '.readiness-dot',
    '.readiness-mode-pill',
    '.readiness-versions',
  ]) {
    assert.ok(settingsCss.includes(selector), `缺少样式 ${selector}`);
  }
  assert.match(settingsCss, /\.readiness-dot\[data-state="ok"\]/);
  assert.match(settingsCss, /\.readiness-dot\[data-state="bad"\]/);
  assert.match(settingsCss, /var\(--border\)/);
  assert.match(settingsCss, /var\(--surface\)/);
  assert.match(settingsCss, /var\(--danger\)/);
});

// ---------- vm 行为夹具（与 ai-access-local-routes.test.cjs 同法） ----------

function makeElement(elements) {
  const target = {
    dataset: {},
    style: {},
    listeners: {},
    options: [],
    children: [],
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    open: false,
    firstChild: { textContent: '' },
    classList: {
      add() {}, remove() {}, toggle() {}, contains() { return false; }
    },
    addEventListener(type, handler) {
      (this.listeners[type] ??= []).push(handler);
    },
    removeEventListener() {},
    append() {},
    appendChild() {},
    replaceChildren(...nodes) {
      this.options.length = 0;
      this.children = nodes;
    },
    add(option) { this.options.push(option); },
    remove() {},
    focus() {},
    click() { (this.listeners.click ?? []).forEach((fn) => fn.call(this)); },
    setAttribute() {},
    removeAttribute() {},
    closest() { return null; },
    querySelector() { return makeElement(elements); },
    querySelectorAll() { return []; },
    contains() { return false; }
  };
  return new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (typeof prop === 'symbol') return undefined;
      return () => {};
    },
    set(t, prop, value) {
      t[prop] = value;
      return true;
    }
  });
}

function loadSettingsVm(overrides = {}) {
  const elements = new Map();
  const getElement = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(elements));
    return elements.get(id);
  };
  const bridgeCalls = [];
  const payloads = {
    getPolicy: overrides.policy ?? { global_enabled: true, policy: { enabled: true, authorization_revision: 7 } },
    getInfo: overrides.info ?? {
      apiOrigin: 'http://127.0.0.1:8080',
      appVersion: '1.0.0-test',
      connectionState: 'online',
      aiStatus: 'ok',
      clientState: {
        signedIn: true, username: 'owner', workspaceName: '测试工作区',
        reauthRequired: false, storageAvailable: true, localConfigAvailable: true,
        deviceRegistered: true, channelState: 'ready', channelMessage: 'WSS 正常',
        mode: 'server', routeRevision: 12, deviceId: 'dev-1'
      }
    },
    getRoutes: overrides.routes ?? {
      routeTypes: [], serverModels: [], desktopModels: [],
      desktopRoutes: { has_draft: false, policy_revision: 12, draft_revision: 12, routes: [], draft_routes: [] }
    },
    getModels: [],
  };
  const bridge = new Proxy({}, {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'getPolicy' && overrides.policyError) {
        // 必须用 vm 上下文的 Error：settings.js 的 userFacingError 以 `error instanceof Error` 判定。
        return async () => {
          throw sandbox.__ai43MakeError('Error invoking remote method \'settings:get-policy\': Error: 系统管理员代访问工作区不能使用桌面 AI');
        };
      }
      if (prop in payloads) {
        return async (...args) => {
          bridgeCalls.push([prop, args]);
          return payloads[prop];
        };
      }
      return async (...args) => {
        bridgeCalls.push([prop, args]);
        return { policy_revision: 3, routes: [], draft_routes: [], draft_revision: 3, has_draft: true };
      };
    }
  });
  const documentStub = {
    getElementById: getElement,
    querySelector: () => makeElement(elements),
    querySelectorAll: () => [],
    createElement: () => makeElement(elements),
    addEventListener() {},
    body: makeElement(elements),
    documentElement: makeElement(elements)
  };
  const sandbox = {
    console, URL, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    document: documentStub,
    location: { href: 'http://127.0.0.1/embedded/ai', pathname: '/embedded/ai', search: '' },
    Option: class Option {
      constructor(text, value) { this.text = text; this.value = value; }
    },
    window: {}
  };
  sandbox.window = sandbox;
  sandbox.window.opsDesktopSettings = bridge;
  sandbox.window.confirm = () => true;
  vm.createContext(sandbox);
  // 在 vm  realm 内构造 Error，保证 settings.js 的 `error instanceof Error` 跨 realm 判定成立。
  vm.runInContext('globalThis.__ai43MakeError = (message) => new Error(message);', sandbox);
  const exportCode = `;globalThis.__ai43 = {
    loadReadiness, renderReadiness, loadInfo, loadRoutes, userFacingError,
    makeError: globalThis.__ai43MakeError,
    setReadinessPolicy(v) { readinessPolicy = v; },
    setLastClientState(v) { lastClientState = v; },
    setLastDesktopRoutes(v) { lastDesktopRoutes = v; },
    getReadinessPolicy() { return readinessPolicy; }
  };`;
  vm.runInContext(settingsScript + exportCode, sandbox, { filename: 'settings.js' });
  return { api: sandbox.__ai43, elements, getElement, bridgeCalls };
}

const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

test('AI-43 VM：全绿状态渲染五要素与版本行，动作按钮按状态露出', async () => {
  const { api, getElement } = loadSettingsVm();
  await api.loadInfo();
  await api.loadRoutes();
  await api.loadReadiness();

  assert.match(getElement('readiness-global-value').textContent, /已开启/);
  assert.match(getElement('readiness-policy-value').textContent, /已启用（授权版本 r7）/);
  assert.match(getElement('readiness-reauth-value').textContent, /已认证/);
  assert.match(getElement('readiness-channel-value').textContent, /通道已连接/);
  assert.match(getElement('readiness-mode-value').textContent, /服务器 AI/);
  assert.match(getElement('readiness-mode-value').textContent, /路由版本 12/);
  assert.match(getElement('readiness-versions').textContent, /授权版本 7/);
  assert.match(getElement('readiness-versions').textContent, /线上路由版本 12/);
  assert.match(getElement('readiness-versions').textContent, /草稿版本 无草稿/);
  // 已满足项的动作隐藏；模式应用按钮在本机配置可读时露出。
  assert.equal(getElement('readiness-policy-action').hidden, true);
  assert.equal(getElement('readiness-reauth-action').hidden, true);
  assert.equal(getElement('readiness-channel-action').hidden, true);
  assert.equal(getElement('readiness-mode-action').hidden, false);
  assert.equal(getElement('readiness-mode-pill').dataset.state, 'ok');
});

test('AI-43 VM：未开全局开关/策略时给出准确提示，策略动作仅在可到达路由面板时露出', async () => {
  const { api, getElement } = loadSettingsVm({
    policy: { global_enabled: false, policy: { enabled: false, authorization_revision: 1 } }
  });
  await api.loadReadiness();
  assert.match(getElement('readiness-global-value').textContent, /未开启/);
  assert.match(getElement('readiness-global-hint').textContent, /系统管理/);
  assert.match(getElement('readiness-policy-value').textContent, /未启用/);
  assert.equal(getElement('readiness-policy-action').hidden, false, 'ai 嵌入可到任务映射，应露出动作');
});

test('AI-43 VM：userFacingError 剥除 Error 与 DesktopAPIError 两种 IPC 前缀', () => {
  const { api } = loadSettingsVm();
  assert.equal(
    api.userFacingError(api.makeError("Error invoking remote method 'settings:save-model': DesktopAPIError: 当前工作区尚未启用桌面 AI"), '回退'),
    '当前工作区尚未启用桌面 AI'
  );
  assert.equal(
    api.userFacingError(api.makeError("Error invoking remote method 'settings:get-policy': Error: 系统管理员代访问工作区不能使用桌面 AI"), '回退'),
    '系统管理员代访问工作区不能使用桌面 AI'
  );
  assert.equal(api.userFacingError(api.makeError('普通错误'), '回退'), '普通错误');
});

test('AI-43 VM：admin_override 403 显示代访只读且无策略动作', async () => {
  const { api, getElement } = loadSettingsVm({ policyError: true });
  await api.loadReadiness();
  assert.match(getElement('readiness-global-value').textContent, /代访只读/);
  assert.match(getElement('readiness-global-hint').textContent, /系统管理员代访问工作区/);
  assert.match(getElement('readiness-policy-value').textContent, /代访只读/);
  assert.equal(getElement('readiness-policy-action').hidden, true);
  assert.equal(api.getReadinessPolicy().denied, true);
});

test('AI-43 VM：旧客户端缺字段时降级为未知，不抛异常', async () => {
  const { api, getElement } = loadSettingsVm({ policy: { policy_revision: 3 } });
  await assert.doesNotReject(() => api.loadReadiness());
  assert.match(getElement('readiness-global-value').textContent, /状态未知/);
  assert.match(getElement('readiness-policy-value').textContent, /字段缺失/);
});

test('AI-43 VM：草稿存在时模式条显示未应用草稿与草稿版本', async () => {
  const { api, getElement } = loadSettingsVm();
  api.setLastClientState({
    signedIn: true, reauthRequired: false, storageAvailable: true, localConfigAvailable: true,
    channelState: 'ready', channelMessage: '', mode: 'desktop', routeRevision: 12,
  });
  api.setLastDesktopRoutes({ has_draft: true, policy_revision: 12, draft_revision: 13, routes: [], draft_routes: [] });
  api.renderReadiness();
  assert.match(getElement('readiness-mode-value').textContent, /此电脑 AI/);
  // 草稿状态汇总在模式 pill 与提示行（value 行只展示模式与路由版本）。
  assert.match(getElement('readiness-mode-pill').textContent, /有未应用草稿/);
  assert.match(getElement('readiness-mode-hint').textContent, /草稿版本 13/);
  assert.match(getElement('readiness-versions').textContent, /草稿版本 13/);
  assert.equal(getElement('readiness-mode-pill').dataset.state, 'warn');
});

test('AI-43 VM：顶部按钮分别复用 reauth/connect/applyMode 既有链路', async () => {
  const { api, getElement, bridgeCalls } = loadSettingsVm();
  // 重新认证：需要认证态下点击 → guideToReauth 聚焦密码框。
  api.setLastClientState({
    signedIn: true, reauthRequired: true, localConfigAvailable: true,
    channelState: 'ready', mode: 'server', routeRevision: 1,
  });
  api.renderReadiness();
  assert.equal(getElement('readiness-reauth-action').hidden, false);
  const password = getElement('password');
  let focused = false;
  password.focus = () => { focused = true; };
  getElement('readiness-reauth-action').click();
  assert.equal(focused, true, '重新认证动作必须聚焦账号页密码框');

  // 通道：断开态点击 → 复用 #connect-ai 处理器调用 connectAI。
  api.setLastClientState({
    signedIn: true, reauthRequired: false, localConfigAvailable: true,
    channelState: 'disconnected', channelMessage: '', mode: 'server', routeRevision: 1,
  });
  api.renderReadiness();
  assert.equal(getElement('readiness-channel-action').hidden, false);
  getElement('readiness-channel-action').click();
  await tick();
  assert.ok(bridgeCalls.some(([method]) => method === 'connectAI'), '通道动作必须复用 connectAI');

  // 模式：点击 → 复用 #apply-mode 处理器，按当前 select 值调用 applyMode。
  getElement('mode-select').value = 'desktop';
  getElement('readiness-mode-action').click();
  await tick();
  const applyCall = bridgeCalls.find(([method]) => method === 'applyMode');
  assert.ok(applyCall, '模式动作必须复用 applyMode');
  assert.equal(applyCall[1][0], 'desktop');

  // 策略动作只切换到任务映射页签，不直接写策略。
  assert.doesNotThrow(() => getElement('readiness-policy-action').click());
});
