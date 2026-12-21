const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  defaultRulePackPath,
  loadRulePack,
  validateRulePack,
  evaluateRulePackBreaker,
} = require('../.build/platforms/rules/rulepack-loader.js');

const BUILD_PACK_PATH = path.join(__dirname, '..', '.build', 'platforms', 'rules', 'xhs.default.json');
const BASE_PACK = JSON.parse(fs.readFileSync(BUILD_PACK_PATH, 'utf8'));

function clone() {
  return JSON.parse(JSON.stringify(BASE_PACK));
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ops-rulepack-'));
}

function writeJSON(dir, name, value) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

function withTemp(fn) {
  const dir = tempDir();
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('内置 xhs 规则包可经通用加载器读取，深度冻结且字段完整', () => {
  assert.equal(path.basename(defaultRulePackPath('xhs')), 'xhs.default.json');
  const result = loadRulePack('xhs');
  assert.equal(result.source, 'default');
  assert.ok(result.pack, '内置包必须非空');
  assert.equal(result.pack.platform, 'xhs');
  assert.equal(Object.isFrozen(result.pack), true);
  assert.equal(Object.isFrozen(result.pack.selectors), true);
  assert.equal(Object.isFrozen(result.pack.anchors.prefill), true);
  for (const key of ['adapter_version', 'publish_adapter_version', 'mapping_version', 'updated_at']) {
    assert.ok(result.pack[key] !== undefined && result.pack[key] !== '', `字段 ${key} 不得为空`);
  }
});

test('未登记轮廓的 planned 平台不加载内置包，产生 platform_schema_changed 熔断信号', () => {
  const result = loadRulePack('bilibili');
  assert.equal(result.source, 'none');
  assert.equal(result.pack, null);
  assert.ok(result.breaker, '必须给出熔断信号');
  assert.equal(result.breaker.signal, 'platform_schema_changed');
  assert.equal(result.breaker.platform, 'bilibili');
  assert.match(result.breaker.reason, /rulepack_not_builtin/);

  const validated = validateRulePack('bilibili', {});
  assert.equal(validated.ok, false);
  assert.match(validated.reason, /platform_profile_unregistered/);
});

test('合法热更新缓存优先加载，版本/锚点随缓存值变化且包被冻结', () => withTemp((dir) => {
  const custom = clone();
  custom.anchors.account = 'xhs-account-generic-cache';
  custom.adapter_version = 'xhs-generic-cache-2';
  custom.mapping_version = 2;
  const cachePath = writeJSON(dir, 'xhs.json', custom);

  const observed = [];
  const result = loadRulePack('xhs', { cachePath, onBreaker: (signal) => observed.push(signal) });
  assert.equal(result.source, 'cache');
  assert.equal(result.pack.anchors.account, 'xhs-account-generic-cache');
  assert.equal(result.pack.adapter_version, 'xhs-generic-cache-2');
  assert.equal(result.pack.mapping_version, 2);
  assert.equal(Object.isFrozen(result.pack), true);
  assert.equal(observed.length, 0, '合法缓存不得触发熔断');
}));

test('坏 JSON / schema 非法 / 混入发布词均安全回落内置包并触发熔断', () => withTemp((dir) => {
  const broken = writeJSON(dir, 'broken.json', '{ "schema_version": 1,');
  const r1 = loadRulePack('xhs', { cachePath: broken });
  assert.equal(r1.source, 'default');
  assert.match(r1.fallbackReason, /cache_json_invalid/);
  assert.equal(r1.breaker.signal, 'platform_schema_changed');

  const badSchema = clone();
  delete badSchema.anchors.editor;
  const r2 = loadRulePack('xhs', { cachePath: writeJSON(dir, 'schema.json', badSchema) });
  assert.equal(r2.source, 'default');
  assert.match(r2.fallbackReason, /cache_validation_failed/);

  const publishWord = clone();
  publishWord.selectors.draft_save_texts = ['保存草稿', '立即发布'];
  const r3 = loadRulePack('xhs', { cachePath: writeJSON(dir, 'publish-word.json', publishWord) });
  assert.equal(r3.source, 'default');
  assert.match(r3.fallbackReason, /发布/);
  assert.equal(r3.breaker.platform, 'xhs');
}));

test('恶意 URL（后缀注入 / http / 账号密码）全部拒收', () => withTemp((dir) => {
  const variants = [
    ['suffix.json', 'https://xiaohongshu.com.evil.example/publish'],
    ['http.json', 'http://creator.xiaohongshu.com/publish'],
    ['credentials.json', 'https://user:pass@creator.xiaohongshu.com/publish'],
  ];
  for (const [name, url] of variants) {
    const pack = clone();
    pack.urls.publish = url;
    const result = loadRulePack('xhs', { cachePath: writeJSON(dir, name, pack) });
    assert.equal(result.source, 'default');
    assert.match(result.fallbackReason, /cache_validation_failed/);
  }
}));

test('evaluateRulePackBreaker：适配器或映射版本变化返回熔断信号，一致时返回 null', () => {
  const pack = loadRulePack('xhs').pack;
  assert.equal(evaluateRulePackBreaker('xhs', pack.adapter_version, pack.mapping_version, pack), null);

  const adapterChanged = evaluateRulePackBreaker('xhs', 'xhs-fill-v0', pack.mapping_version, pack);
  assert.ok(adapterChanged);
  assert.equal(adapterChanged.signal, 'platform_schema_changed');
  assert.match(adapterChanged.reason, /adapter_version_changed/);

  const mappingChanged = evaluateRulePackBreaker('xhs', pack.adapter_version, 99, pack);
  assert.ok(mappingChanged);
  assert.match(mappingChanged.reason, /mapping_version_changed/);
});
