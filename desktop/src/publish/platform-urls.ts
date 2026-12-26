// REF41 P8：生产平台创作页地址。发布执行器把同一个地址同时用于页面导航与 F5
// 策略检查，避免适配器、页面端口和策略白名单各自维护一份容易漂移的常量。
// OPT-E01：小红书地址由 RulePack 提供，默认值等于原实测常量。
import { getXhsRulePack } from '../platforms/rules/loader';

export const PLATFORM_PUBLISH_URLS: Readonly<Record<string, string>> = Object.freeze({
  xhs: getXhsRulePack().urls.publish,
  toutiao: 'https://mp.toutiao.com/profile_v4/graphic/publish',
  // 字面量而非 import ./bilibili，避免与 publish/bilibili.ts 形成循环依赖。
  bilibili: 'https://member.bilibili.com/platform/upload/video/frame?page_from=creative_home_top_upload',
  // 视频号 SPA 直进 create 会跳回首页，先导航列表页再由页面流程点「发表视频」（§9.6）。
  wechat_channels: 'https://channels.weixin.qq.com/platform/post/list'
});

export function platformPublishUrl(platform: string): string | undefined {
  return PLATFORM_PUBLISH_URLS[platform];
}
