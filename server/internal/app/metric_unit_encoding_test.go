package app

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

// B-16 / UB-16-1：单位归一化与枚举边界。
// 冻结口径：值 × 单位倍数归一化后存入既有 int 列；DB 口径单位沿用 users/times/count/unknown；
// 比率（%）不适用计数字段；缺省/unknown 不默认 count、不反推。

func TestMetricUnitEncodingNormalizeCount(t *testing.T) {
	cases := []struct {
		in       string
		wantVal  int64
		wantTok  string
		wantRat  bool
		wantErr  bool
	}{
		{`1.2万`, 12000, metricTokenWan, false, false},
		{`3千`, 3000, metricTokenQian, false, false},
		{`1,234`, 1234, metricTokenCount, false, false},
		{`10万+`, 100000, metricTokenWan, false, false},
		{`4.5%`, 0, metricTokenPercent, true, false},
		{``, 0, metricTokenUnknown, false, false},
		{`abc`, 0, "", false, true},
	}
	for _, c := range cases {
		v, tok, ratio, err := normalizeMetricCountCell(c.in)
		if c.wantErr {
			if err == nil {
				t.Fatalf("%s: want error, got v=%d tok=%s", c.in, v, tok)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s: unexpected err %v", c.in, err)
		}
		if v != c.wantVal || tok != c.wantTok || ratio != c.wantRat {
			t.Fatalf("%s: got v=%d tok=%s ratio=%v, want v=%d tok=%s ratio=%v",
				c.in, v, tok, ratio, c.wantVal, c.wantTok, c.wantRat)
		}
	}
}

func TestMetricUnitResolveDeclaredToken(t *testing.T) {
	// 计数类：声明倍数归一化。
	v, dbUnit, err := resolveMetricCount("1.2", metricTokenWan)
	if err != nil || v != 12000 || dbUnit != metricUnitCount {
		t.Fatalf("1.2万: got v=%d unit=%s err=%v", v, dbUnit, err)
	}
	v, dbUnit, err = resolveMetricCount("3", metricTokenQian)
	if err != nil || v != 3000 || dbUnit != metricUnitCount {
		t.Fatalf("3千: got v=%d unit=%s err=%v", v, dbUnit, err)
	}
	// 比率单位用于计数字段 → 拒绝。
	if _, _, err := resolveMetricCount("4.5", metricTokenPercent); err == nil {
		t.Fatal("比率单位（%）用于计数字段必须返回错误")
	}
	// 缺省/unknown：不反推，保持 unknown。
	unknownV, unknownUnit, unknownErr := resolveMetricCount("120", metricTokenUnknown)
	if unknownErr != nil || unknownUnit != metricUnitUnknown || unknownV != 0 {
		t.Fatalf("unknown token: got v=%d unit=%s err=%v", unknownV, unknownUnit, unknownErr)
	}
}

func TestMetricUnitDBAllowedSet(t *testing.T) {
	for _, u := range []string{metricUnitUsers, metricUnitTimes, metricUnitCount, metricUnitUnknown} {
		if err := validateMetricDBUnit(u); err != nil {
			t.Fatalf("合法单位 %s 被拒: %v", u, err)
		}
	}
	for _, u := range []string{"percent", "foo", "wan", "qian", "counts"} {
		if err := validateMetricDBUnit(u); err == nil {
			t.Fatalf("非法单位 %s 应被拒", u)
		}
	}
}

func TestMetricManualEntryUnitPersistence(t *testing.T) {
	ctx := context.Background()
	a := drAccount(t, "wechat_mp", "单位录入验收号")
	pub := time.Date(2026, 12, 1, 20, 0, 0, 0, env.srv.loc)
	wk := drWork(t, a, "单位口径验收作品", "published", &pub)
	path := "/api/v1/works/" + wk.ID.String() + "/metrics"

	var m metricResp
	env.mustJSON(t, "POST", path, map[string]any{
		"captured_at": pub.Add(14 * time.Hour), "reads": 120, "read_unit": "count",
	}, &m)
	var readUnit, shareUnit string
	if err := env.srv.db.QueryRow(ctx, `SELECT read_unit, share_unit FROM metric_snapshot WHERE work_id=$1`, wk.ID).
		Scan(&readUnit, &shareUnit); err != nil {
		t.Fatal(err)
	}
	if readUnit != metricUnitCount {
		t.Fatalf("read_unit 应落库为 count，实际 %q", readUnit)
	}
	// share_unit 未提供：保持 unknown，不默认 count。
	if shareUnit != metricUnitUnknown {
		t.Fatalf("share_unit 缺省应保持 unknown，实际 %q", shareUnit)
	}
	if !cxReviewKnownReadUnit(readUnit) {
		t.Fatal("count 口径应被视为已知，可参与复盘率值计算")
	}

	// 非法单位枚举 → 422。
	env.expectErr(t, "POST", path, map[string]any{
		"reads": 200, "read_unit": "percent",
	}, "validation_failed")
	env.expectErr(t, "POST", path, map[string]any{
		"reads": 200, "read_unit": "foo",
	}, "validation_failed")
}

func TestMetricLegacyUnknownUnitCompatRead(t *testing.T) {
	ctx := context.Background()
	a := drAccount(t, "wechat_mp", "旧 unknown 兼容号")
	pub := time.Date(2026, 12, 1, 20, 0, 0, 0, env.srv.loc)
	wk := drWork(t, a, "旧口径未知作品", "published", &pub)

	// 模拟历史数据：read_unit/share_unit 均为 unknown（观测留空，不触发观测约束）。
	var metricID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO metric_snapshot
		(work_id, captured_at, source, day_offset, reads, read_unit, share_unit)
		VALUES ($1, now(), 'manual', 1, 90, 'unknown', 'unknown') RETURNING id`,
		wk.ID).Scan(&metricID); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_, _ = env.srv.db.Exec(ctx, `DELETE FROM metric_snapshot WHERE id=$1`, metricID)
	}()

	var got Metric
	if err := env.srv.db.QueryRow(ctx, `SELECT `+metricCols+` FROM metric_snapshot WHERE id=$1`, metricID).
		Scan(metricDest(&got)...); err != nil {
		t.Fatal(err)
	}
	if got.ReadUnit != metricUnitUnknown || got.ShareUnit != metricUnitUnknown {
		t.Fatalf("旧 unknown 行回读单位应保持 unknown，实际 read=%q share=%q", got.ReadUnit, got.ShareUnit)
	}
	if cxReviewKnownReadUnit(got.ReadUnit) {
		t.Fatal("旧 unknown 口径不得被视为已知，复盘率值应保持缺失")
	}
}
