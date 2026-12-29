import { Keyboard } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, cn, Notice, PageHeader, Switch } from '@/components/ui'
import { confirm } from '@/components/dialog'
import { errorMessage } from '@/lib/api'
import { getPlatformCollectionDisabledInfo, useDesktopCapabilities } from '@/lib/desktop-capabilities'
import type { UserPrefs } from '@/lib/types'
import { ghostKeys, usePrefs, useSavePrefs } from '@/lib/v3'
import { useSettingsDraft } from '@/lib/desktop-settings'
import { isElectronDesktop, setDesktopMotion, type DesktopClientDiagnostics, type DesktopClientHealth, type DesktopUpdateStatus } from '@/lib/desktop-presentation.js'
import { checkDesktopUpdate, exportDesktopClientDiagnostics, getDesktopClientDiagnostics, getDesktopUpdateStatus, hasDesktopBridgeMethod, invokeDesktopInBrowse, subscribeDesktopClientHealth, subscribeDesktopUpdateStatus } from '@/lib/platform-bridge'
import DesktopUpdateDialog from '@/components/desktop-update-dialog'
import ClientStatusCard from '@/pages/settings/ClientStatusCard'

// POLISH-02（docs/43 §4 第 3.2 条）：诊断摘要的中文映射——只做展示，不改写任何状态的真实含义，
// 读不到的状态一律如实显示「不可读」，绝不伪造成在线或健康。
const diagnosticsConnectionLabels = { online: '已连接', offline: '离线', unknown: '状态未知' } as const
const diagnosticsChannelLabels = { disconnected: '未连接', connecting: '连接中', ready: '已连接', error: '通道异常' } as const

const costTierOptions = [
  { value: 'economy', label: '省钱', desc: '优先用便宜、快速的模型，适合整理笔记、打标签等轻任务。' },
  { value: 'standard', label: '标准', desc: '默认档位，兼顾质量与花费。' },
  { value: 'quality', label: '高质量', desc: '优先用效果最好的模型，适合重要文章；token 花费更高。' },
] as const

function Row({ title, desc, children }: { title: string; desc?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 px-5 py-3.5">
      <div className="min-w-0">
        <div className="text-sm font-medium text-mist-800">{title}</div>
        {desc && <p className="mt-0.5 text-xs leading-relaxed text-mist-500">{desc}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function Choice<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg bg-mist-100 p-1">
      {options.map((o) => (
        <button key={String(o.value)} type="button" onClick={() => onChange(o.value)}
          className={cn('h-7 cursor-pointer rounded-md px-3 text-xs font-medium transition', value === o.value ? 'bg-white text-mist-900 shadow-sm' : 'text-mist-500 hover:text-mist-800')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Preferences (EX-K-02 / EX-K-03 / S3): per-user editor behaviour, cost tier and the opt-in UX events. */
export default function Preferences() {
  const prefs = usePrefs()
  const save = useSavePrefs()
  const navigate = useNavigate()
  const desktop = isElectronDesktop(navigator.userAgent)
  // OPT-U06（docs/43 §4）：只读能力查询与账号连接卡共用缓存，服务端关闭时在此明确说明原因。
  const capabilitiesQuery = useDesktopCapabilities(desktop)
  const platformDisabled = getPlatformCollectionDisabledInfo(capabilitiesQuery.data)
  const [reducedMotion, setReducedMotion] = useState(() => document.documentElement.dataset.reducedMotion === 'true')
  const [health, setHealth] = useState<DesktopClientHealth | null>(null)
  // OPT-E02（docs/43 §5）：设置页的版本与更新入口。状态来自主进程只读推送/查询，
  // 渲染器不直接请求版本接口，也不发起任何下载。
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus | null>(null)
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  // POLISH-02（docs/43 §4 第 3.2 条）：本机连接/运行/版本诊断只读摘要与脱敏导出。
  // 摘要来自主进程 16 键白名单通道；读不到就显示错误，不伪造在线或健康状态。
  const [clientDiagnostics, setClientDiagnostics] = useState<DesktopClientDiagnostics | null>(null)
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null)
  const [refreshingDiagnostics, setRefreshingDiagnostics] = useState(false)
  const [exportingDiagnostics, setExportingDiagnostics] = useState(false)
  const refreshClientDiagnostics = useCallback(async () => {
    if (!hasDesktopBridgeMethod('getClientDiagnostics')) return
    setRefreshingDiagnostics(true)
    try {
      const result = await getDesktopClientDiagnostics()
      if (!result.ok) {
        setClientDiagnostics(null)
        setDiagnosticsError(result.message)
        return
      }
      setClientDiagnostics(result.diagnostics)
      setDiagnosticsError(null)
    } catch {
      setClientDiagnostics(null)
      setDiagnosticsError('读取本机诊断状态失败，请稍后重试')
    } finally {
      setRefreshingDiagnostics(false)
    }
  }, [])
  useEffect(() => {
    if (!desktop || !hasDesktopBridgeMethod('getClientDiagnostics')) return
    void refreshClientDiagnostics()
  }, [desktop, refreshClientDiagnostics])
  const exportDiagnostics = async () => {
    if (!hasDesktopBridgeMethod('exportClientDiagnostics')) {
      toast.info('当前环境不支持导出脱敏诊断信息')
      return
    }
    setExportingDiagnostics(true)
    try {
      const result = await exportDesktopClientDiagnostics()
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      // 用户取消保存时静默返回：既不算成功，也不报错。
      if (result.canceled) return
      toast.success('已导出脱敏诊断信息', { duration: 1500 })
    } catch {
      toast.error('导出脱敏诊断信息失败，请稍后重试')
    } finally {
      setExportingDiagnostics(false)
    }
  }
  useEffect(() => {
    if (!desktop) return
    const unsubscribe = subscribeDesktopClientHealth(setHealth)
    const syncMotion = (event: Event) => setReducedMotion(Boolean((event as CustomEvent<boolean>).detail))
    window.addEventListener('ops:desktop-motion', syncMotion)
    return () => { unsubscribe(); window.removeEventListener('ops:desktop-motion', syncMotion) }
  }, [desktop])
  useEffect(() => {
    if (!desktop) return
    if (!hasDesktopBridgeMethod('onUpdateStatus')) return
    let alive = true
    const unsubscribe = subscribeDesktopUpdateStatus(setUpdateStatus)
    void getDesktopUpdateStatus().then((result) => {
      if (alive && result.ok) setUpdateStatus(result.status)
    }).catch(() => undefined)
    return () => { alive = false; unsubscribe() }
  }, [desktop])
  useSettingsDraft(false, save.isPending)
  const set = (p: Partial<UserPrefs>) => save.mutate(p, { onError: (e) => toast.error(errorMessage(e)), onSuccess: () => toast.success('已保存', { duration: 1200 }) })
  const updateStatusText = updateStatus
    ? updateStatus.status === 'checking'
      ? '正在检查…'
      : updateStatus.status === 'idle'
        ? '尚未检查'
        : updateStatus.updateAvailable && updateStatus.latestVersion
          ? `发现新版本 v${updateStatus.latestVersion}`
          : updateStatus.status === 'error'
            ? `检查失败：${updateStatus.error || '请稍后重试'}`
            : updateStatus.status === 'unconfigured' || !updateStatus.latestVersion
              ? '服务端未配置更新源'
              : '已是最新版本'
    : '尚未检查'
  const currentVersionText = updateStatus?.currentVersion ? `v${updateStatus.currentVersion}` : '未知'
  const checkUpdate = async () => {
    if (!hasDesktopBridgeMethod('checkUpdate')) {
      toast.info('当前环境不支持客户端更新检查')
      return
    }
    setCheckingUpdate(true)
    try {
      const result = await checkDesktopUpdate()
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      setUpdateStatus(result.status)
      if (result.status.status === 'error') toast.error(result.status.error || '检查更新失败')
      else if (result.status.updateAvailable && result.status.latestVersion) {
        toast.success(`发现新版本 v${result.status.latestVersion}`, { duration: 1500 })
      } else if (result.status.status === 'unconfigured' || !result.status.latestVersion) {
        toast.info('服务端未配置更新源')
      } else {
        toast.success('已是最新版本', { duration: 1200 })
      }
    } catch {
      toast.error('检查更新失败，请稍后重试')
    } finally {
      setCheckingUpdate(false)
    }
  }
  return (
    <div className="max-w-3xl animate-fade-in">
      <PageHeader title="偏好设置" desc="只影响你自己，写作偏好随账号保存；AI 档位在「AI 接入（模型配置）」的用途与模型里为每档指定具体模型（原「模型配置」入口仍保留可访问）。"
        action={<Button icon={<Keyboard className="size-4" />} onClick={() => window.dispatchEvent(new Event('ops:shortcuts'))}>查看快捷键</Button>} />
      {desktop && <Card className="mb-5">
        <CardHeader title="此电脑" desc="以下设置和状态只针对当前客户端。" />
        <div className="divide-y divide-mist-100">
          <Row title="减少动态效果" desc="减少界面动画，设置立即生效。">
            <Switch label="减少动态效果" checked={reducedMotion} onChange={(value) => {
              if (setDesktopMotion(document, window.localStorage, value) === null) return
              setReducedMotion(value)
              window.open(`ops-desktop://ui/motion/${value ? 'reduce' : 'soft'}`, '_blank', 'noopener,noreferrer')
            }} />
          </Row>
          <Row title="平台采集状态" desc={platformDisabled
            ? '服务端平台采集已暂停，本机不会发送采集与状态心跳。'
            : ([health?.presence.message, health?.collection.message].filter(Boolean).join('；') || '等待客户端状态')}>
            <span className={cn('text-sm', platformDisabled ? 'font-medium text-gamboge-700' : 'text-mist-500')}>{platformDisabled
              ? '服务端已暂停采集'
              : health?.collection.status === 'partial' || health?.collection.status === 'failed' ? '采集需处理' : health?.collection.status === 'running' ? '正在采集' : health?.presence.status === 'online' ? '平台在线' : health?.presence.status === 'error' ? '平台异常' : health?.presence.status === 'offline' ? '采集未启用' : '读取中'}</span>
          </Row>
          {platformDisabled && <div className="px-5 py-3">
            <Notice tone="gamboge" data-testid="preferences-platform-disabled-notice">{platformDisabled.hint}</Notice>
          </div>}
          {/* OPT-E02（docs/43 §5）：客户端版本与更新。检查不打断写稿，只有用户点「查看更新」才开弹窗。 */}
          <Row title="客户端版本与更新" desc={`当前版本 ${currentVersionText} · ${updateStatusText}`}>
            <div className="flex flex-wrap justify-end gap-2" data-testid="desktop-update-row">
              {updateStatus?.updateAvailable && updateStatus.latestVersion && (
                <Button size="sm" variant="secondary" onClick={() => setUpdateDialogOpen(true)}>查看更新</Button>
              )}
              <Button size="sm" variant="secondary" loading={checkingUpdate} onClick={checkUpdate}
                data-testid="desktop-check-update-btn">检查更新</Button>
            </div>
          </Row>
          {/* OPT-U04（docs/43 §4）：本机状态与诊断在偏好设置里一键直达，不必再猜设置入口。 */}
          <Row title="本机客户端管理" desc="连接状态、账号设备与详细诊断仍在独立的本机设置页查看；本机 AI 接入（原本机模型配置）、密钥与平台扫码也只在那里完成。">
            <div className="flex flex-wrap justify-end gap-2" data-testid="desktop-local-settings-shortcuts">
              <Button size="sm" variant="secondary" onClick={() => navigate('/settings/local/connection')}>客户端连接</Button>
              <Button size="sm" variant="secondary" onClick={() => navigate('/settings/local/account-device')}>账号与设备</Button>
              <Button size="sm" variant="secondary" onClick={() => navigate('/settings/local/diagnostics')}>诊断与关于</Button>
            </div>
          </Row>
          {/* POLISH-02（docs/43 §4 第 3.2 条）：本机连接/运行/版本诊断只读摘要 + 一键导出脱敏诊断。
              只经平台桥访问桌面能力；读不到就如实报错，不伪造在线或健康。 */}
          <div data-testid="desktop-client-diagnostics-row">
            <Row
              title="本机连接与诊断"
              desc={(
                <span className="block" data-testid="desktop-client-diagnostics-summary">
                  {diagnosticsError
                    ? <span className="block text-gamboge-700">{diagnosticsError}</span>
                    : clientDiagnostics ? (
                      <>
                        <span className="block">业务连接：{diagnosticsConnectionLabels[clientDiagnostics.connectionState]} · 客户端 v{clientDiagnostics.appVersion} · Electron {clientDiagnostics.electronVersion} · {clientDiagnostics.platform}/{clientDiagnostics.arch}</span>
                        <span className="block">AI 执行模式：{clientDiagnostics.mode === 'desktop' ? `此客户端 AI（映射 v${clientDiagnostics.routeRevision}）` : '服务器 AI'} · 本机通道：{diagnosticsChannelLabels[clientDiagnostics.channelState]}{clientDiagnostics.channelMessage ? `（${clientDiagnostics.channelMessage}）` : ''}</span>
                        <span className="block">安全加密存储：{clientDiagnostics.storageAvailable ? '可用' : '不可用'} · 本机配置：{clientDiagnostics.localConfigAvailable ? '正常' : '无法读取'} · 设备登记：{clientDiagnostics.deviceRegistered === null ? '不可读' : clientDiagnostics.deviceRegistered ? '已登记' : '未登记'} · 本机模型：{clientDiagnostics.modelCount === null ? '不可读' : `${clientDiagnostics.modelCount} 个`} · 在途模型请求：{clientDiagnostics.activeModelRequests}</span>
                        {clientDiagnostics.reauthRequired && <span className="block text-gamboge-700">需重新验证：请到「账号与设备」重新登录后恢复本机任务。</span>}
                      </>
                    ) : (
                      <span className="block">
                        {hasDesktopBridgeMethod('getClientDiagnostics') ? '正在读取本机诊断状态…' : '当前客户端不支持本机诊断摘要，请升级客户端后重试。'}
                      </span>
                    )}
                </span>
              )}
            >
              <div className="flex flex-wrap justify-end gap-2">
                <Button size="sm" variant="secondary" loading={refreshingDiagnostics} onClick={() => void refreshClientDiagnostics()}
                  data-testid="desktop-refresh-diagnostics-btn">刷新状态</Button>
                <Button size="sm" variant="secondary" loading={exportingDiagnostics} onClick={() => void exportDiagnostics()}
                  data-testid="desktop-export-diagnostics-btn">导出脱敏诊断</Button>
              </div>
            </Row>
          </div>
        </div>
      </Card>}
      {desktop && <ClientStatusCard />}
      <Card className="mb-5">
        <CardHeader title="写作" desc="段落起草、续写与检查的默认行为" action={<Badge tone="ink">个人偏好</Badge>} />
        <div className="divide-y divide-mist-100">
          <Row title="每次生成几个候选" desc="选 3 个时会并排给出三个版本，你挑一个再改；更费 token。">
            <Choice value={prefs.default_variants} onChange={(v) => set({ default_variants: v })} options={[{ value: 1, label: '1 个' }, { value: 3, label: '3 个' }]} />
          </Row>
          <Row title="起草时参考我的历史作品" desc="从本账号过去的作品里找相似段落作为参考，引用会在「本次参考」里列出。">
            <Switch label="起草时参考我的历史作品" checked={prefs.use_history} onChange={(v) => set({ use_history: v })} />
          </Row>
          <Row title="边写边提示敏感词与广告法用语" desc="只做本地规则提示，不会自动修改正文；正式检查仍需在「检查」页逐条确认。">
            <Switch label="边写边提示敏感词与广告法用语" checked={prefs.live_lint} onChange={(v) => set({ live_lint: v })} />
          </Row>
          <Row title="续写建议（灰字）" desc={<>按 <b>{prefs.ghost_key}</b> 获取一小段续写建议，Tab 采纳，Esc 放弃。不会自动出现。</>}>
            <Switch label="续写建议（灰字）" checked={prefs.ghost_text} onChange={(v) => set({ ghost_text: v })} />
          </Row>
          {prefs.ghost_text && (
            <Row title="续写快捷键" desc="和输入法或系统快捷键冲突时换一个。">
              <Choice value={prefs.ghost_key} onChange={(v) => set({ ghost_key: v })} options={ghostKeys.map((k) => ({ value: k, label: k }))} />
            </Row>
          )}
          <Row title="起草完自动跳到下一个空段落">
            <Switch label="起草完自动跳到下一个空段落" checked={prefs.auto_jump_next_empty} onChange={(v) => set({ auto_jump_next_empty: v })} />
          </Row>
          <Row title="打开作品时默认进入专注模式" desc="隐藏侧栏，只留正文。随时可按 Ctrl+Shift+F 切换。">
            <Switch label="打开作品时默认进入专注模式" checked={prefs.focus_default} onChange={(v) => set({ focus_default: v })} />
          </Row>
          <Row title="先写结尾" desc="「现在最值得做的」会优先提示你先写结尾段，适合先定落点再写过程的习惯。">
            <Switch label="先写结尾" checked={prefs.write_ending_first} onChange={(v) => set({ write_ending_first: v })} />
          </Row>
        </div>
      </Card>
      <Card className="mb-5">
        <CardHeader title="AI 档位" desc="影响起草、改写等任务默认用哪一档模型；在 AI 接入 → 用途与模型里可为轻量辅助/质量档指定具体模型（原「模型配置」页面保留可访问）。" action={<Badge>草稿与改写</Badge>} />
        {/* AI-30（B07b）：旧「模型配置」入口软引导；仅加说明与链接，cost_tier 偏好保存逻辑保持不变。 */}
        <div className="px-5 pt-4">
          <Notice tone="ink" data-testid="preferences-ai-access-guide">
            模型与档位的具体配置已统一到「AI 接入（模型配置）」，可前往
            <Link to="/settings/models?focus=roles" className="mx-1 font-medium text-ink-600 underline underline-offset-2">AI 接入 · 用途与模型 →</Link>
            查看；旧「模型配置」入口仍可直接访问，本页档位偏好的保存方式不变。
          </Notice>
        </div>
        <div className="grid gap-2.5 p-5 sm:grid-cols-3">
          {costTierOptions.map((option) => {
            const active = prefs.cost_tier === option.value
            return <button key={option.value} type="button" aria-pressed={active} onClick={() => set({ cost_tier: option.value })}
              className={cn('cursor-pointer rounded-xl border p-3 text-left transition', active ? 'border-ink-500 bg-ink-50/70 shadow-sm' : 'border-mist-200 bg-white hover:border-mist-300 hover:bg-mist-50/50')}>
              <span className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-mist-900">{option.label}</span>
                {active && <Badge tone="ink">当前</Badge>}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-mist-500">{option.desc}</span>
            </button>
          })}
        </div>
      </Card>
      <Card>
        <CardHeader title="帮助我们改进" />
        <Row title="匿名记录使用体验事件" desc="只记录「打开了哪个功能、点了哪个按钮」这类事件名，不记录任何正文、标题或素材内容。默认关闭。">
          <Switch label="匿名记录使用体验事件" checked={prefs.ux_events} onChange={(v) => set({ ux_events: v })} />
        </Row>
      </Card>
      {desktop && <InBrowseDataCard />}
      {desktop && <DesktopUpdateDialog open={updateDialogOpen} onClose={() => setUpdateDialogOpen(false)} status={updateStatus} />}
    </div>
  )
}

// DEV-AI27-08g（27 §14.5）：浏览实例数据受控清理——只作用于内置浏览分区
// （persist:ops-inbrowse），不触碰业务登录态；与"OPS 证据"（agent 浏览证据，
// 由工作台/导出入口管理）分开展示，避免误清两类数据。
function InBrowseDataCard() {
  const [stats, setStats] = useState<{ cacheBytes: number | null; cookiesCount: number | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(async () => {
    try {
      const result = await invokeDesktopInBrowse('inbrowse:data-stats')
      if (result.ok && result.data && typeof result.data === 'object') setStats(result.data as { cacheBytes: number | null; cookiesCount: number | null })
    } catch { /* Web 或旧宿主：卡片本就不渲染 */ }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  const clear = async (kind: 'cache' | 'cookies') => {
    const ok = await confirm({
      title: kind === 'cache' ? '清理浏览缓存？' : '清理浏览 Cookies 与站点数据？',
      desc: kind === 'cache'
        ? '只会清理内置浏览页签的 HTTP 缓存，不影响登录状态。'
        : '会清理内置浏览页签的 Cookies 与站点数据；这些站点需要重新登录。OPS 本身的登录状态不受影响。',
      confirmText: kind === 'cache' ? '清理缓存' : '清理站点数据',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const result = await invokeDesktopInBrowse('inbrowse:clear-data', kind)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(kind === 'cache' ? '已清理浏览缓存' : '已清理浏览 Cookies 与站点数据', { duration: 1600 })
      await refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '清理失败')
    } finally {
      setBusy(false)
    }
  }
  const fmtBytes = (n: number | null) => n === null ? '未知' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
  return <Card className="mt-5">
    <CardHeader title="浏览数据" desc="只清理内置浏览页签的缓存与 Cookies（浏览实例自己的数据）。业务登录态、OPS 浏览证据与作品数据都不在这里，不受影响。要在工作台清理 OPS 浏览证据，请使用对应工作台入口，勿混淆两类数据。" />
    <div className="divide-y divide-mist-100">
      <Row title="浏览缓存" desc={`内置浏览页签的 HTTP 缓存，当前 ${stats ? fmtBytes(stats.cacheBytes) : '读取中'}。清理不影响任何登录状态。`}>
        <Button variant="secondary" disabled={busy} onClick={() => void clear('cache')}>清理缓存</Button>
      </Row>
      <Row title="浏览 Cookies 与站点数据" desc={`内置浏览页签各站点留下的 Cookies/本地存储，当前 ${stats ? `${stats.cookiesCount ?? '未知'} 条 Cookies` : '读取中'}。清理后内置浏览里登录过的站点需要重新登录；OPS 本身的登录不受影响。`}>
        <Button variant="secondary" disabled={busy} onClick={() => void clear('cookies')}>清理站点数据</Button>
      </Row>
    </div>
  </Card>
}
