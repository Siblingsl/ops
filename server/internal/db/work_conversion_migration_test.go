package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// B-14 / UB-14-1：00154 work_conversion Up/Down 守卫与约束。
// 覆盖：status CHECK 仅允许 previewed/created/failed；nonce 部分唯一索引（同工作区同来源同 nonce 拒绝重复，
// nonce 为空可多条）；有记录 Down 拒绝；空库可回退并再次前滚。
func TestWorkConversionMigrationGuard(t *testing.T) {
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
	if latest < 154 {
		t.Fatalf("latest migration version %d, expect ≥154", latest)
	}

	var wsID, ownerID, accountID, workID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('转换迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"wc-owner-"+uuid.NewString()[:8]).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO platform_account (id, workspace_id, platform, name, content_format)
		VALUES ($1,$2,'wechat_mp','转换测试账号','long_article') RETURNING id`,
		uuid.NewString(), wsID).Scan(&accountID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO work (id, account_id, content_format, title)
		VALUES ($1,$2,'long_article','转换来源作品') RETURNING id`,
		uuid.NewString(), accountID).Scan(&workID); err != nil {
		t.Fatal(err)
	}

	insertRow := func(nonce, status string) string {
		t.Helper()
		var id string
		if err := freshDB.QueryRow(`INSERT INTO work_conversion
			(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
			wsID, workID, "wechat_mp", "qa_article", "matrix-v1", "prompt-v1", "hash-1", nonce, status, ownerID,
		).Scan(&id); err != nil {
			t.Fatalf("insert work_conversion (nonce=%q status=%q): %v", nonce, status, err)
		}
		return id
	}

	insertRow("nonce-001", "previewed")
	// 同工作区、同来源作品、同 nonce 唯一：重复必须被拒。
	if _, err := freshDB.Exec(`INSERT INTO work_conversion
		(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status, created_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		wsID, workID, "xhs", "list_note", "matrix-v1", "prompt-v1", "hash-2", "nonce-001", "created", ownerID); err == nil {
		t.Fatal("重复 nonce 必须被部分唯一索引拒绝")
	}
	// nonce 为空不参与唯一约束：可多条。
	insertRow("", "created")
	// status 越界被 CHECK 拒绝。
	if _, err := freshDB.Exec(`INSERT INTO work_conversion
		(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, status, created_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
		wsID, workID, "wechat_mp", "script", "matrix-v1", "prompt-v1", "hash-3", "drafting", ownerID); err == nil {
		t.Fatal("status 必须为 previewed/created/failed")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 153); err == nil || !strings.Contains(err.Error(), "仍有") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM work_conversion WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 153); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 153 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 154); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 154 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
