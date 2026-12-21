package db

import (
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

// D-05 / UD-05-3：00157 work_video_slice Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，且回退后可再次前滚。
func TestVideoSliceMigrationDownGuard(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	database, _ := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(database, "migrations", 157); err != nil {
		t.Fatal(err)
	}
	legacy := seedLegacyPlatformData(t, database)
	workID := legacy.workIDs[0]
	var workspaceID string
	if err := database.QueryRow(`SELECT workspace_id FROM platform_account WHERE id=$1`, legacy.accountIDs[0]).Scan(&workspaceID); err != nil {
		t.Fatal(err)
	}

	// 合法切片可写入。
	if _, err := database.Exec(`INSERT INTO work_video_slice
		(workspace_id, work_id, position, start_sec, end_sec, title, hook_text, subtitle_suggestion)
		VALUES ($1,$2,1,0,12,'开场切片','前 3 秒抛痛点','00:00 开场钩子文案')`,
		workspaceID, workID); err != nil {
		t.Fatal(err)
	}

	// 约束：起止时间越界、位置越界、同作品位置重复必须被拒绝。
	if _, err := database.Exec(`INSERT INTO work_video_slice
		(workspace_id, work_id, position, start_sec, end_sec) VALUES ($1,$2,1,10,10)`, workspaceID, workID); err == nil {
		t.Fatal("end_sec <= start_sec must be rejected")
	}
	if _, err := database.Exec(`INSERT INTO work_video_slice
		(workspace_id, work_id, position, start_sec, end_sec) VALUES ($1,$2,1,-1,10)`, workspaceID, workID); err == nil {
		t.Fatal("start_sec < 0 must be rejected")
	}
	if _, err := database.Exec(`INSERT INTO work_video_slice
		(workspace_id, work_id, position, start_sec, end_sec) VALUES ($1,$2,0,0,10)`, workspaceID, workID); err == nil {
		t.Fatal("position < 1 must be rejected")
	}
	if _, err := database.Exec(`INSERT INTO work_video_slice
		(workspace_id, work_id, position, start_sec, end_sec) VALUES ($1,$2,1,0,10)`, workspaceID, workID); err == nil {
		t.Fatal("duplicate position must be rejected")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(database, "migrations", 156); err == nil || !strings.Contains(err.Error(), "拒绝回退") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := database.Exec(`DELETE FROM work_video_slice WHERE work_id=$1`, workID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(database, "migrations", 156); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 156 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(database, "migrations", 157); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(database); err != nil || version != 157 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
