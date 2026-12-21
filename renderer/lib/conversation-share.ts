import { del, get, post, rawRequest } from './api'

export * from '../../shared/conversation-share'

import type {
  ConversationShareDTO,
  ExportFormat,
  SharedConversationDTO,
  WorkspaceMemberDTO,
} from '../../shared/conversation-share'

export interface CreateShareBody {
  shared_with_user_id: string
  permission: 'readonly' | 'comment'
  expires_at?: string | null
}

export type {
  ConversationShareDTO,
  ExportFormat,
  SharedConversationDTO,
  WorkspaceMemberDTO,
}

/** 列出某对话的共享记录：本人可见全部，被共享人仅见自己的记录。 */
export function listConversationShares(conversationId: string) {
  return get<ConversationShareDTO[]>(`/agent/conversations/${conversationId}/shares`)
}

/** 创建/更新共享（同接收人唯一约束；重复提交更新权限与到期时间）。 */
export function createConversationShare(conversationId: string, body: CreateShareBody) {
  return post<ConversationShareDTO>(`/agent/conversations/${conversationId}/shares`, body)
}

/** 撤销共享：对话本人、共享创建者或接收人可操作。 */
export function revokeConversationShare(shareId: string) {
  return del<{ ok: boolean; id: string }>(`/agent/conversation-shares/${shareId}`)
}

/** 共享给我的对话列表。 */
export function listSharedConversations() {
  return get<SharedConversationDTO[]>('/agent/shared-conversations')
}

/** 工作区成员（共享对象选择）。 */
export function listWorkspaceMembers() {
  return get<WorkspaceMemberDTO[]>('/workspaces/current/members')
}

/** 拉取脱敏导出产物（Markdown / JSON）；PDF 由桌面 printToPDF 生成。 */
export async function exportConversation(conversationId: string, format: ExportFormat): Promise<Blob> {
  const res = await rawRequest('GET', `/agent/conversations/${conversationId}/export?format=${format}`)
  return res.blob()
}
