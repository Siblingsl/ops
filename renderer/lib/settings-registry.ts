import { Activity, Bot, Cpu, Gauge, KeyRound, Plug, ScrollText, Shield, ShieldAlert, SlidersHorizontal, Smartphone, Sparkles, Trash2, Users, type LucideIcon } from 'lucide-react'

export type SettingsScope = '个人' | '当前账号' | '工作区' | '此电脑' | '系统'

export interface SettingsEntry {
  path: string
  label: string
  /** 桌面设置窗中的别名；与 label 不同时，设置窗显示桌面名，用户菜单与命令面板显示 web 名。 */
  desktopLabel?: string
  group: string
  scope: SettingsScope
  icon: LucideIcon
  keywords?: string
  /** 主窗口独立工具页：从设置窗跳出后应能回到设置窗（ST-06）。 */
  tool?: boolean
  adminOnly?: boolean
  localPanel?: 'connection' | 'ai' | 'account-device' | 'diagnostics' | 'devices'
  /** 桌面端专属，Web 用户菜单/命令面板不显示。 */
  webHidden?: boolean
  /** Web 专属，桌面设置窗不显示（23 文档第 12 节的跨端可见性边界）。 */
  desktopHidden?: boolean
  /** D-224 软冻结项：不在设置菜单/桌面设置窗/命令面板展示，保留路由供紧急排障深链直达。 */
  frozenHidden?: boolean
}

/**
 * 设置项唯一事实源（GL-02）：用户菜单、桌面设置窗、命令面板三处都从这里取数。
 * 新增设置项只改这一个数组；命名冲突用 `desktopLabel` 覆盖，避免同页不同名。
 * group 只用于桌面设置窗的分组视图；Web 用户菜单仍按 commonSettingsPaths 拆"常用/高级"。
 */
export const settingsEntries: SettingsEntry[] = [
  { path: '/settings/preferences', label: '偏好设置', group: '工作区设置', scope: '个人', icon: SlidersHorizontal, keywords: '写作 快捷键 AI 档位' },
  // DEV-AI27-13（W13）：个人跨对话记忆管理（本人私有）。
  { path: '/settings/memory', label: '个性化 · 记忆', group: '工作区设置', scope: '个人', icon: Sparkles, keywords: '记忆 个性化 候选 确认 偏好' },
  // DEV-AI27-14（W14b）：插件/MCP 连接管理（本人私有）。
  // 保留冻结深链，但宿主必须是主窗口工具页（F01）；tool 让桌面设置宿主让出主窗。
  { path: '/settings/plugins', label: '插件与工具', group: '工作区设置', scope: '个人', icon: Plug, keywords: '插件 MCP 连接 工具 stdio 启用', frozenHidden: true, tool: true },
  { path: '/settings/security', label: '登录与安全', group: '工作区设置', scope: '个人', icon: KeyRound, keywords: '密码 登录' },
  { path: '/settings/accounts', label: '平台账号与凭证', group: '工作区设置', scope: '当前账号', icon: Users, keywords: '公众号 微信公众号 小红书 今日头条 登录 凭证 回填 账号类型 默认形态 常用形态' },
  { path: '/settings/members', label: '成员与邀请', group: '工作区设置', scope: '工作区', icon: Users, keywords: '协作 邀请码 工作区名称' },
  // AI-28（Q1=A，docs/53 §2.4/§4.22）：主标签升级为「AI 接入（模型配置）」并保留旧名「模型配置」；
  // desktopLabel 保留「服务器模型」以兼容桌面设置窗 h1/侧栏与既有 E2E 选择器，旧词全部进入 keywords 保证可搜。
  { path: '/settings/models', label: 'AI 接入（模型配置）', desktopLabel: '服务器模型', group: '工作区设置', scope: '工作区', icon: Cpu, keywords: 'AI 接入 模型配置 模型 供应商 服务器模型 服务器 AI 模型 API 路由 采样 本机 AI 桌面 AI' },
  // D-227：解冻桌面 AI 策略（保留 webHidden），归入「AI 模型」并紧跟「服务器模型」，打通服务器模型与本机客户端 AI 执行位置切换。
  // AI-28（Q1=A）：作为桌面「AI 接入」三页签中的「工作区策略」页签，旧名「桌面 AI 策略」保留为关键词。
  { path: '/settings/desktop-ai', label: '桌面 AI 策略', group: '工作区设置', scope: '工作区', icon: Bot, keywords: 'AI 接入 工作区策略 桌面 AI 策略 本机 AI 客户端 端点 owner 所有者', webHidden: true },
  { path: '/settings/agent', label: '智能体设置', group: '工作区设置', scope: '工作区', icon: Bot, keywords: 'AI 接入 智能体设置 AI 权限 观察者 模型权限' },
  // FN-06 / 38 文档：设置内只读能力清单（不新增一级导航）。
  { path: '/settings/capabilities', label: '智能体能力', group: '工作区设置', scope: '工作区', icon: Bot, keywords: '能力 工具 业务域 可用 权限' },
  // D-224 / OPT-W02：桌面端已放开技能库管理入口；桌面生成与聊天仍使用服务端同一技能规则。
  { path: '/settings/skills', label: '写作技能', group: '工作区设置', scope: '工作区', icon: ScrollText, keywords: '技能 写作方法 指令包 导入 导出 AI 起草' },
  // D-245（B-07 接线）：创作模板库（标签筛选/复制/版本/归因/推荐）。
  { path: '/settings/templates', label: '创作模板库', group: '工作区设置', scope: '工作区', icon: ScrollText, keywords: '模板 标签 复制 版本 推荐' },
  // D-246（UINT-W4/W5）：A-02 数据源导入（千瓜/蝉妈妈/灰豚导出报表 CSV/链接文本）、B-12 组件化排版模板、A-08 竞品分析。
  { path: '/settings/data-sources', label: '数据源导入', group: '工作区设置', scope: '工作区', icon: Activity, keywords: '千瓜 蝉妈妈 灰豚 外部数据 导入 CSV 报表 数据源' },
  { path: '/settings/layout-templates', label: '排版模板', group: '工作区设置', scope: '工作区', icon: ScrollText, keywords: '排版 区块 主题 Token 模板 公众号 HTML 组件化' },
  { path: '/settings/competitors', label: '竞品分析', group: '工作区设置', scope: '工作区', icon: Activity, keywords: '竞品 对标 榜单 对比 趋势 机会 行业分析 快照' },
  { path: '/settings/budget', label: 'AI 用量与成本', group: '工作区设置', scope: '工作区', icon: Gauge, keywords: 'AI 接入 AI 用量 成本 每日 token 上限 调用 费用', webHidden: true },
  { path: '/settings/usage', label: 'AI 用量与成本', desktopLabel: '完整用量报表', group: '数据与工具', scope: '工作区', icon: Gauge, keywords: 'token 每日 上限 费用', tool: true },
  { path: '/settings/quality', label: 'AI 质量看板', group: '数据与工具', scope: '工作区', icon: Activity, keywords: '独立工具', tool: true },
  { path: '/settings/words', label: '敏感词库', group: '工作区设置', scope: '工作区', icon: ShieldAlert, keywords: '自定义词 通用词' },
  { path: '/settings/hot-sources', label: '热点来源', group: '工作区设置', scope: '工作区', icon: Activity, keywords: 'AI 接入 联网搜索 热点来源 RSS 联网 搜索 订阅 搜索源' },
  { path: '/settings/daily', label: '每日推荐设置', group: '工作区设置', scope: '工作区', icon: Activity, keywords: '后台 时间 主推 备选' },
  // D-225：解冻邀请邮件入口（保留 webHidden），归入「团队与工作区」，供 RC-11 小团队邀请邮件使用。
  { path: '/settings/mail', label: '邀请邮件', group: '工作区设置', scope: '工作区', icon: Users, keywords: 'SMTP 邮箱', webHidden: true },
  { path: '/settings/export', label: '数据导出', group: '数据与工具', scope: '工作区', icon: Gauge, keywords: 'CSV Markdown 下载', tool: true },
  { path: '/settings/prompts', label: '提示词模板', desktopLabel: '提示词模板与测试集', group: '数据与工具', scope: '工作区', icon: ScrollText, keywords: '独立工具', tool: true },
  { path: '/settings/logs', label: '操作日志', group: '数据与工具', scope: '工作区', icon: ScrollText, keywords: '独立工具', tool: true },
  { path: '/settings/trash', label: '回收站', group: '数据与工具', scope: '工作区', icon: Trash2, keywords: '独立工具', tool: true },
  { path: '/settings/admin', label: '系统管理', group: '数据与工具', scope: '系统', icon: Shield, keywords: '独立工具', tool: true, adminOnly: true },
  // D-226：解冻热点采集与日志入口（保留 tool + adminOnly，归入「高级与诊断」），供超管在线上启停采集强度、试采与排查日志。
  { path: '/settings/crawl', label: '热点采集与日志', group: '数据与工具', scope: '系统', icon: Activity, keywords: '独立工具', tool: true, adminOnly: true },
  { path: '/settings/local/connection', label: '客户端连接', group: '本机与系统', scope: '此电脑', icon: Activity, keywords: '本机 服务 模式 WSS', localPanel: 'connection', webHidden: true },
  // AI-28（Q1=A）：桌面「AI 接入」三页签中的「此电脑」页签；localPanel:'ai' 与 webHidden 安全/宿主语义不变，
  // 真实三面板（本机模型/能力自检/任务映射）由桌面静态设置窗经 IPC 承载，本条目只负责导航与宿主映射。
  { path: '/settings/local/ai', label: '本机 AI 配置', group: '本机与系统', scope: '此电脑', icon: Cpu, keywords: 'AI 接入 此电脑 本机 AI 配置 本机模型 模型 密钥 代理 能力自检 自检 任务映射 重新认证', localPanel: 'ai', webHidden: true },
  { path: '/settings/local/account-device', label: '账号与设备', group: '本机与系统', scope: '此电脑', icon: Users, keywords: '登录 重新认证 设备 平台 browser', localPanel: 'account-device', webHidden: true },
  { path: '/settings/local/diagnostics', label: '诊断与关于', group: '本机与系统', scope: '此电脑', icon: Activity, keywords: '脱敏 诊断 版本 服务信息 数据占用', localPanel: 'diagnostics', webHidden: true },
  // DEV-DC01-R3（docs/45 §8.3.A）：设置 → 本机客户端 → 手机设备；渲染器面板，桌面端专属。
  { path: '/settings/local/devices', label: '手机设备', group: '本机客户端', scope: '此电脑', icon: Smartphone, keywords: '手机 投屏 Android iPhone 设备 AI 操作 权限 调试', localPanel: 'devices', webHidden: true },
]

/**
 * 保留深链：只在设置窗深链查找中命中，不进入用户菜单、桌面设置导航或命令面板。
 * 这些页面仍由 App.tsx 的主窗口路由保留；桌面宿主命中后以设置窗内嵌页呈现。
 */
export const deepLinkSettingsEntries: SettingsEntry[] = [
  { path: '/settings/feishu', label: '飞书通知', desktopLabel: '飞书机器人', group: '数据与工具', scope: '工作区', icon: Bot, keywords: '飞书 webhook 机器人 通知' },
  { path: '/settings/job-runs', label: '系统任务', group: '数据与工具', scope: '工作区', icon: Activity, keywords: '定时任务 台账 补跑' },
  { path: '/settings/parser-diagnostics', label: '采集诊断', group: '数据与工具', scope: '工作区', icon: Activity, keywords: '采集 失败 配方 诊断' },
]

/** 用户菜单"工作区设置"分组：高频四项；其余进"高级设置"折叠。 */
export const commonSettingsPaths = new Set(['/settings/accounts', '/settings/models', '/settings/members', '/settings/preferences'])

/** Web 用户菜单 / 命令面板可见的条目（不含桌面专属、管理员专属与 D-224 软冻结项）。 */
export const webSettingsEntries = settingsEntries.filter((entry) => !entry.webHidden && !entry.adminOnly && !entry.frozenHidden)

/** 桌面设置窗使用的显示名：有别名用别名，否则用 web 名。 */
export function desktopSettingsLabel(entry: SettingsEntry) {
  return entry.desktopLabel ?? entry.label
}

/** 桌面设置窗导航：5 大常用组 + 1 个折叠高级区（OPT-U04 / docs/43 §4）。 */
export type SettingsGroupName =
  | '账号与平台'
  | 'AI 模型'
  | '写作与风格'
  | '团队与工作区'
  | '本机客户端'
  | '高级与诊断'

/** 桌面设置窗固定渲染顺序：高级区永远最后，代码不依赖 settingsEntries 的书写顺序。 */
export const SETTINGS_GROUP_ORDER: SettingsGroupName[] = [
  '账号与平台', 'AI 模型', '写作与风格', '团队与工作区', '本机客户端', '高级与诊断',
]

/** 折叠高级区：默认收起，仅在用户手动展开、搜索中或当前项位于该组时展开。 */
export const ADVANCED_SETTINGS_GROUP: SettingsGroupName = '高级与诊断'

/**
 * 分组只由这一处映射推导（GL-02）：设置窗渲染与验收脚本共用，28 项全部确定性命中，
 * 不依赖 scope/group 的历史写法。冻结项与系统级工具统一落到高级区兜底。
 */
const SETTINGS_GROUP_BY_PATH: Record<string, SettingsGroupName> = {
  '/settings/accounts': '账号与平台',
  '/settings/security': '账号与平台',
  '/settings/models': 'AI 模型',
  '/settings/desktop-ai': 'AI 模型',
  '/settings/agent': 'AI 模型',
  '/settings/capabilities': 'AI 模型',
  '/settings/budget': 'AI 模型',
  '/settings/preferences': '写作与风格',
  '/settings/skills': '写作与风格',
  '/settings/templates': '写作与风格',
  '/settings/data-sources': '写作与风格',
  '/settings/layout-templates': '写作与风格',
  '/settings/competitors': '写作与风格',
  '/settings/memory': '写作与风格',
  '/settings/words': '写作与风格',
  '/settings/hot-sources': '写作与风格',
  '/settings/daily': '写作与风格',
  '/settings/members': '团队与工作区',
  '/settings/mail': '团队与工作区',
  '/settings/export': '团队与工作区',
  '/settings/trash': '团队与工作区',
  '/settings/logs': ADVANCED_SETTINGS_GROUP,
  '/settings/usage': ADVANCED_SETTINGS_GROUP,
  '/settings/quality': ADVANCED_SETTINGS_GROUP,
  '/settings/prompts': ADVANCED_SETTINGS_GROUP,
  '/settings/admin': ADVANCED_SETTINGS_GROUP,
  '/settings/crawl': ADVANCED_SETTINGS_GROUP,
}

export function settingsGroupOf(entry: SettingsEntry): SettingsGroupName {
  if (entry.scope === '此电脑') return '本机客户端'
  return SETTINGS_GROUP_BY_PATH[entry.path] ?? ADVANCED_SETTINGS_GROUP
}

export function settingsEntryFor(pathname: string): SettingsEntry | undefined {
  const path = pathname.replace(/\/$/, '') || '/'
  if (path === '/settings') return settingsEntries[0]
  // 路径前缀匹配按长度降序，保证 /settings/local/ai 不会先命中 /settings/local。
  // 菜单项优先；未命中再查保留深链，避免深链条目污染三处导航取数。
  return settingsEntries.filter((entry) => path.startsWith(entry.path)).sort((a, b) => b.path.length - a.path.length)[0]
    ?? deepLinkSettingsEntries.filter((entry) => path.startsWith(entry.path)).sort((a, b) => b.path.length - a.path.length)[0]
}

/**
 * AI-28（Q1=A，docs/53 §2.4 桌面三页签宿主）：桌面设置窗「AI 接入」导航组的三个页签。
 * 三个旧路由全部保留可达，不做重定向、不丢查询参数；DesktopAiTabs 按 pathname 高亮当前页签。
 * 注意：「此电脑」(/settings/local/ai) 的本机模型/能力自检/任务映射三面板由桌面静态设置窗
 * （desktop/public/settings）经 opsDesktopSettings IPC 承载，渲染器内仅宿主占位，映射不得删除。
 */
export interface AiAccessTab {
  key: 'server' | 'local' | 'policy'
  label: string
  path: string
  testid: string
  /** 命中当前页签的路径前缀（精确或前缀段匹配，避免 /settings/local/ai-x 误命中）。 */
  matchPrefixes: string[]
}

export const aiAccessTabs: AiAccessTab[] = [
  { key: 'server', label: '服务器', path: '/settings/models', testid: 'ai-access-tab-server', matchPrefixes: ['/settings/models'] },
  { key: 'local', label: '此电脑', path: '/settings/local/ai', testid: 'ai-access-tab-local', matchPrefixes: ['/settings/local/ai'] },
  { key: 'policy', label: '工作区策略', path: '/settings/desktop-ai', testid: 'ai-access-tab-policy', matchPrefixes: ['/settings/desktop-ai'] },
]

/** 按 pathname（不含 query/hash）解析当前 AI 接入页签；非三页签路由返回 undefined。 */
export function aiAccessTabForPath(pathname: string): AiAccessTab | undefined {
  const path = pathname.replace(/\/$/, '') || '/'
  return aiAccessTabs.find((tab) => tab.matchPrefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)))
}

/** 命令面板用的 (路径, 名称) 列表；管理员项由调用方按角色追加。 */
export function commandPaletteSettings(): { to: string; label: string }[] {
  return webSettingsEntries.map((entry) => ({ to: entry.path, label: entry.label }))
}

export function currentAccountSettingsPath(accountId?: string | null) {
  return accountId ? `/settings/accounts?id=${encodeURIComponent(accountId)}` : '/settings/accounts'
}
