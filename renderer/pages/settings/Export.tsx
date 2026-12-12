import { useState } from 'react'
import { toast } from 'sonner'
import { Button, Card, CardHeader, PageHeader, Select, platformLabel } from '@/components/ui'
import { BackToSettings } from '@/components/back-to-settings'
import { errorMessage, rawRequest } from '@/lib/api'
import { useAccounts } from '@/lib/session'
import { useSettingsDraft } from '@/lib/desktop-settings'

const FILE_SCOPE = {
  works: {
    filename: 'works.csv',
    format: 'CSV · UTF-8',
    fields: '9 列',
    sort: '更新时间倒序',
    scope: '当前工作区；可选一个平台账号',
    chips: ['账号', '标题', '状态', '形态', '观点', '发布链接', '更新时间', '指标快照 JSON', '平台'],
  },
  materials: {
    filename: 'materials.csv',
    format: 'CSV · UTF-8',
    fields: '5 列',
    sort: '创建时间正序',
    scope: '当前工作区全部账号；共享素材显示“共享”',
    chips: ['账号', '类型', '内容', '来源', '创建时间'],
  },
  reviews: {
    filename: 'reviews.md',
    format: 'Markdown · UTF-8',
    fields: '分段结构',
    sort: '创建时间倒序',
    scope: '当前工作区全部账号',
    chips: ['# 账号 · 日期', '复盘正文', '--- 分隔'],
  },
} as const

export default function ExportPage() {
  const { data: accounts, isError: accountsError, error: accountsErrorObj, refetch: refetchAccounts } = useAccounts()
  const [kind, setKind] = useState('works')
  const [accountId, setAccountId] = useState('')
  const [busy, setBusy] = useState(false)
  useSettingsDraft(false, busy)
  const scope = FILE_SCOPE[kind as keyof typeof FILE_SCOPE] ?? FILE_SCOPE.works
  const run = async () => {
    setBusy(true)
    try {
      const res = await rawRequest('POST', '/exports', { kind, account_id: accountId || undefined })
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = kind === 'reviews' ? 'reviews.md' : `${kind}.csv`
      a.click()
      URL.revokeObjectURL(url)
      toast.success('已开始下载')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="animate-fade-in">
      <PageHeader eyebrow="团队与工作区 / 数据导出" title="数据导出" desc="导出作品、素材或复盘结果。若会话需要，会先要求确认登录密码。" action={<BackToSettings />} />
      <div className="settings-export-layout" data-testid="export-layout">
        <Card className="min-w-0 p-5">
          <CardHeader title="选择范围" desc="一次一个文件 · 当前工作区" />
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div className="min-w-0">
              <div className="mb-1.5 text-[13px] font-medium text-mist-700">类型</div>
              <Select value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="works">作品（CSV）</option>
                <option value="materials">素材（CSV）</option>
                <option value="reviews">复盘（Markdown）</option>
              </Select>
            </div>
            {kind === 'works' && (
              <div className="min-w-0">
                <div className="mb-1.5 text-[13px] font-medium text-mist-700">账号（可选）</div>
                <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                  <option value="">全部账号</option>
                  {(accounts ?? []).map((a) => <option key={a.id} value={a.id}>{platformLabel[a.platform]} · {a.name}</option>)}
                </Select>
                {accountsError && <p role="alert" data-testid="export-accounts-error" className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] leading-relaxed text-orange-700">
                  <span>账号列表读取失败（{errorMessage(accountsErrorObj)}），当前只能按“全部账号”导出。</span>
                  <Button size="sm" variant="ghost" onClick={() => void refetchAccounts()}>重试</Button>
                </p>}
              </div>
            )}
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-mist-100 pt-4">
            <p className="min-w-0 rounded-lg bg-mist-50 px-3 py-2 text-[12px] leading-relaxed text-mist-400">导出属于敏感操作；若会话需要，服务端会先要求确认身份，确认后自动继续本次导出。</p>
            <Button variant="primary" loading={busy} onClick={run}>导出</Button>
          </div>
        </Card>

        <aside className="min-w-0 rounded-[16px] border border-mist-200 bg-white p-5" data-testid="export-file-scope" aria-labelledby="export-file-scope-title">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-mist-400">文件口径</div>
              <h3 id="export-file-scope-title" className="mt-1 break-words font-mono text-[23px] font-semibold leading-none text-ink-800">{scope.filename}</h3>
            </div>
            <span className="shrink-0 rounded-md bg-mist-50 px-2 py-1 text-[11px] text-mist-500">{scope.fields}</span>
          </div>
          <dl className="mt-4 space-y-2.5 border-t border-mist-100 pt-4 text-[11.5px] leading-relaxed">
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <dt className="text-mist-400">格式</dt><dd className="min-w-0 break-words text-right text-mist-600">{scope.format}</dd>
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <dt className="text-mist-400">排序</dt><dd className="min-w-0 break-words text-right text-mist-600">{scope.sort}</dd>
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <dt className="text-mist-400">账号范围</dt><dd className="min-w-0 break-words text-right text-mist-600">{scope.scope}</dd>
            </div>
          </dl>
          <div className="mt-4 border-t border-mist-100 pt-4">
            <div className="text-[11px] font-medium text-mist-400">字段 / 结构</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {scope.chips.map((chip) => <span key={chip} className="rounded-md bg-mist-50 px-1.5 py-1 text-[10.5px] leading-none text-mist-500">{chip}</span>)}
            </div>
          </div>
          <div className="mt-4 rounded-lg bg-mist-50 p-3">
            <div className="text-[11.5px] font-medium text-ink-700">为什么需要密码？</div>
            <p className="mt-1 text-[11px] leading-relaxed text-mist-500">导出可能包含账号与内容数据，属于敏感操作。全局确认窗口只校验本次操作，5 分钟内有效；确认成功后原导出请求会自动重试，不需要再点一次。</p>
          </div>
          <p className="mt-3 text-[10.5px] leading-relaxed text-mist-400">这里只说明口径，不读取、不预览真实数据；文件仍按当前工作区范围生成。</p>
        </aside>
      </div>
    </div>
  )
}
