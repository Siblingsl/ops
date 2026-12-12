import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronRight, ScrollText } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Button, Card, Empty, PageHeader, PageLoading, Select } from '@/components/ui'
import { Drawer } from '@/components/dialog'
import { BackToSettings } from '@/components/back-to-settings'
import { errorMessage, get } from '@/lib/api'
import { fmtTime } from '@/lib/format'

interface Log { id: string; action: string; target_type: string; target_id: string; result: string; detail: unknown; created_at: string; actor: string | null }

const actionLabels: Record<string, string> = {
  setup: '首次设置', login: '登录', login_failed: '登录失败', logout: '退出登录', reauth: '敏感操作验证密码',
  password_change: '修改密码', password_reset: '重置密码',
  account_create: '添加账号', account_update: '修改账号', account_disabled: '停用账号', account_active: '启用账号',
  credential_update: '保存公众号凭证', wechat_credential_test: '检测公众号凭证',
  work_create: '新建作品', outline_confirm: '确认大纲', work_derive: '派生作品',
  wechat_push: '写入公众号草稿', xhs_pack: '生成发布包', mark_published: '回填已发布',
  check_resolve: '确认检查项', check_complete: '完成检查', review_adopt: '采纳复盘建议',
  model_provider_create: '添加模型供应商', model_provider_update: '修改模型供应商', model_provider_delete: '删除模型供应商', model_routes_update: '修改任务路由',
  settings_update: '修改设置', trash_restore: '从回收站恢复', trash_purge: '彻底删除', trash_expire: '回收站到期清理',
  agent_settings_update: '修改智能体设置',
  work_update: '修改作品', work_unlock: '解锁已发布作品', work_delete: '删除作品',
}

const filters = [
  { value: '', label: '全部操作' },
  { value: 'login', label: '登录' },
  { value: 'wechat_', label: '公众号' },
  { value: 'check_', label: '发布前检查' },
  { value: 'model_', label: '模型配置' },
  { value: 'account_', label: '账号' },
  { value: 'trash_', label: '回收站' },
]

/** 日志对象可点开（ST-09）：只对确实存在的业务对象给出跳转，其余保持纯文本。 */
const targetLinks: Record<string, (id: string) => string | null> = {
  work: (id) => `/works/${id}`,
  platform_account: (id) => `/settings/accounts?id=${encodeURIComponent(id)}`,
  topic: () => '/topics',
  account_memory: () => '/a',
}

function logLabel(log: Log) { return actionLabels[log.action] ?? log.action }

/** 行内徽标按设计稿 18px/10px 收窄；颜色与公共 Badge 对应 tone 保持一致，避免覆盖类名先后顺序不确定。 */
function LogBadge({ tone, children }: { tone: 'ink' | 'red' | 'green'; children: ReactNode }) {
  const palette = {
    ink: 'bg-ink-50 text-ink-700 ring-1 ring-inset ring-ink-100',
    red: 'bg-orange-50 text-orange-700 ring-1 ring-inset ring-orange-100',
    green: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-100',
  }[tone]
  return <span className={`inline-flex h-[18px] items-center gap-1 whitespace-nowrap rounded-[5px] px-[5px] text-[10px] font-semibold ${palette}`}>{children}</span>
}

function detailText(detail: unknown) {
  if (detail == null) return ''
  let text: string
  try { text = JSON.stringify(detail) } catch { return '' }
  return text === '{}' || text === 'null' ? '' : text
}

function detailJSON(detail: unknown) {
  if (detail == null) return ''
  try {
    const text = JSON.stringify(detail, null, 2)
    return text === '{}' || text === 'null' ? '' : text
  } catch { return '' }
}

function resultLabel(result: string) {
  return result === 'ok' ? '成功' : result === 'failed' ? '失败' : result
}

function logTargetPath(log: Log) {
  if (!log.target_id) return null
  return targetLinks[log.target_type]?.(log.target_id) ?? null
}

export default function Logs() {
  const [action, setAction] = useState('')
  const [active, setActive] = useState<Log | null>(null)
  const q = useInfiniteQuery({
    queryKey: ['logs', action],
    queryFn: ({ pageParam }) => get<Log[]>(`/audit-logs?limit=50${action ? `&action=${action}` : ''}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => (last.length === 50 ? last[last.length - 1].created_at : undefined),
  })
  if (q.isLoading) return <PageLoading />
  const list = q.data?.pages.flat() ?? []
  const filterLabel = filters.find((f) => f.value === action)?.label ?? '全部操作'
  const activePath = active ? logTargetPath(active) : null
  const activeJSON = active ? detailJSON(active.detail) : ''
  return (
    <div className="animate-fade-in">
      <PageHeader eyebrow="高级与诊断 / 操作日志" title="操作日志" desc="登录、凭证、推送、检查确认等关键操作都会记录。日志中不包含密钥和正文。"
        action={<><BackToSettings /><Select aria-label="筛选操作类型" value={action} onChange={(e) => setAction(e.target.value)} disabled={q.isLoading || q.isFetchingNextPage} title={q.isLoading || q.isFetchingNextPage ? '正在读取操作日志，暂不能切换筛选' : undefined} className="w-40 text-[12.5px]">{filters.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</Select></>} />
      <Card className="overflow-hidden" data-testid="logs-card">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-mist-100 px-5 py-2.5">
          <p className="text-[12px] font-medium text-mist-600">{filterLabel} · 按时间倒序</p>
          <p className="text-[11.5px] tabular-nums text-mist-400">{list.length > 0 ? `已加载 ${list.length} 条` : '每页 50 条'}</p>
        </div>
        {q.isError ? <div role="alert" className="space-y-2 p-5 text-sm text-danger">
          <p>{errorMessage(q.error)}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void q.refetch()}>重试读取</Button>
        </div> : list.length === 0 ? <Empty icon={<ScrollText className="size-5" />} title="没有日志" /> : (
          <ul data-testid="log-list" aria-label="操作日志列表" className="divide-y divide-mist-100">
            {list.map((l) => {
              const detail = detailText(l.detail)
              const path = logTargetPath(l)
              return (
                <li key={l.id} data-testid="log-row" className="flex min-h-[60px] items-start gap-4 px-5 py-[11px] transition-colors hover:bg-mist-50/70 max-[1000px]:gap-[11px] max-[1000px]:px-3.5 max-[1000px]:py-2.5">
                  <time dateTime={l.created_at} className="w-32 shrink-0 pt-px text-[11.5px] leading-[1.55] tabular-nums text-mist-400 max-[1180px]:w-28 max-[1000px]:w-[100px] max-[1000px]:text-[10.5px]">{fmtTime(l.created_at, true)}</time>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="text-[13px] font-semibold tracking-[-0.005em] text-mist-900">{logLabel(l)}</span>
                      {!actionLabels[l.action] && <span className="rounded bg-mist-100 px-1 py-px font-mono text-[9.5px] font-medium text-mist-400">RAW</span>}
                      {l.detail != null && typeof l.detail === 'object' && 'via_agent' in l.detail && l.detail.via_agent === true && <LogBadge tone="ink">来自智能体</LogBadge>}
                      {l.result !== 'ok' && <LogBadge tone="red">{resultLabel(l.result)}</LogBadge>}
                    </div>
                    {detail && (
                      <div className="mt-[3px] truncate font-mono text-[11px] leading-[1.5] text-mist-400">{detail}</div>
                    )}
                    {path && (
                      <Link to={path} onClick={(e) => e.stopPropagation()} className="mt-[3px] inline-block text-[11px] font-semibold text-ink-600 hover:underline">查看对象 ↗</Link>
                    )}
                  </div>
                  <span className="max-w-[120px] shrink-0 truncate pt-px text-[11.5px] leading-[1.55] text-mist-400 max-[1000px]:max-w-[76px] max-[1000px]:text-[10.5px]" title={l.actor ?? '系统'}>{l.actor ?? '系统'}</span>
                  <button type="button" data-testid="log-detail-open" aria-label={`查看「${logLabel(l)}」详情`} title="查看详情"
                    onClick={() => setActive(l)}
                    className="-my-1 -mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-md text-mist-300 transition-colors hover:bg-mist-100 hover:text-mist-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200">
                    <ChevronRight className="size-4" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {q.isFetchNextPageError ? <div role="alert" data-testid="logs-load-more-error" className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 px-4 py-3 text-[12px] text-danger">
            <span>{errorMessage(q.error)}</span>
            <Button size="sm" variant="outline" onClick={() => void q.fetchNextPage()}>重试加载</Button>
          </div>
          : q.hasNextPage ? <div className="border-t border-mist-100 p-3 text-center"><Button size="sm" variant="ghost" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>加载更多</Button></div>
          : !q.isError && list.length > 0 ? <div className="flex items-center justify-center gap-2 border-t border-mist-100 px-3 py-3 text-[11px] text-mist-400"><span className="h-px w-[22px] bg-mist-200" /><span>已显示全部 {list.length} 条</span><span className="h-px w-[22px] bg-mist-200" /></div> : null}
      </Card>
      <Drawer open={!!active} onClose={() => setActive(null)} title="日志详情" desc={active ? `${logLabel(active)} · ${fmtTime(active.created_at, true)}` : undefined}
        footer={active ? <div className="flex items-center justify-between gap-2">
          {activePath ? <Link to={activePath} className="text-[12px] font-semibold text-ink-600 hover:underline">查看对象 ↗</Link> : <span />}
          <Button size="sm" variant="outline" onClick={() => setActive(null)}>关闭</Button>
        </div> : undefined}>
        {active && (
          <div data-testid="log-drawer" className="space-y-5">
            <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-4 gap-y-3 text-[12.5px] leading-relaxed">
              <dt className="text-mist-400">操作</dt>
              <dd className="flex min-w-0 flex-wrap items-center gap-2 text-mist-900">
                <span className="font-medium">{logLabel(active)}</span>
                <code className="rounded bg-mist-100 px-1.5 py-0.5 font-mono text-[10.5px] text-mist-500">{active.action}</code>
              </dd>
              <dt className="text-mist-400">结果</dt>
              <dd>{active.result === 'ok' ? <LogBadge tone="green">成功</LogBadge> : <LogBadge tone="red">{resultLabel(active.result)}</LogBadge>}</dd>
              <dt className="text-mist-400">执行人</dt>
              <dd className="truncate text-mist-900" title={active.actor ?? '系统'}>{active.actor ?? '系统'}</dd>
              <dt className="text-mist-400">时间</dt>
              <dd className="tabular-nums text-mist-900">{fmtTime(active.created_at, true)}</dd>
              {active.target_type && <><dt className="text-mist-400">对象类型</dt><dd className="font-mono text-[11.5px] text-mist-700">{active.target_type}</dd></>}
              {active.target_id && <><dt className="text-mist-400">对象 ID</dt><dd className="break-all font-mono text-[11px] text-mist-500">{active.target_id}</dd></>}
              <dt className="text-mist-400">来源</dt>
              <dd className="text-mist-900">{active.detail != null && typeof active.detail === 'object' && 'via_agent' in active.detail && active.detail.via_agent === true ? '来自智能体' : '手动操作'}</dd>
              <dt className="text-mist-400">日志 ID</dt>
              <dd className="break-all font-mono text-[11px] text-mist-500">{active.id}</dd>
            </dl>
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[12px] font-medium text-mist-600">详情 JSON</span>
                <span className="text-[11px] text-mist-300">只读</span>
              </div>
              {activeJSON ? <pre className="max-h-[320px] overflow-auto rounded-lg border border-mist-100 bg-mist-50/60 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-mist-600">{activeJSON}</pre>
                : <p className="rounded-lg border border-dashed border-mist-200 p-3 text-[12px] text-mist-400">这条日志没有附加详情。</p>}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  )
}
