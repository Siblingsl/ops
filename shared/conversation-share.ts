// B-06 / D-238：对话工作区内显式共享与导出的前后端共享契约。
// 红线：默认不共享；未共享对话对管理员及其他成员不可见；导出必须脱敏；不提供批量接口。

export type SharePermission = 'readonly' | 'comment'

export type ExportFormat = 'markdown' | 'json'

export interface ConversationShareDTO {
  id: string
  conversation_id: string
  shared_with_user_id: string
  shared_with_username: string
  permission: SharePermission
  created_by: string
  created_at: string
  expires_at?: string | null
  revoked_at?: string | null
  active: boolean
}

export interface SharedConversationDTO {
  conversation_id: string
  title: string
  permission: SharePermission
  shared_at: string
  last_message_at?: string | null
  owner_username: string
}

export interface WorkspaceMemberDTO {
  user_id: string
  username: string
  role: string
  status: string
}

export const SHARE_PERMISSION_LABELS: Record<SharePermission, string> = {
  readonly: '只读',
  comment: '可评论',
}

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  markdown: 'Markdown',
  json: 'JSON',
}

/** conversationShareFilename 生成导出下载文件名；保留中文与字母数字，其余折叠为连字符。 */
export function conversationShareFilename(title: string, format: ExportFormat): string {
  const base = (title || '对话导出')
    .trim()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  const ext = format === 'markdown' ? 'md' : format
  return `${base || 'conversation-export'}.${ext}`
}
