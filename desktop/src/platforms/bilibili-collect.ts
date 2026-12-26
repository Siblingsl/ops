// TP-C01：B站只读采集驱动。
//
// 只读边界：
//   * 作品列表走方案 B：打开本人公开空间，页面内只读 DOM 解析 .bili-video-card 卡片，
//     不调用创作中心带签名的后台列表接口，不重放任何请求；
//   * 指标补全只调用公开 view GET 接口（credentials: 'omit'，不带 Cookie），
//     不做 WBI 签名逆向，不绕过 -352 风控码；
//   * 作品间请求间隔 >= 3000ms（BILIBILI_COLLECTION_POLICY.rateLimitMs），单页最多 20 条、最多 3 页；
//   * 遇到 -352 立即停止本批并返回 challenge 标记，绝不重试或绕过。
// 本模块只复用 TP-D01（platforms/bilibili.ts）的纯函数与常量，不修改该文件。

import type { PlatformObservationDraft } from '../platform-client';
import {
  BILIBILI_ADAPTER_VERSION,
  BILIBILI_COLLECTION_POLICY,
  BILIBILI_EXTERNAL_KEY_PREFIX,
  BILIBILI_MAPPING_VERSION,
  BILIBILI_VIEW_METRIC_MAP,
  buildBilibiliCanonicalUrl,
  extractBilibiliBvidFromHref,
  isBilibiliBvid,
  parseBilibiliViewMetrics
} from './bilibili';

export const BILIBILI_SPACE_ORIGIN = 'https://space.bilibili.com';
export const BILIBILI_VIEW_API_ORIGIN = 'https://api.bilibili.com';
export const BILIBILI_VIEW_API_PATH = '/x/web-interface/view';
export const BILIBILI_VIEW_API_URL = BILIBILI_VIEW_API_ORIGIN + BILIBILI_VIEW_API_PATH;
export const BILIBILI_VIDEO_CARD_SELECTOR = '.bili-video-card';
export const BILIBILI_SOURCE = 'bilibili_browser';
export const BILIBILI_REMOTE_CONTENT_TYPE = 'bilibili_video';

export type BilibiliRemoteStatus = 'published' | 'reviewing' | 'unknown';

export interface BilibiliCollectCdp {
  request: (method: string, params?: unknown, timeoutMs?: number, sessionId?: string | null) => Promise<unknown>;
  onEvent?: (listener: (method: string, params: unknown, sessionId?: string) => void) => () => void;
}

export interface BilibiliCollectSession {
  platform?: string;
  cdp: BilibiliCollectCdp;
}

export interface CollectBilibiliWorksOptions {
  // 服务端连接的外部账号键（bilibili_mid:<mid>）；缺省时可用 mid 推导。
  externalAccountKey?: string;
  // 本人 mid；缺省时从 externalAccountKey 的 bilibili_mid: 前缀推导。
  mid?: string;
  observedAt?: string;
  bindingRevision?: number;
  publishRevision?: number;
  // 注入限速 sleep，便于单测零等待；真实调用默认 setTimeout。
  sleep?: (ms: number) => Promise<void>;
  maxPages?: number;
  maxItemsPerPage?: number;
  // 不能低于 BILIBILI_COLLECTION_POLICY.rateLimitMs（3000ms）。
  rateLimitMs?: number;
  pollIntervalMs?: number;
  maxCardWaitAttempts?: number;
}

export interface BilibiliCollectedWork {
  externalID: string;
  external_id: string;
  bvid: string;
  title: string;
  url: string;
  canonical_url: string;
  remote_content_type: 'bilibili_video';
  remote_status: BilibiliRemoteStatus;
  source: 'bilibili_browser';
  published_at: string | null;
  metrics: Record<string, number | null>;
}

export interface BilibiliChallengeMarker {
  detected: true;
  code: -352;
  kind: 'risk_control';
  message: string;
  action: 'stopped';
}

export interface BilibiliCollectError {
  externalID: string | null;
  code: string;
  message: string;
}

export interface BilibiliCollectCoverage {
  pages_read: number;
  cards_read: number;
  works_discovered: number;
  works_with_metrics: number;
  works_without_metrics: number;
  incomplete_reason: string | null;
  has_more: boolean;
}

export interface BilibiliCollectResult {
  externalAccountKey: string;
  mid: string;
  works: BilibiliCollectedWork[];
  drafts: PlatformObservationDraft[];
  coverage: BilibiliCollectCoverage;
  challenge: BilibiliChallengeMarker | null;
  stopReason: string | null;
  errorCode: string | null;
  errors: BilibiliCollectError[];
}

const METRIC_KEYS: ReadonlyArray<string> = Object.freeze([
  'views',
  'likes',
  'coins',
  'danmaku',
  'favorites',
  'comments',
  'shares'
]);

const METRIC_UNITS: Readonly<Record<string, 'times' | 'count'>> = Object.freeze({
  views: 'times',
  likes: 'count',
  coins: 'count',
  danmaku: 'count',
  favorites: 'count',
  comments: 'count',
  shares: 'count'
});

// 服务端 values 键 -> view 接口 data.stat 原始键（用于记录可追溯的 field_paths）。
const RAW_KEY_BY_METRIC: Record<string, string> = {};
for (const [rawKey, targetKey] of Object.entries(BILIBILI_VIEW_METRIC_MAP)) {
  RAW_KEY_BY_METRIC[targetKey] = rawKey;
}

function emptyMetrics(): Record<string, number | null> {
  return { views: null, likes: null, coins: null, danmaku: null, favorites: null, comments: null, shares: null };
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message.split('\n')[0].slice(0, 200);
  return String(error).slice(0, 200);
}

export function mapBilibiliRemoteStatus(signal: unknown): BilibiliRemoteStatus {
  if (signal === 'published' || signal === 'public' || signal === true) return 'published';
  if (signal === 'reviewing' || signal === 'audit' || signal === 'pending') return 'reviewing';
  return 'unknown';
}

function emptyResult(
  externalAccountKey: string,
  mid: string,
  error: BilibiliCollectError,
  stopReason: string,
  errorCode: string
): BilibiliCollectResult {
  return {
    externalAccountKey,
    mid,
    works: [],
    drafts: [],
    coverage: {
      pages_read: 0,
      cards_read: 0,
      works_discovered: 0,
      works_with_metrics: 0,
      works_without_metrics: 0,
      incomplete_reason: stopReason,
      has_more: false
    },
    challenge: null,
    stopReason,
    errorCode,
    errors: [error]
  };
}

function resolveRateLimitMs(requested?: number): number {
  const base = BILIBILI_COLLECTION_POLICY.rateLimitMs;
  const value = typeof requested === 'number' && Number.isFinite(requested) ? Math.floor(requested) : base;
  return Math.max(base, value);
}

function resolveBoundedInt(value: number | undefined, fallback: number, min: number, max: number): number {
  const candidate = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(candidate, max));
}

// 页面内只读脚本：只查询卡片与链接，不修改 DOM、不发请求。
function buildSpaceCardsScript(): string {
  return `(() => {
  const cards = Array.from(document.querySelectorAll(${JSON.stringify(BILIBILI_VIDEO_CARD_SELECTOR)}));
  const rows = [];
  const seen = new Set();
  for (const card of cards) {
    const anchors = Array.from(card.querySelectorAll('a[href]'));
    let href = '';
    for (const anchor of anchors) {
      const value = anchor.getAttribute('href') || '';
      if (value.includes('/video/BV')) { href = value; break; }
    }
    if (!href || seen.has(href)) continue;
    seen.add(href);
    const titleNode = card.querySelector('.bili-video-card__info--tit, .bili-video-card__info--title, [class*="title"]');
    const title = titleNode
      ? String(titleNode.getAttribute('title') || titleNode.textContent || '').trim()
      : '';
    rows.push({ href, title });
  }
  return JSON.stringify(rows);
})()`;
}

const BILIBILI_SCROLL_SCRIPT = `(() => {
  const root = document.documentElement;
  const body = document.body;
  const height = (root && root.scrollHeight) || (body && body.scrollHeight) || 0;
  window.scrollTo(0, height);
  return true;
})()`;

// 页面内公开只读 GET：credentials 为 omit（不带 Cookie），不携带任何鉴权头。
function buildViewFetchScript(bvid: string): string {
  const url = `${BILIBILI_VIEW_API_URL}?bvid=${encodeURIComponent(bvid)}`;
  return `(async () => {
  try {
    const response = await fetch(${JSON.stringify(url)}, {
      method: 'GET',
      credentials: 'omit',
      headers: { 'Accept': 'application/json' }
    });
    const text = await response.text();
    return JSON.stringify({ ok: response.ok, status: response.status, body: text.slice(0, 524288) });
  } catch (error) {
    return JSON.stringify({ ok: false, status: 0, body: '' });
  }
})()`;
}

function extractEvaluateValue(result: unknown): unknown {
  if (!result || typeof result !== 'object') return null;
  const remote = (result as { result?: { value?: unknown; description?: unknown } }).result;
  if (!remote || typeof remote !== 'object') return null;
  if ('value' in remote) return remote.value;
  if (typeof remote.description === 'string') return remote.description;
  return null;
}

async function evaluateValue(cdp: BilibiliCollectCdp, expression: string, timeoutMs: number): Promise<unknown> {
  const result = await cdp.request('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  }, timeoutMs);
  return extractEvaluateValue(result);
}

function parseCardsPayload(raw: unknown): Array<{ href: string; title: string }> {
  let value = raw;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      value = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const cards = (value as { cards?: unknown }).cards;
    if (Array.isArray(cards)) value = cards;
  }
  if (!Array.isArray(value)) return [];
  const rows: Array<{ href: string; title: string }> = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as { href?: unknown; title?: unknown };
    if (typeof row.href !== 'string' || !row.href.trim()) continue;
    rows.push({ href: row.href.trim(), title: typeof row.title === 'string' ? row.title.trim() : '' });
  }
  return rows;
}

function parseFetchEnvelope(raw: unknown): { ok: boolean; status: number; body: string } | null {
  let value = raw;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const obj = value as { ok?: unknown; status?: unknown; body?: unknown };
  if (typeof obj.ok !== 'boolean' || typeof obj.body !== 'string') return null;
  return {
    ok: obj.ok,
    status: typeof obj.status === 'number' ? obj.status : 0,
    body: obj.body
  };
}

function riskControlFromBody(bodyText: string): BilibiliChallengeMarker | null {
  if (!bodyText.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as { code?: unknown; message?: unknown; msg?: unknown };
    if (obj.code === -352 || obj.code === '-352') {
      const message = typeof obj.message === 'string' && obj.message.trim()
        ? obj.message
        : typeof obj.msg === 'string' && obj.msg.trim() ? obj.msg : '风控校验失败';
      return { detected: true, code: -352, kind: 'risk_control', message, action: 'stopped' };
    }
    return null;
  } catch {
    return null;
  }
}

function readBodyCodeAndMessage(bodyObj: unknown): { code: unknown; message: string } {
  if (!bodyObj || typeof bodyObj !== 'object') return { code: null, message: '' };
  const obj = bodyObj as { code?: unknown; message?: unknown; msg?: unknown };
  const message = typeof obj.message === 'string' ? obj.message
    : typeof obj.msg === 'string' ? obj.msg : '';
  return { code: obj.code, message };
}

function normalizeBilibiliPubdate(raw: unknown): string | null {
  let seconds: number | null = null;
  if (typeof raw === 'number' && Number.isFinite(raw)) seconds = raw;
  else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) seconds = Number(raw.trim());
  if (seconds === null || seconds <= 0) return null;
  const ms = seconds > 1e12 ? seconds : seconds * 1000;
  if (ms < 1420070400000 || ms > Date.now() + 24 * 3600 * 1000) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function parseViewMeta(bodyObj: unknown): { title: string | null; pubdate: string | null } {
  if (!bodyObj || typeof bodyObj !== 'object') return { title: null, pubdate: null };
  const data = (bodyObj as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return { title: null, pubdate: null };
  const record = data as { title?: unknown; pubdate?: unknown };
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : null;
  return { title, pubdate: normalizeBilibiliPubdate(record.pubdate) };
}

function buildObservationValues(metrics: Record<string, number | null>): {
  values: Record<string, unknown>;
  fieldPaths: Record<string, string>;
} {
  const values: Record<string, unknown> = {};
  const fieldPaths: Record<string, string> = {};
  for (const key of METRIC_KEYS) {
    const value = metrics[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const rawKey = RAW_KEY_BY_METRIC[key] ?? key;
    values[key] = { value, precision: 'exact', unit: METRIC_UNITS[key] };
    fieldPaths[key] = `api.view.data.stat.${rawKey}`;
  }
  return { values, fieldPaths };
}

async function readSpaceCards(
  session: BilibiliCollectSession,
  sleep: (ms: number) => Promise<void>,
  pollIntervalMs: number,
  maxAttempts: number
): Promise<Array<{ href: string; title: string }>> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let raw: unknown = null;
    try {
      raw = await evaluateValue(session.cdp, buildSpaceCardsScript(), 15_000);
    } catch {
      raw = null;
    }
    const cards = parseCardsPayload(raw);
    if (cards.length > 0) return cards;
    if (attempt + 1 < maxAttempts) await sleep(pollIntervalMs);
  }
  return [];
}

/**
 * 采集 B站本人公开作品并组装观测草稿。
 *
 * 返回 `{ externalAccountKey, mid, works, drafts, coverage, challenge, stopReason, errorCode, errors }`：
 *   - `works` 含 `externalID`/`bvid`/`title`/`canonical_url`/`remote_content_type`/`remote_status`/`source` 等目录字段；
 *   - `drafts` 为符合 `PlatformObservationDraft` 的作品累计观测草稿（source='bilibili_browser'）；
 *   - 遇 view 接口 `-352` 立即停止并返回 `challenge` 标记，不再继续请求后续作品。
 */
export async function collectBilibiliWorks(
  session: BilibiliCollectSession,
  options: CollectBilibiliWorksOptions = {}
): Promise<BilibiliCollectResult> {
  const rawKey = typeof options.externalAccountKey === 'string' ? options.externalAccountKey.trim() : '';
  const optionMid = typeof options.mid === 'string' ? options.mid.trim() : '';
  let mid = optionMid;
  if (!mid && rawKey.startsWith(BILIBILI_EXTERNAL_KEY_PREFIX)) {
    mid = rawKey.slice(BILIBILI_EXTERNAL_KEY_PREFIX.length).trim();
  }
  let externalAccountKey = rawKey;
  if (!externalAccountKey && mid) externalAccountKey = BILIBILI_EXTERNAL_KEY_PREFIX + mid;

  if (!mid || !/^\d+$/.test(mid) || !externalAccountKey || !externalAccountKey.includes(':')) {
    return emptyResult(
      externalAccountKey,
      mid,
      { externalID: null, code: 'invalid_identity', message: '缺少有效的 B站 mid 或外部账号标识' },
      'identity_invalid',
      'platform_identity_mismatch'
    );
  }
  if (!session || !session.cdp || typeof session.cdp.request !== 'function') {
    return emptyResult(
      externalAccountKey,
      mid,
      { externalID: null, code: 'cdp_unavailable', message: '缺少可用的页面调试会话' },
      'cdp_unavailable',
      'platform_network_unavailable'
    );
  }

  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const rateLimitMs = resolveRateLimitMs(options.rateLimitMs);
  const maxPages = resolveBoundedInt(options.maxPages, BILIBILI_COLLECTION_POLICY.maxPages, 1, BILIBILI_COLLECTION_POLICY.maxPages);
  const maxItemsPerPage = resolveBoundedInt(
    options.maxItemsPerPage,
    BILIBILI_COLLECTION_POLICY.maxItemsPerPage,
    1,
    BILIBILI_COLLECTION_POLICY.maxItemsPerPage
  );
  const pollIntervalMs = typeof options.pollIntervalMs === 'number' && Number.isFinite(options.pollIntervalMs)
    ? Math.max(0, Math.floor(options.pollIntervalMs))
    : 500;
  const maxCardWaitAttempts = resolveBoundedInt(options.maxCardWaitAttempts, 8, 1, 60);
  const observedAt = typeof options.observedAt === 'string' && options.observedAt.trim()
    ? options.observedAt.trim()
    : new Date().toISOString();

  const errors: BilibiliCollectError[] = [];
  const works: BilibiliCollectedWork[] = [];
  const drafts: PlatformObservationDraft[] = [];
  let challenge: BilibiliChallengeMarker | null = null;
  let stopReason: string | null = null;
  let errorCode: string | null = null;

  const spaceUrl = `${BILIBILI_SPACE_ORIGIN}/${mid}/video`;
  let navigationFailed = false;
  try {
    await session.cdp.request('Page.enable', {}, 10_000);
  } catch {
    // 部分调试会话已预先开启 Page 域，忽略重复开启失败。
  }
  try {
    await session.cdp.request('Page.navigate', { url: spaceUrl }, 30_000);
  } catch (error) {
    navigationFailed = true;
    errors.push({ externalID: null, code: 'space_navigation_failed', message: describeError(error) });
    stopReason = 'navigation_failed';
    errorCode = 'platform_network_unavailable';
  }

  let pagesRead = 0;
  let cardsRead = 0;
  let hasMore = false;
  let incompleteReason: string | null = null;
  let budgetExhausted = false;

  if (!navigationFailed) {
    const seenBvids = new Set<string>();
    budgetExhausted = true;
    for (let page = 0; page < maxPages; page += 1) {
      if (page > 0) {
        await sleep(rateLimitMs);
        try {
          await evaluateValue(session.cdp, BILIBILI_SCROLL_SCRIPT, 10_000);
        } catch {
          // 滚动失败不阻断已读卡片。
        }
      }
      const cards = await readSpaceCards(session, sleep, pollIntervalMs, maxCardWaitAttempts);
      pagesRead += 1;
      cardsRead += cards.length;
      const validNew: Array<{ bvid: string; title: string }> = [];
      for (const card of cards) {
        const bvid = extractBilibiliBvidFromHref(card.href);
        if (!bvid || !isBilibiliBvid(bvid)) continue;
        if (seenBvids.has(bvid)) continue;
        seenBvids.add(bvid);
        validNew.push({ bvid, title: card.title });
      }
      const limited = validNew.slice(0, maxItemsPerPage);
      if (validNew.length > maxItemsPerPage) hasMore = true;
      for (const item of limited) {
        const canonical = buildBilibiliCanonicalUrl(item.bvid);
        if (!canonical) continue;
        works.push({
          externalID: item.bvid,
          external_id: item.bvid,
          bvid: item.bvid,
          title: item.title,
          url: canonical,
          canonical_url: canonical,
          remote_content_type: 'bilibili_video',
          remote_status: mapBilibiliRemoteStatus('published'),
          source: 'bilibili_browser',
          published_at: null,
          metrics: emptyMetrics()
        });
      }
      if (limited.length === 0) {
        if (page === 0) incompleteReason = 'cards_not_found';
        budgetExhausted = false;
        break;
      }
    }
    if (budgetExhausted && works.length > 0) {
      incompleteReason = incompleteReason ?? 'page_budget';
      hasMore = true;
    }
  }

  for (const work of works) {
    if (challenge) break;
    await sleep(rateLimitMs);
    let rawValue: unknown = null;
    try {
      rawValue = await evaluateValue(session.cdp, buildViewFetchScript(work.bvid), 30_000);
    } catch (error) {
      errors.push({ externalID: work.bvid, code: 'view_fetch_failed', message: describeError(error) });
      continue;
    }
    const envelope = parseFetchEnvelope(rawValue);
    if (!envelope) {
      errors.push({ externalID: work.bvid, code: 'view_fetch_empty', message: '页面内只读请求没有返回可用数据' });
      continue;
    }
    const riskFromBody = riskControlFromBody(envelope.body);
    if (riskFromBody) {
      challenge = riskFromBody;
      stopReason = 'challenge_required';
      errorCode = 'platform_challenge_required';
      errors.push({ externalID: work.bvid, code: 'bilibili_risk_control_-352', message: riskFromBody.message });
      break;
    }
    if (!envelope.ok || !envelope.body.trim()) {
      errors.push({
        externalID: work.bvid,
        code: `view_http_${envelope.status || 0}`,
        message: '公开 view 接口请求失败'
      });
      continue;
    }
    let bodyObj: unknown = null;
    try {
      bodyObj = JSON.parse(envelope.body);
    } catch {
      bodyObj = null;
    }
    const { code, message } = readBodyCodeAndMessage(bodyObj);
    if (code !== 0) {
      errors.push({
        externalID: work.bvid,
        code: `bilibili_code_${String(code ?? 'unknown')}`,
        message: message || '公开 view 接口返回非 0 业务码'
      });
      continue;
    }
    const metrics = parseBilibiliViewMetrics(envelope.body);
    const meta = parseViewMeta(bodyObj);
    work.metrics = metrics;
    if (meta.pubdate) work.published_at = meta.pubdate;
    if (!work.title && meta.title) work.title = meta.title;

    const { values, fieldPaths } = buildObservationValues(metrics);
    if (Object.keys(values).length === 0) {
      errors.push({ externalID: work.bvid, code: 'metrics_missing', message: 'view 接口未返回可用的公开指标' });
      continue;
    }
    const draft: PlatformObservationDraft = {
      row_no: drafts.length,
      scope: 'work',
      external_account_key: externalAccountKey,
      external_id: work.bvid,
      ...(options.bindingRevision !== undefined ? { binding_revision: options.bindingRevision } : {}),
      ...(options.publishRevision !== undefined ? { publish_revision: options.publishRevision } : {}),
      source: 'bilibili_browser',
      temporal_kind: 'cumulative',
      observed_at: observedAt,
      as_of_at: observedAt,
      adapter_version: BILIBILI_ADAPTER_VERSION,
      mapping_version: BILIBILI_MAPPING_VERSION,
      values,
      field_paths: fieldPaths,
      ...(work.published_at ? { platform_published_at: work.published_at } : {})
    };
    drafts.push(draft);
  }

  const worksWithMetrics = works.filter((work) => METRIC_KEYS.some((key) => typeof work.metrics[key] === 'number')).length;
  return {
    externalAccountKey,
    mid,
    works,
    drafts,
    coverage: {
      pages_read: pagesRead,
      cards_read: cardsRead,
      works_discovered: works.length,
      works_with_metrics: worksWithMetrics,
      works_without_metrics: works.length - worksWithMetrics,
      incomplete_reason: challenge ? 'challenge_required' : incompleteReason,
      has_more: hasMore
    },
    challenge,
    stopReason,
    errorCode,
    errors
  };
}
