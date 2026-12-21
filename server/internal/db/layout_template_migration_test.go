package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// B-12 / UB-12-1：00153 layout_template / layout_theme Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，回退后可再次前滚。
func TestLayoutTemplateMigrationDownGuard(t *testing.T) {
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
	if latest < 153 {
		t.Fatalf("latest migration version %d, expect ≥153", latest)
	}

	var wsID, ownerID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('排版模板迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"lt-owner-"+uuid.NewString()[:8]).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}

	var themeID string
	if err := freshDB.QueryRow(`INSERT INTO layout_theme
		(workspace_id, name, tokens, created_by)
		VALUES ($1, '默认主题', '{"colors":{"primary":"#1a1a1a"}}', $2) RETURNING id`,
		wsID, ownerID).Scan(&themeID); err != nil {
		t.Fatal(err)
	}

	var tplID string
	if err := freshDB.QueryRow(`INSERT INTO layout_template
		(workspace_id, name, platform, blocks, theme, schema_version, created_by, revision)
		VALUES ($1, '欢迎模板', 'wechat_mp', '[{"id":"b1","type":"heading","props":{"text":"标题"}}]',
		'{"colors":{"primary":"#1a1a1a"}}', 1, $2, 1) RETURNING id`,
		wsID, ownerID).Scan(&tplID); err != nil {
		t.Fatal(err)
	}

	// 约束：平台位仅 wechat_mp / xiaohongshu。
	if _, err := freshDB.Exec(`INSERT INTO layout_template
		(workspace_id, name, platform, blocks, theme, schema_version, created_by)
		VALUES ($1, '非法平台', 'douyin', '[]', '{}', 1, $2)`, wsID, ownerID); err == nil {
		t.Fatal("platform 必须为 wechat_mp 或 xiaohongshu")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 152); err == nil || !strings.Contains(err.Error(), "仍有") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM layout_theme WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM layout_template WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 152); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version >= 153 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 153); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 153 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
