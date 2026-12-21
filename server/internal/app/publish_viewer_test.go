package app

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// UE-05-3：看板五个写端点（retry/manual/skip/adopt/submit-now）对 viewer 一律 403；
// 授权闸门已由 blockViewerWrites 提供，本用例只补覆盖，不改授权模型。
func TestPublishViewerWriteForbidden(t *testing.T) {
	a := drAccount(t, "xhs", "看板访客测试")
	wk := publishTestWork(t, a, "看板访客作品", 900, 1200, []string{"账号名"})
	task := p2CreateTask(t, a, wk, "xhs", "desktop")

	var inv struct {
		ID   string `json:"id"`
		Code string `json:"code"`
	}
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": "viewer", "max_uses": 3, "days": 7}, &inv)
	viewer := env.registerClient(t, "publish-viewer", testPassword)
	defer viewer.restore(env)
	if st, body := viewer.do("POST", "/api/v1/workspaces/join", map[string]any{"code": inv.Code, "switch": true}); st != 200 {
		t.Fatalf("viewer 加入工作区: %d %s", st, body)
	}
	var me struct {
		CSRF string `json:"csrf_token"`
		Role string `json:"role"`
	}
	viewer.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
	if me.Role != "viewer" {
		t.Fatalf("role = %s，want viewer", me.Role)
	}

	endpoints := []struct {
		name string
		path string
		body map[string]any
	}{
		{"retry", "/api/v1/publish-tasks/" + task.ID.String() + "/retry", map[string]any{}},
		{"manual", "/api/v1/publish-tasks/" + task.ID.String() + "/manual", map[string]any{}},
		{"skip", "/api/v1/publish-tasks/" + task.ID.String() + "/skip", map[string]any{"reason": "跳过原因"}},
		{"adopt", "/api/v1/publish-tasks/" + task.ID.String() + "/adopt", map[string]any{"url": "https://www.xiaohongshu.com/explore/pv", "note": "已发布"}},
		{"submit-now", "/api/v1/publish-tasks/" + task.ID.String() + "/submit-now", map[string]any{}},
	}
	for _, ep := range endpoints {
		st, body := viewer.do("POST", ep.path, ep.body)
		if st != http.StatusForbidden {
			t.Fatalf("viewer %s => %d %s，want 403", ep.name, st, body)
		}
	}

	// 跨工作区/租户访问任务：404（隔离先于授权判断），不泄漏任务存在性。
	other := env.registerClient(t, "publish-tenant-b", testPassword)
	defer other.restore(env)
	st, body := other.do("POST", "/api/v1/publish-tasks/"+task.ID.String()+"/retry", map[string]any{})
	if st != http.StatusNotFound {
		t.Fatalf("跨租户 retry => %d %s，want 404", st, body)
	}
}

// assertNon403 断言 owner/editor 请求没有被 viewer 闸门拦截：状态必须是 409/422（状态机/校验），
// 而不是 403；并回读错误码便于定位。
func assertNon403(t *testing.T, method, path string, body any, headers map[string]string, wantCode string) {
	t.Helper()
	st, b := env.doHeader(method, path, body, headers)
	if st == http.StatusForbidden {
		t.Fatalf("%s %s => 403，不应被 viewer 闸门拦截", method, path)
	}
	if st != http.StatusConflict && st != http.StatusUnprocessableEntity {
		t.Fatalf("%s %s => %d %s，want 409/422", method, path, st, b)
	}
	var ae apiError
	_ = json.Unmarshal(b, &ae)
	if ae.Error.Code != wantCode {
		t.Fatalf("%s %s 错误码 = %s，want %s（%s）", method, path, ae.Error.Code, wantCode, b)
	}
}

// UE-05-3：owner/editor 不被 viewer 闸门拦截；非法操作进入状态机，返回 409/422 而非 403，
// 区分“授权不足”与“状态不允许”。
func TestPublishViewerOwnerEditorPassGuard(t *testing.T) {
	a := drAccount(t, "xhs", "看板编辑状态机")
	wk := publishTestWork(t, a, "看板编辑作品", 900, 1200, []string{"账号名"})
	task := p2CreateTask(t, a, wk, "xhs", "desktop")
	base := "/api/v1/publish-tasks/" + task.ID.String()
	headers := map[string]string{"Idempotency-Key": "viewer-guard-" + uuid.NewString()}

	// retry：submitted 任务回排队不被状态机允许 → 409。
	p2SetTaskState(t, task.ID, "submitted", 1, 0, "desktop")
	assertNon403(t, "POST", base+"/retry", map[string]any{}, headers, "publish_task_state_invalid")

	// skip / manual：已发布终态 → 409 状态机错误，而不是 403。
	p2SetTaskState(t, task.ID, "published", 1, 0, "desktop")
	assertNon403(t, "POST", base+"/skip", map[string]any{"reason": "不再发布"}, headers, "publish_task_state_invalid")
	assertNon403(t, "POST", base+"/manual", map[string]any{}, headers, "publish_task_state_invalid")

	// adopt：另建作品的 ready 任务缺 submitted 里程碑 → 409 里程碑守卫。
	wk2 := publishTestWork(t, a, "看板编辑作品二", 900, 1200, []string{"账号名"})
	task2 := p2CreateTask(t, a, wk2, "xhs", "desktop")
	base2 := "/api/v1/publish-tasks/" + task2.ID.String()
	assertNon403(t, "POST", base2+"/adopt",
		map[string]any{"url": "https://www.xiaohongshu.com/explore/pv2", "note": "已发布"},
		headers, "publish_task_state_invalid")

	// submit-now：xhs 任务一律 409 直接提交不支持（风控红线）。
	assertNon403(t, "POST", base2+"/submit-now", nil, headers, "direct_submit_not_supported")
}
