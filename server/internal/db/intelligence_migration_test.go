package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// A-07 / UA-07-1：00147 intelligence_source / intelligence_signal Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，且回退后可再次前滚。
func TestIntelligenceMigrationDownGuard(t *testing.T) {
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
	if latest < 147 {
		t.Fatalf("latest migration version %d, expect ≥147", latest)
	}

	var wsID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('情报引擎迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	var sourceID string
	if err := freshDB.QueryRow(`INSERT INTO intelligence_source (workspace_id, tier, subreddit, sort_mode, interval_min)
		VALUES ($1, 'rss', 'LocalLLaMA', 'rising', 15) RETURNING id`, wsID).Scan(&sourceID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`INSERT INTO intelligence_signal
		(workspace_id, source_id, external_id, subreddit, canonical_url, title_orig, ingest_tier)
		VALUES ($1, $2, 't3_test1', 'LocalLLaMA', 'https://www.reddit.com/r/LocalLLaMA/comments/t3_test1/', 'Test title', 'rss')`,
		wsID, sourceID); err != nil {
		t.Fatal(err)
	}

	// 约束：轮询间隔 <15 分钟拒绝。
	if _, err := freshDB.Exec(`INSERT INTO intelligence_source (workspace_id, tier, subreddit, sort_mode, interval_min)
		VALUES ($1, 'rss', 'BadSub', 'hot', 10)`, wsID); err == nil {
		t.Fatal("interval_min < 15 must be rejected")
	}
	// 约束：provider 仅 reddit；sort_mode 取值受限。
	if _, err := freshDB.Exec(`INSERT INTO intelligence_source (workspace_id, provider, tier, subreddit, sort_mode)
		VALUES ($1, 'x', 'rss', 'XSub', 'hot')`, wsID); err == nil {
		t.Fatal("non-reddit provider must be rejected")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 146); err == nil || !strings.Contains(err.Error(), "仍有") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM intelligence_signal WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM intelligence_source WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 146); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 146 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 147); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 147 {
		t.Fatalf("re-up version: got %d, err=%v", version, version)
	}
	_ = uuid.New()
}
