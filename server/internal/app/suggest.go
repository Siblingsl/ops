package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/ai"
	"ops/internal/platformfmt"
)

// D-232 §4.9：形态建议与账号风格识别（两个只读建议接口，仅返回建议不写业务表）。
// 失败/全非法时重试 1 次（共 2 次尝试），仍失败返回 degraded:true 的 HTTP 200 确定性结果，不得 5xx 阻塞建作品。

type formatSuggestion struct {
	Format string `json:"format"`
	Label  string `json:"label"`
	Family string `json:"family"`
	Score  int    `json:"score"`
	Fit    string `json:"fit"`
	Reason string `json:"reason"`
}

type formatSuggestAIOutput struct {
	Suggestions []struct {
		Format string `json:"format"`
		Score  int    `json:"score"`
		Reason string `json:"reason"`
	} `json:"suggestions"`
	Recommended string `json:"recommended"`
}

type profileSuggestAIOutput struct {
	PositioningTags  []string `json:"positioning_tags"`
	PreferredFormats []string `json:"preferred_formats"`
	StyleSummary     string   `json:"style_summary"`
	PersonaTone      string   `json:"persona_tone"`
}

// runSuggestJSON 执行一次 JSON 建议任务：解析、校验或模型调用失败共重试 1 次（最多 2 次尝试）。
func (s *Server) runSuggestJSON(ctx context.Context, t aiTask, out any, validate func() error) (*aiResult, error) {
	t.JSON = true
	var last error
	for attempt := 0; attempt < 2; attempt++ {
		res, err := s.runAI(ctx, t, nil)
		if err != nil {
			last = err
			continue
		}
		reflect.ValueOf(out).Elem().SetZero()
		raw := ai.ExtractJSON(res.Text)
		parseErr := json.Unmarshal([]byte(raw), out)
		if parseErr != nil {
			if completed := completeJSONBrackets(res.Text); completed != raw && json.Valid([]byte(completed)) {
				reflect.ValueOf(out).Elem().SetZero()
				parseErr = json.Unmarshal([]byte(completed), out)
			}
		}
		if parseErr != nil {
			last = parseErr
			t.User += "\n\n上一次输出不符合要求：" + parseErr.Error() + "。只输出修正后的 JSON。"
			continue
		}
		if validate != nil {
			if err := validate(); err != nil {
				last = err
				t.User += "\n\n上一次输出不符合要求：" + err.Error() + "。只输出修正后的 JSON。"
				continue
			}
		}
		return res, nil
	}
	return nil, last
}

// degradedFormatSuggestions 按 preferred_formats 顺序 → content_format → 平台默认形态生成去重后的降级建议（最多 3 个）。
func degradedFormatSuggestions(a *Account) []formatSuggestion {
	keys := make([]string, 0, 3)
	seen := map[string]bool{}
	add := func(k string) {
		k = strings.TrimSpace(k)
		if k == "" || seen[k] || len(keys) >= 3 || !platformfmt.Valid(a.Platform, k) {
			return
		}
		seen[k] = true
		keys = append(keys, k)
	}
	for _, k := range a.PreferredFormats {
		add(k)
	}
	add(a.ContentFormat)
	if def, ok := platformfmt.DefaultFormat(a.Platform); ok {
		add(def)
	}
	out := make([]formatSuggestion, 0, len(keys))
	for i, key := range keys {
		fam, _ := platformfmt.Family(a.Platform, key)
		fit := "good"
		if i == 0 {
			fit = "best"
		}
		out = append(out, formatSuggestion{
			Format: key,
			Label:  platformfmt.FormatLabel(a.Platform, key),
			Family: fam,
			Score:  60 - i*10,
			Fit:    fit,
			Reason: "按账号偏好推荐",
		})
	}
	return out
}

func (s *Server) formatSuggest(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	var in struct {
		Topic        string `json:"topic"`
		Title        string `json:"title"`
		OutlineHint  string `json:"outline_hint"`
		SourceWorkID string `json:"source_work_id"`
	}
	if err := decodeOptional(r, &in); err != nil {
		return err
	}
	topic := strings.TrimSpace(in.Topic)
	title := strings.TrimSpace(in.Title)
	outlineHint := strings.TrimSpace(in.OutlineHint)
	sourceWorkID := strings.TrimSpace(in.SourceWorkID)
	if topic == "" && title == "" && sourceWorkID == "" {
		return validation("请至少提供主题、标题或来源作品")
	}
	ctx := r.Context()
	var srcLine string
	if sourceWorkID != "" {
		wid, e := uuid.Parse(sourceWorkID)
		if e != nil {
			return validationFields("来源作品无效", map[string]string{"source_work_id": "来源作品无效"})
		}
		var wt, wf, ws string
		e = s.db.QueryRow(ctx, `SELECT title, coalesce(content_format,''), coalesce(summary,'')
			FROM work WHERE id=$1 AND account_id=$2 AND deleted_at IS NULL`,
			wid, a.ID).Scan(&wt, &wf, &ws)
		if e == pgx.ErrNoRows {
			return errNotFound
		}
		if e != nil {
			return e
		}
		srcLine = fmt.Sprintf("来源作品：《%s》（形态：%s）\n摘要：%s", truncateRunes(wt, 80), platformfmt.FormatLabel(a.Platform, wf), truncateRunes(ws, 600))
	}
	prof, err := s.loadProfile(ctx, a.ID)
	if err != nil {
		return err
	}
	var formats strings.Builder
	for _, f := range platformfmt.Formats(a.Platform, false) {
		fmt.Fprintf(&formats, "- %s（%s）：%s\n", f.Key, f.Label, f.AIBrief)
	}
	var input strings.Builder
	if topic != "" {
		fmt.Fprintf(&input, "主题：%s\n", truncateRunes(topic, 300))
	}
	if title != "" {
		fmt.Fprintf(&input, "标题：%s\n", truncateRunes(title, 120))
	}
	if outlineHint != "" {
		fmt.Fprintf(&input, "大纲提示：%s\n", truncateRunes(outlineHint, 800))
	}
	if srcLine != "" {
		input.WriteString(srcLine + "\n")
	}
	preferred := a.PreferredFormats
	if preferred == nil {
		preferred = []string{}
	}
	prefText := "（无）"
	if len(preferred) > 0 {
		prefText = strings.Join(preferred, "、")
	}
	user := fmt.Sprintf(`## 平台与账号
平台：%s（%s）
账号默认形态：%s；常用形态偏好：%s

## 账号定位档案
%s
## 可选形态（format 必须使用以下平台内 key）
%s
## 本次输入
%s
## 任务说明
根据平台可用形态、账号画像与本次输入，给出最合适的作品形态建议（1–3 个即可，按推荐程度从高到低排序）。
- format 只能从上面「可选形态」的 key 中选择
- score 为 0–100 的整数，表示适合程度
- reason 用不超过 60 字说明理由，不得编造输入中没有的事实

## 输出格式
只输出 JSON：{"suggestions":[{"format":"long_article","score":86,"reason":"推荐理由"}],"recommended":"long_article"}`,
		platformfmt.PlatformLabel(a.Platform), a.Platform, platformfmt.FormatLabel(a.Platform, a.ContentFormat), prefText,
		s.profileText(ctx, a, prof, nil), formats.String(), input.String())
	task := aiTask{Type: "format_suggest", Account: a, User: user, Bare: true, SkipStyle: true}
	var aiOut formatSuggestAIOutput
	var filtered []formatSuggestion
	recommended := ""
	validate := func() error {
		items := make([]formatSuggestion, 0, len(aiOut.Suggestions))
		for _, raw := range aiOut.Suggestions {
			key := strings.TrimSpace(raw.Format)
			if !platformfmt.Valid(a.Platform, key) {
				continue
			}
			score := raw.Score
			if score < 0 {
				score = 0
			}
			if score > 100 {
				score = 100
			}
			fam, _ := platformfmt.Family(a.Platform, key)
			items = append(items, formatSuggestion{
				Format: key, Label: platformfmt.FormatLabel(a.Platform, key), Family: fam,
				Score: score, Reason: truncateRunes(strings.TrimSpace(raw.Reason), 60),
			})
		}
		if len(items) == 0 {
			return fmt.Errorf("未返回任何该平台支持的内容形态")
		}
		sort.SliceStable(items, func(i, j int) bool { return items[i].Score > items[j].Score })
		seen := map[string]bool{}
		uniq := make([]formatSuggestion, 0, len(items))
		for _, it := range items {
			if seen[it.Format] {
				continue
			}
			seen[it.Format] = true
			uniq = append(uniq, it)
		}
		for i := range uniq {
			switch {
			case i == 0:
				uniq[i].Fit = "best"
			case i < 3:
				uniq[i].Fit = "good"
			default:
				uniq[i].Fit = "possible"
			}
		}
		rec := strings.TrimSpace(aiOut.Recommended)
		if !seen[rec] {
			rec = uniq[0].Format
		}
		filtered, recommended = uniq, rec
		return nil
	}
	res, err := s.runSuggestJSON(ctx, task, &aiOut, validate)
	if err != nil {
		fallback := degradedFormatSuggestions(a)
		rec := ""
		if len(fallback) > 0 {
			rec = fallback[0].Format
		}
		return ok(w, map[string]any{"suggestions": fallback, "recommended": rec, "degraded": true, "model": ""})
	}
	model := ""
	if res != nil && res.CallID != uuid.Nil {
		_ = s.db.QueryRow(ctx, `SELECT model FROM ai_call WHERE id=$1`, res.CallID).Scan(&model)
	}
	if filtered == nil {
		filtered = []formatSuggestion{}
	}
	return ok(w, map[string]any{"suggestions": filtered, "recommended": recommended, "degraded": false, "model": model})
}

// normalizeProfileSuggest 按 D-232 §4.9 归一化账号风格识别输出：读标签去空去重 ≤8（每个 ≤12 字）、
// 形态只保留平台 available 项（≤8），摘要与语气按上限截断。
func normalizeProfileSuggest(a *Account, out *profileSuggestAIOutput) {
	tags := make([]string, 0, 8)
	seen := map[string]bool{}
	for _, tag := range out.PositioningTags {
		tag = strings.TrimSpace(tag)
		if tag == "" {
			continue
		}
		tag = truncateRunes(tag, 12)
		if seen[tag] {
			continue
		}
		seen[tag] = true
		tags = append(tags, tag)
		if len(tags) >= 8 {
			break
		}
	}
	formats := make([]string, 0, len(out.PreferredFormats))
	seenF := map[string]bool{}
	for _, f := range out.PreferredFormats {
		f = strings.TrimSpace(f)
		if f == "" || seenF[f] || !platformfmt.Valid(a.Platform, f) {
			continue
		}
		seenF[f] = true
		formats = append(formats, f)
		if len(formats) >= 8 {
			break
		}
	}
	out.PositioningTags = tags
	out.PreferredFormats = formats
	out.StyleSummary = truncateRunes(strings.TrimSpace(out.StyleSummary), 120)
	out.PersonaTone = truncateRunes(strings.TrimSpace(out.PersonaTone), 30)
}

func (s *Server) profileSuggest(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	var in struct {
		Refresh bool `json:"refresh"`
	}
	if err := decodeOptional(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	prof, err := s.loadProfile(ctx, a.ID)
	if err != nil {
		return err
	}
	var styleBuf strings.Builder
	srows, err := s.db.Query(ctx, `SELECT title, content_md FROM style_sample
		WHERE account_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 5`, a.ID)
	if err != nil {
		return err
	}
	n := 0
	for srows.Next() {
		var st, sm string
		if err := srows.Scan(&st, &sm); err != nil {
			srows.Close()
			return err
		}
		n++
		fmt.Fprintf(&styleBuf, "### 样本 %d：%s\n%s\n\n", n, strings.TrimSpace(st), truncateRunes(strings.TrimSpace(sm), 500))
	}
	if err := srows.Err(); err != nil {
		srows.Close()
		return err
	}
	srows.Close()
	if n == 0 {
		styleBuf.WriteString("（无风格样本）\n")
	}
	var worksBuf strings.Builder
	freq := map[string]int{}
	wrows, err := s.db.Query(ctx, `SELECT title, coalesce(content_format,'') FROM work
		WHERE account_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 20`, a.ID)
	if err != nil {
		return err
	}
	wn := 0
	for wrows.Next() {
		var wt, wf string
		if err := wrows.Scan(&wt, &wf); err != nil {
			wrows.Close()
			return err
		}
		wn++
		fmt.Fprintf(&worksBuf, "- %s（%s）\n", truncateRunes(strings.TrimSpace(wt), 80), platformfmt.FormatLabel(a.Platform, wf))
		if wf != "" {
			freq[wf]++
		}
	}
	if err := wrows.Err(); err != nil {
		wrows.Close()
		return err
	}
	wrows.Close()
	if wn == 0 {
		worksBuf.WriteString("（暂无作品）\n")
	}
	distKeys := make([]string, 0, len(freq))
	for k := range freq {
		distKeys = append(distKeys, k)
	}
	sort.Slice(distKeys, func(i, j int) bool {
		if freq[distKeys[i]] != freq[distKeys[j]] {
			return freq[distKeys[i]] > freq[distKeys[j]]
		}
		return distKeys[i] < distKeys[j]
	})
	var dist []string
	for _, k := range distKeys {
		dist = append(dist, fmt.Sprintf("%s×%d", platformfmt.FormatLabel(a.Platform, k), freq[k]))
	}
	distText := "（暂无）"
	if len(dist) > 0 {
		distText = strings.Join(dist, "、")
	}
	var formats strings.Builder
	for _, f := range platformfmt.Formats(a.Platform, false) {
		fmt.Fprintf(&formats, "- %s（%s）\n", f.Key, f.Label)
	}
	preferred := a.PreferredFormats
	if preferred == nil {
		preferred = []string{}
	}
	prefText := "（无）"
	if len(preferred) > 0 {
		prefText = strings.Join(preferred, "、")
	}
	tagsText := "（无）"
	if len(prof.PositioningTags) > 0 {
		tagsText = strings.Join(prof.PositioningTags, "、")
	}
	bannedText := "（无）"
	if len(prof.BannedWords) > 0 {
		bannedText = strings.Join(prof.BannedWords, "、")
	}
	user := fmt.Sprintf(`## 平台与账号
平台：%s（%s）
账号名：%s
账号补充说明：%s
默认形态：%s；常用形态偏好：%s

## 现有定位档案
定位标签：%s
目标读者：%s
人设与语气：%s
禁用词：%s
风格摘要：%s

## 风格样本（最多 5 条）
%s## 近期作品与形态分布（最多 20 条）
%s形态分布：%s

## 平台可用形态（preferred_formats 只能使用以下 key）
%s
## 任务说明
只根据以上信息识别账号风格与形态偏好，不要编造未体现的信息；无法判断的字段留空。
- positioning_tags：最多 8 个，每个不超过 12 字，去重
- preferred_formats：只能从平台可用形态 key 中选择
- style_summary：不超过 120 字
- persona_tone：不超过 30 字

## 输出格式
只输出 JSON：{"positioning_tags":["标签"],"preferred_formats":["long_article"],"style_summary":"风格摘要","persona_tone":"人设与语气"}`,
		platformfmt.PlatformLabel(a.Platform), a.Platform, a.Name, a.TypeNote,
		platformfmt.FormatLabel(a.Platform, accountPreferredFormat(a)), prefText,
		tagsText, prof.TargetAudience, prof.PersonaTone, bannedText, prof.StyleSummary,
		styleBuf.String(), worksBuf.String(), distText, formats.String())
	task := aiTask{Type: "profile_suggest", Account: a, User: user, Bare: true, SkipStyle: true}
	var aiOut profileSuggestAIOutput
	validate := func() error {
		normalizeProfileSuggest(a, &aiOut)
		if len(aiOut.PositioningTags) == 0 && len(aiOut.PreferredFormats) == 0 && aiOut.StyleSummary == "" && aiOut.PersonaTone == "" {
			return fmt.Errorf("建议结果没有任何可用字段")
		}
		return nil
	}
	_, err = s.runSuggestJSON(ctx, task, &aiOut, validate)
	if err != nil {
		return ok(w, map[string]any{
			"positioning_tags":  []string{},
			"preferred_formats": []string{},
			"style_summary":     "",
			"persona_tone":      "",
			"degraded":          true,
		})
	}
	normalizeProfileSuggest(a, &aiOut)
	if aiOut.PositioningTags == nil {
		aiOut.PositioningTags = []string{}
	}
	if aiOut.PreferredFormats == nil {
		aiOut.PreferredFormats = []string{}
	}
	return ok(w, map[string]any{
		"positioning_tags":  aiOut.PositioningTags,
		"preferred_formats": aiOut.PreferredFormats,
		"style_summary":     aiOut.StyleSummary,
		"persona_tone":      aiOut.PersonaTone,
		"degraded":          false,
	})
}
