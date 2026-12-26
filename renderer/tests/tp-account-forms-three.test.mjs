// TP-F01：账号新建表单放开三平台（B站/头条/视频号）后的源码契约。
// 只校验 account-forms.tsx 与注册表的一致性，不启动界面。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, '..');

async function readSource(relative) {
  return fs.readFile(path.join(rendererRoot, relative), 'utf8');
}

test('主推平台从 PLATFORM_REGISTRY 派生，不再硬编码 wechat_mp/xhs', async () => {
  const source = await readSource('components/account-forms.tsx');
  assert.match(source, /import\s+\{[^}]*PLATFORM_REGISTRY[^}]*\}\s+from\s+'\.\.\/\.\.\/shared\/platform-registry'/);
  assert.match(source, /const PRIMARY_PLATFORMS: Platform\[\] = PLATFORM_REGISTRY/);
  assert.match(source, /\.filter\(\(p\) => p\.status === 'available'\)/);
  assert.match(source, /\.sort\(\(a, b\) => a\.order - b\.order\)/);
  assert.match(source, /\.map\(\(p\) => p\.key as Platform\)/);
  // 不再保留只含两个平台的硬编码字面量。
  assert.equal(source.includes("['wechat_mp', 'xhs']"), false);
  assert.doesNotMatch(source, /PRIMARY_PLATFORMS[^=]*=\s*\[[^\]]*'wechat_mp'/);
});

test('平台注册表包含 5 个 available 平台', async () => {
  const registry = await readSource('../shared/platform-registry.ts');
  for (const key of ['wechat_mp', 'xhs', 'toutiao', 'wechat_channels', 'bilibili']) {
    const re = new RegExp(`"key": "${key}",[\\s\\S]{0,200}?"status": "available"`);
    assert.match(registry, re, `注册表缺少 available 平台：${key}`);
  }
});

test('平台副标题查表覆盖公众号与三平台', async () => {
  const source = await readSource('components/account-forms.tsx');
  assert.match(source, /wechat_mp:\s*'官方草稿箱'/);
  for (const key of ['xhs', 'bilibili', 'wechat_channels']) {
    assert.match(source, new RegExp(`${key}:\\s*'桌面填入并存草稿，人工发布'`), `缺少副标题映射：${key}`);
  }
  assert.match(source, /toutiao:\s*'桌面填入自动保存草稿，人工发布'/);
  // 主推网格改用副标题函数，不再用旧三元文案。
  assert.match(source, /platformSubtitleOf\(p\)/);
  assert.equal(source.includes('人工发布，无需接口凭证'), false);
});

test('namePlaceholder 补全视频号与 B站 示例文案', async () => {
  const source = await readSource('components/account-forms.tsx');
  assert.match(source, /platform === 'wechat_channels'\s*\?\s*'例如：小周读书视频号'/);
  assert.match(source, /platform === 'bilibili'\s*\?\s*'例如：小周科普B站号'/);
  assert.match(source, /platform === 'toutiao'\s*\?\s*'例如：小周的阅读笔记'/);
});

test('保留头条 Experimental 折叠与收起回落逻辑', async () => {
  const source = await readSource('components/account-forms.tsx');
  assert.match(source, /const EXPERIMENTAL_PLATFORMS = REGISTRY_AVAILABLE\.filter\(\(p\) => p\.experimental\)/);
  assert.match(source, /useState\(defaultPlatform === 'toutiao'\)/);
  assert.match(source, /if \(platform === 'toutiao'\) pick\('wechat_mp'\)/);
  assert.match(source, /data-testid="toggle-experimental-platforms"/);
  assert.match(source, /aria-expanded=\{showExperimental\}/);
  // 主推网格排除实验平台，避免头条在网格与折叠区重复出现。
  assert.match(source, /const PRIMARY_VISIBLE_PLATFORMS = PRIMARY_PLATFORMS\.filter\(\(p\) => !isExperimentalPlatform\(p\)\)/);
  assert.match(source, /\{PRIMARY_VISIBLE_PLATFORMS\.map\(\(p\) => \(/);
});
