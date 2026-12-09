import { useQuery } from '@tanstack/react-query'
import { Activity, CheckCircle2, CircleAlert, Cpu, Laptop, MinusCircle, Pencil, Plug, Plus, Server, Trash2, XCircle, Zap } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { confirm, Dialog } from '@/components/dialog'
import { isElectronDesktop, type DesktopClientDiagnostics } from '@/lib/desktop-presentation.js'
import { Badge, Button, Card, CardHeader, Empty, Field, IconButton, Input, Notice, PageHeader, PageLoading, Select, Switch } from '@/components/ui'
import { ApiError, del, errorMessage, get, patch, post, put } from '@/lib/api'
import { apiBase } from '@/lib/api-base'
import { currencySymbol, fmtTime } from '@/lib/format'
import { isEnterWithoutComposition } from '@/lib/keyboard'
import { shouldWarnRemoteLoopback } from '@/lib/model-execution-guard'
import { getDesktopClientDiagnostics, hasDesktopBridgeMethod } from '@/lib/platform-bridge'
import { useInvalidate, useMe } from '@/lib/session'
import type { AILimit, ModelCapability, ModelRoute, Provider } from '@/lib/types'
import { useEmbeddedSettings, useSettingsDraft } from '@/lib/desktop-settings'
import { pagePollIntervalMs } from '@/lib/page-poll'
import { usePageVisible } from '@/lib/visibility'

interface DesktopPolicyState {
  global_enabled: boolean
  policy: {
    workspace_id: string
    enabled: boolean
    allow_member_endpoints: boolean
    authorization_revision: number
  }
}

function ExecutionLocationSwitch({ onSwitchToLocal }: { onSwitchToLocal: () => void }) {
  return (
    <div data-testid="model-dialog-execution-switch" className="grid grid-cols-2 gap-2">
      <div aria-pressed="true" className="min-w-0 rounded-lg border border-ink-400 bg-ink-50 px-3 py-2 text-left">
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink-800">
          <Server className="size-3.5 shrink-0" />
          <span>后端服务器执行</span>
        </div>
        <p className="mt-0.5 text-[11.5px] leading-snug text-ink-700">由后端服务器发起请求，团队共享，需公网地址</p>
      </div>
      <button type="button" aria-pressed="false" onClick={onSwitchToLocal}
        className="min-w-0 cursor-pointer rounded-lg border border-mist-200 bg-white px-3 py-2 text-left transition hover:border-ink-300 hover:bg-mist-50">
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-mist-800">
          <Laptop className="size-3.5 shrink-0" />
          <span>本机客户端执行</span>
        </div>
        <p className="mt-0.5 text-[11.5px] leading-snug text-mist-500">走此电脑网络（127.0.0.1 / Ollama），去本机 AI 配置 →</p>
      </button>
    </div>
  )
}

function LoopbackBaseUrlNotice({ baseUrl, desktop, onSwitchToLocal }: { baseUrl: string; desktop: boolean; onSwitchToLocal?: () => void }) {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  if (!shouldWarnRemoteLoopback(baseUrl, apiBase(), origin)) return null
  return (
    <Notice tone="gamboge" icon={<CircleAlert className="size-4" />} data-testid="model-loopback-warning" className="mt-2">
      <div className="space-y-2">
        <p>当前连接的是远程后端服务器，此处填写的 <code className="font-mono">127.0.0.1 / localhost</code> 会由远程服务器访问它自身，导致 <code className="font-mono">connection refused</code>。如需调用此电脑上的本地模型网关（如 <code className="font-mono">127.0.0.1:3425</code>、Ollama、LM Studio），请改到「本机 AI 配置」填写。</p>
        {desktop && onSwitchToLocal && (
          <div>
            <Button type="button" size="sm" variant="secondary" onClick={onSwitchToLocal}>改去本机 AI 配置</Button>
          </div>
        )}
      </div>
    </Notice>
  )
}

// DEV-U101（12 文档）：供应商能力自检结果。
interface SelfTestProbe { key: string; label: string; ok: boolean; skipped: boolean; latency_ms: number; detail: string }
interface SelfTestResult {
  model: string; summary: string; ok: boolean; results: SelfTestProbe[]
  chat_ok?: boolean; tools_ok?: boolean; vision_ok?: boolean; core_ok?: boolean
}

function SelfTestDialog({ result, onClose }: { result: SelfTestResult; onClose: () => void }) {
  const icon = (p: SelfTestProbe) => p.skipped
    ? <MinusCircle className="size-4 text-mist-400" />
    : p.ok ? <CheckCircle2 className="size-4 text-ink-600" /> : <XCircle className="size-4 text-danger" />
  // OPT-A01：三槽位只关心对话/工具/看图；核心三项单独置顶，非核心探针失败不误导。
  const core = [
    { key: 'chat', label: '对话', ok: result.chat_ok ?? result.results.find((p) => p.key === 'chat')?.ok },
    { key: 'tools', label: '工具调用', ok: result.tools_ok ?? result.results.find((p) => p.key === 'tools')?.ok },
    { key: 'vision', label: '看图', ok: result.vision_ok ?? result.results.find((p) => p.key === 'vision')?.ok },
  ]
  return (
    <Dialog open onClose={onClose} title="供应商能力自检" desc={`模型 ${result.model} · ${result.summary}`} width="max-w-xl">
      <div className="mb-3 grid grid-cols-3 gap-2">
        {core.map((c) => (
          <div key={c.key} className={`rounded-lg border px-3 py-2 text-[12.5px] ${c.ok ? 'border-ink-100 bg-ink-50 text-ink-700' : 'border-red-100 bg-red-50 text-danger'}`}>
            <div className="font-medium">{c.label}</div>
            <div>{c.ok ? 'PASS' : 'FAIL'}</div>
          </div>
        ))}
      </div>
      <div className="divide-y divide-mist-100 rounded-lg border border-mist-100">
        {result.results.map((p) => (
          <div key={p.key} className="flex items-start gap-3 px-4 py-3">
            <div className="mt-0.5">{icon(p)}</div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[13.5px] font-medium text-mist-800">
                {p.label}
                {p.skipped && <Badge>已跳过</Badge>}
                {!p.skipped && <span className="font-mono text-[11.5px] text-mist-400">{p.latency_ms} ms</span>}
              </div>
              <p className={p.ok || p.skipped ? 'mt-0.5 text-[12.5px] text-mist-500' : 'mt-0.5 text-[12.5px] text-danger'}>{p.detail}</p>
            </div>
          </div>
        ))}
      </div>
      <Notice tone="ink" icon={<CircleAlert className="size-4" />}>
        自检直接调用供应商接口，会产生少量 token 与出图费用；调用不计入用量统计和质量看板。
      </Notice>
    </Dialog>
  )
}

// CapabilityTag shows one model's tool-calling / vision self-test state (D-117, 16 文档第 7.2 节第 3 项).
function CapabilityTag({ label, ok }: { label: string; ok?: boolean | null }) {
  const state = ok === true ? '通过' : ok === false ? '未通过' : '未测试'
  const cls = ok === true ? 'bg-ink-50 text-ink-700' : ok === false ? 'bg-mist-100 text-danger' : 'bg-mist-100 text-mist-400'
  return <span className={`whitespace-nowrap rounded px-1 text-[10.5px] ${cls}`} title={`${label}：${state}`}>{label}·{state}</span>
}

// ST-04：把能力标签翻译成「这个模型能干什么」的结论行。
// 用户不必自己解读「工具调用·未测试」，直接看到智能体不可用的原因。
function usableSummary(cap: ModelCapability | undefined, providerOK: boolean | null) {
  if (!providerOK) return { text: '还不能用于：写作、智能体、看图（供应商测试未通过）', warn: true }
  if (!cap) return { text: '还没有自检结果，先点「自检」确认能不能用', warn: true }
  const writing = cap.tools_ok !== null || cap.vision_ok !== null
  const parts: string[] = []
  if (writing) parts.push('写作')
  if (cap.tools_ok === true) parts.push('智能体')
  if (cap.vision_ok === true) parts.push('看图')
  if (parts.length === 0) return { text: '还不能用：自检未通过任何一项', warn: true }
  const missing: string[] = []
  if (cap.tools_ok !== true) missing.push('智能体')
  if (cap.vision_ok === false) missing.push('看图')
  return {
    text: `可用于：${parts.join(' / ')}${missing.length ? `；不可用于：${missing.join(' / ')}` : ''}`,
    warn: cap.tools_ok !== true,
  }
}

function ProviderDialog({ editing, desktop, onGoLocalAI, onClose }: { editing: Provider | null; desktop: boolean; onGoLocalAI: () => void; onClose: () => void }) {
  const [name, setName] = useState(editing?.name ?? '')
  const [base, setBase] = useState(editing?.base_url ?? '')
  const [key, setKey] = useState('')
  const [models, setModels] = useState<string[]>(editing?.models ?? [])
  const [options, setOptions] = useState<string[]>(editing?.models ?? [])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [manual, setManual] = useState('')
  const [pp, setPp] = useState(
    editing?.input_price_micros_per_1k != null
      ? (editing.input_price_micros_per_1k / 1000000).toString()
      : editing?.price_per_1k_prompt?.toString() ?? '',
  )
  const [pc, setPc] = useState(
    editing?.output_price_micros_per_1k != null
      ? (editing.output_price_micros_per_1k / 1000000).toString()
      : editing?.price_per_1k_completion?.toString() ?? '',
  )
  const [currency, setCurrency] = useState(editing?.price_currency ?? 'CNY')
  const [cw, setCw] = useState(editing?.context_window_tokens?.toString() ?? '')
  const [busy, setBusy] = useState(false)
  const [discovering, setDiscovering] = useState(false)
  const clearDraft = useSettingsDraft(name !== (editing?.name ?? '') || base !== (editing?.base_url ?? '') || !!key || JSON.stringify(models) !== JSON.stringify(editing?.models ?? []) || pp !== (editing?.input_price_micros_per_1k != null ? (editing.input_price_micros_per_1k / 1000000).toString() : editing?.price_per_1k_prompt?.toString() ?? '') || pc !== (editing?.output_price_micros_per_1k != null ? (editing.output_price_micros_per_1k / 1000000).toString() : editing?.price_per_1k_completion?.toString() ?? '') || currency !== (editing?.price_currency ?? 'CNY'), busy || discovering)
  const switchToLocal = () => {
    clearDraft()
    onClose()
    onGoLocalAI()
  }
  const inv = useInvalidate()
  // A8：内部按 micros/千 token 落库；页面仍以“元/千 token”输入。
  const priceMicros = (v: string) => {
    if (v.trim() === '') return -1
    const n = Number(v)
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000000) : -1
  }
  // 窗口登记为空表示清除；服务端只在登记后才做发送前预算检查。
  const contextWindow = (v: string) => (v.trim() === '' ? -1 : Number(v))
  // 选中顺序即数组顺序：第一个用于连通测试，界面上标「主」。
  const toggleModel = (m: string) => setModels((prev) => prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m])
  const addManual = () => {
    const v = manual.trim()
    if (!v) return
    setOptions((prev) => prev.includes(v) ? prev : [...prev, v])
    setModels((prev) => prev.includes(v) ? prev : [...prev, v])
    setManual('')
  }
  // 只把列表填进表单，不落库：用户点「保存」才持久化，取消编辑不会留下痕迹。
  const discover = async () => {
    setDiscovering(true)
    try {
      const r = await post<{ models: string[]; count: number }>('/model-providers/models', {
        ...(editing ? { id: editing.id } : {}),
        base_url: base,
        ...(key.trim() ? { api_key: key } : {}),
      })
      // 并入已有选项，保留用户手动加过、但供应商没返回的模型名。
      setOptions((prev) => [...new Set([...prev, ...r.models])].sort())
      setPickerOpen(true)
      toast.success(`获取到 ${r.count} 个模型`, { description: '勾选后点「保存」才会写入配置' })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setDiscovering(false)
    }
  }
  const save = async () => {
    setBusy(true)
    const list = models
    try {
      if (editing) {
        const body: Record<string, unknown> = {
          name, models: list,
          input_price_micros_per_1k: priceMicros(pp),
          output_price_micros_per_1k: priceMicros(pc),
          price_currency: currency,
          context_window_tokens: contextWindow(cw),
        }
        if (base !== editing.base_url) body.base_url = base
        if (key.trim()) body.api_key = key
        await patch(`/model-providers/${editing.id}`, body)
      } else {
        const p = await post<Provider>('/model-providers', {
          name, base_url: base, api_key: key, models: list,
          input_price_micros_per_1k: priceMicros(pp),
          output_price_micros_per_1k: priceMicros(pc),
          price_currency: currency,
          context_window_tokens: cw.trim() ? Number(cw) : null,
        })
        const t = await post<{ ok: boolean; result: string }>(`/model-providers/${p.id}/test`)
        t.ok ? toast.success(t.result) : toast.error(t.result)
      }
      inv(['providers'], ['routes'], ['ai-status'])
      onClose()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onClose={onClose} title={editing ? '编辑模型供应商' : '添加模型供应商'} desc="支持 OpenAI 兼容接口。修改接口地址或密钥需要再次输入登录密码。" width="max-w-lg"
      footer={<><Button variant="ghost" disabled={busy || discovering} onClick={onClose}>取消</Button><Button variant="primary" loading={busy} onClick={save}
        disabled={!name.trim() || !base.trim() || models.length === 0 || (!editing && !key.trim())}>{editing ? '保存' : '保存并测试'}</Button></>}>
      <div className="space-y-4">
        {desktop && !editing && <ExecutionLocationSwitch onSwitchToLocal={switchToLocal} />}
        <Field label="名称"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：DeepSeek" /></Field>
        <div>
          <Field label="接口地址" hint="以 /v1 结尾的 OpenAI 兼容地址（由后端服务器发起请求）"><Input value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://api.example.com/v1" className="font-mono text-[13px]" /></Field>
          <LoopbackBaseUrlNotice baseUrl={base} desktop={desktop} onSwitchToLocal={switchToLocal} />
        </div>
        <Field label="API 密钥" hint={editing ? `已保存：${editing.key_mask}。留空则不修改。` : '加密保存，页面只显示脱敏值'}>
          <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="new-password" className="font-mono text-[13px]" />
        </Field>
        <Field label={<span className="flex items-center justify-between gap-2">可用模型<Button type="button" size="sm" variant="ghost" loading={discovering} disabled={!base.trim()} onClick={(e) => { e.preventDefault(); void discover() }}>获取可用模型</Button></span>} hint="按选择顺序排列，第一个用于连通测试。勾选后点「保存」才写入配置。">
          <div className="rounded-lg border border-mist-200 bg-white">
            <div className="flex min-h-9 flex-wrap items-center gap-1.5 px-2 py-1.5">
              {models.length === 0 && <span className="text-[12.5px] text-mist-400">还没有选择模型</span>}
              {models.map((m, i) => (
                <span key={m} className="inline-flex items-center gap-1 rounded-md bg-ink-50 py-0.5 pl-1.5 pr-1 text-[12px] text-ink-800">
                  {i === 0 && <span className="rounded bg-ink-600 px-1 text-[10px] leading-4 text-white">主</span>}
                  <span className="font-mono">{m}</span>
                  <button type="button" aria-label={`移除 ${m}`} className="cursor-pointer rounded px-0.5 text-mist-400 hover:text-danger" onClick={() => toggleModel(m)}>×</button>
                </span>
              ))}
              <button type="button" className="ml-auto shrink-0 cursor-pointer rounded-md px-2 py-0.5 text-[12px] text-ink-700 hover:bg-ink-50" onClick={() => setPickerOpen((v) => !v)}>
                {pickerOpen ? '收起' : `选择模型${options.length ? `（${options.length}）` : ''}`}
              </button>
            </div>
            {pickerOpen && (
              <div className="border-t border-mist-100">
                <div className="scrollbar-thin max-h-44 overflow-y-auto p-1.5">
                  {options.length === 0 && <p className="px-2 py-3 text-center text-[12.5px] text-mist-400">先填接口地址和密钥，点「获取可用模型」；也可以在下面手动添加</p>}
                  {options.map((o) => (
                    <label key={o} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px] hover:bg-mist-50">
                      <input type="checkbox" className="accent-ink-600" checked={models.includes(o)} onChange={() => toggleModel(o)} />
                      <span className="truncate font-mono">{o}</span>
                    </label>
                  ))}
                </div>
                <div className="flex gap-1.5 border-t border-mist-100 p-1.5">
                  <Input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="手动添加模型名" className="h-8 font-mono text-[12.5px]"
                    onKeyDown={(e) => { if (isEnterWithoutComposition(e.nativeEvent)) { e.preventDefault(); addManual() } }} />
                  <Button type="button" size="sm" variant="secondary" onClick={addManual} disabled={!manual.trim()}>添加</Button>
                </div>
              </div>
            )}
          </div>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="币种" hint="费用按币种分开汇总">
            <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              <option value="CNY">CNY（元）</option>
              <option value="USD">USD（美元）</option>
            </Select>
          </Field>
          <Field label={`输入单价（${currency === 'USD' ? '美元' : currency === 'CNY' ? '元' : currency} / 千 token）`} hint="选填，用于计算智能体费用"><Input type="number" min={0} step={0.0001} value={pp} onChange={(e) => setPp(e.target.value)} /></Field>
          <Field label={`输出单价（${currency === 'USD' ? '美元' : currency === 'CNY' ? '元' : currency} / 千 token）`} hint="不填则该 run 不计算费用"><Input type="number" min={0} step={0.0001} value={pc} onChange={(e) => setPc(e.target.value)} /></Field>
        </div>
        <Field label="上下文窗口（token）" hint="选填，按厂商文档登记；登记后服务端在发送前检查输入规模，超限提示缩小范围">
          <Input type="number" min={1024} step={1} value={cw} onChange={(e) => setCw(e.target.value)} />
        </Field>
        <Notice tone="gamboge">请只使用服务条款明确「API 数据不用于训练」的供应商。</Notice>
      </div>
    </Dialog>
  )
}

// DEV-UX01（D-052 第 1 条）：只收录满足"API 数据不用于训练"准入条件的供应商；模型名只是建议，以控制台为准。
type QuickRole = 'default' | 'tier_economy' | 'tier_quality' | 'metric_screenshot'
const quickRoles: { key: QuickRole; label: string; hint: string }[] = [
  { key: 'default', label: '主力模型', hint: '必填。没有单独指定的任务都用它' },
  { key: 'tier_economy', label: '经济档模型', hint: '选填。偏好里切到经济档时所有任务改用它，适合便宜快速的模型' },
  { key: 'tier_quality', label: '质量档模型', hint: '选填。偏好里切到质量档时所有任务改用它' },
  { key: 'metric_screenshot', label: '图片识别模型', hint: '选填。数据截图识别必须用支持图片输入的模型' },
]
const templates: { id: string; name: string; base: string; models: Partial<Record<QuickRole, string>>; note: string }[] = [
  {
    id: 'bailian', name: '阿里云百炼', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: { default: 'qwen-plus', tier_economy: 'qwen-turbo', tier_quality: 'qwen-max', metric_screenshot: 'qwen-vl-plus' },
    note: '使用按量付费 API。模型名是建议值，以百炼控制台"模型广场"为准。',
  },
  {
    id: 'ark', name: '火山方舟', base: 'https://ark.cn-beijing.volces.com/api/v3', models: {},
    note: '模型处填写方舟控制台里的模型名或推理接入点 ID（ep- 开头）。不要签署数据授权协议。',
  },
  { id: 'custom', name: '其他 OpenAI 兼容接口', base: '', models: {}, note: '接口地址以 /v1 结尾。请确认服务条款写明 API 数据不用于训练。' },
]

function QuickSetupDialog({ desktop, onGoLocalAI, onClose }: { desktop: boolean; onGoLocalAI: () => void; onClose: () => void }) {
  const [tpl, setTpl] = useState(templates[0])
  const [name, setName] = useState(templates[0].name)
  const [base, setBase] = useState(templates[0].base)
  const [key, setKey] = useState('')
  const [roles, setRoles] = useState<Record<QuickRole, string>>({ default: '', tier_economy: '', tier_quality: '', metric_screenshot: '', ...templates[0].models })
  const [discovered, setDiscovered] = useState<string[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [busy, setBusy] = useState(false)
  const clearDraft = useSettingsDraft(!!key || name !== templates[0].name || base !== templates[0].base || JSON.stringify(roles) !== JSON.stringify({ default: '', tier_economy: '', tier_quality: '', metric_screenshot: '', ...templates[0].models }), busy || discovering)
  const switchToLocal = () => {
    clearDraft()
    onClose()
    onGoLocalAI()
  }
  const inv = useInvalidate()
  const choose = (id: string) => {
    const t = templates.find((x) => x.id === id) ?? templates[0]
    setTpl(t)
    setName(t.name)
    setBase(t.base)
    setRoles({ default: '', tier_economy: '', tier_quality: '', metric_screenshot: '', ...t.models })
    // 换了供应商模板，之前拉的模型列表不再适用。
    setDiscovered([])
  }
  // 只拉列表填进下拉，不创建供应商：点「保存并测试」才真正写入。
  const discover = async () => {
    setDiscovering(true)
    try {
      const r = await post<{ models: string[]; count: number }>('/model-providers/models', { base_url: base, api_key: key })
      setDiscovered(r.models)
      toast.success(`获取到 ${r.count} 个模型`, { description: '按用途选好后，点「保存并测试」才写入配置' })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setDiscovering(false)
    }
  }
  const save = async () => {
    const assign = Object.fromEntries(quickRoles.map((r) => [r.key, roles[r.key].trim()]).filter(([, m]) => m))
    const models = [...new Set(Object.values(assign))]
    setBusy(true)
    try {
      const p = await post<Provider & { assigned: QuickRole[]; kept: QuickRole[] }>('/model-providers', { name, base_url: base, api_key: key, models, assign })
      const label = (k: QuickRole) => quickRoles.find((r) => r.key === k)?.label ?? k
      const t = await post<{ ok: boolean; result: string }>(`/model-providers/${p.id}/test`)
      const parts = [p.assigned.length ? `已设置：${p.assigned.map(label).join('、')}` : '', p.kept.length ? `保留原有：${p.kept.map(label).join('、')}` : ''].filter(Boolean)
      t.ok ? toast.success(t.result, { description: parts.join('；') }) : toast.error(t.result, { description: parts.join('；') })
      inv(['providers'], ['routes'], ['ai-status'], ['dashboard'], ['next-actions'])
      onClose()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onClose={onClose} title="快速配置模型" desc="选一个供应商、填一次密钥，按用途填模型名。只会写入还空着的任务路由，已有的配置不会被覆盖。" width="max-w-lg"
      footer={<><Button variant="ghost" disabled={busy || discovering} onClick={onClose}>取消</Button>
        <Button variant="primary" loading={busy} onClick={save} disabled={!name.trim() || !base.trim() || !key.trim() || !roles.default.trim()}>保存并测试</Button></>}>
      <div className="space-y-4">
        {desktop && <ExecutionLocationSwitch onSwitchToLocal={switchToLocal} />}
        <div className="grid grid-cols-3 gap-2">
          {templates.map((t) => (
            <button key={t.id} type="button" onClick={() => choose(t.id)}
              className={`cursor-pointer rounded-lg border px-3 py-2 text-left text-[13px] transition ${tpl.id === t.id ? 'border-ink-400 bg-ink-50 font-medium text-ink-800' : 'border-mist-200 text-mist-600 hover:border-mist-300'}`}>{t.name}</button>
          ))}
        </div>
        <p className="text-[12.5px] text-mist-500">{tpl.note}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="名称"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="API 密钥"><Input type="password" autoFocus value={key} onChange={(e) => setKey(e.target.value)} autoComplete="new-password" className="font-mono text-[13px]" /></Field>
        </div>
        <div>
          <Field label="接口地址" hint="OpenAI 兼容地址通常以 /v1 结尾（由后端服务器发起请求）"><Input value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://api.example.com/v1" className="font-mono text-[13px]" /></Field>
          <LoopbackBaseUrlNotice baseUrl={base} desktop={desktop} onSwitchToLocal={switchToLocal} />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-mist-500">{discovered.length > 0 ? `已获取 ${discovered.length} 个模型，下面按用途选` : '填好密钥后可以拉取模型列表，也可以直接手填模型名'}</span>
          <Button type="button" size="sm" variant="ghost" loading={discovering} disabled={!base.trim() || !key.trim()} onClick={(e) => { e.preventDefault(); void discover() }}>获取可用模型</Button>
        </div>
        {quickRoles.map((r) => (
          <Field key={r.key} label={r.label} hint={r.hint}>
            {discovered.length > 0 ? (
              <Select value={roles[r.key]} onChange={(e) => setRoles({ ...roles, [r.key]: e.target.value })} className="font-mono text-[13px]">
                <option value="">{r.key === 'default' ? '请选择模型' : '可留空'}</option>
                {[...new Set([...discovered, ...(roles[r.key] ? [roles[r.key]] : [])])].map((m) => <option key={m} value={m}>{m}</option>)}
              </Select>
            ) : (
              <Input value={roles[r.key]} onChange={(e) => setRoles({ ...roles, [r.key]: e.target.value })} placeholder={r.key === 'default' ? '模型名' : '可留空'} className="font-mono text-[13px]" />
            )}
          </Field>
        ))}
        <Notice tone="gamboge">请只使用服务条款明确「API 数据不用于训练」的供应商。保存后会用主力模型做一次连通测试，产生少量 token 费用。</Notice>
      </div>
    </Dialog>
  )
}

const keyRoutes = ['default', 'tier_economy', 'tier_quality', 'metric_screenshot', 'image_gen']

// OPT-A01：把底层 60+ task_type 收拢成三个业务槽位。保存时写回真实路由：
// 主写作 = default + agent_chat，轻量辅助 = tier_economy，视觉识图 = metric_screenshot。
type SlotKey = 'main' | 'light' | 'vision'
interface SlotPick { provider_id: string; model: string }
const modelSlots: { key: SlotKey; title: string; desc: string; tasks: string[]; need: 'tools' | 'vision' | 'none' }[] = [
  { key: 'main', title: '主写作与对话', desc: '长文、快写、大纲、对话改写；必须支持对话与原生工具调用', tasks: ['default', 'agent_chat'], need: 'tools' },
  { key: 'light', title: '轻量辅助', desc: '标签、摘要、评论拟稿等短任务；可与主模型相同', tasks: ['tier_economy'], need: 'none' },
  { key: 'vision', title: '视觉识图', desc: '数据截图与图片理解；必须支持图片输入', tasks: ['metric_screenshot'], need: 'vision' },
]

function ThreeSlotCard({ providers }: { providers: Provider[] }) {
  const { data, refetch } = useQuery({ queryKey: ['routes'], queryFn: () => get<ModelRoute[]>('/model-routes') })
  const [routes, setRoutes] = useState<ModelRoute[]>([])
  const [picks, setPicks] = useState<Record<SlotKey, SlotPick>>({
    main: { provider_id: '', model: '' }, light: { provider_id: '', model: '' }, vision: { provider_id: '', model: '' },
  })
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const inv = useInvalidate()
  useSettingsDraft(dirty, busy)
  useEffect(() => {
    if (!data) return
    setRoutes(data)
    const pick = (tasks: string[]): SlotPick => {
      const r = data.find((x) => tasks.includes(x.task_type))
      return { provider_id: r?.provider_id ?? '', model: r?.model ?? '' }
    }
    setPicks({ main: pick(['default', 'agent_chat']), light: pick(['tier_economy']), vision: pick(['metric_screenshot']) })
    setDirty(false)
  }, [data])
  const active = providers.filter((p) => p.status === 'active')
  const capOf = (pick: SlotPick) => providers.find((p) => p.id === pick.provider_id)?.capabilities?.find((c) => c.model === pick.model)
  const setPick = (key: SlotKey, patch: Partial<SlotPick>) => {
    setPicks((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }))
    setDirty(true)
  }
  const changeProvider = (key: SlotKey, providerID: string) => {
    const p = providers.find((x) => x.id === providerID)
    const slot = modelSlots.find((s) => s.key === key)
    const visionModel = p?.models.find((m) => p.capabilities?.find((c) => c.model === m)?.vision_ok === true)
    const model = slot?.need === 'vision' && visionModel ? visionModel : (p?.models[0] ?? '')
    setPick(key, { provider_id: providerID, model })
  }
  const applyMain = () => {
    if (!picks.main.provider_id || !picks.main.model) {
      toast.error('先选择主写作模型，再套用')
      return
    }
    setPicks((prev) => ({ ...prev, light: { ...prev.main }, vision: { ...prev.main } }))
    setDirty(true)
  }
  const save = async () => {
    if (!picks.main.provider_id || !picks.main.model) return toast.error('主写作模型必填')
    const mainCap = capOf(picks.main)
    if (mainCap?.tools_ok !== true) {
      return toast.error('主写作模型必须先通过「对话 + 工具调用」自检，请在供应商卡片点「自检」')
    }
    const visionCap = capOf(picks.vision)
    if (picks.vision.provider_id && visionCap?.vision_ok !== true) {
      return toast.error('视觉识图模型必须先通过「看图」自检，否则截图识别会失败')
    }
    setBusy(true)
    try {
      let next = routes
      for (const slot of modelSlots) {
        const pick = picks[slot.key]
        next = next.map((r) => slot.tasks.includes(r.task_type)
          ? { ...r, provider_id: pick.provider_id || null, model: pick.model }
          : r)
      }
      setRoutes(await put<ModelRoute[]>('/model-routes', next.map((r) => ({
        task_type: r.task_type, provider_id: r.provider_id || null, model: r.model,
        fallback_provider_id: r.fallback_provider_id || null, fallback_model: r.fallback_model ?? '',
      }))))
      toast.success('三槽位已保存，主写作与识图路由已统一')
      await refetch()
      inv(['ai-status'])
      setDirty(false)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const mainMixed = data ? data.find((r) => r.task_type === 'default')?.provider_id !== data.find((r) => r.task_type === 'agent_chat')?.provider_id
    || data.find((r) => r.task_type === 'default')?.model !== data.find((r) => r.task_type === 'agent_chat')?.model : false
  return (
    <Card>
      <CardHeader title="写作与识图模型（三槽位）"
        desc="只配三件事：主写作与对话、轻量辅助、视觉识图。主写作需通过对话+工具自检，识图需通过看图自检；保存后所有写作、智能体与截图任务都指向已验证模型。"
        action={<div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={applyMain}>套用主模型</Button>
          <Button size="sm" variant="primary" loading={busy} onClick={save}>保存三槽位</Button>
        </div>} />
      {mainMixed && <div className="border-b border-orange-100 bg-orange-50 px-5 py-2 text-[12.5px] text-orange-800">
        当前「默认模型」与「智能体对话」指向不同模型；保存后会统一为主写作模型。
      </div>}
      <div className="grid grid-cols-1 gap-3 p-5 lg:grid-cols-3">
        {modelSlots.map((slot) => {
          const pick = picks[slot.key]
          const cap = capOf(pick)
          const bad = slot.need === 'tools' ? cap?.tools_ok === false : slot.need === 'vision' ? cap?.vision_ok === false : false
          const untested = slot.need !== 'none' && (!cap || (slot.need === 'tools' ? cap.tools_ok === null : cap.vision_ok === null))
          return (
            <div key={slot.key} className={`space-y-2 rounded-lg border p-3 ${bad ? 'border-red-200 bg-red-50/40' : 'border-mist-100'}`}>
              <div className="flex items-center gap-2">
                <span className="text-[13.5px] font-semibold text-mist-900">{slot.title}</span>
                {slot.need === 'tools' && <CapabilityTag label="工具调用" ok={cap?.tools_ok} />}
                {slot.need === 'vision' && <CapabilityTag label="看图" ok={cap?.vision_ok} />}
              </div>
              <p className="min-h-8 text-[12px] leading-snug text-mist-500">{slot.desc}</p>
              <Select aria-label={`${slot.title} 供应商`} value={pick.provider_id} onChange={(e) => changeProvider(slot.key, e.target.value)}>
                <option value="">{slot.key === 'light' ? '跟随默认模型' : '请选择供应商'}</option>
                {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Select aria-label={`${slot.title} 模型`} value={pick.model} disabled={!pick.provider_id}
                onChange={(e) => setPick(slot.key, { model: e.target.value })}>
                {!pick.provider_id && <option value="">—</option>}
                {providers.find((p) => p.id === pick.provider_id)?.models.map((m) => <option key={m} value={m}>{m}</option>)}
              </Select>
              {(bad || untested) && <p className="text-[11.5px] leading-snug text-danger">
                {bad ? (slot.need === 'tools' ? '该模型未通过工具调用自检' : '该模型未通过看图自检') : '该模型还没有核心能力自检结果，请先点供应商卡片的「自检」'}
              </p>}
            </div>
          )
        })}
      </div>
    </Card>
  )
}

function RoutesCard({ providers }: { providers: Provider[] }) {
  const { data, refetch } = useQuery({ queryKey: ['routes'], queryFn: () => get<ModelRoute[]>('/model-routes') })
  const [routes, setRoutes] = useState<ModelRoute[]>([])
  const [busy, setBusy] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const inv = useInvalidate()
  useEffect(() => setRoutes(data ?? []), [data])
  useSettingsDraft(JSON.stringify(routes) !== JSON.stringify(data ?? []), busy)
  const custom = routes.filter((r) => !keyRoutes.includes(r.task_type) && r.provider_id).length
  const set = (i: number, p: Partial<ModelRoute>) => setRoutes(routes.map((r, j) => (j === i ? { ...r, ...p } : r)))
  const save = async () => {
    setBusy(true)
    try {
      setRoutes(await put<ModelRoute[]>('/model-routes', routes.map((r) => ({
        task_type: r.task_type, provider_id: r.provider_id || null, model: r.model,
        fallback_provider_id: r.fallback_provider_id || null, fallback_model: r.fallback_model ?? '',
      }))))
      toast.success('任务路由已保存')
      await refetch()
      inv(['ai-status'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const active = providers.filter((p) => p.status === 'active')
  return (
    <Card data-testid="s02-routing">
      <CardHeader title="任务路由" desc="每类任务可以指定不同模型和备用模型。主模型网络错误、限流或超时时自动改用备用模型。未指定的任务使用「默认模型」；经济档 / 质量档在个人偏好中切换。"
        action={<div className="flex items-center gap-2">
          <Badge>共 {routes.length} 类</Badge>
          <Button size="sm" variant="primary" loading={busy} onClick={save}>保存路由</Button>
        </div>} />
      <div className="overflow-x-auto">
        <div className="min-w-[760px]">
          <div className="grid grid-cols-[160px_1fr_1fr_1fr_1fr] gap-3 border-b border-mist-100 px-5 py-2 text-[12px] text-mist-400">
            <span>任务</span><span>供应商</span><span>模型</span><span>备用供应商</span><span>备用模型</span>
          </div>
          <div className="divide-y divide-mist-100">
        {routes.map((r, i) => {
          if (!showAll && !keyRoutes.includes(r.task_type)) return null
          const prov = providers.find((p) => p.id === r.provider_id)
          const fb = providers.find((p) => p.id === r.fallback_provider_id)
          return (
            <div key={r.task_type} className="grid grid-cols-[160px_1fr_1fr_1fr_1fr] items-center gap-3 px-5 py-2.5">
              <div className="text-[13.5px] font-medium text-mist-800">{r.label}{r.task_type === 'default' && <Badge tone="ink" className="ml-1.5">必填</Badge>}</div>
              <Select aria-label={`${r.label} 供应商`} value={r.provider_id ?? ''} onChange={(e) => {
                const p = providers.find((x) => x.id === e.target.value)
                set(i, { provider_id: e.target.value || null, model: p?.models[0] ?? '' })
              }}>
                <option value="">{r.task_type === 'default' ? '未配置' : '使用默认模型'}</option>
                {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Select aria-label={`${r.label} 模型`} value={r.model} disabled={!prov} onChange={(e) => set(i, { model: e.target.value })}>
                {!prov && <option value="">—</option>}
                {prov?.models.map((m) => <option key={m} value={m}>{m}</option>)}
              </Select>
              <Select aria-label={`${r.label} 备用供应商`} value={r.fallback_provider_id ?? ''} disabled={!prov} onChange={(e) => {
                const p = providers.find((x) => x.id === e.target.value)
                set(i, { fallback_provider_id: e.target.value || null, fallback_model: p?.models[0] ?? '' })
              }}>
                <option value="">不设备用</option>
                {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Select aria-label={`${r.label} 备用模型`} value={r.fallback_model ?? ''} disabled={!fb} onChange={(e) => set(i, { fallback_model: e.target.value })}>
                {!fb && <option value="">—</option>}
                {fb?.models.map((m) => <option key={m} value={m}>{m}</option>)}
              </Select>
            </div>
          )
        })}
          </div>
        </div>
      </div>
      <button type="button" data-testid="s02-routing-all" onClick={() => setShowAll((v) => !v)}
        className="w-full cursor-pointer border-t border-mist-100 px-5 py-2.5 text-left text-[12.5px] text-mist-500 hover:bg-mist-50 hover:text-ink-700">
        {showAll ? '收起其他任务' : `其他 ${routes.length - keyRoutes.length} 类任务默认跟随主力模型，需要时再单独指定${custom ? `（已单独指定 ${custom} 类）` : ''} →`}
      </button>
    </Card>
  )
}

function SamplingCard() {
  const { data, refetch } = useQuery({ queryKey: ['settings'], queryFn: () => get<{ ai_sampling: { temperature: number | null } }>('/settings') })
  const [fixed, setFixed] = useState(false)
  const [value, setValue] = useState('0.7')
  const [busy, setBusy] = useState(false)
  useSettingsDraft(!!data && (fixed !== (data.ai_sampling.temperature !== null) || fixed && Number(value) !== data.ai_sampling.temperature), busy)
  useEffect(() => {
    if (!data) return
    setFixed(data.ai_sampling.temperature !== null)
    setValue(String(data.ai_sampling.temperature ?? 0.7))
  }, [data])
  if (!data) return null
  const save = async () => {
    setBusy(true)
    try {
      await put('/settings', { ai_sampling: { temperature: fixed ? Number(value) : null } })
      await refetch()
      toast.success('采样温度已保存')
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Card>
    <CardHeader title="采样温度" desc="默认按任务设置：标题和选题更发散，事实核查更稳定。部分模型会忽略此参数，以供应商支持为准。"
      action={<Switch checked={fixed} onChange={setFixed} label="统一温度" />} />
    <div className="space-y-4 p-5">
      {fixed
        ? <Field label="统一温度值" hint="0–2；建议 0.7，事实核查可设 0.2–0.4。"><Input type="number" min={0} max={2} step={0.1} value={value} onChange={e => setValue(e.target.value)} /></Field>
        : <p className="rounded-lg bg-mist-50 px-3 py-2.5 text-[12.5px] leading-relaxed text-mist-500">当前按任务自动取样：标题 / 选题更发散，事实核查更稳定。</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 pt-3">
        <p className="text-[11.5px] text-mist-500">修改后保存才会写入工作区设置。</p>
        <Button size="sm" loading={busy} onClick={save} disabled={fixed && (value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 2)}>保存采样温度</Button>
      </div>
    </div>
  </Card>
}

function LimitCard() {
  const { data } = useQuery({ queryKey: ['settings'], queryFn: () => get<{ ai_limit: AILimit }>('/settings') })
  const [limit, setLimit] = useState<AILimit | null>(null)
  useEffect(() => setLimit(data?.ai_limit ?? null), [data])
  if (!limit) return null
  const save = async (l: AILimit) => {
    setLimit(l)
    try {
      await put('/settings', { ai_limit: l })
      toast.success('已保存')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  return (
    <Card>
      <CardHeader title="每日 token 上限" desc="达到上限后，当天的 AI 功能暂停，写作、检查和推送不受影响。"
        action={<Switch checked={limit.enabled} onChange={(v) => save({ ...limit, enabled: v })} label="启用上限" />} />
      <div className="p-5">
        {limit.enabled ? (
          <div className="flex flex-wrap items-center gap-2">
            <Input type="number" min={1000} step={10000} value={limit.daily_tokens} className="w-48"
              onChange={(e) => setLimit({ ...limit, daily_tokens: Number(e.target.value) })} onBlur={() => save(limit)} />
            <span className="text-[13px] text-mist-500">token / 天</span>
            <span className="text-[11.5px] text-mist-400">修改后失焦自动保存；次日 00:00 重置。</span>
          </div>
        ) : (
          <p className="rounded-lg bg-mist-50 px-3 py-2.5 text-[12.5px] text-mist-500">当前未启用每日上限；开启后可设置工作区每天可用的 token 总量。</p>
        )}
      </div>
    </Card>
  )
}

// DEV-DR08（14 文档 4.6 第 2 条）：默认关闭；打开后每周一用经济档模型生成一次复盘草稿。
function WeeklyDraftCard() {
  const { data, refetch } = useQuery({ queryKey: ['settings'], queryFn: () => get<{ review_weekly_draft?: 'on' | 'off' }>('/settings') })
  const [busy, setBusy] = useState(false)
  useSettingsDraft(false, busy)
  if (!data) return null
  const on = data.review_weekly_draft === 'on'
  const save = async (v: boolean) => {
    setBusy(true)
    try {
      await put('/settings', { review_weekly_draft: v ? 'on' : 'off' })
      toast.success(v ? '已开启每周复盘草稿' : '已关闭每周复盘草稿')
      await refetch()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally { setBusy(false) }
  }
  return (
    <Card>
      <CardHeader title="每周复盘草稿" desc="每周一在后台用经济档模型，按近 30 天作品的第 7 天数据为每个账号生成一份复盘草稿，并发通知。草稿里的建议仍要逐条采纳；第 7 天数据少于 3 篇时不生成，只提醒先补数据。会消耗 AI 用量。"
        action={<div className="flex items-center gap-2">
          <Badge tone={on ? 'green' : 'gray'}>{on ? '已开启' : '默认关闭'}</Badge>
          <Switch checked={on} onChange={save} disabled={busy} label="每周复盘草稿" />
        </div>} />
      <div className="grid grid-cols-1 gap-3 p-5 text-[12.5px] text-mist-500 sm:grid-cols-3">
        <div className="rounded-lg bg-mist-50 px-3 py-2"><span className="text-mist-400">运行时间</span><div className="mt-0.5 font-medium text-mist-700">每周一 · 后台</div></div>
        <div className="rounded-lg bg-mist-50 px-3 py-2"><span className="text-mist-400">数据口径</span><div className="mt-0.5 font-medium text-mist-700">近 30 天作品第 7 天</div></div>
        <div className="rounded-lg bg-mist-50 px-3 py-2"><span className="text-mist-400">生成条件</span><div className="mt-0.5 font-medium text-mist-700">每个账号至少 3 篇</div></div>
      </div>
    </Card>
  )
}

export default function Models() {
  const { data: me } = useMe()
  const navigate = useNavigate()
  const isOwner = me?.role === 'owner'
  const desktop = isElectronDesktop(navigator.userAgent)
  const embedded = useEmbeddedSettings()
  const pageVisible = usePageVisible()
  // DEV-P08：隐藏页无请求；可见时按失败次数指数退避。
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['providers'],
    queryFn: () => get<Provider[]>('/model-providers'),
    refetchInterval: (q) => pagePollIntervalMs(pageVisible, 5000, q.state.fetchFailureCount),
    refetchIntervalInBackground: false,
  })
  const desktopPolicyQuery = useQuery({
    queryKey: ['desktop-policy', me?.workspace.id ?? ''],
    queryFn: () => get<DesktopPolicyState>('/desktop/policy'),
    enabled: desktop && !!me?.workspace.id && !me.admin_override,
    retry: false,
  })
  const [clientDiagnostics, setClientDiagnostics] = useState<DesktopClientDiagnostics | null>(null)
  const [dialog, setDialog] = useState<{ editing: Provider | null } | null>(null)
  const [quick, setQuick] = useState(false)
  const [testing, setTesting] = useState<string | null>(null)
  const [selfTesting, setSelfTesting] = useState<string | null>(null)
  const [selfTest, setSelfTest] = useState<{ providerName: string; result: SelfTestResult } | null>(null)
  const inv = useInvalidate()
  useSettingsDraft(false, testing !== null || selfTesting !== null)
  useEffect(() => {
    if (!desktop || !hasDesktopBridgeMethod('getClientDiagnostics')) return
    let cancelled = false
    void getDesktopClientDiagnostics().then((res) => {
      if (!cancelled && res.ok) setClientDiagnostics(res.diagnostics)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [desktop])
  if (isLoading) return <PageLoading />
  const list = data ?? []
  const goLocalAI = () => navigate('/settings/local/ai')
  const goDesktopPolicy = () => navigate('/settings/desktop-ai')
  const goAdmin = () => navigate('/settings/admin')
  const desktopPolicy = desktopPolicyQuery.data
  const desktopReady = !!desktopPolicy?.global_enabled && !!desktopPolicy.policy.enabled
  const test = async (p: Provider) => {
    setTesting(p.id)
    try {
      const r = await post<{ ok: boolean; result: string }>(`/model-providers/${p.id}/test`)
      r.ok ? toast.success(r.result) : toast.error(r.result)
      refetch()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setTesting(null)
    }
  }
  const runSelfTest = async (p: Provider) => {
    setSelfTesting(p.id)
    try {
      const r = await post<SelfTestResult>(`/model-providers/${p.id}/selftest`, {})
      setSelfTest({ providerName: p.name, result: r })
      await inv(['providers'], ['agent-bootstrap'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSelfTesting(null)
    }
  }
  const remove = async (p: Provider, confirmed = false): Promise<void> => {
    if (!confirmed && !(await confirm({ title: `删除「${p.name}」？`, desc: '密钥会一并删除。', confirmText: '删除', danger: true }))) return
    try {
      await del(`/model-providers/${p.id}`, { confirm: confirmed })
      inv(['providers'], ['routes'])
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirm_required') {
        if (await confirm({ title: '仍要删除？', desc: e.message, confirmText: '删除', danger: true })) return remove(p, true)
      } else toast.error(errorMessage(e))
    }
  }
  const toggle = async (p: Provider) => {
    await patch(`/model-providers/${p.id}`, { status: p.status === 'active' ? 'disabled' : 'active' }).catch((e) => toast.error(errorMessage(e)))
    refetch()
  }
  return (
    <div className="animate-fade-in space-y-6">
      <PageHeader title="模型配置" desc="接入工作区自己的大模型 API。密钥加密保存，仅所有者可修改。"
        action={<>
          {desktop && !embedded && <Button variant="ghost" onClick={() => window.open('ops-desktop://ui/settings', '_blank', 'noopener,noreferrer')}>客户端设置 ↗</Button>}
          {isOwner && <>
            <Button icon={<Plus className="size-4" />} onClick={() => setDialog({ editing: null })}>手动添加</Button>
            <Button variant="primary" icon={<Zap className="size-4" />} onClick={() => setQuick(true)}>快速配置</Button>
          </>}
        </>} />
      {!isOwner && <Notice tone="ink">{me?.role === 'viewer' ? '你是观察者，只能查看模型配置；密钥与路由由所有者或编辑者维护。' : '你是编辑者，可查看模型配置，但不能修改密钥或路由。'}</Notice>}
      {desktop && (
        <div data-testid="model-execution-location-bar" className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-ink-300 bg-ink-50/40 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Server className="size-4 shrink-0 text-ink-700" />
              <span className="text-[14px] font-semibold text-mist-900">后端服务器执行</span>
              <Badge tone="ink">当前页</Badge>
            </div>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-mist-600">
              由后端服务器统一发起请求，团队成员共享模型与路由，接口地址必须可被服务器直接访问（公网地址）。
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-mist-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Laptop className="size-4 shrink-0 text-mist-700" />
              <span className="text-[14px] font-semibold text-mist-900">本机客户端执行</span>
              {clientDiagnostics?.mode === 'desktop' ? (
                <Badge tone="green">此电脑运行中</Badge>
              ) : desktopReady ? (
                <Badge tone="ink">工作区已允许</Badge>
              ) : desktopPolicy ? (
                <Badge tone="gamboge">需先开启策略</Badge>
              ) : null}
            </div>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-mist-600">
              模型请求走此电脑网络（支持 <code className="font-mono">127.0.0.1</code>、Ollama、LM Studio 等本地/局域网接口），密钥仅存本机。
            </p>
            {me?.admin_override ? (
              <p className="mt-1.5 text-[12px] text-mist-500">系统管理员代访工作区时不能使用桌面 AI。</p>
            ) : desktopPolicy && !desktopPolicy.global_enabled ? (
              <p className="mt-1.5 text-[12px] text-gamboge-700">服务端尚未全局开启「桌面本机 AI」，需先由超管在系统管理启用。</p>
            ) : desktopPolicy && !desktopPolicy.policy.enabled ? (
              <p className="mt-1.5 text-[12px] text-gamboge-700">当前工作区尚未开启桌面 AI 策略，开启后即可按任务走本机客户端执行。</p>
            ) : null}
            {!me?.admin_override && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" onClick={goLocalAI}>前往本机 AI 配置</Button>
                <Button size="sm" variant="ghost" onClick={goDesktopPolicy}>
                  {desktopPolicy && desktopPolicy.global_enabled && !desktopPolicy.policy.enabled ? '去开启桌面 AI 策略' : '桌面 AI 策略'}
                </Button>
                {desktopPolicy && !desktopPolicy.global_enabled && me?.is_system_admin && (
                  <Button size="sm" variant="ghost" onClick={goAdmin}>前往系统管理</Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {list.length > 0 && <div className="flex flex-wrap items-end justify-between gap-2 border-t border-mist-100 pt-4">
        <div>
          <h2 className="text-[15px] font-semibold text-mist-900">模型供应商</h2>
          <p className="mt-0.5 text-[12.5px] text-mist-500">每张卡片对应一个 OpenAI 兼容接口；模型名与能力自检结果按供应商展示。</p>
        </div>
        <span className="text-[12px] text-mist-500">{list.length} 个供应商 · {list.reduce((count, provider) => count + provider.models.length, 0)} 个模型</span>
      </div>}
      {list.length === 0 ? (
        <>
          <Card>
            <Empty icon={<Cpu className="size-5" />} title="还没有配置模型" desc="没有模型时 AI 按钮不可用，写作、检查和推送不受影响。快速配置只需选供应商、填一次密钥，按用途填模型名。"
              action={isOwner ? <div className="flex flex-wrap items-center justify-center gap-2">
                <Button variant="primary" icon={<Zap className="size-4" />} onClick={() => setQuick(true)}>快速配置</Button>
                <Button icon={<Plus className="size-4" />} onClick={() => setDialog({ editing: null })}>手动添加</Button>
              </div> : undefined} />
          </Card>
          <Card className="@container">
            <CardHeader title="配置前先确认" desc="服务器执行要求接口可从公网访问；本机执行适合 Ollama、LM Studio 与回环地址。" />
            <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-3">
              <div className="rounded-lg bg-mist-50 px-3 py-2.5">
                <div className="text-[11.5px] text-mist-500">推荐接口</div>
                <div className="mt-0.5 text-[13.5px] font-medium text-mist-800">OpenAI 兼容 /v1</div>
              </div>
              <div className="rounded-lg bg-mist-50 px-3 py-2.5">
                <div className="text-[11.5px] text-mist-500">必填</div>
                <div className="mt-0.5 text-[13.5px] font-medium text-mist-800">地址 · 密钥 · 模型名</div>
              </div>
              <div className="rounded-lg bg-mist-50 px-3 py-2.5">
                <div className="text-[11.5px] text-mist-500">保存后</div>
                <div className="mt-0.5 text-[13.5px] font-medium text-mist-800">先自检再套用槽位</div>
              </div>
            </div>
          </Card>
        </>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {list.map((p) => (
            <Card key={p.id} className="group p-5">
              <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-600"><Cpu className="size-4.5" /></div>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="min-w-0 break-words text-[15px] font-semibold leading-snug text-mist-900">{p.name}</span>
                    {p.status === 'disabled' && <Badge>已停用</Badge>}
                    {p.status === 'active' && p.circuit_state === 'closed' && <Badge tone="green">运行中</Badge>}
                    {p.status === 'active' && p.circuit_state === 'half_open' && <Badge tone="gamboge">等待恢复探测</Badge>}
                    {p.status === 'active' && p.circuit_state === 'open' && <Badge tone="red">熔断中</Badge>}
                    <Badge>{p.models.length} 个模型</Badge>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-xs text-mist-500" title={p.base_url}>{p.base_url}</div>
                </div>
                {isOwner && (
                  <div className="flex shrink-0 opacity-0 transition group-hover:opacity-100">
                    <IconButton label="编辑" onClick={() => setDialog({ editing: p })}><Pencil className="size-3.5" /></IconButton>
                    <IconButton label="删除" className="hover:text-danger" onClick={() => remove(p)}><Trash2 className="size-3.5" /></IconButton>
                  </div>
                )}
              </div>
              {p.status === 'active' && p.circuit_state === 'open' && <p className="mt-2 text-xs text-danger">供应商暂不可用，约 {p.retry_after_seconds} 秒后恢复</p>}
              <div className="mt-3 space-y-1.5">
                {p.models.map((m) => {
                  const cap = p.capabilities?.find((c) => c.model === m)
                  const usable = usableSummary(cap, p.last_test_ok)
                  return (
                    // 结论行单独占一行：窄卡片里把长句塞进能力标签同一行会把「未测试」拆成两行。
                    <div key={m} data-testid="model-usable-row" className="rounded border border-mist-200 bg-white px-2 py-1.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="min-w-0 break-all font-mono text-[11.5px] leading-snug text-mist-700" title={m}>{m}</span>
                        <CapabilityTag label="工具调用" ok={cap?.tools_ok} />
                        <CapabilityTag label="看图" ok={cap?.vision_ok} />
                      </div>
                      {/* ST-04：直接给结论，不用用户自己解读标签。 */}
                      <div data-testid="model-usable" className={`mt-1 text-[11px] leading-snug ${usable.warn ? 'text-gamboge-700' : 'text-ink-600'}`}>{usable.text}</div>
                    </div>
                  )
                })}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-mist-100 pt-3 text-xs">
                <span className="font-mono text-mist-400">{p.key_mask}</span>
                {(p.input_price_micros_per_1k != null || p.price_per_1k_prompt != null) && (
                  <span className="text-mist-400">
                    {currencySymbol(p.price_currency)}{p.input_price_micros_per_1k != null ? p.input_price_micros_per_1k / 1000000 : p.price_per_1k_prompt} / 千 token
                  </span>
                )}
                {p.last_test_at && (p.last_test_ok ? <span className="flex items-center gap-1 text-ink-600"><CheckCircle2 className="size-3.5" />{fmtTime(p.last_test_at)} 测试通过</span>
                  : <span className="flex items-center gap-1 text-danger" title={p.last_test_result}><XCircle className="size-3.5" />测试失败</span>)}
                {(isOwner || me?.role === 'editor') && (
                  <div className="ml-auto flex items-center gap-2">
                    {isOwner && <Switch checked={p.status === 'active'} onChange={() => toggle(p)} label="启用" />}
                    <Button size="sm" variant="ghost" icon={<Activity className="size-3.5" />} loading={selfTesting === p.id}
                      onClick={() => runSelfTest(p)} title="探测对话、JSON、流式、出图、联网搜索、工具调用与看图能力">自检</Button>
                    {isOwner && <Button size="sm" variant="ghost" icon={<Plug className="size-3.5" />} loading={testing === p.id} onClick={() => test(p)}>测试</Button>}
                  </div>
                )}
              </div>
              {p.last_test_ok === false && <p className="mt-2 rounded bg-orange-50 px-2 py-1.5 text-xs text-orange-800">{p.last_test_result}</p>}
            </Card>
          ))}
        </div>
      )}
      {isOwner && list.length > 0 && <ThreeSlotCard providers={list} />}
      {isOwner && list.length > 0 && <RoutesCard providers={list} />}
      {isOwner && <SamplingCard />}
      {isOwner && !embedded && <LimitCard />}
      {isOwner && <WeeklyDraftCard />}
      {isOwner && dialog && <ProviderDialog editing={dialog.editing} desktop={desktop} onGoLocalAI={goLocalAI} onClose={() => setDialog(null)} />}
      {isOwner && quick && <QuickSetupDialog desktop={desktop} onGoLocalAI={goLocalAI} onClose={() => setQuick(false)} />}
      {selfTest && (
        <SelfTestDialog result={selfTest.result} onClose={() => setSelfTest(null)} />
      )}
    </div>
  )
}
