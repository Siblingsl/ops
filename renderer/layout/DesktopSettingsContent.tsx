import { lazy, Suspense } from 'react'
import { Route, Routes, type Location } from 'react-router-dom'
import { PageLoading } from '@/components/ui'
import { BudgetSettings } from '@/pages/settings/DesktopPanels'
import DesktopPolicy from '@/pages/settings/DesktopPolicy'
// AI-28（Q1=A）：桌面「AI 接入」三页签共享壳层（服务器 / 此电脑 / 工作区策略）。
import DesktopAiTabs from '@/pages/settings/DesktopAiTabs'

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
      {/* AI-28：/settings/models → 「服务器」页签；旧路径与 Models 薄壳保持不变。 */}
      <Route path="models" element={<DesktopAiTabs location={location}><Models /></DesktopAiTabs>} />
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
      {/* AI-28：/settings/desktop-ai → 「工作区策略」页签；DesktopPolicy 内部权限/保存逻辑不动。 */}
      <Route path="desktop-ai" element={<DesktopAiTabs location={location}><DesktopPolicy /></DesktopAiTabs>} />
      <Route path="local/connection" element={<LocalSettingsFallback panel="connection" />} />
      {/* AI-28：/settings/local/ai → 「此电脑」页签；真实三面板仍由桌面静态设置窗经 IPC 承载，fallback 与 localPanel 映射不变。 */}
      <Route path="local/ai" element={<DesktopAiTabs location={location}><LocalSettingsFallback panel="ai" /></DesktopAiTabs>} />
      <Route path="local/account-device" element={<LocalSettingsFallback panel="account-device" />} />
      <Route path="local/diagnostics" element={<LocalSettingsFallback panel="diagnostics" />} />
      <Route path="local/devices" element={<LocalDevices />} />
    </Route>
  </Routes></Suspense>
}

function LocalSettingsFallback({ panel }: { panel: string }) {
  return <div className="flex min-h-48 items-center justify-center text-sm text-mist-500" data-local-settings-panel={panel} role="status">本机设置正在加载…</div>
}
