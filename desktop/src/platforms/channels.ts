// C-05（UC-05-4）/ TP-D08：微信视频号受控采集纯解析与映射。
//
// 红线：单账号手动触发、限速、只读；本模块只做身份与页面回读数据的纯解析，
// 不发请求、不写平台、不重放 POST。CDP 响应拦截采集驱动由 TP-C02 的
// platforms/channels-collect.ts 实现并复用本模块的 mapChannelsFeedItem。
//
// 回读指标（docs/44 §4.1 / §7.1）：播放、完播、转发、红心（点赞），
// 另附评论、收藏作为观测字段；缺失字段保持 null，不编造。

import { parseCount, type ReadOnlyResponseSource } from './xhs';

export const CHANNELS_ADAPTER_VERSION = 'channels-1';
export const CHANNELS_MAPPING_VERSION = 1;

// 真实视频号助手接口 URL 片段（仅用于 TP-C02 响应拦截子串匹配）。
// 不写入 channels.default.json 的 api_paths：loader 强制 api_paths 以 /api/ 开头。
export const CHANNELS_ASSISTANT_PATHS = {
  postList: '/cgi-bin/mmfinderassistant-bin/post/post_list',
  postStat: '/cgi-bin/mmfinderassistant-bin/statistic/post_list',
} as const;

// 采集策略常量：manualOnly=true 表示只能由用户在单账号数据页手动触发；
// rateLimitMs 为两次读取之间的最小间隔；readOnly=true 表示不做任何写操作。
export const CHANNELS_COLLECTION_POLICY = Object.freeze({
  manualOnly: true,
  readOnly: true,
  rateLimitMs: 30_000,
  maxPages: 1,
  supportsAutoTrigger: false
});

export type ChannelsRemoteContentType = 'wechat_channels_video' | 'wechat_channels_image';
export type ChannelsRemoteStatus = 'published' | 'reviewing' | 'draft' | 'unknown';

export interface ChannelsObservationFact {
  externalID: string;
  title: string;
  // 2026-12-26 真机 post_list 校准：objectDesc.description 为完整视频描述，短标题可能为空数组。
  description: string;
  views: number | null;
  finishRate: number | null;
  shares: number | null;
  likes: number | null;
  comments: number | null;
  favorites: number | null;
  avgPlayTimeSec: number | null;
  observedAt: string;
  // TP-D08 扩展字段：供 TP-C02 组装 PlatformObservationDraft 使用。
  remoteContentType: ChannelsRemoteContentType;
  remote_content_type: ChannelsRemoteContentType;
  remoteStatus: ChannelsRemoteStatus;
  remote_status: ChannelsRemoteStatus;
  canonicalUrl: string | null;
  canonical_url: string | null;
  publishedAt: string | null;
  published_at: string | null;
  fieldPaths: Record<string, string>;
  source: 'wechat_channels_browser';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNumber(payload: Record<string, unknown>, key: string): number | null {
  const parsed = parseCount(payload[key]);
  return parsed ? parsed.value : null;
}

function readPercent(payload: Record<string, unknown>, key: string): number | null {
  const raw = payload[key];
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const trimmed = raw.trim().replace(/%$/, '');
    const n = Number(trimmed);
    if (Number.isFinite(n) && n >= 0 && n <= 100) return n;
  }
  return null;
}

// toFiniteNumber 允许真实的 0（绝不照搬 > 0 过滤），缺失/非数值返回 null。
function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim());
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

function firstFiniteNumber(values: unknown[]): number | null {
  for (const value of values) {
    const n = toFiniteNumber(value);
    if (n !== null) return n;
  }
  return null;
}

function readTextValue(raw: unknown): string {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const text = readTextValue(item);
      if (text !== '') return text;
    }
    return '';
  }
  if (typeof raw === 'string' || typeof raw === 'number') return cleanText(raw);
  if (isRecord(raw)) {
    for (const key of ['text', 'title', 'description', 'value']) {
      const text = readTextValue(raw[key]);
      if (text !== '') return text;
    }
  }
  return '';
}

// 真机 post_list 的 fullPlayRate 是 0..1 的小数（如 0.232558 表示 23.26%）；
// 兼容 fixture 已按 0..100 百分数给出的写法。
function readFullPlayRate(raw: unknown): number | null {
  const value = toFiniteNumber(raw);
  if (value === null) return null;
  if (value <= 1) return value * 100;
  if (value <= 100) return value;
  return null;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'");
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const noTags = String(raw).replace(/<[^>]*>/g, '');
  return decodeHtmlEntities(noTags).replace(/[ \t\r\f\v\u00a0]+/g, ' ').trim();
}

function firstLineOf(cleanedText: string): string {
  return cleanedText.split(/\n+/)[0].trim();
}

function firstIdValue(item: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const raw = item[key];
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const id = String(raw).trim();
    if (id !== '' && id !== '0') return id;
  }
  return null;
}

function isNonEmptyArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0;
}

function detectRemoteContentType(item: Record<string, unknown>, od: Record<string, unknown>): ChannelsRemoteContentType {
  const mediaType = od.mediaType ?? item.media_type ?? item.mediaType;
  if (mediaType === 2 || mediaType === '2') return 'wechat_channels_image';

  const media = Array.isArray(od.media) ? od.media : Array.isArray(item.media) ? item.media : [];
  const firstMedia = isRecord(media[0]) ? media[0] : {};
  const videoUrl = od.videoUrl ?? item.videoUrl ?? firstMedia.url ?? firstMedia.videoUrl;
  const hasVideoUrl = typeof videoUrl === 'string' && videoUrl.trim() !== '';
  const picInfo = od.picInfo ?? item.pic_info;
  if (isNonEmptyArray(picInfo) && !hasVideoUrl) return 'wechat_channels_image';

  for (const candidate of [firstMedia.fileFormat, firstMedia.mediaType]) {
    if (typeof candidate === 'string' && /pic|image|img/i.test(candidate)) return 'wechat_channels_image';
  }
  return 'wechat_channels_video';
}

function readCommentCount(item: Record<string, unknown>): number | null {
  const monotonic = isRecord(item.monotonicData) ? item.monotonicData : {};
  const extend = isRecord(item.objectExtend) ? item.objectExtend : {};
  const extendMonotonic = isRecord(extend.monotonicData) ? extend.monotonicData : {};
  const countInfo = isRecord(item.countInfo) ? item.countInfo : {};
  let nested: unknown = monotonic.commentCount;
  for (let depth = 0; depth < 3 && isRecord(nested); depth += 1) {
    nested = nested.commentCount;
  }
  return firstFiniteNumber([
    item.commentCount,
    item.comment_count,
    countInfo.commentCount,
    nested,
    extendMonotonic.commentCount
  ]);
}

function readPublishedAt(item: Record<string, unknown>, od: Record<string, unknown>): string | null {
  const candidates = [
    item.createtime, item.createTime, item.create_time, item.postTime,
    od.createtime, od.createTime, od.create_time, od.postTime
  ];
  for (const raw of candidates) {
    const n = toFiniteNumber(raw);
    if (n === null || n <= 0) continue;
    const seconds = n > 10_000_000_000 ? Math.floor(n / 1000) : Math.floor(n);
    const date = new Date(seconds * 1000);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return null;
}

// 服务端 §6.2 白名单 host：channels.weixin.qq.com 或 weixin.qq.com。
const CANONICAL_ALLOWED_HOSTS = new Set(['channels.weixin.qq.com', 'weixin.qq.com']);

function readCanonicalUrl(item: Record<string, unknown>): string | null {
  for (const raw of [item.share_url, item.shareUrl, item.source_url, item.sourceUrl, item.pageurl, item.pageUrl]) {
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    try {
      const url = new URL(raw.trim());
      const host = url.hostname.toLowerCase();
      if (url.protocol !== 'https:' || !CANONICAL_ALLOWED_HOSTS.has(host)) continue;
      // 拒绝用后台列表页/登录页冒充作品详情 URL。
      if (url.pathname.startsWith('/platform/') || /login\.html/i.test(url.pathname)) continue;
      return url.toString();
    } catch {
      // 非法 URL 尝试下一个候选。
    }
  }
  return null;
}

function readRemoteStatus(item: Record<string, unknown>, od: Record<string, unknown>): ChannelsRemoteStatus {
  const raw = item.remote_status ?? item.postStatus ?? item.post_status ?? item.status ?? od.status;
  // 2026-12-26 真机 post_list 实测：已发布列表项返回数字 status=1（同一作品在后台
  // 「已发布视频」列表可见）；其余数值语义未核实，保持 unknown 不猜。
  if (raw === 1 || raw === '1') return 'published';
  if (typeof raw !== 'string') return 'unknown';
  const text = raw.trim().toLowerCase();
  if (text === 'published') return 'published';
  if (text === 'reviewing' || text.includes('审核')) return 'reviewing';
  if (text === 'draft' || text.includes('草稿')) return 'draft';
  if (text === 'publish' || text === 'normal' || text.includes('已发布')) return 'published';
  return 'unknown';
}

// mapChannelsFeedItem 把真实 mmfinderassistant 单条作品映射为 ChannelsObservationFact。
// 找不到合法 externalID 时返回 null（由 TP-C02 计 skipped_invalid_rows），不伪造 ID 或指标。
export function mapChannelsFeedItem(rawItem: unknown): ChannelsObservationFact | null {
  if (!isRecord(rawItem)) return null;
  const outer = rawItem;
  let item = outer;
  if (isRecord(outer.object) && outer.objectId === undefined && outer.id === undefined) {
    item = outer.object;
  }

  const externalID = firstIdValue(item, ['objectId', 'exportId', 'export_id', 'id', 'share_id']);
  if (!externalID) return null;

  const od = isRecord(item.objectDesc) ? item.objectDesc : isRecord(item.desc) ? item.desc : isRecord(item.feedInfo) ? item.feedInfo : {};
  const description = [od.description, item.description, item.title, od.title, od.shortTitle, item.shortTitle]
    .map(readTextValue)
    .find((text) => text !== '') ?? '';
  const shortTitle = [od.shortTitle, item.shortTitle].map(readTextValue).find((text) => text !== '') ?? '';
  const title = firstLineOf(shortTitle || description);

  // 2026-12-26 真机 post_list 实测字段：readCount(播放)、likeCount(红心)、commentCount、
  // forwardCount(转发)、favCount(收藏)、fullPlayRate(0..1 完播率)、avgPlayTimeSec。
  const likes = firstFiniteNumber([
    item.likeCount ?? outer.likeCount,
    item.like_count ?? outer.like_count,
    (isRecord(item.countInfo) ? item.countInfo.likeCount : undefined) ?? (isRecord(outer.countInfo) ? outer.countInfo.likeCount : undefined),
    isRecord(item.monotonicData) && isRecord(item.monotonicData.countInfo) ? item.monotonicData.countInfo.likeCount : undefined,
    isRecord(item.objectExtend) && isRecord(item.objectExtend.monotonicData) && isRecord(item.objectExtend.monotonicData.countInfo)
      ? item.objectExtend.monotonicData.countInfo.likeCount
      : undefined
  ]);
  const views = firstFiniteNumber([item.readCount, item.read_count, item.viewCount, item.view_count, od.readCount]);
  const shares = firstFiniteNumber([item.forwardCount, item.forward_count, item.shareCount, item.share_count]);
  const favorites = firstFiniteNumber([item.favCount, item.fav_count, item.favoriteCount, item.favorite_count]);
  const finishRate = readFullPlayRate(item.fullPlayRate ?? item.full_play_rate ?? item.finishRate ?? od.fullPlayRate);
  const avgPlayTimeSec = firstFiniteNumber([item.avgPlayTimeSec, item.avg_play_time_sec]);
  const comments = readCommentCount(item);

  const remoteContentType = detectRemoteContentType(item, od);
  const canonicalUrl = readCanonicalUrl(item);
  const remoteStatus = readRemoteStatus(item, od);
  const publishedAt = readPublishedAt(item, od);
  const fieldPaths: Record<string, string> = { externalID: 'objectId' };
  if (views !== null) fieldPaths.view_times = 'mmfinderassistant.item.readCount';
  if (likes !== null) fieldPaths.like_count = 'mmfinderassistant.item.likeCount';
  if (comments !== null) fieldPaths.comment_count = 'mmfinderassistant.item.commentCount';
  if (shares !== null) fieldPaths.share_times = 'mmfinderassistant.item.forwardCount';
  if (favorites !== null) fieldPaths.favorite_count = 'mmfinderassistant.item.favCount';
  if (finishRate !== null) fieldPaths.finish_rate = 'mmfinderassistant.item.fullPlayRate';
  if (avgPlayTimeSec !== null) fieldPaths.avg_play_time_sec = 'mmfinderassistant.item.avgPlayTimeSec';

  return {
    externalID,
    title,
    description,
    views,
    finishRate,
    shares,
    likes,
    comments,
    favorites,
    avgPlayTimeSec,
    observedAt: new Date().toISOString(),
    remoteContentType,
    remote_content_type: remoteContentType,
    remoteStatus,
    remote_status: remoteStatus,
    canonicalUrl,
    canonical_url: canonicalUrl,
    publishedAt,
    published_at: publishedAt,
    fieldPaths,
    source: 'wechat_channels_browser'
  };
}

// parseChannelsDomIdentity 解析身份脚本 body（{ finderId, nickName } JSON、外层 envelope 或原始页面文本）。
// 返回 TP-D11/TP-C02/TP-L03 约定的 { externalAccountKey, displayName }，无 id 返回 null。
export function parseChannelsDomIdentity(payload: string): { externalAccountKey: string; displayName: string } | null {
  if (typeof payload !== 'string' || payload.trim() === '') return null;

  const fromObject = (obj: Record<string, unknown>): { externalAccountKey: string; displayName: string } | null => {
    const rawId = obj.finderId ?? obj.finder_id ?? obj.finderUsername ?? obj.finder_username;
    const id = cleanText(rawId).replace(/^.*[:：]\s*/, '').trim();
    if (!id || id === '0') return null;
    return {
      externalAccountKey: `wechat_channels_finder:${id}`,
      displayName: cleanText(obj.nickName ?? obj.nick_name ?? obj.name ?? '')
    };
  };

  try {
    const parsed: unknown = JSON.parse(payload);
    if (isRecord(parsed)) {
      if (typeof parsed.body === 'string' && (parsed.ok !== undefined || parsed.status !== undefined) && parsed.finderId === undefined) {
        const inner = parseChannelsDomIdentity(parsed.body);
        if (inner) return inner;
      }
      const direct = fromObject(parsed);
      if (direct) return direct;
      // JSON 字符串内嵌一层 JSON 的情况。
      if (typeof parsed.body === 'string' && parsed.body.trim().startsWith('{')) {
        return parseChannelsDomIdentity(parsed.body);
      }
      return null;
    }
    if (typeof parsed === 'string' && parsed !== payload) {
      return parseChannelsDomIdentity(parsed);
    }
  } catch {
    // 非 JSON：按原始页面文本处理。
  }

  const text = decodeHtmlEntities(payload.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const idMatch = /(?:视频号\s*ID|finder\s*id)\s*[:：]\s*([^\s,，;；<>]+)/i.exec(text);
  const id = idMatch ? cleanText(idMatch[1]).trim() : '';
  if (!id || id === '0') return null;
  const nickMatch = /class=["'][^"']*finder-nickname[^"']*["'][^>]*>([^<]*)</i.exec(payload);
  return {
    externalAccountKey: `wechat_channels_finder:${id}`,
    displayName: nickMatch ? cleanText(nickMatch[1]) : ''
  };
}

// parseChannelsMetrics：body.post 存在时走原 fixture.post 解析逻辑（兼容 c05）；
// 不存在时按真实 mmfinderassistant item 走 mapChannelsFeedItem。
export function parseChannelsMetrics(payload: unknown): ChannelsObservationFact | null {
  if (!payload || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>;
  if (body.post && typeof body.post === 'object' && !Array.isArray(body.post)) {
    const post = body.post as Record<string, unknown>;
    const externalID = typeof post.id === 'string' && post.id.trim() !== '' ? post.id.trim()
      : typeof post.external_id === 'string' ? post.external_id.trim() : '';
    if (!externalID) return null;
    const title = typeof post.title === 'string' ? post.title : '';
    const description = [post.description, post.body, post.content, title]
      .map(readTextValue)
      .find((text) => text !== '') ?? '';
    return {
      externalID,
      title,
      description,
      views: readNumber(post, 'view_times'),
      finishRate: readPercent(post, 'finish_rate'),
      shares: readNumber(post, 'share_times'),
      likes: readNumber(post, 'like_count'),
      comments: readNumber(post, 'comment_count'),
      favorites: readNumber(post, 'favorite_count'),
      avgPlayTimeSec: readNumber(post, 'avg_play_time_sec'),
      observedAt: new Date().toISOString(),
      remoteContentType: 'wechat_channels_video',
      remote_content_type: 'wechat_channels_video',
      remoteStatus: 'unknown',
      remote_status: 'unknown',
      canonicalUrl: null,
      canonical_url: null,
      publishedAt: null,
      published_at: null,
      fieldPaths: { externalID: 'post.id' },
      source: 'wechat_channels_browser'
    };
  }
  return mapChannelsFeedItem(payload);
}

// fetchChannelsMetrics 兼容包装（保持原签名可用）：本模块不发请求、不重放后台 POST，
// 真实响应拦截读取由 TP-C02 platforms/channels-collect.ts 的 collectWechatChannelsWorks 完成。
export async function fetchChannelsMetrics(
  source: ReadOnlyResponseSource,
  options: { accountKey: string; cursor?: string }
): Promise<{ facts: ChannelsObservationFact[]; hasMore: boolean }> {
  void source;
  void options;
  return { facts: [], hasMore: false };
}
