import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, History, BarChart3, Sparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import '@/styles/template-library.css'
import { BackToSettings } from '@/components/back-to-settings'
import { Badge, Button, Card, CardHeader, Empty, Field, PageHeader, PageLoading, PageState, Select, cn } from '@/components/ui'
import { errorMessage, get, post } from '@/lib/api'
import {
  type CreationTemplateView,
  type RecommendedTemplate,
  type TemplateImpact,
  type TemplateVersionView,
  copyTemplateName,
  formatPassRate,
  normalizeTags,
} from '@/lib/template-library'

interface AccountOption {
  id: string
  platform: string
  content_format: string
  name: string
}

// B-07 / UB-07-4：创作模板库。标签筛选、复制、版本查看、按画像推荐（只读建议）。
// 路由与设置入口由 UINT-W2 在 settings-registry / App.tsx 接线；本页只依赖 /creation-templates* 接口。
export default function Templates() {
  const qc = useQueryClient()
  const [selectedAccountId, setSelectedAccountId] = useState('')
  const [activeTag, setActiveTag] = useState('')
  const [detailTemplateId, setDetailTemplateId] = useState<string | null>(null)

  const accounts = useQuery({
    queryKey: ['template-library-accounts'],
    queryFn: () => get<AccountOption[]>('/accounts'),
    staleTime: 30_000,
  })

  const accountId = selectedAccountId || accounts.data?.[0]?.id || ''

  const templates = useQuery({
    queryKey: ['creation-templates', activeTag],
    queryFn: () => get<CreationTemplateView[]>(`/creation-templates?tag=${encodeURIComponent(activeTag)}`),
    staleTime: 30_000,
  })

  const recommended = useQuery({
    queryKey: ['creation-templates-recommended', accountId],
    queryFn: () => get<RecommendedTemplate[]>(`/creation-templates/recommended?account_id=${accountId}`),
    enabled: !!accountId,
    staleTime: 30_000,
  })

  const versions = useQuery({
    queryKey: ['template-versions', detailTemplateId],
    queryFn: () => get<TemplateVersionView[]>(`/creation-templates/${detailTemplateId}/versions`),
    enabled: !!detailTemplateId,
    staleTime: 30_000,
  })

  const impact = useQuery({
    queryKey: ['template-impact', detailTemplateId],
    queryFn: () => get<TemplateImpact>(`/creation-templates/impact?template_id=${detailTemplateId}`),
    enabled: !!detailTemplateId,
    staleTime: 30_000,
  })

  const allTags = useMemo(() => {
    const set = new Set<string>()
    for (const t of templates.data ?? []) for (const tag of normalizeTags(t.tags)) set.add(tag)
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [templates.data])

  const copy = async (template: CreationTemplateView) => {
    try {
      await post(`/creation-templates/${template.id}/copy`, {})
      toast.success(`已复制为「${copyTemplateName(template.name)}」`)
      void qc.invalidateQueries({ queryKey: ['creation-templates'] })
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  if (accounts.isLoading || templates.isLoading) return <PageLoading />
  if (accounts.error || templates.error) {
    return <PageState loading={false} error={accounts.error ?? templates.error} onRetry={() => { void accounts.refetch(); void templates.refetch() }} />
  }

  const detail = templates.data?.find((t) => t.id === detailTemplateId) ?? null

  return (
    <div className="animate-fade-in" data-testid="tpl-library">
      <PageHeader
        eyebrow="写作与风格 / 创作模板"
        title="创作模板"
        desc="模板决定结构、语气与段落区间；可复制另存、查看历史版本，并按账号画像获取只读建议。"
        action={<BackToSettings />}
      />
      <div className="tpl-library">
        <Card data-testid="tpl-recommend-panel">
          <CardHeader
            title="按画像推荐"
            desc="依据账号定位标签与平台/形态匹配打分，仅作建议，不自动套用。"
            action={
              <Field label="账号" plain>
                <Select
                  value={accountId}
                  onChange={(e) => { setSelectedAccountId(e.target.value); setDetailTemplateId(null) }}
                  disabled={(accounts.data ?? []).length === 0}
                  aria-label="选择推荐账号"
                >
                  {(accounts.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </Select>
              </Field>
            }
          />
          {recommended.isLoading ? (
            <PageLoading />
          ) : (recommended.data ?? []).length === 0 ? (
            <Empty title="暂无匹配建议" desc="当前账号的定位标签与平台/形态尚未匹配到模板。" />
          ) : (
            <ul data-testid="tpl-recommended-list" className="grid gap-3">
              {(recommended.data ?? []).map((item) => (
                <li key={item.template.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-mist-200/70 bg-mist-50/50 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[14px] font-medium text-mist-800">{item.template.name}</span>
                      {item.template.builtin && <Badge tone="gray">内置</Badge>}
                      <span className="text-[11px] text-mist-400">打分 {item.score}</span>
                    </div>
                    <div className="tpl-reason mt-0.5">{item.reasons.join(' · ')}</div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<Sparkles className="size-3.5" />}
                    onClick={() => setDetailTemplateId(item.template.id)}
                  >
                    查看
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader
            title="模板库"
            desc={`${(templates.data ?? []).length} 个模板 · 按标签筛选`}
          />
          {allTags.length > 0 && (
            <div className="tpl-tag-row mb-3" role="group" aria-label="标签筛选">
              <button
                type="button"
                className={cn('tpl-tag-chip')}
                data-testid="tpl-filter-chip"
                data-active={activeTag === ''}
                onClick={() => setActiveTag('')}
              >
                全部
              </button>
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={cn('tpl-tag-chip')}
                  data-testid="tpl-filter-chip"
                  data-active={activeTag === tag}
                  onClick={() => setActiveTag(tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}
          {(templates.data ?? []).length === 0 ? (
            <Empty title="暂无模板" desc="可以从内置模板复制另存，或新建一个工作区模板。" />
          ) : (
            <div className="tpl-card-grid">
              {(templates.data ?? []).map((t) => (
                <article key={t.id} className="tpl-card" data-testid="tpl-template-card">
                  <div className="tpl-card-head">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="tpl-card-title">{t.name}</span>
                        {t.builtin && <Badge tone="gray">内置</Badge>}
                        <Badge tone="gray">v{t.revision}</Badge>
                      </div>
                      <div className="tpl-card-meta">
                        {t.platform || '通用'} · {t.content_format}
                        {t.section_min > 0 && t.section_max > 0 && <> · {t.section_min}–{t.section_max} 段</>}
                        {t.tone && <> · 语气：{t.tone}</>}
                      </div>
                    </div>
                  </div>
                  <div className="tpl-structure">
                    {t.structure.map((s) => s.heading).filter(Boolean).join(' → ') || '结构由你决定'}
                  </div>
                  {normalizeTags(t.tags).length > 0 && (
                    <div className="tpl-tag-row">
                      {normalizeTags(t.tags).map((tag) => <span key={tag} className="tpl-tag-chip" data-active="false">{tag}</span>)}
                    </div>
                  )}
                  <div className="tpl-card-actions">
                    <Button size="sm" variant="ghost" icon={<Copy className="size-3.5" />} onClick={() => void copy(t)}>复制</Button>
                    <Button size="sm" variant="ghost" icon={<History className="size-3.5" />} onClick={() => setDetailTemplateId(t.id)}>版本</Button>
                    <Button size="sm" variant="ghost" icon={<BarChart3 className="size-3.5" />} onClick={() => setDetailTemplateId(t.id)}>归因</Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </Card>

        {detail && (
          <Card data-testid="tpl-detail-panel">
            <CardHeader title={`详情：${detail.name}`} desc="历史版本快照与效果归因统计（只读）" />
            <div className="grid gap-5 min-[1181px]:grid-cols-2">
              <section>
                <h3 className="mb-2 text-[12px] font-semibold text-mist-900">历史版本</h3>
                {versions.isLoading ? <PageLoading /> : (versions.data ?? []).length === 0 ? (
                  <Empty title="暂无版本快照" desc="保存模板后会自动记录一条版本快照。" />
                ) : (
                  <ul className="tpl-version-list">
                    {(versions.data ?? []).map((v) => (
                      <li key={v.id} className="tpl-version-item">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[12px] font-semibold text-mist-700">v{v.revision}</span>
                          <span className="text-[11px] text-mist-400">{v.created_at}</span>
                        </div>
                        <div className="tpl-card-meta mt-0.5">{v.note || '快照'}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section>
                <h3 className="mb-2 text-[12px] font-semibold text-mist-900">效果归因</h3>
                {impact.isLoading ? <PageLoading /> : !impact.data ? (
                  <Empty title="暂无归因数据" desc="使用该模板创作并完成检查后，这里会显示通过率等指标。" />
                ) : (
                  <div className="tpl-impact-grid">
                    <div className="tpl-impact-stat"><b>{impact.data.work_count}</b><span>作品数</span></div>
                    <div className="tpl-impact-stat"><b>{formatPassRate(impact.data.check_passed, impact.data.check_items)}</b><span>检查通过率</span></div>
                    <div className="tpl-impact-stat"><b>{impact.data.works_with_check}</b><span>已检查作品</span></div>
                    <div className="tpl-impact-stat"><b>{impact.data.works_with_publish}</b><span>已发布作品</span></div>
                  </div>
                )}
              </section>
            </div>
          </Card>
        )}
      </div>
    </div>
  )
}
