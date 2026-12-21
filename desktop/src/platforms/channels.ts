// C-05（UC-05-4）：微信视频号受控采集最小可测骨架。
//
// 红线：单账号手动触发、限速、只读；本模块只做页面回读数据的解析与映射，
// 不发请求、不写平台、不提供自动触发入口。真实页面夹具与字段映射待
// RC-MP-03 真实扫码闭环后补齐（见 docs/42-evidence/RC-MP-03/README.md）。
//
// 回读指标（docs/44 §4.1 / §7.1）：播放、完播、转发、红心（点赞），
// 另附评论、收藏作为观测字段；缺失字段保持 null，不编造。

import { parseCount, type ReadOnlyResponseSource } from './xhs';

export const CHANNELS_ADAPTER_VERSION = 'channels-1';
export const CHANNELS_MAPPING_VERSION = 1;

// 采集策略常量：manualOnly=true 表示只能由用户在单账号数据页手动触发；
// rateLimitMs 为两次读取之间的最小间隔；readOnly=true 表示不做任何写操作。
export const CHANNELS_COLLECTION_POLICY = Object.freeze({
  manualOnly: true,
  readOnly: true,
  rateLimitMs: 30_000,
  maxPages: 1,
  supportsAutoTrigger: false
});

export interface ChannelsObservationFact {
  externalID: string;
  title: string;
  views: number | null;
  finishRate: number | null;
  shares: number | null;
  likes: number | null;
  comments: number | null;
  favorites: number | null;
  observedAt: string;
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

// parseChannelsMetrics 从数据页回读载荷中解析一条作品的受控指标。
// 载荷形态未定前先兼容 fixture.post 与顶层两种形态；拿不到的字段保持 null。
export function parseChannelsMetrics(payload: unknown): ChannelsObservationFact | null {
  if (!payload || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>;
  const post = (body.post && typeof body.post === 'object' ? body.post : body) as Record<string, unknown>;
  const externalID = typeof post.id === 'string' && post.id.trim() !== '' ? post.id.trim()
    : typeof post.external_id === 'string' ? post.external_id.trim() : '';
  if (!externalID) return null;
  const title = typeof post.title === 'string' ? post.title : '';
  return {
    externalID,
    title,
    views: readNumber(post, 'view_times'),
    finishRate: readPercent(post, 'finish_rate'),
    shares: readNumber(post, 'share_times'),
    likes: readNumber(post, 'like_count'),
    comments: readNumber(post, 'comment_count'),
    favorites: readNumber(post, 'favorite_count'),
    observedAt: new Date().toISOString()
  };
}

// fetchChannelsMetrics 预留的只读读取入口：当前骨架不实现网络读取；
// 真实闭环接入时，source 必须是只读响应源，且遵守 CHANNELS_COLLECTION_POLICY。
export async function fetchChannelsMetrics(
  source: ReadOnlyResponseSource,
  options: { accountKey: string; cursor?: string }
): Promise<{ facts: ChannelsObservationFact[]; hasMore: boolean }> {
  void source;
  void options;
  // RC-MP-03 阻塞：尚无真实视频号账号与页面夹具，不发起任何请求。
  return { facts: [], hasMore: false };
}
