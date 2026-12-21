package db

import (
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

// B-07 / UB-07-1：迁移 00145 creation_template 标签/元数据/修订号与版本快照表。
// 覆盖：Up 后旧模板默认值可读、可插入带标签/元数据/修订号模板、版本表与索引存在；
// Down 在存在版本快照或增强字段数据时拒绝并计数，清理后成功且旧模板数据保留，可再次前滚。
func TestCreationTemplateEnhanceMigration(t *testing.T) {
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
	if err := database.QueryRow(`INSERT INTO workspace (name) VALUES ('模板增强迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	// 旧模板（不传 tags/meta/revision）：按默认值回填，兼容旧写入路径。
	var legacyID string
	if err := database.QueryRow(`INSERT INTO creation_template (workspace_id, content_format, name)
		VALUES ($1, 'long_article', '旧模板默认回填') RETURNING id`, wsID).Scan(&legacyID); err != nil {
		t.Fatalf("insert legacy template: %v", err)
	}
	var legacyTags string
	var legacyMeta string
	var legacyRevision int
	if err := database.QueryRow(`SELECT tags::text, meta::text, revision FROM creation_template WHERE id=$1`, legacyID).
		Scan(&legacyTags, &legacyMeta, &legacyRevision); err != nil {
		t.Fatalf("read legacy template defaults: %v", err)
	}
	if legacyTags != `{}` || legacyRevision != 1 || legacyMeta != `{}` {
		t.Fatalf("legacy template defaults wrong: tags=%q meta=%q revision=%d", legacyTags, legacyMeta, legacyRevision)
	}

	// 可插入带标签/元数据/修订号的工作区模板，并写入一条版本快照。
	var enhancedID string
	if err := database.QueryRow(`INSERT INTO creation_template
		(workspace_id, platform, content_format, name, tags, meta, revision)
		VALUES ($1, 'wechat_mp', 'card_post', '公众号卡片模板', $2, $3, $4) RETURNING id`,
		wsID, []string{"卡片", "清单"}, `{"source":"manual"}`, 2).Scan(&enhancedID); err != nil {
		t.Fatalf("insert enhanced template: %v", err)
	}
	if _, err := database.Exec(`INSERT INTO creation_template_version
		(template_id, workspace_id, revision, snapshot, note) VALUES ($1, $2, $3, $4, $5)`,
		enhancedID, wsID, 2, `{"name":"公众号卡片模板"}`, "首次保存快照"); err != nil {
		t.Fatalf("insert version snapshot: %v", err)
	}
	var versionCount int
	if err := database.QueryRow(`SELECT count(*) FROM creation_template_version WHERE template_id=$1`, enhancedID).
		Scan(&versionCount); err != nil || versionCount != 1 {
		t.Fatalf("version snapshot not persisted: count=%d err=%v", versionCount, err)
	}
	// 版本表索引存在且条件符合规格。
	var indexDef string
	if err := database.QueryRow(`SELECT indexdef FROM pg_indexes
		WHERE schemaname = current_schema() AND tablename = 'creation_template_version'
		  AND indexname = 'creation_template_version_template_idx'`).Scan(&indexDef); err != nil {
		t.Fatalf("query version index: %v", err)
	}
	for _, want := range []string{"(workspace_id, template_id, created_at DESC)"} {
		if !strings.Contains(indexDef, want) {
			t.Fatalf("version index definition missing %q: %s", want, indexDef)
		}
	}

	// 存在版本快照：Down 必须拒绝并明确计数；00145 的列与版本表保持不变。
	err := goose.DownTo(database, "migrations", 144)
	if err == nil || !strings.Contains(err.Error(), "cannot roll back 00145: 1 template version snapshots exist") {
		t.Fatalf("down with version snapshot must be rejected with count, got %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version < 145 {
		t.Fatalf("00145 must not be rolled back after refused down: version=%d err=%v", version, err)
	}
	if _, err := database.Exec(`SELECT tags, meta, revision FROM creation_template WHERE id=$1`, legacyID); err != nil {
		t.Fatalf("enhance columns lost after refused down: %v", err)
	}
	var versionTableAfterRefusal int
	if err := database.QueryRow(`SELECT count(*) FROM pg_tables WHERE schemaname=current_schema() AND tablename='creation_template_version'`).
		Scan(&versionTableAfterRefusal); err != nil || versionTableAfterRefusal != 1 {
		t.Fatalf("version table lost after refused down: count=%d err=%v", versionTableAfterRefusal, err)
	}

	// 清理版本快照后，Down 仍因增强模板带 tags/meta/revision 而拒绝。
	if _, err := database.Exec(`DELETE FROM creation_template_version WHERE template_id=$1`, enhancedID); err != nil {
		t.Fatal(err)
	}
	err = goose.DownTo(database, "migrations", 144)
	if err == nil || !strings.Contains(err.Error(), "cannot roll back 00145: 1 templates carry tags/meta/revision data") {
		t.Fatalf("down with enhanced template must be rejected with count, got %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version < 145 {
		t.Fatalf("00145 must not be rolled back after second refused down: version=%d err=%v", version, err)
	}

	// 清理增强模板后 Down 成功，版本表与列被移除，旧模板数据保留。
	if _, err := database.Exec(`DELETE FROM creation_template WHERE id=$1`, enhancedID); err != nil {
		t.Fatal(err)
	}
	if err := goose.DownTo(database, "migrations", 144); err != nil {
		t.Fatalf("down after clearing enhanced templates: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version > 144 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	var versionTableCount int
	if err := database.QueryRow(`SELECT count(*) FROM pg_tables WHERE schemaname=current_schema() AND tablename='creation_template_version'`).
		Scan(&versionTableCount); err != nil || versionTableCount != 0 {
		t.Fatalf("version table still present after down: count=%d err=%v", versionTableCount, err)
	}
	var templateCount int
	if err := database.QueryRow(`SELECT count(*) FROM creation_template WHERE id=$1`, legacyID).Scan(&templateCount); err != nil || templateCount != 1 {
		t.Fatalf("legacy template lost after down: count=%d err=%v", templateCount, err)
	}

	// 可再次前滚恢复。
	if err := goose.UpTo(database, "migrations", 145); err != nil {
		t.Fatalf("re-up to 145: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version < 145 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
	if err := database.QueryRow(`SELECT revision FROM creation_template WHERE id=$1`, legacyID).Scan(&legacyRevision); err != nil || legacyRevision != 1 {
		t.Fatalf("legacy template revision after re-up: %d err=%v", legacyRevision, err)
	}
}
