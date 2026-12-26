// TP-D11：登录身份统一解析分发模块（docs/48 §7.5 第 1 点）。
//
// 职责边界：
// - 只负责「平台名 -> 身份解析 / 能力探针」的纯分发与 LoginIdentity 组装；
//   不发起网络或 CDP 请求、不读写 Cookie、不写平台。
// - 禁止 import platform-login-runtime（防循环依赖）；wechat_mp 与 xhs 的异步能力探针
//   由调用方（TP-L03 在登录运行态中）通过 helpers.probeWechat / helpers.probeXhs 注入。
// - toutiao / bilibili / wechat_channels 直接调用对应平台的纯解析函数；
//   解析器返回 null 时本模块原样返回 null。
// - wechat_mp / xhs 未注入对应 helper 时 fail-closed 返回 null，绝不拿其他平台的
//   payload 或解析器兜底，避免串台。
//
// TP-L03 调用约定：
// - helpers.probeWechat(payload, context)：包装既有公众号身份解析 + 目录能力探针
//   （原 probeWechatLoginIdentity 逻辑），返回统一 LoginIdentity 或 null。
// - helpers.probeXhs(payload, context)：包装既有小红书身份解析 + 能力探针
//   （保留 noteContent / postedNotesReadable 等能力参数，原 probeXhsLoginIdentity 逻辑），
//   返回统一 LoginIdentity 或 null。
// - context 携带 browserVersion / now / currentUserName / expectedKey，由本模块从
//   helpers 顶层字段整理后透传，helper 可据此保持原有行为不变。

import { parseToutiaoIdentity } from './platforms/toutiao';
import { parseBilibiliIdentity, BILIBILI_ADAPTER_VERSION, BILIBILI_MAPPING_VERSION } from './platforms/bilibili';
import { parseChannelsDomIdentity, CHANNELS_ADAPTER_VERSION, CHANNELS_MAPPING_VERSION } from './platforms/channels';
import type { LoginIdentity } from './platform-login-flow';

export type PlatformIdentityPlatform = 'toutiao' | 'bilibili' | 'wechat_channels' | 'wechat_mp' | 'xhs';

export interface PlatformIdentityCapabilities extends Record<string, unknown> {
  login: 'supported';
  profile: 'supported';
  catalog: 'unknown';
  content: 'unknown';
  metrics: 'unknown';
  browserVersion: string;
}

export interface PlatformIdentityHelperContext {
  browserVersion?: string;
  now?: string;
  currentUserName?: string;
  expectedKey?: string | null;
}

export type PlatformIdentityProbe = (
  payload: unknown,
  context: PlatformIdentityHelperContext
) => Promise<LoginIdentity | null> | LoginIdentity | null;

export interface PlatformIdentityHelpers extends PlatformIdentityHelperContext {
  probeWechat?: PlatformIdentityProbe;
  probeXhs?: PlatformIdentityProbe;
}

function helperContext(helpers?: PlatformIdentityHelpers): PlatformIdentityHelperContext {
  if (!helpers) return {};
  const context: PlatformIdentityHelperContext = {};
  if (typeof helpers.browserVersion === 'string') context.browserVersion = helpers.browserVersion;
  if (typeof helpers.now === 'string') context.now = helpers.now;
  if (typeof helpers.currentUserName === 'string') context.currentUserName = helpers.currentUserName;
  if (helpers.expectedKey !== undefined) context.expectedKey = helpers.expectedKey;
  return context;
}

function buildCapabilities(helpers?: PlatformIdentityHelpers): PlatformIdentityCapabilities {
  return {
    login: 'supported',
    profile: 'supported',
    catalog: 'unknown',
    content: 'unknown',
    metrics: 'unknown',
    browserVersion: typeof helpers?.browserVersion === 'string' ? helpers.browserVersion : ''
  };
}

function normalizeIdentity(value: LoginIdentity | null | undefined): LoginIdentity | null {
  if (!value || typeof value !== 'object') return null;
  const externalAccountKey = typeof value.externalAccountKey === 'string' ? value.externalAccountKey.trim() : '';
  if (!externalAccountKey) return null;
  const rawCapabilities = value.capabilities;
  const capabilities = rawCapabilities && typeof rawCapabilities === 'object' && !Array.isArray(rawCapabilities)
    ? rawCapabilities
    : {};
  return {
    externalAccountKey,
    displayName: typeof value.displayName === 'string' ? value.displayName : '',
    capabilities
  };
}

/**
 * 按平台分发身份解析，返回统一 LoginIdentity（{ externalAccountKey, displayName, capabilities }）。
 * 未登录、非法 payload、未知平台或缺少对应 helper 时返回 null，不抛异常。
 */
export async function parseIdentityByPlatform(
  platform: string,
  payload: unknown,
  helpers?: PlatformIdentityHelpers
): Promise<LoginIdentity | null> {
  if (platform === 'wechat_mp') {
    if (!helpers?.probeWechat) return null;
    return normalizeIdentity(await helpers.probeWechat(payload, helperContext(helpers)));
  }
  if (platform === 'xhs') {
    if (!helpers?.probeXhs) return null;
    return normalizeIdentity(await helpers.probeXhs(payload, helperContext(helpers)));
  }
  if (typeof payload !== 'string') return null;

  if (platform === 'toutiao') {
    const parsed = parseToutiaoIdentity(payload);
    if (!parsed) return null;
    return {
      externalAccountKey: parsed.externalAccountKey,
      displayName: parsed.displayName,
      capabilities: buildCapabilities(helpers)
    };
  }
  if (platform === 'bilibili') {
    const parsed = parseBilibiliIdentity(payload);
    if (!parsed) return null;
    return {
      externalAccountKey: parsed.externalAccountKey,
      displayName: parsed.displayName,
      capabilities: {
        ...buildCapabilities(helpers),
        // TP-Q04：v2 同步 run 冻结并比对适配器/映射版本，B站必须上报真实常量，
        // 否则 run 的 adapter_version 为空、claim 永远匹配不到。
        adapterVersion: BILIBILI_ADAPTER_VERSION,
        mappingVersion: BILIBILI_MAPPING_VERSION
      }
    };
  }
  if (platform === 'wechat_channels') {
    const parsed = parseChannelsDomIdentity(payload);
    if (!parsed) return null;
    return {
      externalAccountKey: parsed.externalAccountKey,
      displayName: parsed.displayName,
      capabilities: {
        ...buildCapabilities(helpers),
        // v2 同步 run 冻结并比对适配器/映射版本（platform_sync_operations.go 与 claim SQL），
        // 视频号必须上报真实常量，否则 run 的 adapter_version 为空、永远领不到任务。
        adapterVersion: CHANNELS_ADAPTER_VERSION,
        mappingVersion: CHANNELS_MAPPING_VERSION
      }
    };
  }
  return null;
}
