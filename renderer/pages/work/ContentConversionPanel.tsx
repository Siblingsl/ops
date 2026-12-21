import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeftRight, CheckCircle2, RefreshCw } from 'lucide-react'
import { ApiError, errorMessage, get, post } from '@/lib/api'
import { Badge, Button, Notice, Spinner, platformFormatLabel, platformLabelOf } from '@/components/ui'
import type { Work } from '@/lib/types'
import {
  conversionSourceSupported,
  conversionTargetsFor,
  type ConversionPreview,
  type ConversionRecord,
} from '../../../shared/content-conversion'
import '@/styles/content-conversion.css'

// B-14 / D-242：多形态逐篇转换面板。
// 口径：显式逐篇（选目标 → 预览大纲与保留事实 → 用户确认 → 生成新作品）；预览不写作品；
// 不批量、不定时、不入发布自动链路；反向组合待 owner D-242 勾选。面板随后端 flag 关闭时整体隐藏。

interface TargetOption {
  platform: string
  format: string
  status: 'allowed' | 'delegated' | 'planned'
  reason?: string
  retain: string[]
  rewrite: string[]
  forbid: string[]
}

interface ConversionResult {
  targetWorkID: string
  targetTitle: string
  needsReview: boolean
  unverified: string[]
}

export default function ContentConversionPanel({ work, canWrite }: { work: Work; canWrite: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [history, setHistory] = useState<ConversionRecord[]>([])
  const [selected, setSelected] = useState<{ platform: string; format: string } | null>(null)
  const [preview, setPreview] = useState<ConversionPreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'create' | null>(null)
  const [result, setResult] = useState<ConversionResult | null>(null)
  const [error, setError] = useState('')

  const sourceSupported = conversionSourceSupported(work.content_format)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await get<ConversionRecord[]>(`/works/${work.id}/conversions`)
        if (cancelled) return
        setEnabled(true)
        setHistory(list)
      } catch (e) {
        if (cancelled) return
        if (e instanceof ApiError && e.code === 'agent_feature_unavailable') {
          setEnabled(false)
          return
        }
        setEnabled(true)
        setError(errorMessage(e))
      }
    })()
    return () => { cancelled = true }
  }, [work.id])

  const options = useMemo<TargetOption[]>(() =>
    conversionTargetsFor(work.content_format).map((rule) => ({
      platform: rule.target_platform,
      format: rule.target_format,
      status: rule.status,
      reason: rule.reason,
      retain: rule.retain,
      rewrite: rule.rewrite,
      forbid: rule.forbid,
    })), [work.content_format])

  const reset = () => {
    setSelected(null)
    setPreview(null)
    setResult(null)
    setError('')
  }

  const loadPreview = async (option: TargetOption) => {
    setBusy('preview')
    setError('')
    setResult(null)
    try {
      const r = await post<ConversionPreview>(`/works/${work.id}/conversions/preview`, {
        target_platform: option.platform,
        target_format: option.format,
      })
      setSelected({ platform: option.platform, format: option.format })
      setPreview(r)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const confirmCreate = async () => {
    if (!selected || !preview) return
    setBusy('create')
    setError('')
    try {
      const r = await post<{ conversion: ConversionRecord; target_work_id: string; target_title: string }>(
        `/works/${work.id}/conversions`,
        {
          preview_id: preview.preview_id,
          target_platform: selected.platform,
          target_format: selected.format,
        },
      )
      setResult({
        targetWorkID: r.target_work_id,
        targetTitle: r.target_title,
        needsReview: r.conversion.needs_review,
        unverified: r.conversion.unverified ?? [],
      })
      const list = await get<ConversionRecord[]>(`/works/${work.id}/conversions`)
      setHistory(list)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  if (enabled === null) return <Spinner />
  if (!enabled) return null

  return (
    <section className="conv-panel" data-testid="content-conversion-panel">
      <header className="conv-head">
        <ArrowLeftRight className="size-4" />
        <div>
          <h3>转换 / 派生</h3>
          <p>逐篇把当前作品转成目标形态；预览大纲与保留事实由你确认后，才生成新作品，原作品与来源关系保留。</p>
        </div>
      </header>

      {error && <Notice tone="red">{error}</Notice>}

      {!sourceSupported && (
        <Notice tone="gray">当前来源形态不在首期转换矩阵覆盖范围内，暂不支持转换。</Notice>
      )}

      {sourceSupported && !preview && !result && (
        <div className="conv-targets">
          {options.map((option) => {
            const disabled = option.status !== 'allowed'
            const active = selected?.platform === option.platform && selected?.format === option.format
            return (
              <button
                key={`${option.platform}:${option.format}`}
                type="button"
                className={active ? 'conv-target active' : 'conv-target'}
                disabled={disabled || busy !== null || !canWrite || work.locked}
                onClick={() => void loadPreview(option)}
                title={disabled ? option.reason : undefined}
              >
                <span className="conv-target-label">
                  {platformLabelOf(option.platform)} · {platformFormatLabel(option.platform, option.format)}
                </span>
                <Badge tone={option.status === 'allowed' ? 'ink' : 'gray'}>
                  {option.status === 'allowed' ? '可转换' : option.status === 'delegated' ? '既有流程' : '待勾选'}
                </Badge>
                {disabled && option.reason && <span className="conv-target-reason">{option.reason}</span>}
              </button>
            )
          })}
        </div>
      )}

      {preview && !result && (
        <div className="conv-preview">
          <div className="conv-preview-head">
            <h4>转换预览</h4>
            <span className="conv-target-label">
              {platformLabelOf(preview.target_platform)} · {platformFormatLabel(preview.target_platform, preview.target_format)}
            </span>
          </div>

          <p className="conv-note">{preview.estimated_impact}</p>

          <div className="conv-rule">
            <h5>必须保留</h5>
            <ul>{preview.rule.retain.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
          <div className="conv-rule">
            <h5>允许改写</h5>
            <ul>{preview.rule.rewrite.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
          <div className="conv-rule">
            <h5>禁止补充</h5>
            <ul>{preview.rule.forbid.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>

          <div className="conv-outline">
            <h5>大纲预览</h5>
            <ul>
              {preview.outline.map((item, idx) => (
                <li key={idx}>{item.heading || item.key_point || `第 ${idx + 1} 段`}</li>
              ))}
            </ul>
          </div>

          {preview.retained_facts.length > 0 && (
            <div className="conv-facts">
              <h5>保留事实清单</h5>
              <ul>{preview.retained_facts.map((item) => <li key={item}>{item}</li>)}</ul>
            </div>
          )}

          {preview.structural_diff.length > 0 && (
            <ul className="conv-diff">
              {preview.structural_diff.map((item) => <li key={item}>{item}</li>)}
            </ul>
          )}

          <div className="conv-actions">
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={reset}>返回重选</Button>
            <Button size="sm" loading={busy === 'create'} disabled={busy !== null || !canWrite || work.locked} onClick={() => void confirmCreate()}>
              确认生成新作品
            </Button>
          </div>
        </div>
      )}

      {result && (
        <div className="conv-result">
          <CheckCircle2 className="size-4" />
          <div>
            <p>已生成新作品：<Link to={`/works/${result.targetWorkID}`}>{result.targetTitle}</Link></p>
            {result.needsReview && (
              <Notice tone="gamboge">
                待核实：{result.unverified.length > 0 ? result.unverified.join('；') : '结构或引用校验未通过，请人工核对。'}
              </Notice>
            )}
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={reset}>继续转换另一形态</Button>
          </div>
        </div>
      )}

      {history.length > 0 && (
        <div className="conv-history">
          <h5>本作品的转换记录</h5>
          <ul>
            {history.map((rec) => (
              <li key={rec.id}>
                <Badge tone="gray">{rec.status}</Badge>
                <span className="conv-target-label">
                  {platformLabelOf(rec.target_platform)} · {platformFormatLabel(rec.target_platform, rec.target_format)}
                </span>
                {rec.target_work_id
                  ? <Link to={`/works/${rec.target_work_id}`}>查看新作品</Link>
                  : <span className="conv-muted">未生成作品</span>}
                {rec.needs_review && <Badge tone="gamboge">待核实</Badge>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

