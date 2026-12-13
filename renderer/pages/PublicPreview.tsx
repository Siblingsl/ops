import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { AlertCircle } from 'lucide-react'
import { ApiError, get } from '@/lib/api'
import { assetHtml, assetUrl } from '@/lib/api-base'
import { CUSTOM_THEME_ID, customTheme, renderWechat, themeById } from '@/lib/render'
import type { CustomTheme } from '@/lib/types'
import { Spinner } from '@/components/ui'

/*
 * P13 公开预览是「平台文章观感」，不是工作台配色：页面私有 --pv-* 只服务这里，
 * 不随 Studio 主题切换；平台品牌色复用全局 --ops-wechat / --ops-toutiao。
 */
const PV_CSS = `
.pv-preview {
  --pv-surface: #FFFFFF;
  --pv-ink: #333333;
  --pv-ink-title: #1F2329;
  --pv-ink-secondary: #666666;
  --pv-ink-tertiary: #6F7785;
  --pv-ink-muted: #8A919D;
  --pv-ink-muted-2: #8A929F;
  --pv-surface-sunken: #F3F5F8;
  --pv-surface-chip: #F4F5F7;
  --pv-link-article: #315C62;
}
`

interface PreviewData {
  platform?: string
  content_format?: string
  body_text?: string
  article_html?: string
  topics?: string[]
  images?: { url: string; alt_text: string; ai_generated: boolean }[]
  title: string
  account_name: string
  theme: string
  custom_theme: CustomTheme | null
  sections: { heading: string; content_md: string }[]
  assets: { id: string; alt_text: string }[]
}

export default function PublicPreview() {
  const { token = '' } = useParams()
  const [data, setData] = useState<PreviewData | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    setData(null)
    setError('')
    get<PreviewData>(`/public-previews/${token}`)
      .then((result) => { if (active) setData(result) })
      .catch((cause) => {
        if (!active) return
        setError(cause instanceof ApiError && (cause.code === 'preview_expired' || cause.code === 'preview_stale')
          ? cause.message
          : '预览链接无效或作品已删除。')
      })
    return () => { active = false }
  }, [token])

  const html = useMemo(() => {
    if (!data || data.platform === 'toutiao') return ''
    const theme = data.theme === CUSTOM_THEME_ID && data.custom_theme
      ? customTheme(data.custom_theme)
      : themeById(data.theme)
    // D-153：公开预览的图片仍由后端提供，跨源部署时要指到 API 域名。
    return renderWechat(data.sections, theme, data.assets).replace(
      /\/api\/v1\/assets\/([0-9a-f-]{36})\/file/g,
      assetUrl(`/api/v1/public-previews/${token}/assets/$1`),
    )
  }, [data, token])

  const errorTitle = error.includes('过期')
    ? '预览链接已过期'
    : error.includes('修改') || error.includes('失效')
      ? '共享内容已修改或失效'
      : '预览链接无效'

  return (
    <main className="pv-preview min-h-screen bg-[var(--pv-surface)] px-4 pt-5 pb-[42px] text-[color:var(--pv-ink)] max-[720px]:pb-[34px]">
      <style>{PV_CSS}</style>
      {error ? <div className="mx-auto max-w-[576px] rounded-[12px] border border-mist-200 bg-[var(--pv-surface)] p-5 text-center text-[14px] text-[color:var(--pv-ink)] shadow-card">
        <div className="mx-auto mb-[11px] grid size-[42px] place-items-center rounded-[12px] bg-[var(--pv-surface-sunken)] text-[color:var(--pv-ink-muted-2)]">
          <AlertCircle className="size-5" aria-hidden="true" />
        </div>
        <b className="mb-1 block text-[15px] font-semibold text-[color:var(--pv-ink-title)]">{errorTitle}</b>
        <p className="text-[14px] leading-[1.7] text-[color:var(--pv-ink-tertiary)]">{error}</p>
      </div>
        : !data ? <div className="mx-auto flex min-h-[600px] max-w-[680px] flex-col items-center justify-center gap-3 text-[13px] text-[color:var(--pv-ink-muted)]">
          <Spinner className="text-ink-600" />
          <span>正在打开手机预览…</span>
        </div>
          : data.platform === 'toutiao' ? <article className="mx-auto max-w-[760px] break-words max-[720px]:max-w-full max-[720px]:[&_h1]:text-[22px]" data-testid="toutiao-public-preview">
            <p className="mb-2 text-[13px] font-semibold text-[var(--ops-toutiao-bg)]">今日头条 · {data.content_format === 'micro_post' ? '微头条' : '文章'}</p>
            <p className="mb-5 text-sm text-[color:var(--pv-ink-secondary)]">{data.account_name} · 内容预览，不代表平台已发布</p>
            {data.content_format === 'micro_post'
              ? <div className="whitespace-pre-wrap text-[16px] leading-[1.8] text-[color:var(--pv-ink)] max-[720px]:text-[15.5px]" data-testid="toutiao-preview-body">{data.body_text}</div>
              : <div className="text-[16px] leading-[1.8] [&_h1]:mb-5 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:my-4 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:leading-[1.5] [&_p]:my-3 [&_img]:max-w-full [&_img]:h-auto [&_a]:text-[color:var(--pv-link-article)] [&_a]:underline [overflow-wrap:anywhere] max-[720px]:text-[15.5px]" data-testid="toutiao-preview-body" dangerouslySetInnerHTML={{ __html: assetHtml(data.article_html ?? '') }} />}
            {data.content_format === 'micro_post' && <div className="mt-4 grid grid-cols-2 gap-[9px] max-[720px]:grid-cols-1">{data.images?.map(image => <figure key={image.url}><img src={assetUrl(image.url)} alt={image.alt_text} className="aspect-[4/3] w-full rounded-lg object-cover" />{image.ai_generated && <figcaption className="mt-[3px] text-left text-[10.5px] text-[color:var(--pv-ink-muted)]">AI 生成配图</figcaption>}</figure>)}</div>}
            {!!data.topics?.length && <div className="mt-[18px] flex flex-wrap gap-[7px]">{data.topics.map(topic => <span key={topic} className="rounded-full bg-[var(--pv-surface-chip)] px-[9px] py-1 text-[12px] text-[var(--ops-wechat-link)]">#{topic.replace(/^#/, '')}</span>)}</div>}
            {data.content_format === 'long_article' && data.images?.some(image => image.ai_generated) && <p className="mt-4 text-[11.5px] text-[color:var(--pv-ink-muted)]">配图含 AI 生成内容；实际发布时请核对平台声明。</p>}
          </article> : <article className="mx-auto max-w-[680px] max-[720px]:max-w-full">
            <h1 className="mb-3 text-[24px] font-bold leading-[1.375] tracking-[-0.02em] text-[color:var(--pv-ink-title)] max-[720px]:text-[22px]">{data.title || '（未填写标题）'}</h1>
            <p className="mb-6 text-sm text-[var(--ops-wechat-link)]">{data.account_name}</p>
            <div className="text-[16px] leading-[1.8] text-[color:var(--pv-ink)] [overflow-wrap:anywhere] max-[720px]:text-[15.5px]" data-testid="wechat-rendered-html" dangerouslySetInnerHTML={{ __html: html }} />
          </article>}
    </main>
  )
}
