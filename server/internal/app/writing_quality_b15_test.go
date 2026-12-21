package app

import (
	"strings"
	"testing"
)

// B-15 接线回归：addon 选择、标题承诺完整性、要点覆盖/详略、快写去 H1。
// 样本口径与 docs/42-evidence/RC-08/regression/fixtures/regression-cases.json 一致，已脱敏。

func TestB15_AddonBlockSelection(t *testing.T) {
	if got := WritingQualityAddonBlock(); got != "" {
		t.Errorf("空子集应返回空块，got %q", got)
	}
	block := WritingQualityAddonBlock("UB-15-2/1", "UB-15-2/4")
	for _, want := range []string{"标题多栏完整性自检", "快写成文"} {
		if !strings.Contains(block, want) {
			t.Errorf("块应包含 %q", want)
		}
	}
	for _, unwanted := range []string{"跨平台要点覆盖", "多要点详略分配"} {
		if strings.Contains(block, unwanted) {
			t.Errorf("块不应包含未选 addon %q", unwanted)
		}
	}
	// 未知 ID 忽略，不抛错。
	if got := WritingQualityAddonBlock("UB-15-2/99"); got != "" {
		t.Errorf("未知 ID 应忽略，got %q", got)
	}
}

func TestB15_TitlePromiseCompleteness(t *testing.T) {
	sections := []WritingSection{
		{Heading: "先说结论", Body: "问题在模板，不在态度。模板按固定栏目填充，写的人自然去交代动作。"},
		{Heading: "栏目一：把本周完成改成结论与状态", Body: "先把本周完成这四个字换掉。这个栏目建议直接改成结论与状态，每个事项只保留当前结论、进度状态与偏差。"},
	}
	points := []WritingPoint{
		{Key: "栏目一：本周完成 → 结论与状态", Aliases: []string{"本周完成", "结论与状态"}},
		{Key: "栏目二：下周计划", Aliases: []string{"下周计划"}},
		{Key: "栏目三：个人心得", Aliases: []string{"个人心得"}},
		{Key: "栏目四：风险与待拍板", Aliases: []string{"风险", "卡点"}},
	}
	title := "把团队周报从“流水账”改回“决策单”：我们删掉了哪四栏"
	promise, missing := CheckTitlePromises(title, sections, points)
	if promise != 4 {
		t.Errorf("标题承诺应为 4 栏，got %d", promise)
	}
	missingSet := map[string]bool{}
	for _, m := range missing {
		missingSet[m] = true
	}
	for _, want := range []string{"栏目二：下周计划", "栏目三：个人心得", "栏目四：风险与待拍板"} {
		if !missingSet[want] {
			t.Errorf("%s 应判为缺失", want)
		}
	}
}

func TestB15_XhsPointCoverageAndDepth(t *testing.T) {
	sections := []WritingSection{
		{Heading: "台灯：先补光源", Body: "台灯这一步先看夹式或屏挂式，预算按约 60 到 150 元看，能夹能挂，搬家也好带走。"},
		{Heading: "理线：先把桌面收干净", Body: ""},
		{Heading: "增高支架", Body: "支架这一项我没放，桌面还够高。"},
	}
	points := []WritingPoint{
		{Key: "台灯光源", Aliases: []string{"台灯", "光源"}},
		{Key: "桌面理线", Aliases: []string{"理线", "走线"}},
		{Key: "增高支架", Aliases: []string{"增高", "支架"}},
	}
	got := CheckRequiredPoints(sections, points)
	byKey := map[string]PointCoverage{}
	for _, cov := range got {
		byKey[cov.Point] = cov
	}
	if !byKey["台灯光源"].Covered || !byKey["台灯光源"].HasEvidence {
		t.Error("台灯应覆盖且带例证/价格位")
	}
	if !byKey["桌面理线"].Missing {
		t.Error("理线空段落应判缺失")
	}
	if !byKey["增高支架"].Shallow {
		t.Error("增高支架仅一句带过，应判 shallow")
	}
}

func TestB15_QuickWriteStripH1(t *testing.T) {
	raw := "# 作品标题行\n\n正文第一段。\n\n## 二级小标题\n\n正文第二段。\n# 又一个误入的一级标题\n"
	stripped := QuickWriteStripH1(raw)
	if strings.Contains(stripped, "# 作品标题行") || strings.Contains(stripped, "# 又一个") {
		t.Error("一级标题行应被全部移除")
	}
	if !strings.Contains(stripped, "## 二级小标题") {
		t.Error("二级标题应保留")
	}
	if !strings.Contains(stripped, "正文第一段") || !strings.Contains(stripped, "正文第二段") {
		t.Error("正文应保留")
	}
}

func TestB15_ParseMDSectionsStripsH1(t *testing.T) {
	parts := parseMDSections("# 误入的一级标题\n\n## 小标题一\n\n正文一。\n\n# 第二个一级标题\n\n## 小标题二\n\n正文二。")
	if len(parts) != 2 {
		t.Fatalf("want 2 parts, got %d: %#v", len(parts), parts)
	}
	if parts[0].Heading != "小标题一" || parts[1].Heading != "小标题二" {
		t.Fatalf("headings: %#v", parts)
	}
	if strings.Contains(parts[0].Body, "# ") || strings.Contains(parts[1].Body, "# ") {
		t.Error("一级标题行不应进入正文")
	}
}
