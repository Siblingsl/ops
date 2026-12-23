package db

import (
	"database/sql"
	"strings"
	"testing"
	"time"

	"github.com/pressly/goose/v3"
)

// W21 E-17（承接 W20 E-17 权限守卫）：00159 邀请码角色 DB 收紧迁移演练。
//
// 口径：
//  - 仅收紧 workspace_invite.role 为 editor/viewer；workspace_member.role 保留 owner，
//    合法所有者成员不受影响、不删不改成员数据；
//  - 严格约束 NOT VALID 落地：不回溯校验历史存量 owner 邀请行，但新写入/更新仍受约束；
//  - 覆盖 FreshUp、LegacyUpgrade（含合法 owner 成员 + 历史 owner 邀请行保留）、
//    DB 级 owner 写入/更新拒绝、Down（带数据 / 空表）与 ReUp。

// inviteRoleCheckVersion 与 migrations/00159_invite_role_check.sql 对应。
const inviteRoleCheckVersion = 159

func seedInviteRow(t *testing.T, db *sql.DB, wsID, userID, role string) string {
	t.Helper()
	var code string
	if err := db.QueryRow(`INSERT INTO workspace_invite
		(workspace_id, code, role, max_uses, used_count, expires_at, created_by_user_id)
		VALUES ($1,$2,$3,10,0,$4,$5) RETURNING code`,
		wsID, "E17INV-"+time.Now().Format("150405.000000"), role,
		time.Now().Add(24*time.Hour), userID).Scan(&code); err != nil {
		t.Fatalf("seed invite role=%s: %v", role, err)
	}
	return code
}

// inviteRoleCheckDef 读取某表指定 CHECK 约束的定义与 convalidated 状态。
func inviteRoleCheckDef(t *testing.T, db *sql.DB, table, conname string) (def string, valid bool) {
	t.Helper()
	if err := db.QueryRow(`SELECT pg_get_constraintdef(oid), convalidated
		FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2`, table, conname).
		Scan(&def, &valid); err != nil {
		t.Fatalf("constraint %s on %s: %v", conname, table, err)
	}
	return def, valid
}

// TestInviteRoleCheckFreshUp：空库全量 Up 到 00159；邀请严格约束 NOT VALID；
// 成员 owner 约束保留；DB 级 owner 邀请写入/更新被拒，editor/viewer 放行。
func TestInviteRoleCheckFreshUp(t *testing.T) {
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
	userID := f04User(t, db, "e17-fresh")

	// 邀请严格约束：editor/viewer，NOT VALID；成员约束仍含 owner。
	invDef, invValid := inviteRoleCheckDef(t, db, "workspace_invite", "workspace_invite_role_check")
	if !strings.Contains(invDef, "editor") || !strings.Contains(invDef, "viewer") ||
		strings.Contains(invDef, "owner") {
		t.Fatalf("invite role check must be editor/viewer only, got %s", invDef)
	}
	if invValid {
		t.Fatalf("invite strict check must be NOT VALID (convalidated=false), got valid=true")
	}
	memDef, _ := inviteRoleCheckDef(t, db, "workspace_member", "workspace_member_role_check")
	if !strings.Contains(memDef, "owner") {
		t.Fatalf("member role check must keep owner, got %s", memDef)
	}

	// editor / viewer 邀请可写入。
	editorCode := seedInviteRow(t, db, wsID, userID, "editor")
	viewerCode := seedInviteRow(t, db, wsID, userID, "viewer")
	if editorCode == "" || viewerCode == "" {
		t.Fatal("editor/viewer invites must be insertable")
	}

	// owner 邀请 INSERT 必须被 DB 拒绝。
	if _, err := db.Exec(`INSERT INTO workspace_invite
		(workspace_id, code, role, max_uses, used_count, expires_at, created_by_user_id)
		VALUES ($1,$2,'owner',10,0,$3,$4)`,
		wsID, "E17OWNER-INSERT", time.Now().Add(24*time.Hour), userID); err == nil {
		t.Fatal("owner invite INSERT must be rejected by DB CHECK")
	}

	// 既有 editor 邀请被改成 owner 也必须被 DB 拒绝。
	if _, err := db.Exec(`UPDATE workspace_invite SET role='owner' WHERE code=$1`, editorCode); err == nil {
		t.Fatal("UPDATE invite to owner must be rejected by DB CHECK")
	}

	// 成员 owner 写入仍放行（合法所有者成员不受影响）。
	if _, err := db.Exec(`INSERT INTO workspace_member (workspace_id, user_id, role, status)
		VALUES ($1,$2,'owner','active')`, wsID, userID); err != nil {
		t.Fatalf("member owner insert must remain allowed: %v", err)
	}

	t.Logf("[E17] FRESH_UP version=%d invite_check=%s not_valid=%v member_check_keeps_owner=true",
		latest, invDef, !invValid)
}

// TestInviteRoleCheckLegacyUpgradePreservesOwnerInvite：
// 旧库（停在 00158）含合法 owner 成员 + 历史 owner 邀请行 + editor 邀请，升级到最新版本后
// 旧数据不丢失、角色不改写；升级后 DB 仍拒绝新的 owner 邀请写入。
func TestInviteRoleCheckLegacyUpgradePreservesOwnerInvite(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	db, url := newToutiaoMigrationTestDB(t)
	if err := goose.UpTo(db, "migrations", inviteRoleCheckVersion-1); err != nil {
		t.Fatalf("up to 158: %v", err)
	}

	wsID := f04Workspace(t, db)
	ownerUserID := f04User(t, db, "e17-legacy-owner")
	// 合法所有者成员（迁移后必须保留为 owner）。
	if _, err := db.Exec(`INSERT INTO workspace_member (workspace_id, user_id, role, status)
		VALUES ($1,$2,'owner','active')`, wsID, ownerUserID); err != nil {
		t.Fatalf("seed owner member: %v", err)
	}
	// 历史存量 owner 邀请行（00002/00004 宽松 CHECK 遗留）。
	legacyOwnerCode := seedInviteRow(t, db, wsID, ownerUserID, "owner")
	editorCode := seedInviteRow(t, db, wsID, ownerUserID, "editor")

	// 升级到最新版本。
	if err := Migrate(url); err != nil {
		t.Fatalf("upgrade to latest: %v", err)
	}
	latest := latestMigrationVersion(t)
	if version, err := goose.GetDBVersion(db); err != nil || version != latest {
		t.Fatalf("upgraded version: got %d, latest %d, err=%v", version, latest, err)
	}

	// 历史 owner 邀请行保留、角色仍为 owner；editor 邀请保留；owner 成员保留。
	var legacyRole, editorRole, memberRole string
	if err := db.QueryRow(`SELECT role FROM workspace_invite WHERE code=$1`, legacyOwnerCode).
		Scan(&legacyRole); err != nil {
		t.Fatalf("read legacy owner invite: %v", err)
	}
	if err := db.QueryRow(`SELECT role FROM workspace_invite WHERE code=$1`, editorCode).
		Scan(&editorRole); err != nil {
		t.Fatalf("read editor invite: %v", err)
	}
	if err := db.QueryRow(`SELECT role FROM workspace_member WHERE workspace_id=$1 AND user_id=$2`,
		wsID, ownerUserID).Scan(&memberRole); err != nil {
		t.Fatalf("read owner member: %v", err)
	}
	if legacyRole != "owner" {
		t.Fatalf("legacy owner invite must be preserved as owner, got %s", legacyRole)
	}
	if editorRole != "editor" {
		t.Fatalf("editor invite must be preserved, got %s", editorRole)
	}
	if memberRole != "owner" {
		t.Fatalf("owner member must be preserved as owner, got %s", memberRole)
	}

	// 升级后 DB 仍拒绝新的 owner 邀请写入。
	if _, err := db.Exec(`INSERT INTO workspace_invite
		(workspace_id, code, role, max_uses, used_count, expires_at, created_by_user_id)
		VALUES ($1,$2,'owner',10,0,$3,$4)`,
		wsID, "E17OWNER-LEGACY", time.Now().Add(24*time.Hour), ownerUserID); err == nil {
		t.Fatal("owner invite INSERT after upgrade must be rejected by DB CHECK")
	}

	t.Logf("[E17] LEGACY_UPGRADE version=%d legacy_owner_invite=preserved editor_invite=preserved owner_member=preserved",
		latest)
}

// TestInviteRoleCheckDownAndReUp：00159 为约束型迁移，Down 仅替换 CHECK、不删数据。
// 带数据 Down 允许并恢复宽松枚举；ReUp 重新落地严格 NOT VALID；另验空表 Down/ReUp 版本口径。
func TestInviteRoleCheckDownAndReUp(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}

	// 带数据 Down：隔离库内播种 editor 邀请 + owner 成员，Down 到 158 不丢数据。
	db, url := newToutiaoMigrationTestDB(t)
	if err := Migrate(url); err != nil {
		t.Fatalf("fresh up: %v", err)
	}
	wsID := f04Workspace(t, db)
	userID := f04User(t, db, "e17-down")
	editorCode := seedInviteRow(t, db, wsID, userID, "editor")
	if _, err := db.Exec(`INSERT INTO workspace_member (workspace_id, user_id, role, status)
		VALUES ($1,$2,'owner','active')`, wsID, userID); err != nil {
		t.Fatalf("seed owner member: %v", err)
	}

	if err := goose.DownTo(db, "migrations", inviteRoleCheckVersion-1); err != nil {
		t.Fatalf("DOWN_WITH_DATA (data-safe constraint migration): %v", err)
	}
	if version, err := goose.GetDBVersion(db); err != nil || version != inviteRoleCheckVersion-1 {
		t.Fatalf("down version: got %d, want %d, err=%v", version, inviteRoleCheckVersion-1, err)
	}
	// Down 恢复宽松枚举（含 owner）。
	broadDef, broadValid := inviteRoleCheckDef(t, db, "workspace_invite", "workspace_invite_role_check")
	if !strings.Contains(broadDef, "owner") {
		t.Fatalf("down must restore broad invite check with owner, got %s", broadDef)
	}
	_ = broadValid
	// 数据保留：editor 邀请仍在，owner 成员仍在。
	var editorRole, memberRole string
	if err := db.QueryRow(`SELECT role FROM workspace_invite WHERE code=$1`, editorCode).Scan(&editorRole); err != nil {
		t.Fatalf("editor invite lost after down: %v", err)
	}
	if err := db.QueryRow(`SELECT role FROM workspace_member WHERE workspace_id=$1 AND user_id=$2`,
		wsID, userID).Scan(&memberRole); err != nil {
		t.Fatalf("owner member lost after down: %v", err)
	}
	if editorRole != "editor" || memberRole != "owner" {
		t.Fatalf("rows changed after down: invite=%s member=%s", editorRole, memberRole)
	}

	// ReUp 重新落地严格 NOT VALID。
	if err := goose.UpTo(db, "migrations", inviteRoleCheckVersion); err != nil {
		t.Fatalf("REUP: %v", err)
	}
	if version, err := goose.GetDBVersion(db); err != nil || version != inviteRoleCheckVersion {
		t.Fatalf("re-up version: got %d, want %d, err=%v", version, inviteRoleCheckVersion, err)
	}
	strictDef, strictValid := inviteRoleCheckDef(t, db, "workspace_invite", "workspace_invite_role_check")
	if strings.Contains(strictDef, "owner") || strictValid {
		t.Fatalf("re-up must land strict NOT VALID invite check, got %s valid=%v", strictDef, strictValid)
	}

	// 空表 Down / ReUp：另一隔离库直接 Up 到 159，回退 158，再前滚。
	emptyDB, emptyURL := newToutiaoMigrationTestDB(t)
	if err := Migrate(emptyURL); err != nil {
		t.Fatalf("empty fresh up: %v", err)
	}
	if err := goose.DownTo(emptyDB, "migrations", inviteRoleCheckVersion-1); err != nil {
		t.Fatalf("DOWN_EMPTY: %v", err)
	}
	if version, err := goose.GetDBVersion(emptyDB); err != nil || version != inviteRoleCheckVersion-1 {
		t.Fatalf("empty down version: got %d, want %d, err=%v", version, inviteRoleCheckVersion-1, err)
	}
	if err := goose.UpTo(emptyDB, "migrations", inviteRoleCheckVersion); err != nil {
		t.Fatalf("EMPTY REUP: %v", err)
	}
	if version, err := goose.GetDBVersion(emptyDB); err != nil || version != inviteRoleCheckVersion {
		t.Fatalf("empty re-up version: got %d, want %d, err=%v", version, inviteRoleCheckVersion, err)
	}

	t.Logf("[E17] DOWN_WITH_DATA=ALLOWED(data-safe) DOWN_EMPTY=PASS REUP=PASS strict=%s", strictDef)
}
