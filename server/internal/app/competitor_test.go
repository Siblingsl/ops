package app

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// A-08 / UA-08-4~6：竞品账号库 / 订阅 / 快照 / 榜单 / 对比 / 趋势 / 机会 / CSV 导出闭环。
// 路由挂载由 UINT-W4 在 server.go 鉴权分组内调用 registerCompetitorRoutes；
// 这里按既有在途工单惯例直接调用 handler + ctxMember 身份注入，不依赖路由已注册。
// 数据只来自已导入事实（external_account_fact / external_work_fact）；未做真实第三方授权抓取。

// callCompetitor 直接调用 handler 并注入身份；params 写入 chi 路由上下文。
func (env *testEnv) callCompetitor(t *testing.T, h handlerFunc, id *identity, method, path string, body any, params map[string]string) (int, []byte) {
	t.Helper()
	var rdr bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = *bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, &rdr)
	routeCtx := chi.NewRouteContext()
	for k, v := range params {
		routeCtx.URLParams.Add(k, v)
	}
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, routeCtx))
	req = req.WithContext(context.WithValue(req.Context(), ctxMember, id))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, req)
	return rr.Code, rr.Body.Bytes()
}

func assertCompetitorErr(t *testing.T, status int, body []byte, wantCode string) {
	t.Helper()
	if status == http.StatusOK {
		t.Fatalf("want error %s, got 200: %s", wantCode, body)
	}
	var payload struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("error body: %v / %s", err, body)
	}
	if payload.Error.Code != wantCode {
		t.Fatalf("error code = %s, want %s; body=%s", payload.Error.Code, wantCode, body)
	}
}

// competitorSeedSpec 描述一个竞品账号的 30 天导入事实夹具。
type competitorSeedSpec struct {
	Provider string
	Key      string
	Platform string
	Name     string
	Fans     float64
	Likes    float64
	Collects float64
	Comments float64
	WorkLikes float64
	Title    string
}

// seedCompetitorFacts 为指定账号写入近 days 天的账号事实与作品事实。
func seedCompetitorFacts(t *testing.T, spec competitorSeedSpec, days int) {
	t.Helper()
	ctx := context.Background()
	wsID := ownerWS(t)
	now := time.Now().In(env.srv.loc)
	for i := 0; i < days; i++ {
		day := now.AddDate(0, 0, -i)
		accountMetrics, _ := json.Marshal(map[string]any{
			"粉丝数": spec.Fans, "点赞数": spec.Likes, "收藏数": spec.Collects, "评论数": spec.Comments,
		})
		if _, err := env.srv.db.Exec(ctx,
			`INSERT INTO external_account_fact
			   (workspace_id, provider, platform, external_key, display_name, captured_at, metrics)
			 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
			wsID, spec.Provider, spec.Platform, spec.Key, spec.Name, day, accountMetrics); err != nil {
			t.Fatalf("seed account fact day %d: %v", i, err)
		}
		workMetrics, _ := json.Marshal(map[string]any{
			"点赞数": spec.WorkLikes, "收藏数": spec.Collects / 10, "评论数": spec.Comments / 10,
		})
		if _, err := env.srv.db.Exec(ctx,
			`INSERT INTO external_work_fact
			   (workspace_id, provider, platform, external_key, title, publish_at, captured_at, metrics)
			 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
			wsID, spec.Provider, spec.Platform, spec.Key, spec.Title, day, day, workMetrics); err != nil {
			t.Fatalf("seed work fact day %d: %v", i, err)
		}
	}
}

// createCompetitorAccount 经 handler 登记一个竞品账号并返回 DTO。
func createCompetitorAccount(t *testing.T, owner *identity, spec competitorSeedSpec) competitorAccountDTO {
	t.Helper()
	st, body := env.callCompetitor(t, env.srv.createCompetitorAccount, owner, http.MethodPost,
		"/api/v1/competitors/accounts", map[string]any{
			"name": spec.Name, "provider": spec.Provider, "platform": spec.Platform,
			"external_key": spec.Key, "note": "夹具账号",
		}, nil)
	if st != http.StatusOK {
		t.Fatalf("create account: %d %s", st, body)
	}
	var dto competitorAccountDTO
	if err := json.Unmarshal(body, &dto); err != nil {
		t.Fatalf("decode account: %v", err)
	}
	return dto
}

// TestCompetitorAccountCRUDPermissionIsolation：账号 CRUD、viewer 403、跨工作区 404。
func TestCompetitorAccountCRUDPermissionIsolation(t *testing.T) {
	owner := ownerIdentity(t)
	viewerIdentity, _ := seedWorkspaceMember(t, "viewer")

	specA := competitorSeedSpec{Provider: "qiangua", Key: "xhs-a", Platform: "xhs", Name: "竞品A", Title: "A 作品"}
	specB := competitorSeedSpec{Provider: "chanmama", Key: "dy-b", Platform: "douyin", Name: "竞品B", Title: "B 作品"}

	a := createCompetitorAccount(t, owner, specA)
	b := createCompetitorAccount(t, owner, specB)

	// 列表返回两个账号。
	st, body := env.callCompetitor(t, env.srv.listCompetitorAccounts, owner, http.MethodGet,
		"/api/v1/competitors/accounts", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("list: %d %s", st, body)
	}
	var list []competitorAccountDTO
	if err := json.Unmarshal(body, &list); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("list=%d, want 2", len(list))
	}

	// PATCH 更新备注。
	st, body = env.callCompetitor(t, env.srv.patchCompetitorAccount, owner, http.MethodPatch,
		"/api/v1/competitors/accounts/"+b.ID.String(), map[string]any{"note": "更新后的备注"},
		map[string]string{"id": b.ID.String()})
	if st != http.StatusOK {
		t.Fatalf("patch: %d %s", st, body)
	}
	var patched competitorAccountDTO
	_ = json.Unmarshal(body, &patched)
	if patched.Note != "更新后的备注" {
		t.Fatalf("note=%q", patched.Note)
	}

	// 重复来源+平台+标识应 422。
	st, body = env.callCompetitor(t, env.srv.createCompetitorAccount, owner, http.MethodPost,
		"/api/v1/competitors/accounts", map[string]any{
			"name": "重复账号", "provider": specA.Provider, "platform": specA.Platform, "external_key": specA.Key,
		}, nil)
	assertCompetitorErr(t, st, body, "validation_failed")

	// viewer 写操作一律 403。
	st, body = env.callCompetitor(t, env.srv.createCompetitorAccount, viewerIdentity, http.MethodPost,
		"/api/v1/competitors/accounts", map[string]any{"name": "viewer", "provider": "manual", "external_key": "v-1"}, nil)
	assertCompetitorErr(t, st, body, "forbidden")
	st, body = env.callCompetitor(t, env.srv.patchCompetitorAccount, viewerIdentity, http.MethodPatch,
		"/api/v1/competitors/accounts/"+a.ID.String(), map[string]any{"note": "x"}, map[string]string{"id": a.ID.String()})
	assertCompetitorErr(t, st, body, "forbidden")
	st, body = env.callCompetitor(t, env.srv.deleteCompetitorAccount, viewerIdentity, http.MethodDelete,
		"/api/v1/competitors/accounts/"+a.ID.String(), nil, map[string]string{"id": a.ID.String()})
	assertCompetitorErr(t, st, body, "forbidden")

	// 跨工作区：构造另一工作区身份，按 ID 访问返回 404，不泄露存在性。
	otherWS := &identity{UserID: owner.UserID, WorkspaceID: uuid.New(), Role: "owner"}
	st, body = env.callCompetitor(t, env.srv.listCompetitorAccounts, otherWS, http.MethodGet,
		"/api/v1/competitors/accounts", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("list other ws: %d %s", st, body)
	}
	var otherList []competitorAccountDTO
	_ = json.Unmarshal(body, &otherList)
	if len(otherList) != 0 {
		t.Fatalf("other workspace list=%d, want 0", len(otherList))
	}
	otherCtx := context.WithValue(context.Background(), ctxMember, otherWS)
	if _, err := env.srv.competitorAccountFor(otherCtx, a.ID); err != errNotFound {
		t.Fatalf("cross-workspace fetch err=%v, want not_found", err)
	}
	st, body = env.callCompetitor(t, env.srv.deleteCompetitorAccount, otherWS, http.MethodDelete,
		"/api/v1/competitors/accounts/"+a.ID.String(), nil, map[string]string{"id": a.ID.String()})
	assertCompetitorErr(t, st, body, "not_found")

	// 清理夹具。
	for _, dto := range []competitorAccountDTO{a, b} {
		if st, body := env.callCompetitor(t, env.srv.deleteCompetitorAccount, owner, http.MethodDelete,
			"/api/v1/competitors/accounts/"+dto.ID.String(), nil, map[string]string{"id": dto.ID.String()}); st != http.StatusOK {
			t.Fatalf("cleanup delete: %d %s", st, body)
		}
	}
}

// TestCompetitorSnapshotRankingCompareTrendsOpportunities：
// 2 个竞品账号 × 30 天事实 → 刷新快照 → 榜单 / 对比 / 趋势 / 机会闭环。
func TestCompetitorSnapshotRankingCompareTrendsOpportunities(t *testing.T) {
	owner := ownerIdentity(t)
	specA := competitorSeedSpec{
		Provider: "qiangua", Key: "xhs-a2", Platform: "xhs", Name: "竞品A2",
		Fans: 12000, Likes: 34000, Collects: 8600, Comments: 1200, WorkLikes: 320, Title: "A 高互动作品",
	}
	specB := competitorSeedSpec{
		Provider: "chanmama", Key: "dy-b2", Platform: "douyin", Name: "竞品B2",
		Fans: 8600, Likes: 21000, Collects: 5400, Comments: 860, WorkLikes: 210, Title: "B 常规作品",
	}
	seedCompetitorFacts(t, specA, 30)
	seedCompetitorFacts(t, specB, 30)

	a := createCompetitorAccount(t, owner, specA)
	b := createCompetitorAccount(t, owner, specB)

	// 订阅观测配置：A 勾选 fans/likes。
	st, body := env.callCompetitor(t, env.srv.createCompetitorWatch, owner, http.MethodPost,
		"/api/v1/competitors/watches", map[string]any{
			"competitor_account_id": a.ID.String(), "metric_keys": []string{"fans", "likes"}, "enabled": true, "interval_minutes": 30,
		}, nil)
	if st != http.StatusOK {
		t.Fatalf("create watch: %d %s", st, body)
	}
	var watchA competitorWatchDTO
	_ = json.Unmarshal(body, &watchA)
	if !watchA.Enabled || len(watchA.MetricKeys) != 2 {
		t.Fatalf("watch=%+v", watchA)
	}

	// 手动刷新 A、B 当日快照（单账号单次；不做定时调度）。
	refreshCases := []struct {
		dto   competitorAccountDTO
		fans  float64
	}{
		{a, specA.Fans},
		{b, specB.Fans},
	}
	for _, rc := range refreshCases {
		st, body = env.callCompetitor(t, env.srv.refreshCompetitorSnapshot, owner, http.MethodPost,
			"/api/v1/competitors/snapshots/refresh", map[string]any{"account_id": rc.dto.ID.String()}, nil)
		if st != http.StatusOK {
			t.Fatalf("refresh %s: %d %s", rc.dto.ID, st, body)
		}
		var snap competitorSnapshotDTO
		if err := json.Unmarshal(body, &snap); err != nil {
			t.Fatalf("decode snapshot: %v", err)
		}
		if snap.WorkCount != 30 {
			t.Fatalf("work_count=%d, want 30", snap.WorkCount)
		}
		if snap.SourceFactCount != 60 {
			t.Fatalf("source_fact_count=%d, want 60", snap.SourceFactCount)
		}
		fans := metricNumber(snap.Metrics, "fans")
		if fans == nil || *fans != rc.fans {
			t.Fatalf("fans=%v, want %v; metrics=%v", fans, rc.fans, snap.Metrics)
		}
	}

	// 榜单：按 fans 降序，A 第一。
	st, body = env.callCompetitor(t, env.srv.competitorRanking, owner, http.MethodGet,
		"/api/v1/competitors/ranking?metric=fans", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("ranking: %d %s", st, body)
	}
	var ranking []competitorRankingEntry
	if err := json.Unmarshal(body, &ranking); err != nil {
		t.Fatalf("decode ranking: %v", err)
	}
	if len(ranking) != 2 {
		t.Fatalf("ranking=%d, want 2", len(ranking))
	}
	if ranking[0].ID != a.ID || ranking[0].Rank != 1 {
		t.Fatalf("rank1=%+v", ranking[0])
	}
	if ranking[1].ID != b.ID || ranking[1].Rank != 2 {
		t.Fatalf("rank2=%+v", ranking[1])
	}
	if ranking[0].MetricValue == nil || *ranking[0].MetricValue != 12000 {
		t.Fatalf("A fans=%v", ranking[0].MetricValue)
	}

	// 对比：两账号最新快照与均值。
	st, body = env.callCompetitor(t, env.srv.competitorCompare, owner, http.MethodGet,
		"/api/v1/competitors/compare?account_ids="+a.ID.String()+","+b.ID.String()+"&metric=fans", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("compare: %d %s", st, body)
	}
	var compare []competitorCompareEntry
	if err := json.Unmarshal(body, &compare); err != nil {
		t.Fatalf("decode compare: %v", err)
	}
	if len(compare) != 2 {
		t.Fatalf("compare=%d, want 2", len(compare))
	}
	for _, entry := range compare {
		if entry.SnapshotCount != 1 {
			t.Fatalf("snapshot_count=%d, want 1", entry.SnapshotCount)
		}
		if entry.MetricAverage == nil {
			t.Fatalf("metric_average missing for %s", entry.ID)
		}
	}

	// 趋势：A 近 30 天 fans 序列。
	st, body = env.callCompetitor(t, env.srv.competitorTrends, owner, http.MethodGet,
		"/api/v1/competitors/"+a.ID.String()+"/trends?metric=fans&days=30", nil,
		map[string]string{"id": a.ID.String()})
	if st != http.StatusOK {
		t.Fatalf("trends: %d %s", st, body)
	}
	var trend competitorTrendDTO
	if err := json.Unmarshal(body, &trend); err != nil {
		t.Fatalf("decode trend: %v", err)
	}
	if len(trend.Points) != 1 {
		t.Fatalf("points=%d, want 1", len(trend.Points))
	}
	if trend.Points[0].Value == nil || *trend.Points[0].Value != 12000 {
		t.Fatalf("trend value=%v", trend.Points[0].Value)
	}

	// 选题机会：只读建议，不入库。A 互动率高于阈值，应产出 benchmark 与 top_work 建议。
	st, body = env.callCompetitor(t, env.srv.competitorOpportunities, owner, http.MethodGet,
		"/api/v1/competitors/opportunities", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("opportunities: %d %s", st, body)
	}
	var opportunities []competitorOpportunity
	if err := json.Unmarshal(body, &opportunities); err != nil {
		t.Fatalf("decode opportunities: %v", err)
	}
	if len(opportunities) == 0 {
		t.Fatal("opportunities 不应为空")
	}
	kinds := map[string]bool{}
	for _, opp := range opportunities {
		kinds[opp.Kind] = true
		if strings.TrimSpace(opp.SuggestedCard) == "" {
			t.Fatal("suggested_card 不能为空")
		}
	}
	if !kinds["benchmark"] {
		t.Fatalf("缺少 benchmark 建议: %+v", opportunities)
	}
	if !kinds["top_work"] {
		t.Fatalf("缺少 top_work 建议: %+v", opportunities)
	}

	// 清理夹具。
	for _, dto := range []competitorAccountDTO{a, b} {
		if st, body := env.callCompetitor(t, env.srv.deleteCompetitorAccount, owner, http.MethodDelete,
			"/api/v1/competitors/accounts/"+dto.ID.String(), nil, map[string]string{"id": dto.ID.String()}); st != http.StatusOK {
			t.Fatalf("cleanup delete: %d %s", st, body)
		}
	}
}

// TestCompetitorEmptyStateAndCSVInjection：无数据空态 + CSV 公式注入逐格转义。
func TestCompetitorEmptyStateAndCSVInjection(t *testing.T) {
	owner := ownerIdentity(t)

	// 无事实账号：刷新得到空指标快照，榜单/机会为空态。
	probe := createCompetitorAccount(t, owner, competitorSeedSpec{
		Provider: "manual", Key: "probe-1", Platform: "xhs", Name: "=1+1", Title: "",
	})
	st, body := env.callCompetitor(t, env.srv.refreshCompetitorSnapshot, owner, http.MethodPost,
		"/api/v1/competitors/snapshots/refresh", map[string]any{"account_id": probe.ID.String()}, nil)
	if st != http.StatusOK {
		t.Fatalf("refresh empty: %d %s", st, body)
	}
	var snap competitorSnapshotDTO
	_ = json.Unmarshal(body, &snap)
	if snap.WorkCount != 0 || snap.SourceFactCount != 0 {
		t.Fatalf("empty snapshot counts=%d/%d", snap.WorkCount, snap.SourceFactCount)
	}

	st, body = env.callCompetitor(t, env.srv.competitorRanking, owner, http.MethodGet,
		"/api/v1/competitors/ranking", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("ranking empty: %d %s", st, body)
	}
	var ranking []competitorRankingEntry
	_ = json.Unmarshal(body, &ranking)
	if len(ranking) != 1 {
		t.Fatalf("ranking=%d, want 1（仅空态账号）", len(ranking))
	}

	st, body = env.callCompetitor(t, env.srv.competitorOpportunities, owner, http.MethodGet,
		"/api/v1/competitors/opportunities", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("opportunities empty: %d %s", st, body)
	}
	var opportunities []competitorOpportunity
	_ = json.Unmarshal(body, &opportunities)
	if len(opportunities) != 1 || opportunities[0].Kind != "sparse_data" {
		t.Fatalf("opportunities=%+v, want sparse_data", opportunities)
	}

	// CSV 导出：账号名以 = 开头必须被前置单引号中和，公式不被执行。
	st, body = env.callCompetitor(t, env.srv.competitorExportCSV, owner, http.MethodGet,
		"/api/v1/competitors/export.csv?metric=fans", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("export csv: %d %s", st, body)
	}
	records, err := csv.NewReader(bytes.NewReader(body)).ReadAll()
	if err != nil {
		t.Fatalf("parse csv: %v", err)
	}
	if len(records) < 2 {
		t.Fatalf("csv rows=%d, want ≥2", len(records))
	}
	header := records[0]
	if header[1] != "账号名称" {
		t.Fatalf("csv header=%v", header)
	}
	nameCell := records[1][1]
	if !strings.HasPrefix(nameCell, "'") {
		t.Fatalf("公式单元格未中和: %q", nameCell)
	}
	if strings.Contains(nameCell, "=1+1") && strings.HasPrefix(nameCell, "'=") == false {
		t.Fatalf("公式前缀未转义: %q", nameCell)
	}

	// 清理夹具。
	if st, body := env.callCompetitor(t, env.srv.deleteCompetitorAccount, owner, http.MethodDelete,
		"/api/v1/competitors/accounts/"+probe.ID.String(), nil, map[string]string{"id": probe.ID.String()}); st != http.StatusOK {
		t.Fatalf("cleanup delete: %d %s", st, body)
	}
}
