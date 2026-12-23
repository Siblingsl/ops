package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
)

// W20 E-17 权限观察项核对与最小修复。
//
// 背景（W19 E-17 报告 §4）：
//  1. patchMember 可直接把成员角色置为 owner，未走 ensureNotLastOwner，也不像
//     transferOwnership 那样把原所有者降级，可能出现双 owner 并绕过既定转让流程；
//  2. 邀请码 role 历史上允许 owner（00002 建表 + 00004 放宽 CHECK）。
//
// 核对结论：两项均为真实纵深防御缺口（非跨租户提权；可调用方本身已是当前 owner）。
// D-036 产品规则 §2 邀请默认 editor、D-038 §1 邀请可指定观察者；所有者变更唯一路径为
// D-039 转让端点（原子翻转、二次确认、owner_transfer 审计）。本轮最小修复：成员角色补丁
// 与邀请创建均拒绝 owner，工具目录枚举同步收敛。既有 HC-14 / TestE17TransferOwnershipFlow
// 覆盖转让正向路径，本文件不重复造轮子。

// 成员角色补丁不得直接置 owner：拒绝后成员角色不变，活跃所有者仍为 1。
func TestW20E17PatchMemberRejectsOwnerRole(t *testing.T) {
	inv := e17CreateInvite(t, "editor", 10)
	g, guestID := e17RegisterJoin(t, "w20-e17-patch-owner", inv.Code)
	defer g.restore(env)

	ae := env.expectErr(t, "PATCH", "/api/v1/workspaces/current/members/"+guestID,
		map[string]any{"role": "owner"}, "validation_failed")
	if ae.Error.Message != "所有者变更请使用转让所有者" {
		t.Fatalf("错误信息应为所有者变更请使用转让所有者，实际 %s", ae.Error.Message)
	}
	if role := e17MemberRole(t, guestID); role != "editor" {
		t.Fatalf("拒绝后成员角色应保持 editor，实际 %s", role)
	}

	var members []memberDTO
	env.mustJSON(t, "GET", "/api/v1/workspaces/current/members", nil, &members)
	owners := 0
	for _, m := range members {
		if m.Role == "owner" && m.Status == "active" {
			owners++
		}
	}
	if owners != 1 {
		t.Fatalf("守卫失败：活跃所有者数量 %d，应为 1", owners)
	}
}

// 邀请码不得指定 owner 角色；邀请列表中不应出现 owner 角色。
func TestW20E17InviteRejectsOwnerRole(t *testing.T) {
	ae := env.expectErr(t, "POST", "/api/v1/workspaces/current/invites",
		map[string]any{"role": "owner", "max_uses": 1, "days": 1}, "validation_failed")
	if ae.Error.Message != "邀请角色无效" {
		t.Fatalf("错误信息应为邀请角色无效，实际 %s", ae.Error.Message)
	}

	var invites []inviteDTO
	env.mustJSON(t, "GET", "/api/v1/workspaces/current/invites", nil, &invites)
	for _, inv := range invites {
		if inv.Role == "owner" {
			t.Fatalf("邀请码不应出现 owner 角色：%s", inv.Code)
		}
	}
}

// W21：00159 后新写入 owner 邀请在 DB 层即被拒；为继续覆盖服务端 consumeInvite 的存量角色守卫，
// 测试内临时移除严格 CHECK 播种一条“历史 owner 邀请行”，恢复 NOT VALID CHECK 后再验证加入返回 422。
func TestW20E17LegacyOwnerInviteRejectsJoin(t *testing.T) {
	me := env.me(t)
	ownerID, _ := uuid.Parse(me.UserID)
	wsID, _ := uuid.Parse(me.Workspace.ID)
	code := "W20OWNER1"

	// 00159 DB 层必须拒绝新的 owner 邀请写入。
	if _, err := env.srv.db.Exec(t.Context(),
		`INSERT INTO workspace_invite (workspace_id, code, role, max_uses, used_count, expires_at, created_by_user_id)
		 VALUES ($1,$2,'owner',1,0,$3,$4)`,
		wsID, code, time.Now().Add(24*time.Hour), ownerID); err == nil {
		_, _ = env.srv.db.Exec(t.Context(), `DELETE FROM workspace_invite WHERE code=$1`, code)
		t.Fatal("00159 DB CHECK 应拒绝 role=owner 的邀请码写入")
	}

	// 模拟升级前遗留的 owner 邀请行：临时移除严格 CHECK，播种后立即恢复同样约束。
	if _, err := env.srv.db.Exec(t.Context(),
		`ALTER TABLE workspace_invite DROP CONSTRAINT IF EXISTS workspace_invite_role_check`); err != nil {
		t.Fatalf("drop invite role check for legacy seed: %v", err)
	}
	restored := false
	defer func() {
		if !restored {
			_, _ = env.srv.db.Exec(context.Background(),
				`ALTER TABLE workspace_invite ADD CONSTRAINT workspace_invite_role_check
				 CHECK (role IN ('editor','viewer')) NOT VALID`)
		}
	}()
	if _, err := env.srv.db.Exec(t.Context(),
		`INSERT INTO workspace_invite (workspace_id, code, role, max_uses, used_count, expires_at, created_by_user_id)
		 VALUES ($1,$2,'owner',1,0,$3,$4)`,
		wsID, code, time.Now().Add(24*time.Hour), ownerID); err != nil {
		t.Fatalf("seed legacy owner invite: %v", err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM workspace_invite WHERE code=$1`, code)
	})
	if _, err := env.srv.db.Exec(t.Context(),
		`ALTER TABLE workspace_invite ADD CONSTRAINT workspace_invite_role_check
		 CHECK (role IN ('editor','viewer')) NOT VALID`); err != nil {
		t.Fatalf("restore strict invite role check: %v", err)
	}
	restored = true

	g := env.registerClient(t, "w20-e17-legacy-owner", testPassword)
	defer g.restore(env)
	var guestID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT id FROM app_user WHERE username=$1`, "w20-e17-legacy-owner").Scan(&guestID); err != nil {
		t.Fatal(err)
	}
	ae := g.expectErr(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": code}, "validation_failed")
	if ae.Error.Message != "邀请角色无效" {
		t.Fatalf("存量 owner 邀请码应拒绝加入，实际 %s", ae.Error.Message)
	}
	var joined bool
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT EXISTS (SELECT 1 FROM workspace_member WHERE workspace_id=$1 AND user_id=$2)`,
		wsID, guestID).Scan(&joined); err != nil {
		t.Fatal(err)
	}
	if joined {
		t.Fatal("存量 owner 邀请码不应产生新成员")
	}
}

// 工具目录一致性：创建邀请与成员角色变更工具不再向模型暴露 owner 角色枚举。
func TestW20E17ToolCatalogOmitsOwnerRole(t *testing.T) {
	for _, name := range []string{"workspace__create_invite", "workspace__set_member"} {
		tool := agentTool(name)
		if tool == nil {
			t.Fatalf("工具不存在：%s", name)
		}
		var roleParam *ToolParam
		for i := range tool.Params {
			if tool.Params[i].Name == "role" {
				roleParam = &tool.Params[i]
				break
			}
		}
		if roleParam == nil {
			t.Fatalf("工具 %s 无 role 参数", name)
		}
		var schema struct {
			Enum []string `json:"enum"`
		}
		if err := json.Unmarshal(roleParam.Schema, &schema); err != nil {
			t.Fatal(err)
		}
		for _, v := range schema.Enum {
			if v == "owner" {
				t.Fatalf("工具 %s 枚举不应包含 owner，实际 %v", name, schema.Enum)
			}
		}
	}
}
