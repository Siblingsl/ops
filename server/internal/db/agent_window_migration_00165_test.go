package db

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// TestAgentWindowMigration00165 覆盖 docs/50 §5.6/§17 与 docs/51 BW-41：
// 00165 四表（agent_window_feature / agent_window_approval_manifest /
// agent_window_trust / agent_window_audit）的列、CHECK、索引、外键、
// MCP event_id 幂等唯一索引，以及 Down 段“有数据拒绝破坏性回滚、空表可回滚”。
func TestAgentWindowMigration00165(t *testing.T) {
	ctx := context.Background()
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}

	database, _ := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(database, "migrations", 165); err != nil {
		t.Fatalf("goose up to 165: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 165 {
		t.Fatalf("version after up: got %d, err=%v, want 165", version, err)
	}

	tables := []string{
		"agent_window_feature",
		"agent_window_approval_manifest",
		"agent_window_trust",
		"agent_window_audit",
	}
	for _, table := range tables {
		var n int
		if err := database.QueryRowContext(ctx,
			`SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`,
			table).Scan(&n); err != nil {
			t.Fatalf("check table %s: %v", table, err)
		}
		if n != 1 {
			t.Fatalf("table %s must exist after migration 00165", table)
		}
	}

	// 1. 关键列与类型（与 docs/50 §5.6 DDL 一致）。
	wantColumns := map[string]map[string]string{
		"agent_window_feature": {
			"workspace_id": "uuid", "feature": "text", "enabled": "boolean",
			"updated_by": "uuid", "updated_at": "timestamp with time zone",
		},
		"agent_window_approval_manifest": {
			"id": "uuid", "workspace_id": "uuid", "user_id": "uuid",
			"conversation_id": "uuid", "run_id": "uuid", "kind": "text",
			"action_ids": "ARRAY", "window_ids": "ARRAY", "item_hashes": "ARRAY",
			"manifest_hash": "text", "ttl_minutes": "integer", "expires_at": "timestamp with time zone",
			"consumed_at": "timestamp with time zone", "revoked_at": "timestamp with time zone",
			"created_at": "timestamp with time zone",
		},
		"agent_window_trust": {
			"id": "uuid", "workspace_id": "uuid", "user_id": "uuid",
			"conversation_id": "uuid", "window_id": "uuid", "action_scope": "text",
			"granted_at": "timestamp with time zone", "expires_at": "timestamp with time zone",
			"revoked_at": "timestamp with time zone",
		},
		"agent_window_audit": {
			"id": "bigint", "workspace_id": "uuid", "user_id": "uuid", "window_id": "uuid",
			"action_id": "uuid", "manifest_id": "uuid", "kind": "text",
			"detail": "jsonb", "created_at": "timestamp with time zone",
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
			if column == "created_at" && table == "agent_window_audit" {
				if nullable != "NO" || !strings.Contains(defaultValue, "now()") {
					t.Fatalf("agent_window_audit.created_at must be NOT NULL DEFAULT now(), got nullable=%s default=%q", nullable, defaultValue)
				}
			}
			if table == "agent_window_feature" && column == "enabled" {
				if nullable != "NO" || !strings.Contains(defaultValue, "false") {
					t.Fatalf("agent_window_feature.enabled must be NOT NULL DEFAULT false, got nullable=%s default=%q", nullable, defaultValue)
				}
			}
			if table == "agent_window_audit" && column == "detail" {
				if nullable != "NO" || !strings.Contains(defaultValue, "'{}'") {
					t.Fatalf("agent_window_audit.detail must be NOT NULL DEFAULT '{}', got nullable=%s default=%q", nullable, defaultValue)
				}
			}
		}
	}

	// 2. CHECK 约束枚举/范围齐全。
	allKinds := []string{
		"'feature_toggle'", "'manifest_create'", "'manifest_consume'", "'manifest_revoke'", "'manifest_reject'",
		"'trust_grant'", "'trust_revoke'", "'batch_approve'", "'publish_execute'", "'publish_unknown'",
		"'credential_autofill'", "'totp_fill'", "'takeover'", "'handback'", "'clear_data'",
		"'mcp_session_open'", "'mcp_tool_call'", "'mcp_session_close'", "'cdp_expose_on'", "'cdp_expose_off'",
	}
	checkTokens := map[string][]string{
		"agent_window_feature": {
			"'agent_window_batch_approve'", "'agent_window_external_publish'",
			"'agent_window_browser_enabled'", "'agent_browser_mcp_gateway'", "'agent_window_cdp_expose'",
		},
		"agent_window_approval_manifest": {
			"'batch_approve'", "ttl_minutes >= 1", "ttl_minutes <= 15",
			"array_length(action_ids, 1) >= 1", "array_length(action_ids, 1) <= 20",
			"array_length(action_ids, 1) = array_length(item_hashes, 1)",
			"array_length(action_ids, 1) = array_length(window_ids, 1)",
			"cardinality(action_ids) = array_length(action_ids, 1)",
		},
		"agent_window_trust": {
			"'same_class_window_actions'", "expires_at <= (granted_at + '00:15:00'::interval)",
		},
		"agent_window_audit": allKinds,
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

	// 3. 索引存在。
	wantIndexes := []string{
		"agent_window_manifest_ws",
		"agent_window_trust_lookup",
		"agent_window_audit_ws",
		"agent_window_audit_window",
		"agent_window_audit_retention_idx",
		"agent_window_audit_mcp_event_uid",
	}
	for _, indexName := range wantIndexes {
		var indexDef string
		err := database.QueryRowContext(ctx,
			`SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname=$1`,
			indexName).Scan(&indexDef)
		if err != nil {
			t.Fatalf("index %s missing: %v", indexName, err)
		}
		if indexName == "agent_window_audit_mcp_event_uid" {
			if !strings.Contains(indexDef, "CREATE UNIQUE INDEX") || !strings.Contains(indexDef, "event_id") {
				t.Fatalf("index %s must be UNIQUE on detail->>'event_id': %s", indexName, indexDef)
			}
		}
		if indexName == "agent_window_trust_lookup" && !strings.Contains(indexDef, "revoked_at IS NULL") {
			t.Fatalf("index %s must be partial on revoked_at IS NULL: %s", indexName, indexDef)
		}
	}
	var pkDef string
	if err := database.QueryRowContext(ctx, `
		SELECT pg_get_constraintdef(c.oid)
		FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
		WHERE t.relname='agent_window_feature' AND c.contype='p'`).Scan(&pkDef); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(pkDef, "workspace_id") || !strings.Contains(pkDef, "feature") {
		t.Fatalf("agent_window_feature PK must be (workspace_id, feature), got %s", pkDef)
	}

	// 4. 父行。
	var workspaceID, userID string
	if err := database.QueryRowContext(ctx, `INSERT INTO workspace (name) VALUES ('BW-41 迁移验收') RETURNING id`).Scan(&workspaceID); err != nil {
		t.Fatal(err)
	}
	if err := database.QueryRowContext(ctx, `INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"bw41-"+uuid.NewString()[:8]).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	var windowID string
	if err := database.QueryRowContext(ctx,
		`INSERT INTO agent_window (workspace_id, user_id, name) VALUES ($1,$2,'治理测试窗口') RETURNING id`,
		workspaceID, userID).Scan(&windowID); err != nil {
		t.Fatal(err)
	}

	// 5. 合法写入 + 非法探针。
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_feature (workspace_id, feature, updated_by)
		VALUES ($1, 'agent_window_browser_enabled', $2)`, workspaceID, userID); err != nil {
		t.Fatalf("insert feature: %v", err)
	}
	var enabled bool
	if err := database.QueryRowContext(ctx, `
		SELECT enabled FROM agent_window_feature WHERE workspace_id=$1 AND feature='agent_window_browser_enabled'`,
		workspaceID).Scan(&enabled); err != nil {
		t.Fatal(err)
	}
	if enabled {
		t.Fatal("agent_window_feature default enabled must be false")
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_feature (workspace_id, feature) VALUES ($1, 'bogus_feature')`,
		workspaceID); err == nil {
		t.Fatal("agent_window_feature accepted unknown feature")
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_feature (workspace_id, feature) VALUES ($1, 'agent_window_browser_enabled')`,
		workspaceID); err == nil {
		t.Fatal("agent_window_feature PK must reject duplicate workspace+feature")
	}

	convID, runID := uuid.NewString(), uuid.NewString()
	validManifest := `INSERT INTO agent_window_approval_manifest
		(workspace_id, user_id, conversation_id, run_id, kind, action_ids, window_ids, item_hashes,
		 manifest_hash, ttl_minutes, expires_at)
		VALUES ($1,$2,$3,$4,'batch_approve', ARRAY[$5::uuid], ARRAY[$6::uuid], ARRAY['h1'], 'mh', 15, now() + interval '15 minutes')`
	if _, err := database.ExecContext(ctx, validManifest, workspaceID, userID, convID, runID, uuid.NewString(), windowID); err != nil {
		t.Fatalf("insert manifest: %v", err)
	}
	badManifests := []struct {
		label string
		sql   string
	}{
		{"bad kind", `INSERT INTO agent_window_approval_manifest (workspace_id,user_id,conversation_id,run_id,kind,action_ids,window_ids,item_hashes,manifest_hash,ttl_minutes,expires_at) VALUES ($1,$2,$3,$4,'other',ARRAY[$5::uuid],ARRAY[$6::uuid],ARRAY['h'],'mh',15,now()+interval '15 minutes')`},
		{"ttl 0", `INSERT INTO agent_window_approval_manifest (workspace_id,user_id,conversation_id,run_id,kind,action_ids,window_ids,item_hashes,manifest_hash,ttl_minutes,expires_at) VALUES ($1,$2,$3,$4,'batch_approve',ARRAY[$5::uuid],ARRAY[$6::uuid],ARRAY['h'],'mh',0,now()+interval '15 minutes')`},
		{"ttl 16", `INSERT INTO agent_window_approval_manifest (workspace_id,user_id,conversation_id,run_id,kind,action_ids,window_ids,item_hashes,manifest_hash,ttl_minutes,expires_at) VALUES ($1,$2,$3,$4,'batch_approve',ARRAY[$5::uuid],ARRAY[$6::uuid],ARRAY['h'],'mh',16,now()+interval '15 minutes')`},
		{"hashes length mismatch", `INSERT INTO agent_window_approval_manifest (workspace_id,user_id,conversation_id,run_id,kind,action_ids,window_ids,item_hashes,manifest_hash,ttl_minutes,expires_at) VALUES ($1,$2,$3,$4,'batch_approve',ARRAY[$5::uuid],ARRAY[$6::uuid],ARRAY['h1','h2'],'mh',15,now()+interval '15 minutes')`},
		{"empty actions", `INSERT INTO agent_window_approval_manifest (workspace_id,user_id,conversation_id,run_id,kind,action_ids,window_ids,item_hashes,manifest_hash,ttl_minutes,expires_at) VALUES ($1,$2,$3,$4,'batch_approve','{}'::uuid[],'{}'::uuid[],'{}'::text[],'mh',15,now()+interval '15 minutes')`},
		{"21 actions", `INSERT INTO agent_window_approval_manifest (workspace_id,user_id,conversation_id,run_id,kind,action_ids,window_ids,item_hashes,manifest_hash,ttl_minutes,expires_at) SELECT $1,$2,$3,$4,'batch_approve', ARRAY(SELECT gen_random_uuid() FROM generate_series(1,21)), ARRAY(SELECT gen_random_uuid() FROM generate_series(1,21)), ARRAY(SELECT 'h'::text FROM generate_series(1,21)),'mh',15,now()+interval '15 minutes'`},
	}
	for _, tc := range badManifests {
		if _, err := database.ExecContext(ctx, tc.sql, workspaceID, userID, convID, runID, uuid.NewString(), windowID); err == nil {
			t.Fatalf("agent_window_approval_manifest accepted invalid row: %s", tc.label)
		}
	}

	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_trust
			(workspace_id, user_id, conversation_id, window_id, action_scope, expires_at)
		VALUES ($1,$2,$3,$4,'same_class_window_actions', now() + interval '15 minutes')`,
		workspaceID, userID, convID, windowID); err != nil {
		t.Fatalf("insert trust: %v", err)
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_trust
			(workspace_id, user_id, conversation_id, window_id, action_scope, granted_at, expires_at)
		VALUES ($1,$2,$3,$4,'same_class_window_actions','2026-01-01T00:00:00Z','2026-01-01T00:16:00Z')`,
		workspaceID, userID, convID, windowID); err == nil {
		t.Fatal("agent_window_trust accepted expires_at > granted_at + 15 minutes")
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_trust
			(workspace_id, user_id, conversation_id, window_id, action_scope)
		VALUES ($1,$2,$3,$4,'all_actions')`,
		workspaceID, userID, convID, windowID); err == nil {
		t.Fatal("agent_window_trust accepted unknown action_scope")
	}

	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_audit (workspace_id, user_id, kind, detail)
		VALUES ($1,$2,'feature_toggle','{"feature":"agent_window_browser_enabled","enabled":false,"prev":false}'::jsonb)`,
		workspaceID, userID); err != nil {
		t.Fatalf("insert audit: %v", err)
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_audit (workspace_id, kind) VALUES ($1,'not_a_kind')`, workspaceID); err == nil {
		t.Fatal("agent_window_audit accepted unknown kind")
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_audit (workspace_id, kind, detail)
		VALUES ($1,'mcp_tool_call','{"event_id":"evt-1","tool":"snapshot_page"}'::jsonb)`, workspaceID); err != nil {
		t.Fatalf("insert mcp audit: %v", err)
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_audit (workspace_id, kind, detail)
		VALUES ($1,'mcp_tool_call','{"event_id":"evt-1","tool":"snapshot_page"}'::jsonb)`, workspaceID); err == nil {
		t.Fatal("duplicate mcp event_id must be rejected by unique index")
	}
	// 非 mcp_* 事件不受 MCP event_id 唯一索引限制。
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_audit (workspace_id, kind, detail)
		VALUES ($1,'feature_toggle','{"event_id":"evt-1"}'::jsonb)`, workspaceID); err != nil {
		t.Fatalf("non-mcp audit with same event_id must be allowed: %v", err)
	}
	// 空 event_id 不进入唯一约束（多个 null/空值允许多条）。
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_audit (workspace_id, kind, detail)
		VALUES ($1,'mcp_session_open','{"session_id":"s1"}'::jsonb), ($1,'mcp_session_close','{"session_id":"s1"}'::jsonb)`,
		workspaceID); err != nil {
		t.Fatalf("mcp audit without event_id must be allowed: %v", err)
	}

	// 6. 外键：workspace/user/agent_window 归属；audit 的 window_id/user_id 按规格不建 FK。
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
	for _, table := range []string{"agent_window_feature", "agent_window_approval_manifest", "agent_window_trust"} {
		fks := fkColumns(table)
		for _, col := range []string{"workspace_id", "user_id"} {
			if col == "user_id" && table == "agent_window_feature" {
				continue // updated_by 才是用户引用
			}
			if !fks[col] {
				t.Fatalf("%s.%s must have FK", table, col)
			}
		}
	}
	if !fkColumns("agent_window_trust")["window_id"] {
		t.Fatal("agent_window_trust.window_id must have FK to agent_window")
	}
	auditFKs := fkColumns("agent_window_audit")
	if !auditFKs["workspace_id"] {
		t.Fatal("agent_window_audit.workspace_id must have FK")
	}
	for _, col := range []string{"user_id", "window_id", "action_id", "manifest_id"} {
		if auditFKs[col] {
			t.Fatalf("agent_window_audit.%s must not have FK per docs/50 §5.6 DDL", col)
		}
	}

	// 7. Down 保护：四表含数据时回滚到 164 必须被拒绝，版本与数据不变。
	err := goose.DownTo(database, "migrations", 164)
	if err == nil {
		t.Fatal("down to 164 with rows must be rejected by guard")
	}
	downErrMsg := err.Error()
	if !strings.Contains(downErrMsg, "00165_agent_window_governance.sql") {
		t.Fatalf("down error must identify migration 00165 file, got: %v", err)
	}
	if !strings.Contains(downErrMsg, "refusing destructive downgrade") || !strings.Contains(downErrMsg, "P0001") {
		t.Fatalf("down error must carry guard RAISE message (P0001), got: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 165 {
		t.Fatalf("version changed after refused down: got %d err=%v want 165", version, err)
	}

	// 8. 清空四表后 Down 成功；表被删除；再前滚可重放。
	for _, table := range []string{
		"agent_window_audit", "agent_window_trust", "agent_window_approval_manifest", "agent_window_feature",
	} {
		if _, err := database.ExecContext(ctx, "DELETE FROM "+table); err != nil {
			t.Fatalf("clear %s: %v", table, err)
		}
	}
	if err := goose.DownTo(database, "migrations", 164); err != nil {
		t.Fatalf("clean down to 164 failed: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 164 {
		t.Fatalf("version after clean down: got %d err=%v want 164", version, err)
	}
	for _, table := range tables {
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
	if err := goose.UpTo(database, "migrations", 165); err != nil {
		t.Fatalf("re-up to 165 failed: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 165 {
		t.Fatalf("version after re-up: got %d err=%v want 165", version, err)
	}
	if _, err := database.ExecContext(ctx, `
		INSERT INTO agent_window_feature (workspace_id, feature, enabled)
		VALUES ($1,'agent_window_browser_enabled',true)`, workspaceID); err != nil {
		t.Fatalf("table must be usable after re-up: %v", err)
	}
}