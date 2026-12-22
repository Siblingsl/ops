package app

// B-15 / UB-15-2 写作质量回归规则。
//
// 本文件只放：① 多要点覆盖/详略分配规则；② 快写体裁自检（一级标题泄漏、提纲式骨架）；
// ③ 四类返工样本对应的提示词片段（addon）。规则为纯函数，不读库、不调模型、不发 HTTP。
//
// 接线边界：既有提示词构造点（outline/section_draft/titles/organize_notes）由 UINT-W3
// 按本文件导出的 addon 接入；本工单不修改 server.go / routes_register.go / agent_catalog 等共享文件，
// 不新增路由、不批量、不自动发布。

import (
	"strings"
	"unicode/utf8"
)

// WritingSection 是规则核查用的段落文本，与作品表结构解耦。
type WritingSection struct {
	Heading string
	Body    string
}

// WritingPoint 是一篇作品必须覆盖的要点（来自标题列举、观点或任务书）。
type WritingPoint struct {
	Key     string
	Aliases []string
}

// PointCoverage 是单要点覆盖与详略核查结果。
type PointCoverage struct {
	Point       string `json:"point"`
	Covered     bool   `json:"covered"`
	Sentences   int    `json:"sentences"`
	HasEvidence bool   `json:"has_evidence"`
	Shallow     bool   `json:"shallow"`
	Missing     bool   `json:"missing"`
}

// evidenceMarkers 是“展开/例证位”的弱标记：动作动词、价格单位或数字。
var evidenceMarkers = []string{
	"把", "用", "选", "夹", "挂", "放", "记", "拍", "挑",
	"元", "块", "价格", "预算",
}

// countSentences 按句末标点与换行切分，统计非空句子数。
func countSentences(body string) int {
	if strings.TrimSpace(body) == "" {
		return 0
	}
	seps := []rune{'。', '！', '？', '!', '?', '\n'}
	count := 0
	cur := strings.TrimSpace(body)
	for _, sep := range seps {
		parts := strings.Split(cur, string(sep))
		next := make([]string, 0, len(parts))
		for _, p := range parts {
			if strings.TrimSpace(p) != "" {
				next = append(next, strings.TrimSpace(p))
			}
		}
		cur = strings.Join(next, "。")
	}
	for _, p := range strings.Split(cur, "。") {
		if strings.TrimSpace(p) != "" {
			count++
		}
	}
	return count
}

// stripQuotedEnumerations 去掉引号内的罗列（如旧模板“本周完成 / 下周计划 / 个人心得”），
// 避免把被批评的旧栏目名误判为正文已覆盖的要点。
func stripQuotedEnumerations(text string) string {
	var b strings.Builder
	inQuote := false
	for _, r := range text {
		switch r {
		case '“', '「', '‘':
			inQuote = true
		case '”', '」', '’':
			inQuote = false
		case '"':
			inQuote = !inQuote
		default:
			if !inQuote {
				b.WriteRune(r)
			}
		}
	}
	return b.String()
}

func pointMentioned(text string, point WritingPoint) bool {
	plain := stripQuotedEnumerations(text)
	if strings.Contains(plain, point.Key) {
		return true
	}
	for _, alias := range point.Aliases {
		if alias != "" && strings.Contains(plain, alias) {
			return true
		}
	}
	return false
}

func hasEvidenceSlot(text string, sentences int) bool {
	if sentences < 1 {
		return false
	}
	for _, m := range evidenceMarkers {
		if strings.Contains(text, m) {
			return true
		}
	}
	for _, r := range text {
		if r >= '0' && r <= '9' {
			return true
		}
	}
	return false
}

// bodyMentions 判断要点是否在段落正文（非小标题）中出现。
func bodyMentions(body string, point WritingPoint) bool {
	plain := stripQuotedEnumerations(body)
	if strings.Contains(plain, point.Key) {
		return true
	}
	for _, alias := range point.Aliases {
		if alias != "" && strings.Contains(plain, alias) {
			return true
		}
	}
	return false
}

// CheckRequiredPoints 核查每个必备要点是否在正文中出现并得到展开。
// 小标题点名可计入覆盖，但句子数与例证位只从正文统计，避免标题呼应被当成展开。
func CheckRequiredPoints(sections []WritingSection, points []WritingPoint) []PointCoverage {
	out := make([]PointCoverage, 0, len(points))
	for _, point := range points {
		var matchedBodies []string
		sentences := 0
		matched := false
		for _, sec := range sections {
			if bodyMentions(sec.Body, point) {
				matched = true
				matchedBodies = append(matchedBodies, sec.Body)
				sentences += countSentences(sec.Body)
			} else if pointMentioned(sec.Heading, point) {
				// 小标题点名只计入覆盖，不贡献句子数与例证位。
				matched = true
			}
		}
		joined := strings.Join(matchedBodies, "\n")
		covered := matched && sentences >= 1
		ev := hasEvidenceSlot(joined, sentences)
		out = append(out, PointCoverage{
			Point:       point.Key,
			Covered:     covered,
			Sentences:   sentences,
			HasEvidence: ev,
			Shallow:     covered && (sentences < 2 || !ev),
			Missing:     !covered,
		})
	}
	return out
}

// CheckPointDepth 在覆盖核查之上标注“详略不足”：要点虽出现，但展开句不足或缺例证位。
func CheckPointDepth(sections []WritingSection, points []WritingPoint) []PointCoverage {
	return CheckRequiredPoints(sections, points)
}

// chineseNumeral 把标题里的中文数量词转为整数；无法识别返回 0。
func chineseNumeral(s string) int {
	digits := map[rune]int{'一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10}
	for _, r := range s {
		if v, ok := digits[r]; ok {
			return v
		}
		if r >= '0' && r <= '9' {
			return int(r - '0')
		}
	}
	return 0
}

// isCountRune 判断是否为数字或中文数量词（四~九不在「一~十」连续区间内，需按集合判断）。
func isCountRune(r rune) bool {
	if r >= '0' && r <= '9' {
		return true
	}
	_, ok := map[rune]bool{'一': true, '二': true, '两': true, '三': true, '四': true, '五': true, '六': true, '七': true, '八': true, '九': true, '十': true}[r]
	return ok
}

// titlePromiseUnits 是标题列举承诺的单位词。
var titlePromiseUnits = []string{"栏", "处", "端", "个", "件", "项", "点", "抽屉", "步"}

// titlePromiseContext 是标题枚举语境标记；数量词紧邻单位词但无此语境时，不视为“承诺几项”。
var titlePromiseContext = []rune{'哪', '这', '几', '共', '只', '各', '第', '多'}

// TitlePromiseCount 解析标题承诺交代的项目数量（如“哪四栏”“这三处”“两端”）。
// 识别不到明确数量时返回 0，调用方不得据此推断“无承诺”。
func TitlePromiseCount(title string) int {
	title = strings.TrimSpace(title)
	if title == "" {
		return 0
	}
	runes := []rune(title)
	for _, unit := range titlePromiseUnits {
		unitRunes := []rune(unit)
		ridx := -1
		for ri := 0; ri+len(unitRunes) <= len(runes); ri++ {
			if string(runes[ri:ri+len(unitRunes)]) == unit {
				ridx = ri
				break
			}
		}
		if ridx < 0 {
			continue
		}
		start := ridx
		for start > 0 && isCountRune(runes[start-1]) {
			start--
		}
		n := chineseNumeral(string(runes[start:ridx]))
		if n <= 0 {
			continue
		}
		lo := start - 8
		if lo < 0 {
			lo = 0
		}
		window := string(runes[lo:ridx])
		for _, c := range titlePromiseContext {
			if strings.ContainsRune(window, c) {
				return n
			}
		}
	}
	return 0
}

// CheckTitlePromises 核对标题承诺的项目是否都被正文覆盖；返回承诺数量与缺失要点。
func CheckTitlePromises(title string, sections []WritingSection, points []WritingPoint) (int, []string) {
	promise := TitlePromiseCount(title)
	missing := []string{}
	for _, cov := range CheckRequiredPoints(sections, points) {
		if cov.Missing {
			missing = append(missing, cov.Point)
		}
	}
	return promise, missing
}

// quickWriteSkeleton 阈值：单句成段占比、篇幅上限与否定短句条数。
const (
	quickWriteSkeletonMinParagraphs       = 3
	quickWriteSkeletonSingleSentenceRatio = 0.6
	quickWriteSkeletonMaxChars            = 400
	quickWriteSkeletonNegationLines       = 3
)

// QuickWriteStripH1 移除快写正文里误入的 Markdown 一级标题（# 开头），保留二级标题（## ）。
// 一级标题应与作品标题一致，不应作为正文段落写入。
func QuickWriteStripH1(md string) string {
	lines := strings.Split(md, "\n")
	kept := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "# ") {
			continue
		}
		kept = append(kept, line)
	}
	return strings.TrimSpace(strings.Join(kept, "\n"))
}

// DetectOutlineSkeleton 判定快写产物是否为提纲式骨架。返回是否骨架与逐条原因。
// 判定只依赖文本结构与句式，不替模型效果打分。
func DetectOutlineSkeleton(md string) (bool, []string) {
	reasons := []string{}
	trimmed := strings.TrimSpace(md)
	if trimmed == "" {
		return true, []string{"空正文"}
	}

	// 1) 一级标题泄漏进正文（首行为作品标题，不计泄漏）。
	allLines := strings.Split(trimmed, "\n")
	for i := 1; i < len(allLines); i++ {
		if strings.HasPrefix(strings.TrimSpace(allLines[i]), "# ") {
			reasons = append(reasons, "一级标题（# 开头）被写进正文")
			break
		}
	}

	// 2) 段落级骨架：多数段落只有一句话，且整体篇幅偏短。
	paragraphs := strings.Split(trimmed, "\n\n")
	nonEmpty := make([]string, 0, len(paragraphs))
	for _, p := range paragraphs {
		if strings.TrimSpace(p) != "" {
			nonEmpty = append(nonEmpty, strings.TrimSpace(p))
		}
	}
	single := 0
	for _, p := range nonEmpty {
		if countSentences(p) <= 1 {
			single++
		}
	}
	skeletonByRhythm := len(nonEmpty) >= quickWriteSkeletonMinParagraphs &&
		float64(single)/float64(len(nonEmpty)) >= quickWriteSkeletonSingleSentenceRatio &&
		utf8.RuneCountInString(trimmed) <= quickWriteSkeletonMaxChars
	if skeletonByRhythm {
		reasons = append(reasons, "提纲式骨架：单句成段占比过高且篇幅偏短，缺开头钩子与收束")
	}

	// 3) 连续否定短句复读。
	negation := 0
	for _, line := range strings.Split(trimmed, "\n") {
		t := strings.TrimSpace(line)
		if t == "" {
			continue
		}
		if strings.HasPrefix(t, "不") || strings.HasPrefix(t, "别") {
			negation++
		}
	}
	if negation >= quickWriteSkeletonNegationLines {
		reasons = append(reasons, "连续否定短句复读（不展开／不补逻辑／不写一类）")
	}

	// 4) 开头过短，缺场景或结论（跳过小标题行，避免把标题当开头）。
	bodyLines := make([]string, 0, len(nonEmpty))
	for _, line := range strings.Split(trimmed, "\n") {
		t := strings.TrimSpace(line)
		if t != "" && !strings.HasPrefix(t, "## ") {
			bodyLines = append(bodyLines, t)
		}
	}
	if len(bodyLines) > 0 && utf8.RuneCountInString(bodyLines[0]) <= 12 && len(nonEmpty) > 1 {
		reasons = append(reasons, "开头段落过短，缺场景或结论钩子")
	}

	isSkeleton := skeletonByRhythm || negation >= quickWriteSkeletonNegationLines ||
		(len(reasons) >= 2 && strings.Contains(strings.Join(reasons, " "), "一级标题"))
	return isSkeleton, reasons
}

// WritingQualityAddon 是一类返工样本对应的提示词片段。
type WritingQualityAddon struct {
	ID     string
	Title  string
	Prompt string
}

// WritingQualityAddonBlock 按 addon ID 子集拼装提示词片段块；未知 ID 自动忽略。
// 供 outline / section_draft / titles / organize_notes 构造点按需接入。
func WritingQualityAddonBlock(ids ...string) string {
	byID := make(map[string]WritingQualityAddon, 4)
	for _, a := range WritingQualityAddons() {
		byID[a.ID] = a
	}
	var b strings.Builder
	for _, id := range ids {
		a, ok := byID[id]
		if !ok {
			continue
		}
		if b.Len() > 0 {
			b.WriteString("\n")
		}
		b.WriteString("- " + a.Title + "\n" + a.Prompt)
	}
	return strings.TrimSpace(b.String())
}

// WritingQualityAddons 汇总 UB-15-2 四类修复的提示词片段，供 UINT-W3 接入既有提示词构造点。
// 片段只约束写法与自检，不含批量、定时、自动发布或“全部确认”类指令。
func WritingQualityAddons() []WritingQualityAddon {
	return []WritingQualityAddon{
		{
			ID:    "UB-15-2/1",
			Title: "标题多栏完整性自检（wc-04）",
			Prompt: `标题若列举多项（如四栏、三处、两端、三个抽屉、哪几件事），大纲与正文必须逐项交代，不能只写第一项就收尾。
返回前自检：标题承诺的每一项是否都有对应段落与展开；缺项先补全再返回；若素材不足以补全，必须列出缺失项并提示重生成，不得省略缺口。`,
		},
		{
			ID:    "UB-15-2/2",
			Title: "跨平台要点覆盖（wc-05）",
			Prompt: `标题包含多个平台时，正文必须分别交代每个平台的读者、结构与动作，两端篇幅对称；禁止一端详写、另一端一句带过。
事实与平台经验判断须有素材出处；素材中没有的具体数据、出处或案例不得补写，也不要输出【待核实】/TODO/TBD 等可见占位符，改用不含虚构细节的限定表述或直接略去；流程提示语（如占位说明、填写步骤）不得写进正文。`,
		},
		{
			ID:    "UB-15-2/3",
			Title: "多要点详略分配（xhs-05）",
			Prompt: `多要点题材按要点分配篇幅：每个要点至少 1 句展开，可附一个动作、例证或价格区间；不得只详写其中一点，其余仅点名。
没有素材依据的具体数据、品牌或链接不得补写；缺数据时不要输出【待核实】/TODO/TBD 等可见占位符，直接省略具体数字或改用定性表述，由作者后续补充。`,
		},
		{
			ID:    "UB-15-2/4",
			Title: "快写成文，禁一级标题与提纲骨架（xhs-06）",
			Prompt: `快写初稿必须成段成文：不要输出 Markdown 一级标题（# 开头），不要列提纲式骨架；每个要点用完整句子展开，开头有一句场景或结论，结尾有收束。
不要连续使用「不展开／不补逻辑／不写」一类否定短句；避免连续多行以“不”或“别”开头的起句（全文此类短句起句不超过 2 处）；观点之后要落到具体动作、场景或例证。`,
		},
	}
}
