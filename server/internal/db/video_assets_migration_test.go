package db

import (
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

// D-01 / UD-01-1：00148 work_media_asset / work_video_beat Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，且回退后可再次前滚。
func TestVideoAssetsMigrationDownGuard(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	database, _ := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(database, "migrations", 148); err != nil {
		t.Fatal(err)
	}
	legacy := seedLegacyPlatformData(t, database)
	workID := legacy.workIDs[0]
	var workspaceID string
	if err := database.QueryRow(`SELECT workspace_id FROM platform_account WHERE id=$1`, legacy.accountIDs[0]).Scan(&workspaceID); err != nil {
		t.Fatal(err)
	}

	// 合法资产 + 分镜可写入。
	if _, err := database.Exec(`INSERT INTO work_media_asset
		(workspace_id, work_id, role, storage_mode, file_name, mime, file_bytes, sha256, duration_ms, width, height, container, video_codec)
		VALUES ($1,$2,'primary_video','desktop_local','demo.mp4','video/mp4',1024000,$3,120000,1080,1920,'mp4','h264')`,
		workspaceID, workID, strings.Repeat("a", 64)); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO work_video_beat
		(workspace_id, work_id, position, beat_type, chapter_title, start_sec, target_duration_sec, spoken_script, origin)
		VALUES ($1,$2,1,'hook','开场钩子',0,8,'前 3 秒抛出痛点','human')`, workspaceID, workID); err != nil {
		t.Fatal(err)
	}

	// 约束：角色 / 存储模式 / 节拍类型 / 位置越界必须被拒绝。
	if _, err := database.Exec(`INSERT INTO work_media_asset (workspace_id, work_id, role, storage_mode) VALUES ($1,$2,'clip','cloud_asset')`, workspaceID, workID); err == nil {
		t.Fatal("invalid media role must be rejected")
	}
	if _, err := database.Exec(`INSERT INTO work_video_beat (workspace_id, work_id, position, beat_type) VALUES ($1,$2,0,'hook')`, workspaceID, workID); err == nil {
		t.Fatal("position < 1 must be rejected")
	}
	if _, err := database.Exec(`INSERT INTO work_video_beat (workspace_id, work_id, position, beat_type) VALUES ($1,$2,1,'dance')`, workspaceID, workID); err == nil {
		t.Fatal("invalid beat_type must be rejected")
	}
	// 同一 work_id 位置唯一。
	if _, err := database.Exec(`INSERT INTO work_video_beat (workspace_id, work_id, position, beat_type) VALUES ($1,$2,1,'context')`, workspaceID, workID); err == nil {
		t.Fatal("duplicate position must be rejected")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(database, "migrations", 147); err == nil || !strings.Contains(err.Error(), "拒绝回滚") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := database.Exec(`DELETE FROM work_video_beat WHERE work_id=$1`, workID); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`DELETE FROM work_media_asset WHERE work_id=$1`, workID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(database, "migrations", 147); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 147 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(database, "migrations", 148); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 148 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
