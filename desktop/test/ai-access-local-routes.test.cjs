// AI-41（C02，L2 锁链第 2 棒）：本机任务映射「预设 + 增量覆盖 UI」守卫。
//
// 覆盖 docs/53 §4.28 卡、§6.3 Q3=A/Q10=A 与 docs/52 §4.3 流程 B、§4.6、§4.10 第 2/5 条、
// §4.11 文案表、§5.2 C02、§5.4 桌面增量覆盖行：
//   1. 四个预设与显式覆盖数/影响任务数展示；预设只生成最小显式行，默认不生成 65 行 disabled；
//   2. 高级列表默认折叠，每行来源徽标与「继承/服务器/本机/停用」四态；embedding 禁选本机；
//   3. 保存只提交显式行，空覆盖 routes:[] 合法（Q10）；
//   4. 旧全量 65/68 行 disabled 配置显示「已停用（旧配置）」，批量改为继承需点击+二次确认，非默认触发；
//   5. 草稿/线上版本、重新认证 5 分钟引导、422/409 分类、reportLocalState 守卫、applyMode 保留；
//   6. 旧 65/68 行数据兼容展示与保存（显式 disabled 仍可提交）。
//
// 风格与 desktop-settings-ui.test.cjs / ai-access-local-form.test.cjs 一致：
// 静态源码断言 + vm 加载 settings.js 的纯函数/行构造/点击处理器（不依赖 jsdom）。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const settingsDir = path.join(__dirname, '..', 'public', 'settings');
const settingsHtml = fs.readFileSync(path.join(settingsDir, 'index.html'), 'utf8');
const settingsScript = fs.readFileSync(path.join(settingsDir, 'settings.js'), 'utf8');
const settingsCss = fs.readFileSync(path.join(settingsDir, 'settings.css'), 'utf8');

// ---------- 静态 DOM 结构 ----------

test('AI-41：四个预设、摘要/说明、预设主模型选择器与高级折叠区齐备且默认折叠', () => {
  const presets = [...settingsHtml.matchAll(/data-preset="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(presets, ['server', 'writing-local', 'all-local', 'custom']);
  for (const id of [
    'route-preset-grid', 'route-preset-summary', 'route-preset-hint', 'preset-main-model',
    'legacy-routes-banner', 'legacy-routes-summary', 'batch-inherit-legacy-routes',
    'legacy-batch-confirm', 'legacy-batch-list', 'confirm-batch-inherit-routes',
    'cancel-batch-inherit-routes', 'clear-routes-overrides',
    'routes-advanced', 'route-search', 'route-list', 'save-routes', 'refresh-routes',
    'route-status', 'routes-reauth'
  ]) {
    assert.match(settingsHtml, new RegExp(`id="${id}"`), `缺少控件 #${id}`);
  }
  // 高级列表默认折叠（details 不带 open），route-list 位于折叠区内。
  const detailsTag = settingsHtml.match(/<details\b[^>]*id="routes-advanced"[^>]*>/)?.[0]
    ?? settingsHtml.match(/<details\b[^>]*id="routes-advanced"[^>]*>/);
  assert.ok(detailsTag, '缺少 #routes-advanced details');
  assert.doesNotMatch(detailsTag, /\bopen\b/, '高级任务列表必须默认折叠');
  const advStart = settingsHtml.indexOf('id="routes-advanced"');
  const advEnd = settingsHtml.indexOf('</details>', advStart);
  assert.ok(advEnd > advStart, '缺少高级折叠闭合标签');
  assert.ok(settingsHtml.indexOf('id="route-list"', advStart) < advEnd, 'route-list 必须在高级折叠区内');
  // 旧配置横幅与二次确认区默认隐藏，绝不自动展开/触发。
  assert.match(settingsHtml, /<div id="legacy-routes-banner"[^>]*\bhidden\b/);
  assert.match(settingsHtml, /<div id="legacy-batch-confirm"[^>]*\bhidden\b/);
});

test('AI-41：映射说明按 docs/52 §4.11 更新为增量覆盖口径，向量检索仅服务器', () => {
  assert.match(settingsHtml, /默认只写需要覆盖的任务/);
  assert.match(settingsHtml, /未写任务继承默认\/服务器/);
  assert.match(settingsHtml, /仍可显式停用/);
  assert.match(settingsHtml, /向量检索只允许服务器执行/);
  // 「继承（不写行）」选项由 settings.js 动态生成。
  assert.match(settingsScript, /\['inherit', '继承（不写行）'\]/);
});

test('AI-41：不提供跨平台/批量清理红线入口（避免与 E-06 守卫冲突）', () => {
  assert.doesNotMatch(settingsHtml, /data-clear-all|id="clear-all"(?![-\w])/);
  assert.doesNotMatch(settingsScript, /clear-orphans-all|clear-all-profiles|clear-all-data/);
});

// ---------- 纯函数与轻量 DOM 夹具（vm 加载真实 settings.js） ----------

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
  const exportCode = `;globalThis.__ai41 = {
    buildMinimalPresetRoutes, collectExplicitRoutes, detectLegacyFullConfig, planLegacyBatch,
    describePresetImpact, routeBadgeState, routeIsEmbedding, routeSelfInherit, makeRouteRow,
    ROUTE_SELF_INHERIT_TASKS, LEGACY_FULL_MIN_ROWS, LEGACY_FULL_MIN_DISABLED,
    get routeLegacy() { return routeLegacy; }, set routeLegacy(v) { routeLegacy = v; },
    get routeRevision() { return routeRevision; }, set routeRevision(v) { routeRevision = v; },
    get routeRows() { return routeRows; }, set routeRows(v) { routeRows = v; }
  };`;
  vm.runInContext(settingsScript + exportCode, sandbox, { filename: 'settings.js' });
  return { api: sandbox.__ai41, elements, bridgeCalls, getElement };
}

// vm 上下文创建的数组/对象原型与外层不同，deepStrictEqual 会误报；统一 JSON 归一化。
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function fakeTypes(count = 68) {
  const special = new Set(['asr', 'tts', 'realtime', 'image_gen', 'embedding']);
  const types = [{ task_type: 'default', label: '默认模型' }];
  for (let i = 0; types.length < count; i += 1) {
    const taskType = i < special.size ? [...special][i] : `ordinary_${i}`;
    types.push({ task_type: taskType, label: taskType });
  }
  return types.slice(0, count);
}

test('AI-41 预设：全部跟随服务器生成空覆盖 routes:[]（Q10）', () => {
  const { api } = loadSettingsVm();
  assert.deepEqual(plain(api.buildMinimalPresetRoutes('server')), []);
});

test('AI-41 预设：仅写作与对话用本机只生成 default=desktop 最小显式行，不含 disabled 与 65 行', () => {
  const { api } = loadSettingsVm();
  const main = { providerId: 'provider-1', model: 'chat-model' };
  const rows = api.buildMinimalPresetRoutes('writing-local', { mainModel: main });
  assert.equal(rows.length, 1, '写作/对话预设必须只有 1 条最小显式行');
  assert.deepEqual(plain(rows[0]), {
    task_type: 'default',
    execution_location: 'desktop',
    provider_id: 'provider-1',
    model: 'chat-model',
    fallback_provider_id: null,
    fallback_model: ''
  });
  assert.ok(!rows.some((r) => r.execution_location === 'disabled'));
  // 未选主模型时不臆造行（UI 层会先提示选择）。
  assert.deepEqual(plain(api.buildMinimalPresetRoutes('writing-local', {})), []);
});

test('AI-41 预设：全部可用本机默认仍最小（default 行），特殊任务仅在显式选择时追加，embedding 永不追加', () => {
  const { api } = loadSettingsVm();
  const main = { providerId: 'p1', model: 'chat' };
  const minimal = api.buildMinimalPresetRoutes('all-local', { mainModel: main });
  assert.deepEqual(plain(minimal.map((r) => r.task_type)), ['default']);
  const withSpecial = api.buildMinimalPresetRoutes('all-local', {
    mainModel: main,
    specialDesktop: {
      asr: { providerId: 'p2', model: 'asr-model' },
      embedding: { providerId: 'p3', model: 'emb-model' },
      tts: { providerId: 'p4', model: 'tts-model' }
    }
  });
  assert.deepEqual(plain(withSpecial.map((r) => r.task_type)), ['default', 'asr', 'tts']);
  assert.ok(!withSpecial.some((r) => r.task_type === 'embedding'), 'embedding 禁止本机覆盖');
  assert.equal(api.routeIsEmbedding('embedding'), true);
  assert.equal(api.routeSelfInherit('image_gen'), true);
  assert.equal(api.routeSelfInherit('agent_chat'), false);
});

test('AI-41 影响数：服务器预设覆盖全部任务；本机预设说明 default 影响普通任务、特殊能力不回落', () => {
  const { api } = loadSettingsVm();
  const types = fakeTypes(68);
  const server = api.describePresetImpact('server', types, 0);
  assert.equal(server.explicit, 0);
  assert.equal(server.affected, 68);
  assert.match(server.note, /routes: \[\]/);
  const local = api.describePresetImpact('writing-local', types, 1);
  assert.equal(local.affected, 63, '68 项减去 5 个 self-inherit 特殊任务');
  assert.match(local.note, /63/);
  assert.match(local.note, /5 个特殊能力任务/);
});

test('AI-41 收集提交：继承行不提交；disabled 显式行保留；本机/服务器行解析模型；缺主模型报错', () => {
  const { api } = loadSettingsVm();
  const row = (taskType, location, extra = {}) => ({
    wrapper: { dataset: { taskType } },
    labelText: taskType,
    locationSelect: { value: location },
    primarySelect: { value: extra.primary ?? '' },
    fallbackSelect: { value: extra.fallback ?? '' }
  });
  const rows = [
    row('a_task', 'inherit'),
    row('b_task', 'disabled'),
    row('c_task', 'desktop', { primary: JSON.stringify({ providerId: 'p1', model: 'm1' }) }),
    row('d_task', 'server', {
      primary: JSON.stringify({ providerId: 'p2', model: 'sm' }),
      fallback: JSON.stringify({ providerId: 'p3', model: 'sf' })
    })
  ];
  const result = api.collectExplicitRoutes(rows);
  assert.equal(result.error, undefined);
  assert.deepEqual(plain(result.routes.map((r) => r.task_type)), ['b_task', 'c_task', 'd_task']);
  assert.equal(result.routes[0].execution_location, 'disabled');
  assert.equal(result.routes[0].provider_id, null);
  assert.equal(result.routes[0].model, '');
  assert.equal(result.routes[1].provider_id, 'p1');
  assert.equal(result.routes[2].fallback_provider_id, 'p3');
  const bad = api.collectExplicitRoutes([row('e_task', 'desktop')]);
  assert.match(bad.error, /请为任务「e_task」选择本机主模型/);
});

test('AI-41 旧全量配置检测：65/68 行含大段 disabled 命中；普通配置与少量停用不命中', () => {
  const { api } = loadSettingsVm();
  const disabled65 = Array.from({ length: 65 }, (_, i) => ({ task_type: `t${i}`, execution_location: 'disabled' }));
  const legacy65 = api.detectLegacyFullConfig(disabled65, fakeTypes(68));
  assert.equal(legacy65.isLegacy, true);
  assert.equal(legacy65.total, 65);
  assert.equal(legacy65.disabledCount, 65);
  assert.equal(legacy65.legacyTasks.length, 65);
  const mixed68 = [
    ...Array.from({ length: 60 }, (_, i) => ({ task_type: `d${i}`, execution_location: 'disabled' })),
    ...Array.from({ length: 8 }, (_, i) => ({ task_type: `x${i}`, execution_location: 'desktop' }))
  ];
  const legacy68 = api.detectLegacyFullConfig(mixed68, fakeTypes(68));
  assert.equal(legacy68.isLegacy, true);
  assert.equal(legacy68.disabledCount, 60);
  assert.equal(legacy68.otherCount, 8);
  assert.equal(api.detectLegacyFullConfig([], fakeTypes(68)).isLegacy, false);
  assert.equal(api.detectLegacyFullConfig(
    [{ task_type: 'default', execution_location: 'desktop' }], fakeTypes(68)
  ).isLegacy, false);
  const fewDisabled = Array.from({ length: 65 }, (_, i) => ({
    task_type: `t${i}`,
    execution_location: i < 5 ? 'disabled' : 'server'
  }));
  assert.equal(api.detectLegacyFullConfig(fewDisabled, fakeTypes(68)).isLegacy, false);
});

test('AI-41 旧配置批量继承计划只走 routes:[]（AI-10 无单行删除端点），计数如实', () => {
  const { api } = loadSettingsVm();
  const report = api.detectLegacyFullConfig(
    Array.from({ length: 65 }, (_, i) => ({ task_type: `t${i}`, execution_location: 'disabled' })),
    fakeTypes(68)
  );
  const plan = api.planLegacyBatch(report);
  assert.deepEqual(plain(plan.payload), []);
  assert.equal(plan.clearAll, true);
  assert.equal(plan.legacyCount, 65);
  assert.equal(plan.totalCount, 65);
  assert.equal(plan.otherCount, 0);
});

test('AI-41 来源徽标：旧 disabled 显示「已停用（旧配置）」，继承/本机/服务器各有徽标', () => {
  const { api } = loadSettingsVm();
  const legacy = { isLegacy: true };
  assert.equal(api.routeBadgeState('t', 'disabled', { execution_location: 'disabled' }, legacy).text, '已停用（旧配置）');
  assert.equal(api.routeBadgeState('t', 'disabled', { execution_location: 'disabled' }, null).text, '已停用');
  assert.equal(api.routeBadgeState('t', 'inherit', null, null).text, '继承默认/服务器');
  assert.equal(api.routeBadgeState('t', 'inherit', { execution_location: 'disabled' }, legacy).key, 'inherit-pending');
  assert.equal(api.routeBadgeState('t', 'desktop', { execution_location: 'desktop' }, null).text, '本机覆盖');
  assert.equal(api.routeBadgeState('t', 'server', null, null).text, '服务器覆盖（待保存）');
});

test('AI-41 makeRouteRow：默认继承、embedding 本机选项禁用、旧 disabled 行带旧配置徽标', () => {
  const { api } = loadSettingsVm();
  const embeddingRow = api.makeRouteRow({ task_type: 'embedding', label: '向量检索' }, null, null);
  assert.equal(embeddingRow.locationSelect.value, 'inherit');
  const desktopOption = embeddingRow.locationSelect.options.find((o) => o.value === 'desktop');
  assert.ok(desktopOption, 'embedding 仍保留本机选项展示');
  assert.equal(desktopOption.disabled, true, 'embedding 本机选项必须禁用');
  assert.match(desktopOption.text, /向量检索/);
  assert.equal(embeddingRow.badge.textContent, '继承默认/服务器');

  const legacyReport = api.detectLegacyFullConfig(
    Array.from({ length: 65 }, (_, i) => ({ task_type: `t${i}`, execution_location: 'disabled' })),
    fakeTypes(68)
  );
  const oldRow = api.makeRouteRow(
    { task_type: 't0', label: '旧任务' },
    { task_type: 't0', execution_location: 'disabled', provider_id: null, model: '' },
    legacyReport
  );
  assert.equal(oldRow.locationSelect.value, 'disabled');
  assert.match(oldRow.badge.textContent, /已停用（旧配置）/);
});

test('AI-41 旧 65/68 行兼容保存：显式 disabled 行仍可被 collect 提交（不被默认继承吞掉）', () => {
  const { api } = loadSettingsVm();
  const rows = Array.from({ length: 65 }, (_, i) => ({
    wrapper: { dataset: { taskType: `legacy_${i}` } },
    labelText: `legacy_${i}`,
    locationSelect: { value: 'disabled' },
    primarySelect: { value: '' },
    fallbackSelect: { value: '' }
  }));
  const result = api.collectExplicitRoutes(rows);
  assert.equal(result.error, undefined);
  assert.equal(result.routes.length, 65);
  assert.ok(result.routes.every((r) => r.execution_location === 'disabled'));
});

// ---------- 点击级接线（vm 夹具缓存的元素监听器） ----------

test('AI-41 批量改为继承：首次点击只展开清单，二次确认才 saveRoutes([])，且非加载即触发', async () => {
  const { api, getElement, bridgeCalls } = loadSettingsVm();
  api.routeRevision = 3;
  api.routeLegacy = api.detectLegacyFullConfig(
    Array.from({ length: 65 }, (_, i) => ({ task_type: `t${i}`, execution_location: 'disabled' })),
    fakeTypes(68)
  );
  // 渲染横幅（真实 loadRoutes 走不通夹具数据，直接模拟点击接线）。
  getElement('legacy-batch-confirm').hidden = true;
  getElement('batch-inherit-legacy-routes').click();
  assert.equal(getElement('legacy-batch-confirm').hidden, false, '首次点击必须展开二次确认区');
  assert.match(getElement('legacy-batch-list').textContent, /65 个旧停用任务/);
  assert.equal(bridgeCalls.filter((c) => c[0] === 'saveRoutes').length, 0, '首次点击不得提交');

  getElement('confirm-batch-inherit-routes').click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const saveCall = bridgeCalls.find((c) => c[0] === 'saveRoutes');
  assert.ok(saveCall, '二次确认后必须调用 saveRoutes');
  assert.deepEqual(plain(saveCall[1][0]), { routes: [], expectedRevision: 3 });
});

test('AI-41 清除全部覆盖按钮发送 routes:[]（Q10）', async () => {
  const { getElement, bridgeCalls } = loadSettingsVm();
  getElement('clear-routes-overrides').click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const saveCall = bridgeCalls.find((c) => c[0] === 'saveRoutes');
  assert.ok(saveCall);
  assert.deepEqual(plain(saveCall[1][0].routes), []);
});

// ---------- 保留既有行为的源码守卫 ----------

test('AI-41：reportLocalState 未保存守卫、重新认证、applyMode、草稿版本与 422/409 分类保留', () => {
  assert.match(settingsScript, /settingsApi\.reportLocalState\(\{\s*dirty,\s*busy: activeOperations > 0 \|\| externalBusy\s*\}\)/);
  assert.match(settingsScript, /重新认证已过期（有效期 5 分钟）/);
  assert.match(settingsScript, /无法读取任务映射/);
  assert.match(settingsScript, /routes-reauth'\)\.addEventListener\('click', \(\) => \{\s*guideToReauth/);
  // 草稿/线上版本提示与 revision 透传。
  assert.match(settingsScript, /has_draft/);
  assert.match(settingsScript, /draft_revision/);
  assert.match(settingsScript, /policy_revision/);
  assert.match(settingsScript, /expectedRevision: routeRevision/);
  // 应用模式/切回服务器逻辑不被改写。
  assert.match(settingsScript, /settingsApi\.applyMode\(mode\)/);
  assert.match(settingsScript, /已取消。/);
  // 409 版本冲突与 422 校验分类。
  assert.match(settingsScript, /desktop_route_stale/);
  assert.match(settingsScript, /status === 409/);
  assert.match(settingsScript, /status === 422/);
  assert.match(settingsScript, /任务映射版本冲突/);
  assert.match(settingsScript, /任务映射校验未通过/);
  // 保存成功文案前缀被 E2E 依赖（toContain 本机映射草稿已保存）。
  assert.match(settingsScript, /本机映射草稿已保存/);
  // 仍只走固定 IPC 桥，不直接发 HTTP。
  assert.doesNotMatch(settingsScript, /\bfetch\s*\(/);
  assert.doesNotMatch(settingsScript, /XMLHttpRequest/);
});

test('AI-41：旧全量配置横幅与批量按钮为显式二次确认，渲染函数不自动保存', () => {
  const renderFn = settingsScript.match(/function renderLegacyBanner\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(renderFn, '缺少 renderLegacyBanner');
  assert.doesNotMatch(renderFn, /saveRoutes\(/, '横幅渲染不得自动提交');
  const batchHandler = settingsScript.match(
    /getElementById\('batch-inherit-legacy-routes'\)\?\.addEventListener\('click', \(\) => \{[\s\S]*?\n  \}\);/
  )?.[0];
  assert.ok(batchHandler, '缺少批量按钮点击处理');
  assert.match(batchHandler, /box\.hidden = false/);
  const confirmHandler = settingsScript.match(
    /getElementById\('confirm-batch-inherit-routes'\)\?\.addEventListener\('click', async \(\) => \{[\s\S]*?\n  \}\);/
  )?.[0];
  assert.ok(confirmHandler, '缺少二次确认处理');
  assert.match(confirmHandler, /plan\.payload/);
  assert.match(confirmHandler, /saveRoutes\(/);
});

test('AI-41：样式包含徽标/横幅/预设/折叠且沿用主题变量，不引入硬编码换色', () => {
  for (const selector of [
    '.route-preset-grid', '.route-source-badge',
    '.route-source-badge[data-source="legacy-disabled"]',
    '.route-legacy-banner', '.route-batch-confirm', '.route-advanced', '.route-item-head'
  ]) {
    assert.ok(settingsCss.includes(selector), `缺少样式 ${selector}`);
  }
  assert.match(settingsCss, /var\(--accent\)/);
  assert.match(settingsCss, /var\(--danger\)/);
  assert.match(settingsCss, /var\(--border\)/);
});
