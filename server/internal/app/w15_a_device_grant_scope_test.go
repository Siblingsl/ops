package app

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5"
)

// W15-A（BE-03 路由权限清单漂移评审；docs/45 §838 工作区隔离）：
// 活动租约查询必须带 workspace_id=$ AND user_id=$，跨工作区/跨用户一律不命中；
// 工具命令入口只接受会话任务内注入的 principal，body 不可指定归属。

// TestW15ADeviceGrantActiveScopeIsolation：loadActiveDeviceGrant 与
// deviceGrantActiveForConversation 按身份过滤，跨工作区不得返回他人租约。
func TestW15ADeviceGrantActiveScopeIsolation(t *testing.T) {
	a := dc03SeedGrant(t, "act")
	b := dc03SeedGrant(t, "act")

	// 正向：本人会话活动租约可命中。
	grantA, err := env.srv.loadActiveDeviceGrant(a.ctx, a.seed.identity, a.convID, a.runID)
	if err != nil {
		t.Fatalf("loadActiveDeviceGrant 本人查询: %v", err)
	}
	if grantA == nil || grantA.ID != a.grantID {
		t.Fatal("本人活动租约未命中")
	}

	// 跨工作区：以 A 身份查 B 的会话，不得返回 B 的租约。
	grantX, err := env.srv.loadActiveDeviceGrant(a.ctx, a.seed.identity, b.convID, b.runID)
	if err != nil {
		t.Fatalf("loadActiveDeviceGrant 跨工作区查询: %v", err)
	}
	if grantX != nil {
		t.Fatalf("跨工作区命中他人租约 %s", grantX.ID)
	}

	// deviceGrantActiveForConversation 同口径。
	var activeB *deviceGrantActive
	txErr := env.srv.withTx(a.ctx, func(tx pgx.Tx) error {
		var err error
		activeB, err = deviceGrantActiveForConversation(a.ctx, tx, a.seed.identity, b.convID, b.runID)
		return err
	})
	if txErr != nil {
		t.Fatalf("deviceGrantActiveForConversation 跨工作区查询: %v", txErr)
	}
	if activeB != nil {
		t.Fatalf("跨工作区命中他人租约 %s", activeB.ID)
	}

	// 反向对照：B 身份查自己会话可命中。
	grantB, err := env.srv.loadActiveDeviceGrant(b.ctx, b.seed.identity, b.convID, b.runID)
	if err != nil {
		t.Fatalf("loadActiveDeviceGrant B 本人查询: %v", err)
	}
	if grantB == nil || grantB.ID != b.grantID {
		t.Fatal("B 本人活动租约未命中")
	}
}

// TestW15ADeviceCommandRejectsMissingPrincipal：/tools/device/commands
// 缺少会话 principal 时拒绝，不能凭 body 会话归属入队。
func TestW15ADeviceCommandRejectsMissingPrincipal(t *testing.T) {
	seed := dc03SeedGrant(t, "observe")
	req := httptest.NewRequest(http.MethodPost, "/api/v1/tools/device/commands",
		bytes.NewReader([]byte(`{"action":"observe","note":"x"}`)))
	// 只注入会话身份，不注入 agent principal（模拟非会话任务内调用）。
	ctx := contextWithIdentity(req.Context(), seed.seed.identity)
	req = req.WithContext(ctx)

	w := httptest.NewRecorder()
	err := env.srv.handleToolDeviceCommand(w, req)
	if err == nil {
		t.Fatal("缺少 principal 应拒绝")
	}
	if apiErr, ok := err.(*APIError); !ok || apiErr.Code != DeviceInvalidArgs {
		t.Fatalf("错误码 = %v, want %s", err, DeviceInvalidArgs)
	}
}

// contextWithIdentity 在测试请求上下文里注入会话身份（与 ctxMember 取值口径一致）。
func contextWithIdentity(ctx context.Context, id *identity) context.Context {
	return context.WithValue(ctx, ctxMember, id)
}
