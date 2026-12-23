package app

import (
	"testing"

	"github.com/google/uuid"
)

// E-12（RC-22 解冻）：电脑控制路由的代访问（AdminOverride）权限守卫负例。
//
// 分层事实（agent_computer.go / agent.go）：
//  1. 路由先经 agentAccess：代访问身份一律 403 agent_disabled（“代访问期间不能使用智能体”），
//     因此不会进入处理器内的 computerGuard。
//  2. computerGuard 内的 AdminOverride / viewer 分支属纵深防御，HTTP 路径不可直达；
//     viewer 403、硬禁区、前台互斥、generation CAS、设备确认等可达负例由既有 W17 测试覆盖。
//
// 本用例只锁定“代访问身份碰不到任何电脑控制路由”这一可观测契约，不伪造 computerGuard 直达分支。

func TestW17ComputerGuardAdminOverrideDenied(t *testing.T) {
	// 基线恢复 owner 会话；测试结束后还原，避免污染同包后续用例。
	if st, body := env.do("POST", "/api/v1/auth/login", map[string]string{"username": "owner", "password": testPassword}); st != 200 {
		t.Fatalf("恢复 owner 会话失败：%d %s", st, body)
	}
	env.csrf = env.me(t).CSRF

	ws := env.me(t).Workspace.ID

	t.Cleanup(func() {
		if st, body := env.do("POST", "/api/v1/admin/workspaces/exit", map[string]any{}); st != 200 {
			t.Logf("退出代访问失败：%d %s", st, body)
		}
		if st, body := env.do("POST", "/api/v1/auth/login", map[string]string{"username": "owner", "password": testPassword}); st != 200 {
			t.Fatalf("恢复 owner 会话失败：%d %s", st, body)
		}
		env.csrf = env.me(t).CSRF
	})

	// 登录永久超管并进入当前工作区，使身份带 AdminOverride（与 TestAG03AdminOverrideGate 同一入口）。
	if st, body := env.do("POST", "/api/v1/auth/login", map[string]string{"username": "skyeder", "password": testAdminPassword}); st != 200 {
		t.Fatalf("登录超管失败：%d %s", st, body)
	}
	env.csrf = env.me(t).CSRF
	env.mustJSON(t, "POST", "/api/v1/admin/workspaces/"+ws+"/enter", map[string]any{}, nil)
	env.csrf = env.me(t).CSRF

	convID := uuid.NewString()
	grantID := uuid.NewString()

	// 创建前台租约：代访问在上层 agentAccess 即被拒，不进入功能开关 / 归属校验。
	env.expectErr(t, "POST", "/api/v1/agent/conversations/"+convID+"/computer-grants", map[string]any{
		"target_handle": "hwnd:1", "target_summary": "记事本", "scope": "observe", "request_id": uuid.NewString(),
	}, "agent_disabled")

	// 列表查询：同样在上层被拒，不泄露他人租约存在性。
	env.expectErr(t, "GET", "/api/v1/agent/computer-grants?conversation_id="+convID, map[string]any{}, "agent_disabled")

	// 设备确认：代访问拒绝，不产生待确认转正路径。
	env.expectErr(t, "POST", "/api/v1/agent/computer/grants/"+grantID+"/device-ack", map[string]any{
		"generation": 1,
	}, "agent_disabled")
}
