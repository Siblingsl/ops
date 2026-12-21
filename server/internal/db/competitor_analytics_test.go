package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// A-08 / UA-08-2：00152 competitor_account / competitor_watch / competitor_snapshot
// Up/Down 守卫。有记录时 Down 拒绝（数据保护）；空库可回退，回退后可再次前滚。
func TestCompetitorAnalyticsMigrationDownGuard(t *testing.T) {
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
	if latest < 152 {
		t.Fatalf("latest migration version %d, expect ≥152", latest)
	}

	var wsID, ownerID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('竞品分析迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"cmp-owner-"+uuid.NewString()[:8]).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}

	var accountID string
	if err := freshDB.QueryRow(`INSERT INTO competitor_account
		(workspace_id, name, provider, platform, external_key, note, created_by)
		VALUES ($1,'示例竞品A','qiangua','xhs','xhs-2001','头部对标账号',$2) RETURNING id`,
		wsID, ownerID).Scan(&accountID); err != nil {
		t.Fatal(err)
	}

	if _, err := freshDB.Exec(`INSERT INTO competitor_watch
		(workspace_id, competitor_account_id, metric_keys, enabled, interval_minutes, created_by)
		VALUES ($1,$2,'["fans","likes"]',true,30,$3)`, wsID, accountID, ownerID); err != nil {
		t.Fatal(err)
	}

	if _, err := freshDB.Exec(`INSERT INTO competitor_snapshot
		(workspace_id, competitor_account_id, snapshot_date, platform, metrics, work_count, source_fact_count)
		VALUES ($1,$2,current_date,'xhs','{"fans": 12000, "likes": 34000}',18,24)`, wsID, accountID); err != nil {
		t.Fatal(err)
	}

	// 约束：provider 取值必须在枚举内。
	if _, err := freshDB.Exec(`INSERT INTO competitor_account
		(workspace_id, name, provider, external_key, created_by) VALUES ($1,'非法来源','unknown','k-1',$2)`,
		wsID, ownerID); err == nil {
		t.Fatal("provider 必须为 qiangua / chanmama / huitun / manual")
	}
	// 约束：interval_minutes 非空时必须 ≥15。
	if _, err := freshDB.Exec(`INSERT INTO competitor_watch
		(workspace_id, competitor_account_id, interval_minutes, created_by) VALUES ($1,$2,10,$3)`,
		wsID, accountID, ownerID); err == nil {
		t.Fatal("interval_minutes 非空时必须 ≥15")
	}
	// 约束：同工作区同账号同快照日期冲突。
	if _, err := freshDB.Exec(`INSERT INTO competitor_snapshot
		(workspace_id, competitor_account_id, snapshot_date, platform)
		SELECT workspace_id, competitor_account_id, snapshot_date, platform
		  FROM competitor_snapshot WHERE workspace_id=$1`, wsID); err == nil {
		t.Fatal("competitor_snapshot 唯一约束 (workspace_id, competitor_account_id, snapshot_date) 应冲突")
	}
	// 约束：同工作区同 provider 同 platform 同 external_key 冲突。
	if _, err := freshDB.Exec(`INSERT INTO competitor_account
		(workspace_id, name, provider, platform, external_key, created_by)
		SELECT workspace_id, name, provider, platform, external_key, created_by
		  FROM competitor_account WHERE workspace_id=$1`, wsID); err == nil {
		t.Fatal("competitor_account 唯一约束 (workspace_id, provider, platform, external_key) 应冲突")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 151); err == nil || !strings.Contains(err.Error(), "仍有") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM competitor_snapshot WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM competitor_watch WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM competitor_account WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 151); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 151 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 152); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 152 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
