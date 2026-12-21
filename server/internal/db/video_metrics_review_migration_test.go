package db

import (
	"strings"
	"testing"
	"time"

	"github.com/pressly/goose/v3"
)

// D-02 / UD-02-1：00150 视频指标三列、work_metric_d7 视图与修订触发器 Up/Down 守卫。
// 覆盖：旧数据 NULL 兼容；completion_rate_bp 越界（0..10000）被 CHECK 拒；合法值可写入；
// 新列变更推进 revision；有非空视频指标值时 Down 拒绝；空库可回退并再次前滚。
func TestVideoMetricsReviewMigration(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	database, _ := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(database, "migrations", 150); err != nil {
		t.Fatal(err)
	}

	legacy := seedLegacyPlatformData(t, database)
	workID := legacy.workIDs[0]

	// 旧数据回填 NULL 兼容：历史快照三列必须为 NULL，视图仍可读出。
	for _, col := range []string{"avg_view_duration_sec", "completion_rate_bp", "watch_time_sec"} {
		var nullable string
		if err := database.QueryRow(`SELECT is_nullable FROM information_schema.columns
			WHERE table_name='metric_snapshot' AND column_name=$1`, col).Scan(&nullable); err != nil {
			t.Fatal(err)
		}
		if nullable != "YES" {
			t.Fatalf("column %s must be nullable, got %s", col, nullable)
		}
	}
	var nonNullVideo int
	if err := database.QueryRow(`SELECT count(*) FROM metric_snapshot
		WHERE id=$1 AND (avg_view_duration_sec IS NOT NULL OR completion_rate_bp IS NOT NULL OR watch_time_sec IS NOT NULL)`,
		legacy.metricIDs[0]).Scan(&nonNullVideo); err != nil {
		t.Fatal(err)
	}
	if nonNullVideo != 0 {
		t.Fatalf("legacy metric must keep NULL video columns, non-null count=%d", nonNullVideo)
	}

	// CHECK：完播率基点越界、负观看时长/负平均时长均被拒绝。
	for _, bad := range []struct{ label, sql string; args []any }{
		{"completion_rate_bp > 10000", `INSERT INTO metric_snapshot (work_id, captured_at, source, day_offset, completion_rate_bp)
			VALUES ($1, $2, 'manual', 7, 10001)`, []any{workID, time.Now()}},
		{"completion_rate_bp < 0", `INSERT INTO metric_snapshot (work_id, captured_at, source, day_offset, completion_rate_bp)
			VALUES ($1, $2, 'manual', 7, -1)`, []any{workID, time.Now()}},
		{"avg_view_duration_sec < 0", `INSERT INTO metric_snapshot (work_id, captured_at, source, day_offset, avg_view_duration_sec)
			VALUES ($1, $2, 'manual', 7, -1)`, []any{workID, time.Now()}},
		{"watch_time_sec < 0", `INSERT INTO metric_snapshot (work_id, captured_at, source, day_offset, watch_time_sec)
			VALUES ($1, $2, 'manual', 7, -1)`, []any{workID, time.Now()}},
	} {
		if _, err := database.Exec(bad.sql, bad.args...); err == nil {
			t.Fatalf("%s must be rejected by CHECK", bad.label)
		}
	}

	// 合法视频指标可写入并经 work_metric_d7 视图暴露。
	metricID := legacy.metricIDs[0]
	if _, err := database.Exec(`UPDATE metric_snapshot SET avg_view_duration_sec=36, completion_rate_bp=4235, watch_time_sec=12345
		WHERE id=$1`, metricID); err != nil {
		t.Fatal(err)
	}
	var (
		viewAvg   int
		viewComp  int
		viewWatch int64
	)
	if err := database.QueryRow(`SELECT avg_view_duration_sec, completion_rate_bp, watch_time_sec
		FROM work_metric_d7 WHERE work_id=$1`, workID).Scan(&viewAvg, &viewComp, &viewWatch); err != nil {
		t.Fatal(err)
	}
	if viewAvg != 36 || viewComp != 4235 || viewWatch != 12345 {
		t.Fatalf("view video columns mismatch: avg=%d completion=%d watch=%d", viewAvg, viewComp, viewWatch)
	}

	// 修订推进：新列变更必须把 revision 从 1 推到 2。
	var revision int
	if err := database.QueryRow(`SELECT revision FROM metric_snapshot WHERE id=$1`, metricID).Scan(&revision); err != nil {
		t.Fatal(err)
	}
	if revision != 2 {
		t.Fatalf("video column change must bump revision to 2, got %d", revision)
	}

	// 有非空视频指标值：Down 拒绝，数据与版本保持。
	if err := goose.DownTo(database, "migrations", 149); err == nil || !strings.Contains(err.Error(), "cannot roll back video metrics") {
		t.Fatalf("down with non-null video metrics must be rejected, got %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 150 {
		t.Fatalf("version after refused down: got %d, err=%v", version, err)
	}
	var preserved int64
	if err := database.QueryRow(`SELECT watch_time_sec FROM metric_snapshot WHERE id=$1`, metricID).Scan(&preserved); err != nil || preserved != 12345 {
		t.Fatalf("video watch value changed after refused rollback: %d, err=%v", preserved, err)
	}

	// 清空非空视频指标值后，空库可回退，再前滚恢复。
	if _, err := database.Exec(`UPDATE metric_snapshot SET avg_view_duration_sec=NULL, completion_rate_bp=NULL, watch_time_sec=NULL
		WHERE id=$1`, metricID); err != nil {
		t.Fatal(err)
	}
	if err := goose.DownTo(database, "migrations", 149); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 149 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(database, "migrations", 150); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 150 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
