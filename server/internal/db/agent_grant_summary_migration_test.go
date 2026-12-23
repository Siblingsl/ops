package db

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// W22 B-11（D-250.15 第二阶段切片）：00160 授权动作类型 CHECK 扩展迁移演练。
//
// 口径：
//  - Up 把 agent_batch_grant.action_type CHECK 从仅 ('readonly') 扩为 ('readonly','summary')；
//  - summary 仅表示本地确定性汇总（本地库只读计算，不调模型 / 不联网 / 不写业务表），不新增
//    路由 / 不新增 agent 工具 / 不开放写入类或外部发布；
//  - Down 若存在 summary 授权行必须拒绝破坏性回滚（保留数据、前滚修复）；无 summary 行时
//    恢复原 CHECK（仅 readonly）；
//  - 覆盖 FreshUp、LegacyUpgrade（含已有 readonly 授权行升级保留）、Down 空表 / 带 summary 行
//    拒绝、ReUp。

// agentGrantSummaryVersion 与 migrations/00160_agent_grant_summary_action.sql 对应。
const agentGrantSummaryVersion = 160

// seedAgentGrantRow 播种一条授权台账行；action 为 readonly / summary。
func seedAgentGrantRow(t *testing.T, db *sql.DB, wsID, userID, action string) string {
	t.Helper()
	itemID := uuid.NewString()
	var grantID string
	if err := db.QueryRow(`INSERT INTO agent_batch_grant
		(workspace_id, user_id, action_type, item_ids, item_hashes, manifest_hash, token_hash, max_items, ttl_minutes, expires_at)
		VALUES ($1,$2,$3,ARRAY[$4::uuid],ARRAY[$5],$6,$7,5,10,now()+interval '10 minutes') RETURNING id`,
		wsID, userID, action, itemID, "hash-"+itemID, "manifest-160", "tokenhash-160").Scan(&grantID); err != nil {
		t.Fatalf("seed grant action=%s: %v", action, err)
	}
	return grantID
}

// agentGrantCheckDef 读取 agent_batch_grant.action_type CHECK 约束定义。
func agentGrantCheckDef(t *testing.T, db *sql.DB) string {
	t.Helper()
	var def string
	if err := db.QueryRow(`SELECT pg_get_constraintdef(oid)
		FROM pg_constraint WHERE conrelid='agent_batch_grant'::regclass AND conname='agent_batch_grant_action_type_check'`,
	).Scan(&def); err != nil {
		t.Fatalf("constraint agent_batch_grant_action_type_check: %v", err)
	}
	return def
}

// TestAgentGrantSummaryFreshUp：空库全量 Up；CHECK 同时放行 readonly / summary；
// 非法动作（write）被 DB 拒绝；合法两类行均可写入。
func TestAgentGrantSummaryFreshUp(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	db, url := newToutiaoMigrationTestDB(t)
	if err := Migrate(url); err != nil {
		t.Fatalf("fresh up: %v", err)
	}
	latest := latestMigrationVersion(t)
	if version, err := goose.GetDBVersion(db); err != nil || version != latest {
		t.Fatalf("fresh version: got %d, latest %d, err=%v", version, latest, err)
	}

	wsID := f04Workspace(t, db)
	userID := f04User(t, db, "b1160-fresh")

	readonlyID := seedAgentGrantRow(t, db, wsID, userID, "readonly")
	summaryID := seedAgentGrantRow(t, db, wsID, userID, "summary")
	if readonlyID == "" || summaryID == "" {
		t.Fatal("readonly / summary 授权行必须可写入")
	}

	def := agentGrantCheckDef(t, db)
	if !strings.Contains(def, "readonly") || !strings.Contains(def, "summary") {
		t.Fatalf("fresh check must allow readonly/summary, got %s", def)
	}

	// 非法动作 INSERT 必须被 DB CHECK 拒绝。
	itemID := uuid.NewString()
	if _, err := db.Exec(`INSERT INTO agent_batch_grant
		(workspace_id, user_id, action_type, item_ids, item_hashes, manifest_hash, token_hash, max_items, ttl_minutes, expires_at)
		VALUES ($1,$2,'write',ARRAY[$3::uuid],ARRAY[$4],$5,$6,5,10,now()+interval '10 minutes')`,
		wsID, userID, itemID, "hash-"+itemID, "manifest-bad", "tokenhash-bad"); err == nil {
		t.Fatal("非法动作 write 必须被 DB CHECK 拒绝")
	}

	var count int
	if err := db.QueryRow(`SELECT count(*) FROM agent_batch_grant WHERE workspace_id=$1`, wsID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("fresh 授权行计数 = %d, want 2", count)
	}

	t.Logf("[B1160] FRESH_UP version=%d check=%s readonly_rows=1 summary_rows=1", latest, def)
}

// TestAgentGrantSummaryLegacyUpgradePreservesReadonly：
// 旧库（停在 00159）含已有 readonly 授权行与逐项审计；升级到最新版本后旧数据不丢失、动作不改写；
// 升级后 summary 可写入，非法动作仍被拒。
func TestAgentGrantSummaryLegacyUpgradePreservesReadonly(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	db, url := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(db, "migrations", agentGrantSummaryVersion-1); err != nil {
		t.Fatalf("up to 159: %v", err)
	}

	wsID := f04Workspace(t, db)
	userID := f04User(t, db, "b1160-legacy")
	readonlyID := seedAgentGrantRow(t, db, wsID, userID, "readonly")
	if _, err := db.Exec(`INSERT INTO agent_batch_grant_item_audit
		(grant_id, workspace_id, user_id, item_id, item_hash, action_type, status, error_code, result_digest, attempt)
		VALUES ($1,$2,$3,$4,$5,'readonly','succeeded','','digest-legacy',1)`,
		readonlyID, wsID, userID, uuid.New(), "hash-legacy"); err != nil {
		t.Fatal(err)
	}

	if err := Migrate(url); err != nil {
		t.Fatalf("upgrade to latest: %v", err)
	}
	latest := latestMigrationVersion(t)
	if version, err := goose.GetDBVersion(db); err != nil || version != latest {
		t.Fatalf("upgraded version: got %d, latest %d, err=%v", version, latest, err)
	}

	// 旧 readonly 行保留、动作仍为 readonly；审计行保留。
	var legacyAction string
	if err := db.QueryRow(`SELECT action_type FROM agent_batch_grant WHERE id=$1`, readonlyID).Scan(&legacyAction); err != nil {
		t.Fatalf("read legacy readonly grant: %v", err)
	}
	if legacyAction != "readonly" {
		t.Fatalf("legacy readonly grant must be preserved, got %s", legacyAction)
	}
	var auditCount int
	if err := db.QueryRow(`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1`, readonlyID).Scan(&auditCount); err != nil {
		t.Fatal(err)
	}
	if auditCount != 1 {
		t.Fatalf("legacy audit row lost, count=%d", auditCount)
	}

	// 升级后 summary 可写入；非法动作仍被拒。
	summaryID := seedAgentGrantRow(t, db, wsID, userID, "summary")
	if summaryID == "" {
		t.Fatal("升级后 summary 授权行必须可写入")
	}
	badItem := uuid.NewString()
	if _, err := db.Exec(`INSERT INTO agent_batch_grant
		(workspace_id, user_id, action_type, item_ids, item_hashes, manifest_hash, token_hash, max_items, ttl_minutes, expires_at)
		VALUES ($1,$2,'suggest',ARRAY[$3::uuid],ARRAY[$4],$5,$6,5,10,now()+interval '10 minutes')`,
		wsID, userID, badItem, "hash-"+badItem, "manifest-bad", "tokenhash-bad"); err == nil {
		t.Fatal("非法动作 suggest 必须被 DB CHECK 拒绝")
	}

	t.Logf("[B1160] LEGACY_UPGRADE version=%d legacy_readonly=preserved legacy_audit=preserved summary=allowed", latest)
}

// TestAgentGrantSummaryDownAndReUp：
//  - 带 summary 行 Down 必须被拒绝（版本不回退、数据保留）；
//  - 删除 summary 行后 Down 允许并恢复原 CHECK（仅 readonly），readonly 行保留；
//  - ReUp 重新落地 readonly/summary CHECK；
//  - 另一隔离库验空表 Down / ReUp 版本口径。
func TestAgentGrantSummaryDownAndReUp(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}

	db, url := newToutiaoMigrationTestDB(t)
	if err := Migrate(url); err != nil {
		t.Fatalf("fresh up: %v", err)
	}
	wsID := f04Workspace(t, db)
	userID := f04User(t, db, "b1160-down")
	readonlyID := seedAgentGrantRow(t, db, wsID, userID, "readonly")
	summaryID := seedAgentGrantRow(t, db, wsID, userID, "summary")

	// 带 summary 行 Down：拒绝，版本不回退。
	err := goose.DownTo(db, "migrations", agentGrantSummaryVersion-1)
	if err == nil || !strings.Contains(err.Error(), "拒绝破坏性回滚") {
		t.Fatalf("DOWN_WITH_SUMMARY must be rejected (%q), got %v", "拒绝破坏性回滚", err)
	}
	if version, verr := goose.GetDBVersion(db); verr != nil || version != agentGrantSummaryVersion {
		t.Fatalf("version must stay %d after refused down, got %d err=%v", agentGrantSummaryVersion, version, verr)
	}
	var preserved int
	if err := db.QueryRow(`SELECT count(*) FROM agent_batch_grant WHERE id IN ($1,$2)`, readonlyID, summaryID).Scan(&preserved); err != nil {
		t.Fatal(err)
	}
	if preserved != 2 {
		t.Fatalf("summary/readonly 行在拒绝回滚后必须保留, preserved=%d", preserved)
	}

	// 删除 summary 行后 Down 允许：恢复原 CHECK（仅 readonly），readonly 行保留。
	if _, err := db.Exec(`DELETE FROM agent_batch_grant WHERE id=$1`, summaryID); err != nil {
		t.Fatal(err)
	}
	if err := goose.DownTo(db, "migrations", agentGrantSummaryVersion-1); err != nil {
		t.Fatalf("DOWN_WITHOUT_SUMMARY: %v", err)
	}
	if version, err := goose.GetDBVersion(db); err != nil || version != agentGrantSummaryVersion-1 {
		t.Fatalf("down version: got %d, want %d, err=%v", version, agentGrantSummaryVersion-1, err)
	}
	oldDef := agentGrantCheckDef(t, db)
	if !strings.Contains(oldDef, "readonly") || strings.Contains(oldDef, "summary") {
		t.Fatalf("down must restore readonly-only check, got %s", oldDef)
	}
	var legacyAction string
	if err := db.QueryRow(`SELECT action_type FROM agent_batch_grant WHERE id=$1`, readonlyID).Scan(&legacyAction); err != nil {
		t.Fatalf("readonly row lost after down: %v", err)
	}
	if legacyAction != "readonly" {
		t.Fatalf("readonly row changed after down: %s", legacyAction)
	}

	// ReUp 重新落地 readonly/summary CHECK。
	if err := goose.UpTo(db, "migrations", agentGrantSummaryVersion); err != nil {
		t.Fatalf("REUP: %v", err)
	}
	if version, err := goose.GetDBVersion(db); err != nil || version != agentGrantSummaryVersion {
		t.Fatalf("re-up version: got %d, want %d, err=%v", version, agentGrantSummaryVersion, err)
	}
	newDef := agentGrantCheckDef(t, db)
	if !strings.Contains(newDef, "readonly") || !strings.Contains(newDef, "summary") {
		t.Fatalf("re-up must land readonly/summary check, got %s", newDef)
	}

	// 空表 Down / ReUp：另一隔离库直接 Up 到 160，回退 159，再前滚。
	emptyDB, emptyURL := newToutiaoMigrationTestDB(t)
	if err := Migrate(emptyURL); err != nil {
		t.Fatalf("empty fresh up: %v", err)
	}
	if err := goose.DownTo(emptyDB, "migrations", agentGrantSummaryVersion-1); err != nil {
		t.Fatalf("DOWN_EMPTY: %v", err)
	}
	if version, err := goose.GetDBVersion(emptyDB); err != nil || version != agentGrantSummaryVersion-1 {
		t.Fatalf("empty down version: got %d, want %d, err=%v", version, agentGrantSummaryVersion-1, err)
	}
	if err := goose.UpTo(emptyDB, "migrations", agentGrantSummaryVersion); err != nil {
		t.Fatalf("EMPTY REUP: %v", err)
	}
	if version, err := goose.GetDBVersion(emptyDB); err != nil || version != agentGrantSummaryVersion {
		t.Fatalf("empty re-up version: got %d, want %d, err=%v", version, agentGrantSummaryVersion, err)
	}

	t.Logf("[B1160] DOWN_WITH_SUMMARY=REJECTED DOWN_WITHOUT_SUMMARY=ALLOWED DOWN_EMPTY=PASS REUP=PASS check=%s", newDef)
}
