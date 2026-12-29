package db

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// docs/48 §4.4（TP-B01）：00161 三平台放开迁移的 Up/Down 与数据保护守卫。
func TestPlatformThreeOpenMigrationAndDownGuard(t *testing.T) {
	ctx := context.Background()
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}

	freshDB, freshURL := newToutiaoMigrationTestDB(t)
	if err := Migrate(freshURL); err != nil {
		t.Fatalf("migrate fresh database: %v", err)
	}
	targetVersion := latestMigrationVersion(t)
	if targetVersion < 161 {
		t.Fatalf("latest migration version %d, expect >=161", targetVersion)
	}
	// 回滚守卫验收必须真正回滚到 00161 之前（00161 是本次守卫所在迁移）；
	// 不能用 targetVersion-1，否则后续新增迁移（如 00162～00167）会先被回滚且不会触发 00161 Down 守卫。
	prevVersion := int64(160)
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != targetVersion {
		t.Fatalf("initial version: got %d, want %d, err=%v", version, targetVersion, err)
	}

	// 1. 核对本次放宽的全部 CHECK 约束已存在且定义符合预期。
	expectedDefs := map[string][]string{
		"platform_connection_platform_check":                     {"bilibili", "wechat_channels"},
		"platform_connection_external_account_key_check":         {"wechat_biz", "xhs_user_id", "toutiao_user_id", "toutiao_creator", "bilibili_mid", "wechat_channels_finder"},
		"platform_sync_operation_platform_check":                 {"bilibili", "wechat_channels"},
		"platform_account_snapshot_platform_check":               {"bilibili", "wechat_channels"},
		"platform_account_snapshot_external_account_key_check":   {"toutiao_user_id", "bilibili_mid", "wechat_channels_finder"},
		"platform_work_mirror_platform_check":                    {"bilibili", "wechat_channels"},
		"platform_work_mirror_external_account_key_check":        {"toutiao_user_id", "bilibili_mid", "wechat_channels_finder"},
		"platform_work_mirror_remote_content_type_check":         {"bilibili_video", "bilibili_column", "bilibili_dynamic", "wechat_channels_video", "wechat_channels_image"},
		"platform_metric_observation_external_account_key_check": {"toutiao_user_id", "bilibili_mid", "wechat_channels_finder"},
		"platform_metric_observation_source_check":               {"bilibili_browser", "wechat_channels_browser", "toutiao_browser"},
		"publish_manifest_platform_check":                        {"bilibili", "wechat_channels"},
		"publish_task_platform_check":                            {"bilibili", "wechat_channels"},
		"publish_channel_state_platform_check":                   {"bilibili", "wechat_channels"},
		"publish_health_check_platform_check":                    {"bilibili", "wechat_channels"},
		"platform_adapter_breaker_platform_check":                {"bilibili", "wechat_channels"},
		"benchmark_target_platform_check":                        {"bilibili"},
	}
	for name, wants := range expectedDefs {
		var def string
		if err := freshDB.QueryRowContext(ctx, `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname=$1 AND contype='c'`, name).Scan(&def); err != nil {
			t.Fatalf("constraint %s missing: %v", name, err)
		}
		for _, want := range wants {
			if !strings.Contains(def, want) {
				t.Fatalf("constraint %s def %q missing %q", name, def, want)
			}
		}
	}
	var benchmarkDef string
	if err := freshDB.QueryRowContext(ctx, `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='benchmark_target_platform_check'`).Scan(&benchmarkDef); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(benchmarkDef, "wechat_channels") {
		t.Fatalf("benchmark_target must not allow wechat_channels: %s", benchmarkDef)
	}

	// 2. 造最小合法父行：workspace / app_user / desktop_device / platform_account。
	var workspaceID, ownerID, deviceID string
	if err := freshDB.QueryRowContext(ctx, `INSERT INTO workspace (name) VALUES ('三平台放开迁移验收') RETURNING id`).Scan(&workspaceID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRowContext(ctx, `INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"tpb01-"+uuid.NewString()[:8]).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}
	deviceID = uuid.NewString()
	if _, err := freshDB.ExecContext(ctx, `INSERT INTO desktop_device (id, user_id, public_key, platform, name) VALUES ($1, $2, $3, 'windows-x64', '迁移测试设备')`,
		deviceID, ownerID, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	insertAccount := func(platform, name string) string {
		t.Helper()
		var id string
		if err := freshDB.QueryRowContext(ctx, `INSERT INTO platform_account (workspace_id, platform, name) VALUES ($1, $2, $3) RETURNING id`,
			workspaceID, platform, name).Scan(&id); err != nil {
			t.Fatalf("insert account %s: %v", platform, err)
		}
		return id
	}
	insertConnection := func(accountID, platform, key string) string {
		t.Helper()
		var id string
		if err := freshDB.QueryRowContext(ctx, `INSERT INTO platform_connection
			(workspace_id, account_id, platform, user_id, device_id, external_account_key)
			VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
			workspaceID, accountID, platform, ownerID, deviceID, key).Scan(&id); err != nil {
			t.Fatalf("insert connection %s %s: %v", platform, key, err)
		}
		return id
	}

	mpAccount := insertAccount("wechat_mp", "公众号")
	xhsAccount := insertAccount("xhs", "小红书")
	toutiaoAccount1 := insertAccount("toutiao", "头条新前缀")
	toutiaoAccount2 := insertAccount("toutiao", "头条历史前缀")
	bilibiliAccount := insertAccount("bilibili", "B站账号")
	channelsAccount := insertAccount("wechat_channels", "视频号账号")

	// 6 种前缀 + 新平台（含 platform_connection 上的 toutiao）全部可插入。
	connections := map[string]string{
		"wechat":   insertConnection(mpAccount, "wechat_mp", "wechat_biz:gh_tpb01"),
		"xhs":      insertConnection(xhsAccount, "xhs", "xhs_user_id:xhs_tpb01"),
		"toutiao1": insertConnection(toutiaoAccount1, "toutiao", "toutiao_user_id:888"),
		"toutiao2": insertConnection(toutiaoAccount2, "toutiao", "toutiao_creator:888"),
		"bilibili": insertConnection(bilibiliAccount, "bilibili", "bilibili_mid:123456"),
		"channels": insertConnection(channelsAccount, "wechat_channels", "wechat_channels_finder:sph_test"),
	}
	// 白名单之外的非法前缀仍被拒绝。
	if _, err := freshDB.ExecContext(ctx, `INSERT INTO platform_connection
		(workspace_id, account_id, platform, user_id, device_id, external_account_key)
		VALUES ($1, $2, 'bilibili', $3, $4, 'unknown_prefix:1')`,
		workspaceID, insertAccount("bilibili", "B站非法前缀账号"), ownerID, deviceID); err == nil {
		t.Fatal("platform_connection accepted an unknown external_account_key prefix")
	}

	// platform_work_mirror：5 个新增 remote_content_type 全部可插入，另备 1 条旧兼容 toutiao 行。
	insertMirror := func(accountID, platform, key, externalID, remoteType string) string {
		t.Helper()
		var id string
		if err := freshDB.QueryRowContext(ctx, `INSERT INTO platform_work_mirror
			(workspace_id, account_id, platform, external_account_key, external_id, remote_content_type)
			VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
			workspaceID, accountID, platform, key, externalID, remoteType).Scan(&id); err != nil {
			t.Fatalf("insert mirror %s: %v", remoteType, err)
		}
		return id
	}
	newMirrorIDs := []string{
		insertMirror(bilibiliAccount, "bilibili", "bilibili_mid:123456", "bili-v-1", "bilibili_video"),
		insertMirror(bilibiliAccount, "bilibili", "bilibili_mid:123456", "bili-c-1", "bilibili_column"),
		insertMirror(bilibiliAccount, "bilibili", "bilibili_mid:123456", "bili-d-1", "bilibili_dynamic"),
		insertMirror(channelsAccount, "wechat_channels", "wechat_channels_finder:sph_test", "ch-v-1", "wechat_channels_video"),
		insertMirror(channelsAccount, "wechat_channels", "wechat_channels_finder:sph_test", "ch-i-1", "wechat_channels_image"),
	}
	legacyToutiaoMirrorID := insertMirror(toutiaoAccount1, "toutiao", "toutiao_creator:888", "tt-a-1", "toutiao_article")
	if _, err := freshDB.ExecContext(ctx, `INSERT INTO platform_work_mirror
		(workspace_id, account_id, platform, external_account_key, external_id, remote_content_type)
		VALUES ($1, $2, 'bilibili', 'bilibili_mid:123456', 'bili-bad', 'bilibili_unknown')`,
		workspaceID, bilibiliAccount); err == nil {
		t.Fatal("platform_work_mirror accepted unknown remote_content_type")
	}

	// platform_metric_observation：新增 source 与前缀可插入，另备 1 条旧兼容 toutiao_browser 观测。
	obsSeq := 0
	insertObservation := func(accountID, key, source string) string {
		t.Helper()
		obsSeq++
		var id string
		if err := freshDB.QueryRowContext(ctx, `INSERT INTO platform_metric_observation
			(workspace_id, account_id, external_account_key, scope, source, observed_at, temporal_kind, values, mapping_version, payload_hash)
			VALUES ($1, $2, $3, 'account', $4, now(), 'current_total', '{}'::jsonb, 1, $5) RETURNING id`,
			workspaceID, accountID, key, source, fmt.Sprintf("%064d", obsSeq)).Scan(&id); err != nil {
			t.Fatalf("insert observation %s: %v", source, err)
		}
		return id
	}
	newObservationIDs := []string{
		insertObservation(bilibiliAccount, "bilibili_mid:123456", "bilibili_browser"),
		insertObservation(channelsAccount, "wechat_channels_finder:sph_test", "wechat_channels_browser"),
	}
	legacyToutiaoObservationID := insertObservation(toutiaoAccount1, "toutiao_creator:888", "toutiao_browser")

	// benchmark_target：bilibili 放行，wechat_channels 拒绝。
	if _, err := freshDB.ExecContext(ctx, `INSERT INTO benchmark_target (workspace_id, account_id, platform, name) VALUES ($1, $2, 'bilibili', 'B站对标')`,
		workspaceID, bilibiliAccount); err != nil {
		t.Fatalf("benchmark_target rejected bilibili: %v", err)
	}
	if _, err := freshDB.ExecContext(ctx, `INSERT INTO benchmark_target (workspace_id, account_id, platform, name) VALUES ($1, $2, 'wechat_channels', '视频号对标')`,
		workspaceID, channelsAccount); err == nil {
		t.Fatal("benchmark_target accepted wechat_channels")
	}

	countWhere := func(table, cond string, args ...any) int {
		t.Helper()
		var n int
		if err := freshDB.QueryRowContext(ctx, "SELECT count(*) FROM "+table+" WHERE "+cond, args...).Scan(&n); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		return n
	}
	assertVersion := func(want int64) {
		t.Helper()
		if version, err := goose.GetDBVersion(freshDB); err != nil || version != want {
			t.Fatalf("goose version: got %d, want %d, err=%v", version, want, err)
		}
	}

	// 3. 带新平台/新前缀/新类型/新来源数据执行 Down：必须拒绝、版本不变、数据仍在。
	err := goose.DownTo(freshDB, "migrations", prevVersion)
	if err == nil || !strings.Contains(err.Error(), "cannot roll back 00161") {
		t.Fatalf("down with new platform data must be rejected with guard error, got %v", err)
	}
	// 后续迁移（162+）会先于 161 被回滚，goose 停在守卫所在的 161；不得继续回滚到 160。
	assertVersion(161)
	if got := countWhere("platform_connection", "id = ANY($1::uuid[])", uuidArrayLiteral(connectionIDs(connections))); got != len(connections) {
		t.Fatalf("connections changed after refused down: got %d want %d", got, len(connections))
	}
	if got := countWhere("platform_work_mirror", "workspace_id=$1", workspaceID); got != len(newMirrorIDs)+1 {
		t.Fatalf("mirrors changed after refused down: got %d", got)
	}
	if got := countWhere("platform_metric_observation", "id = ANY($1::uuid[])", uuidArrayLiteral(append(append([]string{}, newObservationIDs...), legacyToutiaoObservationID))); got != 3 {
		t.Fatalf("observations changed after refused down: got %d", got)
	}

	// 清理其它新平台行，但保留 platform_connection 上的 toutiao：仍必须被精确守卫拦截。
	if _, err := freshDB.ExecContext(ctx, `DELETE FROM platform_work_mirror WHERE workspace_id=$1 AND platform IN ('bilibili', 'wechat_channels')`, workspaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.ExecContext(ctx, `DELETE FROM platform_metric_observation WHERE id = ANY($1::uuid[])`, uuidArrayLiteral(newObservationIDs)); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.ExecContext(ctx, `DELETE FROM platform_connection WHERE workspace_id=$1 AND platform IN ('bilibili', 'wechat_channels')`, workspaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.ExecContext(ctx, `DELETE FROM benchmark_target WHERE workspace_id=$1`, workspaceID); err != nil {
		t.Fatal(err)
	}
	err = goose.DownTo(freshDB, "migrations", prevVersion)
	if err == nil || !strings.Contains(err.Error(), "cannot roll back 00161") {
		t.Fatalf("down with toutiao platform_connection rows must be rejected, got %v", err)
	}
	assertVersion(161)
	if got := countWhere("platform_connection", "workspace_id=$1 AND platform='toutiao'", workspaceID); got != 2 {
		t.Fatalf("toutiao connections lost after refused down: got %d", got)
	}

	// 4. 清掉剩余不兼容行后 Down 成功到 prevVersion；旧兼容 toutiao 数据全程保留。
	if _, err := freshDB.ExecContext(ctx, `DELETE FROM platform_connection WHERE workspace_id=$1 AND platform='toutiao'`, workspaceID); err != nil {
		t.Fatal(err)
	}
	if err := goose.DownTo(freshDB, "migrations", prevVersion); err != nil {
		t.Fatalf("clean down to %d failed: %v", prevVersion, err)
	}
	assertVersion(prevVersion)
	if countWhere("platform_connection", "id = ANY($1::uuid[])", uuidArrayLiteral([]string{connections["wechat"], connections["xhs"]})) != 2 {
		t.Fatal("legacy wechat_mp/xhs connections missing after clean down")
	}
	if countWhere("platform_work_mirror", "id=$1", legacyToutiaoMirrorID) != 1 {
		t.Fatal("legacy toutiao mirror missing after clean down")
	}
	if countWhere("platform_metric_observation", "id=$1", legacyToutiaoObservationID) != 1 {
		t.Fatal("legacy toutiao observation missing after clean down")
	}

	// 验证回滚后旧 CHECK 已恢复：bilibili 平台、toutiao_user_id 前缀、新 remote_content_type 均被拒。
	if _, err := freshDB.ExecContext(ctx, `INSERT INTO platform_connection
		(workspace_id, account_id, platform, user_id, device_id, external_account_key)
		VALUES ($1, $2, 'bilibili', $3, $4, 'wechat_biz:probe_bili')`,
		workspaceID, bilibiliAccount, ownerID, deviceID); err == nil {
		t.Fatal("rolled-back platform_connection still accepts bilibili platform")
	}
	if _, err := freshDB.ExecContext(ctx, `INSERT INTO platform_connection
		(workspace_id, account_id, platform, user_id, device_id, external_account_key)
		VALUES ($1, $2, 'wechat_mp', $3, $4, 'toutiao_user_id:999')`,
		workspaceID, insertAccount("wechat_mp", "公众号前缀探针"), ownerID, deviceID); err == nil {
		t.Fatal("rolled-back platform_connection still accepts toutiao_user_id prefix")
	}
	if _, err := freshDB.ExecContext(ctx, `INSERT INTO platform_work_mirror
		(workspace_id, account_id, platform, external_account_key, external_id, remote_content_type)
		VALUES ($1, $2, 'toutiao', 'toutiao_creator:888', 'tt-probe-new', 'bilibili_video')`,
		workspaceID, toutiaoAccount1); err == nil {
		t.Fatal("rolled-back platform_work_mirror still accepts bilibili_video")
	}

	// 再前滚回 targetVersion：成功且旧数据不受影响。
	if err := goose.UpTo(freshDB, "migrations", targetVersion); err != nil {
		t.Fatalf("re-up to %d failed: %v", targetVersion, err)
	}
	assertVersion(targetVersion)
	if countWhere("platform_work_mirror", "id=$1", legacyToutiaoMirrorID) != 1 ||
		countWhere("platform_metric_observation", "id=$1", legacyToutiaoObservationID) != 1 {
		t.Fatal("legacy toutiao data lost after re-up")
	}
}

func connectionIDs(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for _, id := range m {
		out = append(out, id)
	}
	return out
}

func uuidArrayLiteral(ids []string) string { return "{" + strings.Join(ids, ",") + "}" }
