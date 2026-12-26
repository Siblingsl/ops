package app

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
)

// BW-41 守卫：先覆盖本卡能覆盖的“默认关门控 403 / 无批量入口 / scheduled 拒绝”，
// L3 默认转人工交接与完整定时执行链路由 BW-43（闸门）、BW-46（设置页）、BW-49（发布/定时）补齐；
// 这些后续工单不得绕过 requireWindowFeature/requireWindowExternalPublish 直接读 flag。
func TestAgentWindowFeaturesGuardFailClosedAndScheduledReject(t *testing.T) {
	w := newWindowGovWorkspace(t)
	owner := w.addMember(t, "owner")
	ctx := context.Background()

	// 1. 五开关均不得进入既有 agentFeatureDefaultOn（默认必须关）。
	for _, name := range WindowFeatureNames() {
		if agentFeatureDefaultOn[name] {
			t.Fatalf("窗口开关 %s 不得列入默认开启表", name)
		}
		if !windowAuditKindValid("feature_toggle") {
			t.Fatal("feature_toggle 必须是合法审计 kind")
		}
	}

	// 2. 默认关门控 403 window_feature_disabled（env 空 + DB 无行）。
	err := env.srv.requireWindowFeature(ctx, w.wsID, WindowFeatureBrowserEnabled)
	assertWindowAPIError(t, err, 403, "window_feature_disabled")

	// 3. DB 开启但 env 未放行 → 仍 403。
	t.Setenv(agentWorkbenchFeatureEnv, "")
	setWindowFeatureRow(t, w.wsID, WindowFeatureBrowserEnabled, true, &owner.UserID)
	assertWindowAPIError(t, env.srv.requireWindowFeature(ctx, w.wsID, WindowFeatureBrowserEnabled),
		403, "window_feature_disabled")

	// 4. env + DB 都开 → 放行；取消 context 读取失败 → 仍 403（fail-closed）。
	t.Setenv(agentWorkbenchFeatureEnv, strings.Join(WindowFeatureNames(), ","))
	if err := env.srv.requireWindowFeature(ctx, w.wsID, WindowFeatureBrowserEnabled); err != nil {
		t.Fatalf("两层都开应放行: %v", err)
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	assertWindowAPIError(t, env.srv.requireWindowFeature(canceled, w.wsID, WindowFeatureBrowserEnabled),
		403, "window_feature_disabled")

	// 5. scheduled/routine/background 即使开关 B 已开启也永远拒绝外部发布。
	setWindowFeatureRow(t, w.wsID, WindowFeatureExternalPublish, true, &owner.UserID)
	for _, origin := range []string{"routine", "scheduled", "background", " Routine ", "BACKGROUND"} {
		assertWindowAPIError(t, env.srv.requireWindowExternalPublish(ctx, w.wsID, origin),
			403, "external_publish_scheduled_forbidden")
	}
	if err := env.srv.requireWindowExternalPublish(ctx, w.wsID, "user"); err != nil {
		t.Fatalf("非定时来源且开关 B 开启应放行: %v", err)
	}

	// 6. 开关 B 未开启时，非定时来源也被门控拒绝。
	setWindowFeatureRow(t, w.wsID, WindowFeatureExternalPublish, false, &owner.UserID)
	assertWindowAPIError(t, env.srv.requireWindowExternalPublish(ctx, w.wsID, "user"),
		403, "window_feature_disabled")
}

func TestAgentWindowFeaturesGuardNoBulkEntry(t *testing.T) {
	// 无批量/全选入口：只允许 PUT /agent/window-features/{feature} 单开关； reject unknown/"all"/"*"。
	for _, bad := range []string{"all", "*", "ALL", "__all__", "agent_window_batch_approve,agent_window_browser_enabled"} {
		if WindowFeatureValid(bad) {
			t.Fatalf("WindowFeatureValid(%q) 必须为 false（不得接受批量/通配名）", bad)
		}
	}
	src, err := os.ReadFile("agent_window_features.go")
	if err != nil {
		t.Fatalf("read agent_window_features.go: %v", err)
	}
	text := string(src)
	for _, want := range []string{
		"PUT /agent/window-features/{feature}",
		`chi.URLParam(r, "feature")`,
		"func (s *Server) handleAgentWindowFeatureUpdate",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("agent_window_features.go 缺少单开关来源标记 %q", want)
		}
	}
	for _, forbidden := range []string{
		"/agent/window-features/all",
		"/agent/window-features/bulk",
		"handleAgentWindowFeaturesBulk",
		"handleAgentWindowFeatureBatch",
		"r.Put(",
		"r.Post(",
	} {
		if strings.Contains(text, forbidden) {
			t.Fatalf("agent_window_features.go 不得出现 %q（无批量入口；路由由 BW-52 注册）", forbidden)
		}
	}
	if strings.Contains(text, "windowFeatureCache") {
		t.Fatal("不得引入跨请求开关缓存（关闭必须立即生效）")
	}
}

func assertWindowAPIError(t *testing.T, err error, wantStatus int, wantCode string) {
	t.Helper()
	if err == nil {
		t.Fatalf("期望错误 %d/%s，实际 nil", wantStatus, wantCode)
	}
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("期望 *APIError，实际 %T: %v", err, err)
	}
	if apiErr.Status != wantStatus || apiErr.Code != wantCode {
		t.Fatalf("错误 = %d/%s，期望 %d/%s", apiErr.Status, apiErr.Code, wantStatus, wantCode)
	}
}
