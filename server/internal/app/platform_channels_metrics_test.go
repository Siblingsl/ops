package app

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// drAccount 的默认形态 long_article 不被视频号支持，这里用 short_video 建独立测试账号。
func newChannelsRunFixture(t *testing.T, externalKey string) *platformRunFixture {
	t.Helper()
	_ = env.accounts(t)
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": "wechat_channels", "name": "视频号指标测试号 " + uuid.New().String()[:8], "content_format": "short_video",
	}, &a)
	wsID := accountWorkspace(t, a.ID)
	userID := workspaceOwner(t, wsID)
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	deviceID := uuid.New()
	ctx := context.Background()
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_device
		(id, user_id, public_key, name, platform, version) VALUES ($1,$2,$3,'视频号指标测试设备','windows-x64','1.0.0')`,
		deviceID, userID, []byte(pub)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO platform_collection_policy
		(workspace_id, enabled) VALUES ($1,true)
		ON CONFLICT (workspace_id) DO UPDATE SET enabled=true`, wsID); err != nil {
		t.Fatal(err)
	}
	var connID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO platform_connection
		(workspace_id, account_id, platform, user_id, device_id, external_account_key, state, availability,
		 auto_collect, last_seen_at, capabilities)
		VALUES ($1,$2,'wechat_channels',$3,$4,$5,'active','ready',true,now(),$6) RETURNING id`,
		wsID, a.ID, userID, deviceID, externalKey,
		[]byte(`{"adapter_version":"channels-1","mapping_version":1,"browser_version":"159.0.0.0"}`)).Scan(&connID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = env.srv.db.Exec(bg, `DELETE FROM platform_metric_observation WHERE account_id=$1`, a.ID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM platform_work_mirror WHERE account_id=$1`, a.ID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM platform_sync_run WHERE connection_id=$1`, connID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM platform_connection WHERE id=$1`, connID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM desktop_device WHERE id=$1`, deviceID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM platform_collection_policy WHERE workspace_id=$1`, wsID)
	})
	withDesktopPlatformEnabled(t, true)
	return &platformRunFixture{
		Account: a, Workspace: wsID, UserID: userID, DeviceID: deviceID,
		PrivateKey: priv, Connection: connID,
	}
}

func channelsObservationValues() map[string]any {
	return map[string]any{
		"view_times":        map[string]any{"value": 473, "precision": "exact", "unit": "times"},
		"like_count":        map[string]any{"value": 0, "precision": "exact", "unit": "count"},
		"comment_count":     map[string]any{"value": 0, "precision": "exact", "unit": "count"},
		"share_times":       map[string]any{"value": 0, "precision": "exact", "unit": "times"},
		"favorite_count":    map[string]any{"value": 1, "precision": "exact", "unit": "count"},
		"finish_rate":       map[string]any{"value": 23, "precision": "rounded", "unit": "unknown"},
		"avg_play_time_sec": map[string]any{"value": 6, "precision": "rounded", "unit": "unknown"},
	}
}

// 视频号观测映射已登记且只存观测；镜像优先平台确认采用不写 metric_snapshot。
func TestWechatChannelsMetricMappingAndMirrorConfirm(t *testing.T) {
	f := newChannelsRunFixture(t, "wechat_channels_finder:fixture_metric_"+uuid.New().String()[:8])
	ctx := context.Background()
	var mirrorID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO platform_work_mirror
		(workspace_id,account_id,platform,external_account_key,external_id,remote_content_type,remote_status,
		 title,body_text,body_structure,media_refs,topics,tags,content_state,content_revision,revision,field_coverage,published_at)
		VALUES ($1,$2,'wechat_channels',$3,'export/FixtureChannelWork','wechat_channels_video','published',
		 '视频号验收作品','视频号正文与#话题','[]','[]','[]','[]','complete',1,1,'{}',$4)
		RETURNING id`,
		f.Workspace, f.Account.ID, f.externalKey(), env.srv.now().Add(-2*time.Hour)).Scan(&mirrorID); err != nil {
		t.Fatal(err)
	}
	externalID := "export/FixtureChannelWork"
	raw := map[string]json.RawMessage{}
	paths := map[string]string{}
	for key, value := range channelsObservationValues() {
		b, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		raw[key] = b
		paths[key] = "mmfinderassistant.item." + key
	}
	asOf := env.srv.now().Add(-time.Minute)
	obsID, duplicate, err := func() (uuid.UUID, bool, error) {
		var id uuid.UUID
		var dup bool
		err := env.srv.withTx(ctx, func(tx pgx.Tx) error {
			var e error
			id, dup, e = insertPlatformObservation(ctx, tx, platformObservationInput{
				WorkspaceID: f.Workspace, AccountID: f.Account.ID, ExternalAccountKey: f.externalKey(),
				PlatformWorkID: &mirrorID, ExternalID: &externalID, Scope: observationScopeWork,
				Source: "wechat_channels_browser", TemporalKind: observationTemporalCumulative,
				ObservedAt: asOf, AsOfAt: &asOf, Values: raw, FieldPaths: paths,
				AdapterVersion: "channels-1", MappingVersion: 1, MatchState: observationMatchUnmatched,
			})
			return e
		})
		return id, dup, err
	}()
	if err != nil || duplicate {
		t.Fatalf("insert channels observation: id=%s duplicate=%v err=%v", obsID, duplicate, err)
	}

	var quality, match string
	if err := env.srv.db.QueryRow(ctx, `SELECT quality_state,match_state FROM platform_metric_observation WHERE id=$1`, obsID).Scan(&quality, &match); err != nil {
		t.Fatal(err)
	}
	if quality != observationQualityNeedsConfirm || match != observationMatchUnmatched {
		t.Fatalf("入库默认应为待确认且未匹配工作：quality=%s match=%s", quality, match)
	}

	if _, err := env.srv.confirmObservation(metricTestCtx(f), obsID); err != nil {
		t.Fatalf("镜像观测确认采用失败: %v", err)
	}
	if err := env.srv.db.QueryRow(ctx, `SELECT quality_state FROM platform_metric_observation WHERE id=$1`, obsID).Scan(&quality); err != nil {
		t.Fatal(err)
	}
	if quality != observationQualityValid {
		t.Fatalf("确认采用后 quality_state 应为 valid，实际 %s", quality)
	}
	var snapshotCount int
	if err := env.srv.db.QueryRow(ctx, `SELECT count(*) FROM metric_snapshot WHERE observation_id=$1`, obsID).Scan(&snapshotCount); err != nil {
		t.Fatal(err)
	}
	if snapshotCount != 0 {
		t.Fatalf("镜像优先平台不应写 metric_snapshot，实际 %d 条", snapshotCount)
	}
}

// 视频号 metrics_refresh：按 platform_work_ids 与 due_and_recent 均可定位镜像目标，
// 按本地 work_ids 仍拒绝。
func TestWechatChannelsMetricsRefreshTargetsMirrorOnly(t *testing.T) {
	f := newChannelsRunFixture(t, "wechat_channels_finder:fixture_refresh_"+uuid.New().String()[:8])
	ctx := context.Background()
	var mirrorID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO platform_work_mirror
		(workspace_id,account_id,platform,external_account_key,external_id,remote_content_type,remote_status,
		 title,body_text,body_structure,media_refs,topics,tags,content_state,content_revision,revision,field_coverage,published_at)
		VALUES ($1,$2,'wechat_channels',$3,'export/FixtureRefreshWork','wechat_channels_video','published',
		 '刷新目标作品','正文','[]','[]','[]','[]','complete',1,1,'{}',$4)
		RETURNING id`,
		f.Workspace, f.Account.ID, f.externalKey(), env.srv.now().Add(-time.Hour)).Scan(&mirrorID); err != nil {
		t.Fatal(err)
	}
	connection := platformConnection{
		WorkspaceID: f.Workspace, AccountID: f.Account.ID, Platform: "wechat_channels", ExternalAccountKey: f.externalKey(),
	}
	targets, count, err := env.srv.resolvePlatformMetricTargets(ctx, f.Account.ID, connection, platformMetricsRefreshRequest{
		TargetScope: "explicit", PlatformWorkIDs: []string{mirrorID.String()},
	})
	if err != nil {
		t.Fatalf("平台作品刷新目标解析失败: %v", err)
	}
	if count != 1 || len(targets) != 1 || targets[0].PlatformWorkID != mirrorID.String() || targets[0].ExternalID != "export/FixtureRefreshWork" {
		t.Fatalf("镜像刷新目标不符: count=%d targets=%+v", count, targets)
	}
	if _, _, err := env.srv.resolvePlatformMetricTargets(ctx, f.Account.ID, connection, platformMetricsRefreshRequest{
		TargetScope: "explicit", WorkIDs: []string{uuid.New().String()},
	}); err == nil {
		t.Fatal("视频号不应允许按本地 work_ids 刷新")
	}
	dueCount, err := env.srv.countDueAndRecentMetricTargets(ctx, f.Account.ID, connection)
	if err != nil || dueCount != 1 {
		t.Fatalf("due_and_recent 目标数应为 1：count=%d err=%v", dueCount, err)
	}
	if err := env.srv.withTx(ctx, func(tx pgx.Tx) error {
		local, mirrors, err := env.srv.dueAndRecentPlatformRunTargets(ctx, tx, queuedPlatformOperation{
			WorkspaceID: f.Workspace, AccountID: f.Account.ID, Platform: "wechat_channels", ExternalKey: f.externalKey(),
		}, "wechat_channels", f.externalKey(), map[string]any{}, env.srv.now())
		if err != nil {
			return err
		}
		if len(local) != 0 || len(mirrors) != 1 || mirrors[0]["external_id"] != "export/FixtureRefreshWork" {
			return apiErr(500, "unexpected", "due_and_recent 运行目标不符")
		}
		return nil
	}); err != nil {
		t.Fatalf("due_and_recent 运行目标解析失败: %v", err)
	}
}