import { useCallback, useEffect, useState } from 'react'
import { BookOpen, Check, ChevronRight, Globe2, KeyRound, Link2, Loader2, LockKeyhole, Terminal } from 'lucide-react'
import { Button, Notice } from '@/components/ui'
import { BackToSettings } from '@/components/back-to-settings'
import { api } from '@/lib/api'
import type { DesktopMcpOAuthInput, DesktopMcpOAuthStatus } from '@/lib/desktop-presentation'
import { getDesktopMcpOAuthStatus, hasDesktopBridgeMethod, isUnsupportedBridgeResult, revokeDesktopMcpOAuth, startDesktopMcpOAuth, validateDesktopMcpConnection } from '@/lib/platform-bridge'

// DEV-AI27-14 第二批（W14b）：插件/MCP 管理页（27 §11.2.1）。
// 连接列表/添加（stdio/http）/状态机操作（enable/disable/revoke）/目录/最近错误。
// 状态：draft/ready_disabled/enabled/disabled/revoked——安装与启用分离（红线）。
// DEV-AI27-A3 第二片：http 连接的 OAuth 三态（无授权/已授权/需重新授权）——授权走
// 系统浏览器，状态来自主进程 statusView；client_id/scopes 非秘密，本机 localStorage
// 记忆；client_secret 不支持 UI 录入（public client PKCE 是 MCP 推荐路径，秘密录入
// 需专门安全设计）。

interface PluginToolCatalogEntry {
  name: string
}

interface PluginConnection {
  id: string
  name: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  cwd?: string
  env_keys?: string[]
  url?: string
  protocol_version?: string
  server_name?: string
  server_version?: string
  catalog_revision?: string
  tools_catalog?: unknown
  state: string
  revision: number
  last_error?: string
}

const stateLabels: Record<string, string> = {
  draft: '待配置',
  ready_disabled: '已验证 · 未启用',
  enabled: '已启用',
  disabled: '已停用',
  revoked: '已撤销',
  error: '连接异常',
}

const oauthStateLabels: Record<string, string> = {
  unauthorized: '未授权',
  authorizing: '正在等待浏览器授权…',
  authorized: '已授权',
  needs_reauth: '需要重新授权',
}

const stateTone: Record<string, { chip: string; rail: string }> = {
  draft: { chip: 'border-gamboge-200 bg-gamboge-50 text-gamboge-700', rail: 'border-l-gamboge-400' },
  ready_disabled: { chip: 'border-[var(--ops-accent-line)] bg-[var(--ops-accent-soft)] text-[var(--ops-accent)]', rail: 'border-l-[var(--ops-accent)]' },
  enabled: { chip: 'border-[var(--ops-success-line)] bg-[var(--ops-success-soft)] text-[var(--ops-success)]', rail: 'border-l-[var(--ops-success)]' },
  disabled: { chip: 'border-mist-200 bg-mist-50 text-mist-500', rail: 'border-l-mist-300' },
  revoked: { chip: 'border-mist-200 bg-mist-50 text-mist-500', rail: 'border-l-mist-300' },
  error: { chip: 'border-red-200 bg-red-50 text-red-700', rail: 'border-l-danger' },
}

function stateToneOf(state: string): { chip: string; rail: string } {
  return stateTone[state] ?? stateTone.disabled
}

/** tools_catalog 只在展示层解析；不是数组或条目没有 name 时一律按空目录处理。 */
function parseToolNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const entry = item as PluginToolCatalogEntry
    return typeof entry.name === 'string' && entry.name.trim() ? [entry.name.trim()] : []
  })
}

function transportLabel(transport: PluginConnection['transport']): string {
  return transport === 'http' ? '远程 HTTP' : '本机 stdio'
}

/** OAuth 配置本机记忆（client_id/scopes 非秘密；client_secret 不落任何本机存储）。 */
function readStoredOAuth(connectionId: string): { client_id: string; scopes: string } {
  try {
    const raw = localStorage.getItem(`ops-mcp-oauth-${connectionId}`)
    if (raw) {
      const parsed = JSON.parse(raw) as { client_id?: unknown; scopes?: unknown }
      return {
        client_id: typeof parsed.client_id === 'string' ? parsed.client_id : '',
        scopes: typeof parsed.scopes === 'string' ? parsed.scopes : '',
      }
    }
  } catch { /* 损坏即视作未配置 */ }
  return { client_id: '', scopes: '' }
}

function writeStoredOAuth(connectionId: string, client_id: string, scopes: string): void {
  try { localStorage.setItem(`ops-mcp-oauth-${connectionId}`, JSON.stringify({ client_id, scopes })) } catch { /* 存不了就不记 */ }
}

function oauthInput(conn: PluginConnection, client_id: string, scopes: string): DesktopMcpOAuthInput {
  return {
    connection_id: conn.id,
    server_url: conn.url ?? '',
    ...(client_id ? { client_id } : {}),
    ...(scopes.trim() ? { scopes: scopes.trim().split(/\s+/) } : {}),
  }
}

/** http 连接的 OAuth 三态区块（27 §11.2；状态只来自主进程 statusView，不推断）。 */
function OAuthSection({ conn, onRevoked }: { conn: PluginConnection; onRevoked: () => void }) {
  const [status, setStatus] = useState<DesktopMcpOAuthStatus | null>(null)
  const [stored, setStored] = useState(() => readStoredOAuth(conn.id))
  const [showForm, setShowForm] = useState(false)
  const [clientId, setClientId] = useState('')
  const [scopes, setScopes] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    setLoadError('')
    if (!hasDesktopBridgeMethod('getMcpOAuthStatus') || !conn.url) {
      setLoadError('当前客户端无法读取 OAuth 状态；请升级到支持该能力的 OPS Desktop。')
      return
    }
    const s = readStoredOAuth(conn.id)
    setStored(s)
    try {
      setStatus(await getDesktopMcpOAuthStatus(oauthInput(conn, s.client_id, s.scopes)))
    } catch (e) {
      setLoadError(e instanceof Error && e.message ? e.message : '无法读取 OAuth 状态。')
    }
  }, [conn.id, conn.url])

  useEffect(() => {
    if (conn.transport !== 'http' || !conn.url) return
    void load()
  }, [conn.transport, conn.url, load])

  if (conn.transport !== 'http' || !conn.url) return null

  const start = async () => {
    if (!clientId.trim()) {
      setMessage('请填写 client_id（该服务器不支持动态注册时需要在服务方后台创建客户端）。')
      return
    }
    setBusy(true)
    setMessage('')
    writeStoredOAuth(conn.id, clientId.trim(), scopes.trim())
    if (!hasDesktopBridgeMethod('startMcpOAuth')) {
      setMessage('需要 OPS Desktop 客户端：授权只在桌面端进行。')
      setBusy(false)
      return
    }
    const result = await startDesktopMcpOAuth(oauthInput(conn, clientId.trim(), scopes.trim()))
    setBusy(false)
    if (result.ok) {
      setShowForm(false)
      setMessage('')
    } else {
      setMessage(isUnsupportedBridgeResult(result) ? result.message : result.reason ? `授权未完成：${result.reason}` : '授权未完成。')
    }
    await load()
  }

  const revoke = async () => {
    setBusy(true)
    if (!hasDesktopBridgeMethod('revokeMcpOAuth')) {
      setBusy(false)
      return
    }
    await revokeDesktopMcpOAuth(oauthInput(conn, stored.client_id, stored.scopes))
    setBusy(false)
    setMessage('')
    await load()
    onRevoked()
  }

  return <div className="mt-3 rounded-xl border border-mist-200 bg-mist-50/50 p-3" data-testid={`plugin-oauth-${conn.id}`} data-oauth-state={status?.state ?? (loadError ? 'error' : 'loading')}>
    <div className="flex flex-wrap items-center gap-2 text-[12px]">
      <KeyRound className="size-3.5 text-mist-500" />
      <span className="font-semibold text-mist-700">OAuth 授权</span>
      {status
        ? <span className={status.state === 'authorized' ? 'rounded-full border border-[var(--ops-success-line)] bg-[var(--ops-success-soft)] px-2 py-0.5 text-[11px] text-[var(--ops-success)]' : status.state === 'needs_reauth' ? 'rounded-full border border-gamboge-200 bg-gamboge-50 px-2 py-0.5 text-[11px] text-gamboge-700' : status.state === 'authorizing' ? 'rounded-full border border-[var(--ops-accent-line)] bg-[var(--ops-accent-soft)] px-2 py-0.5 text-[11px] text-[var(--ops-accent)]' : 'rounded-full border border-mist-200 bg-white px-2 py-0.5 text-[11px] text-mist-500'}>
          {oauthStateLabels[status.state] ?? status.state}
        </span>
        : loadError ? <span className="rounded-full border border-orange-200 bg-orange-50 px-2 py-0.5 text-[11px] text-orange-700">无法读取</span>
        : <span className="rounded-full border border-mist-200 bg-white px-2 py-0.5 text-[11px] text-mist-500">读取中…</span>}
      {busy && <Loader2 className="size-3.5 animate-spin text-mist-400" />}
      {status?.state === 'authorized' && status.expires_at &&
        <span className="text-[11px] text-mist-400">令牌到期 {new Date(status.expires_at).toLocaleString()}</span>}
      <span className="flex-1" />
      {status?.state === 'authorized' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void revoke()}>撤销授权</Button>}
      {(status?.state === 'unauthorized' || status?.state === 'needs_reauth') && !showForm &&
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setClientId(stored.client_id); setScopes(stored.scopes); setShowForm(true) }}>
          {status.state === 'needs_reauth' ? '重新授权' : '开始授权'}
        </Button>}
    </div>
    {loadError && <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] leading-relaxed text-orange-700" role="alert" data-testid="plugin-oauth-error">
      <span>{loadError}</span>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void load()}>重试</Button>
    </p>}
    {status?.state === 'needs_reauth' && !showForm &&
      <p className="mt-1.5 text-[11.5px] leading-relaxed text-gamboge-700">令牌缺失或已失效；重新授权后连接恢复，验证失败原因见上方错误行。</p>}
    {showForm && <div className="mt-3 space-y-3" data-testid="plugin-oauth-form">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-[11.5px] font-medium text-mist-600">client_id（必填；在 MCP 服务方后台创建，非秘密）</span>
          <input className="mt-1 w-full rounded-md border border-mist-200 bg-white px-3 py-2 text-[12.5px] font-mono" value={clientId}
            onChange={(e) => setClientId(e.target.value)} placeholder="例如：ops-desktop" />
        </label>
        <label className="block">
          <span className="text-[11.5px] font-medium text-mist-600">scopes（可选，空格分隔）</span>
          <input className="mt-1 w-full rounded-md border border-mist-200 bg-white px-3 py-2 text-[12.5px] font-mono" value={scopes}
            onChange={(e) => setScopes(e.target.value)} placeholder="例如：read:docs" />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" loading={busy} onClick={() => void start()}>在系统浏览器中授权</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setShowForm(false)}>取消</Button>
      </div>
      <p className="text-[11.5px] leading-relaxed text-mist-500">
        授权在系统浏览器完成，OPS 通过本机回环端口接收结果；令牌经系统加密保存在本机，不会上传。需要 client_secret 的服务器暂不支持（public client 路径）。
      </p>
    </div>}
    {message && <p className="mt-2 text-[11.5px] leading-relaxed text-gamboge-700" role="alert">{message}</p>}
  </div>
}

function PluginDetails({ conn }: { conn: PluginConnection }) {
  const tools = parseToolNames(conn.tools_catalog)
  const fields = conn.transport === 'stdio'
    ? [
        ['命令', conn.command || '—'],
        ['参数', conn.args?.length ? conn.args.join(' ') : '—'],
        ['工作目录', conn.cwd || '—'],
        ['env_keys', conn.env_keys?.length ? conn.env_keys.join(', ') : '—'],
      ]
    : [['HTTPS 地址', conn.url || '—']]
  return <details className="group mt-3 rounded-lg border border-mist-100 bg-mist-50/40 px-3 py-2" data-testid={`conn-details-${conn.id}`}>
    <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[12px] font-medium text-mist-600 [&::-webkit-details-marker]:hidden">
      <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
      配置与目录{tools.length ? ` · ${tools.length} 个工具` : ''}
    </summary>
    <div className="mt-3 space-y-3">
      <div className="grid gap-x-4 gap-y-1.5 text-[11.5px] sm:grid-cols-2">
        {fields.map(([label, value]) => <div key={label} className="min-w-0">
          <span className="text-mist-500">{label}</span>
          <p className="mt-0.5 break-all font-mono text-[11.5px] text-mist-700">{value}</p>
        </div>)}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-mist-500">
        <span>传输方式 <b className="text-mist-700">{transportLabel(conn.transport)}</b></span>
        <span>配置 revision <b className="text-mist-700">{conn.revision}</b></span>
        <span>catalog_revision <b className="text-mist-700">{conn.catalog_revision || '—'}</b></span>
        <span>server <b className="text-mist-700">{conn.server_name || '—'} / {conn.server_version || '—'}</b></span>
      </div>
      <div className="border-t border-mist-100 pt-3">
        <div className="mb-2 flex items-center gap-1.5 text-[11.5px] text-mist-500"><BookOpen className="size-3.5" />工具目录</div>
        {tools.length
          ? <div className="max-w-full overflow-x-auto">
            <div className="flex w-max gap-1.5 pr-1">
              {tools.map((name) => <span key={name} className="whitespace-nowrap rounded-md border border-mist-200 bg-white px-1.5 py-1 font-mono text-[11px] text-mist-700">{name}</span>)}
            </div>
          </div>
          : <p className="text-[11.5px] leading-relaxed text-mist-500">尚无工具目录。验证成功后服务端保存工具名、schema 与哈希，不保存秘密。</p>}
      </div>
    </div>
  </details>
}

function PluginsSideRail({ bridgeReady }: { bridgeReady: boolean }) {
  return <aside className="min-w-0 space-y-3" aria-label="连接说明与安全边界">
    <section className="rounded-xl border border-mist-200 bg-white p-4 shadow-card">
      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-mist-700"><Link2 className="size-4 text-mist-500" />本机握手</div>
      <div className="mt-3 rounded-lg border border-mist-100 bg-mist-50/60 px-3 py-2 text-[11.5px] text-mist-600">
        <div className="flex items-center gap-2"><span className={bridgeReady ? 'size-1.5 rounded-full bg-emerald-500' : 'size-1.5 rounded-full bg-danger'} /><span>OPS Desktop 客户端</span><span className="ml-auto font-medium">{bridgeReady ? '已连接' : '缺失'}</span></div>
        <p className="mt-2 leading-relaxed">验证连接只在本机执行：stdio 子进程与 HTTPS 握手都由 OPS Desktop 启动；服务端只接收目录与错误。</p>
      </div>
      <ul className="mt-3 space-y-1.5 text-[11.5px] leading-relaxed text-mist-600">
        <li className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /><span><b>启动</b>：stdio spawn / HTTPS 握手</span></li>
        <li className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /><span><b>initialize</b>：协议版本与 server_info</span></li>
        <li className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /><span><b>tools/list</b>：工具名 / 哈希 / schema</span></li>
        <li className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /><span><b>回写</b>：目录 + revision，验证后即停</span></li>
      </ul>
      <div className="mt-3 border-t border-mist-100 pt-3 text-[11.5px]">
        <div className="flex justify-between gap-2 text-mist-500"><span>验证后保留常驻进程</span><b className="text-mist-700">否</b></div>
        <div className="mt-1 flex justify-between gap-2 text-mist-500"><span>失败时推进状态</span><b className="text-mist-700">否 · 只记 last_error</b></div>
      </div>
    </section>
    <section className="rounded-xl border border-mist-200 bg-white p-4 shadow-card">
      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-mist-700"><KeyRound className="size-4 text-mist-500" />OAuth 安全边界</div>
      <p className="mt-3 text-[11.5px] leading-relaxed text-mist-600">授权在系统浏览器完成，OPS 通过本机回环端口接收结果；令牌经系统加密保存在本机，不会上传。需要 client_secret 的服务器暂不支持（public client 路径）。</p>
      <div className="mt-3 space-y-1.5 border-t border-mist-100 pt-3 text-[11.5px]">
        <div className="flex justify-between gap-2 text-mist-500"><span>client_secret UI 录入</span><b className="text-mist-700">不支持</b></div>
        <div className="flex justify-between gap-2 text-mist-500"><span>令牌明文进 IPC</span><b className="text-mist-700">否</b></div>
        <div className="flex justify-between gap-2 text-mist-500"><span>client_id / scopes</span><b className="text-mist-700">仅本机记忆</b></div>
      </div>
    </section>
    <section className="rounded-xl border border-mist-200 bg-white p-4 shadow-card">
      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-mist-700"><LockKeyhole className="size-4 text-mist-500" />调用与批量边界</div>
      <ul className="mt-3 space-y-1.5 text-[11.5px] leading-relaxed text-mist-600">
        <li>只有 <b className="text-mist-700">enabled</b> 连接可被调用</li>
        <li>启用 / 停用 / 撤销逐连接执行</li>
        <li>没有批量启用 / 批量撤销</li>
        <li>没有插件市场 / 批量安装入口</li>
      </ul>
    </section>
  </aside>
}

export default function Plugins() {
  const [connections, setConnections] = useState<PluginConnection[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [draft, setDraft] = useState({
    name: '', transport: 'stdio' as 'stdio' | 'http',
    command: '', argsText: '', url: '',
  })

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api('GET', '/agent/plugin-connections')
      setConnections((data as { connections: PluginConnection[] }).connections)
      setError('')
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void reload() }, [reload])

  const create = async () => {
    setBusy(true)
    try {
      const args = draft.argsText.split('\n').map((a) => a.trim()).filter(Boolean)
      await api('POST', '/agent/plugin-connections', {
        name: draft.name, transport: draft.transport,
        command: draft.command, args,
        url: draft.url,
      })
      setDraft({ name: '', transport: 'stdio', command: '', argsText: '', url: '' })
      setShowAdd(false)
      await reload()
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setBusy(false)
    }
  }

  const action = async (id: string, act: string, revision: number) => {
    setBusy(true)
    try {
      await api('POST', `/agent/plugin-connections/${id}/actions`, {
        action: act, expected_revision: revision,
      })
      await reload()
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setBusy(false)
    }
  }

  // DEV-AI27-A3 第一片：验证连接 = 本机真实握手（McpHostManager）→ 目录/错误上报服务端。
  // 成功：目录字段落库，状态推进 ready_disabled；失败：last_error 如实上报（服务端不推进
  // 状态——"已验证"必须对应真实握手成功）。桌面端缺失时如实提示，不伪造已验证。
  const validate = async (conn: PluginConnection) => {
    setBusy(true)
    try {
      if (!hasDesktopBridgeMethod('validateMcpConnection')) {
        setError('需要 OPS Desktop 客户端：MCP 连接只在本机验证（stdio 子进程与远程握手都在桌面端进行）。')
        return
      }
      const result = await validateDesktopMcpConnection({
        connection_id: conn.id,
        transport: conn.transport,
        command: conn.command,
        args: conn.args,
        cwd: conn.cwd,
        url: conn.url,
      })
      if (result.ok) {
        await api('POST', `/agent/plugin-connections/${conn.id}/actions`, {
          action: 'validate', expected_revision: conn.revision,
          protocol_version: result.catalog.server_info.protocol_version,
          server_name: result.catalog.server_info.name,
          server_version: result.catalog.server_info.version,
          catalog_revision: result.catalog.catalog_revision,
          tools_catalog: result.catalog.tools,
        })
      } else {
        await api('POST', `/agent/plugin-connections/${conn.id}/actions`, {
          action: 'validate', expected_revision: conn.revision,
          last_error: result.message.slice(0, 200),
        })
      }
      setError('')
      await reload()
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (id: string) => {
    setBusy(true)
    try {
      // A3 第二片：撤销连接前先清本机 OAuth 令牌（连接删除即令牌零残留）。
      const conn = connections.find((item) => item.id === id)
      if (hasDesktopBridgeMethod('revokeMcpOAuth') && conn?.transport === 'http' && conn.url) {
        const stored = readStoredOAuth(id)
        await revokeDesktopMcpOAuth(oauthInput(conn, stored.client_id, stored.scopes))
      }
      await api('DELETE', `/agent/plugin-connections/${id}`)
      await reload()
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setBusy(false)
    }
  }

  const bridgeReady = hasDesktopBridgeMethod('validateMcpConnection')

  return <div className="mx-auto w-full max-w-[1200px] space-y-5 p-4 sm:p-6" data-testid="settings-plugins-page">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[11px] font-medium text-mist-400">设置 / 插件与工具 / 隐藏深链</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink-900">插件与工具</h1>
        <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-mist-600">MCP 连接注册与调用。安装与启用分离；启用前需验证连接。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <BackToSettings />
        <Button size="sm" variant="primary" onClick={() => setShowAdd(!showAdd)}>{showAdd ? '取消' : '添加连接'}</Button>
      </div>
    </header>

    <div className="min-[1181px]:grid min-[1181px]:grid-cols-[minmax(0,1fr)_296px] min-[1181px]:items-start min-[1181px]:gap-5">
      <div className="min-w-0 space-y-5">
        {error && <Notice tone="gamboge"><span className="flex flex-wrap items-center justify-between gap-2"><span>{error}</span><Button size="sm" variant="ghost" disabled={loading} onClick={() => void reload()}>重试读取</Button></span></Notice>}

        {showAdd && <section className="space-y-3 rounded-xl border border-mist-200 bg-white p-4 shadow-card" data-testid="plugin-add-form">
          <h2 className="text-sm font-semibold text-ink-700">添加 MCP 连接</h2>
          <label className="block">
            <span className="text-xs text-mist-600">连接名称</span>
            <input className="mt-1 w-full rounded-md border border-mist-200 px-3 py-2 text-[13px]" value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="例如：文档检索" />
          </label>
          <label className="block">
            <span className="text-xs text-mist-600">传输方式</span>
            <select className="mt-1 w-full rounded-md border border-mist-200 px-3 py-2 text-[13px]"
              value={draft.transport} onChange={(e) => setDraft({ ...draft, transport: e.target.value as 'stdio' | 'http' })}>
              <option value="stdio">本机 stdio</option>
              <option value="http">远程 HTTP (https)</option>
            </select>
          </label>
          {draft.transport === 'stdio' && <>
            <label className="block">
              <span className="text-xs text-mist-600">命令（不拼接 shell）</span>
              <input className="mt-1 w-full rounded-md border border-mist-200 px-3 py-2 text-[13px] font-mono" value={draft.command}
                onChange={(e) => setDraft({ ...draft, command: e.target.value })} placeholder="例如：node /path/to/server.js" />
            </label>
            <label className="block">
              <span className="text-xs text-mist-600">参数（每行一个）</span>
              <textarea className="mt-1 w-full rounded-md border border-mist-200 px-3 py-2 text-[13px] font-mono" rows={3}
                value={draft.argsText} onChange={(e) => setDraft({ ...draft, argsText: e.target.value })}
                placeholder={'--port\n8080'} />
            </label>
          </>}
          {draft.transport === 'http' && <label className="block">
            <span className="text-xs text-mist-600">HTTPS 地址</span>
            <input className="mt-1 w-full rounded-md border border-mist-200 px-3 py-2 text-[13px] font-mono" value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="https://mcp.example.com/v1" />
          </label>}
          <Button size="sm" variant="primary" disabled={busy || !draft.name.trim()} onClick={() => void create()}>
            创建（待配置）
          </Button>
        </section>}

        <section className="min-w-0 space-y-3" data-testid="plugin-connection-list">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink-700">连接列表（{connections.length}）</h2>
            <span className="text-[11.5px] text-mist-400">按最近更新 · 最多 100 个</span>
          </div>
          {loading ? <div className="space-y-3" data-testid="plugin-list-loading" aria-label="正在读取连接">
            {[0, 1, 2].map((i) => <div key={i} className="h-[118px] animate-pulse rounded-xl border border-mist-200 bg-white shadow-card"><div className="m-4 h-3 w-40 rounded bg-mist-100" /><div className="mx-4 mt-3 h-3 w-64 rounded bg-mist-50" /><div className="mx-4 mt-3 h-3 w-32 rounded bg-mist-50" /></div>)}
          </div> : connections.length === 0 && !error ? <section className="rounded-xl border border-mist-200 bg-white px-6 py-12 text-center shadow-card">
            <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-mist-100 text-mist-500"><Link2 className="size-5" /></div>
            <h3 className="mt-4 text-[14px] font-semibold text-ink-700">还没有已注册的 MCP 连接。</h3>
            <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-mist-500">添加一个本机 stdio 或远程 HTTPS MCP 连接；创建后先验证，再单独启用。</p>
            <div className="mt-4"><Button size="sm" variant="primary" aria-label="添加第一个连接" onClick={() => setShowAdd(true)}>添加连接</Button></div>
          </section> : null}
          {!loading && connections.map((conn) => {
            const tone = stateToneOf(conn.state)
            const transportHref = conn.transport === 'http'
            return <article key={conn.id} className={`min-w-0 rounded-xl border border-l-4 border-mist-200 bg-white p-4 shadow-card ${tone.rail}`} data-testid={`plugin-conn-${conn.id}`} data-state={conn.state}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-mist-100 text-mist-500">
                    {transportHref ? <Globe2 className="size-4" /> : <Terminal className="size-4" />}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="max-w-full truncate text-[14px] font-semibold text-ink-700" title={conn.name}>{conn.name}</span>
                      <span className={transportHref ? 'rounded border border-[var(--ops-accent-line)] bg-[var(--ops-accent-soft)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ops-accent)]' : 'rounded border border-mist-200 bg-mist-100 px-1.5 py-0.5 font-mono text-[10.5px] text-mist-600'}>{conn.transport}</span>
                      <span className={`rounded border px-1.5 py-0.5 text-[10.5px] font-medium ${tone.chip}`}>{stateLabels[conn.state] ?? conn.state}</span>
                    </div>
                    {conn.server_name
                      ? <p className="mt-1 text-[11.5px] text-mist-500">服务器：{conn.server_name} v{conn.server_version} · 协议 {conn.protocol_version}</p>
                      : <p className="mt-1 text-[11.5px] text-mist-400">尚未握手 · 没有服务器信息</p>}
                  </div>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-mist-400">rev {conn.revision}</span>
              </div>
              {conn.last_error && <p className="mt-2 break-words text-[11.5px] leading-relaxed text-danger" role="alert">{conn.last_error}</p>}
              {conn.catalog_revision && <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-mist-500">
                <span className="inline-flex items-center gap-1 rounded border border-mist-200 bg-mist-50 px-1.5 py-0.5"><BookOpen className="size-3.5" />目录 {conn.catalog_revision}</span>
                <span>{parseToolNames(conn.tools_catalog).length} 个工具</span>
                <span className="text-mist-400">只上报名称 / 哈希 / schema，不含秘密</span>
              </div>}
              {conn.state !== 'revoked' && <OAuthSection conn={conn} onRevoked={() => void reload()} />}
              <div className="mt-3 flex flex-wrap gap-2">
                {(conn.state === 'draft' || conn.state === 'error') &&
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void validate(conn)}>验证连接</Button>}
                {(conn.state === 'ready_disabled' || conn.state === 'disabled') &&
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => void action(conn.id, 'enable', conn.revision)}>启用</Button>}
                {conn.state === 'enabled' &&
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void action(conn.id, 'disable', conn.revision)}>停用</Button>}
                {conn.state !== 'revoked' &&
                  <Button size="sm" variant="ghost" className="text-danger" disabled={busy} onClick={() => void revoke(conn.id)}>撤销</Button>}
              </div>
              <PluginDetails conn={conn} />
            </article>
          })}
        </section>
      </div>
      <PluginsSideRail bridgeReady={bridgeReady} />
    </div>
  </div>
}
