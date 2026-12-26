'use strict';
// TP-C03：采集调度主入口放开与分发。
// 通过 .build 产物验证平台采集 runner 映射表、label 查表、catalog remote_content_type 透传，
// 并用源码函数提取验证新平台登录落点判定与分支接线（不调用真实浏览器/CDP）。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadFunction } = require('./support/source-function.cjs');

const collect = require('../.build/main/platform-collect.js');
const { platformLabelOf } = require('../.build/platforms/platform-meta.js');

const SOURCE_PATH = path.join(__dirname, '..', 'src', 'main', 'platform-collect.ts');
const SOURCE = fs.readFileSync(SOURCE_PATH, 'utf8');

test('TP-C03：runner 映射表覆盖 xhs/wechat_mp/bilibili/wechat_channels', () => {
  assert.equal(typeof collect.platformCollectRunnerFor, 'function');
  assert.equal(collect.platformCollectRunnerFor('xhs'), 'xhs');
  assert.equal(collect.platformCollectRunnerFor('wechat_mp'), 'wechat_mp');
  assert.equal(collect.platformCollectRunnerFor('bilibili'), 'bilibili');
  assert.equal(collect.platformCollectRunnerFor('wechat_channels'), 'wechat_channels');
});

test('TP-C03：bilibili/wechat_channels 分派到各自 runner，绝不落进 xhs', () => {
  for (const platform of ['bilibili', 'wechat_channels']) {
    const runner = collect.platformCollectRunnerFor(platform);
    assert.equal(runner, platform);
    assert.notEqual(runner, 'xhs');
  }
  // 源码接线：两个平台分支分别调用对应采集器，不再共享 xhs 分支。
  assert.match(SOURCE, /else if \(platform === 'bilibili'\)[\s\S]{0,400}collectBilibiliWorks\(/);
  assert.match(SOURCE, /else if \(platform === 'wechat_channels'\)[\s\S]{0,400}collectWechatChannelsWorks\(/);
});

test('TP-C03：默认 A（Q-TP-01=A）下头条无采集 runner，返回不支持', () => {
  assert.equal(collect.platformCollectRunnerFor('toutiao'), null);
  assert.equal(collect.platformCollectRunnerFor('unknown_platform'), null);
  assert.equal(collect.platformCollectRunnerFor(''), null);
  // 未在白名单内时提交 platform_not_supported，而不是静默进入其它平台采集。
  assert.match(SOURCE, /platform_not_supported/);
  const v1Start = SOURCE.indexOf('export async function runPlatformCollect');
  const v1End = SOURCE.indexOf('function pacedPlatformSource');
  assert.ok(v1Start > 0 && v1End > v1Start);
  const v1Body = SOURCE.slice(v1Start, v1End);
  assert.match(v1Body, /platformCollectRunnerFor\(run\.platform\)/);
  assert.doesNotMatch(v1Body, /run\.platform !== 'xhs' && run\.platform !== 'wechat_mp'/);
});

test('TP-C03：platformLabelOf 五个平台中文名与兜底正确', () => {
  assert.equal(platformLabelOf('xhs'), '小红书');
  assert.equal(platformLabelOf('wechat_mp'), '公众号');
  assert.equal(platformLabelOf('toutiao'), '今日头条');
  assert.equal(platformLabelOf('bilibili'), '哔哩哔哩');
  assert.equal(platformLabelOf('wechat_channels'), '微信视频号');
  assert.equal(platformLabelOf('unknown'), '平台');
  assert.doesNotMatch(SOURCE, /platform === 'xhs' \? '小红书'/);
});

test('TP-C03：catalog item 原样透传新 remote_content_type', () => {
  for (const contentType of ['bilibili_video', 'wechat_channels_video', 'wechat_channels_image']) {
    const result = collect.platformV2CatalogItem({
      externalID: 'ext-1',
      accountKey: 'key-1',
      contentType,
      title: '标题',
      authorDisplay: '作者',
      publishedAt: '2026-12-01T00:00:00Z',
      metrics: null,
      upperBound: null
    });
    assert.ok(result.item, `${contentType} 应生成 catalog item`);
    assert.equal(result.item.remote_content_type, contentType);
  }
});

test('TP-C03：新平台登录落点判定按官方域名与登录页特征', () => {
  const isLoggedInLanding = loadFunction('src/main/platform-collect.ts', 'isLoggedInLanding');
  assert.equal(isLoggedInLanding('bilibili', 'https://member.bilibili.com/platform/home'), true);
  assert.equal(isLoggedInLanding('bilibili', 'https://member.bilibili.com/platform/login'), false);
  assert.equal(isLoggedInLanding('bilibili', 'https://passport.bilibili.com/login'), false);
  assert.equal(isLoggedInLanding('wechat_channels', 'https://channels.weixin.qq.com/platform'), true);
  assert.equal(isLoggedInLanding('wechat_channels', 'https://channels.weixin.qq.com/platform/login.html'), false);
  assert.equal(isLoggedInLanding('wechat_channels', 'https://evil.example.com/platform'), false);
  assert.equal(isLoggedInLanding('toutiao', 'https://mp.toutiao.com/profile_v4/index'), true);
  assert.equal(isLoggedInLanding('toutiao', 'https://mp.toutiao.com/auth/page/login'), false);
  assert.equal(isLoggedInLanding('toutiao', 'https://evil.example.com/profile_v4/index'), false);
});
