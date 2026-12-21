// B-14 / D-242：多形态逐篇内容转换契约（前端镜像）。
// 服务端 server/internal/app/conversion_matrix.go 是矩阵唯一真源；本文件仅用于展示、禁用原因与类型契约。
// 不改 shared/types.ts / shared/api.ts（UINT 再 re-export，写进接线请求）。

export const CONTENT_CONVERSION_MATRIX_VERSION = "matrix-v1";
export const CONTENT_CONVERSION_PROMPT_VERSION = "prompt-v1";

export type ConversionStatus = "previewed" | "created" | "failed";
export type ConversionRuleStatus = "allowed" | "delegated" | "planned";

export interface ConversionRule {
  source_format: string;
  target_platform: string;
  target_format: string;
  status: ConversionRuleStatus;
  reason?: string;
  retain: string[];
  rewrite: string[];
  forbid: string[];
}

export interface ConversionRecord {
  id: string;
  source_work_id: string;
  target_work_id: string | null;
  target_platform: string;
  target_format: string;
  matrix_version: string;
  prompt_version: string;
  input_hash: string;
  status: ConversionStatus;
  needs_review: boolean;
  unverified: string[];
  error_code: string;
  error_text: string;
  created_at: string;
}

export interface ConversionRuleSummary {
  retain: string[];
  rewrite: string[];
  forbid: string[];
}

export interface ConversionPreview {
  preview_id: string;
  input_hash: string;
  target_platform: string;
  target_format: string;
  rule: ConversionRuleSummary;
  outline: { heading: string; key_point: string }[];
  structural_diff: string[];
  retained_facts: string[];
  estimated_impact: string;
}

// 正向矩阵镜像（与服务端 conversionMatrix 对齐；delegated/planned 不开放入口）。
export const CONTENT_CONVERSION_MATRIX: ConversionRule[] = [
  { source_format: "long_article", target_platform: "wechat_mp", target_format: "qa_article", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },
  { source_format: "long_article", target_platform: "wechat_mp", target_format: "briefing", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },
  { source_format: "long_article", target_platform: "wechat_mp", target_format: "card_post", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },
  { source_format: "long_article", target_platform: "wechat_mp", target_format: "script", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },
  { source_format: "long_article", target_platform: "xhs", target_format: "list_note", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },
  { source_format: "long_article", target_platform: "xhs", target_format: "card_post", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },
  { source_format: "long_article", target_platform: "xhs", target_format: "script", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },

  { source_format: "script", target_platform: "wechat_mp", target_format: "long_article", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },
  { source_format: "script", target_platform: "xhs", target_format: "image_note", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },
  { source_format: "script", target_platform: "xhs", target_format: "list_note", status: "allowed", retain: ["事实与关键数字", "引用来源与出处", "立场与核心结论"], rewrite: ["标题措辞", "段落切分与条目顺序", "篇幅与条目数量"], forbid: ["新增案例或亲身经历", "新增数据、百分比或金额", "新增引语、人物或机构"] },

  { source_format: "long_article", target_platform: "toutiao", target_format: "long_article", status: "delegated", reason: "delegated: C-01 头条文章互转既有实现", retain: [], rewrite: [], forbid: [] },
  { source_format: "long_article", target_platform: "toutiao", target_format: "micro_post", status: "delegated", reason: "delegated: C-01 头条文章↔微头条既有实现", retain: [], rewrite: [], forbid: [] },
  { source_format: "script", target_platform: "wechat_channels", target_format: "long_video", status: "delegated", reason: "delegated: D-05 视频派生既有实现", retain: [], rewrite: [], forbid: [] },

  // planned：反向组合待 owner D-242 勾选；reason=pending_owner_decision，不实现、不开放入口。
  { source_format: "qa_article", target_platform: "wechat_mp", target_format: "long_article", status: "planned", reason: "pending_owner_decision", retain: [], rewrite: [], forbid: [] },
  { source_format: "briefing", target_platform: "wechat_mp", target_format: "long_article", status: "planned", reason: "pending_owner_decision", retain: [], rewrite: [], forbid: [] },
  { source_format: "list_note", target_platform: "xhs", target_format: "long_article", status: "planned", reason: "pending_owner_decision", retain: [], rewrite: [], forbid: [] },
  { source_format: "image_note", target_platform: "xhs", target_format: "long_article", status: "planned", reason: "pending_owner_decision", retain: [], rewrite: [], forbid: [] },
];

export function conversionTargetsFor(sourceFormat: string): ConversionRule[] {
  return CONTENT_CONVERSION_MATRIX.filter((rule) => rule.source_format === sourceFormat);
}

export function conversionSourceSupported(sourceFormat: string): boolean {
  return sourceFormat === "long_article" || sourceFormat === "script";
}

export function conversionRuleFor(
  sourceFormat: string,
  targetPlatform: string,
  targetFormat: string,
): ConversionRule | undefined {
  return CONTENT_CONVERSION_MATRIX.find(
    (rule) =>
      rule.source_format === sourceFormat &&
      rule.target_platform === targetPlatform &&
      rule.target_format === targetFormat,
  );
}
