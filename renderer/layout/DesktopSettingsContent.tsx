import { lazy, Suspense } from 'react'
import { Route, Routes, type Location } from 'react-router-dom'
import { PageLoading } from '@/components/ui'
import { BudgetSettings } from '@/pages/settings/DesktopPanels'
import DesktopPolicy from '@/pages/settings/DesktopPolicy'

const Preferences = lazy(() => import('@/pages/settings/Preferences'))
const PersonalMemory = lazy(() => import('@/pages/settings/PersonalMemory'))
const Accounts = lazy(() => import('@/pages/settings/Accounts'))
const Members = lazy(() => import('@/pages/settings/Members'))
const Models = lazy(() => import('@/pages/settings/Models'))
const Agent = lazy(() => import('@/pages/settings/Agent'))
const CapabilitiesSettings = lazy(() => import('@/pages/settings/Capabilities'))
const Skills = lazy(() => import('@/pages/settings/Skills'))
const Words = lazy(() => import('@/pages/settings/Words'))
const Security = lazy(() => import('@/pages/settings/Security'))
const Daily = lazy(() => import('@/pages/settings/Daily'))
const HotSources = lazy(() => import('@/pages/settings/Crawl').then((module) => ({ default: module.HotSources })))
const Feishu = lazy(() => import('@/pages/settings/Feishu'))
const JobRuns = lazy(() => import('@/pages/settings/JobRuns'))
const ParserDiagnostics = lazy(() => import('@/pages/settings/ParserDiagnostics'))
const DataTools = lazy(() => import('@/pages/settings/DataTools'))
const LocalDevices = lazy(() => import('@/pages/settings/LocalDevices'))

export default function DesktopSettingsContent({ location }: { location: Location }) {
  return <Suspense fallback={<PageLoading />}><Routes location={location}>
    <Route path="settings">
      <Route index element={<Preferences />} />
      <Route path="preferences" element={<Preferences />} />
      <Route path="memory" element={<PersonalMemory />} />
      <Route path="accounts" element={<Accounts />} />
      <Route path="members" element={<Members />} />
      <Route path="models" element={<Models />} />
      <Route path="agent" element={<Agent />} />
      <Route path="capabilities" element={<CapabilitiesSettings />} />
      <Route path="skills" element={<Skills />} />
      <Route path="words" element={<Words />} />
      <Route path="security" element={<Security section="password" />} />
      <Route path="mail" element={<Security section="smtp" />} />
      <Route path="hot-sources" element={<HotSources />} />
      <Route path="daily" element={<Daily />} />
      <Route path="feishu" element={<Feishu />} />
      <Route path="job-runs" element={<JobRuns />} />
      <Route path="parser-diagnostics" element={<ParserDiagnostics />} />
      <Route path="tools" element={<DataTools />} />
      <Route path="budget" element={<BudgetSettings />} />
      <Route path="desktop-ai" element={<DesktopPolicy />} />
      <Route path="local/connection" element={<LocalSettingsFallback panel="connection" />} />
      <Route path="local/ai" element={<LocalSettingsFallback panel="ai" />} />
      <Route path="local/account-device" element={<LocalSettingsFallback panel="account-device" />} />
      <Route path="local/diagnostics" element={<LocalSettingsFallback panel="diagnostics" />} />
      <Route path="local/devices" element={<LocalDevices />} />
    </Route>
  </Routes></Suspense>
}

function LocalSettingsFallback({ panel }: { panel: string }) {
  return <div className="flex min-h-48 items-center justify-center text-sm text-mist-500" data-local-settings-panel={panel} role="status">本机设置正在加载…</div>
}
