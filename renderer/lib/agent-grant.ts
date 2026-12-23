// B-11 / D-250.15：受限一次性授权（首批只读）前端契约。
// 红线：逐项申请 / 逐项执行 / 单项重试 / 撤销未执行项；不提供整份清单自动执行入口；
// token 仅在内存展示一次，不写本机持久存储、不落日志。
import { getPage, post } from './api'
import type { WorkListItem } from './types'

export const AGENT_GRANT_FEATURE_FLAG = 'agent_batch_grant'
export const AGENT_GRANT_MAX_ITEMS = 20
export const AGENT_GRANT_TTL_MINUTES = 15

/** 首批允许的动作类型：只读查询 / 本地确定性汇总。 */
export type AgentGrantActionType = 'readonly' | 'summary'

export const AGENT_GRANT_ACTION_READONLY: AgentGrantActionType = 'readonly'
export const AGENT_GRANT_ACTION_SUMMARY: AgentGrantActionType = 'summary'

export interface AgentGrantItemView {
  item_id: string
  item_hash: string
}

export interface AgentGrantView {
  id: string
  action_type: AgentGrantActionType
  items: AgentGrantItemView[]
  manifest_hash: string
  max_items: number
  ttl_minutes: number
  expires_at: string
  created_at: string
  /** 一次性 token：仅创建响应返回，前端只存内存，不持久化、不回显到历史。 */
  token?: string
}

export interface AgentGrantResultSummary {
  work_id: string
  title: string
  content_format: string
  format_family: string
  status: string
  account_name: string
  revision: number
  updated_at: string
  /** summary 动作专属：动作类型 / 确定性汇总文本 / 段落数 / 正文字符数；readonly 响应不携带。 */
  action_type?: AgentGrantActionType
  summary_text?: string
  section_count?: number
  body_chars?: number
}

export interface AgentGrantApplyResult {
  grant_id: string
  item_id: string
  status: 'succeeded' | 'failed' | 'denied' | string
  attempt: number
  result?: AgentGrantResultSummary
  result_digest: string
  expires_at: string
}

/**
 * 创建受限授权清单；item_hash 由服务端按本工作区真实对象状态回填。
 * actionType 默认 readonly，保持旧客户端 / 旧调用兼容；summary 为本地确定性汇总。
 */
export function createAgentGrant(
  items: Array<{ item_id: string }>,
  actionType: AgentGrantActionType = AGENT_GRANT_ACTION_READONLY,
): Promise<AgentGrantView> {
  return post<AgentGrantView>('/agent/grants', { action_type: actionType, items })
}

/** 单项执行：一次请求只作用于清单项中的一项；不接受数组 / 批量参数。 */
export function applyAgentGrantItem(
  grantId: string,
  itemId: string,
  token: string,
  itemHash: string,
): Promise<AgentGrantApplyResult> {
  return post<AgentGrantApplyResult>(`/agent/grants/${grantId}/items/${itemId}/apply`, { token, item_hash: itemHash })
}

/** 撤销未执行项；已成功项不受影响。 */
export function revokeAgentGrant(grantId: string): Promise<{ ok: boolean; id: string; revoked: boolean }> {
  return post<{ ok: boolean; id: string; revoked: boolean }>(`/agent/grants/${grantId}/revoke`, {})
}

/** 拉取当前账号作品列表（只读），供逐项勾选授权使用。 */
export function listGrantableWorks(accountId: string, query: string) {
  return getPage<WorkListItem>(`/accounts/${accountId}/works?q=${encodeURIComponent(query)}&limit=50`)
}
