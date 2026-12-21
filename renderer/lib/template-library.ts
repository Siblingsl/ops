// B-07 / UB-07-4：创作模板库纯逻辑（标签归一、推荐打分、副本命名、通过率格式化）。
// 与服务端 creation_template_enhance.go 的口径保持一致；本模块不依赖 React，便于单测直挂。

export interface TemplateStepView {
  heading: string
  key_point?: string
  role?: string
}

export interface CreationTemplateView {
  id: string
  platform: string
  content_format: string
  name: string
  builtin: boolean
  structure: TemplateStepView[]
  prompt_addon: string
  section_min: number
  section_max: number
  tone: string
  tags: string[]
  meta: Record<string, unknown>
  revision: number
  updated_at?: string
}

export interface TemplateVersionView {
  id: string
  revision: number
  snapshot: Record<string, unknown>
  note: string
  created_at: string
}

export interface TemplateImpact {
  template_id: string
  work_count: number
  check_items: number
  check_passed: number
  check_pass_rate: number
  works_with_check: number
  works_with_publish: number
  available_metrics: string[]
}

export interface RecommendedTemplate {
  template: CreationTemplateView
  score: number
  tag_overlap: number
  matches_platform: boolean
  matches_format: boolean
  reasons: string[]
}

/** 去空白、去重、去掉空标签；返回新数组。 */
export function normalizeTags(tags?: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of tags ?? []) {
    const tag = (raw ?? '').trim()
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    out.push(tag)
  }
  return out
}

function lowerTrim(v: string): string {
  return (v ?? '').trim().toLowerCase()
}

/** 账号标签与模板标签的命中数（忽略大小写与空白）。 */
export function tagHitCount(templateTags: readonly string[], accountTags: readonly string[]): number {
  const accountSet = new Set(accountTags.map(lowerTrim).filter(Boolean))
  let hit = 0
  for (const tag of templateTags) {
    if (accountSet.has(lowerTrim(tag))) hit++
  }
  return hit
}

export interface RecommendScore {
  score: number
  tagOverlap: number
  platformMatch: boolean
  formatMatch: boolean
  reasons: string[]
}

/**
 * 推荐打分：标签命中 ×3 + 平台匹配 ×2 + 形态匹配 ×2（与后端口径一致）。
 * 分数 ≤0 的项不进建议；reasons 为可读命中理由。
 */
export function recommendScore(
  template: Pick<CreationTemplateView, 'tags' | 'platform' | 'content_format'>,
  accountTags: readonly string[],
  accountPlatform: string,
  accountFormat: string,
): RecommendScore {
  const overlap = tagHitCount(template.tags ?? [], accountTags)
  const platformMatch = template.platform === '' || template.platform === accountPlatform
  const formatMatch = template.content_format === accountFormat
  const score = overlap * 3 + (platformMatch ? 2 : 0) + (formatMatch ? 2 : 0)
  const reasons: string[] = []
  if (overlap > 0) {
    const hits = (template.tags ?? []).filter((tag) => accountSetHas(accountTags, tag))
    reasons.push(`标签命中：${hits.join('、')}`)
  }
  if (platformMatch) reasons.push('平台匹配')
  if (formatMatch) reasons.push('形态匹配')
  return { score, tagOverlap: overlap, platformMatch, formatMatch, reasons }
}

function accountSetHas(accountTags: readonly string[], tag: string): boolean {
  return accountTags.map(lowerTrim).includes(lowerTrim(tag))
}

/** 副本命名：原名 + 副本，截断到 20 个字符（与后端 20 字上限一致）。 */
export function copyTemplateName(sourceName: string): string {
  const base = `${(sourceName ?? '').trim()} 副本`
  const runes = Array.from(base)
  return runes.length > 20 ? runes.slice(0, 20).join('') : base
}

/** 检查通过率：无检查项返回 0；展示为百分比字符串。 */
export function formatPassRate(passed: number, total: number): string {
  if (total <= 0) return '—'
  return `${Math.round((passed / total) * 100)}%`
}
