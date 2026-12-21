package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// A-02 / UA-02-1：00151 external_data_source / external_data_import /
// external_account_fact / external_work_fact Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，回退后可再次前滚。
func TestExternalDataMigrationDownGuard(t *testing.T) {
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
	if latest < 151 {
		t.Fatalf("latest migration version %d, expect ≥151", latest)
	}

	var wsID, ownerID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('外部数据迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"ext-owner-"+uuid.NewString()[:8]).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}

	var sourceID string
	if err := freshDB.QueryRow(`INSERT INTO external_data_source
		(workspace_id, provider, name, status, config, created_by)
		VALUES ($1,'qiangua','千瓜导出报表','active','{}',$2) RETURNING id`,
		wsID, ownerID).Scan(&sourceID); err != nil {
		t.Fatal(err)
	}

	var importID string
	if err := freshDB.QueryRow(`INSERT INTO external_data_import
		(workspace_id, source_id, format, file_name, file_sha256, mapping, row_count, status, preview, error, created_by)
		VALUES ($1,$2,'csv','accounts.csv','sha256-demo','{}',2,'preview','{}','{}',$3) RETURNING id`,
		wsID, sourceID, ownerID).Scan(&importID); err != nil {
		t.Fatal(err)
	}

	if _, err := freshDB.Exec(`INSERT INTO external_account_fact
		(workspace_id, provider, platform, external_key, display_name, captured_at, metrics, import_id)
		VALUES ($1,'qiangua','xhs','xhs-1001','示例账号A',now(),'{"fans": 12000}',$2)`,
		wsID, importID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`INSERT INTO external_work_fact
		(workspace_id, provider, platform, external_key, title, publish_at, captured_at, metrics, import_id)
		VALUES ($1,'qiangua','xhs','note-2001','示例笔记',now(),now(),'{"likes": 320}',$2)`,
		wsID, importID); err != nil {
		t.Fatal(err)
	}

	// 约束：provider / format / status 取值必须在枚举内。
	if _, err := freshDB.Exec(`INSERT INTO external_data_source
		(workspace_id, provider, name, created_by) VALUES ($1,'unknown_provider','非法来源',$2)`,
		wsID, ownerID); err == nil {
		t.Fatal("provider 必须为 qiangua / chanmama / huitun / manual")
	}
	if _, err := freshDB.Exec(`INSERT INTO external_data_import
		(workspace_id, source_id, format, status, created_by) VALUES ($1,$2,'pdf','preview',$3)`,
		wsID, sourceID, ownerID); err == nil {
		t.Fatal("format 必须为 csv / xlsx / image / link_text")
	}

	// 唯一约束：同工作区同 provider 同 external_key 同 captured_at 冲突。
	if _, err := freshDB.Exec(`INSERT INTO external_account_fact
		(workspace_id, provider, platform, external_key, display_name, captured_at, metrics)
		SELECT workspace_id, provider, platform, external_key, display_name, captured_at, metrics
		  FROM external_account_fact WHERE workspace_id=$1`, wsID); err == nil {
		t.Fatal("external_account_fact 唯一约束 (workspace_id, provider, external_key, captured_at) 应冲突")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 150); err == nil || !strings.Contains(err.Error(), "仍有") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM external_work_fact WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM external_account_fact WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM external_data_import WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM external_data_source WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 150); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 150 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 151); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 151 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
