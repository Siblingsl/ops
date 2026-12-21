package app

import (
	"testing"

	"github.com/google/uuid"
)

func idsOf(findings []NaturalizeFinding) map[string][]string {
	out := map[string][]string{}
	for _, f := range findings {
		out[f.RuleID] = append(out[f.RuleID], f.Excerpt)
	}
	return out
}

// 负例：口语化、有具体场景的正文不应命中任何规则。
func TestNaturalizeRulesNegative(t *testing.T) {
	sec := NaturalizeSection{ID: uuid.New(), Heading: "会议表", ContentMD: "上周三下午，我连开了四个会。回到工位时，才发现上午答应同事的方案还没动。" +
		"后来我做了一张很简单的表：会议名、结论、下一步谁负责。一周下来，我推掉了两个和我关系不大的会，剩下的会平均缩短了十分钟。"}
	findings := AnalyzeNaturalize([]NaturalizeSection{sec})
	if len(findings) != 0 {
		t.Fatalf("口语化正文不应命中规则，got %d: %+v", len(findings), findings)
	}
}

// 正例：堆砌套话的段落应命中对应规则。
func TestNaturalizeRulesPositive(t *testing.T) {
	sec := NaturalizeSection{ID: uuid.New(), Heading: "开头", ContentMD: "首先，随着新媒体的发展，我们非常重视内容。" +
		"这是态度，是观点，更是立场。其次，以上就是本文介绍的全部内容。"}
	findings := AnalyzeNaturalize([]NaturalizeSection{sec})
	byRule := idsOf(findings)
	want := []string{"transition_overload", "template_opening", "vague_adjective", "triple_parallel", "over_summary"}
	for _, w := range want {
		if _, ok := byRule[w]; !ok {
			t.Fatalf("期望命中规则 %s，got %+v", w, byRule)
		}
	}
}

// 相邻两句开头重复应判为重复句式。
func TestNaturalizeRepeatedPattern(t *testing.T) {
	sec := NaturalizeSection{ID: uuid.New(), Heading: "重复", ContentMD: "我每天早上先列三件事。我每天把最费时的那件放在第一件做。剩下的事按顺手程度排下去。"}
	findings := AnalyzeNaturalize([]NaturalizeSection{sec})
	if _, ok := idsOf(findings)["repeated_pattern"]; !ok {
		t.Fatalf("期望命中 repeated_pattern，got %+v", findings)
	}
}

// 规则按段落隔离：只返回所属段落的线索。
func TestNaturalizePerSectionIsolation(t *testing.T) {
	a := uuid.New()
	b := uuid.New()
	sections := []NaturalizeSection{
		{ID: a, Heading: "A", ContentMD: "首先，综上所述，这套说法很完整。"},
		{ID: b, Heading: "B", ContentMD: "我上周把桌面清出了一条直线，只留今天要用的东西。"},
	}
	findings := AnalyzeNaturalize(sections)
	for _, f := range findings {
		if f.SectionID == b {
			t.Fatalf("B 段不应有线索：%+v", f)
		}
		if f.SectionID != a {
			t.Fatalf("线索归属异常：%+v", f)
		}
	}
	if len(findings) == 0 {
		t.Fatal("A 段应有线索")
	}
}

func TestNaturalizeSummary(t *testing.T) {
	sections := []NaturalizeSection{
		{ID: uuid.New(), Heading: "A", ContentMD: "首先，其次，综上所述。"},
		{ID: uuid.New(), Heading: "B", ContentMD: "非常好用，非常推荐。"},
	}
	findings := AnalyzeNaturalize(sections)
	sum := naturalizeSummary(findings)
	if sum["findings"].(int) != len(findings) {
		t.Fatalf("findings 计数不一致：%+v", sum)
	}
	if sum["sections_with_findings"].(int) != 2 {
		t.Fatalf("应有 2 个段落命中，got %+v", sum)
	}
}
