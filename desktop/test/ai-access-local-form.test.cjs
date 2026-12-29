// AI-40（C01）：本机模型表单渐进披露静态/DOM 守卫。
//
// 本任务只把「代理三项 + 图片 CDN 域名」收进默认折叠的语义化 <details>
// 「高级连接设置」，不允许删除/改名任何控件、改变默认值、校验、保存逻辑、
// 回环强制直连、密钥留空保留、代理三模式与 CDN 精确匹配白名单（F-04/F-05/F-06/F-07/F-41）。
// 本文件只做源码静态断言（与 desktop-settings-ui.test.cjs 同风格，不依赖 jsdom）。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const settingsDir = path.join(__dirname, '..', 'public', 'settings');
const settingsHtml = fs.readFileSync(path.join(settingsDir, 'index.html'), 'utf8');
const settingsScript = fs.readFileSync(path.join(settingsDir, 'settings.js'), 'utf8');
const settingsCss = fs.readFileSync(path.join(settingsDir, 'settings.css'), 'utf8');
// 主进程侧本机模型校验（只读核对，AI-40 不修改 desktop/src/**）。
const modelsClientSource = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'client', 'models.ts'),
  'utf8'
);

const FORM_OPEN = '<form id="model-form">';
const formStart = settingsHtml.indexOf(FORM_OPEN);
assert.ok(formStart >= 0, '缺少 #model-form');
const formEnd = settingsHtml.indexOf('</form>', formStart);
assert.ok(formEnd > formStart, '缺少 #model-form 闭合标签');
const formHtml = settingsHtml.slice(formStart, formEnd);

const detailsMatch = formHtml.match(/<details\b([^>]*)>/);
assert.ok(detailsMatch, '本机模型表单缺少高级连接设置 <details>');
assert.equal((formHtml.match(/<details\b/g) ?? []).length, 1, '表单内只能有一个高级折叠');
const detailsOpenTag = detailsMatch[0];
const detailsAttrs = detailsMatch[1];
const detailsStart = formHtml.indexOf(detailsOpenTag);
const detailsClose = formHtml.indexOf('</details>', detailsStart);
assert.ok(detailsClose > detailsStart, '缺少 </details>');
const detailsHtml = formHtml.slice(detailsStart, detailsClose + '</details>'.length);
const detailsInner = detailsHtml.slice(detailsOpenTag.length, detailsHtml.length - '</details>'.length);

function hasId(scope, id) {
  return new RegExp(`\\bid="${id}"`).test(scope);
}

function tagFor(id) {
  const match = settingsHtml.match(
    new RegExp(`<(?:input|select|textarea|button)\\b[^>]*\\bid="${id}"[^>]*>`)
  );
  assert.ok(match, `页面缺少控件 #${id}`);
  return match[0];
}

test('AI-40：代理三项与 CDN 域名在「高级连接设置」details 内且默认折叠', () => {
  // 语义化 details，标题必须是「高级连接设置」，且默认不带 open。
  assert.match(detailsOpenTag, /^<details\b/);
  assert.doesNotMatch(detailsAttrs, /(^|\s)open(\s|=|$)/, '高级连接设置必须默认折叠（不得带 open）');
  assert.match(detailsHtml, /<summary>\s*高级连接设置\s*<\/summary>/);
  assert.equal((detailsHtml.match(/<summary\b/g) ?? []).length, 1);
  assert.match(detailsOpenTag, /data-testid="local-model-advanced-settings"/);

  for (const id of [
    'model-proxy-mode',
    'model-proxy-url',
    'model-proxy-username',
    'model-proxy-password',
    'allowed-image-hosts',
  ]) {
    assert.ok(hasId(detailsInner, id), `高级字段 #${id} 必须位于折叠 details 内`);
  }

  // 随字段移动的说明文案必须保留在折叠内，避免丢失回环/CDN 规则提示。
  assert.match(detailsInner, /回环模型强制直连/);
  assert.match(detailsInner, /只按完整域名匹配，不支持通配符/);
  assert.match(detailsInner, /与模型 API 不同源的地址必须是 HTTPS/);
});

test('AI-40：基础四项（名称/地址/模型名/API Key）保留在折叠外部且相对顺序不变', () => {
  for (const id of ['model-name', 'base-url', 'model-names', 'api-key']) {
    assert.ok(hasId(formHtml, id), `基础字段 #${id} 必须仍在表单内`);
    assert.ok(!hasId(detailsInner, id), `基础字段 #${id} 不应被收进高级折叠`);
  }

  const position = (id) => formHtml.indexOf(`id="${id}"`);
  assert.ok(position('model-name') < position('base-url'));
  assert.ok(position('base-url') < position('model-names'));
  assert.ok(position('model-names') < position('api-key'));
  assert.ok(position('api-key') < detailsStart, '基础四项应位于高级折叠之前');
  assert.ok(detailsClose < formHtml.indexOf('id="save-model"'), '保存按钮应在折叠之后且仍在表单内');

  // 折叠内部保持原有相对顺序：代理模式 → 主机端口 → 用户名 → 密码 → CDN 域名。
  const innerPosition = (id) => detailsInner.indexOf(`id="${id}"`);
  assert.ok(innerPosition('model-proxy-mode') < innerPosition('model-proxy-url'));
  assert.ok(innerPosition('model-proxy-url') < innerPosition('model-proxy-username'));
  assert.ok(innerPosition('model-proxy-username') < innerPosition('model-proxy-password'));
  assert.ok(innerPosition('model-proxy-password') < innerPosition('allowed-image-hosts'));
});

test('AI-40：本机模型表单全部原有 id 与关键属性完整保留，无字段删除', () => {
  const retainedIds = [
    'model-select', 'refresh-models',
    'model-name', 'base-url',
    'model-proxy-mode', 'model-proxy-url', 'model-proxy-username', 'proxy-auth-state',
    'model-proxy-password', 'model-names', 'allowed-image-hosts',
    'api-key', 'key-state',
    'save-model', 'delete-model', 'clear-form',
  ];
  for (const id of retainedIds) {
    assert.ok(hasId(settingsHtml, id), `原有控件 #${id} 被删除`);
  }

  // 关键默认值/约束属性原样保留。
  assert.match(tagFor('model-name'), /maxlength="80"/);
  assert.match(tagFor('model-name'), /required/);
  assert.match(tagFor('base-url'), /type="url"/);
  assert.match(tagFor('base-url'), /maxlength="500"/);
  assert.match(tagFor('base-url'), /required/);
  assert.match(tagFor('model-names'), /rows="3"/);
  assert.match(tagFor('model-names'), /required/);
  assert.match(tagFor('api-key'), /type="password"/);
  assert.match(tagFor('api-key'), /maxlength="4096"/);
  assert.match(tagFor('api-key'), /autocomplete="new-password"/);
  assert.match(tagFor('model-proxy-password'), /type="password"/);
  assert.match(tagFor('model-proxy-password'), /maxlength="4096"/);
  assert.match(tagFor('model-proxy-username'), /maxlength="1024"/);
  assert.match(tagFor('allowed-image-hosts'), /maxlength="1000"/);
  assert.match(tagFor('save-model'), /type="submit"/);
  assert.match(tagFor('delete-model'), /type="button"/);
  assert.match(tagFor('delete-model'), /\bhidden\b/);
  assert.match(tagFor('clear-form'), /type="button"/);

  // label for 关联不丢失（含折叠内字段）。
  for (const id of ['model-name', 'base-url', 'model-proxy-mode', 'model-proxy-url',
    'model-proxy-username', 'model-proxy-password', 'model-names',
    'allowed-image-hosts', 'api-key']) {
    assert.match(settingsHtml, new RegExp(`<label[^>]*for="${id}"`), `缺少 label[for=${id}]`);
  }

  // 面板 testid 与其他五个设置面板不受影响。
  assert.match(settingsHtml, /data-settings-panel="models"\s+data-testid="s05-models"|data-testid="s05-models"[^>]*data-settings-panel="models"/);
  for (const testid of ['s05-connection', 's05-models', 's05-selftest', 's05-routes',
    's05-account-device', 's05-diagnostics']) {
    assert.ok(settingsHtml.includes(`data-testid="${testid}"`), `缺少面板 testid ${testid}`);
  }
});

test('AI-40/F-06：代理三模式（直连/系统/手动）选项与回环强制直连逻辑不变', () => {
  const proxySelectBlock = settingsHtml.match(
    /<select id="model-proxy-mode">([\s\S]*?)<\/select>/
  );
  assert.ok(proxySelectBlock, '缺少 #model-proxy-mode');
  const options = [...proxySelectBlock[1].matchAll(
    /<option value="([^"]+)">([^<]+)<\/option>/g
  )].map((match) => [match[1], match[2]]);
  assert.deepEqual(options, [
    ['direct', '直连'],
    ['system', '系统代理'],
    ['manual', '手动 HTTP(S) 代理'],
  ]);

  // settings.js 中回环判定、强制直连与手动字段启用逻辑原样保留（折叠不改变行为）。
  assert.match(settingsScript, /function syncProxyFields\(\)/);
  assert.ok(settingsScript.includes("host === 'localhost'"));
  assert.ok(settingsScript.includes("host === '::1'"));
  assert.ok(settingsScript.includes('/^127(?:\\.\\d{1,3}){3}$/'), '缺少 127.x 回环正则');
  assert.match(settingsScript, /if \(loopback\) proxyMode\.value = 'direct';/);
  assert.match(settingsScript, /proxyMode\.disabled = loopback;/);
  assert.match(settingsScript, /const manual = !loopback && proxyMode\.value === 'manual';/);
  assert.match(settingsScript, /proxyUrl\.disabled = !manual;/);
  assert.match(settingsScript, /proxyUsername\.disabled = !manual;/);
  assert.match(settingsScript, /proxyPassword\.disabled = !manual;/);
  // 保存载荷仍提交代理三字段。
  assert.match(settingsScript, /proxyMode: proxyMode\.value,/);
  assert.match(settingsScript, /proxyUrl: proxyUrl\.value,/);
  assert.match(settingsScript, /proxyUsername: proxyUsername\.value,/);
  assert.match(settingsScript, /proxyPassword: proxyPassword\.value,/);
});

test('AI-40/F-04/F-41：密钥留空保留、保存后清空与本机加密存储边界不变', () => {
  // 页面文案：留空保留已保存密钥/代理凭证，且明确本机系统加密存储、不回传业务页面。
  assert.match(settingsHtml, /留空保留已保存的密钥/);
  assert.match(settingsHtml, /代理地址不变时，留空保留已保存凭证/);
  assert.match(settingsHtml, /本地模型密钥只保存在此 Windows 用户的系统加密存储中/);
  assert.match(settingsHtml, /API Key 只保存在此 Windows 用户的系统加密存储中，不会返回业务页面/);
  assert.match(settingsHtml, /本地 AI 密钥不会传回页面脚本或写入线上配置/);

  // 选择已保存配置时只显示掩码状态，密钥框留空；保存成功后清空内存输入。
  assert.match(settingsScript, /凭证已保存；留空保持不变/);
  assert.match(settingsScript, /留空保持不变/);
  assert.match(settingsScript, /apiKey\.value = '';/);
  assert.match(settingsScript, /proxyUsername\.value = '';/);
  assert.match(settingsScript, /proxyPassword\.value = '';/);
  assert.match(settingsScript, /密钥未返回页面/);

  // 本机设置页只经 preload 桥调用主进程，不直接发 HTTP，也不引用服务端密钥字段。
  assert.match(settingsScript, /window\.opsDesktopSettings/);
  assert.match(settingsScript, /settingsApi\.saveModel\(/);
  assert.doesNotMatch(settingsScript, /\bfetch\s*\(/, '设置页不得新增直接网络请求');
  assert.doesNotMatch(settingsScript, /XMLHttpRequest/);
  assert.doesNotMatch(settingsScript, /api_key_enc/, '本机表单不得写入服务端 api_key_enc 字段');

  // 主进程侧 safeStorage 加密与代理凭证校验仍在（desktop/src 本任务不改，只读核对）。
  assert.match(modelsClientSource, /代理用户名和密码必须同时填写/);
});

test('AI-40/F-07：图片 CDN 完整域名精确匹配/HTTPS 白名单的页面规则与提交解析不变', () => {
  // 页面规则文案保留在折叠内（见上一用例），提交时仍按空白/逗号拆分并过滤空项。
  assert.match(
    settingsScript,
    /allowedImageHosts:\s*allowedImageHosts\.value\.split\(\/\[\\s,，\]\+\/\)\.map\(\(item\) => item\.trim\(\)\)\.filter\(Boolean\)/
  );
  // 主进程白名单校验未被本任务改动：仅接受精确公网域名、HTTPS 归一化、数量上限。
  assert.match(modelsClientSource, /图片 CDN 域名最多只能设置 50 个/);
  assert.match(modelsClientSource, /图片 CDN 域名无效/);
  assert.match(modelsClientSource, /图片 CDN 只允许精确的公网域名/);
  assert.match(modelsClientSource, /new URL\(`https:\/\/\$\{value\}`\)/);
});

test('AI-40：折叠样式只新增容器规则并沿用桌面蓝主题变量，不整体换色', () => {
  assert.match(settingsCss, /\.advanced-connection\s*\{/);
  assert.match(settingsCss, /\.advanced-connection > summary\s*\{/);
  assert.match(settingsCss, /\.advanced-connection\[open\] > summary::before/);
  assert.match(settingsCss, /var\(--border\)/);
  assert.match(settingsCss, /var\(--subtle\)/);
  assert.match(settingsCss, /var\(--accent\)/);
  // 既有品牌色盘与深色主题保持不变（用户偏好：保留桌面蓝 #265CE8）。
  assert.match(settingsCss, /:root\s*\{[^}]*--accent:\s*#265CE8/);
  assert.match(settingsCss, /:root\[data-theme="dark"\]\s*\{[^}]*--accent:\s*#6DA2FF/);
});

test('AI-40：settings.js 引用的全部控件 id 仍存在于页面（折叠不破坏绑定）', () => {
  const expectedIds = [...settingsScript.matchAll(/getElementById\('([^']+)'\)/g)]
    .map((match) => match[1]);
  assert.ok(expectedIds.length > 20);
  for (const id of expectedIds) {
    assert.ok(hasId(settingsHtml, id), `settings.js 引用的控件 #${id} 在页面中缺失`);
  }
});
