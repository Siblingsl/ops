/**
 * shared/browser-tools.ts
 *
 * AI 浏览器窗口受控语义工具契约（docs/50 §7.1–§7.7、§14.3；BW-03 冻结起点）。
 *
 * 约束（与 docs/50 §7.1 同源）：
 * - 只有 bwin_* 语义工具；无任意脚本 / 任意 CDP 方法 / 凭据字段；
 * - 每个工具参数 schema 为严格白名单（additionalProperties:false）；
 * - classifyWindowAction() 为纯函数，服务端 Go 移植与桌面二次校验必须使用同一规则表；
 * - 本文件无运行时副作用、无 Node 专属导入、无宽泛类型兜底；仅 type 引用 browser-window.ts。
 */

import type { GateLevel } from './browser-window'

// ============================================================================
// 1. 工具名、中文步骤标题、静态闸门表（docs/50 §7.2）
// ============================================================================

export const WINDOW_TOOL_NAMES = [
  'bwin_list',
  'bwin_ask_window',
  'bwin_launch',
  'bwin_batch_launch',
  'bwin_stop',
  'bwin_arrange',
  'bwin_tabs',
  'bwin_snapshot',
  'bwin_screenshot',
  'bwin_compare_snapshots',
  'bwin_wait_for',
  'bwin_navigate',
  'bwin_scroll',
  'bwin_hover',
  'bwin_click',
  'bwin_type',
  'bwin_select_option',
  'bwin_press_key',
  'bwin_handle_dialog',
  'bwin_upload',
  'bwin_save_memory',
  'bwin_run_steps',
  'bwin_batch_dispatch',
  'bwin_autofill_login',
  'bwin_fill_totp',
  'bwin_request_human_takeover',
  'bwin_read_memory',
] as const

export type WindowToolName = (typeof WINDOW_TOOL_NAMES)[number]

/** 模型可见工具的中文步骤标题（逐项对齐 docs/50 §7.2 表）。 */
export const WINDOW_TOOL_TITLES: Record<WindowToolName, string> = {
  bwin_list: '查看浏览器窗口',
  bwin_ask_window: '选择要操作的窗口',
  bwin_launch: '启动窗口',
  bwin_batch_launch: '启动窗口',
  bwin_stop: '停止窗口',
  bwin_arrange: '排列窗口',
  bwin_tabs: '查看页签',
  bwin_snapshot: '观察页面',
  bwin_screenshot: '截取窗口画面',
  bwin_compare_snapshots: '对比多窗口快照',
  bwin_wait_for: '等待页面条件',
  bwin_navigate: '打开页面',
  bwin_scroll: '滚动页面',
  bwin_hover: '悬停元素',
  bwin_click: '点击元素',
  bwin_type: '填写文本',
  bwin_select_option: '选择下拉项',
  bwin_press_key: '按键',
  bwin_handle_dialog: '处理弹窗',
  bwin_upload: '上传文件',
  bwin_save_memory: '保存窗口记忆',
  bwin_run_steps: '执行窗口步骤',
  bwin_batch_dispatch: '多窗口并发执行',
  bwin_autofill_login: '填充登录信息',
  bwin_fill_totp: '填充动态验证码',
  bwin_request_human_takeover: '请求人工接管',
  bwin_read_memory: '读取窗口记忆',
}

export type WindowToolStaticGate =
  | 'L0'
  | 'L1'
  | 'L2'
  | 'L2_CRED'
  | 'L3'
  | 'picker'
  | 'takeover'
  | 'dynamic'

/** 工具 → 基础闸门级别（静态表；bwin_tabs 的 close、click 词表、press_key Enter 等由分类器动态升档）。 */
export const WINDOW_TOOL_GATE_LEVELS: Record<WindowToolName, WindowToolStaticGate> = {
  bwin_list: 'L0',
  bwin_ask_window: 'picker',
  bwin_launch: 'L0',
  bwin_batch_launch: 'L0',
  bwin_stop: 'L2',
  bwin_arrange: 'L0',
  bwin_tabs: 'L0',
  bwin_snapshot: 'L0',
  bwin_screenshot: 'L0',
  bwin_compare_snapshots: 'L0',
  bwin_wait_for: 'L0',
  bwin_navigate: 'L0',
  bwin_scroll: 'L0',
  bwin_hover: 'L0',
  bwin_click: 'L1',
  bwin_type: 'L1',
  bwin_select_option: 'L1',
  bwin_press_key: 'L1',
  bwin_handle_dialog: 'L1',
  bwin_upload: 'L1',
  bwin_save_memory: 'L1',
  bwin_run_steps: 'dynamic',
  bwin_batch_dispatch: 'dynamic',
  bwin_autofill_login: 'L2_CRED',
  bwin_fill_totp: 'L2_CRED',
  bwin_request_human_takeover: 'takeover',
  bwin_read_memory: 'L0',
}

// ============================================================================
// 2. 词表与 URL 例外表（docs/50 §7.6；冻结，服务端/桌面同表）
// ============================================================================

/** 外部发布/提交/发送词表：命中且外部性成立 → L3（开关 B 关转人工交接）。 */
export const EXTERNAL_PUBLISH_WORDS = [
  '发布',
  '投稿',
  '发表',
  '提交',
  '发送',
  '发布笔记',
  '立即发布',
  '确认发布',
  '支付',
  '下单',
  '购买',
] as const

/** 本地高危词表：命中 → L2 本地确认。 */
export const LOCAL_HIGH_RISK_WORDS = [
  '删除',
  '注销',
  '退出登录',
  '停用',
  '解绑',
  '保存草稿',
  '停止',
] as const

/** 只读工具（讨论/计划模式也允许；tabs 仅 action=list 时只读）。 */
export const READONLY_WINDOW_TOOLS = [
  'bwin_list',
  'bwin_snapshot',
  'bwin_screenshot',
  'bwin_compare_snapshots',
  'bwin_wait_for',
  'bwin_read_memory',
] as const

/** 导航类 L0* 工具：窗口须本轮 pinned/touched/runApproved，否则升 L1。 */
export const NAVIGATION_WINDOW_TOOLS = ['bwin_navigate', 'bwin_scroll', 'bwin_hover'] as const

/** 本地测试地址例外：about:blank / localhost / 127.0.0.1（发布词不按 L3 外部发布处理）。 */
export function isLocalExceptionUrl(raw: string | null | undefined): boolean {
  if (!raw) return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (/^about:blank(?:[?#].*)?$/i.test(trimmed)) return true
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

function lowerIncludesWord(value: string, words: readonly string[]): string | null {
  const normalized = value.toLowerCase()
  for (const word of words) {
    if (normalized.includes(word.toLowerCase())) return word
  }
  return null
}

/** 在给定文本中匹配发布词（忽略大小写与零宽字符）。 */
export function matchExternalPublishWord(text: string): string | null {
  return lowerIncludesWord(stripZeroWidth(text), EXTERNAL_PUBLISH_WORDS)
}

/** 在给定文本中匹配本地高危词。 */
export function matchLocalHighRiskWord(text: string): string | null {
  return lowerIncludesWord(stripZeroWidth(text), LOCAL_HIGH_RISK_WORDS)
}

function stripZeroWidth(text: string): string {
  return text.replace(/[\u200b-\u200d\ufeff]/g, '')
}

// ============================================================================
// 3. 工具 JSON Schema（draft-07 子集；严格白名单 additionalProperties:false）
// ============================================================================

export type WindowJsonSchemaType = 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean' | 'null'

export interface WindowJsonSchema {
  $schema?: string
  title?: string
  type?: WindowJsonSchemaType | WindowJsonSchemaType[]
  properties?: Record<string, WindowJsonSchema>
  required?: string[]
  additionalProperties?: boolean
  enum?: (string | number | boolean | null)[]
  const?: string | number | boolean | null
  items?: WindowJsonSchema
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  default?: string | number | boolean | null
  anyOf?: WindowJsonSchema[]
  oneOf?: WindowJsonSchema[]
  minProperties?: number
}

const JSON_SCHEMA_DRAFT_07 = 'http://json-schema.org/draft-07/schema#'

function objectSchema(
  properties: Record<string, WindowJsonSchema>,
  required: string[],
  extra?: Partial<WindowJsonSchema>,
): WindowJsonSchema {
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
    ...extra,
  }
}

function withMeta(properties: Record<string, WindowJsonSchema>, required: string[], extra?: Partial<WindowJsonSchema>): WindowJsonSchema {
  const schema = objectSchema(properties, required, extra)
  schema.$schema = JSON_SCHEMA_DRAFT_07
  return schema
}

const UUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
const URL_PATTERN = '^(https?://|about:blank$)'

const UUID_SCHEMA: WindowJsonSchema = { type: 'string', pattern: UUID_PATTERN }
const TAB_ID_SCHEMA: WindowJsonSchema = { type: 'string', minLength: 1, maxLength: 80 }
const WINDOW_ID_SCHEMA: WindowJsonSchema = { ...UUID_SCHEMA }
const URL_SCHEMA: WindowJsonSchema = { type: 'string', minLength: 1, maxLength: 2048, pattern: URL_PATTERN }
const MODIFIERS_SCHEMA: WindowJsonSchema = {
  type: 'array',
  items: { type: 'string', enum: ['Control', 'Shift', 'Alt', 'Meta'] },
  maxItems: 4,
  uniqueItems: true,
}
const INPUT_MODE_SCHEMA: WindowJsonSchema = { type: 'string', enum: ['auto', 'human', 'fast'], default: 'auto' }
const PURPOSE_SCHEMA: WindowJsonSchema = { type: 'string', enum: ['normal', 'publish_or_submit'], default: 'normal' }
const TARGET_BASIC_SCHEMA: WindowJsonSchema = objectSchema(
  {
    ref: { type: 'string', minLength: 1, maxLength: 160 },
    selector: { type: 'string', minLength: 1, maxLength: 300 },
  },
  [],
  { anyOf: [{ required: ['ref'] }, { required: ['selector'] }] },
)
const CLICK_TARGET_SCHEMA: WindowJsonSchema = objectSchema(
  {
    ref: { type: 'string', minLength: 1, maxLength: 160 },
    selector: { type: 'string', minLength: 1, maxLength: 300 },
    text: { type: 'string', minLength: 1, maxLength: 80 },
    x: { type: 'number', minimum: 0, maximum: 10000 },
    y: { type: 'number', minimum: 0, maximum: 10000 },
  },
  [],
  {
    anyOf: [
      { required: ['ref'] },
      { required: ['selector'] },
      { required: ['text'] },
      { required: ['x', 'y'] },
    ],
  },
)
const STEP_TARGET_SCHEMA: WindowJsonSchema = objectSchema(
  {
    loc: { type: 'string', minLength: 1, maxLength: 300 },
    ref: { type: 'string', minLength: 1, maxLength: 160 },
    selector: { type: 'string', minLength: 1, maxLength: 300 },
    text: { type: 'string', minLength: 1, maxLength: 80 },
  },
  [],
  { anyOf: [{ required: ['loc'] }, { required: ['ref'] }, { required: ['selector'] }, { required: ['text'] }] },
)

const RUN_STEP_SCHEMA: WindowJsonSchema = objectSchema(
  {
    action: {
      type: 'string',
      enum: [
        'open_or_reuse_tab',
        'snapshot_text',
        'fill',
        'select_option',
        'click',
        'press',
        'hover',
        'scroll',
        'wait_for',
        'sleep',
      ],
    },
    url: URL_SCHEMA,
    scope: { type: 'string', enum: ['viewport', 'all'] },
    target: STEP_TARGET_SCHEMA,
    text: { type: 'string', maxLength: 2000 },
    clear: { type: 'boolean' },
    input_mode: INPUT_MODE_SCHEMA,
    value: { type: 'string', maxLength: 300 },
    label: { type: 'string', maxLength: 300 },
    purpose: PURPOSE_SCHEMA,
    key: { type: 'string', minLength: 1, maxLength: 32 },
    is_submit: { type: 'boolean' },
    direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
    amount: {
      oneOf: [
        { type: 'string', enum: ['auto'] },
        { type: 'integer', minimum: 1, maximum: 5 },
      ],
    },
    condition: { type: 'string', enum: ['selector', 'text', 'url_contains', 'load_state', 'network_idle'] },
    timeout_ms: { type: 'integer', minimum: 1000, maximum: 30000 },
    ms: { type: 'integer', minimum: 0, maximum: 30000 },
  },
  ['action'],
)

const BATCH_TASK_SCHEMA: WindowJsonSchema = objectSchema(
  {
    window_id: WINDOW_ID_SCHEMA,
    url: URL_SCHEMA,
    input_mode: INPUT_MODE_SCHEMA,
    purpose: PURPOSE_SCHEMA,
    steps: { type: 'array', items: RUN_STEP_SCHEMA, minItems: 1, maxItems: 20 },
  },
  ['window_id', 'steps'],
)

/** 27 个 bwin_* 工具的完整参数 JSON Schema（严格 additionalProperties:false）。 */
export const WINDOW_TOOL_SCHEMAS: Record<WindowToolName, WindowJsonSchema> = {
  bwin_list: withMeta(
    {
      status: { type: 'string', enum: ['running', 'stopped', 'all'], default: 'all' },
      limit: { type: 'integer', minimum: 1, maximum: 30, default: 12 },
    },
    [],
  ),
  bwin_ask_window: withMeta(
    {
      question: { type: 'string', minLength: 1, maxLength: 200 },
      window_ids: { type: 'array', items: UUID_SCHEMA, minItems: 1, maxItems: 20, uniqueItems: true },
      allow_multiple: { type: 'boolean' },
    },
    ['question'],
  ),
  bwin_launch: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      background: { type: 'boolean', const: true },
    },
    ['window_id'],
  ),
  bwin_batch_launch: withMeta(
    {
      window_ids: { type: 'array', items: UUID_SCHEMA, minItems: 1, maxItems: 6, uniqueItems: true },
      arrange_layout: { type: 'string', enum: ['none', 'grid', 'horizontal', 'cascade'], default: 'none' },
    },
    ['window_ids'],
  ),
  bwin_stop: withMeta({ window_id: WINDOW_ID_SCHEMA }, ['window_id']),
  bwin_arrange: withMeta(
    {
      window_ids: { type: 'array', items: UUID_SCHEMA, minItems: 1, maxItems: 20, uniqueItems: true },
      layout: { type: 'string', enum: ['grid', 'horizontal', 'cascade'] },
    },
    ['layout'],
  ),
  bwin_tabs: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      action: { type: 'string', enum: ['list', 'new', 'activate', 'close', 'reload', 'back', 'forward'] },
      tab_id: TAB_ID_SCHEMA,
      url: URL_SCHEMA,
    },
    ['window_id', 'action'],
  ),
  bwin_snapshot: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      scope: { type: 'string', enum: ['viewport', 'all'], default: 'viewport' },
      text_offset: { type: 'integer', minimum: 0, default: 0 },
      include_text: { type: 'boolean', default: true },
      include_elements: { type: 'boolean', default: true },
      max_elements: { type: 'integer', minimum: 1, maximum: 120, default: 120 },
      fields: {
        type: 'array',
        items: { type: 'string', enum: ['role', 'name', 'text', 'value', 'state', 'rect'] },
        maxItems: 6,
        uniqueItems: true,
      },
    },
    ['window_id'],
  ),
  bwin_screenshot: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      full_page: { type: 'boolean', default: false },
      quality: { type: 'integer', minimum: 40, maximum: 90, default: 70 },
    },
    ['window_id'],
  ),
  bwin_compare_snapshots: withMeta(
    {
      window_ids: { type: 'array', items: UUID_SCHEMA, minItems: 2, maxItems: 8, uniqueItems: true },
      scope: { type: 'string', enum: ['viewport'] },
    },
    ['window_ids'],
  ),
  bwin_wait_for: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      condition: { type: 'string', enum: ['selector', 'text', 'url_contains', 'load_state', 'network_idle'] },
      value: { type: 'string', maxLength: 500 },
      timeout_ms: { type: 'integer', minimum: 1000, maximum: 30000, default: 10000 },
    },
    ['window_id', 'condition'],
  ),
  bwin_navigate: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      url: URL_SCHEMA,
      wait_until: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle'], default: 'domcontentloaded' },
      timeout_ms: { type: 'integer', minimum: 5000, maximum: 45000, default: 20000 },
    },
    ['window_id', 'url'],
  ),
  bwin_scroll: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
      amount: {
        oneOf: [
          { type: 'string', enum: ['auto'] },
          { type: 'integer', minimum: 1, maximum: 5 },
        ],
        default: 'auto',
      },
    },
    ['window_id', 'direction'],
  ),
  bwin_hover: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      target: TARGET_BASIC_SCHEMA,
    },
    ['window_id', 'target'],
  ),
  bwin_click: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      target: CLICK_TARGET_SCHEMA,
      button: { type: 'string', enum: ['left', 'right', 'middle'], default: 'left' },
      click_count: { type: 'integer', enum: [1, 2], default: 1 },
      modifiers: MODIFIERS_SCHEMA,
      purpose: PURPOSE_SCHEMA,
      dialog: { type: 'string', enum: ['accept', 'dismiss'] },
      prompt_text: { type: 'string', maxLength: 2000 },
      input_mode: INPUT_MODE_SCHEMA,
    },
    ['window_id', 'target'],
  ),
  bwin_type: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      target: TARGET_BASIC_SCHEMA,
      text: { type: 'string', maxLength: 2000 },
      clear: { type: 'boolean' },
      input_mode: INPUT_MODE_SCHEMA,
      submit: { type: 'boolean', default: false },
    },
    ['window_id', 'target', 'text'],
  ),
  bwin_select_option: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      target: TARGET_BASIC_SCHEMA,
      value: { type: 'string', maxLength: 300 },
      label: { type: 'string', maxLength: 300 },
    },
    ['window_id', 'target'],
  ),
  bwin_press_key: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      key: {
        anyOf: [
          {
            type: 'string',
            enum: [
              'Enter',
              'Tab',
              'Escape',
              'Backspace',
              'Delete',
              'ArrowUp',
              'ArrowDown',
              'ArrowLeft',
              'ArrowRight',
              'Home',
              'End',
              'PageUp',
              'PageDown',
              'Space',
            ],
          },
          { type: 'string', pattern: '^[A-Za-z0-9]$' },
        ],
      },
      modifiers: MODIFIERS_SCHEMA,
      is_submit: { type: 'boolean', default: false },
    },
    ['window_id', 'key'],
  ),
  bwin_handle_dialog: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      accept: { type: 'boolean' },
      prompt_text: { type: 'string', maxLength: 2000 },
    },
    ['window_id', 'accept'],
  ),
  bwin_upload: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      target: TARGET_BASIC_SCHEMA,
      asset_id: UUID_SCHEMA,
      local_pick: { type: 'boolean', const: true },
    },
    ['window_id', 'target'],
    { anyOf: [{ required: ['asset_id'] }, { required: ['local_pick'] }] },
  ),
  bwin_save_memory: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      persona: { type: 'string', maxLength: 800 },
      facts: {
        type: 'array',
        maxItems: 25,
        items: objectSchema(
          {
            key: { type: 'string', minLength: 1, maxLength: 40 },
            value: { type: 'string', maxLength: 240 },
          },
          ['key', 'value'],
        ),
      },
      sop_playbook: { type: 'string', maxLength: 1200 },
    },
    ['window_id'],
  ),
  bwin_run_steps: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      steps: { type: 'array', items: RUN_STEP_SCHEMA, minItems: 1, maxItems: 20 },
      input_mode: INPUT_MODE_SCHEMA,
      purpose: PURPOSE_SCHEMA,
    },
    ['window_id', 'steps'],
  ),
  bwin_batch_dispatch: withMeta(
    {
      tasks: { type: 'array', items: BATCH_TASK_SCHEMA, minItems: 1, maxItems: 6 },
      concurrency: { type: 'integer', minimum: 1, maximum: 4, default: 4 },
    },
    ['tasks'],
  ),
  bwin_autofill_login: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
      submit: { type: 'boolean', default: false },
    },
    ['window_id'],
  ),
  bwin_fill_totp: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      tab_id: TAB_ID_SCHEMA,
    },
    ['window_id'],
  ),
  bwin_request_human_takeover: withMeta(
    {
      window_id: WINDOW_ID_SCHEMA,
      reason: { type: 'string', minLength: 1, maxLength: 200 },
      instructions: { type: 'string', maxLength: 300 },
    },
    ['window_id', 'reason'],
  ),
  bwin_read_memory: withMeta({ window_id: WINDOW_ID_SCHEMA }, ['window_id']),
}

// ============================================================================
// 4. 闸门分类纯函数（docs/50 §7.6、§14.3；服务端 Go 移植需同表测试）
// ============================================================================

export type WindowConversationMode = 'discuss' | 'plan' | 'execute'
export type WindowRunOrigin = 'user' | 'routine' | 'scheduled' | 'background'

export interface WindowActionInput {
  tool: string
  args?: Record<string, unknown>
  window_id?: string
}

export interface WindowClassifyContext {
  mode?: WindowConversationMode
  pinnedWindows?: readonly string[]
  touchedWindows?: readonly string[]
  runApprovedWindows?: readonly string[]
  trustedWindows?: readonly string[]
  flagA?: boolean
  flagB?: boolean
  runOrigin?: WindowRunOrigin
  window_urls?: Record<string, string | undefined>
  current_url?: string
}

export type WindowGateDecision =
  | 'auto'
  | 'auto_in_turn'
  | 'auto_trusted'
  | 'confirm'
  | 'human_handoff'
  | 'refuse'
  | 'picker'
  | 'takeover'

export interface WindowGateResult {
  decision: WindowGateDecision
  gate_level: GateLevel
  confirm_required: boolean
  allowsTrust: boolean
  allowsManifest: boolean
  reason_code: string
  matched_rule?: string
  local_exception?: boolean
  window_id?: string
  window_ids?: string[]
  per_window?: Record<string, WindowGateResult>
}

interface InternalClassification {
  level: GateLevel
  reason_code: string
  matched_rule: string
  local_exception?: boolean
  window_id?: string
}

const LEVEL_RANK: Record<GateLevel, number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L2_CRED: 3,
  L3: 4,
  HUMAN_HANDOFF: 5,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asBoolean(value: unknown): boolean {
  return value === true
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function hasWindow(ctx: WindowClassifyContext, list: readonly string[] | undefined, windowId: string | undefined): boolean {
  if (!windowId || !list || list.length === 0) return false
  void ctx
  return list.includes(windowId)
}

function isReadonlyCall(tool: string, args: Record<string, unknown>): boolean {
  if (tool === 'bwin_tabs') return asString(args.action) === 'list'
  return (READONLY_WINDOW_TOOLS as readonly string[]).includes(tool)
}

function urlForWindow(ctx: WindowClassifyContext, windowId: string | undefined, fallback?: string): string {
  if (windowId && ctx.window_urls && typeof ctx.window_urls[windowId] === 'string') {
    return ctx.window_urls[windowId] ?? ''
  }
  if (fallback) return fallback
  return ctx.current_url ?? ''
}

function findWordInRecord(record: Record<string, unknown>, keys: string[], finder: (text: string) => string | null): string | null {
  const chunks: string[] = []
  for (const key of keys) {
    const v = record[key]
    if (typeof v === 'string') chunks.push(v)
  }
  return finder(chunks.join(' '))
}

const PUBLISH_TARGET_KEYS = ['selector', 'text', 'ref', 'loc', 'href', 'name', 'label']
const LOCAL_RISK_TARGET_KEYS = ['selector', 'text', 'ref', 'loc', 'href', 'name', 'label']

function evaluateTargetWords(target: Record<string, unknown>): {
  level: 'none' | 'L2' | 'L3'
  word?: string
  rule: string
} {
  const publishWord = findWordInRecord(target, PUBLISH_TARGET_KEYS, matchExternalPublishWord)
  if (publishWord) return { level: 'L3', word: publishWord, rule: 'publish_word' }
  const localWord = findWordInRecord(target, LOCAL_RISK_TARGET_KEYS, matchLocalHighRiskWord)
  if (localWord) return { level: 'L2', word: localWord, rule: 'local_high_risk_word' }
  return { level: 'none', rule: 'none' }
}

interface AnalyzeContext {
  ctx: WindowClassifyContext
  windowId: string
}

/** 对单个步骤/单项工具做基础级别分析（尚不应用开关 A/B、信任、运行来源）。 */
function analyzeRunStep(stepValue: unknown, analysis: AnalyzeContext, parentPurpose: string, simulatedUrl: { value: string }): InternalClassification {
  const step = asRecord(stepValue)
  const action = asString(step.action)
  const target = asRecord(step.target)
  const stepPurpose = asString(step.purpose) || parentPurpose
  const publishPurpose = stepPurpose === 'publish_or_submit'
  const url = simulatedUrl.value
  const local = isLocalExceptionUrl(url)

  const publishDecision = (rule: string, word?: string): InternalClassification => {
    if (local) {
      return { level: 'L2', reason_code: 'publish_local_exception', matched_rule: `${rule}_local_exception`, local_exception: true }
    }
    return { level: 'L3', reason_code: 'external_publish', matched_rule: word ? `${rule}:${word}` : rule }
  }

  if (publishPurpose) {
    return publishDecision('purpose_publish_or_submit')
  }

  switch (action) {
    case 'open_or_reuse_tab': {
      const nextUrl = asString(step.url)
      if (nextUrl) simulatedUrl.value = nextUrl
      const nextLocal = isLocalExceptionUrl(simulatedUrl.value)
      const authorized = isWindowAuthorized(analysis.windowId, analysis.ctx)
      if (authorized) {
        return { level: 'L0', reason_code: 'nav_authorized', matched_rule: 'open_tab_pinned_or_touched', local_exception: nextLocal || undefined }
      }
      return { level: 'L1', reason_code: 'nav_unpinned_needs_confirm', matched_rule: 'open_tab_unpinned' }
    }
    case 'snapshot_text':
      return { level: 'L0', reason_code: 'readonly_auto', matched_rule: 'snapshot_text' }
    case 'fill': {
      const words = evaluateTargetWords(target)
      if (words.level === 'L3') return publishDecision(words.rule, words.word)
      if (words.level === 'L2') {
        return { level: 'L2', reason_code: 'local_high_risk', matched_rule: `${words.rule}:${words.word ?? ''}` }
      }
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'fill' }
    }
    case 'select_option': {
      const words = evaluateTargetWords(target)
      if (words.level === 'L3') return publishDecision(words.rule, words.word)
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'select_option' }
    }
    case 'click': {
      const words = evaluateTargetWords(target)
      if (words.level === 'L3') return publishDecision(words.rule, words.word)
      if (words.level === 'L2') {
        return { level: 'L2', reason_code: 'local_high_risk', matched_rule: `${words.rule}:${words.word ?? ''}` }
      }
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'click' }
    }
    case 'press': {
      const key = asString(step.key).toLowerCase()
      const isSubmit = asBool(step.is_submit)
      if (key === 'enter' || isSubmit) {
        return { level: 'L2', reason_code: 'submit_confirm_l2', matched_rule: key === 'enter' ? 'press_enter' : 'is_submit' }
      }
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'press_key' }
    }
    case 'hover':
    case 'scroll': {
      const authorized = isWindowAuthorized(analysis.windowId, analysis.ctx)
      if (authorized) {
        return { level: 'L0', reason_code: 'nav_authorized', matched_rule: action === 'scroll' ? 'scroll_pinned' : 'hover_pinned' }
      }
      return { level: 'L1', reason_code: 'nav_unpinned_needs_confirm', matched_rule: action === 'scroll' ? 'scroll_unpinned' : 'hover_unpinned' }
    }
    case 'wait_for':
    case 'sleep':
      return { level: 'L0', reason_code: 'readonly_auto', matched_rule: action }
    default:
      return { level: 'L2', reason_code: 'unknown_step_conservative', matched_rule: 'unknown_step' }
  }
}

function asBool(value: unknown): boolean {
  return value === true
}

function isWindowAuthorized(windowId: string | undefined, ctx: WindowClassifyContext): boolean {
  return (
    hasWindow(ctx, ctx.pinnedWindows, windowId) ||
    hasWindow(ctx, ctx.touchedWindows, windowId) ||
    hasWindow(ctx, ctx.runApprovedWindows, windowId)
  )
}

function classifyRunSteps(args: Record<string, unknown>, ctx: WindowClassifyContext, windowId: string, initialUrl: string): InternalClassification {
  const steps = asArray(args.steps)
  const parentPurpose = asString(args.purpose)
  const simulated = { value: initialUrl }
  if (steps.length === 0) {
    return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'empty_steps', window_id: windowId }
  }
  let highest: InternalClassification | null = null
  for (const step of steps) {
    const current = analyzeRunStep(step, { ctx, windowId }, parentPurpose, simulated)
    if (!highest || LEVEL_RANK[current.level] > LEVEL_RANK[highest.level]) {
      highest = current
    }
  }
  const result = highest ?? { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'empty_steps' }
  return { ...result, window_id: windowId }
}

function analyzeSingleTool(tool: string, args: Record<string, unknown>, ctx: WindowClassifyContext, windowId: string | undefined): InternalClassification {
  const url = urlForWindow(ctx, windowId, asString(args.url))
  const local = isLocalExceptionUrl(url)
  const publishPurpose = asString(args.purpose) === 'publish_or_submit'

  switch (tool) {
    case 'bwin_list':
    case 'bwin_snapshot':
    case 'bwin_screenshot':
    case 'bwin_compare_snapshots':
    case 'bwin_wait_for':
    case 'bwin_read_memory':
      return { level: 'L0', reason_code: 'readonly_auto', matched_rule: 'readonly' }
    case 'bwin_launch':
    case 'bwin_batch_launch':
      return { level: 'L0', reason_code: 'launch_auto', matched_rule: 'launch' }
    case 'bwin_arrange':
      return { level: 'L0', reason_code: 'arrange_auto', matched_rule: 'arrange' }
    case 'bwin_tabs': {
      const action = asString(args.action)
      if (action === 'list') return { level: 'L0', reason_code: 'readonly_auto', matched_rule: 'tabs_list' }
      if (action === 'close') return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'tabs_close' }
      if (isWindowAuthorized(windowId, ctx)) {
        return { level: 'L0', reason_code: 'nav_authorized', matched_rule: 'tabs_nav_pinned' }
      }
      return { level: 'L1', reason_code: 'nav_unpinned_needs_confirm', matched_rule: 'tabs_nav_unpinned' }
    }
    case 'bwin_navigate':
    case 'bwin_scroll':
    case 'bwin_hover': {
      if (isWindowAuthorized(windowId, ctx)) {
        return { level: 'L0', reason_code: 'nav_authorized', matched_rule: 'nav_pinned_or_touched' }
      }
      return { level: 'L1', reason_code: 'nav_unpinned_needs_confirm', matched_rule: 'nav_unpinned' }
    }
    case 'bwin_click': {
      if (publishPurpose) {
        if (local) return { level: 'L2', reason_code: 'publish_local_exception', matched_rule: 'purpose_publish_or_submit_local_exception', local_exception: true }
        return { level: 'L3', reason_code: 'external_publish', matched_rule: 'purpose_publish_or_submit' }
      }
      const words = evaluateTargetWords(asRecord(args.target))
      if (words.level === 'L3') {
        if (local) return { level: 'L2', reason_code: 'publish_local_exception', matched_rule: `${words.rule}_local_exception:${words.word ?? ''}`, local_exception: true }
        return { level: 'L3', reason_code: 'external_publish', matched_rule: `${words.rule}:${words.word ?? ''}` }
      }
      if (words.level === 'L2') {
        return { level: 'L2', reason_code: 'local_high_risk', matched_rule: `${words.rule}:${words.word ?? ''}` }
      }
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'click' }
    }
    case 'bwin_type':
      if (asBoolean(args.submit)) return { level: 'L2', reason_code: 'submit_confirm_l2', matched_rule: 'type_submit' }
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'type' }
    case 'bwin_select_option':
    case 'bwin_handle_dialog':
    case 'bwin_upload':
    case 'bwin_save_memory':
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: tool }
    case 'bwin_press_key': {
      const key = asString(args.key).toLowerCase()
      if (key === 'enter' || asBoolean(args.is_submit)) {
        return { level: 'L2', reason_code: 'submit_confirm_l2', matched_rule: key === 'enter' ? 'press_enter' : 'is_submit' }
      }
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'press_key' }
    }
    case 'bwin_stop':
      return { level: 'L2', reason_code: 'stop_window_l2', matched_rule: 'stop_window' }
    case 'bwin_autofill_login':
    case 'bwin_fill_totp':
      return {
        level: 'L2_CRED',
        reason_code: 'credential_confirm_l2_cred',
        matched_rule: tool === 'bwin_autofill_login' ? 'credential_autofill' : 'credential_totp',
      }
    case 'bwin_run_steps':
      return classifyRunSteps(args, ctx, windowId ?? '', url)
    default:
      return { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'default_write' }
  }
}

function finalizeClassification(
  base: InternalClassification,
  ctx: WindowClassifyContext,
  options: { fromNavUnauthorized?: boolean } = {},
): WindowGateResult {
  const flagA = ctx.flagA === true
  const flagB = ctx.flagB === true
  const origin = ctx.runOrigin ?? 'user'
  const scheduledOrigin = origin === 'routine' || origin === 'scheduled' || origin === 'background'
  const windowId = base.window_id
  const baseResult: WindowGateResult = {
    decision: 'confirm',
    gate_level: base.level,
    confirm_required: true,
    allowsTrust: false,
    allowsManifest: false,
    reason_code: base.reason_code,
    matched_rule: base.matched_rule,
  }
  if (base.local_exception) baseResult.local_exception = true
  if (windowId) baseResult.window_id = windowId

  if (base.level === 'L3') {
    if (scheduledOrigin) {
      return {
        ...baseResult,
        decision: 'refuse',
        gate_level: 'L3',
        confirm_required: false,
        reason_code: 'external_publish_scheduled_forbidden',
        matched_rule: 'scheduled_origin_l3_forbidden',
      }
    }
    if (!flagB) {
      return {
        ...baseResult,
        decision: 'human_handoff',
        gate_level: 'HUMAN_HANDOFF',
        confirm_required: false,
        reason_code: 'external_publish_disabled',
        matched_rule: 'flag_b_off_human_handoff',
      }
    }
    return {
      ...baseResult,
      decision: 'confirm',
      gate_level: 'L3',
      confirm_required: true,
      allowsTrust: false,
      allowsManifest: flagA,
      reason_code: 'external_publish',
    }
  }

  if (base.level === 'L2_CRED') {
    return {
      ...baseResult,
      decision: 'confirm',
      gate_level: 'L2_CRED',
      confirm_required: true,
      allowsTrust: false,
      allowsManifest: flagA,
      reason_code: 'credential_confirm_l2_cred',
    }
  }

  if (base.level === 'L2') {
    return {
      ...baseResult,
      decision: 'confirm',
      gate_level: 'L2',
      confirm_required: true,
      allowsTrust: flagA,
      allowsManifest: flagA,
      reason_code: base.reason_code,
    }
  }

  if (base.level === 'L1') {
    if (options.fromNavUnauthorized) {
      return {
        ...baseResult,
        decision: 'confirm',
        gate_level: 'L1',
        confirm_required: true,
        allowsTrust: flagA,
        allowsManifest: flagA,
      }
    }
    if (hasWindow(ctx, ctx.trustedWindows, windowId) && flagA) {
      return {
        ...baseResult,
        decision: 'auto_trusted',
        gate_level: 'L1',
        confirm_required: false,
        allowsTrust: true,
        allowsManifest: true,
        reason_code: 'trusted_auto',
        matched_rule: 'session_trust',
      }
    }
    if (hasWindow(ctx, ctx.runApprovedWindows, windowId)) {
      return {
        ...baseResult,
        decision: 'auto_in_turn',
        gate_level: 'L1',
        confirm_required: false,
        allowsTrust: flagA,
        allowsManifest: flagA,
        reason_code: 'run_approved_auto',
        matched_rule: 'run_approved_window',
      }
    }
    return {
      ...baseResult,
      decision: 'confirm',
      gate_level: 'L1',
      confirm_required: true,
      allowsTrust: flagA,
      allowsManifest: flagA,
      reason_code: 'confirm_l1',
    }
  }

  return {
    ...baseResult,
    decision: 'auto',
    gate_level: 'L0',
    confirm_required: false,
    allowsTrust: false,
    allowsManifest: false,
  }
}

function classifyBatchDispatch(args: Record<string, unknown>, ctx: WindowClassifyContext): WindowGateResult {
  const tasks = asArray(args.tasks).map((task) => asRecord(task))
  const perWindow: Record<string, WindowGateResult> = {}
  const results: WindowGateResult[] = []
  const windowIds: string[] = []

  for (const task of tasks) {
    const windowId = asString(task.window_id)
    if (windowId && !windowIds.includes(windowId)) windowIds.push(windowId)
    const taskSteps = asArray(task.steps)
    const taskUrl = asString(task.url) || urlForWindow(ctx, windowId)
    const simulated = { value: taskUrl }
    const taskPurpose = asString(task.purpose)
    let highest: InternalClassification | null = null
    if (taskSteps.length === 0) {
      highest = { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'empty_task_steps', window_id: windowId }
    } else {
      for (const step of taskSteps) {
        const current = analyzeRunStep(step, { ctx, windowId }, taskPurpose, simulated)
        if (!highest || LEVEL_RANK[current.level] > LEVEL_RANK[highest.level]) {
          highest = { ...current, window_id: windowId }
        }
      }
    }
    const base = highest ?? { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'empty_task', window_id: windowId }
    const fromNavUnauthorized = base.reason_code === 'nav_unpinned_needs_confirm'
    const finalized = finalizeClassification({ ...base, window_id: windowId }, ctx, { fromNavUnauthorized })
    results.push(finalized)
    if (windowId) perWindow[windowId] = finalized
  }

  if (results.length === 0) {
    const base: InternalClassification = { level: 'L1', reason_code: 'confirm_l1', matched_rule: 'empty_batch' }
    return finalizeClassification(base, ctx)
  }

  const decisionPriority: Record<WindowGateDecision, number> = {
    auto: 0,
    auto_in_turn: 1,
    auto_trusted: 1,
    confirm: 2,
    human_handoff: 3,
    takeover: 3,
    picker: 3,
    refuse: 4,
  }
  let strictest = results[0]
  for (const item of results.slice(1)) {
    const dp = decisionPriority[item.decision] - decisionPriority[strictest.decision]
    const lp = LEVEL_RANK[item.gate_level] - LEVEL_RANK[strictest.gate_level]
    if (dp > 0 || (dp === 0 && lp > 0)) strictest = item
  }

  let decision = strictest.decision
  if (decision === 'auto' || decision === 'auto_in_turn' || decision === 'auto_trusted') {
    if (results.every((r) => r.decision === 'auto')) decision = 'auto'
    else if (results.every((r) => r.decision === 'auto_trusted')) decision = 'auto_trusted'
    else if (results.every((r) => r.decision === 'auto_in_turn')) decision = 'auto_in_turn'
    else decision = 'auto'
  }

  return {
    ...strictest,
    decision,
    window_ids: windowIds,
    per_window: perWindow,
    reason_code: strictest.reason_code,
  }
}

/**
 * classifyWindowAction：判断一次 bwin_* 工具调用的闸门级别与决策。
 *
 * 规则（docs/50 §7.6、§14.3）：
 * - 讨论/计划模式：仅只读工具放行，其余 refuse（mode_readonly）；
 * - L3 外部发布：B 关 → human_handoff；B 开 → confirm L3（可清单、不可信任）；定时/后台来源一律 refuse；
 * - L2_CRED：confirm，不可信任，可清单（A 开）；L2：confirm，可信任（A 开）可清单；
 * - L1：flagA 且窗口在 trustedWindows → auto_trusted；窗口在 runApprovedWindows → auto_in_turn；否则 confirm；
 * - 导航类 L0*：窗口未 pinned/touched/runApproved → 升 L1 确认；
 * - localhost / 127.0.0.1 / about:blank 的发布词不按 L3（降为 L2 本地确认）。
 */
export function classifyWindowAction(input: WindowActionInput, ctx: WindowClassifyContext = {}): WindowGateResult {
  const tool = asString(input.tool)
  const args = asRecord(input.args)
  const mode = ctx.mode ?? 'execute'
  const windowId = asString(args.window_id) || asString(input.window_id) || undefined

  if (!(WINDOW_TOOL_NAMES as readonly string[]).includes(tool)) {
    return {
      decision: 'refuse',
      gate_level: 'L0',
      confirm_required: false,
      allowsTrust: false,
      allowsManifest: false,
      reason_code: 'unknown_tool',
      matched_rule: 'unknown_tool',
    }
  }

  const readonly = isReadonlyCall(tool, args)
  if (mode === 'discuss' || mode === 'plan') {
    if (!readonly) {
      const baseLevel = (() => {
        if (tool === 'bwin_click' || tool === 'bwin_type' || tool === 'bwin_select_option' || tool === 'bwin_press_key' || tool === 'bwin_handle_dialog' || tool === 'bwin_upload' || tool === 'bwin_save_memory') return 'L1'
        if (tool === 'bwin_stop' || tool === 'bwin_run_steps' || tool === 'bwin_batch_dispatch') return 'L2'
        if (tool === 'bwin_autofill_login' || tool === 'bwin_fill_totp') return 'L2_CRED'
        return 'L1'
      })() as GateLevel
      return {
        decision: 'refuse',
        gate_level: baseLevel,
        confirm_required: false,
        allowsTrust: false,
        allowsManifest: false,
        reason_code: 'mode_readonly',
        matched_rule: 'conversation_mode_readonly',
      }
    }
  }

  if (tool === 'bwin_ask_window') {
    return {
      decision: 'picker',
      gate_level: 'L0',
      confirm_required: false,
      allowsTrust: false,
      allowsManifest: false,
      reason_code: 'picker',
      matched_rule: 'picker_independent_of_flags',
      window_ids: asStringArray(args.window_ids),
    }
  }

  if (tool === 'bwin_request_human_takeover') {
    const result: WindowGateResult = {
      decision: 'takeover',
      gate_level: 'HUMAN_HANDOFF',
      confirm_required: false,
      allowsTrust: false,
      allowsManifest: false,
      reason_code: 'takeover',
      matched_rule: 'human_takeover_request',
    }
    if (windowId) result.window_id = windowId
    return result
  }

  if (readonly) {
    return finalizeClassification({ level: 'L0', reason_code: 'readonly_auto', matched_rule: 'readonly', window_id: windowId }, ctx)
  }

  if (tool === 'bwin_batch_dispatch') {
    return classifyBatchDispatch(args, ctx)
  }

  const base = analyzeSingleTool(tool, args, ctx, windowId)
  const fromNavUnauthorized = base.reason_code === 'nav_unpinned_needs_confirm'
  return finalizeClassification(
    { ...base, window_id: windowId ?? base.window_id },
    ctx,
    { fromNavUnauthorized },
  )
}

// ============================================================================
// 5. 草稿 key 与辅助（docs/50 §7.7）
// ============================================================================

export function windowDraftKeyForType(toolCallId: string): string {
  return `call:${toolCallId}`
}

export function windowDraftKeyForStep(toolCallId: string, fillIndex: number): string {
  return `call:${toolCallId}:step:${fillIndex}`
}

export function windowDraftKeyForBatchStep(toolCallId: string, windowId: string, fillIndex: number): string {
  return `call:${toolCallId}:task:${windowId}:step:${fillIndex}`
}

export function windowDraftKeyForMemory(toolCallId: string, field: 'persona' | 'sop' | 'facts'): string {
  return `call:${toolCallId}:${field}`
}

export function windowToolTitle(tool: string): string {
  if ((WINDOW_TOOL_NAMES as readonly string[]).includes(tool)) {
    return WINDOW_TOOL_TITLES[tool as WindowToolName]
  }
  return '浏览器窗口操作'
}

/** 按调用参数解析步骤标题（覆盖 §7.2 表中同一工具的多行标题：tabs、press_key、发布态点击）。 */
export function windowToolStepTitle(tool: string, args: Record<string, unknown> = {}): string {
  if (tool === 'bwin_tabs') {
    return asString(args.action) === 'list' ? '查看页签' : '切换/新建/刷新页签'
  }
  if (tool === 'bwin_press_key') {
    const key = asString(args.key).toLowerCase()
    return key === 'enter' || asBoolean(args.is_submit) ? '提交表单' : '按键'
  }
  if (tool === 'bwin_click') {
    if (asString(args.purpose) === 'publish_or_submit') return '发布 / 提交'
    const words = evaluateTargetWords(asRecord(args.target))
    if (words.level === 'L3') return '发布 / 提交'
  }
  return windowToolTitle(tool)
}