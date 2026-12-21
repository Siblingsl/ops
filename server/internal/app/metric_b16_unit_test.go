package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// B-16：复盘指标单位 count 双端同步验收。
// 口径冻结：read_unit/share_unit 取值 users/times/count/unknown；显式 count 可落库并参与率值比较；
// 缺省/unknown 保持 unknown，不默认 count、不反推；历史 unknown 行回读口径不变。

func TestB16ManualCountUnitRoundTrip(t *testing.T) {
	ctx := context.Background()
	a := drAccount(t, "wechat_mp", "B16 手工口径验收号")
	pub := time.Date(2026, 12, 1, 20, 0, 0, 0, env.srv.loc)
	wk := drWork(t, a, "B16 手工口径作品", "published", &pub)
	path := "/api/v1/works/" + wk.ID.String() + "/metrics"

	var m metricResp
	env.mustJSON(t, "POST", path, map[string]any{
		"captured_at": pub.Add(14 * time.Hour), "reads": 120, "read_unit": "count", "share_unit": "count",
	}, &m)

	var readUnit, shareUnit string
	if err := env.srv.db.QueryRow(ctx, `SELECT read_unit, share_unit FROM metric_snapshot WHERE work_id=$1`, wk.ID).
		Scan(&readUnit, &shareUnit); err != nil {
		t.Fatal(err)
	}
	if readUnit != metricUnitCount || shareUnit != metricUnitCount {
		t.Fatalf("count 口径应落库，实际 read=%q share=%q", readUnit, shareUnit)
	}

	// PATCH 手工记录：口径选择必须随更新持久化（review.go 手工分支）。
	var patched metricResp
	env.mustJSON(t, "PATCH", "/api/v1/metrics/"+m.ID.String(), map[string]any{
		"base_revision": m.Revision, "reads": 130, "read_unit": "users", "share_unit": "times",
	}, &patched)
	if err := env.srv.db.QueryRow(ctx, `SELECT read_unit, share_unit FROM metric_snapshot WHERE id=$1`, m.ID).
		Scan(&readUnit, &shareUnit); err != nil {
		t.Fatal(err)
	}
	if readUnit != metricUnitUsers || shareUnit != metricUnitTimes {
		t.Fatalf("PATCH 后口径应持久化，实际 read=%q share=%q", readUnit, shareUnit)
	}
}

func TestB16ImportRowUnitPassthrough(t *testing.T) {
	ctx := context.Background()
	a := drAccount(t, "wechat_mp", "B16 导入口径验收号")
	pub := time.Date(2026, 12, 1, 20, 0, 0, 0, env.srv.loc)
	wk := drWork(t, a, "B16 导入口径作品", "published", &pub)
	path := "/api/v1/accounts/" + a.ID.String() + "/metrics/import"

	// 显式 count 口径随导入行落库。
	var imp struct {
		Imported int `json:"imported"`
	}
	env.mustJSON(t, "POST", path, map[string]any{"source": "paste", "rows": []map[string]any{{
		"title": wk.Title, "work_id": wk.ID.String(), "reads": 120, "read_unit": "count", "share_unit": "count",
	}}}, &imp)
	var readUnit, shareUnit string
	if err := env.srv.db.QueryRow(ctx, `SELECT read_unit, share_unit FROM metric_snapshot WHERE work_id=$1`, wk.ID).
		Scan(&readUnit, &shareUnit); err != nil {
		t.Fatal(err)
	}
	if readUnit != metricUnitCount || shareUnit != metricUnitCount {
		t.Fatalf("导入行 count 口径应落库，实际 read=%q share=%q", readUnit, shareUnit)
	}

	// 未提供口径保持 unknown，不默认 count。
	wk2 := drWork(t, a, "B16 导入缺口径作品", "published", &pub)
	env.mustJSON(t, "POST", path, map[string]any{"source": "paste", "rows": []map[string]any{{
		"title": wk2.Title, "work_id": wk2.ID.String(), "reads": 90,
	}}}, &imp)
	if err := env.srv.db.QueryRow(ctx, `SELECT read_unit, share_unit FROM metric_snapshot WHERE work_id=$1`, wk2.ID).
		Scan(&readUnit, &shareUnit); err != nil {
		t.Fatal(err)
	}
	if readUnit != metricUnitUnknown || shareUnit != metricUnitUnknown {
		t.Fatalf("缺省口径应保持 unknown，实际 read=%q share=%q", readUnit, shareUnit)
	}

	// 非法单位枚举 → 422，不得入库。
	env.expectErr(t, "POST", path, map[string]any{"rows": []map[string]any{{
		"work_id": wk2.ID.String(), "reads": 10, "read_unit": "percent",
	}}}, "validation_failed")
	if n := metricCount(t, wk2.ID); n != 1 {
		t.Fatalf("被拒绝的非法单位行不得新增快照，实际 %d 行", n)
	}
}

func TestB16ScreenshotConfirmUnit(t *testing.T) {
	ctx := context.Background()
	seedMetricScreenshotRoute(t)
	a := drAccount(t, "wechat_mp", "B16 截图口径验收号")
	pub := env.srv.now().AddDate(0, 0, -2)
	wk := drWork(t, a, "B16 截图口径作品", "published", &pub)
	st, body := uploadShots(t, a.ID.String(), 1, "")
	if st != 200 {
		t.Fatalf("recognize: %d %s", st, body)
	}
	var res shotResp
	if err := json.Unmarshal(body, &res); err != nil || len(res.Rows) != 1 {
		t.Fatalf("decode: %v %s", err, body)
	}

	var saved metricResp
	env.mustJSON(t, "POST", "/api/v1/metrics/screenshots/"+res.ID+"/rows/0/confirm", map[string]any{
		"work_id": wk.ID, "reads": 70, "read_unit": "count", "share_unit": "count",
	}, &saved)
	var readUnit, shareUnit string
	if err := env.srv.db.QueryRow(ctx, `SELECT read_unit, share_unit FROM metric_snapshot WHERE work_id=$1`, wk.ID).
		Scan(&readUnit, &shareUnit); err != nil {
		t.Fatal(err)
	}
	if readUnit != metricUnitCount || shareUnit != metricUnitCount {
		t.Fatalf("截图确认 count 口径应落库，实际 read=%q share=%q", readUnit, shareUnit)
	}
}

func TestB16CountUnitReadSideComparable(t *testing.T) {
	reads, likes, favs, comments, shares := 100, 8, 12, 2, 3
	m := Metric{
		Reads: &reads, Likes: &likes, Favorites: &favs, Comments: &comments, Shares: &shares,
		ReadUnit: metricUnitCount, ShareUnit: metricUnitCount,
	}
	if reasons := cxReviewReadReasons(&m); len(reasons) != 0 {
		t.Fatalf("count 阅读口径应视为已知，不应给出缺失原因：%v", reasons)
	}
	ratio := cxReviewInteractionRate(&m)
	if len(ratio.MissingReasons) != 0 {
		t.Fatalf("count 分享口径不应被标记不可比：%v", ratio.MissingReasons)
	}
	if ratio.Value == nil {
		t.Fatal("count 口径互动率应可计算")
	}

	// unknown 口径仍必须不可比，率值保持缺失。
	unknown := m
	unknown.ReadUnit = metricUnitUnknown
	if reasons := cxReviewReadReasons(&unknown); len(reasons) == 0 {
		t.Fatal("unknown 阅读口径必须被视为缺失")
	}
	unknownShare := m
	unknownShare.ShareUnit = metricUnitUnknown
	shareRatio := cxReviewInteractionRate(&unknownShare)
	if len(shareRatio.MissingReasons) == 0 {
		t.Fatal("unknown 分享口径必须被标记不可比")
	}
}
