import { CheckCircle2, ChevronRight, CircleAlert, Copy, Globe2, ShieldCheck } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { PreferredFormatsField } from '@/components/format-picker'
import { Badge, Button, cn, Field, Input, Notice, PlatformMark, platformLabelOf, Textarea } from '@/components/ui'
import { ApiError, errorMessage, post, put } from '@/lib/api'
import { copyText, fmtTime } from '@/lib/format'
import { useSystemInfo } from '@/lib/session'
import type { Account, CredState, Platform } from '@/lib/types'
import { useSettingsDraft } from '@/lib/desktop-settings'
import { availablePlatforms, PLATFORM_REGISTRY } from '../../shared/platform-registry'

// TP-F01：主推平台从注册表派生（status=available 按 order 排序），不再手写 wechat_mp/xhs。
const PRIMARY_PLATFORMS: Platform[] = PLATFORM_REGISTRY
  .filter((p) => p.status === 'available')
  .sort((a, b) => a.order - b.order)
  .map((p) => p.key as Platform)
// D-232：平台清单读平台注册表。primary 为主推网格；experimental 收进「更多实验平台（暂缓维护）」；
// 其余 available 且非 primary/experimental 的新平台自动排在主推网格之后。形态不再在这里手抄，见 PreferredFormatsField。
const REGISTRY_AVAILABLE = availablePlatforms()
const EXPERIMENTAL_PLATFORMS = REGISTRY_AVAILABLE.filter((p) => p.experimental)
const isExperimentalPlatform = (p: Platform) => EXPERIMENTAL_PLATFORMS.some((d) => d.key === p)
// 实验平台仍由 showExperimental 折叠控制，不重复出现在主推网格里。
const PRIMARY_VISIBLE_PLATFORMS = PRIMARY_PLATFORMS.filter((p) => !isExperimentalPlatform(p))
const EXTRA_PLATFORMS = REGISTRY_AVAILABLE.filter((p) => !PRIMARY_PLATFORMS.includes(p.key) && !p.experimental)
// TP-F01：各平台新建账号副标题（公众号官方草稿箱；其余桌面填入存草稿，人工发布）。
const PLATFORM_SUBTITLES: Record<string, string> = {
  wechat_mp: '官方草稿箱',
  xhs: '桌面填入并存草稿，人工发布',
  bilibili: '桌面填入并存草稿，人工发布',
  wechat_channels: '桌面填入并存草稿，人工发布',
  toutiao: '桌面填入自动保存草稿，人工发布',
}
const platformSubtitleOf = (p: Platform) => PLATFORM_SUBTITLES[p] ?? '账号将添加到当前工作区'

export function AccountCreateForm({
  onCreated,
  submitText = '添加账号',
  defaultPlatform = 'wechat_mp',
  fixedPlatform = false,
  beforeSubmit,
  onSubmitFinished,
  onBusyChange,
}: {
  onCreated: (a: Account) => void
  submitText?: string
  defaultPlatform?: Platform
  fixedPlatform?: boolean
  beforeSubmit?: () => boolean | Promise<boolean>
  onSubmitFinished?: (success: boolean) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const [platform, setPlatform] = useState<Platform>(defaultPlatform)
  const [showExperimental, setShowExperimental] = useState(defaultPlatform === 'toutiao')
  const [preferred, setPreferred] = useState<string[]>([])
  const [name, setName] = useState('')
  const [typeNote, setTypeNote] = useState('')
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; platform?: string; preferred_formats?: string }>({})
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const dirty = !!(name || typeNote || preferred.length) || platform !== defaultPlatform
  const clearDraft = useSettingsDraft(dirty, busy)
  const pick = (p: Platform) => {
    setPlatform(p)
    setPreferred([])
    setFieldErrors((current) => ({ ...current, platform: undefined, preferred_formats: undefined }))
  }
  const submit = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    onBusyChange?.(true)
    try {
      if (beforeSubmit && !(await beforeSubmit())) return
      // D-232：不再提交 content_format；后端按平台注册表落默认形态。空偏好不传。
      const payload: Record<string, unknown> = { platform, name, type_note: typeNote.trim() }
      if (preferred.length > 0) payload.preferred_formats = preferred
      const a = await post<Account>('/accounts', payload)
      onSubmitFinished?.(true)
      clearDraft()
      setName('')
      setTypeNote('')
      setPreferred([])
      setPlatform(defaultPlatform)
      setBusy(false)
      onBusyChange?.(false)
      onCreated(a)
    } catch (e) {
      onSubmitFinished?.(false)
      if (e instanceof ApiError && Object.keys(e.fields).length > 0) setFieldErrors(e.fields)
      else toast.error(errorMessage(e))
    } finally {
      busyRef.current = false
      setBusy(false)
      onBusyChange?.(false)
    }
  }
  const namePlaceholder = platform === 'wechat_mp' ? '例如：周末读书会'
    : platform === 'xhs' ? '例如：小周的生活笔记'
      : platform === 'toutiao' ? '例如：小周的阅读笔记'
        : platform === 'wechat_channels' ? '例如：小周读书视频号'
          : platform === 'bilibili' ? '例如：小周科普B站号'
            : '例如：我的内容账号'
  return (
    <div className="space-y-5">
      <div>
        <div className="mb-2 text-sm font-medium text-mist-700">平台</div>
        {fixedPlatform ? (
          <div className="flex items-center gap-3 rounded-xl border border-mist-200 bg-mist-50/60 p-3.5">
            <PlatformMark platform={platform} size="lg" />
            <div>
              <div className="text-sm font-semibold text-mist-900">{platformLabelOf(platform)}</div>
              <div className="text-xs text-mist-500">{isExperimentalPlatform(platform) ? '仅支持发布包与手动导入（当前主推微信公众号与小红书，暂缓维护）' : '账号将添加到当前工作区'}</div>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {PRIMARY_VISIBLE_PLATFORMS.map((p) => (
                <button key={p} type="button" onClick={() => pick(p)}
                  className={cn('flex cursor-pointer items-center gap-3 rounded-xl border p-3.5 text-left transition',
                    platform === p ? 'border-ink-400 bg-ink-50/60 ring-3 ring-ink-100' : 'border-mist-200 hover:border-mist-300')}>
                  <PlatformMark platform={p} size="lg" />
                  <div>
                    <div className="text-sm font-semibold text-mist-900">{platformLabelOf(p)}</div>
                    <div className="text-xs text-mist-500">{platformSubtitleOf(p)}</div>
                  </div>
                </button>
              ))}
              {EXTRA_PLATFORMS.map((p) => (
                <button key={p.key} type="button" onClick={() => pick(p.key)}
                  className={cn('flex cursor-pointer items-center gap-3 rounded-xl border p-3.5 text-left transition',
                    platform === p.key ? 'border-ink-400 bg-ink-50/60 ring-3 ring-ink-100' : 'border-mist-200 hover:border-mist-300')}>
                  <PlatformMark platform={p.key} size="lg" />
                  <div>
                    <div className="text-sm font-semibold text-mist-900">{p.label}</div>
                    <div className="text-xs text-mist-500">{platformSubtitleOf(p.key)}</div>
                  </div>
                </button>
              ))}
            </div>
            {EXPERIMENTAL_PLATFORMS.length > 0 && <>
              <button
                type="button"
                data-testid="toggle-experimental-platforms"
                aria-expanded={showExperimental}
                onClick={() => {
                  if (showExperimental) {
                    setShowExperimental(false)
                    if (platform === 'toutiao') pick('wechat_mp')
                  } else {
                    setShowExperimental(true)
                  }
                }}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-1 py-1 text-left text-xs text-mist-400 transition hover:text-mist-600"
              >
                <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', showExperimental && 'rotate-90')} />
                {showExperimental ? '收起更多实验平台' : '显示更多实验平台（暂缓维护）'}
              </button>
              {showExperimental && (
                <div className="space-y-2 rounded-xl border border-mist-200 bg-mist-50/50 p-3">
                  <p className="text-xs leading-relaxed text-mist-500">当前主推微信公众号与小红书；以下实验平台暂缓维护，仅支持发布包与手动导入。</p>
                  {EXPERIMENTAL_PLATFORMS.map((p) => (
                    <button key={p.key} type="button" onClick={() => pick(p.key)}
                      className={cn('flex w-full cursor-pointer items-center gap-3 rounded-xl border p-3.5 text-left transition',
                        platform === p.key ? 'border-ink-400 bg-white ring-3 ring-ink-100' : 'border-mist-200 bg-white hover:border-mist-300')}>
                      <PlatformMark platform={p.key} size="lg" />
                      <div>
                        <div className="text-sm font-semibold text-mist-900">{p.label}</div>
                        <div className="text-xs text-mist-500">仅支持发布包与手动导入（暂缓维护）</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>}
          </div>
        )}
        {fieldErrors.platform && <p role="alert" className="mt-1.5 text-xs text-danger">{fieldErrors.platform}</p>}
      </div>
      <Field label="账号名称" hint="只用于区分账号，可以和平台上的名称不同" error={fieldErrors.name}>
        <Input value={name} onChange={(e) => { setName(e.target.value); setFieldErrors((current) => ({ ...current, name: undefined })) }} placeholder={namePlaceholder} />
      </Field>
      <Field label="账号补充说明（可选）" hint="只帮助 AI 理解这个账号的定位与风格，不限制创作形态；最多 200 字。">
        <Textarea rows={2} value={typeNote} maxLength={200} onChange={(e) => setTypeNote(e.target.value)}
          placeholder="例如：面向转型工程师，多写可复现的实操步骤" />
      </Field>
      <div className="space-y-2">
        <PreferredFormatsField platform={platform} value={preferred} onChange={setPreferred} disabled={busy} error={fieldErrors.preferred_formats} />
        {preferred.length === 0 && <p className="text-xs text-mist-600">不选也可以创建；之后在新建作品时选择形态，AI 会按账号画像给出建议。</p>}
      </div>
      <p className="text-xs text-mist-600">创建后可在账号设置里让 AI 识别风格、补充定位标签。</p>
      <Button variant="primary" onClick={submit} loading={busy} disabled={busy} className="w-full">{submitText}</Button>
    </div>
  )
}

export function credTone(c?: CredState) {
  switch (c?.state) {
    case 'ok': return { tone: 'green' as const, label: '正常' }
    case 'error': return { tone: 'red' as const, label: '异常' }
    case 'unchecked': return { tone: 'gamboge' as const, label: '未检测' }
    default: return { tone: 'gray' as const, label: '未配置' }
  }
}

// ST-03：凭证检测失败时的可执行动作。按错误码分流，避免用户只看到一个 40164 不知道下一步。
function CredentialFailureActions({ message }: { message: string }) {
  const { data } = useSystemInfo()
  const ipWhitelist = /40164|ip/i.test(message) && /白名单|whitelist|not in whitelist/i.test(message)
  const invalidSecret = /40001|40125|invalid appsecret|不合法的/i.test(message)
  return (
    <div className="mt-2 space-y-2 text-xs">
      <p className="text-ink-700/80">
        {ipWhitelist ? '通常是出口 IP 不在白名单：把下面这个 IP 加到公众号后台「设置与开发 → 基本配置 → IP 白名单」后重新检测。'
          : invalidSecret ? '通常是 AppSecret 不正确：到公众号后台「设置与开发 → 基本配置」重置并重新粘贴。'
            : '按提示修正后点「重新检测」；改完凭证记得再点一次「保存并检测」。'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {ipWhitelist && data?.egress_ip && <Button type="button" size="sm" variant="outline" icon={<Copy className="size-3.5" />} onClick={() => { void copyText(data.egress_ip).then(() => toast.success('已复制出口 IP')) }}>复制出口 IP（{data.egress_ip}）</Button>}
        <a href="https://mp.weixin.qq.com/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-ink-600 underline"><Globe2 className="size-3.5" />打开公众号后台</a>
      </div>
    </div>
  )
}

export function EgressIP() {
  const { data } = useSystemInfo()
  return (
    <Notice tone="ink" icon={<Globe2 className="size-4" />}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>服务器出口 IP：</span>
        <code className="rounded bg-white px-1.5 py-0.5 font-mono text-xs text-ink-800">{data?.egress_ip ?? '…'}</code>
        {data && !data.dev && (
          <button className="inline-flex cursor-pointer items-center gap-1 text-xs text-ink-600 hover:underline" onClick={() => copyText(data.egress_ip).then(() => toast.success('已复制'))}>
            <Copy className="size-3" />复制
          </button>
        )}
      </div>
      <div className="mt-1 text-xs text-ink-700/80">请在公众号后台「设置与开发 → 基本配置 → IP 白名单」中加入这个 IP，否则接口会返回 40164。</div>
    </Notice>
  )
}

export function CredentialPanel({ account, onChanged, desktop = false }: { account: Account; onChanged?: () => void; desktop?: boolean }) {
  const c = account.credential
  const [appId, setAppId] = useState(c?.app_id ?? '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | 'link' | null>(null)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  useSettingsDraft(appId !== (c?.app_id ?? '') || !!secret, busy !== null)
  const save = async () => {
    setBusy('save')
    try {
      await put(`/accounts/${account.id}/wechat-credential`, { app_id: appId.trim(), app_secret: secret.trim() })
      setSecret('')
      toast.success('凭证已加密保存')
      onChanged?.()
      await test()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }
  const test = async () => {
    setBusy('test')
    try {
      const r = await post<{ ok: boolean; message: string; datacube_state?: string }>(`/accounts/${account.id}/wechat-credential/test`)
      const cube = r.datacube_state === 'ok' ? '数据统计接口可用，复盘页可以同步文章数据。'
        : r.datacube_state === 'no_permission' ? '数据统计接口不可用（通常需要微信认证），复盘数据请用截图识别或手动录入。' : ''
      setResult({ ok: r.ok, message: cube ? `${r.message}；${cube}` : r.message })
      onChanged?.()
    } catch (e) {
      setResult({ ok: false, message: errorMessage(e) })
      onChanged?.()
    } finally {
      setBusy(null)
    }
  }
  // DEV-U102（12 文档）：发布链路预检——上传一张测试素材验证完整链路，不写草稿。
  const linkCheck = async () => {
    setBusy('link')
    try {
      const r = await post<{ ok: boolean; message: string }>(`/accounts/${account.id}/wechat/link-check`)
      setResult(r)
      onChanged?.()
    } catch (e) {
      setResult({ ok: false, message: errorMessage(e) })
      onChanged?.()
    } finally {
      setBusy(null)
    }
  }
  const tone = credTone(c)
  return (
    <div className={cn('space-y-4', desktop && '@container')}>
      <div className="flex items-center gap-2 text-sm text-mist-600">
        凭证状态 <Badge tone={tone.tone}>{tone.label}</Badge>
        {c?.last_check_at && <span className="text-xs text-mist-400">最近检测 {fmtTime(c.last_check_at)}</span>}
      </div>
      <EgressIP />
      <div className={cn('grid gap-4', desktop ? '@[640px]:grid-cols-2' : 'sm:grid-cols-2')}>
        <Field label="AppID">
          <Input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="wx 开头" className="font-mono" />
        </Field>
        <Field label="AppSecret" hint={c?.secret_mask ? `已保存：${c.secret_mask}` : '保存后只显示脱敏值'}>
          <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={c?.secret_mask ? '留空则不修改' : ''} className="font-mono" autoComplete="new-password" />
        </Field>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="primary" onClick={save} loading={busy === 'save'} disabled={!appId.trim() || !secret.trim()} icon={<ShieldCheck className="size-4" />}>保存并检测</Button>
        {c && c.state !== 'not_configured' && <Button onClick={test} loading={busy === 'test'}>重新检测</Button>}
        {c && c.state !== 'not_configured' && (
          <Button onClick={linkCheck} loading={busy === 'link'} title="上传一张测试素材，验证 access_token 到素材上传的完整链路（不写草稿）">链路预检</Button>
        )}
      </div>
      {(result || c?.last_result) && (
        <Notice tone={(result?.ok ?? c?.state === 'ok') ? 'ink' : 'red'} icon={(result?.ok ?? c?.state === 'ok') ? <CheckCircle2 className="size-4" /> : <CircleAlert className="size-4" />}>
          {result?.message ?? c?.last_result}
          {/* ST-03：检测失败时不能只给一行错误码，要给出「复制出口 IP / 去公众号后台」这类可执行动作。 */}
          {!(result?.ok ?? c?.state === 'ok') && <CredentialFailureActions message={result?.message ?? c?.last_result ?? ''} />}
        </Notice>
      )}
      <p className="text-xs leading-relaxed text-mist-400">AppSecret 使用 AES-256-GCM 加密后保存在数据库，不会出现在日志和页面中。修改凭证需要再次输入登录密码，并记录在操作日志里。</p>
    </div>
  )
}
