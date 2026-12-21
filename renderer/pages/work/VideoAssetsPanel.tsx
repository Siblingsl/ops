import { useEffect, useState } from 'react'
import { Button, Card, Empty, Notice, Badge } from '@/components/ui'
import { del, errorMessage, get } from '@/lib/api'
import type { Work } from '@/lib/types'
import type { MediaAsset, MediaAssetRole, StorageMode } from '../../../shared/video-assets'
import { CoverSafeAreaPreview } from '@/components/CoverSafeAreaPreview'
import '@/styles/video-assets.css'

const ROLE_LABEL: Record<MediaAssetRole, string> = {
  primary_video: '主视频',
  cover_landscape: '横版封面',
  cover_portrait: '竖版封面',
  cover_ab_variant: '封面对照版',
  subtitle_track: '字幕轨',
  audio_temp: '临时音频',
}

const MODE_LABEL: Record<StorageMode, string> = {
  desktop_local: '本机',
  cloud_asset: '云端',
  inline_text: '内联文本',
}

function formatDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return '—'
  const total = Math.round(ms / 1000)
  const mm = Math.floor(total / 60)
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

function specBadge(asset: MediaAsset) {
  const check = asset.spec_check
  if (!check?.checked) return <Badge tone="gray">未预检</Badge>
  if (check.passed) return <Badge tone="green">规格通过</Badge>
  return <Badge tone="red">规格未过 · {check.issues.length}</Badge>
}

interface VideoAssetsPanelProps {
  work: Work
  canWrite: boolean
  // 本机导入由桌面 preload/IPC（window.desktopMedia.importLocalVideo）接线；显式传入时优先使用。
  onImportLocal?: () => void
}

type DesktopLocalVideoResult =
  | { ok: true; fileName?: string; warning?: string; duplicate?: boolean }
  | { ok: false; code?: string; message?: string }

function desktopMediaBridge(): { importLocalVideo?: (workId: string, opts?: { role?: string }) => Promise<DesktopLocalVideoResult> } | undefined {
  return (window as unknown as { desktopMedia?: { importLocalVideo?: (workId: string, opts?: { role?: string }) => Promise<DesktopLocalVideoResult> } }).desktopMedia
}

export function VideoAssetsPanel({ work, canWrite, onImportLocal }: VideoAssetsPanelProps) {
  const [assets, setAssets] = useState<MediaAsset[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [importing, setImporting] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const desktopImport = typeof desktopMediaBridge()?.importLocalVideo === 'function'
  const canImportLocal = Boolean(onImportLocal) || desktopImport

  const importFromLocal = async () => {
    if (importing) return
    if (onImportLocal) {
      onImportLocal()
      return
    }
    const bridge = desktopMediaBridge()
    if (!bridge?.importLocalVideo) return
    setImporting(true)
    setError('')
    setNotice('')
    try {
      const result = await bridge.importLocalVideo(work.id, { role: 'primary_video' })
      if (!result.ok) {
        if (result.code !== 'canceled') setError(result.message || '本机视频导入失败')
        return
      }
      if (result.warning) setNotice(result.warning)
      await load()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setImporting(false)
    }
  }

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const result = await get<{ assets: MediaAsset[] }>(`/works/${work.id}/media-assets`)
      setAssets(result.assets)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work.id])

  const remove = async (asset: MediaAsset) => {
    if (!canWrite || removing) return
    setRemoving(asset.id)
    setError('')
    try {
      await del(`/works/${work.id}/media-assets/${asset.id}`)
      await load()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRemoving(null)
    }
  }

  const coverRatio = (asset: MediaAsset): '3:4' | '16:9' =>
    asset.role === 'cover_portrait' ? '3:4' : '16:9'

  return (
    <section id="video-assets" className="va-panel" data-testid="video-assets-panel">
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-start gap-3 border-b border-mist-100 p-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-[15px] font-bold text-mist-900">媒体资产</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-mist-500">
              大视频本体留在本机，云端只登记元数据、哈希与规格；封面安全区仅供排版参考，不保证平台端不裁切。
            </p>
          </div>
          {canWrite && (
            <Button size="sm" variant="secondary" disabled={!canImportLocal || importing} onClick={() => void importFromLocal()}>
              {importing ? '导入中…' : '导入本机视频'}
            </Button>
          )}
        </div>

        {!canImportLocal && (
          <div className="px-4 pt-3">
            <Notice tone="gamboge">本机文件选择与探测仅桌面客户端提供；当前环境不支持本机导入，可先在本机准备文件，登记元数据后在此查看。</Notice>
          </div>
        )}
        {notice && <div className="px-4 pt-3"><Notice tone="gamboge">{notice}</Notice></div>}
        {error && <div className="px-4 pt-3"><Notice tone="red">{error}</Notice></div>}

        <div className="p-4">
          {loading ? (
            <p className="text-xs text-mist-400">加载中…</p>
          ) : assets.length === 0 ? (
            <Empty title="暂无媒体资产" desc="导入本机视频或登记封面/字幕轨后，资产会显示在这里。" />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {assets.map((asset) => (
                <div key={asset.id} className="va-asset" data-testid={`media-asset-${asset.role}`}>
                  {(asset.role === 'cover_portrait' || asset.role === 'cover_landscape' || asset.role === 'cover_ab_variant') && (
                    <div className="va-asset__cover">
                      <CoverSafeAreaPreview ratio={coverRatio(asset)} height={140} />
                    </div>
                  )}
                  <div className="va-asset__body">
                    <div className="flex items-center gap-2">
                      <Badge tone="ink">{ROLE_LABEL[asset.role]}</Badge>
                      <span className="text-[10px] text-mist-400">{MODE_LABEL[asset.storage_mode]}</span>
                      <span className="ml-auto">{specBadge(asset)}</span>
                    </div>
                    <p className="mt-1.5 truncate text-[12px] font-medium text-mist-800" title={asset.file_name}>
                      {asset.file_name || '未命名资产'}
                    </p>
                    <p className="mt-0.5 text-[11px] text-mist-500">
                      {asset.width && asset.height ? `${asset.width}×${asset.height}` : '尺寸未知'}
                      {asset.duration_ms ? ` · ${formatDuration(asset.duration_ms)}` : ''}
                      {asset.video_codec ? ` · ${asset.video_codec}` : ''}
                    </p>
                    {asset.spec_check.issues.length > 0 && (
                      <ul className="mt-1 list-disc pl-4 text-[10px] text-amber-700">
                        {asset.spec_check.issues.slice(0, 3).map((issue) => (
                          <li key={issue.field}>{issue.message}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                  {canWrite && (
                    <div className="va-asset__actions">
                      <Button size="sm" variant="ghost" disabled={removing === asset.id} onClick={() => void remove(asset)}>
                        移除登记
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
    </section>
  )
}
