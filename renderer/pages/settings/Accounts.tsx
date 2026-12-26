import { ChevronDown, Info, Pencil, Plus, Power, Lightbulb, RefreshCw, Search, Trash2, Users } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { AccountCreateForm, credTone, CredentialPanel } from '@/components/account-forms'
import { confirm, Dialog } from '@/components/dialog'
import { useEnterDemoWorkspace } from '@/components/demo-onboarding'
import { FormatPicker, PreferredFormatsField } from '@/components/format-picker'
import { PlatformConnectionCard } from '@/components/platform-connection'
import { WechatDraftPanel } from '@/components/wechat-drafts'
import { Badge, Button, Card, CardHeader, cn, Empty, Field, Input, Notice, PageHeader, PageLoading, PlatformMark, platformFormatDefs, platformFormatLabel, platformLabelOf, roleReadOnlyHint, Select, Switch, Textarea } from '@/components/ui'
import { ApiError, del, errorMessage, get, patch, post, put } from '@/lib/api'
import { fmtTime } from '@/lib/format'
import { isElectronDesktop } from '@/lib/desktop-presentation.js'
import { forgetAccount, useAccounts, useCurrentAccountSelection, useInvalidate, useMe } from '@/lib/session'
import type { Account, Platform, Profile } from '@/lib/types'
import { requestDesktopAccountSwitcher, requestDesktopLeaveGuard, useSettingsDraft } from '@/lib/desktop-settings'
import { availablePlatforms } from '../../../shared/platform-registry'

type Filter = 'all' | 'active' | 'disabled'

// TP-F03：连接卡片渲染与 ?platform= 预选直接由注册表 available 平台派生（5 平台），零跨组件依赖。
const AVAILABLE_PLATFORMS = availablePlatforms()
const CONNECTION_CARD_PLATFORMS: string[] = AVAILABLE_PLATFORMS.map((p) => p.key)
const AVAILABLE_PLATFORM_KEYS: Platform[] = AVAILABLE_PLATFORMS.map((p) => p.key as Platform)

// 账号页非公众号说明文案：头条保留实验态口径，B站/视频号仅说明会话与同步边界。
const ACCOUNT_PLATFORM_NOTES: Record<string, string> = {
  xhs: '小红书作品通过「发布包」由你手动发布。',
  toutiao: '支持本机扫码连接与桌面填单自动保存草稿；后台数据同步暂未开启。',
  bilibili: '会话保存在本机；同步按连接设置。',
  wechat_channels: '会话保存在本机；同步按连接设置。',
}

/** D-232：POST /accounts/{id}/profile-suggest 的响应（只返回建议，不落库）。 */
type ProfileSuggestion = {
  positioning_tags: string[]
  preferred_formats: string[]
  style_summary: string
  persona_tone: string
  degraded?: boolean
}
/** D-232：AI 建议应用到本地表单后的画像草稿（只含建议给出的非空字段，保存时合并进完整 Profile 再 PUT）。 */
type ProfileDraft = {
  positioning_tags?: string[]
  style_summary?: string
  persona_tone?: string
}

const formatOrUnset = (platform: string, format: string) => format ? platformFormatLabel(platform, format) : '未设置（按平台默认）'

/** D-232：修改账号默认形态（原 D-123 类型迁移）。只影响之后新建作品的默认选择；已有作品保持原形态，不会被改写。 */
function ChangeTypeDialog({ account, open, onClose, onChanged }: {
  account: Account
  open: boolean
  onClose: () => void
  onChanged: (a: Account) => void
}) {
  const [format, setFormat] = useState<string>(account.content_format || platformFormatDefs(account.platform)[0]?.key || '')
  const [busy, setBusy] = useState(false)
  useSettingsDraft(false, busy)

  useEffect(() => {
    if (!open) return
    setFormat(account.content_format || platformFormatDefs(account.platform)[0]?.key || '')
  }, [open, account.id, account.content_format, account.platform])

  const submit = async () => {
    if (!format || busy) return
    setBusy(true)
    try {
      // D-232：PATCH content_format 无确认门（旧 confirm_type_change 由后端接受并忽略），响应为裸 Account。
      const updated = await patch<Account>(`/accounts/${account.id}`, { content_format: format })
      if (!updated?.id) throw new Error('服务端未返回更新后的账号，请刷新后重试。')
      toast.success(`默认形态已改为「${platformFormatLabel(account.platform, format)}」`)
      onChanged(updated)
      onClose()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="修改默认形态"
      desc="只影响之后新建作品的默认选择；已有作品保持原形态，不会被改写。"
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
          <Button variant="primary" onClick={submit} disabled={busy || !format}>
            {busy ? '提交中…' : '确认修改'}
          </Button>
        </div>
      )}
    >
      <FormatPicker
        platform={account.platform}
        mode="single"
        value={format}
        onChange={setFormat}
        disabled={busy}
        columns={1}
        testId="change-default-format"
      />
    </Dialog>
  )
}

function AccountDetail({ account, onStatusChange, canManage, desktop = false, connectionActionsTarget }: {
  account: Account
  onStatusChange: (kind: 'disabled' | 'enabled' | 'deleted') => void
  canManage: boolean
  desktop?: boolean
  connectionActionsTarget?: HTMLElement | null
}) {
  const inv = useInvalidate()
  const navigate = useNavigate()
  const { data: me } = useMe()
  const [name, setName] = useState(account.name)
  const [limit, setLimit] = useState(String(account.daily_push_limit))
  const [typeNote, setTypeNote] = useState(account.type_note ?? '')
  const [preferred, setPreferred] = useState<string[]>(account.preferred_formats ?? [])
  const [preferredError, setPreferredError] = useState('')
  const [formError, setFormError] = useState('')
  const [typeOpen, setTypeOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  // D-232：AI 账号风格识别。结果只写本地表单状态，不自动保存；保存基本信息时再合并完整画像 PUT。
  const [suggestBusy, setSuggestBusy] = useState(false)
  const [suggestion, setSuggestion] = useState<ProfileSuggestion | null>(null)
  const [profileDraft, setProfileDraft] = useState<ProfileDraft | null>(null)
  const [appliedSuggestion, setAppliedSuggestion] = useState<ProfileSuggestion | null>(null)
  const accountPreferred = (account.preferred_formats ?? []).join('\u0001')
  const dirty = name !== account.name || typeNote !== (account.type_note ?? '') || preferred.join('\u0001') !== accountPreferred || !!profileDraft || (account.platform === 'wechat_mp' && limit !== String(account.daily_push_limit))
  const dirtyRef = useRef(false)
  const lastAccountId = useRef(account.id)
  dirtyRef.current = dirty
  useSettingsDraft(desktop && canManage && dirty, saving)
  useEffect(() => {
    const identityChanged = lastAccountId.current !== account.id
    lastAccountId.current = account.id
    if (dirtyRef.current && !identityChanged) return
    setName(account.name)
    setLimit(String(account.daily_push_limit))
    setTypeNote(account.type_note ?? '')
    setPreferred(account.preferred_formats ?? [])
    setPreferredError('')
    setProfileDraft(null)
    setSuggestion(null)
    setAppliedSuggestion(null)
    setTypeOpen(false)
    setFormError('')
  }, [account.id, account.name, account.daily_push_limit, account.type_note, accountPreferred])

  const save = async (body: Record<string, unknown>) => {
    setSaving(true)
    try {
      await patch(`/accounts/${account.id}`, body)
      await inv(['accounts'])
      toast.success('已保存')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally { setSaving(false) }
  }

  const saveInformation = async () => {
    const cleanName = name.trim()
    const dailyLimit = Number(limit)
    if (!cleanName) { setFormError('账号名称不能为空。'); return }
    if (typeNote.length > 200) { setFormError('账号补充说明最多 200 字。'); return }
    if (account.platform === 'wechat_mp' && (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 20)) {
      setFormError('每日写入草稿上限必须是 1–20 的整数。')
      return
    }
    setFormError('')
    setPreferredError('')
    setSaving(true)
    try {
      // D-232 两步保存：先 PATCH platform_account 字段（名称/补充说明/常用形态偏好/每日上限）。
      const body: Record<string, unknown> = { name: cleanName, type_note: typeNote, preferred_formats: preferred }
      if (account.platform === 'wechat_mp') body.daily_push_limit = dailyLimit
      try {
        await patch(`/accounts/${account.id}`, body)
      } catch (e) {
        if (e instanceof ApiError && e.fields?.preferred_formats) setPreferredError(e.fields.preferred_formats)
        toast.error(errorMessage(e))
        return
      }
      setName(cleanName)
      setTypeNote(typeNote)
      setPreferred(preferred)
      if (profileDraft) {
        try {
          // PUT 是整档案覆盖语义：先 GET 完整画像再合并改动，保留 target_audience/banned_words/default_theme/wechat_defaults/timezone 等。
          // topic_stock_policy 仅 owner 可写；这里不改库存水位，不传该字段（服务端保留已有列值）。
          const current = await get<Profile>(`/accounts/${account.id}/profile`)
          const { topic_stock_policy: _stockPolicy, ...profileFields } = current
          await put<Profile>(`/accounts/${account.id}/profile`, {
            ...profileFields,
            ...(profileDraft.positioning_tags ? { positioning_tags: profileDraft.positioning_tags } : {}),
            ...(profileDraft.style_summary ? { style_summary: profileDraft.style_summary } : {}),
            ...(profileDraft.persona_tone ? { persona_tone: profileDraft.persona_tone } : {}),
          })
          setProfileDraft(null)
          setAppliedSuggestion(null)
        } catch (e) {
          // 第一步已成功：不把整体误报为未保存；保留画像草稿为脏态，可再次点击保存重试。
          await inv(['accounts'])
          toast.error('基本信息已保存，画像保存失败，请重试', { description: errorMessage(e) })
          return
        }
      }
      await inv(['accounts'])
      toast.success('账号信息已保存')
    } finally { setSaving(false) }
  }

  const requestSuggest = async () => {
    if (suggestBusy) return
    setSuggestBusy(true)
    try {
      const res = await post<ProfileSuggestion>(`/accounts/${account.id}/profile-suggest`, {})
      const next: ProfileSuggestion = {
        positioning_tags: res?.positioning_tags ?? [],
        preferred_formats: res?.preferred_formats ?? [],
        style_summary: res?.style_summary ?? '',
        persona_tone: res?.persona_tone ?? '',
        degraded: res?.degraded,
      }
      if (next.degraded && next.positioning_tags.length === 0 && next.preferred_formats.length === 0 && !next.style_summary && !next.persona_tone) {
        toast.info('AI 识别暂未返回可用建议，请稍后重试或手动补充。')
        return
      }
      setAppliedSuggestion(null)
      setSuggestion(next)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSuggestBusy(false)
    }
  }

  const applySuggestion = () => {
    if (!suggestion) return
    // 只写本地状态：定位标签/人设/风格摘要走画像草稿（只取非空字段，避免空建议覆盖已有画像）；
    // 建议偏好写入常用形态偏好本地字段，保存基本信息时统一提交。
    const draft: ProfileDraft = {}
    if (suggestion.positioning_tags.length > 0) draft.positioning_tags = suggestion.positioning_tags
    if (suggestion.style_summary) draft.style_summary = suggestion.style_summary
    if (suggestion.persona_tone) draft.persona_tone = suggestion.persona_tone
    setProfileDraft(Object.keys(draft).length > 0 ? draft : null)
    if (suggestion.preferred_formats.length > 0) setPreferred(suggestion.preferred_formats)
    setAppliedSuggestion(suggestion)
    setSuggestion(null)
  }

  const cancelInformation = () => {
    setName(account.name)
    setLimit(String(account.daily_push_limit))
    setTypeNote(account.type_note ?? '')
    setPreferred(account.preferred_formats ?? [])
    setPreferredError('')
    setProfileDraft(null)
    setSuggestion(null)
    setAppliedSuggestion(null)
    setFormError('')
  }

  // REF41 F2-N1：停用前取影响清单（deactivation-preview 只读计数），确认词提示。
  const [mergeOpen, setMergeOpen] = useState(false)
  const toggle = async () => {
    const disabling = account.status === 'active'
    if (disabling) {
      let previewText = ''
      try {
        const preview = await get<Record<string, number>>(`/accounts/${account.id}/deactivation-preview`)
        previewText = `影响清单：作品 ${preview.works}、选题 ${preview.topics}、素材 ${preview.materials}、进行中发布任务 ${preview.active_tasks}、连接 ${preview.connections}。`
      } catch {
        previewText = '影响清单读取失败；停用不影响数据保留，可随时重新启用。'
      }
      if (!(await confirm({
      title: `停用「${platformLabelOf(account.platform)} · ${account.name}」？`,
        desc: `${previewText}停用后不会出现在账号列表中，也不能写入草稿。作品、档案和素材会保留，可随时重新启用。若要永久清除请用「删除」。`,
        confirmText: '停用',
        danger: true,
      }))) return
    }
    try {
      await post(`/accounts/${account.id}/${disabling ? 'disable' : 'enable'}`)
      inv(['accounts'])
      toast.success(disabling ? '已停用' : '已重新启用')
      onStatusChange(disabling ? 'disabled' : 'enabled')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const remove = async () => {
    if (!(await confirm({
      title: `删除「${platformLabelOf(account.platform)} · ${account.name}」？`,
      desc: '将永久删除该平台账号及其作品、选题、档案、凭证等，无法恢复。工作区共享素材会保留并解除与该账号的关联。',
      confirmText: '确认删除',
      danger: true,
    }))) return
    if (desktop && !(await requestDesktopLeaveGuard())) return
    try {
      await del(`/accounts/${account.id}?confirm=true`)
      inv(['accounts'])
      toast.success('账号已删除')
      onStatusChange('deleted')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const platformConnectionCard = CONNECTION_CARD_PLATFORMS.includes(account.platform)
    ? <PlatformConnectionCard key={account.id} accountId={account.id} platform={account.platform} canManage={canManage} role={me?.role ?? 'viewer'} adminOverride={me?.admin_override} accountStatus={account.status} actionsTarget={connectionActionsTarget} />
    : null

  const basicInformationCard = (
    <Card className={desktop ? 'desktop-basic-information @container' : undefined}>
      <CardHeader
        title="基本信息"
        desc={!canManage ? '编辑者可查看账号，修改由所有者操作。' : account.status === 'disabled' ? '该账号已停用，启用后可继续使用。' : '账号名称、默认形态、常用形态偏好与每日写入上限；保存后立即用于新任务。'}
        className={desktop ? 'desktop-basic-information-header py-3.5' : undefined}
        action={canManage && !desktop ? (
          <div className="flex gap-2">
            {account.status === 'disabled' ? (
              <Button size="sm" variant="primary" icon={<Power className="size-3.5" />} onClick={toggle}>重新启用</Button>
            ) : (
              <Button size="sm" variant="ghost" icon={<Power className="size-3.5" />} onClick={toggle}>停用</Button>
            )}
            <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={remove}>删除</Button>
            {canManage && account.status === 'active' && (
              <Button size="sm" variant="ghost" data-testid="account-merge-trigger" onClick={() => setMergeOpen(true)}>合并到其他账号</Button>
            )}
          </div>
        ) : undefined}
      />
      <div className={cn('grid gap-4', desktop ? 'desktop-basic-information-grid gap-x-6 gap-y-4 p-5 @[720px]:grid-cols-2' : 'p-5 sm:grid-cols-2')}>
        <Field label="账号名称">
          <Input value={name} disabled={!canManage || saving} disabledHint={roleReadOnlyHint.owner} onChange={(e) => { setName(e.target.value); setFormError('') }} onBlur={() => !desktop && canManage && name.trim() && name !== account.name && save({ name: name.trim() })} />
        </Field>
        <Field label="默认形态" hint="只影响之后新建作品的默认选择；已有作品保持原形态。" plain>
          {/* 窄列（如 1024 视口下详情卡只有约 370px、字段列 157px）时徽标＋按钮合计 162px 会撑破字段列，
              因此允许换行并用 min-h 兜住基准行高；宽屏下与原来的单行 h-9 完全一致。 */}
          <div className="flex min-h-9 flex-wrap items-center gap-2 text-sm text-mist-700">
            <Badge tone="ink">{formatOrUnset(account.platform, account.content_format)}</Badge>
            {canManage && (
              <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={() => {
                if (desktop && dirty) { toast.info('请先保存或取消基本信息修改，再更改默认形态。'); return }
                setTypeOpen(true)
              }}>
                修改默认形态
              </Button>
            )}
          </div>
        </Field>
        <div className={desktop ? '@[720px]:col-span-2' : 'sm:col-span-2'}>
          <PreferredFormatsField
            platform={account.platform}
            value={preferred}
            onChange={(next) => {
              setPreferred(next)
              setPreferredError('')
              // 非桌面形态沿用既有「失焦即保存」语义：偏好是离散选择，直接提交保存。
              if (!desktop && canManage && account.status !== 'disabled') void save({ preferred_formats: next })
            }}
            disabled={!canManage || account.status === 'disabled' || saving}
            error={preferredError}
          />
        </div>
        <Field className={desktop ? '@[720px]:col-span-2' : 'sm:col-span-2'} label="账号补充说明" hint="只帮助 AI 理解这个账号的定位与风格，不限制创作形态；最多 200 字。">
          <Textarea rows={2} value={typeNote} maxLength={200} disabled={!canManage || account.status === 'disabled'} disabledHint={roleReadOnlyHint.owner}
            placeholder="例如：面向转型工程师，多写可复现的实操步骤"
            onChange={(e) => { setTypeNote(e.target.value); setFormError('') }}
            onBlur={() => !desktop && canManage && typeNote !== (account.type_note ?? '') && save({ type_note: typeNote })} />
        </Field>
        <div className={cn('space-y-2', desktop ? '@[720px]:col-span-2' : 'sm:col-span-2')}>
          {canManage && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" icon={<Lightbulb className="size-3.5" />} loading={suggestBusy} disabled={saving || account.status === 'disabled'} onClick={() => void requestSuggest()}>
                {suggestBusy ? '识别中…' : '让 AI 识别账号风格'}
              </Button>
              <span className="text-xs text-mist-400">只生成建议，不会自动保存。</span>
            </div>
          )}
          {suggestion && (
            <Notice tone="ink" icon={<Lightbulb className="size-4" />}>
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium">建议定位标签</span>
                  {suggestion.positioning_tags.length > 0
                    ? suggestion.positioning_tags.map((tag) => <Badge key={tag} tone="ink">{tag}</Badge>)
                    : <span className="text-xs text-mist-500">无</span>}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium">建议常用形态</span>
                  {suggestion.preferred_formats.length > 0
                    ? suggestion.preferred_formats.map((f) => <Badge key={f} tone="gray">{platformFormatLabel(account.platform, f)}</Badge>)
                    : <span className="text-xs text-mist-500">无</span>}
                </div>
                {suggestion.style_summary && <p className="text-xs text-ink-700/80">风格摘要：{suggestion.style_summary}</p>}
                {suggestion.persona_tone && <p className="text-xs text-ink-700/80">人设与语气：{suggestion.persona_tone}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" disabled={suggestion.positioning_tags.length === 0 && suggestion.preferred_formats.length === 0 && !suggestion.style_summary && !suggestion.persona_tone} onClick={applySuggestion}>应用建议</Button>
                  <Button variant="ghost" size="sm" onClick={() => setSuggestion(null)}>忽略</Button>
                </div>
              </div>
            </Notice>
          )}
          {appliedSuggestion && profileDraft && (
            <Notice tone="ink" icon={<Lightbulb className="size-4" />}>
              <div className="space-y-1.5">
                <p className="text-xs font-medium">已应用 AI 建议，点击「保存信息」后生效。</p>
                {profileDraft.positioning_tags && profileDraft.positioning_tags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-700/80">定位标签</span>
                    {profileDraft.positioning_tags.map((tag) => <Badge key={tag} tone="ink">{tag}</Badge>)}
                  </div>
                )}
                {profileDraft.style_summary && <p className="text-xs text-ink-700/80">风格摘要：{profileDraft.style_summary}</p>}
                {profileDraft.persona_tone && <p className="text-xs text-ink-700/80">人设与语气：{profileDraft.persona_tone}</p>}
                <Button variant="ghost" size="sm" onClick={() => { setProfileDraft(null); setAppliedSuggestion(null) }}>撤销应用</Button>
              </div>
            </Notice>
          )}
        </div>
        {account.platform === 'wechat_mp' && (
          <Field label="每日写入草稿上限" hint="1–20 次，不能关闭。超过后仍可写入，但每次都需要二次确认。">
            <div className="flex min-w-0 items-center gap-2">
              <Input
                className="min-w-0 flex-1"
                type="number" min={1} max={20} value={limit}
                disabled={!canManage || account.status === 'disabled' || saving}
                disabledHint={roleReadOnlyHint.owner}
                onChange={(e) => { setLimit(e.target.value); setFormError('') }}
                onBlur={() => !desktop && canManage && Number(limit) !== account.daily_push_limit && save({ daily_push_limit: Number(limit) })}
              />
              <span className="inline-flex h-9 shrink-0 items-center rounded-lg border border-mist-200 bg-mist-50 px-2.5 text-xs text-mist-500">1–20 篇</span>
            </div>
          </Field>
        )}
        {!desktop && <Field label="平台">
          <div className="flex h-9 items-center gap-2 text-sm text-mist-700">
            <PlatformMark platform={account.platform} size="sm" />
            {platformLabelOf(account.platform)}
          </div>
        </Field>}
        {!desktop && account.platform === 'wechat_mp' && account.metrics_wechat_auto && (
          <Field label="数据接口每日同步" hint={account.datacube_state === 'ok'
            ? '每天 10:00 后在后台只读同步一次最近 7 天群发的文章数据；连续 3 天失败或没有权限时会自动关闭并通知你。'
            : account.datacube_state === 'no_permission' ? '当前公众号没有数据统计接口权限（通常需要微信认证），不会同步。' : '凭证测试通过、确认有数据接口权限后才会同步。'}>
            <div className="flex min-h-9 flex-wrap items-center gap-3 text-sm text-mist-600">
              <Switch label="数据接口每日同步" checked={account.metrics_wechat_auto.enabled} disabled={!canManage || account.status === 'disabled'} disabledHint={roleReadOnlyHint.owner}
                onChange={(v) => save({ metrics_wechat_auto: v })} />
              <span>{account.metrics_wechat_auto.enabled ? '已开启' : '已关闭'}</span>
              {account.metrics_wechat_auto.last_at && <span className="text-mist-400">上次同步 {fmtTime(account.metrics_wechat_auto.last_at)}</span>}
            </div>
            {account.metrics_wechat_auto.note && <p className="mt-1 text-xs text-amber-700">{account.metrics_wechat_auto.note}</p>}
          </Field>
        )}
      </div>
      {desktop && canManage && <div className="desktop-basic-information-footer flex flex-wrap items-center justify-between gap-3 px-5 py-3">
        <div className="min-w-0 flex-1">
          {formError
            ? <p className="text-xs text-danger" role="alert">{formError}</p>
            : <p className="text-xs text-mist-500">修改后仅影响之后创建的采集与发布任务。</p>}
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="ghost" disabled={!dirty || saving} disabledHint="没有未保存的修改" onClick={cancelInformation}>取消修改</Button>
          <Button variant="primary" disabled={!dirty || saving} disabledHint={saving ? '正在保存…' : '没有未保存的修改'} onClick={() => void saveInformation()}>{saving ? '保存中…' : '保存信息'}</Button>
        </div>
      </div>}
    </Card>
  )

  return (
    <div className={desktop ? 'min-w-0 space-y-4' : 'space-y-5'}>
      {desktop ? <>{basicInformationCard}{platformConnectionCard}</> : <>{platformConnectionCard}{basicInformationCard}</>}
      {account.platform === 'wechat_mp' && <WechatDraftPanel account={account} canDelete={canManage} />}
      {mergeOpen && <AccountMergeDialog account={account} open={mergeOpen} onClose={() => setMergeOpen(false)} onDone={() => inv(['accounts'])} />}
      <ChangeTypeDialog
        account={account}
        open={typeOpen}
        onClose={() => setTypeOpen(false)}
        onChanged={() => { void inv(['accounts']) }}
      />
      {account.platform === 'wechat_mp' ? (
        canManage ? (
          <Card>
            <CardHeader
              title="公众号开发者凭证"
              desc="在公众号后台「设置与开发 → 基本配置」中获取 AppID 和 AppSecret。"
              className={desktop ? 'py-3.5' : undefined}
              action={<Badge tone={account.credential?.state === 'ok' ? 'green' : account.credential?.state === 'error' ? 'red' : 'gray'}>
                {account.credential?.state === 'ok' ? '已配置' : account.credential?.state === 'error' ? '凭证异常' : account.credential?.state === 'unchecked' ? '未检测' : '未配置'}
              </Badge>}
            />
            <div className={desktop ? 'p-4' : 'p-5'}><CredentialPanel key={account.id} account={account} desktop={desktop} onChanged={() => inv(['accounts'])} /></div>
          </Card>
        ) : (
          <Card className={desktop ? 'p-4 text-sm text-mist-600' : 'p-5 text-sm text-mist-600'}>公众号凭证仅所有者可查看与修改。</Card>
        )
      ) : (
        <Card className={desktop ? 'p-4 text-sm leading-relaxed text-mist-600' : 'p-5 text-sm leading-relaxed text-mist-600'}>
          {ACCOUNT_PLATFORM_NOTES[account.platform] ?? '会话保存在本机；同步按连接设置。'}
        </Card>
      )}
      {desktop && <Card className="@container">
        <CardHeader
          title="数据回填"
          className="py-3.5"
          desc={account.platform === 'toutiao'
            ? '今日头条当前支持桌面填单自动保存草稿，后台数据同步暂未开启；作品数据可在当前账号复盘页粘贴、导入或确认。'
            : '回填只作用于当前账号。自动读取状态与逐条观测见上方平台连接；人工回填在复盘页完成。'}
          action={<Badge tone={account.platform === 'wechat_mp' && account.metrics_wechat_auto?.enabled ? 'green' : 'gray'}>
            {account.platform === 'wechat_mp' && account.metrics_wechat_auto?.enabled ? '每日同步' : '手动回填'}
          </Badge>}
        />
        {account.platform === 'wechat_mp' && account.metrics_wechat_auto && <div className="grid gap-3 border-b border-line/60 p-4 @[720px]:grid-cols-2 @[720px]:p-5">
          <Field label="公众号数据接口每日同步" hint={account.datacube_state === 'ok'
            ? '每天 10:00 后只读同步最近 7 天群发文章数据。后台扫码会话不代替数据接口权限。'
            : account.datacube_state === 'no_permission' ? '当前公众号没有数据统计接口权限，不会同步；仍可使用人工回填。' : '凭证检测与统计权限确认后才会同步。'}>
            <div className="flex min-h-9 flex-wrap items-center gap-3 text-sm text-mist-600">
              <Switch label="公众号数据接口每日同步" checked={account.metrics_wechat_auto.enabled} disabled={!canManage || account.status === 'disabled' || saving} disabledHint={roleReadOnlyHint.owner}
                onChange={(v) => void save({ metrics_wechat_auto: v })} />
              <span>{account.metrics_wechat_auto.enabled ? '已开启' : '已关闭'}</span>
              {account.metrics_wechat_auto.last_at && <span className="text-mist-400">上次同步 {fmtTime(account.metrics_wechat_auto.last_at)}</span>}
            </div>
            {account.metrics_wechat_auto.note && <p className="mt-1 text-xs text-amber-700">{account.metrics_wechat_auto.note}</p>}
          </Field>
        </div>}
        <div className="flex flex-wrap gap-2 border-t border-mist-100 p-4 @[720px]:p-5">
          <Button variant="primary" onClick={() => navigate(`/a/${account.id}/review`)}>打开当前账号复盘与数据回填</Button>
          <Button variant="secondary" onClick={() => navigate(`/a/${account.id}/works`)}>打开当前账号作品</Button>
        </div>
      </Card>}
      {desktop && <Card className="desktop-account-actions @container">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 text-base font-semibold text-mist-800">
            <span className="min-w-0">账号操作 <span className="ml-2 text-xs font-normal text-mist-500">停用、重新启用或永久删除当前账号</span></span>
            <ChevronDown className="size-4 shrink-0 text-mist-400 transition-transform group-open:rotate-180" />
          </summary>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/60 px-4 py-3.5 @[640px]:px-5 @[640px]:py-4">
            <p className="text-xs leading-relaxed text-mist-500">操作对象：{platformLabelOf(account.platform)} · {account.name}</p>
            {canManage && <div className="flex gap-2">
              <Button size="sm" variant={account.status === 'disabled' ? 'primary' : 'ghost'} icon={<Power className="size-3.5" />} onClick={() => void toggle()}>{account.status === 'disabled' ? '重新启用' : '停用当前账号'}</Button>
              {account.status === 'active' && (
                <Button size="sm" variant="ghost" data-testid="account-merge-trigger" onClick={() => setMergeOpen(true)}>合并到其他账号</Button>
              )}
              <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => void remove()}>删除当前账号</Button>
            </div>}
          </div>
        </details>
      </Card>}
    </div>
  )
}

export default function SettingsAccounts() {
  const { data: me } = useMe()
  const desktop = isElectronDesktop(navigator.userAgent)
  const selection = useCurrentAccountSelection()
  const nav = useNavigate()
  const canManage = me?.role === 'owner'
  const { data, isLoading } = useAccounts()
  const [params, setParams] = useSearchParams()
  const [selected, setSelected] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const inv = useInvalidate()
  const { enter: enterDemo, busy: demoBusy } = useEnterDemoWorkspace()
  const [deletedCurrent, setDeletedCurrent] = useState<string | null>(null)
  const [connectionActionsTarget, setConnectionActionsTarget] = useState<HTMLDivElement | null>(null)
  const creating = params.get('new') === '1'
  const focusSearch = params.get('q') === '1'
  const createPlatform = AVAILABLE_PLATFORM_KEYS.find((p) => p === params.get('platform'))
  const list = data ?? []

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return list.filter((a) => {
      if (filter === 'active' && a.status !== 'active') return false
      if (filter === 'disabled' && a.status !== 'disabled') return false
      if (!needle) return true
      return a.name.toLowerCase().includes(needle) || platformLabelOf(a.platform).toLowerCase().includes(needle)
    })
  }, [list, q, filter])

  useEffect(() => {
    const id = params.get('id')
    if (id && list.some((a) => a.id === id)) setSelected(id)
  }, [params, list])

  useEffect(() => {
    if (focusSearch) {
      const el = document.querySelector<HTMLInputElement>('[data-account-search]')
      el?.focus()
      el?.select()
    }
  }, [focusSearch])

  useEffect(() => {
    if (!desktop && !selected && filtered.length) setSelected(filtered.find((account) => account.id === params.get('id'))?.id ?? filtered[0].id)
  }, [desktop, filtered, selected, params])

  useEffect(() => {
    if (selected && !filtered.some((a) => a.id === selected)) {
      setSelected(desktop ? null : filtered[0]?.id ?? null)
    }
  }, [desktop, filtered, selected])

  if (isLoading) return <PageLoading />

  if (desktop) {
    if (selection.isLoading) return <PageLoading />
    if (selection.error) return <Card className="space-y-3 p-5" role="alert">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-mist-100 text-mist-500"><Info className="size-4" /></span>
        <div className="min-w-0">
          <div className="font-semibold text-mist-900">当前账号信息暂时无法读取</div>
          <p className="mt-1 text-sm leading-relaxed text-mist-600">{errorMessage(selection.error)}</p>
        </div>
      </div>
      <Button variant="secondary" onClick={() => void inv(['me'], ['accounts'])}>重试</Button>
    </Card>

    const assertedId = params.get('id')
    if (assertedId && assertedId !== selection.selectedId) return <Card className="space-y-3 p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-mist-100 text-mist-500"><Info className="size-4" /></span>
        <div className="min-w-0">
          <div className="font-semibold text-mist-900">当前账号与此链接不一致</div>
          <p className="mt-1 text-sm leading-relaxed text-mist-600">请从头像菜单选择目标账号后再打开设置。此页面不会显示链接中其他账号的信息。</p>
        </div>
      </div>
      <Button variant="primary" onClick={requestDesktopAccountSwitcher}>返回并选择账号</Button>
    </Card>

    const current = selection.account
    if (!current || deletedCurrent === current.id) {
      const noAccounts = selection.accounts?.length === 0
      return <Card className="@container overflow-hidden">
        <Empty
          className="py-10"
          icon={<Users className="size-5" />}
          title={noAccounts ? '当前工作区还没有平台账号' : '请先在头像菜单选择账号'}
          desc={noAccounts
            ? '先新增一个公众号或小红书账号，再在本机扫码登录并核对平台身份；不会自动继承其他工作区的账号。'
            : '平台账号设置只显示已选择且已验证的当前账号。'}
          action={<div className="flex flex-wrap justify-center gap-2">
            <Button variant="primary" onClick={requestDesktopAccountSwitcher}>{noAccounts ? '打开账号入口' : '返回并选择账号'}</Button>
            {noAccounts && canManage && <Button variant="secondary" data-testid="accounts-enter-demo" loading={demoBusy} onClick={() => void enterDemo()}>先用示例账号体验 5 分钟</Button>}
          </div>}
        />
        {noAccounts && <div className="border-t border-mist-100 bg-mist-50/40 px-5 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-xs font-semibold text-mist-700">可接入的平台</span>
            <span className="text-xs text-mist-400">只支持已实现登录与数据读取的平台</span>
          </div>
          <div className="mt-2.5 grid gap-2 @[560px]:grid-cols-2">
            <div className="flex min-w-0 items-start gap-3 rounded-xl border border-mist-200 bg-white p-3.5">
              <PlatformMark platform="wechat_mp" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold text-mist-900">公众号 · 图文</span>
                  <Badge tone="gray">未连接</Badge>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-mist-500">扫码登录公众号后台；读取作品与指标，发布走官方后台。</p>
                <div className="mt-1.5"><Badge tone="ink">支持自动采集</Badge></div>
              </div>
            </div>
            <div className="flex min-w-0 items-start gap-3 rounded-xl border border-mist-200 bg-white p-3.5">
              <PlatformMark platform="xhs" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold text-mist-900">小红书</span>
                  <Badge tone="gray">未连接</Badge>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-mist-500">本机专用浏览器登录；账号与设备分别管理，不读取日常浏览器会话。</p>
                <div className="mt-1.5"><Badge tone="ink">需要本机浏览器</Badge></div>
              </div>
            </div>
            <div className="flex min-w-0 items-start gap-3 rounded-xl border border-mist-200 bg-white p-3.5">
              <PlatformMark platform="toutiao" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold text-mist-900">今日头条 · 实验平台</span>
                  <Badge tone="gray">未连接</Badge>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-mist-500">支持本机扫码连接与桌面填单自动保存草稿；后台数据同步暂未开启。</p>
                <div className="mt-1.5"><Badge tone="gray">实验平台</Badge></div>
              </div>
            </div>
            <div className="flex min-w-0 items-start gap-3 rounded-xl border border-mist-200 bg-white p-3.5">
              <PlatformMark platform="bilibili" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold text-mist-900">哔哩哔哩</span>
                  <Badge tone="gray">未连接</Badge>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-mist-500">本机专用浏览器登录；会话保存在本机，同步按连接设置。</p>
                <div className="mt-1.5"><Badge tone="ink">会话保存在本机</Badge></div>
              </div>
            </div>
            <div className="flex min-w-0 items-start gap-3 rounded-xl border border-mist-200 bg-white p-3.5">
              <PlatformMark platform="wechat_channels" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold text-mist-900">微信视频号</span>
                  <Badge tone="gray">未连接</Badge>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-mist-500">本机专用浏览器登录；会话保存在本机，同步按连接设置。</p>
                <div className="mt-1.5"><Badge tone="ink">会话保存在本机</Badge></div>
              </div>
            </div>
          </div>
        </div>}
      </Card>
    }

    return <div className="desktop-current-account-settings min-w-0 max-w-[960px] space-y-4">
      <p className="max-w-[640px] text-xs leading-relaxed text-mist-500">当前工作区选中的平台账号。桌面端从这里管理登录态、基本信息、平台凭证与数据读取边界；工作区共享账号，成员按角色只读或可编辑。</p>
      {current.status === 'disabled' && <Notice tone="red" icon={<Info className="size-4" />}>
        <b>此账号已停用。</b> 不能领取采集任务，不能发起发布；历史作品、指标与导出仍可访问。owner / admin 可重新启用，启用后需要重新核对平台身份。
      </Notice>}
      <Card className="desktop-current-account-summary @container min-w-0">
        <div className="grid gap-3 p-4 @[760px]:grid-cols-[minmax(0,1fr)_max-content] @[760px]:items-center @[760px]:gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <PlatformMark platform={current.platform} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <h2 className="min-w-0 max-w-full truncate text-lg font-semibold text-mist-900" title={current.name}>{current.name}</h2>
                {current.is_demo && <Badge className="shrink-0" tone="gamboge">示例</Badge>}
              </div>
              <p className="mt-0.5 text-xs leading-relaxed text-mist-500">
                {platformLabelOf(current.platform)} · {current.content_format ? `默认${platformFormatLabel(current.platform, current.content_format)}` : '未设置（按平台默认）'}
                {(current.preferred_formats?.length ?? 0) > 0 ? ` · 常用：${current.preferred_formats!.map((f) => platformFormatLabel(current.platform, f)).join('、')}` : ''}
                {current.platform === 'toutiao' ? ' · 工作区共享账号，后台数据同步暂未开启' : ' · 工作区共享账号，仅读取本人账号数据'}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Badge tone={current.status === 'disabled' ? 'gamboge' : 'green'}>
                  <span className={cn('mr-0.5 size-1.5 rounded-full', current.status === 'disabled' ? 'bg-gamboge-400' : 'bg-emerald-500')} />
                  {current.status === 'disabled' ? '已停用' : '使用中'}
                </Badge>
                <Badge tone="ink">{canManage ? 'owner 可管理' : '成员只读'}</Badge>
                <Badge tone="gray">{current.platform === 'toutiao' ? '实验平台' : '会话保存在本机'}</Badge>
                {(current.platform === 'bilibili' || current.platform === 'wechat_channels') && <Badge tone="gray">同步按连接设置</Badge>}
              </div>
            </div>
          </div>
          <div ref={setConnectionActionsTarget} className="w-fit max-w-full @[760px]:justify-self-end" />
        </div>
      </Card>
        <AccountDetail key={current.id} account={current} canManage={!!canManage} desktop connectionActionsTarget={connectionActionsTarget}
        onStatusChange={(kind) => {
          if (kind === 'deleted') {
            forgetAccount(current.id, selection.userId, selection.workspaceId)
            setDeletedCurrent(current.id)
            setParams({}, { replace: true })
          }
        }} />
    </div>
  }

  const current = list.find((a) => a.id === selected)

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: `全部 ${list.length}` },
    { id: 'active', label: `使用中 ${list.filter((a) => a.status === 'active').length}` },
    { id: 'disabled', label: `已停用 ${list.filter((a) => a.status === 'disabled').length}` },
  ]

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="平台账号与凭证"
        desc="增删改查都在这里：添加、搜索筛选、编辑资料与凭证；暂不用可停用（可恢复），确定不要再点删除（不可恢复）。"
        action={canManage ? <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setParams({ new: '1' })}>添加账号</Button> : undefined}
      />

      {list.length === 0 ? (
        <Card className="overflow-hidden">
          <Empty
            icon={<Users className="size-5" />}
            title="还没有平台账号"
            desc={canManage ? '先添加平台账号。公众号凭证、定位档案、风格样本和模型可在添加后配置。' : '请联系工作区所有者添加平台账号。'}
            action={canManage ? <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setParams({ new: '1' })}>添加账号</Button>
              <Button variant="secondary" loading={demoBusy} onClick={() => void enterDemo()}>先用示例账号体验 5 分钟</Button>
            </div> : undefined}
          />
          <ol className="space-y-2 border-t border-mist-100 bg-mist-50/60 px-6 py-4 text-sm text-mist-600">
            <li><span className="font-medium text-mist-800">1. 添加账号</span> — 本页</li>
            <li><span className="font-medium text-mist-800">2. 平台凭证</span> — 仅公众号需要；小红书可手动发布（当前主推公众号与小红书）</li>
            <li><span className="font-medium text-mist-800">3. 定位档案 / 风格样本</span> — 左侧「账号档案」</li>
            <li><span className="font-medium text-mist-800">4. 模型</span> — 头像菜单 → 模型配置</li>
          </ol>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
          <Card className="flex h-fit flex-col overflow-hidden">
            <div className="space-y-3 border-b border-mist-100 p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-mist-400" />
                <Input data-account-search className="h-9 pl-8" placeholder="搜索账号名称或平台" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-1">
                {filters.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={cn(
                      'cursor-pointer rounded-full px-2.5 py-1 text-xs transition',
                      filter === f.id ? 'bg-ink-600 text-white' : 'bg-mist-100 text-mist-600 hover:bg-mist-200',
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="max-h-[min(60vh,520px)] overflow-y-auto p-1.5">
              {filtered.length === 0 ? (
                <p className="px-3 py-8 text-center text-sm text-mist-400">没有符合条件的账号</p>
              ) : (
                filtered.map((a) => {
                  const t = credTone(a.credential)
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => setSelected(a.id)}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left transition',
                        selected === a.id ? 'bg-ink-50' : 'hover:bg-mist-50',
                        a.status === 'disabled' && 'opacity-60',
                      )}
                    >
                      <PlatformMark platform={a.platform} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-mist-900">{a.name}</span>
                          {a.is_demo && <Badge tone="gamboge">示例</Badge>}
                          {selected === a.id && <Pencil className="size-3 shrink-0 text-ink-500" />}
                        </div>
                        <div className="text-xs text-mist-500">{platformLabelOf(a.platform)} · {a.preferred_formats?.[0] ? platformFormatLabel(a.platform, a.preferred_formats[0]) : formatOrUnset(a.platform, a.content_format)}</div>
                      </div>
                      {a.status === 'disabled' ? <Badge>已停用</Badge> : a.platform === 'wechat_mp' && <Badge tone={t.tone}>{t.label}</Badge>}
                    </button>
                  )
                })
              )}
            </div>
            {canManage && (
              <div className="border-t border-mist-100 p-2">
                <Button className="w-full" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setParams({ new: '1' })}>
                  添加账号
                </Button>
              </div>
            )}
          </Card>
          {current ? (
            <AccountDetail
              account={current}
              canManage={!!canManage}
              onStatusChange={(kind) => {
                if (kind === 'deleted') {
                  setSelected(null)
                  setFilter('all')
                  return
                }
                if (kind === 'disabled') {
                  setFilter('disabled')
                  setSelected(current.id)
                }
              }}
            />
          ) : (
            <Card className="flex items-center justify-center p-10 text-sm text-mist-400">选择左侧账号进行编辑</Card>
          )}
        </div>
      )}

      <Dialog open={creating && !!canManage} onClose={() => setParams({})} title="添加平台账号" width="max-w-lg">
        {/* ST-01：注册/首次安装会直接落到这个弹窗，光填平台和名称看不出后面还有几步。 */}
        {list.length === 0 && <div className="mb-4" data-testid="account-create-path"><Notice tone="ink">
          <p className="font-medium">第一次使用，整体是这四步：</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-xs">
            <li>添加平台账号 —— 本弹窗</li>
            <li>填平台凭证 —— 仅公众号需要；小红书可手动发布（当前主推公众号与小红书），可跳过</li>
            <li>写定位档案与风格样本 —— 账号「档案」页，可稍后补</li>
            <li>配置模型 —— 设置 → 模型配置，配好后 AI 按钮才可用</li>
          </ol>
        </Notice></div>}
        <AccountCreateForm
          key={createPlatform ?? 'any'}
          defaultPlatform={createPlatform}
          onCreated={(a) => {
            inv(['accounts'])
            setFilter('all')
            setSelected(a.id)
            setParams({})
            toast.success(a.platform === 'wechat_mp' ? '账号已添加，先建档；连接公众号可稍后回到这里完成' : '账号已添加，先来建档')
            nav(`/a/${a.id}/profile?wizard=1`)
          }}
        />
      </Dialog>
    </div>
  )
}

// REF41 F2-N1：账号合并对话框——选源账号（同平台 active）→ 影响清单 → 输入确认词「合并」→ 执行；
// moved/conflicts 展示；不跨工作区/跨平台（服务端校验兜底）。
function AccountMergeDialog({ account, open, onClose, onDone }: {
  account: Account
  open: boolean
  onClose: () => void
  onDone: () => void
}) {
  const candidates = useAccounts()
  const [sourceID, setSourceID] = useState('')
  const [confirmWord, setConfirmWord] = useState('')
  const [preview, setPreview] = useState<Record<string, number> | null>(null)
  const [result, setResult] = useState<{ moved: Record<string, number>; conflicts: { work_id?: string; reason?: string }[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const source = (candidates.data ?? []).find((item) => item.id === sourceID && item.platform === account.platform && item.status === 'active')
  const loadPreview = async (id: string) => {
    setPreview(null)
    try {
      setPreview(await get<Record<string, number>>(`/accounts/${id}/deactivation-preview`))
    } catch { /* 清单失败不阻断，提交时服务端兜底 */ }
  }
  const submit = async () => {
    if (!source) return
    setBusy(true)
    try {
      const response = await post<{ moved: Record<string, number>; conflicts: { work_id?: string; reason?: string }[] }>(`/accounts/${account.id}/merge`, { source_account_id: source.id, confirm: confirmWord })
      setResult({ moved: response.moved, conflicts: response.conflicts })
      onDone()
    } catch (error) {
      toast.error(errorMessage(error) || '合并失败（已整体回滚）')
    } finally {
      setBusy(false)
    }
  }
  return <Dialog open={open} onClose={onClose} title={`合并账号到「${account.name}」`} desc="源账号的作品/选题/素材等将迁入目标账号，源账号停用（不删除）。同平台才可合并；冲突的发布任务不覆盖，会在结果中列出。">
    <div className="space-y-4" data-testid="account-merge-dialog">
      {!result && <>
        <Field label="源账号（同平台、启用中）">
          <Select value={sourceID} onChange={(e) => { setSourceID(e.target.value); if (e.target.value) void loadPreview(e.target.value) }}>
            <option value="">选择源账号</option>
            {(candidates.data ?? []).filter((item) => item.id !== account.id && item.platform === account.platform && item.status === 'active').map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </Field>
        {source && preview && <div className="rounded border border-mist-200 p-3 text-xs text-mist-600" data-testid="account-merge-preview">
          影响清单：作品 {preview.works}、选题 {preview.topics}、素材 {preview.materials}、发布任务 {preview.publish_tasks}、竞对 {preview.benchmark_targets}、连接 {preview.connections}。
        </div>}
        <Field label='输入「合并」确认'>
          <Input value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} placeholder="合并" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="danger" loading={busy} disabled={!source || confirmWord !== '合并'} onClick={submit}>执行合并</Button>
        </div>
      </>}
      {result && <div className="space-y-2 text-xs" data-testid="account-merge-result">
        <p className="text-mist-700">合并完成；迁移计数：</p>
        <ul className="list-disc pl-5 text-mist-600">
          {Object.entries(result.moved).map(([table, count]) => <li key={table}>{table}：{count}</li>)}
        </ul>
        {result.conflicts.length > 0 && <p className="text-gamboge-700">冲突（未覆盖）：{result.conflicts.length} 条。</p>}
        <Button variant="primary" onClick={onClose}>关闭</Button>
      </div>}
    </div>
  </Dialog>
}
