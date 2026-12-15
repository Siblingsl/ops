import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Circle, Copy, ExternalLink, Loader2, RefreshCw, Send, ShieldCheck, XCircle } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { BackfillForm, PlatformBinding, PostPushTodos } from '@/components/backfill'
import { PublishStatePanel } from '@/components/publish-state'
import { useCanWrite, useMe } from '@/lib/session'
import { CropPreview } from '@/components/cover-crop'
import { confirm, Dialog } from '@/components/dialog'
import { Button, cn, Field, Input, Switch } from '@/components/ui'
import { ConversionLinkCard } from '@/components/conversion-link-card'
import { ApiError, errorMessage, get, post, stream } from '@/lib/api'
import { assetHtml, assetUrl } from '@/lib/api-base'
import { fmtTime, runeLen } from '@/lib/format'
import { HTML_BYTE_LIMIT, HTML_CHAR_LIMIT } from '@/lib/render'
import type { CredState, CropBox, WechatDefaults, Work } from '@/lib/types'
import { useWechatHtml } from '@/lib/wechat-html'
import { useWork, WorkHeaderAction } from './WorkLayout'
import { formatDef } from '../../../shared/platform-registry'

/*
 * W05 · 公众号发布
 * 本页只改发布表单、平台卡、步骤时间线和结果态的信息层级；检查规则、逐次人工写入、
 * 草稿创建、覆盖确认和失败重试仍沿用原有逻辑，不在这里新增批量或自动发布入口。
 */
const PUSH_CSS = `
html[data-presentation='ops-creative-desktop'] body:has(.push5-page) .w00-publish { display: none !important; }
html[data-presentation='ops-creative-desktop'] body:has(.push5-page) .w00-outlet { flex: 1 1 auto; height: auto; min-height: 0; }

.push5-page {
  width: 100%; color: var(--ops-text);
  /* 页面私有状态软色（W05）：色值与既有视觉一一对应，仅本页使用。 */
  --push-danger-border: #eab9c1;
  --push-danger-wash: #fff7f8;
  --push-danger-faint: #fffafa;
  --push-danger-muted: #a98387;
  --push-danger-body: #7a5b60;
  --push-danger-chip-bg: #f3dfe2;
  --push-danger-chip-fg: #9e4d5b;
  --push-danger-link: #a34f5d;
  --push-danger-strong: #8d3947;
  --push-danger-sub: #896a70;
  --push-danger-line: #efbdc4;
  --push-success-line: #bfe3ce;
  --push-info-border: #a9c6f0;
  --push-info-soft: #eaf1ff;
  --push-info: #2f5fd0;
  --push-info-ink: #214b83;
  --push-info-muted: #2e568b;
  --push-info-wash: #f2f7ff;
  --push-warn-border: #d8c8a2;
  --push-warn-wash: #fffaf0;
  --push-warn-note: #926a27;
  --push-warn-muted: #a48755;
  --push-note-border: #e6d4b1;
  --push-note-wash: #fffaf2;
}
.push5-wrap { max-width: 1240px; margin: 0 auto; padding: 2px 0 8px; }
.push5-head { display: flex; align-items: flex-start; gap: 14px; flex-wrap: wrap; margin: 0 0 14px; }
.push5-head > div:first-child { flex: 1 1 520px; min-width: 0; }
.push5-kicker { color: var(--color-mist-500); font-size: 10px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
.push5-head h1 { margin: 4px 0 3px; font-size: 22px; line-height: 1.15; letter-spacing: -.4px; }
.push5-head p { max-width: 720px; margin: 0; color: var(--ops-muted); font-size: 11px; line-height: 1.65; }
.push5-head-side { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 5px; }
.push5-header-actions { display: flex; align-items: center; gap: 6px; }
.push5-chip { display: inline-flex; min-height: 20px; align-items: center; gap: 4px; border-radius: 999px; padding: 2px 7px; background: var(--ops-subtle); color: var(--ops-muted); font-size: 10px; font-weight: 600; white-space: nowrap; }
.push5-chip.ok { background: var(--ops-success-soft); color: var(--ops-success); }
.push5-chip.warn { background: var(--color-gamboge-50); color: var(--color-gamboge-700); }
.push5-chip.bad { background: var(--ops-danger-soft); color: var(--ops-danger-ink); }
.push5-link-button { display: inline-flex; height: 31px; align-items: center; justify-content: center; border: 1px solid var(--ops-border); border-radius: 8px; padding: 0 10px; background: var(--ops-surface); color: var(--ops-muted); font-size: 11.5px; font-weight: 600; text-decoration: none; }
.push5-link-button:hover { background: var(--ops-subtle); color: var(--ops-text); }
.push5-card { border: 1px solid var(--ops-border); border-radius: 11px; background: var(--ops-surface); padding: 14px 16px; box-shadow: var(--shadow-card); }
.push5-card-head { display: flex; align-items: center; gap: 7px; margin-bottom: 10px; }
.push5-card-head h2 { margin: 0; color: var(--ops-text); font-size: 13px; line-height: 1.3; }
.push5-card-head .push5-meta { margin-left: auto; }
.push5-meta { color: var(--color-mist-500); font-size: 10px; line-height: 1.5; }
.push5-grid { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 13px; align-items: start; }
.push5-main { display: grid; gap: 10px; min-width: 0; }
.push5-side { display: grid; gap: 10px; min-width: 0; }
.push5-check-row { display: flex; align-items: center; gap: 7px; min-height: 27px; border-bottom: 1px solid var(--ops-border); color: var(--ops-muted); font-size: 11px; }
.push5-check-row:last-child { border-bottom: 0; }
.push5-check-icon { display: grid; width: 16px; height: 16px; flex: 0 0 16px; place-items: center; border-radius: 50%; }
.push5-check-icon.ok { background: var(--ops-success-soft); color: var(--ops-success); }
.push5-check-icon.bad { background: var(--ops-danger-soft); color: var(--ops-danger-ink); }
.push5-check-label { width: 62px; flex: 0 0 62px; color: var(--color-mist-500); }
.push5-check-value { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ops-text); font-size: 10.5px; }
.push5-check-value.bad { color: var(--ops-danger-ink); }
.push5-check-link { margin-left: auto; color: var(--ops-accent-ink); font-size: 10px; text-decoration: none; white-space: nowrap; }
.push5-check-link:hover { text-decoration: underline; }
.push5-check-foot { display: flex; align-items: center; gap: 5px; margin-top: 8px; padding-top: 7px; border-top: 1px dashed var(--ops-border); color: var(--color-mist-500); font-size: 9.5px; line-height: 1.5; }
.push5-blockers { margin-bottom: 12px; border: 1px solid var(--push-danger-border); border-radius: 10px; background: var(--push-danger-wash); padding: 10px 12px; }
.push5-blockers-head { display: flex; align-items: center; gap: 5px; margin-bottom: 6px; color: var(--ops-danger-ink); font-size: 10.5px; }
.push5-blockers-head span { margin-left: auto; color: var(--push-danger-muted); font-size: 9px; font-weight: 400; }
.push5-block-row { display: flex; align-items: center; gap: 7px; padding: 3px 0; color: var(--push-danger-body); font-size: 9.5px; line-height: 1.5; }
.push5-block-code { display: inline-block; min-width: 38px; flex: 0 0 auto; border-radius: 3px; padding: 1px 4px; background: var(--push-danger-chip-bg); color: var(--push-danger-chip-fg); font-size: 8px; text-align: center; }
.push5-block-text { min-width: 0; flex: 1; }
.push5-block-fix { margin-left: auto; color: var(--push-danger-link); font-size: 9px; text-decoration: none; white-space: nowrap; }
.push5-block-fix:hover { text-decoration: underline; }
.push5-content { display: flex; align-items: flex-start; gap: 16px; }
.push5-cover { width: 224px; flex: 0 0 auto; }
.push5-cover-frame { overflow: hidden; border: 1px solid var(--ops-border); border-radius: 9px; background: var(--ops-subtle); }
.push5-cover-title { padding: 6px 8px; color: var(--ops-text); font-size: 10.5px; font-weight: 700; line-height: 1.35; }
.push5-cover-mini { display: flex; align-items: center; gap: 8px; margin-top: 6px; padding: 6px; border: 1px solid var(--ops-border); border-radius: 8px; }
.push5-cover-mini .push5-thumb { width: 36px; height: 36px; flex: 0 0 auto; border-radius: 6px; }
.push5-cover-mini .push5-thumb-title { flex: 1; min-width: 0; color: var(--ops-muted); font-size: 10px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.push5-cover-empty { border: 1px solid var(--push-danger-border); border-radius: 8px; padding: 10px; background: var(--push-danger-wash); color: var(--ops-danger-ink); font-size: 10.5px; line-height: 1.6; }
.push5-panel-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; overflow: hidden; border: 1px solid var(--ops-border); border-radius: 8px; padding: 6px; }
.push5-panel-grid img, .push5-panel-grid > div { aspect-ratio: 1; border-radius: 4px; object-fit: cover; background: var(--ops-subtle); }
.push5-meta-list { display: grid; min-width: 0; flex: 1; gap: 8px; }
.push5-meta-row { display: grid; grid-template-columns: 66px minmax(0, 1fr); gap: 10px; align-items: start; font-size: 11px; line-height: 1.6; }
.push5-meta-row .push5-meta-label { color: var(--color-mist-500); }
.push5-meta-row .push5-meta-value { min-width: 0; color: var(--ops-text); overflow-wrap: anywhere; }
.push5-meta-value small { color: var(--color-mist-500); font-size: 10px; }
.push5-meta-value .push5-danger { color: var(--ops-danger-ink); }
.push5-inline-warn { margin-top: 10px; border: 1px solid var(--push-danger-border); border-radius: 7px; padding: 7px 9px; background: var(--push-danger-wash); color: var(--ops-danger-ink); font-size: 10px; line-height: 1.55; }
.push5-settings { padding-bottom: 12px; }
.push5-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: 10px; }
.push5-field { min-width: 0; }
.push5-page .push5-field > div:first-child > span { color: var(--color-mist-500); font-size: 10px; font-weight: 500; }
.push5-page .push5-field input { height: 32px; font-size: 11.5px; }
.push5-toggles { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; margin-top: 11px; padding-top: 9px; border-top: 1px dashed var(--ops-border); color: var(--ops-muted); font-size: 11px; }
.push5-toggle { display: inline-flex; align-items: center; gap: 6px; }
.push5-save-note { margin-top: 10px; color: var(--color-mist-500); font-size: 9.5px; line-height: 1.5; }
.push5-notice { margin-top: 10px; border: 1px solid var(--ops-border); border-radius: 8px; padding: 8px 10px; background: var(--ops-subtle); color: var(--ops-muted); font-size: 10px; line-height: 1.6; }
.push5-daily { padding: 12px 16px; }
.push5-daily-count { display: flex; align-items: baseline; gap: 3px; }
.push5-daily-count b { color: var(--ops-text); font-size: 21px; line-height: 1; }
.push5-daily-count span { color: var(--color-mist-500); font-size: 10px; }
.push5-daily-bars { display: flex; gap: 4px; margin-left: 10px; }
.push5-daily-bars i { display: block; width: 22px; height: 4px; border-radius: 2px; background: var(--ops-border); }
.push5-daily-bars i.on { background: var(--ops-accent); }
.push5-daily p { margin: 6px 0 0; color: var(--color-mist-500); font-size: 9.5px; line-height: 1.6; }
.push5-human { display: flex; align-items: flex-start; gap: 8px; border: 1px dashed var(--push-warn-border); border-radius: 9px; padding: 9px 11px; background: var(--push-warn-wash); color: var(--push-warn-note); }
.push5-human .push5-human-icon { flex: 0 0 auto; margin-top: 1px; }
.push5-human b { display: block; font-size: 10px; }
.push5-human span { display: block; margin-top: 2px; color: var(--push-warn-muted); font-size: 9px; line-height: 1.55; }
.push5-account { display: flex; align-items: center; gap: 8px; border: 1px solid var(--ops-border); border-radius: 10px; padding: 9px 10px; background: var(--ops-surface); }
.push5-account-avatar { display: grid; width: 30px; height: 30px; flex: 0 0 30px; place-items: center; border-radius: 50%; background: var(--ops-accent-soft); color: var(--ops-accent-ink); font-size: 12px; font-weight: 700; }
.push5-account-copy { min-width: 0; flex: 1; }
.push5-account-copy b { display: block; color: var(--ops-text); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.push5-account-copy span { display: block; margin-top: 2px; color: var(--color-mist-500); font-size: 9px; }
.push5-side-card { border: 1px solid var(--ops-border); border-radius: 10px; background: var(--ops-surface); padding: 11px 12px; }
.push5-side-card h3 { margin: 0 0 7px; color: var(--ops-text); font-size: 11.5px; }
.push5-steps { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
.push5-step { position: relative; display: flex; align-items: flex-start; gap: 7px; padding-bottom: 13px; }
.push5-step:last-child { padding-bottom: 0; }
.push5-step:not(:last-child)::before { content: ""; position: absolute; left: 8px; top: 18px; bottom: 1px; width: 1px; background: var(--ops-border); }
.push5-step-mark { z-index: 1; display: grid; width: 17px; height: 17px; flex: 0 0 17px; place-items: center; border: 1px solid var(--ops-border); border-radius: 50%; background: var(--ops-surface); color: var(--color-mist-500); font-size: 8px; }
.push5-step.done .push5-step-mark { border-color: var(--push-success-line); background: var(--ops-success-soft); color: var(--ops-success); }
.push5-step.running .push5-step-mark { border-color: var(--push-info-border); background: var(--push-info-soft); color: var(--push-info); }
.push5-step.failed .push5-step-mark { border-color: var(--push-danger-line); background: var(--ops-danger-soft); color: var(--ops-danger-ink); }
.push5-step-copy { min-width: 0; flex: 1; }
.push5-step-copy b { display: block; color: var(--ops-text); font-size: 9.5px; }
.push5-step-copy span { display: block; color: var(--color-mist-500); font-size: 8.5px; line-height: 1.5; }
.push5-step-sub { color: var(--push-info) !important; font-variant-numeric: tabular-nums; margin-top: 1px; }
.push5-existing { border: 1px solid var(--push-note-border); border-radius: 9px; background: var(--push-note-wash); padding: 9px 10px; }
.push5-existing p { margin: 4px 0 3px; color: var(--ops-text); font-size: 9.5px; }
.push5-existing .push5-meta { font-size: 8.5px; }
.push5-existing .push5-link { display: inline-flex; margin-top: 5px; color: var(--ops-accent-ink); font-size: 9px; text-decoration: none; }
.push5-existing .push5-link:hover { text-decoration: underline; }
.push5-side-note { border-radius: 9px; background: var(--ops-subtle); padding: 9px 10px; color: var(--color-mist-500); font-size: 9px; line-height: 1.6; }
.push5-side-note b { color: var(--ops-muted); }
.push5-side-note p { margin: 3px 0 0; }
.push5-page [data-testid='i7-conversion-card'] { padding: 12px 14px; border: 1px solid var(--ops-border); border-radius: 10px; box-shadow: none; }
.push5-page [data-testid='i7-conversion-card'] > div:first-child { font-size: 11.5px; }
.push5-result { max-width: 900px; margin: 0 auto; }
.push5-result-head { margin: 0 0 12px; }
.push5-result-head h1 { margin: 4px 0 3px; font-size: 23px; line-height: 1.2; }
.push5-result-head p { margin: 0; color: var(--ops-muted); font-size: 11px; line-height: 1.6; }
.push5-success { border: 1px solid var(--ops-border); border-radius: 14px; background: var(--ops-surface); padding: 26px 30px; text-align: center; }
.push5-success-icon { display: grid; width: 52px; height: 52px; margin: 0 auto 11px; place-items: center; border-radius: 50%; background: var(--ops-success-soft); color: var(--ops-success); }
.push5-success h2 { margin: 0 0 5px; color: var(--ops-text); font-size: 18px; }
.push5-success > p { max-width: 560px; margin: 0 auto; color: var(--ops-muted); font-size: 10.5px; line-height: 1.7; }
.push5-success-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 20px; max-width: 590px; margin: 18px auto 0; border-radius: 9px; padding: 12px 15px; background: var(--ops-subtle); text-align: left; }
.push5-success-meta span { display: block; color: var(--color-mist-500); font-size: 8.5px; }
.push5-success-meta b { display: block; margin-top: 1px; color: var(--ops-text); font-size: 9.5px; font-weight: 500; overflow-wrap: anywhere; }
.push5-success-meta b.ok { color: var(--ops-success); }
.push5-success-actions { display: flex; justify-content: center; gap: 7px; flex-wrap: wrap; margin-top: 15px; }
.push5-success-todos { max-width: 590px; margin: 16px auto 0; border-top: 1px solid var(--ops-border); padding-top: 12px; text-align: left; }
.push5-success-todos > h3 { margin: 0 0 6px; color: var(--ops-muted); font-size: 10px; }
.push5-todos { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.push5-todos li { display: flex; align-items: flex-start; gap: 7px; color: var(--ops-muted); font-size: 9.5px; line-height: 1.55; }
.push5-todos input { margin-top: 1px; accent-color: var(--ops-accent); }
.push5-todos span.done { color: var(--color-mist-400); text-decoration: line-through; }
.push5-success-next { display: flex; align-items: center; justify-content: center; gap: 7px; flex-wrap: wrap; margin-top: 14px; border-radius: 8px; padding: 8px 10px; background: var(--ops-subtle); color: var(--color-mist-500); font-size: 9.5px; }
.push5-fail { margin-bottom: 12px; border: 1px solid var(--push-danger-border); border-radius: 11px; background: var(--push-danger-faint); padding: 13px 15px; }
.push5-fail-head { display: flex; align-items: center; gap: 8px; }
.push5-fail-icon { display: grid; width: 28px; height: 28px; flex: 0 0 28px; place-items: center; border-radius: 50%; background: var(--ops-danger-soft); color: var(--ops-danger-ink); }
.push5-fail-copy { min-width: 0; flex: 1; }
.push5-fail-copy b { display: block; color: var(--push-danger-strong); font-size: 11.5px; }
.push5-fail-copy span { display: block; margin-top: 3px; color: var(--push-danger-sub); font-size: 9.5px; line-height: 1.55; overflow-wrap: anywhere; }
.push5-fail-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 9px; }
.push5-running { margin-bottom: 12px; border: 1px solid var(--push-info-border); border-radius: 9px; background: var(--push-info-wash); padding: 9px 11px; }
.push5-running-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--push-info-muted); font-size: 10px; }
.push5-running-head b { color: var(--push-info-ink); font-size: 12px; font-variant-numeric: tabular-nums; }
.push5-empty-card { max-width: 780px; margin: 0 auto; border: 1px solid var(--ops-border); border-radius: 13px; background: var(--ops-surface); padding: 34px 22px; text-align: center; }
.push5-empty-icon { display: grid; width: 50px; height: 50px; margin: 0 auto 10px; place-items: center; border-radius: 50%; background: var(--ops-accent-soft); color: var(--ops-accent-ink); }
.push5-empty-icon.bad { background: var(--ops-danger-soft); color: var(--ops-danger-ink); }
.push5-empty-card h1, .push5-empty-card h2 { margin: 10px 0 5px; color: var(--ops-text); font-size: 18px; line-height: 1.25; }
.push5-empty-card > p { max-width: 560px; margin: 0 auto; color: var(--ops-muted); font-size: 10.5px; line-height: 1.7; }
.push5-empty-notices { max-width: 560px; margin: 14px auto 0; display: grid; gap: 6px; text-align: left; }
.push5-empty-actions { display: flex; justify-content: center; gap: 7px; flex-wrap: wrap; margin-top: 15px; }
.push5-empty-links { display: flex; justify-content: center; gap: 12px; flex-wrap: wrap; margin-top: 12px; }
.push5-empty-link { color: var(--ops-accent-ink); font-size: 10px; text-decoration: none; }
.push5-empty-link:hover { text-decoration: underline; }
.push5-backfill-stack { display: grid; gap: 10px; margin-top: 12px; }
.push5-backfill-stack > [data-testid='i7-conversion-card'] { display: none; }
.push5-published-meta { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 7px; max-width: 700px; margin: 16px auto 0; border-radius: 9px; padding: 10px; background: var(--ops-subtle); text-align: left; }
.push5-published-meta span { display: block; color: var(--color-mist-500); font-size: 8.5px; }
.push5-published-meta b { display: block; margin-top: 2px; color: var(--ops-text); font-size: 9.5px; font-weight: 500; overflow-wrap: anywhere; }
.push5-published-meta b.ok { color: var(--ops-success); }

@media (max-width: 1080px) {
  .push5-grid { grid-template-columns: minmax(0, 1fr); }
  .push5-side { grid-template-columns: minmax(0, 1fr); }
  .push5-wrap { padding-bottom: 12px; }
}
@media (max-width: 900px) {
  .push5-content { flex-direction: column; }
  .push5-cover { width: 100%; max-width: 320px; }
  .push5-fields { grid-template-columns: minmax(0, 1fr); }
  .push5-success { padding: 22px 18px; }
  .push5-success-meta, .push5-published-meta { grid-template-columns: 1fr 1fr; }
}
@media (max-width: 700px) {
  .push5-side { grid-template-columns: minmax(0, 1fr); }
  .push5-human, .push5-side-note { grid-column: auto; }
  .push5-head h1 { font-size: 19px; }
  .push5-card { padding: 12px 13px; }
  .push5-check-label { width: 54px; flex-basis: 54px; }
  .push5-success-meta, .push5-published-meta { grid-template-columns: minmax(0, 1fr); }
}
`

type StepState = { status: 'idle' | 'running' | 'done' | 'failed'; current?: number; total?: number }
type Blocker = { code: string; text: string; to?: string; linkLabel?: string }

const stepLabels: { key: string; label: string; overwriteOnly?: boolean; newsOnly?: boolean }[] = [
  { key: 'check_backend', label: '检查后台是否修改过', overwriteOnly: true },
  { key: 'upload_images', label: '上传图片素材' },
  { key: 'upload_cover', label: '上传封面', newsOnly: true },
  { key: 'write_draft', label: '写入草稿箱' },
]

const backendTodos = [
  '在后台预览，检查排版是否正常',
  '按需设置原创声明（接口不支持，只能在后台设置）',
  '内容使用了 AI 辅助时，按平台要求做 AI 内容声明',
  '发表后回到这里回填链接',
]

function PushPage({ children }: { children: ReactNode }) {
  return (
    <div className="push5-page">
      <style>{PUSH_CSS}</style>
      {children}
    </div>
  )
}

function StepMark({ status }: { status: StepState['status'] }) {
  if (status === 'done') return <CheckCircle2 className="size-3.5 text-[var(--ops-success)]" />
  if (status === 'failed') return <XCircle className="size-3.5 text-[var(--ops-danger-ink)]" />
  if (status === 'running') return <Loader2 className="size-3.5 animate-spin text-[color:var(--push-info)]" />
  return <Circle className="size-3.5 text-[var(--color-mist-300)]" />
}

function fmtBytes(n: number) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(2)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${n} B`
}

interface PushPreview {
  mode: 'new' | 'overwrite'
  today_count: number
  daily_limit: number
  fields: WechatDefaults
  credential: CredState | null
  status: Work['status']
  revision: number
  backend_url: string
  can_push: boolean
  material_basis_stale: boolean
  check_revision_stale: boolean
  asset_count: number
  cover_asset: string | null
  cover_crops: Record<string, CropBox> | null
  title: string
  summary: string
  content_format?: Work['content_format']
  panel_images?: number
}

export default function Push() {
  const { work, setWork, refresh } = useWork()
  const nav = useNavigate()
  const canWrite = useCanWrite()
  const { data: me } = useMe()
  const canManage = me?.role === 'owner' || me?.role === 'editor'
  const def = formatDef(work.platform, work.content_format)
  // D-048 / D-232：图文卡片与漫画一样写入图片消息草稿；是否写公众号草稿按发布通道判定。
  const comic = def?.editor === 'comic' || def?.editor === 'card'
  const wechatDraft = def ? (def.publish_channel === 'wechat_news_draft' || def.publish_channel === 'wechat_newspic_draft') : work.platform === 'wechat_mp'
  const pv = useQuery({ queryKey: ['push-preview', work.id, work.status, work.revision], queryFn: () => get<PushPreview>(`/works/${work.id}/wechat/push-preview`), enabled: wechatDraft && canWrite })
  const { html, chars, bytes } = useWechatHtml(work)
  const htmlTooLarge = !comic && (chars >= HTML_CHAR_LIMIT || bytes >= HTML_BYTE_LIMIT)
  const [fields, setFields] = useState<WechatDefaults | null>(null)
  const [steps, setSteps] = useState<Record<string, StepState>>({})
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<{ step: string; message: string } | null>(null)
  const [choice, setChoice] = useState<{ reason: 'modified' | 'missing'; message: string } | null>(null)
  const [result, setResult] = useState<{ action: string; backend_url: string; today_count: number } | null>(null)
  const [syncingDraft, setSyncingDraft] = useState(false)
  const [todos, setTodos] = useState<boolean[]>(backendTodos.map(() => false))

  // 小红书等无草稿接口的发布通道：直接给出说明和出口，避免把 422 渲染成「加载失败」。
  if (!wechatDraft) {
    return (
      <PushPage>
        <WorkHeaderAction><Button size="sm" variant="primary" onClick={() => nav(`/works/${work.id}/pack`)}>去发布包</Button></WorkHeaderAction>
        <div className="push5-wrap">
          <div className="push5-empty-card">
            <div className="push5-empty-icon"><Send className="size-6" /></div>
            <h2>{work.platform === 'xhs' ? '小红书' : '当前平台'}作品按发布包手动发布</h2>
            <p>这个平台没有可写入的草稿接口，OPS 不会代发。按下面三步完成：</p>
            <div className="push5-empty-notices">
              <div className="push5-notice">1. 生成发布包：标题、正文、话题和按顺序编号的图片。</div>
              <div className="push5-notice">2. 在{work.platform === 'xhs' ? '小红书 App 或创作服务平台' : '平台'}按顺序发布。</div>
              <div className="push5-notice">3. 回到复盘页回填链接，这篇才会进入数据复盘。</div>
            </div>
            <div className="push5-empty-actions">
              <Button variant="primary" onClick={() => nav(`/works/${work.id}/pack`)}>去发布包</Button>
              {work.status === 'packed' && <Button variant="secondary" onClick={() => nav(`/a/${work.account_id}/review?work=${work.id}`)}>我已发布，去回填</Button>}
            </div>
          </div>
          <div className="mt-6"><ConversionLinkCard work={work} canManage={canWrite} /></div>
        </div>
      </PushPage>
    )
  }

  // D1：viewer 只读不能写入草稿，后端 push-preview 也会返回 403；
  // 这里不再发出注定失败的请求，直接给只读说明与返回预览的出口。
  if (me && !canWrite) {
    return (
      <PushPage>
        <WorkHeaderAction>
          <Button size="sm" variant="secondary" onClick={() => nav(`/works/${work.id}/preview`)}>看排版</Button>
        </WorkHeaderAction>
        <div className="push5-wrap">
          <div className="push5-empty-card">
            <div className="push5-empty-icon"><ShieldCheck className="size-6" /></div>
            <h2>观察者只读，不能写入草稿</h2>
            <p>当前账号是观察者，只能浏览作品内容与排版；写入公众号草稿需要 owner 或 editor 权限。</p>
            <div className="push5-empty-actions">
              <Button variant="primary" onClick={() => nav(`/works/${work.id}/preview`)}>返回作品预览</Button>
            </div>
          </div>
          {/* viewer 仍需查看已有转化链接；只读由 canManage=false 门控。 */}
          <div className="mt-5"><ConversionLinkCard work={work} canManage={false} /></div>
        </div>
      </PushPage>
    )
  }

  if (pv.isLoading || !pv.data) {
    const loadError = pv.error ?? pv.failureReason
    return (
      <PushPage>
        <div className="push5-wrap">
          <div className="push5-empty-card">
            <div className={cn('push5-empty-icon', loadError && 'bad')}>
              {pv.isLoading ? <Loader2 className="size-6 animate-spin" /> : <AlertTriangle className="size-6" />}
            </div>
            <h2>{pv.isLoading ? '正在读取发布信息…' : '发布页加载失败'}</h2>
            <p>{pv.isLoading ? '会加载检查结果、公众号凭证、封面与文章设置。' : (loadError ? errorMessage(loadError) : '检查结果或公众号凭证没有加载完成，作品本身不会受影响。')}</p>
            {!pv.isLoading && <div className="push5-empty-actions">
              <Button variant="primary" onClick={() => void pv.refetch()}>重试</Button>
              <Button variant="secondary" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button>
            </div>}
          </div>
        </div>
      </PushPage>
    )
  }

  const p = pv.data
  const f = fields ?? p.fields
  const setF = (patch: Partial<WechatDefaults>) => setFields((v) => ({ ...(v ?? p.fields), ...patch }))
  const cover = work.assets.find((a) => a.id === p.cover_asset)
  const credOk = p.credential?.state === 'ok' || p.credential?.state === 'unchecked'
  const credLabel = !p.credential ? '未配置' : p.credential.state === 'ok' ? '已授权' : p.credential.state === 'unchecked' ? '待校验' : p.credential.state === 'error' ? '不可用' : '未配置'
  const credTone = !p.credential ? 'bad' : p.credential.state === 'ok' ? 'ok' : p.credential.state === 'unchecked' ? 'warn' : 'bad'
  const titleLength = runeLen(p.title)
  const primaryLabel = p.mode === 'overwrite' ? '更新草稿' : comic ? '写入图片消息草稿' : '写入草稿箱'

  const push = async (overwrite: '' | 'overwrite' | 'new' = '', confirmOver = false): Promise<void> => {
    setRunning(true)
    setFailure(null)
    setChoice(null)
    setSteps({})
    let lastStep = ''
    try {
      const done = await stream<{ action: string; backend_url: string; today_count: number }>(`/works/${work.id}/wechat/push`,
        { html, revision: p.revision, fields: f, overwrite_choice: overwrite, confirm_over_limit: confirmOver },
        {
          onEvent: (name, data) => {
            if (name === 'step') {
              lastStep = data.name
              setSteps((s) => ({ ...s, [data.name]: { status: data.status, current: data.current, total: data.total } }))
            } else if (name === 'need_choice') setChoice(data)
          },
        })
      if (done) {
        setResult(done)
        await refresh()
        pv.refetch()
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'push_limit_reached') {
        setRunning(false)
        if (await confirm({ title: '今天的写入次数已达上限', desc: e.message, confirmText: '仍然写入', danger: true })) return push(overwrite, true)
        return
      }
      const step = (e instanceof ApiError && (e.detail as { step?: string })?.step) || lastStep
      if (step) setSteps((s) => ({ ...s, [step]: { ...s[step], status: 'failed' } }))
      setFailure({ step, message: errorMessage(e) })
    } finally {
      setRunning(false)
    }
  }

  const copyHTML = async () => {
    // 只改剪贴板内容，不改发往后端的 html（后端按相对路径解析资产）。
    await navigator.clipboard.writeText(assetHtml(html))
    toast.success('已复制 HTML，可以粘贴到公众号编辑器')
  }

  const syncDraft = async () => {
    if (syncingDraft) return
    setSyncingDraft(true)
    try {
      const r = await post<{ message: string }>(`/works/${work.id}/wechat/sync-draft`)
      toast.message(r.message)
      await refresh()
    } catch (e) { toast.error(errorMessage(e)) }
    finally { setSyncingDraft(false) }
  }

  const rewrite = async () => {
    // PB-07：再次写入会覆盖平台原草稿，点击前先说清覆盖范围。
    if (!(await confirm({
      title: '覆盖公众号里的原草稿？',
      desc: '会用当前正文、标题、封面和文章设置覆盖作品关联的那篇草稿；草稿箱里的其它草稿不受影响。如果你想保留原草稿，请到公众号后台另存。',
      confirmText: '覆盖原草稿',
      danger: true,
    }))) return
    setResult(null)
    setSteps({})
  }

  const backfillStack = (work.status === 'pushed' || work.status === 'published') ? (
    <div id="backfill" className="push5-backfill-stack">
      <BackfillForm work={work} setWork={setWork} />
      <PublishStatePanel work={work} canManage={canManage} />
      <PlatformBinding work={work} setWork={setWork} canManage={canManage} />
    </div>
  ) : null

  if (work.status === 'published') {
    return (
      <PushPage>
        <WorkHeaderAction>
          <Link to={`/works/${work.id}/preview`} className="push5-link-button">看排版</Link>
        </WorkHeaderAction>
        <div className="push5-wrap push5-result">
          <div className="push5-result-head">
            <div className="push5-kicker">公众号发布 · Push</div>
            <h1>已发布回填</h1>
            <p>发布链接已回填，发布状态与平台绑定已更新。这里只记录事实，不会修改平台内容。</p>
          </div>
          <div className="push5-success">
            <div className="push5-success-icon"><CheckCircle2 className="size-7" /></div>
            <h2>已发布回填完成</h2>
            <p>草稿已发布，平台文章链接已回填到作品，发布状态与平台绑定已更新。</p>
            <div className="push5-published-meta">
              <div><span>发布链接</span><b>{work.published_url || '—'}</b></div>
              <div><span>发布时间</span><b>{work.published_at ? fmtTime(work.published_at) : '—'}</b></div>
              <div><span>平台绑定</span><b>公众号 · {work.account_name}</b></div>
              <div><span>草稿 media_id</span><b>{work.wechat_draft_media_id || '—'}</b></div>
            </div>
            {(work.post_push_todos ?? []).length > 0 && (
              <div className="push5-success-todos"><PostPushTodos work={work} setWork={setWork} /></div>
            )}
            <div className="push5-success-actions">
              <Link to={`/a/${work.account_id}/review?work=${work.id}`}><Button variant="primary">去复盘</Button></Link>
              {work.published_url && <a href={work.published_url} target="_blank" rel="noreferrer"><Button variant="secondary" icon={<ExternalLink className="size-4" />}>去公众号后台</Button></a>}
            </div>
          </div>
          {backfillStack}
        </div>
      </PushPage>
    )
  }

  if (result) {
    return (
      <PushPage>
        <WorkHeaderAction>
          <Link to={`/works/${work.id}/preview`} className="push5-link-button">看排版</Link>
        </WorkHeaderAction>
        <div className="push5-wrap push5-result">
          <div className="push5-result-head">
            <div className="push5-kicker">公众号发布 · Push</div>
            <h1>写入公众号草稿</h1>
            <p>只创建草稿，不自动发布；下一步由你到公众号后台完成发布。</p>
          </div>
          <div className="push5-success">
            <div className="push5-success-icon"><CheckCircle2 className="size-7" /></div>
            <h2>已写入公众号草稿箱</h2>
            <p>草稿已创建，但没有发布。现在去公众号后台预览，确认无误后由你本人点击发布。</p>
            <div className="push5-success-meta">
              <div><span>草稿 media_id</span><b>{work.wechat_draft_media_id || '—'}</b></div>
              <div><span>写入结果</span><b className="ok">{result.action === 'update' ? '覆盖了原草稿' : comic ? '新建了图片消息草稿' : '新建了一篇草稿'} · 今日第 {result.today_count} 次</b></div>
              <div><span>标题</span><b>{p.title}</b></div>
              <div><span>正文体积</span><b>{chars.toLocaleString()} 字符 / {fmtBytes(bytes)}</b></div>
            </div>
            <div className="push5-success-actions">
              <a href={result.backend_url} target="_blank" rel="noreferrer">
                <Button variant="primary" icon={<ExternalLink className="size-4" />}>去公众号后台查看</Button>
              </a>
              {!comic && <Button variant="secondary" icon={<Copy className="size-4" />} onClick={() => void copyHTML()}>复制 HTML（兜底）</Button>}
              <Button variant="ghost" disabled={htmlTooLarge} onClick={() => void rewrite()}>再次写入（覆盖原草稿）</Button>
            </div>
            {(work.post_push_todos ?? []).length > 0 ? <div className="push5-success-todos"><PostPushTodos work={work} setWork={setWork} /></div> : (
              <div className="push5-success-todos">
                <h3>在后台还需要你完成</h3>
                <ul className="push5-todos">
                  {backendTodos.map((t, i) => (
                    <li key={t}>
                      <input type="checkbox" checked={todos[i]} onChange={(e) => setTodos(todos.map((x, j) => (j === i ? e.target.checked : x)))} />
                      <span className={cn(todos[i] && 'done')}>{t}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="push5-meta mt-4">系统只写入草稿，不会自动发表或群发。</p>
            <div className="push5-success-next">
              <span>在后台发表完成后：</span>
              <Button size="sm" variant="primary" onClick={() => nav(`/a/${work.account_id}/review?work=${work.id}`)}>我已发布，去回填</Button>
            </div>
          </div>
          {backfillStack}
        </div>
      </PushPage>
    )
  }

  // PB-03：按钮禁用时必须能就地看到原因，不能只靠 disabled 猜。
  const blockers: Blocker[] = []
  if (!canWrite) blockers.push({ code: 'READONLY', text: '观察者只读，不能写入草稿' })
  if (!credOk) blockers.push({ code: 'CRED', text: p.credential ? `公众号凭证${credLabel}，需要先在「设置 → 平台账号」重新授权` : '公众号凭证未配置，需要先在「设置 → 平台账号」授权', to: '/settings/accounts', linkLabel: '去设置' })
  if (htmlTooLarge) blockers.push({ code: 'OVER', text: '排版后正文超出公众号体积上限，需要缩短正文或减少排版', to: `/works/${work.id}/preview`, linkLabel: '去排版预览' })
  if (runeLen(f.author) > 16) blockers.push({ code: 'AUTHOR', text: `作者名 ${runeLen(f.author)} 字，超过 16 字上限` })
  if (!comic && !cover) blockers.push({ code: 'COVER', text: '还没有设置封面', to: `/works/${work.id}#step-images`, linkLabel: '去设置' })
  if (comic && !(p.panel_images && p.panel_images > 0)) blockers.push({ code: 'COVER', text: '图片消息还没有任何图片', to: `/works/${work.id}#step-images`, linkLabel: '去补图' })
  const canPushNow = blockers.length === 0
  const checkOk = p.can_push && !p.check_revision_stale && !p.material_basis_stale
  const coverOk = comic ? (p.panel_images ?? 0) > 0 : !!cover
  const checks: { label: string; ok: boolean; value: string; to?: string }[] = [
    { label: '发布前检查', ok: checkOk, value: checkOk ? '已通过' : (p.material_basis_stale ? '素材依据已变化（MATERIAL_STALE）' : p.check_revision_stale ? '检查后正文已变化（CHECK_STALE）' : '未完成（H-04）'), to: `/works/${work.id}/check` },
    { label: '公众号凭证', ok: credOk, value: p.credential ? `${credLabel}${p.credential.app_id ? ` · ${p.credential.app_id}` : ''}` : '未配置', to: '/settings/accounts' },
    { label: '封面', ok: coverOk, value: comic ? `${p.panel_images ?? 0} 张图片` : cover ? '已选择' : '缺失', to: `/works/${work.id}#step-images` },
    { label: '正文体积', ok: !htmlTooLarge, value: `${chars.toLocaleString()} 字符 · ${fmtBytes(bytes)}`, to: `/works/${work.id}/preview` },
    { label: '作者', ok: runeLen(f.author) <= 16, value: `${f.author || '—'} · ${runeLen(f.author)} / 16 字` },
  ]
  const readyChecks = checks.filter((c) => c.ok).length

  if (!p.can_push && work.status !== 'pushed') {
    return (
      <PushPage>
        <WorkHeaderAction>
          <div className="push5-header-actions">
            <Link to={`/works/${work.id}/preview`} className="push5-link-button">看排版</Link>
            <Button size="sm" variant="primary" onClick={() => nav(`/works/${work.id}/check`)}>去检查</Button>
          </div>
        </WorkHeaderAction>
        <div className="push5-wrap">
          <div className="push5-empty-card">
            <div className="push5-empty-icon"><ShieldCheck className="size-6" /></div>
            <h1>还不能写入公众号草稿</h1>
            <p>发布前检查还没有全部确认。系统不会调用公众号接口，也不会创建草稿。</p>
            <div className="push5-empty-notices">
              {p.material_basis_stale && <div className="push5-notice"><b>MATERIAL_STALE</b> · 素材正文、来源或引用关系已变化，检查依据不能用于交付。重新检查后才能写入。</div>}
              {p.check_revision_stale && <div className="push5-notice"><b>CHECK_STALE</b> · 检查后正文又改过，当前检查结果已过期。重新检查后才能写入。</div>}
              {!p.material_basis_stale && !p.check_revision_stale && <div className="push5-notice"><b>H-04</b> · 发布前检查还没有全部确认，不能写入草稿。</div>}
            </div>
            <div className="push5-empty-actions">
              <Button variant="primary" onClick={() => nav(`/works/${work.id}/check`)}>查看检查项</Button>
              <Button variant="secondary" onClick={() => nav(`/works/${work.id}/preview`)}>看排版</Button>
            </div>
            <div className="push5-empty-links">
              <Link to={`/works/${work.id}/check`} className="push5-empty-link">检查报告</Link>
            </div>
          </div>
          <div className="mt-5"><ConversionLinkCard work={work} canManage={canWrite} /></div>
        </div>
      </PushPage>
    )
  }

  const visibleSteps = stepLabels.filter((s) => (!s.overwriteOnly || p.mode === 'overwrite' || steps[s.key]) && !(comic && s.newsOnly))
  const doneSteps = visibleSteps.filter((s) => steps[s.key]?.status === 'done').length
  const stepSummary = failure ? '中断' : running ? '进行中' : doneSteps === visibleSteps.length && visibleSteps.length > 0 ? '已完成' : '等待写入'
  const failureTitle = failure && /超时|timeout|timed out/i.test(failure.message) ? '网络超时，写入中断' : '写入中断'
  const failureStep = failure ? stepLabels.find((s) => s.key === failure.step)?.label : ''
  const failureCopy = failure ? `失败步骤：${failureStep || '写入流程'} · 已完成步骤保留，重试会重新执行写入流程。` : ''

  return (
    <PushPage>
      <WorkHeaderAction>
        <div className="push5-header-actions">
          <Link to={`/works/${work.id}/preview`} className="push5-link-button">看排版</Link>
          <Button size="sm" variant="human" loading={running} disabled={!canPushNow} disabledHint={blockers[0]?.text}
            onClick={() => void push()}>
            {primaryLabel}
          </Button>
        </div>
      </WorkHeaderAction>
      <div className="push5-wrap">
        <header className="push5-head">
          <div>
            <div className="push5-kicker">公众号发布 · Push</div>
            <h1>写入公众号草稿箱</h1>
            <p>只创建草稿，不发布。检查通过且凭证可用时，才允许人工写入。</p>
          </div>
          <div className="push5-head-side">
            <span className={cn('push5-chip', p.mode === 'overwrite' ? 'warn' : 'ok')}>{p.mode === 'overwrite' ? '覆盖已有草稿' : '新建草稿'}</span>
            <span className={cn('push5-chip', readyChecks === checks.length ? 'ok' : 'warn')}>{readyChecks} / {checks.length} 就绪</span>
            <span className={cn('push5-chip', credTone === 'ok' ? 'ok' : credTone === 'warn' ? 'warn' : 'bad')}>{credLabel}</span>
          </div>
        </header>

        {failure && (
          <div className="push5-fail">
            <div className="push5-fail-head">
              <div className="push5-fail-icon"><AlertTriangle className="size-4" /></div>
              <div className="push5-fail-copy">
                <b>{failureTitle}</b>
                <span>{failure.message}</span>
                <span>{failureCopy}</span>
              </div>
            </div>
            <div className="push5-fail-actions">
              <Button size="sm" variant="human" icon={<RefreshCw className="size-3.5" />} onClick={() => void push()}>重试</Button>
              {!comic && <Button size="sm" variant="secondary" icon={<Copy className="size-3.5" />} onClick={() => void copyHTML()}>复制 HTML 手动粘贴</Button>}
            </div>
          </div>
        )}

        {running && !failure && (
          <div className="push5-running">
            <div className="push5-running-head"><span>正在写入，请不要关闭页面</span><b>{doneSteps} / {visibleSteps.length}</b></div>
          </div>
        )}

        {blockers.length > 0 && (
          <div className="push5-blockers">
            <div className="push5-blockers-head"><AlertTriangle className="size-3.5" /><b>写入被阻断（{blockers.length} 项）</b><span>处理完前不会调用公众号接口</span></div>
            {blockers.map((b) => (
              <div className="push5-block-row" key={`${b.code}-${b.text}`}>
                <span className="push5-block-code">{b.code}</span>
                <span className="push5-block-text">{b.text}</span>
                {b.to && <Link to={b.to} className="push5-block-fix">{b.linkLabel || '处理'}</Link>}
              </div>
            ))}
          </div>
        )}

        {work.locked && (
          <div className="push5-notice">
            这篇作品已在平台上发表，作品页默认只读。需要修改时先解锁编辑，再重新检查、写入草稿；
            <b>解锁后修改不会同步到平台上已发表的内容。</b>
            <Link to={`/works/${work.id}`} className="ml-1 underline">去作品页解锁编辑</Link>
          </div>
        )}

        <div className="push5-grid">
          <main className="push5-main">
            <section className="push5-card">
              <div className="push5-card-head">
                <h2>写入前确认</h2>
                <span className={cn('push5-chip', readyChecks === checks.length ? 'ok' : 'warn')}>{readyChecks === checks.length ? '5 / 5 就绪' : '存在阻断'}</span>
                <span className="push5-meta">凭证、封面与体积会再次校验</span>
              </div>
              <div>
                {checks.map((c) => (
                  <div className="push5-check-row" key={c.label}>
                    <span className={cn('push5-check-icon', c.ok ? 'ok' : 'bad')}>
                      {c.ok ? <CheckCircle2 className="size-3" /> : <AlertTriangle className="size-3" />}
                    </span>
                    <span className="push5-check-label">{c.label}</span>
                    <b className={cn('push5-check-value', !c.ok && 'bad')}>{c.value}</b>
                    {c.to && <Link to={c.to} className="push5-check-link">{c.ok ? '查看' : '处理'}</Link>}
                  </div>
                ))}
              </div>
              <div className="push5-check-foot"><ShieldCheck className="size-3.5" /> 写入前会再次校验检查状态与凭证；阻断时不会调用公众号接口。</div>
            </section>

            <section className="push5-card">
              <div className="push5-card-head">
                <h2>草稿内容</h2>
                <span className="push5-meta">只写入草稿，不自动发布</span>
              </div>
              <div className="push5-content">
                {comic ? (
                  <div className="push5-cover">
                    <div className="push5-panel-grid">
                      {work.panels.slice(0, 6).map((panel) => {
                        const a = work.assets.find((x) => x.id === panel.asset_id)
                        return a ? <img key={panel.id} src={assetUrl(a.url)} alt="" /> : <div key={panel.id} />
                      })}
                    </div>
                    <div className="push5-meta mt-2">首图为封面 · 共 {p.panel_images ?? 0} 张（永久素材）</div>
                  </div>
                ) : cover && p.cover_crops ? (
                  <div className="push5-cover">
                    <div className="push5-cover-frame">
                      <CropPreview src={assetUrl(cover.url)} box={p.cover_crops['2.35_1']} aspect={2.35} />
                      <div className="push5-cover-title line-clamp-2">{p.title}</div>
                    </div>
                    <div className="push5-cover-mini">
                      <CropPreview src={assetUrl(cover.url)} box={p.cover_crops['1_1']} aspect={1} className="push5-thumb" />
                      <div className="push5-thumb-title">{p.title}</div>
                    </div>
                    <div className="push5-meta mt-1">2.35:1 · 900 × 383 · 1:1 · 383 × 383</div>
                  </div>
                ) : (
                  <div className="push5-cover">
                    <div className="push5-cover-empty">还没有设置封面。<Link to={`/works/${work.id}#step-images`} className="underline">去设置</Link></div>
                  </div>
                )}
                <dl className="push5-meta-list">
                  <div className="push5-meta-row"><dt className="push5-meta-label">标题</dt><dd className="push5-meta-value">{p.title} <small>{titleLength} / 32</small></dd></div>
                  {!comic && <div className="push5-meta-row"><dt className="push5-meta-label">摘要</dt><dd className="push5-meta-value">{p.summary || <span className="text-[var(--color-mist-500)]">（留空，微信自动抓取正文前 54 字）</span>}</dd></div>}
                  <div className="push5-meta-row"><dt className="push5-meta-label">正文</dt><dd className="push5-meta-value">{comic ? <>图片消息 · {p.panel_images ?? 0} 张图 · 纯文本旁白/对白</> : <>{work.sections.length} 段 · {p.asset_count} 张图片 · HTML {chars.toLocaleString()} 字符 / {fmtBytes(bytes)}</>}</dd></div>
                  <div className="push5-meta-row"><dt className="push5-meta-label">凭证</dt><dd className={cn('push5-meta-value', !credOk && 'push5-danger')}>{credOk ? <>AppID {p.credential?.app_id || '已授权'}</> : <>{credLabel}，<Link to="/settings/accounts" className="underline">去设置</Link></>}</dd></div>
                </dl>
              </div>
              {htmlTooLarge && (
                <div className="push5-inline-warn">
                  排版后的正文超出公众号限制：{chars.toLocaleString()} / {HTML_CHAR_LIMIT.toLocaleString()} 字符，{fmtBytes(bytes)} / {fmtBytes(HTML_BYTE_LIMIT)}。请缩短正文或减少排版内容后重试。
                </div>
              )}
            </section>

            <section className="push5-card push5-settings">
              <div className="push5-card-head">
                <h2>文章设置</h2>
                <span className="push5-meta">只覆盖本次写入，不修改账号默认</span>
              </div>
              <div className="push5-fields">
                <Field label="作者" counter={{ value: runeLen(f.author), max: 16 }} className="push5-field">
                  <Input value={f.author} onChange={(e) => setF({ author: e.target.value })} invalid={runeLen(f.author) > 16} />
                </Field>
                <Field label="阅读原文链接" className="push5-field">
                  <Input value={f.source_url} onChange={(e) => setF({ source_url: e.target.value })} placeholder="可选" />
                </Field>
              </div>
              <div className="push5-toggles">
                <label className="push5-toggle">
                  <Switch label="开启评论" checked={f.open_comment} onChange={(v) => setF({ open_comment: v, fans_only_comment: v && f.fans_only_comment })} />
                  <span>开启评论</span>
                </label>
                <label className={cn('push5-toggle', !f.open_comment && 'opacity-50')}>
                  <Switch label="仅粉丝可评论" checked={f.fans_only_comment} disabled={!f.open_comment} onChange={(v) => setF({ fans_only_comment: v })} />
                  <span>仅粉丝可评论</span>
                </label>
              </div>
              <div className="push5-save-note">修改设置不会自动推送；点击右下角写入才生效。</div>
            </section>

            <section className="push5-card push5-daily">
              <div className="push5-card-head">
                <h2>今日写入次数</h2>
                {p.today_count >= p.daily_limit ? <span className="push5-chip bad">已达上限</span> : <span className="push5-meta">按账号统计</span>}
              </div>
              <div className="push5-daily-count">
                <b>{p.today_count}</b><span>/ {p.daily_limit} 次</span>
                <div className="push5-daily-bars">
                  {Array.from({ length: Math.max(1, Math.min(p.daily_limit, 8)) }, (_, i) => <i key={i} className={cn(i < p.today_count && 'on')} />)}
                </div>
              </div>
              <p>{p.today_count >= p.daily_limit ? '今日次数已用完；继续写入会弹出二次确认，平台也可能限流。' : '每日上限用于防止重复推草稿；失败重试不额外计数。北京时间 00:00 重置。'}</p>
            </section>
          </main>

          <aside className="push5-side">
            <div className="push5-account">
              <div className="push5-account-avatar">{work.account_name.trim().slice(0, 1) || '微'}</div>
              <div className="push5-account-copy">
                <b>{work.account_name}</b>
                <span>公众号 · {p.credential?.app_id || '账号凭证'}</span>
              </div>
              <span className={cn('push5-chip', credTone === 'ok' ? 'ok' : credTone === 'warn' ? 'warn' : 'bad')}>{credOk ? (p.credential?.state === 'ok' ? '已绑定' : '待校验') : '不可用'}</span>
            </div>

            <div className="push5-side-card">
              <div className="push5-card-head"><h3>写入步骤</h3><span className="push5-meta">{stepSummary}</span></div>
              <ol className="push5-steps">
                {visibleSteps.map((s, i) => {
                  const st = steps[s.key]
                  const state = st?.status || 'idle'
                  return (
                    <li className={cn('push5-step', state)} key={s.key}>
                      <span className="push5-step-mark"><StepMark status={state} /></span>
                      <div className="push5-step-copy">
                        <b>{s.label}</b>
                        {s.key === 'upload_images' && st?.total ? <span className="push5-step-sub">{st.current} / {st.total} 张</span> : <span>{state === 'done' ? '完成' : state === 'failed' ? '失败' : state === 'running' ? '正在执行' : `第 ${i + 1} 步`}</span>}
                      </div>
                    </li>
                  )
                })}
              </ol>
              {failure && <div className="push5-fail-copy mt-2"><b>{failureTitle}</b><span>{failure.message}</span></div>}
            </div>

            {p.mode === 'overwrite' && (
              <div className="push5-existing">
                <div className="push5-card-head"><h3>已有草稿</h3><span className="push5-chip warn">覆盖模式</span></div>
                <p>{p.title}</p>
                <div className="push5-meta">作品关联的草稿会被当前版本替换{work.wechat_draft_media_id ? ` · media_id ${work.wechat_draft_media_id}` : ''}</div>
                {p.backend_url && <a href={p.backend_url} target="_blank" rel="noreferrer" className="push5-link">打开后台草稿 <ExternalLink className="ml-0.5 inline size-3" /></a>}
              </div>
            )}

            {work.status === 'pushed' && work.wechat_draft_media_id && (
              <div className="push5-side-card">
                <div className="push5-card-head"><h3>草稿状态</h3><span className="push5-chip warn">已写入</span></div>
                <p className="push5-meta">检查这篇草稿是否仍在公众号草稿箱；同步不会自动改作品状态。</p>
                <Button size="sm" variant="secondary" className="mt-2 w-full" loading={syncingDraft} onClick={() => void syncDraft()}>同步状态</Button>
              </div>
            )}

            {work.status === 'pushed' && (work.post_push_todos ?? []).length > 0 && (
              <div className="push5-side-card"><PostPushTodos work={work} setWork={setWork} /></div>
            )}

            <div className="push5-human">
              <ShieldCheck className="push5-human-icon size-4" />
              <div>
                <b>H-05 · 人工写入闸门</b>
                <span>每次只写入这一篇，由你亲自点击。系统不会发表或群发；写入后仍需你到公众号后台手动发布。</span>
              </div>
            </div>

            <div className="push5-side-note">
              <b>为什么先写草稿？</b>
              <p>公众号发布必须由账号本人在平台后台完成；系统只负责把排版好的内容写入草稿，减少复制与图片重传。</p>
            </div>

            {!comic && <div className="push5-side-card"><Button variant="ghost" className="w-full" icon={<Copy className="size-4" />} onClick={() => void copyHTML()}>复制 HTML（兜底）</Button></div>}
            {comic && <div className="push5-side-card"><p className="push5-meta">每张图会上传为永久素材（占用素材额度），正文为纯文本。</p></div>}

            <div className="push5-side-conv"><ConversionLinkCard work={work} canManage={canWrite} /></div>
          </aside>
        </div>

        {backfillStack}
      </div>

      <Dialog open={!!choice} onClose={() => setChoice(null)} title={choice?.reason === 'missing' ? '原草稿已不在草稿箱' : '草稿在后台被修改过'} desc={choice?.message}
        footer={choice?.reason === 'missing' ? (
          <>
            <Button variant="ghost" onClick={() => { setChoice(null); document.getElementById('backfill')?.scrollIntoView() }}>它已经发表了</Button>
            <Button variant="human" onClick={() => void push('new')}>新建一篇草稿</Button>
          </>
        ) : (
          <>
            <Button onClick={() => void push('new')}>另存为新草稿</Button>
            <Button variant="human" onClick={() => void push('overwrite')}>仍然覆盖</Button>
          </>
        )}>
        <p className="text-[13px] leading-relaxed text-mist-600">
          {choice?.reason === 'missing' ? '如果已经在后台发表，请在页面下方回填已发布。新建草稿会计入今天的写入次数。' : '另存为新草稿时，旧草稿保留在草稿箱，作品改为关联新草稿。'}
        </p>
      </Dialog>
    </PushPage>
  )
}
