import { useState } from 'react'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { Button, Field, Input, Notice, Select } from '@/components/ui'
import { errorMessage, patch, post } from '@/lib/api'
import { isEnterWithoutComposition } from '@/lib/keyboard'
import { useInvalidate } from '@/lib/session'
import { useSettingsDraft } from '@/lib/desktop-settings'
import type { Provider } from '@/lib/types'
import { ExecutionLocationSwitch, LoopbackBaseUrlNotice } from './ExecutionLocationBar'

export function ProviderDialog({ editing, desktop, onGoLocalAI, onClose }: { editing: Provider | null; desktop: boolean; onGoLocalAI: () => void; onClose: () => void }) {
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
          <Field label="接口地址" hint="以 /v1 结尾的 OpenAI 兼容地址（由后端服务器发起请求）"><Input value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://api.example.com/v1" className="font-mono text-sm" /></Field>
          <LoopbackBaseUrlNotice baseUrl={base} desktop={desktop} onSwitchToLocal={switchToLocal} />
        </div>
        <Field label="API 密钥" hint={editing ? `已保存：${editing.key_mask}。留空则不修改。` : '加密保存，页面只显示脱敏值'}>
          <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="new-password" className="font-mono text-sm" />
        </Field>
        <Field label={<span className="flex items-center justify-between gap-2">可用模型<Button type="button" size="sm" variant="ghost" loading={discovering} disabled={!base.trim()} onClick={(e) => { e.preventDefault(); void discover() }}>获取可用模型</Button></span>} hint="按选择顺序排列，第一个用于连通测试。勾选后点「保存」才写入配置。">
          <div className="rounded-lg border border-mist-200 bg-white">
            <div className="flex min-h-9 flex-wrap items-center gap-1.5 px-2 py-1.5">
              {models.length === 0 && <span className="text-xs text-mist-400">还没有选择模型</span>}
              {models.map((m, i) => (
                <span key={m} className="inline-flex items-center gap-1 rounded-md bg-ink-50 py-0.5 pl-1.5 pr-1 text-xs text-ink-800">
                  {i === 0 && <span className="rounded bg-ink-600 px-1 text-xs leading-4 text-white">主</span>}
                  <span className="font-mono">{m}</span>
                  <button type="button" aria-label={`移除 ${m}`} className="cursor-pointer rounded px-0.5 text-mist-400 hover:text-danger" onClick={() => toggleModel(m)}>×</button>
                </span>
              ))}
              <button type="button" className="ml-auto shrink-0 cursor-pointer rounded-md px-2 py-0.5 text-xs text-ink-700 hover:bg-ink-50" onClick={() => setPickerOpen((v) => !v)}>
                {pickerOpen ? '收起' : `选择模型${options.length ? `（${options.length}）` : ''}`}
              </button>
            </div>
            {pickerOpen && (
              <div className="border-t border-mist-100">
                <div className="scrollbar-thin max-h-44 overflow-y-auto p-1.5">
                  {options.length === 0 && <p className="px-2 py-3 text-center text-xs text-mist-400">先填接口地址和密钥，点「获取可用模型」；也可以在下面手动添加</p>}
                  {options.map((o) => (
                    <label key={o} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-mist-50">
                      <input type="checkbox" className="accent-ink-600" checked={models.includes(o)} onChange={() => toggleModel(o)} />
                      <span className="truncate font-mono">{o}</span>
                    </label>
                  ))}
                </div>
                <div className="flex gap-1.5 border-t border-mist-100 p-1.5">
                  <Input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="手动添加模型名" className="h-8 font-mono text-xs"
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
