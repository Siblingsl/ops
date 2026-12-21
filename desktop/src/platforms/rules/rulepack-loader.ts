// C-04 UC-04-5：通用 PlatformRulePack 接口与加载器。
//
// 与仅服务 xhs 的既有 loader.ts 并行：本模块按 platform 加载规则包，
// 结构/类型/安全校验即 JSON schema 校验（契约见同目录 rulepack.schema.json），
// 校验失败或适配器/映射版本变化时产生单版本熔断信号 `platform_schema_changed`，
// 回落手动发布包兜底。本模块不内置任何平台私密规则；内置包仅在随包发布的
// `<platform>.default.json` 存在时读取。
//
// 本模块只读本地文件、不发请求、不接触页面，可在主进程与单测中直接使用。

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const RULE_PACK_SCHEMA_VERSION = 1

export type RulePackChannel = 'api' | 'desktop' | 'manual'

export interface RulePackUrls {
  readonly creator_origin: string
  readonly main_origin: string
  readonly note_manager: string
  readonly publish: string
}

export interface RulePackApiPaths {
  readonly user_info: string
  readonly posted_notes: string
  readonly personal_info: string
  readonly comment_page: string
}

export interface RulePackAnchors {
  readonly account: string
  readonly title: string
  readonly editor: string
  readonly prefill: ReadonlyArray<string>
}

export interface RulePackSelectors {
  readonly note_card: string
  readonly note_card_covers: ReadonlyArray<string>
  readonly title: ReadonlyArray<string>
  readonly editor: ReadonlyArray<string>
  readonly tag_input: ReadonlyArray<string>
  readonly image_tab_container: string
  readonly shadow_save_host: string
  readonly shadow_save_button_class: string
  readonly draft_save_texts: ReadonlyArray<string>
  readonly image_tab_texts: ReadonlyArray<string>
  readonly tag_chips: string
}

export interface RulePackObservationFieldPaths {
  readonly view_times: string
  readonly like_count: string
  readonly favorite_count: string
  readonly comment_count: string
  readonly share_times: string
}

export interface RulePackReadback {
  readonly note_body_keys: ReadonlyArray<string>
  readonly comment_id_keys: ReadonlyArray<string>
  readonly comment_body_keys: ReadonlyArray<string>
  readonly comment_time_keys: ReadonlyArray<string>
  readonly observation_field_paths: RulePackObservationFieldPaths
}

export interface PlatformRulePack {
  readonly schema_version: typeof RULE_PACK_SCHEMA_VERSION
  readonly platform: string
  readonly adapter_version: string
  readonly publish_adapter_version: string
  readonly mapping_version: number
  readonly updated_at: string
  readonly urls: RulePackUrls
  readonly api_paths: RulePackApiPaths
  readonly share_hosts: ReadonlyArray<string>
  readonly anchors: RulePackAnchors
  readonly selectors: RulePackSelectors
  readonly readback: RulePackReadback
}

// RulePackBreakerSignal 是单版本熔断信号：适配器或映射版本变化、规则包校验失败时触发，
// 上层据此切换 manual 发布包兜底，不在旧版本上继续自动填写。
export interface RulePackBreakerSignal {
  readonly signal: 'platform_schema_changed'
  readonly platform: string
  readonly reason: string
  readonly adapter_version?: string
  readonly mapping_version?: number
}

export interface RulePackLoadOptions {
  readonly cachePath?: string
  readonly overrideDir?: string
  readonly onBreaker?: (signal: RulePackBreakerSignal) => void
}

export type RulePackLoadResult = {
  readonly pack: PlatformRulePack | null
  readonly source: 'cache' | 'default' | 'none'
  readonly cachePath?: string
  readonly fallbackReason?: string
  readonly breaker?: RulePackBreakerSignal
}

export type RulePackValidationResult =
  | { readonly ok: true; readonly pack: PlatformRulePack }
  | { readonly ok: false; readonly reason: string }

// MAX_CACHE_BYTES 与既有 xhs loader 口径一致：正常规则包不足 10 KiB，超过 256 KiB 视为异常输入。
const MAX_CACHE_BYTES = 256 * 1024

interface PlatformHostProfile {
  readonly origins: ReadonlyArray<string>
  readonly shareHosts: ReadonlyArray<string>
}

// 平台域名白名单注册表（C-04 UC-04-5）。planned 平台在 C-05/06/07 开放前不登记轮廓，
// 加载器对未登记平台直接拒绝热更新包，避免把不可信选择器注入页面。
const PLATFORM_HOST_PROFILES: Record<string, PlatformHostProfile> = {
  xhs: {
    origins: ['xiaohongshu.com', '*.xiaohongshu.com'],
    shareHosts: ['xiaohongshu.com', 'www.xiaohongshu.com', 'xhslink.com'],
  },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readNonEmptyString(source: Record<string, unknown>, key: string, path: string, errors: string[]): string {
  const value = source[key]
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${path}.${key} 必须是非空字符串`)
    return ''
  }
  return value
}

function readStringArray(source: Record<string, unknown>, key: string, path: string, errors: string[]): string[] {
  const value = source[key]
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${path}.${key} 必须是非空字符串数组`)
    return []
  }
  const out: string[] = []
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || item.trim() === '') {
      errors.push(`${path}.${key}[${index}] 必须是非空字符串`)
      continue
    }
    out.push(item)
  }
  return out
}

function hostAllowed(host: string, allowed: ReadonlyArray<string>): boolean {
  return allowed.some((pattern) => pattern === host || (pattern.startsWith('*.') && host.endsWith(pattern.slice(1))))
}

function httpsHostError(value: string, label: string, origins: ReadonlyArray<string>): string | null {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return `${label} 不是合法 URL`
  }
  if (parsed.protocol !== 'https:') {
    return `${label} 必须使用 https`
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return `${label} 不允许携带账号密码`
  }
  const host = parsed.hostname.toLowerCase()
  if (!hostAllowed(host, origins)) {
    return `${label} 域名不在平台白名单内`
  }
  return null
}

function shareHostError(value: string, label: string, shareHosts: ReadonlyArray<string>): string | null {
  if (/\s/.test(value) || value === '') return `${label} 不是合法域名`
  const host = value.toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/.test(host)) {
    return `${label} 不是合法域名`
  }
  if (!hostAllowed(host, shareHosts)) {
    return `${label} 域名不在平台分享白名单内`
  }
  return null
}

function apiPathError(value: string, label: string): string | null {
  if (!value.startsWith('/api/')) return `${label} 必须以 /api/ 开头`
  if (value.includes('..')) return `${label} 不允许包含 ..`
  if (value.includes('://')) return `${label} 不允许包含绝对地址`
  if (/\s/.test(value)) return `${label} 不允许包含空白字符`
  return null
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (child !== null && typeof child === 'object') deepFreeze(child)
  }
  return value
}

// validateRulePack 是纯函数：只做结构/类型/安全校验，不读文件、不抛异常。
// 返回的 pack 已深度冻结，防止运行期被意外改写。
export function validateRulePack(platform: string, raw: unknown): RulePackValidationResult {
  const profile = PLATFORM_HOST_PROFILES[platform]
  if (!profile) {
    return { ok: false, reason: `平台 ${platform} 尚未登记 RulePack 域名轮廓（platform_profile_unregistered）` }
  }
  if (!isRecord(raw)) return { ok: false, reason: '规则包必须是 JSON 对象' }
  const errors: string[] = []

  if (raw.schema_version !== RULE_PACK_SCHEMA_VERSION) errors.push('schema_version 必须为 1')
  if (raw.platform !== platform) errors.push(`platform 必须为 ${platform}`)
  const adapterVersion = readNonEmptyString(raw, 'adapter_version', 'rulepack', errors)
  const publishAdapterVersion = readNonEmptyString(raw, 'publish_adapter_version', 'rulepack', errors)
  const mappingVersion = raw.mapping_version
  if (typeof mappingVersion !== 'number' || !Number.isInteger(mappingVersion) || mappingVersion <= 0) {
    errors.push('mapping_version 必须为正整数')
  }
  const updatedAt = readNonEmptyString(raw, 'updated_at', 'rulepack', errors)
  if (updatedAt !== '' && Number.isNaN(Date.parse(updatedAt))) {
    errors.push('updated_at 必须是可解析的有效日期')
  }

  const urlsRaw = raw.urls
  const urls: RulePackUrls = { creator_origin: '', main_origin: '', note_manager: '', publish: '' }
  if (!isRecord(urlsRaw)) {
    errors.push('urls 必须是对象')
  } else {
    const parsedUrls = {
      creator_origin: readNonEmptyString(urlsRaw, 'creator_origin', 'urls', errors),
      main_origin: readNonEmptyString(urlsRaw, 'main_origin', 'urls', errors),
      note_manager: readNonEmptyString(urlsRaw, 'note_manager', 'urls', errors),
      publish: readNonEmptyString(urlsRaw, 'publish', 'urls', errors),
    }
    Object.assign(urls, parsedUrls)
    for (const key of ['creator_origin', 'main_origin', 'note_manager', 'publish'] as const) {
      const value = parsedUrls[key]
      if (value === '') continue
      const problem = httpsHostError(value, `urls.${key}`, profile.origins)
      if (problem) errors.push(problem)
    }
  }

  const apiRaw = raw.api_paths
  const apiPaths: RulePackApiPaths = { user_info: '', posted_notes: '', personal_info: '', comment_page: '' }
  if (!isRecord(apiRaw)) {
    errors.push('api_paths 必须是对象')
  } else {
    const parsedApi = {
      user_info: readNonEmptyString(apiRaw, 'user_info', 'api_paths', errors),
      posted_notes: readNonEmptyString(apiRaw, 'posted_notes', 'api_paths', errors),
      personal_info: readNonEmptyString(apiRaw, 'personal_info', 'api_paths', errors),
      comment_page: readNonEmptyString(apiRaw, 'comment_page', 'api_paths', errors),
    }
    Object.assign(apiPaths, parsedApi)
    for (const key of ['user_info', 'posted_notes', 'personal_info', 'comment_page'] as const) {
      const value = parsedApi[key]
      if (value === '') continue
      const problem = apiPathError(value, `api_paths.${key}`)
      if (problem) errors.push(problem)
    }
  }

  const shareHosts = readStringArray(raw, 'share_hosts', 'rulepack', errors)
  for (const [index, host] of shareHosts.entries()) {
    const problem = shareHostError(host, `share_hosts[${index}]`, profile.shareHosts)
    if (problem) errors.push(problem)
  }

  const anchorsRaw = raw.anchors
  const anchors: RulePackAnchors = { account: '', title: '', editor: '', prefill: [] }
  if (!isRecord(anchorsRaw)) {
    errors.push('anchors 必须是对象')
  } else {
    Object.assign(anchors, {
      account: readNonEmptyString(anchorsRaw, 'account', 'anchors', errors),
      title: readNonEmptyString(anchorsRaw, 'title', 'anchors', errors),
      editor: readNonEmptyString(anchorsRaw, 'editor', 'anchors', errors),
      prefill: readStringArray(anchorsRaw, 'prefill', 'anchors', errors),
    })
  }

  const selectorsRaw = raw.selectors
  const selectors: RulePackSelectors = {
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
  }
  if (!isRecord(selectorsRaw)) {
    errors.push('selectors 必须是对象')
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
    }
    Object.assign(selectors, parsedSelectors)
    // D-222：任何草稿保存文案一旦包含「发布」，规则包直接拒绝，绝不进入页面点击路径。
    if (parsedSelectors.draft_save_texts.some((text) => text.includes('发布'))) {
      errors.push('selectors.draft_save_texts 不得包含“发布”字样（D-222 红线）')
    }
  }

  const readbackRaw = raw.readback
  const readback: RulePackReadback = {
    note_body_keys: [],
    comment_id_keys: [],
    comment_body_keys: [],
    comment_time_keys: [],
    observation_field_paths: { view_times: '', like_count: '', favorite_count: '', comment_count: '', share_times: '' },
  }
  if (!isRecord(readbackRaw)) {
    errors.push('readback 必须是对象')
  } else {
    const noteBodyKeys = readStringArray(readbackRaw, 'note_body_keys', 'readback', errors)
    const commentIdKeys = readStringArray(readbackRaw, 'comment_id_keys', 'readback', errors)
    const commentBodyKeys = readStringArray(readbackRaw, 'comment_body_keys', 'readback', errors)
    const commentTimeKeys = readStringArray(readbackRaw, 'comment_time_keys', 'readback', errors)
    const fieldPathsRaw = readbackRaw.observation_field_paths
    const fieldPaths: RulePackObservationFieldPaths = { view_times: '', like_count: '', favorite_count: '', comment_count: '', share_times: '' }
    if (!isRecord(fieldPathsRaw)) {
      errors.push('readback.observation_field_paths 必须是对象')
    } else {
      Object.assign(fieldPaths, {
        view_times: readNonEmptyString(fieldPathsRaw, 'view_times', 'readback.observation_field_paths', errors),
        like_count: readNonEmptyString(fieldPathsRaw, 'like_count', 'readback.observation_field_paths', errors),
        favorite_count: readNonEmptyString(fieldPathsRaw, 'favorite_count', 'readback.observation_field_paths', errors),
        comment_count: readNonEmptyString(fieldPathsRaw, 'comment_count', 'readback.observation_field_paths', errors),
        share_times: readNonEmptyString(fieldPathsRaw, 'share_times', 'readback.observation_field_paths', errors),
      })
    }
    Object.assign(readback, {
      note_body_keys: noteBodyKeys,
      comment_id_keys: commentIdKeys,
      comment_body_keys: commentBodyKeys,
      comment_time_keys: commentTimeKeys,
      observation_field_paths: fieldPaths,
    })
  }

  if (errors.length > 0) return { ok: false, reason: errors.join('；') }

  const pack: PlatformRulePack = {
    schema_version: RULE_PACK_SCHEMA_VERSION,
    platform,
    adapter_version: adapterVersion,
    publish_adapter_version: publishAdapterVersion,
    mapping_version: mappingVersion as number,
    updated_at: updatedAt,
    urls,
    api_paths: apiPaths,
    share_hosts: shareHosts,
    anchors,
    selectors,
    readback,
  }
  return { ok: true, pack: deepFreeze(pack) }
}

// defaultRulePackPath 返回随包发布的内置规则包路径；文件不存在时加载器回落到 none。
export function defaultRulePackPath(platform: string): string {
  return join(__dirname, `${platform}.default.json`)
}

function resolveCachePath(platform: string, options: RulePackLoadOptions): string | null {
  const explicit = typeof options.cachePath === 'string' ? options.cachePath.trim() : ''
  if (explicit !== '') return explicit
  const overrideDir = typeof options.overrideDir === 'string' ? options.overrideDir.trim() : ''
  if (overrideDir !== '') return join(overrideDir, `${platform}.json`)
  return null
}

function loadBuiltinPack(platform: string): PlatformRulePack | null {
  const file = defaultRulePackPath(platform)
  if (!existsSync(file)) return null
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const validated = validateRulePack(platform, parsed)
  return validated.ok ? validated.pack : null
}

// evaluateRulePackBreaker 对比已落账的适配器/映射版本与当前规则包：任一变化即返回
// platform_schema_changed 熔断信号；一致时返回 null。
export function evaluateRulePackBreaker(
  platform: string,
  storedAdapterVersion: string,
  storedMappingVersion: number,
  current: PlatformRulePack
): RulePackBreakerSignal | null {
  if (storedAdapterVersion !== '' && storedAdapterVersion !== current.adapter_version) {
    return {
      signal: 'platform_schema_changed',
      platform,
      reason: 'adapter_version_changed',
      adapter_version: current.adapter_version,
      mapping_version: current.mapping_version,
    }
  }
  if (storedMappingVersion !== 0 && storedMappingVersion !== current.mapping_version) {
    return {
      signal: 'platform_schema_changed',
      platform,
      reason: 'mapping_version_changed',
      adapter_version: current.adapter_version,
      mapping_version: current.mapping_version,
    }
  }
  return null
}

// loadRulePack 按显式缓存 → 覆盖目录 → 内置包的优先级读取规则。
// 所有失败路径只回落、不抛出；未登记平台或无内置包时返回 source=none 并给出熔断原因。
export function loadRulePack(platform: string, options: RulePackLoadOptions = {}): RulePackLoadResult {
  const builtin = loadBuiltinPack(platform)
  const cachePath = resolveCachePath(platform, options)

  const breakerFor = (reason: string, pack: PlatformRulePack | null): RulePackBreakerSignal => ({
    signal: 'platform_schema_changed',
    platform,
    reason,
    adapter_version: pack?.adapter_version,
    mapping_version: pack?.mapping_version,
  })

  const fallback = (reason: string, pack: PlatformRulePack | null): RulePackLoadResult => {
    const breaker = breakerFor(reason, pack)
    try {
      options.onBreaker?.(breaker)
    } catch {
      // 回调自身异常不得影响安全回落。
    }
    return { pack, source: pack === builtin && builtin !== null ? 'default' : 'none', fallbackReason: reason, breaker }
  }

  if (cachePath === null) {
    if (builtin !== null) return { pack: builtin, source: 'default' }
    const breaker = breakerFor('rulepack_not_builtin', null)
    try {
      options.onBreaker?.(breaker)
    } catch {
      // 忽略回调异常。
    }
    return { pack: null, source: 'none', fallbackReason: '该平台尚未内置规则包', breaker }
  }

  let size = 0
  try {
    const stat = statSync(cachePath)
    if (!stat.isFile()) return fallback('cache_not_a_file', builtin)
    size = stat.size
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      if (builtin !== null) return { pack: builtin, source: 'default' }
      return fallback('rulepack_not_builtin', null)
    }
    return fallback(`cache_read_failed: ${messageOf(error)}`, builtin)
  }
  if (size > MAX_CACHE_BYTES) {
    return fallback(`cache_too_large: ${size} > ${MAX_CACHE_BYTES} bytes`, builtin)
  }

  let text: string
  try {
    text = readFileSync(cachePath, 'utf8')
  } catch (error) {
    return fallback(`cache_read_failed: ${messageOf(error)}`, builtin)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return fallback(`cache_json_invalid: ${messageOf(error)}`, builtin)
  }
  const validated = validateRulePack(platform, parsed)
  if (!validated.ok) {
    return fallback(`cache_validation_failed: ${validated.reason}`, builtin)
  }
  return { pack: validated.pack, source: 'cache', cachePath }
}
