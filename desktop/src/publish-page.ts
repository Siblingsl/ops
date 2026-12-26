// REF41 P2/P8：把发布任务绑定到真实平台登录 profile，并提供生产页面端口。
//
// 页面操作只走 CDP（Runtime/DOM/Page/Input），不调平台私有 API：
// - 图片通过 DOM.setFileInputFiles 交给平台自己的上传控件；
// - 标题/正文用原生 setter 或 execCommand 写入并派发 input 事件；
// - 回读只读 DOM，提交只点一次平台自己的发布按钮。
// 不自动提交：普通填写到回读为止；只有服务端明确发放 intent=submit 时才调用 submitNow。
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import {
  readAccountProfile,
  type AccountProfileMeta,
  type AccountProfileScope
} from './platform-profile';
import { selectLoginBrowser, trustedLoginBrowsers } from './platform-browser-trust';
import { getXhsRulePack } from './platforms/rules/loader';
import { getChannelsRulePack } from './platforms/rules/channels-loader';
import {
  createCDPClient,
  launchPlatformBrowser,
  type CDPPageClient,
  type PlatformBrowserProcess
} from './platform-worker';
import { DESKTOP_NO_DIRECT_SUBMIT_PLATFORMS, type PublishPagePort } from './publish/adapter';
import {
  expectedCoverSpec,
  normalizePlatformExpectedCover,
  stripTrailingFallbackTags,
  type PublishReadbackActual
} from './publish/readback';
import { DRAFT_MANUAL_HANDOFF_CODE, PublishExecutorError } from './publish/errors';
import { platformPublishUrl } from './publish/platform-urls';
import { getBilibiliRulePack } from './publish/bilibili';
import { getPlatformPageSpec, type PlatformPageSpec } from './publish-page-spec';
import {
  evaluateInContext,
  evaluateObjectInContext,
  resolveFrameContext,
  type FrameContextCDPClient
} from './publish/frame-context';
import {
  hashFileSha256,
  readLocalMediaIndexEntry,
  type MediaIndexEntry,
  type ReadLocalMediaIndexOptions
} from './media/local-media-lookup';
import {
  BILIBILI_IDENTITY_SCRIPT,
  TOUTIAO_IDENTITY_SCRIPT,
  WECHAT_CHANNELS_IDENTITY_SCRIPT
} from './platform-login';
import { parseBilibiliIdentity } from './platforms/bilibili';
import { parseToutiaoIdentity } from './platforms/toutiao';
import { parseChannelsDomIdentity } from './platforms/channels';
import type { PublishFillRequest } from './publish/types';

export interface DesktopPublishAsset {
  assetId: string;
  role: string;
  mime: string;
  width: number;
  height: number;
  data: Buffer;
}

export interface DesktopPublishPageSession {
  profileDir: string;
  meta: AccountProfileMeta;
  browser: PlatformBrowserProcess;
  cdp: CDPPageClient;
  port: PublishPagePort;
  close: () => Promise<void>;
}

export interface OpenDesktopPublishPageInput {
  userDataDir: string;
  scope: AccountProfileScope;
  platform: string;
  accountName: string;
  externalAccountKey: string;
  taskId?: string;
  /** claim 随任务下发的 manifest 图片；桌面写临时文件后交给平台上传控件。 */
  assets?: DesktopPublishAsset[];
  /** 任务下发的成片视频资产引用（缺省时从 manifest.platform_fields.primary_video_media_asset_id 读取）。 */
  videoMediaAssetId?: string;
  /** 仅测试/fixture 注入；生产调用不传，永远使用下面的平台官方创作页。 */
  publishUrl?: string;
}

const TITLE_SELECTORS = [
  'input[placeholder*="标题"]',
  'textarea[placeholder*="标题"]',
  'input[placeholder*="填写标题"]',
  'input[name="title"]',
  '.title-input input',
  '.post-title input'
];

const EDITOR_SELECTORS = [
  '.ql-editor',
  '.ProseMirror',
  '[contenteditable="true"]',
  '[role="textbox"][contenteditable="true"]'
];

const TAG_INPUT_SELECTORS = [
  'input[placeholder*="话题"]',
  'input[placeholder*="标签"]',
  'input[placeholder*="添加"]'
];

const PUBLISH_BUTTON_TEXTS = ['发布笔记', '发布', '预览并发布', '确认发布'];
// 小红书发布页的草稿保存入口叫“暂存离开”（页面 bundle 的 saveText 默认值）。
// 只允许精确命中 RulePack 给出的草稿保存文案，且 loader 已保证任何一条都不含发布字样。
const XHS_IMAGE_ACCEPT = /image|jpg|jpeg|png|webp|gif|heic/i;
const XHS_VIDEO_ACCEPT = /video|mp4|mov|flv|mkv|m4v|mpeg|ts/i;
const XHS_IMAGE_ACCEPT_SOURCE = XHS_IMAGE_ACCEPT.source;
const XHS_IMAGE_ACCEPT_FLAGS = XHS_IMAGE_ACCEPT.flags;
const XHS_VIDEO_ACCEPT_SOURCE = XHS_VIDEO_ACCEPT.source;
const XHS_VIDEO_ACCEPT_FLAGS = XHS_VIDEO_ACCEPT.flags;

export function isXhsImageTabText(text: string): boolean {
  const imageTabTexts = getXhsRulePack().selectors.image_tab_texts;
  return imageTabTexts.includes(text.replace(/\s+/g, ' ').trim());
}

export function isXhsImageAccept(accept: string): boolean {
  const normalized = accept.toLowerCase();
  if (!normalized) return true;
  if (XHS_VIDEO_ACCEPT.test(normalized)) return false;
  return XHS_IMAGE_ACCEPT.test(normalized);
}

interface EvaluateResult<T> {
  result?: { value?: T; description?: string };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
}

async function evaluate<T>(cdp: CDPPageClient, expression: string, timeoutMs = 20_000): Promise<T> {
  const raw = await cdp.request('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  }, timeoutMs) as EvaluateResult<T>;
  if (raw.exceptionDetails) {
    throw new Error(raw.exceptionDetails.exception?.description || raw.exceptionDetails.text || '页面脚本执行失败');
  }
  return raw.result?.value as T;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPage(cdp: CDPPageClient, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const ready = await evaluate<string>(cdp, 'document.readyState').catch(() => '');
    if (ready === 'interactive' || ready === 'complete') return;
    await sleep(250);
  }
  throw new Error('平台创作页加载超时');
}

async function waitForCondition(
  cdp: CDPPageClient,
  expression: string,
  timeoutMs: number,
  message: string
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await evaluate<boolean>(cdp, expression).catch(() => false)) return;
    await sleep(500);
  }
  throw new PublishExecutorError('anchor_missing', message);
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function selectors(platform: string): { title: string[]; editor: string[]; tag: string[] } {
  if (platform === 'xhs') {
    // OPT-E01：小红书选择器由 RulePack 驱动；保留实时读取语义。
    const rulePack = getXhsRulePack();
    return {
      title: [...rulePack.selectors.title],
      editor: [...rulePack.selectors.editor],
      tag: [...rulePack.selectors.tag_input]
    };
  }
  const pageSpec = getPlatformPageSpec(platform);
  if (pageSpec) {
    return {
      title: [...pageSpec.titleSelectors],
      editor: [...pageSpec.editorSelectors],
      tag: [...pageSpec.tagInputSelectors]
    };
  }
  return { title: TITLE_SELECTORS, editor: EDITOR_SELECTORS, tag: TAG_INPUT_SELECTORS };
}

async function readXhsIdentity(cdp: CDPPageClient): Promise<{ userId: string; userName: string } | null> {
  // OPT-E01：账号信息接口路径由 RulePack 提供（loader 已保证是 /api/ 同源路径）。
  const userInfoPath = getXhsRulePack().api_paths.user_info;
  const body = await evaluate<string>(cdp, `(async () => {
    try {
      const response = await fetch(${json(userInfoPath)}, { credentials: 'include' });
      return await response.text();
    } catch (error) {
      return JSON.stringify({ error: String(error) });
    }
  })()`);
  try {
    const parsed = JSON.parse(body) as { data?: { userId?: unknown; userName?: unknown } };
    const userId = typeof parsed.data?.userId === 'string' ? parsed.data.userId.trim() : '';
    const userName = typeof parsed.data?.userName === 'string' ? parsed.data.userName.trim() : '';
    return userId ? { userId, userName } : null;
  } catch {
    return null;
  }
}

function errorWithCode(code: string, message: string): PublishExecutorError {
  return new PublishExecutorError(code, message);
}

// ---------- TP-P05：新平台（头条/B站/视频号）规格、frame 锚点、导航与本地视频上传 ----------

// 通用图片上传（uploadAssetsIfNeeded）只服务小红书/公众号；新平台一律早退。
export function shouldSkipGenericImageUpload(platform: string): boolean {
  return platform !== 'xhs' && platform !== 'wechat_mp';
}

// 视频号「发表视频/发表图文」是进入创作编辑器的普通导航入口，不是最终提交。
// 必须精确匹配白名单文案，绝不允许匹配「发表」「发布」「投稿」等最终提交按钮。
export const CHANNELS_CREATE_ENTRY_TEXTS = ['发表视频', '发表图文'] as const;
export const FINAL_SUBMIT_BUTTON_TEXTS = ['发表', '发布', '投稿', '立即投稿', '立即发表', '立即发布', '定时发布', '定时发表'];

export function isChannelsCreateEntryText(text: string): boolean {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  if (!(CHANNELS_CREATE_ENTRY_TEXTS as readonly string[]).includes(normalized)) return false;
  return !FINAL_SUBMIT_BUTTON_TEXTS.includes(normalized);
}

export function pickChannelsCreateEntryText(texts: readonly string[]): string | null {
  for (const text of texts) {
    if (isChannelsCreateEntryText(text)) {
      return String(text).replace(/\s+/g, ' ').trim();
    }
  }
  return null;
}

// 头条草稿恢复/新手引导弹窗：只允许点击安全的“继续编辑/恢复草稿/关闭”等文案，绝不点丢弃/删除类危险项。
export const TOUTIAO_DRAFT_RESTORE_SAFE_TEXTS = ['继续编辑', '恢复草稿', '继续写作', '保留草稿', '我知道了', '知道了', '关闭'];
export const TOUTIAO_DRAFT_RESTORE_DANGER_PATTERN = '丢弃|放弃|删除|清空|不恢复|重新开始|新建';

export function isSafeToutiaoDraftRestoreAction(text: string): boolean {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  if (new RegExp(TOUTIAO_DRAFT_RESTORE_DANGER_PATTERN).test(normalized)) return false;
  return TOUTIAO_DRAFT_RESTORE_SAFE_TEXTS.includes(normalized);
}

function parseIdentityEnvelope(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const body = (parsed as { body?: unknown }).body;
      if (typeof body === 'string') return body;
    }
  } catch {
    // 原始文本（非 envelope）原样交给平台解析器。
  }
  return raw;
}

export function toutiaoUidFromAccountKey(key: string): string {
  const text = String(key ?? '').trim();
  const match = /(\d+)\s*$/.exec(text);
  if (match) return match[1];
  const parts = text.split(':');
  return (parts[parts.length - 1] ?? '').trim();
}

// 头条历史连接可能是 toutiao_creator:<uid>，只比较数字 uid 部分，避免前缀差异误判 account_mismatch。
export function sameToutiaoAccountKey(expected: string, actual: string): boolean {
  const left = toutiaoUidFromAccountKey(expected);
  const right = toutiaoUidFromAccountKey(actual);
  return Boolean(left && right && left === right);
}

export interface AccountAnchorDeps {
  evaluate: <T>(expression: string, timeoutMs?: number) => Promise<T>;
  titleExists?: () => Promise<boolean>;
}

// 新平台特殊锚点 account 的真实登录态检查（不再恒 true）。
// 头条：当前在 mp.toutiao.com、不在登录页、只读身份接口已登录且标题框存在。
// B站：官方 nav 接口 isLogin/mid 可解析。视频号：非 login.html 且 finderId/nick 存在。
export async function evaluateAccountAnchor(platform: string, deps: AccountAnchorDeps): Promise<boolean> {
  try {
    if (platform === 'toutiao') {
      const pageState = await deps.evaluate<{ hostname?: string; pathname?: string }>(
        `(() => ({ hostname: String(location.hostname || ''), pathname: String(location.pathname || '') }))()`
      );
      const hostname = String(pageState?.hostname ?? '').toLowerCase();
      const pathname = String(pageState?.pathname ?? '');
      if (hostname !== 'mp.toutiao.com') return false;
      if (pathname.includes('/auth/page/login') || pathname.includes('/login')) return false;
      const raw = await deps.evaluate<string>(TOUTIAO_IDENTITY_SCRIPT);
      const parsed = parseToutiaoIdentity(parseIdentityEnvelope(raw));
      if (!parsed) return false;
      if (deps.titleExists && !(await deps.titleExists())) return false;
      return true;
    }
    if (platform === 'bilibili') {
      const raw = await deps.evaluate<string>(BILIBILI_IDENTITY_SCRIPT);
      return Boolean(parseBilibiliIdentity(parseIdentityEnvelope(raw)));
    }
    if (platform === 'wechat_channels') {
      const raw = await deps.evaluate<string>(WECHAT_CHANNELS_IDENTITY_SCRIPT);
      return Boolean(parseChannelsDomIdentity(typeof raw === 'string' ? raw : ''));
    }
  } catch {
    return false;
  }
  return false;
}

export function isValidCssSelector(value: string): boolean {
  const text = String(value ?? '').trim();
  if (!text || text.length > 512) return false;
  if (/\s/.test(text)) return false;
  return /^[a-zA-Z#.\[:]/.test(text) && /^[a-zA-Z0-9#.\[\]="'*_:()\-+~^$|,]+$/.test(text);
}

export function resolveAnchorSelectors(spec: PlatformPageSpec | null, anchor: string): string[] | null {
  if (!spec) return null;
  const mapped = spec.anchors[anchor];
  if (Array.isArray(mapped) && mapped.length > 0) return [...mapped];
  if (isValidCssSelector(anchor)) return [anchor];
  return null;
}

export function buildAnchorVisibilityExpression(selectors: string[]): string {
  return `(() => {
    const selectors = ${json(selectors)};
    return selectors.some((selector) => {
      const el = document.querySelector(selector);
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
  })()`;
}

// §9.4 通用锚点：按 spec.anchors 映射在对应 frame 内执行 document.querySelector 可见性检查。
export async function evaluateAnchorVisibility(
  cdp: FrameContextCDPClient,
  spec: PlatformPageSpec,
  anchor: string
): Promise<boolean> {
  const selectors = resolveAnchorSelectors(spec, anchor);
  if (!selectors) return false;
  const expression = buildAnchorVisibilityExpression(selectors);
  const isAccount = anchor === 'account' || anchor.endsWith('-account');
  const pattern = isAccount ? '' : (spec.editorFrameUrlPattern ?? '');
  if (!pattern) {
    return await evaluateInContext<boolean>(cdp, {}, expression).catch(() => false);
  }
  if (anchor === 'upload' || anchor.endsWith('-upload')) {
    const inMain = await evaluateInContext<boolean>(cdp, {}, expression).catch(() => false);
    if (inMain) return true;
  }
  const ctx = await resolveFrameContext(cdp, pattern).catch(() => null);
  if (!ctx) return false;
  return await evaluateInContext<boolean>(cdp, ctx, expression).catch(() => false);
}

// ---------- §9.5 本地视频上传（B站 + 视频号共用，原路径直传，绝不复制/清理用户视频） ----------

export const LOCAL_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.mkv', '.flv', '.m4v', '.mpeg', '.mpg', '.ts', '.webm', '.avi'];

export interface LocalVideoLookupDeps {
  readEntry?: (id: string, options?: ReadLocalMediaIndexOptions) => Promise<MediaIndexEntry | null>;
  stat?: (filePath: string) => Promise<{ isFile(): boolean; size: number }>;
  hash?: (filePath: string) => Promise<string>;
  indexOptions?: ReadLocalMediaIndexOptions;
}

export interface ResolvedLocalVideo {
  localPath: string;
  sha256: string;
  entry: MediaIndexEntry;
}

export async function resolveLocalVideoForUpload(
  assetId: string,
  deps: LocalVideoLookupDeps = {}
): Promise<ResolvedLocalVideo> {
  const id = String(assetId ?? '').trim();
  if (!id) {
    throw errorWithCode('local_video_missing', '任务未下发成片视频资产引用');
  }
  const readEntry = deps.readEntry ?? readLocalMediaIndexEntry;
  const entry = await readEntry(id, deps.indexOptions);
  if (!entry || typeof entry.localPath !== 'string' || !entry.localPath.trim()) {
    throw errorWithCode('local_video_missing', '成片视频不在本机媒体索引中，请在当前电脑的作品页重新导入本机视频');
  }
  const localPath = entry.localPath;
  const statFn = deps.stat ?? (async (filePath: string) => stat(filePath));
  let info: { isFile(): boolean; size: number };
  try {
    info = await statFn(localPath);
  } catch {
    throw errorWithCode('local_video_file_not_found', `成片视频原文件不存在或已被移动：${localPath}，请重新定位视频`);
  }
  if (!info.isFile() || info.size <= 0) {
    throw errorWithCode('local_video_file_not_found', `成片视频原文件为空或不是普通文件：${localPath}，请重新定位视频`);
  }
  const ext = extname(localPath).toLowerCase();
  if (!LOCAL_VIDEO_EXTENSIONS.includes(ext)) {
    throw errorWithCode('local_video_format_unsupported', `成片视频格式 ${ext || '(无扩展名)'} 不受支持`);
  }
  const hashFn = deps.hash ?? hashFileSha256;
  const digest = await hashFn(localPath);
  const expected = typeof entry.sha256 === 'string' ? entry.sha256.trim().toLowerCase() : '';
  if (expected && digest.toLowerCase() !== expected) {
    throw errorWithCode('local_video_hash_mismatch', '成片视频文件 sha256 与媒体索引不一致（文件可能被修改），请重新导入确认');
  }
  return { localPath, sha256: digest, entry };
}

export function resolvePrimaryVideoMediaAssetId(input: {
  videoMediaAssetId?: string;
  manifest?: Record<string, unknown>;
}): string {
  const direct = typeof input.videoMediaAssetId === 'string' ? input.videoMediaAssetId.trim() : '';
  if (direct) return direct;
  const manifest = input.manifest;
  if (!manifest || typeof manifest !== 'object') return '';
  const fields = manifest.fields && typeof manifest.fields === 'object' && !Array.isArray(manifest.fields)
    ? manifest.fields as Record<string, unknown>
    : {};
  const pf = fields.platform_fields && typeof fields.platform_fields === 'object' && !Array.isArray(fields.platform_fields)
    ? fields.platform_fields as Record<string, unknown>
    : {};
  const topPf = manifest.platform_fields && typeof manifest.platform_fields === 'object' && !Array.isArray(manifest.platform_fields)
    ? manifest.platform_fields as Record<string, unknown>
    : {};
  for (const value of [
    pf.primary_video_media_asset_id,
    topPf.primary_video_media_asset_id,
    fields.primary_video_media_asset_id,
    manifest.primary_video_media_asset_id
  ]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function isVideoUploadDoneText(platform: string, text: string): boolean {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  if (platform === 'bilibili') {
    if (/上传中|转码中|排队中|处理中|上传失败|失败/.test(normalized)) return false;
    return /上传完成|上传成功|完成|100%/.test(normalized);
  }
  return true;
}

async function readVideoUploadDoneState(
  cdp: FrameContextCDPClient,
  spec: PlatformPageSpec
): Promise<{ present: boolean; visible: boolean; text: string }> {
  const expression = `(() => {
    const selector = ${json(spec.videoUploadDoneSelector)};
    if (!selector) return { present: true, visible: true, text: '' };
    const nodes = Array.from(document.querySelectorAll(selector));
    const visibleEl = nodes.find((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }) ?? null;
    const el = visibleEl ?? nodes[0] ?? null;
    if (!el) return { present: false, visible: false, text: '' };
    return {
      present: true,
      visible: Boolean(visibleEl),
      text: String(el.innerText ?? el.textContent ?? '')
    };
  })()`;
  if (spec.editorFrameUrlPattern) {
    const ctx = await resolveFrameContext(cdp, spec.editorFrameUrlPattern);
    if (!ctx) return { present: false, visible: false, text: '' };
    return await evaluateInContext<{ present: boolean; visible: boolean; text: string }>(cdp, ctx, expression);
  }
  return await evaluateInContext<{ present: boolean; visible: boolean; text: string }>(cdp, {}, expression);
}

export async function checkVideoUploadDone(
  cdp: FrameContextCDPClient,
  spec: PlatformPageSpec
): Promise<boolean> {
  if (!spec.videoUploadDoneSelector) return true;
  const state = await readVideoUploadDoneState(cdp, spec);
  if (spec.platform === 'bilibili') {
    return state.present && isVideoUploadDoneText('bilibili', state.text);
  }
  if (spec.platform === 'wechat_channels') {
    if (!state.visible) return false;
    // 视频号：注入 input 后编辑器立即存在，必须等视频处理完成、自动封面生成出来（不再显示“生成中”）。
    const framePattern = spec.editorFrameUrlPattern ?? '';
    if (!framePattern) return false;
    const ctx = await resolveFrameContext(cdp, framePattern).catch(() => null);
    if (!ctx) return false;
    return await evaluateInContext<boolean>(cdp, ctx, `(() => {
      const text = String(document.body?.innerText ?? '');
      if (/生成中|上传中|处理中|转码中/.test(text)) return false;
      const cover = document.querySelector('.vertical-cover-wrap img.cover-img-vertical, .cover-preview-wrap img.cover-img-vertical');
      if (!cover || !(cover.naturalWidth > 0) || !(cover.naturalHeight > 0)) return false;
      const rect = cover.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    })()`).catch(() => false);
  }
  return state.visible;
}

export interface LocalVideoUploadDeps {
  resolveVideo?: (assetId: string) => Promise<ResolvedLocalVideo | { localPath: string; sha256: string }>;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  pollMs?: number;
  detectChallenge?: () => Promise<boolean>;
}

function markVideoInputExpression(selectors: string[]): string {
  return `(() => {
    const selectors = ${json(selectors)};
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    let target = null;
    for (const selector of selectors) {
      target = inputs.find((el) => {
        try { return el.matches(selector); } catch { return false; }
      }) ?? null;
      if (target) break;
    }
    if (!target) target = inputs[0] ?? null;
    if (!target) return false;
    target.setAttribute('data-ops-video-input', '1');
    return true;
  })()`;
}

// §9.5：把本机视频原路径通过 CDP DOM.setFileInputFiles 交给平台 input[type=file]，
// 并轮询 videoUploadDoneSelector 确认上传/转码完成；超时或风控如实报错。
export async function uploadLocalVideoToPage(
  cdp: FrameContextCDPClient,
  spec: PlatformPageSpec,
  assetId: string,
  deps: LocalVideoUploadDeps = {}
): Promise<{ localPath: string; sha256: string }> {
  const resolveVideo = deps.resolveVideo ?? ((id: string) => resolveLocalVideoForUpload(id));
  // 校验必须先于任何 CDP DOM 调用：索引未命中/哈希不符时拒绝设置文件。
  const video = await resolveVideo(assetId);
  if (!video || typeof video.localPath !== 'string' || !video.localPath) {
    throw errorWithCode('local_video_missing', '成片视频路径无效');
  }
  const wait = deps.sleep ?? sleep;
  const markExpression = markVideoInputExpression(spec.videoFileInputSelectors);
  const marked = await evaluateInContext<boolean>(cdp, {}, markExpression).catch(() => false);
  if (marked) {
    // 主 frame 原生页面：沿用 DOM.querySelector + nodeId 路径。
    await cdp.request('DOM.enable', {}, 15_000);
    const document = await cdp.request('DOM.getDocument', { depth: -1 }, 15_000) as { root?: { nodeId?: number } };
    const rootNodeId = document.root?.nodeId;
    if (!rootNodeId) throw errorWithCode('anchor_missing', '无法读取视频上传控件 DOM');
    const found = await cdp.request('DOM.querySelector', {
      nodeId: rootNodeId,
      selector: 'input[data-ops-video-input="1"]'
    }, 15_000) as { nodeId?: number };
    if (!found.nodeId) throw errorWithCode('anchor_missing', '页面没有视频上传控件 input[type=file]');
    await cdp.request('DOM.setFileInputFiles', { files: [video.localPath], nodeId: found.nodeId }, 30_000);
  } else if (spec.editorFrameUrlPattern) {
    // iframe 编辑器：视频号同源 iframe 在 CDP DOM 树中仍是初始空文档，
    // 改用该 frame 主世界 JS 对象引用（objectId）设置文件，避免 nodeId 查不到控件。
    const ctx = await resolveFrameContext(cdp, spec.editorFrameUrlPattern).catch(() => null);
    if (!ctx) throw errorWithCode('anchor_missing', '页面没有视频上传控件 input[type=file]');
    const markedInFrame = await evaluateInContext<boolean>(cdp, ctx, markExpression).catch(() => false);
    if (!markedInFrame) throw errorWithCode('anchor_missing', '页面没有视频上传控件 input[type=file]');
    const objectId = await evaluateObjectInContext(cdp, ctx, `document.querySelector('input[data-ops-video-input="1"]')`).catch(() => null);
    if (!objectId) throw errorWithCode('anchor_missing', '无法读取视频上传控件 DOM');
    await cdp.request('DOM.setFileInputFiles', { files: [video.localPath], objectId }, 30_000, ctx.sessionId ?? undefined);
  } else {
    throw errorWithCode('anchor_missing', '页面没有视频上传控件 input[type=file]');
  }

  const timeoutMs = deps.timeoutMs ?? 300_000;
  const pollMs = deps.pollMs ?? 2_000;
  const started = Date.now();
  let done = false;
  while (Date.now() - started < timeoutMs) {
    if (deps.detectChallenge && await deps.detectChallenge().catch(() => false)) {
      throw errorWithCode('challenge_handoff_required', '视频上传期间出现验证码/风控弹窗，已暂停交人工');
    }
    done = await checkVideoUploadDone(cdp, spec).catch(() => false);
    if (done) break;
    if (Date.now() - started >= timeoutMs) break;
    await wait(pollMs);
  }
  if (!done) {
    throw errorWithCode('video_upload_timeout', '视频上传完成确认超时，请人工检查平台上传状态');
  }
  return { localPath: video.localPath, sha256: video.sha256 };
}

// ---------- TP-P06：填表计划、草稿保存策略、回读快照与提交拒绝 ----------

export interface PlatformFillPlan {
  skipTitle: boolean;
  title: string;
  body: string;
  tags: string[];
  tidLabel: string;
  topicsToAddHint: string[];
  inlineTags: boolean;
}

function manifestFieldRecord(manifest: Record<string, unknown>): Record<string, unknown> {
  const fields = manifest.fields;
  return fields && typeof fields === 'object' && !Array.isArray(fields)
    ? fields as Record<string, unknown>
    : {};
}

function manifestPlatformFields(manifest: Record<string, unknown>): Record<string, unknown> {
  const fields = manifestFieldRecord(manifest);
  const pf = fields.platform_fields;
  if (pf && typeof pf === 'object' && !Array.isArray(pf)) return pf as Record<string, unknown>;
  const top = manifest.platform_fields;
  if (top && typeof top === 'object' && !Array.isArray(top)) return top as Record<string, unknown>;
  return {};
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

// §9.7 五字段映射：标题/短标题、正文、标签、分区与话题提示（不自动插话题）。
export function buildPlatformFillPlan(platform: string, manifest: Record<string, unknown>): PlatformFillPlan {
  const fields = manifestFieldRecord(manifest);
  const pf = manifestPlatformFields(manifest);
  const rawTitle = typeof fields.title === 'string' ? fields.title : '';
  const body = typeof fields.body_text === 'string' ? fields.body_text : '';
  const tags = stringList(fields.tags);
  const topicsToAddHint = stringList(pf.topics_to_add);
  if (platform === 'wechat_channels') {
    const shortTitle = typeof pf.short_title === 'string' && pf.short_title.trim()
      ? pf.short_title
      : rawTitle;
    return {
      skipTitle: !shortTitle.trim(),
      title: shortTitle,
      body,
      // 视频号话题已在服务端拼进 body_text 末尾，绝不从 manifest.fields.tags 再插 #话题。
      tags: [],
      tidLabel: '',
      topicsToAddHint: [],
      inlineTags: false
    };
  }
  if (platform === 'toutiao') {
    const microPost = pf.micro_post === true;
    return {
      skipTitle: microPost,
      title: microPost ? '' : rawTitle,
      body,
      // 头条首期不自动插入联想话题，topics_to_add 只作为人工提示。
      tags: [],
      tidLabel: '',
      topicsToAddHint,
      inlineTags: false
    };
  }
  if (platform === 'bilibili') {
    const tidLabel = typeof pf.tid_label === 'string' ? pf.tid_label.trim() : '';
    return {
      skipTitle: false,
      title: rawTitle,
      body,
      tags: tags.map((tag) => tag.replace(/^#/, '').trim()).filter(Boolean),
      tidLabel,
      topicsToAddHint: [],
      inlineTags: false
    };
  }
  return {
    skipTitle: false,
    title: rawTitle,
    body,
    tags,
    tidLabel: '',
    topicsToAddHint,
    inlineTags: platform === 'xhs'
  };
}

export interface ReadbackImageCandidate {
  width: number;
  height: number;
  src: string;
  className: string;
}

export interface PlatformReadbackSnapshot {
  title: string;
  body: string;
  chips: string[];
  hashes: string[];
  images: ReadbackImageCandidate[];
}

export function normalizeReadbackTagChip(raw: string): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#+/, '')
    .replace(/(?:×|✕|删除|close)$/i, '')
    .trim();
}

function isExcludedCoverImage(image: ReadbackImageCandidate): boolean {
  const haystack = `${image.src ?? ''} ${image.className ?? ''}`.toLowerCase();
  return /avatar|face|logo|icon/.test(haystack);
}

// 视频号/B站封面回读：在已加载预览 <img> 中挑与期望比例差最小的一张；绝不伪造 present/ratio。
export function pickClosestCoverCandidate(
  images: readonly ReadbackImageCandidate[],
  expectedRatio: number | null
): { present: boolean; ratio: number } {
  const candidates = (Array.isArray(images) ? images : [])
    .filter((image) => image && Number(image.width) > 0 && Number(image.height) > 0)
    .filter((image) => !isExcludedCoverImage(image))
    .map((image) => ({
      width: Number(image.width),
      height: Number(image.height),
      ratio: Number(image.width) / Number(image.height)
    }));
  if (candidates.length === 0) return { present: false, ratio: 0 };
  if (expectedRatio !== null && Number.isFinite(expectedRatio) && expectedRatio > 0) {
    let best = candidates[0];
    let bestDiff = Math.abs(best.ratio - expectedRatio);
    for (const candidate of candidates.slice(1)) {
      const diff = Math.abs(candidate.ratio - expectedRatio);
      if (diff < bestDiff) {
        best = candidate;
        bestDiff = diff;
      }
    }
    return { present: true, ratio: best.ratio };
  }
  return { present: true, ratio: candidates[0].ratio };
}

export function buildPlatformReadbackActual(params: {
  platform: string;
  snapshot: PlatformReadbackSnapshot;
  expectedCover: { present: boolean; ratio: number | null };
}): PublishReadbackActual {
  const { platform, snapshot, expectedCover } = params;
  const snapshotSafe = snapshot ?? { title: '', body: '', chips: [], hashes: [], images: [] };
  const rawBody = typeof snapshotSafe.body === 'string' ? snapshotSafe.body : '';
  const chips = Array.isArray(snapshotSafe.chips) ? snapshotSafe.chips : [];
  const hashes = Array.isArray(snapshotSafe.hashes) ? snapshotSafe.hashes : [];
  let tags: string[] = [];
  if (platform === 'bilibili') {
    tags = chips.map(normalizeReadbackTagChip).filter(Boolean);
  } else if (platform === 'toutiao' || platform === 'wechat_channels') {
    tags = [];
  } else {
    const chipTags = chips.map(normalizeReadbackTagChip).filter(Boolean);
    tags = platform === 'xhs' ? hashes.filter(Boolean) : (chipTags.length > 0 ? chipTags : hashes.filter(Boolean));
  }
  let body = rawBody;
  // 视频号正文末尾自带 #话题，绝不调用 stripTrailingFallbackTags；头条 tags 恒为 [] 也不会剥离。
  if (platform === 'bilibili' && tags.length > 0 && chips.length === 0) {
    body = stripTrailingFallbackTags(rawBody, tags);
  }
  const cover = pickClosestCoverCandidate(snapshotSafe.images ?? [], expectedCover?.ratio ?? null);
  return {
    title: typeof snapshotSafe.title === 'string' ? snapshotSafe.title : '',
    body,
    tags,
    cover,
    schedule: ''
  };
}

function platformReadbackSnapshotExpression(platform: string, spec: PlatformPageSpec): string {
  const titleSelectors = platform === 'wechat_channels'
    ? (spec.shortTitleSelectors && spec.shortTitleSelectors.length > 0 ? spec.shortTitleSelectors : spec.titleSelectors)
    : spec.titleSelectors;
  // TP-Q04 真机校准：B站选中封面保存在 .cover-content .cover-slot .cover-img 的
  // background-image（archive.biliimg.com），不是 <img>；系统推荐缩略图在
  // .cover-recommend-list 内，绝不能误当已选封面。
  const coverImageSelector = platform === 'wechat_channels'
    ? '.vertical-cover-wrap img.cover-img-vertical'
    : (platform === 'toutiao'
      ? '.article-cover img'
      : (platform === 'bilibili' ? '.cover-content .cover-slot .cover-img, .cover-content .cover-slot img' : 'img'));
  return `(async () => {
    const titleSelectors = ${json(titleSelectors)};
    const editorSelectors = ${json(spec.editorSelectors)};
    const chipSelector = ${json(spec.tagChipsSelector || '')};
    const titleEl = titleSelectors.map((s) => document.querySelector(s)).find(Boolean);
    let title = '';
    if (titleEl) {
      if (titleEl instanceof HTMLInputElement || titleEl instanceof HTMLTextAreaElement) {
        title = String(titleEl.value ?? '');
      } else {
        title = String(titleEl.innerText ?? titleEl.textContent ?? '');
      }
    }
    const editor = editorSelectors.map((s) => document.querySelector(s)).find(Boolean);
    const body = editor ? String(editor.innerText ?? editor.textContent ?? '') : '';
    const chips = chipSelector
      ? Array.from(document.querySelectorAll(chipSelector))
        .map((el) => String(el.textContent ?? '').trim())
        .filter(Boolean)
      : [];
    const hashes = Array.from(body.matchAll(/#([^#\\s]{1,30})/g)).map((m) => m[1]).filter(Boolean);
    const coverImageSelector = ${json(coverImageSelector)};
    const isChannels = ${json(platform === 'wechat_channels')};
    const images = Array.from(document.querySelectorAll(coverImageSelector)).map((img) => {
      const nw = Number(img.naturalWidth || 0);
      const nh = Number(img.naturalHeight || 0);
      let width = nw;
      let height = nh;
      // 视频号默认封面是 9:16 视频截帧经 CSS 裁切成 3:4，显示比例看渲染框而非原图 natural 尺寸。
      if (isChannels) {
        const rect = img.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          width = rect.width;
          height = rect.height;
        }
      }
      return {
        width,
        height,
        src: String(img.currentSrc || img.src || ''),
        className: String(img.className || '')
      };
    }).filter((img) => img.width > 0 && img.height > 0);
    const loadImageSize = (src) => new Promise((resolve) => {
      const probe = new Image();
      probe.onload = () => resolve({ width: Number(probe.naturalWidth || 0), height: Number(probe.naturalHeight || 0) });
      probe.onerror = () => resolve({ width: 0, height: 0 });
      probe.src = src;
      if (probe.complete && probe.naturalWidth > 0) resolve({ width: Number(probe.naturalWidth || 0), height: Number(probe.naturalHeight || 0) });
    });
    if (${json(platform === 'bilibili')}) {
      for (const el of Array.from(document.querySelectorAll('.cover-content .cover-slot .cover-img'))) {
        const bg = String(getComputedStyle(el).backgroundImage || '');
        const m = bg.match(/url\\(["']?(.*?)["']?\\)/);
        const src = m && m[1] ? m[1] : '';
        if (!src) continue;
        const size = await loadImageSize(src);
        if (size.width > 0 && size.height > 0) {
          images.push({ width: size.width, height: size.height, src, className: String(el.className || '') });
        }
      }
    }
    return { title, body, chips, hashes, images };
  })()`;
}

export function normalizeDraftLabel(text: string): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

export function isDraftSaveLabelAllowed(
  label: string,
  draftSaveTexts: readonly string[],
  forbiddenPattern: string
): boolean {
  const normalized = normalizeDraftLabel(label);
  if (!normalized) return false;
  if (!Array.isArray(draftSaveTexts) || !draftSaveTexts.includes(normalized)) return false;
  // 红线兜底：任何含发表/发布/投稿字样的按钮一律不得当作草稿保存按钮点击。
  if (/发表|发布|投稿/.test(normalized)) return false;
  if (forbiddenPattern) {
    try {
      if (new RegExp(forbiddenPattern).test(normalized)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function pickDraftSaveLabel(
  labels: readonly string[],
  draftSaveTexts: readonly string[],
  forbiddenPattern: string
): string | null {
  for (const label of labels) {
    if (isDraftSaveLabelAllowed(label, draftSaveTexts, forbiddenPattern)) {
      return normalizeDraftLabel(label);
    }
  }
  return null;
}

export interface DraftSaveCandidate {
  label: string;
  x: number;
  y: number;
}

export function pickDraftSaveCandidate(
  candidates: readonly DraftSaveCandidate[],
  draftSaveTexts: readonly string[],
  forbiddenPattern: string
): DraftSaveCandidate | null {
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate) continue;
    if (!Number.isFinite(Number(candidate.x)) || !Number.isFinite(Number(candidate.y))) continue;
    if (!isDraftSaveLabelAllowed(candidate.label, draftSaveTexts, forbiddenPattern)) continue;
    return {
      label: normalizeDraftLabel(candidate.label),
      x: Number(candidate.x),
      y: Number(candidate.y)
    };
  }
  return null;
}

export function isDraftSuccessText(text: string, successPattern: string): boolean {
  const body = String(text ?? '');
  if (!body || !successPattern) return false;
  try {
    return new RegExp(successPattern).test(body);
  } catch {
    return false;
  }
}

export function isDraftAutosavePendingText(text: string): boolean {
  return /草稿保存中|保存中|正在保存/.test(String(text ?? ''));
}

// autosave 成功判定：页面文本命中成功词，且当前不处于「草稿保存中/保存中」。
export function isDraftAutosaveConfirmedText(text: string, successPattern: string): boolean {
  const body = String(text ?? '');
  if (!body) return false;
  if (isDraftAutosavePendingText(body)) return false;
  return isDraftSuccessText(body, successPattern);
}

function draftButtonCandidatesExpression(): string {
  return `(() => {
    const textOf = (el) => String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
    const out = [];
    const nodes = Array.from(document.querySelectorAll('button, [role="button"], a, [class*="btn"], [class*="save"], [class*="draft"]'));
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.closest('[aria-disabled="true"], [disabled]')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const label = textOf(el);
      if (!label || label.length > 40) continue;
      out.push({ label, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      if (out.length >= 200) break;
    }
    return out;
  })()`;
}

export interface DraftSaveRuntime {
  platform: string;
  spec: PlatformPageSpec;
  evaluate: <T>(expression: string, timeoutMs?: number) => Promise<T>;
  request: (method: string, params?: unknown, timeoutMs?: number, sessionId?: string | null) => Promise<unknown>;
  clickAt?: (x: number, y: number) => Promise<void>;
  onEvent?: (listener: (method: string, params: unknown, sessionId?: string) => void) => () => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  pollMs?: number;
  shadowSaveHost?: string;
  shadowSaveButtonClass?: string;
  /** 2026-12-25 TP-Q02：会话级提前捕获到的自动保存业务成功（响应体 code/err_no === 0）。 */
  networkConfirmed?: () => boolean;
}

// §9.2 草稿保存三策略：button（B站，含 shadow DOM 穿透）、autosave（头条）、channels_auto（视频号，无按钮走人工交接）。
export async function performSaveDraft(runtime: DraftSaveRuntime): Promise<void> {
  const spec = runtime.spec;
  const sleepFn = runtime.sleep ?? sleep;
  const now = runtime.now ?? Date.now;
  const timeoutMs = runtime.timeoutMs ?? 15_000;
  const pollMs = runtime.pollMs ?? 500;
  const strategy = spec.draftStrategy;

  const dispatchClick = async (x: number, y: number): Promise<void> => {
    if (runtime.clickAt) {
      await runtime.clickAt(x, y);
      return;
    }
    await runtime.request('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await runtime.request('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleepFn(80);
    await runtime.request('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };

  const findVisibleCandidate = async (): Promise<DraftSaveCandidate | null> => {
    const candidates = await runtime.evaluate<DraftSaveCandidate[]>(draftButtonCandidatesExpression());
    return pickDraftSaveCandidate(
      Array.isArray(candidates) ? candidates : [],
      spec.draftSaveTexts,
      spec.draftForbiddenButtonPattern
    );
  };

  const clickShadowDraftButton = async (): Promise<string | null> => {
    if (!runtime.shadowSaveHost) return null;
    const hostOK = await runtime.evaluate<boolean>(`(() => {
      const host = document.querySelector(${json(runtime.shadowSaveHost)});
      if (!(host instanceof HTMLElement)) return false;
      const rect = host.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    })()`).catch(() => false);
    if (!hostOK) return null;
    await runtime.request('DOM.enable').catch(() => undefined);
    const flat = await runtime.request('DOM.getFlattenedDocument', { depth: -1, pierce: true })
      .catch(() => ({ nodes: [] })) as {
        nodes?: Array<{ nodeId: number; parentId?: number; nodeName: string; nodeValue?: string; attributes?: string[] }>;
      };
    const nodes = flat?.nodes ?? [];
    for (const node of nodes) {
      if (node.nodeName !== '#text' || !node.parentId) continue;
      const label = normalizeDraftLabel(String(node.nodeValue ?? ''));
      if (!isDraftSaveLabelAllowed(label, spec.draftSaveTexts, spec.draftForbiddenButtonPattern)) continue;
      const button = nodes.find((item) => item.nodeId === node.parentId);
      if (!button || button.nodeName !== 'BUTTON') continue;
      const box = await runtime.request('DOM.getBoxModel', { nodeId: button.nodeId })
        .catch(() => null) as { model?: { content?: number[] } } | null;
      const content = box?.model?.content ?? [];
      if (content.length !== 8) continue;
      const x = (content[0] + content[4]) / 2;
      const y = (content[1] + content[5]) / 2;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) continue;
      await dispatchClick(x, y);
      return label;
    }
    return null;
  };

  const waitButtonSuccess = async (): Promise<void> => {
    const started = now();
    while (true) {
      // TP-Q04 真机：B站点“存草稿”成功后不弹 toast，而是直接跳到草稿箱
      // https://member.bilibili.com/platform/upload-manager/article?group=draft，
      // 草稿箱页面正文只有草稿条目、没有“保存成功”字样，必须把跳转当作成功回执。
      if (runtime.platform === 'bilibili') {
        const href = await runtime.evaluate<string>('String(location.href)').catch(() => '');
        if (/^https:\/\/member\.bilibili\.com\/platform\/upload-manager\/article\?.*\bgroup=draft\b/.test(String(href ?? ''))) return;
      }
      const text = await runtime.evaluate<string>(`String(document.body?.innerText ?? '')`).catch(() => '');
      if (isDraftSuccessText(text, spec.draftSuccessPattern)) return;
      if (now() - started >= timeoutMs) break;
      await sleepFn(pollMs);
    }
    throw errorWithCode('draft_save_unconfirmed', '点击草稿保存后未出现保存成功回执，按未保存处理');
  };

  const runButtonStrategy = async (isChannelsAuto: boolean): Promise<void> => {
    // 草稿按钮常位于首屏下方：B站“存草稿”是 span.submit-draft（y≈1626 > 视口高 1000），
    // 视频号编辑器按钮同样在 iframe 内常位于首屏下方；先滚进视口，CDP 坐标点击才落得到按钮上。
    await runtime.evaluate(`(() => {
      const wanted = ${json(spec.draftSaveTexts)};
      const forbidden = ${json(spec.draftForbiddenButtonPattern || '')};
      let forbiddenRe = null;
      try { forbiddenRe = forbidden ? new RegExp(forbidden) : null; } catch { forbiddenRe = null; }
      const nodes = Array.from(document.querySelectorAll('button, [role="button"], a, [class*="btn"], [class*="save"], [class*="draft"]'));
      const el = nodes.find((node) => {
        if (!(node instanceof HTMLElement)) return false;
        if (node.closest('[aria-disabled="true"], [disabled]')) return false;
        const rect = node.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const label = String(node.innerText ?? node.textContent ?? '').replace(/\\s+/g, ' ').trim();
        if (!wanted.includes(label)) return false;
        if (/发表|发布|投稿/.test(label)) return false;
        if (forbiddenRe && forbiddenRe.test(label)) return false;
        return true;
      });
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      return true;
    })()`).catch(() => undefined);
    await sleepFn(400);
    const candidate = await findVisibleCandidate();
    if (candidate) {
      await dispatchClick(candidate.x, candidate.y);
      await waitButtonSuccess();
      return;
    }
    const shadowLabel = await clickShadowDraftButton();
    if (shadowLabel) {
      await waitButtonSuccess();
      return;
    }
    if (isChannelsAuto) {
      // Q-TP-02：视频号页面没有草稿按钮时保留已填表单，交人工核对后直接发表。
      throw new PublishExecutorError(
        DRAFT_MANUAL_HANDOFF_CODE,
        '页面未提供草稿保存按钮，已保留填好的表单，请核对后直接人工发表'
      );
    }
    throw errorWithCode('draft_save_button_missing', '未找到可安全点击的草稿保存按钮（存草稿/保存草稿），内容未落草稿箱');
  };

  const runAutosaveStrategy = async (): Promise<void> => {
    let networkSaved = false;
    let unsubscribe: (() => void) | undefined;
    const hints = spec.draftAutosaveResponseHints ?? [];
    if (runtime.onEvent && hints.length > 0) {
      await runtime.request('Network.enable').catch(() => undefined);
      unsubscribe = runtime.onEvent((method, rawParams, sessionId) => {
        if (method !== 'Network.responseReceived') return;
        const payload = rawParams as { requestId?: string; response?: { url?: string; status?: number } };
        const url = String(payload.response?.url ?? '');
        const status = Number(payload.response?.status ?? 0);
        if (!(status >= 200 && status < 300)) return;
        if (!hints.some((hint) => Boolean(hint) && url.includes(hint))) return;
        const requestId = payload.requestId ?? '';
        if (!requestId) return;
        // 2026-12-25 TP-Q02 真机：头条保存接口即使业务失败也返回 HTTP 200（如
        // {"code":7050,"err_no":7050,"message":"保存失败"}），不能只看 2xx；
        // 必须读响应体确认 code/err_no === 0，否则会假报 draft_saved 且草稿箱为空。
        void (async () => {
          let raw = '';
          for (let attempt = 0; attempt < 12; attempt += 1) {
            const body = await runtime.request('Network.getResponseBody', { requestId }, 1500, sessionId ?? null)
              .catch(() => null) as { body?: unknown } | null;
            if (body && typeof body.body === 'string' && body.body) {
              raw = body.body;
              break;
            }
            await sleepFn(150);
          }
          if (!raw) return;
          try {
            const parsed = JSON.parse(raw) as { code?: unknown; err_no?: unknown };
            const code = parsed.code ?? parsed.err_no;
            if (code === 0) networkSaved = true;
          } catch {
            // 非 JSON 响应体不视作可确认的保存回执
          }
        })();
      });
    }
    try {
      const started = now();
      while (true) {
        if (networkSaved || runtime.networkConfirmed?.()) return;
        // 2026-12-25 TP-Q02 真机校准：不能把正文编辑器里的用户文案当保存回执
        // （验收正文本身含“草稿已保存”字样曾造成假成功）；先从页面可见文本剔除可编辑区。
        const text = await runtime.evaluate<string>(`(() => {
          const whole = String(document.body?.innerText ?? '');
          const editors = Array.from(document.querySelectorAll('.ProseMirror, [contenteditable="true"]'));
          let visible = whole;
          for (const el of editors) {
            const editableText = String(el.innerText ?? '');
            if (editableText && visible.includes(editableText)) visible = visible.split(editableText).join(' ');
          }
          return visible;
        })()`).catch(() => '');
        if (isDraftAutosaveConfirmedText(text, spec.draftSuccessPattern)) return;
        if (now() - started >= timeoutMs) break;
        await sleepFn(pollMs);
      }
    } finally {
      unsubscribe?.();
    }
    throw errorWithCode('draft_save_unconfirmed', '等待平台自动保存超时，草稿未确认保存完成');
  };

  if (strategy === 'button') {
    await runButtonStrategy(false);
    return;
  }
  if (strategy === 'channels_auto') {
    await runButtonStrategy(true);
    return;
  }
  if (strategy === 'autosave') {
    await runAutosaveStrategy();
    return;
  }
  throw errorWithCode('draft_save_not_supported', `平台 ${runtime.platform} 不支持桌面保存草稿`);
}

// §8.1 第 2 点：四平台页面端口本身 fail-closed，绝不代点任何发表/发布/投稿按钮。
export function assertDirectSubmitNotForbidden(platform: string): void {
  if (DESKTOP_NO_DIRECT_SUBMIT_PLATFORMS.has(platform)) {
    throw new PublishExecutorError(
      'direct_submit_not_supported',
      `平台 ${platform} 不允许由 OPS 直接点击发布；请保存草稿后由用户在平台后台人工发布`
    );
  }
}

/**
 * 打开一条已登录连接的创作页，返回可填写/回读/提交的 PublishPagePort。
 * 归属校验复用 readAccountProfile：profileDir 必须与登录写入口完全一致，
 * 并用平台侧的稳定 userId 复核 connection.external_account_key。
 */
export async function openDesktopPublishPage(input: OpenDesktopPublishPageInput): Promise<DesktopPublishPageSession> {
  const url = input.publishUrl || platformPublishUrl(input.platform);
  if (!url) throw errorWithCode('platform_not_supported', `平台 ${input.platform} 暂不支持桌面发布`);
  const stored = await readAccountProfile(input.userDataDir, input.scope);
  if (!stored.meta) throw errorWithCode('platform_login_required', '该账号没有可复用的平台登录会话');
  if (stored.meta.platform !== input.platform) {
    throw errorWithCode('platform_profile_mismatch', '登录会话与任务平台不一致');
  }
  if (input.externalAccountKey && stored.meta.externalAccountKey && stored.meta.externalAccountKey !== input.externalAccountKey) {
    throw errorWithCode('account_mismatch', '登录会话与任务账号不一致');
  }
  const candidate = selectLoginBrowser(await trustedLoginBrowsers(), stored.meta.browserFamily);
  const browser = await launchPlatformBrowser({
    executablePath: candidate.executablePath,
    profileDir: stored.profileDir,
    // 2026-12-25 TP-Q02：头条发布页会把 navigator.webdriver=true 的自动保存请求判为
    // 自动化流量并返回业务码 7050（HTTP 仍是 200），草稿永远不落盘；仅发布填写会话关闭该特性。
    disableAutomationControlled: input.platform === 'toutiao'
  });
  const cdp = createCDPClient(browser, 20_000);
  const pageSpec = getPlatformPageSpec(input.platform);
  // 2026-12-25 TP-Q02 真机：头条的自动保存由输入事件触发，响应往往在 saveDraft() 被调用前
  // 就已返回；只在 saveDraft 内临时监听会漏掉，导致明明保存成功却超时失败。这里从会话
  // 打开起就监听保存接口，并读响应体确认业务 code/err_no === 0（HTTP 200 + code 7050 是失败）。
  let autosaveBusinessConfirmed = false;
  const autosaveHints = pageSpec?.draftAutosaveResponseHints ?? [];
  let identityChecked = false;
  let assetDir = '';
  let uploaded = false;
  let uploadedVideo = false;
  let lastManifest: Record<string, unknown> = {};

  const verifyIdentity = async (): Promise<void> => {
    if (identityChecked) return;
    if (input.platform === 'xhs') {
      const identity = await readXhsIdentity(cdp);
      if (!identity) throw errorWithCode('platform_login_required', '小红书创作中心未返回登录身份');
      if (input.externalAccountKey && input.externalAccountKey !== `xhs_user_id:${identity.userId}`) {
        throw errorWithCode('account_mismatch', '当前登录的小红书账号与任务账号不一致');
      }
    } else if (input.platform === 'bilibili') {
      const raw = await evaluate<string>(cdp, BILIBILI_IDENTITY_SCRIPT);
      const parsed = parseBilibiliIdentity(parseIdentityEnvelope(raw));
      if (!parsed) throw errorWithCode('platform_login_required', 'B站创作中心未返回登录身份');
      if (input.externalAccountKey && input.externalAccountKey !== parsed.externalAccountKey) {
        throw errorWithCode('account_mismatch', '当前登录的B站账号与任务账号不一致');
      }
    } else if (input.platform === 'wechat_channels') {
      const raw = await evaluate<string>(cdp, WECHAT_CHANNELS_IDENTITY_SCRIPT);
      const parsed = parseChannelsDomIdentity(typeof raw === 'string' ? raw : '');
      if (!parsed) throw errorWithCode('platform_login_required', '视频号后台未返回登录身份');
      if (input.externalAccountKey && input.externalAccountKey !== parsed.externalAccountKey) {
        throw errorWithCode('account_mismatch', '当前登录的视频号账号与任务账号不一致');
      }
    } else if (input.platform === 'toutiao') {
      const raw = await evaluate<string>(cdp, TOUTIAO_IDENTITY_SCRIPT);
      const parsed = parseToutiaoIdentity(parseIdentityEnvelope(raw));
      if (!parsed) throw errorWithCode('platform_login_required', '头条后台未返回登录身份');
      if (input.externalAccountKey && !sameToutiaoAccountKey(input.externalAccountKey, parsed.externalAccountKey)) {
        throw errorWithCode('account_mismatch', '当前登录的头条账号与任务账号不一致');
      }
    }
    identityChecked = true;
  };

  const spec = selectors(input.platform);
  const evaluateInSpec = async <T>(expression: string, timeoutMs = 20_000): Promise<T> => {
    const pattern = pageSpec?.editorFrameUrlPattern ?? '';
    if (!pattern) return evaluate<T>(cdp, expression, timeoutMs);
    const ctx = await resolveFrameContext(cdp, pattern);
    if (!ctx) throw new Error('未找到平台编辑器 frame');
    return evaluateInContext<T>(cdp, ctx, expression, timeoutMs);
  };
  const titleExists = async (): Promise<boolean> => {
    const expression = `(() => {
      const selectors = ${json(spec.title)};
      return selectors.some((selector) => {
        const el = document.querySelector(selector);
        return Boolean(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
      });
    })()`;
    if (pageSpec?.editorFrameUrlPattern) {
      return await evaluateInSpec<boolean>(expression).catch(() => false);
    }
    return await evaluate<boolean>(cdp, expression);
  };
  const editorExists = async (): Promise<boolean> => {
    const expression = `(() => {
      const selectors = ${json(spec.editor)};
      return selectors.some((selector) => {
        const el = document.querySelector(selector);
        return Boolean(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
      });
    })()`;
    if (pageSpec?.editorFrameUrlPattern) {
      return await evaluateInSpec<boolean>(expression).catch(() => false);
    }
    return await evaluate<boolean>(cdp, expression);
  };

  const detectChallenge = async (): Promise<boolean> => {
    const selectors = pageSpec?.challengeSelectors ?? [];
    if (selectors.length === 0) return false;
    const expression = `(() => {
      const selectors = ${json(selectors)};
      return selectors.some((selector) => {
        const el = document.querySelector(selector);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    })()`;
    if (await evaluate<boolean>(cdp, expression).catch(() => false)) return true;
    if (pageSpec?.editorFrameUrlPattern) {
      const ctx = await resolveFrameContext(cdp, pageSpec.editorFrameUrlPattern).catch(() => null);
      if (ctx) return await evaluateInContext<boolean>(cdp, ctx, expression).catch(() => false);
    }
    return false;
  };

  const selectorExistsExpression = (selectors: string[]): string => `(() => {
    const selectors = ${json(selectors)};
    return selectors.some((selector) => Boolean(document.querySelector(selector)));
  })()`;

  const channelsCreateEntryClickExpression = (): string => `(() => {
    const wanted = ${json([...CHANNELS_CREATE_ENTRY_TEXTS])};
    const forbidden = ${json([...FINAL_SUBMIT_BUTTON_TEXTS])};
    // 视频号列表页主体在同源 iframe(name="content") 内，主文档只有壳；同源可直接访问 contentDocument。
    const roots = [document];
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      try {
        const doc = frame.contentDocument;
        if (doc) roots.push(doc);
      } catch {
        // 跨域 iframe 跳过，后续主文档兜底。
      }
    }
    for (const root of roots) {
      const nodes = Array.from(root.querySelectorAll('button, a, [role="button"]'));
      for (const el of nodes) {
        const view = el.ownerDocument && el.ownerDocument.defaultView;
        if (!view || !(el instanceof view.HTMLElement)) continue;
        const label = String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
        if (!wanted.includes(label)) continue;
        if (forbidden.includes(label)) continue;
        if (el.closest('[aria-disabled="true"], [disabled]')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        el.click();
        return true;
      }
    }
    return false;
  })()`;

  const dismissToutiaoGuideOverlay = async (): Promise<void> => {
    await cdp.request('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27
    }).catch(() => undefined);
    await cdp.request('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27
    }).catch(() => undefined);
    await evaluate<boolean>(cdp, `(() => {
      const safe = ${json(['我知道了', '知道了', '跳过', '关闭'])};
      const nodes = Array.from(document.querySelectorAll('button, [role="button"], a, span'));
      for (const el of nodes) {
        if (!(el instanceof HTMLElement)) continue;
        const label = String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
        if (!safe.includes(label)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const clickable = el.closest('button, [role="button"], a') || el;
        clickable.click();
        return true;
      }
      return false;
    })()`).catch(() => false);
  };

  const handleToutiaoDraftRestoreDialog = async (): Promise<boolean> => {
    return await evaluate<boolean>(cdp, `(() => {
      const safe = ${json(TOUTIAO_DRAFT_RESTORE_SAFE_TEXTS)};
      const danger = new RegExp(${json(TOUTIAO_DRAFT_RESTORE_DANGER_PATTERN)});
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"], .modal, [class*="dialog"], [class*="modal"], [class*="popup"]'))
        .filter((el) => {
          if (!(el instanceof HTMLElement)) return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
      for (const dialog of dialogs) {
        const body = String(dialog.innerText ?? dialog.textContent ?? '').replace(/\\s+/g, ' ').trim();
        if (!/草稿|恢复|未发布|继续编辑/.test(body)) continue;
        const nodes = Array.from(dialog.querySelectorAll('button, [role="button"], a, span, div'))
          .filter((el) => {
            if (!(el instanceof HTMLElement)) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
        const target = nodes.find((el) => {
          const label = String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
          if (!safe.includes(label)) return false;
          if (danger.test(label)) return false;
          return true;
        });
        if (target) {
          const clickable = target.closest('button, [role="button"], a') || target;
          clickable.click();
          return true;
        }
      }
      return false;
    })()`).catch(() => false);
  };

  // §9.6：平台专属进入创作页流程（导航 URL 不等于最终编辑器 URL）。
  const preparePage = async (): Promise<void> => {
    if (input.platform === 'wechat_channels') {
      // 视频号身份（finder-nickname/finder-uniq-id）只在 /platform 首页主文档出现；
      // 列表页与编辑器主文档只有壳，进入列表前先在首页完成账号核对。
      await cdp.request('Page.navigate', { url: 'https://channels.weixin.qq.com/platform' });
      await waitForPage(cdp);
      const homeStarted = Date.now();
      while (Date.now() - homeStarted < 15_000) {
        const homeHref = await evaluate<string>(cdp, 'String(location.href || "")').catch(() => '');
        if (/login\.html/i.test(homeHref) || homeHref.includes('/login')) {
          throw errorWithCode('platform_login_required', '视频号后台未登录或登录已过期');
        }
        const raw = await evaluate<string>(cdp, WECHAT_CHANNELS_IDENTITY_SCRIPT).catch(() => '');
        if (parseChannelsDomIdentity(typeof raw === 'string' ? raw : '')) {
          await verifyIdentity();
          break;
        }
        await sleep(500);
      }
      if (!identityChecked) {
        throw errorWithCode('platform_login_required', '视频号后台未返回登录身份');
      }
      const listUrl = input.publishUrl || getChannelsRulePack().urls.publish || url;
      await cdp.request('Page.navigate', { url: listUrl });
      await waitForPage(cdp);
      await sleep(3_000);
      const href = await evaluate<string>(cdp, 'String(location.href || "")').catch(() => '');
      if (/login\.html/i.test(href) || href.includes('/login')) {
        throw errorWithCode('platform_login_required', '视频号后台未登录或登录已过期');
      }
      let clicked = false;
      const clickStarted = Date.now();
      while (Date.now() - clickStarted < 10_000 && !clicked) {
        clicked = await evaluate<boolean>(cdp, channelsCreateEntryClickExpression()).catch(() => false);
        if (!clicked) await sleep(500);
      }
      if (!clicked) {
        throw errorWithCode('anchor_missing', '未找到视频号“发表视频”入口按钮（只精确匹配进入编辑器文案，不点最终发表）');
      }
      const framePattern = pageSpec?.editorFrameUrlPattern || 'micro/content/post/create';
      const started = Date.now();
      let ready = false;
      while (Date.now() - started < 15_000) {
        const currentHref = await evaluate<string>(cdp, 'String(location.href || "")').catch(() => '');
        if (currentHref.includes('/post/create')) {
          ready = true;
          break;
        }
        const ctx = await resolveFrameContext(cdp, framePattern).catch(() => null);
        if (ctx) {
          ready = true;
          break;
        }
        await sleep(500);
      }
      if (!ready) {
        throw errorWithCode('anchor_missing', '点击“发表视频”后未进入视频号创作编辑器');
      }
      await sleep(3_000);
      return;
    }
    if (input.platform === 'toutiao') {
      await cdp.request('Page.navigate', { url });
      await waitForPage(cdp);
      await sleep(1_000);
      const href = await evaluate<string>(cdp, 'String(location.href || "")').catch(() => '');
      if (href.includes('/auth/page/login')) {
        throw errorWithCode('platform_login_required', '头条后台未登录或登录已过期');
      }
      await dismissToutiaoGuideOverlay();
      await handleToutiaoDraftRestoreDialog();
      await waitForCondition(cdp, selectorExistsExpression(spec.title), 60_000, '头条图文发布页未出现标题输入框');
      await handleToutiaoDraftRestoreDialog();
      return;
    }
    if (input.platform === 'bilibili') {
      const uploadUrl = input.publishUrl || getBilibiliRulePack().urls.publish || url;
      await cdp.request('Page.navigate', { url: uploadUrl });
      await waitForPage(cdp);
      await sleep(1_000);
      if (await detectChallenge()) {
        throw errorWithCode('challenge_handoff_required', 'B站上传页出现验证码/风控弹窗，已暂停交人工');
      }
      const fileSelectors = pageSpec?.videoFileInputSelectors ?? ['input[type="file"]'];
      await waitForCondition(cdp, selectorExistsExpression(fileSelectors), 60_000, 'B站上传页未出现视频上传控件 input[type=file]');
      return;
    }
    // 小红书 / 公众号既有路径：逐字节保持原导航与等待行为。
    await cdp.request('Page.navigate', { url });
    await waitForPage(cdp);
    await sleep(2_000);
  };

  async function writeAssetFiles(): Promise<string[]> {
    const assets = input.assets ?? [];
    if (assets.length === 0) return [];
    if (!assetDir) {
      assetDir = await mkdtemp(join(tmpdir(), 'ops-publish-'));
    }
    const paths: string[] = [];
    for (const [index, asset] of assets.entries()) {
      const ext = asset.mime === 'image/png' ? '.png' : asset.mime === 'image/webp' ? '.webp' : '.jpg';
      const path = join(assetDir, `${String(index).padStart(2, '0')}-${asset.role}${ext}`);
      await writeFile(path, asset.data);
      paths.push(path);
    }
    return paths;
  }

  async function selectXhsImageTab(): Promise<void> {
    // 当前小红书创作页默认停在“上传视频”；图片上传控件只有切到“上传图文”后
    // 才存在。不能把封面图塞进视频 input，否则平台侧不会进入标题/正文编辑器。
    // OPT-E01：容器选择器与入口文案由 RulePack 提供。
    const rulePack = getXhsRulePack();
    const tabContainer = rulePack.selectors.image_tab_container;
    const imageTabTexts = rulePack.selectors.image_tab_texts;
    const clicked = await evaluate<boolean>(cdp, `(() => {
      const nodes = Array.from(document.querySelectorAll(${json(tabContainer)}));
      const target = nodes.find((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const text = String(el.innerText ?? '').replace(/\\s+/g, ' ').trim();
        if (!${json(imageTabTexts)}.includes(text)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      if (!target) return false;
      target.click();
      return true;
    })()`);
    if (!clicked) throw errorWithCode('anchor_missing', '未找到“上传图文”入口');
    await waitForCondition(cdp, `(() => {
      return Array.from(document.querySelectorAll('input[type="file"]')).some((el) => {
        const accept = String(el.accept ?? '').toLowerCase();
        if (!accept) return true;
        if (new RegExp(${json(XHS_VIDEO_ACCEPT_SOURCE)}, ${json(XHS_VIDEO_ACCEPT_FLAGS)}).test(accept)) return false;
        return new RegExp(${json(XHS_IMAGE_ACCEPT_SOURCE)}, ${json(XHS_IMAGE_ACCEPT_FLAGS)}).test(accept);
      });
    })()`, 15_000, '切换“上传图文”后未出现图片上传控件');
  }

  async function markImageInput(): Promise<boolean> {
    return await evaluate<boolean>(cdp, `(() => {
      const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
      const image = inputs.find((el) => {
        const accept = String(el.accept ?? '').toLowerCase();
        if (!accept) return true;
        if (new RegExp(${json(XHS_VIDEO_ACCEPT_SOURCE)}, ${json(XHS_VIDEO_ACCEPT_FLAGS)}).test(accept)) return false;
        return new RegExp(${json(XHS_IMAGE_ACCEPT_SOURCE)}, ${json(XHS_IMAGE_ACCEPT_FLAGS)}).test(accept);
      });
      if (!image) return false;
      image.setAttribute('data-ops-publish-asset', '1');
      return true;
    })()`);
  }

  async function uploadAssetsIfNeeded(): Promise<void> {
    if (input.platform !== 'xhs' && input.platform !== 'wechat_mp') return;
    if (uploaded || !(input.assets && input.assets.length > 0)) return;
    if (await titleExists()) {
      // 页面已经有编辑器，说明上一次填写已上传成功；重试不得重复上传。
      uploaded = true;
      return;
    }
    if (input.platform === 'xhs') await selectXhsImageTab();
    await waitForCondition(cdp, `(() => {
      const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
      return inputs.some((el) => {
        const accept = String(el.accept ?? '').toLowerCase();
        if (!accept) return true;
        if (new RegExp(${json(XHS_VIDEO_ACCEPT_SOURCE)}, ${json(XHS_VIDEO_ACCEPT_FLAGS)}).test(accept)) return false;
        return new RegExp(${json(XHS_IMAGE_ACCEPT_SOURCE)}, ${json(XHS_IMAGE_ACCEPT_FLAGS)}).test(accept);
      });
    })()`, 15_000, '页面没有图片上传控件');
    const paths = await writeAssetFiles();
    await cdp.request('DOM.enable');
    const document = await cdp.request('DOM.getDocument', { depth: -1 }) as { root?: { nodeId?: number } };
    const rootNodeId = document.root?.nodeId;
    if (!rootNodeId) throw errorWithCode('anchor_missing', '无法读取平台页面 DOM');
    if (!(await markImageInput())) throw errorWithCode('anchor_missing', '页面没有图片上传控件');
    const found = await cdp.request('DOM.querySelector', {
      nodeId: rootNodeId,
      selector: 'input[data-ops-publish-asset="1"]'
    }) as { nodeId?: number };
    if (!found.nodeId) throw errorWithCode('anchor_missing', '页面没有图片上传控件');
    await cdp.request('DOM.setFileInputFiles', { files: paths, nodeId: found.nodeId });
    uploaded = true;
    await waitForCondition(cdp, `(() => {
      const selectors = ${json(spec.title)};
      return selectors.some((selector) => Boolean(document.querySelector(selector)));
    })()`, 90_000, '图片上传后未出现标题编辑器');
    await waitForCondition(cdp, `(() => {
      const selectors = ${json(spec.editor)};
      return selectors.some((selector) => Boolean(document.querySelector(selector)));
    })()`, 90_000, '图片上传后未出现正文编辑器');
  }

  async function clickVisibleExactTextWithMouse(text: string, rootSelector?: string): Promise<boolean> {
    const rect = await evaluate<{ x: number; y: number } | null>(cdp, `(() => {
      const root = ${rootSelector ? `document.querySelector(${json(rootSelector)})` : 'document'};
      if (!root) return null;
      const target = Array.from(root.querySelectorAll('*')).find((el) => {
        if (el.children.length > 0) return false;
        if (String(el.textContent || '').replace(/\\s+/g, ' ').trim() !== ${json(text)}) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      if (!target) return null;
      target.scrollIntoView({ block: 'center', inline: 'center' });
      const r = target.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!rect) return false;
    await cdp.request('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
    await cdp.request('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await sleep(80);
    await cdp.request('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    return true;
  }

  // TP-Q04 真机校准：B站自定义封面入口为“添加封面”文字，必须可信鼠标点击后
  // 在“封面制作”弹窗里给隐藏的 image input 置文件，点“完成”并在双比例同步提示里
  // 点“确认同步”；保存后封面是 .cover-slot .cover-img 的 background-image，不是 <img>。
  async function uploadBilibiliCoverIfNeeded(): Promise<void> {
    if (input.platform !== 'bilibili') return;
    const cover = (input.assets ?? []).find((asset) => asset.role === 'cover' && asset.data && asset.data.length > 0);
    if (!cover) return;
    const alreadyUploaded = await evaluate<boolean>(cdp, `(() => {
      const el = document.querySelector('.cover-content .cover-slot .cover-img');
      if (!el) return false;
      const bg = String(getComputedStyle(el).backgroundImage || '');
      return /url\\(/.test(bg) && !/wait-upload/.test(bg);
    })()`).catch(() => false);
    if (alreadyUploaded) return;
    if (!assetDir) assetDir = await mkdtemp(join(tmpdir(), 'ops-publish-'));
    const ext = cover.mime === 'image/png' ? '.png' : '.jpg';
    const coverPath = join(assetDir, `bilibili-cover${ext}`);
    await writeFile(coverPath, cover.data);
    if (!(await clickVisibleExactTextWithMouse('添加封面'))) {
      throw errorWithCode('cover_upload_failed', '未找到 B站“添加封面”入口');
    }
    await waitForCondition(cdp, `(() => {
      const m = document.querySelector('.cover-editor');
      return Boolean(m && m.getBoundingClientRect().width > 0);
    })()`, 10_000, 'B站封面制作弹窗未出现');
    const imageInputReady = await waitForCondition(cdp, `(() => {
      return Array.from(document.querySelectorAll('input[type="file"]')).some((el) => /image\\/(png|jpeg)/i.test(String(el.accept || '')));
    })()`, 10_000, 'B站封面弹窗未出现图片上传控件').then(() => true).catch(() => false);
    if (!imageInputReady) throw errorWithCode('cover_upload_failed', 'B站封面弹窗未出现图片上传控件');
    // 通过 Runtime.evaluate 直接拿到元素 objectId 交给 DOM.setFileInputFiles；
    // 弹窗刚打开时 Vue 还会重渲染，先打标记再 DOM.querySelector 会拿到已销毁节点。
    const coverInput = await cdp.request('Runtime.evaluate', {
      expression: `(() => {
        const el = Array.from(document.querySelectorAll('input[type="file"]')).find((i) => /image\\/(png|jpeg)/i.test(String(i.accept || '')));
        return el || null;
      })()`,
      awaitPromise: false,
      returnByValue: false
    }, 10_000) as { result?: { objectId?: string } };
    const coverInputObjectId = coverInput.result?.objectId;
    if (!coverInputObjectId) throw errorWithCode('cover_upload_failed', '未找到 B站封面图片上传控件');
    await cdp.request('DOM.setFileInputFiles', { files: [coverPath], objectId: coverInputObjectId });
    await waitForCondition(cdp, `(() => {
      const modal = document.querySelector('.cover-editor');
      if (!modal) return false;
      return Array.from(modal.querySelectorAll('img')).some((img) => /^blob:/.test(String(img.currentSrc || img.src || '')) && Number(img.naturalWidth) > 0);
    })()`, 15_000, 'B站封面上传后未出现本地图片预览');
    if (!(await clickVisibleExactTextWithMouse('完成', '.cover-editor'))) {
      throw errorWithCode('cover_upload_failed', 'B站封面制作弹窗未找到“完成”按钮');
    }
    await sleep(800);
    const hasSyncPrompt = await evaluate<boolean>(cdp, `(() => {
      return Array.from(document.querySelectorAll('*')).some((el) => {
        if (el.children.length > 0) return false;
        if (String(el.textContent || '').trim() !== '确认同步') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    })()`).catch(() => false);
    if (hasSyncPrompt) {
      if (!(await clickVisibleExactTextWithMouse('确认同步'))) {
        throw errorWithCode('cover_upload_failed', 'B站封面双比例同步确认未找到“确认同步”按钮');
      }
      await sleep(1_200);
    }
    const modalClosed = await waitForCondition(cdp, `(() => {
      const m = document.querySelector('.cover-editor');
      return !m || m.getBoundingClientRect().width === 0;
    })()`, 8_000, 'B站封面制作弹窗未关闭').then(() => true).catch(() => false);
    if (!modalClosed) {
      await clickVisibleExactTextWithMouse('完成', '.cover-editor').catch(() => false);
      await waitForCondition(cdp, `(() => {
        const m = document.querySelector('.cover-editor');
        return !m || m.getBoundingClientRect().width === 0;
      })()`, 8_000, 'B站封面制作确认后弹窗未关闭');
    }
    await waitForCondition(cdp, `(() => {
      const el = document.querySelector('.cover-content .cover-slot .cover-img');
      if (!el) return false;
      return /url\\(/.test(String(getComputedStyle(el).backgroundImage || ''));
    })()`, 20_000, 'B站封面上传完成后未出现封面预览');
  }

  async function uploadToutiaoCoverIfNeeded(): Promise<void> {
    if (input.platform !== 'toutiao') return;
    const cover = (input.assets ?? []).find((asset) => asset.role === 'cover' && asset.data && asset.data.length > 0);
    if (!cover) return;
    // 草稿恢复/重试时封面预览已存在，不重复上传。
    const coverPresent = await evaluate<boolean>(cdp, `(() => {
      const images = Array.from(document.querySelectorAll('.article-cover img'));
      return images.some((img) => Number(img.naturalWidth) > 0 && Number(img.naturalHeight) > 0);
    })()`).catch(() => false);
    if (coverPresent) return;
    if (!assetDir) assetDir = await mkdtemp(join(tmpdir(), 'ops-publish-'));
    const ext = cover.mime === 'image/png' ? '.png' : cover.mime === 'image/webp' ? '.webp' : '.jpg';
    const coverPath = join(assetDir, `toutiao-cover${ext}`);
    await writeFile(coverPath, cover.data);
    // 2026-12-25 TP-Q02 真机校准（§9.7 头条封面）：点“展示封面”的加号 → 弹窗内
    // “本地上传” file input（.upload-image-panel .upload-handler input[type=file]）→
    // 上传后点弹窗内“确定”（绝不点发布区任何按钮）→ 等 .article-cover 预览 img 加载。
    const opened = await evaluate<boolean>(cdp, `(() => {
      const el = document.querySelector('.article-cover-add');
      if (!(el instanceof HTMLElement)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      el.click();
      return true;
    })()`);
    if (!opened) throw errorWithCode('cover_upload_failed', '未找到头条“展示封面”添加入口');
    await waitForCondition(cdp, `(() => Boolean(document.querySelector('.upload-image-panel .upload-handler input[type="file"], .upload-image-panel input[type="file"]')))`, 10_000, '头条封面弹窗未出现上传控件');
    await cdp.request('DOM.enable');
    const document = await cdp.request('DOM.getDocument', { depth: -1 }) as { root?: { nodeId?: number } };
    const rootNodeId = document.root?.nodeId;
    if (!rootNodeId) throw errorWithCode('cover_upload_failed', '无法读取头条封面弹窗 DOM');
    const found = await cdp.request('DOM.querySelector', {
      nodeId: rootNodeId,
      selector: '.upload-image-panel .upload-handler input[type="file"]'
    }) as { nodeId?: number };
    if (!found.nodeId) throw errorWithCode('cover_upload_failed', '头条封面弹窗未出现上传控件');
    await cdp.request('DOM.setFileInputFiles', { files: [coverPath], nodeId: found.nodeId });
    await waitForCondition(cdp, `(() => {
      const panel = document.querySelector('.upload-image-panel');
      if (!panel) return false;
      // 必须等上传接口返回远端 https 图片后再允许确认；只等本地 blob 预览就点确定，
      // 头条封面状态还没完成服务端上传，预览和草稿里的封面都不完整。
      const image = Array.from(panel.querySelectorAll('img')).find((img) => {
        const src = String(img.currentSrc || img.src || '');
        return /^https:\\/\\//.test(src) && Number(img.naturalWidth) > 0 && Number(img.naturalHeight) > 0;
      });
      const confirm = panel.querySelector('.confirm-btns .byte-btn-primary');
      return Boolean(image && confirm && !confirm.hasAttribute('disabled'));
    })()`, 30_000, '头条封面上传后未出现已上传预览或确认按钮');
    const confirmed = await evaluate<boolean>(cdp, `(() => {
      const panel = document.querySelector('.upload-image-panel');
      if (!panel) return false;
      const confirm = Array.from(panel.querySelectorAll('.confirm-btns button, .confirm-btns .byte-btn, button')).find((el) => {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const label = String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
        if (label !== '确定') return false;
        if (el.closest('[disabled], [aria-disabled="true"]')) return false;
        return true;
      });
      if (!confirm) return false;
      confirm.click();
      return true;
    })()`);
    if (!confirmed) throw errorWithCode('cover_upload_failed', '头条封面弹窗未找到可点击的“确定”按钮');
    await waitForCondition(cdp, `(() => {
      const images = Array.from(document.querySelectorAll('.article-cover-img-wrap img, .article-cover-images img'));
      return images.some((img) => {
        const src = String(img.currentSrc || img.src || '');
        return /^https:\\/\\//.test(src) && Number(img.naturalWidth) > 0 && Number(img.naturalHeight) > 0;
      });
    })()`, 30_000, '头条封面确认后未出现封面预览图');
  }

  async function setTitle(value: string): Promise<void> {
    const ok = await evaluate<boolean>(cdp, `(() => {
      const selectors = ${json(spec.title)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        el.focus();
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, ${json(value)});
        else el.value = ${json(value)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      return false;
    })()`);
    if (!ok) throw errorWithCode('anchor_missing', '未找到标题输入框');
  }

  async function setBody(value: string): Promise<void> {
    const ok = await evaluate<boolean>(cdp, `(() => {
      const selectors = ${json(spec.editor)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        let inserted = false;
        try {
          inserted = document.execCommand('insertText', false, ${json(value)});
        } catch {
          inserted = false;
        }
        if (!inserted) {
          el.textContent = ${json(value)};
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${json(value)} }));
        }
        return true;
      }
      return false;
    })()`);
    if (!ok) throw errorWithCode('anchor_missing', '未找到正文编辑器');
  }

  async function hasTagInput(): Promise<boolean> {
    return await evaluate<boolean>(cdp, `(() => {
      const selectors = ${json(spec.tag)};
      return selectors.some((selector) => {
        const el = document.querySelector(selector);
        return Boolean(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
      });
    })()`);
  }

  async function addTag(tag: string): Promise<void> {
    const focused = await evaluate<boolean>(cdp, `(() => {
      const selectors = ${json(spec.tag)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        el.focus();
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      }
      return false;
    })()`);
    if (!focused) return;
    await cdp.request('Input.insertText', { text: tag });
    await sleep(800);
    await cdp.request('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await cdp.request('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(400);
  }

  async function setTextInputInSpec(selectorsList: string[], value: string, label = '标题输入框'): Promise<void> {
    const ok = await evaluateInSpec<boolean>(`(() => {
      const selectors = ${json(selectorsList)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        el.focus();
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, ${json(value)});
          else el.value = ${json(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          el.textContent = ${json(value)};
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${json(value)} }));
        }
        return true;
      }
      return false;
    })()`);
    if (!ok) throw errorWithCode('anchor_missing', `未找到${label}`);
  }

  async function setBodyInSpec(selectorsList: string[], value: string, useSelectAll: boolean): Promise<void> {
    const ok = await evaluateInSpec<boolean>(`(() => {
      const selectors = ${json(selectorsList)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        el.focus();
        if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, ${json(value)});
          else el.value = ${json(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
        if (${json(useSelectAll)}) {
          document.execCommand('selectAll', false, null);
        } else {
          const range = document.createRange();
          range.selectNodeContents(el);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
        let inserted = false;
        try {
          inserted = document.execCommand('insertText', false, ${json(value)});
        } catch {
          inserted = false;
        }
        if (!inserted) {
          el.textContent = ${json(value)};
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${json(value)} }));
        }
        return true;
      }
      return false;
    })()`);
    if (!ok) throw errorWithCode('anchor_missing', '未找到正文编辑器');
  }

  async function addTagInSpec(tag: string): Promise<boolean> {
    const tagSelectors = spec.tag;
    const focused = await evaluateInSpec<boolean>(`(() => {
      const selectors = ${json(tagSelectors)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        el.focus();
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      }
      return false;
    })()`).catch(() => false);
    if (!focused) return false;
    // B 站标签框在编辑器刚就绪时整串 insertText 会被组件重渲染吞掉；逐字符提交与人工键入一致。
    for (const char of Array.from(tag)) {
      await cdp.request('Input.insertText', { text: char });
      await sleep(40);
    }
    await sleep(800);
    await cdp.request('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await cdp.request('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(400);
    return true;
  }

  async function readBilibiliTagChips(): Promise<string[]> {
    const chipSelector = pageSpec?.tagChipsSelector || '[class*="tag"] span, [class*="topic"] span, [data-tag]';
    const chips = await evaluateInSpec<string[]>(`(() => {
      return Array.from(document.querySelectorAll(${json(chipSelector)}))
        .map((el) => String(el.textContent ?? '').replace(/\\s+/g, ' ').trim())
        .filter(Boolean);
    })()`).catch(() => []);
    return (Array.isArray(chips) ? chips : []).map(normalizeReadbackTagChip).filter(Boolean);
  }

  async function waitForTagChipIncrease(beforeCount: number, timeoutMs: number): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const count = (await readBilibiliTagChips()).length;
      if (count > beforeCount) return true;
      await sleep(300);
    }
    return false;
  }

  async function addBilibiliTags(tags: string[]): Promise<void> {
    const expected = tags.map((tag) => tag.replace(/^#/, '').trim()).filter(Boolean);
    if (expected.length === 0) return;
    const beforeCount = (await readBilibiliTagChips()).length;
    for (const tag of expected) {
      const countBefore = (await readBilibiliTagChips()).length;
      await addTagInSpec(tag);
      let created = await waitForTagChipIncrease(countBefore, 2_400);
      if (!created) {
        await addTagInSpec(tag);
        created = await waitForTagChipIncrease(countBefore, 2_400);
      }
      if (!created) {
        throw errorWithCode('tag_add_incomplete', `B站标签“${tag}”未成功创建为标签芯片，拒绝继续`);
      }
    }
    const afterCount = (await readBilibiliTagChips()).length;
    if (afterCount < beforeCount + expected.length) {
      throw errorWithCode('tag_add_incomplete', 'B站标签芯片数量少于期望标签数，拒绝继续');
    }
  }

  async function selectBilibiliPartition(tidLabel: string): Promise<void> {
    const target = String(tidLabel ?? '').trim();
    if (!target) return;
    // 安全守卫：分区选择只点下拉项，绝不点投稿/发布/发表类最终提交按钮。
    if (/^(发表|发布|投稿|立即投稿|立即发表|立即发布|定时发布|定时发表)$/.test(target)) {
      throw errorWithCode('partition_select_failed', `分区名称不合法：${target}`);
    }
    const forbiddenPattern = pageSpec?.draftForbiddenButtonPattern || '发表|发布|投稿|预览|定时|删除|取消';
    const selectState = await evaluateInSpec<{ ok: boolean; reason?: string; via?: string }>(`(() => {
      const target = ${json(target)};
      const forbidden = new RegExp(${json(forbiddenPattern)});
      const visible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const labelOf = (el) => String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
      const selects = Array.from(document.querySelectorAll('select'));
      for (const select of selects) {
        const option = Array.from(select.options).find((item) => String(item.textContent ?? '').trim() === target);
        if (!option) continue;
        select.value = option.value;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, via: 'native_select' };
      }
      // TP-Q04 真机校准：新版 B 站创作中心的分区下拉是 .select-controller；同页还有
      // .bcc-select 属于“创作声明”，必须先命中分区控件，否则会点错下拉。
      const triggerSelectors = [
        '.select-controller',
        '.bili-select',
        '[class*="partition"]',
        '[class*="archive-tid"]',
        '.bcc-select',
        '[class*="select"]',
        '[class*="dropdown"]'
      ];
      for (const selector of triggerSelectors) {
        for (const el of Array.from(document.querySelectorAll(selector))) {
          if (!visible(el)) continue;
          const label = labelOf(el);
          if (!label || label.length > 80) continue;
          if (forbidden.test(label)) continue;
          if (/^(发表|发布|投稿|立即投稿|立即发表|立即发布|定时发布|定时发表)$/.test(label)) continue;
          el.click();
          return { ok: true, via: 'dropdown_open' };
        }
      }
      return { ok: false, reason: 'partition_dropdown_missing' };
    })()`);
    if (!selectState || !selectState.ok) {
      throw errorWithCode('partition_select_failed', `未找到 B站分区下拉控件（${selectState?.reason || 'partition_dropdown_missing'}）`);
    }
    if (selectState.via === 'native_select') {
      await sleep(200);
      return;
    }
    await sleep(600);
    const picked = await evaluateInSpec<{ ok: boolean }>(`(() => {
      const target = ${json(target)};
      const forbidden = new RegExp(${json(forbiddenPattern)});
      const visible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const labelOf = (el) => String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
      const nodes = Array.from(document.querySelectorAll('[role="option"], li, [class*="option"], [class*="item"], [class*="panel"] div, [class*="dropdown"] div, span, div'))
        .filter((el) => visible(el) && labelOf(el) === target);
      const option = nodes.find((el) => !forbidden.test(labelOf(el)) && !/^(发表|发布|投稿|立即投稿|立即发表|立即发布|定时发布|定时发表)$/.test(labelOf(el)));
      if (!option) return { ok: false };
      const clickable = option.closest('[role="option"], li, [class*="option"], [class*="item"], button, [role="button"]') || option;
      if (forbidden.test(labelOf(clickable))) return { ok: false };
      clickable.click();
      return { ok: true };
    })()`);
    if (!picked || !picked.ok) {
      throw errorWithCode('partition_select_failed', `未在下拉中找到 B站分区“${target}”`);
    }
    await sleep(400);
    const confirmed = await evaluateInSpec<boolean>(`(() => {
      const target = ${json(target)};
      const visible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const labelOf = (el) => String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
      const containers = Array.from(document.querySelectorAll('[class*="select"], [class*="partition"], [class*="tid"], [class*="archive"]'))
        .filter((el) => visible(el) && labelOf(el).includes(target));
      if (containers.length > 0) return true;
      return Array.from(document.querySelectorAll('span, div')).some((el) => visible(el) && labelOf(el) === target);
    })()`).catch(() => false);
    if (!confirmed) {
      throw errorWithCode('partition_select_failed', `B站分区选择后未确认当前分区为“${target}”`);
    }
  }

  async function insertTrustedText(text: string): Promise<void> {
    // 2026-12-25 TP-Q02 真机根因：OPS 的发布 Chrome 由后台拉起，窗口非前台时
    // document.execCommand('insertText') 返回 false，旧兜底直接改 textContent，
    // 页面“共 0 字”且 ProseMirror/React 状态未更新，头条不会触发自动保存草稿。
    // 改用 CDP Input.insertText（受信任输入事件），不依赖 OS 窗口焦点。
    const chunkSize = 1000;
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += chunkSize) chunks.push(text.slice(i, i + chunkSize));
    if (chunks.length === 0) chunks.push('');
    for (const chunk of chunks) {
      await cdp.request('Input.insertText', { text: chunk });
      await sleep(120);
    }
  }

  async function fillToutiaoTitle(value: string): Promise<void> {
    const focused = await evaluate<boolean>(cdp, `(() => {
      const selectors = ${json(spec.title)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) continue;
        el.focus();
        el.select();
        return true;
      }
      return false;
    })()`);
    if (!focused) throw errorWithCode('anchor_missing', '未找到标题输入框');
    await insertTrustedText(value);
    await sleep(300);
    const actual = await evaluate<string>(cdp, `(() => {
      const selectors = ${json(spec.title)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return String(el.value ?? '');
      }
      return '';
    })()`);
    if (actual.trim() !== value.trim()) {
      throw errorWithCode('fill_input_failed', '头条标题输入未生效（受信任输入后标题框值不一致）');
    }
  }

  async function fillToutiaoBody(value: string): Promise<void> {
    const focused = await evaluate<boolean>(cdp, `(() => {
      const selectors = ${json(spec.editor)};
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        return true;
      }
      return false;
    })()`);
    if (!focused) throw errorWithCode('anchor_missing', '未找到正文编辑器');
    await insertTrustedText(value);
    await sleep(700);
  }

  async function uploadChannelsCoverIfNeeded(): Promise<void> {
    if (input.platform !== 'wechat_channels') return;
    const assets = input.assets ?? [];
    const cover = assets.find((asset) => asset.role === 'cover_portrait' && asset.data && asset.data.length > 0)
      ?? assets.find((asset) => asset.role === 'cover' && asset.data && asset.data.length > 0);
    if (!cover) return;
    if (!assetDir) assetDir = await mkdtemp(join(tmpdir(), 'ops-publish-'));
    const ext = cover.mime === 'image/png' ? '.png' : cover.mime === 'image/webp' ? '.webp' : '.jpg';
    const coverPath = join(assetDir, `channels-cover${ext}`);
    await writeFile(coverPath, cover.data);
    // 视频号创作页封面预览右下角“编辑” → 弹窗“上传封面” file input（accept image）→ “确认”。
    const opened = await evaluateInSpec<boolean>(`(() => {
      const btn = document.querySelector('.vertical-cover-wrap .edit-btn, .cover-preview-wrap .edit-btn');
      if (!btn) return false;
      btn.click();
      return true;
    })()`).catch(() => false);
    if (!opened) throw errorWithCode('cover_upload_failed', '未找到视频号封面编辑入口');
    const dialogStarted = Date.now();
    let dialogReady = false;
    while (Date.now() - dialogStarted < 10_000) {
      dialogReady = await evaluateInSpec<boolean>(`(() => {
        const dialog = document.querySelector('.edit-cover-dialog .weui-desktop-dialog');
        if (!dialog) return false;
        const rect = dialog.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0
          && Boolean(document.querySelector('.edit-cover-dialog input[type="file"][accept*="image"]'));
      })()`).catch(() => false);
      if (dialogReady) break;
      await sleep(250);
    }
    if (!dialogReady) throw errorWithCode('cover_upload_failed', '视频号编辑封面弹窗未出现图片上传控件');
    const marked = await evaluateInSpec<boolean>(`(() => {
      const input = document.querySelector('.edit-cover-dialog input[type="file"][accept*="image"]');
      if (!input) return false;
      input.setAttribute('data-ops-cover-input', '1');
      return true;
    })()`).catch(() => false);
    if (!marked) throw errorWithCode('cover_upload_failed', '无法标记视频号封面图片上传控件');
    const ctx = await resolveFrameContext(cdp, pageSpec?.editorFrameUrlPattern ?? '').catch(() => null);
    if (!ctx) throw errorWithCode('cover_upload_failed', '未找到视频号编辑器 frame');
    const objectId = await evaluateObjectInContext(cdp, ctx, `document.querySelector('input[data-ops-cover-input="1"]')`).catch(() => null);
    if (!objectId) throw errorWithCode('cover_upload_failed', '无法读取视频号封面图片上传控件 DOM');
    await cdp.request('DOM.setFileInputFiles', { files: [coverPath], objectId }, 30_000, ctx.sessionId ?? undefined);
    // 等裁剪器真正解码刚选中的封面图后再点“确认”；否则确认按钮初始可用，会在新图载入前
    // 直接提交旧视频帧，页面同样弹“封面已更新”造成假成功。
    await sleep(2500);
    const expectedCoverRatio = cover.width > 0 && cover.height > 0 ? cover.width / cover.height : 0;
    const confirmStarted = Date.now();
    let confirmed = false;
    while (Date.now() - confirmStarted < 10_000) {
      confirmed = await evaluateInSpec<boolean>(`(() => {
        const dialog = document.querySelector('.edit-cover-dialog');
        if (!dialog) return false;
        const btn = Array.from(dialog.querySelectorAll('button')).find((item) => {
          if (item.disabled || item.getAttribute('aria-disabled') === 'true') return false;
          const label = String(item.innerText ?? item.textContent ?? '').replace(/\\s+/g, ' ').trim();
          if (label !== '确认') return false;
          const rect = item.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        if (!btn) return false;
        btn.click();
        return true;
      })()`).catch(() => false);
      if (confirmed) break;
      await sleep(300);
    }
    if (!confirmed) throw errorWithCode('cover_upload_failed', '视频号封面弹窗未找到可点击的“确认”按钮');
    const closedStarted = Date.now();
    let done = false;
    while (Date.now() - closedStarted < 15_000) {
      done = await evaluateInSpec<boolean>(`(() => {
        const dialog = document.querySelector('.edit-cover-dialog .weui-desktop-dialog');
        const dialogRect = dialog && dialog.getBoundingClientRect();
        const dialogHidden = !dialogRect || dialogRect.width <= 0 || dialogRect.height <= 0;
        const img = document.querySelector('.vertical-cover-wrap img.cover-img-vertical');
        const rect = img && img.getBoundingClientRect();
        const expectedRatio = ${json(expectedCoverRatio)};
        const ratioOK = !img || expectedRatio <= 0
          || Math.abs((img.naturalWidth / img.naturalHeight) - expectedRatio) <= 0.03;
        return dialogHidden && Boolean(
          img && img.naturalWidth > 0 && img.naturalHeight > 0
          && rect && rect.width > 0 && rect.height > 0
        ) && ratioOK;
      })()`).catch(() => false);
      if (done) break;
      await sleep(500);
    }
    if (!done) throw errorWithCode('cover_upload_failed', '视频号封面上传确认后未出现封面预览');
    await sleep(500);
  }

  async function fillPlatformFields(manifest: Record<string, unknown>): Promise<void> {
    const currentSpec = pageSpec;
    if (!currentSpec) throw errorWithCode('platform_not_supported', `平台 ${input.platform} 缺少页面规格`);
    const plan = buildPlatformFillPlan(input.platform, manifest);
    if (!plan.skipTitle) {
      if (!plan.title.trim()) throw errorWithCode('manifest_invalid', 'manifest 缺少标题');
      if (input.platform === 'toutiao') {
        await fillToutiaoTitle(plan.title);
      } else {
        const titleSelectors = input.platform === 'wechat_channels'
          ? (currentSpec.shortTitleSelectors && currentSpec.shortTitleSelectors.length > 0
            ? currentSpec.shortTitleSelectors
            : currentSpec.titleSelectors)
          : currentSpec.titleSelectors;
        await setTextInputInSpec(titleSelectors, plan.title, input.platform === 'wechat_channels' ? '短标题输入框' : '标题输入框');
      }
    }
    if (input.platform === 'toutiao') {
      await fillToutiaoBody(plan.body);
    } else {
      await setBodyInSpec(currentSpec.editorSelectors, plan.body, input.platform === 'wechat_channels');
    }
    if (input.platform === 'bilibili') {
      if (plan.tags.length > 0) await addBilibiliTags(plan.tags);
      if (plan.tidLabel) await selectBilibiliPartition(plan.tidLabel);
    }
    // 视频号：tags 恒不插入正文；头条：topics_to_add 首期只作为人工提示，不自动插入联想话题。
  }

  async function clickXhsShadowSaveButton(): Promise<{ ok: boolean; label?: string; reason?: string }> {
    // 小红书真实发布页的底部按钮是 <xhs-publish-btn> 自定义组件，按钮文本渲染在
    // 闭合 shadow root 里：document.querySelectorAll 看不到“暂存离开”，但组件属性
    // save-text="暂存离开" / submit-text="发布" 与 CDP 扁平化 DOM 能精确区分两个
    // 原生 button。这里只点 shadow 内文本恰为草稿保存词的 BUTTON，绝不按坐标盲点。
    // OPT-E01：host 选择器、按钮 class 与草稿文案由 RulePack 提供。
    const rulePackSelectors = getXhsRulePack().selectors;
    const shadowSaveHost = rulePackSelectors.shadow_save_host;
    const shadowSaveButtonClass = rulePackSelectors.shadow_save_button_class;
    const draftSaveTexts = rulePackSelectors.draft_save_texts;
    const hostOK = await evaluate<boolean>(cdp, `(() => {
      const host = document.querySelector(${json(shadowSaveHost)});
      if (!(host instanceof HTMLElement)) return false;
      const saveText = String(host.getAttribute('save-text') ?? '').replace(/\\s+/g, ' ').trim();
      const submitText = String(host.getAttribute('submit-text') ?? '');
      if (!${json(draftSaveTexts)}.includes(saveText)) return false;
      if (!submitText.includes('发布')) return false;
      if (host.getAttribute('save-disabled') === 'true') return false;
      const rect = host.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    })()`);
    if (!hostOK) return { ok: false, reason: 'draft_save_host_missing' };

    await cdp.request('DOM.enable');
    const flat = await cdp.request('DOM.getFlattenedDocument', { depth: -1, pierce: true }) as {
      nodes?: Array<{ nodeId: number; parentId?: number; nodeName: string; nodeValue?: string; attributes?: string[] }>;
    };
    const nodes = flat.nodes ?? [];
    const textNode = nodes.find((node) => node.nodeName === '#text'
      && draftSaveTexts.includes(String(node.nodeValue ?? '').replace(/\s+/g, ' ').trim())
      && node.parentId);
    if (!textNode || !textNode.parentId) return { ok: false, reason: 'draft_save_button_missing' };
    const button = nodes.find((node) => node.nodeId === textNode.parentId);
    if (!button || button.nodeName !== 'BUTTON') return { ok: false, reason: 'draft_save_button_not_button' };
    const attributes = button.attributes ?? [];
    const classIndex = attributes.indexOf('class');
    const className = classIndex >= 0 ? String(attributes[classIndex + 1] ?? '') : '';
    if (!className.includes(shadowSaveButtonClass)) return { ok: false, reason: 'draft_save_button_not_ce_btn' };

    const box = await cdp.request('DOM.getBoxModel', { nodeId: button.nodeId }) as {
      model?: { content?: number[] };
    };
    const content = box.model?.content ?? [];
    if (content.length !== 8) return { ok: false, reason: 'draft_save_button_bounds' };
    const width = Math.abs(content[2] - content[0]);
    const height = Math.abs(content[5] - content[1]);
    if (width < 40 || width > 260 || height < 20 || height > 80) {
      return { ok: false, reason: 'draft_save_button_bounds' };
    }
    const x = (content[0] + content[4]) / 2;
    const y = (content[1] + content[5]) / 2;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
      return { ok: false, reason: 'draft_save_button_bounds' };
    }
    await cdp.request('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp.request('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleep(80);
    await cdp.request('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    return { ok: true, label: '暂存离开' };
  }

  async function saveDraft(): Promise<void> {
    // 小红书红线：这里只点草稿保存，不允许点任何发布按钮。平台浏览器端口必须
    // 与适配器一样做 fail-closed，避免历史代码或异常调用绕过适配器直接点发布。
    if (input.platform !== 'xhs') {
      if (input.platform !== 'toutiao' && input.platform !== 'bilibili' && input.platform !== 'wechat_channels') {
        throw errorWithCode('draft_save_not_supported', `平台 ${input.platform} 不支持桌面保存草稿`);
      }
      await verifyIdentity();
      const currentSpec = pageSpec ?? getPlatformPageSpec(input.platform);
      if (!currentSpec) throw errorWithCode('draft_save_not_supported', `平台 ${input.platform} 缺少页面规格`);
      const bilibiliRulePack = input.platform === 'bilibili' ? getBilibiliRulePack() : null;
      await performSaveDraft({
        platform: input.platform,
        spec: currentSpec,
        evaluate: (expression, timeoutMs) => evaluateInSpec(expression, timeoutMs),
        request: (method, params, timeoutMs, sessionId) => cdp.request(method, params, timeoutMs, sessionId),
        clickAt: async (x, y) => {
          let sessionId: string | undefined;
          if (currentSpec.editorFrameUrlPattern) {
            const ctx = await resolveFrameContext(cdp, currentSpec.editorFrameUrlPattern).catch(() => null);
            sessionId = ctx?.sessionId ?? undefined;
          }
          await cdp.request('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, 15_000, sessionId);
          await cdp.request('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, 15_000, sessionId);
          await sleep(80);
          await cdp.request('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, 15_000, sessionId);
        },
        onEvent: cdp.onEvent ? (listener) => cdp.onEvent(listener) : undefined,
        networkConfirmed: () => autosaveBusinessConfirmed,
        shadowSaveHost: bilibiliRulePack?.selectors.shadow_save_host,
        shadowSaveButtonClass: bilibiliRulePack?.selectors.shadow_save_button_class
      });
      return;
    }
    await verifyIdentity();
    // OPT-E01：草稿保存文案由 RulePack 提供；PUBLISH_BUTTON_TEXTS 禁止词守卫保持硬编码。
    const draftSaveTexts = getXhsRulePack().selectors.draft_save_texts;
    let clicked = await evaluate<{ ok: boolean; label?: string; reason?: string }>(cdp, `(() => {
      const wanted = ${json(draftSaveTexts)};
      const forbidden = ${json(PUBLISH_BUTTON_TEXTS)};
      const text = (el) => String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
      const visible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const candidates = Array.from(document.querySelectorAll('button, [role="button"], [class*="btn"], [class*="save"], div, span'))
        .filter((el) => el instanceof HTMLElement && visible(el));
      for (const el of candidates) {
        const label = text(el);
        if (!wanted.includes(label)) continue;
        if (forbidden.some((word) => label.includes(word))) continue;
        if (el.closest('[aria-disabled="true"], [disabled]')) continue;
        const clickable = el.closest('button, [role="button"], [class*="btn"]') || el;
        if (clickable.closest('[aria-disabled="true"], [disabled]')) continue;
        clickable.click();
        return { ok: true, label };
      }
      return { ok: false, reason: 'draft_save_button_missing' };
    })()`);
    if (!clicked || !clicked.ok) {
      clicked = await clickXhsShadowSaveButton();
    }
    if (!clicked || !clicked.ok) {
      throw errorWithCode(clicked?.reason || 'draft_save_button_missing', '未找到可安全点击的草稿保存入口（暂存离开/保存草稿），内容未落草稿箱');
    }

    // 平台可能在“暂存离开”后弹确认框；只在确认框明确是草稿/离开语义时，
    // 点“确认/确定/保存/暂存并离开”这类文本，绝不点任何含“发布”的按钮。
    await sleep(800);
    await evaluate<boolean>(cdp, `(() => {
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"], .d-modal, .modal, [class*="dialog"]'))
        .filter((el) => el instanceof HTMLElement && el.getBoundingClientRect().width > 0);
      for (const dialog of dialogs) {
        const body = String(dialog.innerText ?? dialog.textContent ?? '').replace(/\\s+/g, ' ').trim();
        if (!/草稿|暂存|离开/.test(body) || /发布/.test(body)) continue;
        const nodes = Array.from(dialog.querySelectorAll('button, [role="button"], [class*="btn"], div, span'))
          .filter((el) => el instanceof HTMLElement && el.getBoundingClientRect().width > 0);
        const confirm = nodes.find((el) => {
          const label = String(el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
          if (!['确认', '确定', '保存', '暂存并离开', '保存并离开'].includes(label)) return false;
          if (/发布/.test(label)) return false;
          return true;
        });
        if (confirm) {
          const clickable = confirm.closest('button, [role="button"], [class*="btn"]') || confirm;
          clickable.click();
          return true;
        }
      }
      return false;
    })()`).catch(() => false);

    // 成功判定：出现“保存成功”，或页面已经离开发布编辑器（跳草稿箱/笔记管理）。
    const started = Date.now();
    let confirmed = false;
    while (Date.now() - started < 15_000) {
      confirmed = await evaluate<boolean>(cdp, `(() => {
        const body = String(document.body.innerText ?? '');
        if (/保存成功|已保存到草稿箱|已存入草稿箱/.test(body)) return true;
        return !(location.pathname + location.search).startsWith('/publish/publish');
      })()`).catch(() => false);
      if (confirmed) break;
      await sleep(500);
    }
    if (!confirmed) {
      throw errorWithCode('draft_save_unconfirmed', '点击草稿保存后未出现“保存成功”或离开发布页，按未保存处理');
    }
  }

  async function uploadVideoIfNeeded(manifest: Record<string, unknown>): Promise<void> {
    if (uploadedVideo) return;
    if (!pageSpec || (input.platform !== 'bilibili' && input.platform !== 'wechat_channels')) return;
    const assetId = resolvePrimaryVideoMediaAssetId({ videoMediaAssetId: input.videoMediaAssetId, manifest });
    if (!assetId) {
      throw errorWithCode('local_video_missing', '任务未下发成片视频资产引用，无法上传视频');
    }
    await uploadLocalVideoToPage(cdp, pageSpec, assetId, {
      detectChallenge: input.platform === 'bilibili' ? detectChallenge : undefined
    });
    uploadedVideo = true;
  }

  const port: PublishPagePort & { detectChallenge: () => Promise<boolean> } = {
    async currentAccountName(): Promise<string> {
      await verifyIdentity();
      // OPS 账号名是用户可改的展示名，平台昵称也可能被改；身份已用稳定 userId 复核，
      // 这里返回任务侧名称供适配器比较，不再把可变昵称当成身份。
      return input.accountName;
    },

    async tabCount(): Promise<number> {
      const targets = await cdp.request('Target.getTargets') as {
        targetInfos?: Array<{ type?: unknown }>;
      };
      return (targets.targetInfos ?? []).filter((target) => target.type === 'page').length;
    },

    async detectChallenge(): Promise<boolean> {
      return await detectChallenge();
    },

    async hasAnchor(anchor: string): Promise<boolean> {
      await verifyIdentity();
      // 视频号身份已在 /platform 首页主文档按稳定 finderId 核对通过；编辑器主文档只有壳，
      // 不能再拿首页身份选择器在当前页判失败。适配器传入的 anchors.account 是 RulePack 里的
      // CSS 选择器字符串（不是 pageSpec 的 anchor 键），这里一并识别。
      if (pageSpec?.platform === 'wechat_channels'
        && (anchor === 'account' || anchor === 'channels-account'
          || anchor.includes('.finder-nickname') || anchor.includes('.finder-ui-desktop-menu'))) {
        return true;
      }
      // 视频号的上传控件是隐藏 input[type=file]（display:none），不能用可见尺寸判断。
      if (pageSpec?.platform === 'wechat_channels' && /input\[type=["']file["']\]/.test(anchor)) {
        return await evaluateInSpec<boolean>(`(() => Boolean(document.querySelector(${json(anchor)})))()`).catch(() => false);
      }
      if (anchor === 'xhs-account') return true;
      if (anchor === 'toutiao-account') {
        return await evaluateAccountAnchor('toutiao', {
          evaluate: (expression, timeoutMs) => evaluate(cdp, expression, timeoutMs),
          titleExists
        });
      }
      if (anchor === 'xhs-upload') {
        // OPT-E01：上传图文入口文案由 RulePack 提供，不再硬编码单一文案。
        const imageTabTexts = getXhsRulePack().selectors.image_tab_texts;
        return await evaluate<boolean>(cdp, `(() => {
          const texts = ${json(imageTabTexts)};
          const body = String(document.body.innerText ?? '');
          return texts.some((text) => body.includes(text));
        })()`);
      }
      if (anchor === 'xhs-title' || anchor === 'toutiao-title') return await titleExists();
      if (anchor === 'xhs-editor' || anchor === 'toutiao-editor') return await editorExists();
      if (pageSpec && pageSpec.platform !== 'xhs') {
        if (anchor === 'account' || anchor.endsWith('-account')) {
          return await evaluateAccountAnchor(pageSpec.platform, {
            evaluate: (expression, timeoutMs) => evaluate(cdp, expression, timeoutMs),
            titleExists: pageSpec.platform === 'toutiao' ? titleExists : undefined
          });
        }
        return await evaluateAnchorVisibility(cdp, pageSpec, anchor);
      }
      return false;
    },

    async fillFields(manifest: Record<string, unknown>): Promise<void> {
      await verifyIdentity();
      lastManifest = manifest;
      await uploadAssetsIfNeeded();
      if (pageSpec && pageSpec.uploadAcceptKind === 'video') {
        await uploadVideoIfNeeded(manifest);
      }
      if (input.platform === 'toutiao') {
        await uploadToutiaoCoverIfNeeded();
      }
      if (input.platform === 'wechat_channels') {
        await uploadChannelsCoverIfNeeded();
      }
      if (input.platform === 'bilibili') {
        await uploadBilibiliCoverIfNeeded();
      }
      if (input.platform === 'toutiao' || input.platform === 'bilibili' || input.platform === 'wechat_channels') {
        await fillPlatformFields(manifest);
        await sleep(500);
        return;
      }
      const fields = (manifest.fields && typeof manifest.fields === 'object' && !Array.isArray(manifest.fields))
        ? manifest.fields as Record<string, unknown>
        : {};
      const title = typeof fields.title === 'string' ? fields.title : '';
      const bodyText = typeof fields.body_text === 'string' ? fields.body_text : '';
      const tags = Array.isArray(fields.tags)
        ? fields.tags.filter((tag): tag is string => typeof tag === 'string')
        : [];
      if (!title) throw errorWithCode('manifest_invalid', 'manifest 缺少标题');
      await setTitle(title);
      let body = bodyText;
      // 小红书真实页没有独立的“话题芯片”输入框：底部“话题”只是正文内联
      // hashtag 的辅助入口，推荐话题还会混进无关 chip。统一把标签以 #tag
      // 追加在正文尾部，回读再从正文解析并剥离；不要用 Input.insertText 盲打，
      // 否则文字会落进正文编辑器（真实首跑已发生）。
      const inlineTags = tags.length > 0 && (input.platform === 'xhs' || !(await hasTagInput()));
      if (inlineTags) {
        body = `${bodyText}\n\n${tags.map((tag) => `#${tag}`).join(' ')}`;
      }
      await setBody(body);
      if (tags.length > 0 && !inlineTags) {
        for (const tag of tags) await addTag(tag);
      }
      await sleep(500);
    },

    async readbackFields(): Promise<PublishReadbackActual> {
      await verifyIdentity();
      if (input.platform === 'toutiao' || input.platform === 'bilibili' || input.platform === 'wechat_channels') {
        const currentSpec = pageSpec ?? getPlatformPageSpec(input.platform);
        if (!currentSpec) throw errorWithCode('platform_not_supported', `平台 ${input.platform} 缺少页面规格`);
        const snapshot = await evaluateInSpec<PlatformReadbackSnapshot>(
          platformReadbackSnapshotExpression(input.platform, currentSpec)
        );
        const expectedCover = normalizePlatformExpectedCover(input.platform, expectedCoverSpec(lastManifest));
        return buildPlatformReadbackActual({
          platform: input.platform,
          snapshot,
          expectedCover
        });
      }
      // OPT-E01：小红书的标签芯片选择器由 RulePack 提供；头条保持既有选择器。
      const tagChipsSelector = input.platform === 'xhs'
        ? getXhsRulePack().selectors.tag_chips
        : '[class*="topic"] span, [class*="tag"] span, [data-tag]';
      return await evaluate<PublishReadbackActual>(cdp, `(() => {
        const titleSelectors = ${json(spec.title)};
        const editorSelectors = ${json(spec.editor)};
        const titleEl = titleSelectors.map((s) => document.querySelector(s)).find(Boolean);
        const editor = editorSelectors.map((s) => document.querySelector(s)).find(Boolean);
        const title = titleEl ? String(titleEl.value ?? titleEl.textContent ?? '') : '';
        const rawBody = editor ? String(editor.innerText ?? editor.textContent ?? '') : '';
        const chips = Array.from(document.querySelectorAll(${json(tagChipsSelector)}))
          .map((el) => String(el.textContent ?? '').trim())
          .filter((text) => text.startsWith('#'));
        const hashes = Array.from(rawBody.matchAll(/#([^#\\s]{1,30})/g)).map((m) => m[1]).filter(Boolean);
        // 小红书话题就是正文里的 hashtag；页面上的推荐话题 chip 不是已选话题，
        // 不能拿来当回读事实（真实首跑曾因此读到 18 个无关 chip）。
        const inlineTags = ${input.platform === 'xhs'};
        const tags = inlineTags ? hashes : (chips.length > 0 ? chips.map((text) => text.replace(/^#/, '')) : hashes);
        // 标签由 fillFields 追加在正文尾部时，回读必须把这段回退标签从正文剥离，
        // 标签本身仍由 tags 字段单独核对。
        const body = tags.length > 0 && (inlineTags || chips.length === 0)
          ? (${stripTrailingFallbackTags.toString()})(rawBody, tags)
          : rawBody;
        const images = Array.from(document.querySelectorAll('img'))
          .filter((img) => {
            const src = String(img.currentSrc || img.src || '');
            return src.startsWith('blob:') || /ci\\.xiaohongshu|toutiao|byteimg/.test(src) || /upload|image/i.test(img.className);
          });
        const first = images[0];
        const ratio = first && first.naturalWidth > 0 && first.naturalHeight > 0
          ? first.naturalWidth / first.naturalHeight
          : 0;
        return { title, body, tags, cover: { present: images.length > 0, ratio }, schedule: '' };
      })()`);
    },

    async captureScreenshot(): Promise<string> {
      await verifyIdentity();
      // 用 jpeg 控制体积；服务端会转码并落到 asset 表，只保留 asset_id。
      const shot = await cdp.request('Page.captureScreenshot', { format: 'jpeg', quality: 60 }) as { data?: string };
      if (!shot.data) throw errorWithCode('screenshot_failed', '页面截图失败');
      return shot.data;
    },

    async saveDraft(): Promise<void> {
      await saveDraft();
    },

    async countFilledPages(req: PublishFillRequest): Promise<number> {
      await verifyIdentity();
      const fields = (req.manifest.fields && typeof req.manifest.fields === 'object' && !Array.isArray(req.manifest.fields))
        ? req.manifest.fields as Record<string, unknown>
        : {};
      const expectedTitle = typeof fields.title === 'string' ? fields.title.replace(/\s+/g, ' ').trim() : '';
      const actual = await port.readbackFields!();
      const title = actual.title.replace(/\s+/g, ' ').trim();
      const body = actual.body.trim();
      if (!expectedTitle || !title || !body) return 0;
      return title === expectedTitle ? 1 : 0;
    },

    async submitNow(): Promise<void> {
      // 四平台风控红线：即使适配器/执行器出现回归，页面端口本身也绝不点发布。
      assertDirectSubmitNotForbidden(input.platform);
      await verifyIdentity();
      const clicked = await evaluate<boolean>(cdp, `(() => {
        const wanted = ${json(PUBLISH_BUTTON_TEXTS)};
        const nodes = Array.from(document.querySelectorAll('button, [role="button"]'));
        for (const text of wanted) {
          const node = nodes.find((el) => {
            if (!(el instanceof HTMLElement)) return false;
            const label = String(el.innerText ?? '').trim();
            if (label !== text) return false;
            if (el.closest('[aria-disabled="true"], [disabled]')) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
          if (node) {
            node.click();
            return true;
          }
        }
        return false;
      })()`);
      if (!clicked) throw errorWithCode('submit_not_configured', '页面没有可点击的发布按钮');
      await sleep(1_500);
      // 二次确认弹窗只点一次“确认发布”；找不到就不再点，交给成功判定。
      await evaluate<boolean>(cdp, `(() => {
        const nodes = Array.from(document.querySelectorAll('button, [role="button"], div'));
        const confirm = nodes.find((el) => el instanceof HTMLElement && /^(确认发布|确认)$/.test(String(el.innerText ?? '').trim()));
        if (confirm) { confirm.click(); return true; }
        return false;
      })()`);
      await waitForCondition(cdp, `(() => {
        const text = document.body.innerText;
        return /发布成功|已发布|提交成功/.test(text);
      })()`, 30_000, '点击发布后未出现成功提示，按未提交处理且不再点击');
    }
  };

  async function cleanup(): Promise<void> {
    if (assetDir) {
      await rm(assetDir, { recursive: true, force: true }).catch(() => undefined);
      assetDir = '';
    }
  }

  try {
    await cdp.attachToPage();
    await cdp.request('Page.enable');
    // 必须在 attachToPage 之后（Page/Network 域只存在于 page session）：从页面打开起就监听
    // 头条自动保存响应，等 loadingFinished 再取响应体校验业务 code/err_no === 0。
    // responseReceived 时 CDP 还取不到 body（-32000 No resource with given identifier found）。
    if (input.platform === 'toutiao' && autosaveHints.length > 0) {
      await cdp.request('Network.enable').catch(() => undefined);
      // 从页面打开起监听头条自动保存响应：responseReceived 先按 2xx + 命中路径登记 requestId，
      // 等 loadingFinished 后再取响应体校验业务 code/err_no === 0。responseReceived 时 CDP
      // 还取不到 body（返回 -32000 No resource with given identifier found），不能只看 HTTP 200。
      const pendingAutosave = new Map<string, { sessionId: string | null; url: string }>();
      const readResponseBody = async (requestId: string, sid: string | null): Promise<string> => {
        for (let attempt = 0; attempt < 12; attempt += 1) {
          const body = await cdp.request('Network.getResponseBody', { requestId }, 1500, sid)
            .catch(() => null) as { body?: unknown } | null;
          if (body && typeof body.body === 'string' && body.body) return body.body;
          await sleep(150);
        }
        return '';
      };
      cdp.onEvent((method, rawParams, sessionId) => {
        const payload = rawParams as { requestId?: string; response?: { url?: string; status?: number } };
        const requestId = payload.requestId ?? '';
        if (method === 'Network.responseReceived') {
          const url = String(payload.response?.url ?? '');
          const status = Number(payload.response?.status ?? 0);
          if (!(status >= 200 && status < 300)) return;
          if (!autosaveHints.some((hint) => Boolean(hint) && url.includes(hint))) return;
          if (!requestId) return;
          pendingAutosave.set(requestId, { sessionId: sessionId ?? null, url });
          return;
        }
        if (method !== 'Network.loadingFinished' || !requestId) return;
        const meta = pendingAutosave.get(requestId);
        if (!meta) return;
        pendingAutosave.delete(requestId);
        void (async () => {
          const raw = await readResponseBody(requestId, meta.sessionId ?? null);
          if (!raw) return;
          try {
            const parsed = JSON.parse(raw) as { code?: unknown; err_no?: unknown };
            if ((parsed.code ?? parsed.err_no) === 0) autosaveBusinessConfirmed = true;
          } catch {
            // 非 JSON 响应体不视作可确认的保存回执
          }
        })();
      });
    }
    await preparePage();
    await verifyIdentity();
    return {
      profileDir: stored.profileDir,
      meta: stored.meta,
      browser,
      cdp,
      port,
      close: async () => {
        await cleanup();
        await browser.close();
      }
    };
  } catch (error) {
    await cleanup().catch(() => undefined);
    await browser.close().catch(() => undefined);
    throw error;
  }
}
