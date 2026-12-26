package app

import (
	"context"
	"strings"
	"testing"
)

// TestTPChecksVideoChannelsRules 覆盖 checks.go 的视频号检查规则：
// 短标题 6–16 字、视频描述非空、primary_video/cover_portrait/cover_landscape
// 需登记且规格预检通过。
func TestTPChecksVideoChannelsRules(t *testing.T) {
	env.reauth(t)
	a := tpManifestNewAccount(t, "wechat_channels", "short_video", "视频号检查规则")
	env.reauth(t)
	wk := tpManifestWork(t, a, "视频号检查规则验证", nil, nil)

	ctx := context.WithValue(context.Background(), ctxMember, &identity{WorkspaceID: tpManifestWorkspaceID(t, wk)})
	items, err := env.srv.buildRuleItems(ctx, &wk, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	passed := map[string]bool{}
	for _, item := range items {
		if item.Category != "format" {
			continue
		}
		if field, ok := item.Location["field"].(string); ok {
			passed[field] = item.Passed
		}
	}
	if !passed["title"] {
		t.Fatalf("短标题 10 字应通过格式检查: %+v", items)
	}
	if !passed["body_text"] {
		t.Fatalf("非空视频描述应通过格式检查: %+v", items)
	}
	for _, field := range []string{"media_assets.primary_video", "media_assets.cover_portrait", "media_assets.cover_landscape"} {
		if passed[field] {
			t.Fatalf("未登记素材时 %s 不应通过: %+v", field, items)
		}
	}

	// 三类素材：规格预检通过的参与检查；未通过的仍视为缺失。
	sha := strings.Repeat("b", 64)
	for _, row := range []struct {
		role   string
		mime   string
		name   string
		passed bool
	}{
		{"primary_video", "video/mp4", "demo.mp4", true},
		{"cover_portrait", "image/jpeg", "cover-portrait.jpg", true},
		{"cover_landscape", "image/jpeg", "cover-landscape.jpg", false},
	} {
		if _, err := env.srv.db.Exec(ctx, `INSERT INTO work_media_asset
			(workspace_id, work_id, role, storage_mode, file_name, mime, sha256, spec_check)
			VALUES ($1,$2,$3,'desktop_local',$4,$5,$6,$7::jsonb)`,
			tpManifestWorkspaceID(t, wk), wk.ID, row.role, row.name, row.mime, sha,
			map[string]bool{"passed": row.passed}); err != nil {
			t.Fatal(err)
		}
	}
	items, err = env.srv.buildRuleItems(ctx, &wk, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	passed = map[string]bool{}
	for _, item := range items {
		if item.Category != "format" {
			continue
		}
		if field, ok := item.Location["field"].(string); ok {
			passed[field] = item.Passed
		}
	}
	for _, field := range []string{"media_assets.primary_video", "media_assets.cover_portrait"} {
		if !passed[field] {
			t.Fatalf("已登记且预检通过的 %s 应通过: %+v", field, items)
		}
	}
	if passed["media_assets.cover_landscape"] {
		t.Fatalf("预检未通过的 cover_landscape 不应通过: %+v", items)
	}

	// 短标题 <6 字、描述为空应判失败。
	short := wk
	short.Title = "短标题"
	if _, err := env.srv.db.Exec(ctx, `DELETE FROM work_section WHERE work_id=$1`, wk.ID); err != nil {
		t.Fatal(err)
	}
	short.Sections = nil
	items, err = env.srv.buildRuleItems(ctx, &short, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	passed = map[string]bool{}
	for _, item := range items {
		if item.Category != "format" {
			continue
		}
		if field, ok := item.Location["field"].(string); ok {
			passed[field] = item.Passed
		}
	}
	if passed["title"] || passed["body_text"] {
		t.Fatalf("短标题过短且描述为空应失败: title=%v body=%v items=%+v", passed["title"], passed["body_text"], items)
	}
}