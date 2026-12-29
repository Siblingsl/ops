// AI-20 纯拆分：Models.tsx 共享视图类型（仅搬移，不改语义）。

export interface DesktopPolicyState {
  global_enabled: boolean
  policy: {
    workspace_id: string
    enabled: boolean
    allow_member_endpoints: boolean
    authorization_revision: number
  }
}

// DEV-U101（12 文档）：供应商能力自检结果。
export interface SelfTestProbe { key: string; label: string; ok: boolean; skipped: boolean; latency_ms: number; detail: string }
export interface SelfTestResult {
  model: string; summary: string; ok: boolean; results: SelfTestProbe[]
  chat_ok?: boolean; tools_ok?: boolean; vision_ok?: boolean; core_ok?: boolean
}

// DEV-UX01（D-052 第 1 条）：快速配置按用途分配的角色槽位。
export type QuickRole = 'default' | 'tier_economy' | 'tier_quality' | 'metric_screenshot'

// OPT-A01：三槽位（主写作 / 轻量辅助 / 视觉识图）的选择状态。
export type SlotKey = 'main' | 'light' | 'vision'
export interface SlotPick { provider_id: string; model: string }
