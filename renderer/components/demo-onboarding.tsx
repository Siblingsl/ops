import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { AlertCircle, ArrowRight, Bot, CheckCircle2, ChevronDown, Cpu, Info, Lightbulb, LockKeyhole, ShieldCheck, Sparkles, UserPlus, Users, X } from 'lucide-react'
import { Badge, Button, Card, cn, Notice, platformLabel } from '@/components/ui'
import { confirm } from '@/components/dialog'
import { del, errorMessage, post } from '@/lib/api'
import { DESKTOP_ACCOUNT_CREATE_REQUEST, DESKTOP_ACCOUNT_SWITCHER_REQUEST } from '@/lib/desktop-settings'
import { isElectronDesktop } from '@/lib/desktop-presentation.js'
import { forgetAccount, rememberAccount, useAccounts, useInvalidate, useMe } from '@/lib/session'
import type { Account } from '@/lib/types'

// OPT-U01（docs/43 §4）：零账号可直接进入“5 分钟演示工作区”。
// 演示数据只在当前工作区生效，服务端对 is_demo 账号硬拦真实写入；这里只负责引导与显式标识。

export type DemoCreateResult = {
  account_id: string
  xhs_account_id?: string
  account_ids?: string[]
}

// DV2-09 / P02C：零活跃账号欢迎页的生产样式。
// 只作用于 .p02c-page 内部；壳层 38/64/26 由既有 Shell 保持，不在此重写。
const P02C_CSS = `
.p02c-page {
  --p02c-hero: linear-gradient(180deg, #FDF7EC 0%, var(--ops-surface) 46%);
  --p02c-hero-border: #EFE1C8;
  --p02c-warm-ink: #8A5A14;
  --p02c-warm-soft: #FBF1DF;
  --p02c-warm-line: rgba(197, 121, 30, 0.22);
  --p02c-platform-wechat: #178A55;
  --p02c-platform-wechat-soft: #EAF7F0;
  --p02c-platform-xhs: #C23B4E;
  --p02c-platform-xhs-soft: #FCEEF0;
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  min-height: 100%;
  color: var(--ops-text);
}
html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main:has(.p02c-page) {
  padding: 16px 32px 24px !important;
}
html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main .desktop-page-frame:has(> .p02c-page) {
  width: 100%;
  max-width: 1400px !important;
  min-height: 100%;
  padding: 0 !important;
}
html[data-presentation='ops-creative-desktop'] .p02c-page { min-height: calc(100vh - 38px - 26px - 40px); }
html[data-palette='atelier'] .p02c-page {
  --p02c-hero: linear-gradient(180deg, #FBF3E3 0%, var(--ops-surface) 48%);
  --p02c-hero-border: #E6D4B6;
  --p02c-warm-ink: #7C5312;
  --p02c-warm-soft: #F8EEDB;
  --p02c-warm-line: rgba(169, 106, 18, 0.24);
}
html[data-theme='dark'] .p02c-page {
  --p02c-hero: linear-gradient(180deg, #231D15 0%, var(--ops-surface) 50%);
  --p02c-hero-border: #3B3120;
  --p02c-warm-ink: #F2C879;
  --p02c-warm-soft: #2B2318;
  --p02c-warm-line: rgba(226, 155, 71, 0.28);
  --p02c-platform-wechat: #55C894;
  --p02c-platform-wechat-soft: #14291F;
  --p02c-platform-xhs: #F0798A;
  --p02c-platform-xhs-soft: #2C1A1E;
}

.p02c-context {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 28px;
  flex-shrink: 0;
}
.p02c-crumb {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 12px;
  color: var(--ops-muted);
}
.p02c-crumb-brand { font-size: 12.5px; font-weight: 600; color: var(--ops-text); white-space: nowrap; }
.p02c-crumb-sep { color: var(--ops-soft-text); }
.p02c-crumb-route { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.p02c-context-meta { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.p02c-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 19px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 5px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}
.p02c-badge.is-accent { border-color: color-mix(in srgb, var(--ops-accent) 18%, var(--ops-border)); background: var(--ops-accent-soft); color: var(--ops-accent-ink); }
.p02c-badge.is-neutral { border-color: var(--ops-border); background: var(--ops-subtle); color: var(--ops-muted); }
.p02c-badge.is-confirm { border-color: color-mix(in srgb, var(--ops-confirm) 28%, var(--ops-border)); background: var(--ops-confirm-soft); color: var(--ops-confirm); }
.p02c-badge.is-wechat { border-color: color-mix(in srgb, var(--p02c-platform-wechat) 20%, transparent); background: var(--p02c-platform-wechat-soft); color: var(--p02c-platform-wechat); }
.p02c-badge.is-xhs { border-color: color-mix(in srgb, var(--p02c-platform-xhs) 20%, transparent); background: var(--p02c-platform-xhs-soft); color: var(--p02c-platform-xhs); }
.p02c-badge.is-muted { border-color: var(--ops-border); background: var(--ops-subtle); color: var(--ops-soft-text); }

.p02c-stage {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
  min-height: 0;
  padding: 12px 0 4px;
}
.p02c-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(320px, 0.88fr);
  align-items: stretch;
  gap: 18px;
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
}
.p02c-stage-foot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
  color: var(--ops-soft-text);
  font-size: 11px;
}
.p02c-stage-foot svg { width: 12px; height: 12px; flex-shrink: 0; }

.p02c-welcome {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  padding: 22px 24px 20px;
  border: 1px solid var(--p02c-hero-border);
  border-radius: 20px;
  background: var(--p02c-hero);
  box-shadow: 0 1px 0 color-mix(in srgb, #fff 45%, transparent), 0 2px 6px -1px rgb(15 23 42 / 0.035), 0 14px 34px -22px rgb(24 34 56 / 0.24);
}
.p02c-page[data-role='member'] .p02c-welcome { align-self: start; }
.p02c-welcome::after {
  content: "";
  position: absolute;
  inset: 0 0 auto 0;
  height: 3px;
  pointer-events: none;
  background: linear-gradient(90deg, var(--p02c-warm-line), transparent 46%, transparent 74%, var(--ops-accent-soft));
}
.p02c-welcome-hero { display: flex; align-items: flex-start; gap: 13px; min-width: 0; }
.p02c-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border: 1px solid var(--p02c-warm-line);
  border-radius: 14px;
  background: linear-gradient(155deg, var(--p02c-warm-soft) 0%, color-mix(in srgb, var(--ops-accent-soft) 44%, var(--p02c-warm-soft)) 100%);
  color: var(--p02c-warm-ink);
  box-shadow: 0 6px 16px rgba(197, 121, 30, 0.08);
}
.p02c-icon svg { width: 23px; height: 23px; }
.p02c-hero-copy { min-width: 0; flex: 1; }
.p02c-kicker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 16px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--p02c-warm-ink);
}
.p02c-kicker-dot { width: 5px; height: 5px; flex-shrink: 0; border-radius: 999px; background: var(--ops-gamboge); }
.p02c-kicker.is-member { color: var(--ops-muted); }
.p02c-kicker.is-member .p02c-kicker-dot { background: var(--ops-muted); }
.p02c-title {
  margin: 7px 0 0;
  color: var(--ops-text);
  font-size: 23px;
  font-weight: 650;
  letter-spacing: -0.018em;
  line-height: 1.36;
  text-wrap: balance;
}
.p02c-desc {
  max-width: 620px;
  margin: 8px 0 0;
  color: var(--ops-muted);
  font-size: 13px;
  line-height: 1.72;
  text-wrap: pretty;
}

.p02c-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: 14px;
  padding: 11px 12px;
  border: 1px solid color-mix(in srgb, var(--ops-accent) 26%, var(--ops-border));
  border-radius: 12px;
  background: var(--ops-accent-soft);
  color: var(--ops-muted);
  font-size: 12px;
  line-height: 1.55;
}
.p02c-banner-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ops-accent) 12%, transparent);
  color: var(--ops-accent);
}
.p02c-banner-ico svg { width: 13px; height: 13px; }
.p02c-banner.is-danger {
  border-color: color-mix(in srgb, var(--ops-danger) 28%, var(--ops-border));
  background: var(--ops-danger-soft);
}
.p02c-banner.is-danger .p02c-banner-ico {
  background: color-mix(in srgb, var(--ops-danger) 12%, transparent);
  color: var(--ops-danger);
}
.p02c-banner.is-danger .p02c-banner-title { color: var(--ops-danger); }
.p02c-banner-copy { min-width: 0; }
.p02c-banner-title { display: block; color: var(--ops-text); font-size: 12.5px; font-weight: 650; }
.p02c-banner-desc { display: block; margin-top: 2px; color: var(--ops-muted); }

.p02c-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin-top: 16px; }
.p02c-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 38px;
  border-radius: 10px;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: transform 0.12s ease, background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.p02c-primary {
  min-width: 349px;
  padding: 0 14px;
  border: 1px solid var(--ops-primary);
  background: var(--ops-primary);
  color: #fff;
  box-shadow: 0 6px 14px rgba(24, 34, 56, 0.16);
}
.p02c-primary:hover:not(:disabled) { border-color: color-mix(in srgb, var(--ops-primary) 88%, #fff); background: color-mix(in srgb, var(--ops-primary) 88%, #fff); }
.p02c-primary:disabled { cursor: not-allowed; opacity: 0.72; box-shadow: none; }
.p02c-btn-ico, .p02c-btn-arrow { display: inline-flex; width: 15px; height: 15px; flex-shrink: 0; }
.p02c-btn-ico svg, .p02c-btn-arrow svg { width: 15px; height: 15px; }
.p02c-btn-ico { opacity: 0.92; }
.p02c-btn-arrow { width: 14px; height: 14px; opacity: 0.62; transition: transform 0.14s ease, opacity 0.14s ease; }
.p02c-primary:hover:not(:disabled) .p02c-btn-arrow { transform: translateX(2px); opacity: 0.9; }
.p02c-secondary { padding: 0 13px; border: 1px solid var(--ops-border); background: var(--ops-surface); color: var(--ops-text); }
.p02c-secondary:hover { border-color: var(--ops-accent); color: var(--ops-accent); }
.p02c-ghost { padding: 0 11px; border: 1px solid transparent; background: transparent; color: var(--ops-muted); font-weight: 500; }
.p02c-ghost:hover { background: var(--ops-subtle); color: var(--ops-text); }
.p02c-primary:active:not(:disabled), .p02c-secondary:active, .p02c-ghost:active { transform: translateY(0.5px); }
.p02c-spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  border: 2px solid rgba(255, 255, 255, 0.36);
  border-top-color: #fff;
  border-radius: 999px;
  animation: p02cSpin 0.7s linear infinite;
}
@keyframes p02cSpin { to { transform: rotate(360deg); } }

.p02c-bind-hint { display: flex; align-items: flex-start; gap: 6px; margin: 9px 0 0; color: var(--ops-soft-text); font-size: 11.5px; line-height: 1.55; }
.p02c-bind-hint svg { width: 12px; height: 12px; margin-top: 2px; flex-shrink: 0; }

.p02c-promises {
  display: grid;
  grid-template-columns: 0.95fr 0.95fr 1.2fr;
  gap: 8px 10px;
  margin: 14px 0 0;
  padding: 12px 0 0;
  border-top: 1px solid var(--ops-border);
  list-style: none;
}
.p02c-promises li { display: flex; align-items: flex-start; gap: 6px; min-width: 0; color: var(--ops-muted); font-size: 11.5px; line-height: 1.5; }
.p02c-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  margin-top: 1px;
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--ops-success-soft);
  color: var(--ops-success);
}
.p02c-check svg { width: 9px; height: 9px; }

.p02c-member-notice { display: flex; align-items: flex-start; gap: 10px; margin-top: 14px; padding: 12px; border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-subtle); }
.p02c-member-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border: 1px solid var(--ops-border);
  border-radius: 9px;
  background: var(--ops-surface);
  color: var(--ops-muted);
}
.p02c-member-ico svg { width: 16px; height: 16px; }
.p02c-member-copy { min-width: 0; color: var(--ops-muted); font-size: 12.5px; line-height: 1.65; }
.p02c-member-copy b { color: var(--ops-text); font-weight: 650; }
.p02c-member-copy .p02c-badge { margin-left: 6px; vertical-align: 1px; }

.p02c-demo {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  padding: 18px 18px 16px;
  border: 1px solid var(--ops-border);
  border-radius: 18px;
  background: var(--ops-surface);
  box-shadow: 0 1px 0 color-mix(in srgb, #fff 45%, transparent), 0 2px 6px -1px rgb(15 23 42 / 0.035), 0 14px 34px -22px rgb(24 34 56 / 0.2);
}
.p02c-demo-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.p02c-demo-head h2 { margin: 0; color: var(--ops-text); font-size: 13.5px; font-weight: 700; letter-spacing: -0.005em; }
.p02c-demo-head p { margin: 3px 0 0; color: var(--ops-soft-text); font-size: 11px; }
.p02c-demo-head .p02c-badge { flex-shrink: 0; margin-top: 1px; }
.p02c-platforms { display: grid; gap: 7px; margin-top: 12px; }
.p02c-platform { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 7px 8px; border: 1px solid transparent; border-radius: 10px; background: var(--ops-subtle); }
.p02c-platform-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 700;
}
.p02c-platform-icon.is-wechat { background: var(--p02c-platform-wechat-soft); color: var(--p02c-platform-wechat); }
.p02c-platform-icon.is-xhs { background: var(--p02c-platform-xhs-soft); color: var(--p02c-platform-xhs); }
.p02c-platform-copy { min-width: 0; flex: 1; }
.p02c-platform-copy strong { display: block; overflow: hidden; color: var(--ops-text); font-size: 12px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.p02c-platform-copy span { display: block; overflow: hidden; margin-top: 1px; color: var(--ops-muted); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.p02c-platform .p02c-badge { flex-shrink: 0; }
.p02c-counts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; margin-top: 12px; }
.p02c-count { min-width: 0; padding: 7px 8px 6px; border: 1px solid var(--ops-border); border-radius: 9px; background: color-mix(in srgb, var(--ops-subtle) 46%, var(--ops-surface)); }
.p02c-count-num { display: block; color: var(--ops-text); font-size: 18px; font-weight: 700; line-height: 1.1; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; }
.p02c-count-label { display: block; overflow: hidden; margin-top: 3px; color: var(--ops-muted); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.p02c-demo.is-busy .p02c-count-num { color: var(--ops-soft-text); }
.p02c-demo.is-busy .p02c-count { background-image: linear-gradient(90deg, transparent, color-mix(in srgb, var(--ops-border) 40%, transparent), transparent); background-size: 200% 100%; animation: p02cShimmer 1.4s linear infinite; }
@keyframes p02cShimmer { from { background-position: 140% 0; } to { background-position: -60% 0; } }

.p02c-details { margin-top: 11px; padding-top: 9px; border-top: 1px dashed var(--ops-border); }
.p02c-details summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--ops-accent); font-size: 11.5px; font-weight: 600; list-style: none; cursor: pointer; user-select: none; }
.p02c-details summary::-webkit-details-marker { display: none; }
.p02c-details summary .p02c-details-chevron { display: inline-flex; width: 14px; height: 14px; color: var(--ops-muted); transition: transform 0.15s ease; }
.p02c-details summary .p02c-details-chevron svg { width: 14px; height: 14px; }
.p02c-details[open] summary .p02c-details-chevron { transform: rotate(180deg); }
.p02c-details-body { display: grid; gap: 8px; max-height: 168px; margin-top: 8px; padding-right: 2px; overflow-y: auto; }
.p02c-detail-group { padding: 8px 9px; border-radius: 8px; background: var(--ops-subtle); color: var(--ops-muted); font-size: 11px; line-height: 1.6; }
.p02c-detail-group h3 { margin: 0 0 3px; color: var(--ops-text); font-size: 11.5px; font-weight: 650; }
.p02c-detail-group p { margin: 2px 0 0; }
.p02c-detail-group b { color: var(--ops-text); font-weight: 600; }
.p02c-detail-note { padding: 0; background: transparent; color: var(--ops-soft-text); font-size: 10.5px; }
.p02c-demo-foot { margin: auto 0 0; padding-top: 10px; color: var(--ops-soft-text); font-size: 10.5px; line-height: 1.55; }
.p02c-demo.is-locked .p02c-platforms,
.p02c-demo.is-locked .p02c-counts,
.p02c-demo.is-locked .p02c-details { opacity: 0.62; }
.p02c-locked-strip { display: flex; align-items: center; gap: 6px; margin-top: 10px; padding: 7px 8px; border: 1px solid var(--p02c-warm-line); border-radius: 8px; background: var(--p02c-warm-soft); color: var(--p02c-warm-ink); font-size: 10.5px; line-height: 1.5; }
.p02c-locked-strip svg { width: 12px; height: 12px; flex-shrink: 0; }

.p02c-loading { display: flex; flex: 1; flex-direction: column; justify-content: center; gap: 12px; padding: 16px 0 30px; }
.p02c-loading-status { display: flex; align-items: center; gap: 7px; width: 100%; max-width: 1080px; margin: 0 auto; color: var(--ops-muted); font-size: 12px; }
.p02c-loading-status .p02c-spinner { border-color: color-mix(in srgb, var(--ops-text) 18%, transparent); border-top-color: var(--ops-accent); }
.p02c-loading-grid { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(320px, 0.88fr); gap: 18px; width: 100%; max-width: 1080px; margin: 0 auto; }
.p02c-skeleton-card, .p02c-skeleton-aside { min-height: 280px; padding: 20px; border: 1px solid var(--ops-border); border-radius: 18px; background: var(--ops-surface); }
.p02c-sk-line { height: 10px; border-radius: 5px; background: linear-gradient(90deg, var(--ops-subtle) 20%, color-mix(in srgb, var(--ops-border) 60%, var(--ops-subtle)) 38%, var(--ops-subtle) 56%); background-size: 220% 100%; animation: p02cSkeleton 1.55s ease-in-out infinite; }
@keyframes p02cSkeleton { from { background-position: 140% 0; } to { background-position: -60% 0; } }
.p02c-sk-row { display: flex; align-items: center; gap: 12px; }
.p02c-sk-icon { width: 44px; height: 44px; flex-shrink: 0; border-radius: 14px; background: var(--ops-subtle); }
.p02c-sk-stack { display: grid; flex: 1; gap: 9px; }
.p02c-sk-actions { display: flex; gap: 8px; margin-top: 20px; }
.p02c-sk-pill { height: 34px; border-radius: 9px; background: var(--ops-subtle); }
.p02c-sk-pill:first-child { width: 46%; }
.p02c-sk-pill:nth-child(2) { width: 24%; }
.p02c-sk-pill:nth-child(3) { width: 18%; }
.p02c-sk-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px; margin-top: 18px; }
.p02c-sk-tile { height: 50px; border-radius: 9px; background: var(--ops-subtle); }

@media (max-width: 1000px) {
  html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main:has(.p02c-page) { padding: 14px 28px 20px !important; }
  .p02c-welcome { padding: 16px 18px 14px; }
  .p02c-title { font-size: 20px; line-height: 1.32; }
  .p02c-desc { font-size: 12px; line-height: 1.55; }
  .p02c-kicker { font-size: 10.5px; }
  .p02c-banner { margin-top: 10px; padding: 8px 9px; }
  .p02c-banner-title { font-size: 12px; }
  .p02c-banner-desc { font-size: 11px; line-height: 1.45; }
  .p02c-actions { margin-top: 10px; }
  .p02c-btn { height: 34px; }
  .p02c-promises { margin-top: 10px; padding-top: 9px; }
  .p02c-promises li { font-size: 10.5px; line-height: 1.4; }
  .p02c-demo { padding: 14px 14px 12px; }
  .p02c-demo-head p { font-size: 10.5px; }
  .p02c-platforms { gap: 6px; margin-top: 9px; }
  .p02c-platform { padding: 6px 7px; }
  .p02c-counts { gap: 6px; margin-top: 9px; }
  .p02c-count { padding: 6px 7px 5px; }
  .p02c-stage { gap: 8px; padding: 8px 0 2px; }
  .p02c-stage-foot { display: none; }
  .p02c-context { min-height: 24px; }
}
@media (max-width: 900px) {
  html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main:has(.p02c-page) { padding: 14px 24px 20px !important; }
  .p02c-grid, .p02c-loading-grid { grid-template-columns: minmax(0, 1fr); gap: 12px; max-width: 860px; }
  .p02c-welcome { padding: 17px 19px 16px; }
  .p02c-title { font-size: 20px; }
  .p02c-desc { font-size: 12.5px; line-height: 1.65; }
  .p02c-actions { gap: 6px; margin-top: 12px; }
  .p02c-btn { height: 35px; font-size: 12px; }
  .p02c-promises { gap: 6px 8px; margin-top: 11px; padding-top: 10px; }
  .p02c-promises li { font-size: 11px; }
  .p02c-demo { padding: 13px 15px 12px; }
  .p02c-demo-head p { display: none; }
  .p02c-platforms { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin-top: 9px; }
  .p02c-platform { padding: 5px 7px; }
  .p02c-platform-icon { width: 22px; height: 22px; border-radius: 7px; }
  .p02c-platform-copy strong { font-size: 11.5px; }
  .p02c-platform-copy span { display: none; }
  .p02c-platform .p02c-badge { display: none; }
  .p02c-counts { grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 5px; margin-top: 9px; }
  .p02c-count { padding: 6px 6px 5px; }
  .p02c-count-num { font-size: 15px; }
  .p02c-count-label { font-size: 9.5px; }
  .p02c-details { margin-top: 8px; padding-top: 7px; }
  .p02c-demo-foot { padding-top: 7px; }
  .p02c-skeleton-card, .p02c-skeleton-aside { min-height: 190px; }
  .p02c-skeleton-aside { display: none; }
}
@media (max-width: 720px) {
  html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main:has(.p02c-page) { padding: 12px 16px 16px !important; }
  .p02c-crumb-route { display: none; }
  .p02c-title { font-size: 18.5px; }
  .p02c-desc { font-size: 12px; }
  .p02c-actions { flex-direction: column; align-items: stretch; }
  .p02c-btn { width: 100%; justify-content: flex-start; padding-left: 12px; }
  .p02c-primary { min-width: 0; justify-content: center; }
  .p02c-bind-hint { display: none; }
  .p02c-promises { grid-template-columns: minmax(0, 1fr); }
  .p02c-counts { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .p02c-details, .p02c-demo-foot { display: none; }
  .p02c-context-meta .p02c-badge:first-child { display: none; }
}
html[data-theme='dark'] .p02c-welcome { box-shadow: 0 1px 0 rgba(255, 255, 255, 0.04), 0 14px 34px -22px rgba(0, 0, 0, 0.55); }
html[data-theme='dark'] .p02c-primary { color: var(--ops-canvas); box-shadow: 0 6px 14px rgba(0, 0, 0, 0.3); }
html[data-theme='dark'] .p02c-spinner { border-color: rgba(20, 26, 38, 0.3); border-top-color: var(--ops-canvas); }
html[data-palette='atelier'] .p02c-primary { color: #FFFDF8; }
@media (prefers-reduced-motion: reduce) {
  .p02c-spinner, .p02c-sk-line, .p02c-demo.is-busy .p02c-count { animation: none; }
  .p02c-btn, .p02c-btn-arrow { transition: none; }
}
`

const P02C_DEMO_COUNTS = [
  ['accounts', '示例账号', '2'],
  ['profiles', '定位档案', '2'],
  ['samples', '风格样本', '4'],
  ['topics', '选题', '4'],
  ['materials', '素材', '8'],
  ['drafts', '草稿', '2'],
] as const


/** 首启 3 步卡是否展示：示例账号、未配模型或还没有作品时提示；用户手动收起后保持安静。 */
export function isOnboardingGuideVisible({ isDemo, modelReady, totalWorks, dismissed }: {
  isDemo: boolean
  modelReady: boolean
  totalWorks: number
  dismissed: boolean
}): boolean {
  if (dismissed) return false
  return isDemo || !modelReady || totalWorks === 0
}

/** 在公众号示例与小红书示例之间互切：返回另一个仍在使用的示例账号。 */
export function pickPeerDemoAccount(accounts: Account[] | undefined, currentAccountId: string): Account | undefined {
  return (accounts ?? []).find((account) => account.is_demo && account.status === 'active' && account.id !== currentAccountId)
}

/** 工作区里是否已有真实活跃账号（用于第 3 步“已绑定真实账号”和清空后的落点）。 */
export function hasRealActiveAccount(accounts: Account[] | undefined): boolean {
  return (accounts ?? []).some((account) => account.status === 'active' && !account.is_demo)
}

/** 创建双平台示例工作区并落到公众号示例账号。所有入口共用同一 POST /demo 契约。 */
export function useEnterDemoWorkspace() {
  const nav = useNavigate()
  const inv = useInvalidate()
  const { data: me } = useMe()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const enter = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await post<DemoCreateResult>('/demo')
      await inv(['accounts'])
      rememberAccount(res.account_id, me?.user_id ?? me?.username, me?.workspace.id)
      toast.success('示例工作区已创建，可以开始试写了')
      nav(`/a/${res.account_id}`)
    } catch (e) {
      setError(errorMessage(e))
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return { enter, busy, error }
}

/** 一键清空示例账号与示例稿件；只影响 is_demo 数据，清完优先落到真实账号。 */
export function useClearDemoWorkspace() {
  const nav = useNavigate()
  const inv = useInvalidate()
  const { data: me } = useMe()
  const { data: accounts } = useAccounts()
  const [busy, setBusy] = useState(false)
  const clear = async (): Promise<boolean> => {
    const confirmed = await confirm({
      title: '清空所有示例账号与示例稿件？',
      desc: '会删除所有示例账号、示例选题、示例素材与示例稿件，不影响你后续自己新建的真实账号和作品。',
      confirmText: '清空示例数据',
      danger: true,
    })
    if (!confirmed) return false
    setBusy(true)
    try {
      await del('/demo')
      const list = accounts ?? []
      for (const account of list) {
        if (account.is_demo) forgetAccount(account.id, me?.user_id ?? me?.username, me?.workspace.id)
      }
      await inv(['accounts'])
      toast.success('示例账号与示例稿件已清空')
      const real = list.find((account) => account.status === 'active' && !account.is_demo)
      if (real) {
        rememberAccount(real.id, me?.user_id ?? me?.username, me?.workspace.id)
        nav(`/a/${real.id}`)
      } else {
        nav('/')
      }
      return true
    } catch (e) {
      toast.error(errorMessage(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { clear, busy }
}

/** 示例徽标：工作台标题与账号摘要共用，确保演示号在任何页面一眼可辨。 */
export function DemoBadge() {
  return <span data-testid="demo-account-badge" className="shrink-0"><Badge tone="gamboge">示例</Badge></span>
}

/** 零活跃账号时的欢迎页：不强制跳设置，直接给出示例体验/绑定真实账号两条路。 */
function coldStartRoleLabel(role?: string) {
  if (role === 'owner') return '所有者'
  if (role === 'viewer') return '成员 · 查看者'
  if (role === 'editor') return '成员 · 编辑者'
  return '成员'
}

function ColdStartContext({ roleLabel, loading = false }: { roleLabel: string; loading?: boolean }) {
  return (
    <div className="p02c-context">
      <div className="p02c-crumb">
        <span className="p02c-crumb-brand">灵感空间</span>
        <span className="p02c-crumb-sep">/</span>
        <span className="p02c-crumb-route">开始 · 零活跃账号</span>
        <span className={cn('p02c-badge', 'is-neutral')}>根路由 /</span>
      </div>
      <div className="p02c-context-meta">
        <span className={cn('p02c-badge', 'is-accent')} data-testid="cold-start-context-role">{roleLabel}</span>
        <span className={cn('p02c-badge', 'is-neutral')} data-testid="cold-start-context-active">{loading ? '正在加载账号' : '0 个活跃账号'}</span>
      </div>
    </div>
  )
}

/** 首屏加载骨架：仅根路由 Home 的加载分支使用，不改变全局 PageLoading。 */
export function ColdStartLoading() {
  const { data: me } = useMe()
  return (
    <div className="p02c-page" data-testid="cold-start-page" aria-busy="true">
      <style>{P02C_CSS}</style>
      <ColdStartContext roleLabel={me ? coldStartRoleLabel(me.role) : '正在加载'} loading />
      <section className="p02c-loading" data-testid="cold-start-loading" aria-label="正在加载工作区与账号状态">
        <div className="p02c-loading-status"><span className="p02c-spinner" aria-hidden="true" /><span>正在加载工作区与账号状态…</span></div>
        <div className="p02c-loading-grid">
          <div className="p02c-skeleton-card">
            <div className="p02c-sk-row">
              <span className="p02c-sk-icon" />
              <div className="p02c-sk-stack">
                <span className="p02c-sk-line" style={{ width: '34%' }} />
                <span className="p02c-sk-line" style={{ width: '92%', height: 18 }} />
                <span className="p02c-sk-line" style={{ width: '76%' }} />
                <span className="p02c-sk-line" style={{ width: '60%' }} />
              </div>
            </div>
            <div className="p02c-sk-actions"><span className="p02c-sk-pill" /><span className="p02c-sk-pill" /><span className="p02c-sk-pill" /></div>
            <div className="p02c-sk-grid"><span className="p02c-sk-tile" /><span className="p02c-sk-tile" /><span className="p02c-sk-tile" /></div>
          </div>
          <div className="p02c-skeleton-aside">
            <span className="p02c-sk-line" style={{ width: '52%' }} />
            <div className="p02c-sk-stack" style={{ marginTop: 16 }}><span className="p02c-sk-line" /><span className="p02c-sk-line" /><span className="p02c-sk-line" style={{ width: '70%' }} /></div>
            <div className="p02c-sk-grid">{[0, 1, 2, 3, 4, 5].map((i) => <span className="p02c-sk-tile" key={i} />)}</div>
          </div>
        </div>
      </section>
    </div>
  )
}

export function ColdStartWelcome() {
  const { data: me } = useMe()
  const nav = useNavigate()
  const desktop = isElectronDesktop(navigator.userAgent)
  const owner = me?.role === 'owner'
  const roleLabel = coldStartRoleLabel(me?.role)
  const { enter, busy, error } = useEnterDemoWorkspace()
  const kicker = owner
    ? busy ? '示例体验 · 正在创建示例工作区' : '示例体验 · 无需绑定平台账号'
    : '工作区协作 · 等待所有者开启'
  const demoSub = busy
    ? '正在创建 2 个平台示例'
    : owner ? '2 个平台示例 · 演示数据' : '2 个平台示例 · 需所有者开启'
  const demoBadge = busy ? '准备中' : owner ? '导入后包含' : '需所有者开启'
  return (
    <div className="p02c-page" data-testid="cold-start-page" data-role={owner ? 'owner' : 'member'} aria-busy={busy || undefined}>
      <style>{P02C_CSS}</style>
      <ColdStartContext roleLabel={roleLabel} />

      <section className="p02c-stage" data-testid="cold-start-stage">
        <div className="p02c-grid">
          <article className="p02c-welcome" data-testid="cold-start-welcome" aria-labelledby="p02c-title">
            <div className="p02c-welcome-hero">
              <div className="p02c-icon" aria-hidden="true"><Sparkles /></div>
              <div className="p02c-hero-copy">
                <div className={cn('p02c-kicker', !owner && 'is-member')}>
                  <span className="p02c-kicker-dot" />
                  <span>{kicker}</span>
                </div>
                <h1 className="p02c-title" id="p02c-title">先不用绑定平台账号，也能完整走一遍写作流程</h1>
                <p className="p02c-desc">示例工作区里有 1 个公众号示例 + 1 个小红书示例，带着定位档案、风格样本、选题、素材和草稿。可以体验快写、检查、预览与复盘，但不会写入任何真实平台。</p>
              </div>
            </div>

            {busy && (
              <div className="p02c-banner" data-testid="cold-start-state-banner" role="status">
                <span className="p02c-banner-ico" aria-hidden="true"><Info /></span>
                <span className="p02c-banner-copy">
                  <strong className="p02c-banner-title">正在创建示例工作区</strong>
                  <span className="p02c-banner-desc">正在创建 2 个示例账号与配套内容：定位档案、风格样本、选题、素材和草稿。请稍候。</span>
                </span>
              </div>
            )}

            {!busy && error && (
              <div className="p02c-banner is-danger" data-testid="cold-start-error-banner" role="alert">
                <span className="p02c-banner-ico" aria-hidden="true"><AlertCircle /></span>
                <span className="p02c-banner-copy">
                  <strong className="p02c-banner-title">示例工作区创建失败</strong>
                  <span className="p02c-banner-desc">{error.replace(/[。.!！?？]$/, '')}。示例工作区未创建，不会产生任何示例数据。请检查连接后重试。</span>
                </span>
              </div>
            )}

            {owner ? (
              <>
                <div className="p02c-actions" data-testid="cold-start-owner-actions">
                  <button
                    type="button"
                    className="p02c-btn p02c-primary"
                    data-testid="cold-start-enter-demo"
                    disabled={busy}
                    aria-disabled={busy || undefined}
                    title={busy ? '正在创建示例工作区，请稍候' : undefined}
                    onClick={() => void enter()}
                  >
                    {busy ? <span className="p02c-spinner" aria-hidden="true" /> : <span className="p02c-btn-ico" aria-hidden="true"><Sparkles /></span>}
                    <span className="p02c-btn-label">先用示例账号体验 5 分钟写作（无需绑定真实号）</span>
                    {!busy && <span className="p02c-btn-arrow" aria-hidden="true"><ArrowRight /></span>}
                  </button>
                  <button type="button" className="p02c-btn p02c-secondary" data-testid="cold-start-bind-account" onClick={() => {
                    if (desktop) window.dispatchEvent(new Event(DESKTOP_ACCOUNT_SWITCHER_REQUEST))
                    else nav('/settings/accounts?new=1')
                  }}>
                    <UserPlus aria-hidden="true" />
                    绑定我的真实账号
                  </button>
                  <button type="button" className="p02c-btn p02c-ghost" data-testid="cold-start-open-agent" onClick={() => nav('/agent')}>
                    <Bot aria-hidden="true" />
                    先打开 AI 对话
                  </button>
                </div>
                <p className="p02c-bind-hint" data-testid="cold-start-bind-hint">
                  <Info aria-hidden="true" />
                  <span>{desktop ? '桌面端：点击后打开账号切换器添加真实账号；本页不会要求平台登录。' : '网页端：点击后打开 /settings/accounts?new=1；平台登录由账号设置页处理。'}</span>
                </p>
                <ul className="p02c-promises" data-testid="cold-start-owner-promises">
                  <li><span className="p02c-check" aria-hidden="true"><CheckCircle2 /></span><span>示例账号随时可一键清空</span></li>
                  <li><span className="p02c-check" aria-hidden="true"><CheckCircle2 /></span><span>示例数据不会写入真实平台</span></li>
                  <li><span className="p02c-check" aria-hidden="true"><CheckCircle2 /></span><span>不影响你自己新建的真实账号与作品</span></li>
                </ul>
              </>
            ) : (
              <>
                <div className="p02c-actions" data-testid="cold-start-member-actions">
                  <button type="button" className="p02c-btn p02c-primary" data-testid="cold-start-open-agent-member" onClick={() => nav('/agent')}>
                    <span className="p02c-btn-ico" aria-hidden="true"><Bot /></span>
                    <span className="p02c-btn-label">先打开 AI 对话</span>
                    <span className="p02c-btn-arrow" aria-hidden="true"><ArrowRight /></span>
                  </button>
                  <button type="button" className="p02c-btn p02c-secondary" data-testid="cold-start-open-members" onClick={() => nav('/settings/members')}>
                    <Users aria-hidden="true" />
                    查看工作区成员
                  </button>
                </div>
                <p className="p02c-member-notice" data-testid="cold-start-member-notice">
                  <span className="p02c-member-ico" aria-hidden="true"><Users /></span>
                  <span className="p02c-member-copy"><b>当前工作区还没有真实平台账号。</b>请联系工作区所有者添加真实账号，或由所有者开启示例体验。<span className="p02c-badge is-confirm">需所有者开启</span></span>
                </p>
              </>
            )}
          </article>

          <aside className={cn('p02c-demo', busy && 'is-busy', !owner && 'is-locked')} data-testid="cold-start-demo-summary" aria-labelledby="p02c-demo-title">
            <div className="p02c-demo-head">
              <div>
                <h2 id="p02c-demo-title">示例工作区里有什么</h2>
                <p>{demoSub}</p>
              </div>
              <span className={cn('p02c-badge', busy ? 'is-muted' : 'is-confirm')} data-testid="cold-start-demo-state">{demoBadge}</span>
            </div>
            <div className="p02c-platforms">
              <div className="p02c-platform">
                <span className="p02c-platform-icon is-wechat" aria-hidden="true">公</span>
                <span className="p02c-platform-copy"><strong>公众号示例</strong><span>示例 · 职场成长笔记 · 长图文</span></span>
                <span className="p02c-badge is-wechat">{busy ? '准备中' : '示例'}</span>
              </div>
              <div className="p02c-platform">
                <span className="p02c-platform-icon is-xhs" aria-hidden="true">红</span>
                <span className="p02c-platform-copy"><strong>小红书示例</strong><span>示例 · 效率工具手账 · 图文笔记</span></span>
                <span className="p02c-badge is-xhs">{busy ? '准备中' : '示例'}</span>
              </div>
            </div>
            <div className="p02c-counts" data-testid="cold-start-demo-counts">
              {P02C_DEMO_COUNTS.map(([key, label, value]) => (
                <div className="p02c-count" key={key}>
                  <span className="p02c-count-num" data-count={key}>{busy ? '…' : value}</span>
                  <span className="p02c-count-label">{label}</span>
                </div>
              ))}
            </div>
            <details className="p02c-details" data-testid="cold-start-demo-details">
              <summary>查看示例内容明细<span className="p02c-details-chevron" aria-hidden="true"><ChevronDown /></span></summary>
              <div className="p02c-details-body">
                <div className="p02c-detail-group">
                  <h3>公众号示例 · 示例 · 职场成长笔记</h3>
                  <p><b>定位</b> 职场成长 / 效率方法 / 沟通</p>
                  <p><b>风格样本</b> 2 篇 · 《我用一张表管住了一周的会议》《写周报之前，先问自己三个问题》</p>
                  <p><b>素材</b> 5 条 · 经历 / 观点 / 案例 / 数据</p>
                  <p><b>草稿</b> 开会前，先想好散会时要带走什么</p>
                  <p><b>选题</b> 写给新人的第一份周报模板 · 开会前，先想清楚这三件事</p>
                </div>
                <div className="p02c-detail-group">
                  <h3>小红书示例 · 示例 · 效率工具手账</h3>
                  <p><b>定位</b> 效率工具 / 时间管理 / 自我提升</p>
                  <p><b>风格样本</b> 2 篇 · 《我的桌面只留三样东西》《通勤 20 分钟能做完的三件小事》</p>
                  <p><b>素材</b> 3 条 · 经历 / 观点</p>
                  <p><b>草稿</b> 3 个让早晨更顺手的桌面小习惯</p>
                  <p><b>选题</b> 3 个让早晨更顺手的桌面小习惯 · 我用了两周的待办清单模板</p>
                </div>
                <div className="p02c-detail-group p02c-detail-note">以上均为 POST /demo 生成的演示数据；未导入前不写入工作区，也不写入任何真实平台。</div>
              </div>
            </details>
            <p className="p02c-demo-foot">{busy ? '创建完成后会在这里显示示例内容摘要。' : owner ? '以上为导入后会生成的演示数据；未导入前不写入工作区，也不会写入真实平台。' : '示例体验由所有者开启；成员可先打开 AI 对话，或查看工作区成员。'}</p>
            {!owner && (
              <div className="p02c-locked-strip" data-testid="cold-start-demo-locked">
                <LockKeyhole aria-hidden="true" />
                成员暂不可进入示例；请工作区所有者添加真实账号或开启示例体验。
              </div>
            )}
          </aside>
        </div>

        <div className="p02c-stage-foot">
          <ShieldCheck aria-hidden="true" />
          <span>示例数据只在当前工作区生效 · 不会写入任何真实平台</span>
        </div>
      </section>
    </div>
  )
}

/** 工作台顶部固定提示条：仅示例账号出现，含互切与 owner 一键清空。 */
export function DemoModeBanner({ account }: { account: Account }) {
  const nav = useNavigate()
  const { data: accounts } = useAccounts()
  const { data: me } = useMe()
  const { clear, busy } = useClearDemoWorkspace()
  if (!account.is_demo) return null
  const peer = pickPeerDemoAccount(accounts, account.id)
  const owner = me?.role === 'owner'
  return (
    <Notice tone="gamboge" className="mb-5" data-testid="demo-mode-banner" icon={<Sparkles className="size-4" aria-hidden="true" />}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <strong className="font-semibold">当前处于示例体验模式 · 不可对外推送 · 随时可一键清空</strong>
        {peer && (
          <button type="button" className="cursor-pointer text-[12.5px] font-medium underline underline-offset-2"
            onClick={() => {
              rememberAccount(peer.id, me?.user_id ?? me?.username, me?.workspace.id)
              nav(`/a/${peer.id}`)
            }}>
            切到{platformLabel[peer.platform]}示例
          </button>
        )}
        {owner && <Button size="sm" variant="ghost" data-testid="demo-clear-button" loading={busy} onClick={() => void clear()}>清空所有示例账号与示例稿件</Button>}
      </div>
    </Notice>
  )
}

/** 3 步首启卡：模型 → 试写 → 绑定真实账号并清空示例；收起状态按账号记入 localStorage。 */
export function OnboardingStepsCard({ account, modelReady, totalWorks, sampleWorkId, onCreateWork }: {
  account: Account
  modelReady: boolean
  totalWorks: number
  sampleWorkId?: string
  onCreateWork: () => void
}) {
  const nav = useNavigate()
  const { data: accounts } = useAccounts()
  const { data: me } = useMe()
  const { clear, busy } = useClearDemoWorkspace()
  const storageKey = `ops.onboarding.3steps.v1:${account.id}`
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(storageKey) === '1' } catch { return false }
  })
  useEffect(() => {
    try { setDismissed(localStorage.getItem(storageKey) === '1') } catch { setDismissed(false) }
  }, [storageKey])
  if (!isOnboardingGuideVisible({ isDemo: !!account.is_demo, modelReady, totalWorks, dismissed })) return null
  const realBound = hasRealActiveAccount(accounts)
  const hasDemo = (accounts ?? []).some((item) => item.is_demo)
  const bind = (platform: 'wechat_mp' | 'xhs') => {
    if (isElectronDesktop(navigator.userAgent)) {
      window.dispatchEvent(new CustomEvent(DESKTOP_ACCOUNT_CREATE_REQUEST, { detail: { platform } }))
    } else {
      nav(`/settings/accounts?new=1&platform=${platform}`)
    }
  }
  const dismiss = () => {
    setDismissed(true)
    try { localStorage.setItem(storageKey, '1') } catch { /* 本机存储不可用时只影响本次收起 */ }
  }
  const step = 'flex items-start gap-3 rounded-lg border border-mist-200 bg-white px-3.5 py-3'
  return (
    <Card className="mb-5" data-testid="onboarding-3-steps">
      <div className="flex items-center gap-2 border-b border-mist-100 px-4 py-3">
        <Lightbulb className="size-4 text-ink-600" aria-hidden="true" />
        <h2 className="text-[13.5px] font-semibold text-mist-900">3 步开始写作</h2>
        <span className="text-[12px] text-mist-400">不需要先绑定平台账号</span>
        <button type="button" aria-label="收起首启引导" title="收起首启引导" onClick={dismiss}
          className="ml-auto cursor-pointer rounded p-1 text-mist-400 transition hover:bg-mist-100 hover:text-mist-700">
          <X className="size-3.5" />
        </button>
      </div>
      <div className="grid gap-2 p-4 sm:grid-cols-3">
        <div className={step}>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink-50 text-[12px] font-bold text-ink-700">1</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-mist-900"><Cpu className="size-3.5 text-mist-400" aria-hidden="true" />配好 1 个真实 AI 模型</div>
            <div className="mt-2">
              {modelReady ? <Badge tone="green">已就绪</Badge> : <Link to="/settings/models"><Button size="sm" variant="secondary">去配置</Button></Link>}
            </div>
          </div>
        </div>
        <div className={step}>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink-50 text-[12px] font-bold text-ink-700">2</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-mist-900"><Lightbulb className="size-3.5 text-mist-400" aria-hidden="true" />试写 1 篇稿子</div>
            <div className="mt-2">
              {sampleWorkId
                ? <Link to={`/works/${sampleWorkId}`}><Button size="sm" variant="secondary">打开示例稿试写 <ArrowRight className="size-3.5" /></Button></Link>
                : <Button size="sm" variant="secondary" onClick={onCreateWork}>新建试写</Button>}
            </div>
          </div>
        </div>
        <div className={step}>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink-50 text-[12px] font-bold text-ink-700">3</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-mist-900"><UserPlus className="size-3.5 text-mist-400" aria-hidden="true" />绑定真实账号并清空示例</div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {realBound
                ? <Badge tone="green">已绑定真实账号</Badge>
                : me?.role === 'owner'
                  ? <>
                    <Button size="sm" variant="secondary" onClick={() => bind('wechat_mp')}>绑定公众号</Button>
                    <Button size="sm" variant="secondary" onClick={() => bind('xhs')}>绑定小红书</Button>
                  </>
                  : <span className="text-[12px] text-mist-500">请联系工作区所有者绑定真实账号</span>
              }
              {hasDemo && me?.role === 'owner' && <Button size="sm" variant="ghost" loading={busy} onClick={() => void clear()}>一键清空示例</Button>}
            </div>
          </div>
        </div>
      </div>
    </Card>
  )
}

/** 兼容旧入口的轻量示例导入行：真实账号工作区可在折叠区导入示例。 */
export function DemoImportRow({ className }: { className?: string }) {
  const { data: accounts } = useAccounts()
  const { data: me } = useMe()
  const { enter, busy } = useEnterDemoWorkspace()
  if (me?.role !== 'owner' || (accounts ?? []).some((item) => item.is_demo)) return null
  return (
    <button type="button" disabled={busy} onClick={() => void enter()}
      className={cn('flex w-full cursor-pointer items-center gap-3 rounded-xl border border-dashed border-mist-300 px-5 py-3 text-left text-[13px] text-mist-600 transition hover:border-ink-300 hover:bg-ink-50/40 disabled:opacity-45', className)}>
      <Sparkles className="size-4 text-gamboge-500" aria-hidden="true" />
      <span className="flex-1">想先看看完整流程？导入双平台示例账号（含档案、风格样本、素材、选题和一篇作品），随时可一键清除。</span>
      <ArrowRight className="size-4 text-mist-400" aria-hidden="true" />
    </button>
  )
}
