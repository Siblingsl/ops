// REF41 P3：桌面侧回读对比。与 server/internal/app/publish_readback.go 保持同一口径：
// 全角转半角、去零宽字符、连续空白折叠、首尾 trim；正文再去除全部空白；
// 标签按集合比较但首项必须一致；封面只比较存在性与宽高比（±0.02）。
import { createHash } from 'node:crypto';

export const PUBLISH_BODY_PROMO_SUFFIXES = ['本文为推广内容', '下载APP查看更多'];

export interface PublishReadbackActual {
  title: string;
  body: string;
  tags: string[];
  cover: { present: boolean; ratio: number };
  schedule: string;
}

export interface PublishReadbackFields {
  title: Record<string, unknown>;
  body: Record<string, unknown>;
  tags: Record<string, unknown>;
  cover: Record<string, unknown>;
  schedule: Record<string, unknown>;
}

export interface PublishReadbackResult {
  ok: boolean;
  fields: PublishReadbackFields;
}

export function normalizePublishText(value: string): string {
  const halfwidth: string[] = [];
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x3000) {
      halfwidth.push(' ');
    } else if (code >= 0xff01 && code <= 0xff5e) {
      halfwidth.push(String.fromCodePoint(code - 0xfee0));
    } else if ([0x200b, 0x200c, 0x200d, 0xfeff, 0x2060].includes(code)) {
      continue;
    } else {
      halfwidth.push(char);
    }
  }
  return halfwidth.join('').replace(/\s+/g, ' ').trim();
}

export function normalizePublishBody(value: string): string {
  return normalizePublishText(value).replace(/\s+/g, '');
}

/**
 * 小红书真实创作页没有独立话题输入框时，fillFields 会把标签以 `#tag` 形式追加在正文尾部。
 * 回读时标签已经单独解析进 tags，正文比较必须剥离这段回退标签，否则真实页会误判
 * body mismatch。只在确实解析出标签时剥离，且只剥离尾部连续 hashtag。
 */
export function stripTrailingFallbackTags(value: string, tags: string[]): string {
  if (tags.length === 0) return value;
  return value
    .replace(/(?:^|\s)(?:#[^#\s]{1,30})(?:\s+#[^#\s]{1,30})*\s*$/, '')
    .trim();
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function compareTitle(expected: string, actual: string): Record<string, unknown> {
  const e = normalizePublishText(expected);
  const a = normalizePublishText(actual);
  return { expected_hash: sha256(e), actual_hash: sha256(a), ok: e === a };
}

function compareBody(expected: string, actual: string): Record<string, unknown> {
  const e = normalizePublishBody(expected);
  let a = normalizePublishBody(actual);
  for (const suffix of PUBLISH_BODY_PROMO_SUFFIXES) {
    const normalized = normalizePublishBody(suffix);
    if (normalized && a.endsWith(normalized)) {
      a = a.slice(0, -normalized.length);
      break;
    }
  }
  return {
    expected_len: [...e].length,
    actual_len: [...a].length,
    expected_hash: sha256(e),
    actual_hash: sha256(a),
    ok: e === a,
  };
}

function normalizeTags(tags: string[]): string[] {
  return tags.map(normalizePublishText).filter((tag) => tag !== '');
}

function compareTags(expected: string[], actual: string[]): Record<string, unknown> {
  const e = normalizeTags(expected);
  const a = normalizeTags(actual);
  const sameSet = e.length === a.length
    && e.every((tag) => a.includes(tag))
    && a.every((tag) => e.includes(tag));
  const firstOK = e.length === 0 || a.length === 0 ? sameSet : e[0] === a[0];
  return {
    expected_count: e.length,
    actual_count: a.length,
    first: a[0] ?? '',
    ok: sameSet && firstOK,
  };
}

function formatRatio(value: number): string {
  return (Math.round(value * 100) / 100).toFixed(2);
}

function compareCover(
  expectedPresent: boolean,
  actualPresent: boolean,
  expectedRatio: number | null,
  actualRatio: number
): Record<string, unknown> {
  let ok = expectedPresent === actualPresent;
  // 0.75 - 0.73 在浮点下是 0.020000000000000018；容差按“含边界”处理，避免恰好 0.02 被判失败。
  // 期望封面缺有效宽高（ratio 为 null）时只核对存在性，不比较比例。
  if (ok && expectedPresent && expectedRatio !== null) {
    ok = Math.abs(expectedRatio - actualRatio) <= 0.02 + 1e-9;
  }
  return {
    expected_present: expectedPresent,
    present: actualPresent,
    expected_ratio: formatRatio(expectedRatio ?? 0),
    actual_ratio: formatRatio(actualRatio),
    ok,
  };
}

function compareSchedule(expected: string, actual: string): Record<string, unknown> {
  const e = normalizePublishText(expected);
  const a = normalizePublishText(actual);
  return { expected: e, actual: a, ok: e === a };
}

function manifestString(manifest: Record<string, unknown>, key: string): string {
  const fields = manifest.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return '';
  const value = (fields as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

function manifestTags(manifest: Record<string, unknown>): string[] {
  const fields = manifest.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return [];
  const value = (fields as Record<string, unknown>).tags;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/**
 * 封面期望规格：`cover` > `cover_portrait` > `cover_landscape`。
 * 优先读 `manifest.assets`，缺失时回退顶层 `covers` 或 `fields.platform_fields.covers`（§6.3 双封面元数据）。
 */
export function expectedCoverSpec(manifest: Record<string, unknown>): { present: boolean; ratio: number | null } {
  const rawFields = manifest.fields;
  const pf = rawFields && typeof rawFields === 'object' && !Array.isArray(rawFields)
    ? (rawFields as Record<string, unknown>).platform_fields : undefined;
  const pfCovers = pf && typeof pf === 'object' && !Array.isArray(pf)
    ? (pf as Record<string, unknown>).covers : undefined;
  const sources = [manifest.assets, manifest.covers, pfCovers].filter(Array.isArray) as unknown[][];

  for (const wantedRole of ['cover', 'cover_portrait', 'cover_landscape']) {
    for (const list of sources) {
      for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const asset = item as Record<string, unknown>;
        if (asset.role !== wantedRole) continue;
        const width = Number(asset.width);
        const height = Number(asset.height);
        const ratio = width > 0 && height > 0 ? width / height : null;
        return { present: true, ratio };
      }
    }
  }
  return { present: false, ratio: null };
}

// 2026-12-25 TP-Q02 真机校准：头条“展示封面”单图在后台“封面图编辑”固定裁剪为
// 900×700（真机预览 natural 900×701，约 1.284）。作品 manifest 的封面要求 3:4 或 4:3，
// 平台预览比例必然不同于原图；回读仍如实取预览 naturalWidth/naturalHeight，仅把头条的
// 期望比例按平台固定裁剪规格归一，避免把平台主动裁剪误判为 readback_mismatch。
export const TOUTIAO_PLATFORM_COVER_RATIO = 900 / 700;

// 2026-12-26 TP-Q04 真机校准：B站上传 1600×900（16:9）自定义封面后，作品编辑页
// 首页推荐封面槽位只展示平台裁剪保存的 1200×900（4:3，archive.biliimg.com）封面，
// 16:9 仅保存在双比例封面数据中、页面不同时渲染。回读页面的已选封面背景图按
// B站固定 4:3 裁剪规格归一期望比例，避免把平台主动裁剪误判为 readback_mismatch。
export const BILIBILI_PLATFORM_COVER_RATIO = 4 / 3;

export function normalizePlatformExpectedCover(
  platform: string,
  expectedCover: { present: boolean; ratio: number | null }
): { present: boolean; ratio: number | null } {
  if (expectedCover.present && expectedCover.ratio !== null) {
    if (platform === 'toutiao') return { present: true, ratio: TOUTIAO_PLATFORM_COVER_RATIO };
    if (platform === 'bilibili') return { present: true, ratio: BILIBILI_PLATFORM_COVER_RATIO };
  }
  return expectedCover;
}

/**
 * 用 manifest 的期望值与页面实际值生成五类回读字段。
 * 只做比较，不判断任务状态；调用方用 `ok` 决定是否允许提交。
 * platform 可选：仅用于头条平台裁剪后的期望封面比例归一，未传时保持历史行为。
 */
export function buildPublishReadback(
  manifest: Record<string, unknown>,
  actual: PublishReadbackActual,
  platform?: string
): PublishReadbackResult {
  const rawFields = manifest.fields;
  const pf = rawFields && typeof rawFields === 'object' && !Array.isArray(rawFields)
    ? (rawFields as Record<string, unknown>).platform_fields : undefined;
  const skipTitleCompare = Boolean(pf && typeof pf === 'object' && !Array.isArray(pf)
    && (pf as Record<string, unknown>).micro_post === true);
  const coverSpec = platform
    ? normalizePlatformExpectedCover(platform, expectedCoverSpec(manifest))
    : expectedCoverSpec(manifest);
  const fields: PublishReadbackFields = {
    title: skipTitleCompare ? { ok: true, skipped: true } : compareTitle(manifestString(manifest, 'title'), actual.title),
    body: compareBody(manifestString(manifest, 'body_text'), actual.body),
    tags: compareTags(manifestTags(manifest), actual.tags),
    cover: compareCover(coverSpec.present, actual.cover.present, coverSpec.ratio, actual.cover.ratio),
    schedule: compareSchedule(manifestString(manifest, 'schedule_at'), actual.schedule),
  };
  const ok = Object.values(fields).every((field) => field.ok === true);
  return { ok, fields };
}
