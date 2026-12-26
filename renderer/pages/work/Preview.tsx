import { ArrowRight, Check, Copy, Lightbulb, Loader2, Smartphone, TriangleAlert, Wand2 } from 'lucide-react'
import { useMemo, useState, type CSSProperties } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { AIFeedback } from '@/components/refs'
import { Button, cn } from '@/components/ui'
import { aiError } from '@/lib/ai-error'
import { errorMessage, get, patch, post } from '@/lib/api'
import { assetHtml, publicPreviewUrl } from '@/lib/api-base'
import { fmtBytes } from '@/lib/format'
import { CUSTOM_THEME_ID, customTheme, HTML_BYTE_LIMIT, HTML_CHAR_LIMIT, htmlStats, renderWechat, themeById, themes } from '@/lib/render'
import { setCustomTheme } from '@/lib/custom-theme-state'
import { useCanWrite } from '@/lib/session'
import type { Work } from '@/lib/types'
import { useCustomTheme } from '@/lib/v3'
import { useWork, WorkHeaderAction, nextStepFor } from './WorkLayout'

export function PhoneFrame({ title, account, minutes, themeId, accent, children }: {
  title: string
  account: string
  minutes: number
  themeId: string
  accent?: string
  children: React.ReactNode
}) {
  const style = accent ? ({ '--pv-accent': accent } as unknown as CSSProperties) : undefined
  return (
    <div className={cn('pv-phone', `theme-${themeId}`)} style={style} data-testid="pv-phone">
      <div className="pv-phone-status">
        <span>9:41</span>
        <span className="pv-phone-dots" aria-hidden="true"><i /><i /><i /></span>
      </div>
      <div className="pv-phone-scroll scrollbar-thin">
        <div className="pv-phone-account">{account}</div>
        <h1 className="pv-phone-title">{title || '（未填写标题）'}</h1>
        <div className="pv-byline">
          <span>{account}</span>
          <span>刚刚</span>
          <span>约 {minutes} 分钟</span>
        </div>
        {children}
      </div>
    </div>
  )
}

export function useWechatHtml(work: Work, themeId?: string) {
  const ct = useCustomTheme(work.account_id).data
  return useMemo(() => {
    // 作品选了自定义主题但账号档案尚未加载完成时，不渲染回退内置主题：
    // 错主题闪一帧既误导用户，也让「编辑器预览 vs 公开预览」比对抓到错误帧
    // （opt37 组合必现的根源）。等 ct 就绪再出 HTML。
    if ((themeId ?? work.theme) === CUSTOM_THEME_ID && !ct) {
      return { html: '', ...htmlStats('') }
    }
    setCustomTheme(ct ?? null)
    const html = renderWechat(work.sections, themeId ?? work.theme, work.assets)
    return { html, ...htmlStats(html) }
  }, [work.sections, work.assets, work.theme, themeId, ct])
}

interface LayoutSuggestion { section_id: string; kind: 'bold' | 'list' | 'divider'; text: string; reason: string }

const layoutKind = { bold: '加粗', list: '改成列表', divider: '加分割线' }

function applyLayout(content: string, s: LayoutSuggestion): string | null {
  if (!content.includes(s.text)) return null
  switch (s.kind) {
    case 'bold':
      return content.replace(s.text, `**${s.text}**`)
    case 'list': {
      const items = s.text.split(/(?=第[一二三四五六七八九十]|首先|其次|最后|[1-9][.、])/).map((x) => x.trim()).filter(Boolean)
      return content.replace(s.text, items.map((x) => `- ${x}`).join('\n'))
    }
    case 'divider':
      return content.replace(s.text, `---\n\n${s.text}`)
  }
}

/** LayoutSuggest lists rule-based layout ideas (EX-G-02); each one is applied separately. */
function LayoutSuggest({ work, onApplied }: { work: Work; onApplied: () => Promise<unknown> }) {
  const canWrite = useCanWrite()
  const locked = work.locked || !canWrite
  const [list, setList] = useState<LayoutSuggestion[] | null>(null)
  const [busy, setBusy] = useState<'rules' | 'ai' | null>(null)
  const [applying, setApplying] = useState<number | null>(null)
  const [callId, setCallId] = useState<string | null>(null)
  const load = async (ai: boolean) => {
    if (locked) return
    setBusy(ai ? 'ai' : 'rules')
    try {
      const r = await post<{ suggestions: LayoutSuggestion[]; ai_call_id?: string; ai_error?: string }>(`/works/${work.id}/layout-suggest`, { ai })
      setList(r.suggestions)
      setCallId(r.ai_call_id ?? null)
      if (r.ai_error) aiError(new Error(r.ai_error), 'AI 排版建议', () => load(true))
    } catch (e) {
      if (ai) aiError(e, 'AI 排版建议', () => load(true))
      else toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }
  const apply = async (s: LayoutSuggestion, i: number) => {
    if (locked) return
    setApplying(i)
    try {
      const fresh = await get<Work>(`/works/${work.id}`)
      const sec = fresh.sections.find((x) => x.id === s.section_id)
      const next = sec && applyLayout(sec.content_md, s)
      if (!sec || !next) {
        toast.info('原文已经改动过，这条建议不再适用')
      } else {
        await patch(`/sections/${sec.id}`, { content_md: next, base_revision: sec.revision })
        await onApplied()
      }
      setList((l) => l?.filter((_, j) => j !== i) ?? null)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setApplying(null)
    }
  }
  return (
    <section className="pv-panel" data-testid="pv-suggest-panel">
      <div className="pv-panel-head">
        <h2>排版建议</h2>
        <span className="sub">只改排版，不改文字</span>
      </div>
      <div className="pv-panel-actions">
        <Button size="sm" variant="ghost" loading={busy === 'rules'} disabled={!!busy || locked} icon={<Wand2 className="size-3.5" />} onClick={() => load(false)}>{list ? '重新看看' : '看看'}</Button>
        <Button size="sm" variant="ghost" loading={busy === 'ai'} disabled={!!busy || locked} icon={<Lightbulb className="size-3.5" />} onClick={() => load(true)}>{callId ? '再让 AI 看看' : 'AI 看看'}</Button>
      </div>
      {busy === 'ai' && <div className="pv-ai-busy" role="status" data-testid="pv-ai-busy"><Loader2 className="size-3.5 animate-spin" />AI 正在结合上下文给建议…</div>}
      {callId && <div className="pv-ai-feedback" data-testid="pv-ai-feedback"><AIFeedback callId={callId} /></div>}
      {!list ? <p className="pv-panel-note">找出适合加粗的观点句、可以改成列表的并列要点和过长的段落。每条单独应用，不批量改字。</p>
        : list.length === 0 ? <p className="pv-panel-note">没有新的排版建议。</p> : (
          <ul className="pv-sug-list">
            {list.map((s, i) => (
              <li key={i} className="pv-sug">
                <div className="pv-sug-head"><b>{layoutKind[s.kind]}</b><span>{s.reason}</span></div>
                <p className="pv-sug-text">{s.text}</p>
                {!locked && <Button size="sm" variant="secondary" className="pv-sug-apply" loading={applying === i} disabled={applying !== null} onClick={() => apply(s, i)}>应用</Button>}
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}

async function copyRich(html: string) {
  if (window.ClipboardItem) {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([html], { type: 'text/plain' }) })])
  } else await navigator.clipboard.writeText(html)
}

export default function Preview() {
  const { work } = useWork()
  return work.platform === 'toutiao' ? <Navigate to={`/works/${work.id}/pack`} replace /> : <WechatPreview />
}

function WechatPreview() {
  const { work, setWork, refresh } = useWork()
  const canWrite = useCanWrite()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const [previewLink, setPreviewLink] = useState<{ token: string; expires_at: string } | null>(null)
  const [creatingPreviewLink, setCreatingPreviewLink] = useState(false)
  const [savingTheme, setSavingTheme] = useState(false)
  const ct = useCustomTheme(work.account_id).data
  const [themeId, setThemeId] = useState(work.theme === CUSTOM_THEME_ID ? CUSTOM_THEME_ID : themeById(work.theme).id)
  const custom = ct ? { ...customTheme(ct), id: CUSTOM_THEME_ID, name: '我的主题', desc: '账号自定义主题，可在账号档案中调整' } : null
  const allThemes = custom ? [...themes, custom] : themes
  const activeTheme = allThemes.find((t) => t.id === themeId)
  const accent = themeId === CUSTOM_THEME_ID ? ct?.primary_color : activeTheme?.swatch[0]
  const { html, chars, bytes } = useWechatHtml(work, themeId)
  const displayHtml = useMemo(() => assetHtml(html), [html])
  const previewURL = previewLink ? publicPreviewUrl(previewLink.token) : ''
  const over = chars >= HTML_CHAR_LIMIT || bytes >= HTML_BYTE_LIMIT
  const locked = work.locked || !canWrite
  const wx = work.platform === 'wechat_mp'
  const next = nextStepFor(work.status, wx)
  const checkBlocked = over && next?.to === 'check'
  const minutes = Math.max(1, Math.ceil(chars / 400))
  const createPreviewLink = async () => {
    if (locked) return
    setCreatingPreviewLink(true)
    try {
      setPreviewLink(await post<{ token: string; expires_at: string }>(`/works/${work.id}/preview-link`))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setCreatingPreviewLink(false)
    }
  }
  const pick = async (id: string) => {
    if (locked || id === themeId) return
    const previous = themeId
    setThemeId(id)
    setSavingTheme(true)
    try {
      setWork(await patch<Work>(`/works/${work.id}`, { theme: id }))
    } catch (e) {
      setThemeId(previous)
      toast.error(errorMessage(e))
    } finally {
      setSavingTheme(false)
    }
  }
  const copy = async () => {
    if (!canWrite) return
    try {
      await copyRich(displayHtml)
      toast.success('已复制排版后的 HTML，可以粘贴到公众号编辑器。正文图片需要在后台重新上传。')
    } catch {
      toast.error('浏览器不允许访问剪贴板')
    }
  }
  const copyPreviewLink = async () => {
    try {
      await navigator.clipboard.writeText(previewURL)
      toast.success('预览链接已复制')
    } catch {
      toast.error('浏览器不允许访问剪贴板')
    }
  }
  return (
    <div className="pv-page" data-testid="pv-page">
      <WorkHeaderAction>
        {/* ED-04：按作品状态给下一步，不要固定"发布前检查"。 */}
        {next && (
          <Button size="sm" variant="primary" disabled={checkBlocked} onClick={() => nav(next.to)}>
            {next.label}<ArrowRight className="size-4" />
          </Button>
        )}
      </WorkHeaderAction>
      <div className="pv-lead">
        <div>
          <div className="pv-kicker">排版预览 · PREVIEW</div>
          <h1>排版预览</h1>
          <p>按手机宽度模拟公众号正文；切换主题即时生效，超限会阻断下一步。</p>
        </div>
        <div className="pv-lead-actions">
          <Button size="sm" variant="outline" disabled={!canWrite} onClick={copy} icon={<Copy className="size-3.5" />} data-testid="pv-copy-html">复制 HTML</Button>
          {next && <Button size="sm" variant="primary" disabled={checkBlocked} onClick={() => nav(next.to)} data-testid="pv-go-check">{next.label}<ArrowRight className="size-4" /></Button>}
        </div>
      </div>
      <div className="pv-wrap">
        <aside className="pv-aside" data-testid="pv-aside">
          <section className="pv-panel pv-theme-panel" data-testid="pv-theme-panel">
            <div className="pv-panel-head">
              <h2>排版主题</h2>
              <span className="sub">切换即时生效</span>
            </div>
            <div className="pv-theme-list">
              {allThemes.map((t) => (
                <button key={t.id} type="button" onClick={() => pick(t.id)} disabled={locked || savingTheme}
                  aria-pressed={themeId === t.id} data-testid={`pv-theme-${t.id}`}
                  className={cn('pv-theme', themeId === t.id && 'is-active')}>
                  <span className="pv-swatch-stack" aria-hidden="true">
                    {t.swatch.map((c) => <i key={c} className="pv-swatch" style={{ background: c }} />)}
                  </span>
                  <span className="pv-theme-copy">
                    <b>{t.name}</b>
                    <em>{t.desc}</em>
                  </span>
                  {themeId === t.id && <span className="pv-theme-check" aria-hidden="true"><Check className="size-3" /></span>}
                </button>
              ))}
            </div>
            {!ct && <Link to={`/a/${work.account_id}/profile?tab=layout`} className="pv-theme-add">调一套自己的主题 →</Link>}
          </section>
          <LayoutSuggest work={work} onApplied={refresh} />
          <section className="pv-panel" data-testid="pv-volume">
            <div className="pv-panel-head">
              <h2>正文 HTML 体积</h2>
              <span className="sub">推送前上限</span>
            </div>
            <Meter label="字符数" value={chars} max={HTML_CHAR_LIMIT} text={`${chars.toLocaleString()} / ${HTML_CHAR_LIMIT.toLocaleString()}`} />
            <Meter label="大小" value={bytes} max={HTML_BYTE_LIMIT} text={`${fmtBytes(bytes)} / 1 MB`} />
            {over
              ? <p className="pv-over-text">超出公众号正文上限，需要精简内容或拆成多篇后才能推送。</p>
              : <p className="pv-panel-note">体积只统计正文 HTML，不含图片原文件。</p>}
          </section>
          <section className="pv-panel" data-testid="pv-qr-panel">
            <div className="pv-panel-head">
              <h2>手机扫码预览</h2>
              <span className="sub">24 小时有效</span>
            </div>
            <Button className="pv-generate" size="sm" variant="secondary" loading={creatingPreviewLink} disabled={locked || creatingPreviewLink || savingTheme} onClick={() => void createPreviewLink()}>
              生成手机扫码预览
            </Button>
            {previewLink ? (
              <div className="pv-qr" data-testid="pv-qr">
                <div role="img" aria-label="手机扫码预览二维码" className="pv-qr-code">
                  <QRCodeSVG value={previewURL} size={74} marginSize={2} />
                </div>
                <div className="pv-qr-info">
                  <b>只读预览已生成</b>
                  <p>24 小时后过期 · 有效至 {new Date(previewLink.expires_at).toLocaleString('zh-CN', { hour12: false })}</p>
                  <p>链接不包含发布权限。</p>
                  <div className="pv-qr-actions">
                    <button type="button" onClick={() => void copyPreviewLink()}>复制链接</button>
                    <a href={previewURL} target="_blank" rel="noreferrer" aria-label="打开手机预览">打开预览 ↗</a>
                  </div>
                </div>
              </div>
            ) : <p className="pv-panel-note">生成只读链接，可拿手机核对真实字号与留白。</p>}
          </section>
          <Button className="pv-copy-fallback" variant="outline" icon={<Copy className="size-3.5" />} disabled={!canWrite} onClick={copy} data-testid="pv-copy-html-fallback">复制 HTML（兜底）</Button>
          <p className="pv-footnote">预览按手机宽度模拟，最终效果以公众号后台预览为准（D-024 实测前，主题只使用基础样式）。</p>
        </aside>
        <div className="pv-stage">
          <PhoneFrame title={work.title} account={work.account_name} minutes={minutes} themeId={themeId} accent={accent}>
            <div data-testid="wechat-rendered-html" dangerouslySetInnerHTML={{ __html: displayHtml }} />
          </PhoneFrame>
        </div>
      </div>
      {params.get('next') === 'check' && (
        <div className="pv-notice ink" data-testid="pv-next-notice">
          <Smartphone className="size-3.5 shrink-0" />
          <span>先确认排版效果，再进入发布前检查。检查时会使用这里的排版结果统计正文体积。</span>
        </div>
      )}
      {over && (
        <div className="pv-notice danger" data-testid="pv-over-notice">
          <TriangleAlert className="size-3.5 shrink-0" />
          <span>排版体积超出上限：{chars.toLocaleString()} 字符 / {fmtBytes(bytes)}。请精简正文或减少排版后再进入检查。</span>
          <Link to={`/works/${work.id}`}>去精简</Link>
        </div>
      )}
    </div>
  )
}

function Meter({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
  const pct = Math.min(100, (value / max) * 100)
  const over = value >= max
  return (
    <div className={cn('pv-meter', over && 'is-over')}>
      <div className="pv-meter-head"><span>{label}</span><b>{text}</b></div>
      <div className="pv-meter-bar">
        <div className={cn('pv-meter-fill', over ? 'is-over' : pct > 80 && 'warn')} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
