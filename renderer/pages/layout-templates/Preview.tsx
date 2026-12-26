import { isAllowedImageURL, type LayoutBlock, type LayoutTheme, type LayoutThemeTokens } from '../../../shared/layout-template'

interface PreviewProps {
  blocks: LayoutBlock[]
  theme: LayoutTheme
}

function esc(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function alignOf(block: LayoutBlock): string {
  const align = block.props.align
  return align === 'center' || align === 'right' ? align : 'left'
}

function renderBlock(block: LayoutBlock, t: LayoutThemeTokens): string {
  const align = alignOf(block)
  switch (block.type) {
    case 'heading':
      return `<h2 style="font-size:${t.fontSize.heading}px;color:${t.colors.primary};text-align:${align};margin:${t.spacing.block}px 0;line-height:1.4">${esc(block.props.text ?? '')}</h2>`
    case 'paragraph':
      return `<p style="font-size:${t.fontSize.body}px;color:${t.colors.text};line-height:1.7;margin:${t.spacing.block}px 0;text-align:${align}">${esc(block.props.text ?? '')}</p>`
    case 'quote': {
      const caption = block.props.caption ?? ''
      const out = `<blockquote style="border-left:3px solid ${t.colors.accent};padding:${t.spacing.padding}px;margin:${t.spacing.block}px 0;color:${t.colors.muted};font-size:${t.fontSize.quote}px;line-height:1.7">${esc(block.props.text ?? '')}</blockquote>`
      return caption ? `${out}<p style="color:${t.colors.muted};font-size: 13px;margin:0 0 ${t.spacing.block}px 0">— ${esc(caption)}</p>` : out
    }
    case 'image': {
      const url = (block.props.image_url ?? '').trim()
      const alt = block.props.image_alt ?? ''
      const caption = block.props.caption ?? ''
      if (url === '' || !isAllowedImageURL(url)) {
        return `<figure style="margin:${t.spacing.block}px 0;text-align:${align}"><div style="background:${t.colors.background};border:1px dashed ${t.colors.border};border-radius:${t.borderRadius}px;padding:${t.spacing.padding}px;color:${t.colors.muted};font-size: 13px">图片占位${esc(alt)}</div></figure>`
      }
      const out = `<figure style="margin:${t.spacing.block}px 0;text-align:${align}"><img src="${esc(url)}" alt="${esc(alt)}" style="max-width:100%;border-radius:${t.borderRadius}px;display:block;margin:0 auto"/></figure>`
      return caption ? `${out}<figcaption style="color:${t.colors.muted};font-size: 13px;margin-top:6px;text-align:${align}">${esc(caption)}</figcaption>` : out
    }
    case 'card':
      return `<div style="border:1px solid ${t.colors.border};border-radius:${t.borderRadius}px;padding:${t.spacing.padding}px;margin:${t.spacing.block}px 0;background:${t.colors.background};box-shadow:${t.shadow}"><h3 style="font-size:${t.fontSize.heading}px;color:${t.colors.primary};margin:0 0 ${t.spacing.block}px 0">${esc(block.props.title ?? '')}</h3><p style="font-size:${t.fontSize.body}px;color:${t.colors.text};line-height:1.7;margin:0">${esc(block.props.body ?? '')}</p></div>`
    case 'divider':
      return `<hr style="border:none;border-top:1px solid ${t.colors.border};margin:${t.spacing.section}px 0"/>`
    case 'cta': {
      const label = block.props.button_label || '查看详情'
      const url = (block.props.button_url ?? '').trim()
      if (url === '' || !isAllowedImageURL(url)) {
        return `<div style="text-align:${align};margin:${t.spacing.block}px 0"><span style="display:inline-block;background:${t.colors.accent};color:${t.colors.onAccent};border-radius:${t.borderRadius}px;padding:12px 24px;font-size:${t.fontSize.cta}px">${esc(label)}</span></div>`
      }
      return `<div style="text-align:${align};margin:${t.spacing.block}px 0"><a href="${esc(url)}" style="display:inline-block;background:${t.colors.accent};color:${t.colors.onAccent};border-radius:${t.borderRadius}px;padding:12px 24px;font-size:${t.fontSize.cta}px;text-decoration:none">${esc(label)}</a></div>`
    }
    case 'qrcode': {
      const url = (block.props.qrcode_url ?? '').trim()
      const alt = block.props.qrcode_alt ?? ''
      if (url === '' || !isAllowedImageURL(url)) {
        return `<figure style="margin:${t.spacing.block}px 0;text-align:${align}"><div style="background:${t.colors.background};border:1px dashed ${t.colors.border};border-radius:${t.borderRadius}px;padding:${t.spacing.padding}px;color:${t.colors.muted};font-size: 13px">二维码占位${esc(alt)}</div></figure>`
      }
      return `<figure style="margin:${t.spacing.block}px 0;text-align:${align}"><img src="${esc(url)}" alt="${esc(alt)}" style="max-width:160px;border-radius:${t.borderRadius}px;display:block;margin:0 auto"/></figure>`
    }
    default:
      return ''
  }
}

/** 实时预览：将当前区块与主题渲染为内联 HTML，装入禁用脚本的 iframe。 */
export function Preview({ blocks, theme }: PreviewProps) {
  const tokens = theme.tokens
  const body = blocks.map((block) => renderBlock(block, tokens)).join('')
  const html = `<section style="background:${tokens.colors.background};color:${tokens.colors.text};padding:${tokens.spacing.padding}px;border-radius:${tokens.borderRadius}px;box-shadow:${tokens.shadow};font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue','PingFang SC','Microsoft YaHei',sans-serif;max-width:100%;box-sizing:border-box">${body}</section>`
  return <iframe className="lt-preview-frame" title="排版预览" sandbox="" data-testid="lt-preview" srcDoc={html} />
}
