import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, LayoutGrid, Shield, SlidersHorizontal, Users, Zap } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { confirm, Dialog } from '@/components/dialog'
import { Badge, Button, Card, CardHeader, Empty, Field, Input, PageHeader, PageLoading, Select, Switch, cn } from '@/components/ui'
import { BackToSettings } from '@/components/back-to-settings'
import { ApiError, errorMessage, get, patch, post, put } from '@/lib/api'
import { fmtNum, fmtTime } from '@/lib/format'
import { setPageStatus } from '@/lib/page-status'
import { useInvalidate, useMe } from '@/lib/session'
import type { AdminUser, AdminWorkspace, AgentWorkbenchFeatureName, SystemSettings } from '@/lib/types'

// CF-GATE-03（D-187 P3）：B 档 5 项默认关，reason 为界面「未启用（原因）」文案；C 档维持禁开不加 reason。
const AGENT_FEATURE_LABELS: { name: AgentWorkbenchFeatureName; label: string; hint: string; reason?: string }[] = [
  { name: 'workbench_ui', label: '工作台 UI', hint: '智能体对话新工作台界面' },
  { name: 'conversation_organize', label: '对话整理', hint: '分组、归档与整理能力' },
  { name: 'context_refs', label: '上下文引用', hint: '作品/素材等引用' },
  { name: 'skill_requests', label: '技能请求', hint: '对话内技能调用' },
  { name: 'artifacts', label: '产物', hint: '对话产物面板' },
  { name: 'run_control', label: '运行控制', hint: '暂停/继续/转向' },
  { name: 'event_resume', label: '事件续跑', hint: '断点续跑与压缩' },
  { name: 'plans', label: '计划', hint: '多步计划卡片' },
  { name: 'goals', label: '目标', hint: '需同时具备事件续跑、运行控制与计划' },
  { name: 'routines', label: '例行任务', hint: '需目标与产物等前置特性' },
  { name: 'document_parse', label: '文档解析', hint: '附件文档解析入口' },
  // DEV-AI27：27 §15.3 登记的本机能力开关，默认全部关闭，逐项开启（不提供一键全开）。
  { name: 'chrome_connect', label: 'Chrome 连接', hint: '本机 Chrome 扩展配对与连接状态；需先加载 OPS 扩展', reason: '需先在浏览器加载 OPS 扩展并完成真 Chrome 验收' },
  { name: 'browser_workspace', label: '浏览器工作区', hint: '依赖 Chrome 连接；页签最小授权、来源证据与批注', reason: '依赖 Chrome 连接（先启用上一项），且需站点授权验收' },
  { name: 'personal_memories', label: '跨对话记忆', hint: '记忆候选需本人逐条确认后才注入上下文', reason: '上下文注入质量待真实模型验收' },
  { name: 'plugin_mcp', label: '插件与 MCP', hint: 'stdio / HTTP 连接、工具目录与逐项调用回执', reason: '需真实 MCP 服务器联调验收（连接建立与 tools/call 回执）' },
  { name: 'subagents', label: '子智能体', hint: '并行委派组、共享预算与取消传播', reason: '委派与取消传播待真实模型旅程验收' },
  { name: 'voice_dictation', label: '语音转写', hint: '录音→ASR 转写→可编辑终稿；需在模型设置里配好 asr 路由', reason: '需在模型设置配置 asr 路由并提供真实 Key' },
  { name: 'voice_realtime', label: '实时语音', hint: '实时双向会话；桥已编码，开关默认关闭，需真实 Key 验收后方可宣称交付' },
  { name: 'computer_use', label: '电脑控制', hint: 'Windows 应用选窗授权、UIA 动作与硬禁区' },
  { name: 'device_connector', label: '手机设备', hint: '安卓/iOS 真机投屏与逐条确认的手机操作', reason: '需真机验收并完成 P0 门禁后方可开启' },
  // D-190：P2 六项与 G-02 获准开工；三项新能力默认关闭，逐项开启。
  { name: 'operations_directory', label: '运营目录', hint: '480 宽只读目录；作品/选题/素材/图片/日历插入引用', reason: '依赖工作台 UI 与上下文引用' },
  { name: 'side_chat', label: '旁问', hint: '不污染主对话的旁支问答；继承只读上下文与独立预算', reason: '依赖工作台 UI 与运行控制' },
  { name: 'today_ops', label: '今日运营完整版', hint: '6 个只读区块，每块最多 3 条+跳转；不做写操作面板', reason: '依赖工作台 UI；完整版仅作只读聚合' },
  // REF41 A6/A7：角色 bot 与工作流模板（默认开；服务端数据面已核验）。
  { name: 'agent_roles', label: '角色 bot', hint: '对话设置里的执行角色选择；白名单与预算取小' },
  { name: 'workflow_templates', label: '工作流模板', hint: '内置三模板启动只建计划，逐步确认执行' },
  // D-245（B-06 接线）：对话共享/导出，默认关闭（D-238：默认不共享，管理员不可查看未共享对话）。
  { name: 'conversation_share', label: '对话共享与导出', hint: '工作区内显式共享（只读/可评论）与脱敏导出；默认关闭，默认不共享', reason: '依赖工作台 UI；仅成员显式共享后可见' },
  // D-246（UINT-W4）：B-14 多形态内容转换 / B-10 受限例行任务 / A-06 外部 Provider 同步，默认关闭。
  { name: 'content_conversion', label: '多形态内容转换', hint: '逐篇预览→确认→生成新作品（保留原作品）；不批量、不自动转换', reason: '默认关闭；真实模型抽检未验，反向矩阵待 owner D-242 拍板' },
  { name: 'agent_routines', label: '智能体例行任务', hint: '受限定时任务：只读采集/生成建议/待确认卡片，写工具与外部写入由服务端硬拒绝', reason: 'D-237 第一阶段默认关闭；真实运行产出待确认卡片待验' },
  { name: 'external_provider_sync', label: '外部数据自动同步', hint: '千瓜/蝉妈妈/灰豚官方 API 或书面授权后的增量同步；无授权时保持手动导入', reason: 'D-236：无官方 API 凭据/书面授权前保持关闭，仅用 A-02 手动导入' },
  { name: 'agent_batch_grant', label: '批量授权（只读清单）', hint: '用户逐项勾选有限清单后一次性授权，逐项校验/审计/重试；不含批量草稿入库或写入，外部发布永不无人值守', reason: 'D-250 / D-237 第二阶段默认关闭；首批仅只读动作，写入类待二次批准' },
  // D-263 / docs/50 §14.1（BW-02）：AI 浏览器三项能力五开关，全部默认关闭，不加入 AGENT_FEATURE_DEFAULT_ON。
  // 「智能体安全」专用面板（AgentWindowSecurity）由 BW-42/BW-57 落地并挂载到设置 → 智能体（/settings/agent，CL-07）；
  // 面板上线前先在本页逐项开启，reason 明示当前交付状态，不填英文占位。
  { name: 'agent_window_browser_enabled', label: 'AI 浏览器窗口', hint: '启用独立沙盒多窗口、窗口条与 @窗口 引用；关闭时保持现有单视口界面', reason: '窗口层总开关默认关闭；窗口条与沙盒界面随浏览器窗口能力上线，开启后需桌面端与沙盒内核配合' },
  { name: 'agent_window_batch_approve', label: '窗口清单批量批准（开关 A）', hint: '允许你对显式列出的多张窗口操作卡一次批准，或对单个窗口开启 15 分钟会话信任。不包含「全部批准/全选」；不放开普通作品批量写入', reason: 'D-263 红线开关，默认关闭；仅 owner/admin 可开启，需二次确认与审计，清单与信任界面随审批能力上线' },
  { name: 'agent_window_external_publish', label: '窗口外部发布（开关 B）', hint: '允许 AI 在浏览器窗口点击发布/提交/发送等最终动作，但每次仍必须你确认；定时与后台任务永不适用', reason: 'D-263 红线开关，默认关闭；定时、例行与无人值守后台永不执行外部发布，关闭时转为人工交接卡' },
  { name: 'agent_browser_mcp_gateway', label: '外部 AI 接管（MCP）', hint: '仅本机可用；开启后 Claude Code / Codex / Antigravity / Playwright 可按令牌列出的窗口与工具操作本机窗口', reason: 'MCP 网关与设置面板在后续任务上线；仅本机回环可用，令牌明文仅创建时展示一次' },
  { name: 'agent_window_cdp_expose', label: '受控 CDP 暴露', hint: '仅在本机回环端口可用，到期自动关闭；单窗口临时暴露 30 分钟，可立即断开', reason: 'CDP 暴露面板在后续任务上线；默认关闭，仅允许单窗口临时暴露且与 AI 控制互斥' },
]

// 与服务端 agentFeatureDefaultOn 保持一致（由 renderer/tests/admin-feature-labels.test.mjs 逐项核对）。
const AGENT_FEATURE_DEFAULT_ON = new Set<AgentWorkbenchFeatureName>([
  'workbench_ui', 'conversation_organize', 'context_refs', 'skill_requests', 'artifacts',
  'run_control', 'event_resume', 'plans', 'goals', 'routines', 'document_parse',
  'agent_roles', 'workflow_templates',
])
const AGENT_FEATURE_DEFAULT_OFF_COUNT = AGENT_FEATURE_LABELS.length - AGENT_FEATURE_DEFAULT_ON.size

// CF-GATE-03（D-187 P3）：B 档「前往设置」跳转目标；未列出的 B 档项留在本页开启即可。
// P1-1（docs/37）：补齐其余 B 档项跳转——chrome_connect / browser_workspace 的前置是
// 本机扩展加载（无设置页，留本页开启），plugin_mcp 的连接管理在 /plugins，
// personal_memories / subagents 的工作区入口在 /agent 会话工作台。
const AGENT_FEATURE_JUMP: Partial<Record<AgentWorkbenchFeatureName, string>> = {
  voice_dictation: '/settings/models', // asr 路由在模型设置的「其他任务」区配置
  plugin_mcp: '/plugins',              // MCP 连接的安装/启用/工具目录在插件页管理
  personal_memories: '/agent',         // 记忆候选逐条确认在会话工作台的 MemoryUsagePanel
  subagents: '/agent',                 // 委派组与预算在会话工作台的 DelegationPanel
  // BW-02（D-263/docs/50 §14.1、CL-07）：五开关的「智能体安全」面板统一挂载在
  // 设置 → 智能体（/settings/agent）；专用 AgentWindowSecurity 卡片由 BW-42/BW-57 落地，
  // 届时可把锚点细化为 /settings/agent#browser-security（本任务写集不含 Agent.tsx）。
  agent_window_browser_enabled: '/settings/agent',
  agent_window_batch_approve: '/settings/agent',
  agent_window_external_publish: '/settings/agent',
  agent_browser_mcp_gateway: '/settings/agent',
  agent_window_cdp_expose: '/settings/agent',
}

interface UsageRow { key: string; calls: number; prompt_tokens: number; completion_tokens: number; failed: number }
interface UsageResp { group_by: string; from: string; to: string; rows: UsageRow[]; total: UsageRow }
interface Log { id: string; action: string; target_type: string; target_id: string; result: string; created_at: string; actor: string | null }
// 适配器版本熔断（20 文档 §12）：恢复必须发布更高 mapping_version 并重新实测。
interface PlatformBreaker {
  id: string
  platform: string
  adapter_version: string
  error_code: string
  mapping_version: number | null
  state: string
  opened_at: string
  resolved_at: string | null
  affected_connections: number
  note: string | null
}

// 设计稿 §1.2：九张业务卡的顺序与页内定位锚点。key 同时用于卡片 id 与锚点 testid。
const ADMIN_SECTIONS = [
  ['global', '全局开关'],
  ['desktop', '桌面能力'],
  ['agent', '工作台特性'],
  ['platform', '平台同步'],
  ['users', '用户'],
  ['workspaces', '工作区'],
  ['breakers', '熔断'],
  ['usage', 'AI 用量'],
  ['logs', '操作日志'],
] as const

// 设计稿 §3.3：卡头右侧 10.5px 小胶囊；中性 / 主色 / 警示 / 危险 / 成功五类。
function MetaPill({ tone = 'neutral', children }: { tone?: 'neutral' | 'accent' | 'warn' | 'danger' | 'success'; children: React.ReactNode }) {
  return (
    <span className={cn(
      'inline-flex h-[21px] items-center whitespace-nowrap rounded-md px-1.5 text-xs font-semibold tabular-nums',
      tone === 'accent' ? 'bg-ink-50 text-ink-700'
        : tone === 'warn' ? 'bg-gamboge-50 text-gamboge-700'
          : tone === 'danger' ? 'bg-orange-50 text-orange-700'
            : tone === 'success' ? 'bg-emerald-50 text-emerald-700'
              : 'bg-mist-100 text-mist-500',
    )}>
      {children}
    </span>
  )
}

// 设计稿 §7.1：查询失败时区块内保留可见错误与重试，不再整页停在 PageLoading。
function SectionError({ title, error, retrying, onRetry }: { title: string; error: unknown; retrying: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 text-xs">
      <span className="min-w-0 text-danger">{title}：{errorMessage(error)}</span>
      <Button size="sm" variant="ghost" loading={retrying} onClick={onRetry}>重试</Button>
    </div>
  )
}

// 设计稿 §9.3「自定义熔断弹层」：替换 window.prompt + window.confirm，字段、正整数校验与 note 原样保留。
function BreakerResolveDialog({ breaker, onClose, onSubmit }: {
  breaker: PlatformBreaker
  onClose: () => void
  onSubmit: (mappingVersion: number, note: string) => Promise<void>
}) {
  const [version, setVersion] = useState(String((breaker.mapping_version ?? 1) + 1))
  const [note, setNote] = useState(`管理页恢复：mapping_version ${breaker.mapping_version ?? '?'} → 新版本`)
  const [busy, setBusy] = useState(false)
  const parsed = Number(version)
  const invalid = !Number.isInteger(parsed) || parsed <= 0
  return (
    <Dialog open onClose={onClose} title="恢复适配器熔断" width="max-w-[520px]"
      desc={`${breaker.platform} / ${breaker.adapter_version}：必须已发布更高的 mapping_version 并重新实测，只翻状态不换映射等于让坏适配器继续写数。`}
      footer={<div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" loading={busy} disabled={invalid} onClick={() => void (async () => {
          setBusy(true)
          try { await onSubmit(parsed, note.trim() || `管理页恢复：mapping_version ${breaker.mapping_version ?? '?'} → ${parsed}`); onClose() } catch { /* toast 已由调用方提示，弹层保持打开 */ } finally { setBusy(false) }
        })()}>确认恢复</Button>
      </div>}>
      <div className="space-y-3">
        <Field label="新 mapping_version" hint={`当前 ${breaker.mapping_version ?? '未知'}；必须是正整数，且建议高于当前值。`}>
          <Input inputMode="numeric" value={version} aria-invalid={invalid} onChange={(event) => setVersion(event.target.value)} />
        </Field>
        {invalid && <p className="text-xs text-danger" role="alert">mapping_version 必须是正整数</p>}
        <Field label="恢复备注" hint="写入审计日志，说明本次恢复依据。">
          <Input value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
        <p className="rounded-lg bg-mist-50 px-3 py-2 text-xs text-mist-500">被本次熔断停掉的自动采集不会自动重开，需用户重新确认。</p>
      </div>
    </Dialog>
  )
}

// DV2-94：成员权限变更（授/撤超管、禁用/启用）先二次确认并输入当前密码，
// 请求带列表里的 updated_at 做乐观锁；409 时提示刷新，不静默覆盖他人改动。
type AdminUserAction = {
  id: string
  username: string
  body: { disabled?: boolean; is_system_admin?: boolean }
  updatedAt: string | null
  title: string
  desc: string
  confirmText: string
  danger: boolean
}

function AdminUserActionDialog({ action, onClose, onDone, onConflict }: {
  action: AdminUserAction
  onClose: () => void
  onDone: () => void | Promise<void>
  onConflict: () => Promise<void>
}) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    if (busy || !password) return
    setBusy(true)
    setError('')
    try {
      await post('/auth/reauth', { password })
      await patch(`/admin/users/${action.id}`, {
        ...action.body,
        ...(action.updatedAt ? { updated_at: action.updatedAt } : {}),
      })
      await onDone()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') {
        setError('该成员状态已被他人修改，请刷新后重试')
        await onConflict()
      } else if (e instanceof ApiError && e.code === 'reauth_required') {
        setError('登录验证已过期，请重新输入当前密码后再试。')
      } else {
        setError(errorMessage(e))
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={action.title}
      width="max-w-md"
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant={action.danger ? 'danger' : 'primary'} loading={busy} disabled={!password || busy} onClick={() => void submit()}>{action.confirmText}</Button>
      </>}
    >
      <div data-testid="admin-user-action-dialog" className="space-y-3">
        <p className="text-sm leading-relaxed text-mist-700">{action.desc}</p>
        <p className="text-xs leading-relaxed text-mist-500">为确认是你本人操作，请输入当前登录密码；验证 5 分钟内有效。</p>
        <Input
          type="password"
          autoFocus
          value={password}
          placeholder="当前登录密码"
          data-testid="admin-user-action-password"
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit() }}
        />
        {error && <p role="alert" data-testid="admin-user-action-error" className="text-xs text-danger">{error}</p>}
      </div>
    </Dialog>
  )
}

// 设计稿 §3.3：只读概览四卡；UI-AUDIT 后数值 16px（text-lg）、meta 12px（text-xs），1440/1280 四列、960 两列。
function AdminStat({ testid, label, icon, value, meta, tone }: { testid: string; label: string; icon: React.ReactNode; value: React.ReactNode; meta: React.ReactNode; tone?: 'warn' | 'ok' | 'blocked' }) {
  return (
    <div
      data-testid={testid}
      className={cn(
        'min-w-0 rounded-xl border px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.025)]',
        tone === 'warn' ? 'border-orange-200/80 bg-orange-50/50'
          : tone === 'blocked' ? 'border-gamboge-200/80 bg-gamboge-50/45'
            : 'border-mist-200/80 bg-white',
      )}
    >
      <div className="flex items-center gap-1.5 truncate text-xs font-semibold text-mist-500">
        <span className="text-mist-500" aria-hidden="true">{icon}</span>
        {label}
      </div>
      <div className={cn(
        'mt-1 text-lg font-semibold leading-tight tabular-nums',
        tone === 'warn' ? 'text-danger' : tone === 'ok' ? 'text-emerald-600' : tone === 'blocked' ? 'text-gamboge-700' : 'text-mist-900',
      )}>
        {value}
      </div>
      <div className="mt-0.5 truncate text-xs leading-relaxed text-mist-500">{meta}</div>
    </div>
  )
}

const AdminUserRow = memo(function AdminUserRow({
  user,
  busy,
  currentUserId,
  systemAdminCount,
  onResetPassword,
  onRevokeSessions,
  onPatchUser,
}: {
  user: AdminUser
  busy: boolean
  currentUserId: string | undefined
  systemAdminCount: number
  onResetPassword: (user: AdminUser) => void
  onRevokeSessions: (user: AdminUser) => void
  onPatchUser: (id: string, body: { disabled?: boolean; is_system_admin?: boolean }) => void
}) {
  const protection = user.username === 'skyeder'
    ? '内置超级管理员账号，不可撤销或禁用。'
    : user.id === currentUserId
      ? '当前登录账号，不能在此禁用。'
      : user.is_system_admin && systemAdminCount <= 1
        ? '最后一名超级管理员，不可撤销。'
        : null
  return (
    <li className="grid min-h-[62px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-5 py-2 transition-colors hover:bg-mist-50/50">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-mono text-xs font-semibold text-mist-900">{user.username}</span>
          {user.is_system_admin && <Badge tone="ink" className="h-[19px] px-1.5 text-xs font-semibold">超级管理员</Badge>}
          {user.disabled_at && <Badge tone="red" className="h-[19px] px-1.5 text-xs font-semibold">已禁用</Badge>}
          {user.id === currentUserId && <Badge tone="green" className="h-[19px] px-1.5 text-xs font-semibold">当前登录</Badge>}
        </div>
        <div className="mt-0.5 truncate text-xs text-mist-400">
          工作区 {user.workspace_count} · 会话 {user.session_count}
          {user.last_login_at ? ` · 最近登录 ${fmtTime(user.last_login_at)}` : ''}
        </div>
        {protection && <div className="mt-0.5 text-xs leading-relaxed text-gamboge-700">{protection}</div>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Button size="sm" variant="secondary" className="h-[27px] rounded-lg px-2 text-xs font-semibold" disabled={busy} onClick={() => onResetPassword(user)}>重置密码</Button>
        <Button size="sm" variant="secondary" className="h-[27px] rounded-lg px-2 text-xs font-semibold" disabled={busy} onClick={() => onRevokeSessions(user)}>踢会话</Button>
        <Button
          size="sm"
          variant="secondary"
          className="h-[27px] rounded-lg px-2 text-xs font-semibold"
          disabled={busy || user.username === 'skyeder' || (user.is_system_admin && systemAdminCount <= 1)}
          onClick={() => onPatchUser(user.id, { is_system_admin: !user.is_system_admin })}
        >
          {user.username === 'skyeder' ? '永久超管' : user.is_system_admin ? '撤超管' : '授超管'}
        </Button>
        <Button
          size="sm"
          variant={user.disabled_at ? 'secondary' : 'danger'}
          className="h-[27px] rounded-lg px-2 text-xs font-semibold"
          disabled={busy || user.id === currentUserId || user.username === 'skyeder'}
          onClick={() => onPatchUser(user.id, { disabled: !user.disabled_at })}
        >
          {user.disabled_at ? '启用' : '禁用'}
        </Button>
      </div>
    </li>
  )
}, (previous, next) => {
  const before = previous.user
  const after = next.user
  return previous.busy === next.busy
    && previous.currentUserId === next.currentUserId
    && (previous.systemAdminCount === next.systemAdminCount || (!before.is_system_admin && !after.is_system_admin))
    && before.id === after.id
    && before.username === after.username
    && before.is_system_admin === after.is_system_admin
    && before.disabled_at === after.disabled_at
    && before.last_login_at === after.last_login_at
    && before.workspace_count === after.workspace_count
    && before.session_count === after.session_count
})

const AdminWorkspaceRow = memo(function AdminWorkspaceRow({
  workspace,
  busy,
  onEnter,
}: {
  workspace: AdminWorkspace
  busy: boolean
  onEnter: (workspace: AdminWorkspace) => void
}) {
  return (
    <li className="grid min-h-[56px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-5 py-2.5 transition-colors hover:bg-mist-50/50">
      <div className="min-w-0">
        <div className="truncate text-sm font-semibold text-mist-900">{workspace.name}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-mist-400">
          <span>创建者 {workspace.created_by ?? '—'}</span>
          <Badge className="h-[18px] px-1.5 text-xs">成员 {workspace.member_count}</Badge>
          <Badge className="h-[18px] px-1.5 text-xs">平台账号 {workspace.account_count}</Badge>
          <span>{fmtTime(workspace.created_at)}</span>
        </div>
      </div>
      <Button size="sm" variant="secondary" className="h-[27px] rounded-lg px-2 text-xs font-semibold" disabled={busy} onClick={() => onEnter(workspace)}>进入并管理</Button>
    </li>
  )
}, (previous, next) => previous.busy === next.busy && previous.workspace === next.workspace)

export default function SettingsAdmin() {
  const { data: me, isLoading: meLoading } = useMe()
  const inv = useInvalidate()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [busyUserId, setBusyUserId] = useState<string | null>(null)
  const [userAction, setUserAction] = useState<AdminUserAction | null>(null)
  const userActionBusy = useRef(false)
  const [usageGroup, setUsageGroup] = useState('day')
  // 生产/长期 E2E 库可能有数千用户与工作区；默认只渲染最近一批，避免整页 DOM 卡死。
  const [userLimit, setUserLimit] = useState(50)
  const [workspaceLimit, setWorkspaceLimit] = useState(50)
  // 设计稿 §4：粘性页内定位的当前分区（滚动时跟随，点击锚点即时切换）。
  const rootRef = useRef<HTMLDivElement>(null)
  const [activeSection, setActiveSection] = useState<string>('global')

  const users = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => get<AdminUser[]>('/admin/users'),
    enabled: !!me?.is_system_admin,
  })
  const workspaces = useQuery({
    queryKey: ['admin-workspaces'],
    queryFn: () => get<AdminWorkspace[]>('/admin/workspaces'),
    enabled: !!me?.is_system_admin,
  })
  const settings = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => get<SystemSettings>('/admin/system-settings'),
    enabled: !!me?.is_system_admin,
  })
  const usage = useQuery({
    queryKey: ['admin-usage', usageGroup],
    queryFn: () => get<UsageResp>(`/admin/usage?group_by=${usageGroup}`),
    enabled: !!me?.is_system_admin,
  })
  const logs = useQuery({
    queryKey: ['admin-logs'],
    queryFn: () => get<Log[]>('/admin/audit-logs?limit=40'),
    enabled: !!me?.is_system_admin,
  })
  const breakers = useQuery({
    queryKey: ['admin-breakers'],
    queryFn: () => get<{ breakers: PlatformBreaker[] }>('/admin/platform/breakers'),
    enabled: !!me?.is_system_admin,
  })
  const systemAdminCount = users.data?.filter((user) => user.is_system_admin).length ?? 0
  const disabledUserCount = users.data?.filter((user) => user.disabled_at).length ?? 0
  const memberCount = (workspaces.data ?? []).reduce((sum, workspace) => sum + workspace.member_count, 0)
  const accountCount = (workspaces.data ?? []).reduce((sum, workspace) => sum + workspace.account_count, 0)
  const openBreakerCount = (breakers.data?.breakers ?? []).filter((breaker) => breaker.state === 'open').length
  const enabledFeatureCount = settings.data
    ? AGENT_FEATURE_LABELS.filter((item) => !!settings.data.agent_features?.[item.name] && !settings.data.agent_features_env_blocked).length
    : 0
  const updateUserCache = (id: string, update: Partial<AdminUser>) => {
    queryClient.setQueryData<AdminUser[]>(['admin-users'], (current) =>
      current?.map((user) => user.id === id ? { ...user, ...update } : user))
  }

  // 设计稿 §7.1：卡片全部渲染后再建立滚动监听；找不到 main 时静默跳过（嵌入式宿主）。
  useEffect(() => {
    const main = rootRef.current?.closest('main')
    if (!main) return
    let frame = 0
    const update = () => {
      frame = 0
      const threshold = main.getBoundingClientRect().top + 64
      let current: string = 'global'
      for (const [key] of ADMIN_SECTIONS) {
        const card = document.getElementById(`admin-card-${key}`)
        if (card && card.getBoundingClientRect().top <= threshold) current = key
      }
      setActiveSection(current)
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update) }
    main.addEventListener('scroll', onScroll, { passive: true })
    update()
    return () => {
      main.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  const failedQueries = [
    settings.error ? '系统设置' : '',
    users.error ? '用户' : '',
    workspaces.error ? '工作区' : '',
    breakers.error ? '平台熔断' : '',
    usage.error ? '全站用量' : '',
    logs.error ? '操作日志' : '',
  ].filter(Boolean)
  const anyError = failedQueries.length > 0
  const statusMode = meLoading
    ? '正在校验系统管理员'
    : !me?.is_system_admin
      ? '非系统管理员 · 重定向'
      : busy
        ? '正在保存…'
        : anyError
          ? '部分数据读取失败'
          : settings.data?.agent_features_env_blocked
            ? '环境变量强制关闭'
            : `${enabledFeatureCount} / ${AGENT_FEATURE_LABELS.length} 特性开启`
  // 设计稿 §1.2：页面状态写入壳层 26px 状态栏；离开本页立即清空，避免污染其他页面。
  useEffect(() => {
    setPageStatus(`系统管理 · ${statusMode}`)
    return () => setPageStatus(null)
  }, [statusMode])

  if (meLoading) return <PageLoading />
  if (!me?.is_system_admin) return <Navigate to="/settings/accounts" replace />

  const jumpToSection = (key: string) => {
    const main = rootRef.current?.closest('main')
    const card = document.getElementById(`admin-card-${key}`)
    if (!main || !card) return
    const delta = card.getBoundingClientRect().top - main.getBoundingClientRect().top - 46
    main.scrollTo({ top: main.scrollTop + delta, behavior: 'smooth' })
    setActiveSection(key)
  }

  // resolveBreaker 恢复一次熔断。要求输入新的 mapping_version，
  // 因为"只翻状态不换映射"等于让同一个坏适配器继续写数（§12）。弹层见 BreakerResolveDialog。
  const [breakerTarget, setBreakerTarget] = useState<PlatformBreaker | null>(null)
  const resolveBreaker = (b: PlatformBreaker) => setBreakerTarget(b)
  const submitBreakerResolve = async (mappingVersion: number, note: string) => {
    const b = breakerTarget
    if (!b) return
    try {
      await post(`/admin/platform/breakers/${b.id}/resolve`, { mapping_version: mappingVersion, note })
      toast.success('熔断已恢复')
      await inv(['admin-breakers'])
    } catch (e) {
      toast.error(errorMessage(e))
      throw e
    }
  }

  const patchUser = (id: string, body: { disabled?: boolean; is_system_admin?: boolean }) => {
    if (userActionBusy.current) {
      toast.error('另一项用户操作正在处理，请稍后重试')
      return
    }
    const target = users.data?.find((user) => user.id === id)
    if (!target) return
    const common = { id, username: target.username, body, updatedAt: target.updated_at }
    const action: AdminUserAction = body.disabled === true
      ? {
          ...common,
          title: `禁用账号 ${target.username}？`,
          desc: '将删除该账号的全部会话、暂停其例行任务并取消运行中的任务；账号之后可以重新启用。',
          confirmText: '禁用',
          danger: true,
        }
      : body.disabled === false
        ? {
            ...common,
            title: `启用账号 ${target.username}？`,
            desc: '启用后该账号可以重新登录；已删除的会话和已暂停的例行任务不会自动恢复。',
            confirmText: '启用',
            danger: false,
          }
        : body.is_system_admin === false
          ? {
              ...common,
              title: `撤销 ${target.username} 的超级管理员？`,
              desc: '撤销后该账号将失去系统管理入口；若撤销的是当前登录账号，会立即失去本页访问。',
              confirmText: '撤超管',
              danger: true,
            }
          : {
              ...common,
              title: `授予 ${target.username} 超级管理员？`,
              desc: '授予后该账号可进入系统管理页，管理全部用户、工作区与平台开关。',
              confirmText: '授超管',
              danger: false,
            }
    userActionBusy.current = true
    setBusyUserId(id)
    setUserAction(action)
  }

  const completeUserAction = async () => {
    const action = userAction
    if (!action) return
    const update: Partial<AdminUser> = {}
    if (action.body.disabled !== undefined) {
      update.disabled_at = action.body.disabled ? new Date().toISOString() : null
      if (action.body.disabled) update.session_count = 0
    }
    if (action.body.is_system_admin !== undefined) update.is_system_admin = action.body.is_system_admin
    updateUserCache(action.id, update)
    toast.success('已更新')
    try {
      // DV2-94 时序：先把服务端新的 updated_at 拉回列表，再释放 busy 并关闭弹层；
      // 否则紧接着的下一次操作会复用旧版本标记，被乐观锁 409 拒绝。
      await users.refetch()
    } finally {
      setUserAction(null)
      setBusyUserId(null)
      userActionBusy.current = false
    }
  }

  const closeUserAction = () => {
    setUserAction(null)
    setBusyUserId(null)
    userActionBusy.current = false
  }

  // 409 后刷新列表，并把弹层里的版本标记换成最新值，用户可直接重试而不丢已输入内容。
  const refreshUserAction = async () => {
    const current = userAction
    if (!current) return
    const fresh = await users.refetch()
    const latest = fresh.data?.find((user) => user.id === current.id)
    if (latest) setUserAction((previous) => previous ? { ...previous, updatedAt: latest.updated_at } : previous)
  }

  const resetPassword = async (u: AdminUser) => {
    if (!(await confirm({
      title: `重置 ${u.username} 的密码？`,
      desc: '将生成临时密码并踢出其全部会话。请立即抄写临时密码发给对方。',
      danger: true,
      confirmText: '重置',
    }))) return
    if (userActionBusy.current) {
      toast.error('另一项用户操作正在处理，请稍后重试')
      return
    }
    userActionBusy.current = true
    setBusyUserId(u.id)
    try {
      const res = await post<{ temporary_password: string }>(`/admin/users/${u.id}/reset-password`, {})
      await navigator.clipboard.writeText(res.temporary_password).catch(() => undefined)
      updateUserCache(u.id, { session_count: 0 })
      toast.success(`临时密码：${res.temporary_password}（已尝试复制）`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      userActionBusy.current = false
      setBusyUserId(null)
    }
  }

  const revokeSessions = async (u: AdminUser) => {
    if (!(await confirm({ title: `踢出 ${u.username} 的全部会话？`, confirmText: '踢出' }))) return
    if (userActionBusy.current) {
      toast.error('另一项用户操作正在处理，请稍后重试')
      return
    }
    userActionBusy.current = true
    setBusyUserId(u.id)
    try {
      await post(`/admin/users/${u.id}/revoke-sessions`, {})
      updateUserCache(u.id, { session_count: 0 })
      toast.success('已踢出会话')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      userActionBusy.current = false
      setBusyUserId(null)
    }
  }

  const enterWorkspace = async (ws: AdminWorkspace) => {
    if (!(await confirm({
      title: `进入「${ws.name}」？`,
      desc: '将以超级管理员身份获得该工作区所有者权限，不会改动成员列表。',
      confirmText: '进入',
    }))) return
    setBusy(true)
    try {
      await post(`/admin/workspaces/${ws.id}/enter`, {})
      toast.success('已进入工作区')
      await inv(['me'], ['accounts'], ['members'])
      navigate('/')
      window.location.assign('/')
    } catch (e) {
      toast.error(errorMessage(e))
      setBusy(false)
    }
  }

  const saveSettings = async (patchBody: Partial<SystemSettings>) => {
    setBusy(true)
    try {
      await put('/admin/system-settings', patchBody)
      toast.success('已保存')
      await inv(['admin-settings'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const savePlatformFeature = async (feature: 'account_sync' | 'metrics_refresh', platform: 'xhs' | 'wechat_mp', enabled: boolean) => {
    setBusy(true)
    try {
      await put('/admin/system-settings', { platform_feature: { feature, platform, enabled } })
      toast.success('已保存')
      await inv(['admin-settings'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const saveAgentFeature = async (name: AgentWorkbenchFeatureName, enabled: boolean) => {
    setBusy(true)
    try {
      await put('/admin/system-settings', { agent_feature: { name, enabled } })
      toast.success('已保存')
      await inv(['admin-settings'], ['agent-bootstrap'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const dash = <span className="text-mist-400">—</span>

  return (
    <div ref={rootRef} className="animate-fade-in">
      <PageHeader
        title="系统管理"
        eyebrow="高级与诊断 / 系统管理"
        desc="全站超级管理员：管控用户与工作区、查看跨租户审计与用量、开关注册与维护模式。"
        action={(
          <div className="flex items-center gap-2">
            <Badge tone="ink" className="h-[19px] gap-1 px-1.5 text-xs font-semibold">
              <Shield className="size-3" />
              系统管理员
            </Badge>
            <BackToSettings />
          </div>
        )}
      />

      {/* 设计稿 §3.3：只读概览；1440/1280 四列，960 两列。 */}
      <section data-testid="admin-summary" aria-label="只读概览" className="mb-3 grid grid-cols-2 gap-2.5 min-[1200px]:grid-cols-4">
        <AdminStat
          testid="admin-stat-users"
          label="用户"
          icon={<Users className="size-3.5" />}
          value={users.error ? dash : users.data ? fmtNum(users.data.length) : dash}
          meta={users.error ? '读取失败' : users.data ? `${systemAdminCount} 位超管 · ${disabledUserCount} 位禁用` : '读取中'}
          tone={users.error ? 'warn' : undefined}
        />
        <AdminStat
          testid="admin-stat-workspaces"
          label="工作区"
          icon={<LayoutGrid className="size-3.5" />}
          value={workspaces.error ? dash : workspaces.data ? fmtNum(workspaces.data.length) : dash}
          meta={workspaces.error ? '读取失败' : workspaces.data ? `${memberCount} 名成员 · ${accountCount} 个平台账号` : '读取中'}
          tone={workspaces.error ? 'warn' : undefined}
        />
        <AdminStat
          testid="admin-stat-breakers"
          label="平台熔断"
          icon={<Zap className="size-3.5" />}
          value={breakers.error ? dash : breakers.data ? fmtNum(openBreakerCount) : dash}
          meta={breakers.error ? '读取失败' : breakers.data ? (openBreakerCount ? `${openBreakerCount} 个适配器版本受影响` : '所有适配器正常工作') : '读取中'}
          tone={breakers.error ? 'warn' : breakers.data ? (openBreakerCount ? 'warn' : 'ok') : undefined}
        />
        <AdminStat
          testid="admin-stat-features"
          label="工作台特性"
          icon={<SlidersHorizontal className="size-3.5" />}
          value={settings.error || !settings.data ? dash : (
            <>
              {settings.data.agent_features_env_blocked ? '0' : fmtNum(enabledFeatureCount)}
              <small className="ml-1 text-xs font-medium text-mist-400">/ {AGENT_FEATURE_LABELS.length}</small>
            </>
          )}
          meta={settings.error ? '读取失败' : !settings.data ? '读取中' : settings.data.agent_features_env_blocked ? '环境变量强制关闭' : `${enabledFeatureCount} 开 · ${AGENT_FEATURE_LABELS.length - enabledFeatureCount} 关 · 不提供一键全开`}
          tone={settings.error ? 'warn' : settings.data?.agent_features_env_blocked ? 'blocked' : undefined}
        />
      </section>

      {anyError && (
        <div role="alert" data-testid="admin-error-banner" className="mb-3 flex items-start gap-2.5 rounded-lg border border-orange-200/80 bg-orange-50/60 px-3.5 py-2.5 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-gamboge-600" aria-hidden="true" />
          <div className="min-w-0 space-y-0.5">
            <p className="font-semibold text-gamboge-700">部分管理数据读取失败</p>
            <p className="leading-relaxed text-mist-600">{failedQueries.join('、')}共 {failedQueries.length} 个查询失败。接口错误不会自动恢复，请在各区块内单独重试；页面不提供批量操作。</p>
          </div>
        </div>
      )}

      {/* 设计稿 §3.3：单行横向滚动、sticky top -18px、canvas 实底并向上补 18px，滚动时不露后景。 */}
      <nav
        data-testid="admin-toc"
        aria-label="页内分区定位"
        className="sticky top-[-18px] z-30 -mx-0.5 mb-3 flex items-center gap-1 overflow-x-auto overflow-y-hidden bg-[var(--ops-canvas)] px-1 pb-2 pt-6 shadow-[0_-18px_0_var(--ops-canvas)] scrollbar-thin"
      >
        <span className="mr-1 shrink-0 text-xs font-semibold text-mist-400">页内定位</span>
        {ADMIN_SECTIONS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            data-testid={`admin-toc-${key}`}
            aria-current={activeSection === key ? 'location' : undefined}
            onClick={() => jumpToSection(key)}
            className={cn(
              'h-[26px] shrink-0 whitespace-nowrap rounded-lg px-2 text-xs transition-colors',
              activeSection === key
                ? 'bg-[var(--ops-surface)] font-semibold text-ink-700 shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                : 'font-medium text-mist-500 hover:bg-[var(--ops-surface)] hover:text-mist-800',
            )}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="space-y-3.5">
      <Card id="admin-card-global" data-card="global" data-testid="admin-card-global" className="scroll-mt-[46px]">
        <CardHeader
          title="全局开关"
          titleClassName="text-lg"
          action={(
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <MetaPill tone="accent">即时生效</MetaPill>
              <MetaPill>服务端二次校验</MetaPill>
            </div>
          )}
        />
        <div className="divide-y divide-mist-100 px-5 pb-2">
          {settings.isError ? <SectionError title="系统设置读取失败" error={settings.error} retrying={settings.isFetching} onRetry={() => void settings.refetch()} /> : !settings.data ? <PageLoading /> : (
            <>
              <Field label="开放注册" className="py-3">
                <div className="flex items-center justify-between gap-4">
                  <p className="text-sm text-mist-500">关闭后新用户无法自助注册（空库首次 setup 不受影响）。</p>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={settings.data.registration_open ? 'text-xs font-semibold text-emerald-600' : 'text-xs font-semibold text-mist-400'}>
                      {settings.data.registration_open ? '已开启' : '已关闭'}
                    </span>
                    <Switch
                      checked={settings.data.registration_open}
                      disabled={busy}
                      onChange={(v) => saveSettings({ registration_open: v })}
                    />
                  </div>
                </div>
              </Field>
              <Field label="维护模式" className="py-3">
                <div className="flex items-center justify-between gap-4">
                  <p className="text-sm text-mist-500">开启后普通用户无法使用业务功能；超级管理员仍可登录并关闭维护。</p>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={settings.data.maintenance_mode ? 'text-xs font-semibold text-gamboge-600' : 'text-xs font-semibold text-mist-400'}>
                      {settings.data.maintenance_mode ? '已开启' : '已关闭'}
                    </span>
                    <Switch
                      checked={settings.data.maintenance_mode}
                      disabled={busy}
                      onChange={(v) => saveSettings({ maintenance_mode: v })}
                    />
                  </div>
                </div>
              </Field>
              <Field label="平台数据采集总开关" className="py-3">
                <div className="flex items-center justify-between gap-4">
                  <p className="text-sm text-mist-500">
                    关闭后立即停止领取新任务并拒绝提交。
                    {settings.data.platform_process_env_blocked
                      ? ' 当前部署环境变量已紧急关闭，界面无法顶开。'
                      : ' 日常由本开关控制；仅当部署将 OPS_DESKTOP_PLATFORM_ENABLED 设为 0 时紧急全关。'}
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    {settings.data.platform_process_env_blocked && (
                      <span className="inline-flex h-[19px] items-center rounded-md bg-gamboge-50 px-1.5 text-xs font-semibold text-gamboge-700">部署已锁定</span>
                    )}
                    <span className={!settings.data.platform_kill_switch && !settings.data.platform_process_env_blocked ? 'text-xs font-semibold text-emerald-600' : 'text-xs font-semibold text-mist-400'}>
                      {!settings.data.platform_kill_switch && !settings.data.platform_process_env_blocked ? '已开启' : '已关闭'}
                    </span>
                    <Switch
                      checked={!settings.data.platform_kill_switch && !settings.data.platform_process_env_blocked}
                      disabled={busy || !!settings.data.platform_process_env_blocked}
                      onChange={(v) => saveSettings({ platform_kill_switch: !v })}
                    />
                  </div>
                </div>
              </Field>
            </>
          )}
        </div>
      </Card>

      <Card id="admin-card-desktop" data-card="desktop" data-testid="admin-card-desktop" className="scroll-mt-[46px]">
        <CardHeader
          title="桌面能力"
          titleClassName="text-lg"
          desc="默认关闭。日常由超管开启；部署环境变量显式为 0/false 时紧急全关且不可在此顶开。"
          action={<MetaPill>默认关闭</MetaPill>}
        />
        <div className="divide-y divide-mist-100 px-5 pb-2">
          {settings.isError ? <SectionError title="系统设置读取失败" error={settings.error} retrying={settings.isFetching} onRetry={() => void settings.refetch()} /> : !settings.data ? <PageLoading /> : (
            <>
              <Field label="桌面本机 AI" className="py-3">
                <div className="flex items-center justify-between gap-4">
                  <p className="text-sm text-mist-500">
                    {settings.data.desktop_ai_env_blocked ? '部署已紧急关闭桌面 AI。' : '允许工作区在策略开启后使用本机桌面 AI 通道。'}
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    {settings.data.desktop_ai_env_blocked && (
                      <span className="inline-flex h-[19px] items-center rounded-md bg-gamboge-50 px-1.5 text-xs font-semibold text-gamboge-700">部署已锁定</span>
                    )}
                    <span className={settings.data.desktop_ai_enabled && !settings.data.desktop_ai_env_blocked ? 'text-xs font-semibold text-emerald-600' : 'text-xs font-semibold text-mist-400'}>
                      {settings.data.desktop_ai_enabled && !settings.data.desktop_ai_env_blocked ? '已开启' : '已关闭'}
                    </span>
                    <Switch
                      checked={!!settings.data.desktop_ai_enabled && !settings.data.desktop_ai_env_blocked}
                      disabled={busy || !!settings.data.desktop_ai_env_blocked}
                      onChange={(v) => saveSettings({ desktop_ai_enabled: v })}
                    />
                  </div>
                </div>
              </Field>
              <Field label="平台自动采用" className="py-3">
                <div className="flex items-center justify-between gap-4">
                  <p className="text-sm text-mist-500">
                    {settings.data.desktop_platform_auto_adopt_env_blocked
                      ? '部署已紧急关闭自动采用。'
                      : '允许连接在验收后开启「自动采用写入正式指标」（仍需连接级开关）。'}
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    {settings.data.desktop_platform_auto_adopt_env_blocked && (
                      <span className="inline-flex h-[19px] items-center rounded-md bg-gamboge-50 px-1.5 text-xs font-semibold text-gamboge-700">部署已锁定</span>
                    )}
                    <span className={settings.data.desktop_platform_auto_adopt && !settings.data.desktop_platform_auto_adopt_env_blocked ? 'text-xs font-semibold text-emerald-600' : 'text-xs font-semibold text-mist-400'}>
                      {settings.data.desktop_platform_auto_adopt && !settings.data.desktop_platform_auto_adopt_env_blocked ? '已开启' : '已关闭'}
                    </span>
                    <Switch
                      checked={!!settings.data.desktop_platform_auto_adopt && !settings.data.desktop_platform_auto_adopt_env_blocked}
                      disabled={busy || !!settings.data.desktop_platform_auto_adopt_env_blocked}
                      onChange={(v) => saveSettings({ desktop_platform_auto_adopt: v })}
                    />
                  </div>
                </div>
              </Field>
            </>
          )}
        </div>
      </Card>

      <Card id="admin-card-agent" data-card="agent" data-testid="admin-card-agent" className="scroll-mt-[46px]">
        <CardHeader
          title="智能体工作台特性"
          titleClassName="text-lg"
          desc={settings.data?.agent_features_env_blocked
            ? '部署已将 OPS_AGENT_WORKBENCH_FEATURES 设为紧急全关，下列开关只读。'
            : '逐项开启；目标/例行任务仍受服务端依赖降级约束。不提供一键全开。'}
          action={(
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {settings.data?.agent_features_env_blocked ? (
                <>
                  <MetaPill tone="danger">部署锁定</MetaPill>
                  <MetaPill>{AGENT_FEATURE_LABELS.length} 项只读</MetaPill>
                </>
              ) : (
                <>
                  <MetaPill tone="success">{settings.data ? `${enabledFeatureCount} / ${AGENT_FEATURE_LABELS.length} 开` : `— / ${AGENT_FEATURE_LABELS.length} 开`}</MetaPill>
                  <MetaPill>{AGENT_FEATURE_DEFAULT_OFF_COUNT} 项默认关</MetaPill>
                  <MetaPill>不提供一键全开</MetaPill>
                </>
              )}
            </div>
          )}
        />
        <div className="grid grid-cols-2 gap-x-6 px-5 pb-2 max-[1080px]:grid-cols-1">
          {settings.isError ? <div className="col-span-2 max-[1080px]:col-span-1"><SectionError title="系统设置读取失败" error={settings.error} retrying={settings.isFetching} onRetry={() => void settings.refetch()} /></div> : !settings.data ? <PageLoading /> : AGENT_FEATURE_LABELS.map((item) => {
            const enabled = !!settings.data.agent_features?.[item.name] && !settings.data.agent_features_env_blocked
            // CF-GATE-03（D-187 P3）：B 档默认关，未启用时明示原因；跳转按项指向对应设置页。
            const jump = item.reason ? AGENT_FEATURE_JUMP[item.name] : undefined
            return (
              <Field key={item.name} label={item.label} hint={item.hint} plain={!!jump} className="border-b border-mist-100/70 py-2.5">
                <div className="flex items-center justify-between gap-4">
                  {enabled || !item.reason ? <div className="flex-1" /> : (
                    <p className="text-xs leading-relaxed text-gamboge-700" data-testid={`agent-feature-reason-${item.name}`}>
                      未启用（{item.reason}）
                      {jump && <Button size="sm" variant="ghost" className="ml-1.5 h-[22px] rounded-md px-1.5 text-xs font-semibold" onClick={() => navigate(jump)}>前往设置</Button>}
                    </p>
                  )}
                  <div className="flex justify-end">
                    <Switch
                      checked={enabled}
                      disabled={busy || !!settings.data.agent_features_env_blocked}
                      onChange={(v) => void saveAgentFeature(item.name, v)}
                    />
                  </div>
                </div>
              </Field>
            )
          })}
        </div>
      </Card>

      <Card id="admin-card-platform" data-card="platform" data-testid="admin-card-platform" className="scroll-mt-[46px]">
        <CardHeader
          title="平台同步能力"
          titleClassName="text-lg"
          desc="按平台逐项开启「账号同步」与「指标刷新」。关闭总开关或平台未通过真实账号验收前，保持默认关闭；开关不代替验收。"
          action={<MetaPill>2 能力 × 2 平台</MetaPill>}
        />
        <div className="max-[1023px]:overflow-x-auto px-5 pb-2">
          {settings.isError ? <SectionError title="系统设置读取失败" error={settings.error} retrying={settings.isFetching} onRetry={() => void settings.refetch()} /> : !settings.data ? <PageLoading /> : (
            <table className="w-full table-fixed border-collapse text-xs max-[1023px]:min-w-[560px]">
              <thead className="border-b border-mist-100 bg-mist-50/70 text-xs text-mist-500">
                <tr>
                  <th className="w-[46%] px-3 py-2 text-left font-medium">能力</th>
                  <th className="px-3 py-2 text-center font-medium">小红书</th>
                  <th className="px-3 py-2 text-center font-medium">微信公众号</th>
                </tr>
              </thead>
              <tbody>
                {(['account_sync', 'metrics_refresh'] as const).map((feature) => (
                  <tr key={feature} className="border-b border-mist-100 last:border-0">
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-mist-800">{feature === 'account_sync' ? '账号同步' : '指标刷新'}</div>
                      <div className="mt-0.5 text-xs text-mist-400">
                        {feature === 'account_sync' ? '同步平台作品与资料' : '刷新已同步作品的数据'}
                      </div>
                    </td>
                    {(['xhs', 'wechat_mp'] as const).map((platform) => {
                      const platformLabel = platform === 'xhs' ? '小红书' : '微信公众号'
                      const checked = settings.data.platform_features[feature][platform]
                      return (
                        <td key={platform} className="px-3 py-2.5 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <Switch
                              checked={checked}
                              disabled={busy}
                              label={`${platformLabel} ${feature === 'account_sync' ? '账号同步' : '指标刷新'}`}
                              onChange={(v) => savePlatformFeature(feature, platform, v)}
                            />
                            <span className={checked ? 'text-xs font-semibold text-emerald-600' : 'text-xs font-semibold text-mist-400'}>
                              {checked ? '已开启' : '已关闭'}
                            </span>
                          </div>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Card id="admin-card-users" data-card="users" data-testid="admin-card-users" className="scroll-mt-[46px]">
        <CardHeader
          title="用户"
          titleClassName="text-lg"
          desc={`共 ${users.data?.length ?? 0} 人`}
          action={(
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <MetaPill tone="accent">{systemAdminCount} 超管</MetaPill>
              <MetaPill>{disabledUserCount} 禁用</MetaPill>
              <MetaPill>逐项确认</MetaPill>
            </div>
          )}
        />
        {users.isError ? (
          <SectionError title="用户读取失败" error={users.error} retrying={users.isFetching} onRetry={() => void users.refetch()} />
        ) : !users.data ? <PageLoading /> : users.data.length === 0 ? (
          <Empty icon={<Shield className="size-5" />} title="暂无用户" desc="新用户注册后会出现在这里。" className="min-h-[220px] py-10" />
        ) : (
          <div className="max-[1023px]:overflow-x-auto">
            <ul className="divide-y divide-mist-100 max-[1023px]:min-w-[640px]">
              {users.data.slice(0, userLimit).map((user) => (
                <AdminUserRow
                  key={user.id}
                  user={user}
                  busy={busy || busyUserId === user.id}
                  currentUserId={me.user_id}
                  systemAdminCount={systemAdminCount}
                  onResetPassword={resetPassword}
                  onRevokeSessions={revokeSessions}
                  onPatchUser={patchUser}
                />
              ))}
            </ul>
            {users.data.length > userLimit && (
              <div className="flex justify-center border-t border-mist-100 py-3">
                <Button size="sm" variant="ghost" onClick={() => setUserLimit((n) => n + 50)}>
                  显示更多用户（剩余 {users.data.length - userLimit}）
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card id="admin-card-workspaces" data-card="workspaces" data-testid="admin-card-workspaces" className="scroll-mt-[46px]">
        <CardHeader
          title="工作区"
          titleClassName="text-lg"
          desc={`共 ${workspaces.data?.length ?? 0} 个`}
          action={(
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <MetaPill>{memberCount} 成员</MetaPill>
              <MetaPill>进入后获得所有者权限</MetaPill>
            </div>
          )}
        />
        {workspaces.isError ? (
          <SectionError title="工作区读取失败" error={workspaces.error} retrying={workspaces.isFetching} onRetry={() => void workspaces.refetch()} />
        ) : !workspaces.data ? <PageLoading /> : workspaces.data.length === 0 ? (
          <Empty title="暂无工作区" desc="创建或加入工作区后会出现在这里。" className="min-h-[220px] py-10" />
        ) : (
          <div className="max-[1023px]:overflow-x-auto">
            <ul className="divide-y divide-mist-100 max-[1023px]:min-w-[640px]">
              {workspaces.data.slice(0, workspaceLimit).map((workspace) => (
                <AdminWorkspaceRow key={workspace.id} workspace={workspace} busy={busy} onEnter={enterWorkspace} />
              ))}
            </ul>
            {workspaces.data.length > workspaceLimit && (
              <div className="flex justify-center border-t border-mist-100 py-3">
                <Button size="sm" variant="ghost" onClick={() => setWorkspaceLimit((n) => n + 50)}>
                  显示更多工作区（剩余 {workspaces.data.length - workspaceLimit}）
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card id="admin-card-breakers" data-card="breakers" data-testid="admin-card-breakers" className="scroll-mt-[46px]">
        <CardHeader
          title="平台采集适配器熔断"
          titleClassName="text-lg"
          desc="页面结构变化时按平台+适配器版本全局熔断，熔断期间不派发任务。恢复必须已发布更高 mapping_version 并重新实测。"
          action={<MetaPill tone={openBreakerCount > 0 ? 'danger' : 'success'}>{openBreakerCount} 熔断中</MetaPill>}
        />
        {breakers.isError ? <SectionError title="平台熔断读取失败" error={breakers.error} retrying={breakers.isFetching} onRetry={() => void breakers.refetch()} /> : !breakers.data ? <PageLoading /> : breakers.data.breakers.length === 0 ? (
          <Empty title="没有熔断记录" desc="所有适配器版本均正常工作。" className="min-h-[180px] py-10" />
        ) : (
          <div className="max-[1023px]:overflow-x-auto">
            <ul className="divide-y divide-mist-100 max-[1023px]:min-w-[640px]">
              {breakers.data.breakers.map((b) => (
                <li key={b.id} className={`relative grid min-h-[62px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-l-[3px] py-3 pl-5 pr-5 ${b.state === 'open' ? 'border-danger' : 'border-emerald-400'}`}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-mist-900">
                        {b.platform === 'xhs' ? '小红书' : b.platform === 'wechat_mp' ? '微信公众号' : b.platform}
                      </span>
                      <span className="font-mono text-xs text-mist-500">适配器 {b.adapter_version}</span>
                      <Badge tone={b.state === 'open' ? 'red' : 'green'} className="h-[19px] px-1.5 text-xs font-semibold">
                        {b.state === 'open' ? '熔断中' : '已恢复'}
                      </Badge>
                    </div>
                    <div className="mt-0.5 text-xs leading-relaxed text-mist-400">
                      触发 {b.error_code} · 映射版本 {b.mapping_version ?? '—'} · 影响 {b.affected_connections} 个连接 · {fmtTime(b.opened_at)}
                      {b.resolved_at ? ` · 恢复于 ${fmtTime(b.resolved_at)}` : ''}
                    </div>
                    {b.note ? <div className="mt-1 text-xs leading-relaxed text-mist-500">{b.note}</div> : null}
                  </div>
                  {b.state === 'open'
                    ? <Button size="sm" variant="danger" className="h-[27px] rounded-lg px-2 text-xs font-semibold" disabled={busy} onClick={() => resolveBreaker(b)}>恢复</Button>
                    : null}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <Card id="admin-card-usage" data-card="usage" data-testid="admin-card-usage" className="scroll-mt-[46px]">
        <CardHeader
          title="全站 AI 用量"
          titleClassName="text-lg"
          action={(
            <div className="flex items-center gap-2">
              <MetaPill>近 30 天</MetaPill>
              <Select value={usageGroup} onChange={(e) => setUsageGroup(e.target.value)} className="w-36">
                <option value="day">按天</option>
                <option value="task">按任务</option>
                <option value="model">按模型</option>
                <option value="workspace">按工作区</option>
                <option value="account">按账号</option>
              </Select>
            </div>
          )}
        />
        {usage.isError ? <SectionError title="全站用量读取失败" error={usage.error} retrying={usage.isFetching} onRetry={() => void usage.refetch()} /> : !usage.data ? <PageLoading /> : (
          <div className="px-5 pb-5">
            <div className="mb-3 text-sm text-mist-500">
              合计调用 {fmtNum(usage.data.total.calls)} · token {fmtNum(usage.data.total.prompt_tokens + usage.data.total.completion_tokens)}
            </div>
            {usage.data.rows.length === 0 ? <Empty title="暂无用量" /> : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-mist-100 text-left text-xs text-mist-400">
                    <th className="py-2 font-medium">分组</th>
                    <th className="py-2 text-right font-medium">调用</th>
                    <th className="py-2 text-right font-medium">输入</th>
                    <th className="py-2 pr-0 text-right font-medium">输出</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.data.rows.map((r) => (
                    <tr key={r.key} className="border-b border-mist-50">
                      <td className="py-2 text-mist-800">{r.key}</td>
                      <td className="py-2 text-right tabular-nums">{r.calls}</td>
                      <td className="py-2 text-right tabular-nums text-mist-600">{fmtNum(r.prompt_tokens)}</td>
                      <td className="py-2 text-right tabular-nums text-mist-600">{fmtNum(r.completion_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </Card>

      <Card id="admin-card-logs" data-card="logs" data-testid="admin-card-logs" className="scroll-mt-[46px]">
        <CardHeader
          title="全站操作日志"
          titleClassName="text-lg"
          action={(
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <MetaPill>最近 40 条</MetaPill>
              <MetaPill>只读</MetaPill>
            </div>
          )}
        />
        {logs.isError ? <SectionError title="操作日志读取失败" error={logs.error} retrying={logs.isFetching} onRetry={() => void logs.refetch()} /> : !logs.data ? <PageLoading /> : logs.data.length === 0 ? <Empty title="暂无日志" /> : (
          <ul className="divide-y divide-mist-100">
            {logs.data.map((l) => (
              <li key={l.id} className="flex items-start gap-4 px-5 py-3 text-sm">
                <span className="w-36 shrink-0 text-xs tabular-nums text-mist-400">{fmtTime(l.created_at, true)}</span>
                <span className="min-w-0 flex-1 font-medium text-mist-800">{l.action}</span>
                <span className="shrink-0 text-xs text-mist-400">{l.actor ?? '系统'}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      </div>
      {breakerTarget && <BreakerResolveDialog breaker={breakerTarget} onClose={() => setBreakerTarget(null)} onSubmit={submitBreakerResolve} />}
      {userAction && (
        <AdminUserActionDialog
          action={userAction}
          onClose={closeUserAction}
          onDone={completeUserAction}
          onConflict={refreshUserAction}
        />
      )}
    </div>
  )
}
