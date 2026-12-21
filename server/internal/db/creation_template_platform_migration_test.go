package db

import (
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

// D-232 / 0-4：迁移 00143 creation_template.platform。
// 覆盖：Up 后旧模板 platform=” 可读、可插入带平台模板、索引存在；
// Down 在存在非空 platform 模板时拒绝并计数，清理后成功且可再次前滚。
func TestCreationTemplatePlatformMigration(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	database, databaseURL := newToutiaoMigrationTestDB(t)
	if err := Migrate(databaseURL); err != nil {
		t.Fatalf("migrate fresh database: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != latestMigrationVersion(t) {
		t.Fatalf("fresh migration version: got %d, err=%v", version, err)
	}

	var wsID string
	if err := database.QueryRow(`INSERT INTO workspace (name) VALUES ('模板平台迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	// 旧模板（不传 platform）默认落 platform=''，保持「通用（旧）」语义。
	var legacyID string
	if err := database.QueryRow(`INSERT INTO creation_template (workspace_id, content_format, name)
		VALUES ($1, 'long_article', '旧通用模板') RETURNING id`, wsID).Scan(&legacyID); err != nil {
		t.Fatalf("insert legacy template: %v", err)
	}
	var legacyPlatform string
	if err := database.QueryRow(`SELECT platform FROM creation_template WHERE id=$1`, legacyID).Scan(&legacyPlatform); err != nil {
		t.Fatalf("read legacy template: %v", err)
	}
	if legacyPlatform != "" {
		t.Fatalf("legacy template platform = %q, want empty", legacyPlatform)
	}
	// 可插入带平台模板。
	if _, err := database.Exec(`INSERT INTO creation_template (workspace_id, platform, content_format, name)
		VALUES ($1, 'wechat_mp', 'card_post', '公众号卡片模板')`, wsID); err != nil {
		t.Fatalf("insert platform template: %v", err)
	}
	// 索引存在且列/条件符合 §3.3。
	var indexDef string
	if err := database.QueryRow(`SELECT indexdef FROM pg_indexes
		WHERE schemaname = current_schema() AND tablename = 'creation_template'
		  AND indexname = 'creation_template_workspace_platform'`).Scan(&indexDef); err != nil {
		t.Fatalf("query index creation_template_workspace_platform: %v", err)
	}
	for _, want := range []string{"(workspace_id, platform, content_format)", "WHERE (deleted_at IS NULL)"} {
		if !strings.Contains(indexDef, want) {
			t.Fatalf("index definition missing %q: %s", want, indexDef)
		}
	}

	// 存在非空 platform 模板：Down 必须拒绝并明确计数，且版本与列保持不变。
	err := goose.DownTo(database, "migrations", 142)
	if err == nil || !strings.Contains(err.Error(), "cannot roll back 00143: 1 templates have explicit platform") {
		t.Fatalf("down with platform template must be rejected with count, got %v", err)
	}
	// UINT-W3：00144+ 后续迁移（空库可回滚）已先被回滚，00143 的 Down 被拒绝后版本停在 143，
	// 即被拒绝的迁移本身保持已应用；列与数据保持不变。
	if version, err := goose.GetDBVersion(database); err != nil || version != 143 {
		t.Fatalf("version after refused down: got %d, want 143, err=%v", version, err)
	}
	if _, err := database.Exec(`SELECT platform FROM creation_template WHERE id=$1`, legacyID); err != nil {
		t.Fatalf("platform column lost after refused down: %v", err)
	}

	// 清理带平台模板后 Down 成功，索引与列被移除，旧模板数据保留。
	if _, err := database.Exec(`DELETE FROM creation_template WHERE workspace_id=$1 AND platform <> ''`, wsID); err != nil {
		t.Fatal(err)
	}
	if err := goose.DownTo(database, "migrations", 142); err != nil {
		t.Fatalf("down after clearing platform templates: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version > 142 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	var indexCount int
	if err := database.QueryRow(`SELECT count(*) FROM pg_indexes
		WHERE schemaname = current_schema() AND tablename = 'creation_template'
		  AND indexname = 'creation_template_workspace_platform'`).Scan(&indexCount); err != nil || indexCount != 0 {
		t.Fatalf("index still present after down: count=%d err=%v", indexCount, err)
	}
	var templateCount int
	if err := database.QueryRow(`SELECT count(*) FROM creation_template WHERE id=$1`, legacyID).Scan(&templateCount); err != nil || templateCount != 1 {
		t.Fatalf("legacy template lost after down: count=%d err=%v", templateCount, err)
	}

	// 可再次前滚恢复。
	if err := goose.UpTo(database, "migrations", 143); err != nil {
		t.Fatalf("re-up to 143: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version < 143 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
	if err := database.QueryRow(`SELECT platform FROM creation_template WHERE id=$1`, legacyID).Scan(&legacyPlatform); err != nil || legacyPlatform != "" {
		t.Fatalf("legacy template after re-up: platform=%q err=%v", legacyPlatform, err)
	}
}
