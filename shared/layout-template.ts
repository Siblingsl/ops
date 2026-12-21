// B-12 / D-235：工作区级组件化排版模板库的前后端共享契约。
// 区块类型：标题 / 正文 / 引用 / 图片 / 卡片 / 分割线 / CTA / 二维码；
// 主题 Token：颜色 / 字号 / 间距 / 圆角 / 阴影。
// 红线：不做第三方模板市场；不提供批量/全部执行入口；用户文本在导出 HTML 时必须转义。

export const LAYOUT_SCHEMA_VERSION = 1

export type LayoutPlatform = 'wechat_mp' | 'xiaohongshu'

export type LayoutBlockType =
  | 'heading'
  | 'paragraph'
  | 'quote'
  | 'image'
  | 'card'
  | 'divider'
  | 'cta'
  | 'qrcode'

export const LAYOUT_BLOCK_TYPES: readonly LayoutBlockType[] = [
  'heading',
  'paragraph',
  'quote',
  'image',
  'card',
  'divider',
  'cta',
  'qrcode',
]

export const LAYOUT_BLOCK_TYPE_LABELS: Record<LayoutBlockType, string> = {
  heading: '标题',
  paragraph: '正文',
  quote: '引用',
  image: '图片',
  card: '卡片',
  divider: '分割线',
  cta: '行动按钮',
  qrcode: '二维码',
}

export interface LayoutThemeColors {
  primary: string
  accent: string
  text: string
  muted: string
  background: string
  border: string
  onAccent: string
}

export interface LayoutThemeFontSize {
  heading: number
  body: number
  quote: number
  cta: number
}

export interface LayoutThemeSpacing {
  section: number
  block: number
  padding: number
}

export interface LayoutThemeTokens {
  colors: LayoutThemeColors
  fontSize: LayoutThemeFontSize
  spacing: LayoutThemeSpacing
  borderRadius: number
  shadow: string
}

export interface LayoutBlockProps {
  text?: string
  align?: 'left' | 'center' | 'right'
  level?: number
  image_url?: string
  image_alt?: string
  caption?: string
  title?: string
  body?: string
  button_label?: string
  button_url?: string
  qrcode_url?: string
  qrcode_alt?: string
}

export interface LayoutBlock {
  id: string
  type: LayoutBlockType
  props: LayoutBlockProps
}

export interface LayoutTheme {
  id?: string
  name: string
  tokens: LayoutThemeTokens
}

export interface LayoutTemplateDTO {
  id: string
  workspace_id: string
  name: string
  platform: LayoutPlatform
  blocks: LayoutBlock[]
  theme: LayoutTheme
  schema_version: number
  created_by: string
  revision: number
  created_at: string
  updated_at: string
}

/** 导入/导出负载：schema_version 不符由服务端返回 422。 */
export interface LayoutTemplatePayload {
  name?: string
  platform: LayoutPlatform
  blocks: LayoutBlock[]
  theme: LayoutTheme
  schema_version: number
}

const HEX_COLOR = /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/

/** defaultThemeTokens 返回内置默认主题 Token；编辑器与空模板兜底共用。 */
export function defaultThemeTokens(): LayoutThemeTokens {
  return {
    colors: {
      primary: '#1a1a1a',
      accent: '#2f6fed',
      text: '#222222',
      muted: '#777777',
      background: '#ffffff',
      border: '#e5e5e5',
      onAccent: '#ffffff',
    },
    fontSize: { heading: 22, body: 16, quote: 15, cta: 16 },
    spacing: { section: 24, block: 12, padding: 16 },
    borderRadius: 10,
    shadow: '0 2px 8px rgba(0, 0, 0, 0.08)',
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** clampSize 把字号/间距/圆角收敛到合理区间，拒绝 NaN 与负数。 */
export function clampSize(value: unknown, fallback: number, min = 0, max = 120): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  if (n < min) return min
  if (n > max) return max
  return n
}

/** normalizeThemeTokens 合并传入 Token 与默认值；非法颜色回落默认色。 */
export function normalizeThemeTokens(raw: unknown): LayoutThemeTokens {
  const base = defaultThemeTokens()
  const record = asRecord(raw)
  if (!record) return base
  const colors = asRecord(record.colors)
  const fontSize = asRecord(record.fontSize)
  const spacing = asRecord(record.spacing)
  const pickColor = (key: keyof LayoutThemeColors, fallback: string): string => {
    const v = colors?.[key]
    return typeof v === 'string' && HEX_COLOR.test(v) ? v : fallback
  }
  return {
    colors: {
      primary: pickColor('primary', base.colors.primary),
      accent: pickColor('accent', base.colors.accent),
      text: pickColor('text', base.colors.text),
      muted: pickColor('muted', base.colors.muted),
      background: pickColor('background', base.colors.background),
      border: pickColor('border', base.colors.border),
      onAccent: pickColor('onAccent', base.colors.onAccent),
    },
    fontSize: {
      heading: clampSize(fontSize?.heading, base.fontSize.heading),
      body: clampSize(fontSize?.body, base.fontSize.body),
      quote: clampSize(fontSize?.quote, base.fontSize.quote),
      cta: clampSize(fontSize?.cta, base.fontSize.cta),
    },
    spacing: {
      section: clampSize(spacing?.section, base.spacing.section, 0, 120),
      block: clampSize(spacing?.block, base.spacing.block, 0, 120),
      padding: clampSize(spacing?.padding, base.spacing.padding, 0, 120),
    },
    borderRadius: clampSize(record.borderRadius, base.borderRadius, 0, 60),
    shadow: typeof record.shadow === 'string' && record.shadow.trim() !== '' ? record.shadow : base.shadow,
  }
}

const ALIGN_VALUES = new Set(['left', 'center', 'right'])

/** normalizeBlockProps 按区块类型收敛入参；未识别字段忽略。 */
export function normalizeBlockProps(type: LayoutBlockType, raw: unknown): LayoutBlockProps {
  const record = asRecord(raw) ?? {}
  const align = ALIGN_VALUES.has(asString(record.align)) ? (asString(record.align) as LayoutBlockProps['align']) : 'left'
  const out: LayoutBlockProps = { align }
  const str = (key: string): string => asString(record[key])
  switch (type) {
    case 'heading':
      out.text = str('text')
      out.level = clampSize(record.level, 2, 1, 6)
      break
    case 'paragraph':
      out.text = str('text')
      break
    case 'quote':
      out.text = str('text')
      out.caption = str('caption')
      break
    case 'image':
      out.image_url = str('image_url')
      out.image_alt = str('image_alt')
      out.caption = str('caption')
      break
    case 'card':
      out.title = str('title')
      out.body = str('body')
      break
    case 'cta':
      out.button_label = str('button_label')
      out.button_url = str('button_url')
      break
    case 'qrcode':
      out.qrcode_url = str('qrcode_url')
      out.qrcode_alt = str('qrcode_alt')
      break
    case 'divider':
      break
  }
  return out
}

/** normalizeBlock 校验单条区块并补齐默认值；非法区块返回 null。 */
export function normalizeBlock(raw: unknown): LayoutBlock | null {
  const record = asRecord(raw)
  if (!record) return null
  const type = asString(record.type)
  if (!LAYOUT_BLOCK_TYPES.includes(type as LayoutBlockType)) return null
  const id = asString(record.id)
  if (!id) return null
  return {
    id,
    type: type as LayoutBlockType,
    props: normalizeBlockProps(type as LayoutBlockType, record.props),
  }
}

/** normalizeBlocks 过滤非法区块；保留原始顺序。 */
export function normalizeBlocks(raw: unknown): LayoutBlock[] {
  if (!Array.isArray(raw)) return []
  const out: LayoutBlock[] = []
  for (const item of raw) {
    const block = normalizeBlock(item)
    if (block) out.push(block)
  }
  return out
}

/**
 * isAllowedImageURL 仅放行 https/http 链接；空串视为占位符（渲染占位框）。
 * 禁止 data: / javascript: / 相对路径，防止脚本注入与占位图绕过。
 */
export function isAllowedImageURL(url: string): boolean {
  if (url.trim() === '') return true
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

/** validateThemeTokens 校验主题 Token 完整性；返回错误信息列表（空 = 通过）。 */
export function validateThemeTokens(tokens: unknown): string[] {
  const errors: string[] = []
  const record = asRecord(tokens)
  if (!record) {
    errors.push('theme.tokens 必须为对象')
    return errors
  }
  const colors = asRecord(record.colors)
  if (!colors) {
    errors.push('theme.tokens.colors 必须为对象')
  } else {
    for (const key of ['primary', 'accent', 'text', 'muted', 'background', 'border', 'onAccent'] as const) {
      if (typeof colors[key] !== 'string' || !HEX_COLOR.test(colors[key])) {
        errors.push(`theme.tokens.colors.${key} 必须为合法十六进制颜色`)
      }
    }
  }
  const fontSize = asRecord(record.fontSize)
  const spacing = asRecord(record.spacing)
  if (!fontSize) errors.push('theme.tokens.fontSize 必须为对象')
  if (!spacing) errors.push('theme.tokens.spacing 必须为对象')
  if (typeof record.borderRadius !== 'number' || record.borderRadius < 0) {
    errors.push('theme.tokens.borderRadius 必须为非负数字')
  }
  if (typeof record.shadow !== 'string' || record.shadow.trim() === '') {
    errors.push('theme.tokens.shadow 不能为空')
  }
  return errors
}

/** validateBlocks 校验区块序列；返回错误信息列表（空 = 通过）。 */
export function validateBlocks(blocks: unknown): string[] {
  const errors: string[] = []
  if (!Array.isArray(blocks)) {
    errors.push('blocks 必须为数组')
    return errors
  }
  const seen = new Set<string>()
  blocks.forEach((item, index) => {
    const record = asRecord(item)
    if (!record) {
      errors.push(`blocks[${index}] 必须为对象`)
      return
    }
    const type = asString(record.type)
    if (!LAYOUT_BLOCK_TYPES.includes(type as LayoutBlockType)) {
      errors.push(`blocks[${index}] 类型非法：${type || '缺失'}`)
      return
    }
    const id = asString(record.id)
    if (!id) {
      errors.push(`blocks[${index}] 缺少 id`)
    } else if (seen.has(id)) {
      errors.push(`blocks[${index}] id 重复：${id}`)
    } else {
      seen.add(id)
    }
    const props = asRecord(record.props)
    if (!props) {
      errors.push(`blocks[${index}].props 必须为对象`)
      return
    }
    if (type === 'image' || type === 'qrcode') {
      const url = type === 'image' ? asString(props.image_url) : asString(props.qrcode_url)
      if (!isAllowedImageURL(url)) {
        errors.push(`blocks[${index}] 链接必须为 https/http 或占位符`)
      }
    }
  })
  return errors
}

export interface LayoutTemplateValidation {
  ok: boolean
  errors: string[]
}

/** validateTemplate 聚合区块与主题校验；schema_version 由调用方对照 LAYOUT_SCHEMA_VERSION。 */
export function validateTemplate(input: { blocks: unknown; theme: unknown }): LayoutTemplateValidation {
  const errors = [...validateBlocks(input.blocks), ...validateThemeTokens(themeTokensOf(input.theme))]
  return { ok: errors.length === 0, errors }
}

function themeTokensOf(theme: unknown): unknown {
  const record = asRecord(theme)
  if (!record) return theme
  return record.tokens
}
