package db

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// TestAgentWindowMigration00162 覆盖 docs/50 §5.1/§5.2/§17 与 docs/51 BW-04：
// 00162 三表（agent_window / agent_window_window_event / agent_window_run_ref）
// 的列、CHECK、索引、逻辑引用无 FK，以及 Down 段“有数据拒绝破坏性回滚、空表可回滚”保护。
func TestAgentWindowMigration00162(t *testing.T) {
	ctx := context.Background()
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}

	database, _ := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(database, "migrations", 162); err != nil {
		t.Fatalf("goose up to 162: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 162 {
		t.Fatalf("version after up: got %d, err=%v, want 162", version, err)
	}

	// 1. 三张表存在。
	for _, table := range []string{"agent_window", "agent_window_window_event", "agent_window_run_ref"} {
		var n int
		if err := database.QueryRowContext(ctx,
			`SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`,
			table).Scan(&n); err != nil {
			t.Fatalf("check table %s: %v", table, err)
		}
		if n != 1 {
			t.Fatalf("table %s must exist after migration 00162", table)
		}
	}

	// 2. 关键列与类型（字段名/类型与 docs/50 §5.2 一致）。
	wantColumns := map[string]map[string]string{
		"agent_window": {
			"id": "uuid", "workspace_id": "uuid", "user_id": "uuid", "desktop_device_id": "uuid",
			"name": "text", "group_name": "text", "tags": "ARRAY", "ordinal": "integer",
			"engine": "text", "sandbox_status": "text", "control_state": "text", "epoch": "bigint",
			"partition_key": "text", "proxy_id": "uuid", "fingerprint_id": "uuid",
			"startup_urls": "ARRAY", "account_id": "uuid", "last_url": "text", "last_title": "text",
			"last_active_at": "timestamp with time zone", "deleted_at": "timestamp with time zone",
			"created_at": "timestamp with time zone", "updated_at": "timestamp with time zone",
		},
		"agent_window_window_event": {
			"id": "bigint", "window_id": "uuid", "workspace_id": "uuid", "user_id": "uuid",
			"kind": "text", "detail": "jsonb", "actor": "text",
			"created_at": "timestamp with time zone",
		},
		"agent_window_run_ref": {
			"id": "uuid", "workspace_id": "uuid", "user_id": "uuid",
			"conversation_id": "uuid", "run_id": "uuid", "window_id": "uuid",
			"ref_kind": "text", "created_at": "timestamp with time zone",
		},
	}
	for table, cols := range wantColumns {
		for column, dataType := range cols {
			var gotType, nullable, defaultValue string
			err := database.QueryRowContext(ctx, `
				SELECT data_type, is_nullable, COALESCE(column_default, '')
				FROM information_schema.columns
				WHERE table_schema='public' AND table_name=$1 AND column_name=$2`,
				table, column).Scan(&gotType, &nullable, &defaultValue)
			if err != nil {
				t.Fatalf("column %s.%s missing: %v", table, column, err)
			}
			if gotType != dataType {
				t.Fatalf("column %s.%s type = %s, want %s", table, column, gotType, dataType)
			}
			if column == "updated_at" {
				if nullable != "NO" || !strings.Contains(defaultValue, "now()") {
					t.Fatalf("agent_window.updated_at must be NOT NULL DEFAULT now(), got nullable=%s default=%q", nullable, defaultValue)
				}
			}
		}
	}

	// 3. CHECK 约束枚举/长度/基数齐全。
	checkTokens := map[string][]string{
		"agent_window": {
			"worker_chromium", "electron_view",
			"stopped", "starting", "running", "hibernated", "error",
			"idle", "agent_controlled", "awaiting_takeover", "user_controlled",
			"char_length(name) >= 1", "char_length(name) <= 48",
			"char_length(group_name) <= 32",
			"ordinal >= 0", "ordinal <= 999",
			"cardinality(startup_urls) <= 8",
			"char_length(last_url) <= 2048",
			"char_length(last_title) <= 256",
		},
		"agent_window_window_event": {
			"'created'", "'updated'", "'launch'", "'stop'", "'crash'", "'hibernate'",
			"'takeover'", "'handback'", "'clear_data'", "'proxy_assigned'",
			"'fingerprint_reset'", "'deleted'", "'engine_fallback'",
			"'user'", "'agent'", "'system'",
		},
		"agent_window_run_ref": {"'pinned'", "'touched'"},
	}
	for table, tokens := range checkTokens {
		var defs strings.Builder
		rows, err := database.QueryContext(ctx, `
			SELECT pg_get_constraintdef(c.oid)
			FROM pg_constraint c
			JOIN pg_class t ON t.oid = c.conrelid
			WHERE t.relname = $1 AND c.contype = 'c'`, table)
		if err != nil {
			t.Fatalf("query check constraints for %s: %v", table, err)
		}
		for rows.Next() {
			var def string
			if err := rows.Scan(&def); err != nil {
				rows.Close()
				t.Fatal(err)
			}
			defs.WriteString(strings.Join(strings.Fields(def), " ") + "\n")
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		normalized := strings.Join(strings.Fields(defs.String()), " ")
		for _, token := range tokens {
			if !strings.Contains(normalized, token) {
				t.Fatalf("table %s CHECK definition missing %q; defs=%s", table, token, normalized)
			}
		}
	}

	// 4. 索引存在；部分唯一索引带软删谓词。
	wantIndexes := map[string]bool{
		"agent_window_owner":                 false,
		"agent_window_owner_ordinal":         true,
		"agent_window_event_window":          false,
		"agent_window_event_workspace_idx":   false,
		"agent_window_run_ref_run":           false,
		"agent_window_run_ref_workspace_idx": false,
	}
	for indexName, uniquePartial := range wantIndexes {
		var indexDef string
		err := database.QueryRowContext(ctx,
			`SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname=$1`,
			indexName).Scan(&indexDef)
		if err != nil {
			t.Fatalf("index %s missing: %v", indexName, err)
		}
		if uniquePartial {
			if !strings.Contains(indexDef, "CREATE UNIQUE INDEX") {
				t.Fatalf("index %s must be unique: %s", indexName, indexDef)
			}
			if !strings.Contains(indexDef, "deleted_at IS NULL") {
				t.Fatalf("index %s must be partial on deleted_at IS NULL: %s", indexName, indexDef)
			}
		}
	}

	// 5. 外键：归属/父子 FK 存在；proxy_id/fingerprint_id 为逻辑引用，不得有 FK。
	fkColumns := func(table string) map[string]bool {
		rows, err := database.QueryContext(ctx, `
			SELECT a.attname
			FROM pg_constraint c
			JOIN pg_class t ON t.oid = c.conrelid
			JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
			JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
			WHERE t.relname = $1 AND c.contype = 'f'`, table)
		if err != nil {
			t.Fatalf("query fk columns for %s: %v", table, err)
		}
		defer rows.Close()
		out := map[string]bool{}
		for rows.Next() {
			var col string
			if err := rows.Scan(&col); err != nil {
				t.Fatal(err)
			}
			out[col] = true
		}
		return out
	}
	windowFKs := fkColumns("agent_window")
	for _, col := range []string{"workspace_id", "user_id"} {
		if !windowFKs[col] {
			t.Fatalf("agent_window.%s must have FK", col)
		}
	}
	for _, col := range []string{"proxy_id", "fingerprint_id"} {
		if windowFKs[col] {
			t.Fatalf("agent_window.%s must be a logical reference without FK", col)
		}
	}
	for _, table := range []string{"agent_window_window_event", "agent_window_run_ref"} {
		fks := fkColumns(table)
		for _, col := range []string{"workspace_id", "user_id", "window_id"} {
			if !fks[col] {
				t.Fatalf("%s.%s must have FK", table, col)
			}
		}
	}

	// 6. 最小合法父行 + 三表写入与 CHECK 拒绝探针。
	var workspaceID, userID string
	if err := database.QueryRowContext(ctx, `INSERT INTO workspace (name) VALUES ('BW-04 迁移验收') RETURNING id`).Scan(&workspaceID); err != nil {
		t.Fatal(err)
	}
	if err := database.QueryRowContext(ctx, `INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"bw04-"+uuid.NewString()[:8]).Scan(&userID); err != nil {
		t.Fatal(err)
	}

	insertWindow := func(name, ordinal string) string {
		t.Helper()
		var id string
		if err := database.QueryRowContext(ctx,
			`INSERT INTO agent_window (workspace_id, user_id, name, ordinal)
			 VALUES ($1, $2, $3, $4) RETURNING id`,
			workspaceID, userID, name, ordinal).Scan(&id); err != nil {
			t.Fatalf("insert agent_window %s: %v", name, err)
		}
		return id
	}
	windowID := insertWindow("测试窗口", "7")

	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_window_event (window_id, workspace_id, user_id, kind, detail, actor)
		VALUES ($1, $2, $3, 'created', '{}'::jsonb, 'user')`,
		windowID, workspaceID, userID); err != nil {
		t.Fatalf("insert window event: %v", err)
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_run_ref (workspace_id, user_id, conversation_id, run_id, window_id, ref_kind)
		VALUES ($1, $2, $3, $4, $5, 'pinned')`,
		workspaceID, userID, uuid.NewString(), uuid.NewString(), windowID); err != nil {
		t.Fatalf("insert run_ref: %v", err)
	}

	// 非法枚举 / 越界值必须被 CHECK 拒绝。
	badWindowInserts := []struct {
		label string
		sql   string
		args  []any
	}{
		{"bad engine", `INSERT INTO agent_window (workspace_id,user_id,name,engine) VALUES ($1,$2,'探针','bogus')`, []any{workspaceID, userID}},
		{"bad sandbox_status", `INSERT INTO agent_window (workspace_id,user_id,name,sandbox_status) VALUES ($1,$2,'探针','bogus')`, []any{workspaceID, userID}},
		{"bad control_state", `INSERT INTO agent_window (workspace_id,user_id,name,control_state) VALUES ($1,$2,'探针','bogus')`, []any{workspaceID, userID}},
		{"ordinal out of range", `INSERT INTO agent_window (workspace_id,user_id,name,ordinal) VALUES ($1,$2,'探针',1000)`, []any{workspaceID, userID}},
		{"name too long", `INSERT INTO agent_window (workspace_id,user_id,name) VALUES ($1,$2,$3)`, []any{workspaceID, userID, strings.Repeat("x", 49)}},
		{"too many startup_urls", `INSERT INTO agent_window (workspace_id,user_id,name,startup_urls) VALUES ($1,$2,'探针',ARRAY['u1','u2','u3','u4','u5','u6','u7','u8','u9']::text[])`, []any{workspaceID, userID}},
	}
	for _, tc := range badWindowInserts {
		if _, err := database.ExecContext(ctx, tc.sql, tc.args...); err == nil {
			t.Fatalf("agent_window accepted invalid row: %s", tc.label)
		}
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_window_event (window_id, workspace_id, user_id, kind)
		VALUES ($1,$2,$3,'not_a_kind')`, windowID, workspaceID, userID); err == nil {
		t.Fatal("event accepted unknown kind")
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_run_ref (workspace_id,user_id,conversation_id,run_id,window_id,ref_kind)
		VALUES ($1,$2,$3,$4,$5,'weird')`,
		workspaceID, userID, uuid.NewString(), uuid.NewString(), windowID); err == nil {
		t.Fatal("run_ref accepted unknown ref_kind")
	}

	// 部分唯一索引：同用户同序号活跃窗口冲突；软删后序号可复用。
	if _, err := database.ExecContext(ctx,
		`INSERT INTO agent_window (workspace_id,user_id,name,ordinal) VALUES ($1,$2,'重复序号',7)`,
		workspaceID, userID); err == nil {
		t.Fatal("duplicate active ordinal must be rejected by partial unique index")
	}
	if _, err := database.ExecContext(ctx,
		`UPDATE agent_window SET deleted_at=now() WHERE id=$1`, windowID); err != nil {
		t.Fatal(err)
	}
	insertWindow("软删后复用序号", "7")

	// 7. Down 保护：三表含数据时回滚到 161 必须被拒绝，版本与数据不变。
	err := goose.DownTo(database, "migrations", 161)
	if err == nil {
		t.Fatal("down to 161 with rows must be rejected by guard")
	}
	// 不同 goose 版本包装文案不同：稳定断言迁移文件定位、PG 守卫消息与 SQLSTATE。
	downErrMsg := err.Error()
	if !strings.Contains(downErrMsg, "00162_agent_window.sql") {
		t.Fatalf("down error must identify migration 00162 file, got: %v", err)
	}
	if !strings.Contains(downErrMsg, "拒绝破坏性回滚") || !strings.Contains(downErrMsg, "P0001") {
		t.Fatalf("down error must carry guard RAISE message (P0001), got: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 162 {
		t.Fatalf("version changed after refused down: got %d err=%v want 162", version, err)
	}
	countRows := func(table string) int {
		t.Helper()
		var n int
		if err := database.QueryRowContext(ctx, "SELECT count(*) FROM "+table).Scan(&n); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		return n
	}
	if got := countRows("agent_window"); got != 2 {
		t.Fatalf("agent_window rows after refused down = %d, want 2", got)
	}
	if got := countRows("agent_window_window_event"); got != 1 {
		t.Fatalf("event rows after refused down = %d, want 1", got)
	}
	if got := countRows("agent_window_run_ref"); got != 1 {
		t.Fatalf("run_ref rows after refused down = %d, want 1", got)
	}

	// 8. 清空三表（按 FK 逆序）后 Down 成功，表被删除；再前滚可重放。
	if _, err := database.ExecContext(ctx, `DELETE FROM agent_window_run_ref`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(ctx, `DELETE FROM agent_window_window_event`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(ctx, `DELETE FROM agent_window`); err != nil {
		t.Fatal(err)
	}
	if err := goose.DownTo(database, "migrations", 161); err != nil {
		t.Fatalf("clean down to 161 failed: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 161 {
		t.Fatalf("version after clean down: got %d err=%v want 161", version, err)
	}
	for _, table := range []string{"agent_window", "agent_window_window_event", "agent_window_run_ref"} {
		var n int
		if err := database.QueryRowContext(ctx,
			`SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`,
			table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Fatalf("table %s must be dropped after clean down", table)
		}
	}
	if err := goose.UpTo(database, "migrations", 162); err != nil {
		t.Fatalf("re-up to 162 failed: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 162 {
		t.Fatalf("version after re-up: got %d err=%v want 162", version, err)
	}
	if _, err := database.ExecContext(ctx,
		`INSERT INTO agent_window (workspace_id,user_id,name) VALUES ($1,$2,'回滚后重建')`,
		workspaceID, userID); err != nil {
		t.Fatalf("table must be usable after re-up: %v", err)
	}
}
