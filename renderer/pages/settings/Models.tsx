// AI-20（B01 纯拆分，零行为变化）：Models 页主体已搬至 ./ai-access/AiAccessPage。
// 本文件仅保留默认导出薄壳，兼容 App.tsx 与 layout/DesktopSettingsContent.tsx 的 lazy import 及 /settings/models 路由；
// 后续 AI-27 装配只允许写 ai-access/AiAccessPage.tsx（见 docs/53 §2.4 L3 锁链）。
export { default } from './ai-access/AiAccessPage'
