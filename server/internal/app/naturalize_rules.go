package app

import (
	"regexp"
	"strings"

	"github.com/google/uuid"
)

// B-05 / D-234：自然化改写（去 AI 腔）写作质量辅助。
// 口径边界：只做常见 AI 腔特征的逐段检测与改写建议，由作者逐条采用；
// 不做任何对抗性操作，可见文案与指标不承诺通过平台判定。
// 本文件为纯规则库，不访问数据库、不调用模型。

// NaturalizeSection 是规则分析的输入单位（一段正文 = 一个 work_section）。
type NaturalizeSection struct {
	ID        uuid.UUID
	Heading   string
	ContentMD string
}

// NaturalizeFinding 定位到段落与具体片段的一条自然化建议线索。
type NaturalizeFinding struct {
	SectionID uuid.UUID `json:"section_id"`
	RuleID    string    `json:"rule_id"`
	Label     string    `json:"label"`
	Severity  string    `json:"severity"`
	Excerpt   string    `json:"excerpt"`
	Message   string    `json:"message"`
	Hint      string    `json:"hint"`
	Start     int       `json:"start"` // 按 rune 计的起始偏移
	End       int       `json:"end"`   // 按 rune 计的结束偏移
}

type naturalizeRule struct {
	ID       string
	Label    string
	Severity string
	Hint     string
	Message  string
	Pattern  *regexp.Regexp
	// perSectionCap 限制单条规则在一段内给出的线索条数，避免刷屏。
	perSectionCap int
}

var naturalizeRules = []naturalizeRule{
	{
		ID: "transition_overload", Label: "连接词堆砌", Severity: "medium",
		Message: "过渡连接词偏多，句式像模板串联", Hint: "删掉连接词，直接用事实或动作承接上下句",
		Pattern:       regexp.MustCompile(`首先|其次|再次|再者|最后|综上所述|总而言之|总的来说|由此可见|不难发现|值得注意的是|与此同时|据此可见`),
		perSectionCap: 3,
	},
	{
		ID: "template_opening", Label: "模板化开头", Severity: "medium",
		Message: "开头偏模板化，读者还没看到具体内容", Hint: "从一个具体场景、动作或观点开头",
		Pattern:       regexp.MustCompile(`在这个[^，。；,]{1,20}的时代|随着[^，。；,]{1,18}的(发展|进步|不断提高)|在当今社会|众所周知，|现如今，|如今，随着`),
		perSectionCap: 1,
	},
	{
		ID: "template_ending", Label: "模板化结尾", Severity: "low",
		Message: "结尾偏模板化，可以落回具体动作或结论", Hint: "结尾给一个可执行的小动作或明确结论",
		Pattern:       regexp.MustCompile(`总之，|综上所述，|最后，希望|感谢大家的阅读|今天的分享就到这里|希望这篇文章对你有帮助`),
		perSectionCap: 1,
	},
	{
		ID: "vague_adjective", Label: "空泛修饰", Severity: "low",
		Message: "形容词偏空泛，建议换成具体细节", Hint: "补具体场景、数据或感受，删去空泛形容词",
		Pattern:       regexp.MustCompile(`非常|极其|格外|超级|完美|卓越|深厚|巨大|极大|出色|良好|丰富`),
		perSectionCap: 2,
	},
	{
		ID: "triple_parallel", Label: "三段式排比", Severity: "medium",
		Message: "排比结构偏工整，像 AI 成文的三段式", Hint: "拆成长短不一的句子，保留一层意思即可",
		Pattern:       regexp.MustCompile(`是[^。；]{1,18}是[^。；]{1,18}更是[^。；]{1,18}|不仅[^。；]{1,18}还[^。；]{1,18}甚至[^。；]{1,18}`),
		perSectionCap: 1,
	},
	{
		ID: "over_summary", Label: "过度总结", Severity: "low",
		Message: "收尾在复述总结，缺少新的落点", Hint: "去掉复述，落到本段最想让读者记住的一点",
		Pattern:       regexp.MustCompile(`以上就是|本文介绍|本文通过|通过以上内容|我们可以看到|这篇文章介绍了`),
		perSectionCap: 1,
	},
	{
		ID: "buzzword", Label: "行业套话", Severity: "low",
		Message: "行业套话偏多，建议用具体说法替代", Hint: "换成作者自己的说法，讲清具体做法",
		Pattern:       regexp.MustCompile(`赋能|抓手|闭环|链路|颗粒度|底层逻辑|护城河|破圈|心智|沉淀|打法|组合拳`),
		perSectionCap: 2,
	},
}

// naturalizeSentenceSplit 按句末标点切分，保留句子原文（不含分隔符）。
func naturalizeSentenceSplit(text string) []string {
	parts := strings.FieldsFunc(text, func(r rune) bool {
		switch r {
		case '。', '！', '？', '!', '?', '\n', ';', '；':
			return true
		}
		return false
	})
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if strings.TrimSpace(p) != "" {
			out = append(out, strings.TrimSpace(p))
		}
	}
	return out
}

// runePrefix 返回句子前 n 个 rune，用于相邻句开头重复检测。
func runePrefix(s string, n int) string {
	runes := []rune(s)
	if len(runes) <= n {
		return s
	}
	return string(runes[:n])
}

// findRepeatedPattern 检测相邻两句开头重复（相同前两个字）造成的单调句式。
func findRepeatedPattern(sec NaturalizeSection, content string, out *[]NaturalizeFinding) {
	sentences := naturalizeSentenceSplit(content)
	for i := 1; i < len(sentences); i++ {
		prev, cur := sentences[i-1], sentences[i]
		if len([]rune(prev)) < 4 || len([]rune(cur)) < 4 {
			continue
		}
		if runePrefix(prev, 2) == runePrefix(cur, 2) {
			excerpt := cur
			if len([]rune(excerpt)) > 40 {
				excerpt = string([]rune(excerpt)[:40]) + "…"
			}
			*out = append(*out, NaturalizeFinding{
				SectionID: sec.ID, RuleID: "repeated_pattern", Label: "重复句式", Severity: "medium",
				Excerpt: excerpt, Message: "相邻两句开头重复，句式单调", Hint: "变换第二句的开头，或合并这两句",
			})
			return // 每段只报一次最明显的相邻重复
		}
	}
}

// AnalyzeNaturalize 对一组段落运行规则，返回按段落定位的线索；纯函数，不改库。
func AnalyzeNaturalize(sections []NaturalizeSection) []NaturalizeFinding {
	findings := []NaturalizeFinding{}
	for _, sec := range sections {
		content := strings.TrimSpace(sec.ContentMD)
		if content == "" {
			continue
		}
		for _, rule := range naturalizeRules {
			matches := rule.Pattern.FindAllStringIndex(content, -1)
			cap := rule.perSectionCap
			if cap > len(matches) {
				cap = len(matches)
			}
			for i := 0; i < cap; i++ {
				m := matches[i]
				matched := content[m[0]:m[1]]
				start := runeLen(content[:m[0]])
				end := start + runeLen(matched)
				findings = append(findings, NaturalizeFinding{
					SectionID: sec.ID, RuleID: rule.ID, Label: rule.Label, Severity: rule.Severity,
					Excerpt: matched, Message: rule.Message, Hint: rule.Hint, Start: start, End: end,
				})
			}
		}
		findRepeatedPattern(sec, content, &findings)
	}
	return findings
}

// naturalizeSummary 汇总线索数量与规则分布，供侧栏本地台账展示。
func naturalizeSummary(findings []NaturalizeFinding) map[string]any {
	byRule := map[string]int{}
	sections := map[uuid.UUID]bool{}
	for _, f := range findings {
		byRule[f.RuleID]++
		sections[f.SectionID] = true
	}
	return map[string]any{
		"findings":               len(findings),
		"sections_with_findings": len(sections),
		"by_rule":                byRule,
	}
}

// naturalizeRuleLabel 供模型建议与侧栏文案使用的规则名兜底。
func naturalizeRuleLabel(ruleID string) string {
	for _, r := range naturalizeRules {
		if r.ID == ruleID {
			return r.Label
		}
	}
	if ruleID == "repeated_pattern" {
		return "重复句式"
	}
	return ruleID
}
