package db

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// D-232：账号去锁迁移 00142 验收。覆盖旧账号偏好回填、旧作品 family 回填、
// 旧 CHECK 删除后可写入新平台/新形态/多值偏好、Down 守卫（NULL/新平台/新形态/偏好偏离）
// 与清理后可回退再前滚。全部使用隔离建库，严禁触碰 dev 库。
func TestAccountFormatUnlockUpBackfillAndConstraints(t *testing.T) {
	ctx := context.Background()
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	database, _ := newToutiaoMigrationTestDB(t)
	// 先迁移到 00141，构造旧库状态（避免依赖并行中的 00143）。
	if err := goose.UpTo(database, "migrations", 141); err != nil {
		t.Fatalf("migrate to 141: %v", err)
	}
	workspaceID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO workspace (id, name) VALUES ($1, 'D-232 迁移验收工作区')`, workspaceID); err != nil {
		t.Fatal(err)
	}

	// 旧账号：三平台各一，验证 preferred_formats 回填为 ARRAY[content_format]。
	legacyAccounts := []struct{ platform, format string }{
		{"wechat_mp", "long_article"},
		{"xhs", "image_note"},
		{"toutiao", "micro_post"},
	}
	accountIDs := map[string]string{}
	for _, a := range legacyAccounts {
		id := uuid.NewString()
		if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format) VALUES ($1, $2, $3, $4, $5)`,
			id, workspaceID, a.platform, a.platform+" 旧账号", a.format); err != nil {
			t.Fatal(err)
		}
		accountIDs[a.format] = id
	}

	// 旧作品：覆盖附录 B 全部 9 个 legacy key，另加 content_format='' 的历史异常行。
	familyByFormat := map[string]string{
		"long_article": "article",
		"qa_article":   "article",
		"briefing":     "article",
		"image_note":   "note",
		"list_note":    "note",
		"card_post":    "card",
		"script":       "script",
		"comic":        "comic",
		"micro_post":   "dynamic",
	}
	workIDs := map[string]string{}
	anyAccount := accountIDs["long_article"]
	for format := range familyByFormat {
		id := uuid.NewString()
		if _, err := database.ExecContext(ctx, `INSERT INTO work (id, account_id, content_format, title) VALUES ($1, $2, $3, $4)`,
			id, anyAccount, format, "旧作品-"+format); err != nil {
			t.Fatal(err)
		}
		workIDs[format] = id
	}
	emptyFormatWork := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO work (id, account_id, content_format, title) VALUES ($1, $2, '', '历史空形态异常作品')`,
		emptyFormatWork, anyAccount); err != nil {
		t.Fatal(err)
	}

	if err := goose.UpTo(database, "migrations", 142); err != nil {
		t.Fatalf("migrate 00142: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 142 {
		t.Fatalf("version after 00142: got %d err=%v", version, err)
	}

	// 旧账号偏好回填校验。
	for _, a := range legacyAccounts {
		var got string
		if err := database.QueryRowContext(ctx, `SELECT array_to_string(preferred_formats, ',') FROM platform_account WHERE id=$1`, accountIDs[a.format]).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != a.format {
			t.Fatalf("account %s/%s preferred_formats backfill: got %q", a.platform, a.format, got)
		}
		var single bool
		if err := database.QueryRowContext(ctx, `SELECT cardinality(preferred_formats) = 1 AND preferred_formats[1] = $2 FROM platform_account WHERE id=$1`,
			accountIDs[a.format], a.format).Scan(&single); err != nil || !single {
			t.Fatalf("account %s preferred_formats single-value check: single=%v err=%v", a.platform, single, err)
		}
	}

	// 旧作品 family 回填校验（9 个 legacy key 全部映射）。
	for format, want := range familyByFormat {
		var got string
		if err := database.QueryRowContext(ctx, `SELECT format_family FROM work WHERE id=$1`, workIDs[format]).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Fatalf("work %s format_family: got %q want %q", format, got, want)
		}
	}
	// 规格 §3.2 回填后校验：format_family='' 且 content_format<>'' 的行数必须为 0。
	var invalid int
	if err := database.QueryRowContext(ctx, `SELECT count(*) FROM work WHERE format_family = '' AND content_format <> ''`).Scan(&invalid); err != nil || invalid != 0 {
		t.Fatalf("work rows with content_format but empty format_family: count=%d err=%v", invalid, err)
	}
	// content_format='' 的历史异常行保留 format_family=''，不阻断迁移。
	var emptyFamily string
	if err := database.QueryRowContext(ctx, `SELECT format_family FROM work WHERE id=$1`, emptyFormatWork).Scan(&emptyFamily); err != nil || emptyFamily != "" {
		t.Fatalf("empty content_format work family: got %q err=%v", emptyFamily, err)
	}

	// 列属性：content_format 可空；preferred_formats / format_family NOT NULL 且有默认值。
	var nullable string
	if err := database.QueryRowContext(ctx, `SELECT is_nullable FROM information_schema.columns WHERE table_name='platform_account' AND column_name='content_format'`).Scan(&nullable); err != nil || nullable != "YES" {
		t.Fatalf("platform_account.content_format should be nullable: got %q err=%v", nullable, err)
	}
	if err := database.QueryRowContext(ctx, `SELECT is_nullable FROM information_schema.columns WHERE table_name='platform_account' AND column_name='preferred_formats'`).Scan(&nullable); err != nil || nullable != "NO" {
		t.Fatalf("platform_account.preferred_formats should be NOT NULL: got %q err=%v", nullable, err)
	}
	if err := database.QueryRowContext(ctx, `SELECT is_nullable FROM information_schema.columns WHERE table_name='work' AND column_name='format_family'`).Scan(&nullable); err != nil || nullable != "NO" {
		t.Fatalf("work.format_family should be NOT NULL: got %q err=%v", nullable, err)
	}

	// 旧 CHECK 已删除。
	for _, name := range []string{"platform_account_platform_format_check", "platform_account_content_format_check", "platform_account_platform_check"} {
		var count int
		if err := database.QueryRowContext(ctx, `SELECT count(*) FROM pg_constraint WHERE conrelid = 'platform_account'::regclass AND conname = $1`, name).Scan(&count); err != nil || count != 0 {
			t.Fatalf("constraint %s should be dropped: count=%d err=%v", name, count, err)
		}
	}

	// CHECK 删除后可插入：新平台 + 新形态、NULL 默认形态、多值偏好。
	newPlatformID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format, preferred_formats)
		VALUES ($1, $2, 'bilibili', '新平台账号', 'video_note', ARRAY['video_note','image_note'])`, newPlatformID, workspaceID); err != nil {
		t.Fatalf("insert new platform/format/multi preferred_formats: %v", err)
	}
	var pref string
	if err := database.QueryRowContext(ctx, `SELECT array_to_string(preferred_formats, ',') FROM platform_account WHERE id=$1`, newPlatformID).Scan(&pref); err != nil || pref != "video_note,image_note" {
		t.Fatalf("new platform preferred_formats: got %q err=%v", pref, err)
	}
	nullFormatID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format) VALUES ($1, $2, 'wechat_mp', '空默认形态账号', NULL)`, nullFormatID, workspaceID); err != nil {
		t.Fatalf("insert NULL content_format: %v", err)
	}
	// 新平台/新形态的旧合法组合限制也不再生效（如 wechat_mp + image_note）。
	crossFormatID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format) VALUES ($1, $2, 'wechat_mp', '跨形态账号', 'image_note')`, crossFormatID, workspaceID); err != nil {
		t.Fatalf("insert legacy platform with non-legacy pair: %v", err)
	}
	// 未传 preferred_formats 时默认 '{}'。
	var defaultPref string
	if err := database.QueryRowContext(ctx, `SELECT array_to_string(preferred_formats, ',') FROM platform_account WHERE id=$1`, nullFormatID).Scan(&defaultPref); err != nil || defaultPref != "" {
		t.Fatalf("default preferred_formats should be empty: got %q err=%v", defaultPref, err)
	}
}

// D-232：未知 content_format 的作品保留 format_family=”，不阻断迁移。
func TestAccountFormatUnlockUnknownFormatRetained(t *testing.T) {
	ctx := context.Background()
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	database, _ := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(database, "migrations", 141); err != nil {
		t.Fatalf("migrate to 141: %v", err)
	}
	workspaceID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO workspace (id, name) VALUES ($1, 'D-232 未知形态测试')`, workspaceID); err != nil {
		t.Fatal(err)
	}
	accountID, workID := uuid.NewString(), uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format) VALUES ($1, $2, 'wechat_mp', '旧账号', 'long_article')`, accountID, workspaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(ctx, `INSERT INTO work (id, account_id, content_format, title) VALUES ($1, $2, 'unknown_legacy_format', '未知形态作品')`, workID, accountID); err != nil {
		t.Fatal(err)
	}
	if err := goose.UpTo(database, "migrations", 142); err != nil {
		t.Fatalf("migrate 00142 with unknown work format should not fail: %v", err)
	}
	var family string
	if err := database.QueryRowContext(ctx, `SELECT format_family FROM work WHERE id=$1`, workID).Scan(&family); err != nil || family != "" {
		t.Fatalf("unknown content_format should keep format_family='': got %q err=%v", family, err)
	}
}

// D-232：00142 Down 守卫逐项验证，清理后可回退到 00141 并再次前滚。
func TestAccountFormatUnlockDownGuards(t *testing.T) {
	ctx := context.Background()
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	database, _ := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(database, "migrations", 141); err != nil {
		t.Fatalf("migrate to 141: %v", err)
	}
	workspaceID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO workspace (id, name) VALUES ($1, 'D-232 Down 守卫工作区')`, workspaceID); err != nil {
		t.Fatal(err)
	}
	goodAccountID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format) VALUES ($1, $2, 'wechat_mp', '合法旧账号', 'long_article')`, goodAccountID, workspaceID); err != nil {
		t.Fatal(err)
	}
	if err := goose.UpTo(database, "migrations", 142); err != nil {
		t.Fatalf("migrate 00142: %v", err)
	}
	expectRefuse := func(t *testing.T, wantSubstr string) {
		t.Helper()
		err := goose.DownTo(database, "migrations", 141)
		if err == nil || !strings.Contains(err.Error(), wantSubstr) {
			t.Fatalf("down must be refused with %q, got %v", wantSubstr, err)
		}
		if version, vErr := goose.GetDBVersion(database); vErr != nil || version != 142 {
			t.Fatalf("version after refused down: got %d err=%v", version, vErr)
		}
		var count int
		if qErr := database.QueryRowContext(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name='platform_account' AND column_name='preferred_formats'`).Scan(&count); qErr != nil || count != 1 {
			t.Fatalf("preferred_formats column must remain after refused down: count=%d err=%v", count, qErr)
		}
	}

	// 1) NULL content_format。
	nullID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format) VALUES ($1, $2, 'wechat_mp', '空默认形态', NULL)`, nullID, workspaceID); err != nil {
		t.Fatal(err)
	}
	expectRefuse(t, "1 platform_account rows have NULL or non-legacy content_format")
	if _, err := database.ExecContext(ctx, `DELETE FROM platform_account WHERE id=$1`, nullID); err != nil {
		t.Fatal(err)
	}

	// 2) 新平台。
	newPlatformID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format) VALUES ($1, $2, 'bilibili', '新平台账号', 'long_article')`, newPlatformID, workspaceID); err != nil {
		t.Fatal(err)
	}
	expectRefuse(t, "1 platform_account rows use non-legacy platform")
	if _, err := database.ExecContext(ctx, `DELETE FROM platform_account WHERE id=$1`, newPlatformID); err != nil {
		t.Fatal(err)
	}

	// 3) 旧平台 + 旧形态值，但组合不被旧 CHECK 允许。
	pairID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format) VALUES ($1, $2, 'wechat_mp', '跨形态账号', 'image_note')`, pairID, workspaceID); err != nil {
		t.Fatal(err)
	}
	expectRefuse(t, "1 accounts have platform/format pair rejected by legacy CHECK")
	if _, err := database.ExecContext(ctx, `DELETE FROM platform_account WHERE id=$1`, pairID); err != nil {
		t.Fatal(err)
	}

	// 4) 作品使用非 legacy 形态。
	badWorkID := uuid.NewString()
	if _, err := database.ExecContext(ctx, `INSERT INTO work (id, account_id, content_format, title) VALUES ($1, $2, 'video_note', '新形态作品')`, badWorkID, goodAccountID); err != nil {
		t.Fatal(err)
	}
	expectRefuse(t, "1 work rows use non-legacy content_format")
	if _, err := database.ExecContext(ctx, `DELETE FROM work WHERE id=$1`, badWorkID); err != nil {
		t.Fatal(err)
	}

	// 5) 偏好偏离旧模型（多值）。
	if _, err := database.ExecContext(ctx, `UPDATE platform_account SET preferred_formats = ARRAY['long_article','qa_article'] WHERE id=$1`, goodAccountID); err != nil {
		t.Fatal(err)
	}
	expectRefuse(t, "1 accounts have preferred_formats beyond legacy default")
	// 空偏好同样偏离默认，应拒绝。
	if _, err := database.ExecContext(ctx, `UPDATE platform_account SET preferred_formats = '{}' WHERE id=$1`, goodAccountID); err != nil {
		t.Fatal(err)
	}
	expectRefuse(t, "1 accounts have preferred_formats beyond legacy default")
	// 恢复默认偏好。
	if _, err := database.ExecContext(ctx, `UPDATE platform_account SET preferred_formats = ARRAY['long_article'] WHERE id=$1`, goodAccountID); err != nil {
		t.Fatal(err)
	}

	// 清理后（仅剩合法旧数据）可回退。
	if err := goose.DownTo(database, "migrations", 141); err != nil {
		t.Fatalf("down after cleanup must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 141 {
		t.Fatalf("version after down: got %d err=%v", version, err)
	}
	var exists int
	if err := database.QueryRowContext(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name='platform_account' AND column_name='preferred_formats'`).Scan(&exists); err != nil || exists != 0 {
		t.Fatalf("preferred_formats should be dropped after down: count=%d err=%v", exists, err)
	}
	if err := database.QueryRowContext(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name='work' AND column_name='format_family'`).Scan(&exists); err != nil || exists != 0 {
		t.Fatalf("work.format_family should be dropped after down: count=%d err=%v", exists, err)
	}
	var nullable string
	if err := database.QueryRowContext(ctx, `SELECT is_nullable FROM information_schema.columns WHERE table_name='platform_account' AND column_name='content_format'`).Scan(&nullable); err != nil || nullable != "NO" {
		t.Fatalf("content_format should be NOT NULL after down: got %q err=%v", nullable, err)
	}
	for _, name := range []string{"platform_account_platform_format_check", "platform_account_content_format_check", "platform_account_platform_check"} {
		var count int
		if err := database.QueryRowContext(ctx, `SELECT count(*) FROM pg_constraint WHERE conrelid = 'platform_account'::regclass AND conname = $1`, name).Scan(&count); err != nil || count != 1 {
			t.Fatalf("constraint %s should be restored after down: count=%d err=%v", name, count, err)
		}
	}
	// 回退后旧 CHECK 生效。
	if _, err := database.ExecContext(ctx, `INSERT INTO platform_account (workspace_id, platform, name, content_format) VALUES ($1, 'wechat_mp', '回退后新形态', 'image_note')`, workspaceID); err == nil {
		t.Fatal("legacy CHECK should reject invalid platform/format pair after down")
	}

	// 再次前滚：回填重新生效。
	if err := goose.UpTo(database, "migrations", 142); err != nil {
		t.Fatalf("re-up 00142: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 142 {
		t.Fatalf("version after re-up: got %d err=%v", version, err)
	}
	var pref string
	if err := database.QueryRowContext(ctx, `SELECT array_to_string(preferred_formats, ',') FROM platform_account WHERE id=$1`, goodAccountID).Scan(&pref); err != nil || pref != "long_article" {
		t.Fatalf("preferred_formats after re-up: got %q err=%v", pref, err)
	}
}
