// C-06 UC-06-1：Bilibili 桌面适配器。
//
// 与既有 xhs 适配器同契约（PublishExecutor）：
//   * 只存草稿（saveDraftAfterReadback=true），回读通过后只点“存草稿”，绝不代点投稿；
//   * 遇验证码/风控弹窗立即暂停并交还人工（challenge-handoff），不做验证码绕过；
//   * 任何 submit 意图直接拒绝（direct_submit_not_supported）；
//   * 规则包（RulePack）地址、锚点、选择器、回读字段外置为 bilibili.default.json。
//
// 红线：不做 WBI 逆向、不抓私域接口、不引入代理池（docs/44 §9 第 593 行）。
// 本模块不向 publish/registry.ts 注册（另一工单独占）；注册表接线见最终报告接线请求。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesktopPublishAdapter } from './adapter';
import type { PublishPagePort } from './adapter';
import type {
  BrowserPolicyGate,
  PublishExecutor,
  PublishFillRequest,
  PublishFillResult,
} from './types';
import { PublishExecutorError } from './errors';

// ---- RulePack 类型与纯函数校验 ----

export interface BilibiliRulePackUrls {
  readonly creator_origin: string;
  readonly main_origin: string;
  readonly note_manager: string;
  readonly publish: string;
}

export interface BilibiliRulePackApiPaths {
  readonly user_info: string;
  readonly posted_notes: string;
  readonly personal_info: string;
  readonly comment_page: string;
}

export interface BilibiliRulePackAnchors {
  readonly account: string;
  readonly title: string;
  readonly editor: string;
  readonly prefill: ReadonlyArray<string>;
}

export interface BilibiliRulePackSelectors {
  readonly note_card: string;
  readonly note_card_covers: ReadonlyArray<string>;
  readonly title: ReadonlyArray<string>;
  readonly editor: ReadonlyArray<string>;
  readonly tag_input: ReadonlyArray<string>;
  readonly image_tab_container: string;
  readonly shadow_save_host: string;
  readonly shadow_save_button_class: string;
  readonly draft_save_texts: ReadonlyArray<string>;
  readonly image_tab_texts: ReadonlyArray<string>;
  readonly tag_chips: string;
}

export interface BilibiliRulePackChallenge {
  readonly pause_on_challenge: boolean;
  readonly submit_blocked: boolean;
  readonly captcha_selectors: ReadonlyArray<string>;
  readonly handoff_text: string;
}

export interface BilibiliRulePackFieldKeys {
  readonly title: string;
  readonly tid: string;
  readonly copyright: string;
  readonly tags: string;
  readonly cover: string;
  readonly description: string;
  readonly dynamic_text: string;
}

export interface BilibiliRulePackObservationPaths {
  readonly view_times: string;
  readonly like_count: string;
  readonly favorite_count: string;
  readonly comment_count: string;
  readonly share_times: string;
  readonly coins: string;
  readonly danmaku: string;
}

export interface BilibiliRulePackReadback {
  readonly note_body_keys: ReadonlyArray<string>;
  readonly comment_id_keys: ReadonlyArray<string>;
  readonly comment_body_keys: ReadonlyArray<string>;
  readonly comment_time_keys: ReadonlyArray<string>;
  readonly bilibili_field_keys: BilibiliRulePackFieldKeys;
  readonly observation_field_paths: BilibiliRulePackObservationPaths;
}

export interface BilibiliRulePack {
  readonly schema_version: 1;
  readonly platform: 'bilibili';
  readonly adapter_version: string;
  readonly publish_adapter_version: string;
  readonly mapping_version: number;
  readonly updated_at: string;
  readonly urls: BilibiliRulePackUrls;
  readonly api_paths: BilibiliRulePackApiPaths;
  readonly share_hosts: ReadonlyArray<string>;
  readonly domains: ReadonlyArray<string>;
  readonly anchors: BilibiliRulePackAnchors;
  readonly selectors: BilibiliRulePackSelectors;
  readonly challenge: BilibiliRulePackChallenge;
  readonly readback: BilibiliRulePackReadback;
}

export type BilibiliRulePackValidationResult =
  | { readonly ok: true; readonly pack: BilibiliRulePack }
  | { readonly ok: false; readonly reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readNonEmptyString(source: Record<string, unknown>, key: string, path: string, errors: string[]): string {
  const value = source[key];
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${path}.${key} 必须是非空字符串`);
    return '';
  }
  return value;
}

function readStringArray(source: Record<string, unknown>, key: string, path: string, errors: string[]): string[] {
  const value = source[key];
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${path}.${key} 必须是非空字符串数组`);
    return [];
  }
  const out: string[] = [];
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || item.trim() === '') {
      errors.push(`${path}.${key}[${index}] 必须是非空字符串`);
      continue;
    }
    out.push(item);
  }
  return out;
}

// 官方登录/创作域白名单（docs/44 §4.2 与 §9）：member / passport / space，外加主站域。
const BILIBILI_OFFICIAL_DOMAINS = ['member.bilibili.com', 'passport.bilibili.com', 'space.bilibili.com', 'www.bilibili.com'];

function httpsHostError(value: string, label: string, domains: ReadonlyArray<string>): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return `${label} 不是合法 URL`;
  }
  if (parsed.protocol !== 'https:') return `${label} 必须使用 https`;
  if (parsed.username !== '' || parsed.password !== '') return `${label} 不允许携带账号密码`;
  const host = parsed.hostname.toLowerCase();
  if (!domains.includes(host)) return `${label} 域名 ${host} 不在 Bilibili 官方白名单内`;
  return null;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (child !== null && typeof child === 'object') deepFreeze(child);
  }
  return value;
}

// validateBilibiliRulePack 是纯函数：只做结构/类型/安全校验，不读文件、不抛异常。
// 与通用 RulePack 校验口径一致：https 官方域、草稿文案不得含「发布」、验证码必须暂停。
export function validateBilibiliRulePack(raw: unknown): BilibiliRulePackValidationResult {
  if (!isRecord(raw)) return { ok: false, reason: '规则包必须是 JSON 对象' };
  const errors: string[] = [];

  if (raw.schema_version !== 1) errors.push('schema_version 必须为 1');
  if (raw.platform !== 'bilibili') errors.push('platform 必须为 bilibili');
  const adapterVersion = readNonEmptyString(raw, 'adapter_version', 'rulepack', errors);
  const publishAdapterVersion = readNonEmptyString(raw, 'publish_adapter_version', 'rulepack', errors);
  const mappingVersion = raw.mapping_version;
  if (typeof mappingVersion !== 'number' || !Number.isInteger(mappingVersion) || mappingVersion <= 0) {
    errors.push('mapping_version 必须为正整数');
  }
  const updatedAt = readNonEmptyString(raw, 'updated_at', 'rulepack', errors);
  if (updatedAt !== '' && Number.isNaN(Date.parse(updatedAt))) {
    errors.push('updated_at 必须是可解析的有效日期');
  }

  const urlsRaw = raw.urls;
  const urls: BilibiliRulePackUrls = { creator_origin: '', main_origin: '', note_manager: '', publish: '' };
  if (!isRecord(urlsRaw)) {
    errors.push('urls 必须是对象');
  } else {
    const parsedUrls = {
      creator_origin: readNonEmptyString(urlsRaw, 'creator_origin', 'urls', errors),
      main_origin: readNonEmptyString(urlsRaw, 'main_origin', 'urls', errors),
      note_manager: readNonEmptyString(urlsRaw, 'note_manager', 'urls', errors),
      publish: readNonEmptyString(urlsRaw, 'publish', 'urls', errors),
    };
    Object.assign(urls, parsedUrls);
    for (const key of ['creator_origin', 'main_origin', 'note_manager', 'publish'] as const) {
      const value = parsedUrls[key];
      if (value === '') continue;
      const problem = httpsHostError(value, `urls.${key}`, BILIBILI_OFFICIAL_DOMAINS);
      if (problem) errors.push(problem);
    }
  }

  const apiRaw = raw.api_paths;
  const apiPaths: BilibiliRulePackApiPaths = { user_info: '', posted_notes: '', personal_info: '', comment_page: '' };
  if (!isRecord(apiRaw)) {
    errors.push('api_paths 必须是对象');
  } else {
    const parsedApi = {
      user_info: readNonEmptyString(apiRaw, 'user_info', 'api_paths', errors),
      posted_notes: readNonEmptyString(apiRaw, 'posted_notes', 'api_paths', errors),
      personal_info: readNonEmptyString(apiRaw, 'personal_info', 'api_paths', errors),
      comment_page: readNonEmptyString(apiRaw, 'comment_page', 'api_paths', errors),
    };
    Object.assign(apiPaths, parsedApi);
    for (const key of ['user_info', 'posted_notes', 'personal_info', 'comment_page'] as const) {
      const value = parsedApi[key];
      if (value === '') continue;
      if (!value.startsWith('/api/') || value.includes('..') || value.includes('://') || /\s/.test(value)) {
        errors.push(`api_paths.${key} 必须是合法的 /api/ 相对路径`);
      }
    }
  }

  const shareHosts = readStringArray(raw, 'share_hosts', 'rulepack', errors);
  const domains = readStringArray(raw, 'domains', 'rulepack', errors);
  for (const host of domains) {
    if (!BILIBILI_OFFICIAL_DOMAINS.includes(host.toLowerCase())) {
      errors.push(`domains ${host} 不在 Bilibili 官方白名单内`);
    }
  }

  const anchorsRaw = raw.anchors;
  const anchors: BilibiliRulePackAnchors = { account: '', title: '', editor: '', prefill: [] };
  if (!isRecord(anchorsRaw)) {
    errors.push('anchors 必须是对象');
  } else {
    Object.assign(anchors, {
      account: readNonEmptyString(anchorsRaw, 'account', 'anchors', errors),
      title: readNonEmptyString(anchorsRaw, 'title', 'anchors', errors),
      editor: readNonEmptyString(anchorsRaw, 'editor', 'anchors', errors),
      prefill: readStringArray(anchorsRaw, 'prefill', 'anchors', errors),
    });
  }

  const selectorsRaw = raw.selectors;
  const selectors: BilibiliRulePackSelectors = {
    note_card: '',
    note_card_covers: [],
    title: [],
    editor: [],
    tag_input: [],
    image_tab_container: '',
    shadow_save_host: '',
    shadow_save_button_class: '',
    draft_save_texts: [],
    image_tab_texts: [],
    tag_chips: '',
  };
  if (!isRecord(selectorsRaw)) {
    errors.push('selectors 必须是对象');
  } else {
    const parsedSelectors = {
      note_card: readNonEmptyString(selectorsRaw, 'note_card', 'selectors', errors),
      note_card_covers: readStringArray(selectorsRaw, 'note_card_covers', 'selectors', errors),
      title: readStringArray(selectorsRaw, 'title', 'selectors', errors),
      editor: readStringArray(selectorsRaw, 'editor', 'selectors', errors),
      tag_input: readStringArray(selectorsRaw, 'tag_input', 'selectors', errors),
      image_tab_container: readNonEmptyString(selectorsRaw, 'image_tab_container', 'selectors', errors),
      shadow_save_host: readNonEmptyString(selectorsRaw, 'shadow_save_host', 'selectors', errors),
      shadow_save_button_class: readNonEmptyString(selectorsRaw, 'shadow_save_button_class', 'selectors', errors),
      draft_save_texts: readStringArray(selectorsRaw, 'draft_save_texts', 'selectors', errors),
      image_tab_texts: readStringArray(selectorsRaw, 'image_tab_texts', 'selectors', errors),
      tag_chips: readNonEmptyString(selectorsRaw, 'tag_chips', 'selectors', errors),
    };
    Object.assign(selectors, parsedSelectors);
    // D-222：草稿保存文案一旦包含「发布」，规则包直接拒绝，绝不进入页面点击路径。
    if (parsedSelectors.draft_save_texts.some((text) => text.includes('发布'))) {
      errors.push('selectors.draft_save_texts 不得包含“发布”字样（D-222 红线）');
    }
  }

  const challengeRaw = raw.challenge;
  const challenge: {
    pause_on_challenge: boolean;
    submit_blocked: boolean;
    captcha_selectors: string[];
    handoff_text: string;
  } = {
    pause_on_challenge: false,
    submit_blocked: false,
    captcha_selectors: [],
    handoff_text: '',
  };
  if (!isRecord(challengeRaw)) {
    errors.push('challenge 必须是对象');
  } else {
    challenge.pause_on_challenge = challengeRaw.pause_on_challenge === true;
    challenge.submit_blocked = challengeRaw.submit_blocked === true;
    challenge.captcha_selectors = readStringArray(challengeRaw, 'captcha_selectors', 'challenge', errors);
    challenge.handoff_text = readNonEmptyString(challengeRaw, 'handoff_text', 'challenge', errors);
    if (!challenge.pause_on_challenge) errors.push('challenge.pause_on_challenge 必须为 true（遇验证码必须暂停交人工）');
    if (!challenge.submit_blocked) errors.push('challenge.submit_blocked 必须为 true（验证码态禁止提交）');
  }

  const readbackRaw = raw.readback;
  const readback: BilibiliRulePackReadback = {
    note_body_keys: [],
    comment_id_keys: [],
    comment_body_keys: [],
    comment_time_keys: [],
    bilibili_field_keys: { title: '', tid: '', copyright: '', tags: '', cover: '', description: '', dynamic_text: '' },
    observation_field_paths: { view_times: '', like_count: '', favorite_count: '', comment_count: '', share_times: '', coins: '', danmaku: '' },
  };
  if (!isRecord(readbackRaw)) {
    errors.push('readback 必须是对象');
  } else {
    const fieldKeysRaw = readbackRaw.bilibili_field_keys;
    if (!isRecord(fieldKeysRaw)) {
      errors.push('readback.bilibili_field_keys 必须是对象');
    } else {
      Object.assign(readback.bilibili_field_keys, {
        title: readNonEmptyString(fieldKeysRaw, 'title', 'readback.bilibili_field_keys', errors),
        tid: readNonEmptyString(fieldKeysRaw, 'tid', 'readback.bilibili_field_keys', errors),
        copyright: readNonEmptyString(fieldKeysRaw, 'copyright', 'readback.bilibili_field_keys', errors),
        tags: readNonEmptyString(fieldKeysRaw, 'tags', 'readback.bilibili_field_keys', errors),
        cover: readNonEmptyString(fieldKeysRaw, 'cover', 'readback.bilibili_field_keys', errors),
        description: readNonEmptyString(fieldKeysRaw, 'description', 'readback.bilibili_field_keys', errors),
        dynamic_text: readNonEmptyString(fieldKeysRaw, 'dynamic_text', 'readback.bilibili_field_keys', errors),
      });
    }
    const pathsRaw = readbackRaw.observation_field_paths;
    if (!isRecord(pathsRaw)) {
      errors.push('readback.observation_field_paths 必须是对象');
    } else {
      Object.assign(readback.observation_field_paths, {
        view_times: readNonEmptyString(pathsRaw, 'view_times', 'readback.observation_field_paths', errors),
        like_count: readNonEmptyString(pathsRaw, 'like_count', 'readback.observation_field_paths', errors),
        favorite_count: readNonEmptyString(pathsRaw, 'favorite_count', 'readback.observation_field_paths', errors),
        comment_count: readNonEmptyString(pathsRaw, 'comment_count', 'readback.observation_field_paths', errors),
        share_times: readNonEmptyString(pathsRaw, 'share_times', 'readback.observation_field_paths', errors),
        coins: readNonEmptyString(pathsRaw, 'coins', 'readback.observation_field_paths', errors),
        danmaku: readNonEmptyString(pathsRaw, 'danmaku', 'readback.observation_field_paths', errors),
      });
    }
    Object.assign(readback, {
      note_body_keys: readStringArray(readbackRaw, 'note_body_keys', 'readback', errors),
      comment_id_keys: readStringArray(readbackRaw, 'comment_id_keys', 'readback', errors),
      comment_body_keys: readStringArray(readbackRaw, 'comment_body_keys', 'readback', errors),
      comment_time_keys: readStringArray(readbackRaw, 'comment_time_keys', 'readback', errors),
    });
  }

  if (errors.length > 0) return { ok: false, reason: errors.join('；') };

  const pack: BilibiliRulePack = {
    schema_version: 1,
    platform: 'bilibili',
    adapter_version: adapterVersion,
    publish_adapter_version: publishAdapterVersion,
    mapping_version: mappingVersion as number,
    updated_at: updatedAt,
    urls,
    api_paths: apiPaths,
    share_hosts: shareHosts,
    domains,
    anchors,
    selectors,
    challenge,
    readback,
  };
  return { ok: true, pack: deepFreeze(pack) };
}

function defaultPackPath(): string {
  return join(__dirname, '..', 'platforms', 'rules', 'bilibili.default.json');
}

let cachedPack: BilibiliRulePack | null = null;

// loadDefaultBilibiliRulePack 读取随包发布的内置规则包；内置资产损坏属于构建缺陷，显式失败。
export function loadDefaultBilibiliRulePack(): BilibiliRulePack {
  if (cachedPack) return cachedPack;
  let text: string;
  try {
    text = readFileSync(defaultPackPath(), 'utf8');
  } catch (error) {
    throw new Error(`内置 Bilibili 规则包无法读取：${defaultPackPath()}（${messageOf(error)}）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`内置 Bilibili 规则包不是合法 JSON：${messageOf(error)}`);
  }
  const validated = validateBilibiliRulePack(parsed);
  if (!validated.ok) throw new Error(`内置 Bilibili 规则包校验失败：${validated.reason}`);
  cachedPack = validated.pack;
  return cachedPack;
}

export function getBilibiliRulePack(): BilibiliRulePack {
  return loadDefaultBilibiliRulePack();
}

// detectChallenge 是页面端口可选的扩展能力：检测到验证码/风控弹窗时返回 true。
// 生产实现走 chrome-shim 注入；单测可注入桩实现。
export interface BilibiliChallengePort {
  detectChallenge?: () => Promise<boolean>;
}

export function createBilibiliPublishAdapter(
  page: PublishPagePort,
  policy?: BrowserPolicyGate,
  rulePack: BilibiliRulePack = getBilibiliRulePack()
): PublishExecutor {
  const base = createDesktopPublishAdapter({
    platform: 'bilibili',
    version: rulePack.publish_adapter_version,
    anchors: {
      account: rulePack.anchors.account,
      title: rulePack.anchors.title,
      editor: rulePack.anchors.editor,
      prefill: [...rulePack.anchors.prefill],
    },
    page,
    url: rulePack.urls.publish,
    policy,
    // D-222：填写并回读通过后只保存草稿；投稿按钮必须由人工在创作中心点击。
    saveDraftAfterReadback: true,
  });

  const challengePage = page as PublishPagePort & BilibiliChallengePort;

  async function challengeHandoff(): Promise<PublishFillResult | null> {
    if (!challengePage.detectChallenge) return null;
    const blocked = await challengePage.detectChallenge();
    if (!blocked) return null;
    // 遇验证码：暂停自动流程，交人工完成验证；不绕过、不自动打码。
    return {
      state: 'awaiting_user',
      evidence: {
        platform: 'bilibili',
        adapter_version: rulePack.publish_adapter_version,
        challenge_handoff: true,
      },
      errorCode: 'challenge_handoff_required',
      errorMessage: rulePack.challenge.handoff_text,
    };
  }

  return {
    platform: 'bilibili',
    name: 'bilibili-desktop',
    version: base.version,
    preflight: base.preflight,
    fill: async (req: PublishFillRequest) => {
      const blocked = await challengeHandoff();
      if (blocked) return blocked;
      return base.fill(req);
    },
    readback: async (req: PublishFillRequest) => {
      const blocked = await challengeHandoff();
      if (blocked) return blocked;
      return base.readback(req);
    },
    // 红线：OPS 不代点 B站投稿；历史 submit 意图也必须拒绝。
    submit: async () => {
      throw new PublishExecutorError(
        'direct_submit_not_supported',
        'Bilibili 不允许由 OPS 直接点击投稿；请保存草稿后由人工在创作中心发布'
      );
    },
  };
}
