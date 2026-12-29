// AI-42（C03，L2 锁链第 3 棒）：本机自检统一展示 + 测试全部模型（串行队列）守卫。
//
// 覆盖 docs/53 §4.29 任务卡、§2.2/§2.4/§2.5/§2.6 与 docs/52 §4.3 流程 B 第 2 条、
// §4.4、§4.10 第 3 条、§5.2 C03、§5.4 自检 detail 行：
//   1. 每模型 5 能力徽标（文本/JSON/工具/看图/出图），状态 可用/不可用/未测/未通过；
//      优先读 AI-08 新 detail.derived/probes，旧 5 布尔回退，旧数据无 detail 不崩；
//   2. 桌面通过标准文案：文本 + JSON；工具/看图/出图仅能力标记；
//   3. 保留单模型测试/轮询/计费提示/结果回填；新增「测试全部模型」先计费确认，
//      严格串行（一次一个、失败继续下一个、取消/关窗清理定时器），无模型/进行中禁用；
//   4. 结果按 config_revision 校验，过期显示「结果已过期」；不新增后端接口、不改探针判定；
//   5. 静态守卫：AI-40 折叠 details/既有 id、AI-41 预设/增量覆盖/embedding/草稿/reauth/
//      422-409/reportLocalState/applyMode 与未保存守卫未被回退。
//
// 风格与 ai-access-local-routes.test.cjs 一致：静态源码断言 + vm 加载真实 settings.js
// （不依赖 jsdom；纯函数与串行队列可直接单测）。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const settingsDir = path.join(__dirname, '..', 'public', 'settings');
const settingsHtml = fs.readFileSync(path.join(settingsDir, 'index.html'), 'utf8');
const settingsScript = fs.readFileSync(path.join(settingsDir, 'settings.js'), 'utf8');
const settingsCss = fs.readFileSync(path.join(settingsDir, 'settings.css'), 'utf8');

// ---------- 静态 DOM 结构与文案 ----------

test('AI-42：自检面板保留单模型控件，新增全部模型串行区/进度/徽标容器/标准说明', () => {
  for (const id of [
    // AI-40/既有单模型自检（不得删除或改名）
    'selftest-title', 'test-model', 'start-model-test', 'test-result',
    // AI-42 新增
    'selftest-criteria-hint', 'selftest-all-title', 'test-all-models',
    'cancel-test-all', 'test-all-progress', 'selftest-badge-list'
  ]) {
    assert.match(settingsHtml, new RegExp(`id="${id}"`), `缺少控件 #${id}`);
  }
  // 批量按钮在 JS 加载前默认禁用，避免无模型时误点。
  assert.match(settingsHtml, /<button[^>]*id="test-all-models"[^>]*\bdisabled\b/,
    '测试全部模型按钮初始必须 disabled');
  // 取消按钮默认隐藏，批量运行时才出现。
  assert.match(settingsHtml, /<button[^>]*id="cancel-test-all"[^>]*\bhidden\b/);
  // 桌面通过标准说明（docs/52 §4.4 / §5.2 C03 原文口径）。
  assert.match(
    settingsHtml,
    /桌面通过标准：文本 \+ JSON；工具\/看图\/出图作为能力标记供角色卡与路由使用/,
    '缺少桌面通过标准说明文案'
  );
  // 徽标容器位于自检面板内，且使用普通静态脚本（无 bundler/新依赖）。
  const panelStart = settingsHtml.indexOf('id="panel-selftest"');
  const badgeIdx = settingsHtml.indexOf('id="selftest-badge-list"');
  assert.ok(panelStart >= 0 && badgeIdx > panelStart, '徽标列表必须在 #panel-selftest 内');
  assert.match(settingsHtml, /<script[^>]+src="[^"]*settings\.js"/);
});

test('AI-42：批量计费确认、串行/取消/过期文案与轮询常量在 settings.js 中齐备', () => {
  // 单模型计费提示原样保留。
  assert.match(settingsScript, /能力自检会实际调用该模型，可能产生费用。继续吗？/);
  // 批量计费确认：数量 + 实际调用探针 + 串行不并发。
  assert.match(settingsScript, /将依次对 \$\{selftestTargets\.length\} 个本机模型启动能力自检/);
  assert.match(settingsScript, /每个模型都会实际调用文本、JSON、工具、看图、出图探针，可能产生费用/);
  assert.match(settingsScript, /串行执行（一次一个，不并发）/);
  // 轮询语义沿用既有 1s × 120 次与 bridge 接口，不新增后端接口。
  assert.match(settingsScript, /SELFTEST_POLL_INTERVAL_MS = 1000/);
  assert.match(settingsScript, /SELFTEST_POLL_MAX_ATTEMPTS = 120/);
  assert.match(settingsScript, /settingsApi\.startModelTest\(/);
  assert.match(settingsScript, /settingsApi\.getModelTest\(/);
  // config_revision 过期语义与服务端 stale/stage 对齐。
  assert.match(settingsScript, /结果已过期/);
  assert.match(settingsScript, /config_revision/);
  assert.match(settingsScript, /config_changed/);
  // 窗口关闭清理本地定时器/排队。
  assert.match(settingsScript, /addEventListener\?\.\('pagehide'/);
  assert.match(settingsScript, /activeSelfTestToken\?\.cancel\(\)/);
  // 仅走既有 bridge：禁止 fetch/XHR 直连（与 desktop-settings-ui 守卫一致）。
  assert.doesNotMatch(settingsScript, /\bfetch\s*\(/);
  assert.doesNotMatch(settingsScript, /XMLHttpRequest/);
});

test('AI-42：CSS 仅做徽标/折叠布局并使用既有主题变量', () => {
  for (const selector of [
    '.selftest-badge-list', '.selftest-model-row', '.selftest-badges',
    '.cap-badge[data-state="pass"]', '.cap-badge[data-state="fail"]',
    '.cap-badge[data-state="unavailable"]', '.cap-badge[data-state="untested"]',
    '.selftest-verdict[data-state="available"]', '.selftest-verdict[data-state="stale"]'
  ]) {
    assert.ok(settingsCss.includes(selector), `缺少样式 ${selector}`);
  }
  // 新增样式不得硬编码十六进制颜色（沿用主题变量与 color-mix）。
  const ai42Css = settingsCss.slice(settingsCss.indexOf('AI-42（C03）'));
  assert.ok(ai42Css.length > 100, '未找到 AI-42 CSS 段');
  assert.doesNotMatch(ai42Css, /#[0-9a-fA-F]{3,8}\b/, 'AI-42 样式不得硬编码颜色，需用主题变量');
});

// ---------- 既有能力静态守卫（防回退 AI-40 / AI-41 / 未保存守卫） ----------

test('AI-42 不回退 AI-40：折叠 details 与既有 id/文案保留', () => {
  assert.match(settingsHtml, /<details\b[^>]*data-testid="local-model-advanced-settings"/);
  assert.match(settingsHtml, /<details\b[^>]*id="routes-advanced"[^>]*>/);
  const advTag = settingsHtml.match(/<details\b[^>]*id="routes-advanced"[^>]*>/)?.[0] ?? '';
  assert.doesNotMatch(advTag, /\bopen\b/, '路由高级区必须保持默认折叠');
  for (const id of ['test-model', 'start-model-test', 'test-result']) {
    assert.match(settingsHtml, new RegExp(`id="${id}"`));
  }
});

test('AI-42 不回退 AI-41：预设/增量覆盖/旧全量两步继承/embedding 禁选/清空覆盖保留', () => {
  for (const marker of [
    'buildMinimalPresetRoutes',
    'batch-inherit-legacy-routes',
    'confirm-batch-inherit-routes',
    'planLegacyBatch',
    'collectExplicitRoutes',
    'routes: []',
    'routeIsEmbedding',
    'embedding',
    'clear-routes-overrides'
  ]) {
    assert.ok(settingsScript.includes(marker) || settingsHtml.includes(marker), `AI-41 标记丢失：${marker}`);
  }
  // 旧全量检测必须保持「已停用（旧配置）」口径与两步确认，不得恢复自动批量。
  assert.match(settingsScript, /已停用（旧配置）/);
  assert.match(settingsScript, /批量改为继承/);
  // 草稿/reauth/422-409/reportLocalState/applyMode 保留。
  assert.match(settingsScript, /reportLocalState\(\{ dirty, busy:/);
  assert.match(settingsScript, /settingsApi\.applyMode\(/);
  assert.match(settingsScript, /reauthenticate/);
  assert.match(settingsScript, /status === 409/);
  assert.match(settingsScript, /status === 422/);
});

// ---------- vm 夹具（与 ai-access-local-routes.test.cjs 同风格） ----------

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

function loadSettingsVm() {
  const elements = new Map();
  const getElement = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(elements));
    return elements.get(id);
  };
  const bridgeCalls = [];
  const bridge = new Proxy({}, {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined;
      return async (...args) => {
        bridgeCalls.push([prop, args]);
        if (prop === 'getModels') return [];
        if (prop === 'getRoutes') {
          return {
            routeTypes: [], serverModels: [], desktopModels: [],
            desktopRoutes: { has_draft: false, policy_revision: 3, routes: [], draft_routes: [] }
          };
        }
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
    location: { href: 'http://127.0.0.1/embedded/ai', pathname: '/embedded/ai' },
    Option: class Option {
      constructor(text, value) { this.text = text; this.value = value; }
    },
    window: {}
  };
  sandbox.window = sandbox;
  sandbox.window.opsDesktopSettings = bridge;
  sandbox.window.confirm = () => true;
  vm.createContext(sandbox);
  const exportCode = `;globalThis.__ai42 = {
    parseCapabilityDetail, normalizeSelfTestResult, isSelfTestResultStale,
    buildModelSelfTestView, runSerialModelTests, createCancellationToken,
    SELFTEST_CAPABILITY_KEYS, SELFTEST_STALE_TEXT, SELFTEST_POLL_MAX_ATTEMPTS,
    get selftestTargets() { return selftestTargets; },
    set selftestTargets(v) { selftestTargets = v; },
    get selftestRecords() { return selftestRecords; },
    renderSelfTestBadgeList, refreshSelfTestActions, setSelfTestBusy,
    upsertSelfTestRecord
  };`;
  vm.runInContext(settingsScript + exportCode, sandbox, { filename: 'settings.js' });
  return { api: sandbox.__ai42, sandbox, elements, bridgeCalls, getElement };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const plain = (value) => JSON.parse(JSON.stringify(value));

const FIVE_PROBES_OK = [
  { key: 'text', ok: true },
  { key: 'json', ok: true },
  { key: 'tools', ok: true },
  { key: 'vision', ok: true },
  { key: 'image_gen', ok: true }
];

// ---------- 徽标解析：新 detail / 旧布尔 / 轮询结果 / 脏数据 ----------

test('AI-42 徽标解析：AI-08 新 detail（derived+probes+顶层布尔）五态正确', () => {
  const { api } = loadSettingsVm();
  const detail = {
    criteria: { core: ['text', 'json'] },
    tested_at: '2026-12-28T08:00:00Z',
    derived: { text_ok: true, json_ok: true, tools_ok: false, vision_ok: true, image_gen_ok: false },
    probes: [
      { key: 'text', ok: true, latency_ms: 12 },
      { key: 'json', ok: true },
      { key: 'tools', ok: false, detail: 'unsupported' },
      { key: 'vision', ok: true },
      { key: 'image_gen', ok: false }
    ],
    text_ok: true, json_ok: true, tools_ok: false, vision_ok: true, image_gen_ok: false
  };
  const parsed = api.parseCapabilityDetail(detail);
  assert.equal(parsed.source, 'detail');
  assert.equal(parsed.coreOk, true, '文本+JSON 均通过时核心通过');
  const states = Object.fromEntries(parsed.badges.map((b) => [b.key, b.state]));
  assert.deepEqual(plain(states), {
    text: 'pass', json: 'pass', tools: 'unavailable', vision: 'pass', image_gen: 'unavailable'
  });
});

test('AI-42 徽标解析：旧版顶层 5 布尔回退，核心失败=未通过、能力失败=不可用', () => {
  const { api } = loadSettingsVm();
  const parsed = api.parseCapabilityDetail({ text_ok: true, json_ok: false, tools_ok: true });
  assert.equal(parsed.source, 'legacy');
  assert.equal(parsed.coreOk, false);
  const states = Object.fromEntries(parsed.badges.map((b) => [b.key, b.state]));
  assert.deepEqual(plain(states), {
    text: 'pass', json: 'fail', tools: 'pass', vision: 'untested', image_gen: 'untested'
  });
});

test('AI-42 徽标解析：轮询 results 数组归一化，缺失探针为未测', () => {
  const { api } = loadSettingsVm();
  const raw = {
    status: 'completed', ok: true, config_revision: 3,
    results: [{ key: 'text', ok: true }, { key: 'json', ok: true }]
  };
  const parsed = api.parseCapabilityDetail(raw);
  assert.equal(parsed.source, 'poll');
  const states = Object.fromEntries(parsed.badges.map((b) => [b.key, b.state]));
  assert.equal(states.text, 'pass');
  assert.equal(states.json, 'pass');
  assert.equal(states.tools, 'untested');
  assert.equal(states.vision, 'untested');
  assert.equal(states.image_gen, 'untested');

  const normalized = api.normalizeSelfTestResult(raw, 3);
  assert.equal(normalized.stale, false);
  assert.equal(normalized.ok, true);
  // 当前模型 revision 变化 → 过期。
  const stale = api.normalizeSelfTestResult(raw, 4);
  assert.equal(stale.stale, true);
  assert.equal(stale.ok, false, '过期结果不得视为可用');
});

test('AI-42 徽标解析：旧数据无 detail / null / 坏 JSON / 数组均不崩，全部未测', () => {
  const { api } = loadSettingsVm();
  for (const input of [null, undefined, {}, [], '', 'not-json', '{"broken":']) {
    const parsed = api.parseCapabilityDetail(input);
    assert.equal(parsed.hasData, false, `输入 ${String(input)} 不应判定有数据`);
    assert.equal(parsed.badges.length, 5);
    assert.ok(parsed.badges.every((b) => b.state === 'untested'));
  }
  // detail 的 JSON 字符串形态（旧存储可能是文本）也能解析。
  const fromString = api.parseCapabilityDetail(JSON.stringify({
    derived: { text_ok: true, json_ok: true }, probes: []
  }));
  assert.equal(fromString.hasData, true);
  assert.equal(fromString.badges[0].state, 'pass');
});

test('AI-42 过期判定：服务端 stale/config_changed 或 revision 不一致均显示结果已过期', () => {
  const { api } = loadSettingsVm();
  assert.equal(api.isSelfTestResultStale({ status: 'stale', config_revision: 1 }, 9), true);
  assert.equal(api.isSelfTestResultStale({ stage: 'config_changed', config_revision: 1 }, 9), true);
  assert.equal(api.isSelfTestResultStale({ config_revision: 2 }, 2), false);
  assert.equal(api.isSelfTestResultStale({ config_revision: 2 }, 3), true);
  assert.equal(api.isSelfTestResultStale(null, 3), false);

  const view = api.buildModelSelfTestView(
    { providerId: 'p1', model: 'm1', providerName: 'P', configRevision: 9 },
    api.normalizeSelfTestResult({ status: 'completed', ok: true, config_revision: 2, results: FIVE_PROBES_OK }, 9)
  );
  assert.equal(view.verdict, 'stale');
  assert.equal(view.verdictText, '结果已过期');
});

test('AI-42 视图：未测/测试中/可用/未通过/过期五态与持久化 detail 回退', () => {
  const { api } = loadSettingsVm();
  const target = { providerId: 'p1', model: 'm1', providerName: 'P', configRevision: 1 };

  const empty = api.buildModelSelfTestView(target, null);
  assert.equal(empty.verdict, 'untested');
  assert.equal(empty.verdictText, '未测');

  const running = api.buildModelSelfTestView(target, {
    status: 'running', stale: false, ok: null, badges: []
  });
  assert.equal(running.verdict, 'running');
  assert.equal(running.verdictText, '测试中');

  const okView = api.buildModelSelfTestView(target, {
    status: 'completed', stale: false, ok: true, badges: api.parseCapabilityDetail({ results: FIVE_PROBES_OK }).badges
  });
  assert.equal(okView.verdict, 'available');
  assert.equal(okView.verdictText, '可用');

  const failView = api.buildModelSelfTestView(target, {
    status: 'failed', stale: false, ok: false,
    badges: api.parseCapabilityDetail({ results: [{ key: 'text', ok: false }, { key: 'json', ok: true }] }).badges
  });
  assert.equal(failView.verdict, 'failed');
  assert.equal(failView.verdictText, '未通过');

  // 无轮询记录但模型对象 additive 携带 detail（前向兼容）时直接展示。
  const storedTarget = { ...target, capabilities: { derived: { text_ok: true, json_ok: true } } };
  const storedView = api.buildModelSelfTestView(storedTarget, null);
  assert.equal(storedView.verdict, 'available');
  assert.equal(storedView.badges[0].state, 'pass');
});

// ---------- 串行队列 ----------

function makeQueueDeps(overrides = {}) {
  const events = [];
  const starts = [];
  const pollCounts = new Map();
  const active = { count: 0, max: 0 };
  const startTest = async (item) => {
    starts.push(item.model);
    events.push(`start:${item.model}`);
    active.count += 1;
    active.max = Math.max(active.max, active.count);
    await Promise.resolve();
    active.count -= 1;
    if (overrides.startFail?.has(item.model)) throw new Error('start boom');
    return { test_id: `tid-${item.model}` };
  };
  const getTest = async (testId) => {
    const model = testId.replace('tid-', '');
    events.push(`get:${model}`);
    const seen = (pollCounts.get(model) ?? 0) + 1;
    pollCounts.set(model, seen);
    if (overrides.getFail?.has(model)) throw new Error('poll boom');
    if (seen < 2) {
      return { test_id: testId, status: 'running', stage: 'running', summary: '', results: null, config_revision: 3 };
    }
    return {
      test_id: testId, status: 'completed', stage: 'done', summary: 'ok', ok: true,
      config_revision: 3, results: FIVE_PROBES_OK
    };
  };
  return { events, starts, active, startTest, getTest };
}

const queueItems = [
  { providerId: 'p1', model: 'a', providerName: 'P1', configRevision: 3 },
  { providerId: 'p1', model: 'b', providerName: 'P1', configRevision: 3 },
  { providerId: 'p2', model: 'c', providerName: 'P2', configRevision: 3 }
];

test('AI-42 队列：严格串行（一次一个），按列表顺序执行并等待终态', async () => {
  const { api } = loadSettingsVm();
  const deps = makeQueueDeps();
  const doneOrder = [];
  const { cancelled, outcomes } = await api.runSerialModelTests(queueItems, {
    startTest: deps.startTest,
    getTest: deps.getTest,
    sleep: async () => {}
  }, {
    onItemDone: ({ item }) => doneOrder.push(item.model)
  });
  assert.equal(cancelled, false);
  assert.deepEqual(doneOrder, ['a', 'b', 'c']);
  assert.deepEqual(deps.starts, ['a', 'b', 'c']);
  assert.equal(deps.active.max, 1, 'startTest 不得并发');
  assert.equal(outcomes.length, 3);
  assert.ok(outcomes.every((o) => o.ok === true));
  // 串行证据：b 的 start 必须发生在 a 的最后一次 get 之后。
  const lastGetA = deps.events.lastIndexOf('get:a');
  const startB = deps.events.indexOf('start:b');
  assert.ok(lastGetA >= 0 && startB > lastGetA, '必须等 a 轮询到终态后才启动 b');
  // 队列函数体内不得使用 Promise.all（杜绝并发）。
  assert.doesNotMatch(api.runSerialModelTests.toString(), /Promise\.all/);
});

test('AI-42 队列：单个模型启动/轮询失败记录后继续下一个', async () => {
  const { api } = loadSettingsVm();
  const deps = makeQueueDeps({ startFail: new Set(['b']) });
  const { outcomes } = await api.runSerialModelTests(queueItems, {
    startTest: deps.startTest, getTest: deps.getTest, sleep: async () => {}
  });
  assert.deepEqual(deps.starts, ['a', 'b', 'c'], 'b 失败后 c 仍须启动');
  assert.equal(outcomes.length, 3);
  assert.equal(outcomes[0].ok, true);
  assert.equal(outcomes[1].ok, false);
  assert.match(outcomes[1].error, /start boom/);
  assert.equal(outcomes[2].ok, true);

  const pollDeps = makeQueueDeps({ getFail: new Set(['b']) });
  const pollResult = await api.runSerialModelTests(queueItems, {
    startTest: pollDeps.startTest, getTest: pollDeps.getTest, sleep: async () => {}
  });
  assert.deepEqual(pollDeps.starts, ['a', 'b', 'c']);
  assert.equal(pollResult.outcomes[1].ok, false);
  assert.match(pollResult.outcomes[1].error, /poll boom/);
  assert.equal(pollResult.outcomes[2].ok, true);
});

test('AI-42 队列：取消后不再启动后续模型，等待 sleep 立即 reject 且定时器清理', async () => {
  const { api, sandbox } = loadSettingsVm();
  // 用可记录的假定时器验证 cancel 清理。
  const timers = new Map();
  let timerSeq = 1;
  sandbox.setTimeout = (fn, ms) => {
    const id = timerSeq += 1;
    timers.set(id, { fn, ms });
    return id;
  };
  sandbox.clearTimeout = (id) => { timers.delete(id); };

  const token = api.createCancellationToken();
  const pendingSleep = token.sleep(100000);
  assert.equal(timers.size, 1, 'sleep 应注册一个定时器');
  token.cancel();
  assert.equal(timers.size, 0, 'cancel 必须 clearTimeout 清理');
  await assert.rejects(pendingSleep, /selftest-cancelled/);
  token.cancel(); // 幂等

  const deps = makeQueueDeps();
  const queueToken = api.createCancellationToken();
  const { cancelled, outcomes } = await api.runSerialModelTests(queueItems, {
    startTest: deps.startTest,
    getTest: deps.getTest,
    createToken: () => queueToken
  }, {
    onItemUpdate: ({ item }) => {
      if (item.model === 'a') queueToken.cancel();
    }
  });
  assert.equal(cancelled, true);
  assert.deepEqual(deps.starts, ['a'], '取消后不得启动 b/c');
  assert.equal(outcomes.length, 0, '取消发生在 a 轮询等待中，不应写入完成结果');
});

// ---------- DOM 禁用态与计费确认 ----------

test('AI-42 DOM：无模型禁用批量按钮；有模型/批量进行中切换禁用与取消显隐', async () => {
  const { api, getElement } = loadSettingsVm();
  await flush(); // 等待初始 loadModels/loadRoutes 结束（getModels=[]）
  assert.equal(getElement('test-all-models').disabled, true, '无模型时必须禁用');

  api.selftestTargets = [{ providerId: 'p1', model: 'm1', providerName: 'P', configRevision: 1 }];
  api.refreshSelfTestActions();
  assert.equal(getElement('test-all-models').disabled, false);
  assert.equal(getElement('cancel-test-all').hidden, true);

  api.setSelfTestBusy(true, true);
  assert.equal(getElement('test-all-models').disabled, true, '批量进行中禁用批量按钮');
  assert.equal(getElement('cancel-test-all').hidden, false, '批量进行中显示取消');
  assert.equal(getElement('start-model-test').disabled, true, '批量进行中禁用单模型测试，避免并发');

  api.setSelfTestBusy(false, false);
  assert.equal(getElement('test-all-models').disabled, false);
  assert.equal(getElement('cancel-test-all').hidden, true);
  assert.equal(getElement('start-model-test').disabled, false);
});

test('AI-42 DOM：未确认计费或无模型时不调用 startModelTest', async () => {
  const { api, getElement, bridgeCalls, sandbox } = loadSettingsVm();
  await flush();
  // 无模型点击：仅提示，不发请求。
  getElement('test-all-models').click();
  await flush();
  assert.equal(bridgeCalls.some(([name]) => name === 'startModelTest'), false);

  api.selftestTargets = [{ providerId: 'p1', model: 'm1', providerName: 'P', configRevision: 1 }];
  api.refreshSelfTestActions();
  sandbox.window.confirm = () => false;
  getElement('test-all-models').click();
  await flush();
  assert.equal(bridgeCalls.some(([name]) => name === 'startModelTest'), false, '取消计费确认不得启动测试');
});

test('AI-42 静态守卫：所有 settings.js 字面量 getElementById 均存在于 index.html', () => {
  const htmlIds = new Set([...settingsHtml.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const refs = new Set([...settingsScript.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]));
  const missing = [...refs].filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `缺少 HTML 元素：${missing.join(', ')}`);
});
