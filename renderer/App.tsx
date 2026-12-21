import { useQuery } from '@tanstack/react-query'
import { ShieldCheck } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { PageSkeleton } from './components/error-boundary'
import { ColdStartLoading, ColdStartWelcome } from './components/demo-onboarding'
import { Button, Card, PageLoading, Spinner } from './components/ui'
import { ApiError, errorMessage, get } from './lib/api'
import { DESKTOP_ACCOUNT_SWITCHER_REQUEST } from './lib/desktop-settings'
import { isElectronDesktop } from './lib/desktop-presentation.js'
import { setRecentOwner } from './lib/recent'
import { rememberedAccount, rememberAccount, useAccounts, useCurrentAccountSelection, useMe } from './lib/session'
import DesktopSettingsHost from './layout/DesktopSettingsHost'

const gateCss = `
html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main .desktop-page-frame:has(> .desktop-account-status-gate) {
  padding: 28px 48px 30px;
}
.desktop-account-status-gate {
  --ops-warn: var(--ops-confirm);
  --ops-warn-soft: var(--ops-confirm-soft);
  --gate-shadow: 0 0 0 1px rgb(15 23 42 / 0.045), 0 2px 6px -1px rgb(15 23 42 / 0.035), 0 8px 20px rgb(15 23 42 / 0.04);
  width: 100%;
}
html[data-theme='dark'] .desktop-account-status-gate {
  --gate-shadow: 0 0 0 1px rgb(255 255 255 / 0.08);
}
html[data-palette='atelier'] .desktop-account-status-gate {
  --gate-shadow: 0 0 0 1px rgb(48 40 30 / 0.05), 0 2px 6px -1px rgb(48 40 30 / 0.035), 0 8px 20px rgb(48 40 30 / 0.04);
}
.desktop-account-status-gate .gate-card {
  --gate-tone: var(--ops-muted);
  --gate-tone-soft: var(--ops-subtle);
  width: 100%;
  max-width: 576px;
  margin: 32px auto 0;
  padding: 24px;
  display: grid;
  gap: 12px;
  position: relative;
  overflow: hidden;
  border: 1px solid var(--ops-border);
  border-radius: 16px;
  background: var(--ops-surface);
  box-shadow: var(--gate-shadow);
  color: var(--ops-text);
}
.desktop-account-status-gate .gate-card > :not([hidden]) ~ :not([hidden]) { margin-top: 0; }
.desktop-account-status-gate .gate-card::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 3px;
  background: var(--gate-tone);
}
.desktop-account-status-gate .gate-card[data-gate-state='unavailable'] {
  --gate-tone: var(--ops-muted);
  --gate-tone-soft: var(--ops-subtle);
  background: linear-gradient(180deg, color-mix(in srgb, var(--ops-subtle) 56%, var(--ops-surface)), var(--ops-surface) 44%);
}
.desktop-account-status-gate .gate-card[data-gate-state='disabled'] {
  --gate-tone: var(--ops-warn);
  --gate-tone-soft: var(--ops-warn-soft);
  border-color: color-mix(in srgb, var(--ops-warn) 26%, var(--ops-border));
  background: linear-gradient(180deg, color-mix(in srgb, var(--ops-warn-soft) 74%, var(--ops-surface)), var(--ops-surface) 52%);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ops-warn) 7%, transparent), var(--gate-shadow);
}
.desktop-account-status-gate .gate-card__title {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0;
  color: var(--ops-text);
  font-size: 18px;
  line-height: 28px;
  font-weight: 600;
  letter-spacing: -0.012em;
}
.desktop-account-status-gate .gate-card__title::before {
  content: '';
  width: 7px;
  height: 7px;
  flex: 0 0 7px;
  border-radius: 999px;
  background: var(--gate-tone);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--gate-tone-soft) 76%, transparent);
}
.desktop-account-status-gate .gate-card__body {
  margin: 0;
  color: var(--ops-muted);
  font-size: 13px;
  line-height: 1.625;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.desktop-account-status-gate .gate-card__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 0;
}
.desktop-account-status-gate .gate-card .gate-cta {
  min-height: 34px;
  height: 34px;
  padding: 0 13px;
  border-radius: 9px;
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 600;
  background: var(--ops-primary);
  color: #fff;
  box-shadow: none;
  gap: 6px;
  transition: transform 0.12s ease, background-color 0.14s ease, opacity 0.14s ease;
}
.desktop-account-status-gate .gate-card .gate-cta:hover:not(:disabled) { background: var(--ops-primary-hover); }
.desktop-account-status-gate .gate-card .gate-cta:active:not(:disabled) { transform: scale(0.985); }
.desktop-account-status-gate .gate-card .gate-cta:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--ops-accent) 58%, transparent);
  outline-offset: 2px;
}
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] {
  display: grid;
  gap: 24px;
  width: 100%;
  padding-top: 2px;
}
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div:first-child {
  display: grid;
  gap: 8px;
}
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div:first-child > * + * { margin-top: 0; }
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div.grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div.grid > div {
  display: grid;
  gap: 12px;
  min-height: 84px;
  padding: 16px;
  border: 1px solid var(--ops-border);
  border-radius: 12px;
  background: var(--ops-surface);
  box-shadow: none;
}
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div.grid > div > * + * { margin-top: 0; }
.desktop-account-status-gate .gate-loading-host [aria-busy='true'] .animate-pulse {
  background: color-mix(in srgb, var(--ops-muted) 13%, var(--ops-subtle));
  border-radius: 6px;
  animation: gateSkeletonPulse 1.7s ease-in-out infinite;
}
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div:first-child > div:nth-child(1) { width: 176px; height: 28px; max-width: 100%; }
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div:first-child > div:nth-child(2) { width: 288px; height: 16px; max-width: 100%; }
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div:nth-child(2) { width: 320px; height: 36px; max-width: 100%; }
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div.grid > div > div:nth-child(1) { width: 75%; height: 16px; }
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div.grid > div > div:nth-child(2) { width: 100%; height: 12px; }
.desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div.grid > div > div:nth-child(3) { width: 66%; height: 12px; }
@keyframes gateSkeletonPulse {
  0%, 100% { opacity: 0.62; }
  50% { opacity: 1; }
}
@media (max-width: 1100px) {
  html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main .desktop-page-frame:has(> .desktop-account-status-gate) { padding: 28px 40px 30px; }
}
@media (max-width: 1279px) {
  .desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div.grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 900px) {
  html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main .desktop-page-frame:has(> .desktop-account-status-gate) { padding: 24px 18px 30px; }
  .desktop-account-status-gate .gate-card { margin-top: 28px; padding: 22px; }
}
@media (max-width: 720px) {
  .desktop-account-status-gate .gate-loading-host > div[aria-busy='true'] > div.grid { grid-template-columns: minmax(0, 1fr); }
  .desktop-account-status-gate .gate-card { padding: 20px; }
  .desktop-account-status-gate .gate-card__title { font-size: 17px; }
}
@media (prefers-reduced-motion: reduce) {
  .desktop-account-status-gate .gate-loading-host [aria-busy='true'] .animate-pulse { animation: none; }
}
`

const g02Css = `
.g02-auth-stage {
  --g02-auth-shadow: 0 0 0 1px color-mix(in srgb, var(--ops-text) 3%, transparent), 0 26px 74px -34px color-mix(in srgb, var(--ops-primary) 28%, transparent), var(--shadow-card);
  position: relative;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--ops-canvas);
  color: var(--ops-text);
}
.g02-auth-loading {
  display: flex;
  height: 100%;
  min-height: 0;
  align-items: center;
  justify-content: center;
  background: var(--ops-canvas);
}
.g02-auth-canvas {
  position: relative;
  display: grid;
  height: 100%;
  min-height: 0;
  place-items: center;
  overflow: hidden;
  padding: 40px;
  isolation: isolate;
  background: var(--ops-canvas);
}
.g02-auth-canvas::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -3;
  pointer-events: none;
  background-image:
    linear-gradient(to right, color-mix(in srgb, var(--ops-border) 78%, transparent) 1px, transparent 1px),
    linear-gradient(to bottom, color-mix(in srgb, var(--ops-border) 78%, transparent) 1px, transparent 1px);
  background-size: 46px 46px;
  opacity: .33;
  mask-image: radial-gradient(ellipse 72% 66% at 50% 48%, rgba(0, 0, 0, .88), transparent 84%);
  -webkit-mask-image: radial-gradient(ellipse 72% 66% at 50% 48%, rgba(0, 0, 0, .88), transparent 84%);
}
.g02-auth-canvas::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -2;
  pointer-events: none;
  background:
    radial-gradient(500px 320px at 50% 45%, color-mix(in srgb, var(--ops-surface) 86%, transparent), transparent 76%),
    radial-gradient(640px 360px at 50% 115%, color-mix(in srgb, var(--ops-accent-soft) 36%, transparent), transparent 72%);
}
.g02-auth-glow {
  position: absolute;
  z-index: -1;
  width: min(780px, 72vw);
  height: min(420px, 45vw);
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  pointer-events: none;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--ops-surface) 68%, transparent), transparent 100%);
  filter: blur(2px);
}
.g02-auth-orbit {
  position: absolute;
  z-index: -1;
  border-radius: 50%;
  pointer-events: none;
  border: 1px solid color-mix(in srgb, var(--ops-border) 84%, transparent);
  opacity: .66;
}
.g02-auth-orbit::before,
.g02-auth-orbit::after {
  content: '';
  position: absolute;
  inset: -1px;
  border: 1px solid color-mix(in srgb, var(--ops-border) 62%, transparent);
  border-radius: inherit;
}
.g02-auth-orbit--one { width: 720px; height: 720px; right: -270px; top: -370px; }
.g02-auth-orbit--one::before { inset: 84px; }
.g02-auth-orbit--one::after { inset: 176px; }
.g02-auth-orbit--two { width: 520px; height: 520px; left: -270px; bottom: -320px; opacity: .48; }
.g02-auth-orbit--two::before { inset: 68px; }
.g02-auth-orbit--two::after { inset: 146px; }
.g02-auth-card {
  position: relative;
  z-index: 2;
  width: min(448px, 100%);
  padding: 26px;
  overflow: hidden;
  border: 1px solid var(--ops-border);
  border-radius: 18px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--ops-surface) 96%, var(--ops-accent-soft)), var(--ops-surface) 44%);
  color: var(--ops-text);
  box-shadow: var(--g02-auth-shadow);
}
.g02-auth-card::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 3px;
  background: linear-gradient(90deg, var(--ops-accent) 0, color-mix(in srgb, var(--ops-accent) 34%, transparent) 58%, transparent 100%);
}
.g02-auth-glyph {
  display: grid;
  width: 46px;
  height: 46px;
  margin-bottom: 17px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--ops-accent) 18%, var(--ops-border));
  border-radius: 14px;
  background: var(--ops-accent-soft);
  color: var(--ops-accent-ink);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--ops-surface) 75%, transparent);
}
.g02-auth-glyph svg { width: 24px; height: 24px; }
.g02-auth-title {
  margin: 0;
  color: var(--ops-text);
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -.018em;
  line-height: 1.38;
}
.g02-auth-message {
  margin: 10px 0 0;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--ops-border) 84%, transparent);
  border-radius: 11px;
  background: color-mix(in srgb, var(--ops-subtle) 76%, var(--ops-surface));
  color: var(--ops-muted);
  font-size: 13px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.g02-auth-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  margin-top: 20px;
}
.g02-auth-card .g02-auth-retry {
  width: auto;
  min-width: 106px;
  height: 37px;
  min-height: 37px;
  padding: 8px 16px;
  border-radius: 10px;
  font-size: 13px;
}
.g02-auth-busy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ops-muted);
  font-size: 12px;
  line-height: 1.4;
}
.g02-auth-busy::before {
  content: '';
  width: 4px;
  height: 4px;
  flex: 0 0 auto;
  border-radius: 999px;
  background: var(--ops-accent);
}
.g02-boundary-card {
  --ops-warn: var(--ops-confirm);
  --ops-warn-soft: var(--ops-confirm-soft);
  width: min(448px, calc(100% - 48px));
  max-width: 448px;
  margin: 64px auto 0;
  padding: 24px;
  border: 1px solid color-mix(in srgb, var(--ops-warn) 33%, var(--ops-border));
  border-radius: 16px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--ops-warn-soft) 66%, var(--ops-surface)), color-mix(in srgb, var(--ops-warn-soft) 42%, var(--ops-surface)));
  color: var(--ops-text);
  text-align: center;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ops-warn) 7%, transparent), 0 16px 38px -26px color-mix(in srgb, var(--ops-warn) 38%, transparent), var(--shadow-card);
}
.desktop-workspace-main:has(.g02-boundary-card) { position: relative; }
.desktop-workspace-main:has(.g02-boundary-card)::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background-image:
    linear-gradient(to right, color-mix(in srgb, var(--ops-border) 66%, transparent) 1px, transparent 1px),
    linear-gradient(to bottom, color-mix(in srgb, var(--ops-border) 66%, transparent) 1px, transparent 1px);
  background-size: 44px 44px;
  opacity: .22;
  mask-image: linear-gradient(to bottom, rgba(0, 0, 0, .9), transparent 70%);
  -webkit-mask-image: linear-gradient(to bottom, rgba(0, 0, 0, .9), transparent 70%);
}
.desktop-workspace-main:has(.g02-boundary-card)::after {
  content: '';
  position: absolute;
  z-index: 0;
  top: -90px;
  left: 50%;
  width: 720px;
  height: 360px;
  border-radius: 50%;
  pointer-events: none;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--ops-confirm-soft) 55%, transparent), transparent 100%);
  opacity: .7;
  transform: translateX(-50%);
}
.desktop-workspace-main:has(.g02-boundary-card) .g02-boundary-card { position: relative; z-index: 1; }
.g02-boundary-icon {
  display: block;
  width: 32px;
  height: 32px;
  margin: 0 auto 12px;
  color: var(--ops-warn);
}
.g02-boundary-title {
  margin: 0;
  color: var(--ops-text);
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -.012em;
  line-height: 1.45;
}
.g02-boundary-body {
  margin: 6px 0 0;
  color: var(--ops-muted);
  font-size: 13px;
  line-height: 1.65;
  text-wrap: balance;
}
.g02-boundary-error {
  display: block;
  max-width: 100%;
  margin: 8px auto 0;
  padding: 5px 7px;
  overflow-wrap: anywhere;
  border: 1px solid color-mix(in srgb, var(--ops-warn) 14%, var(--ops-border));
  border-radius: 6px;
  background: color-mix(in srgb, var(--ops-surface) 52%, transparent);
  color: color-mix(in srgb, var(--ops-muted) 78%, transparent);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.55;
  word-break: break-word;
}
.g02-boundary-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 16px;
}
.g02-boundary-card .g02-boundary-action {
  height: 34px;
  min-height: 34px;
  padding: 7px 13px;
  border-radius: 9px;
  font-size: 13px;
}
.g02-boundary-card .g02-boundary-action:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--ops-accent) 60%, transparent);
  outline-offset: 2px;
}
.desktop-settings-body > .g02-boundary-card { margin-top: 57px; }
@media (max-width: 1000px) {
  .g02-auth-canvas { padding: 28px; }
  .g02-auth-card { padding: 24px; }
  .g02-boundary-card { width: min(448px, calc(100% - 28px)); padding: 22px; }
  .desktop-settings-overlay:has(.desktop-settings-window .g02-boundary-card) { padding: 12px 24px; }
}
@media (prefers-reduced-motion: reduce) {
  .g02-auth-card,
  .g02-boundary-card { animation: none; }
}
`

function GateStyles() {
  return <style>{gateCss}</style>
}

function G02Styles() {
  return <style>{g02Css}</style>
}

const Shell = lazy(() => import('./layout/Shell'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Topics = lazy(() => import('./pages/Topics'))
const CalendarPage = lazy(() => import('./pages/Calendar'))
const Works = lazy(() => import('./pages/Works'))
const Materials = lazy(() => import('./pages/Materials'))
const Review = lazy(() => import('./pages/Review'))
const ProfilePage = lazy(() => import('./pages/Profile'))
const Ops = lazy(() => import('./pages/Ops'))
const SearchPage = lazy(() => import('./pages/Search'))
const SharePage = lazy(() => import('./pages/Share'))
const ImagesPage = lazy(() => import('./pages/Images'))
const Agent = lazy(() => import('./pages/Agent'))
const Devices = lazy(() => import('./pages/agent/Devices'))
const SettingsAccounts = lazy(() => import('./pages/settings/Accounts'))
const AgentSettings = lazy(() => import('./pages/settings/Agent'))
const CapabilitiesSettings = lazy(() => import('./pages/settings/Capabilities'))
const Logs = lazy(() => import('./pages/settings/Logs'))
const Members = lazy(() => import('./pages/settings/Members'))
const Models = lazy(() => import('./pages/settings/Models'))
const Security = lazy(() => import('./pages/settings/Security'))
const Trash = lazy(() => import('./pages/settings/Trash'))
const Usage = lazy(() => import('./pages/settings/Usage'))
const Words = lazy(() => import('./pages/settings/Words'))
const Prompts = lazy(() => import('./pages/settings/Prompts'))
const ExportPage = lazy(() => import('./pages/settings/Export'))
const SettingsAdmin = lazy(() => import('./pages/settings/Admin'))
const DailySettings = lazy(() => import('./pages/settings/Daily'))
const CrawlSettings = lazy(() => import('./pages/settings/Crawl'))
const HotSources = lazy(() => import('./pages/settings/Crawl').then((m) => ({ default: m.HotSources })))
const Quality = lazy(() => import('./pages/settings/Quality'))
const Preferences = lazy(() => import('./pages/settings/Preferences'))
const PersonalMemory = lazy(() => import('./pages/settings/PersonalMemory'))
const Plugins = lazy(() => import('./pages/settings/Plugins'))
const Skills = lazy(() => import('./pages/settings/Skills'))
// UINT-W2：B-07 创作模板库（/settings/templates）。
const TemplateLibrary = lazy(() => import('./pages/settings/Templates'))
// UINT-W4：A-02 数据源导入（/settings/data-sources）、B-12 排版模板（/settings/layout-templates）。
const DataSources = lazy(() => import('./pages/settings/DataSources'))
const LayoutTemplatesPage = lazy(() => import('./pages/layout-templates/LayoutTemplatesPage'))
// UINT-W5：A-08 行业竞品分析（/settings/competitors）。
const CompetitorPage = lazy(() => import('./pages/CompetitorPage'))
const Feishu = lazy(() => import('./pages/settings/Feishu'))
const JobRuns = lazy(() => import('./pages/settings/JobRuns'))
const ParserDiagnostics = lazy(() => import('./pages/settings/ParserDiagnostics'))
const DataTools = lazy(() => import('./pages/settings/DataTools'))
const WorkLayout = lazy(() => import('./pages/work/WorkLayout'))
const WorkOverview = lazy(() => import('./pages/work/WorkOverview'))
const Editor = lazy(() => import('./pages/work/Editor'))
const Compare = lazy(() => import('./pages/work/Compare'))
const Preview = lazy(() => import('./pages/work/Preview'))
const Check = lazy(() => import('./pages/work/Check'))
const CheckReport = lazy(() => import('./pages/work/CheckReport'))
const Push = lazy(() => import('./pages/work/Push'))
const Pack = lazy(() => import('./pages/work/Pack'))
const PublicPreview = lazy(() => import('./pages/PublicPreview'))
const Login = lazy(() => import('./pages/Login'))
const Register = lazy(() => import('./pages/Register'))
const Setup = lazy(() => import('./pages/Setup'))
const DesktopPolicy = lazy(() => import('./pages/settings/DesktopPolicy'))

function Home() {
  const me = useMe()
  const { data: accounts, isLoading } = useAccounts()
  const selection = useCurrentAccountSelection()
  const desktop = isElectronDesktop(navigator.userAgent)
  const active = accounts?.filter((a) => a.status === 'active') ?? []
  const userId = me.data?.user_id ?? me.data?.username
  const workspaceId = me.data?.workspace.id
  // 新设备尚未记住账号或刚导入示例账号时，直接落到第一个活跃账号，不再卡回空白设置页。
  const fallbackId = desktop && active.length > 0 && !selection.account ? active[0].id : undefined
  useEffect(() => {
    if (fallbackId) rememberAccount(fallbackId, userId, workspaceId)
  }, [fallbackId, userId, workspaceId])
  if (isLoading || me.isLoading || (desktop && selection.isLoading)) return <ColdStartLoading />
  // 零活跃账号不再强制跳设置：先给“示例体验”这条路，绑定真实账号只是并行的第二步。
  if (active.length === 0) return <ColdStartWelcome />
  if (desktop) {
    if (selection.account) return <Navigate to={`/a/${selection.account.id}`} replace />
    return <Navigate to={`/a/${fallbackId ?? active[0].id}`} replace />
  }
  const id = active.find((a) => a.id === rememberedAccount())?.id ?? active[0].id
  return <Navigate to={`/a/${id}`} replace />
}

function DesktopAccountStatusGate() {
  const selection = useCurrentAccountSelection()
  if (!isElectronDesktop(navigator.userAgent)) return <Outlet />
  if (selection.isLoading) return (
    <section className="desktop-account-status-gate gate-loading-host" data-gate-component="DesktopAccountStatusGate">
      <GateStyles />
      <PageLoading />
    </section>
  )
  if (!selection.account) return (
    <section className="desktop-account-status-gate" data-gate-component="DesktopAccountStatusGate">
      <GateStyles />
      <Card className="gate-card mx-auto mt-8 max-w-xl space-y-3 p-6" role="status" data-gate-state="unavailable" data-testid="gate-status-card">
        <h1 className="gate-card__title text-lg font-semibold text-mist-900">当前账号不可用</h1>
        <p className="gate-card__body text-[13px] leading-relaxed text-mist-600" id="gate-card-body">此账号不属于当前工作区或已无法访问，未显示其他账号内容。请从头像菜单选择有效账号。</p>
        <div className="gate-card__actions">
          <Button variant="primary" className="gate-cta" aria-describedby="gate-card-body" data-testid="gate-cta" onClick={() => window.dispatchEvent(new Event(DESKTOP_ACCOUNT_SWITCHER_REQUEST))}>打开账号选择器</Button>
        </div>
      </Card>
    </section>
  )
  if (selection.account.status !== 'disabled') return <Outlet />
  const account = selection.account
  return (
    <section className="desktop-account-status-gate" data-gate-component="DesktopAccountStatusGate">
      <GateStyles />
      <Card className="gate-card mx-auto mt-8 max-w-xl space-y-3 p-6" role="status" data-gate-state="disabled" data-testid="gate-status-card">
        <h1 className="gate-card__title text-lg font-semibold text-mist-900">当前账号已停用</h1>
        <p className="gate-card__body text-[13px] leading-relaxed text-mist-600" id="gate-card-body">“{account.name}”已停用，不能创作、读取作品或回填数据。请从头像菜单选择其他账号，或在已停用列表中重新启用。</p>
        <div className="gate-card__actions">
          <Button variant="primary" className="gate-cta" aria-describedby="gate-card-body" data-testid="gate-cta" onClick={() => window.dispatchEvent(new Event(DESKTOP_ACCOUNT_SWITCHER_REQUEST))}>打开账号选择器</Button>
        </div>
      </Card>
    </section>
  )
}

const S = ({ children }: { children: React.ReactNode }) => <Suspense fallback={<PageSkeleton />}>{children}</Suspense>

function Authed() {
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => get<{ needs_setup: boolean }>('/auth/status') })
  const me = useMe()
  const [authRetrying, setAuthRetrying] = useState(false)
  const [authErrorText, setAuthErrorText] = useState('')
  // A-26-1/A-26-2：登录用户与工作区都确认后才读写本机「最近打开」。
  useEffect(() => {
    setRecentOwner(me.data ? me.data.user_id ?? me.data.username : undefined, me.data?.workspace.id)
  }, [me.data?.user_id, me.data?.username, me.data?.workspace.id])
  useEffect(() => {
    if (me.error && !me.data) setAuthErrorText(errorMessage(me.error))
  }, [me.error, me.data])
  if (status.isLoading || (me.isLoading && !status.data?.needs_setup && !me.error && !authRetrying)) {
    return <div className="g02-auth-loading"><Spinner /></div>
  }
  if (status.data?.needs_setup) return <Navigate to="/setup" replace />
  if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to={'/login?next=' + encodeURIComponent(location.pathname + location.search)} replace />
  if ((me.isError || authRetrying) && !me.data) return (
    <div className="g02-auth-stage">
      <div className="g02-auth-canvas">
        <div className="g02-auth-orbit g02-auth-orbit--one" aria-hidden="true" />
        <div className="g02-auth-orbit g02-auth-orbit--two" aria-hidden="true" />
        <div className="g02-auth-glow" aria-hidden="true" />
        <Card className="g02-auth-card" role="alert" aria-busy={authRetrying || me.isFetching || undefined} aria-labelledby="auth-title" aria-describedby="auth-message" data-testid="auth-error-card">
          <div className="g02-auth-glyph" aria-hidden="true"><ShieldCheck /></div>
          <p className="g02-auth-title" id="auth-title">无法确认登录状态</p>
          <p className="g02-auth-message" id="auth-message" data-testid="auth-error-message">{me.error ? errorMessage(me.error) : authErrorText}</p>
          <div className="g02-auth-actions">
            <Button variant="primary" className="g02-auth-retry" loading={authRetrying || me.isFetching} onClick={async () => { setAuthRetrying(true); try { await me.refetch() } finally { setAuthRetrying(false) } }}>重试</Button>
            {(authRetrying || me.isFetching) && <span className="g02-auth-busy" role="status">正在重新确认登录状态…</span>}
          </div>
        </Card>
      </div>
    </div>
  )
  if (!me.data) return <Navigate to={'/login?next=' + encodeURIComponent(location.pathname + location.search)} replace />
  return (
    <Routes>
      <Route path="works/:workId/check/report" element={<S><CheckReport /></S>} />
      <Route element={<S><Shell /></S>}>
        <Route index element={<Home />} />
        <Route path="a/:accountId" element={<S><DesktopAccountStatusGate /></S>}>
          <Route index element={<S><Dashboard /></S>} />
          <Route path="topics" element={<S><Topics /></S>} />
          <Route path="calendar" element={<S><CalendarPage /></S>} />
          <Route path="works" element={<S><Works /></S>} />
          <Route path="materials" element={<S><Materials /></S>} />
          <Route path="review" element={<S><Review /></S>} />
          <Route path="profile" element={<S><ProfilePage /></S>} />
          <Route path="ops" element={<S><Ops /></S>} />
        </Route>
        <Route path="search" element={<S><SearchPage /></S>} />
        <Route path="share" element={<S><SharePage /></S>} />
        <Route path="images" element={<S><ImagesPage /></S>} />
        <Route path="agent" element={<S><Agent /></S>} />
        <Route path="agent/devices" element={<S><Devices /></S>} />
        <Route path="agent/c/:conversationId" element={<S><Agent /></S>} />
        <Route path="works/:workId" element={<S><WorkLayout /></S>}>
          <Route index element={<S><Editor /></S>} />
          <Route path="overview" element={<S><WorkOverview /></S>} />
          <Route path="compare" element={<S><Compare /></S>} />
          <Route path="preview" element={<S><Preview /></S>} />
          <Route path="check" element={<S><Check /></S>} />
          <Route path="push" element={<S><Push /></S>} />
          <Route path="pack" element={<S><Pack /></S>} />
        </Route>
        <Route path="settings">
          <Route index element={<Navigate to="accounts" replace />} />
          <Route path="preferences" element={<S><Preferences /></S>} />
          <Route path="memory" element={<S><PersonalMemory /></S>} />
          <Route path="plugins" element={<S><Plugins /></S>} />
          <Route path="accounts" element={<S><SettingsAccounts /></S>} />
          <Route path="members" element={<S><Members /></S>} />
          <Route path="models" element={<S><Models /></S>} />
          <Route path="words" element={<S><Words /></S>} />
          <Route path="usage" element={<S><Usage /></S>} />
          <Route path="quality" element={<S><Quality /></S>} />
          <Route path="logs" element={<S><Logs /></S>} />
          <Route path="trash" element={<S><Trash /></S>} />
          <Route path="prompts" element={<S><Prompts /></S>} />
          <Route path="export" element={<S><ExportPage /></S>} />
          <Route path="security" element={<S><Security /></S>} />
          <Route path="admin" element={<S><SettingsAdmin /></S>} />
          <Route path="crawl" element={<S><CrawlSettings /></S>} />
          <Route path="hot-sources" element={<S><HotSources /></S>} />
 <Route path="daily" element={<S><DailySettings /></S>} />
          <Route path="agent" element={<S><AgentSettings /></S>} />
          <Route path="capabilities" element={<S><CapabilitiesSettings /></S>} />
          <Route path="skills" element={<S><Skills /></S>} />
          <Route path="templates" element={<S><TemplateLibrary /></S>} />
          <Route path="data-sources" element={<S><DataSources /></S>} />
          <Route path="layout-templates" element={<S><LayoutTemplatesPage /></S>} />
          <Route path="competitors" element={<S><CompetitorPage /></S>} />
          <Route path="feishu" element={<S><Feishu /></S>} />
          <Route path="job-runs" element={<S><JobRuns /></S>} />
          <Route path="parser-diagnostics" element={<S><ParserDiagnostics /></S>} />
          <Route path="tools" element={<S><DataTools /></S>} />
          <Route path="desktop-ai" element={<S><DesktopPolicy /></S>} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}

export default function App() {
  return (
    <>
      <G02Styles />
      <DesktopSettingsHost backdrop={<div className="min-h-full" />}>
        <Route path="login" element={<S><Login /></S>} />
        <Route path="register" element={<S><Register /></S>} />
        <Route path="setup" element={<S><Setup /></S>} />
        <Route path="preview/:token" element={<S><PublicPreview /></S>} />
        <Route path="settings/local" element={<Navigate to="/settings/local/connection" replace />} />
        <Route path="settings/local/:panel" element={<LocalSettingsLanding />} />
        <Route path="*" element={<Authed />} />
      </DesktopSettingsHost>
    </>
  )
}

function LocalSettingsLanding() {
  return <div className="flex min-h-full items-center justify-center text-sm text-mist-500" role="status">正在打开本机设置…</div>
}
