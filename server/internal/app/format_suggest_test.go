package app

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"
)

// D-232 §4.9：形态建议接口（过滤/排序/fit/降级/校验/权限/不落库）。

func suggestNewAccount(t *testing.T, name string, preferred []string) (Account, string) {
	t.Helper()
	body := map[string]any{"platform": "xhs", "name": name, "content_format": "image_note"}
	if preferred != nil {
		body["preferred_formats"] = preferred
	}
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", body, &a)
	return a, "/api/v1/accounts/" + a.ID.String()
}

// suggestViewer 创建 viewer 角色的独立客户端（同工作区）。
func suggestViewer(t *testing.T, prefix string) *guestClient {
	t.Helper()
	guest := env.registerClient(t, prefix+"-"+uuid.NewString()[:8], testPassword)
	t.Cleanup(func() { guest.restore(env) })
	guest.restore(env)
	var invite struct {
		Code string `json:"code"`
	}
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": "viewer", "max_uses": 1, "days": 1}, &invite)
	guest.mustJSON(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": invite.Code, "switch": true}, nil)
	var me struct {
		CSRF string `json:"csrf_token"`
	}
	guest.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
	guest.csrf = me.CSRF
	return guest
}

func TestFormatSuggestFiltersOrdersAndDoesNotWrite(t *testing.T) {
	env.llm.ResetReplies()
	t.Cleanup(func() { env.llm.ResetReplies() })
	a, path := suggestNewAccount(t, "D232形态建议", []string{"list_note"})
	longReason := strings.Repeat("好", 70)
	reply, _ := json.Marshal(map[string]any{
		"suggestions": []map[string]any{
			{"format": "bogus", "score": 100, "reason": "非法形态"},
			{"format": "card_post", "score": 130, "reason": longReason},
			{"format": "comic", "score": 80, "reason": "漫画"},
			{"format": "card_post", "score": 40, "reason": "重复形态"},
		},
		"recommended": "bogus",
	})
	env.llm.PushRepliesFor("任务：format_suggest", string(reply))
	var out struct {
		Suggestions []formatSuggestion `json:"suggestions"`
		Recommended string             `json:"recommended"`
		Degraded    bool               `json:"degraded"`
		Model       string             `json:"model"`
	}
	env.mustJSON(t, "POST", path+"/format-suggest", map[string]any{"topic": "如何做用户增长"}, &out)
	if out.Degraded {
		t.Fatal("valid reply should not degrade")
	}
	if out.Model == "" {
		t.Fatal("model should be reported on success")
	}
	if len(out.Suggestions) != 2 {
		t.Fatalf("suggestions should filter invalid and dedupe: %+v", out.Suggestions)
	}
	first, second := out.Suggestions[0], out.Suggestions[1]
	if first.Format != "card_post" || first.Label != "图文卡片" || first.Family != "card" || first.Score != 100 || first.Fit != "best" {
		t.Fatalf("first suggestion: %+v", first)
	}
	if utf8.RuneCountInString(first.Reason) != 60 {
		t.Fatalf("reason should be truncated to 60 runes, got %d", utf8.RuneCountInString(first.Reason))
	}
	if second.Format != "comic" || second.Score != 80 || second.Fit != "good" || second.Label != "漫画" || second.Family != "comic" {
		t.Fatalf("second suggestion: %+v", second)
	}
	if out.Recommended != "card_post" {
		t.Fatalf("recommended should fall back to first valid: %q", out.Recommended)
	}
	if out.Suggestions[0].Reason == longReason {
		t.Fatal("reason should be truncated")
	}
	var calls int
	if err := env.srv.db.QueryRow(context.Background(), `SELECT count(*) FROM ai_call WHERE account_id=$1 AND task_type='format_suggest'`, a.ID).Scan(&calls); err != nil || calls != 1 {
		t.Fatalf("ai_call format_suggest count=%d err=%v", calls, err)
	}
	var works int
	if err := env.srv.db.QueryRow(context.Background(), `SELECT count(*) FROM work WHERE account_id=$1`, a.ID).Scan(&works); err != nil || works != 0 {
		t.Fatalf("format-suggest must not create works: %d %v", works, err)
	}
}

func TestFormatSuggestValidationDegradeAndViewer(t *testing.T) {
	env.llm.ResetReplies()
	t.Cleanup(func() { env.llm.ResetReplies() })
	_, path := suggestNewAccount(t, "D232形态建议降级", []string{"comic", "card_post"})

	// 至少提供 topic/title/source_work_id 之一。
	env.expectErr(t, "POST", path+"/format-suggest", map[string]any{"outline_hint": "只有大纲提示"}, "validation_failed")
	// source_work_id 非法与越权。
	env.expectErr(t, "POST", path+"/format-suggest", map[string]any{"source_work_id": "not-a-uuid"}, "validation_failed")
	other, otherPath := suggestNewAccount(t, "D232形态建议他人作品", nil)
	var otherWork Work
	env.mustJSON(t, "POST", otherPath+"/works", map[string]string{"title": "别人的作品"}, &otherWork)
	env.expectErr(t, "POST", path+"/format-suggest", map[string]any{"source_work_id": otherWork.ID.String()}, "not_found")
	_ = other

	// 全非法重试 1 次后降级：preferred_formats → content_format → 平台默认，去重最多 3 个。
	invalid := `{"suggestions":[{"format":"bogus","score":90,"reason":"非法"}],"recommended":"bogus"}`
	env.llm.PushRepliesFor("任务：format_suggest", invalid, invalid)
	env.llm.ResetRequests()
	var degraded struct {
		Suggestions []formatSuggestion `json:"suggestions"`
		Recommended string             `json:"recommended"`
		Degraded    bool               `json:"degraded"`
		Model       string             `json:"model"`
	}
	env.mustJSON(t, "POST", path+"/format-suggest", map[string]any{"title": "降级测试"}, &degraded)
	if !degraded.Degraded || degraded.Model != "" {
		t.Fatalf("should degrade without model: %+v", degraded)
	}
	if len(degraded.Suggestions) != 3 {
		t.Fatalf("degraded suggestions: %+v", degraded.Suggestions)
	}
	wantKeys := []string{"comic", "card_post", "image_note"}
	for i, want := range wantKeys {
		if degraded.Suggestions[i].Format != want || degraded.Suggestions[i].Reason != "按账号偏好推荐" {
			t.Fatalf("degraded[%d]=%+v want %s", i, degraded.Suggestions[i], want)
		}
	}
	if degraded.Recommended != "comic" || degraded.Suggestions[0].Fit != "best" {
		t.Fatalf("degraded recommended/fit: %+v", degraded)
	}
	calls := 0
	for _, req := range env.llm.Requests() {
		if strings.Contains(req, "任务：format_suggest") {
			calls++
		}
	}
	if calls != 2 {
		t.Fatalf("should retry once (2 attempts), got %d", calls)
	}

	// viewer 403（处理函数内显式 requireEditor）。
	guest := suggestViewer(t, "fs-viewer")
	guest.expectErr(t, "POST", path+"/format-suggest", map[string]any{"topic": "x"}, "forbidden")
}

func TestFormatSuggestSourceWorkOK(t *testing.T) {
	env.llm.ResetReplies()
	t.Cleanup(func() { env.llm.ResetReplies() })
	_, path := suggestNewAccount(t, "D232形态建议来源作品", nil)
	var wk Work
	env.mustJSON(t, "POST", path+"/works", map[string]string{"title": "来源作品标题", "content_format": "card_post"}, &wk)
	env.llm.PushRepliesFor("任务：format_suggest", `{"suggestions":[{"format":"comic","score":88,"reason":"适合漫画"}],"recommended":"comic"}`)
	env.llm.ResetRequests()
	var out struct {
		Suggestions []formatSuggestion `json:"suggestions"`
		Recommended string             `json:"recommended"`
		Degraded    bool               `json:"degraded"`
	}
	env.mustJSON(t, "POST", path+"/format-suggest", map[string]any{"source_work_id": wk.ID.String()}, &out)
	if out.Degraded || out.Recommended != "comic" || len(out.Suggestions) != 1 {
		t.Fatalf("source work suggestion: %+v", out)
	}
	found := false
	for _, req := range env.llm.Requests() {
		if strings.Contains(req, "任务：format_suggest") && strings.Contains(req, "来源作品标题") {
			found = true
		}
	}
	if !found {
		t.Fatal("prompt should include source work title")
	}
}
