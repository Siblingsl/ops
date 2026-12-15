import { AlertTriangle, Check, CheckCircle2, Copy, Download, LayoutTemplate, Package, ShieldCheck, Smartphone, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { BackfillForm, PlatformBinding, PostPushTodos } from '@/components/backfill'
import { PublishStatePanel } from '@/components/publish-state'
import { XhsCardMaker } from '@/components/xhs-cards'
import { Button, cn, Notice } from '@/components/ui'
import { ConversionLinkCard } from '@/components/conversion-link-card'
import { aiError } from '@/lib/ai-error'
import { ApiError, errorMessage, post, rawRequest } from '@/lib/api'
import { assetUrl } from '@/lib/api-base'
import { copyText, fmtTime, runeLen } from '@/lib/format'
import type { Work } from '@/lib/types'
import { useMe } from '@/lib/session'
import { useWork, WorkHeaderAction } from './WorkLayout'
import { ToutiaoPack } from './ToutiaoPack'
import { formatDef } from '../../../shared/platform-registry'

const PK_CSS = `
.pk-page { max-width: 1240px; margin: 0 auto; padding: 2px 0 30px; color: var(--ops-text); }
.pk-page .pk-head { display: flex; align-items: flex-start; gap: 16px; margin-bottom: 14px; flex-wrap: wrap; }
.pk-page .pk-head > div:first-child { flex: 1; min-width: 0; }
.pk-page .pk-kicker { margin: 0; color: var(--ops-soft-text); font-size: 10px; letter-spacing: .09em; text-transform: uppercase; }
.pk-page .pk-head h1 { margin: 4px 0 3px; font-size: 22px; line-height: 1.25; letter-spacing: -.4px; font-weight: 700; }
.pk-page .pk-head p { margin: 0; color: var(--ops-muted); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.pk-page .pk-head-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding-top: 18px; }
.pk-page .pk-grid { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 16px; align-items: start; }
.pk-page .pk-main { min-width: 0; }
.pk-page .pk-side { display: grid; gap: 10px; min-width: 0; }
.pk-page .pk-doc { padding: 16px 20px 17px; border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-surface); }
.pk-page .pk-doc-head { display: flex; align-items: center; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid var(--ops-border); flex-wrap: wrap; }
.pk-page .pk-version { margin-left: auto; color: var(--ops-soft-text); font-family: var(--ops-mono); font-size: 10px; }
.pk-page .pk-block { padding: 12px 0 11px; border-bottom: 1px dashed var(--ops-border); min-width: 0; }
.pk-page .pk-block:last-of-type { border-bottom: 0; }
.pk-page .pk-block-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; min-width: 0; }
.pk-page .pk-label { color: var(--ops-text); font-size: 11px; font-weight: 700; }
.pk-page .pk-count { color: var(--ops-soft-text); font-size: 10px; }
.pk-page .pk-count-bad { color: var(--ops-danger); }
.pk-page .pk-copy { margin-left: auto; }
.pk-page .pk-title { margin: 6px 0 0; font-size: 18px; line-height: 1.4; font-weight: 700; letter-spacing: -.2px; overflow-wrap: anywhere; }
.pk-page .pk-title-bad { color: var(--ops-danger); }
.pk-page .pk-body { max-height: 360px; overflow: auto; margin-top: 7px; padding-right: 4px; color: var(--ops-muted); font-size: 13px; line-height: 1.85; white-space: pre-wrap; overflow-wrap: anywhere; }
.pk-page .pk-empty-text { color: var(--ops-soft-text); font-size: 12px; }
.pk-page .pk-topics { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
.pk-page .pk-topic { display: inline-flex; align-items: center; min-height: 22px; padding: 0 7px; border: 1px solid color-mix(in srgb, var(--ops-accent) 22%, var(--ops-border)); border-radius: 5px; background: color-mix(in srgb, var(--ops-accent) 6%, var(--ops-surface)); color: var(--ops-accent); font-size: 11px; }
.pk-page .pk-images { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
.pk-page .pk-image { position: relative; min-width: 0; padding: 5px; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-subtle); }
.pk-page .pk-img-no { position: absolute; top: 8px; left: 8px; z-index: 1; display: grid; place-items: center; min-width: 22px; height: 18px; padding: 0 4px; border-radius: 4px; background: rgba(18,30,50,.74); color: var(--ops-on-strong); font-family: var(--ops-mono); font-size: 9px; }
.pk-page .pk-image img { display: block; width: 100%; height: 112px; object-fit: cover; border-radius: 5px; background: var(--ops-subtle); }
.pk-page .pk-image b { display: block; margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ops-text); font-size: 10px; font-weight: 600; }
.pk-page .pk-image small { display: block; margin-top: 2px; color: var(--ops-soft-text); font-size: 9px; }
.pk-page .pk-map-row { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 6px 0; border-bottom: 1px solid var(--ops-border); font-size: 11px; }
.pk-page .pk-map-row:last-child { border-bottom: 0; }
.pk-page .pk-map-row > span { flex: 0 0 22px; color: var(--ops-soft-text); font-family: var(--ops-mono); font-size: 10px; }
.pk-page .pk-map-row > b { flex: 1 1 150px; min-width: 0; color: var(--ops-text); font-size: 11px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pk-page .pk-map-row > em { flex: 2 1 220px; min-width: 0; color: var(--ops-soft-text); font-style: normal; font-size: 10px; line-height: 1.5; overflow-wrap: anywhere; }
.pk-page .pk-share { display: flex; align-items: flex-start; gap: 10px; flex-wrap: wrap; margin-top: 10px; padding: 10px; border-radius: 8px; background: var(--ops-subtle); }
.pk-page .pk-share > div:first-child { flex: 1 1 260px; min-width: 0; }
.pk-page .pk-share b { display: block; color: var(--ops-text); font-size: 11px; }
.pk-page .pk-share p { margin: 3px 0 0; color: var(--ops-soft-text); font-size: 10px; line-height: 1.55; }
.pk-page .pk-share-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; align-items: center; }
.pk-page .pk-ai { display: flex; align-items: flex-start; gap: 7px; flex-wrap: wrap; margin-top: 10px; padding: 9px 10px; border-radius: 8px; background: color-mix(in srgb, var(--ops-warn) 9%, var(--ops-surface)); color: var(--ops-muted); font-size: 10px; line-height: 1.55; }
.pk-page .pk-ai b { flex: 0 0 auto; color: var(--ops-warn-strong); font-size: 10px; }
.pk-page .pk-instructions { margin-top: 10px; padding-top: 9px; border-top: 1px dashed var(--ops-border); }
.pk-page .pk-instructions > b { display: block; margin-bottom: 6px; color: var(--ops-muted); font-size: 10px; }
.pk-page .pk-instr-list { display: grid; gap: 4px; }
.pk-page .pk-instr-row { display: flex; align-items: flex-start; gap: 7px; }
.pk-page .pk-instr-row > span { flex: 0 0 auto; display: grid; place-items: center; width: 17px; height: 17px; border-radius: 50%; background: var(--ops-subtle); color: var(--ops-soft-text); font-family: var(--ops-mono); font-size: 8px; }
.pk-page .pk-instr-row p { margin: 0; color: var(--ops-soft-text); font-size: 10px; line-height: 1.55; }
.pk-page .pk-published { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-top: 10px; padding: 7px 9px; border-radius: 8px; background: color-mix(in srgb, var(--ops-success) 8%, var(--ops-surface)); color: var(--ops-success); font-size: 10px; }
.pk-page .pk-published b { flex: 1 1 220px; min-width: 0; color: var(--ops-success); font-size: 10px; font-weight: 500; overflow-wrap: anywhere; }
.pk-page .pk-side-sum { padding: 12px 13px; border: 1px solid var(--ops-border); border-radius: 10px; background: var(--ops-surface); min-width: 0; }
.pk-page .pk-side-sum-head { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
.pk-page .pk-side-sum-title { margin-top: 8px; color: var(--ops-text); font-size: 12px; line-height: 1.45; font-weight: 700; overflow-wrap: anywhere; }
.pk-page .pk-side-sum-rows { display: grid; gap: 5px; margin-top: 10px; padding-top: 9px; border-top: 1px dashed var(--ops-border); }
.pk-page .pk-side-sum-rows div { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 10px; }
.pk-page .pk-side-sum-rows span { color: var(--ops-soft-text); }
.pk-page .pk-side-sum-rows b { min-width: 0; color: var(--ops-text); font-weight: 500; text-align: right; overflow-wrap: anywhere; }
.pk-page .pk-chip { display: inline-flex; align-items: center; min-height: 22px; padding: 0 7px; border: 1px solid var(--ops-border); border-radius: 5px; background: var(--ops-subtle); color: var(--ops-muted); font-size: 10px; }
.pk-page .pk-chip-red { border-color: color-mix(in srgb, var(--ops-danger) 28%, var(--ops-border)); background: color-mix(in srgb, var(--ops-danger) 7%, var(--ops-surface)); color: var(--ops-danger); }
.pk-page .pk-chip-blue { border-color: color-mix(in srgb, var(--ops-accent) 25%, var(--ops-border)); background: color-mix(in srgb, var(--ops-accent) 7%, var(--ops-surface)); color: var(--ops-accent); }
.pk-page .pk-chip-green { border-color: color-mix(in srgb, var(--ops-success) 28%, var(--ops-border)); background: color-mix(in srgb, var(--ops-success) 7%, var(--ops-surface)); color: var(--ops-success); }
.pk-page .pk-actions-card { padding: 10px 11px; border: 1px solid var(--ops-border); border-radius: 9px; background: var(--ops-surface); }
.pk-page .pk-actions-card > b { display: block; margin-bottom: 7px; color: var(--ops-text); font-size: 10px; }
.pk-page .pk-actions-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
.pk-page .pk-actions-card p { margin: 6px 0 0; color: var(--ops-soft-text); font-size: 9px; line-height: 1.5; }
.pk-page .pk-gate { padding: 9px 10px; border: 1px dashed color-mix(in srgb, var(--ops-warn) 45%, var(--ops-border)); border-radius: 8px; background: color-mix(in srgb, var(--ops-warn) 6%, var(--ops-surface)); color: var(--ops-warn-note); font-size: 9px; line-height: 1.55; }
.pk-page .pk-gate b { display: flex; align-items: center; gap: 5px; margin-bottom: 3px; font-size: 10px; }
.pk-page .pk-gate span { color: var(--ops-warn-muted); }
.pk-page .pk-backfill { padding: 10px 11px; border: 1px solid var(--ops-border); border-radius: 9px; background: var(--ops-surface); }
.pk-page .pk-backfill .pk-panel-head { display: flex; align-items: baseline; gap: 6px; }
.pk-page .pk-panel-head b { color: var(--ops-text); font-size: 10px; }
.pk-page .pk-panel-head span { margin-left: auto; color: var(--ops-soft-text); font-size: 9px; }
.pk-page .pk-backfill p { margin: 5px 0 6px; color: var(--ops-soft-text); font-size: 9px; line-height: 1.5; }
.pk-page .pk-side-foot { padding: 0 2px; color: var(--ops-soft-text); font-size: 9px; line-height: 1.55; }
.pk-page .pk-ready { max-width: 800px; margin: 0 auto; padding: 22px 26px; border: 1px solid var(--ops-border); border-radius: 13px; background: var(--ops-surface); }
.pk-page .pk-ready-hero { text-align: center; }
.pk-page .pk-ready-icon { display: grid; place-items: center; width: 48px; height: 48px; margin: 0 auto 11px; border-radius: 50%; background: color-mix(in srgb, var(--ops-accent) 9%, var(--ops-surface)); color: var(--ops-accent); }
.pk-page .pk-ready-hero h2 { margin: 0 0 6px; color: var(--ops-text); font-size: 19px; line-height: 1.35; }
.pk-page .pk-ready-hero p { max-width: 600px; margin: 0 auto; color: var(--ops-muted); font-size: 11px; line-height: 1.7; }
.pk-page .pk-ready-grid { display: grid; grid-template-columns: minmax(0, 1fr) 250px; gap: 18px; margin-top: 18px; padding: 13px 15px; border-radius: 9px; background: var(--ops-subtle); }
.pk-page .pk-check-list { display: grid; gap: 5px; }
.pk-page .pk-check { display: flex; align-items: center; gap: 7px; min-width: 0; }
.pk-page .pk-check-ico { display: grid; flex: 0 0 17px; place-items: center; width: 17px; height: 17px; border-radius: 50%; background: color-mix(in srgb, var(--ops-success) 12%, var(--ops-surface)); color: var(--ops-success); }
.pk-page .pk-check-ico-bad { background: color-mix(in srgb, var(--ops-danger) 12%, var(--ops-surface)); color: var(--ops-danger); }
.pk-page .pk-check > div { display: flex; flex: 1; align-items: baseline; gap: 8px; min-width: 0; }
.pk-page .pk-check b { flex: 0 0 auto; color: var(--ops-text); font-size: 10px; }
.pk-page .pk-check span { min-width: 0; color: var(--ops-soft-text); font-size: 9px; overflow-wrap: anywhere; }
.pk-page .pk-check-bad b { color: var(--ops-danger); }
.pk-page .pk-check .pk-fix-link { flex: 0 0 auto; border: 0; background: none; padding: 0; color: var(--ops-accent); font-size: 9px; cursor: pointer; }
.pk-page .pk-ready-note { padding-left: 14px; border-left: 1px solid var(--ops-border); color: var(--ops-muted); font-size: 9px; }
.pk-page .pk-ready-note > b { display: block; margin-bottom: 6px; color: var(--ops-text); font-size: 10px; }
.pk-page .pk-ready-note div { display: flex; align-items: center; gap: 5px; padding: 2px 0; color: var(--ops-soft-text); }
.pk-page .pk-ready-note p { margin: 7px 0 0; color: var(--ops-soft-text); font-size: 9px; line-height: 1.5; }
.pk-page .pk-ready-tools { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 12px; padding: 9px 11px; border: 1px dashed var(--ops-border); border-radius: 8px; background: color-mix(in srgb, var(--ops-subtle) 55%, var(--ops-surface)); }
.pk-page .pk-ready-tools > div:first-child { flex: 1 1 250px; min-width: 0; }
.pk-page .pk-ready-tools b { display: block; color: var(--ops-text); font-size: 10px; }
.pk-page .pk-ready-tools span { display: block; margin-top: 2px; color: var(--ops-soft-text); font-size: 9px; }
.pk-page .pk-ready-tools-actions { display: flex; flex-wrap: wrap; gap: 6px; flex: 0 0 auto; }
.pk-page .pk-ready-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 16px; padding-top: 12px; border-top: 1px dashed var(--ops-border); }
.pk-page .pk-ready-foot > span { flex: 1 1 280px; min-width: 0; color: var(--ops-soft-text); font-size: 9px; line-height: 1.5; }
.pk-page .pk-pages-list { display: grid; gap: 6px; margin-top: 10px; }
.pk-page .pk-page-row { display: flex; align-items: flex-start; gap: 8px; padding: 8px 9px; border: 1px solid var(--ops-border); border-radius: 7px; background: var(--ops-subtle); min-width: 0; }
.pk-page .pk-page-no { flex: 0 0 20px; padding-top: 2px; color: var(--ops-soft-text); font-family: var(--ops-mono); font-size: 9px; }
.pk-page .pk-page-row > div { flex: 1; min-width: 0; }
.pk-page .pk-page-row b { display: block; color: var(--ops-text); font-size: 10px; }
.pk-page .pk-page-row p { margin: 2px 0 0; color: var(--ops-muted); font-size: 9px; line-height: 1.55; overflow-wrap: anywhere; }
.pk-page .pk-page-row .pk-copy { flex: 0 0 auto; margin-left: 0; }
.pk-page .pk-mode-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; max-width: 600px; margin: 18px auto 0; }
.pk-page .pk-mode { padding: 12px 13px; border: 1px solid var(--ops-border); border-radius: 9px; background: var(--ops-surface); text-align: left; }
.pk-page .pk-mode-active { border-color: color-mix(in srgb, var(--ops-accent) 60%, var(--ops-border)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ops-accent) 10%, transparent); }
.pk-page .pk-mode-kicker { display: block; color: var(--ops-accent); font-size: 9px; letter-spacing: .08em; }
.pk-page .pk-mode b { display: block; margin-top: 4px; color: var(--ops-text); font-size: 13px; }
.pk-page .pk-mode span { display: block; margin-top: 3px; color: var(--ops-soft-text); font-size: 9px; }
.pk-page .pk-mode em { display: block; margin-top: 7px; color: var(--ops-soft-text); font-size: 9px; font-style: normal; }
.pk-page .pk-stale { padding: 9px 10px; border: 1px solid color-mix(in srgb, var(--ops-danger) 35%, var(--ops-border)); border-radius: 8px; background: color-mix(in srgb, var(--ops-danger) 5%, var(--ops-surface)); }
.pk-page .pk-stale b { display: flex; align-items: center; gap: 5px; color: var(--ops-danger); font-size: 10px; }
.pk-page .pk-stale span { display: block; margin-top: 4px; color: var(--ops-muted); font-size: 9px; line-height: 1.6; }
.pk-page .pk-stale .btn { margin-top: 7px; width: 100%; }
.pk-page .pk-empty { display: grid; place-items: center; max-width: 600px; margin: 0 auto; padding: 56px 24px; border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-surface); text-align: center; }
.pk-page .pk-empty h2 { margin: 10px 0 5px; color: var(--ops-text); font-size: 18px; }
.pk-page .pk-empty p { max-width: 500px; margin: 0; color: var(--ops-muted); font-size: 11px; line-height: 1.7; }
.pk-page .pk-share-link { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; padding: 8px 9px; border-radius: 7px; background: color-mix(in srgb, var(--ops-success) 7%, var(--ops-surface)); color: var(--ops-success); font-size: 10px; }
.pk-page .pk-share-link b { display: block; width: 100%; font-size: 10px; }
.pk-page .pk-share-link span { min-width: 0; overflow-wrap: anywhere; }
.pk-page .pk-qr { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; margin-top: 8px; padding: 9px; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-surface); }
.pk-page .pk-qr-meta b { display: block; color: var(--ops-text); font-size: 10px; }
.pk-page .pk-qr-meta span { display: block; color: var(--ops-soft-text); font-size: 9px; }
.pk-page .pk-micro { padding: 10px 11px; border: 1px solid color-mix(in srgb, var(--ops-warn) 25%, var(--ops-border)); border-radius: 9px; background: color-mix(in srgb, var(--ops-warn) 4%, var(--ops-surface)); }
.pk-page .pk-micro-body { margin-top: 7px; color: var(--ops-muted); font-size: 12px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
.pk-page .pk-internal { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 10px; padding: 7px 9px; border-radius: 7px; background: var(--ops-subtle); color: var(--ops-soft-text); font-size: 9px; }
.pk-page .pk-internal b { max-width: 44%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ops-muted); font-weight: 500; }
.pk-page .pk-internal span:last-child { margin-left: auto; }
.pk-page .pk-combined-copy { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; margin-top: 9px; padding: 8px 9px; border: 1px dashed color-mix(in srgb, var(--ops-warn) 42%, var(--ops-border)); border-radius: 7px; background: color-mix(in srgb, var(--ops-warn) 5%, var(--ops-surface)); }
.pk-page .pk-combined-copy > div { flex: 1 1 240px; min-width: 0; }
.pk-page .pk-combined-copy b { display: block; color: var(--ops-warn-body); font-size: 10px; line-height: 1.4; }
.pk-page .pk-combined-copy span { display: block; margin-top: 2px; color: var(--ops-soft-text); font-size: 9px; line-height: 1.5; }
.pk-page .pk-mobile-copy { display: none; }
@media (max-width: 639px) { .pk-page .pk-mobile-copy { display: flex; } }
@media (max-width: 1100px) {
  .pk-page .pk-grid { grid-template-columns: minmax(0, 1fr); }
  .pk-page .pk-side { width: 100%; }
}
@media (max-width: 760px) {
  .pk-page .pk-head-actions { padding-top: 0; }
  .pk-page .pk-ready-grid { grid-template-columns: 1fr; }
  .pk-page .pk-ready-note { padding: 10px 0 0; border-left: 0; border-top: 1px solid var(--ops-border); }
  .pk-page .pk-mode-cards { grid-template-columns: 1fr; }
  .pk-page .pk-images { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pk-page .pk-image img { height: 96px; }
  .pk-page .pk-map-row { flex-wrap: wrap; }
  .pk-page .pk-map-row > em { flex-basis: 100%; padding-left: 29px; }
}
`

function CopyBlock({ label, meta, text, multiline, bad }: { label: string; meta?: string; text: string; multiline?: boolean; bad?: boolean }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    await copyText(text)
    setCopied(true)
    toast.success(`${label}已复制`)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="pk-block">
      <div className="pk-block-head">
        <span className="pk-label">{label}</span>
        {meta && <span className={cn('pk-count', bad && 'pk-count-bad')}>{meta}</span>}
        <Button size="sm" variant={copied ? 'outline' : 'secondary'} className="pk-copy" onClick={() => void copy()} icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}>
          {copied ? '已复制' : '复制'}
        </Button>
      </div>
      {multiline
        ? <div className="pk-body">{text || <span className="pk-empty-text">（空）</span>}</div>
        : <p className={cn('pk-title', bad && 'pk-title-bad')}>{text || <span className="pk-empty-text">（空）</span>}</p>}
      <button onClick={() => void copy()} disabled={!text} className="pk-mobile-copy mt-3 h-11 w-full items-center justify-center gap-2 rounded-xl bg-ink-600 text-[14px] font-semibold text-white">
        {copied ? '已复制 ✓' : `复制${label}`}
      </button>
    </div>
  )
}

function TopicsBlock({ topics }: { topics: string[] }) {
  const [copied, setCopied] = useState(false)
  const text = topics.map((t) => '#' + t).join(' ')
  const copy = async () => {
    await copyText(text)
    setCopied(true)
    toast.success('话题已复制')
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="pk-block">
      <div className="pk-block-head">
        <span className="pk-label">话题</span>
        <span className="pk-count">{topics.length} 个 · 平台里逐个选择才会可点</span>
        <Button size="sm" variant={copied ? 'outline' : 'secondary'} className="pk-copy" disabled={!topics.length} onClick={() => void copy()} icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}>
          {copied ? '已复制' : '复制'}
        </Button>
      </div>
      <div className="pk-topics">
        {topics.length ? topics.map((t) => <span key={t} className="pk-topic">#{t}</span>) : <span className="pk-empty-text">还没有话题</span>}
      </div>
    </div>
  )
}

/** saveImages hands images to the system share sheet (save to album on phones), else downloads them one by one. */
async function saveImages(urls: string[], downloadZip: () => Promise<void>) {
  try {
    const files = await Promise.all(urls.map(async (u, i) => {
      const b = await (await fetch(assetUrl(u), { credentials: 'include' })).blob()
      return new File([b], `${String(i + 1).padStart(2, '0')}.${b.type.split('/')[1] || 'jpg'}`, { type: b.type })
    }))
    if (navigator.canShare?.({ files })) {
      await navigator.share({ files })
      return
    }
    for (const [i, f] of files.entries()) {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(f)
      a.download = f.name
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 4000)
      if (i < files.length - 1) await new Promise((r) => setTimeout(r, 400))
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    toast.info('浏览器不允许逐张保存，已改为下载 zip')
    await downloadZip()
  }
}

export default function Pack() {
  const nav = useNavigate()
  const { work, setWork, refresh } = useWork()
  const { data: me } = useMe()
  const canManage = me?.role === 'owner' || me?.role === 'editor'
  const [busy, setBusy] = useState(false)
  const [zipBusy, setZipBusy] = useState(false)
  const [pages, setPages] = useState<{ title: string; body: string }[] | null>(null)
  const [pageBusy, setPageBusy] = useState(false)
  const [cards, setCards] = useState(false)
  const maker = (
    <XhsCardMaker workId={work.id} pages={pages} open={cards} onClose={() => setCards(false)} onAdded={() => void refresh()}
      warn={work.status === 'packed' ? '加入新图片会修改作品内容，需要重新检查后再生成发布包。' : undefined} />
  )
  const def = formatDef(work.platform, work.content_format)
  if (def?.publish_channel === 'toutiao_pack') return <ToutiaoPack work={work} setWork={setWork} refresh={refresh} />
  const packed = work.status === 'packed' || work.status === 'published'
  const ready = work.status === 'ready'
  const comic = def?.editor === 'comic'
  const body = comic
    ? work.panels.map((p) => [p.narration, p.dialogue].filter(Boolean).join('\n')).filter(Boolean).join('\n\n')
    : work.sections.map((s) => s.content_md.trim()).filter(Boolean).join('\n\n')
  const topics = work.topics.map((t) => '#' + t).join(' ')
  const images = comic
    ? work.panels.map((p) => work.assets.find((a) => a.id === p.asset_id))
    : work.assets
  const titleLen = runeLen(work.title)
  const suggestPages = async () => {
    setPageBusy(true)
    try {
      const r = await post<{ pages: { title: string; body: string }[] }>(`/works/${work.id}/xhs/pages`)
      setPages(r.pages)
    } catch (e) {
      aiError(e, '分页文案建议', suggestPages)
    } finally {
      setPageBusy(false)
    }
  }
  const create = async () => {
    setBusy(true)
    try {
      setWork(await post<Work>(`/works/${work.id}/xhs/pack`, { basis_revision: work.revision }))
      // PB-02：发布包生成只是"去 App 发布"，发布后要能一键回到回填。
      toast.success('发布包已生成，去小红书 App 发布', {
        description: '发布完成后回来回填链接，这篇才会进入复盘。',
        action: { label: '去回填', onClick: () => nav(`/a/${work.account_id}/review?work=${work.id}`) },
      })
    } catch (e) {
      const conflict = e instanceof ApiError && e.code === 'version_conflict'
      const materialBasisStale = e instanceof ApiError && e.code === 'material_basis_stale'
      const needsCheck = materialBasisStale || (e instanceof ApiError && e.code === 'human_step_required')
      toast.error(errorMessage(e), {
        duration: Number.POSITIVE_INFINITY,
        action: conflict
          ? { label: '刷新', onClick: () => void refresh() }
          : needsCheck ? undefined : { label: '重试', onClick: () => void create() },
        cancel: needsCheck ? { label: '去检查', onClick: () => nav(`/works/${work.id}/check`) } : undefined,
      })
    } finally {
      setBusy(false)
    }
  }
  const downloadZip = async () => {
    setZipBusy(true)
    try {
      const query = new URLSearchParams({ basis_revision: String(work.revision) })
      const response = await rawRequest('GET', `/works/${work.id}/xhs/pack.zip?${query}`)
      const responseBasis = response.headers.get('X-OPS-Basis-Revision')
      if (responseBasis && responseBasis !== String(work.revision)) {
        throw new ApiError(409, 'version_conflict', '作品已修改，请刷新后重新下载发布包')
      }
      const objectURL = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = objectURL
      link.download = `xhs-${new Date().toISOString().slice(0, 10)}.zip`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(objectURL), 10_000)
    } catch (e) {
      const conflict = e instanceof ApiError && e.code === 'version_conflict'
      const materialBasisStale = e instanceof ApiError && e.code === 'material_basis_stale'
      toast.error(conflict ? '作品内容已变化，请刷新后重新下载发布包。' : errorMessage(e), {
        duration: Number.POSITIVE_INFINITY,
        action: conflict ? { label: '刷新', onClick: () => void refresh() } : undefined,
        cancel: materialBasisStale ? { label: '去检查', onClick: () => nav(`/works/${work.id}/check`) } : undefined,
      })
    } finally {
      setZipBusy(false)
    }
  }

  const checks = [
    { key: 'check', label: '发布前检查', value: ready ? '已通过 · H-04' : '未完成', ok: ready },
    { key: 'title', label: '标题', value: `${titleLen} / 20`, ok: titleLen > 0 && titleLen <= 20 },
    { key: 'body', label: '正文', value: `${runeLen(body)} 字 · ${work.sections.length} 段`, ok: !!body.trim() },
    { key: 'topics', label: '话题', value: `${work.topics.length} 个已选择`, ok: work.topics.length > 0 },
    { key: 'images', label: '图片', value: `${images.length} 张 · 已排序`, ok: images.length > 0 },
    { key: 'ai', label: 'AI 声明', value: '发布前本人核对', ok: true },
  ]

  if (!packed && !ready) {
    const blocked = checks.filter((c) => !c.ok)
    return (
      <>
        <style>{PK_CSS}</style>
        <WorkHeaderAction><Button size="sm" variant="primary" onClick={() => nav(`/works/${work.id}/check`)}>去检查</Button></WorkHeaderAction>
        <div className="pk-page">
          <div className="pk-ready">
            <div className="pk-ready-hero">
              <div className="pk-ready-icon"><AlertTriangle className="size-5" /></div>
              <h2>小红书发布包还不能生成</h2>
              <p>发布包要把标题、正文、话题和图片一次性打包。下面这些前置条件完成前，不会生成可复制的成品；H-04 检查闸门不会绕过。</p>
            </div>
            <div className="pk-ready-grid">
              <div className="pk-check-list">
                {blocked.map((c) => (
                  <div key={c.key} className="pk-check pk-check-bad">
                    <span className="pk-check-ico pk-check-ico-bad"><AlertTriangle className="size-3" /></span>
                    <div><b>{c.label}</b><span>{c.value} · 需要先处理</span></div>
                    <button className="pk-fix-link" onClick={() => nav(`/works/${work.id}/check`)}>去处理</button>
                  </div>
                ))}
              </div>
              <div className="pk-ready-note">
                <b>不会生成的内容</b>
                <div><Check className="size-3" /> 标题、正文与话题</div>
                <div><Check className="size-3" /> 编号图片与 zip</div>
                <div><Check className="size-3" /> 可复制成品与分享链</div>
                <p>检查完成后再回到这里；系统不代发，也不保存未完成状态的发布包。</p>
              </div>
            </div>
            <div className="pk-ready-foot">
              <span>检查未完成时不会生成发布包；生成后也只复制，不自动发布。</span>
              <Button size="sm" variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button>
              <Button size="sm" variant="primary" disabled icon={<Package className="size-4" />}>生成发布包</Button>
            </div>
          </div>
        </div>
      </>
    )
  }

  if (!packed) {
    return (
      <>
        <style>{PK_CSS}</style>
        <WorkHeaderAction>
          <Button size="sm" variant="primary" disabled={!canManage} loading={busy} onClick={() => void create()} icon={<Package className="size-4" />}>生成发布包</Button>
        </WorkHeaderAction>
        <div className="pk-page">
          <div className="pk-ready">
            <div className="pk-ready-hero">
              <div className="pk-ready-icon"><Package className="size-6" /></div>
              <h2>把这篇作品打成可复制的发布包</h2>
              <p>生成后得到标题、正文、话题和编号图片；你可以逐块复制，也可以下载完整 zip。小红书没有开放发布接口，发布由你在 App 内完成。</p>
            </div>
            <div className="pk-ready-grid">
              <div className="pk-check-list">
                {checks.map((c) => (
                  <div key={c.key} className={cn('pk-check', !c.ok && 'pk-check-bad')}>
                    <span className={cn('pk-check-ico', !c.ok && 'pk-check-ico-bad')}>
                      {c.ok ? <Check className="size-3" /> : <AlertTriangle className="size-3" />}
                    </span>
                    <div><b>{c.label}</b><span>{c.value}</span></div>
                    {!c.ok && <button className="pk-fix-link" onClick={() => nav(`/works/${work.id}`)}>去处理</button>}
                  </div>
                ))}
              </div>
              <div className="pk-ready-note">
                <b>生成后会得到</b>
                <div><Package className="size-3" /> 标题 + 正文 + 话题</div>
                <div><Sparkles className="size-3" /> 编号图片与完整 zip</div>
                <div><Smartphone className="size-3" /> 系统分享与伴侣深链</div>
                <div><CheckCircle2 className="size-3" /> 可回填的静态快照</div>
                <p>发布包绑定当前第 {work.revision} 版；之后改稿需重新生成，旧包会失效。</p>
              </div>
            </div>
            <div className="pk-ready-tools">
              <div>
                <b>做图辅助</b>
                <span>把长文拆成分页文案，或转成可保存的文字卡片。</span>
              </div>
              <div className="pk-ready-tools-actions">
                <Button size="sm" variant="secondary" loading={pageBusy} onClick={() => void suggestPages()} icon={<Sparkles className="size-3.5" />}>分页文案建议</Button>
                <Button size="sm" variant="ghost" onClick={() => setCards(true)} icon={<LayoutTemplate className="size-3.5" />}>生成文字卡片</Button>
              </div>
            </div>
            {pages && (
              <div className="pk-pages-list">
                {pages.map((p, i) => (
                  <div key={i} className="pk-page-row">
                    <span className="pk-page-no">{String(i + 1).padStart(2, '0')}</span>
                    <div><b>{p.title}</b><p>{p.body}</p></div>
                    <Button size="sm" variant="ghost" className="pk-copy" onClick={() => void copyText(`${p.title}\n${p.body}`).then(() => toast.success('已复制'))}>复制</Button>
                  </div>
                ))}
              </div>
            )}
            {maker}
            <div className="pk-ready-foot">
              <span>生成不等于发布：仍需你到小红书 App 逐项粘贴。</span>
              <Button size="sm" variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button>
            </div>
          </div>
        </div>
      </>
    )
  }

  const xhsWarnings = [
    ...(titleLen > 20 ? ['标题超过 20 字，超出会在平台侧截断；建议回到作品里精简。'] : []),
    ...(images.length === 0 ? ['作品没有图片；发布前请在作品里补图并重新检查。'] : []),
    '小红书不生成外链，转化链接请放进公众号「阅读原文」或自有站点，避免平台规则风险。',
  ]

  return (
    <>
      <style>{PK_CSS}</style>
      <WorkHeaderAction>
        <Button size="sm" variant="primary" loading={zipBusy} onClick={() => void downloadZip()} icon={<Download className="size-4" />}>下载图片 zip</Button>
      </WorkHeaderAction>
      <div className="pk-page">
        <div className="pk-head">
          <div>
            <p className="pk-kicker">发布包 · PACK</p>
            <h1>小红书发布包</h1>
            <p>{work.account_name} · 内容修订 {work.revision} · 在手机上打开本页也可以逐块复制</p>
          </div>
          <div className="pk-head-actions">
            {work.status === 'packed' && (
              <Button variant="secondary" icon={<CheckCircle2 className="size-4" />}
                onClick={() => document.getElementById('backfill')?.scrollIntoView({ behavior: 'smooth' })}>
                我已发布，去回填
              </Button>
            )}
            <Button variant="ghost" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button>
          </div>
        </div>
        <div className="grid gap-5 pk-grid">
          <div className="pk-main">
            <div className="pk-doc">
              <div className="pk-doc-head">
                <span className="pk-kicker">小红书 · 发布包</span>
                <span className="pk-version">第 {work.revision} 版 · {fmtTime(work.updated_at)}</span>
              </div>
              <CopyBlock label="标题" meta={`${titleLen} / 20`} bad={titleLen > 20} text={work.title} />
              <CopyBlock label="正文" meta={`${runeLen(body)} 字`} text={body} multiline />
              <TopicsBlock topics={work.topics} />
              <div className="pk-block">
                <div className="pk-block-head">
                  <span className="pk-label">分页文案建议</span>
                  <span className="pk-count">封面页 + 要点页</span>
                  <div className="pk-share-actions">
                    <Button size="sm" variant="secondary" loading={pageBusy} onClick={() => void suggestPages()} icon={<Sparkles className="size-3.5" />}>生成</Button>
                    {work.status !== 'published' && <Button size="sm" variant="ghost" onClick={() => setCards(true)} icon={<LayoutTemplate className="size-3.5" />}>做成文字卡片</Button>}
                  </div>
                </div>
                {pages ? (
                  <div className="pk-pages-list">
                    {pages.map((p, i) => (
                      <div key={i} className="pk-page-row">
                        <span className="pk-page-no">{String(i + 1).padStart(2, '0')}</span>
                        <div><b>{p.title}</b><p>{p.body}</p></div>
                        <Button size="sm" variant="ghost" className="pk-copy" onClick={() => void copyText(`${p.title}\n${p.body}`).then(() => toast.success('已复制'))}>复制</Button>
                      </div>
                    ))}
                  </div>
                ) : <p className="pk-empty-text mt-2">把笔记拆成若干图片页文案，方便在外部做图。</p>}
              </div>
              {maker}
              <div className="pk-block">
                <div className="pk-block-head">
                  <span className="pk-label">图片 · 按顺序上传</span>
                  <span className="pk-count">{images.length} 张，01 为封面</span>
                  {images.length > 0 && (
                    <Button size="sm" variant="secondary" className="pk-copy" icon={<Download className="size-3.5" />}
                      onClick={() => void saveImages(images.filter((a): a is Work['assets'][number] => !!a).map((a) => a.url), downloadZip)}>逐张保存到相册</Button>
                  )}
                </div>
                <div className="pk-images">
                  {images.map((a, i) => a && (
                    <a key={a.id} href={assetUrl(a.url)} target="_blank" rel="noreferrer" className="pk-image">
                      <span className="pk-img-no">{String(i + 1).padStart(2, '0')}</span>
                      <img src={assetUrl(a.url)} alt={a.alt_text || ''} loading="lazy" />
                      <b>{a.alt_text || `图片 ${String(i + 1).padStart(2, '0')}`}</b>
                      <small>{a.width} × {a.height}</small>
                    </a>
                  ))}
                </div>
                {images.length === 0 && <p className="pk-empty-text mt-2">当前作品没有图片；发布前请补图并重新检查。</p>}
                <p className="pk-empty-text mt-2">图片按文件名自然排序；第 01 张是封面。zip 内已按顺序命名。</p>
              </div>
              <ConversionLinkCard work={work} canManage={canManage} />
              <div className="pk-ai">
                <b>AI 声明</b>
                <span>内容使用了 AI 辅助时，按平台规则必须声明；发布前请本人核对，声明不会因复制或打包丢失。</span>
              </div>
              <div className="pk-share">
                <div>
                  <b>系统分享 / 伴侣深链</b>
                  <p>系统分享只整理文案，不代发；复制 `ops-xhs://` 后在已安装 OPS 分享伴侣的手机上打开。</p>
                </div>
                <div className="pk-share-actions">
                  <Button size="sm" variant="secondary" icon={<Smartphone className="size-3.5" />}
                    onClick={async () => {
                      const text = [work.title, body, topics].filter(Boolean).join('\n\n')
                      try {
                        if (navigator.share) {
                          await navigator.share({ title: work.title, text })
                          toast.success('已唤起系统分享；请选择小红书或保存到备忘录')
                        } else {
                          await copyText(text)
                          toast.success('已复制全文，可粘贴到小红书 App（浏览器不支持系统分享）')
                        }
                      } catch (e) {
                        if ((e as Error).name !== 'AbortError') toast.error(errorMessage(e))
                      }
                    }}>系统分享 / 复制</Button>
                  <Button size="sm" variant="ghost" icon={<Smartphone className="size-3.5" />}
                    onClick={async () => {
                      const q = new URLSearchParams()
                      if (work.title) q.set('title', work.title)
                      if (body) q.set('body', body)
                      if (topics) q.set('topics', topics)
                      await copyText(`ops-xhs://import?${q.toString()}`)
                      toast.success('已复制伴侣深链；在已安装 OPS 分享伴侣的手机上打开')
                    }}>复制伴侣深链</Button>
                </div>
              </div>
              {work.status === 'published' && work.published_url && (
                <div className="pk-published">
                  <CheckCircle2 className="size-4" />
                  <span>已发布回填</span>
                  <b>{work.published_url}</b>
                  <Button size="sm" variant="ghost" className="pk-copy" onClick={() => void copyText(work.published_url!).then(() => toast.success('链接已复制'))}>复制链接</Button>
                </div>
              )}
              {xhsWarnings.map((warning) => <Notice key={warning} tone="gamboge" className="mt-3">{warning}</Notice>)}
              <div className="pk-instructions">
                <b>发布步骤</b>
                <div className="pk-instr-list">
                  {[
                    '下载图片 zip 并保存到手机相册（或在本页长按保存）',
                    '打开小红书，按编号顺序选择图片',
                    '依次复制粘贴标题和正文',
                    '用话题选择器添加话题',
                    '在「笔记内容声明」中勾选「笔记含 AI 合成内容」',
                    '发布后回到这里回填链接',
                  ].map((step, i) => <div key={step} className="pk-instr-row"><span>{String(i + 1).padStart(2, '0')}</span><p>{step}</p></div>)}
                </div>
              </div>
            </div>
          </div>
          <aside className="pk-side">
            <div className="pk-side-sum">
              <div className="pk-side-sum-head">
                <span className="pk-chip pk-chip-red">小红书</span>
                <span className="pk-chip">{work.status === 'published' ? '已发布' : '发布包'}</span>
              </div>
              <div className="pk-side-sum-title">{work.title || '（未命名作品）'}</div>
              <div className="pk-side-sum-rows">
                <div><span>账号</span><b>{work.account_name}</b></div>
                <div><span>内容版本</span><b>第 {work.revision} 版</b></div>
                <div><span>生成时间</span><b>{fmtTime(work.updated_at)}</b></div>
                <div><span>图片</span><b>{images.length} 张</b></div>
                <div><span>话题</span><b>{work.topics.length} 个</b></div>
              </div>
            </div>
            <div className="pk-actions-card">
              <b>整包操作</b>
              <div className="pk-actions-grid">
                <Button size="sm" variant="secondary" loading={zipBusy} onClick={() => void downloadZip()} icon={<Download className="size-3.5" />}>下载 zip</Button>
                <Button size="sm" variant="ghost" onClick={() => document.getElementById('backfill')?.scrollIntoView({ behavior: 'smooth' })}>去回填</Button>
              </div>
              <p>只交付可复制内容与图片，不包含平台发布动作。</p>
            </div>
            <div className="pk-gate">
              <b><ShieldCheck className="size-3.5" /> 发布由你完成</b>
              <span>发布由你在小红书里亲自完成。系统不登录小红书，也不代发；生成只代表可复制。</span>
            </div>
            {work.post_push_todos?.length ? <div className="pk-actions-card"><PostPushTodos work={work} setWork={setWork} /></div> : null}
            <div id="backfill" className="scroll-mt-20 space-y-4 pk-backfill">
              <BackfillForm work={work} setWork={setWork} />
              {packed && <PublishStatePanel work={work} canManage={canManage} />}
            </div>
            {(work.status === 'published' || work.status === 'packed') && (
              <PlatformBinding work={work} setWork={setWork} canManage={canManage} />
            )}
            {work.status !== 'published' && (
              <Notice tone={work.status === 'packed' ? 'gamboge' : 'gray'}>
                先在平台发布并回填发布记录，再进复盘录入数据；没有回填的日期不会被算进复盘看板。
              </Notice>
            )}
            <div className="pk-side-foot">发布包不会因作品自动保存而静默更新；修改后请重新生成，旧包会失效。</div>
          </aside>
        </div>
        {work.status === 'packed' && (
          <div className="sticky bottom-16 z-20 mt-6 sm:hidden">
            <Button variant="primary" size="lg" className="w-full shadow-pop" onClick={() => document.getElementById('backfill')?.scrollIntoView({ behavior: 'smooth' })}>
              我已在小红书发布，去回填
            </Button>
          </div>
        )}
      </div>
    </>
  )
}
