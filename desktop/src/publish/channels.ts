// C-05（UC-05-1~3）：微信视频号桌面发布适配器。
//
// 红线（与小红书同一套风控口径）：OPS 只允许填写内容并保存草稿，绝不代点发布。
//   * saveDraftAfterReadback=true：回读一致后只点“存为草稿”；
//   * 任何 submit 意图（含旧任务、非 filled、已 submitted）在适配器层直接拒绝，
//     错误码 direct_submit_not_supported；服务端第三层由 wechat_channels.go 兜底；
//   * 不代点发布、不批量执行、不提供“全部发表”入口。

import { createDesktopPublishAdapter } from './adapter';
import { PublishExecutorError } from './errors';
import {
  getChannelsRulePack,
  type ChannelsRulePack,
  type ChannelsRulePackLoadOptions
} from '../platforms/rules/channels-loader';
import type { BrowserPolicyGate, PublishExecutor, PublishFillRequest, PublishFillResult } from './types';

export const CHANNELS_DIRECT_SUBMIT_ERROR_CODE = 'direct_submit_not_supported';

// rejectChannelsSubmit 是适配器层（第二层）拒绝点发布的统一错误工厂。
export function rejectChannelsSubmit(): PublishExecutorError {
  return new PublishExecutorError(
    CHANNELS_DIRECT_SUBMIT_ERROR_CODE,
    '视频号不允许由 OPS 直接点击发布；请保存草稿后由用户在视频号草稿箱人工发布'
  );
}

export interface ChannelsPublishAdapterOptions {
  /** 服务端策略闸；生产必填，非生产单测可省略。 */
  policy?: BrowserPolicyGate;
  /** 显式注入规则包（测试用）；缺省加载内置默认包。 */
  rulePack?: ChannelsRulePack;
  /** 规则包热更新加载选项（cachePath/overrideDir/onFallback）。 */
  loadOptions?: ChannelsRulePackLoadOptions;
}

// createChannelsPublishAdapter 构造视频号发布执行器。
// 与既有 xhs/toutiao 执行器同一接口；submit 被固定为拒绝，不进入提交分支。
export function createChannelsPublishAdapter(
  page: Parameters<typeof createDesktopPublishAdapter>[0]['page'],
  options: ChannelsPublishAdapterOptions = {}
): PublishExecutor {
  const pack = options.rulePack ?? getChannelsRulePack(options.loadOptions);

  const base = createDesktopPublishAdapter({
    platform: 'wechat_channels',
    version: pack.publish_adapter_version,
    anchors: {
      account: pack.anchors.account,
      title: pack.anchors.title,
      editor: pack.anchors.editor,
      prefill: [...pack.anchors.prefill]
    },
    page,
    url: pack.urls.publish,
    policy: options.policy,
    saveDraftAfterReadback: true
  });

  return {
    platform: base.platform,
    name: base.name,
    version: base.version,
    preflight: base.preflight,
    fill: base.fill,
    readback: base.readback,
    // 第二层：任何提交意图在适配器层拒绝，绝不调用页面 submitNow。
    async submit(_req: PublishFillRequest): Promise<PublishFillResult> {
      throw rejectChannelsSubmit();
    }
  };
}
