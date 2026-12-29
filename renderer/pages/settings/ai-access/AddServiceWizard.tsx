import { useState } from 'react'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { Button, Field, Input, Notice, Select } from '@/components/ui'
import { errorMessage, post } from '@/lib/api'
import { useInvalidate } from '@/lib/session'
import { useSettingsDraft } from '@/lib/desktop-settings'
import type { Provider } from '@/lib/types'
import { ExecutionLocationSwitch, LoopbackBaseUrlNotice } from './ExecutionLocationBar'
import { SelfTestDialog } from './SelfTestDialog'
import type { QuickRole, SelfTestResult } from './types'

// AI-23（B04 / CL-06，docs/52 §4.3 流程 A、§5.2 B04；docs/53 §4.17）：
// 统一「添加 AI 服务」三步向导，融合旧快速配置（模板 + assign/kept）与手动添加
// （模型发现、手动模型名、价格/币种/上下文窗口、回环防呆）。
// 契约不变：POST /model-providers（assign 仅创建时生效，后端固定 4 key、ON CONFLICT DO NOTHING）、
// POST /model-providers/models（只读发现）、POST /model-providers/{id}/test（连通测试）、
// POST /model-providers/{id}/selftest（能力自检，仅显式点击）。

export const WIZARD_STEPS = [
  { key: 'service', index: 1, title: '选择服务', short: '服务' },
  { key: 'models', index: 2, title: '模型与测试', short: '模型' },
  { key: 'usage', index: 3, title: '用途分配', short: '用途' },
] as const

// 与后端 model_settings.go quickRoles 完全一致的 4 个用途 key；不得在此新增 image_gen/asr 等键。
export const WIZARD_ROLE_KEYS = ['default', 'tier_economy', 'tier_quality', 'metric_screenshot'] as const
export type WizardRoleKey = (typeof WIZARD_ROLE_KEYS)[number]

export const WIZARD_ROLES: { key: WizardRoleKey; label: string; hint: string }[] = [
  { key: 'default', label: '主力模型', hint: '必填。没有单独指定的任务都用它' },
  { key: 'tier_economy', label: '经济档模型', hint: '选填。偏好里切到经济档时所有任务改用它，适合便宜快速的模型' },
  { key: 'tier_quality', label: '质量档模型', hint: '选填。偏好里切到质量档时所有任务改用它' },
  { key: 'metric_screenshot', label: '图片识别模型', hint: '选填。数据截图识别必须用支持图片输入的模型' },
]

export interface WizardTemplate {
  id: string
  name: string
  base: string
  models: Partial<Record<QuickRole, string>>
  note: string
}

// DEV-UX01（D-052 第 1 条）：只收录满足“API 数据不用于训练”准入条件的供应商；模型名只是建议，以控制台为准。
export const WIZARD_TEMPLATES: WizardTemplate[] = [
  {
    id: 'bailian', name: '阿里云百炼', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: { default: 'qwen-plus', tier_economy: 'qwen-turbo', tier_quality: 'qwen-max', metric_screenshot: 'qwen-vl-plus' },
    note: '使用按量付费 API。模型名是建议值，以百炼控制台“模型广场”为准。',
  },
  {
    id: 'ark', name: '火山方舟', base: 'https://ark.cn-beijing.volces.com/api/v3', models: {},
    note: '模型处填写方舟控制台里的模型名或推理接入点 ID（ep- 开头）。不要签署数据授权协议。',
  },
  {
    id: 'custom', name: '其他 OpenAI 兼容接口', base: '', models: {},
    note: '接口地址以 /v1 结尾。请确认服务条款写明 API 数据不用于训练。',
  },
]

/** 只收集 4 个用途 key 上非空的模型名；空值不进 assign（后端只写空路由）。 */
export function buildAssignPayload(roles: Record<QuickRole, string>): Partial<Record<QuickRole, string>> {
  const assign: Partial<Record<QuickRole, string>> = {}
  for (const key of WIZARD_ROLE_KEYS) {
    const model = roles[key]?.trim()
    if (model) assign[key] = model
  }
  return assign
}

/** 发现结果并入可选项：保留已有顺序与手动模型，新模型追加在后，不重排已选模型顺序。 */
export function mergeDiscoveredOptions(prev: string[], incoming: string[]): string[] {
  const next = [...prev]
  for (const model of incoming) {
    const value = model?.trim()
    if (value && !next.includes(value)) next.push(value)
  }
  return next
}

/** 模板建议模型按用途顺序去重，作为初始已选模型（第一个用于连通测试/卡片显示）。 */
export function templateModels(template: WizardTemplate): string[] {
  const out: string[] = []
  for (const key of WIZARD_ROLE_KEYS) {
    const model = template.models[key]?.trim()
    if (model && !out.includes(model)) out.push(model)
  }
  return out
}

/** 保存成功后需要失效的既有 queryKey：providers/routes/ai-status 为现存键，ai-overview 为 AI-15 只读聚合键（AI-27 装配）。 */
export function wizardInvalidateKeys(): unknown[][] {
  return [['providers'], ['routes'], ['ai-status'], ['dashboard'], ['next-actions'], ['ai-overview']]
}

export interface AddServiceWizardProps {
  desktop: boolean
  onGoLocalAI: () => void
  onClose: () => void
  /** 当前登录角色；缺省视为 owner（独立渲染/测试）。editor/viewer 禁用全部写控件。 */
  role?: string
  /** AI-27 装配：跳转到角色卡区域（focus=roles）；不传时「去角色卡」仅关闭向导。 */
  onGoRoles?: () => void
  /** 保存成功后的非阻断回调（AI-27 可用于页面级引导）；向导自身先展示完成面板。 */
  onSaved?: (info: { provider: Provider; assigned: QuickRole[]; kept: QuickRole[] }) => void
}

interface CreateProviderResponse extends Provider {
  assigned?: QuickRole[]
  kept?: QuickRole[]
}

interface SavedResult {
  provider: Provider
  assigned: QuickRole[]
  kept: QuickRole[]
  testOk: boolean
  testResult: string
}

const emptyRoles = (): Record<QuickRole, string> => ({ default: '', tier_economy: '', tier_quality: '', metric_screenshot: '' })

export function AddServiceWizard({ desktop, onGoLocalAI, onClose, role, onGoRoles, onSaved }: AddServiceWizardProps) {
  const canManage = role === undefined || role === 'owner'
  const [step, setStep] = useState(0)
  const [done, setDone] = useState(false)
  const [tplId, setTplId] = useState(WIZARD_TEMPLATES[0].id)
  const [name, setName] = useState(WIZARD_TEMPLATES[0].name)
  const [base, setBase] = useState(WIZARD_TEMPLATES[0].base)
  const [key, setKey] = useState('')
  const [roles, setRoles] = useState<Record<QuickRole, string>>(() => ({ ...emptyRoles(), ...WIZARD_TEMPLATES[0].models }))
  const [models, setModels] = useState<string[]>(() => templateModels(WIZARD_TEMPLATES[0]))
  const [options, setOptions] = useState<string[]>(() => templateModels(WIZARD_TEMPLATES[0]))
  const [manual, setManual] = useState('')
  const [discovering, setDiscovering] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selfTesting, setSelfTesting] = useState(false)
  const [selfTest, setSelfTest] = useState<SelfTestResult | null>(null)
  const [saved, setSaved] = useState<SavedResult | null>(null)
  // 价格/币种/上下文窗口：供应商级字段（CL-05=A，本期不下沉模型级），收进高级折叠。
  const [pp, setPp] = useState('')
  const [pc, setPc] = useState('')
  const [currency, setCurrency] = useState('CNY')
  const [cw, setCw] = useState('')
  const inv = useInvalidate()

  const clearDraft = useSettingsDraft(
    !!key.trim() || name !== WIZARD_TEMPLATES[0].name || base !== WIZARD_TEMPLATES[0].base
      || models.length > 0 || Object.values(roles).some((v) => !!v.trim())
      || pp !== '' || pc !== '' || cw !== '',
    busy || discovering || selfTesting,
  )

  const switchToLocal = () => {
    clearDraft()
    onClose()
    onGoLocalAI()
  }

  const chooseTemplate = (id: string) => {
    const tpl = WIZARD_TEMPLATES.find((x) => x.id === id) ?? WIZARD_TEMPLATES[0]
    setTplId(tpl.id)
    setName(tpl.name)
    setBase(tpl.base)
    setRoles({ ...emptyRoles(), ...tpl.models })
    const suggested = templateModels(tpl)
    setModels(suggested)
    setOptions(suggested)
  }

  // 只读发现：只拉模型列表填本地选项，不创建供应商；点「保存并测试」才真正写入。
  const discover = async () => {
    if (!base.trim() || !key.trim() || !canManage) return
    setDiscovering(true)
    try {
      const r = await post<{ models: string[]; count: number }>('/model-providers/models', {
        base_url: base.trim(),
        api_key: key.trim(),
      })
      setOptions((prev) => mergeDiscoveredOptions(prev, r.models))
      toast.success(`获取到 ${r.count} 个模型`, { description: '勾选模型后继续；点「保存并测试」才会写入配置' })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setDiscovering(false)
    }
  }

  const toggleModel = (model: string) => {
    if (models.includes(model)) {
      // 移除已选模型时同步清掉引用它的用途，避免 assign 指向不在 models 里的模型（后端会拒）。
      setModels(models.filter((x) => x !== model))
      setRoles((prev) => {
        const next = { ...prev }
        for (const k of WIZARD_ROLE_KEYS) if (next[k] === model) next[k] = ''
        return next
      })
    } else {
      setModels([...models, model])
    }
  }

  const moveModel = (index: number, direction: -1 | 1) => {
    setModels((prev) => {
      const target = index + direction
      if (target < 0 || target >= prev.length) return prev
      const next = [...prev]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const addManual = () => {
    const value = manual.trim()
    if (!value) return
    setOptions((prev) => (prev.includes(value) ? prev : [...prev, value]))
    setModels((prev) => (prev.includes(value) ? prev : [...prev, value]))
    setManual('')
  }

  // A8：内部按 micros/千 token 落库；页面仍以“元/千 token”输入，负值表示清除。
  const priceMicros = (value: string) => {
    if (value.trim() === '') return -1
    const n = Number(value)
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000000) : -1
  }

  const step1Valid = !!name.trim() && !!base.trim() && !!key.trim() && canManage
  const step2Valid = models.length > 0 && canManage
  const step3Valid = models.length > 0 && !!roles.default.trim() && canManage

  const save = async () => {
    if (!canManage || busy) return
    const assign = buildAssignPayload(roles)
    const invalidModel = Object.values(assign).find((m) => m && !models.includes(m))
    if (invalidModel) {
      toast.error(`用途模型「${invalidModel}」不在已选模型列表，请返回第 2 步添加`)
      setStep(1)
      return
    }
    setBusy(true)
    try {
      // 与旧 QuickSetupDialog 完全一致的创建 + assign 契约；价格/上下文为 additive 供应商级字段。
      const created = await post<CreateProviderResponse>('/model-providers', {
        name: name.trim(),
        base_url: base.trim(),
        api_key: key.trim(),
        models,
        assign,
        input_price_micros_per_1k: priceMicros(pp),
        output_price_micros_per_1k: priceMicros(pc),
        price_currency: currency,
        context_window_tokens: cw.trim() ? Number(cw) : null,
      })
      // 保存后仍自动做一次连通测试（F-17）；只测连通，不跑能力自检。
      const test = await post<{ ok: boolean; result: string }>(`/model-providers/${created.id}/test`, {})
      const label = (k: QuickRole) => WIZARD_ROLES.find((r) => r.key === k)?.label ?? k
      const parts = [
        created.assigned?.length ? `已设置：${created.assigned.map(label).join('、')}` : '',
        created.kept?.length ? `保留原有：${created.kept.map(label).join('、')}` : '',
      ].filter(Boolean)
      test.ok ? toast.success(test.result, { description: parts.join('；') }) : toast.error(test.result, { description: parts.join('；') })
      // 刷新 overview/providers/routes 及旧入口依赖的查询键（invalidate 既有 queryKey）。
      await inv(...wizardInvalidateKeys())
      const result: SavedResult = {
        provider: created,
        assigned: created.assigned ?? [],
        kept: created.kept ?? [],
        testOk: test.ok,
        testResult: test.result,
      }
      setSaved(result)
      setDone(true)
      onSaved?.({ provider: created, assigned: result.assigned, kept: result.kept })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // 能力自检只允许由用户显式点击触发（计费提示常驻按钮旁）；保存流程绝不自动调用 selftest。
  const runSelfTest = async () => {
    if (!saved || selfTesting) return
    setSelfTesting(true)
    try {
      const result = await post<SelfTestResult>(`/model-providers/${saved.provider.id}/selftest`, {})
      setSelfTest(result)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSelfTesting(false)
    }
  }

  const retest = async () => {
    if (!saved || busy) return
    setBusy(true)
    try {
      const test = await post<{ ok: boolean; result: string }>(`/model-providers/${saved.provider.id}/test`, {})
      setSaved((prev) => (prev ? { ...prev, testOk: test.ok, testResult: test.result } : prev))
      test.ok ? toast.success(test.result) : toast.error(test.result)
      await inv(['providers'], ['ai-status'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const goRoles = () => {
    onGoRoles?.()
    onClose()
  }

  const readOnlyHint = role === 'viewer'
    ? '你是观察者，只能查看模型配置；密钥与路由由所有者或编辑者维护。'
    : role === 'editor'
      ? '你是编辑者，可查看模型配置，但不能修改密钥或路由。'
      : '只有工作区所有者可以创建或修改 AI 服务。'

  const footer = done ? (
    <Button variant="primary" onClick={onClose} data-testid="ai-access-wizard-done-close">完成</Button>
  ) : (
    <>
      <Button variant="ghost" disabled={busy || discovering || selfTesting} onClick={onClose} data-testid="ai-access-wizard-cancel">取消</Button>
      {step > 0 && (
        <Button variant="secondary" disabled={busy || discovering} onClick={() => setStep((s) => Math.max(0, s - 1))} data-testid="ai-access-wizard-back">上一步</Button>
      )}
      {step < 2 && (
        <Button
          variant="primary"
          disabled={!canManage || (step === 0 ? !step1Valid : !step2Valid)}
          onClick={() => setStep((s) => s + 1)}
          data-testid="ai-access-wizard-next"
        >
          下一步
        </Button>
      )}
      {step === 2 && (
        <Button variant="primary" loading={busy} disabled={!step3Valid} onClick={() => { void save() }} data-testid="ai-access-wizard-save">
          保存并测试
        </Button>
      )}
    </>
  )

  return (
    <Dialog
      open
      onClose={onClose}
      title={done ? 'AI 服务已保存' : '添加 AI 服务'}
      desc={done ? '连通测试与用途分配结果如下；下一步引导不会阻塞关闭。' : '三步完成：选择服务 → 模型与测试 → 用途分配。只会写入还空着的任务路由，已有配置不会被覆盖。'}
      width="max-w-lg"
      footer={footer}
    >
      <div data-testid="ai-access-wizard" data-step={done ? 'done' : String(step + 1)} className="space-y-4">
        {!canManage && <Notice tone="ink" data-testid="ai-access-wizard-readonly">{readOnlyHint}</Notice>}

        {!done && (
          <ol className="grid grid-cols-3 gap-2" aria-label="向导步骤">
            {WIZARD_STEPS.map((s, i) => (
              <li
                key={s.key}
                aria-current={step === i ? 'step' : undefined}
                data-testid={`ai-access-wizard-step-${s.index}`}
                className={`rounded-lg border px-2 py-1.5 text-center text-xs ${
                  step === i ? 'border-ink-400 bg-ink-50 font-medium text-ink-800' : 'border-mist-200 text-mist-500'
                }`}
              >
                {s.index}. {s.title}
              </li>
            ))}
          </ol>
        )}

        {desktop && !done && <ExecutionLocationSwitch onSwitchToLocal={switchToLocal} />}

        {!done && step === 0 && (
          <div className="space-y-4" data-testid="ai-access-wizard-panel-service">
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="服务模板">
              {WIZARD_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={!canManage}
                  onClick={() => chooseTemplate(tpl.id)}
                  data-testid={`ai-access-wizard-template-${tpl.id}`}
                  className={`cursor-pointer rounded-lg border px-3 py-2 text-left text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    tplId === tpl.id ? 'border-ink-400 bg-ink-50 font-medium text-ink-800' : 'border-mist-200 text-mist-600 hover:border-mist-300'
                  }`}
                >
                  {tpl.name}
                </button>
              ))}
            </div>
            <p className="text-xs text-mist-500">{WIZARD_TEMPLATES.find((t) => t.id === tplId)?.note}</p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="名称" required>
                <Input value={name} disabled={!canManage} onChange={(e) => setName(e.target.value)} placeholder="例如：阿里云百炼" />
              </Field>
              <Field label="API 密钥" required hint="加密保存，页面只显示脱敏值；新建必填">
                <Input
                  type="password"
                  autoFocus
                  value={key}
                  disabled={!canManage}
                  onChange={(e) => setKey(e.target.value)}
                  autoComplete="new-password"
                  className="font-mono text-sm"
                />
              </Field>
            </div>
            <div>
              <Field label="接口地址" required hint="OpenAI 兼容地址通常以 /v1 结尾（由后端服务器发起请求）">
                <Input
                  value={base}
                  disabled={!canManage}
                  onChange={(e) => setBase(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  className="font-mono text-sm"
                />
              </Field>
              <LoopbackBaseUrlNotice baseUrl={base} desktop={desktop} onSwitchToLocal={switchToLocal} />
            </div>
            <Notice tone="gamboge">
              请只使用服务条款明确「API 数据不用于训练」的供应商。保存后会用主力模型做一次连通测试，产生少量 token 费用。
            </Notice>
          </div>
        )}

        {!done && step === 1 && (
          <div className="space-y-4" data-testid="ai-access-wizard-panel-models">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-mist-500">
                {options.length > 0 ? `已获取/登记 ${options.length} 个模型，勾选后按顺序选择，第一个用于连通测试` : '填好密钥后可以只读拉取模型列表，也可以直接手填模型名'}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                loading={discovering}
                disabled={!canManage || !base.trim() || !key.trim()}
                onClick={(e) => { e.preventDefault(); void discover() }}
              >
                获取可用模型
              </Button>
            </div>

            <Field label="已选模型（顺序即测试与卡片显示顺序）" hint="可移除、用箭头调整顺序；不会重排供应商返回的列表顺序。">
              <div className="rounded-lg border border-mist-200 bg-white">
                <div className="flex min-h-9 flex-wrap items-center gap-1.5 px-2 py-1.5">
                  {models.length === 0 && <span className="text-xs text-mist-400">还没有选择模型</span>}
                  {models.map((model, index) => (
                    <span key={model} className="inline-flex items-center gap-1 rounded-md bg-ink-50 py-0.5 pl-1.5 pr-1 text-xs text-ink-800">
                      {index === 0 && <span className="rounded bg-ink-600 px-1 text-xs leading-4 text-white">主</span>}
                      <span className="font-mono">{model}</span>
                      <button type="button" aria-label={`前移 ${model}`} disabled={index === 0 || !canManage} className="cursor-pointer rounded px-0.5 text-mist-400 hover:text-ink-700 disabled:opacity-30" onClick={() => moveModel(index, -1)}>↑</button>
                      <button type="button" aria-label={`后移 ${model}`} disabled={index === models.length - 1 || !canManage} className="cursor-pointer rounded px-0.5 text-mist-400 hover:text-ink-700 disabled:opacity-30" onClick={() => moveModel(index, 1)}>↓</button>
                      <button type="button" aria-label={`移除 ${model}`} disabled={!canManage} className="cursor-pointer rounded px-0.5 text-mist-400 hover:text-danger disabled:opacity-30" onClick={() => toggleModel(model)}>×</button>
                    </span>
                  ))}
                </div>
                {options.length > 0 && (
                  <div className="scrollbar-thin max-h-40 overflow-y-auto border-t border-mist-100 p-1.5" data-testid="ai-access-wizard-model-options">
                    {options.map((option) => (
                      <label key={option} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-mist-50">
                        <input
                          type="checkbox"
                          className="accent-ink-600"
                          checked={models.includes(option)}
                          disabled={!canManage}
                          onChange={() => toggleModel(option)}
                        />
                        <span className="truncate font-mono">{option}</span>
                      </label>
                    ))}
                  </div>
                )}
                <div className="flex gap-1.5 border-t border-mist-100 p-1.5">
                  <Input
                    value={manual}
                    disabled={!canManage}
                    onChange={(e) => setManual(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addManual() } }}
                    placeholder="手动添加模型名"
                    className="h-8 font-mono text-xs"
                  />
                  <Button type="button" size="sm" variant="secondary" disabled={!canManage || !manual.trim()} onClick={addManual}>添加</Button>
                </div>
              </div>
            </Field>

            <details className="rounded-lg border border-mist-200 bg-white" data-testid="ai-access-wizard-advanced">
              <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-ink-700">
                高级：价格、币种与上下文窗口（供应商级，选填）
              </summary>
              <div className="space-y-3 border-t border-mist-100 p-3">
                <div className="grid grid-cols-3 gap-3">
                  <Field label="币种" hint="费用按币种分开汇总">
                    <Select value={currency} disabled={!canManage} onChange={(e) => setCurrency(e.target.value)}>
                      <option value="CNY">CNY（元）</option>
                      <option value="USD">USD（美元）</option>
                    </Select>
                  </Field>
                  <Field label={`输入单价（${currency === 'USD' ? '美元' : '元'} / 千 token）`} hint="选填，用于计算智能体费用">
                    <Input type="number" min={0} step={0.0001} value={pp} disabled={!canManage} onChange={(e) => setPp(e.target.value)} />
                  </Field>
                  <Field label={`输出单价（${currency === 'USD' ? '美元' : '元'} / 千 token）`} hint="不填则该 run 不计算费用">
                    <Input type="number" min={0} step={0.0001} value={pc} disabled={!canManage} onChange={(e) => setPc(e.target.value)} />
                  </Field>
                </div>
                <Field label="上下文窗口（token）" hint="选填，按厂商文档登记；登记后服务端在发送前检查输入规模">
                  <Input type="number" min={1024} step={1} value={cw} disabled={!canManage} onChange={(e) => setCw(e.target.value)} />
                </Field>
              </div>
            </details>

            <Notice tone="ink" data-testid="ai-access-wizard-test-hint">
              点最后一步「保存并测试」后会自动调用一次现有连通测试（1 次真实对话，产生少量 token 费用）；连通测试只验证地址与密钥，不会自动运行能力自检。
            </Notice>
          </div>
        )}

        {!done && step === 2 && (
          <div className="space-y-4" data-testid="ai-access-wizard-panel-usage">
            {WIZARD_ROLES.map((r) => (
              <Field key={r.key} label={r.label} hint={r.hint} required={r.key === 'default'}>
                <Select
                  value={roles[r.key]}
                  disabled={!canManage || models.length === 0}
                  aria-label={r.label}
                  onChange={(e) => setRoles((prev) => ({ ...prev, [r.key]: e.target.value }))}
                  className="font-mono text-sm"
                >
                  <option value="">{r.key === 'default' ? '请选择主力模型' : '可留空（不覆盖现有路由）'}</option>
                  {models.map((model) => <option key={model} value={model}>{model}</option>)}
                </Select>
              </Field>
            ))}
            <Notice tone="gamboge" data-testid="ai-access-wizard-kept-hint">
              用途分配只写入当前为空的路由（沿用 assign + kept 语义）：已有配置会保留并在保存结果中列出「保留原有」，不会被覆盖；主力模型必填。
            </Notice>
          </div>
        )}

        {done && saved && (
          <div className="space-y-4" data-testid="ai-access-wizard-result">
            <Notice tone={saved.testOk ? 'ink' : 'gamboge'} data-testid="ai-access-wizard-test-result">
              {saved.testOk ? '连通测试通过：' : '连通测试未通过（服务已保存，可稍后在供应商卡片重试）：'}{saved.testResult}
            </Notice>
            <div className="space-y-1 rounded-lg border border-mist-200 bg-white p-3 text-sm" data-testid="ai-access-wizard-assign-result">
              <p><span className="font-medium text-ink-800">已设置：</span>{saved.assigned.length ? saved.assigned.map((k) => WIZARD_ROLES.find((r) => r.key === k)?.label ?? k).join('、') : '无（对应路由原本已有配置）'}</p>
              <p data-testid="ai-access-wizard-kept-text"><span className="font-medium text-ink-800">保留原有：</span>{saved.kept.length ? saved.kept.map((k) => WIZARD_ROLES.find((r) => r.key === k)?.label ?? k).join('、') : '无'}</p>
              {saved.kept.includes('default') && (
                <p className="text-xs text-mist-500" data-testid="ai-access-wizard-default-kept">主力路由已有配置，已保留原主力模型，未覆盖。</p>
              )}
            </div>

            <Notice tone="gamboge" data-testid="ai-access-wizard-selftest-billing">
              能力自检会逐项真实调用模型（服务器 7 项探针），可能产生 token 与出图费用；不会自动运行，需你显式点击下方按钮。
            </Notice>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                loading={selfTesting}
                disabled={!canManage}
                data-testid="ai-access-wizard-goto-selftest"
                onClick={() => { void runSelfTest() }}
              >
                去完成自检（可能计费）
              </Button>
              <Button variant="secondary" data-testid="ai-access-wizard-goto-roles" onClick={goRoles}>
                去角色卡
              </Button>
              <Button variant="ghost" loading={busy} data-testid="ai-access-wizard-retest" onClick={() => { void retest() }}>
                重新连通测试
              </Button>
            </div>
            <p className="text-xs text-mist-500">下一步引导为非阻断操作：可以直接点「完成」关闭向导，稍后在 AI 接入页继续。</p>
          </div>
        )}
      </div>

      {selfTest && (
        <SelfTestDialog result={selfTest} onClose={() => setSelfTest(null)} providerId={saved?.provider.id} />
      )}
    </Dialog>
  )
}
