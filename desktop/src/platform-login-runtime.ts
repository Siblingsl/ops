// 将分步登录接到既有 profile、浏览器/CDP 和服务端连接协议；不收集作品。
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createPageResponseSource, PLATFORM_LOGIN_URLS, probeIdentity, type PlatformLoginPlatform, type PlatformLoginSession } from './platform-login';
import { accountProfileSlot, buildProfileMeta, checkQuota, readAccountProfile, saveAccountProfile, type AccountProfileMeta, type AccountProfileScope } from './platform-profile';
import { selectLoginBrowser, trustedLoginBrowsers, type LoginBrowserFamily } from './platform-browser-trust';
import { createCDPClient, launchPlatformBrowser, PLATFORM_BROWSER_NAMES, PlatformBrowserError, isAllowedPlatformUrl } from './platform-worker';
import { installLoginNavigationPolicy } from './platform-login-policy';
import { parseIdentity as parseXhsIdentity, probeCapabilities as xhsCapabilities, probeNoteContent, probePostedNotesCapabilities } from './platforms/xhs';
import { parseIdentity as parseWechatIdentity, probeCapabilities as wechatCapabilities, probePublishedListReadable } from './platforms/wechat-mp';
import { parseIdentityByPlatform, type PlatformIdentityHelperContext } from './platform-identity';
import { collectWechatChannelsWorks } from './platforms/channels-collect';
import { collectBilibiliWorks } from './platforms/bilibili-collect';
import type { PlatformCollectionCapability } from './platform-capability';
import type { LoginHandle, LoginIdentity } from './platform-login-flow';
import type { DesktopClient } from './desktop-client';

const locks = new Set<string>();
interface RuntimeHandle extends LoginHandle { profileDir: string; meta: AccountProfileMeta }

// 登录身份能力只认服务端下发的能力开关，不再按平台名硬编码拦截。
export function platformLoginSupported(capability: PlatformCollectionCapability | null | undefined, platform: string): boolean {
  return capability?.enabled === true && capability.platforms.includes(platform);
}

export function assertPlatformLoginSupported(capability: PlatformCollectionCapability | null | undefined, platform: string): void {
  if (!platformLoginSupported(capability, platform)) {
    throw new PlatformBrowserError('platform_capability_denied', '身份能力尚未验证，请继续人工回填');
  }
}

export async function probeXhsIdentityOnly(session: PlatformLoginSession, expectedKey: string | null, browserVersion: string, now: string): Promise<LoginIdentity | null> {
  const result = await probeIdentity(session);
  if (!result.loggedIn || !result.payload) return null;
  const identity = parseXhsIdentity(JSON.parse(result.payload));
  if (!identity.externalAccountKey) return null;
  return {
    externalAccountKey: identity.externalAccountKey,
    displayName: identity.redId || identity.externalAccountKey,
    capabilities: {}
  };
}

export async function probeXhsLoginIdentity(session: PlatformLoginSession, expectedKey: string | null, browserVersion: string, now: string): Promise<LoginIdentity | null> {
  const result = await probeIdentity(session);
  if (!result.loggedIn || !result.payload) return null;
  return probeXhsIdentityFromPayload(session, result.payload, expectedKey, browserVersion, now);
}

async function probeXhsIdentityFromPayload(session: PlatformLoginSession, payload: string, expectedKey: string | null, browserVersion: string, now: string): Promise<LoginIdentity | null> {
  const identity = parseXhsIdentity(JSON.parse(payload));
  let listReadable = false;
  let perNoteMetricsReadable = false;
  let noteContent: Awaited<ReturnType<typeof probeNoteContent>> | null = null;
  // A recheck must never read the works of an account different from the existing connection.
  if (!expectedKey || expectedKey === identity.externalAccountKey) {
    try {
      // 一次签名请求同时核验目录与单篇指标：指标本来就随列表返回，分两次会连发签名 GET。
      const source = createPageResponseSource(session);
      const probe = await probePostedNotesCapabilities(source);
      listReadable = probe.listReadable;
      perNoteMetricsReadable = probe.perNoteMetricsReadable;
      // CF-PS-07：列表可读后紧接着对同一账号的一条已发布作品做真实正文探测。
      // 只有确实读到非空正文，xhsCapabilities 才会把 noteContent 置 supported；
      // 读不到时保留原因码并维持 unknown，绝不硬写 supported。
      if (probe.firstPublishedNoteId) noteContent = await probeNoteContent(source, probe.firstPublishedNoteId);
    } catch {
      // Identity can still be reviewed while an unverified catalog remains closed.
    }
  }
  return {
    externalAccountKey: identity.externalAccountKey,
    displayName: identity.redId || identity.externalAccountKey,
    capabilities: {
      ...xhsCapabilities({ mainSiteLoggedIn: true, identity, postedNotesReadable: listReadable, followerInfoReadable: false, now, noteContent }),
      workList: listReadable ? 'supported' : 'unknown',
      // 只有真正在列表响应里读到过计数才声称可读；读不到就保持 unknown，
      // 否则 v2 同步会在 catalog 之后跳过整个 metrics 阶段（metrics_capability_unverified）。
      perNoteMetrics: listReadable && perNoteMetricsReadable ? 'supported' : 'unknown',
      followerTotal: 'unknown',
      browserVersion
    }
  };
}

export async function probeWechatLoginIdentity(session: PlatformLoginSession, identityPayload: unknown, currentUserName: string | undefined, browserVersion: string, now: string): Promise<LoginIdentity> {
  const identity = parseWechatIdentity(identityPayload, currentUserName);
  // 与小红书一致：登录核验时实测一页发表记录是否可读，可读才把目录与单篇指标
  // 能力标为 supported；失败保持 unknown，不虚构能力（同步入口按能力放行）。
  let listReadable = false;
  try {
    await probePublishedListReadable(createPageResponseSource(session));
    listReadable = true;
  } catch {
    // 身份可以先人工核对；目录能力未核验时同步入口保持关闭。
  }
  return {
    externalAccountKey: identity.externalAccountKey,
    displayName: identity.originalID,
    capabilities: {
      ...wechatCapabilities({ backendLoggedIn: true, identity, listReadable, now }),
      browserVersion
    }
  };
}

// 视频号登录核验时实测作品列表是否可读（TP-Q03）：只有真正拦截到
// post_list 响应才把 catalog 置 supported；读到指标字段才把 metrics 置 supported；
// 真实读到完整视频描述（objectDesc.description）才把 content 置 supported。
// 失败或未观测到一律保持 unknown，不凭空宣称能力（与小红书/公众号探针同口径）。
export async function probeChannelsReadCapabilities(session: PlatformLoginSession, externalAccountKey: string): Promise<{ catalog: string; metrics: string; content: string }> {
  try {
    const result = await collectWechatChannelsWorks(session, {
      externalAccountKey,
      maxPages: 1,
      pageTimeoutMs: 45_000,
      retryTimeoutMs: 20_000,
      paginationTimeoutMs: 20_000
    });
    const listObserved = result.status === 'ok' && result.evidence.post_list_count > 0;
    if (!listObserved) return { catalog: 'unknown', metrics: 'unknown', content: 'unknown' };
    const metricsReadable = result.observations.length > 0 || result.facts.some((fact) =>
      fact.views !== null || fact.finishRate !== null || fact.shares !== null
      || fact.likes !== null || fact.comments !== null || fact.favorites !== null || fact.avgPlayTimeSec !== null
    );
    const contentReadable = result.works.some((work) => work.body_text.trim() !== '');
    return {
      catalog: 'supported',
      metrics: metricsReadable ? 'supported' : 'unknown',
      content: contentReadable ? 'supported' : 'unknown'
    };
  } catch {
    return { catalog: 'unknown', metrics: 'unknown', content: 'unknown' };
  }
}

// TP-Q04：B站登录核验时实测公开空间作品卡片与公开 view 指标是否可读，只有真实读到
// 作品与指标才把 catalog/metrics 标 supported；没有公开作品（无法区分空账号与不可读）
// 或 view 接口 -352 时保持 unknown，绝不凭空宣称能力（与视频号/小红书探针同口径）。
export async function probeBilibiliReadCapabilities(session: PlatformLoginSession, externalAccountKey: string): Promise<{ catalog: string; metrics: string }> {
  const unknown = { catalog: 'unknown', metrics: 'unknown' };
  try {
    const result = await collectBilibiliWorks(session, {
      externalAccountKey,
      maxPages: 1,
      maxItemsPerPage: 3,
      pollIntervalMs: 400,
      maxCardWaitAttempts: 12
    });
    if (!result || result.works.length === 0) return unknown;
    const metricsReadable = result.drafts.length > 0
      || result.works.some((work) => Object.values(work.metrics || {}).some((value) => typeof value === 'number'));
    return { catalog: 'supported', metrics: metricsReadable ? 'supported' : 'unknown' };
  } catch {
    return unknown;
  }
}

export interface PlatformIdentityProbeInput {
  platform: PlatformLoginPlatform;
  session: PlatformLoginSession;
  expectedKey: string | null;
  browserVersion: string;
  now: string;
  wechatPayload?: unknown;
  currentUserName?: string;
}

// 统一登录身份探测分发：公众号与小红书复用既有能力探针，其余平台走统一解析器。
// 小红书正文探针（probeNoteContent）只在 xhs 专用分支内由 probeXhs helper 执行。
export async function probePlatformIdentity(input: PlatformIdentityProbeInput): Promise<LoginIdentity | null> {
  const { platform, session, expectedKey, browserVersion, now } = input;
  const helpers = {
    browserVersion,
    now,
    expectedKey,
    currentUserName: input.currentUserName,
    probeWechat: (payload: unknown, context: PlatformIdentityHelperContext) =>
      probeWechatLoginIdentity(session, payload, context.currentUserName, context.browserVersion ?? browserVersion, context.now ?? now),
    probeXhs: (payload: unknown, context: PlatformIdentityHelperContext) => {
      if (typeof payload !== 'string') return null;
      return probeXhsIdentityFromPayload(session, payload, context.expectedKey ?? null, context.browserVersion ?? browserVersion, context.now ?? now);
    }
  };
  if (platform === 'wechat_mp') {
    if (!input.wechatPayload) return null;
    return parseIdentityByPlatform('wechat_mp', input.wechatPayload, helpers);
  }
  const result = await probeIdentity(session);
  if (!result.loggedIn || !result.payload) return null;
  if (platform === 'xhs') {
    return parseIdentityByPlatform('xhs', result.payload, helpers);
  }
  const identity = await parseIdentityByPlatform(platform, result.payload, helpers);
  if (!identity) return null;
  if (platform === 'wechat_channels') {
    const probed = await probeChannelsReadCapabilities(session, identity.externalAccountKey);
    return { ...identity, capabilities: { ...identity.capabilities, ...probed } };
  }
  if (platform === 'bilibili') {
    const probed = await probeBilibiliReadCapabilities(session, identity.externalAccountKey);
    return { ...identity, capabilities: { ...identity.capabilities, ...probed } };
  }
  return identity;
}

export async function startPlatformLogin(client: DesktopClient, userData: string, scope: AccountProfileScope, family?: LoginBrowserFamily, operationId: string = randomUUID()): Promise<LoginHandle> {
  const stored = await readAccountProfile(userData, scope);
  if (family && stored.meta && family !== stored.meta.browserFamily) throw new PlatformBrowserError('platform_browser_mismatch', '连接已固定到另一浏览器，请继续使用原浏览器');
  if (locks.has(stored.profileDir)) throw new PlatformBrowserError('platform_profile_busy', '该账号的专用窗口已被占用');
  locks.add(stored.profileDir);
  let close = async () => { locks.delete(stored.profileDir); };
  try {
    if (!(await checkQuota(userData, scope.userId)).ok) throw new PlatformBrowserError('platform_profile_quota', '本机会话空间不足，请先清理');
    const candidates = await trustedLoginBrowsers();
    const browserCandidate = selectLoginBrowser(candidates, stored.meta?.browserFamily ?? family);
    const browserFamily = browserCandidate.family as LoginBrowserFamily;
    const slotId = accountProfileSlot(scope);
    const meta: AccountProfileMeta = { ...(stored.meta ?? { ...buildProfileMeta({ ...scope, connectionId: slotId, externalAccountKey: '' }), origin: new URL(scope.origin).origin, slotId, accountId: scope.accountId, browserFamily }), loginOperationId: operationId };
    await saveAccountProfile(userData, stored.profileDir, meta);
    await fs.mkdir(stored.profileDir, { recursive: true, mode: 0o700 });
    const browser = await launchPlatformBrowser({ executablePath: browserCandidate.executablePath, profileDir: stored.profileDir });
    const cdp = createCDPClient(browser, 15_000);
    let removePolicy = () => {};
    let removeCapture = () => {};
    let closing: Promise<void> | undefined;
    browser.child.once('exit', () => { locks.delete(stored.profileDir); });
    close = () => {
      if (browser.child.exitCode !== null) { locks.delete(stored.profileDir); removeCapture(); removePolicy(); return Promise.resolve(); }
      return closing ??= (async () => {
      removeCapture(); removePolicy();
      await cdp.close();
      if (browser.child.exitCode === null) throw new PlatformBrowserError('platform_cleanup_pending', '专用浏览器尚未完全退出');
      locks.delete(stored.profileDir);
      })().finally(() => { closing = undefined; });
    };
    await cdp.attachToPage();
    removePolicy = await installLoginNavigationPolicy(cdp, scope.platform, () => { void close().catch(() => undefined); });
    const version = await cdp.request('Browser.getVersion') as { product?: string };
    const browserVersion = String(version.product ?? '').slice(0, 80);
    let wechatPayload: unknown;
    const ids = new Set<string>();
    removeCapture = cdp.onEvent((method, raw) => {
      if (scope.platform !== 'wechat_mp') return;
      const data = raw as { requestId?: string; response?: { url?: string; status?: number } };
      if (method === 'Network.responseReceived' && data.requestId && data.response?.status === 200) {
        try {
          const url = new URL(data.response.url ?? '');
          if (url.origin === 'https://mp.weixin.qq.com' && url.pathname === '/cgi-bin/switchacct') ids.add(data.requestId);
        } catch { /* 非 URL 响应不用于身份。 */ }
      }
      if (method === 'Network.loadingFinished' && data.requestId && ids.delete(data.requestId)) {
        void cdp.request('Network.getResponseBody', { requestId: data.requestId }).then((result) => {
          const response = result as { body?: string; base64Encoded?: boolean };
          if (!response.base64Encoded && typeof response.body === 'string' && response.body.length <= 65536) wechatPayload = JSON.parse(response.body);
        }).catch(() => undefined);
      }
    });
    await cdp.request('Network.enable');
    await cdp.request('Page.enable');
    await cdp.request('Page.navigate', { url: PLATFORM_LOGIN_URLS[scope.platform as PlatformLoginPlatform] });
    // 不因能力接口缺头条而阻止本人打开固定官方页；但不允许虚构服务端连接。
    const capability = await client.getPlatformCollectionCapability().catch(() => null);
    const supported = platformLoginSupported(capability, scope.platform);
    const connection = supported ? await findOwnedConnection(client, scope) : null;
    const expectedKey = connection ? String(connection.external_account_key) : meta.externalAccountKey || null;
    const handle: RuntimeHandle = {
      profileDir: stored.profileDir, meta, browserFamily, browserVersion,
      supported, expectedKey,
      close,
      onClosed(callback) { browser.child.once('exit', callback); if (browser.child.exitCode !== null) callback(); },
      async show() { await cdp.request('Page.bringToFront'); },
      async probeIdentityOnly() {
        assertPlatformLoginSupported(capability, scope.platform);
        const frame = await cdp.request('Page.getFrameTree') as { frameTree?: { frame?: { url?: string } } };
        if (!isAllowedPlatformUrl(frame.frameTree?.frame?.url ?? '', scope.platform)) throw new PlatformBrowserError('platform_login_required', '请先完成官方登录');
        if (scope.platform !== 'xhs') return this.probe();
        const session: PlatformLoginSession = { platform: scope.platform as PlatformLoginPlatform, profileDir: stored.profileDir, browser, cdp };
        return probeXhsIdentityOnly(session, expectedKey, browserVersion, new Date().toISOString());
      },
      async probe() {
        assertPlatformLoginSupported(capability, scope.platform);
        const frame = await cdp.request('Page.getFrameTree') as { frameTree?: { frame?: { url?: string } } };
        if (!isAllowedPlatformUrl(frame.frameTree?.frame?.url ?? '', scope.platform)) throw new PlatformBrowserError('platform_login_required', '请先完成官方登录');
        const now = new Date().toISOString();
        const platform = scope.platform as PlatformLoginPlatform;
        const session: PlatformLoginSession = { platform, profileDir: stored.profileDir, browser, cdp };
        if (platform === 'wechat_mp') {
          if (!wechatPayload) return null;
          // 只接受官方页面明确暴露且符合原始ID格式的当前主体；不存在时多账号拒绝猜测。
          const current = await cdp.request('Runtime.evaluate', { expression: `(() => { const id = globalThis.wx?.data?.user_name; return typeof id === 'string' && /^gh_[0-9a-zA-Z]+$/.test(id) ? id : null; })()`, returnByValue: true }) as { result?: { value?: unknown } };
          return probePlatformIdentity({
            platform,
            session,
            expectedKey,
            browserVersion,
            now,
            wechatPayload,
            currentUserName: typeof current.result?.value === 'string' ? current.result.value : undefined
          });
        }
        return probePlatformIdentity({ platform, session, expectedKey, browserVersion, now });
      }
    };
    return handle;
  } catch (error) { await close().catch(() => undefined); throw error; }
}

export async function findOwnedConnection(client: DesktopClient, scope: AccountProfileScope): Promise<Record<string, unknown> | null> {
  // 服务端摘要只回 is_holder，不回 workspace_id/user_id/device_id（避免把设备归属外泄）。
  // 列表本身已按当前用户过滤，因此以 account_id + is_holder 判定归属；不要再要求摘要里没有的字段，
  // 否则已有连接会被当作“没有”，走到 create 后被 409 拒绝。
  const rows = (await client.listPlatformConnections()).filter((row) => row.account_id === scope.accountId && row.platform === scope.platform && row.state !== 'revoked');
  if (rows.length > 1) throw new PlatformBrowserError('platform_connection_conflict', '该账号存在连接冲突');
  const row = rows[0];
  if (!row) return null;
  if (row.is_holder !== true) throw new PlatformBrowserError('platform_connection_conflict', '该连接属于其他用户或设备');
  return row;
}

export async function savePlatformLogin(client: DesktopClient, userData: string, scope: AccountProfileScope, identity: LoginIdentity, rawHandle: LoginHandle, recoverOnly: boolean, signal: AbortSignal): Promise<{ id: string; autoCollect: boolean; autoAdopt: boolean }> {
  const handle = rawHandle as RuntimeHandle;
  const assertCurrent = async () => {
    const current = await client.getAuthContext();
    if (signal.aborted || current.userId !== scope.userId || current.workspaceId !== scope.workspaceId || current.deviceId !== scope.deviceId) throw new PlatformBrowserError('platform_login_context_changed', '当前登录上下文已变化');
  };
  await assertCurrent();
  let connection = await findOwnedConnection(client, scope);
  if (connection && connection.external_account_key !== identity.externalAccountKey) throw new PlatformBrowserError('platform_identity_mismatch', '当前平台账号与原连接不一致');
  if (connection && (connection.state !== 'active' || ['restricted', 'challenge_required'].includes(String(connection.availability)))) throw new PlatformBrowserError('platform_risk_paused', '原连接已暂停，请按原恢复流程处理');
  if (!connection) {
    if (recoverOnly) throw new PlatformBrowserError('platform_connection_unconfirmed', '暂未查到原连接，不能重复创建');
    await assertCurrent();
    connection = await client.createPlatformConnection({ accountId: scope.accountId, externalAccountKey: identity.externalAccountKey, consentVersion: 1 });
  }
  const id = typeof connection.id === 'string' ? connection.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new PlatformBrowserError('platform_connection_unconfirmed', '服务端没有返回有效连接');
  await assertCurrent();
  // 首次成功只原子接管映射，不移动活跃 profile。取消的晚到回执在服务端查询恢复。
  handle.meta = { ...handle.meta, connectionId: id, externalAccountKey: identity.externalAccountKey };
  await saveAccountProfile(userData, handle.profileDir, handle.meta, handle.meta.loginOperationId, signal);
  await assertCurrent();
  const verified = await client.verifyPlatformConnection({ connectionId: id, externalAccountKey: identity.externalAccountKey, capabilities: identity.capabilities });
  if (verified.id !== id || verified.external_account_key !== identity.externalAccountKey || verified.availability !== 'ready') throw new PlatformBrowserError('platform_connection_unconfirmed', '连接尚未收到验证成功回执');
  return { id, autoCollect: verified.auto_collect === true, autoAdopt: verified.auto_adopt === true };
}

export const loginBrowserLabel = (family: LoginBrowserFamily): string => PLATFORM_BROWSER_NAMES[family];
