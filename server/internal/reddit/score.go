package reddit

import (
	"math"
	"strings"
)

// 痛点 / 工具 / 案例关键词（英文为主；CJK 由 normalize 通道兜底）。
var painKeywords = []string{"help", "why", "problem", "issue", "question", "worst", "hate",
	"struggle", "broken", "fail", "complaint", "frustrated", "difficult", "cannot", "can't", "pain"}
var toolKeywords = []string{"tool", "launch", "showcase", "open source", "self-hosted", "app",
	"plugin", "extension", "release", "built", "launching", "library", "framework", "saas"}
var caseKeywords = []string{"review", "guide", "case", "experience", "walkthrough", "tutorial",
	"setup", "comparison", "benchmark", "deep dive", "analysis"}

// ComputeScores 按 docs/44 §4.4 第 2 项计算爆发 / 争议 / 信息差三维确定性评分。
//
// 口径：
//   - velocity = score / max(age_hours, 0.5)^1.2，再归一到 0–100；
//   - debate_ratio = num_comments / max(score, 1)；upvote_ratio 落在 0.55–0.78 且评论偏高时
//     判定为观点交锋选题；
//   - cross_border_gap：与最近 72h 国内热点关键词做双语相似度比对，海外高热且国内未覆盖
//     标 high；无国内基线时如实标 unknown，绝不编造。
//
// domesticKeywords 可为空（无国内基线）；RSS/摘取缺精确分数时由调用方标注 precision=partial。
func ComputeScores(in SignalInput, domesticKeywords []string) Scores {
	velocity := 0.0
	if in.Score != nil && in.AgeHours > 0 {
		slope := float64(*in.Score) / math.Pow(math.Max(in.AgeHours, 0.5), 1.2)
		velocity = math.Min(100, slope*10)
	}

	debateRatio := 0.0
	debateScore := 0.0
	if in.NumComments != nil {
		score := 1
		if in.Score != nil && *in.Score > 1 {
			score = *in.Score
		}
		debateRatio = float64(*in.NumComments) / float64(score)
		debateScore = math.Min(100, debateRatio*30)
	}
	bandsView := false
	if in.UpvoteRatio != nil && *in.UpvoteRatio >= 0.55 && *in.UpvoteRatio <= 0.78 {
		bandsView = true
	}
	if bandsView && in.NumComments != nil && *in.NumComments >= 50 {
		debateScore = math.Min(100, debateScore+25)
	}

	gap := classifyGap(in, domesticKeywords)
	signalType := classifyType(in, debateScore, bandsView)

	return Scores{
		VelocityScore:  round2(velocity),
		DebateRatio:    round3(debateRatio),
		CrossBorderGap: gap,
		RiskFlags:      DetectRisk(in.TitleOrig, in.Summary, false),
		SignalType:     signalType,
	}
}

// classifyGap 信息差分级：无国内基线 → unknown；命中半数以上 → low；少量命中 → medium；
// 零命中且信号偏热 → high。
func classifyGap(in SignalInput, domestic []string) string {
	if len(domestic) == 0 {
		return "unknown"
	}
	kw := BilingualKeywords(in.TitleOrig, in.Summary)
	if len(kw) == 0 {
		return "unknown"
	}
	domSet := map[string]bool{}
	for _, d := range domestic {
		domSet[strings.ToLower(strings.TrimSpace(d))] = true
	}
	hit := 0
	for _, k := range kw {
		if domSet[k] {
			hit++
		}
	}
	ratio := float64(hit) / float64(len(kw))
	switch {
	case ratio >= 0.5:
		return "low"
	case ratio > 0:
		return "medium"
	default:
		return "high"
	}
}

// classifyType 按词表与争议分判定信号类型；争议优先，其次痛点 / 工具 / 案例，兜底趋势爆发。
func classifyType(in SignalInput, debateScore float64, bandsView bool) SignalType {
	text := strings.ToLower(in.TitleOrig + " " + in.Summary)
	has := func(words []string) bool {
		for _, w := range words {
			if strings.Contains(text, w) {
				return true
			}
		}
		return false
	}
	if debateScore >= 60 || (bandsView && in.NumComments != nil && *in.NumComments >= 80) {
		return TypeDebate
	}
	if has(painKeywords) {
		return TypePainPoint
	}
	if has(toolKeywords) {
		return TypeToolShowcase
	}
	if has(caseKeywords) {
		return TypeCaseStudy
	}
	return TypeTrendBreakout
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }
func round3(v float64) float64 { return math.Round(v*1000) / 1000 }
