// AI-21（docs/53 §4.15 / §2.4 冻结契约；docs/52 §4.3 流程 D、§5.2 B02）：
// 顶部状态条下的「问题修复区」。
//
// 边界：
// - 只渲染 GET /ai/overview 返回的只读 issues；不自动改路由、不自动修复、不发起任何写请求。
// - issue.action_target 必须经 AI-15 的 isAiIssueActionTarget 白名单校验；
//   未知 target（含外部 URL）只渲染纯文本，绝不生成 <a href> / 危险链接。
// - 动作只通过 onAction(issue) / onNavigate(内部 key) 回调交给页面装配（AI-27）。
// - owner 可操作；editor/viewer 只读，禁用动作沿用 components/ui 的 roleReadOnlyHint 原因文案。
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react'
import { Badge, Button, Notice, cn, roleReadOnlyHint } from '@/components/ui'
import {
  isAiIssueActionTarget,
  type AiIssue,
  type AiIssueActionTarget,
  type AiIssueSeverity,
} from '@/lib/ai-access'

/**
 * 状态条动作对外暴露的内部导航 key（docs/53 §4.15 步骤 1）。
 * 与后端 7 个 action_target 路径的映射见 ISSUE_TARGET_NAV_KEY；
 * overview/admin 为状态条自身概览锚点与系统管理入口预留，当前 issue 不产出。
 */
export type AiAccessNavKey =
  | 'overview'
  | 'roles'
  | 'providers'
  | 'advanced'
  | 'desktop-policy'
  | 'local-ai'
  | 'admin'
  | 'budget'
  | 'hot-sources'

/** 内部 key → 既有前端路由 / 深链（仅用于装配层与测试核对，组件本身不渲染 href）。 */
export const AI_ACCESS_NAV_PATHS: Record<AiAccessNavKey, string> = {
  overview: '/settings/models?focus=overview',
  roles: '/settings/models?focus=roles',
  providers: '/settings/models?focus=providers',
  advanced: '/settings/models?focus=advanced',
  'desktop-policy': '/settings/desktop-ai',
  'local-ai': '/settings/local/ai',
  admin: '/settings/admin',
  budget: '/settings/budget',
  'hot-sources': '/settings/hot-sources',
}

/** AI-15 冻结的 7 个后端 action_target 路径 → onNavigate 内部 key（逐字对齐白名单）。 */
const ISSUE_TARGET_NAV_KEY: Record<AiIssueActionTarget, AiAccessNavKey> = {
  '/settings/models?focus=providers': 'providers',
  '/settings/models?focus=roles': 'roles',
  '/settings/models?focus=advanced': 'advanced',
  '/settings/budget': 'budget',
  '/settings/desktop-ai': 'desktop-policy',
  '/settings/local/ai': 'local-ai',
  '/settings/hot-sources': 'hot-sources',
}

/**
 * 把运行时未知值收窄为内部导航 key：
 * 先过 isAiIssueActionTarget 白名单（拒绝外部 URL / 未知路径 / 非法查询串），再做映射。
 * 未知 target 返回 null，调用方必须降级为纯文本展示。
 */
export function resolveIssueNavKey(target: unknown): AiAccessNavKey | null {
  if (typeof target !== 'string' || !isAiIssueActionTarget(target)) return null
  return ISSUE_TARGET_NAV_KEY[target]
}

const SEVERITY_RANK: Record<AiIssueSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
}

/** 严重度排序：error → warning → info；同级别保持后端返回顺序（稳定排序）；未知级别排最后。 */
export function sortIssuesBySeverity<T extends { severity: string }>(issues: readonly T[]): T[] {
  const rank = (severity: string): number => {
    if (severity === 'error' || severity === 'warning' || severity === 'info') {
      return SEVERITY_RANK[severity]
    }
    return 3
  }
  return [...issues].sort((a, b) => rank(a.severity) - rank(b.severity))
}

export type AiAccessRole = 'owner' | 'editor' | 'viewer'

export interface StatusPermission {
  /** 仅 owner 可执行修复跳转对应的配置写操作；editor/viewer 只读。 */
  canWrite: boolean
  readOnly: boolean
  /** 非 owner 时沿用 roleReadOnlyHint 的原因；owner 为 null。 */
  hint: string | null
  roleLabel: string
}

/** 角色 → 只读差异纯函数（不做任何权限门禁，仅控制本面板展示与禁用态；写接口仍由后端鉴权）。 */
export function resolveStatusPermission(role: string | undefined | null): StatusPermission {
  if (role === 'owner') {
    return { canWrite: true, readOnly: false, hint: null, roleLabel: '所有者' }
  }
  if (role === 'editor') {
    // editor 可查看与触发连通测试 / 能力自检，但不可写供应商、路由或策略；
    // 状态条动作均为前往配置修复面，故禁用并给出 owner 口径原因。
    return { canWrite: false, readOnly: true, hint: roleReadOnlyHint.owner, roleLabel: '编辑者' }
  }
  // viewer 与角色未加载（保守按只读）均使用观察者口径。
  return {
    canWrite: false,
    readOnly: true,
    hint: roleReadOnlyHint.writer,
    roleLabel: role === 'viewer' ? '观察者' : '只读成员',
  }
}

const SEVERITY_META: Record<AiIssueSeverity, { label: string; tone: 'red' | 'gamboge' | 'gray' }> = {
  error: { label: '错误', tone: 'red' },
  warning: { label: '警告', tone: 'gamboge' },
  info: { label: '提示', tone: 'gray' },
}

function severityMeta(severity: string): { label: string; tone: 'red' | 'gamboge' | 'gray' } {
  if (severity === 'error' || severity === 'warning' || severity === 'info') {
    return SEVERITY_META[severity]
  }
  return { label: '提示', tone: 'gray' }
}

function SeverityIcon({ severity }: { severity: string }) {
  const className = 'mt-0.5 size-4 shrink-0'
  if (severity === 'error') return <XCircle className={cn(className, 'text-danger')} aria-hidden="true" />
  if (severity === 'warning') return <AlertTriangle className={cn(className, 'text-gamboge-600')} aria-hidden="true" />
  return <Info className={cn(className, 'text-mist-400')} aria-hidden="true" />
}

export interface RepairIssuesProps {
  issues: readonly AiIssue[]
  /** 当前用户角色（me.role）；缺省按保守只读处理。 */
  role?: string
  /** 显式只读覆盖（一般由 role 推导；测试 / 宿主可传入）。 */
  readOnly?: boolean
  /** 点击合法动作时的统一回调（StatusPanel 内部会再做 target→onNavigate 映射）。 */
  onAction?: (issue: AiIssue) => void
  /** 未提供 onAction 时，直接按内部 key 导航。 */
  onNavigate?: (target: AiAccessNavKey) => void
  className?: string
}

/**
 * 问题修复区：排序后的 issue 列表 + 内部动作按钮。
 * 未知 action_target 只渲染文本；本组件任何情况下都不输出 <a href>。
 */
export function RepairIssues({
  issues,
  role,
  readOnly,
  onAction,
  onNavigate,
  className,
}: RepairIssuesProps) {
  const permission = resolveStatusPermission(role)
  const canWrite = readOnly === undefined ? permission.canWrite : !readOnly
  const hint = canWrite ? null : permission.hint ?? roleReadOnlyHint.writer
  const sorted = sortIssuesBySeverity(issues)

  return (
    <div className={cn('mt-3', className)} data-testid="ai-access-repair-issues">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-ink-900">问题修复</h3>
        <span className="text-xs text-mist-500">
          {sorted.length > 0 ? `共 ${sorted.length} 项，按严重程度排序` : '暂无待处理问题'}
        </span>
        {!canWrite && (
          <span data-testid="ai-access-readonly-badge">
            <Badge tone="gray">{permission.roleLabel} · 只读</Badge>
          </span>
        )}
      </div>

      {sorted.length === 0 ? (
        <p
          role="status"
          data-testid="ai-access-issues-empty"
          className="flex items-center gap-2 rounded-lg border border-mist-200 bg-mist-50 px-3 py-2.5 text-sm text-mist-600"
        >
          <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden="true" />
          当前没有需要处理的问题，AI 接入状态正常。
        </p>
      ) : (
        <ul aria-label="AI 接入问题列表" className="space-y-2">
          {sorted.map((issue, index) => {
            const meta = severityMeta(issue.severity)
            const navKey = resolveIssueNavKey(issue.action_target)
            const label = issue.action_label?.trim() || '查看处理建议'
            const hasCallback = typeof onAction === 'function' || (navKey !== null && typeof onNavigate === 'function')
            const itemKey = `${issue.code}-${index}`
            return (
              <li
                key={itemKey}
                data-testid="ai-access-issue-item"
                data-severity={issue.severity}
                className="rounded-lg border border-mist-200 bg-white px-3 py-2.5"
              >
                <div className="flex items-start gap-2.5">
                  <SeverityIcon severity={issue.severity} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      <p className="min-w-0 flex-1 text-sm leading-relaxed text-ink-800">{issue.message}</p>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {navKey !== null && hasCallback ? (
                        <Button
                          type="button"
                          size="sm"
                          variant={issue.severity === 'error' ? 'danger' : 'secondary'}
                          data-testid="ai-access-issue-action"
                          data-nav-key={navKey}
                          disabled={!canWrite}
                          disabledHint={hint ?? undefined}
                          title={!canWrite ? hint ?? undefined : undefined}
                          aria-label={`${label}：${issue.message}`}
                          onClick={() => {
                            if (onAction) {
                              onAction(issue)
                              return
                            }
                            if (navKey && onNavigate) onNavigate(navKey)
                          }}
                        >
                          {label}
                        </Button>
                      ) : (
                        <span
                          data-testid="ai-access-issue-action-text"
                          className="inline-flex items-center rounded-md border border-mist-200 bg-mist-50 px-2.5 py-1 text-xs font-medium text-mist-600"
                        >
                          {label}
                        </span>
                      )}
                      {!canWrite && navKey !== null && hasCallback && (
                        <span className="text-xs text-mist-500" data-testid="ai-access-issue-disabled-reason">
                          {hint}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {!canWrite && (
        <Notice tone="ink" role="note" data-testid="ai-access-readonly-hint" className="mt-2">
          {hint}
          {role === 'editor'
            ? '；编辑者可查看状态并运行连通测试 / 能力自检，但不能修改供应商、路由或策略。'
            : '；观察者仅可查看，密钥、路由与策略由所有者或编辑者维护。'}
        </Notice>
      )}
    </div>
  )
}

export default RepairIssues
