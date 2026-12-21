package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// B-06 / UB-06-1：00149 agent_conversation_share / agent_conversation_share_audit Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，回退后可再次前滚。
func TestConversationShareMigrationDownGuard(t *testing.T) {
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
	if latest < 149 {
		t.Fatalf("latest migration version %d, expect ≥149", latest)
	}

	var wsID, ownerID, recipientID, conversationID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('对话共享迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"cs-owner-"+uuid.NewString()[:8]).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"cs-member-"+uuid.NewString()[:8]).Scan(&recipientID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO agent_conversation (workspace_id, user_id, title)
		VALUES ($1,$2,'待共享对话') RETURNING id`, wsID, ownerID).Scan(&conversationID); err != nil {
		t.Fatal(err)
	}

	var shareID string
	if err := freshDB.QueryRow(`INSERT INTO agent_conversation_share
		(workspace_id, conversation_id, shared_with_user_id, permission, created_by)
		VALUES ($1,$2,$3,'readonly',$4) RETURNING id`,
		wsID, conversationID, recipientID, ownerID).Scan(&shareID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`INSERT INTO agent_conversation_share_audit
		(workspace_id, share_id, conversation_id, actor_id, action, target_type, detail)
		VALUES ($1,$2,$3,$4,'share_create','conversation_share','{}')`,
		wsID, shareID, conversationID, ownerID); err != nil {
		t.Fatal(err)
	}

	// 约束：权限位仅 readonly / comment。
	if _, err := freshDB.Exec(`INSERT INTO agent_conversation_share
		(workspace_id, conversation_id, shared_with_user_id, permission, created_by)
		VALUES ($1,$2,$3,'editor',$4)`, wsID, conversationID, recipientID, ownerID); err == nil {
		t.Fatal("permission 必须为 readonly 或 comment")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 148); err == nil || !strings.Contains(err.Error(), "仍有") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM agent_conversation_share_audit WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM agent_conversation_share WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 148); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 148 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 149); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 149 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
