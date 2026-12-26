// TP-F03：账号设置页 5 平台展示、?platform= 预选与三平台文案的源码契约。
// 只校验 Accounts.tsx 与注册表的一致性，不启动界面；不改任何既有测试。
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

test('连接卡片渲染判断由注册表 available 平台派生（5 平台），不再硬编码三平台', async () => {
  const source = await readSource('pages/settings/Accounts.tsx');
  assert.match(source, /import\s+\{\s*availablePlatforms\s*\}\s+from\s+'\.\.\/\.\.\/\.\.\/shared\/platform-registry'/);
  assert.match(source, /const AVAILABLE_PLATFORMS = availablePlatforms\(\)/);
  assert.match(source, /const CONNECTION_CARD_PLATFORMS: string\[\] = AVAILABLE_PLATFORMS\.map\(\(p\) => p\.key\)/);
  assert.match(source, /const platformConnectionCard = CONNECTION_CARD_PLATFORMS\.includes\(account\.platform\)/);
  // 不再保留只含三个平台的硬编码字面量，也不 import F02 的组件常量。
  assert.equal(source.includes("['wechat_mp', 'xhs', 'toutiao'] as string[]"), false);
  assert.equal(/SUPPORTED_DESKTOP_LOGIN_PLATFORMS/.test(source), false);
});

test('createPlatform 从注册表 available keys 派生，支持 ?platform=bilibili 等预选', async () => {
  const source = await readSource('pages/settings/Accounts.tsx');
  assert.match(source, /const AVAILABLE_PLATFORM_KEYS: Platform\[\] = AVAILABLE_PLATFORMS\.map\(\(p\) => p\.key as Platform\)/);
  assert.match(source, /const createPlatform = AVAILABLE_PLATFORM_KEYS\.find\(\(p\) => p === params\.get\('platform'\)\)/);
  assert.equal(source.includes("['wechat_mp', 'xhs', 'toutiao'] as Platform[]"), false);
  // 预选结果直接交给 AccountCreateForm 作为 defaultPlatform。
  assert.match(source, /<AccountCreateForm[\s\S]{0,200}?defaultPlatform=\{createPlatform\}/);

  // 注册表确实包含 5 个 available 平台（含 B站/视频号/头条），youtube 仍为 planned。
  const registry = await readSource('../shared/platform-registry.ts');
  for (const key of ['wechat_mp', 'xhs', 'toutiao', 'wechat_channels', 'bilibili']) {
    const re = new RegExp(`"key": "${key}",\\s*"label": "[^"]+",[\\s\\S]{0,200}?"status": "available"`);
    assert.match(registry, re, `注册表缺少 available 平台：${key}`);
  }
  assert.match(registry, /"key": "youtube",\s*"label": "[^"]+",[\s\S]{0,200}?"status": "planned"/);
});

test('三平台文案：头条保留实验平台徽章并更新说明，B站/视频号展示本机会话与同步边界', async () => {
  const source = await readSource('pages/settings/Accounts.tsx');
  // 头条保留「实验平台」徽章（Q-TP-01=A）。
  assert.match(source, /今日头条 · 实验平台/);
  assert.match(source, /<Badge tone="gray">实验平台<\/Badge>/);
  assert.match(source, /current\.platform === 'toutiao' \? '实验平台' : '会话保存在本机'/);
  // 头条说明改为扫码连接 + 桌面填单自动保存草稿，后台数据同步暂未开启。
  assert.match(source, /toutiao: '支持本机扫码连接与桌面填单自动保存草稿；后台数据同步暂未开启。'/);
  // B站/视频号展示「会话保存在本机」「同步按连接设置」。
  assert.match(source, /bilibili: '会话保存在本机；同步按连接设置。'/);
  assert.match(source, /wechat_channels: '会话保存在本机；同步按连接设置。'/);
  assert.match(source, /<PlatformMark platform="bilibili" \/>/);
  assert.match(source, /<PlatformMark platform="wechat_channels" \/>/);
  assert.match(source, /<Badge tone="ink">会话保存在本机<\/Badge>/);
  assert.match(source, /<Badge tone="gray">同步按连接设置<\/Badge>/);
  // 删除对头条的绝对化旧文案。
  assert.equal(source.includes('只能通过发布包人工发布'), false);
  assert.equal(source.includes('通过发布包人工发布'), false);
  assert.equal(source.includes('今日头条作品通过「发布包」由你手动发布'), false);
  assert.equal(source.includes('仅支持发布包与手动导入'), false);
});

test('WechatDraftPanel 与 daily_push_limit 仍只限定 wechat_mp，不泛化到新平台', async () => {
  const source = await readSource('pages/settings/Accounts.tsx');
  // 公众号草稿箱面板只对 wechat_mp 渲染，且仅渲染一次。
  assert.match(source, /\{account\.platform === 'wechat_mp' && <WechatDraftPanel account=\{account\} canDelete=\{canManage\} \/>\}/);
  assert.equal((source.match(/<WechatDraftPanel/g) ?? []).length, 1);
  // 每日写入草稿上限的校验、脏态、提交与字段渲染均以 wechat_mp 为门。
  assert.match(source, /account\.platform === 'wechat_mp' && limit !== String\(account\.daily_push_limit\)/);
  assert.match(source, /if \(account\.platform === 'wechat_mp' && \(!Number\.isInteger\(dailyLimit\) \|\| dailyLimit < 1 \|\| dailyLimit > 20\)\)/);
  assert.match(source, /if \(account\.platform === 'wechat_mp'\) body\.daily_push_limit = dailyLimit/);
  assert.match(source, /\{account\.platform === 'wechat_mp' && \(\s*<Field label="每日写入草稿上限"/);
  // 新平台分支不得出现 daily_push_limit 或公众号草稿面板。
  const newPlatformBlocks = source.match(/account\.platform === '(?:bilibili|wechat_channels)'[\s\S]{0,400}/g) ?? [];
  for (const block of newPlatformBlocks) {
    assert.equal(/daily_push_limit|WechatDraftPanel/.test(block), false);
  }
  // 不新增 URL 含 draft 的路由。
  assert.doesNotMatch(source, /path:\s*['"`][^'"`]*draft/i);
  assert.doesNotMatch(source, /navigate\(`[^`]*\/draft/i);
});
