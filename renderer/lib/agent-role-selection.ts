// 执行角色（AgentRole）选择在「账户菜单（桌面用户菜单）」与「AI 对话页」之间共享。
// 仅本会话内存态，按用户/工作区隔离；默认空 = 不指定角色。
// 这里只做选择状态共享，不写工作区数据；可用性/写权限仍由既有选择器守卫与服务端校验。
import { useEffect, useState } from 'react'
import { useMe } from './session'

const ROLE_CHANGED = 'ops:agent-role-changed'

let scopeKey: string | undefined
let sharedRoleID = ''

function resolveScope(userId?: string, workspaceId?: string) {
  return userId && workspaceId ? `${userId}:${workspaceId}` : undefined
}

export function getSelectedAgentRoleID(userId?: string, workspaceId?: string) {
  const key = resolveScope(userId, workspaceId)
  return key === scopeKey ? sharedRoleID : ''
}

export function setSelectedAgentRoleID(userId?: string, workspaceId?: string, id = '') {
  scopeKey = resolveScope(userId, workspaceId)
  sharedRoleID = id ?? ''
  window.dispatchEvent(new Event(ROLE_CHANGED))
}

/** 跨菜单/页面共享的当前执行角色选择；切换工作区或登录身份后自动回到默认（无角色）。 */
export function useAgentRoleSelection() {
  const { data: me } = useMe()
  const userId = me?.user_id ?? me?.username
  const workspaceId = me?.workspace.id
  const [roleID, setRoleIDState] = useState(() => getSelectedAgentRoleID(userId, workspaceId))

  useEffect(() => {
    const sync = () => setRoleIDState(getSelectedAgentRoleID(userId, workspaceId))
    window.addEventListener(ROLE_CHANGED, sync)
    return () => window.removeEventListener(ROLE_CHANGED, sync)
  }, [userId, workspaceId])

  const setRoleID = (id: string) => setSelectedAgentRoleID(userId, workspaceId, id)
  return [roleID, setRoleID] as const
}
