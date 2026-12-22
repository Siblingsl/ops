package app

import (
	"strings"
	"testing"
)

// UB-15-2 规则单测：只覆盖纯函数分支，不依赖数据库与真实模型。
// 样本摘录来自 docs/42-evidence/RC-08/writing-real/ 归档真稿，已脱敏（无作品 ID、无 token）。

func TestTitlePromiseCount(t *testing.T) {
	cases := []struct {
		title string
		want  int
	}{
		{"把团队周报从“流水账”改回“决策单”：我们删掉了哪四栏", 4},
		{"租房书桌改造｜300 块预算，我只花了这三处", 3},
		{"通勤 40 分钟攒出 3 个选题库", 0},
		{"一个人同时做公众号和小红书，为什么别把同一篇稿子直接复制", 0},
		{"", 0},
	}
	for _, c := range cases {
		if got := TitlePromiseCount(c.title); got != c.want {
			t.Errorf("TitlePromiseCount(%q) = %d, want %d", c.title, got, c.want)
		}
	}
}

func TestCheckRequiredPoints_Wc04Columns(t *testing.T) {
	sections := []WritingSection{
		{Heading: "先说结论：问题在模板，不在态度", Body: "周报写得很满却读不出重点。问题通常不在态度，而在模板。模板如果只让人按“本周完成 / 下周计划 / 个人心得”填充，写的人会自然去交代动作。"},
		{Heading: "把问题摆出来：翻到后面才看到卡点", Body: "常见周报里，“本周完成 / 下周计划 / 个人心得”这类栏目，容易把过程写满。"},
		{Heading: "确定读者：上级和协作方不是来看动作数量的", Body: "填每一项前先判断：当前结论、风险或卡点、需要谁参与。缺判断的栏目先合并到备注。"},
		{Heading: "栏目一：把本周完成改成结论与状态", Body: "先把本周完成这四个字换掉。这个栏目建议直接改成结论与状态。每个事项只保留当前结论、进度状态、与目标的偏差。"},
	}
	points := []WritingPoint{
		{Key: "栏目一：本周完成 → 结论与状态", Aliases: []string{"本周完成", "结论与状态", "栏目一"}},
		{Key: "栏目二：下周计划", Aliases: []string{"下周计划", "栏目二"}},
		{Key: "栏目三：个人心得", Aliases: []string{"个人心得", "栏目三"}},
		{Key: "栏目四：风险与待拍板", Aliases: []string{"风险", "卡点", "待拍板", "栏目四"}},
	}
	got := CheckRequiredPoints(sections, points)
	byKey := map[string]PointCoverage{}
	for _, cov := range got {
		byKey[cov.Point] = cov
	}
	if !byKey["栏目一：本周完成 → 结论与状态"].Covered {
		t.Error("栏目一应被正文覆盖")
	}
	for _, missing := range []string{"栏目二：下周计划", "栏目三：个人心得"} {
		if !byKey[missing].Missing {
			t.Errorf("%s 应判为缺失（基线：标题四栏只写完一栏）", missing)
		}
	}
	// 栏目四在正文仅以提问形式出现，没有独立展开位，应标 shallow。
	if !byKey["栏目四：风险与待拍板"].Shallow {
		t.Error("栏目四仅被点名、缺展开位，应标 shallow")
	}
}

func TestCheckRequiredPoints_CoveredMissingShallow(t *testing.T) {
	sections := []WritingSection{
		{Heading: "台灯：先补光源", Body: "台灯这一步先看夹式或屏挂式，预算按约 60 到 150 元看，能夹能挂，搬家也好带走。"},
		{Heading: "理线：先把桌面收干净", Body: ""},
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
		t.Error("台灯要点应覆盖且带例证/价格位")
	}
	if !byKey["桌面理线"].Missing {
		t.Error("理线要点空段落，应判缺失")
	}
	if !byKey["增高支架"].Missing {
		t.Error("增高支架要点未出现，应判缺失")
	}
}

func TestQuickWrite_H1StripAndSkeleton(t *testing.T) {
	raw := `# 每天通勤 40 分钟，我怎么攒出 3 个选题库

我不在地铁上硬写长文。通勤路上只随手记，周末挑最痛的一条写。

## 抽屉：听到的原话

通勤路上听到一句能用上的话，我先记原话。

不展开。
不补逻辑。
不当场写成文章。

这个抽屉只放当时听到的那句话。`

	stripped := QuickWriteStripH1(raw)
	if strings.Contains(stripped, "# 每天通勤") {
		t.Error("一级标题行应被移除")
	}
	if !strings.Contains(stripped, "## 抽屉：听到的原话") {
		t.Error("二级标题应保留")
	}

	skeleton, reasons := DetectOutlineSkeleton(raw)
	if !skeleton {
		t.Error("xhs-06 归档样本应判为提纲式骨架")
	}
	if len(reasons) == 0 {
		t.Error("骨架原因不能为空")
	}

	prose := `## 周末整理素材

周六晚上我把通勤记下的三条原话翻出来，挑最有感触的一条展开写。先写当时对方说的原句，再补我自己遇到的场景，最后整理成一段可以直接用的笔记。整个过程大概半小时，写完顺手存在选题库里。`
	if ok, _ := DetectOutlineSkeleton(prose); ok {
		t.Error("成段成文的样本不应判为骨架")
	}
}

func TestWritingQualityAddons_Integrity(t *testing.T) {
	addons := WritingQualityAddons()
	if len(addons) != 4 {
		t.Fatalf("应有 4 类返工样本提示词片段，got %d", len(addons))
	}
	seen := map[string]bool{}
	forbidden := []string{"批量", "一键", "全部确认", "自动发布", "定时", "群发", "publish-all"}
	required := map[string][]string{
		"UB-15-2/1": {"逐项交代", "自检", "缺失"},
		"UB-15-2/2": {"分别交代", "两端", "不得补写", "可见占位符"},
		"UB-15-2/3": {"每个要点至少 1 句", "动作", "不得补写", "可见占位符"},
		"UB-15-2/4": {"一级标题", "提纲式骨架", "完整句子", "否定短句"},
	}
	for _, a := range addons {
		if a.ID == "" || a.Title == "" || strings.TrimSpace(a.Prompt) == "" {
			t.Errorf("addon %q 字段不完整", a.ID)
		}
		if seen[a.ID] {
			t.Errorf("addon ID 重复：%s", a.ID)
		}
		seen[a.ID] = true
		for _, bad := range forbidden {
			if strings.Contains(a.Prompt, bad) {
				t.Errorf("addon %q 含禁用指令词 %q", a.ID, bad)
			}
		}
		for _, want := range required[a.ID] {
			if !strings.Contains(a.Prompt, want) {
				t.Errorf("addon %q 缺少必需要素 %q", a.ID, want)
			}
		}
	}
}
