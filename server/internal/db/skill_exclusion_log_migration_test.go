package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// B-08 / UB-08-2：00146 skill_exclusion_log Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，且回退后可再次前滚。
func TestSkillExclusionLogMigrationDownGuard(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	freshDB, freshURL := newToutiaoMigrationTestDB(t)
	if err := Migrate(freshURL); err != nil {
		t.Fatalf("migrate fresh database: %v", err)
	}
	latest := latestMigrationVersion(t)
	if latest < 146 {
		t.Fatalf("latest migration version %d, expect ≥146", latest)
	}

	var wsID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('排除日志迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`INSERT INTO skill_exclusion_log (workspace_id, skill_id, task_type, bucket, exclusion_reason)
		VALUES ($1,$2,'title','A','platform_mismatch')`, wsID, uuid.New()); err != nil {
		t.Fatal(err)
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 145); err == nil || !strings.Contains(err.Error(), "仍有数据") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM skill_exclusion_log WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 145); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 145 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 146); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 146 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
