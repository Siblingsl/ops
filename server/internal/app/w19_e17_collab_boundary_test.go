package app

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

// W19 E-17（RC-20 解冻，D-252.3.6）协作重型增强——本地可验证部分。
//
// 本文件只对【既有已批准契约】补边界回归：邀请码生命周期（加入 / 撤销 / 过期 /
// 次数上限 / 无效码）、最后一名所有者守卫、非所有者成员管理权限、所有权转让与审计、
// 审阅退回的工作区隔离与权限边界。
//
// 不在本文件实现（高风险架构变更，须 owner 另行拍板，见证据报告 §6）：
//   - CL-05 正式审阅退回轮次表 / “必须改稿才能重送审”协议；
//   - CL-07 完整离线归档包 / 定时清理任务 / 新权限与容量期限参数；
//   - CL-04 复盘报告 data_basis / changed-unknown / source_stale_ack 状态机。

type e17Invite struct {
	ID      uuid.UUID `json:"id"`
	Code    string    `json:"code"`
	Role    string    `json:"role"`
	MaxUses int       `json:"max_uses"`
}

func e17CreateInvite(t *testing.T, role string, maxUses int) e17Invite {
	t.Helper()
	var inv e17Invite
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites",
		map[string]any{"role": role, "max_uses": maxUses, "days": 7}, &inv)
	if inv.Code == "" {
		t.Fatal("邀请码为空")
	}
	return inv
}

// e17RegisterJoin 注册一个新用户并以邀请码加入当前（owner）工作区；完成后立即
// 恢复 owner 会话，返回 guest 客户端与其用户 ID。需要以 guest 身份请求时先 g.use()，
// 结束后 g.restore(env)。
func e17RegisterJoin(t *testing.T, username, code string) (*guestClient, string) {
	t.Helper()
	g := env.registerClient(t, username, testPassword)
	g.mustJSON(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": code, "switch": true}, nil)
	var me meInfo
	g.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
	g.csrf = me.CSRF
	g.restore(env)
	return g, me.UserID
}

func e17MemberRole(t *testing.T, userID string) string {
	t.Helper()
	var members []memberDTO
	env.mustJSON(t, "GET", "/api/v1/workspaces/current/members", nil, &members)
	for _, m := range members {
		if m.UserID.String() == userID {
			return m.Role
		}
	}
	t.Fatalf("成员 %s 不在当前工作区", userID)
	return ""
}

func e17AuditCount(t *testing.T, action, targetID string) int {
	t.Helper()
	var n int
	if err := env.srv.db.QueryRow(t.Context(),
		`SELECT count(*) FROM audit_log WHERE action=$1 AND target_id=$2`, action, targetID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// 邀请码有效：按邀请角色加入成员，写入 workspace_join 审计。
func TestE17InviteJoinAssignsRoleAndAudit(t *testing.T) {
	me := env.me(t)
	inv := e17CreateInvite(t, "editor", 10)
	g, guestID := e17RegisterJoin(t, "e17-join-editor", inv.Code)
	defer g.restore(env)

	if role := e17MemberRole(t, guestID); role != "editor" {
		t.Fatalf("邀请加入角色应为 editor，实际 %s", role)
	}
	if e17AuditCount(t, "workspace_join", me.Workspace.ID) == 0 {
		t.Fatal("加入工作区应写 workspace_join 审计")
	}
}

// 已撤销邀请码：拒绝加入。
func TestE17InviteRevokedRejectsJoin(t *testing.T) {
	inv := e17CreateInvite(t, "editor", 10)
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites/"+inv.ID.String()+"/revoke", nil, nil)

	g := env.registerClient(t, "e17-revoked", testPassword)
	defer g.restore(env)
	ae := g.expectErr(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": inv.Code}, "validation_failed")
	if ae.Error.Message != "邀请码已撤销" {
		t.Fatalf("错误信息应为邀请码已撤销，实际 %s", ae.Error.Message)
	}
}

// 已过期邀请码：拒绝加入（直接播种一条过期记录）。
func TestE17InviteExpiredRejectsJoin(t *testing.T) {
	me := env.me(t)
	ownerID, _ := uuid.Parse(me.UserID)
	wsID, _ := uuid.Parse(me.Workspace.ID)
	code := "E17EXPI01"
	if _, err := env.srv.db.Exec(t.Context(),
		`INSERT INTO workspace_invite (workspace_id, code, role, max_uses, used_count, expires_at, created_by_user_id)
		 VALUES ($1,$2,'editor',1,0,$3,$4)`,
		wsID, code, time.Now().Add(-24*time.Hour), ownerID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(t.Context(), `DELETE FROM workspace_invite WHERE code=$1`, code)
	})

	g := env.registerClient(t, "e17-expired", testPassword)
	defer g.restore(env)
	ae := g.expectErr(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": code}, "validation_failed")
	if ae.Error.Message != "邀请码已过期" {
		t.Fatalf("错误信息应为邀请码已过期，实际 %s", ae.Error.Message)
	}
}

// 次数上限：max_uses=1 被首个成员用完后，第二个成员拒绝加入。
func TestE17InviteUseLimitRejectsJoin(t *testing.T) {
	inv := e17CreateInvite(t, "editor", 1)
	first, _ := e17RegisterJoin(t, "e17-limit-first", inv.Code)
	defer first.restore(env)

	second := env.registerClient(t, "e17-limit-second", testPassword)
	defer second.restore(env)
	ae := second.expectErr(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": inv.Code}, "validation_failed")
	if ae.Error.Message != "邀请码已达到使用次数上限" {
		t.Fatalf("错误信息应为使用次数上限，实际 %s", ae.Error.Message)
	}
}

// 无效邀请码：拒绝加入。
func TestE17InviteInvalidCodeRejectsJoin(t *testing.T) {
	g := env.registerClient(t, "e17-invalid", testPassword)
	defer g.restore(env)
	ae := g.expectErr(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": "NOTACODE"}, "validation_failed")
	if ae.Error.Message != "邀请码无效" {
		t.Fatalf("错误信息应为邀请码无效，实际 %s", ae.Error.Message)
	}
}

// 最后一名所有者守卫：不能自我降级 / 自我移出 / 离开工作区。
func TestE17LastOwnerGuards(t *testing.T) {
	me := env.me(t)
	self := me.UserID

	env.expectErr(t, "PATCH", "/api/v1/workspaces/current/members/"+self,
		map[string]any{"role": "editor"}, "validation_failed")
	env.expectErr(t, "PATCH", "/api/v1/workspaces/current/members/"+self,
		map[string]any{"remove": true}, "validation_failed")
	env.expectErr(t, "POST", "/api/v1/workspaces/current/leave", nil, "validation_failed")

	var members []memberDTO
	env.mustJSON(t, "GET", "/api/v1/workspaces/current/members", nil, &members)
	owners := 0
	for _, m := range members {
		if m.Role == "owner" && m.Status == "active" {
			owners++
		}
	}
	if owners != 1 {
		t.Fatalf("守卫失败：当前活跃所有者数量 %d，应为 1", owners)
	}
}

// 非所有者（editor）只读成员名单，不能改角色 / 移出 / 建邀请码。
func TestE17NonOwnerCannotManageMembers(t *testing.T) {
	me := env.me(t)
	inv := e17CreateInvite(t, "editor", 10)
	g, _ := e17RegisterJoin(t, "e17-nonowner", inv.Code)

	// 成员名单对 editor 可读。
	var members []memberDTO
	g.mustJSON(t, "GET", "/api/v1/workspaces/current/members", nil, &members)

	// 改所有者角色 / 建邀请码均需所有者权限。
	g.expectErr(t, "PATCH", "/api/v1/workspaces/current/members/"+me.UserID,
		map[string]any{"role": "viewer"}, "forbidden")
	g.expectErr(t, "POST", "/api/v1/workspaces/current/invites",
		map[string]any{"role": "editor", "max_uses": 1, "days": 1}, "forbidden")
	g.restore(env)
}

// 所有权转让：只能转让给活跃成员；自我转让拒绝；成功后新旧所有者角色翻转并写审计；
// 转让后原所有者不再具备成员管理权限。测试结束转回原所有者，避免污染后续用例。
func TestE17TransferOwnershipFlow(t *testing.T) {
	me := env.me(t)
	inv := e17CreateInvite(t, "editor", 10)
	g, guestID := e17RegisterJoin(t, "e17-transfer", inv.Code)

	// 自我转让拒绝。
	env.expectErr(t, "POST", "/api/v1/workspaces/current/transfer",
		map[string]any{"user_id": me.UserID}, "validation_failed")
	// 转让给非成员：目标不在本工作区 → 404。
	env.expectErr(t, "POST", "/api/v1/workspaces/current/transfer",
		map[string]any{"user_id": uuid.NewString()}, "not_found")

	env.mustJSON(t, "POST", "/api/v1/workspaces/current/transfer",
		map[string]any{"user_id": guestID}, nil)

	if role := e17MemberRole(t, guestID); role != "owner" {
		t.Fatalf("受让者应为 owner，实际 %s", role)
	}
	if role := e17MemberRole(t, me.UserID); role != "editor" {
		t.Fatalf("原所有者应降为 editor，实际 %s", role)
	}
	if e17AuditCount(t, "owner_transfer", guestID) == 0 {
		t.Fatal("转让所有权应写 owner_transfer 审计")
	}

	// 原所有者（现为 editor）不能再管理成员。
	env.expectErr(t, "PATCH", "/api/v1/workspaces/current/members/"+guestID,
		map[string]any{"role": "editor"}, "forbidden")

	// 恢复：受让者把所有权转回原所有者，保证后续用例仍为单所有者基线。
	g.use()
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/transfer",
		map[string]any{"user_id": me.UserID}, nil)
	g.restore(env)
	if role := e17MemberRole(t, me.UserID); role != "owner" {
		t.Fatalf("转回后原所有者应为 owner，实际 %s", role)
	}
}

// 审阅退回边界：跨工作区成员 404；非审阅人 editor 403；所有者退回后回 drafting、
// 清空 reviewed_at、轮次不清零，并写 review_return 审计。
func TestE17ReviewReturnIsolationAndPermission(t *testing.T) {
	f := env.accounts(t)
	wk := env.readyWork(t, f.wechat, "E17 退回边界")
	id := wk.ID.String()
	env.mustJSON(t, "PATCH", "/api/v1/works/"+id, map[string]any{"review_required": true}, nil)

	// 未加入本工作区的访客：工作区隔离 404。
	outside := env.registerClient(t, "e17-outside", testPassword)
	outside.expectErr(t, "POST", "/api/v1/works/"+id+"/review/return",
		map[string]any{"note": "越权访问"}, "not_found")
	outside.restore(env)

	// 受邀 editor（非指定审阅人 / 非负责人）：403。
	inv := e17CreateInvite(t, "editor", 10)
	g, _ := e17RegisterJoin(t, "e17-return-editor", inv.Code)
	g.expectErr(t, "POST", "/api/v1/works/"+id+"/review/return",
		map[string]any{"note": "非审阅人退回"}, "forbidden")
	g.restore(env)

	// 所有者退回成功。
	var out struct {
		CommentID string `json:"comment_id"`
	}
	env.mustJSON(t, "POST", "/api/v1/works/"+id+"/review/return",
		map[string]any{"note": "补充来源后重提"}, &out)
	if out.CommentID == "" {
		t.Fatal("退回应返回 comment_id")
	}
	var fresh Work
	env.mustJSON(t, "GET", "/api/v1/works/"+id, nil, &fresh)
	if fresh.Status != "drafting" {
		t.Fatalf("退回后应为 drafting，实际 %s", fresh.Status)
	}
	if fresh.ReviewedAt != nil {
		t.Fatal("退回后 reviewed_at 应为空")
	}
	if fresh.ReviewRound != 1 {
		t.Fatalf("退回不应清零轮次，实际 round=%d", fresh.ReviewRound)
	}
	if e17AuditCount(t, "review_return", id) == 0 {
		t.Fatal("审阅退回应写 review_return 审计")
	}
}
