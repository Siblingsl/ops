package app

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

// D-232 §4.9：账号风格识别接口（归一化/过滤/降级/不落库/权限）。

func TestProfileSuggestNormalizesAndDoesNotWrite(t *testing.T) {
	env.llm.ResetReplies()
	t.Cleanup(func() { env.llm.ResetReplies() })
	a, path := suggestNewAccount(t, "D232风格识别", []string{"list_note"})
	env.mustJSON(t, "PATCH", path, map[string]any{"type_note": "职场效率账号"}, nil)
	ctx := context.Background()
	if _, err := env.srv.db.Exec(ctx, `UPDATE account_profile SET positioning_tags='{干货教程型}', target_audience='转型工程师',
		persona_tone='克制', banned_words='{夸张}', style_summary='旧摘要' WHERE account_id=$1`, a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO style_sample (account_id, title, content_md) VALUES ($1,'风格样本标题','样本正文内容')`, a.ID); err != nil {
		t.Fatal(err)
	}
	var wk Work
	env.mustJSON(t, "POST", path+"/works", map[string]string{"title": "近期作品：效率复盘"}, &wk)

	tags := []string{"干货", " 干货 ", "", strings.Repeat("长", 15)}
	for i := 0; i < 8; i++ {
		tags = append(tags, "标签"+strings.Repeat("甲", i))
	}
	reply, _ := json.Marshal(map[string]any{
		"positioning_tags":  tags,
		"preferred_formats": []string{"card_post", "bogus", "card_post", "list_note"},
		"style_summary":     strings.Repeat("风", 150),
		"persona_tone":      strings.Repeat("稳", 40),
	})
	env.llm.PushRepliesFor("任务：profile_suggest", string(reply))
	env.llm.ResetRequests()
	var out struct {
		PositioningTags  []string `json:"positioning_tags"`
		PreferredFormats []string `json:"preferred_formats"`
		StyleSummary     string   `json:"style_summary"`
		PersonaTone      string   `json:"persona_tone"`
		Degraded         bool     `json:"degraded"`
	}
	env.mustJSON(t, "POST", path+"/profile-suggest", map[string]any{}, &out)
	if out.Degraded {
		t.Fatal("valid reply should not degrade")
	}
	if len(out.PositioningTags) != 8 {
		t.Fatalf("tags should be deduped/capped at 8: %+v", out.PositioningTags)
	}
	seen := map[string]bool{}
	for _, tag := range out.PositioningTags {
		if tag == "" || seen[tag] || utf8.RuneCountInString(tag) > 12 {
			t.Fatalf("bad tag %q in %+v", tag, out.PositioningTags)
		}
		seen[tag] = true
	}
	if out.PositioningTags[0] != "干货" {
		t.Fatalf("first tag: %q", out.PositioningTags[0])
	}
	if len(out.PreferredFormats) != 2 || out.PreferredFormats[0] != "card_post" || out.PreferredFormats[1] != "list_note" {
		t.Fatalf("formats should filter invalid/dedupe: %+v", out.PreferredFormats)
	}
	if utf8.RuneCountInString(out.StyleSummary) != 120 || utf8.RuneCountInString(out.PersonaTone) != 30 {
		t.Fatalf("summary/persona truncation: %d/%d", utf8.RuneCountInString(out.StyleSummary), utf8.RuneCountInString(out.PersonaTone))
	}
	// 只建议不落库：画像与常用形态保持原值。
	var dbTags []string
	var dbSummary, dbPersona string
	if err := env.srv.db.QueryRow(ctx, `SELECT positioning_tags, style_summary, persona_tone FROM account_profile WHERE account_id=$1`, a.ID).Scan(&dbTags, &dbSummary, &dbPersona); err != nil {
		t.Fatal(err)
	}
	if strings.Join(dbTags, ",") != "干货教程型" || dbSummary != "旧摘要" || dbPersona != "克制" {
		t.Fatalf("profile should stay unchanged: tags=%v summary=%q persona=%q", dbTags, dbSummary, dbPersona)
	}
	var dbPref []string
	if err := env.srv.db.QueryRow(ctx, `SELECT preferred_formats FROM platform_account WHERE id=$1`, a.ID).Scan(&dbPref); err != nil {
		t.Fatal(err)
	}
	if strings.Join(dbPref, ",") != "list_note" {
		t.Fatalf("preferred_formats should stay unchanged: %v", dbPref)
	}
	// 输入来源进入提示词。
	promptOK := false
	for _, req := range env.llm.Requests() {
		if strings.Contains(req, "任务：profile_suggest") && strings.Contains(req, "D232风格识别") &&
			strings.Contains(req, "职场效率账号") && strings.Contains(req, "转型工程师") &&
			strings.Contains(req, "风格样本标题") && strings.Contains(req, "近期作品：效率复盘") {
			promptOK = true
		}
	}
	if !promptOK {
		t.Fatal("profile-suggest prompt should include account/profile/style sample/recent work inputs")
	}
	var calls int
	if err := env.srv.db.QueryRow(ctx, `SELECT count(*) FROM ai_call WHERE account_id=$1 AND task_type='profile_suggest'`, a.ID).Scan(&calls); err != nil || calls != 1 {
		t.Fatalf("ai_call profile_suggest count=%d err=%v", calls, err)
	}
}

func TestProfileSuggestDegradeAndViewer(t *testing.T) {
	env.llm.ResetReplies()
	t.Cleanup(func() { env.llm.ResetReplies() })
	_, path := suggestNewAccount(t, "D232风格识别降级", nil)

	env.llm.PushRepliesFor("任务：profile_suggest", "不是 JSON", "仍然不是 JSON")
	env.llm.ResetRequests()
	st, body := env.do("POST", path+"/profile-suggest", map[string]any{})
	if st != 200 {
		t.Fatalf("degraded profile-suggest status=%d body=%s", st, body)
	}
	if !strings.Contains(string(body), `"positioning_tags":[]`) || !strings.Contains(string(body), `"preferred_formats":[]`) || !strings.Contains(string(body), `"degraded":true`) {
		t.Fatalf("degraded body should have empty arrays and degraded:true: %s", body)
	}
	var out struct {
		PositioningTags  []string `json:"positioning_tags"`
		PreferredFormats []string `json:"preferred_formats"`
		StyleSummary     string   `json:"style_summary"`
		PersonaTone      string   `json:"persona_tone"`
		Degraded         bool     `json:"degraded"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	if !out.Degraded || len(out.PositioningTags) != 0 || len(out.PreferredFormats) != 0 || out.StyleSummary != "" || out.PersonaTone != "" {
		t.Fatalf("degraded output: %+v", out)
	}
	calls := 0
	for _, req := range env.llm.Requests() {
		if strings.Contains(req, "任务：profile_suggest") {
			calls++
		}
	}
	if calls != 2 {
		t.Fatalf("should retry once (2 attempts), got %d", calls)
	}

	// 输出全是非法值/空字段也视为失败并重试，最终降级。
	empty := `{"positioning_tags":[],"preferred_formats":["bogus"],"style_summary":"","persona_tone":""}`
	env.llm.PushRepliesFor("任务：profile_suggest", empty, empty)
	env.llm.ResetRequests()
	var degraded struct {
		Degraded bool `json:"degraded"`
	}
	env.mustJSON(t, "POST", path+"/profile-suggest", map[string]any{"refresh": true}, &degraded)
	if !degraded.Degraded {
		t.Fatal("all-empty/all-invalid output should degrade")
	}

	guest := suggestViewer(t, "ps-viewer")
	guest.expectErr(t, "POST", path+"/profile-suggest", map[string]any{}, "forbidden")
}
