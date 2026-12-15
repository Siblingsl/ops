import type { DefinitionFields } from './skill-canon'
import { availablePlatforms } from './platform-registry'

export type SkillDef = DefinitionFields
export interface SkillDefinition extends SkillDef {
  id: string
  scope: string
  account_id: string | null
  revision: number
  content_hash: string
  origin: string
  source_key: string
  procedure?: SkillProcedureStep[]
  procedure_version?: number
  source_run_id?: string | null
  distill_confidence?: string | null
  replay_policy?: string
  created_by: string | null
  created_at: string | null
  updated_at: string | null
}
export interface SkillWarning { code: string; field: string; message: string }
export type SkillForm = SkillDef & { scope: string; account_id: string | null }
export interface SkillList { items: SkillDefinition[]; next_cursor: string | null; total: number }
export interface SkillOutcomeHistory {
  uses: number
  adopted: number
  published: number
  adopt_rate: number
  by_task: { task_type: string; uses: number; adopted: number; published: number; adopt_rate: number }[]
}
export interface SkillOutcomeBrief {
  uses: number
  adopted: number
  adopt_rate: number
}
export interface SkillComboWarning {
  account_id: string
  account_name?: string
  other_skill_id: string
  other_name: string
  score: number
  reason: string
  outcome_self: SkillOutcomeBrief
  outcome_other: SkillOutcomeBrief
  suggested_exclude_skill_id: string
}
export interface SkillImpact {
  base_revision: number
  affected_bindings: number
  accounts: { id: string; name: string; workspace_name: string; bindings: number }[]
  impact_token: string
  history?: SkillOutcomeHistory
  combo_warnings?: SkillComboWarning[]
}
/** DEEP-04：保存前 DefinitionFields 结构化 diff。 */
export interface SkillFieldChange {
  field: string
  from?: unknown
  to?: unknown
  redacted?: boolean
}
export interface SkillDiff {
  base_revision: number
  from_hash: string
  to_hash: string
  unchanged: boolean
  changes: SkillFieldChange[]
  prompt_affecting: boolean
  affected_task_types: string[]
}
// D-232：技能适用平台/形态由平台注册表派生，禁止手抄清单。
export const skillPlatforms = availablePlatforms().map((p) => ({ value: p.key, label: p.label }))
export const skillFormats = (() => {
  const seen = new Set<string>()
  const out: { value: string; label: string }[] = []
  for (const p of availablePlatforms()) {
    for (const f of p.formats) {
      if (f.status !== 'available' || seen.has(f.key)) continue
      seen.add(f.key)
      out.push({ value: f.key, label: f.label })
    }
  }
  return out
})()
export const skillTasks = [
  'outline', 'section_draft', 'section_edit', 'title', 'summary', 'rewrite_plan',
  'section_rewrite', 'comic_storyboard', 'comic_panel_text', 'comic_rewrite',
  'section_continue', 'hook_suggest', 'topic_suggest', 'topic_hot_suggest',
  'image_suggest', 'organize_notes', 'daily_recommend', 'strategy_outline',
  'tag_suggest', 'outline_review', 'read_through', 'polish_check', 'fix_suggest', 'layout_suggest', 'copilot_chat',
]
const reasons: Record<string, string> = {
  builtin_retired: '内置版本已退役', disabled: '技能已停用', task_disabled: '生成入口未开启',
  agent_disabled: '智能体入口未开启', platform_mismatch: '平台不匹配', format_mismatch: '作品形态不匹配',
  task_mismatch: '任务不在适用范围', candidate_limit: '超出入选上限', budget_exceeded: '超出装配预算',
  not_loaded: '未在智能体中加载',
}
export function skillReasonText(reason: string | null | undefined) { return reason ? reasons[reason] ?? reason : '' }
export function skillScopeLabel(scope: string) {
  return scope === 'builtin' ? '内置' : scope === 'workspace' ? '工作区' : scope === 'account' ? '账号' : '个人'
}
// 只拣选契约允许的字段，不能将列表 DTO 的 ID、归属或时间混入 PUT。
export function skillFields(form: SkillDef): SkillDef {
  return {
    name: form.name, summary: form.summary, triggers: form.triggers, instructions: form.instructions,
    platforms: form.platforms, content_formats: form.content_formats, task_types: form.task_types,
    task_enabled: form.task_enabled, agent_enabled: form.agent_enabled, status: form.status,
  }
}
export function emptySkillForm(): SkillForm {
  return {
    name: '', summary: '', triggers: '', instructions: '', platforms: [], content_formats: [], task_types: [],
    task_enabled: true, agent_enabled: true, status: 'active', scope: 'personal', account_id: '',
  }
}

// REF41 A5：流程技能 procedure（docs/41 §A5；D-211）。
export interface SkillProcedureStep {
  seq: number
  title: string
  action: string
  tool?: string
  inputs?: Record<string, unknown>
  outputs?: Record<string, unknown>
  requires?: string[]
  gate: 'none' | 'confirm'
}

export interface SkillProcedureMeta {
  procedure_version: number
  source_run_id: string | null
  distill_confidence: string | null
  replay_policy: string
}
