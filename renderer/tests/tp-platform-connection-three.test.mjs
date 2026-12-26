// TP-F02：platform-connection.tsx 连接卡片与登录平台类型放开后的源码契约。
// 只校验源码与共享类型声明，不启动界面。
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

test('不再用 platform !== toutiao 阻断连接/策略/能力查询', async () => {
  const source = await readSource('components/platform-connection.tsx');
  assert.equal(source.includes("platform !== 'toutiao'"), false);
  assert.doesNotMatch(source, /if\s*\(platform === 'toutiao'\)\s*\{/);
  assert.match(source, /enabled:\s*supportsDesktopLogin && !!me\?\.workspace\.id/);
  assert.match(source, /useDesktopCapabilities\(desktopPresentation && supportsDesktopLogin\)/);
  assert.match(source, /enabled:\s*desktopPresentation && !!connection && supportsDesktopLogin/);
});

test('桌面登录平台集合与 loginPlatform 支持 5 平台', async () => {
  const source = await readSource('components/platform-connection.tsx');
  for (const key of ['wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels']) {
    assert.match(source, new RegExp(`'${key}'`), `缺少桌面登录平台：${key}`);
  }
  assert.match(source, /SUPPORTED_DESKTOP_LOGIN_PLATFORMS:\s*ReadonlySet<string>\s*=\s*new Set\(\[/);
  assert.match(source, /const loginPlatform = SUPPORTED_DESKTOP_LOGIN_PLATFORMS\.has\(platform\) \? \(platform as DesktopLoginPlatform\) : null/);
  assert.match(source, /import type \{ DesktopLoginPlatform \} from '@\/lib\/desktop-presentation'/);
});

test('DesktopLoginPlatform / DesktopUiPlatform 类型已扩为 5 平台联合类型', async () => {
  const types = await readSource('lib/desktop-presentation.d.ts');
  const union = /export type DesktopLoginPlatform = 'wechat_mp' \| 'xhs' \| 'toutiao' \| 'bilibili' \| 'wechat_channels'/;
  assert.match(types, union);
  assert.match(types, /export type DesktopUiPlatform = DesktopLoginPlatform/);
});

test('头条按 capabilities.collect 禁用同步并给出指定提示', async () => {
  const source = await readSource('components/platform-connection.tsx');
  assert.match(source, /const supportsCollection = descriptor\?\.capabilities\.collect === true/);
  assert.match(source, /const TOUTIAO_SYNC_DISABLED_REASON = '头条当前仅支持桌面填单进草稿，暂未开启后台数据同步'/);
  assert.match(source, /if \(!supportsCollection\) return isToutiao \? TOUTIAO_SYNC_DISABLED_REASON/);
  assert.match(source, /disabled=\{busy !== '' \|\| !!accountSyncReason\}/);
});

test('指标刷新未开平台提示使用账号同步更新指标', async () => {
  const source = await readSource('components/platform-connection.tsx');
  assert.match(source, /const supportsMetrics = descriptor\?\.capabilities\.metrics === true/);
  assert.match(source, /请使用账号同步更新指标/);
  assert.match(source, /disabled=\{busy !== '' \|\| !!metricsRefreshReason\}/);
});
