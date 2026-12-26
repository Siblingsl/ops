// 视频号作品列表响应拦截采集驱动（TP-C02）。
//
// 只读边界：监听页面自身发出的作品列表与统计接口响应，翻页只靠页面内点击可见的
// 「下一页」/刷新按钮；绝不构造或重放后台 POST 请求，也不读取 Cookie / 签名头。
// 监听器必须在 finally 退订；响应体等 loadingFinished 后再取，sessionId 取
// responseReceived 时记录的值（OOPIF 子会话与主会话都按该值路由）。

import type { PlatformObservationDraft } from '../platform-client';
import {
  CHANNELS_ADAPTER_VERSION,
  CHANNELS_ASSISTANT_PATHS,
  CHANNELS_MAPPING_VERSION,
  mapChannelsFeedItem,
  type ChannelsObservationFact,
  type ChannelsRemoteContentType,
  type ChannelsRemoteStatus
} from './channels';
import {
  CHALLENGE_PROBE_SCRIPT,
  buildChallengeProbe,
  classifyChallenge
} from './challenge-detect';

export const CHANNELS_COLLECT_ORIGIN = 'https://channels.weixin.qq.com';
export const CHANNELS_POST_LIST_URL = `${CHANNELS_COLLECT_ORIGIN}/platform/post/list`;

const LIST_ARRAY_KEYS = ['list', 'post_list', 'object_list', 'objectList', 'feeds'] as const;

export interface ChannelsCollectCDP {
  request: (method: string, params?: unknown, timeoutMs?: number, sessionId?: string | null) => Promise<unknown>;
  onEvent: (listener: (method: string, params: unknown, sessionId?: string) => void) => () => void;
}

export type ChannelsCollectSession = ChannelsCollectCDP | { cdp: ChannelsCollectCDP };

export interface CollectWechatChannelsOptions {
  // 外部账号键（wechat_channels_finder:<finderId>），写入观测草稿与作品目录。
  externalAccountKey: string;
  observedAt?: string;
  bindingRevision?: number;
  publishRevision?: number;
  maxPages?: number;
  pageTimeoutMs?: number;
  retryTimeoutMs?: number;
  paginationTimeoutMs?: number;
  pollIntervalMs?: number;
  settleMs?: number;
  navigationTimeoutMs?: number;
  evaluateTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  listUrl?: string;
}

export type ChannelsCollectStatus =
  | 'ok'
  | 'login_required'
  | 'challenge_required'
  | 'platform_error'
  | 'catalog_response_not_observed';

export interface ChannelsCollectError {
  kind: 'login_required' | 'challenge_required' | 'platform_error';
  code: string;
  message: string;
  path: string;
}

export interface ChannelsCollectEvidence {
  code: ChannelsCollectStatus;
  catalog_response_not_observed: boolean;
  captured_count: number;
  post_list_count: number;
  post_stat_count: number;
  captured_paths: string[];
  skipped_invalid_rows: number;
  refresh_clicked: boolean;
  refresh_result: string;
  pagination_clicks: number;
  errors: ChannelsCollectError[];
  challenge: { vendor: string; kind: string; signal: string } | null;
}

export interface ChannelsWorkDraft {
  external_id: string;
  title: string;
  body_text: string;
  remote_content_type: ChannelsRemoteContentType;
  remote_status: ChannelsRemoteStatus;
  canonical_url: string | null;
  published_at: string | null;
  metrics: PlatformObservationDraft | null;
}

export interface CollectWechatChannelsResult {
  status: ChannelsCollectStatus;
  stopReason: string | null;
  errorCode: string | null;
  facts: ChannelsObservationFact[];
  works: ChannelsWorkDraft[];
  observations: PlatformObservationDraft[];
  skippedInvalidRows: number;
  pagesRead: number;
  hasMore: boolean;
  coverage: {
    pages_read: number;
    has_more: boolean;
    incomplete_reason: string | null;
    skipped_invalid_rows: number;
    captured_responses: number;
  };
  evidence: ChannelsCollectEvidence;
}

export interface ChannelsFeedEnvelope {
  ok: boolean;
  items: unknown[];
  hasList: boolean;
  error: ChannelsCollectError | null;
}

interface CapturedResponse {
  url: string;
  body: unknown;
}

interface PendingResponse {
  url: string;
  sessionId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

function resolveCdp(sessionOrDeps: ChannelsCollectSession): ChannelsCollectCDP {
  if (typeof (sessionOrDeps as ChannelsCollectCDP).request === 'function'
    && typeof (sessionOrDeps as ChannelsCollectCDP).onEvent === 'function') {
    return sessionOrDeps as ChannelsCollectCDP;
  }
  const nested = (sessionOrDeps as { cdp?: unknown }).cdp;
  if (nested && typeof nested === 'object'
    && typeof (nested as ChannelsCollectCDP).request === 'function'
    && typeof (nested as ChannelsCollectCDP).onEvent === 'function') {
    return nested as ChannelsCollectCDP;
  }
  throw new Error('channels_collect: 缺少可用的 CDP 会话');
}

function safeUrlPath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split('?')[0].slice(0, 200);
  }
}

function isChannelsLoginUrl(url: string): boolean {
  if (!url) return false;
  return /login\.html/i.test(url) || /open\.weixin\.qq\.com\/connect\/qrconnect/i.test(url);
}

function isChannelsHost(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === 'channels.weixin.qq.com';
  } catch {
    return false;
  }
}

function readEnvelopeMessage(payload: Record<string, unknown>): string {
  for (const key of ['errMsg', 'errmsg', 'errMessage', 'message', 'msg']) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return '';
}

function classifyEnvelopeError(rawCode: unknown, message: string): ChannelsCollectError['kind'] {
  const code = String(rawCode);
  if (code === '401' || /登录|login|session|unauth/i.test(message)) return 'login_required';
  if (/验证|captcha|challenge|风控|滑块|频繁|risk/i.test(message)) return 'challenge_required';
  return 'platform_error';
}

function findListArray(data: unknown, depth: number): unknown[] | null {
  if (Array.isArray(data)) return data;
  if (!isRecord(data)) return null;
  for (const key of LIST_ARRAY_KEYS) {
    if (Array.isArray(data[key])) return data[key] as unknown[];
  }
  if (depth < 1 && isRecord(data.data)) return findListArray(data.data, depth + 1);
  return null;
}

// extractChannelsFeedItems 检查外层 errCode 并按候选键顺序探测列表数组。
export function extractChannelsFeedItems(payload: unknown, sourcePath = ''): ChannelsFeedEnvelope {
  if (!isRecord(payload)) return { ok: false, items: [], hasList: false, error: null };
  const rawCode = payload.errCode ?? payload.err_code;
  if (rawCode !== undefined && rawCode !== null && rawCode !== '') {
    const numeric = typeof rawCode === 'number' ? rawCode : Number(rawCode);
    if (!Number.isFinite(numeric) || numeric !== 0) {
      const message = readEnvelopeMessage(payload);
      return {
        ok: false,
        items: [],
        hasList: false,
        error: {
          kind: classifyEnvelopeError(rawCode, message),
          code: String(rawCode),
          message: message.slice(0, 160),
          path: sourcePath
        }
      };
    }
  }
  const data = payload.data !== undefined ? payload.data : payload;
  const list = findListArray(data, 0);
  return { ok: true, items: list ?? [], hasList: list !== null, error: null };
}

function mergeChannelsFacts(
  existing: ChannelsObservationFact,
  next: ChannelsObservationFact
): ChannelsObservationFact {
  const canonicalUrl = existing.canonicalUrl ?? next.canonicalUrl;
  const publishedAt = existing.publishedAt ?? next.publishedAt;
  const remoteContentType = existing.remoteContentType ?? next.remoteContentType;
  const remoteStatus = existing.remoteStatus !== 'unknown' ? existing.remoteStatus : next.remoteStatus;
  return {
    ...existing,
    title: existing.title || next.title,
    description: existing.description || next.description,
    views: existing.views ?? next.views,
    finishRate: existing.finishRate ?? next.finishRate,
    shares: existing.shares ?? next.shares,
    likes: existing.likes ?? next.likes,
    comments: existing.comments ?? next.comments,
    favorites: existing.favorites ?? next.favorites,
    avgPlayTimeSec: existing.avgPlayTimeSec ?? next.avgPlayTimeSec,
    remoteContentType,
    remote_content_type: remoteContentType,
    remoteStatus,
    remote_status: remoteStatus,
    canonicalUrl,
    canonical_url: canonicalUrl,
    publishedAt,
    published_at: publishedAt,
    fieldPaths: { ...existing.fieldPaths, ...next.fieldPaths }
  };
}

// channelsFactToObservation 把单条作品事实转成累计观测草稿；缺失指标不进 values。
export function channelsFactToObservation(
  fact: ChannelsObservationFact,
  input: {
    externalAccountKey: string;
    observedAt: string;
    bindingRevision?: number;
    publishRevision?: number;
  }
): PlatformObservationDraft | null {
  const values: Record<string, unknown> = {};
  const fieldPaths: Record<string, string> = {};
  const put = (
    key: string,
    value: number | null,
    unit: 'count' | 'times' | 'unknown',
    fallbackPath: string,
    precision: 'exact' | 'rounded' = 'exact'
  ): void => {
    if (value === null) return;
    values[key] = { value, precision, unit };
    fieldPaths[key] = fact.fieldPaths[key] || fallbackPath;
  };
  put('view_times', fact.views, 'times', 'mmfinderassistant.item.readCount');
  put('like_count', fact.likes, 'count', 'mmfinderassistant.item.likeCount');
  put('comment_count', fact.comments, 'count', 'mmfinderassistant.item.commentCount');
  put('share_times', fact.shares, 'times', 'mmfinderassistant.item.forwardCount');
  put('favorite_count', fact.favorites, 'count', 'mmfinderassistant.item.favCount');
  if (fact.finishRate !== null) {
    put('finish_rate', Math.round(fact.finishRate), 'unknown', 'mmfinderassistant.item.fullPlayRate', 'rounded');
  }
  if (fact.avgPlayTimeSec !== null) {
    put('avg_play_time_sec', Math.round(fact.avgPlayTimeSec), 'unknown', 'mmfinderassistant.item.avgPlayTimeSec', 'rounded');
  }
  if (Object.keys(values).length === 0) return null;
  return {
    row_no: 0,
    scope: 'work',
    external_account_key: input.externalAccountKey,
    external_id: fact.externalID,
    ...(input.bindingRevision !== undefined ? { binding_revision: input.bindingRevision } : {}),
    ...(input.publishRevision !== undefined ? { publish_revision: input.publishRevision } : {}),
    source: 'wechat_channels_browser',
    temporal_kind: 'cumulative',
    observed_at: input.observedAt,
    as_of_at: input.observedAt,
    adapter_version: CHANNELS_ADAPTER_VERSION,
    mapping_version: CHANNELS_MAPPING_VERSION,
    values,
    field_paths: fieldPaths,
    ...(fact.publishedAt ? { platform_published_at: fact.publishedAt } : {})
  };
}

function makeEvidence(): ChannelsCollectEvidence {
  return {
    code: 'ok',
    catalog_response_not_observed: false,
    captured_count: 0,
    post_list_count: 0,
    post_stat_count: 0,
    captured_paths: [],
    skipped_invalid_rows: 0,
    refresh_clicked: false,
    refresh_result: '',
    pagination_clicks: 0,
    errors: [],
    challenge: null
  };
}

function errorCodeForStatus(status: ChannelsCollectStatus): string | null {
  if (status === 'login_required') return 'platform_login_required';
  if (status === 'challenge_required') return 'platform_challenge_required';
  if (status === 'platform_error') return 'platform_error';
  return null;
}

function buildEmptyResult(
  status: ChannelsCollectStatus,
  evidence: ChannelsCollectEvidence,
  incompleteReason: string | null
): CollectWechatChannelsResult {
  evidence.code = status;
  return {
    status,
    stopReason: status === 'ok' ? null : status,
    errorCode: errorCodeForStatus(status),
    facts: [],
    works: [],
    observations: [],
    skippedInvalidRows: 0,
    pagesRead: 0,
    hasMore: false,
    coverage: {
      pages_read: 0,
      has_more: false,
      incomplete_reason: incompleteReason ?? (status === 'ok' ? null : status),
      skipped_invalid_rows: 0,
      captured_responses: evidence.captured_count
    },
    evidence
  };
}

const CHANNELS_REFRESH_CLICK_SCRIPT = `(() => {
  const visible = (el) => {
    try {
      if (!el || typeof el.getBoundingClientRect !== 'function') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && el.offsetParent !== null;
    } catch (error) { return false; }
  };
  const textOf = (el) => String((el && (el.innerText || el.textContent)) || '').replace(/\\s+/g, ' ').trim();
  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [role="tab"], li, span'));
  const refresh = nodes.find((el) => {
    if (!visible(el)) return false;
    const text = textOf(el);
    return text === '刷新' || text === '刷新列表' || text === '重新加载';
  });
  if (refresh) { refresh.click(); return 'refresh'; }
  const tab = nodes.find((el) => {
    if (!visible(el)) return false;
    const text = textOf(el);
    return text === '全部' || text === '视频' || text === '图文' || text === '已发布' || text === '审核中' || text === '草稿';
  });
  if (tab) { tab.click(); return 'tab'; }
  return '';
})()`;

const CHANNELS_NEXT_PAGE_CLICK_SCRIPT = `(() => {
  const visible = (el) => {
    try {
      if (!el || typeof el.getBoundingClientRect !== 'function') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && el.offsetParent !== null;
    } catch (error) { return false; }
  };
  const textOf = (el) => String((el && (el.innerText || el.textContent)) || '').replace(/\\s+/g, ' ').trim();
  const disabled = (el) => {
    if (!el) return true;
    if (el.disabled === true) return true;
    if (String(el.getAttribute && el.getAttribute('aria-disabled')) === 'true') return true;
    const cls = String(el.className || '');
    return /\\bdisabled\\b/i.test(cls);
  };
  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [aria-label], li, span'));
  const next = nodes.find((el) => {
    if (!visible(el) || disabled(el)) return false;
    const text = textOf(el);
    const label = String((el.getAttribute && el.getAttribute('aria-label')) || '').trim();
    return text === '下一页' || text === '下页' || label === '下一页';
  });
  if (!next) return false;
  next.click();
  return true;
})()`;

const LOGIN_PAGE_TEXT = /(扫码登录|请先登录|登录已失效|请重新登录|微信扫码登录|登录后查看)/;
const SLIDER_PAGE_TEXT = /(拖动滑块|滑块验证|安全验证|完成验证|人机验证|请输入验证码)/;

// collectWechatChannelsWorks 主采集函数：
// 参数 sessionOrDeps 可为 CDP 会话本身或 { cdp }；options 可注入 sleep/now/超时便于单测。
// 返回结构化结果：observations 为观测草稿，works 为作品目录草稿，evidence 记录兜底轨迹。
export async function collectWechatChannelsWorks(
  sessionOrDeps: ChannelsCollectSession,
  options: CollectWechatChannelsOptions
): Promise<CollectWechatChannelsResult> {
  const cdp = resolveCdp(sessionOrDeps);
  const observedAt = options.observedAt
    ?? new Date((options.now ? options.now() : Date.now())).toISOString();
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? 3));
  const pageTimeoutMs = Math.max(0, options.pageTimeoutMs ?? 60_000);
  const retryTimeoutMs = Math.max(0, options.retryTimeoutMs ?? 60_000);
  const paginationTimeoutMs = Math.max(0, options.paginationTimeoutMs ?? pageTimeoutMs);
  const pollIntervalMs = Math.max(1, Math.floor(options.pollIntervalMs ?? 500));
  const settleMs = Math.max(0, options.settleMs ?? 300);
  const navigationTimeoutMs = Math.max(1, options.navigationTimeoutMs ?? 15_000);
  const evaluateTimeoutMs = Math.max(1, options.evaluateTimeoutMs ?? 15_000);
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const listUrl = options.listUrl ?? CHANNELS_POST_LIST_URL;

  const evidence = makeEvidence();

  const evaluateExpression = async (expression: string): Promise<unknown> => {
    const raw = await cdp.request('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    }, evaluateTimeoutMs);
    if (!isRecord(raw)) return undefined;
    const result = raw.result;
    return isRecord(result) ? result.value : undefined;
  };

  const readPageUrlSafe = async (): Promise<string> => {
    try {
      const value = await evaluateExpression('location.href');
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  };

  // 前置检查：已跳登录页直接如实返回，不解析页面。
  const initialUrl = await readPageUrlSafe();
  if (isChannelsLoginUrl(initialUrl)) {
    evidence.captured_paths = initialUrl ? [safeUrlPath(initialUrl)] : [];
    return buildEmptyResult('login_required', evidence, 'login_required');
  }

  const pending = new Map<string, PendingResponse>();
  const captured: CapturedResponse[] = [];
  const tasks: Promise<void>[] = [];
  const enabledSessions = new Set<string>();
  let inflight = 0;
  let unsubscribe: () => void = () => {};

  const settleInflight = async (): Promise<void> => {
    while (tasks.length > 0) {
      const batch = tasks.splice(0, tasks.length);
      await Promise.allSettled(batch);
    }
  };

  const waitForCaptured = async (predicate: () => boolean, timeoutMs: number): Promise<boolean> => {
    const startedAt = now();
    let quietSince: number | null = null;
    let iterations = 0;
    const maxIterations = Math.ceil(timeoutMs / pollIntervalMs) + 5;
    for (;;) {
      const ready = predicate();
      if (ready && pending.size === 0 && inflight === 0) {
        if (settleMs <= 0) return true;
        if (quietSince === null) quietSince = now();
        else if (now() - quietSince >= settleMs) return true;
      } else {
        quietSince = null;
      }
      if (now() - startedAt >= timeoutMs || iterations >= maxIterations) break;
      iterations += 1;
      const remaining = timeoutMs - (now() - startedAt);
      await sleep(Math.min(pollIntervalMs, Math.max(1, remaining)));
    }
    await settleInflight();
    return predicate() && inflight === 0;
  };

  const detectBlockingState = async (): Promise<{
    state: 'login_required' | 'challenge_required' | null;
    challenge: ChannelsCollectEvidence['challenge'];
  }> => {
    let raw: unknown = null;
    try {
      raw = await evaluateExpression(CHALLENGE_PROBE_SCRIPT);
    } catch {
      raw = null;
    }
    const probe = buildChallengeProbe(raw);
    if (probe) {
      if (isChannelsLoginUrl(probe.url)) return { state: 'login_required', challenge: null };
      if (probe.textLength < 1500 && LOGIN_PAGE_TEXT.test(probe.text)) {
        return { state: 'login_required', challenge: null };
      }
      const outcome = classifyChallenge(probe);
      if (outcome.kind !== 'none') {
        return {
          state: 'challenge_required',
          challenge: { vendor: outcome.vendor, kind: outcome.kind, signal: outcome.signal }
        };
      }
      if (SLIDER_PAGE_TEXT.test(probe.text)) {
        return {
          state: 'challenge_required',
          challenge: { vendor: 'unknown', kind: 'interactive', signal: '页面出现滑块/验证提示' }
        };
      }
      return { state: null, challenge: null };
    }
    const url = await readPageUrlSafe();
    if (isChannelsLoginUrl(url)) return { state: 'login_required', challenge: null };
    return { state: null, challenge: null };
  };

  const clickRefresh = async (): Promise<string> => {
    try {
      const value = await evaluateExpression(CHANNELS_REFRESH_CLICK_SCRIPT);
      if (typeof value === 'string') return value;
      return value === true ? 'clicked' : '';
    } catch {
      return '';
    }
  };

  const clickNextPage = async (): Promise<boolean> => {
    try {
      const value = await evaluateExpression(CHANNELS_NEXT_PAGE_CLICK_SCRIPT);
      return value === true || (typeof value === 'string' && value !== '');
    } catch {
      return false;
    }
  };

  let incompleteReason: string | null = null;
  let paginationStoppedEarly = false;

  try {
    unsubscribe = cdp.onEvent((method, params, eventSessionId) => {
      if (eventSessionId && !enabledSessions.has(eventSessionId)) {
        enabledSessions.add(eventSessionId);
        void cdp.request('Network.enable', {}, 15_000, eventSessionId).catch(() => undefined);
      }
      if (method === 'Network.responseReceived') {
        const p = params as {
          requestId?: unknown;
          response?: { url?: unknown; status?: unknown };
        } | null;
        const requestId = typeof p?.requestId === 'string' ? p.requestId : '';
        const url = typeof p?.response?.url === 'string' ? p.response.url : '';
        const status = typeof p?.response?.status === 'number' ? p.response.status : 0;
        if (!requestId || !url || status < 200 || status >= 300) return;
        const isList = url.includes(CHANNELS_ASSISTANT_PATHS.postList);
        const isStat = url.includes(CHANNELS_ASSISTANT_PATHS.postStat);
        if (!isList && !isStat) return;
        // sessionId 取 responseReceived 时的值，供 loadingFinished 后取 body 使用。
        pending.set(requestId, { url, sessionId: eventSessionId });
        return;
      }
      if (method === 'Network.loadingFinished') {
        const p = params as { requestId?: unknown } | null;
        const requestId = typeof p?.requestId === 'string' ? p.requestId : '';
        if (!requestId) return;
        const entry = pending.get(requestId);
        if (!entry) return;
        pending.delete(requestId);
        inflight += 1;
        const task = cdp.request('Network.getResponseBody', { requestId }, 15_000, entry.sessionId ?? null)
          .then((raw) => {
            const text = isRecord(raw) ? raw.body : undefined;
            if (typeof text !== 'string' || text.trim() === '') return;
            try {
              captured.push({ url: entry.url, body: JSON.parse(text) as unknown });
            } catch {
              // 非 JSON 响应忽略。
            }
          })
          .catch(() => undefined)
          .finally(() => { inflight -= 1; });
        tasks.push(task);
        return;
      }
      if (method === 'Network.loadingFailed') {
        const p = params as { requestId?: unknown } | null;
        const requestId = typeof p?.requestId === 'string' ? p.requestId : '';
        if (requestId) pending.delete(requestId);
      }
    });

    // 主会话开启 Network；子会话在事件首次到达时按 sessionId 补开。
    try {
      await cdp.request('Network.enable', {}, 15_000);
    } catch {
      evidence.captured_paths = [];
      return buildEmptyResult('platform_error', evidence, 'network_enable_failed');
    }

    try {
      await cdp.request('Page.navigate', { url: listUrl }, navigationTimeoutMs);
    } catch {
      return buildEmptyResult('platform_error', evidence, 'navigate_failed');
    }

    await sleep(pollIntervalMs);
    const landingUrl = await readPageUrlSafe();
    if (isChannelsLoginUrl(landingUrl)) {
      evidence.captured_paths = landingUrl ? [safeUrlPath(landingUrl)] : [];
      return buildEmptyResult('login_required', evidence, 'login_required');
    }
    if (landingUrl && !/^about:blank/i.test(landingUrl) && !isChannelsHost(landingUrl)) {
      evidence.captured_paths = [safeUrlPath(landingUrl)];
      return buildEmptyResult('login_required', evidence, 'unexpected_origin');
    }

    let ready = await waitForCaptured(() => captured.length > 0, pageTimeoutMs);
    if (!ready) {
      // 超时兜底顺序：①登录/滑块检查 → ②点击刷新/分页 tab 再等一次 → ③如实记未观测到。
      const blocking = await detectBlockingState();
      if (blocking.state === 'login_required') {
        return buildEmptyResult('login_required', evidence, 'login_required');
      }
      if (blocking.state === 'challenge_required') {
        evidence.challenge = blocking.challenge;
        return buildEmptyResult('challenge_required', evidence, 'challenge_required');
      }
      const refreshResult = await clickRefresh();
      evidence.refresh_result = refreshResult;
      evidence.refresh_clicked = refreshResult !== '';
      ready = await waitForCaptured(() => captured.length > 0, retryTimeoutMs);
      if (!ready && captured.length === 0) {
        await settleInflight();
      }
    }

    if (captured.length === 0) {
      await settleInflight();
      evidence.catalog_response_not_observed = true;
      return buildEmptyResult('catalog_response_not_observed', evidence, 'catalog_response_not_observed');
    }

    // 后续页只靠页面内点击可见的「下一页」触发页面自发请求，不重放后台 POST。
    for (let pageIndex = 1; pageIndex < maxPages; pageIndex += 1) {
      const beforeCount = captured.length;
      evidence.pagination_clicks += 1;
      const clicked = await clickNextPage();
      if (!clicked) {
        paginationStoppedEarly = true;
        break;
      }
      const more = await waitForCaptured(() => captured.length > beforeCount, paginationTimeoutMs);
      if (!more && captured.length <= beforeCount) {
        incompleteReason = 'pagination_response_not_observed';
        paginationStoppedEarly = true;
        break;
      }
    }
    if (incompleteReason === null && maxPages > 1 && !paginationStoppedEarly) {
      incompleteReason = 'page_budget';
    }

    await settleInflight();

    evidence.captured_count = captured.length;
    evidence.captured_paths = captured.map((entry) => safeUrlPath(entry.url));
    evidence.post_list_count = captured.filter((entry) => entry.url.includes(CHANNELS_ASSISTANT_PATHS.postList)).length;
    evidence.post_stat_count = captured.filter((entry) => entry.url.includes(CHANNELS_ASSISTANT_PATHS.postStat)).length;

    const factsByID = new Map<string, ChannelsObservationFact>();
    const errors: ChannelsCollectError[] = [];
    let skippedInvalidRows = 0;
    let parsedResponses = 0;
    for (const entry of captured) {
      const parsed = extractChannelsFeedItems(entry.body, safeUrlPath(entry.url));
      if (parsed.error) {
        errors.push(parsed.error);
        continue;
      }
      if (!parsed.ok) continue;
      parsedResponses += 1;
      for (const rawItem of parsed.items) {
        const fact = mapChannelsFeedItem(rawItem);
        if (!fact) {
          skippedInvalidRows += 1;
          continue;
        }
        const existing = factsByID.get(fact.externalID);
        factsByID.set(fact.externalID, existing ? mergeChannelsFacts(existing, fact) : fact);
      }
    }

    const facts = [...factsByID.values()];
    const observations: PlatformObservationDraft[] = [];
    const works: ChannelsWorkDraft[] = [];
    for (const fact of facts) {
      const draft = channelsFactToObservation(fact, {
        externalAccountKey: options.externalAccountKey,
        observedAt,
        bindingRevision: options.bindingRevision,
        publishRevision: options.publishRevision
      });
      let metrics: PlatformObservationDraft | null = null;
      if (draft) {
        metrics = { ...draft, row_no: observations.length };
        observations.push(metrics);
      }
      works.push({
        external_id: fact.externalID,
        title: fact.title,
        body_text: fact.description,
        remote_content_type: fact.remote_content_type,
        remote_status: fact.remote_status,
        canonical_url: fact.canonical_url,
        published_at: fact.published_at,
        metrics
      });
    }

    evidence.skipped_invalid_rows = skippedInvalidRows;
    evidence.errors = errors;

    let status: ChannelsCollectStatus = 'ok';
    if (facts.length === 0 && observations.length === 0 && errors.length > 0) {
      status = errors[0].kind;
    }
    evidence.code = status;
    const pagesRead = evidence.post_list_count > 0 ? evidence.post_list_count : parsedResponses;
    const hasMore = incompleteReason === 'page_budget';
    return {
      status,
      stopReason: status === 'ok' ? incompleteReason : status,
      errorCode: errorCodeForStatus(status),
      facts,
      works,
      observations,
      skippedInvalidRows,
      pagesRead,
      hasMore,
      coverage: {
        pages_read: pagesRead,
        has_more: hasMore,
        incomplete_reason: status === 'ok' ? incompleteReason : status,
        skipped_invalid_rows: skippedInvalidRows,
        captured_responses: captured.length
      },
      evidence
    };
  } finally {
    unsubscribe();
  }
}
