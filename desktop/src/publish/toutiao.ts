import { createDesktopPublishAdapter } from './adapter';
import type { PublishPagePort } from './adapter';
import { PLATFORM_PUBLISH_URLS } from './platform-urls';
import type { BrowserPolicyGate, PublishExecutor } from './types';

export const TOUTIAO_ADAPTER_VERSION = 'toutiao-fill-v1';

export function createToutiaoPublishAdapter(page: PublishPagePort, policy?: BrowserPolicyGate): PublishExecutor {
  return createDesktopPublishAdapter({
    platform: 'toutiao',
    version: TOUTIAO_ADAPTER_VERSION,
    anchors: { account: 'toutiao-account', title: 'toutiao-title', editor: 'toutiao-editor' },
    page,
    url: PLATFORM_PUBLISH_URLS.toutiao,
    policy,
    // D-261：回读通过后只走 autosave 草稿确认，任务落 awaiting_user 且 evidence.draft_saved=true，
    // 绝不进入 submit 分支（头条发布按钮必须由用户在后台点击）。
    saveDraftAfterReadback: true,
  });
}
