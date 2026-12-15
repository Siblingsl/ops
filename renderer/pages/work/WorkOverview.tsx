import { ArrowRight, Check, FileText, Image as ImageIcon, LayoutList, PenLine } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Button, platformFormatLabel } from '@/components/ui'
import { assetUrl } from '@/lib/api-base'
import { fmtTime } from '@/lib/format'
import { formatDef } from '../../../shared/platform-registry'
import { activeCreationStep, creationSteps } from './work-progress'
import { useWork } from './WorkLayout'

function plainText(markdown: string) {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^[#>*+-]\s+/gm, '')
    .replace(/[*_`]/g, '')
    .trim()
}

function charCount(markdown: string) {
  return plainText(markdown).replace(/\s/g, '').length
}

/**
 * W00 作品流程骨架的内容区：内容进度 + 文章预览，不是 W01 编辑器。
 * 编辑入口“继续写作”进入 /works/:id，编辑器保持原样，避免用预览页承载编辑能力。
 */
export default function WorkOverview() {
  const { work } = useWork()
  const nav = useNavigate()
  const def = formatDef(work.platform, work.content_format)
  const internalNameOnly = def?.workflow === 'dynamic'
  const steps = creationSteps(work, internalNameOnly)
  const active = activeCreationStep(steps)
  const drafted = work.sections.filter((section) => section.content_md.trim()).length
  const chars = work.sections.reduce((sum, section) => sum + charCount(section.content_md), 0)
  const minutes = Math.max(1, Math.ceil(chars / 400))
  const isComic = def?.editor === 'comic'
  const imageMsg = isComic || def?.editor === 'card'
  const editingPath = `/works/${work.id}`
  const formatKicker = platformFormatLabel(work.platform, work.content_format)

  const scrollToSection = (sectionId: string) => {
    document.getElementById(`w00-doc-${sectionId}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const sectionCards = work.sections.length
    ? work.sections
    : [{ id: 'empty', heading: '正文', content_md: '', revision: 0, position: 0, work_id: work.id, created_at: '', updated_at: '' }]

  return (
    <div className="w00-overview" data-testid="work-overview">
      <aside className="w00-overview-rail">
        <div className="w00-overview-rail-title">内容进度 <span>{drafted}/{work.sections.length} 段</span></div>
        {steps.map((step, index) => (
          <button key={step.id} type="button" onClick={() => nav(editingPath)}
            className={`w00-overview-step ${step.id === active ? 'active' : ''} ${step.done ? 'done' : ''}`}>
            <span className="w00-overview-step-dot">{step.done ? <Check className="size-2.5" /> : index + 1}</span>
            <span className="min-w-0 truncate">{step.label}</span>
            {step.extra && <span className="w00-overview-step-extra">{step.extra}</span>}
          </button>
        ))}
        <div className="w00-overview-group">文稿目录</div>
        {work.sections.slice(0, 5).map((section, index) => (
          <button key={section.id} type="button" onClick={() => scrollToSection(section.id)} className="w00-overview-toc">
            <span className="w00-overview-toc-num">{String(index + 1).padStart(2, '0')}</span>
            <span className="w00-overview-toc-text">{section.heading || '未命名段落'}</span>
          </button>
        ))}
        <div className="w00-overview-props">
          <button type="button" onClick={() => nav(editingPath)}><FileText className="size-3.5" />作品属性与关系</button>
          <button type="button" onClick={() => nav(editingPath)}><ImageIcon className="size-3.5" />配图与封面</button>
          <button type="button" onClick={() => nav(editingPath)}><LayoutList className="size-3.5" />标题与摘要</button>
        </div>
      </aside>

      <article className="w00-overview-doc" data-testid="work-overview-doc">
        <div className="w00-overview-kicker">
          <span className="w00-overview-format">{formatKicker}</span>
          <span>第 {work.revision} 版</span>
          <span>约 {minutes} 分钟阅读</span>
          <span>最近保存 {fmtTime(work.updated_at)}</span>
        </div>
        <h1 className="w00-overview-title">{work.title.trim() || '未命名作品'}</h1>
        {work.summary.trim() && <p className="w00-overview-summary">{work.summary}</p>}
        {work.viewpoint.trim() && (
          <div className="w00-overview-viewpoint">
            <b>核心观点 · 用户亲写</b>
            <p>{work.viewpoint}</p>
          </div>
        )}

        {imageMsg && isComic ? (
          <div className="w00-overview-grid">
            {work.panels.length ? work.panels.map((panel, index) => (
              <div key={panel.id} className="w00-overview-card">
                {panel.asset_id
                  ? <img src={assetUrl(`/api/v1/assets/${panel.asset_id}/file`)} alt={`第 ${index + 1} 格`} className="w00-overview-card-img" />
                  : <div className="w00-overview-card-placeholder">格 {String(index + 1).padStart(2, '0')}</div>}
                <div className="w00-overview-card-title">{panel.scene || `格 ${index + 1}`}</div>
                <p className="w00-overview-card-body">{panel.dialogue || panel.narration || '尚未填写对白'}</p>
              </div>
            )) : <div className="w00-overview-empty">还没有漫画分镜，点“继续写作”开始。</div>}
          </div>
        ) : imageMsg ? (
          <div className="w00-overview-grid">
            {(work.cards?.length ? work.cards : sectionCards).map((card, index) => (
              <div key={card.id} className="w00-overview-card">
                {'image_url' in card && card.image_url
                  ? <img src={assetUrl(card.image_url)} alt={`卡 ${index + 1}`} className="w00-overview-card-img" />
                  : <div className="w00-overview-card-placeholder">卡 {String(index + 1).padStart(2, '0')}</div>}
                <div className="w00-overview-card-title">{card.heading || `卡 ${index + 1}`}</div>
                <p className="w00-overview-card-body">{'body' in card ? card.body : plainText(card.content_md) || '尚未填写正文'}</p>
              </div>
            ))}
          </div>
        ) : (
          <>
            {work.sections.map((section, index) => (
              <section key={section.id} id={`w00-doc-${section.id}`} className="w00-overview-section">
                <h3>{section.heading || `第 ${index + 1} 段`}</h3>
                <p>{plainText(section.content_md) || '这一段还没有正文。'}</p>
                <div className="w00-overview-meta">
                  <span>{charCount(section.content_md)} 字</span>
                  <span>{section.content_md.trim() ? '已保存' : '起草中'}</span>
                  <span>{section.content_md.trim() ? 'AI 初稿 + 人工修改' : '待开始'}</span>
                </div>
              </section>
            ))}
            {!work.sections.length && <div className="w00-overview-empty">还没有正文，点“继续写作”开始。</div>}
          </>
        )}

        <div className="w00-overview-actions">
          <Button variant="primary" onClick={() => nav(editingPath)}><PenLine className="mr-1 size-4" />继续写作</Button>
          {work.platform === 'wechat_mp' && !imageMsg && (
            <Button variant="secondary" onClick={() => nav(`/works/${work.id}/preview`)}>排版预览</Button>
          )}
          <Button variant="outline" onClick={() => nav(`/works/${work.id}/check`)}>发布前检查<ArrowRight className="ml-1 size-3.5" /></Button>
        </div>
      </article>
    </div>
  )
}
