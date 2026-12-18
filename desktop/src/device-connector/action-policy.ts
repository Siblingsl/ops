/**
 * 设备动作平台策略（docs/45 §5.3 `device_action_not_supported`、§6.2 key 表）。
 *
 * 服务端按 grant 平台判定并拒绝；桌面桥（人工控制条）与命令执行器在发 WS 前做同一层判定，
 * 避免 iOS 不支持的动作被静默返回 ok 却在设备侧无效（DEV-DC06 D-2）。
 */

import type { DevicePlatform } from './types';

/** 桌面端已知的 iOS 不支持动作：仅 rotate（§6.2「iPhone 不支持 rotate」）。 */
export function unsupportedDeviceActionMessage(platform: DevicePlatform, action: unknown): string | null {
  if (platform !== 'ios' || !action || typeof action !== 'object') return null;
  const candidate = action as { type?: unknown; name?: unknown };
  if (candidate.type === 'key' && candidate.name === 'rotate') {
    return '这台手机不支持该操作（例如 iPhone 不支持程序化旋转）。';
  }
  return null;
}