package app

import "ops/internal/platformfmt"

// D-232：形态结构约定提示词统一从平台形态注册表读取（platformfmt.AIBrief），
// 不再在业务包内维护第二份 formatBriefs 全局表。
// 文字类新类型（qa_article/briefing/list_note/script）复用段落工作流，
// card_post（图文卡片）的卡片与生图工作流见 card.go，comic 见 comic.go。

// formatBrief 返回某形态在任意 available 平台上的结构约定；未知形态返回空串。
func formatBrief(format string) string {
	for _, p := range platformfmt.AvailablePlatforms() {
		if brief := platformfmt.AIBrief(p.Key, format); brief != "" {
			return brief
		}
	}
	return ""
}

func platformFormatBrief(platform, format string) string {
	return platformfmt.AIBrief(platform, format)
}
