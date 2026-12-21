package reddit

import (
	"regexp"
	"sort"
	"strings"
	"unicode"
)

// 英文停用词（不含实义判断词，仅剥离功能词）。
var enStopwords = map[string]bool{
	"the": true, "a": true, "an": true, "and": true, "or": true, "but": true,
	"of": true, "to": true, "in": true, "on": true, "for": true, "with": true,
	"is": true, "are": true, "was": true, "were": true, "be": true, "been": true,
	"it": true, "its": true, "this": true, "that": true, "i": true, "you": true,
	"he": true, "she": true, "they": true, "we": true, "have": true, "has": true,
	"had": true, "do": true, "does": true, "did": true, "not": true, "no": true,
	"as": true, "at": true, "by": true, "from": true, "up": true, "out": true,
	"my": true, "your": true, "our": true, "what": true, "how": true, "why": true,
	"when": true, "who": true, "which": true, "can": true, "will": true, "just": true,
}

// riskLexicon 英文高危词表：分类 → 词目。命中即打 risk_flag，不做语义扩写。
var riskLexicon = map[string][]string{
	"violence": {"murder", "kill", "killing", "suicide", "bomb", "shooting", "assault", "rape",
		"torture", "behead", "terrorist", "massacre", "stab", "gunshot", "bloody", "violence", "lynch"},
	"nsfw": {"porn", "nsfw", "nude", "naked", "hentai", "sex", "blowjob", "creampie",
		"onlyfans", "escort", "fetish", "camgirl", "strip club", "orgasm", "masturbat"},
	"political": {"election", "vote", "trump", "biden", "protest", "government", "senator",
		"congress", "parliament", "regime", "dictator", "policy debate", "republican", "democrat"},
	"hate": {"nigger", "nigga", "faggot", "racist", "xenophobe", "antisemitic", "kkk",
		"white supremacist", "chink", "spic", "wetback", "bigot"},
	"disaster": {"earthquake", "tsunami", "hurricane", "flood", "war", "missile", "airstrike",
		"famine", "plague", "mass casualty", "collapse of"},
}

var wordBoundary = regexp.MustCompile(`[a-z0-9']+`)
var cjkRun = regexp.MustCompile(`[\p{Han}]+`)

// NormalizeText 归一化空白与残留标记，保留原文措辞，不做翻译或改写。
func NormalizeText(s string) string {
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.TrimSpace(strings.Join(strings.Fields(s), " "))
	return s
}

// HasCJK 判断文本是否含 CJK 汉字。
func HasCJK(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

// BilingualKeywords 抽取中英双语关键词：英文小写去停用词，CJK 按连续片段归并；
// 去重保序，返回上限 12 个。
func BilingualKeywords(title, summary string) []string {
	seen := map[string]bool{}
	out := []string{}
	push := func(w string) {
		w = strings.TrimSpace(strings.ToLower(w))
		if w == "" || seen[w] {
			return
		}
		seen[w] = true
		out = append(out, w)
	}

	low := strings.ToLower(title + " " + summary)
	for _, m := range wordBoundary.FindAllString(low, -1) {
		if len(m) < 3 || enStopwords[m] {
			continue
		}
		push(m)
	}
	for _, m := range cjkRun.FindAllString(title+" "+summary, -1) {
		// CJK 片段按 2–4 字滑窗归并为可读关键词，避免整句入列。
		r := []rune(m)
		for i := 0; i < len(r); i += 2 {
			end := i + 4
			if end > len(r) {
				end = len(r)
			}
			push(string(r[i:end]))
		}
	}
	if len(out) > 12 {
		out = out[:12]
	}
	sort.Strings(out)
	return out
}

// DetectRisk 按英文高危词表扫描标题与摘录；over18 时追加 over_18 标记。
// 返回去重后的风险标签（空切片表示未命中）。
func DetectRisk(title, summary string, over18 bool) []string {
	hay := strings.ToLower(title + " " + summary)
	flags := []string{}
	added := map[string]bool{}
	add := func(f string) {
		if !added[f] {
			added[f] = true
			flags = append(flags, f)
		}
	}
	for category, words := range riskLexicon {
		for _, w := range words {
			if strings.Contains(hay, w) {
				add(category)
				break
			}
		}
	}
	if over18 {
		add("over_18")
	}
	return flags
}
