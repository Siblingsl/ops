// 平台中文名与元数据纯查表模块（docs/48 §3.3、§20.13）。
// 纯常量与纯函数，不 import main/* 或 platform-login-runtime，避免循环依赖。

export const PLATFORM_LABELS: Readonly<Record<string, string>> = Object.freeze({
  wechat_mp: '公众号',
  xhs: '小红书',
  toutiao: '今日头条',
  bilibili: '哔哩哔哩',
  wechat_channels: '微信视频号',
});

// 依据 docs/48 §21.3 拍板结果 Q-TP-01=A（D-261）与 docs/90：头条只开浏览器会话连接与桌面填单存草稿，
// 不开启后台作品/指标采集，故 PLATFORM_COLLECT_SUPPORTED 不含头条；若后续拍板改为 B 再补入。
export const PLATFORM_COLLECT_SUPPORTED: ReadonlySet<string> = new Set<string>([
  'xhs',
  'wechat_mp',
  'bilibili',
  'wechat_channels',
]);

// 5 个支持 browser_session 扫码/浏览器会话登录的平台（docs/48 §3.3、§12.2）。
export const SUPPORTED_DESKTOP_LOGIN_KEYS: ReadonlySet<string> = new Set<string>([
  'wechat_mp',
  'xhs',
  'toutiao',
  'bilibili',
  'wechat_channels',
]);

// 未知 key（含原型链属性名）统一返回兜底文案，绝不返回 undefined。
export function platformLabelOf(platform: string): string {
  if (typeof platform === 'string' && Object.prototype.hasOwnProperty.call(PLATFORM_LABELS, platform)) {
    return PLATFORM_LABELS[platform];
  }
  return '平台';
}
