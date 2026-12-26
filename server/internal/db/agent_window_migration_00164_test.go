package db

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// BW-05（docs/51 §4.5；规格 docs/50 §5.2/§5.4）：00164 agent_window_proxy /
// agent_window_fingerprint 迁移演练。
//
// 覆盖：
//   - goose.UpTo(..., 164) 后两表、check_requested_at 等关键列、CHECK 约束与索引存在；
//   - 代理表严禁明文密码/令牌列（仅允许 has_credentials 布尔与 username_hint 脱敏提示）；
//   - agent_window（00162）对 proxy/fingerprint 仍无外键耦合（逻辑引用），
//     反向 fingerprint.window_id -> agent_window 为单向 FK；
//   - Down 保护：两表任一有数据即 RAISE EXCEPTION 且版本不回退；空表逆序 Down 成功，再 Up 恢复。

const agentWindowMigration00164Version = 164

func TestAgentWindowMigration00164(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}

	db, _ := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(db, "migrations", agentWindowMigration00164Version); err != nil {
		t.Fatalf("goose.UpTo(164): %v", err)
	}
	if version, err := goose.GetDBVersion(db); err != nil || version != agentWindowMigration00164Version {
		t.Fatalf("version after UpTo(164): got %d, err=%v", version, err)
	}

	// 1) 两表存在。
	for _, table := range []string{"agent_window_proxy", "agent_window_fingerprint"} {
		if !tableExists00164(t, db, table) {
			t.Fatalf("表 %s 应当在 00164 后存在", table)
		}
	}

	// 2) 关键列存在（含 check_requested_at 与覆盖项/版本列）。
	proxyColumns := []string{
		"id", "workspace_id", "user_id", "label", "protocol", "host", "port",
		"username_hint", "has_credentials", "exit_ip", "exit_country", "exit_timezone",
		"exit_isp", "ip_type", "purity_score", "last_checked_at", "last_check_ok",
		"last_check_error", "check_requested_at", "created_at", "updated_at",
	}
	for _, col := range proxyColumns {
		if !columnExists00164(t, db, "agent_window_proxy", col) {
			t.Fatalf("agent_window_proxy 缺少列 %s", col)
		}
	}
	fpColumns := []string{
		"id", "workspace_id", "user_id", "window_id", "fp_mode", "os_family", "os_version",
		"arch", "ua", "brand", "brand_version", "locale", "accept_lang", "timezone",
		"screen_w", "screen_h", "screen_avail_w", "screen_avail_h", "dpr",
		"window_w", "window_h", "hardware_concurrency", "device_memory",
		"webgl_profile", "webgl_vendor", "webgl_renderer", "font_filter",
		"canvas_seed", "clientrects_seed", "audio_seed", "hardware_seed",
		"webrtc_policy", "canvas_readback", "webgl_debug_info",
		"geolocation_policy", "geolocation_lat", "geolocation_lon", "geolocation_acc_m",
		"media_capture", "hardware_reporting", "font_pack", "speech_voices",
		"overrides", "schema_version", "generated_by", "created_at", "updated_at",
	}
	for _, col := range fpColumns {
		if !columnExists00164(t, db, "agent_window_fingerprint", col) {
			t.Fatalf("agent_window_fingerprint 缺少列 %s", col)
		}
	}

	// 3) 严禁明文密码/令牌列：除 has_credentials 布尔外，不得出现 password/secret/token 类列。
	for _, col := range forbiddenCredentialColumns00164(t, db, "agent_window_proxy") {
		t.Fatalf("agent_window_proxy 不得包含明文凭据列 %s（账密只允许在桌面保险箱）", col)
	}
	if !columnExists00164(t, db, "agent_window_proxy", "has_credentials") {
		t.Fatal("agent_window_proxy 必须保留 has_credentials 布尔标记")
	}

	// 4) CHECK 约束定义包含关键枚举/范围/JSON 类型/seed 长度。
	proxyDefs := constraintDefs00164(t, db, "agent_window_proxy")
	for _, want := range []string{
		"'http'", "'https'", "'socks5'",
		"port", "purity_score",
		"'residential'", "'residential_isp'", "'mobile'", "'datacenter'",
	} {
		if !strings.Contains(proxyDefs, want) {
			t.Fatalf("agent_window_proxy CHECK 定义缺少 %q；实际：%s", want, proxyDefs)
		}
	}
	fpDefs := constraintDefs00164(t, db, "agent_window_fingerprint")
	for _, want := range []string{
		"'windows'", "'macos'", "'linux'",
		"'x86_64'", "'arm64'",
		"char_length(canvas_seed) = 64",
		"char_length(clientrects_seed) = 64",
		"char_length(audio_seed) = 64",
		"char_length(hardware_seed) = 64",
		"jsonb_typeof(overrides) = 'object'",
		"'windows-intel'", "'windows-nvidia'", "'windows-amd'", "'macos-apple'", "'linux-mesa'",
		"'target_family'", "'proxy'", "'block'",
	} {
		if !strings.Contains(fpDefs, want) {
			t.Fatalf("agent_window_fingerprint CHECK 定义缺少 %q；实际：%s", want, fpDefs)
		}
	}

	// 5) 索引存在（含 workspace 维度与 window_id 唯一索引）。
	for _, index := range []string{
		"agent_window_proxy_user",
		"agent_window_proxy_workspace_idx",
		"agent_window_fingerprint_ws",
		"agent_window_fingerprint_window_id_key",
	} {
		if !indexExists00164(t, db, index) {
			t.Fatalf("缺少索引 %s", index)
		}
	}

	// 6) 外键方向：agent_window 对 proxy/fingerprint 无 FK 耦合（逻辑引用）；
	//    fingerprint.window_id -> agent_window 为单向 FK。
	if n := countFK00164(t, db, "agent_window", "agent_window_proxy", "agent_window_fingerprint"); n != 0 {
		t.Fatalf("agent_window 不应有指向 proxy/fingerprint 的外键，实际 %d 条", n)
	}
	if n := countFK00164(t, db, "agent_window_fingerprint", "agent_window"); n != 1 {
		t.Fatalf("agent_window_fingerprint.window_id 应单向引用 agent_window，实际 %d 条 FK", n)
	}

	// 7) 非法协议 / 非法覆盖项被 CHECK 拒绝（失败语句不影响后续种子写入）。
	wsID := f04Workspace(t, db)
	userID := f04User(t, db, "bw05")
	windowID := uuid.NewString()
	if _, err := db.Exec(`INSERT INTO agent_window (id, workspace_id, user_id, name)
		VALUES ($1,$2,$3,'BW05 窗口')`, windowID, wsID, userID); err != nil {
		t.Fatalf("seed agent_window: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO agent_window_proxy
		(workspace_id, user_id, protocol, host, port)
		VALUES ($1,$2,'ftp','proxy.example',1080)`, wsID, userID); err == nil {
		t.Fatal("非法代理协议 ftp 必须被 CHECK 拒绝")
	}
	if _, err := db.Exec(`INSERT INTO agent_window_fingerprint
		(workspace_id, user_id, window_id, canvas_seed, clientrects_seed, audio_seed, hardware_seed, overrides)
		VALUES ($1,$2,$3,$4,$5,$6,$7,'[]'::jsonb)`,
		wsID, userID, windowID,
		strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64), strings.Repeat("d", 64)); err == nil {
		t.Fatal("overrides 为 JSON 数组时必须被 object CHECK 拒绝")
	}

	// 8) 播种合法数据（含 check_requested_at 标记），验证可写可读。
	var proxyID string
	if err := db.QueryRow(`INSERT INTO agent_window_proxy
		(workspace_id, user_id, label, protocol, host, port, username_hint, has_credentials,
		 exit_country, purity_score, last_check_ok, check_requested_at)
		VALUES ($1,$2,'BW05 代理','socks5','proxy.example',1080,'us***01',true,
		        'US',96,true,now())
		RETURNING id`, wsID, userID).Scan(&proxyID); err != nil {
		t.Fatalf("seed agent_window_proxy: %v", err)
	}
	var requestedAt sql.NullTime
	if err := db.QueryRow(`SELECT check_requested_at FROM agent_window_proxy WHERE id=$1`, proxyID).Scan(&requestedAt); err != nil {
		t.Fatal(err)
	}
	if !requestedAt.Valid {
		t.Fatal("check_requested_at 写入后应非空（桌面待领取检测标记）")
	}
	if _, err := db.Exec(`UPDATE agent_window_proxy SET check_requested_at=NULL WHERE id=$1`, proxyID); err != nil {
		t.Fatalf("清空 check_requested_at: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO agent_window_fingerprint
		(workspace_id, user_id, window_id, canvas_seed, clientrects_seed, audio_seed, hardware_seed,
		 overrides, schema_version, os_family, locale, timezone)
		VALUES ($1,$2,$3,$4,$5,$6,$7,'{"timezone":"America/Los_Angeles"}'::jsonb,1,'windows','en-US','America/Los_Angeles')`,
		wsID, userID, windowID,
		strings.Repeat("1", 64), strings.Repeat("2", 64), strings.Repeat("3", 64), strings.Repeat("4", 64)); err != nil {
		t.Fatalf("seed agent_window_fingerprint: %v", err)
	}

	// 9) 带数据 Down 必须被拒绝，版本停在 164，数据保留。
	err := goose.DownTo(db, "migrations", agentWindowMigration00164Version-1)
	if err == nil || !strings.Contains(err.Error(), "refusing destructive downgrade") {
		t.Fatalf("带数据 Down 应被拒绝（refusing destructive downgrade），got %v", err)
	}
	if version, verr := goose.GetDBVersion(db); verr != nil || version != agentWindowMigration00164Version {
		t.Fatalf("拒绝回滚后版本必须保持 164，got %d err=%v", version, verr)
	}
	var proxyCount, fpCount int
	if err := db.QueryRow(`SELECT count(*) FROM agent_window_proxy`).Scan(&proxyCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM agent_window_fingerprint`).Scan(&fpCount); err != nil {
		t.Fatal(err)
	}
	if proxyCount != 1 || fpCount != 1 {
		t.Fatalf("拒绝回滚后数据必须保留：proxy=%d fp=%d", proxyCount, fpCount)
	}

	// 10) 清空两表后 Down 到 163 成功，表被删除；再 Up 恢复。
	if _, err := db.Exec(`DELETE FROM agent_window_fingerprint WHERE window_id=$1`, windowID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DELETE FROM agent_window_proxy WHERE id=$1`, proxyID); err != nil {
		t.Fatal(err)
	}
	if err := goose.DownTo(db, "migrations", agentWindowMigration00164Version-1); err != nil {
		t.Fatalf("空表 Down 应成功: %v", err)
	}
	// 00163（agent_window_memory，BW-40）尚未落盘时 goose 会停在实际存在的 162；
	// 因此只断言 164 已回滚（版本 < 164），不硬编码 163，避免与并行任务耦合。
	if version, err := goose.GetDBVersion(db); err != nil || version >= agentWindowMigration00164Version {
		t.Fatalf("空表 Down 后版本应低于 164，got %d err=%v", version, err)
	} else {
		t.Logf("[BW-05] 空表 Down 后实际版本=%d（00163 可能尚未落盘）", version)
	}
	if tableExists00164(t, db, "agent_window_proxy") || tableExists00164(t, db, "agent_window_fingerprint") {
		t.Fatal("Down 后两表应被删除")
	}
	if err := goose.UpTo(db, "migrations", agentWindowMigration00164Version); err != nil {
		t.Fatalf("ReUp 164: %v", err)
	}
	if !tableExists00164(t, db, "agent_window_proxy") || !tableExists00164(t, db, "agent_window_fingerprint") {
		t.Fatal("ReUp 后两表应恢复")
	}

	t.Logf("[BW-05] 00164 UP/CHECK/INDEX/FK-DIRECTION/DOWN-GUARD/REUP 全部通过")
}

func tableExists00164(t *testing.T, db *sql.DB, table string) bool {
	t.Helper()
	var exists bool
	if err := db.QueryRow(`SELECT to_regclass($1) IS NOT NULL`, "public."+table).Scan(&exists); err != nil {
		t.Fatalf("query table %s: %v", table, err)
	}
	return exists
}

func columnExists00164(t *testing.T, db *sql.DB, table, column string) bool {
	t.Helper()
	var exists bool
	if err := db.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema='public' AND table_name=$1 AND column_name=$2)`, table, column).Scan(&exists); err != nil {
		t.Fatalf("query column %s.%s: %v", table, column, err)
	}
	return exists
}

func forbiddenCredentialColumns00164(t *testing.T, db *sql.DB, table string) []string {
	t.Helper()
	rows, err := db.Query(`SELECT column_name FROM information_schema.columns
		WHERE table_schema='public' AND table_name=$1
		  AND column_name ~* '(password|passwd|secret|token)'
		  AND column_name <> 'has_credentials'`, table)
	if err != nil {
		t.Fatalf("query credential columns: %v", err)
	}
	defer rows.Close()
	var found []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		found = append(found, name)
	}
	return found
}

func constraintDefs00164(t *testing.T, db *sql.DB, table string) string {
	t.Helper()
	rows, err := db.Query(`SELECT pg_get_constraintdef(c.oid)
		FROM pg_constraint c
		JOIN pg_class tbl ON tbl.oid = c.conrelid
		WHERE tbl.relname=$1 ORDER BY c.conname`, table)
	if err != nil {
		t.Fatalf("query constraints for %s: %v", table, err)
	}
	defer rows.Close()
	var defs strings.Builder
	for rows.Next() {
		var def string
		if err := rows.Scan(&def); err != nil {
			t.Fatal(err)
		}
		defs.WriteString(def)
		defs.WriteString("\n")
	}
	return defs.String()
}

func indexExists00164(t *testing.T, db *sql.DB, index string) bool {
	t.Helper()
	var exists bool
	if err := db.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname=$1)`, index).Scan(&exists); err != nil {
		t.Fatalf("query index %s: %v", index, err)
	}
	return exists
}

func countFK00164(t *testing.T, db *sql.DB, fromTable string, toTables ...string) int {
	t.Helper()
	rows, err := db.Query(`SELECT count(*)
		FROM pg_constraint c
		JOIN pg_class ft ON ft.oid = c.conrelid
		JOIN pg_class tt ON tt.oid = c.confrelid
		WHERE c.contype='f' AND ft.relname=$1 AND tt.relname = ANY($2::text[])`,
		fromTable, pqUUIDArray(toTables))
	if err != nil {
		t.Fatalf("query FK %s -> %v: %v", fromTable, toTables, err)
	}
	defer rows.Close()
	var n int
	if rows.Next() {
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
	}
	return n
}
