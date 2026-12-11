import { createContext, useCallback, useContext, useEffect, useId } from 'react'
import { Wrench } from 'lucide-react'
import { desktopSettingsLabel, settingsEntries, settingsEntryFor, settingsGroupOf, type SettingsEntry } from './settings-registry'

export { currentAccountSettingsPath } from './settings-registry'
export { ADVANCED_SETTINGS_GROUP, SETTINGS_GROUP_ORDER } from './settings-registry'
export type { SettingsEntry, SettingsGroupName, SettingsScope } from './settings-registry'
export { settingsGroupOf }

/** 桌面设置窗的条目清单 = 同一事实源（GL-02），仅此处按桌面呈现取别名并隐藏 Web 专属页与 D-224 软冻结项。 */
export const desktopSettingsEntries = settingsEntries.filter((entry) => !entry.desktopHidden && !entry.frozenHidden)

/** 数据与工具目录：不进入 28 项注册表/左导航，只作为设置窗标题区入口的目录页。 */
export const DESKTOP_TOOL_CATALOG_PATH = '/settings/tools'
const toolCatalogEntry: SettingsEntry = {
  path: DESKTOP_TOOL_CATALOG_PATH,
  label: '工具目录',
  desktopLabel: '工具目录',
  group: '高级与诊断',
  scope: '工作区',
  icon: Wrench,
  keywords: '数据与工具 工具目录 导出 用量 质量 日志 回收站 系统管理 热点采集',
}

// D-224 软冻结：desktopSettingsPanel 保持原样，不加 frozenHidden 判断。
// 冻结项只从导航列表与搜索里消失，紧急排障仍可用深链直达（/settings/desktop-ai、/settings/mail 的路由挂在 DesktopSettingsContent）。
export function desktopSettingsPanel(pathname: string) {
  if (pathname.replace(/\/$/, '') === DESKTOP_TOOL_CATALOG_PATH) return toolCatalogEntry
  const entry = settingsEntryFor(pathname)
  return entry?.tool || entry?.desktopHidden ? undefined : entry
}

/** 设置窗里显示的当前项名称（含桌面别名）。 */
export function desktopSettingsEntryLabel(entry: SettingsEntry) {
  return desktopSettingsLabel(entry)
}

export const DESKTOP_ACCOUNT_CREATE_REQUEST = 'ops:desktop-account-create-request'
export const DESKTOP_ACCOUNT_CREATE_READY = 'ops:desktop-account-create-ready'
export const DESKTOP_ACCOUNT_SWITCHER_REQUEST = 'ops:desktop-account-switcher-request'
export const DESKTOP_ACCOUNT_SWITCHER_READY = 'ops:desktop-account-switcher-ready'
export const DESKTOP_ACCOUNT_SWITCHER_FROM_SETTINGS_REQUEST = 'ops:desktop-account-switcher-from-settings-request'
export const DESKTOP_LEAVE_GUARD_REQUEST = 'ops:desktop-leave-guard-request'
export const DESKTOP_LEAVE_GUARD_RELEASE = 'ops:desktop-leave-guard-release'
export const DESKTOP_LOCAL_SETTINGS_REQUEST = 'ops:desktop-local-settings-request'

export function requestDesktopLeaveGuard(reserveNavigation = false, draftOnly = false) {
  const checks: Array<() => Promise<boolean>> = []
  const grants: Array<() => void> = []
  window.dispatchEvent(new CustomEvent(DESKTOP_LEAVE_GUARD_REQUEST, {
    detail: {
      reserveNavigation,
      draftOnly,
      register: (check: () => Promise<boolean> | boolean) => checks.push(async () => check()),
      grant: (onAllow: () => void) => grants.push(onAllow),
    },
  }))
  return Promise.all(checks.map((check) => check())).then((results) => {
    const allowed = results.every(Boolean)
    if (allowed) grants.forEach((grant) => grant())
    return allowed
  })
}

export function releaseDesktopLeaveGuard() {
  window.dispatchEvent(new Event(DESKTOP_LEAVE_GUARD_RELEASE))
}

export function requestDesktopAccountSwitcher() {
  window.dispatchEvent(new Event(DESKTOP_ACCOUNT_SWITCHER_FROM_SETTINGS_REQUEST))
}

/** 桌面端「打开设置窗」入口：独立工具页跳出去后，靠它回到设置窗（ST-06）。 */
export function requestOpenSettings() {
  window.opsDesktopSettings?.openSettings()
}

interface SettingsContextValue {
  updateDraft: (id: string, dirty: boolean, busy: boolean) => void
  isBusy: () => boolean
}

export const DesktopSettingsContext = createContext<SettingsContextValue | null>(null)
export const useEmbeddedSettings = () => useContext(DesktopSettingsContext) !== null

/** 表单自身声明草稿状态；普通 Web 页面没有设置窗上下文，不改变其行为。 */
export function useSettingsDraft(dirty: boolean, busy = false) {
  const context = useContext(DesktopSettingsContext)
  const id = useId()
  const update = context?.updateDraft
  useEffect(() => {
    update?.(id, dirty, busy)
    return () => update?.(id, false, false)
  }, [update, id, dirty, busy])
  return useCallback(() => update?.(id, false, false), [update, id])
}
