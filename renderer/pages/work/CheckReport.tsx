import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Printer } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import { Button, PageLoading, platformFormatLabel, platformLabel } from '@/components/ui'
import { get } from '@/lib/api'

interface ReportItem { category: string; passed: boolean; message: string; matched_text: string; resolution: string; resolved_at: string | null; resolved_by: string }
interface Report {
  work: { id: string; title: string; account: string; status: string }
  run: { id: string; revision: number; platform: string; content_format: string; at: string }
  items: ReportItem[]
  reviewer: string
  reviewed_at: string | null
  generated_at: string
  generated_by: string
  artifact_fingerprint?: string
}

const catLabel: Record<string, string> = {
  format: '格式', sensitive: '敏感词', ad_law: '广告法', fact: '事实', ai_disclosure: 'AI 声明', similarity: '同质化', stale: '数据过期', rewrite: '改写度',
}
const resLabel: Record<string, string> = { modified: '已修改', kept: '已知悉，保留', verified: '已核实', acknowledged: '已知悉' }
const fmt = (s: string | null) => (s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '—')

function ReportItemRow({ item, reviewer, reviewedAt }: { item: ReportItem; reviewer: string; reviewedAt: string | null }) {
  return (
    <tr>
      <td>{catLabel[item.category] ?? item.category}</td>
      <td>
        {item.message}
        {item.matched_text && <div>命中：「{item.matched_text}」</div>}
      </td>
      <td>{item.resolution ? (resLabel[item.resolution] ?? item.resolution) : '未处理'}</td>
      <td>
        {item.resolution
          ? <span className="ck-confirm-cell"><span>{item.resolved_by || reviewer}</span><span>{item.resolved_at ? fmt(item.resolved_at) : reviewedAt ? fmt(reviewedAt) : '—'}</span></span>
          : '—'}
      </td>
    </tr>
  )
}

/** CheckReport (S3 检查报告): a printable record of the latest pre-publish check, for archiving or sharing with a reviewer. */
export default function CheckReport() {
  const { workId } = useParams()
  const { data, isLoading, error } = useQuery({ queryKey: ['check-report', workId], queryFn: () => get<Report>(`/works/${workId}/checks/report`) })
  if (isLoading) return <PageLoading />
  if (error || !data) return (
    <div className="ck-report-page">
      <div className="ck-report-actions">
        <Link to={`/works/${workId}/check`} className="ck-link"><ArrowLeft className="size-3.5" />返回检查页</Link>
      </div>
      <div className="ck-empty-card">
        <div className="ck-empty-state">
          <h2>报告暂不可用</h2>
          <p>{(error as Error)?.message ?? '无法生成报告，请稍后重试。'}</p>
        </div>
      </div>
    </div>
  )
  const failed = data.items.filter((i) => !i.passed)
  const passed = data.items.filter((i) => i.passed)
  const targetPlatform = `${platformLabel[data.run.platform as keyof typeof platformLabel] ?? data.run.platform} · ${platformFormatLabel(data.run.platform as keyof typeof platformLabel, data.run.content_format)}`
  const reviewer = data.reviewer ? `${data.reviewer}（${fmt(data.reviewed_at)}）` : '未设置审阅'
  return (
    <div className="ck-report-page">
      <div className="ck-report-actions">
        <Link to={`/works/${data.work.id}/check`} className="ck-link"><ArrowLeft className="size-3.5" />返回检查页</Link>
        <Button size="sm" variant="outline" icon={<Printer className="size-3.5" />} onClick={() => window.print()}>打印 / 另存为 PDF</Button>
      </div>
      <article className="ck-sheet" data-testid="check-report-sheet">
        <div className="ck-sheet-kicker">发布前检查报告 · PRE-PUBLISH CHECK</div>
        <h1>{data.work.title || '未命名作品'}</h1>
        <div className="ck-report-meta">
          <div><b>账号：</b>{data.work.account}</div>
          <div><b>目标平台：</b>{targetPlatform}</div>
          <div><b>检查时间：</b>{fmt(data.run.at)}</div>
          <div><b>内容版本：</b>第 {data.run.revision} 版</div>
          <div><b>审阅人：</b>{reviewer}</div>
          <div><b>报告生成：</b>{data.generated_by} · {fmt(data.generated_at)}</div>
        </div>
        <section>
          <h2>需要处理的项（{failed.length}）</h2>
          {failed.length === 0 ? <p className="text-[11px] text-slate-500">没有未通过的检查项。</p> : (
            <table>
              <thead><tr><th>类别</th><th>问题</th><th>处理</th><th>确认人</th></tr></thead>
              <tbody>{failed.map((item, index) => <ReportItemRow key={`${item.category}-${index}`} item={item} reviewer={data.reviewer} reviewedAt={data.reviewed_at} />)}</tbody>
            </table>
          )}
        </section>
        <section>
          <h2>已通过的项（{passed.length}）</h2>
          <ul className="ck-report-pass">
            {passed.map((item, index) => <li key={`${item.category}-${index}`}>{catLabel[item.category] ?? item.category}：{item.message}</li>)}
          </ul>
        </section>
        <footer className="ck-report-foot">
          本报告仅记录本平台内的检查与人工确认过程，不代表平台审核结论。发布由作者本人在对应平台后台完成。
          <br />产物渲染指纹：{data.artifact_fingerprint || '—'}
        </footer>
      </article>
    </div>
  )
}
