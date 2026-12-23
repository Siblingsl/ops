package app

import (
	"regexp"
	"strconv"
	"strings"
)

// B-14 / D-242（U00-09 已批 D-240 顺延）：多形态逐篇转换矩阵与保真校验。
// 红线：显式逐篇转换；首期只放开「长图文/文章 → 问答体/简报/清单/卡片/视频脚本」与
// 「视频脚本 → 长图文/笔记/清单」；反向与更多组合待 owner 勾选，不擅自扩展。
// 与 C-01 头条互转、D-05 视频派生重叠的组合标 delegated，路由到既有实现，不重复造。

const (
	conversionMatrixVersion  = "matrix-v1"
	conversionPromptVersion  = "prompt-v1"
	conversionTaskType       = "content_conversion"
	conversionStatusPreviewed = "previewed"
	conversionStatusCreated   = "created"
	conversionStatusFailed   = "failed"

	conversionRuleAllowed   = "allowed"
	conversionRuleDelegated = "delegated"
	conversionRulePlanned   = "planned"

	conversionSourceArticle = "long_article"
	conversionSourceScript  = "script"
)

// conversionRule 描述一条「来源形态 → 目标形态」的转换规则。
type conversionRule struct {
	SourceFormat   string   `json:"source_format"`
	TargetPlatform string   `json:"target_platform"`
	TargetFormat  string   `json:"target_format"`
	Status         string   `json:"status"`
	Reason         string   `json:"reason,omitempty"`
	Retain         []string `json:"retain"`
	Rewrite        []string `json:"rewrite"`
	Forbid         []string `json:"forbid"`
}

var conversionRetainCommon = []string{
	"事实与关键数字",
	"引用来源与出处",
	"立场与核心结论",
}

var conversionRewriteCommon = []string{
	"标题措辞",
	"段落切分与条目顺序",
	"篇幅与条目数量",
}

var conversionForbidCommon = []string{
	"新增案例或亲身经历",
	"新增数据、百分比或金额",
	"新增引语、人物或机构",
}

// conversionMatrix 首期正向矩阵。Status：
//   - allowed：本工单实现的逐篇转换；
//   - delegated：既有 C-01 / D-05 实现承接，不重复造；
//   - planned：反向/更多组合待 owner 勾选（pending_owner_decision），不实现。
var conversionMatrix = []conversionRule{
	{conversionSourceArticle, "wechat_mp", "qa_article", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceArticle, "wechat_mp", "briefing", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceArticle, "wechat_mp", "card_post", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceArticle, "wechat_mp", "script", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceArticle, "xhs", "list_note", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceArticle, "xhs", "card_post", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceArticle, "xhs", "script", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},

	{conversionSourceScript, "wechat_mp", "long_article", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceScript, "xhs", "image_note", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceScript, "xhs", "list_note", conversionRuleAllowed, "", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},

	{conversionSourceArticle, "toutiao", "long_article", conversionRuleDelegated, "delegated: C-01 头条文章互转既有实现", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceArticle, "toutiao", "micro_post", conversionRuleDelegated, "delegated: C-01 头条文章↔微头条既有实现", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{conversionSourceScript, "wechat_channels", "long_video", conversionRuleDelegated, "delegated: D-05 视频派生既有实现", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},

	// planned：反向与更多组合待 owner 勾选；reason=pending_owner_decision，不实现。
	{"qa_article", "wechat_mp", "long_article", conversionRulePlanned, "pending_owner_decision", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{"briefing", "wechat_mp", "long_article", conversionRulePlanned, "pending_owner_decision", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{"list_note", "xhs", "long_article", conversionRulePlanned, "pending_owner_decision", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
	{"image_note", "xhs", "long_article", conversionRulePlanned, "pending_owner_decision", conversionRetainCommon, conversionRewriteCommon, conversionForbidCommon},
}

// lookupConversion 按来源形态与目标形态查矩阵；未命中返回 nil。
func lookupConversion(sourceFormat, targetPlatform, targetFormat string) *conversionRule {
	for i := range conversionMatrix {
		r := &conversionMatrix[i]
		if r.SourceFormat == sourceFormat && r.TargetPlatform == targetPlatform && r.TargetFormat == targetFormat {
			return r
		}
	}
	return nil
}

// conversionTargetsFor 列出某来源形态在矩阵中的全部条目（含 delegated/planned），供前端展示禁用原因。
func conversionTargetsFor(sourceFormat string) []conversionRule {
	out := []conversionRule{}
	for i := range conversionMatrix {
		r := conversionMatrix[i]
		if r.SourceFormat == sourceFormat {
			out = append(out, r)
		}
	}
	return out
}

// conversionSourceSupported 判断来源形态是否在首期矩阵覆盖范围内。
func conversionSourceSupported(sourceFormat string) bool {
	switch sourceFormat {
	case conversionSourceArticle, conversionSourceScript:
		return true
	}
	return false
}

// conversionFidelity 是转换后结构与引用保真校验结果。
type conversionFidelity struct {
	NeedsReview     bool     `json:"needs_review"`
	MissingSections []string `json:"missing_sections"`
	Unverified      []string `json:"unverified"`
}

var conversionNumberRe = regexp.MustCompile(`\d+(?:\.\d+)?%?`)

// conversionPlaceholderRe 覆盖 prompt 明确禁止写进正文的未完成占位；
// 待核实信息应进入 retained_facts / Unverified，而不是内联成正文占位块。
var conversionPlaceholderRe = regexp.MustCompile(`【待补充|【待核实|TODO|TBD`)

// conversionPlaceholderLabel 标出某段正文内联了占位标注，需人工补齐后再采用。
const conversionPlaceholderLabel = "内联未完成占位标注，需人工补齐"

// assessConversionFidelity 校验目标产物：缺必填段、出现源文未出现的数字/案例即标 needs_review，
// 不静默通过；待核实条目写入 Unverified，由前端在输出中列「待核实」。
func assessConversionFidelity(sourceText string, targetSections []conversionOutputSection) conversionFidelity {
	review := conversionFidelity{}
	if len(targetSections) == 0 {
		review.NeedsReview = true
		review.MissingSections = []string{"目标产物缺少至少一个段落"}
		return review
	}

	sourceJoined := strings.ToLower(sourceText)
	sourceNumbers := map[string]bool{}
	for _, n := range conversionNumberRe.FindAllString(sourceText, -1) {
		sourceNumbers[n] = true
	}

	missing := []string{}
	unverified := []string{}
	for i, sec := range targetSections {
		if strings.TrimSpace(sec.Heading) == "" && strings.TrimSpace(sec.ContentMD) == "" {
			missing = append(missing, "第 "+strconv.Itoa(i+1)+" 段为空")
			continue
		}
		if conversionPlaceholderRe.MatchString(sec.ContentMD) {
			unverified = append(unverified, "第 "+strconv.Itoa(i+1)+" 段："+conversionPlaceholderLabel)
		}
		for _, n := range conversionNumberRe.FindAllString(sec.ContentMD, -1) {
			if sourceNumbers[n] {
				continue
			}
			if !strings.Contains(sourceJoined, strings.ToLower(n)) {
				unverified = append(unverified, "数字 "+n+" 未在来源作品中出现，需核实")
			}
		}
	}
	review.MissingSections = missing
	review.Unverified = unverified
	review.NeedsReview = len(missing) > 0 || len(unverified) > 0
	return review
}

