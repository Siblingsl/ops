package app

import (
	"context"
	"testing"

	"github.com/google/uuid"
)

// seedStrategyVersions 直插 n 个版本（version 1 … n，n 为 active），模拟长期迭代后的版本历史。
// 读取侧不做写入校验，直插仅用于分页/隔离/权限场景的前置数据。
func seedStrategyVersions(t *testing.T, accountID uuid.UUID, n int) {
	t.Helper()
	for v := 1; v <= n; v++ {
		status := "archived"
		if v == n {
			status = "active"
		}
		if _, err := env.srv.db.Exec(context.Background(), `INSERT INTO account_strategy
			(account_id, version, status, niche, audience, differentiation, persona, pillars, cadence, stage, goals, benchmarks, keywords, taboo, hot_enabled, blocked_words, daily_settings)
			VALUES ($1,$2,$3,'赛道','受众','差异','人设','[]','{}','cold_start','[]','[]','{}','{}',true,'{}','{}')`,
			accountID, v, status); err != nil {
			t.Fatal(err)
		}
	}
}

type strategyPage struct {
	Active   *Strategy   `json:"active"`
	Versions []*Strategy `json:"versions"`
	Next     *int        `json:"next_cursor"`
}

// UE-05-1：31 个版本 → 第一页 30 条 + next_cursor；第二页取第 31 条且 next_cursor 为空。
func TestStrategyVersionsCursorPagination(t *testing.T) {
	a, path := v4Account(t, "策略分页测试")
	seedStrategyVersions(t, a.ID, 31)

	var first strategyPage
	env.mustJSON(t, "GET", path+"/strategy", nil, &first)
	if len(first.Versions) != 30 {
		t.Fatalf("第一页条数 = %d，want 30", len(first.Versions))
	}
	if first.Versions[0].Version != 31 || first.Versions[29].Version != 2 {
		t.Fatalf("第一页首尾版本 = %d/%d，want 31/2", first.Versions[0].Version, first.Versions[29].Version)
	}
	if first.Next == nil || *first.Next != 2 {
		t.Fatalf("第一页 next_cursor = %v，want 2", first.Next)
	}
	if first.Active == nil || first.Active.Version != 31 {
		t.Fatalf("active = %+v，want v31", first.Active)
	}

	var second strategyPage
	env.mustJSON(t, "GET", path+"/strategy?cursor=2", nil, &second)
	if len(second.Versions) != 1 {
		t.Fatalf("第二页条数 = %d，want 1", len(second.Versions))
	}
	if second.Versions[0].Version != 1 {
		t.Fatalf("第二页版本 = %d，want 1", second.Versions[0].Version)
	}
	if second.Next != nil {
		t.Fatalf("第二页 next_cursor = %v，want nil", second.Next)
	}
}

// UE-05-1：显式 limit 按 1..30 分页；越界/非数字返回 422 validation，不 500。
func TestStrategyVersionsLimitValidation(t *testing.T) {
	a, path := v4Account(t, "策略分页校验")
	seedStrategyVersions(t, a.ID, 31)

	var page strategyPage
	env.mustJSON(t, "GET", path+"/strategy?limit=5", nil, &page)
	if len(page.Versions) != 5 {
		t.Fatalf("limit=5 条数 = %d，want 5", len(page.Versions))
	}
	if page.Next == nil || *page.Next != 27 {
		t.Fatalf("limit=5 next_cursor = %v，want 27", page.Next)
	}
	env.mustJSON(t, "GET", path+"/strategy?cursor=27", nil, &page)
	if len(page.Versions) != 26 {
		t.Fatalf("第二页条数 = %d，want 26", len(page.Versions))
	}
	if page.Next != nil {
		t.Fatalf("第二页 next_cursor = %v，want nil", page.Next)
	}

	for _, raw := range []string{"0", "31", "abc"} {
		ae := env.expectErr(t, "GET", path+"/strategy?limit="+raw, nil, "validation_failed")
		if ae.Error.Message == "" {
			t.Fatalf("limit=%s 缺少错误信息", raw)
		}
	}
	ae := env.expectErr(t, "GET", path+"/strategy?cursor=abc", nil, "validation_failed")
	if ae.Error.Message == "" {
		t.Fatal("非法 cursor 缺少错误信息")
	}
}

// UE-05-1：跨工作区/租户读取账号策略返回 404，版本历史不跨工作区泄漏。
func TestStrategyVersionsWorkspaceIsolation(t *testing.T) {
	a, path := v4Account(t, "策略隔离测试")
	seedStrategyVersions(t, a.ID, 3)

	other := env.registerClient(t, "strategy-tenant-b", testPassword)
	defer other.restore(env)
	st, body := other.do("GET", path+"/strategy", nil)
	if st != 404 {
		t.Fatalf("跨租户读取策略 = %d %s，want 404", st, body)
	}
}

// UE-05-1：viewer 只读可读策略版本历史（沿用现有读取权限）。
func TestStrategyVersionsViewerCanRead(t *testing.T) {
	a, path := v4Account(t, "策略访客读取")
	seedStrategyVersions(t, a.ID, 3)

	var inv struct {
		ID   string `json:"id"`
		Code string `json:"code"`
	}
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": "viewer", "max_uses": 3, "days": 7}, &inv)
	viewer := env.registerClient(t, "strategy-viewer", testPassword)
	defer viewer.restore(env)
	if st, body := viewer.do("POST", "/api/v1/workspaces/join", map[string]any{"code": inv.Code, "switch": true}); st != 200 {
		t.Fatalf("viewer 加入工作区: %d %s", st, body)
	}
	var me struct {
		CSRF string `json:"csrf_token"`
		Role string `json:"role"`
	}
	viewer.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
	if me.Role != "viewer" {
		t.Fatalf("role = %s，want viewer", me.Role)
	}

	var page strategyPage
	viewer.mustJSON(t, "GET", path+"/strategy", nil, &page)
	if len(page.Versions) != 3 {
		t.Fatalf("viewer 读到版本数 = %d，want 3", len(page.Versions))
	}
}
