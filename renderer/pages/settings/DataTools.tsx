import { ArrowUpRight, Download, Flame, Gauge, ListChecks, ScrollText, Shield, Stethoscope, Trash2, Wrench, type LucideIcon } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useMe } from '@/lib/session'

type Tool = {
  key: string
  title: string
  path: string
  description: string
  role: string
  tags: string[]
  icon: LucideIcon
  adminOnly?: boolean
}

const TOOLS: Tool[] = [
  {
    key: 'usage',
    title: '完整用量报表',
    path: '/settings/usage',
    description: '按 token、任务、模型和账号查看调用与费用，包含智能体成本。',
    role: '全员只读',
    tags: ['用量与费用', '智能体成本', '质量'],
    icon: Gauge,
  },
  {
    key: 'quality',
    title: 'AI 质量看板',
    path: '/settings/quality',
    description: '查看任务效果、提示词回归与批量重放结果。',
    role: '查看只读 · owner',
    tags: ['效果统计', '提示词回归', '批量重放'],
    icon: ListChecks,
  },
  {
    key: 'export',
    title: '数据导出',
    path: '/settings/export',
    description: '导出作品、素材或复盘结果；敏感会话会先要求确认登录密码。',
    role: '可导出',
    tags: ['作品 CSV', '素材 CSV', '复盘 Markdown'],
    icon: Download,
  },
  {
    key: 'prompts',
    title: '提示词模板与测试集',
    path: '/settings/prompts',
    description: '编辑任务指令并生成新版本；系统规则始终生效。',
    role: 'owner / editor',
    tags: ['任务模板', '版本', '测试集'],
    icon: ScrollText,
  },
  {
    key: 'logs',
    title: '操作日志',
    path: '/settings/logs',
    description: '查看登录、凭证、推送和检查等操作留痕，不包含密钥与正文。',
    role: '全员只读',
    tags: ['操作类型过滤', '游标加载', '只读'],
    icon: ScrollText,
  },
  {
    key: 'trash',
    title: '回收站',
    path: '/settings/trash',
    description: '删除内容保留 30 天，可恢复，也可逐项彻底删除。',
    role: 'owner / editor',
    tags: ['恢复', '彻底删除', '30 天'],
    icon: Trash2,
  },
  {
    key: 'admin',
    title: '系统管理',
    path: '/settings/admin',
    description: '全站用户、工作区、全局开关、能力开关与熔断治理。',
    role: '仅 owner',
    tags: ['全站治理', '熔断', '审计'],
    icon: Shield,
    adminOnly: true,
  },
  {
    key: 'crawl',
    title: '热点采集与日志',
    path: '/settings/crawl',
    description: '查看采集强度、平台读取、来源限额与采集日志。',
    role: 'owner',
    tags: ['来源限额', '平台读取', '采集日志'],
    icon: Flame,
    adminOnly: true,
  },
]

const RETAINED = [
  { key: 'feishu', title: '飞书机器人', description: '机器人、Webhook、事件订阅与会话绑定', path: '/settings/feishu' },
  { key: 'job-runs', title: '系统任务', description: '最近执行、立即补跑与告警规则', path: '/settings/job-runs' },
  { key: 'parser-diagnostics', title: '采集诊断', description: '失败 Top 字段与配方建议', path: '/settings/parser-diagnostics' },
]

export default function DataTools() {
  const navigate = useNavigate()
  const { data: me } = useMe()
  const tools = TOOLS.filter((tool) => !tool.adminOnly || me?.is_system_admin)
  return (
    <div className="animate-fade-in" data-testid="settings-tool-catalog">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[12px] font-medium text-mist-500">工作区 · 独立工具</div>
          <h2 className="mt-1 text-[22px] font-semibold leading-tight text-ink-800">数据与工具</h2>
          <p className="mt-1.5 max-w-[620px] text-[12.5px] leading-relaxed text-mist-500">
            独立工具页集中在主窗口打开；这里只负责入口、权限提示和一句话能力说明。
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          <span className="rounded-full bg-mist-100 px-2.5 py-1 text-[11px] text-mist-600">{tools.length} 个已注册工具</span>
          <span className="rounded-full bg-mist-100 px-2.5 py-1 text-[11px] text-mist-600">3 个保留深链</span>
        </div>
      </div>

      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-ink-700">已注册工具</h3>
        <span className="text-[11px] text-mist-400">点击卡片在主窗口打开</span>
      </div>
      <div className="desktop-tool-grid" data-testid="settings-tool-grid">
        {tools.map((tool) => {
          const Icon = tool.icon
          return (
            <button
              key={tool.key}
              type="button"
              data-testid={`settings-tool-card-${tool.key}`}
              className="desktop-tool-card"
              onClick={() => navigate(tool.path)}
              title={`打开${tool.title}`}
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <span className="desktop-tool-card-icon"><Icon aria-hidden="true" /></span>
                <span className="shrink-0 rounded-full bg-mist-50 px-2 py-0.5 text-[10.5px] text-mist-500">{tool.role}</span>
              </div>
              <div className="mt-3 min-w-0">
                <div className="break-words text-[14px] font-semibold leading-snug text-ink-800">{tool.title}</div>
                <p className="mt-1 break-words text-[11.5px] leading-relaxed text-mist-500">{tool.description}</p>
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                {tool.tags.map((tag) => <span key={tag} className="rounded-md bg-mist-50 px-1.5 py-0.5 text-[10.5px] text-mist-500">{tag}</span>)}
              </div>
              <div className="mt-3 flex items-center gap-1 text-[11.5px] font-medium text-ops-accent">
                打开完整工具 <ArrowUpRight aria-hidden="true" className="size-3.5" />
              </div>
            </button>
          )
        })}
      </div>

      <section className="mt-5 rounded-[12px] border border-mist-200 bg-white p-4" aria-labelledby="settings-retained-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 id="settings-retained-title" className="text-[13px] font-semibold text-ink-700">保留入口与冻结路由</h3>
            <p className="mt-1 text-[11.5px] text-mist-500">深链不进入六组导航；权限仍由原页面和服务端判定。</p>
          </div>
          <Stethoscope aria-hidden="true" className="size-4 text-mist-400" />
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {RETAINED.map((item) => (
            <button key={item.key} type="button" className="desktop-retained-card" onClick={() => navigate(item.path)}>
              <span className="flex min-w-0 items-center justify-between gap-2">
                <span className="truncate text-[12px] font-medium text-ink-700">{item.title}</span>
                <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-mist-400" />
              </span>
              <span className="mt-1 block break-words text-[11px] leading-relaxed text-mist-500">{item.description}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 flex items-start gap-1.5 border-t border-mist-100 pt-3 text-[11px] leading-relaxed text-mist-400">
          <Wrench aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          插件与工具保持冻结：只保留 /settings/plugins 路由，不恢复导航，不新增插件市场或批量入口。
        </p>
      </section>
    </div>
  )
}
