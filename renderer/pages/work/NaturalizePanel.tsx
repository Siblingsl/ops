import { RefreshCw, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { AIFeedback } from '@/components/refs'
import { Badge, Button, cn, Spinner } from '@/components/ui'
import { aiError } from '@/lib/ai-error'
import { errorMessage, post } from '@/lib/api'
import type { AIRefs } from '@/lib/format'
import { useCanWrite } from '@/lib/session'
import type { Section, Work } from '@/lib/types'
import { emitEditor, scrollToSection } from './editor-tools'
import '@/styles/naturalize-panel.css'

// B-05 / D-234：自然化改写（去 AI 腔）侧栏。
// 口径：规则分析 → 逐条线索 → 单条生成 1–3 条改写候选 → 用户逐条采用/忽略；
// 采用走既有段落保存对比闸门写回。不做整篇自动覆盖，不做任何对抗性操作；
// 可见文案与指标不承诺通过平台判定；不提供任何批量/全部执行入口。

interface NatFinding {
  section_id: string
  rule_id: string
  label: string
  severity: 'high' | 'medium' | 'low' | string
  excerpt: string
  message: string
  hint: string
  start: number
  end: number
}

interface NatSummary {
  findings: number
  sections_with_findings: number
  by_rule: Record<string, number>
}

interface NatSuggestion {
  label: string
  text: string
  note?: string
}

interface NatSuggestState {
  busy: boolean
  suggestions: NatSuggestion[]
  callId: string | null
  refs: AIRefs | null
  adopted: boolean[]
  ignored: boolean[]
}

const severityLabel: Record<string, string> = { high: '明显', medium: '建议调整', low: '可留意' }

function findingKey(f: NatFinding) {
  return `${f.section_id}|${f.rule_id}|${f.excerpt}`
}

export default function NaturalizePanel({ work }: { work: Work; active: Section | null }) {
  const canWrite = useCanWrite()
  const [findings, setFindings] = useState<NatFinding[] | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [suggests, setSuggests] = useState<Record<string, NatSuggestState>>({})

  const runAnalyze = async () => {
    setAnalyzing(true)
    try {
      const r = await post<{ findings: NatFinding[]; summary: NatSummary }>(`/works/${work.id}/naturalize/analyze`, {})
      setFindings(r.findings)
      setSuggests({})
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setAnalyzing(false)
    }
  }

  useEffect(() => { void runAnalyze() }, [work.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const secById = useMemo(() => new Map(work.sections.map((s) => [s.id, s])), [work.sections])

  const generate = async (f: NatFinding) => {
    const key = findingKey(f)
    setSuggests((prev) => ({ ...prev, [key]: { busy: true, suggestions: [], callId: null, refs: null, adopted: [], ignored: [] } }))
    try {
      const r = await post<{ suggestions: NatSuggestion[]; ai_call_id: string; refs: AIRefs }>(
        `/works/${work.id}/naturalize/suggest`,
        { section_id: f.section_id, rule_id: f.rule_id, excerpt: f.excerpt },
      )
      setSuggests((prev) => ({
        ...prev,
        [key]: {
          busy: false,
          suggestions: r.suggestions,
          callId: r.ai_call_id,
          refs: r.refs ?? null,
          adopted: r.suggestions.map(() => false),
          ignored: r.suggestions.map(() => false),
        },
      }))
    } catch (e) {
      aiError(e, '改写建议', () => void generate(f))
      setSuggests((prev) => ({ ...prev, [key]: { busy: false, suggestions: [], callId: null, refs: null, adopted: [], ignored: [] } }))
    }
  }

  const apply = (f: NatFinding, sg: NatSuggestion, idx: number) => {
    const sec = secById.get(f.section_id)
    if (!sec) return
    const key = findingKey(f)
    const state = suggests[key]
    // 既有段落保存对比闸门：apply 事件由段落块接收，预览对比后才写回段落。
    emitEditor({ type: 'apply', sectionId: sec.id, text: sg.text, target: 'section', original: sec.content_md, callId: state?.callId ?? null })
    setSuggests((prev) => ({
      ...prev,
      [key]: { ...prev[key], adopted: prev[key].adopted.map((v, i) => (i === idx ? true : v)) },
    }))
  }

  const ignore = (f: NatFinding, idx: number) => {
    const key = findingKey(f)
    setSuggests((prev) => ({
      ...prev,
      [key]: { ...prev[key], ignored: prev[key].ignored.map((v, i) => (i === idx ? true : v)) },
    }))
  }

  // 本地台账统计：命中线索数、已生成建议条数、已采用/已忽略条数（不落库）。
  const counters = useMemo(() => {
    let suggestions = 0
    let adopted = 0
    let ignored = 0
    for (const s of Object.values(suggests)) {
      suggestions += s.suggestions.length
      adopted += s.adopted.filter(Boolean).length
      ignored += s.ignored.filter(Boolean).length
    }
    return { hit: findings?.length ?? 0, suggestions, adopted, ignored }
  }, [findings, suggests])

  const groups = useMemo(() => {
    const list = findings ?? []
    return work.sections
      .map((s) => ({ s, list: list.filter((f) => f.section_id === s.id) }))
      .filter((g) => g.list.length > 0)
  }, [work.sections, findings])

  const drafted = work.sections.some((s) => s.content_md.trim())

  return (
    <div className="nat-panel">
      <p className="nat-intro">按段落找出偏模板、偏工整的说法，给出更自然的候选；每条由你确认后才写回，不会自动改写整篇。</p>

      <div className="nat-toolbar">
        <Button size="sm" variant="secondary" icon={<RefreshCw className="size-3.5" />} loading={analyzing} onClick={() => void runAnalyze()}>重新分析</Button>
      </div>

      {counters.hit > 0 && (
        <div className="nat-stats" aria-label={`本地台账：命中 ${counters.hit} 处，生成建议 ${counters.suggestions} 条，已采用 ${counters.adopted} 条，已忽略 ${counters.ignored} 条`}>
          <span>命中 {counters.hit} 处</span>
          <span>建议 {counters.suggestions} 条</span>
          <span>采用 {counters.adopted} 条</span>
          <span>忽略 {counters.ignored} 条</span>
        </div>
      )}

      {analyzing && findings === null ? <Spinner /> : !drafted ? (
        <p className="nat-hint">还没有起草正文，先确认大纲并起草，这里才能按段落找偏模板的说法。</p>
      ) : groups.length === 0 ? (
        <p className="nat-hint">这一稿读起来比较自然，没有明显的模板腔或重复句式。</p>
      ) : (
        groups.map(({ s, list }) => (
          <section key={s.id} className="nat-section">
            <button type="button" className="nat-section-head" onClick={() => scrollToSection(s.id)} aria-label={`定位到段落：${s.heading || s.key_point || '未命名段落'}`}>
              <span>{s.heading || s.key_point || `第 ${s.position + 1} 段`}</span>
              <span className="nat-section-count">{list.length}</span>
            </button>
            <ul className="nat-finding-list">
              {list.map((f) => {
                const key = findingKey(f)
                const state = suggests[key]
                return (
                  <li key={key} className="nat-finding">
                    <div className="nat-finding-head">
                      <Badge tone="gray">{f.label}</Badge>
                      <span className="nat-severity">{severityLabel[f.severity] ?? f.severity}</span>
                    </div>
                    <p className="nat-message">{f.message}</p>
                    {f.excerpt && <p className="nat-excerpt">「{f.excerpt}」</p>}
                    <p className="nat-hint-text">建议：{f.hint}</p>

                    {!state && (
                      <div className="nat-actions">
                        <Button size="sm" variant="ghost" icon={<Sparkles className="size-3" />} disabled={!canWrite || work.locked} onClick={() => void generate(f)}>生成改写建议</Button>
                      </div>
                    )}
                    {state?.busy && <Spinner />}
                    {state && !state.busy && state.suggestions.length > 0 && (
                      <div className="nat-suggestions">
                        {state.suggestions.map((sg, idx) => (
                          <div key={idx} className={cn('nat-suggestion', state.adopted[idx] && 'adopted', state.ignored[idx] && 'ignored')}>
                            <div className="nat-suggestion-head">
                              <Badge tone="ink">{sg.label || `候选 ${idx + 1}`}</Badge>
                              {idx === 0 && state.callId && <AIFeedback callId={state.callId} className="nat-feedback" />}
                            </div>
                            <p className="nat-suggestion-text">{sg.text}</p>
                            {sg.note && <p className="nat-suggestion-note">{sg.note}</p>}
                            <div className="nat-suggestion-actions">
                              <Button size="sm" variant="secondary" disabled={!canWrite || work.locked || state.adopted[idx] || state.ignored[idx]} onClick={() => apply(f, sg, idx)}>采用这条</Button>
                              <Button size="sm" variant="ghost" disabled={state.adopted[idx] || state.ignored[idx]} onClick={() => ignore(f, idx)}>忽略</Button>
                            </div>
                            {state.adopted[idx] && <p className="nat-status adopted">已标记采用，对比确认后写回段落</p>}
                            {state.ignored[idx] && <p className="nat-status ignored">已忽略这条候选</p>}
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  )
}
