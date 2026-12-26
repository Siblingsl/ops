// AUTO-GENERATED FROM server/internal/platformfmt/registry.go — DO NOT EDIT.
// Regenerate: cd server && go run ./cmd/ops registry export > internal/platformfmt/testdata/registry.golden.json
//             && node ../renderer/scripts/gen-platform-registry.mjs

export type PlatformStatus = 'available' | 'planned' | 'hidden'
export type FormatFamily = 'article' | 'note' | 'card' | 'comic' | 'script' | 'video' | 'dynamic' | 'audio'
export type DirectSubmitPolicy = 'forbidden' | 'private_draft_only' | 'explicit_once'
export interface PlatformCaps { publish: boolean; draft_write: boolean; collect: boolean; metrics: boolean; auto_collect: boolean; video: boolean }
export interface ChannelSpec { channel: string; supported: boolean; requires: string[]; why: string; default_on: boolean; adapter_version: string }
export interface MetricFieldDef { key: string; label: string; unit: string; family: string }
export interface MediaDef { video_required: boolean; video_min_seconds: number; video_max_seconds: number; aspect_ratios: string[]; cover_ratios: string[]; image_min: number; image_max: number; short_title_min: number; short_title_max: number; media_mode: string; subtitle_supported: boolean; chapters_required: boolean; dual_cover_required: boolean }
export interface FormatDef { key: string; label: string; family: FormatFamily; workflow: string; editor: string; publish_channel: string; checks: string[]; templates: boolean; import: boolean; media: MediaDef; metrics_bucket: string; derive_targets: string[]; ai_brief: string; status: PlatformStatus; version: string }
export interface PlatformDescriptor { key: string; label: string; short_label: string; tone: string; status: PlatformStatus; order: number; default_format: string; primary: boolean; experimental: boolean; login_mode: string; capabilities: PlatformCaps; formats: FormatDef[]; rule_pack_key: string; direct_submit_policy: DirectSubmitPolicy; external_key_prefix: string; supports_benchmark: boolean; supports_comment_inbox: boolean; channels: ChannelSpec[]; metrics_schema: MetricFieldDef[]; version: string }

export const PLATFORM_REGISTRY: PlatformDescriptor[] = [
  {
    "key": "wechat_mp",
    "label": "微信公众号",
    "short_label": "公",
    "tone": "success",
    "status": "available",
    "order": 10,
    "default_format": "long_article",
    "primary": true,
    "experimental": false,
    "login_mode": "oauth_wechat",
    "capabilities": {
      "publish": true,
      "draft_write": true,
      "collect": true,
      "metrics": true,
      "auto_collect": true,
      "video": false
    },
    "formats": [
      {
        "key": "long_article",
        "label": "长图文",
        "family": "article",
        "workflow": "longform",
        "editor": "full",
        "publish_channel": "wechat_news_draft",
        "checks": [
          "wechat_article"
        ],
        "templates": true,
        "import": true,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "article:long_article",
        "derive_targets": [
          "xhs:image_note",
          "toutiao:long_article",
          "toutiao:micro_post",
          "bilibili:long_video",
          "youtube:long_video",
          "wechat_channels:short_video",
          "youtube:short_video"
        ],
        "ai_brief": "公众号长图文：围绕一个主题展开，开头给出核心信息与阅读价值，正文用小标题分 4–8 段，每段先结论后论据；适配公众号排版（标题、摘要、封面由作品字段单独维护）。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "qa_article",
        "label": "问答体长图文",
        "family": "article",
        "workflow": "longform",
        "editor": "full",
        "publish_channel": "wechat_news_draft",
        "checks": [
          "wechat_article"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "article:qa_article",
        "derive_targets": [],
        "ai_brief": "问答体长图文：大纲按「核心问题 → 追问拆解 → 直接回答 → 展开论据与例子 → 小结行动」组织；小标题可以写成读者会问的问题；每段先给结论再解释。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "briefing",
        "label": "资讯简报",
        "family": "article",
        "workflow": "longform",
        "editor": "full",
        "publish_channel": "wechat_news_draft",
        "checks": [
          "wechat_article"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "article:briefing",
        "derive_targets": [],
        "ai_brief": "资讯简报：大纲按「一句话导语 → 若干条目（每条一个小标题与要点）→ 来源与核实提示」组织；总篇幅比长图文短，条目并列、信息密度高、句子精炼。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "card_post",
        "label": "图文卡片",
        "family": "card",
        "workflow": "card",
        "editor": "card",
        "publish_channel": "wechat_newspic_draft",
        "checks": [
          "card_post"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 1,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "card:card_post",
        "derive_targets": [],
        "ai_brief": "图文卡片：大纲即卡片清单，每项是一张卡片；小标题是卡片标题（8 字以内），本段要点是卡片正文（两三行以内、可直接照做或收藏）；确认大纲后逐卡生成配图。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "script",
        "label": "口播脚本",
        "family": "script",
        "workflow": "script",
        "editor": "script",
        "publish_channel": "wechat_news_draft",
        "checks": [
          "script"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "script:script",
        "derive_targets": [],
        "ai_brief": "口播脚本：大纲按镜头组织，每段是一个镜头，小标题用「镜1：场景」格式；每段正文先写口播词，再用【画面】一行标注画面提示。产出物是脚本文档，不生成视频。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "comic",
        "label": "漫画",
        "family": "comic",
        "workflow": "comic",
        "editor": "comic",
        "publish_channel": "wechat_newspic_draft",
        "checks": [
          "comic"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 1,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "comic:comic",
        "derive_targets": [
          "xhs:comic"
        ],
        "ai_brief": "漫画：先确定角色卡与分镜脚本，再逐格写文案并生成/回传图片；每格画面描述清晰、人物一致，台词简短。",
        "status": "available",
        "version": "1"
      }
    ],
    "rule_pack_key": "wechat_mp",
    "direct_submit_policy": "explicit_once",
    "external_key_prefix": "wechat_biz:",
    "supports_benchmark": true,
    "supports_comment_inbox": true,
    "channels": [
      {
        "channel": "api",
        "supported": true,
        "requires": [
          "app_id_secret"
        ],
        "why": "仅加草稿，不群发",
        "default_on": true,
        "adapter_version": "wechat-mp-api-v1"
      },
      {
        "channel": "desktop",
        "supported": false,
        "requires": [],
        "why": "公众号桌面通道尚未开放",
        "default_on": false,
        "adapter_version": ""
      },
      {
        "channel": "manual",
        "supported": true,
        "requires": [],
        "why": "人工复制发布包",
        "default_on": true,
        "adapter_version": "manual-v1"
      }
    ],
    "metrics_schema": [
      {
        "key": "impressions",
        "label": "曝光",
        "unit": "times",
        "family": "L1_impressions"
      },
      {
        "key": "reads",
        "label": "阅读或播放",
        "unit": "times",
        "family": "L2_reads"
      },
      {
        "key": "likes",
        "label": "点赞",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "favorites",
        "label": "收藏",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "comments",
        "label": "评论",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "shares",
        "label": "分享",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "follows_gained",
        "label": "净涨粉",
        "unit": "users",
        "family": "L5_conversion"
      }
    ],
    "version": "1"
  },
  {
    "key": "xhs",
    "label": "小红书",
    "short_label": "红",
    "tone": "danger",
    "status": "available",
    "order": 20,
    "default_format": "image_note",
    "primary": true,
    "experimental": false,
    "login_mode": "browser_session",
    "capabilities": {
      "publish": true,
      "draft_write": true,
      "collect": true,
      "metrics": true,
      "auto_collect": true,
      "video": false
    },
    "formats": [
      {
        "key": "image_note",
        "label": "图文笔记",
        "family": "note",
        "workflow": "shortnote",
        "editor": "simple",
        "publish_channel": "xhs_pack",
        "checks": [
          "xhs_note"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 1,
          "image_max": 18,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "note:image_note",
        "derive_targets": [
          "wechat_mp:long_article",
          "toutiao:long_article",
          "toutiao:micro_post",
          "wechat_channels:short_video"
        ],
        "ai_brief": "小红书图文笔记：多图 + 短文；标题抓人但不夸张，正文口语化、短句分行，开头给钩子、结尾给行动建议；可带话题标签，配图另行准备。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "list_note",
        "label": "清单/合集笔记",
        "family": "note",
        "workflow": "shortnote",
        "editor": "simple",
        "publish_channel": "xhs_pack",
        "checks": [
          "xhs_note"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 1,
          "image_max": 18,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "note:list_note",
        "derive_targets": [],
        "ai_brief": "清单/合集笔记：大纲按「钩子导语 → 编号清单项（每项一句结论加一句理由）→ 收尾行动建议」组织；条目并列、可直接照做，语言口语化。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "card_post",
        "label": "图文卡片",
        "family": "card",
        "workflow": "card",
        "editor": "card",
        "publish_channel": "xhs_pack",
        "checks": [
          "card_post"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 1,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "card:card_post",
        "derive_targets": [],
        "ai_brief": "图文卡片：大纲即卡片清单，每项是一张卡片；小标题是卡片标题（8 字以内），本段要点是卡片正文（两三行以内、可直接照做或收藏）；确认大纲后逐卡生成配图。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "script",
        "label": "口播脚本",
        "family": "script",
        "workflow": "script",
        "editor": "script",
        "publish_channel": "xhs_pack",
        "checks": [
          "script"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "script:script",
        "derive_targets": [],
        "ai_brief": "口播脚本：大纲按镜头组织，每段是一个镜头，小标题用「镜1：场景」格式；每段正文先写口播词，再用【画面】一行标注画面提示。产出物是脚本文档，不生成视频。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "comic",
        "label": "漫画",
        "family": "comic",
        "workflow": "comic",
        "editor": "comic",
        "publish_channel": "xhs_pack",
        "checks": [
          "comic"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 1,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "comic:comic",
        "derive_targets": [
          "wechat_mp:comic"
        ],
        "ai_brief": "漫画：先确定角色卡与分镜脚本，再逐格写文案并生成/回传图片；每格画面描述清晰、人物一致，台词简短。",
        "status": "available",
        "version": "1"
      }
    ],
    "rule_pack_key": "xhs",
    "direct_submit_policy": "forbidden",
    "external_key_prefix": "xhs_user_id:",
    "supports_benchmark": true,
    "supports_comment_inbox": true,
    "channels": [
      {
        "channel": "api",
        "supported": false,
        "requires": [],
        "why": "网页无官方发布接口，仅桌面填写",
        "default_on": false,
        "adapter_version": ""
      },
      {
        "channel": "desktop",
        "supported": true,
        "requires": [
          "desktop_online",
          "account_login",
          "adapter_calibrated"
        ],
        "why": "网页无官方发布接口，只填不点",
        "default_on": true,
        "adapter_version": "xhs-fill-v1"
      },
      {
        "channel": "manual",
        "supported": true,
        "requires": [],
        "why": "人工复制发布包",
        "default_on": true,
        "adapter_version": "manual-v1"
      }
    ],
    "metrics_schema": [
      {
        "key": "impressions",
        "label": "曝光",
        "unit": "times",
        "family": "L1_impressions"
      },
      {
        "key": "reads",
        "label": "阅读或播放",
        "unit": "times",
        "family": "L2_reads"
      },
      {
        "key": "likes",
        "label": "点赞",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "favorites",
        "label": "收藏",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "comments",
        "label": "评论",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "shares",
        "label": "分享",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "follows_gained",
        "label": "净涨粉",
        "unit": "users",
        "family": "L5_conversion"
      }
    ],
    "version": "1"
  },
  {
    "key": "toutiao",
    "label": "今日头条",
    "short_label": "头",
    "tone": "ink",
    "status": "available",
    "order": 30,
    "default_format": "long_article",
    "primary": false,
    "experimental": true,
    "login_mode": "browser_session",
    "capabilities": {
      "publish": true,
      "draft_write": true,
      "collect": false,
      "metrics": false,
      "auto_collect": false,
      "video": false
    },
    "formats": [
      {
        "key": "long_article",
        "label": "文章",
        "family": "article",
        "workflow": "longform",
        "editor": "full",
        "publish_channel": "toutiao_pack",
        "checks": [
          "toutiao_article"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "article:long_article",
        "derive_targets": [
          "wechat_mp:long_article",
          "xhs:image_note"
        ],
        "ai_brief": "今日头条文章：围绕一个明确主题展开，开头尽早给出核心信息，正文按段落和小标题组织论述；不要套用公众号摘要、作者栏或封面规则。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "micro_post",
        "label": "微头条",
        "family": "dynamic",
        "workflow": "dynamic",
        "editor": "simple",
        "publish_channel": "toutiao_pack",
        "checks": [
          "toutiao_micro"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 9,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "dynamic:micro_post",
        "derive_targets": [],
        "ai_brief": "微头条：用一个清晰观点串起 1 到 3 个短段落；先写本人观察或结论，再补事实和理由；不扩写成长文章，不编造经历。",
        "status": "available",
        "version": "1"
      }
    ],
    "rule_pack_key": "toutiao",
    "direct_submit_policy": "forbidden",
    "external_key_prefix": "toutiao_user_id:",
    "supports_benchmark": false,
    "supports_comment_inbox": false,
    "channels": [
      {
        "channel": "api",
        "supported": false,
        "requires": [],
        "why": "网页无官方发布接口，仅桌面填写",
        "default_on": false,
        "adapter_version": ""
      },
      {
        "channel": "desktop",
        "supported": true,
        "requires": [
          "desktop_online",
          "account_login"
        ],
        "why": "网页无官方发布接口，只填不点",
        "default_on": true,
        "adapter_version": "toutiao-fill-v1"
      },
      {
        "channel": "manual",
        "supported": true,
        "requires": [],
        "why": "人工复制发布包",
        "default_on": true,
        "adapter_version": "manual-v1"
      }
    ],
    "metrics_schema": [
      {
        "key": "impressions",
        "label": "曝光",
        "unit": "times",
        "family": "L1_impressions"
      },
      {
        "key": "reads",
        "label": "阅读或播放",
        "unit": "times",
        "family": "L2_reads"
      },
      {
        "key": "likes",
        "label": "点赞",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "favorites",
        "label": "收藏",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "comments",
        "label": "评论",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "shares",
        "label": "分享",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "follows_gained",
        "label": "净涨粉",
        "unit": "users",
        "family": "L5_conversion"
      }
    ],
    "version": "1"
  },
  {
    "key": "wechat_channels",
    "label": "微信视频号",
    "short_label": "视",
    "tone": "accent",
    "status": "available",
    "order": 40,
    "default_format": "short_video",
    "primary": false,
    "experimental": false,
    "login_mode": "browser_session",
    "capabilities": {
      "publish": true,
      "draft_write": true,
      "collect": true,
      "metrics": true,
      "auto_collect": false,
      "video": true
    },
    "formats": [
      {
        "key": "long_video",
        "label": "视频（正片）",
        "family": "video",
        "workflow": "video",
        "editor": "video",
        "publish_channel": "channels_draft",
        "checks": [
          "video_channels"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": true,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [
            "9:16",
            "16:9"
          ],
          "cover_ratios": [
            "3:4",
            "16:9"
          ],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 6,
          "short_title_max": 16,
          "media_mode": "video_required",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "video:long_video",
        "derive_targets": [],
        "ai_brief": "视频号正片：竖屏或横屏视频脚本，前 3 秒给钩子，正文按「开场—展开—收束」组织；短标题 6–16 字，封面按 3:4 或 16:9 单独准备。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "short_video",
        "label": "短视频",
        "family": "video",
        "workflow": "video",
        "editor": "video",
        "publish_channel": "channels_draft",
        "checks": [
          "video_channels"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": true,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [
            "9:16"
          ],
          "cover_ratios": [
            "3:4",
            "16:9"
          ],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 6,
          "short_title_max": 16,
          "media_mode": "video_required",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "video:short_video",
        "derive_targets": [
          "bilibili:dynamic_post",
          "youtube:community_post",
          "toutiao:micro_post",
          "xhs:image_note"
        ],
        "ai_brief": "视频号短视频：单点价值、节奏紧凑，前 2 秒给冲突或结论；短标题 6–16 字，竖屏 9:16。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "image_note",
        "label": "图文",
        "family": "note",
        "workflow": "shortnote",
        "editor": "simple",
        "publish_channel": "channels_draft",
        "checks": [
          "channels_note"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 1,
          "image_max": 9,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "note:image_note",
        "derive_targets": [],
        "ai_brief": "视频号图文：短图文配多张图片，标题直接点明主题，正文口语化、短句分行，开头给结论或看点；图片另行准备，可挂公众号文章扩展链接。",
        "status": "planned",
        "version": "0"
      }
    ],
    "rule_pack_key": "wechat_channels",
    "direct_submit_policy": "forbidden",
    "external_key_prefix": "wechat_channels_finder:",
    "supports_benchmark": false,
    "supports_comment_inbox": false,
    "channels": [
      {
        "channel": "api",
        "supported": false,
        "requires": [],
        "why": "视频号无个人通用官方发布 OpenAPI，仅桌面填表存草稿",
        "default_on": false,
        "adapter_version": ""
      },
      {
        "channel": "desktop",
        "supported": true,
        "requires": [
          "desktop_online",
          "account_login"
        ],
        "why": "桌面浏览器会话填写并优先存草稿，人工点发表",
        "default_on": true,
        "adapter_version": "channels-fill-v1"
      },
      {
        "channel": "manual",
        "supported": true,
        "requires": [],
        "why": "人工复制发布包",
        "default_on": true,
        "adapter_version": "manual-v1"
      }
    ],
    "metrics_schema": [
      {
        "key": "impressions",
        "label": "曝光",
        "unit": "times",
        "family": "L1_impressions"
      },
      {
        "key": "reads",
        "label": "阅读或播放",
        "unit": "times",
        "family": "L2_reads"
      },
      {
        "key": "likes",
        "label": "点赞",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "favorites",
        "label": "收藏",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "comments",
        "label": "评论",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "shares",
        "label": "分享",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "follows_gained",
        "label": "净涨粉",
        "unit": "users",
        "family": "L5_conversion"
      }
    ],
    "version": "1"
  },
  {
    "key": "bilibili",
    "label": "哔哩哔哩",
    "short_label": "哔",
    "tone": "accent",
    "status": "available",
    "order": 50,
    "default_format": "long_video",
    "primary": false,
    "experimental": false,
    "login_mode": "browser_session",
    "capabilities": {
      "publish": true,
      "draft_write": true,
      "collect": true,
      "metrics": true,
      "auto_collect": false,
      "video": true
    },
    "formats": [
      {
        "key": "long_video",
        "label": "正片视频",
        "family": "video",
        "workflow": "video",
        "editor": "video",
        "publish_channel": "bilibili_draft",
        "checks": [
          "video_bilibili"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": true,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [
            "16:9"
          ],
          "cover_ratios": [
            "16:9"
          ],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "video_required",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "video:long_video",
        "derive_targets": [
          "wechat_channels:short_video",
          "youtube:short_video",
          "wechat_mp:long_article",
          "xhs:image_note",
          "youtube:community_post",
          "toutiao:micro_post",
          "youtube:long_video"
        ],
        "ai_brief": "B站正片视频：围绕主题做完整叙事，开头交代看点，分段递进，结尾给总结或下期钩子；需分区、标签与自制/转载信息。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "short_video",
        "label": "短视频",
        "family": "video",
        "workflow": "video",
        "editor": "video",
        "publish_channel": "bilibili_draft",
        "checks": [
          "video_bilibili"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": true,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [
            "9:16"
          ],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "video_required",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "video:short_video",
        "derive_targets": [
          "youtube:community_post",
          "toutiao:micro_post"
        ],
        "ai_brief": "B站短视频：单点、快节奏，竖屏优先；标题与封面需明确卖点。",
        "status": "available",
        "version": "1"
      },
      {
        "key": "dynamic_post",
        "label": "动态",
        "family": "dynamic",
        "workflow": "dynamic",
        "editor": "simple",
        "publish_channel": "bilibili_draft",
        "checks": [
          "bilibili_dynamic"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 9,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "dynamic:dynamic_post",
        "derive_targets": [],
        "ai_brief": "B站动态：短文本 + 最多 9 图，口语化、信息直接，可带话题。",
        "status": "planned",
        "version": "0"
      },
      {
        "key": "column_article",
        "label": "专栏",
        "family": "article",
        "workflow": "longform",
        "editor": "full",
        "publish_channel": "bilibili_draft",
        "checks": [
          "bilibili_column"
        ],
        "templates": true,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "article:column_article",
        "derive_targets": [
          "youtube:long_video"
        ],
        "ai_brief": "B站专栏：结构清晰的长文，标题与摘要明确，正文用小标题分段，适配专栏编辑器与封面字段。",
        "status": "planned",
        "version": "0"
      }
    ],
    "rule_pack_key": "bilibili",
    "direct_submit_policy": "forbidden",
    "external_key_prefix": "bilibili_mid:",
    "supports_benchmark": true,
    "supports_comment_inbox": false,
    "channels": [
      {
        "channel": "api",
        "supported": false,
        "requires": [],
        "why": "个人通用官方 API 不可用，桌面浏览器会话填表存草稿",
        "default_on": false,
        "adapter_version": ""
      },
      {
        "channel": "desktop",
        "supported": true,
        "requires": [
          "desktop_online",
          "account_login"
        ],
        "why": "桌面 RulePack 填表只存草稿，不代点投稿",
        "default_on": true,
        "adapter_version": "bilibili-fill-v1"
      },
      {
        "channel": "manual",
        "supported": true,
        "requires": [],
        "why": "人工复制发布包",
        "default_on": true,
        "adapter_version": "manual-v1"
      }
    ],
    "metrics_schema": [
      {
        "key": "impressions",
        "label": "曝光",
        "unit": "times",
        "family": "L1_impressions"
      },
      {
        "key": "reads",
        "label": "阅读或播放",
        "unit": "times",
        "family": "L2_reads"
      },
      {
        "key": "likes",
        "label": "点赞",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "favorites",
        "label": "收藏",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "comments",
        "label": "评论",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "shares",
        "label": "分享",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "follows_gained",
        "label": "净涨粉",
        "unit": "users",
        "family": "L5_conversion"
      }
    ],
    "version": "1"
  },
  {
    "key": "youtube",
    "label": "YouTube",
    "short_label": "管",
    "tone": "accent",
    "status": "planned",
    "order": 60,
    "default_format": "long_video",
    "primary": false,
    "experimental": false,
    "login_mode": "oauth_video",
    "capabilities": {
      "publish": false,
      "draft_write": false,
      "collect": false,
      "metrics": false,
      "auto_collect": false,
      "video": true
    },
    "formats": [
      {
        "key": "long_video",
        "label": "长视频",
        "family": "video",
        "workflow": "video",
        "editor": "video",
        "publish_channel": "youtube_private",
        "checks": [
          "video_youtube"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": true,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [
            "16:9"
          ],
          "cover_ratios": [
            "16:9"
          ],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "video_required",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "video:long_video",
        "derive_targets": [
          "wechat_mp:long_article",
          "xhs:image_note",
          "bilibili:column_article",
          "bilibili:dynamic_post",
          "toutiao:micro_post"
        ],
        "ai_brief": "YouTube 长视频：开头 30 秒说明收益与结构，章节清晰，适合加 Chapters 与字幕；标题与缩略图单独准备。",
        "status": "planned",
        "version": "0"
      },
      {
        "key": "short_video",
        "label": "Shorts",
        "family": "video",
        "workflow": "video",
        "editor": "video",
        "publish_channel": "youtube_private",
        "checks": [
          "youtube_short"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": true,
          "video_min_seconds": 0,
          "video_max_seconds": 180,
          "aspect_ratios": [
            "9:16",
            "1:1"
          ],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "video_required",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "video:short_video",
        "derive_targets": [
          "bilibili:dynamic_post",
          "toutiao:micro_post"
        ],
        "ai_brief": "YouTube Shorts：≤180 秒、竖屏或方形，单点价值，前 2 秒抓注意力。",
        "status": "planned",
        "version": "0"
      },
      {
        "key": "community_post",
        "label": "社区帖子",
        "family": "dynamic",
        "workflow": "dynamic",
        "editor": "simple",
        "publish_channel": "youtube_private",
        "checks": [
          "youtube_community"
        ],
        "templates": false,
        "import": false,
        "media": {
          "video_required": false,
          "video_min_seconds": 0,
          "video_max_seconds": 0,
          "aspect_ratios": [],
          "cover_ratios": [],
          "image_min": 0,
          "image_max": 0,
          "short_title_min": 0,
          "short_title_max": 0,
          "media_mode": "text_image",
          "subtitle_supported": false,
          "chapters_required": false,
          "dual_cover_required": false
        },
        "metrics_bucket": "dynamic:community_post",
        "derive_targets": [],
        "ai_brief": "YouTube 社区帖子：短文本配图片或投票，口语化、信息直接，先给结论或提问，结尾引导评论；不写成长视频脚本。",
        "status": "planned",
        "version": "0"
      }
    ],
    "rule_pack_key": "youtube",
    "direct_submit_policy": "private_draft_only",
    "external_key_prefix": "youtube_channel:",
    "supports_benchmark": false,
    "supports_comment_inbox": false,
    "channels": [
      {
        "channel": "api",
        "supported": false,
        "requires": [],
        "why": "该平台发布通道尚未开放",
        "default_on": false,
        "adapter_version": ""
      },
      {
        "channel": "desktop",
        "supported": false,
        "requires": [],
        "why": "该平台发布通道尚未开放",
        "default_on": false,
        "adapter_version": ""
      },
      {
        "channel": "manual",
        "supported": false,
        "requires": [],
        "why": "该平台发布通道尚未开放",
        "default_on": false,
        "adapter_version": ""
      }
    ],
    "metrics_schema": [
      {
        "key": "impressions",
        "label": "曝光",
        "unit": "times",
        "family": "L1_impressions"
      },
      {
        "key": "reads",
        "label": "阅读或播放",
        "unit": "times",
        "family": "L2_reads"
      },
      {
        "key": "likes",
        "label": "点赞",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "favorites",
        "label": "收藏",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "comments",
        "label": "评论",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "shares",
        "label": "分享",
        "unit": "count",
        "family": "L4_interactions"
      },
      {
        "key": "follows_gained",
        "label": "净涨粉",
        "unit": "users",
        "family": "L5_conversion"
      }
    ],
    "version": "0"
  }
]

export function platformDescriptor(key: string): PlatformDescriptor | undefined {
  return PLATFORM_REGISTRY.find((p) => p.key === key)
}

export function availablePlatforms(): PlatformDescriptor[] {
  return PLATFORM_REGISTRY.filter((p) => p.status === 'available')
}

export function platformFormats(platform: string, includePlanned = false): FormatDef[] {
  const descriptor = platformDescriptor(platform)
  if (!descriptor) return []
  return descriptor.formats.filter((f) => f.status === 'available' || (includePlanned && f.status === 'planned'))
}

export function formatDef(platform: string, format: string): FormatDef | undefined {
  const descriptor = platformDescriptor(platform)
  if (!descriptor) return undefined
  return descriptor.formats.find((f) => f.key === format)
}

export function formatLabelOf(platform: string, format: string): string {
  return formatDef(platform, format)?.label ?? format
}

export function formatFamilyOf(platform: string, format: string): FormatFamily | '' {
  return formatDef(platform, format)?.family ?? ''
}

export function deriveTargets(platform: string, format: string): { platform: string; format: string; label: string }[] {
  const def = formatDef(platform, format)
  if (!def) return []
  return def.derive_targets.map((target) => {
    const index = target.indexOf(':')
    const targetPlatform = index >= 0 ? target.slice(0, index) : target
    const targetFormat = index >= 0 ? target.slice(index + 1) : ''
    return {
      platform: targetPlatform,
      format: targetFormat,
      label: formatDef(targetPlatform, targetFormat)?.label ?? targetFormat,
    }
  })
}

export function defaultFormat(platform: string): string {
  const descriptor = platformDescriptor(platform)
  if (!descriptor || descriptor.status !== 'available') return ''
  return descriptor.default_format
}
