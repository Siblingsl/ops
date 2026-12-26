import { AlertTriangle, ArrowLeft, Check, ClipboardCopy, Copy, Download, ExternalLink, Package, Share2, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { QRCodeSVG } from 'qrcode.react'
import { toast } from 'sonner'
import { confirm } from '@/components/dialog'
import { BackfillForm, PostPushTodos, PlatformBinding } from '@/components/backfill'
import { PublishStatePanel } from '@/components/publish-state'
import { useCanWrite } from '@/lib/session'
import { ApiError, errorMessage, get, post, rawRequest } from '@/lib/api'
import { assetUrl, publicPreviewUrl } from '@/lib/api-base'
import { copyText, fmtTime, runeLen } from '@/lib/format'
import type { Work } from '@/lib/types'
import { Button, cn, Notice, PageLoading } from '@/components/ui'
import { WorkHeaderAction } from './WorkLayout'

// W06 发布包：只重排发布包页的信息层级，不改 pack 生成、文件名和下载/复制行为。
const TT_CSS = `
.pk-page { max-width: 1240px; margin: 0 auto; padding: 2px 0 30px; color: var(--ops-text); min-width: 0; }
.pk-page .pk-head { display: flex; align-items: flex-start; gap: 16px; margin-bottom: 14px; flex-wrap: wrap; }
.pk-page .pk-head > div:first-child { flex: 1; min-width: 0; }
.pk-page .pk-kicker { margin: 0; color: var(--ops-soft-text); font-size: 12px; letter-spacing: 0; text-transform: uppercase; }
.pk-page .pk-head h1 { margin: 4px 0 3px; font-size: 22px; line-height: 1.25; letter-spacing: 0; font-weight: 700; }
.pk-page .pk-head p { margin: 0; color: var(--ops-muted); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.pk-page .pk-head-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding-top: 18px; }
.pk-page .pk-grid { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 16px; align-items: start; }
.pk-page .pk-main { min-width: 0; }
.pk-page .pk-side { display: grid; gap: 10px; min-width: 0; }
.pk-page .pk-doc { padding: 16px 20px 17px; border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-surface); }
.pk-page .pk-doc-head { display: flex; align-items: center; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid var(--ops-border); flex-wrap: wrap; }
.pk-page .pk-version { margin-left: auto; color: var(--ops-soft-text); font-family: var(--ops-mono); font-size: 12px; }
.pk-page .pk-block { padding: 12px 0 11px; border-bottom: 1px dashed var(--ops-border); min-width: 0; }
.pk-page .pk-block:last-of-type { border-bottom: 0; }
.pk-page .pk-block-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; min-width: 0; }
.pk-page .pk-label { color: var(--ops-text); font-size: 12px; font-weight: 700; }
.pk-page .pk-count { color: var(--ops-soft-text); font-size: 12px; }
.pk-page .pk-copy { margin-left: auto; }
.pk-page .pk-title { margin: 6px 0 0; font-size: 16px; line-height: 1.4; font-weight: 700; letter-spacing: 0; overflow-wrap: anywhere; }
.pk-page .pk-body { max-height: 360px; overflow: auto; margin-top: 7px; padding-right: 4px; color: var(--ops-muted); font-size: 13px; line-height: 1.85; white-space: pre-wrap; overflow-wrap: anywhere; }
.pk-page .pk-empty-text { color: var(--ops-soft-text); font-size: 12px; }
.pk-page .pk-textarea { display: block; width: 100%; margin-top: 7px; resize: vertical; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-subtle); padding: 8px 9px; color: var(--ops-text); font-size: 12px; line-height: 1.7; outline: none; }
.pk-page .pk-textarea:focus { border-color: color-mix(in srgb, var(--ops-accent) 55%, var(--ops-border)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ops-accent) 10%, transparent); }
.pk-page .pk-topics { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
.pk-page .pk-topic { display: inline-flex; align-items: center; min-height: 22px; padding: 0 7px; border: 1px solid color-mix(in srgb, var(--ops-accent) 22%, var(--ops-border)); border-radius: 6px; background: color-mix(in srgb, var(--ops-accent) 6%, var(--ops-surface)); color: var(--ops-accent); font-size: 12px; }
.pk-page .pk-image-map { margin-top: 7px; }
.pk-page .pk-map-row { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 6px 0; border-bottom: 1px solid var(--ops-border); font-size: 12px; }
.pk-page .pk-map-row:last-child { border-bottom: 0; }
.pk-page .pk-map-row > span { flex: 0 0 22px; color: var(--ops-soft-text); font-family: var(--ops-mono); font-size: 12px; }
.pk-page .pk-map-thumb { flex: 0 0 38px; width: 38px; height: 38px; border-radius: 6px; object-fit: cover; background: var(--ops-subtle); }
.pk-page .pk-map-row > b { flex: 1 1 150px; min-width: 0; color: var(--ops-text); font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pk-page .pk-map-row > em { flex: 2 1 220px; min-width: 0; color: var(--ops-soft-text); font-style: normal; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.pk-page .pk-share { display: flex; align-items: flex-start; gap: 10px; flex-wrap: wrap; margin-top: 10px; padding: 10px; border-radius: 8px; background: var(--ops-subtle); }
.pk-page .pk-share > div:first-child { flex: 1 1 260px; min-width: 0; }
.pk-page .pk-share b { display: block; color: var(--ops-text); font-size: 12px; }
.pk-page .pk-share p { margin: 3px 0 0; color: var(--ops-soft-text); font-size: 12px; line-height: 1.55; }
.pk-page .pk-share-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-left: auto; }
.pk-page .pk-share-link { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; padding: 8px 9px; border-radius: 8px; background: color-mix(in srgb, var(--ops-success) 7%, var(--ops-surface)); color: var(--ops-success); font-size: 12px; }
.pk-page .pk-share-link b { display: block; width: 100%; font-size: 12px; }
.pk-page .pk-share-link span { min-width: 0; overflow-wrap: anywhere; }
.pk-page .pk-qr { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; margin-top: 8px; padding: 9px; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-surface); }
.pk-page .pk-qr-meta b { display: block; color: var(--ops-text); font-size: 12px; }
.pk-page .pk-qr-meta span { display: block; color: var(--ops-soft-text); font-size: 12px; }
.pk-page .pk-link { display: inline-flex; align-items: center; gap: 4px; min-height: 26px; padding: 0 8px; border: 1px solid var(--ops-border); border-radius: 6px; color: var(--ops-accent); font-size: 12px; text-decoration: none; }
.pk-page .pk-ai { display: flex; align-items: flex-start; gap: 7px; flex-wrap: wrap; margin-top: 10px; padding: 9px 10px; border-radius: 8px; background: color-mix(in srgb, var(--ops-warn) 9%, var(--ops-surface)); color: var(--ops-muted); font-size: 12px; line-height: 1.55; }
.pk-page .pk-ai b { flex: 0 0 auto; color: var(--ops-warn-strong); font-size: 12px; }
.pk-page .pk-internal { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 10px; padding: 7px 9px; border-radius: 8px; background: var(--ops-subtle); color: var(--ops-soft-text); font-size: 12px; }
.pk-page .pk-internal b { max-width: 44%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ops-muted); font-weight: 500; }
.pk-page .pk-micro { padding: 10px 11px; border: 1px solid color-mix(in srgb, var(--ops-warn) 25%, var(--ops-border)); border-radius: 8px; background: color-mix(in srgb, var(--ops-warn) 4%, var(--ops-surface)); }
.pk-page .pk-micro-body { margin-top: 7px; color: var(--ops-muted); font-size: 12px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
.pk-page .pk-combined-copy { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; margin-top: 9px; padding: 8px 9px; border: 1px dashed color-mix(in srgb, var(--ops-warn) 42%, var(--ops-border)); border-radius: 8px; background: color-mix(in srgb, var(--ops-warn) 5%, var(--ops-surface)); }
.pk-page .pk-combined-copy > div { flex: 1 1 240px; min-width: 0; }
.pk-page .pk-combined-copy b { display: block; color: var(--ops-warn-body); font-size: 12px; line-height: 1.4; }
.pk-page .pk-combined-copy span { display: block; margin-top: 2px; color: var(--ops-soft-text); font-size: 12px; line-height: 1.5; }
.pk-page .pk-instructions { margin-top: 10px; padding-top: 9px; border-top: 1px dashed var(--ops-border); }
.pk-page .pk-instructions > b { display: block; margin-bottom: 6px; color: var(--ops-muted); font-size: 12px; }
.pk-page .pk-instr-list { display: grid; gap: 4px; }
.pk-page .pk-instr-row { display: flex; align-items: flex-start; gap: 7px; }
.pk-page .pk-instr-row > span { flex: 0 0 auto; display: grid; place-items: center; width: 17px; height: 17px; border-radius: 50%; background: var(--ops-subtle); color: var(--ops-soft-text); font-family: var(--ops-mono); font-size: 12px; }
.pk-page .pk-instr-row p { margin: 0; color: var(--ops-soft-text); font-size: 12px; line-height: 1.55; }
.pk-page .pk-side-sum { padding: 12px 13px; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-surface); min-width: 0; }
.pk-page .pk-side-sum-head { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
.pk-page .pk-side-sum-title { margin-top: 8px; color: var(--ops-text); font-size: 12px; line-height: 1.45; font-weight: 700; overflow-wrap: anywhere; }
.pk-page .pk-side-sum-rows { display: grid; gap: 5px; margin-top: 10px; padding-top: 9px; border-top: 1px dashed var(--ops-border); }
.pk-page .pk-side-sum-rows div { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 12px; }
.pk-page .pk-side-sum-rows span { color: var(--ops-soft-text); }
.pk-page .pk-side-sum-rows b { min-width: 0; color: var(--ops-text); font-weight: 500; text-align: right; overflow-wrap: anywhere; }
.pk-page .pk-chip { display: inline-flex; align-items: center; min-height: 22px; padding: 0 7px; border: 1px solid var(--ops-border); border-radius: 6px; background: var(--ops-subtle); color: var(--ops-muted); font-size: 12px; }
.pk-page .pk-chip-blue { border-color: color-mix(in srgb, var(--ops-accent) 25%, var(--ops-border)); background: color-mix(in srgb, var(--ops-accent) 7%, var(--ops-surface)); color: var(--ops-accent); }
.pk-page .pk-chip-green { border-color: color-mix(in srgb, var(--ops-success) 28%, var(--ops-border)); background: color-mix(in srgb, var(--ops-success) 7%, var(--ops-surface)); color: var(--ops-success); }
.pk-page .pk-actions-card { padding: 10px 11px; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-surface); }
.pk-page .pk-actions-card > b { display: block; margin-bottom: 7px; color: var(--ops-text); font-size: 12px; }
.pk-page .pk-actions-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
.pk-page .pk-actions-card p { margin: 6px 0 0; color: var(--ops-soft-text); font-size: 12px; line-height: 1.5; }
.pk-page .pk-gate { padding: 9px 10px; border: 1px dashed color-mix(in srgb, var(--ops-warn) 45%, var(--ops-border)); border-radius: 8px; background: color-mix(in srgb, var(--ops-warn) 6%, var(--ops-surface)); color: var(--ops-warn-note); font-size: 12px; line-height: 1.55; }
.pk-page .pk-gate b { display: flex; align-items: center; gap: 5px; margin-bottom: 3px; font-size: 12px; }
.pk-page .pk-gate span { color: var(--ops-warn-muted); }
.pk-page .pk-backfill { padding: 10px 11px; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-surface); }
.pk-page .pk-backfill .pk-panel-head { display: flex; align-items: baseline; gap: 6px; }
.pk-page .pk-panel-head b { color: var(--ops-text); font-size: 12px; }
.pk-page .pk-panel-head span { margin-left: auto; color: var(--ops-soft-text); font-size: 12px; }
.pk-page .pk-backfill p { margin: 5px 0 6px; color: var(--ops-soft-text); font-size: 12px; line-height: 1.5; }
.pk-page .pk-side-foot { padding: 0 2px; color: var(--ops-soft-text); font-size: 12px; line-height: 1.55; }
.pk-page .pk-ready { max-width: 800px; margin: 0 auto; padding: 22px 26px; border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-surface); }
.pk-page .pk-ready-hero { text-align: center; }
.pk-page .pk-ready-icon { display: grid; place-items: center; width: 48px; height: 48px; margin: 0 auto 11px; border-radius: 50%; background: color-mix(in srgb, var(--ops-accent) 9%, var(--ops-surface)); color: var(--ops-accent); }
.pk-page .pk-ready-hero h2 { margin: 0 0 6px; color: var(--ops-text); font-size: 16px; line-height: 1.35; }
.pk-page .pk-ready-hero p { max-width: 600px; margin: 0 auto; color: var(--ops-muted); font-size: 12px; line-height: 1.7; }
.pk-page .pk-mode-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; max-width: 600px; margin: 18px auto 0; }
.pk-page .pk-mode { padding: 12px 13px; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-surface); text-align: left; }
.pk-page .pk-mode-active { border-color: color-mix(in srgb, var(--ops-accent) 60%, var(--ops-border)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ops-accent) 10%, transparent); }
.pk-page .pk-mode-kicker { display: block; color: var(--ops-accent); font-size: 12px; letter-spacing: 0; }
.pk-page .pk-mode b { display: block; margin-top: 4px; color: var(--ops-text); font-size: 13px; }
.pk-page .pk-mode span { display: block; margin-top: 3px; color: var(--ops-soft-text); font-size: 12px; }
.pk-page .pk-ready-tools { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 12px; padding: 9px 11px; border: 1px dashed var(--ops-border); border-radius: 8px; background: color-mix(in srgb, var(--ops-subtle) 55%, var(--ops-surface)); }
.pk-page .pk-ready-tools > div:first-child { flex: 1 1 250px; min-width: 0; }
.pk-page .pk-ready-tools b { display: block; color: var(--ops-text); font-size: 12px; }
.pk-page .pk-ready-tools span { display: block; margin-top: 2px; color: var(--ops-soft-text); font-size: 12px; }
.pk-page .pk-ready-tools-actions { display: flex; flex-wrap: wrap; gap: 6px; flex: 0 0 auto; }
.pk-page .pk-ready-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 16px; padding-top: 12px; border-top: 1px dashed var(--ops-border); }
.pk-page .pk-ready-foot > span { flex: 1 1 280px; min-width: 0; color: var(--ops-soft-text); font-size: 12px; line-height: 1.5; }
.pk-page .pk-ready-grid { display: grid; grid-template-columns: minmax(0, 1fr) 250px; gap: 18px; margin-top: 18px; padding: 13px 15px; border-radius: 8px; background: var(--ops-subtle); }
.pk-page .pk-check-list { display: grid; gap: 5px; }
.pk-page .pk-check { display: flex; align-items: center; gap: 7px; min-width: 0; }
.pk-page .pk-check-ico { display: grid; flex: 0 0 17px; place-items: center; width: 17px; height: 17px; border-radius: 50%; background: color-mix(in srgb, var(--ops-success) 12%, var(--ops-surface)); color: var(--ops-success); }
.pk-page .pk-check-ico-bad { background: color-mix(in srgb, var(--ops-danger) 12%, var(--ops-surface)); color: var(--ops-danger); }
.pk-page .pk-check > div { display: flex; flex: 1; align-items: baseline; gap: 8px; min-width: 0; }
.pk-page .pk-check b { flex: 0 0 auto; color: var(--ops-text); font-size: 12px; }
.pk-page .pk-check span { min-width: 0; color: var(--ops-soft-text); font-size: 12px; overflow-wrap: anywhere; }
.pk-page .pk-check-bad b { color: var(--ops-danger); }
.pk-page .pk-check .pk-fix-link { flex: 0 0 auto; border: 0; background: none; padding: 0; color: var(--ops-accent); font-size: 12px; cursor: pointer; }
.pk-page .pk-ready-note { padding-left: 14px; border-left: 1px solid var(--ops-border); color: var(--ops-muted); font-size: 12px; }
.pk-page .pk-ready-note > b { display: block; margin-bottom: 6px; color: var(--ops-text); font-size: 12px; }
.pk-page .pk-ready-note div { display: flex; align-items: center; gap: 5px; padding: 2px 0; color: var(--ops-soft-text); }
.pk-page .pk-ready-note p { margin: 7px 0 0; color: var(--ops-soft-text); font-size: 12px; line-height: 1.5; }
.pk-page .pk-stale { padding: 9px 10px; border: 1px solid color-mix(in srgb, var(--ops-danger) 35%, var(--ops-border)); border-radius: 8px; background: color-mix(in srgb, var(--ops-danger) 5%, var(--ops-surface)); }
.pk-page .pk-stale b { display: flex; align-items: center; gap: 5px; color: var(--ops-danger); font-size: 12px; }
.pk-page .pk-stale span { display: block; margin-top: 4px; color: var(--ops-muted); font-size: 12px; line-height: 1.6; }
.pk-page .pk-stale .btn { margin-top: 7px; width: 100%; }
.pk-page .pk-empty { display: grid; place-items: center; max-width: 600px; margin: 0 auto; padding: 56px 24px; border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-surface); text-align: center; }
.pk-page .pk-empty h2 { margin: 10px 0 5px; color: var(--ops-text); font-size: 16px; }
.pk-page .pk-empty p { max-width: 500px; margin: 0; color: var(--ops-muted); font-size: 12px; line-height: 1.7; }
@media (max-width: 1100px) {
  .pk-page .pk-grid { grid-template-columns: minmax(0, 1fr); }
  .pk-page .pk-side { width: 100%; }
}
@media (max-width: 760px) {
  .pk-page .pk-head-actions { padding-top: 0; }
  .pk-page .pk-ready-grid { grid-template-columns: 1fr; }
  .pk-page .pk-ready-note { padding: 10px 0 0; border-left: 0; border-top: 1px solid var(--ops-border); }
  .pk-page .pk-mode-cards { grid-template-columns: 1fr; }
  .pk-page .pk-map-row { flex-wrap: wrap; }
  .pk-page .pk-map-row > em { flex-basis: 100%; padding-left: 29px; }
}
`

interface ToutiaoPackUse {
  section_id: string
  ordinal: number
  alt: string
}

interface ToutiaoPackImage {
  asset_id: string
  file: string
  url: string
  position?: number
  mime?: string
  ai_generated?: boolean
  alt_text?: string
  uses?: ToutiaoPackUse[]
}

interface RenderPack {
  basis_revision: number
  publish_title: string | null
  internal_title: string
  body_text: string
  body_chars: number
  topics: string[]
  images: ToutiaoPackImage[]
  instructions: string
  warnings?: string[]
}

interface ShareLink {
  token: string
  expires_at: string
}

function CopyField({ label, value, multiline, chars, validate }: {
  label: string
  value: string
  multiline?: boolean
  chars?: string
  validate?: () => Promise<void>
}) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      if (validate) await validate()
    } catch (e) {
      toast.error(errorMessage(e))
      return
    }
    await copyText(value)
    setCopied(true)
    toast.success(`${label}已复制`)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="pk-block">
      <div className="pk-block-head">
        <span className="pk-label">{label}</span>
        <span className="pk-count">{chars || `${runeLen(value)} 字`}</span>
        <Button size="sm" variant={copied ? 'outline' : 'secondary'} className="pk-copy" onClick={() => void copy()} icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}>
          {copied ? '已复制' : '复制'}
        </Button>
      </div>
      <textarea aria-label={`${label}文本`} readOnly rows={multiline ? 6 : 2} value={value} className="pk-textarea" />
    </div>
  )
}

function TopicsBox({ topics }: { topics: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    await copyText(topics)
    setCopied(true)
    toast.success('话题已复制')
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="pk-block">
      <div className="pk-block-head">
        <span className="pk-label">头条话题</span>
        <span className="pk-count">每行一个，平台里逐个选择才会可点</span>
        <Button size="sm" variant={copied ? 'outline' : 'secondary'} className="pk-copy" onClick={() => void copy()} icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}>
          {copied ? '已复制' : '复制'}
        </Button>
      </div>
      <textarea aria-label="头条话题" readOnly rows={Math.max(2, topics.split('\n').length)} value={topics} className="pk-textarea" />
    </div>
  )
}


export function ToutiaoPack({ work, setWork, refresh }: { work: Work; setWork: (w: Work) => void; refresh: () => Promise<unknown> }) {
  const nav = useNavigate()
  const canWrite = useCanWrite()
  const [pack, setPack] = useState<RenderPack | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [bundleBusy, setBundleBusy] = useState(false)
  const [shareLink, setShareLink] = useState<ShareLink | null>(null)
  const [shareBusy, setShareBusy] = useState(false)
  const [shareError, setShareError] = useState<string | null>(null)
  const packed = work.status === 'packed' || work.status === 'published'
  const article = work.content_format === 'long_article'

  useEffect(() => {
    if (!packed) { setPack(null); return }
    setLoading(true)
    setLoadError(null)
    setShareError(null)
    setShareLink(null)
    void rawRequest('GET', `/works/${work.id}/toutiao/pack?basis_revision=${work.revision}`)
      .then(async (response) => setPack((await response.json()) as RenderPack))
      .catch((e) => setLoadError(errorMessage(e)))
      .finally(() => setLoading(false))
  }, [work.id, work.revision, packed])

  const create = async () => {
    setBundleBusy(true)
    try {
      const result = await post<RenderPack>(`/works/${work.id}/toutiao/pack`, { basis_revision: work.revision })
      setPack(result)
      await refresh()
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'version_conflict' || e.code === 'material_basis_stale')) {
        toast.error(errorMessage(e), {
          action: e.code === 'version_conflict' ? { label: '刷新', onClick: () => void refresh() } : undefined,
          cancel: e.code === 'material_basis_stale' ? { label: '去检查', onClick: () => nav(`/works/${work.id}/check`) } : undefined,
        })
      } else toast.error(errorMessage(e))
    } finally {
      setBundleBusy(false)
    }
  }

  const download = async () => {
    setBundleBusy(true)
    try {
      const query = new URLSearchParams({ basis_revision: String(work.revision) })
      const response = await rawRequest('GET', `/works/${work.id}/toutiao/pack.zip?${query}`)
      const responseBasis = response.headers.get('X-OPS-Basis-Revision')
      if (responseBasis !== String(work.revision)) {
        throw new ApiError(409, 'version_conflict', '作品已修改，请刷新后重新下载发布包')
      }
      const objectURL = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = objectURL
      link.download = `toutiao-${new Date().toISOString().slice(0, 10)}.zip`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(objectURL), 10_000)
    } catch (e) {
      const conflict = e instanceof ApiError && e.code === 'version_conflict'
      const materialStale = e instanceof ApiError && e.code === 'material_basis_stale'
      toast.error(errorMessage(e), {
        duration: Number.POSITIVE_INFINITY,
        action: conflict ? { label: '刷新作品', onClick: () => void refresh() } : undefined,
        cancel: materialStale ? { label: '去检查', onClick: () => nav(`/works/${work.id}/check`) } : undefined,
      })
    } finally {
      setBundleBusy(false)
    }
  }

  const validateCopy = async () => {
    if (!pack) return
    const query = new URLSearchParams({ basis_revision: String(pack.basis_revision) })
    const current = await get<RenderPack>(`/works/${work.id}/toutiao/pack?${query}`)
    if (current.basis_revision !== pack.basis_revision) {
      throw new ApiError(409, 'version_conflict', '作品已修改，请刷新后重新检查和打包')
    }
  }

  const topics = (pack?.topics ?? []).map((topic) => `#${topic.replace(/^#/, '')}`).join('\n')
  const combined = [pack?.body_text ?? '', (pack?.topics ?? [])
    .map((topic) => `#${topic.replace(/^#/, '')}`)
    .filter((topic) => !new RegExp(`${topic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u').test(pack?.body_text ?? ''))
    .join('\n')].filter(Boolean).join('\n\n')
  const imageLocation = (image: ToutiaoPackImage) => {
    if (!article) return `上传顺序 ${image.position ?? 0}`
    return (image.uses ?? []).map((use) => {
      const sectionIndex = work.sections.findIndex((section) => section.id === use.section_id)
      const heading = sectionIndex >= 0 ? work.sections[sectionIndex].heading.trim() : ''
      return `${heading || `正文段落 ${sectionIndex + 1}`} · 第 ${use.ordinal} 张`
    }).join('；')
  }

  const copyShare = async (url: string) => {
    try {
      await validateCopy()
      await copyText(url)
      toast.success('分享链接已复制')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const createShare = async () => {
    if (!canWrite) return
    if (!(await confirm({ title: '生成匿名分享预览？', desc: '持有链接的人无需登录即可查看当前发布内容和图片，链接 24 小时后失效。作品修改或检查依据失效后，旧链接立即失效。', confirmText: '生成分享链接' }))) return
    setShareBusy(true)
    setShareError(null)
    try {
      await validateCopy()
      const response = await post<ShareLink>(`/works/${work.id}/preview-link`, { basis_revision: pack!.basis_revision })
      setShareLink(response)
      toast.success('已生成匿名分享预览，24 小时内有效')
    } catch (e) {
      const conflict = e instanceof ApiError && e.code === 'version_conflict'
      if (conflict) setShareError('作品已修改，请刷新后重新确认分享内容。')
      else toast.error(errorMessage(e))
    } finally {
      setShareBusy(false)
    }
  }

  if (packed && loading) {
    return <><style>{TT_CSS}</style><div className="pk-page"><PageLoading /></div></>
  }

  if (packed && loadError) {
    return (
      <>
        <style>{TT_CSS}</style>
        <div className="pk-page">
          <div className="pk-empty">
            <AlertTriangle className="size-7 text-[var(--ops-danger)]" />
            <h2>发布包读取失败</h2>
            <p>{loadError}</p>
            <div className="mt-4 flex gap-2"><Button variant="secondary" onClick={() => void refresh()}>刷新作品</Button><Button variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button></div>
          </div>
        </div>
      </>
    )
  }

  if (!packed) {
    if (work.status !== 'ready') {
      return (
        <>
          <style>{TT_CSS}</style>
          <WorkHeaderAction><Button size="sm" variant="primary" onClick={() => nav(`/works/${work.id}/check`)}>去检查</Button></WorkHeaderAction>
          <div className="pk-page">
            <div className="pk-ready">
              <div className="pk-ready-hero">
                <div className="pk-ready-icon"><AlertTriangle className="size-5" /></div>
                <h2>头条发布包还不能生成</h2>
                <p>发布前检查未完成，系统不会生成可复制成品；H-04 检查闸门不会绕过。检查通过后再回到这里生成当前修订。</p>
              </div>
              <div className="pk-ready-grid">
                <div className="pk-check-list">
                  <div className="pk-check pk-check-bad"><span className="pk-check-ico pk-check-ico-bad"><AlertTriangle className="size-3" /></span><div><b>发布前检查</b><span>未完成 · 需要先处理 H-04</span></div><button className="pk-fix-link" onClick={() => nav(`/works/${work.id}/check`)}>去处理</button></div>
                  <div className="pk-check"><span className="pk-check-ico"><Check className="size-3" /></span><div><b>发布正文</b><span>{work.sections.length} 段 · 会随当前修订打包</span></div></div>
                  <div className="pk-check"><span className="pk-check-ico"><Check className="size-3" /></span><div><b>话题</b><span>{work.topics.length} 个 · 发布时逐个选择</span></div></div>
                  <div className="pk-check"><span className="pk-check-ico"><Check className="size-3" /></span><div><b>AI 声明</b><span>发布前本人核对</span></div></div>
                </div>
                <div className="pk-ready-note">
                  <b>不会生成的内容</b>
                  <div><Check className="size-3" /> 头条文章 / 微头条成品</div>
                  <div><Check className="size-3" /> 编号图片与 zip</div>
                  <div><Check className="size-3" /> 可复制文本与分享链</div>
                  <p>检查完成后再生成；系统不代发，也不保存未完成状态的发布包。</p>
                </div>
              </div>
              <div className="pk-ready-foot">
                <span>只有检查通过且作品为 ready 时才能生成当前修订发布包。</span>
                <Button size="sm" variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button>
                <Button size="sm" variant="primary" disabled icon={<Package className="size-4" />}>生成当前修订发布包</Button>
              </div>
            </div>
          </div>
        </>
      )
    }

    return (
      <>
        <style>{TT_CSS}</style>
        <WorkHeaderAction><Button size="sm" variant="primary" disabled={!canWrite} loading={bundleBusy} onClick={() => void create()} icon={<Package className="size-4" />}>生成发布包</Button></WorkHeaderAction>
        <div className="pk-page">
          <div className="pk-ready">
            <div className="pk-ready-hero">
              <div className="pk-ready-icon"><Package className="size-6" /></div>
              <h2>{article ? '把长文打成长文章发布包' : '把短稿打成微头条发布包'}</h2>
              <p>{article ? '标题、正文和话题会分别成块，图片按正文出现顺序编号。到头条号后台逐项粘贴即可。' : '微头条只需要正文与话题，标题保持系统内部名称，不会出现在正文里。到头条号后台粘贴即可。'}</p>
            </div>
            <div className="pk-mode-cards">
              <div className={cn('pk-mode', article && 'pk-mode-active')}>
                <span className="pk-mode-kicker">{article ? '当前作品' : '另一种形态'}</span>
                <b>头条文章</b>
                <span>标题单独复制</span>
                <em>{article ? '当前正在使用这个形态' : '切换形态请在作品设置里完成'}</em>
              </div>
              <div className={cn('pk-mode', !article && 'pk-mode-active')}>
                <span className="pk-mode-kicker">{!article ? '当前作品' : '另一种形态'}</span>
                <b>{(!article && work.title) || '微头条'}</b>
                <span>{(!article && work.title) ? `内部名称：${work.title}` : '内部标题不进入正文'}</span>
                <em>{!article ? '当前正在使用这个形态' : '切换形态请在作品设置里完成'}</em>
              </div>
            </div>
            <div className="pk-ready-tools">
              <div><b>生成当前修订发布包</b><span>成品绑定当前第 {work.revision} 版；改稿后需要重新生成，旧包会失效。</span></div>
              <div className="pk-ready-tools-actions">
                <Button size="sm" variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button>
                <Button size="sm" variant="primary" disabled={!canWrite} loading={bundleBusy} onClick={() => void create()} icon={<Package className="size-4" />}>生成当前修订发布包</Button>
              </div>
            </div>
            <div className="pk-ready-foot"><span>生成只代表可复制，不包含自动发布；发布由你完成。</span><Button size="sm" variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button></div>
          </div>
        </div>
      </>
    )
  }

  if (!pack) {
    return (
      <>
        <style>{TT_CSS}</style>
        <div className="pk-page"><div className="pk-empty"><Package className="size-7 text-[var(--ops-soft-text)]" /><h2>还没有发布包</h2><p>先生成当前修订发布包，再回来复制标题、正文和话题。</p></div></div>
      </>
    )
  }

  if (pack.basis_revision !== work.revision) {
    return (
      <>
        <style>{TT_CSS}</style>
        <div className="pk-page">
          <div className="pk-ready">
            <div className="pk-ready-hero">
              <div className="pk-ready-icon"><AlertTriangle className="size-6" /></div>
              <h2>这份头条发布包已过期</h2>
              <p>当前作品已经改到第 {work.revision} 版，但这份包来自第 {pack.basis_revision} 版。旧包里的标题、正文和图片不可用于发布。</p>
            </div>
            <div className="pk-stale">
              <b><AlertTriangle className="size-4" /> 发布包版本已失效</b>
              <span>刷新会读取最新作品与发布包；如果最新版本还没有打包，请回到「生成」页重新生成。</span>
              <Button size="sm" variant="secondary" onClick={() => void refresh()} icon={<RefreshIcon />}>刷新作品</Button>
            </div>
            <div className="pk-ready-foot"><span>旧包不会自动覆盖新稿。</span><Button size="sm" variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button></div>
          </div>
        </div>
      </>
    )
  }

  const imageMap = pack.images || []
  const body = pack.body_text
  const shareURL = shareLink ? publicPreviewUrl(shareLink.token) : ''
  const shareBlock = (
    <div className="pk-block">
      <div className="pk-block-head"><span className="pk-label">24 小时匿名分享预览</span><span className="pk-count">只读 · 无需登录 · 24 小时后失效</span></div>
      <p className="pk-empty-text mt-2">给同事或合作方确认排版，不暴露账号；正式发布仍由你完成。</p>
      <div className="pk-share">
        <div><b>生成只读快照</b><p>链接只包含当前发布包内容，不含登录态或后台权限。生成时需要确认。</p></div>
        <div className="pk-share-actions">
          <Button size="sm" variant="secondary" disabled={!canWrite} loading={shareBusy} onClick={() => void createShare()} icon={<Share2 className="size-3.5" />}>生成 24 小时分享预览</Button>
        </div>
      </div>
      {shareError && (
        <Notice tone="red" className="mt-2">
          <span className="flex flex-1 items-center justify-between gap-2"><span>{shareError}</span><Button size="sm" variant="ghost" onClick={() => { setShareError(null); void refresh() }}>刷新作品</Button></span>
        </Notice>
      )}
      {shareLink && (
        <>
          <div className="pk-share-link">
            <b>分享链接已生成</b>
            <span>{shareURL}</span>
            <Button size="sm" variant="ghost" className="pk-copy" onClick={() => void copyShare(shareURL)} icon={<Copy className="size-3.5" />}>复制分享链接</Button>
          </div>
          <div className="pk-qr">
            <QRCodeSVG value={shareURL} size={92} />
            <div className="pk-qr-meta"><b>手机扫码预览</b><span>有效期至 {fmtTime(shareLink.expires_at)}</span></div>
            <a href={shareURL} target="_blank" rel="noreferrer" className="pk-link">打开分享预览 <ExternalLink className="size-3.5" /></a>
          </div>
        </>
      )}
    </div>
  )

  return (
    <>
      <style>{TT_CSS}</style>
      <main className="pk-page">
        <div className="pk-head">
          <div>
            <p className="pk-kicker">今日头条 · {article ? '文章' : '微头条'}</p>
            <h1>发布包</h1>
            <p>{work.account_name} · 修订 {pack.basis_revision} · 手动发布后回填真实链接和时间</p>
          </div>
          <div className="pk-head-actions">
            <a href={article ? 'https://mp.toutiao.com/profile_v4/article' : 'https://mp.toutiao.com/profile_v4/micro' } target="_blank" rel="noreferrer"><Button variant="secondary" icon={<ExternalLink className="size-4" />}>打开头条号后台</Button></a>
            <Button variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button>
            <Button variant="primary" loading={bundleBusy} onClick={() => void download()} icon={<Download className="size-4" />}>下载完整发布包</Button>
          </div>
        </div>
        <div className="grid gap-5 pk-grid">
          <section className="pk-main">
            <div className="pk-doc">
              <div className="pk-doc-head"><span className="pk-kicker">今日头条 · 发布包</span><span className="pk-version">第 {pack.basis_revision} 版 · {fmtTime(work.updated_at)}</span></div>
              {article ? (
                <>
                  <CopyField label="发布标题" value={pack.publish_title ?? ''} validate={validateCopy} />
                  <CopyField label="发布正文" value={body} multiline chars={`${pack.body_chars} 字`} validate={validateCopy} />
                  <TopicsBox topics={topics} />
                  <div className="pk-block">
                    <div className="pk-block-head"><span className="pk-label">图片位置清单</span><span className="pk-count">{imageMap.length} 张素材 · 只在正文出现位置显示</span></div>
                    <div className="pk-image-map">
                      {imageMap.map((m, i) => {
                        return <div key={m.asset_id} className="pk-map-row"><span>{String(i + 1).padStart(2, '0')}</span><img className="pk-map-thumb" src={assetUrl(m.url)} alt={m.alt_text || ''} loading="lazy" /><b>{imageLocation(m) || '位置由正文决定'}</b><em>{m.uses?.length ? '已用于正文' : '未使用，仅备选'}</em></div>
                      })}
                    </div>
                  </div>
                  <div className="pk-internal"><ShieldCheck className="size-3.5" /><b>{pack.internal_title}</b><span>仅为系统内部名称，不会写入头条标题</span></div>
                  <div className="pk-block"><div className="pk-block-head"><span className="pk-label">手动发布清单</span><span className="pk-count">正文 + 图片 + 声明</span></div>
                    <div className="pk-instructions"><b>发布步骤</b><div className="pk-instr-list">{pack.instructions.split('\n').filter(Boolean).map((line, i) => <div key={line} className="pk-instr-row"><span>{String(i + 1).padStart(2, '0')}</span><p>{line}</p></div>)}</div></div>
                  </div>
                </>
              ) : (
                <>
                  <div className="pk-micro">
                    <CopyField label="发布正文" value={body} multiline chars={`${pack.body_chars} 字`} validate={validateCopy} />
                  </div>
                  <TopicsBox topics={topics} />
                  <div className="pk-combined-copy"><div><b>复制正文与话题</b><span>正文未包含话题时补齐；平台里仍要逐个选择话题。</span></div><Button size="sm" variant="secondary" onClick={async () => { await validateCopy(); await copyText(combined); toast.success('正文与话题已复制') }} icon={<ClipboardCopy className="size-3.5" />}>复制正文与话题</Button></div>
                  <div className="pk-block">
                    <div className="pk-block-head"><span className="pk-label">图片位置清单</span><span className="pk-count">{imageMap.length} 张素材 · 只在正文出现位置显示</span></div>
                    <div className="pk-image-map">
                      {imageMap.map((m, i) => {
                        return <div key={m.asset_id} className="pk-map-row"><span>{String(i + 1).padStart(2, '0')}</span><img className="pk-map-thumb" src={assetUrl(m.url)} alt={m.alt_text || ''} loading="lazy" /><b>{imageLocation(m)}</b><em>{m.uses?.length ? '已用于正文' : '未使用，仅备选'}</em></div>
                      })}
                    </div>
                  </div>
                  <div className="pk-internal"><ShieldCheck className="size-3.5" /><b>{pack.internal_title}</b><span>“{pack.internal_title}”仅为系统内部名称，不会写入微头条发布正文。</span></div>
                  <div className="pk-block"><div className="pk-block-head"><span className="pk-label">手动发布清单</span><span className="pk-count">正文 + 话题 + 声明</span></div>
                    <div className="pk-instructions"><b>发布步骤</b><div className="pk-instr-list">{pack.instructions.split('\n').filter(Boolean).map((line, i) => <div key={line} className="pk-instr-row"><span>{String(i + 1).padStart(2, '0')}</span><p>{line}</p></div>)}</div></div>
                  </div>
                </>
              )}
              <div className="pk-ai"><b>AI 声明</b><span>发布前本人核对；头条 AI 声明与平台实际选项为准，发布包不会代替你勾选。</span></div>
              {(pack.warnings ?? []).map((warning) => <Notice key={warning} tone="gamboge" className="mt-3">{warning}</Notice>)}
              {shareBlock}
              {work.status === 'published' && work.published_url && (
                <div className="pk-block"><div className="pk-block-head"><span className="pk-label">已发布链接</span><span className="pk-count">已完成回填</span></div><p className="pk-title"><a href={work.published_url} target="_blank" rel="noreferrer" className="text-[var(--ops-accent)] underline">{work.published_url}</a></p></div>
              )}
            </div>
          </section>
          <aside className="pk-side">
            <div className="pk-side-sum">
              <div className="pk-side-sum-head"><span className="pk-chip pk-chip-blue">今日头条</span><span className="pk-chip">{article ? '文章' : '微头条'}</span></div>
              <div className="pk-side-sum-title">{work.title || '（未命名作品）'}</div>
              <div className="pk-side-sum-rows">
                <div><span>账号</span><b>{work.account_name}</b></div>
                <div><span>包版本</span><b>第 {pack.basis_revision} 版</b></div>
                <div><span>正文</span><b>{pack.body_chars} 字</b></div>
                <div><span>图片</span><b>{imageMap.length} 张</b></div>
                <div><span>话题</span><b>{work.topics.length} 个</b></div>
              </div>
            </div>
            <div className="pk-actions-card">
              <b>整包操作</b>
              <div className="pk-actions-grid">
                <Button size="sm" variant="secondary" loading={bundleBusy} onClick={() => void download()} icon={<Download className="size-3.5" />}>下载完整发布包</Button>
              </div>
              <p>zip 文件名固定为 toutiao-YYYY-MM-DD.zip；不改命名与内容。</p>
            </div>
            <div className="pk-gate"><b><ShieldCheck className="size-3.5" /> H-06 · 发布由你完成</b><span>发布包只含可复制内容与图片；系统不登录头条号，也不代发。</span></div>
            {work.post_push_todos?.length ? <div className="pk-actions-card"><PostPushTodos work={work} setWork={setWork} /></div> : null}
            <div id="backfill" className="scroll-mt-20 space-y-4 pk-backfill">
              <BackfillForm work={work} setWork={setWork} />
              {packed && <PublishStatePanel work={work} canManage={canWrite} />}
            </div>
            {packed && <PlatformBinding work={work} setWork={setWork} canManage={canWrite} />}
            <div className="pk-actions-card"><b>发布清单</b><div className="pk-instructions"><div className="pk-instr-list">{['复制正文与话题', '按位置清单上传图片', '按平台要求勾选 AI 声明', '发布后回填真实链接'].map((line, i) => <div key={line} className="pk-instr-row"><span>{String(i + 1).padStart(2, '0')}</span><p>{line}</p></div>)}</div></div></div>
            <Notice tone="gamboge">发布包用于手动发布；不会自动写平台，也不会保存未完成状态。</Notice>
            <div className="pk-side-foot">发布后回到这里回填，未回填的日期不会被算进复盘看板。</div>
          </aside>
        </div>
      </main>
    </>
  )
}

function RefreshIcon() {
  return <ArrowLeft className="size-3.5 rotate-180" />
}
