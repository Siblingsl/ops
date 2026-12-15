package app

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"ops/internal/platformfmt"
)

// D-232：平台/形态清单的唯一真源是 platformfmt 注册表。本守卫扫描 internal/app 非测试源码，
// 禁止残留旧的第二份清单（FormatMatrix / formatMatrix / platformNames / formatNames），
// 也禁止手抄形态 key 枚举或字面列表。
//
// 白名单：
//   - *_test.go（测试文件内的旧名/快照字符串不受本守卫约束）；
//   - internal/platformfmt（注册表自身，不在本目录扫描范围）；
//   - 迁移 SQL（internal/db/migrations，非 .go，不在本目录扫描范围）。
//
// 真实可失败依据（守卫不是空转）：
//   - 任一非测试 .go 写回 `var formatMatrix = ...`、`platformNames[platform]` 或
//     `formatNames[format]`，标识符正则 \b(...)\b 会命中并报违规；
//   - 手写 `enumOf("long_article", "micro_post")`、schema 内联
//     `"enum":["long_article"]`，或 `[]string{"long_article", "micro_post"}` 这类含 ≥2
//     注册表形态 key 的字面列表会被检出；
//   - 形态 key 集合本身由注册表 available 形态派生（registryFormatKeys），守卫内不另抄清单。
//
// 注意：按平台/形态做条件分派的 `== "comic"`、`case "card_post":` 这类分支判断属于 §4.8
// 等价分派表，不是清单枚举，不在本守卫范围。

var (
	legacyIdentRe = regexp.MustCompile(`\b(FormatMatrix|formatMatrix|platformNames|formatNames)\b`)
	enumCallRe    = regexp.MustCompile(`enumOf\(([^)]*)\)`)
	inlineEnumRe  = regexp.MustCompile(`"enum"\s*:\s*\[[^\]]*\]`)
	sliceLitRe    = regexp.MustCompile(`\[\]string\{[^}]*\}`)
	quotedLitRe   = regexp.MustCompile("`([^`]+)`|\"([^\"]+)\"")
)

// registryFormatKeys 返回注册表全部 available 形态 key 集合（守卫唯一引用的形态清单来源）。
func registryFormatKeys() map[string]bool {
	keys := map[string]bool{}
	for _, p := range platformfmt.AvailablePlatforms() {
		for _, f := range platformfmt.Formats(p.Key, false) {
			keys[f.Key] = true
		}
	}
	return keys
}

// literalsIn 抽取一段源码中的反引号/双引号字符串字面量内容。
func literalsIn(segment string) []string {
	matches := quotedLitRe.FindAllStringSubmatch(segment, -1)
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		if m[1] != "" {
			out = append(out, m[1])
		} else {
			out = append(out, m[2])
		}
	}
	return out
}

// stripGoComments 移除 Go 源码中的行/块注释，保留字符串字面量内容与换行；
// 守卫只统计代码标识符与 schema 字面量，注释内的旧名不计为残留。
func stripGoComments(src string) string {
	runes := []rune(src)
	var b strings.Builder
	i, n := 0, len(runes)
	for i < n {
		c := runes[i]
		switch c {
		case '"':
			b.WriteRune(c)
			i++
			for i < n {
				d := runes[i]
				b.WriteRune(d)
				if d == '\\' && i+1 < n {
					b.WriteRune(runes[i+1])
					i += 2
					continue
				}
				if d == '"' {
					i++
					break
				}
				i++
			}
		case '`':
			b.WriteRune(c)
			i++
			for i < n {
				d := runes[i]
				b.WriteRune(d)
				if d == '`' {
					i++
					break
				}
				i++
			}
		case '/':
			if i+1 < n && runes[i+1] == '/' {
				for i < n && runes[i] != '\n' {
					i++
				}
				continue
			}
			if i+1 < n && runes[i+1] == '*' {
				i += 2
				for i+1 < n && !(runes[i] == '*' && runes[i+1] == '/') {
					if runes[i] == '\n' {
						b.WriteRune('\n')
					}
					i++
				}
				i += 2
				continue
			}
			b.WriteRune(c)
			i++
		default:
			b.WriteRune(c)
			i++
		}
	}
	return b.String()
}

// handwrittenFormatViolations 对单个非测试源码文件跑四类检查，返回违规描述列表。
func handwrittenFormatViolations(name, text string, formatKeys map[string]bool) []string {
	var violations []string
	code := stripGoComments(text)

	if loc := legacyIdentRe.FindString(code); loc != "" {
		violations = append(violations, "残留旧兼容标识符 "+loc)
	}

	// enumOf(...) 调用：参数里出现注册表形态 key 即视为手写枚举，必须走 availableFormatKeys()。
	for _, match := range enumCallRe.FindAllStringSubmatch(code, -1) {
		for _, lit := range literalsIn(match[1]) {
			if formatKeys[lit] {
				violations = append(violations, "enumOf 手写形态枚举 "+lit)
				break
			}
		}
	}

	// schema 内联 "enum":[...]：元素里出现注册表形态 key 即视为手写枚举。
	for _, match := range inlineEnumRe.FindAllStringSubmatch(code, -1) {
		for _, lit := range literalsIn(match[0]) {
			if formatKeys[lit] {
				violations = append(violations, "schema 内联手写形态枚举 "+lit)
				break
			}
		}
	}

	// []string{...} 字面列表：含 ≥2 注册表形态 key 即视为手抄形态列表。
	for _, match := range sliceLitRe.FindAllStringSubmatch(code, -1) {
		count := 0
		for _, lit := range literalsIn(match[0]) {
			if formatKeys[lit] {
				count++
			}
		}
		if count >= 2 {
			violations = append(violations, "手抄形态 key 列表 "+match[0])
		}
	}

	return violations
}

// TestLegacyFormatRefsAbsent 扫描 internal/app 全部非测试 .go 源码，确保旧清单与手抄枚举零残留。
func TestLegacyFormatRefsAbsent(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	formatKeys := registryFormatKeys()
	var files []string
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		files = append(files, name)
	}

	var violations []string
	for _, name := range files {
		src, err := os.ReadFile(filepath.Clean(name))
		if err != nil {
			t.Fatal(err)
		}
		for _, v := range handwrittenFormatViolations(name, string(src), formatKeys) {
			violations = append(violations, name+": "+v)
		}
	}
	if len(violations) > 0 {
		t.Fatalf("D-232 守卫拦截：internal/app 非测试源码残留旧平台/形态清单或手抄形态枚举/列表：\n  %s\n"+
			"形态清单必须来自 platformfmt 注册表（availableFormatKeys / platformfmt.Formats 等）。",
			strings.Join(violations, "\n  "))
	}
}

// TestGuardMatcherCatchesHandwrittenFormatEnum 自检守卫匹配器确实能识别违规写法，
// 防止守卫被放宽成无意义空转。
func TestGuardMatcherCatchesHandwrittenFormatEnum(t *testing.T) {
	formatKeys := registryFormatKeys()
	if len(formatKeys) == 0 {
		t.Fatal("注册表 available 形态为空，守卫基线不成立")
	}

	synthetic := map[string]string{
		"旧兼容变量":     `var platformNames = map[string]string{"wechat_mp": "公众号"}`,
		"手写 enumOf": `pBodyF("format", enumOf("long_article", "micro_post"), false)`,
		"内联 enum":   `{"type":"string","enum":["long_article","micro_post"]}`,
		"字面列表":      `var legacy = []string{"long_article", "micro_post"}`,
	}
	for label, src := range synthetic {
		if v := handwrittenFormatViolations("synthetic", src, formatKeys); len(v) == 0 {
			t.Errorf("守卫匹配器未识别违规写法（%s）：%s", label, src)
		}
	}

	// 反例：注册表派生枚举与单个条件分派分支不应被误判。
	clean := []string{
		`pBodyF("format", enumOf(availableFormatKeys()...), false)`,
		`if contentFormat == "comic" { return true }`,
	}
	for _, src := range clean {
		if v := handwrittenFormatViolations("clean", src, formatKeys); len(v) > 0 {
			t.Errorf("守卫误判合规写法 %s：%v", src, v)
		}
	}
}
