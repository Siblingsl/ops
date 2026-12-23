package app

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// W16 ACD 盘点 / A-07：情报来源写入口角色边界回归。
// 现状契约（待 owner 在 O7 拍板 Owner-only vs Owner+Editor）：create/patch/refresh 三个来源写动作
// 均 requireOwner，editor/非所有者必须 403；信号摘取/采纳/忽略等动作不属本守卫范围。
// 本用例只锁定既有角色边界，不改动权限实现；未获批放开 Editor 前，不得在生产侧放宽。

func TestW16ACDIntelligenceSourceOwnerOnlyBoundary(t *testing.T) {
	ws, _ := intelWS(t)

	// owner 可创建来源（正向对照）。使用独立 subreddit，避免与同包预设/来源测试的
	// 固定 LocalLLaMA rising 记录在共享测试库中撞 (workspace_id, subreddit, sort_mode)。
	subreddit := "W16ACD_" + uuid.NewString()[:8]
	created := env.callIntel(t, env.srv.createIntelligenceSource, ws, "owner", http.MethodPost,
		"/api/v1/intelligence/sources", map[string]any{
			"tier": "rss", "subreddit": subreddit, "sort_mode": "rising", "interval_min": 15,
		})
	if created.status != http.StatusOK {
		t.Fatalf("owner create: %d %s", created.status, created.body)
	}
	var src IntelligenceSource
	if err := json.Unmarshal(created.body, &src); err != nil {
		t.Fatal(err)
	}

	// editor 不允许创建来源。
	editorCreate := env.callIntel(t, env.srv.createIntelligenceSource, ws, "editor", http.MethodPost,
		"/api/v1/intelligence/sources", map[string]any{
			"tier": "rss", "subreddit": "PublicDomain", "sort_mode": "hot", "interval_min": 15,
		})
	if editorCreate.status != http.StatusForbidden {
		t.Fatalf("editor create: status=%d, want 403; body=%s", editorCreate.status, editorCreate.body)
	}

	// editor 不允许 patch 既有来源。
	editorPatch := env.callIntelID(t, env.srv.patchIntelligenceSource, ws, "editor", http.MethodPatch,
		"/api/v1/intelligence/sources/"+src.ID.String(), src.ID, map[string]any{"sort_mode": "hot"})
	if editorPatch.status != http.StatusForbidden {
		t.Fatalf("editor patch: status=%d, want 403; body=%s", editorPatch.status, editorPatch.body)
	}

	// editor 不允许手动刷新既有来源。
	editorRefresh := env.callIntelID(t, env.srv.refreshIntelligenceSource, ws, "editor", http.MethodPost,
		"/api/v1/intelligence/sources/"+src.ID.String()+"/refresh", src.ID, nil)
	if editorRefresh.status != http.StatusForbidden {
		t.Fatalf("editor refresh: status=%d, want 403; body=%s", editorRefresh.status, editorRefresh.body)
	}

	// owner patch 正向对照：守卫通过后进入业务校验/更新路径。
	ownerPatch := env.callIntelID(t, env.srv.patchIntelligenceSource, ws, "owner", http.MethodPatch,
		"/api/v1/intelligence/sources/"+src.ID.String(), src.ID, map[string]any{"sort_mode": "hot"})
	if ownerPatch.status != http.StatusOK {
		t.Fatalf("owner patch: %d %s", ownerPatch.status, ownerPatch.body)
	}
}
