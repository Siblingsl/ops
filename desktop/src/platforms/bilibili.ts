// TP-D01：B站身份解析与公开作品指标纯函数。
//
// 边界：本模块只包含纯函数、导出类型与常量，不包含任何 CDP 驱动、网络请求或 Cookie 调用；
// CDP 采集驱动由后续 TP-C01 的 platforms/bilibili-collect.ts 实现并复用本模块纯函数。
// 禁止 WBI 签名逆向、禁止绕过 -352 风控码。
//
// 服务端指标键名对齐结论（已核对 server/internal/app/bilibili_metrics.go）：
//   BilibiliMetricFieldMapping 的 MetaKey 为：
//     views（播放，映射 reads/impressions）、likes（点赞，映射 likes）、
//     coins（投币，写 metric_meta.coins）、danmaku（弹幕，写 metric_meta.danmaku）、
//     favorites（收藏，映射 favorites）、comments（评论，映射 comments）、shares（分享，映射 shares）。
//   因此本模块把 /x/web-interface/view 返回 data.stat 的原始键
//     view / like / coin / danmaku / favorite / reply / share
//   映射为服务端 values 键 views / likes / coins / danmaku / favorites / comments / shares，
//   供 TP-C01 组装观测 values 与 metric_meta（coins/danmaku）时直接使用。
//   缺失、非有限数值或非对象 stat 一律为 null，绝不拿 0 冒充缺失；真实的 0 原样保留。
//
// canonical URL 口径：固定为 https://www.bilibili.com/video/<bvid>，host 精确为 www.bilibili.com，
// 拒绝 evil-bilibili.com、bilibili.com.evil.org 等伪造域名。

export const BILIBILI_EXTERNAL_KEY_PREFIX = 'bilibili_mid:';
export const BILIBILI_ADAPTER_VERSION = 'bilibili-1';
export const BILIBILI_MAPPING_VERSION = 1;

// 对齐 §11.1 与规则包限速：作品间请求间隔 >= 3000ms，单页最多取 20 条，最多翻 1～3 页。
export const BILIBILI_COLLECTION_POLICY = Object.freeze({
  readOnly: true,
  rateLimitMs: 3_000,
  maxItemsPerPage: 20,
  maxPages: 3
});

// data.stat 原始键 -> bilibili_metrics.go 期望的服务端 values 键。
export const BILIBILI_VIEW_METRIC_MAP = Object.freeze({
  view: 'views',
  like: 'likes',
  coin: 'coins',
  danmaku: 'danmaku',
  favorite: 'favorites',
  reply: 'comments',
  share: 'shares'
} as const);

export interface BilibiliIdentity {
  externalAccountKey: string;
  displayName: string;
  mid: string;
}

export type BilibiliMetricKey = (typeof BILIBILI_VIEW_METRIC_MAP)[keyof typeof BILIBILI_VIEW_METRIC_MAP];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// BV 号为 BV 前缀加 10 位字母数字（标准 BV 共 12 位）。
const BV_PATTERN = /^BV[0-9A-Za-z]{10}$/;
const BV_PATH_PATTERN = /\/video\/(BV[0-9A-Za-z]{10})(?![0-9A-Za-z])/;

export function isBilibiliBvid(value: unknown): value is string {
  return typeof value === 'string' && BV_PATTERN.test(value);
}

function toFiniteMetric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// 1. 解析 /x/web-interface/nav 的 JSON 文本。
export function parseBilibiliIdentity(payload: string): { externalAccountKey: string; displayName: string; mid: string } | null {
  if (typeof payload !== 'string') return null;
  try {
    const obj: unknown = JSON.parse(payload);
    if (!isRecord(obj) || obj.code !== 0 || !isRecord(obj.data)) return null;
    if (obj.data.isLogin !== true || !obj.data.mid) return null;
    const mid = String(obj.data.mid).trim();
    if (!mid || mid === '0') return null;
    return {
      externalAccountKey: BILIBILI_EXTERNAL_KEY_PREFIX + mid,
      displayName: String(obj.data.uname || ''),
      mid
    };
  } catch {
    return null;
  }
}

// 2. 解析 /x/web-interface/view 的 JSON 文本，返回与 bilibili_metrics.go 对齐的 7 个指标键。
export function parseBilibiliViewMetrics(payload: string): Record<string, number | null> {
  const result: Record<string, number | null> = {
    views: null,
    likes: null,
    coins: null,
    danmaku: null,
    favorites: null,
    comments: null,
    shares: null
  };
  if (typeof payload !== 'string') return result;
  try {
    const obj: unknown = JSON.parse(payload);
    if (!isRecord(obj) || obj.code !== 0 || !isRecord(obj.data) || !isRecord(obj.data.stat)) return result;
    const stat = obj.data.stat;
    for (const [rawKey, targetKey] of Object.entries(BILIBILI_VIEW_METRIC_MAP)) {
      result[targetKey] = toFiniteMetric(stat[rawKey]);
    }
    return result;
  } catch {
    return result;
  }
}

// 3. 从 /video/BV... 链接（相对路径或官方 bilibili.com 域绝对 URL）提取 bvid。
// 绝对 URL 的 host 必须是 bilibili.com 或其点号子域，拒绝 evil-bilibili.com / bilibili.com.evil.org。
export function extractBilibiliBvidFromHref(href: string): string | null {
  if (typeof href !== 'string' || !href.trim()) return null;
  const text = href.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//')) {
    try {
      const url = new URL(text.startsWith('//') ? 'https:' + text : text);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
      if (url.hostname !== 'bilibili.com' && !url.hostname.endsWith('.bilibili.com')) return null;
    } catch {
      return null;
    }
  }
  const match = BV_PATH_PATTERN.exec(text);
  return match ? match[1] : null;
}

// 生成作品 canonical_url：https://www.bilibili.com/video/<bvid>；非法 bvid 返回 null。
export function buildBilibiliCanonicalUrl(bvid: string): string | null {
  return isBilibiliBvid(bvid) ? `https://www.bilibili.com/video/${bvid}` : null;
}

// 精确校验 canonical_url：仅允许 https://www.bilibili.com/video/<合法bvid>（可带尾部斜杠），
// 不允许其它 host、仿冒子域后缀或多余 query/hash 篡改路径语义之外的非视频路径。
export function isBilibiliCanonicalUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'www.bilibili.com' || url.port) return false;
    const match = /^\/video\/(BV[0-9A-Za-z]{10})\/?$/.exec(url.pathname);
    return !!match && BV_PATTERN.test(match[1]);
  } catch {
    return false;
  }
}
