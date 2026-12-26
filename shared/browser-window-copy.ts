/**
 * shared/browser-window-copy.ts
 *
 * AI 浏览器窗口域用户可见中文文案单一事实源（BW-02，docs/50 §12.6、§14.1）。
 * 规则：
 * - 键名一律小写蛇形；值一律中文，仅允许协议/产品专名（MCP、CDP、TOTP、OPS、
 *   Claude Code、Codex、Antigravity、Playwright、Cookie 等）以英文原样出现；
 * - 本文件只导出常量与纯格式化函数，不得有运行时副作用或 Node 专属导入；
 * - 服务端错误码→中文映射见 WINDOW_ERROR_COPY（docs/50 §6.4/§6.4.1）。
 *
 * 注意：renderer/pages/settings/Admin.tsx 的 AGENT_FEATURE_LABELS 因超管页
 * 静态守卫要求内联中文 label/hint/reason；本文件的 WINDOW_FEATURE_COPY 供
 * 后续设置中心「智能体安全」面板（BW-42/BW-57）与窗口 UI 复用，文案保持一致。
 */

import type {
  ControlState,
  GateLevel,
  ProxyIpType,
  SandboxStatus,
  WindowCommandState,
  WindowErrorCode,
  WindowFeatureKey,
} from './browser-window'

/** 窗口条 / 空态 / 按钮 / 确认弹窗 / 标签 / aria 文案（docs/50 §12.6 全表）。 */
export const WINDOW_COPY = {
  // 窗口条新建与空态
  new_window: '新建窗口',
  window_empty: '还没有窗口，点击『新建窗口』开始',
  window_strip_aria: '浏览器窗口列表',
  window_chip_aria: '窗口 {ordinal} {name}，状态：{status}',

  // 引擎徽标与内核不可用
  engine_badge_session: '会话级（非内核指纹）',
  engine_badge_session_tooltip: '当前使用应用内会话隔离，不具备内核级指纹控制',
  kernel_unavailable_prefix: '沙盒内核不可用：',
  kernel_unavailable_suffix: '。可仅查看页面，或前往 设置 → OPS 沙盒内核 修复',
  kernel_fix_action: '前往修复内核',
  kernel_use_session_fallback: '改用会话级窗口',

  // 代理标签
  proxy_none: '未配置代理',
  proxy_label_template: '代理 {label} · {ip_type} · 纯净度 {score}',
  proxy_check_failed_block: '代理检测失败，已阻止启动',
  proxy_checking: '检测中…',
  proxy_check_passed_template: '检测通过：{exit_ip} · {country} · 纯净度 {score}',
  proxy_check_failed_template: '检测失败：{error}',
  proxy_detect_action: '检测代理',

  // 接管 / 交还
  takeover_button: '接管窗口',
  handback_button: '交还 AI',
  takeover_paused: 'AI 已暂停，正在由你操作',
  handback_done: '已交还 AI，AI 将先观察页面再继续',
  takeover_reason: '需要你完成验证/登录/支付确认后点『交还 AI』',
  takeover_card_title_template: '{label} 需要你操作',
  takeover_card_aria: '窗口接管提示',
  takeover_view_hint: '查看提示',
  takeover_abort_run: '中止任务',
  takeover_confirm_handback: '我已完成并交还 AI',

  // 步骤进行中
  step_opening_template: '正在窗口 #{ordinal} 打开…',
  step_filling_template: '正在窗口 #{ordinal} 填写表单…',
  step_waiting_confirm_template: '窗口 #{ordinal} 等待你确认',
  step_running_default_template: '正在窗口 #{ordinal} 执行操作…',

  // 查看详情
  view_detail: '查看详情',
  view_in_browser: '在浏览器中查看',

  // 窗口记忆
  memory_title: '窗口记忆',
  memory_persona: '角色与说话风格',
  memory_sop: '操作手册',
  memory_facts: '已知事实',
  memory_recent: '最近任务',
  memory_save: '保存',
  memory_cancel: '取消',
  memory_reset_default: '恢复默认',
  memory_context_hint: '窗口记忆只在该窗口被 @ 或本轮触碰时注入；不写入个人记忆，不跨窗口共享。',
  memory_saved_toast: '窗口记忆已保存',
  memory_conflict_toast: '记忆已被其他人更新，请刷新后再编辑',

  // 批量批准（开关 A）
  manifest_approve_list_template: '批准已列 {count} 项（清单已列）',
  manifest_confirm_approve: '确认批准',
  manifest_view_items_template: '查看这 {count} 项',
  manifest_revoke: '撤销',
  manifest_hint_template: '仅限以上列出的 {count} 项，不包含其它操作',
  manifest_expired: '清单已过期，请重新选择',
  manifest_consumed: '清单已使用，不能重复批准',
  manifest_revoked: '清单已撤销',
  manifest_empty: '请先勾选需要批准的窗口操作卡',
  trust_grant: '开启 15 分钟会话信任',
  trust_revoke: '撤销会话信任',
  trust_active_template: '本窗口会话信任剩余 {seconds} 秒',
  trust_scope_hint: '会话信任仅覆盖同类窗口的低风险可逆操作，不含凭据填写与外部发布。',

  // 外部发布（开关 B）
  publish_approve: '批准发布',
  publish_target: '发布对象',
  publish_content: '发布内容',
  publish_result: '执行后结果',
  publish_finished: '我已完成发布',
  publish_not_published: '尚未发布',
  publish_unknown_title: '结果未知，请人工核实',
  publish_handoff_title: '请由你本人完成发布',
  publish_handoff_hint: '请由你本人打开窗口完成发布，完成后点『已完成』',
  publish_unknown_retry: '结果未知，未自动重试',
  publish_unknown_verify: '请打开窗口确认后选择『我已完成发布』或『尚未发布』',
  publish_reobserve: '重新观察并核实',
  publish_mark_published: '标记为已发布',
  publish_external_badge: '外部发布',
  publish_scheduled_forbidden: '定时与后台任务不允许执行外部发布',

  // 清空数据确认（桌面主进程原生确认框）
  clear_data_confirm_template:
    '将清空此窗口的全部数据（Cookie、登录态、本地存储），且不可恢复。请输入窗口名称确认：{name}',
  clear_data_button: '清空数据',
  clear_data_running_blocked: '窗口运行中，请先停止后再清空数据',

  // 翻译
  translate_page: '翻译此页',
  show_original: '显示原文',
  translate_to_template: '翻译成{lang}',
  translate_failed: '翻译失败，已显示原文',
  translating: '翻译中…',
  translate_proxy_blocked: '翻译代理通道建立失败，已阻止翻译直连外发',
  translate_not_configured: '尚未配置翻译引擎，可在窗口设置中配置',

  // MCP 外部接管
  mcp_feature_title: '外部 AI 接管（MCP）',
  mcp_feature_hint:
    '仅本机可用；开启后 Claude Code / Codex / Antigravity / Playwright 可按令牌列出的窗口与工具操作本机窗口',
  mcp_disconnect_all: '断开全部连接',
  mcp_new_token: '新建令牌',
  mcp_token_once_hint: '明文令牌仅在本次创建时显示，请立即复制并妥善保存；关闭后无法再次查看。',
  mcp_token_copy: '复制令牌',
  mcp_token_revoke: '撤销令牌',
  mcp_token_prefix_label: '令牌前缀',
  mcp_toolset_readonly: '只读',
  mcp_toolset_readwrite: '读写',
  mcp_allow_evaluate: '允许在隔离世界执行只读脚本（仅读写令牌，需二次确认）',
  mcp_active_sessions: '活跃会话',
  mcp_recent_calls: '最近调用',
  mcp_audit_empty: '暂无 MCP 调用记录',

  // CDP 暴露
  cdp_expose_button: '暴露受控 CDP（30 分钟）',
  cdp_disconnect_button: '断开 CDP',
  cdp_hint: '仅在本机回环端口可用，到期自动关闭',
  cdp_external_controlling: '外部接管中',
  cdp_agent_mutex_hint: '窗口正由 AI 控制，请先接管或停止 AI 后再暴露 CDP',
  cdp_countdown_template: 'CDP 暴露将于 {seconds} 秒后自动关闭',

  // 五开关二次确认
  feature_ack_checkbox: '我了解影响范围与审计',
  feature_confirm_title: '确认调整智能体安全开关',
  feature_enable_confirm: '确认开启',
  feature_disable_confirm: '确认关闭',
  feature_owner_only: '仅工作区 owner/admin 可切换',

  // 通用
  common_save: '保存',
  common_cancel: '取消',
  common_confirm: '确认',
  common_close: '关闭',
  common_retry: '重试',
  common_open_settings: '打开设置',
  common_loading: '加载中…',
  common_empty: '暂无内容',
  common_aria_close: '关闭',
  common_aria_refresh: '刷新',
  window_matrix_aria: '窗口监视矩阵',
  live_view_disconnected: '画面已断开，重连中',
  live_view_aria: '窗口实时画面',
  status_dot_aria_template: '状态：{status}',
} as const

/** 五开关中文 label/hint/reason（docs/50 §14.1 原文口径；Admin 页内联同名文案）。 */
export const WINDOW_FEATURE_COPY: Record<
  WindowFeatureKey,
  { label: string; hint: string; reason: string }
> = {
  agent_window_browser_enabled: {
    label: 'AI 浏览器窗口',
    hint: '启用独立沙盒多窗口、窗口条与 @窗口 引用；关闭时保持现有单视口界面。',
    reason: '窗口层总开关默认关闭；窗口条与沙盒界面随浏览器窗口能力上线，开启后需桌面端与沙盒内核配合。',
  },
  agent_window_batch_approve: {
    label: '窗口清单批量批准（开关 A）',
    hint: '允许你对显式列出的多张窗口操作卡一次批准，或对单个窗口开启 15 分钟会话信任。不包含『全部批准/全选』；不放开普通作品批量写入。',
    reason: 'D-263 红线开关，默认关闭；仅 owner/admin 可开启，需二次确认与审计；清单与会话信任界面随审批能力上线。',
  },
  agent_window_external_publish: {
    label: '窗口外部发布（开关 B）',
    hint: '允许 AI 在浏览器窗口点击发布/提交/发送等最终动作，但每次仍必须你确认；定时与后台任务永不适用。',
    reason: 'D-263 红线开关，默认关闭；定时、例行与无人值守后台永不执行外部发布，关闭时外部发布转为人工交接卡。',
  },
  agent_browser_mcp_gateway: {
    label: '外部 AI 接管（MCP）',
    hint: WINDOW_COPY.mcp_feature_hint,
    reason: 'MCP 网关与设置面板在后续任务上线；仅监听本机回环，令牌明文仅创建时展示一次，审计只记前缀。',
  },
  agent_window_cdp_expose: {
    label: '受控 CDP 暴露',
    hint: '仅在本机回环端口可用，到期自动关闭；单窗口临时暴露 30 分钟，可立即断开。',
    reason: 'CDP 暴露面板在后续任务上线；默认关闭，仅允许单窗口临时暴露，且与 AI 控制互斥。',
  },
}

/** 沙盒进程状态中文标签（docs/50 §12.7 状态点）。 */
export const WINDOW_SANDBOX_STATUS_COPY: Record<SandboxStatus, string> = {
  stopped: '已停止',
  starting: '启动中',
  running: '运行中',
  hibernated: '已休眠',
  error: '异常',
}

/** 控制权状态中文标签。 */
export const WINDOW_CONTROL_STATE_COPY: Record<ControlState, string> = {
  idle: '空闲',
  agent_controlled: 'AI 操作中',
  awaiting_takeover: '等待接管',
  user_controlled: '你已接管',
}

/** 命令账本状态中文标签（docs/50 §5.5）。 */
export const WINDOW_COMMAND_STATE_COPY: Record<WindowCommandState, string> = {
  queued: '排队中',
  claimed: '已领取',
  running: '执行中',
  succeeded: '已成功',
  failed: '已失败',
  rejected: '已拒绝',
  cancelled: '已取消',
  expired: '已过期',
  unknown_outcome: '结果未知',
}

/** 闸门级别中文标签与说明（docs/50 §7.6）。 */
export const WINDOW_GATE_LEVEL_COPY: Record<GateLevel, { label: string; hint: string }> = {
  L0: { label: '只读观察', hint: '快照、截图、列表等不改变页面的操作' },
  L1: { label: '可逆写入', hint: '填表、切换页签、滚动等可撤销的本地操作' },
  L2: { label: '高风险本地操作', hint: '提交、停止窗口、改代理、自动填表、TOTP 等，需逐张确认' },
  L2_CRED: { label: '凭据操作', hint: '账号密码与验证码填写，不可会话信任，需逐张确认' },
  L3: { label: '外部发布', hint: '发布/提交/发送等最终外部动作，默认转人工交接' },
  HUMAN_HANDOFF: { label: '人工交接', hint: '由你本人在窗口中完成后再回报结果' },
}

/** 代理出口类型中文标签（docs/50 §11.3，启发式判定）。 */
export const WINDOW_PROXY_IP_TYPE_COPY: Record<ProxyIpType, string> = {
  residential: '住宅',
  residential_isp: '住宅 ISP',
  mobile: '移动网络',
  datacenter: '数据中心',
}

/** 错误码 → 中文映射（docs/50 §6.4 与 §6.4.1；键为机器码，值为用户可见中文）。 */
export const WINDOW_ERROR_COPY: Record<WindowErrorCode, string> = {
  // §6.4 HTTP/API
  window_ref_invalid: '窗口引用无效：包含不存在、已删除或无权访问的窗口',
  window_engine_unsupported: '当前窗口为会话级引擎，不支持该沙盒能力',
  window_params_invalid: '窗口操作参数不合法，或包含被禁止的脚本/调试字段',
  fingerprint_geo_mismatch: '指纹时区、语言与代理出口国家不一致，请先对齐后再启动',
  window_feature_disabled: '对应能力开关尚未开启，或当前工作区未授权使用',
  window_role_forbidden: '仅工作区 owner/admin 可执行该操作',
  window_memory_conflict: '窗口记忆已被更新，请刷新后基于最新内容再编辑',
  window_not_stopped: '窗口运行中，请先停止后再修改指纹、代理或清空数据',
  window_busy_in_run: '窗口正在执行任务，请等待当前任务结束后再删除',
  window_epoch_stale: '窗口状态已变化（已接管、重启或停止），旧指令已被拒绝',
  window_manifest_mismatch: '批准清单内容与提交时不一致，已整单拒绝',
  window_manifest_expired: '批准清单已过期，请重新勾选并确认',
  window_manifest_consumed: '批准清单已使用，不能重复消费',
  window_manifest_revoked: '批准清单已被撤销',
  window_trust_revoked: '会话信任已撤销，请重新逐张确认',
  observation_stale: '页面观察已失效，请重新获取快照后再操作',
  window_limit_reached: '活跃窗口数量已达上限，请先关闭或删除部分窗口',
  window_manifest_too_large: '批准清单最多 20 项，有效期最长 15 分钟',
  window_awaiting_takeover: '窗口正在等待你接管，请先完成操作并交还 AI',
  window_worker_unavailable: '桌面端不在线或沙盒内核不可用，请检查桌面客户端与内核安装',
  // §6.4.1 命令/工具结果
  window_not_found: '窗口不存在、已删除或不属于当前工作区',
  window_run_cancelled: '任务已取消，窗口指令被终止',
  backend_unsupported: '该功能需要沙盒内核，会话级窗口仅支持只读查看',
  gate_downgrade_rejected: '该动作不能自动执行，已转为逐张确认或人工交接',
  external_publish_scheduled_forbidden: '定时、例行或后台任务不允许执行外部发布',
  external_publish_disabled: '外部发布开关未开启，已转为人工交接',
  needs_user_approval: '该操作需要你在确认卡中批准后才能继续',
  approval_expired: '确认已过期，请重新发起',
  approval_revoked: '确认已被撤销',
  approval_consumed: '确认已使用，不能重复执行',
  window_manifest_hash_mismatch: '清单指纹校验失败：动作集合可能被替换或追加',
  ref_invalid: '元素引用格式错误或不属于当前窗口/本轮任务',
  element_not_found: '目标元素已消失，请重新观察页面',
  element_obscured: '目标元素被遮挡，无法点击',
  element_disabled: '目标元素当前不可用（禁用状态）',
  selector_timeout: '等待元素超时，请查看当前页面状态',
  wait_timeout: '等待页面条件超时，请确认页面是否正常加载',
  target_outside_viewport: '目标不在可视区域内，请先滚动到可见位置',
  navigation_timeout: '页面加载超时，当前地址与状态已返回',
  url_scheme_blocked: '仅允许访问 http/https 页面，该协议已被拦截',
  page_crashed: '窗口页面崩溃，请重启该窗口',
  launch_timeout: '窗口启动超时（未在限定时间内出现调试端口）',
  launch_failed: '窗口启动失败，请查看诊断信息后重试',
  profile_in_use: '该窗口配置目录已被占用，请关闭残留窗口进程后重试',
  kernel_unavailable: '沙盒内核未安装或不可用，可仅查看页面或前往修复',
  kernel_integrity_failed: '沙盒内核校验失败（哈希或签名不符），请重新安装',
  kernel_version_mismatch: '沙盒内核版本低于要求，请更新内核',
  proxy_unreachable: '代理无法连接，请检查代理地址与网络',
  proxy_auth_failed: '代理认证失败，请检查用户名与密码',
  proxy_protocol_unsupported: '不支持的代理协议，仅支持 http/https/socks5',
  proxy_exit_unknown: '代理连接状态无法确认，已断开以避免直连泄露',
  proxy_check_failed: '代理检测失败或超时，未自动更改代理配置',
  proxy_exit_geo_warn: '代理出口国家与指纹设置不一致，建议对齐后再启动',
  fingerprint_platform_mismatch: '指纹模板操作系统与当前宿主平台不一致',
  credential_missing: '该窗口或网站尚未保存凭据，请手动填写',
  credential_origin_mismatch: '凭据绑定网站与当前页面不一致，已拒绝自动填表',
  totp_unavailable: '未配置 TOTP 验证码秘钥，需要人工输入',
  totp_invalid: 'TOTP 验证码无效或时间偏差过大，请人工输入',
  need_human_takeover: '遇到验证码、风控、扫码或支付确认，需要你接管窗口',
  takeover_denied: '窗口尚未接管，不能进行人工输入',
  handback_required: '请先交还 AI，再继续自动操作',
  last_tab_cannot_close: '至少需要保留一个页签，不能关闭最后一个页签',
  tab_limit_reached: '单窗口页签数量已达上限（默认 16 个）',
  file_chooser_blocked: '文件选择被安全策略阻止，请先为上传操作选择文件',
  upload_ticket_expired: '上传文件票据已过期，请重新选择文件',
  download_blocked: '该下载类型被安全策略阻止',
  download_too_large: '下载文件超过大小上限（默认 200MB）',
  policy_denied: '页面权限请求被默认拒绝（如摄像头、麦克风、通知或位置）',
  translate_token_mismatch: '翻译令牌与窗口不匹配，已拒绝该翻译请求',
  translate_proxy_failed: '翻译代理通道失败，已阻止直连外发',
  translate_all_engines_failed: '所有翻译通道均暂不可用，已显示原文',
  translate_not_configured: '尚未配置翻译引擎，请在窗口设置中配置',
  mcp_unauthorized: 'MCP 令牌无效、过期或已被撤销',
  mcp_tool_not_allowed: '该工具不在当前令牌的授权工具集内',
  mcp_window_not_allowed: '该窗口不在当前令牌的显式授权清单内',
  cdp_not_exposed: '该窗口未开启受控 CDP 暴露或暴露已到期',
  mcp_rate_limited: 'MCP 调用过于频繁，已触发限速，请稍后再试',
  clear_data_failed: '清空数据失败，文件可能被占用，请关闭相关程序后重试',
  internal_error: '服务内部错误，已脱敏记录，请稍后重试或联系管理员',
}

/** 错误码 → 中文文案的安全取值（未知码回退通用中文，不直出英文机器码给用户）。 */
export function windowErrorCopy(code: string | undefined | null): string {
  if (code && Object.prototype.hasOwnProperty.call(WINDOW_ERROR_COPY, code)) {
    return WINDOW_ERROR_COPY[code as WindowErrorCode]
  }
  return WINDOW_ERROR_COPY.internal_error
}

/** 代理标签格式化（docs/50 §12.6：代理 US-Res-01 · 住宅 · 纯净度 86）。 */
export function formatProxyLabel(input: {
  label: string
  ipType?: ProxyIpType | null
  purityScore?: number | null
}): string {
  const typeLabel = input.ipType ? WINDOW_PROXY_IP_TYPE_COPY[input.ipType] : '未知类型'
  const score = typeof input.purityScore === 'number' ? ` · 纯净度 ${input.purityScore}` : ''
  return `代理 ${input.label || '未命名代理'} · ${typeLabel}${score}`
}

/** 窗口引用显示标签（#N 名称；ordinal 缺失时仅显示名称）。 */
export function formatWindowLabel(ordinal: number | undefined | null, name: string): string {
  return ordinal ? `#${ordinal} ${name}` : name
}
