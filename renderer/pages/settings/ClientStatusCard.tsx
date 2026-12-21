// E-06 / UE-06-1（docs/46 E-06）：客户端连接状态、本地缓存占用与二次确认清理、诊断导出入口。
// 只经 @/lib/platform-bridge 既有固定意图；桥或方法缺失时如实降级，不伪造在线、健康或延迟。
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button, Card, CardHeader, cn, Notice } from '@/components/ui'
import { confirm } from '@/components/dialog'
import {
  exportDesktopClientDiagnostics,
  getDesktopClientDiagnostics,
  getDesktopBridge,
  hasDesktopBridgeMethod,
  invokeDesktopInBrowse,
  subscribeDesktopClientHealth,
} from '@/lib/platform-bridge'
import type { DesktopClientDiagnostics, DesktopClientHealth } from '@/lib/desktop-presentation.js'

const reachabilityLabels = { online: '已连接', offline: '离线', unknown: '状态未知', error: '连接异常' } as const
const channelLabels = { disconnected: '未连接', connecting: '连接中', ready: '已连接', error: '通道异常' } as const

type Reachability = keyof typeof reachabilityLabels

type CacheStats = { cacheBytes: number | null; fileCount: number | null }

// 固定意图是可选探测点：旧宿主可能整桥存在但缺少下面三个方法，按方法判断而不是按桥判断。
// 缺失时走降级文案，不向主进程猜测任何通道名。
type ServerLatencyResult = { ok: boolean; latencyMs?: number; message?: string }
type LocalCacheStatsResult = { ok: boolean; cacheBytes?: number; fileCount?: number; message?: string }
type LocalCacheClearResult = { ok: boolean; cacheBytes?: number; fileCount?: number; message?: string }
type BridgeWithOptionalStatus = {
  getServerLatency?: () => Promise<ServerLatencyResult>
  getLocalCacheStats?: () => Promise<LocalCacheStatsResult>
  clearLocalCache?: () => Promise<LocalCacheClearResult>
}

function formatBytes(n: number | null): string {
  if (n === null) return '未知'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function Row({ title, desc, children }: { title: string; desc?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 px-5 py-3.5">
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium text-mist-800">{title}</div>
        {desc && <p className="mt-0.5 text-[12.5px] leading-relaxed text-mist-500">{desc}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

/** 客户端状态卡：连接可达性 / 延迟 / 当前模式、本机缓存占用与确认清理、脱敏诊断导出。 */
export default function ClientStatusCard() {
  const [health, setHealth] = useState<DesktopClientHealth | null>(null)
  const [diagnostics, setDiagnostics] = useState<DesktopClientDiagnostics | null>(null)
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [cache, setCache] = useState<CacheStats | null>(null)
  const [cacheBusy, setCacheBusy] = useState(false)
  const [latencyMs, setLatencyMs] = useState<number | null>(null)

  const refreshDiagnostics = useCallback(async () => {
    if (!hasDesktopBridgeMethod('getClientDiagnostics')) return
    setRefreshing(true)
    try {
      const result = await getDesktopClientDiagnostics()
      if (!result.ok) {
        setDiagnostics(null)
        setDiagnosticsError(result.message)
        return
      }
      setDiagnostics(result.diagnostics)
      setDiagnosticsError(null)
    } catch {
      setDiagnostics(null)
      setDiagnosticsError('读取本机诊断状态失败，请稍后重试')
    } finally {
      setRefreshing(false)
    }
  }, [])

  const refreshCache = useCallback(async () => {
    const bridge = getDesktopBridge() as BridgeWithOptionalStatus | null
    // 优先走客户端自有缓存目录的固定 IPC；旧宿主缺方法时回退既有内置浏览统计。
    if (bridge?.getLocalCacheStats) {
      try {
        const result = await bridge.getLocalCacheStats()
        if (result.ok && typeof result.cacheBytes === 'number') {
          setCache({ cacheBytes: result.cacheBytes, fileCount: typeof result.fileCount === 'number' ? result.fileCount : null })
        }
        return
      } catch {
        // 固定通道不可用：落到内置浏览统计，占用保持未知，不冒充 0。
      }
    }
    if (!hasDesktopBridgeMethod('invokeInBrowse')) return
    try {
      const result = await invokeDesktopInBrowse('inbrowse:data-stats')
      if (result.ok && result.data && typeof result.data === 'object') {
        const legacy = result.data as { cacheBytes: number | null; cookiesCount?: number | null }
        setCache({ cacheBytes: legacy.cacheBytes, fileCount: null })
      }
    } catch {
      // 旧宿主或分区不可用：占用保持未知，不冒充 0。
    }
  }, [])

  useEffect(() => {
    const unsubscribe = subscribeDesktopClientHealth(setHealth)
    void refreshDiagnostics()
    void refreshCache()
    const bridge = getDesktopBridge() as BridgeWithOptionalStatus | null
    if (!bridge?.getServerLatency) {
      setLatencyMs(null)
      return unsubscribe
    }
    let alive = true
    bridge.getServerLatency()
      .then((result) => { if (alive && result.ok) setLatencyMs(result.latencyMs ?? null) })
      .catch(() => undefined)
    return () => { alive = false; unsubscribe() }
  }, [refreshDiagnostics, refreshCache])

  const reachability: Reachability = health?.presence.status ?? diagnostics?.connectionState ?? 'unknown'
  const reachabilityMessage = health?.presence.message ?? diagnostics?.channelMessage ?? ''
  const modeText = diagnostics
    ? diagnostics.mode === 'desktop' ? `此客户端 AI（映射 v${diagnostics.routeRevision}）` : '服务器 AI'
    : '读取中…'
  const channelText = diagnostics
    ? `${channelLabels[diagnostics.channelState]}${diagnostics.channelMessage ? `（${diagnostics.channelMessage}）` : ''}`
    : '读取中…'

  const clearCache = async () => {
    const bridge = getDesktopBridge() as BridgeWithOptionalStatus | null
    const confirmed = await confirm({
      title: '清理本机缓存？',
      desc: '只会清理客户端自有缓存目录，不影响登录状态与内置浏览页签。',
      confirmText: '清理缓存',
      danger: true,
    })
    if (!confirmed) return
    setCacheBusy(true)
    try {
      // 优先走固定目录清理 IPC；旧宿主缺方法时回退既有内置浏览缓存清理。
      if (bridge?.clearLocalCache) {
        const result = await bridge.clearLocalCache()
        if (!result.ok) {
          toast.error(result.message)
          return
        }
        toast.success('已清理本机缓存', { duration: 1600 })
        await refreshCache()
        return
      }
      if (!hasDesktopBridgeMethod('invokeInBrowse')) {
        toast.info('当前环境不支持清理本机缓存')
        return
      }
      const result = await invokeDesktopInBrowse('inbrowse:clear-data', 'cache')
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success('已清理浏览缓存', { duration: 1600 })
      await refreshCache()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '清理失败')
    } finally {
      setCacheBusy(false)
    }
  }

  const exportDiagnostics = async () => {
    if (!hasDesktopBridgeMethod('exportClientDiagnostics')) {
      toast.info('当前环境不支持导出脱敏诊断信息')
      return
    }
    setExporting(true)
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
      setExporting(false)
    }
  }

  const reachabilityTone = reachability === 'online'
    ? 'text-emerald-600'
    : reachability === 'unknown' || reachability === 'error'
      ? 'text-gamboge-700'
      : 'text-danger'

  return (
    <Card className="mb-5" data-testid="client-status-card">
      <CardHeader title="客户端状态" desc="连接通道、本机缓存与脱敏诊断；状态只读，清理操作需要你二次确认。" />
      <div className="divide-y divide-mist-100">
        <Row title="服务端可达" desc={reachabilityMessage || '读取客户端连接状态中…'}>
          <span className={cn('text-sm', reachabilityTone)}>{reachabilityLabels[reachability]}</span>
        </Row>
        <Row title="连接延迟" desc={latencyMs === null ? '当前客户端未提供延迟测量，升级客户端后显示。' : `最近一次往返约 ${latencyMs} ms。`}>
          <span className="text-sm text-mist-500">{latencyMs === null ? '未测量' : `${latencyMs} ms`}</span>
        </Row>
        <Row title="当前模式" desc={channelText}>
          <span className="text-sm">{modeText}</span>
        </Row>
        <Row title="本地缓存" desc={`客户端自有缓存，当前 ${cache ? `${formatBytes(cache.cacheBytes)}${cache.fileCount != null ? ` · ${cache.fileCount} 个文件` : ''}` : '读取中'}。清理不影响登录状态。`}>
          <Button size="sm" variant="secondary" disabled={cacheBusy} onClick={() => void clearCache()}
            data-testid="client-status-clear-cache-btn">清理缓存</Button>
        </Row>
        <Row title="诊断导出" desc="导出文件仅含脱敏连接与版本信息，可用于支持排查。">
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="secondary" loading={refreshing} onClick={() => void refreshDiagnostics()}
              data-testid="client-status-refresh-btn">刷新状态</Button>
            <Button size="sm" variant="secondary" loading={exporting} onClick={() => void exportDiagnostics()}
              data-testid="client-status-export-btn">导出脱敏诊断</Button>
          </div>
        </Row>
      </div>
      {diagnosticsError && (
        <div className="px-5 py-3">
          <Notice tone="gamboge" data-testid="client-status-diagnostics-error">{diagnosticsError}</Notice>
        </div>
      )}
    </Card>
  )
}
