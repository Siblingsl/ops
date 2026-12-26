package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// ---- BW-41 共享测试夹具（窗口治理：隔离工作区 + 成员 + 窗口 + handler 直调） ----

type windowGovWorkspace struct {
	wsID    uuid.UUID
	userIDs []uuid.UUID
}

// newWindowGovWorkspace 创建隔离工作区（清理时先删工作区级联治理/窗口数据，再删测试用户）。
func newWindowGovWorkspace(t *testing.T) *windowGovWorkspace {
	t.Helper()
	ctx := context.Background()
	var wsID uuid.UUID
	if err := env.srv.db.QueryRow(ctx,
		`INSERT INTO workspace (name) VALUES ($1) RETURNING id`,
		"wg-"+uuid.NewString()[:8]).Scan(&wsID); err != nil {
		t.Fatalf("insert workspace: %v", err)
	}
	w := &windowGovWorkspace{wsID: wsID}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM workspace WHERE id=$1`, w.wsID)
		for _, uid := range w.userIDs {
			_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM app_user WHERE id=$1`, uid)
		}
	})
	return w
}

func (w *windowGovWorkspace) newUser(t *testing.T) uuid.UUID {
	t.Helper()
	var uid uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"wg-"+uuid.NewString()[:12]).Scan(&uid); err != nil {
		t.Fatalf("insert app_user: %v", err)
	}
	w.userIDs = append(w.userIDs, uid)
	return uid
}

// addMember 在隔离工作区加入一名活跃成员，返回带 SessionID 的身份。
func (w *windowGovWorkspace) addMember(t *testing.T, role string) *identity {
	t.Helper()
	uid := w.newUser(t)
	if _, err := env.srv.db.Exec(context.Background(),
		`INSERT INTO workspace_member (workspace_id, user_id, role, status) VALUES ($1,$2,$3,'active')`,
		w.wsID, uid, role); err != nil {
		t.Fatalf("insert workspace_member %s: %v", role, err)
	}
	return &identity{
		UserID: uid, SessionID: uuid.New(), WorkspaceID: w.wsID,
		Role: role, Username: "wg-" + role,
	}
}

// addNonMember 创建工作区外身份（不属于该工作区，用于 404 越权校验）。
func (w *windowGovWorkspace) addNonMember(t *testing.T) *identity {
	t.Helper()
	uid := w.newUser(t)
	return &identity{UserID: uid, SessionID: uuid.New(), WorkspaceID: w.wsID, Role: "editor"}
}

func (w *windowGovWorkspace) addWindow(t *testing.T, userID uuid.UUID, name string) uuid.UUID {
	t.Helper()
	var windowID uuid.UUID
	err := env.srv.db.QueryRow(context.Background(), `
		INSERT INTO agent_window (workspace_id, user_id, name, ordinal)
		SELECT $1, $2, $3, COALESCE((SELECT max(ordinal)+1 FROM agent_window
		                               WHERE workspace_id=$1 AND user_id=$2), 1)
		RETURNING id`, w.wsID, userID, name).Scan(&windowID)
	if err != nil {
		t.Fatalf("insert agent_window: %v", err)
	}
	return windowID
}

func setWindowFeatureRow(t *testing.T, wsID uuid.UUID, feature string, enabled bool, updatedBy *uuid.UUID) {
	t.Helper()
	var ub any
	if updatedBy != nil {
		ub = *updatedBy
	}
	if _, err := env.srv.db.Exec(context.Background(), `
		INSERT INTO agent_window_feature (workspace_id, feature, enabled, updated_by, updated_at)
		VALUES ($1,$2,$3,$4,now())
		ON CONFLICT (workspace_id, feature)
		DO UPDATE SET enabled=EXCLUDED.enabled, updated_by=EXCLUDED.updated_by, updated_at=now()`,
		wsID, feature, enabled, ub); err != nil {
		t.Fatalf("set feature row %s=%v: %v", feature, enabled, err)
	}
}

func windowGovBody(body any) io.Reader {
	if body == nil {
		return nil
	}
	if raw, ok := body.([]byte); ok {
		return bytes.NewReader(raw)
	}
	b, _ := json.Marshal(body)
	return bytes.NewReader(b)
}

func callWindowGovHandler(t *testing.T, h handlerFunc, id *identity, method, path string, body any,
	params map[string]string) (int, []byte) {
	t.Helper()
	req := httptest.NewRequest(method, path, windowGovBody(body))
	routeCtx := chi.NewRouteContext()
	for k, v := range params {
		routeCtx.URLParams.Add(k, v)
	}
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, routeCtx))
	if id != nil {
		req = req.WithContext(context.WithValue(req.Context(), ctxMember, id))
	}
	rec := httptest.NewRecorder()
	env.srv.h(h)(rec, req)
	return rec.Code, rec.Body.Bytes()
}

func windowGovErrorCode(t *testing.T, body []byte) string {
	t.Helper()
	var payload struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode error body: %v / %s", err, body)
	}
	return payload.Error.Code
}

func windowGovDecodeMap(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode json body: %v / %s", err, body)
	}
	return m
}

// ---- 用例 1：默认全关 + fail-closed（env / DB 无行 / DB 错 / 超时） ----

func TestAgentWindowFeaturesDefaultClosedAndFailClosed(t *testing.T) {
	w := newWindowGovWorkspace(t)
	owner := w.addMember(t, "owner")
	ctx := context.Background()

	// 1. 五个 flag 默认全部关：env 未配置 + DB 无行。
	t.Setenv(agentWorkbenchFeatureEnv, "")
	for _, name := range WindowFeatureNames() {
		on, err := env.srv.agentFeatureEnabled(ctx, w.wsID, name)
		if err != nil || on {
			t.Fatalf("默认开关 %s: on=%v err=%v，want false/nil", name, on, err)
		}
	}

	// 2. env 未含（即使 DB 行 enabled=true）仍是 false。
	setWindowFeatureRow(t, w.wsID, WindowFeatureBrowserEnabled, true, &owner.UserID)
	on, err := env.srv.agentFeatureEnabled(ctx, w.wsID, WindowFeatureBrowserEnabled)
	if err != nil || on {
		t.Fatalf("env 未放行时 DB=true 必须仍为 false: on=%v err=%v", on, err)
	}

	// 3. env allowlist 含该开关，但 DB 无行 → false。
	t.Setenv(agentWorkbenchFeatureEnv, strings.Join(WindowFeatureNames(), ","))
	on, err = env.srv.agentFeatureEnabled(ctx, w.wsID, WindowFeatureBatchApprove)
	if err != nil || on {
		t.Fatalf("DB 无行时必须 false: on=%v err=%v", on, err)
	}

	// 4. 两层都为开 → true；随后立即把 DB 置 false，下一次读取立刻 false（不缓存跨请求）。
	on, err = env.srv.agentFeatureEnabled(ctx, w.wsID, WindowFeatureBrowserEnabled)
	if err != nil || !on {
		t.Fatalf("env+DB 都开时应为 true: on=%v err=%v", on, err)
	}
	setWindowFeatureRow(t, w.wsID, WindowFeatureBrowserEnabled, false, &owner.UserID)
	on, err = env.srv.agentFeatureEnabled(ctx, w.wsID, WindowFeatureBrowserEnabled)
	if err != nil || on {
		t.Fatalf("DB 关闭后必须立即 false（不得跨请求缓存）: on=%v err=%v", on, err)
	}

	// 5. 超时/取消的 context：false + err（调用方按关闭处理）。
	setWindowFeatureRow(t, w.wsID, WindowFeatureBrowserEnabled, true, &owner.UserID)
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	on, err = env.srv.agentFeatureEnabled(canceled, w.wsID, WindowFeatureBrowserEnabled)
	if on || err == nil {
		t.Fatalf("context 取消必须 fail-closed: on=%v err=%v", on, err)
	}

	// 6. 未知名字：false + err；空 workspace：false + err；nil db：false + err。
	if on, err := env.srv.agentFeatureEnabled(ctx, w.wsID, "unknown_feature"); on || err == nil {
		t.Fatalf("未知 flag 必须报错: on=%v err=%v", on, err)
	}
	if on, err := env.srv.agentFeatureEnabled(ctx, uuid.Nil, WindowFeatureBrowserEnabled); on || err == nil {
		t.Fatalf("空 workspace 必须报错: on=%v err=%v", on, err)
	}
	noDB := &Server{}
	if on, err := noDB.agentFeatureEnabled(ctx, w.wsID, WindowFeatureBrowserEnabled); on || err == nil {
		t.Fatalf("无 DB 必须 fail-closed: on=%v err=%v", on, err)
	}

	// 7. 汇总读取失败时返回全 false + err；汇总读取成功只含 env+DB 都为开的项。
	states, _, _, err := env.srv.windowFeaturesForWorkspace(canceled, w.wsID)
	if err == nil {
		t.Fatal("汇总读取在取消 context 下应返回错误")
	}
	for _, name := range WindowFeatureNames() {
		if states[name] {
			t.Fatalf("汇总读取失败时 %s 必须为 false", name)
		}
	}
	states, _, _, err = env.srv.windowFeaturesForWorkspace(ctx, w.wsID)
	if err != nil {
		t.Fatalf("汇总读取: %v", err)
	}
	if !states[WindowFeatureBrowserEnabled] {
		t.Fatal("汇总读取应返回 browser_enabled=true")
	}
	for _, name := range WindowFeatureNames() {
		if name != WindowFeatureBrowserEnabled && states[name] {
			t.Fatalf("未开启的 %s 不应为 true", name)
		}
	}
}

// ---- 用例 2：GET 投影（普通成员只读无审计；owner 含最近 20 条审计；越权 404） ----

func TestAgentWindowFeaturesGetProjectionAndRoles(t *testing.T) {
	w := newWindowGovWorkspace(t)
	owner := w.addMember(t, "owner")
	editor := w.addMember(t, "editor")
	viewer := w.addMember(t, "viewer")
	nonMember := w.addNonMember(t)
	t.Setenv(agentWorkbenchFeatureEnv, strings.Join(WindowFeatureNames(), ","))
	setWindowFeatureRow(t, w.wsID, WindowFeatureBrowserEnabled, true, &owner.UserID)

	// 先写一条审计，验证 owner 的 recent_audits 能拿到、普通成员拿不到。
	if err := env.srv.writeWindowAudit(context.Background(), nil, windowAuditEntry{
		WorkspaceID: w.wsID, UserID: &owner.UserID, Kind: "feature_toggle",
		Detail: map[string]any{"feature": WindowFeatureBrowserEnabled, "enabled": true, "prev": false},
	}); err != nil {
		t.Fatalf("seed audit: %v", err)
	}

	// owner：可管理、含 recent_audits、含 env_allowlist。
	st, body := callWindowGovHandler(t, env.srv.handleAgentWindowFeaturesList, owner,
		http.MethodGet, "/api/v1/agent/window-features", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("owner GET status=%d body=%s", st, body)
	}
	m := windowGovDecodeMap(t, body)
	if m["can_manage"] != true || m["role"] != "owner" {
		t.Fatalf("owner 投影缺少角色/管理标记: %s", body)
	}
	if m["env_blocked"] != false {
		t.Fatalf("env 放行时 env_blocked 应为 false: %s", body)
	}
	features, _ := m["features"].(map[string]any)
	if features[WindowFeatureBrowserEnabled] != true || features[WindowFeatureBatchApprove] != false {
		t.Fatalf("features 投影不正确: %s", body)
	}
	audits, ok := m["recent_audits"].([]any)
	if !ok || len(audits) != 1 {
		t.Fatalf("owner 应拿到 recent_audits 1 条: %s", body)
	}
	if _, has := m["env_allowlist"].(map[string]any); !has {
		t.Fatalf("应返回 env_allowlist 便于前端区分两层开关: %s", body)
	}

	// viewer：只读投影，can_manage=false，且响应中不得出现 recent_audits 字段。
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeaturesList, viewer,
		http.MethodGet, "/api/v1/agent/window-features", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("viewer GET status=%d body=%s", st, body)
	}
	m = windowGovDecodeMap(t, body)
	if m["can_manage"] != false {
		t.Fatalf("viewer can_manage 必须 false: %s", body)
	}
	if _, exists := m["recent_audits"]; exists {
		t.Fatalf("普通成员响应不得包含 recent_audits: %s", body)
	}
	if features, _ := m["features"].(map[string]any); features[WindowFeatureBrowserEnabled] != true {
		t.Fatalf("普通成员应看到只读开关状态: %s", body)
	}

	// editor 同样只读（不能管理开关），且不暴露审计。
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeaturesList, editor,
		http.MethodGet, "/api/v1/agent/window-features", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("editor GET status=%d body=%s", st, body)
	}
	m = windowGovDecodeMap(t, body)
	if m["can_manage"] != false {
		t.Fatalf("editor can_manage 必须 false: %s", body)
	}
	if _, exists := m["recent_audits"]; exists {
		t.Fatalf("editor 响应不得包含 recent_audits: %s", body)
	}

	// 非成员：统一 404；未登录：401。
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeaturesList, nonMember,
		http.MethodGet, "/api/v1/agent/window-features", nil, nil)
	if st != http.StatusNotFound || windowGovErrorCode(t, body) != "not_found" {
		t.Fatalf("非成员应 404 not_found: %d %s", st, body)
	}
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeaturesList, nil,
		http.MethodGet, "/api/v1/agent/window-features", nil, nil)
	if st != http.StatusUnauthorized || windowGovErrorCode(t, body) != "unauthenticated" {
		t.Fatalf("未登录应 401 unauthenticated: %d %s", st, body)
	}

	// env 未放行：env_blocked=true，五个 features 全 false（即使 DB 有 true 行）。
	t.Setenv(agentWorkbenchFeatureEnv, "")
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeaturesList, owner,
		http.MethodGet, "/api/v1/agent/window-features", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("owner GET(env blocked) status=%d body=%s", st, body)
	}
	m = windowGovDecodeMap(t, body)
	if m["env_blocked"] != true {
		t.Fatalf("env 未放行必须 env_blocked=true: %s", body)
	}
	for _, v := range m["features"].(map[string]any) {
		if v != false {
			t.Fatalf("env 未放行时 features 必须全 false: %s", body)
		}
	}
}

// ---- 用例 3：PUT 权限 / confirm / acknowledge / 未知 flag / 审计 / 关闭立即生效 ----

func TestAgentWindowFeaturesPutPermissionsAndAudit(t *testing.T) {
	w := newWindowGovWorkspace(t)
	owner := w.addMember(t, "owner")
	editor := w.addMember(t, "editor")
	viewer := w.addMember(t, "viewer")
	t.Setenv(agentWorkbenchFeatureEnv, strings.Join(WindowFeatureNames(), ","))
	ctx := context.Background()

	bodyOK := map[string]any{"enabled": true, "confirm": true, "acknowledge": true}
	putPath := "/api/v1/agent/window-features/" + WindowFeatureBrowserEnabled
	params := map[string]string{"feature": WindowFeatureBrowserEnabled}

	// 1. 非 owner/admin（editor、viewer）一律 403 window_role_forbidden，且不写库。
	for _, id := range []*identity{editor, viewer} {
		st, body := callWindowGovHandler(t, env.srv.handleAgentWindowFeatureUpdate, id,
			http.MethodPut, putPath, bodyOK, params)
		if st != http.StatusForbidden || windowGovErrorCode(t, body) != "window_role_forbidden" {
			t.Fatalf("非 owner PUT 应 403 window_role_forbidden: %d %s", st, body)
		}
	}
	var n int
	if err := env.srv.db.QueryRow(ctx, `SELECT count(*) FROM agent_window_feature WHERE workspace_id=$1`, w.wsID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("被拒绝的 PUT 不得写库，got %d rows", n)
	}

	// 2. 未知 flag → 404。
	st, body := callWindowGovHandler(t, env.srv.handleAgentWindowFeatureUpdate, owner,
		http.MethodPut, "/api/v1/agent/window-features/bogus_flag", bodyOK, map[string]string{"feature": "bogus_flag"})
	if st != http.StatusNotFound || windowGovErrorCode(t, body) != "window_feature_not_found" {
		t.Fatalf("未知 flag 应 404 window_feature_not_found: %d %s", st, body)
	}

	// 3. confirm/acknowledge/enabled 缺任一 → 400；坏 JSON → 400。
	badBodies := []struct {
		label string
		body  any
	}{
		{"missing confirm", map[string]any{"enabled": true, "acknowledge": true}},
		{"confirm false", map[string]any{"enabled": true, "confirm": false, "acknowledge": true}},
		{"missing acknowledge", map[string]any{"enabled": true, "confirm": true}},
		{"missing enabled", map[string]any{"confirm": true, "acknowledge": true}},
		{"bad json", []byte(`{"enabled":true,`)},
		{"duplicate key", []byte(`{"enabled":true,"enabled":false,"confirm":true,"acknowledge":true}`)},
	}
	for _, tc := range badBodies {
		st, body := callWindowGovHandler(t, env.srv.handleAgentWindowFeatureUpdate, owner,
			http.MethodPut, putPath, tc.body, params)
		if st != http.StatusBadRequest || windowGovErrorCode(t, body) != "window_params_invalid" {
			t.Fatalf("%s 应 400 window_params_invalid: %d %s", tc.label, st, body)
		}
	}

	// 4. 成功开启：prev=false、effective=true、写审计 feature_toggle 且立即生效。
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeatureUpdate, owner,
		http.MethodPut, putPath, bodyOK, params)
	if st != http.StatusOK {
		t.Fatalf("owner PUT status=%d body=%s", st, body)
	}
	m := windowGovDecodeMap(t, body)
	if m["enabled"] != true || m["effective"] != true || m["prev"] != false {
		t.Fatalf("开启响应不正确: %s", body)
	}
	if on, err := env.srv.agentFeatureEnabled(ctx, w.wsID, WindowFeatureBrowserEnabled); err != nil || !on {
		t.Fatalf("PUT 后应立即可读为 true: on=%v err=%v", on, err)
	}
	var updatedBy uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT updated_by FROM agent_window_feature WHERE workspace_id=$1 AND feature=$2`,
		w.wsID, WindowFeatureBrowserEnabled).Scan(&updatedBy); err != nil || updatedBy != owner.UserID {
		t.Fatalf("updated_by=%v err=%v want %v", updatedBy, err, owner.UserID)
	}
	var (
		auditID     int64
		auditUser   uuid.UUID
		auditDetail []byte
	)
	if err := env.srv.db.QueryRow(ctx, `
		SELECT id, user_id, detail FROM agent_window_audit
		 WHERE workspace_id=$1 AND kind='feature_toggle' ORDER BY id DESC LIMIT 1`, w.wsID).
		Scan(&auditID, &auditUser, &auditDetail); err != nil {
		t.Fatalf("读取 feature_toggle 审计: %v", err)
	}
	if auditUser != owner.UserID {
		t.Fatalf("审计 user_id=%v want %v", auditUser, owner.UserID)
	}
	detail := windowGovDecodeMap(t, auditDetail)
	if detail["feature"] != WindowFeatureBrowserEnabled || detail["enabled"] != true || detail["prev"] != false {
		t.Fatalf("审计 detail 应为 {feature,enabled,prev}: %s", auditDetail)
	}

	// 5. 再关闭：prev=true，生效值立即为 false，审计新增一条且 prev=true。
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeatureUpdate, owner,
		http.MethodPut, putPath, map[string]any{"enabled": false, "confirm": true, "acknowledge": true}, params)
	if st != http.StatusOK {
		t.Fatalf("owner PUT off status=%d body=%s", st, body)
	}
	m = windowGovDecodeMap(t, body)
	if m["enabled"] != false || m["effective"] != false || m["prev"] != true {
		t.Fatalf("关闭响应不正确: %s", body)
	}
	if on, err := env.srv.agentFeatureEnabled(ctx, w.wsID, WindowFeatureBrowserEnabled); err != nil || on {
		t.Fatalf("关闭后应立即可读为 false: on=%v err=%v", on, err)
	}
	if err := env.srv.db.QueryRow(ctx, `
		SELECT detail FROM agent_window_audit
		 WHERE workspace_id=$1 AND kind='feature_toggle' ORDER BY id DESC LIMIT 1`, w.wsID).
		Scan(&auditDetail); err != nil {
		t.Fatalf("读取第二条审计: %v", err)
	}
	detail = windowGovDecodeMap(t, auditDetail)
	if detail["prev"] != true || detail["enabled"] != false {
		t.Fatalf("关闭审计 detail 不正确: %s", auditDetail)
	}

	// 6. 关闭开关 A 同步撤销未撤销的会话信任。
	batchPath := "/api/v1/agent/window-features/" + WindowFeatureBatchApprove
	batchParams := map[string]string{"feature": WindowFeatureBatchApprove}
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeatureUpdate, owner,
		http.MethodPut, batchPath, bodyOK, batchParams)
	if st != http.StatusOK {
		t.Fatalf("开启开关 A status=%d body=%s", st, body)
	}
	windowID := w.addWindow(t, owner.UserID, "开关 A 窗口")
	var trustID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `
		INSERT INTO agent_window_trust (workspace_id, user_id, conversation_id, window_id, action_scope, expires_at)
		VALUES ($1,$2,$3,$4,'same_class_window_actions',now()+interval '15 minutes')
		RETURNING id`, w.wsID, owner.UserID, uuid.New(), windowID).Scan(&trustID); err != nil {
		t.Fatalf("insert trust: %v", err)
	}
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeatureUpdate, owner,
		http.MethodPut, batchPath, map[string]any{"enabled": false, "confirm": true, "acknowledge": true}, batchParams)
	if st != http.StatusOK {
		t.Fatalf("关闭开关 A status=%d body=%s", st, body)
	}
	var revokedAt *time.Time
	if err := env.srv.db.QueryRow(ctx, `SELECT revoked_at FROM agent_window_trust WHERE id=$1`, trustID).Scan(&revokedAt); err != nil {
		t.Fatal(err)
	}
	if revokedAt == nil {
		t.Fatal("关闭开关 A 后未撤销的会话信任必须立即写入 revoked_at")
	}

	// 7. env 未放行时 PUT 可写工作区偏好，但 effective=false、env_blocked=true，读取仍全关。
	t.Setenv(agentWorkbenchFeatureEnv, "")
	st, body = callWindowGovHandler(t, env.srv.handleAgentWindowFeatureUpdate, owner,
		http.MethodPut, putPath, bodyOK, params)
	if st != http.StatusOK {
		t.Fatalf("env blocked PUT status=%d body=%s", st, body)
	}
	m = windowGovDecodeMap(t, body)
	if m["enabled"] != true || m["effective"] != false || m["env_blocked"] != true {
		t.Fatalf("env blocked 时 PUT 响应应 enabled=true/effective=false/env_blocked=true: %s", body)
	}
	if on, err := env.srv.agentFeatureEnabled(ctx, w.wsID, WindowFeatureBrowserEnabled); err != nil || on {
		t.Fatalf("env blocked 时生效值必须 false: on=%v err=%v", on, err)
	}
}
