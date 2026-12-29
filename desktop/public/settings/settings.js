const origin = document.getElementById('origin');
const connectionState = document.getElementById('connection-state');
const version = document.getElementById('version');
const aiStatus = document.getElementById('ai-status');
const account = document.getElementById('account');
const reauthState = document.getElementById('reauth-state');
const storageState = document.getElementById('storage-state');
const deviceState = document.getElementById('device-state');
const channelState = document.getElementById('channel-state');
const actionStatus = document.getElementById('action-status');
const modelSelect = document.getElementById('model-select');
const modelName = document.getElementById('model-name');
const baseUrl = document.getElementById('base-url');
const proxyMode = document.getElementById('model-proxy-mode');
const proxyUrl = document.getElementById('model-proxy-url');
const proxyUsername = document.getElementById('model-proxy-username');
const proxyPassword = document.getElementById('model-proxy-password');
const proxyAuthState = document.getElementById('proxy-auth-state');
const modelNames = document.getElementById('model-names');
const allowedImageHosts = document.getElementById('allowed-image-hosts');
const apiKey = document.getElementById('api-key');
const keyState = document.getElementById('key-state');
const deleteModelButton = document.getElementById('delete-model');
const modelsById = new Map();
const routeList = document.getElementById('route-list');
const testModel = document.getElementById('test-model');
const settingsTabs = Array.from(document.querySelectorAll('[data-settings-tab]'));
const settingsPanels = Array.from(document.querySelectorAll('[data-settings-panel]'));
const platformBrowserState = document.getElementById('platform-browser-state');
const platformBrowserChecked = document.getElementById('platform-browser-checked');
const platformBrowserStatus = document.getElementById('platform-browser-status');
const platformLoginAccount = document.getElementById('platform-login-account');
const platformLoginStart = document.getElementById('platform-login-start');
const platformLoginStatus = document.getElementById('platform-login-status');
let routeTypes = [];
let serverModels = [];
let desktopModels = [];
let routeRevision = 0;
let routeRows = [];
// AI-41（C02）：routeBaseline 为最近一次加载的服务端/草稿显式行；routeLegacy 为旧全量配置检测结果。
let routeBaseline = new Map();
let routeLegacy = createEmptyLegacyReport();
let routePreset = 'server';
let currentDeviceId = '';
// AI-42（C03）：自检目标列表（来自 getModels 本地配置，含 configRevision）与最近一次轮询结果。
// 仅保存在页面内存，不写配置存储；不记录密钥与模型输入输出，只保存探针 ok/摘要。
let selftestTargets = [];
const selftestRecords = new Map();
let selftestBusy = false;
let batchSelfTestRunning = false;
let activeSelfTestToken = null;

// AI-43（C04）：顶部前置条件清单 + 模式条的只读汇总状态。
// 数据全部来自既有 getInfo / getRoutes / getPolicy（settings:get-policy IPC 已存在），
// 不新增 IPC、不新造权限判断；静态设置窗桥未暴露 is_system_admin/admin_override，
// 因此本窗不渲染系统管理入口（字段缺口见 docs/53 §4.30 交付报告）。
let readinessPolicy = null;
let lastClientState = null;
let lastDesktopRoutes = null;
const readinessBar = document.getElementById('ai-readiness-bar');
const readinessModePill = document.getElementById('readiness-mode-pill');
const readinessGlobalValue = document.getElementById('readiness-global-value');
const readinessGlobalHint = document.getElementById('readiness-global-hint');
const readinessPolicyValue = document.getElementById('readiness-policy-value');
const readinessPolicyHint = document.getElementById('readiness-policy-hint');
const readinessPolicyAction = document.getElementById('readiness-policy-action');
const readinessReauthValue = document.getElementById('readiness-reauth-value');
const readinessReauthHint = document.getElementById('readiness-reauth-hint');
const readinessReauthAction = document.getElementById('readiness-reauth-action');
const readinessChannelValue = document.getElementById('readiness-channel-value');
const readinessChannelHint = document.getElementById('readiness-channel-hint');
const readinessChannelAction = document.getElementById('readiness-channel-action');
const readinessModeValue = document.getElementById('readiness-mode-value');
const readinessModeHint = document.getElementById('readiness-mode-hint');
const readinessModeAction = document.getElementById('readiness-mode-action');
const readinessVersions = document.getElementById('readiness-versions');

const embeddedPanel = new URL(location.href).pathname.match(/^\/embedded\/(connection|ai|account-device|diagnostics|devices)$/)?.[1] ?? null;
// DEV-DC01-R3：devices 面板由渲染器设置宿主（LocalDevices.tsx）渲染，原生 HTML 无对应面板。
const activePanelNames = embeddedPanel === 'ai' ? ['models', 'selftest', 'routes']
  : embeddedPanel === 'account-device' ? ['account']
    : embeddedPanel === 'diagnostics' ? ['diagnostics']
      : embeddedPanel === 'connection' ? ['connection']
        : embeddedPanel === 'devices' ? [] : [];
let activeOperations = 0;
let panelBaselines = new Map();
let dirty = false;
let externalBusy = false;

function currentPanelValues(name) {
  const panel = document.querySelector(`[data-settings-panel="${name}"]`);
  if (!panel) return new Map();
  return new Map(Array.from(panel.querySelectorAll('input:not(:disabled), select:not(:disabled), textarea:not(:disabled)'))
    .filter((control) => control.type !== 'hidden' && control.id !== 'test-model')
    .map((control, index) => {
      const row = control.closest('[data-task-type]');
      // AI-41：任务映射行的下拉在启用/禁用时会改变参与序列化的控件下标，优先用稳定 fieldKey，
      // 避免展开/切换某一行后其余行被误判为未保存。
      const key = control.dataset.fieldKey || control.id || `${row?.dataset.taskType ?? name}:${index}`;
      const value = control.type === 'checkbox' ? String(control.checked) : control.value;
      return [key, value];
    }));
}

function updateLocalState() {
  if (embeddedPanel) {
    dirty = activePanelNames.some((name) => {
      const baseline = panelBaselines.get(name);
      if (!baseline) return false;
      const current = currentPanelValues(name);
      return current.size !== baseline.size || Array.from(current).some(([key, value]) => baseline.get(key) !== value);
    });
    settingsApi.reportLocalState({ dirty, busy: activeOperations > 0 || externalBusy });
  }
}

function savePanelBaseline(name) {
  panelBaselines.set(name, currentPanelValues(name));
  updateLocalState();
}

const busyMethods = new Set([
  'getInfo', 'getModels', 'getDevices', 'getRoutes', 'platformBrowser', 'platformCommand',
  'startModelTest', 'getModelTest', 'applyMode', 'reauthenticate', 'clearAccountData',
  'saveModel', 'deleteModel', 'connectAI', 'disconnectAI', 'retryBusinessPage', 'openLoginPage',
  'exportDiagnostics', 'revokeDevice'
]);
const desktopSettingsBridge = window.opsDesktopSettings;
const settingsApi = new Proxy({}, {
  get(_target, property) {
    const value = desktopSettingsBridge[property];
    if (typeof value !== 'function') return value;
    const invoke = (...args) => value.apply(desktopSettingsBridge, args);
    if (!busyMethods.has(property)) return invoke;
    return (...args) => {
      activeOperations += 1;
      updateLocalState();
      let result;
      try { result = invoke(...args); }
      catch (error) { activeOperations -= 1; updateLocalState(); throw error; }
      return Promise.resolve(result).finally(() => { activeOperations -= 1; updateLocalState(); });
    };
  }
});

if (embeddedPanel) {
  document.body.classList.add('embedded-settings');
  document.body.dataset.embeddedPanel = embeddedPanel;
  const content = document.getElementById('settings-content');
  content.inert = true;
  settingsPanels.forEach((panel) => { panel.hidden = !activePanelNames.includes(panel.dataset.settingsPanel); });
  const heading = document.querySelector(`[data-settings-panel="${activePanelNames[0]}"] > h2`);
  if (heading) { heading.tabIndex = -1; }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !document.getElementById('platform-login-dialog').open) {
      event.preventDefault();
      window.location.href = 'ops-desktop://ui/settings/close';
    }
  }, true);
}

for (const eventName of ['input', 'change', 'click']) {
  document.addEventListener(eventName, () => queueMicrotask(updateLocalState));
}
document.addEventListener('ops-local-settings-busy', (event) => {
  externalBusy = Boolean(event.detail?.busy);
  updateLocalState();
});

function activateSettingsTab(name, moveFocus = false) {
  settingsTabs.forEach((tab) => {
    const active = tab.dataset.settingsTab === name;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active && moveFocus) tab.focus();
  });
  settingsPanels.forEach((panel) => {
    panel.hidden = panel.dataset.settingsPanel !== name;
  });
}

for (const tab of settingsTabs) {
  tab.addEventListener('click', () => activateSettingsTab(tab.dataset.settingsTab));
}

document.querySelector('.settings-nav').addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const current = settingsTabs.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0
    : event.key === 'End' ? settingsTabs.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + settingsTabs.length) % settingsTabs.length;
  activateSettingsTab(settingsTabs[next].dataset.settingsTab, true);
});

function setStatus(message) {
  actionStatus.textContent = message;
}

function userFacingError(error, fallback) {
  const message = error instanceof Error ? error.message : fallback;
  return message.replace(/^(?:Error invoking remote method '[^']+': )?(?:Error|DesktopAPIError): /, '');
}

// 重新认证过期有两条来源，文案不同但用户要做的事一样：
//   1) 服务端 requireReauth 返回 403 reauth_required →「这是敏感操作，请先输入登录密码确认」；
//   2) 客户端 ensureDevice 在本地先拦（还没发请求）→「请先在本窗口完成密码重新认证，再创建本机设备。」
// 两条都必须识别，否则界面会把第 2 种当成未知故障直接回显原始错误。
// （auth.go 的 reauthWindow 只有 5 分钟，打开设置页时通常已经过期，所以这是常态不是故障。）
const REAUTH_HINTS = [
  '这是敏感操作，请先输入登录密码确认',
  '请先在本窗口完成密码重新认证'
];
const REAUTH_HINT = REAUTH_HINTS[0];
const REAUTH_ACTION_TEXT = '去「账号与设备」重新认证';

function isReauthRequired(error) {
  const message = userFacingError(error, '');
  return REAUTH_HINTS.some((hint) => message.includes(hint));
}

// 服务端版本旧时该路由不存在，客户端拿到的是 HTTP 404。
// 这与网络故障的处理方式完全不同：不该让用户去查网络或重装客户端。
function isEndpointMissing(error) {
  return /HTTP 404/.test(userFacingError(error, ''));
}

// guideToReauth 切到账号页并把焦点放到密码框，用户不需要自己找入口。
function guideToReauth(focusTarget) {
  activateSettingsTab('account');
  const password = document.getElementById('password');
  if (password) password.focus();
  if (focusTarget) {
    focusTarget.textContent = `${REAUTH_HINT}。已切到「账号与设备」，请输入当前账号密码。`;
  }
}

function getSelectedModel() {
  return modelsById.get(modelSelect.value);
}

function clearModelForm() {
  modelSelect.value = '';
  modelName.value = '';
  baseUrl.value = '';
  proxyMode.value = 'direct';
  proxyUrl.value = '';
  proxyUsername.value = '';
  proxyPassword.value = '';
  proxyAuthState.textContent = '';
  modelNames.value = '';
  allowedImageHosts.value = '';
  apiKey.value = '';
  keyState.textContent = '';
  deleteModelButton.hidden = true;
  syncProxyFields();
}

function syncProxyFields() {
  let loopback = false;
  try {
    const host = new URL(baseUrl.value).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    loopback = host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch {}
  if (loopback) proxyMode.value = 'direct';
  proxyMode.disabled = loopback;
  const manual = !loopback && proxyMode.value === 'manual';
  proxyUrl.disabled = !manual;
  proxyUsername.disabled = !manual;
  proxyPassword.disabled = !manual;
}

function renderModels(models) {
  modelsById.clear();
  modelSelect.replaceChildren(new Option('新建配置…', ''));
  for (const model of models) {
    modelsById.set(model.providerId, model);
    const option = new Option(
      `${model.name} · ${model.hasKey ? model.keyMask : '无密钥'} · rev ${model.configRevision}`,
      model.providerId
    );
    modelSelect.add(option);
  }
}

async function loadInfo() {
  try {
    const info = await settingsApi.getInfo();
    origin.textContent = info.apiOrigin;
    connectionState.textContent = {
      online: '已打开业务页面',
      offline: '线上服务不可达',
      unknown: '等待连接'
    }[info.connectionState];
    version.textContent = info.appVersion;
    const clientVersion = document.getElementById('about-client-version');
    const serviceVersion = document.getElementById('about-service-version');
    const serviceMode = document.getElementById('about-service-mode');
    const dataSize = document.getElementById('about-data-size');
    if (clientVersion) clientVersion.textContent = info.appVersion;
    if (serviceVersion) serviceVersion.textContent = info.systemInfo?.version ?? '当前无法读取';
    if (serviceMode) serviceMode.textContent = info.systemInfo ? (info.systemInfo.dev ? '本地开发' : '生产') : '当前无法读取';
    if (dataSize) dataSize.textContent = info.systemInfo ? `${(info.systemInfo.dataBytes / 1024 / 1024).toFixed(1)} MB` : '当前无法读取';
    aiStatus.textContent = info.aiStatus;
    const state = info.clientState;
    currentDeviceId = state.localConfigAvailable ? state.deviceId : '';
    document.getElementById('current-mode').textContent = `当前模式：${state.mode === 'desktop' ? '此客户端 AI' : '服务器 AI'}（路由版本 ${state.routeRevision}）${state.localConfigAvailable ? '' : '；本机配置文件无法读取，暂不可更改'}`;
    document.getElementById('mode-select').value = state.mode;
    document.getElementById('mode-select').disabled = !state.localConfigAvailable;
    document.getElementById('apply-mode').disabled = !state.localConfigAvailable;
    account.textContent = state.signedIn
      ? `${state.username} · ${state.workspaceName}`
      : '未登录；请先打开线上业务页登录';
    document.getElementById('clear-account-data').disabled = !state.signedIn || !state.localConfigAvailable;
    reauthState.textContent = state.signedIn
      ? state.reauthRequired ? '需要重新认证' : '已认证'
      : '尚未登录';
    storageState.textContent = state.storageAvailable ? '可用（系统加密）' : '不可用；不会保存密钥';
    deviceState.textContent = state.deviceRegistered === null ? '本机配置文件无法读取' : state.deviceRegistered ? '已注册' : '尚未注册';
    channelState.textContent = state.channelMessage;
    lastClientState = state;
    renderReadiness();
    setStatus(state.localConfigAvailable ? '' : '在线账号和工作区已读取；本机配置文件无法读取，模型、设备和模式修改已停用。');
  } catch (error) {
    const unavailable = '暂时无法读取';
    currentDeviceId = '';
    lastClientState = null;
    renderReadiness();
    [origin, connectionState, version, aiStatus, account, reauthState, storageState, deviceState, channelState,
      document.getElementById('about-client-version'), document.getElementById('about-service-version'),
      document.getElementById('about-service-mode'), document.getElementById('about-data-size')]
      .forEach((element) => { if (element) element.textContent = unavailable; });
    document.getElementById('mode-select').disabled = true;
    document.getElementById('apply-mode').disabled = true;
    document.getElementById('current-mode').textContent = '当前客户端状态暂时无法读取';
    document.getElementById('clear-account-data').disabled = true;
    setStatus(userFacingError(error, '无法读取客户端信息。请检查主窗口连接后重新打开此设置分类。'));
  }
}

// ===== AI-43（C04）顶部前置条件清单 + 模式条 =====
// 只读汇总：全局开关/工作区策略来自既有 settings:get-policy（getPolicy），认证/通道/模式来自
// getInfo().clientState，草稿/线上版本来自 getRoutes().desktopRoutes；不改变任何既有拦截与错误码。
function normalizeReadinessPolicy(result) {
  if (!result || typeof result !== 'object') return { status: 'unknown' };
  const policy = result.policy && typeof result.policy === 'object' ? result.policy : null;
  return {
    status: 'ok',
    globalEnabled: typeof result.global_enabled === 'boolean' ? result.global_enabled : null,
    policyEnabled: policy && typeof policy.enabled === 'boolean' ? policy.enabled : null,
    authorizationRevision: policy && Number.isFinite(policy.authorization_revision) ? policy.authorization_revision : null,
    denied: false
  };
}

function isDesktopAiForbidden(error) {
  return /desktop_ai_forbidden|系统管理员代访问工作区/.test(userFacingError(error, ''));
}

async function loadReadiness() {
  try {
    readinessPolicy = normalizeReadinessPolicy(await settingsApi.getPolicy());
  } catch (error) {
    readinessPolicy = {
      status: 'error',
      denied: isDesktopAiForbidden(error),
      message: userFacingError(error, '无法读取桌面 AI 策略')
    };
  }
  renderReadiness();
}

function setReadinessDot(key, state) {
  const dot = readinessBar?.querySelector(`[data-readiness-dot="${key}"]`);
  if (dot) dot.dataset.state = state;
  const item = readinessBar?.querySelector(`[data-readiness="${key}"]`);
  if (item) item.dataset.state = state;
}

function renderReadiness() {
  if (!readinessBar) return;
  // 嵌入「账号与设备 / 诊断」面板时不展示 AI 就绪条（由宿主独立承载）；ai/connection 嵌入与独立窗展示。
  readinessBar.hidden = embeddedPanel === 'account-device' || embeddedPanel === 'diagnostics';

  const state = lastClientState;
  const policy = readinessPolicy;
  const routes = lastDesktopRoutes;
  // 策略就地动作只在能到达「任务映射」面板的形态展示（独立窗或 ai 嵌入）；connection 嵌入不越界切面板。
  const policyReachable = !embeddedPanel || embeddedPanel === 'ai';

  // 1) 服务端全局开关（静态桥无 is_system_admin 身份字段：本窗不渲染系统管理按钮，仅给准确处理提示）。
  let globalState = 'unknown';
  let globalValue = '读取中…';
  let globalHint = '正在读取服务端全局开关…';
  if (policy?.status === 'error') {
    if (policy.denied) {
      globalState = 'bad';
      globalValue = '代访只读';
      globalHint = '系统管理员代访问工作区时不能使用桌面 AI；全局开关与策略需由对应工作区管理员或系统管理员处理。';
    } else {
      globalState = 'unknown';
      globalValue = '暂时无法读取';
      globalHint = policy.message || '策略读取失败，可稍后重新打开本窗口刷新。';
    }
  } else if (policy?.status === 'ok') {
    if (policy.globalEnabled === true) {
      globalState = 'ok';
      globalValue = '已开启';
      globalHint = '服务端全局开关已开启。';
    } else if (policy.globalEnabled === false) {
      globalState = 'bad';
      globalValue = '未开启';
      globalHint = '需系统管理员在业务页面「设置 → 系统管理」启用服务端全局开关；本本机设置窗不提供系统管理入口。';
    } else {
      globalState = 'unknown';
      globalValue = '状态未知';
      globalHint = '当前客户端未返回全局开关字段，请更新桌面客户端或在业务页面「AI 接入 → 工作区策略」查看。';
    }
  }
  setReadinessDot('global', globalState);
  readinessGlobalValue.textContent = globalValue;
  readinessGlobalHint.textContent = globalHint;

  // 2) 工作区策略 + 授权版本。
  let policyState = 'unknown';
  let policyValue = '读取中…';
  let policyHint = '正在读取工作区策略…';
  let policyActionVisible = false;
  if (policy?.status === 'error' && policy.denied) {
    policyState = 'bad';
    policyValue = '代访只读';
    policyHint = '系统管理员代访问工作区时不能读取或修改桌面 AI 策略。';
  } else if (policy?.status === 'ok') {
    const rev = policy.authorizationRevision ?? '—';
    if (policy.policyEnabled === true) {
      policyState = 'ok';
      policyValue = `已启用（授权版本 r${rev}）`;
      policyHint = '工作区策略允许使用本机 AI；成员端点范围以业务页面策略为准。';
    } else if (policy.policyEnabled === false) {
      policyState = 'warn';
      policyValue = '未启用';
      policyHint = '请工作区所有者在业务页面「设置 → AI 接入 → 工作区策略」开启；开启后再配置任务映射与本机模式。';
      policyActionVisible = policyReachable;
    } else {
      policyState = 'unknown';
      policyValue = '字段缺失';
      policyHint = '当前客户端未返回工作区策略字段，请更新桌面客户端后重试。';
    }
  }
  setReadinessDot('policy', policyState);
  readinessPolicyValue.textContent = policyValue;
  readinessPolicyHint.textContent = policyHint;
  readinessPolicyAction.hidden = !policyActionVisible;

  // 3) 重新认证（5 分钟窗口）。
  let reauthState = 'unknown';
  let reauthValue = '读取中…';
  let reauthHint = '正在读取认证状态…';
  let reauthActionVisible = false;
  if (!state) {
    reauthState = 'unknown';
    reauthValue = '状态未知';
    reauthHint = '本机客户端状态尚未读取完成。';
  } else if (!state.signedIn) {
    reauthState = 'unknown';
    reauthValue = '未登录';
    reauthHint = '请先在业务页面登录账号；登录后再完成敏感操作认证。';
  } else if (state.reauthRequired) {
    reauthState = 'bad';
    reauthValue = '需要重新认证';
    reauthHint = '敏感操作需在重新认证有效期（5 分钟）内输入登录密码；点击右侧按钮前往「账号与设备」。';
    reauthActionVisible = true;
  } else {
    reauthState = 'ok';
    reauthValue = '已认证';
    reauthHint = '认证状态有效；重新认证窗口为 5 分钟，过期后任务映射保存会再次要求认证。';
  }
  setReadinessDot('reauth', reauthState);
  readinessReauthValue.textContent = reauthValue;
  readinessReauthHint.textContent = reauthHint;
  readinessReauthAction.hidden = !reauthActionVisible;

  // 4) 本机通道。
  let channelStateUi = 'unknown';
  let channelValue = '读取中…';
  let channelHint = '正在读取通道状态…';
  let channelActionVisible = false;
  const channel = state?.channelState;
  if (!state) {
    channelStateUi = 'unknown';
    channelValue = '状态未知';
    channelHint = '本机客户端状态尚未读取完成。';
  } else if (channel === 'ready') {
    channelStateUi = 'ok';
    channelValue = '通道已连接';
    channelHint = state.channelMessage || 'WSS 通道正常；通道连接不会发起计费模型请求。';
  } else if (channel === 'connecting') {
    channelStateUi = 'warn';
    channelValue = '连接中';
    channelHint = state.channelMessage || '正在建立 WSS 通道…';
  } else if (channel === 'error') {
    channelStateUi = 'bad';
    channelValue = '通道异常';
    channelHint = state.channelMessage || '通道连接失败，可重新连接；仍失败请查看「诊断与支持」。';
    channelActionVisible = true;
  } else if (channel === 'disconnected') {
    channelStateUi = 'warn';
    channelValue = '未连接';
    channelHint = state.channelMessage || '通道未连接；连接后才能使用本机模型与任务映射。';
    channelActionVisible = true;
  } else {
    channelStateUi = 'unknown';
    channelValue = '状态未知';
    channelHint = '当前客户端未返回通道状态字段。';
  }
  setReadinessDot('channel', channelStateUi);
  readinessChannelValue.textContent = channelValue;
  readinessChannelHint.textContent = channelHint;
  readinessChannelAction.hidden = !channelActionVisible;

  // 5) 当前执行模式 + 草稿/线上/授权版本。
  let modeStateUi = 'unknown';
  let modeValue = '读取中…';
  let modeHint = '正在读取执行模式…';
  let modeActionVisible = false;
  let pillState = 'unknown';
  let pillText = '模式读取中…';
  if (!state) {
    modeStateUi = 'unknown';
    modeValue = '状态未知';
    modeHint = '本机客户端状态尚未读取完成。';
  } else if (!state.localConfigAvailable) {
    modeStateUi = 'bad';
    modeValue = '本机配置不可读';
    modeHint = '本机配置文件无法读取，模式切换已停用；请检查本机存储权限后重开设置窗。';
    pillState = 'bad';
    pillText = '本机配置不可读';
  } else {
    const modeLabel = state.mode === 'desktop' ? '此电脑 AI' : '服务器 AI';
    const hasDraft = routes?.has_draft === true;
    modeValue = `${modeLabel} · 路由版本 ${state.routeRevision ?? '—'}`;
    if (hasDraft) {
      modeStateUi = 'warn';
      pillState = 'warn';
      pillText = `${modeLabel} · 有未应用草稿`;
      modeHint = `存在未应用的本机映射草稿（草稿版本 ${routes.draft_revision ?? '—'}，线上版本 ${routes.policy_revision ?? '—'}）；点击「应用模式」走原有校验并在业务页重载后生效。`;
    } else if (state.mode === 'desktop') {
      modeStateUi = 'ok';
      pillState = 'ok';
      pillText = '此电脑 AI · 已应用';
      modeHint = '当前请求路由模式为此电脑 AI；任务映射以已保存的线上版本为准，切换前请先保存草稿。';
    } else {
      modeStateUi = 'ok';
      pillState = 'ok';
      pillText = '服务器 AI（默认）';
      modeHint = '当前为服务器 AI（默认）；切换到「此客户端 AI」前请先在任务映射保存草稿。';
    }
    modeActionVisible = true;
  }
  setReadinessDot('mode', modeStateUi);
  readinessModeValue.textContent = modeValue;
  readinessModeHint.textContent = modeHint;
  readinessModeAction.hidden = !modeActionVisible;
  readinessModePill.dataset.state = pillState;
  readinessModePill.textContent = pillText;

  const authRevisionText = policy?.authorizationRevision ?? '—';
  const onlineRevisionText = routes ? (routes.policy_revision ?? '—') : '—';
  const draftRevisionText = !routes
    ? '—（任务映射加载后显示）'
    : routes.has_draft ? (routes.draft_revision ?? '—') : '无草稿';
  readinessVersions.textContent = `授权版本 ${authRevisionText} · 线上路由版本 ${onlineRevisionText} · 草稿版本 ${draftRevisionText}`;
}

async function loadModels() {
  try {
    const models = await settingsApi.getModels();
    renderModels(models);
    renderTestModels(models);
  } catch (error) {
    renderModels([]);
    renderTestModels([]);
    setStatus(userFacingError(error, '无法读取本机模型配置。'));
  }
}

function renderTestModels(models) {
  testModel.replaceChildren(new Option('请选择模型', ''));
  // AI-42：同步维护每模型徽标列表的目标（providerId + model + 当前 configRevision）。
  selftestTargets = [];
  for (const model of models) {
    for (const name of model.models) {
      const key = JSON.stringify({ providerId: model.providerId, model: name });
      testModel.add(new Option(`${model.name} · ${name}`, key));
      selftestTargets.push({
        providerId: model.providerId,
        model: name,
        providerName: model.name,
        configRevision: Number.isFinite(model.configRevision) ? model.configRevision : null,
        // 前向兼容：若后续 IPC/接口在模型对象上 additive 返回 detail/capabilities，直接可读。
        capabilities: model.capabilities ?? model.detail ?? null
      });
    }
  }
  renderSelfTestBadgeList();
  refreshSelfTestActions();
}

// ===== AI-42（C03）统一能力徽标解析 / 串行队列 / 批量测试（纯函数 + DOM 接线） =====
//
// 数据来源（不新增后端接口、不改 IPC/desktop/src）：
//   1) GET /desktop/model-tests/{id} 轮询结果：results[]（text/json/tools/vision/image_gen）
//      + 顶层 ok/status/stage/config_revision（AI-08 后服务端 detail 同构 probes/derived + 旧 5 布尔）；
//   2) 兼容未来 additive 的 model.capabilities / model.detail（统一 detail：derived/probes）；
//   3) 旧版顶层 5 布尔 text_ok/json_ok/tools_ok/vision_ok/image_gen_ok 回退；旧数据无 detail 不崩。
// 判定口径不变：桌面核心通过 = text && json（服务端 desktopSelfTestCoreOK）；
// tools/vision/image_gen 仅作能力标记，失败显示「不可用」，不改变自检通过状态。
const SELFTEST_CAPABILITY_KEYS = [
  { key: 'text', field: 'text_ok', label: '文本', core: true },
  { key: 'json', field: 'json_ok', label: 'JSON', core: true },
  { key: 'tools', field: 'tools_ok', label: '工具', core: false },
  { key: 'vision', field: 'vision_ok', label: '看图', core: false },
  { key: 'image_gen', field: 'image_gen_ok', label: '出图', core: false }
];
const SELFTEST_POLL_INTERVAL_MS = 1000;
const SELFTEST_POLL_MAX_ATTEMPTS = 120;
const SELFTEST_STALE_TEXT = '结果已过期';
const SELFTEST_CANCELLED = 'selftest-cancelled';

function asPlainObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* 非 JSON 文本（如旧 detail 字符串）按无结构化数据处理 */ }
  }
  return null;
}

function probeBoolFromList(list, key) {
  if (!Array.isArray(list)) return undefined;
  const hit = list.find((item) => item && (item.key === key || item.probe === key));
  if (!hit) return undefined;
  if (typeof hit.ok === 'boolean') return hit.ok;
  if (typeof hit.passed === 'boolean') return hit.passed;
  return undefined;
}

// parseCapabilityDetail 把三种形状归一化为 5 徽标状态：
//   新 detail {derived, probes, criteria, tested_at, 顶层5布尔}
//   轮询结果 {results:[{key,ok}], ok, status, config_revision}
//   旧数据 {text_ok,...} 或空对象/null/坏 JSON。
function parseCapabilityDetail(input) {
  const untestedBadges = () => SELFTEST_CAPABILITY_KEYS.map((cap) => ({
    key: cap.key, label: cap.label, core: cap.core, state: 'untested', value: null
  }));
  const obj = asPlainObject(input);
  if (!obj) {
    return { hasData: false, source: 'none', revision: null, coreOk: null, testedAt: null, badges: untestedBadges() };
  }
  const derived = asPlainObject(obj.derived);
  const probeList = Array.isArray(obj.probes) ? obj.probes
    : Array.isArray(obj.results) ? obj.results : null;
  const badges = SELFTEST_CAPABILITY_KEYS.map((cap) => {
    let value;
    if (typeof obj[cap.field] === 'boolean') value = obj[cap.field];
    else if (derived && typeof derived[cap.field] === 'boolean') value = derived[cap.field];
    else if (probeList) value = probeBoolFromList(probeList, cap.key);
    // 核心项（文本/JSON）失败 = 未通过；能力标记项（工具/看图/出图）失败 = 不可用。
    const state = value === undefined ? 'untested' : value ? 'pass' : (cap.core ? 'fail' : 'unavailable');
    return { key: cap.key, label: cap.label, core: cap.core, state, value: value === undefined ? null : value };
  });
  const knownCount = badges.filter((badge) => badge.state !== 'untested').length;
  const coreBadges = badges.filter((badge) => badge.core);
  const coreKnown = coreBadges.every((badge) => badge.state !== 'untested');
  const coreOk = coreKnown ? coreBadges.every((badge) => badge.state === 'pass') : null;
  let source = 'legacy';
  if (derived || Array.isArray(obj.probes)) source = 'detail';
  else if (Array.isArray(obj.results)) source = 'poll';
  else if (knownCount === 0) source = 'none';
  return {
    hasData: knownCount > 0 || Boolean(derived) || Array.isArray(probeList),
    source,
    revision: Number.isFinite(Number(obj.config_revision)) ? Number(obj.config_revision) : null,
    coreOk,
    testedAt: typeof obj.tested_at === 'string' ? obj.tested_at : null,
    badges
  };
}

// isSelfTestResultStale 沿用服务端 config_revision 语义：
//   服务端 GET 发现库内 revision 与任务绑定 revision 不一致时返回 status=stale/stage=config_changed；
//   客户端再用当前模型配置 revision 做一次本地校验（同一字段语义，不新增接口）。
function isSelfTestResultStale(raw, currentRevision) {
  if (!raw || typeof raw !== 'object') return false;
  if (raw.status === 'stale' || raw.stage === 'config_changed') return true;
  const revision = Number(raw.config_revision);
  const current = Number(currentRevision);
  return Number.isFinite(revision) && Number.isFinite(current) && revision !== current;
}

function normalizeSelfTestResult(raw, currentRevision) {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = parseCapabilityDetail(raw);
  const revision = Number.isFinite(Number(raw.config_revision)) ? Number(raw.config_revision) : parsed.revision;
  const stale = isSelfTestResultStale(raw, currentRevision);
  let ok = typeof raw.ok === 'boolean' ? raw.ok : parsed.coreOk;
  if (stale) ok = false; // 过期结果不得展示为当前可用
  return {
    status: typeof raw.status === 'string' ? raw.status : null,
    stage: typeof raw.stage === 'string' ? raw.stage : null,
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    ok,
    terminal: raw.status !== 'running',
    stale,
    configRevision: revision,
    testedAt: parsed.testedAt,
    badges: parsed.badges,
    hasData: parsed.hasData || (Array.isArray(raw.results) && raw.results.length > 0)
  };
}

function selfTestTargetKey(target) {
  return `${target.providerId}::${target.model}`;
}

// buildModelSelfTestView 生成某模型当前展示视图：最新轮询结果优先，其次 additive 持久化 detail。
function buildModelSelfTestView(target, record) {
  const label = `${target.providerName ?? target.providerId} · ${target.model}`;
  const untestedBadges = SELFTEST_CAPABILITY_KEYS.map((cap) => ({
    key: cap.key, label: cap.label, core: cap.core, state: 'untested', value: null
  }));
  const view = {
    key: selfTestTargetKey(target),
    label,
    verdict: 'untested',
    verdictText: '未测',
    stale: false,
    badges: untestedBadges,
    detail: ''
  };
  if (record) {
    view.badges = record.badges ?? untestedBadges;
    view.detail = record.summary ?? '';
    view.stale = Boolean(record.stale);
    if (record.status === 'running') {
      view.verdict = 'running';
      view.verdictText = '测试中';
    } else if (record.stale) {
      view.verdict = 'stale';
      view.verdictText = SELFTEST_STALE_TEXT;
    } else if (record.ok === true) {
      view.verdict = 'available';
      view.verdictText = '可用';
    } else {
      view.verdict = 'failed';
      view.verdictText = '未通过';
    }
    return view;
  }
  const stored = target.capabilities ? parseCapabilityDetail(target.capabilities) : null;
  if (stored && stored.hasData) {
    view.badges = stored.badges;
    if (stored.coreOk === true) {
      view.verdict = 'available';
      view.verdictText = '可用';
    } else if (stored.coreOk === false) {
      view.verdict = 'failed';
      view.verdictText = '未通过';
    }
  }
  return view;
}

// createCancellationToken 管理批量/单模型轮询的本地取消与 setTimeout 清理；
// 不调用任何服务端取消接口（后端无此契约，禁止新增），仅停止客户端排队与轮询。
function createCancellationToken() {
  const timers = new Set();
  const cancelers = new Set();
  let cancelled = false;
  return {
    get cancelled() { return cancelled; },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const cancel of cancelers) cancel();
      cancelers.clear();
    },
    sleep(ms) {
      return new Promise((resolve, reject) => {
        if (cancelled) {
          reject(new Error(SELFTEST_CANCELLED));
          return;
        }
        const timer = setTimeout(() => {
          timers.delete(timer);
          resolve();
        }, ms);
        timers.add(timer);
        cancelers.add(() => {
          clearTimeout(timer);
          timers.delete(timer);
          reject(new Error(SELFTEST_CANCELLED));
        });
      });
    },
    clear() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      cancelers.clear();
    }
  };
}

// runSerialModelTests 严格串行队列：一次只执行一个模型；单个失败记录后继续下一个；
// 取消后不再启动后续模型并清理等待定时器。deps 可注入（测试用假 startTest/getTest/sleep）。
async function runSerialModelTests(items, deps, hooks = {}) {
  const token = deps.createToken ? deps.createToken() : createCancellationToken();
  const sleep = deps.sleep ?? ((ms) => token.sleep(ms));
  const outcomes = [];
  let cancelled = false;
  for (let index = 0; index < items.length; index += 1) {
    if (token.cancelled) {
      cancelled = true;
      break;
    }
    const item = items[index];
    hooks.onItemStart?.({ item, index, total: items.length });
    let outcome;
    try {
      const started = await deps.startTest(item);
      let finalResult = null;
      for (let attempt = 0; attempt < SELFTEST_POLL_MAX_ATTEMPTS; attempt += 1) {
        const result = await deps.getTest(started.test_id);
        hooks.onItemUpdate?.({ item, index, total: items.length, result });
        if (result && result.status !== 'running') {
          finalResult = result;
          break;
        }
        await sleep(SELFTEST_POLL_INTERVAL_MS, token);
      }
      if (!finalResult) throw new Error('自检轮询超时，请稍后在「能力自检」面板查看结果。');
      const stale = isSelfTestResultStale(finalResult, item.configRevision);
      outcome = {
        item,
        ok: !stale && finalResult.status !== 'failed' && finalResult.ok !== false,
        stale,
        result: finalResult
      };
    } catch (error) {
      if (token.cancelled || (error && error.message === SELFTEST_CANCELLED)) {
        cancelled = true;
        break;
      }
      outcome = {
        item,
        ok: false,
        stale: false,
        error: error && typeof error === 'object' && typeof error.message === 'string' && error.message
          ? error.message
          : '模型自检失败。'
      };
    }
    outcomes.push(outcome);
    hooks.onItemDone?.({ ...outcome, index, total: items.length });
  }
  token.clear();
  return { cancelled, outcomes };
}

const selftestBadgeList = document.getElementById('selftest-badge-list');
const testAllModelsButton = document.getElementById('test-all-models');
const cancelTestAllButton = document.getElementById('cancel-test-all');
const testAllProgress = document.getElementById('test-all-progress');
const startModelTestButton = document.getElementById('start-model-test');

function selfTestBadgeText(badge) {
  const stateText = { pass: '可用', fail: '未通过', unavailable: '不可用', untested: '未测' }[badge.state] ?? '未测';
  return `${badge.label}·${stateText}`;
}

function renderSelfTestBadgeList() {
  if (!selftestBadgeList) return;
  selftestBadgeList.replaceChildren();
  if (!selftestTargets.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = '暂无本机模型，请先在「本机模型」保存配置。';
    selftestBadgeList.append(empty);
    return;
  }
  for (const target of selftestTargets) {
    const record = selftestRecords.get(selfTestTargetKey(target)) ?? null;
    const view = buildModelSelfTestView(target, record);
    const row = document.createElement('div');
    row.className = 'selftest-model-row';
    row.dataset.testid = 'selftest-model-row';
    row.dataset.key = view.key;

    const head = document.createElement('div');
    head.className = 'selftest-model-head';
    const name = document.createElement('strong');
    name.textContent = view.label;
    const verdict = document.createElement('span');
    verdict.className = 'selftest-verdict';
    verdict.dataset.state = view.verdict;
    verdict.textContent = view.verdictText;
    head.append(name, verdict);

    const badges = document.createElement('div');
    badges.className = 'selftest-badges';
    for (const badge of view.badges) {
      const chip = document.createElement('span');
      chip.className = 'cap-badge';
      chip.dataset.cap = badge.key;
      chip.dataset.state = badge.state;
      chip.textContent = selfTestBadgeText(badge);
      badges.append(chip);
    }
    row.append(head, badges);
    if (view.detail) {
      const detail = document.createElement('p');
      detail.className = 'selftest-row-detail hint';
      detail.textContent = view.detail;
      row.append(detail);
    }
    selftestBadgeList.append(row);
  }
}

function refreshSelfTestActions() {
  if (testAllModelsButton) {
    testAllModelsButton.disabled = !selftestTargets.length || selftestBusy;
    testAllModelsButton.textContent = batchSelfTestRunning ? '正在测试全部模型…' : '测试全部模型';
  }
  if (cancelTestAllButton) cancelTestAllButton.hidden = !(selftestBusy && batchSelfTestRunning);
  if (startModelTestButton) startModelTestButton.disabled = selftestBusy;
}

function setSelfTestBusy(busy, batch) {
  selftestBusy = busy;
  batchSelfTestRunning = Boolean(batch);
  refreshSelfTestActions();
}

function upsertSelfTestRecord(selected, raw) {
  const target = selftestTargets.find((item) => item.providerId === selected.providerId && item.model === selected.model)
    ?? { providerId: selected.providerId, model: selected.model, providerName: '', configRevision: null };
  const record = normalizeSelfTestResult(raw, target.configRevision);
  if (!record) return;
  selftestRecords.set(selfTestTargetKey(target), record);
  renderSelfTestBadgeList();
}

async function runSingleModelTest(selected) {
  const output = document.getElementById('test-result');
  output.textContent = '正在连接并启动自检…';
  const token = createCancellationToken();
  activeSelfTestToken = token;
  setSelfTestBusy(true, false);
  try {
    await settingsApi.connectAI();
    const started = await settingsApi.startModelTest(selected);
    let finalResult = null;
    for (let attempt = 0; attempt < SELFTEST_POLL_MAX_ATTEMPTS; attempt += 1) {
      const result = await settingsApi.getModelTest(started.test_id);
      output.textContent = `${result.status} · ${result.stage}\n${result.summary ?? ''}`;
      upsertSelfTestRecord(selected, result);
      if (result.status !== 'running') {
        finalResult = result;
        break;
      }
      await token.sleep(SELFTEST_POLL_INTERVAL_MS);
    }
    if (finalResult) {
      if (Array.isArray(finalResult.results)) {
        output.textContent += `\n${JSON.stringify(finalResult.results, null, 2)}`;
      }
      await loadRoutes();
    } else {
      output.textContent += '\n自检轮询超时，请稍后在自检面板查看结果。';
    }
  } catch (error) {
    if (token.cancelled) {
      output.textContent = '已停止本地轮询；服务端自检任务可能仍在运行，可稍后刷新查看。';
    } else {
      output.textContent = userFacingError(error, '模型能力自检失败。');
    }
  } finally {
    token.clear();
    if (activeSelfTestToken === token) activeSelfTestToken = null;
    setSelfTestBusy(false, false);
    renderSelfTestBadgeList();
  }
}

async function runBatchSelfTests() {
  if (selftestBusy || !selftestTargets.length) return;
  const targets = selftestTargets.map((target) => ({ ...target }));
  const token = createCancellationToken();
  activeSelfTestToken = token;
  setSelfTestBusy(true, true);
  if (testAllProgress) {
    testAllProgress.textContent = `准备串行测试 ${targets.length} 个模型（一次一个，不并发）…`;
  }
  try {
    // 与单模型测试一致：先确保 WSS 通道可用；批量只连接一次。
    await settingsApi.connectAI();
    const { cancelled, outcomes } = await runSerialModelTests(targets, {
      startTest: (item) => settingsApi.startModelTest({ providerId: item.providerId, model: item.model }),
      getTest: (testId) => settingsApi.getModelTest(testId),
      createToken: () => token
    }, {
      onItemStart: ({ item, index, total }) => {
        if (testAllProgress) {
          testAllProgress.textContent = `正在测试 ${index + 1}/${total}：${item.providerName ?? item.providerId} · ${item.model}`;
        }
      },
      onItemUpdate: ({ item, result }) => upsertSelfTestRecord(item, result),
      onItemDone: ({ item, index, total, result, error, stale }) => {
        if (result) upsertSelfTestRecord(item, result);
        if (!testAllProgress || token.cancelled) return;
        const stateText = stale ? SELFTEST_STALE_TEXT
          : error ? '启动/轮询失败，继续下一个'
            : result?.ok === false ? '未通过，继续下一个' : '完成';
        testAllProgress.textContent = `已完成 ${index + 1}/${total}：${item.model}（${stateText}）`;
      }
    });
    const okCount = outcomes.filter((outcome) => outcome.ok).length;
    const failCount = outcomes.length - okCount;
    if (testAllProgress) {
      testAllProgress.textContent = cancelled
        ? `已取消：完成 ${outcomes.length}/${targets.length} 个；本地轮询与排队已停止，未开始的模型不会测试。`
        : `全部完成：共 ${outcomes.length} 个，可用 ${okCount} 个，未通过/失败 ${failCount} 个。结果按 config_revision 校验，过期显示「${SELFTEST_STALE_TEXT}」。`;
    }
    // 自检完成后刷新任务映射（预设主模型选项依赖能力状态），与单模型测试保持一致。
    await loadRoutes();
  } catch (error) {
    if (testAllProgress) testAllProgress.textContent = userFacingError(error, '测试全部模型失败。');
  } finally {
    token.clear();
    if (activeSelfTestToken === token) activeSelfTestToken = null;
    setSelfTestBusy(false, false);
    renderSelfTestBadgeList();
  }
}

// D-129 v0.5：本机平台浏览器探测。只展示品牌与版本；路径、profile 与会话内容都不出现在页面上。
const platformBrowserFailure = {
  platform_browser_unsupported: '没有找到可用的浏览器。请先安装 Google Chrome 或 Microsoft Edge 后重新检测。',
  platform_browser_launch_failed: '找到了浏览器但无法启动。请先手动打开一次该浏览器，确认没有被安全软件或企业策略拦截。'
};

function renderPlatformBrowser(status) {
  if (!status) {
    platformBrowserState.textContent = '尚未检测';
    platformBrowserChecked.textContent = '—';
    return;
  }
  if (status.state === 'ready') {
    platformBrowserState.textContent = `${status.name} ${status.version}`;
    platformBrowserStatus.textContent = '平台采集会在独立配置目录中使用这个浏览器，不使用 Playwright 自带的浏览器内核。';
  } else {
    platformBrowserState.textContent = status.state === 'unsupported' ? '未找到可用浏览器' : '浏览器无法启动';
    platformBrowserStatus.textContent = platformBrowserFailure[status.errorCode] ?? '浏览器检测失败，请稍后重试。';
  }
  platformBrowserChecked.textContent = status.checkedAt ? new Date(status.checkedAt).toLocaleString() : '—';
}

async function loadPlatformBrowser(refresh = false) {
  try {
    renderPlatformBrowser(await settingsApi.platformBrowser(refresh ? { refresh: true } : undefined));
  } catch (error) {
    platformBrowserStatus.textContent = userFacingError(error, '浏览器检测失败。');
  }
}

async function loadDevices() {
  const container = document.getElementById('device-list');
  try {
    const result = await settingsApi.getDevices();
    if (result.devices.length === 0) {
      container.textContent = '尚未注册设备。';
      return;
    }
    const rows = result.devices.map((device) => {
      const row = document.createElement('div');
      row.className = 'device-item';
      const description = document.createElement('span');
      const current = device.id === currentDeviceId ? ' · 本机当前设备' : '';
      const revoked = device.revoked_at ? ' · 已回收' : '';
      description.textContent = `${device.name} · ${device.platform} · ${device.id}${current}${revoked}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary small';
      button.textContent = '回收';
      button.disabled = Boolean(device.revoked_at);
      button.addEventListener('click', async () => {
        if (!window.confirm(`回收设备 ${device.name}？此操作会终止该设备的客户端 AI 通道。`)) return;
        setStatus('正在回收设备…');
        try {
          await settingsApi.revokeDevice({
            deviceId: device.id,
            password: document.getElementById('password').value
          });
          document.getElementById('password').value = '';
          await Promise.all([loadDevices(), loadInfo(), loadRoutes()]);
          setStatus('设备已回收。');
        } catch (error) {
          setStatus(userFacingError(error, '设备回收失败。'));
        }
      });
      row.append(description, button);
      return row;
    });
    container.replaceChildren(...rows);
    if (result.reauthRequired) {
      // 认证过期提示写回设备卡片自己的状态行，确保用户在当前页能看到。
      document.getElementById('device-status').textContent = '重新认证已过期（有效期 5 分钟）；回收设备前需要重新输入密码。';
    } else {
      document.getElementById('device-status').textContent = '';
    }
  } catch (error) {
    if (isReauthRequired(error)) {
      container.textContent = '重新认证已过期（有效期 5 分钟），完成认证后即可读取设备列表。';
      return;
    }
    if (isEndpointMissing(error)) {
      // 旧服务器没有 GET /desktop/devices（该路由随客户端新版本一起发布）。
      // 直接说清“服务端版本旧”，不要显示成 HTTP 404 让用户去查网络。
      container.textContent = '当前线上服务版本较旧，暂不提供设备列表。请先升级服务端后刷新。';
      return;
    }
    container.textContent = userFacingError(error, '无法读取本人设备列表。');
  }
}

// ===== AI-41（C02）任务映射增量覆盖纯函数（docs/53 §4.28；Q3=A/Q10=A；AI-10/AI-11 契约）=====
// 默认只维护“显式覆盖行”：继承=不写行，未写任务回落默认/服务器同名路由；不再默认生成 65/68 行 disabled。
const ROUTE_SELF_INHERIT_TASKS = ['asr', 'tts', 'realtime', 'image_gen', 'embedding'];
const ROUTE_EMBEDDING_TASK = 'embedding';
// 旧版设置页会为全部 65/68 个任务生成一行（默认 disabled）；用“总行数 + 大段停用”识别。
const LEGACY_FULL_MIN_ROWS = 60;
const LEGACY_FULL_MIN_DISABLED = 30;

function routeIsEmbedding(taskType) {
  return taskType === ROUTE_EMBEDDING_TASK;
}

// 这些特殊能力任务不回落 desktop default（AI-06/Q9；AI-11 解析口径）。
function routeSelfInherit(taskType) {
  return ROUTE_SELF_INHERIT_TASKS.includes(taskType);
}

function routeInheritsDefault(taskType) {
  return !routeSelfInherit(taskType);
}

function createEmptyLegacyReport() {
  return { isLegacy: false, total: 0, disabledCount: 0, otherCount: 0, legacyTasks: [], knownTypeCount: 0 };
}

// detectLegacyFullConfig 只做检测与展示，绝不自动改写旧数据。
function detectLegacyFullConfig(routes, types) {
  const list = Array.isArray(routes) ? routes : [];
  const disabledTasks = list
    .filter((route) => route && route.execution_location === 'disabled')
    .map((route) => route.task_type);
  const total = list.length;
  const disabledCount = disabledTasks.length;
  const isLegacy = total >= LEGACY_FULL_MIN_ROWS && disabledCount >= LEGACY_FULL_MIN_DISABLED;
  return {
    isLegacy,
    total,
    disabledCount,
    otherCount: total - disabledCount,
    legacyTasks: isLegacy ? disabledTasks : [],
    knownTypeCount: Array.isArray(types) ? types.length : 0
  };
}

function routeModelValue(providerId, model) {
  return JSON.stringify({ providerId, model });
}

function parseRouteModelValue(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && parsed.providerId && parsed.model) return parsed;
  } catch {}
  return null;
}

function desktopDefaultRoute(model) {
  return {
    task_type: 'default',
    execution_location: 'desktop',
    provider_id: model.providerId,
    model: model.model,
    fallback_provider_id: model.fallbackProviderId ?? null,
    fallback_model: model.fallbackModel ?? ''
  };
}

// buildMinimalPresetRoutes 生成预设的最小显式行：
// - server：[]（Q10=A 空覆盖=清空该设备全部 desktop_route）；
// - writing-local/all-local：仅 default=desktop 主模型行，覆盖所有继承 default 的普通文本/对话任务；
// - asr/tts/realtime/image_gen/embedding 不回落 default，无可用本机能力时不臆造行，保持未写=服务器。
function buildMinimalPresetRoutes(preset, options = {}) {
  if (preset === 'server') return [];
  const main = options.mainModel ?? null;
  if ((preset === 'writing-local' || preset === 'all-local') && main) {
    const rows = [desktopDefaultRoute(main)];
    const special = options.specialDesktop ?? {};
    for (const taskType of ROUTE_SELF_INHERIT_TASKS) {
      if (routeIsEmbedding(taskType)) continue; // embedding 服务端禁止本机（PUT 422）
      const picked = special[taskType];
      if (picked && picked.providerId && picked.model) {
        rows.push({
          task_type: taskType,
          execution_location: 'desktop',
          provider_id: picked.providerId,
          model: picked.model,
          fallback_provider_id: picked.fallbackProviderId ?? null,
          fallback_model: picked.fallbackModel ?? ''
        });
      }
    }
    return rows;
  }
  return [];
}

// collectExplicitRoutes 从高级列表收集非继承显式行；继承行不进入提交载荷（最小显式覆盖）。
function collectExplicitRoutes(rows) {
  const routes = [];
  for (const row of rows) {
    const taskType = row.wrapper.dataset.taskType;
    const location = row.locationSelect.value;
    if (location === 'inherit') continue;
    if (location === 'disabled') {
      routes.push({
        task_type: taskType,
        execution_location: 'disabled',
        provider_id: null,
        model: '',
        fallback_provider_id: null,
        fallback_model: ''
      });
      continue;
    }
    const main = parseRouteModelValue(row.primarySelect.value);
    if (!main) {
      return { error: `请为任务「${row.labelText}」选择${location === 'desktop' ? '本机' : '服务器'}主模型，或改为继承/停用。` };
    }
    const backup = parseRouteModelValue(row.fallbackSelect.value);
    routes.push({
      task_type: taskType,
      execution_location: location,
      provider_id: main.providerId,
      model: main.model,
      fallback_provider_id: backup?.providerId ?? null,
      fallback_model: backup?.model ?? ''
    });
  }
  return { routes };
}

// planLegacyBatch：AI-10 增量 PUT 仅支持 routes:[] 清空该设备全部行（无单行删除端点），
// 旧全量配置的“批量改为继承”统一走 []；混合配置的额外清除项由确认文案显式告知。
function planLegacyBatch(report) {
  return {
    payload: [],
    clearAll: true,
    legacyCount: report.legacyTasks.length,
    otherCount: report.otherCount,
    totalCount: report.total
  };
}

function describePresetImpact(preset, types, explicitCount) {
  const total = Array.isArray(types) ? types.length : 0;
  const defaultInherit = types.filter((type) => routeInheritsDefault(type.task_type)).length;
  const selfInherit = total - defaultInherit;
  if (preset === 'server') {
    return { explicit: 0, affected: total, note: `不写任何覆盖行（routes: []）；全部 ${total} 个任务继承默认/服务器路由。` };
  }
  if (preset === 'writing-local' || preset === 'all-local') {
    return {
      explicit: explicitCount || 1,
      affected: defaultInherit,
      note: `default 本机主模型行覆盖 ${defaultInherit} 个继承默认的普通文本/对话任务；${selfInherit} 个特殊能力任务（语音/实时/出图/向量）不回落 default，未显式覆盖时走服务器同名路由。`
    };
  }
  return { explicit: explicitCount, affected: explicitCount, note: `自定义：当前 ${explicitCount} 条显式覆盖，其余任务继承默认/服务器。` };
}

function classifyRouteSaveError(error) {
  const status = error?.status ?? error?.response?.status;
  const code = error?.code ?? error?.data?.error?.code ?? error?.data?.code;
  const message = userFacingError(error, '');
  if (status === 409 || code === 'desktop_route_stale' || /desktop_route_stale|版本已变化|版本冲突/.test(message)) {
    return `任务映射版本冲突（409）：${message || '任务映射已变化'}。请重新读取任务映射后再保存。`;
  }
  if (status === 422 || /任务路由数量无效|任务类型未知|执行位置无效|必须选择主模型|不支持本机向量模型|完整任务映射必须明确设置默认任务/.test(message)) {
    return `任务映射校验未通过（422）：${message || '任务映射内容无效'}。请按提示调整后重试。`;
  }
  return userFacingError(error, '任务映射保存失败。');
}

function selectModelOptions(select, location, selected) {
  const inactive = location === 'disabled' || location === 'inherit';
  select.replaceChildren(new Option(inactive ? '无需模型' : '请选择主模型', ''));
  const providers = location === 'desktop' ? desktopModels : serverModels;
  for (const provider of providers) {
    if (provider.status && provider.status !== 'active') continue;
    for (const model of provider.models) {
      const value = routeModelValue(provider.id ?? provider.providerId, model);
      select.add(new Option(`${provider.name} · ${model}`, value));
    }
  }
  if (selected) select.value = routeModelValue(selected.provider_id, selected.model);
  select.disabled = inactive;
}

function routeBadgeState(taskType, location, existing, legacyReport) {
  const isLegacyDisabled = Boolean(legacyReport?.isLegacy && existing?.execution_location === 'disabled');
  if (location === 'inherit') {
    return existing
      ? { key: 'inherit-pending', text: '继承（保存后不写行）' }
      : { key: 'inherit', text: '继承默认/服务器' };
  }
  if (location === 'desktop') {
    return { key: 'desktop', text: existing?.execution_location === 'desktop' ? '本机覆盖' : '本机覆盖（待保存）' };
  }
  if (location === 'server') {
    return { key: 'server', text: existing?.execution_location === 'server' ? '服务器覆盖' : '服务器覆盖（待保存）' };
  }
  if (location === 'disabled') {
    return isLegacyDisabled
      ? { key: 'legacy-disabled', text: '已停用（旧配置）' }
      : { key: 'disabled', text: '已停用' };
  }
  return { key: 'inherit', text: '继承' };
}

function updateRouteRowBadge(row) {
  const state = routeBadgeState(
    row.wrapper.dataset.taskType,
    row.locationSelect.value,
    row.existing,
    row.legacyReport
  );
  row.badge.textContent = state.text;
  row.badge.dataset.source = state.key;
  row.wrapper.classList.toggle('is-legacy-disabled', state.key === 'legacy-disabled');
}

function makeRouteRow(type, existing, legacyReport) {
  const wrapper = document.createElement('div');
  wrapper.className = 'route-item';
  wrapper.dataset.taskType = type.task_type;
  if (legacyReport?.isLegacy && existing?.execution_location === 'disabled') {
    wrapper.classList.add('is-legacy-disabled');
  }
  const head = document.createElement('div');
  head.className = 'route-item-head';
  const label = document.createElement('strong');
  label.textContent = type.label;
  const badge = document.createElement('span');
  badge.className = 'route-source-badge';
  badge.dataset.source = 'inherit';
  head.append(label, badge);

  const locationSelect = document.createElement('select');
  locationSelect.dataset.fieldKey = `${type.task_type}:location`;
  for (const [value, text] of [
    ['inherit', '继承（不写行）'],
    ['server', '服务器'],
    ['desktop', '此客户端'],
    ['disabled', '停用']
  ]) {
    if (type.task_type === ROUTE_EMBEDDING_TASK && value === 'desktop') {
      // embedding 本机选项保留显示但禁用（服务端 PUT 同样拒绝）。
      const disabledOption = new Option('此客户端（向量检索不支持本机）', value);
      disabledOption.disabled = true;
      locationSelect.add(disabledOption);
      continue;
    }
    locationSelect.add(new Option(text, value));
  }
  const initialLocation = existing?.execution_location ?? 'inherit';
  locationSelect.value = initialLocation;

  const primarySelect = document.createElement('select');
  primarySelect.dataset.fieldKey = `${type.task_type}:primary`;
  const fallbackSelect = document.createElement('select');
  fallbackSelect.dataset.fieldKey = `${type.task_type}:fallback`;
  const selected = existing ? {
    provider_id: existing.provider_id,
    model: existing.model
  } : null;
  const selectedFallback = existing?.fallback_provider_id ? {
    provider_id: existing.fallback_provider_id,
    model: existing.fallback_model
  } : null;
  selectModelOptions(primarySelect, initialLocation, selected);
  selectModelOptions(fallbackSelect, initialLocation, selectedFallback);
  fallbackSelect.firstChild.textContent = '无备用模型';

  const syncControls = () => {
    const location = locationSelect.value;
    selectModelOptions(primarySelect, location, null);
    selectModelOptions(fallbackSelect, location, null);
    fallbackSelect.firstChild.textContent = '无备用模型';
    if (location === 'inherit' || location === 'disabled') {
      primarySelect.value = '';
      fallbackSelect.value = '';
    }
    updateRouteRowBadge(row);
    updateRoutePresetFromRows();
    updateRouteSummary();
  };
  const row = {
    wrapper,
    labelText: type.label,
    locationSelect,
    primarySelect,
    fallbackSelect,
    badge,
    existing,
    legacyReport
  };
  locationSelect.addEventListener('change', syncControls);
  primarySelect.addEventListener('change', updateRouteSummary);
  fallbackSelect.addEventListener('change', updateRouteSummary);
  updateRouteRowBadge(row);
  wrapper.append(head, locationSelect, primarySelect, fallbackSelect);
  return row;
}

async function loadRoutes() {
  const routeStatus = document.getElementById('route-status');
  const reauthButton = document.getElementById('routes-reauth');
  if (reauthButton) reauthButton.hidden = true;
  try {
    const result = await settingsApi.getRoutes();
    routeTypes = result.routeTypes;
    serverModels = result.serverModels;
    desktopModels = (result.desktopModels ?? []).map((model) => ({ ...model, id: model.providerId, status: 'active' }));
    routeRevision = result.desktopRoutes.has_draft
      ? result.desktopRoutes.draft_revision
      : result.desktopRoutes.policy_revision;
    const sourceRoutes = result.desktopRoutes.draft_routes ?? result.desktopRoutes.routes;
    routeBaseline = new Map(sourceRoutes.map((route) => [route.task_type, route]));
    routeLegacy = detectLegacyFullConfig(sourceRoutes, routeTypes);
    routeRows = routeTypes.map((type) => makeRouteRow(type, routeBaseline.get(type.task_type), routeLegacy));
    routeList.replaceChildren(...routeRows.map((row) => row.wrapper));
    renderPresetMainModelOptions();
    renderLegacyBanner();
    routePreset = derivePresetFromRows();
    renderPresetState();
    updateRouteSummary();
    applyRouteSearchFilter();
    routeStatus.textContent = result.desktopRoutes.has_draft
      ? `本机有未应用草稿（基于路由版本 ${routeRevision}；当前线上版本 ${result.desktopRoutes.policy_revision}）。`
      : `当前线上路由版本 ${routeRevision}。`;
    // AI-43：顶部模式条复用同一份草稿/线上版本，不另发请求。
    lastDesktopRoutes = result.desktopRoutes ?? null;
    renderReadiness();
  } catch (error) {
    routeRows = [];
    if (isReauthRequired(error)) {
      // 重新认证过期是常态而不是故障：说明原因并给出就地入口，不显示成读取失败。
      routeList.textContent = '重新认证已过期（有效期 5 分钟），完成认证后即可读取任务映射。';
      routeStatus.textContent = '';
      if (reauthButton) reauthButton.hidden = false;
      return;
    }
    routeList.textContent = userFacingError(error, '无法读取任务映射。请先启用工作区策略并完成重新认证。');
  }
}

// ===== AI-41 预设 / 徽标 / 旧配置批量继承 / 筛选的 DOM 渲染与事件 =====

function renderPresetMainModelOptions() {
  const select = document.getElementById('preset-main-model');
  if (!select) return;
  const previous = select.value;
  select.replaceChildren(new Option('请选择已通过自检的本机模型', ''));
  for (const provider of desktopModels) {
    if (provider.status && provider.status !== 'active') continue;
    for (const model of provider.models ?? []) {
      select.add(new Option(`${provider.name} · ${model}`, routeModelValue(provider.id ?? provider.providerId, model)));
    }
  }
  if (previous && Array.from(select.options).some((option) => option.value === previous)) {
    select.value = previous;
  }
}

function selectedPresetMainModel() {
  const select = document.getElementById('preset-main-model');
  return parseRouteModelValue(select?.value ?? '');
}

function countExplicitRows() {
  return routeRows.filter((row) => row.locationSelect.value !== 'inherit').length;
}

function derivePresetFromRows() {
  const explicit = routeRows.filter((row) => row.locationSelect.value !== 'inherit');
  if (explicit.length === 0) return 'server';
  if (explicit.length === 1
    && explicit[0].wrapper.dataset.taskType === 'default'
    && explicit[0].locationSelect.value === 'desktop') {
    return 'writing-local';
  }
  return 'custom';
}

function renderPresetState() {
  document.querySelectorAll('.route-preset').forEach((button) => {
    const active = button.dataset.preset === routePreset;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('primary', active);
    button.classList.toggle('secondary', !active);
  });
  const hint = document.getElementById('route-preset-hint');
  if (hint) {
    const impact = describePresetImpact(routePreset, routeTypes, countExplicitRows());
    hint.textContent = impact.note;
  }
}

function updateRoutePresetFromRows() {
  routePreset = derivePresetFromRows();
  renderPresetState();
}

function updateRouteSummary() {
  const summary = document.getElementById('route-preset-summary');
  if (!summary) return;
  const explicit = countExplicitRows();
  const disabled = routeRows.filter((row) => row.locationSelect.value === 'disabled').length;
  summary.textContent = `显式覆盖 ${explicit} 项（含停用 ${disabled} 项）；继承 ${routeRows.length - explicit} 项`;
}

function renderLegacyBanner() {
  const banner = document.getElementById('legacy-routes-banner');
  if (!banner) return;
  const confirmBox = document.getElementById('legacy-batch-confirm');
  if (!routeLegacy.isLegacy) {
    banner.hidden = true;
    if (confirmBox) confirmBox.hidden = true;
    return;
  }
  banner.hidden = false;
  document.getElementById('legacy-routes-summary').textContent =
    `检测到旧版全量任务映射：共 ${routeLegacy.total} 行，其中 ${routeLegacy.disabledCount} 行被显式停用（旧配置），影响 ${routeLegacy.legacyTasks.length} 个任务。旧行不会被自动改写；可批量改为继承，或在高级列表逐行调整。`;
  if (confirmBox) confirmBox.hidden = true;
  const list = document.getElementById('legacy-batch-list');
  if (list) list.textContent = '';
}

function applyRouteSearchFilter() {
  const input = document.getElementById('route-search');
  const keyword = (input?.value ?? '').trim().toLowerCase();
  for (const row of routeRows) {
    const haystack = `${row.wrapper.dataset.taskType} ${row.labelText}`.toLowerCase();
    row.wrapper.hidden = Boolean(keyword) && !haystack.includes(keyword);
  }
}

function presetLabel(preset) {
  return {
    server: '全部跟随服务器',
    'writing-local': '仅写作与对话用本机',
    'all-local': '全部可用本机',
    custom: '自定义'
  }[preset] ?? preset;
}

async function applyRoutePreset(preset) {
  if (preset === 'custom') {
    routePreset = 'custom';
    renderPresetState();
    const advanced = document.getElementById('routes-advanced');
    if (advanced) advanced.open = true;
    return;
  }
  const explicitCount = countExplicitRows();
  if (explicitCount > 0 && preset !== routePreset) {
    const confirmed = window.confirm(`切换到预设「${presetLabel(preset)}」将用预设最小行替换当前 ${explicitCount} 条未保存的显式覆盖（继承行不受影响）。是否继续？`);
    if (!confirmed) return;
  }
  let mainModel = null;
  if (preset === 'writing-local' || preset === 'all-local') {
    mainModel = selectedPresetMainModel();
    if (!mainModel) {
      setStatus('请先在「本机模型」保存并通过能力自检，再选择预设本机主模型。');
      document.getElementById('preset-main-model')?.focus();
      return;
    }
  }
  const desired = buildMinimalPresetRoutes(preset, { mainModel });
  const desiredByTask = new Map(desired.map((route) => [route.task_type, route]));
  for (const row of routeRows) {
    const taskType = row.wrapper.dataset.taskType;
    const route = desiredByTask.get(taskType);
    if (!route) {
      row.locationSelect.value = 'inherit';
    } else {
      row.locationSelect.value = route.execution_location;
      if (route.execution_location === 'desktop' || route.execution_location === 'server') {
        selectModelOptions(row.primarySelect, route.execution_location, {
          provider_id: route.provider_id,
          model: route.model
        });
        selectModelOptions(row.fallbackSelect, route.execution_location, route.fallback_provider_id ? {
          provider_id: route.fallback_provider_id,
          model: route.fallback_model
        } : null);
      }
    }
    updateRouteRowBadge(row);
  }
  routePreset = preset;
  renderPresetState();
  updateRouteSummary();
  if (preset === 'all-local') {
    const advanced = document.getElementById('routes-advanced');
    if (advanced) advanced.open = true;
  }
  const impact = describePresetImpact(preset, routeTypes, desired.length);
  setStatus(`已应用预设「${presetLabel(preset)}」：生成 ${desired.length} 条最小显式行；${impact.note} 请点击「保存本机映射草稿」。`);
}

function bindRoutePresetControls() {
  const grid = document.getElementById('route-preset-grid');
  grid?.addEventListener('click', (event) => {
    const button = event.target.closest?.('.route-preset');
    if (!button || !grid.contains(button)) return;
    void applyRoutePreset(button.dataset.preset);
  });
  document.getElementById('preset-main-model')?.addEventListener('change', () => {
    if (routePreset === 'writing-local' || routePreset === 'all-local') renderPresetState();
  });
  document.getElementById('route-search')?.addEventListener('input', applyRouteSearchFilter);

  document.getElementById('batch-inherit-legacy-routes')?.addEventListener('click', () => {
    if (!routeLegacy.isLegacy) return;
    const box = document.getElementById('legacy-batch-confirm');
    const list = document.getElementById('legacy-batch-list');
    const plan = planLegacyBatch(routeLegacy);
    const preview = routeLegacy.legacyTasks.slice(0, 12).join('、');
    const mixedWarning = plan.otherCount > 0
      ? `当前还有 ${plan.otherCount} 行非停用覆盖；服务端增量契约仅支持 routes:[] 清空该设备全部 ${plan.totalCount} 行覆盖，确认后会一并清除这些非停用行。`
      : `旧配置共 ${plan.totalCount} 行且均为停用行，routes:[] 等价于把这些任务全部改为继承。`;
    if (list) {
      list.textContent = `将把 ${plan.legacyCount} 个旧停用任务改为继承（不写行）。${mixedWarning}涉及任务示例：${preview}${routeLegacy.legacyTasks.length > 12 ? ' 等' : ''}。此操作只保存本机草稿，应用模式时才提交线上。`;
    }
    if (box) box.hidden = false;
  });
  document.getElementById('cancel-batch-inherit-routes')?.addEventListener('click', () => {
    const box = document.getElementById('legacy-batch-confirm');
    if (box) box.hidden = true;
  });
  document.getElementById('confirm-batch-inherit-routes')?.addEventListener('click', async () => {
    const plan = planLegacyBatch(routeLegacy);
    setStatus('正在保存批量继承草稿（routes: []）…');
    try {
      const saved = await settingsApi.saveRoutes({ routes: plan.payload, expectedRevision: routeRevision });
      routeRevision = saved.policy_revision;
      await loadRoutes();
      savePanelBaseline('routes');
      setStatus(`已按 Q10 发送 routes: [] 清空全部覆盖（原 ${plan.totalCount} 行，含 ${plan.legacyCount} 个旧停用任务）；草稿已保存，应用模式时提交线上。`);
    } catch (error) {
      setStatus(classifyRouteSaveError(error));
    }
  });
  document.getElementById('clear-routes-overrides')?.addEventListener('click', async () => {
    const explicitCount = countExplicitRows();
    if (explicitCount > 0) {
      const confirmed = window.confirm(`将保存空覆盖 routes: []，清除当前 ${explicitCount} 条显式覆盖（含停用行），全部任务回落默认/服务器。是否继续？`);
      if (!confirmed) return;
    }
    setStatus('正在保存清空覆盖草稿（routes: []）…');
    try {
      const saved = await settingsApi.saveRoutes({ routes: [], expectedRevision: routeRevision });
      routeRevision = saved.policy_revision;
      await loadRoutes();
      savePanelBaseline('routes');
      setStatus(`本机映射草稿已保存（routes: []，0 条显式覆盖；基于路由版本 ${routeRevision}）；确认应用模式时才会提交线上映射。`);
    } catch (error) {
      setStatus(classifyRouteSaveError(error));
    }
  });
}
bindRoutePresetControls();

modelSelect.addEventListener('change', () => {
  const model = getSelectedModel();
  if (!model) {
    clearModelForm();
    return;
  }
  modelName.value = model.name;
  baseUrl.value = model.baseUrl;
  proxyMode.value = model.proxyMode;
  proxyUrl.value = model.proxyUrl;
  proxyUsername.value = '';
  proxyPassword.value = '';
  proxyAuthState.textContent = model.hasProxyAuth ? '凭证已保存；留空保持不变' : '未设置';
  modelNames.value = model.models.join('\n');
  allowedImageHosts.value = model.allowedImageHosts.join('\n');
  apiKey.value = '';
  keyState.textContent = model.hasKey ? `已保存 ${model.keyMask}；留空保持不变` : '未设置';
  deleteModelButton.hidden = false;
  syncProxyFields();
  setStatus('');
});

document.getElementById('clear-form').addEventListener('click', () => {
  clearModelForm();
  setStatus('');
});

baseUrl.addEventListener('input', syncProxyFields);
proxyMode.addEventListener('change', syncProxyFields);

deleteModelButton.addEventListener('click', async () => {
  const selected = getSelectedModel();
  if (!selected) return;
  setStatus('正在停用并移除模型配置…');
  try {
    const models = await settingsApi.deleteModel({
      providerId: selected.providerId,
      configRevision: selected.configRevision
    });
    if (!models) {
      setStatus('已取消。');
      return;
    }
    clearModelForm();
    renderModels(models);
    renderTestModels(models);
    await Promise.all([loadInfo(), loadRoutes()]);
    setStatus('模型配置已停用并从本机移除；任务映射已刷新。');
  } catch (error) {
    setStatus(userFacingError(error, '模型配置移除失败。'));
  }
});

document.getElementById('refresh-models').addEventListener('click', async () => {
  setStatus('正在刷新本机模型配置…');
  await loadModels();
  await loadInfo();
  setStatus('本机配置已刷新。');
});

document.getElementById('model-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const selected = getSelectedModel();
  const models = modelNames.value.split(/[\n,，]/).map((item) => item.trim()).filter(Boolean);
  setStatus('正在验证并保存配置…');
  try {
    const saved = await settingsApi.saveModel({
      ...(selected ? { providerId: selected.providerId, configRevision: selected.configRevision } : {}),
      name: modelName.value,
      baseUrl: baseUrl.value,
      proxyMode: proxyMode.value,
      proxyUrl: proxyUrl.value,
      proxyUsername: proxyUsername.value,
      proxyPassword: proxyPassword.value,
      models,
      apiKey: apiKey.value,
      allowedImageHosts: allowedImageHosts.value.split(/[\s,，]+/).map((item) => item.trim()).filter(Boolean)
    });
    apiKey.value = '';
    proxyUsername.value = '';
    proxyPassword.value = '';
    renderModels(saved);
    renderTestModels(saved);
    const latest = saved.find((model) => model.providerId === (selected?.providerId ?? saved.at(-1)?.providerId));
    if (latest) modelSelect.value = latest.providerId;
    await loadInfo();
    setStatus('配置已保存。密钥未返回页面。');
    savePanelBaseline('models');
  } catch (error) {
    setStatus(userFacingError(error, '配置保存失败。'));
  }
});

document.getElementById('reauth').addEventListener('click', async () => {
  const password = document.getElementById('password');
  if (!password.value) {
    setStatus('请输入当前账号密码后再重新认证。');
    password.focus();
    return;
  }
  setStatus('正在重新认证…');
  try {
    await settingsApi.reauthenticate(password.value);
    password.value = '';
    // 认证成功后必须重新拉取依赖认证状态的视图：原实现只刷新 loadInfo()，
    // 导致「任务映射」和「设备列表」仍停在“需要重新认证”，用户会以为认证没生效。
    await Promise.all([loadInfo(), loadDevices(), loadRoutes()]);
    savePanelBaseline('account');
    setStatus('账号已重新认证，有效期 5 分钟。');
  } catch (error) {
    setStatus(userFacingError(error, '重新认证失败。'));
  }
});

document.getElementById('routes-reauth').addEventListener('click', () => {
  guideToReauth(document.getElementById('route-status'));
});

// AI-43：顶部就绪条动作全部复用既有处理函数/控件，不另造权限、不新增写入链路。
document.getElementById('readiness-reauth-action').addEventListener('click', () => {
  guideToReauth();
});
document.getElementById('readiness-channel-action').addEventListener('click', () => {
  document.getElementById('connect-ai').click();
});
document.getElementById('readiness-mode-action').addEventListener('click', () => {
  document.getElementById('apply-mode').click();
});
document.getElementById('readiness-policy-action').addEventListener('click', () => {
  activateSettingsTab('routes');
});

document.getElementById('clear-account-data').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  setStatus('正在清除此账号的本机数据…');
  try {
    const cleared = await settingsApi.clearAccountData();
    if (cleared) window.location.reload();
    else {
      await loadInfo();
      setStatus('已取消清理。');
    }
  } catch (error) {
    await loadInfo();
    setStatus(userFacingError(error, '本机数据清理失败。'));
  } finally {
    button.disabled = false;
  }
});

document.getElementById('connect-ai').addEventListener('click', async () => {
  setStatus('正在建立设备通道…');
  try {
    await settingsApi.connectAI();
    await loadInfo();
    setStatus('WSS 通道已连接；尚未发起模型自检或启用业务路由。');
  } catch (error) {
    await loadInfo();
    setStatus(userFacingError(error, '通道连接失败。'));
  }
});

document.getElementById('disconnect-ai').addEventListener('click', async () => {
  await settingsApi.disconnectAI();
  await loadInfo();
  setStatus('客户端 AI 通道已断开。');
});

document.getElementById('refresh-devices').addEventListener('click', () => void loadDevices());

// ---------- 本机残留配置目录（§5.4） ----------
//
// 只做"检查 + 由用户点按钮清理单个平台"，不提供"全部清理"。
// 清理范围仅限服务端已不认识的连接目录，主进程会再次核对，界面不下判断。

const platformOrphanCount = document.getElementById('platform-orphan-count');
const platformOrphanStatus = document.getElementById('platform-orphan-status');
const platformOrphanCheck = document.getElementById('platform-orphan-check');
const platformOrphanClear = document.getElementById('platform-orphan-clear');
const platformOrphanClearWx = document.getElementById('platform-orphan-clear-wx');

const PLATFORM_LABELS = { xhs: '小红书', wechat_mp: '公众号' };

// renderOrphanCount 把 read-status 的结果画到卡片上；null 表示读不到，不冒充 0。
function renderOrphanCount(orphans) {
  if (!orphans) {
    platformOrphanCount.textContent = '暂时读不到（需要连接到服务器）';
    platformOrphanClear.disabled = true;
    platformOrphanClearWx.disabled = true;
    return;
  }
  const xhs = Number(orphans.xhs) || 0;
  const wx = Number(orphans.wechat_mp) || 0;
  const total = Number(orphans.total) || 0;
  platformOrphanCount.textContent = total === 0
    ? '没有残留目录'
    : `小红书 ${xhs} 个、公众号 ${wx} 个`;
  // 数量为 0 时按钮禁用，避免点了什么都没发生。
  platformOrphanClear.disabled = xhs === 0;
  platformOrphanClearWx.disabled = wx === 0;
}

async function refreshOrphanCount() {
  try {
    const result = await settingsApi.platformCommand({
      v: 1, id: `orphan_${Date.now()}`, cmd: 'read-status'
    });
    if (result && result.ok === false) {
      platformOrphanStatus.textContent = userFacingError(result, '读取失败。');
      return;
    }
    renderOrphanCount(result?.data?.orphanProfiles ?? null);
  } catch (error) {
    platformOrphanStatus.textContent = userFacingError(error, '读取失败。');
  }
}

async function clearOrphanFor(platform) {
  const label = PLATFORM_LABELS[platform] ?? platform;
  const button = platform === 'xhs' ? platformOrphanClear : platformOrphanClearWx;
  button.disabled = true;
  platformOrphanStatus.textContent = `正在清理${label}的残留目录…`;
  try {
    const result = await settingsApi.platformCommand({
      v: 1,
      id: `orphan_clear_${Date.now()}`,
      cmd: 'clear-orphan-profiles',
      payload: { platform }
    });
    if (result && result.ok === false) {
      platformOrphanStatus.textContent = userFacingError(result, '清理失败。');
      return;
    }
    const data = result?.data ?? {};
    const found = Number(data.found) || 0;
    const removed = Number(data.removed) || 0;
    const skipped = Number(data.skipped) || 0;
    if (found === 0) {
      platformOrphanStatus.textContent = `没有需要清理的${label}残留目录。`;
    } else if (skipped > 0) {
      // 浏览器占用时删不掉，如实说明，不说"已完成"。
      platformOrphanStatus.textContent = `清理了 ${removed} 个${label}目录，${skipped} 个被占用未能删除，请关闭对应浏览器窗口后重试。`;
    } else {
      platformOrphanStatus.textContent = `已清理 ${removed} 个${label}残留目录。`;
    }
    await refreshOrphanCount();
  } catch (error) {
    platformOrphanStatus.textContent = userFacingError(error, '清理失败。');
  } finally {
    button.disabled = false;
  }
}

platformOrphanCheck.addEventListener('click', async () => {
  platformOrphanCheck.disabled = true;
  platformOrphanStatus.textContent = '正在检查…';
  try {
    await refreshOrphanCount();
    platformOrphanStatus.textContent = '';
  } finally {
    platformOrphanCheck.disabled = false;
  }
});
platformOrphanClear.addEventListener('click', () => clearOrphanFor('xhs'));
platformOrphanClearWx.addEventListener('click', () => clearOrphanFor('wechat_mp'));

document.getElementById('refresh-routes').addEventListener('click', () => void loadRoutes());

document.getElementById('save-routes').addEventListener('click', async () => {
  // AI-41：只收集显式覆盖行；继承（不写行）不进入载荷，空集合即 routes: []（Q10）。
  const collected = collectExplicitRoutes(routeRows);
  if (collected.error) {
    setStatus(collected.error);
    return;
  }
  const routes = collected.routes;
  try {
    setStatus('正在保存本机映射草稿…');
    const saved = await settingsApi.saveRoutes({ routes, expectedRevision: routeRevision });
    routeRevision = saved.policy_revision;
    await loadRoutes();
    savePanelBaseline('routes');
    setStatus(`本机映射草稿已保存（${routes.length} 条显式覆盖；基于路由版本 ${routeRevision}）；确认应用模式时才会提交线上映射。`);
  } catch (error) {
    setStatus(classifyRouteSaveError(error));
  }
});

document.getElementById('apply-mode').addEventListener('click', async () => {
  const mode = document.getElementById('mode-select').value;
  setStatus('正在校验并应用执行模式…');
  try {
    const applied = await settingsApi.applyMode(mode);
    if (applied) { setStatus('模式已应用，业务页面正在重新加载。'); savePanelBaseline('connection'); }
    else setStatus('已取消。');
    await loadInfo();
  } catch (error) {
    setStatus(userFacingError(error, '执行模式应用失败。'));
  }
});

startModelTestButton.addEventListener('click', async () => {
  if (!testModel.value) {
    setStatus('请先选择本机模型。');
    return;
  }
  if (selftestBusy) {
    setStatus('已有模型自检正在进行，请等待完成或取消批量测试。');
    return;
  }
  // 计费确认文案与历史行为保持一致（单模型）。
  if (!window.confirm('能力自检会实际调用该模型，可能产生费用。继续吗？')) return;
  const selected = JSON.parse(testModel.value);
  await runSingleModelTest(selected);
});

// AI-42：测试全部模型——先确认计费，再走严格串行队列（不并发）。
testAllModelsButton?.addEventListener('click', () => {
  if (selftestBusy) return;
  if (!selftestTargets.length) {
    setStatus('暂无本机模型，请先在「本机模型」保存配置。');
    return;
  }
  const feeMessage = `将依次对 ${selftestTargets.length} 个本机模型启动能力自检。每个模型都会实际调用文本、JSON、工具、看图、出图探针，可能产生费用；测试将串行执行（一次一个，不并发），期间请保持设置窗口打开。是否继续？`;
  if (!window.confirm(feeMessage)) return;
  void runBatchSelfTests();
});

cancelTestAllButton?.addEventListener('click', () => {
  activeSelfTestToken?.cancel();
  if (testAllProgress) testAllProgress.textContent = '正在取消：将停止当前轮询且不再启动后续模型…';
});

// 窗口关闭/页面卸载时清理本地轮询定时器与排队（不调用不存在的服务端取消接口）。
window.addEventListener?.('pagehide', () => {
  activeSelfTestToken?.cancel();
});

document.getElementById('retry').addEventListener('click', async () => {
  setStatus('正在重新连接线上服务…');
  await settingsApi.retryBusinessPage();
});

document.getElementById('export-diagnostics').addEventListener('click', async () => {
  setStatus('正在准备脱敏诊断文件…');
  try {
    const saved = await settingsApi.exportDiagnostics();
    setStatus(saved ? '诊断文件已保存。' : '已取消导出。');
  } catch (error) {
    setStatus(userFacingError(error, '诊断文件导出失败。'));
  }
});

document.getElementById('login').addEventListener('click', async () => {
  setStatus('正在打开登录页面…');
  await settingsApi.openLoginPage();
});

document.getElementById('detect-platform-browser').addEventListener('click', async () => {
  platformBrowserStatus.textContent = '正在启动浏览器做一次握手检测…';
  await loadPlatformBrowser(true);
});

syncProxyFields();
// AI-43：全局开关/工作区策略只读拉取独立于首屏 Loads；失败由 renderReadiness 如实展示，不阻塞既有初始化。
void loadReadiness();
if (!embeddedPanel) activateSettingsTab('connection');
const initialLoads = embeddedPanel === 'connection' ? [loadInfo()]
  : embeddedPanel === 'ai' ? [loadModels(), loadRoutes()]
    : embeddedPanel === 'account-device' ? [loadInfo(), loadDevices(), loadPlatformBrowser()]
      : embeddedPanel === 'diagnostics' ? [loadInfo()]
        : embeddedPanel === 'devices' ? []
          : [loadInfo(), loadModels(), loadRoutes(), loadDevices(), loadPlatformBrowser()];
void Promise.all(initialLoads).finally(() => {
  if (!embeddedPanel) return;
  activePanelNames.forEach(savePanelBaseline);
  document.getElementById('settings-content').inert = false;
  document.querySelector(`[data-settings-panel="${activePanelNames[0]}"] > h2`)?.focus();
  updateLocalState();
});
