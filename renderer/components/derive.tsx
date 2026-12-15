import { GitBranch } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { Button, cn, Notice, PlatformMark, Select, platformFormatLabel } from '@/components/ui'
import { errorMessage, post } from '@/lib/api'
import { useAccounts } from '@/lib/session'
import type { ContentFormat, Platform, Work } from '@/lib/types'
import { deriveTargets, formatDef } from '../../shared/platform-registry'

export function DeriveDialog({ open, onClose, workId, platform, format }: { open: boolean; onClose: () => void; workId: string; platform: Platform; format: ContentFormat }) {
  const { data: accounts } = useAccounts()
  const [target, setTarget] = useState<string>('')
  const [targetFormat, setTargetFormat] = useState<ContentFormat>('')
  const [busy, setBusy] = useState(false)
  const nav = useNavigate()
  // D-232：派生目标由平台注册表 derive_targets 派生，按目标账号平台过滤；不再在前端手抄矩阵。
  const targets = deriveTargets(platform, format)
  const options = (accounts ?? []).filter((a) => a.status === 'active' && a.platform !== platform).map((a) => ({
    account: a,
    formats: [...new Set(targets.filter((t) => t.platform === a.platform).map((t) => t.format))].filter((f) => !!formatDef(a.platform, f)),
  }))
  const comic = formatDef(platform, format)?.editor === 'comic'
  const selected = options.find((option) => option.account.id === target)
  const selectTarget = (accountId: string) => {
    const option = options.find((item) => item.account.id === accountId)
    if (!option) return
    setTarget(accountId)
    // 默认目标形态：目标账号常用形态偏好首项（须在允许列表），否则允许列表首项。
    const preferred = option.account.preferred_formats?.[0]
    setTargetFormat(preferred && option.formats.includes(preferred) ? preferred : option.formats[0] ?? '')
  }
  const go = async () => {
    if (!selected || !targetFormat) return
    setBusy(true)
    try {
      // D-232：target_content_format 始终传（不再只对头条传）。
      const w = await post<Work>(`/works/${workId}/derive`, { target_account_id: target, target_content_format: targetFormat })
      toast.success(comic ? '已创建衍生漫画，分格与图片已复用，旁白对白已按目标平台改写' : `已创建${platformFormatLabel(selected.account.platform, targetFormat)}作品，接下来逐段改写`)
      onClose()
      nav(comic ? `/works/${w.id}` : `/works/${w.id}/compare`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title="派生到其他平台"
      desc={comic ? '复用分格、角色引用和图片，只改写旁白与对白的平台表达；原作品不受影响。' : '系统先规划段落对应关系，然后由你逐段改写，原作品不受影响。'}
      footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button variant="primary" loading={busy} disabled={!target || !targetFormat} onClick={go} icon={<GitBranch className="size-4" />}>开始派生</Button></>}>
      {options.length === 0 ? (
        <Notice tone="gamboge">没有可派生的目标账号。派生只能在不同平台之间进行（同平台派生容易造成同质内容），请先添加另一个平台的账号。</Notice>
      ) : (
        <div className="space-y-2">
          {options.map(({ account: a, formats }) => {
            const ok = formats.length > 0
            return (
              <div key={a.id} className={cn('rounded-xl border transition', target === a.id ? 'border-ink-400 bg-ink-50/40 ring-3 ring-ink-100' : 'border-mist-200', !ok && 'opacity-55')}>
                <button type="button" disabled={!ok} onClick={() => selectTarget(a.id)}
                  className="flex w-full cursor-pointer items-center gap-3 p-3 text-left disabled:cursor-not-allowed">
                  <PlatformMark platform={a.platform} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-mist-900">{a.name}</div>
                    <div className="text-xs text-mist-500">{platformFormatLabel(a.platform, a.content_format)}{!ok && ' · 这两个账号之间暂不支持派生'}</div>
                  </div>
                </button>
                {target === a.id && ok && <div className="border-t border-mist-200 px-3 pb-3 pt-2">
                  <label className="mb-1 block text-xs font-medium text-mist-600" htmlFor="derive-target-format">目标作品形态</label>
                  <Select id="derive-target-format" value={targetFormat} onChange={(event) => setTargetFormat(event.target.value)}>
                    {formats.map((f) => <option key={f} value={f}>{platformFormatLabel(a.platform, f)}{a.content_format === f ? '（账号默认形态）' : ''}</option>)}
                  </Select>
                  <p className="mt-1 text-[11px] leading-relaxed text-mist-500">新作品使用所选形态；不会改变账号默认形态。</p>
                </div>}
              </div>
            )
          })}
        </div>
      )}
    </Dialog>
  )
}
