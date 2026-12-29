package app

// AI-10（docs/53 §4.10；docs/52 §4.6 第 2/3 条、§4.8、§5.2 A05、§5.4；Q3=A/Q10=A/Q9=A/Q2=A，D-279）：
// PUT/GET /desktop/routes 增量覆盖契约。
//
// 锁定语义：
//  1. Q3=A：非空 PUT 只 upsert 载荷中出现的 task_type；未写到的已有行不删、不改值；
//  2. Q10=A：routes:[]（裸数组或对象体）是显式“清空全部覆盖”，合法；
//     同时保留旧安全约束——非空首次映射（载荷与库内均无 default）仍拒绝，
//     并提供可选 require_default=true 恢复“载荷必须自带 default”的旧严格校验；
//  3. 显式 disabled 可保存且不得携带模型；未知/别名/外部 task、重复、非法位置、
//     embedding 指向 desktop、主备模型归属/配对、expected_revision 冲突等错误语义不退化；
//  4. 旧客户端裸数组全量 65/68 行请求仍成功；旧全量 disabled 行不被清理或改写；
//  5. GET 旧字段 routes/policy_revision 与全部行（含 disabled、revision）形状不变。
//
// 本文件只覆盖 GET/PUT 契约；“未写行运行时回落服务器”的解析层归 AI-11，不在此实现。

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// ai10RouteEnv 是 PUT/GET /desktop/routes 契约测试的最小设备上下文。
type ai10RouteEnv struct {
	t           *testing.T
	ctx         context.Context
	userID      uuid.UUID
	workspaceID uuid.UUID
	sessionID   uuid.UUID
	deviceID    uuid.UUID
	publicKey   ed25519.PublicKey
	privateKey  ed25519.PrivateKey
	providerID  uuid.UUID
}

func ai10NewRouteEnv(t *testing.T) *ai10RouteEnv {
	t.Helper()
	ctx := context.Background()
	userID, workspaceID, sessionID, deviceID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	e := &ai10RouteEnv{
		t: t, ctx: ctx, userID: userID, workspaceID: workspaceID, sessionID: sessionID,
		deviceID: deviceID, publicKey: publicKey, privateKey: privateKey, providerID: uuid.New(),
	}
	mustExec := func(query string, args ...any) {
		t.Helper()
		if _, err := env.srv.db.Exec(ctx, query, args...); err != nil {
			t.Fatalf("夹具写入失败 [%s]: %v", query, err)
		}
	}
	username := "ai10_route_" + userID.String()
	mustExec(`INSERT INTO app_user (id,username,password_hash) VALUES ($1,$2,'test')`, userID, username)
	mustExec(`INSERT INTO workspace (id,name,created_by_user_id) VALUES ($1,'ai10 routes',$2)`, workspaceID, userID)
	mustExec(`INSERT INTO workspace_member (workspace_id,user_id,role,status) VALUES ($1,$2,'owner','active')`,
		workspaceID, userID)
	tokenHash := make([]byte, 32)
	if _, err := rand.Read(tokenHash); err != nil {
		t.Fatal(err)
	}
	mustExec(`INSERT INTO session (id,user_id,current_workspace_id,token_hash,expires_at)
		VALUES ($1,$2,$3,$4,$5)`, sessionID, userID, workspaceID, tokenHash, time.Now().Add(time.Hour))
	mustExec(`INSERT INTO desktop_device (id,user_id,public_key,name,platform)
		VALUES ($1,$2,$3,'ai10','windows-x64')`, deviceID, userID, publicKey)
	mustExec(`INSERT INTO desktop_ai_policy (workspace_id,enabled,authorization_revision) VALUES ($1,true,1)`, workspaceID)
	// 合法的服务器供应商：server 位置校验只要求归属/状态/模型数组，不需要能力自检。
	mustExec(`INSERT INTO model_provider
		(id,workspace_id,name,base_url,api_key_enc,models,execution_location,status)
		VALUES ($1,$2,'ai10-server','http://127.0.0.1:9/v1','enc-test',$3,'server','active')`,
		e.providerID, workspaceID, []string{"srv-model"})
	withDesktopAIEnabled(t, true)
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = env.srv.db.Exec(bg, `DELETE FROM desktop_route WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3`,
			workspaceID, userID, deviceID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM desktop_route_state WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3`,
			workspaceID, userID, deviceID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM model_provider WHERE workspace_id=$1`, workspaceID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM desktop_ai_policy WHERE workspace_id=$1`, workspaceID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM desktop_device WHERE id=$1`, deviceID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM session WHERE id=$1`, sessionID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM workspace_member WHERE workspace_id=$1`, workspaceID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM workspace WHERE id=$1`, workspaceID)
		_, _ = env.srv.db.Exec(bg, `DELETE FROM app_user WHERE id=$1`, userID)
		env.srv.desktop.mu.Lock()
		for id, c := range env.srv.desktop.challenges {
			if c.DeviceID == deviceID {
				delete(env.srv.desktop.challenges, id)
			}
		}
		env.srv.desktop.mu.Unlock()
	})
	return e
}

func (e *ai10RouteEnv) identity() *identity {
	return &identity{
		UserID: e.userID, SessionID: e.sessionID, WorkspaceID: e.workspaceID, Role: "owner",
	}
}

func (e *ai10RouteEnv) seedRevision(revision int64) {
	e.t.Helper()
	if _, err := env.srv.db.Exec(e.ctx, `INSERT INTO desktop_route_state (workspace_id,user_id,device_id,revision)
		VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id,user_id,device_id)
		DO UPDATE SET revision=EXCLUDED.revision`, e.workspaceID, e.userID, e.deviceID, revision); err != nil {
		e.t.Fatal(err)
	}
}

func (e *ai10RouteEnv) seedDisabledRoute(taskType string) {
	e.t.Helper()
	if _, err := env.srv.db.Exec(e.ctx, `INSERT INTO desktop_route
		(workspace_id,user_id,device_id,task_type,execution_location,provider_id,model,fallback_provider_id,fallback_model)
		VALUES ($1,$2,$3,$4,'disabled',NULL,'',NULL,'')`,
		e.workspaceID, e.userID, e.deviceID, taskType); err != nil {
		e.t.Fatal(err)
	}
}

func (e *ai10RouteEnv) routeRows() []desktopRouteInput {
	e.t.Helper()
	rows, err := env.srv.db.Query(e.ctx, `SELECT task_type, execution_location, provider_id, model, fallback_provider_id, fallback_model
		FROM desktop_route WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3 ORDER BY task_type`,
		e.workspaceID, e.userID, e.deviceID)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	out := []desktopRouteInput{}
	for rows.Next() {
		var rt desktopRouteInput
		if err := rows.Scan(&rt.TaskType, &rt.ExecutionLocation, &rt.ProviderID, &rt.Model,
			&rt.FallbackProviderID, &rt.FallbackModel); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, rt)
	}
	if err := rows.Err(); err != nil {
		e.t.Fatal(err)
	}
	return out
}

func (e *ai10RouteEnv) routeMap() map[string]desktopRouteInput {
	out := map[string]desktopRouteInput{}
	for _, rt := range e.routeRows() {
		out[rt.TaskType] = rt
	}
	return out
}

// putRoutes 构造带 proof 的真实 PUT 请求并直接调用 handler；revision 为 X-OPS-Desktop-Policy。
func (e *ai10RouteEnv) putRoutes(body []byte, revision string) (*httptest.ResponseRecorder, error) {
	e.t.Helper()
	challenge := desktopChallenge{
		ID: uuid.New(), Nonce: []byte("ai10-route-contract"), UserID: e.userID, SessionID: e.sessionID,
		WorkspaceID: e.workspaceID, DeviceID: e.deviceID, Operation: "routes.update",
		Method: http.MethodPut, Path: "/api/v1/desktop/routes", BodyHash: sha256.Sum256(body),
		PublicKey: e.publicKey, ExpiresAt: time.Now().Add(time.Minute),
	}
	env.srv.desktop.mu.Lock()
	env.srv.desktop.challenges[challenge.ID] = challenge
	env.srv.desktop.mu.Unlock()
	e.t.Cleanup(func() {
		env.srv.desktop.mu.Lock()
		delete(env.srv.desktop.challenges, challenge.ID)
		env.srv.desktop.mu.Unlock()
	})
	req := httptest.NewRequest(http.MethodPut, challenge.Path, bytes.NewReader(body))
	req = req.WithContext(context.WithValue(e.ctx, ctxMember, e.identity()))
	req.Header.Set("X-OPS-Desktop-Device", e.deviceID.String())
	req.Header.Set("X-OPS-Desktop-Challenge", challenge.ID.String())
	req.Header.Set("X-OPS-Desktop-Signature", base64.StdEncoding.EncodeToString(ed25519.Sign(e.privateKey, desktopSignaturePayload(challenge))))
	req.Header.Set("X-OPS-Desktop-Policy", revision)
	rec := httptest.NewRecorder()
	err := env.srv.desktopPutRoutes(rec, req)
	return rec, err
}

func (e *ai10RouteEnv) getRoutes() (*httptest.ResponseRecorder, error) {
	e.t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/desktop/routes", nil)
	req = req.WithContext(context.WithValue(e.ctx, ctxMember, e.identity()))
	req.Header.Set("X-OPS-Desktop-Device", e.deviceID.String())
	rec := httptest.NewRecorder()
	err := env.srv.desktopGetRoutes(rec, req)
	return rec, err
}

func ai10AssertAPIError(t *testing.T, err error, status int, code, wantSub string) {
	t.Helper()
	if err == nil {
		t.Fatalf("期望 %d %s 错误，实际成功", status, code)
	}
	var ae *APIError
	if !errors.As(err, &ae) {
		t.Fatalf("期望 *APIError，实际 %T: %v", err, err)
	}
	if ae.Status != status || ae.Code != code {
		t.Fatalf("期望 %d %s，实际 %d %s：%s", status, code, ae.Status, ae.Code, ae.Message)
	}
	if wantSub != "" && !strings.Contains(ae.Message, wantSub) {
		t.Fatalf("错误文案应包含 %q，实际：%s", wantSub, ae.Message)
	}
}

func ai10MustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// TestDesktopRouteContractIncrementalMerge Q3=A：非空 PUT 只改载荷出现的 task，
// 未写行（含旧 disabled 行）不删不改；GET 返回全部行与递增 revision。
func TestDesktopRouteContractIncrementalMerge(t *testing.T) {
	e := ai10NewRouteEnv(t)
	e.seedRevision(1)
	e.seedDisabledRoute("default")
	e.seedDisabledRoute("asr")

	// 第一次增量：只新增 title（disabled），载荷省略 default；库内已有 default 应放行。
	body := []byte(`[{"task_type":"title","execution_location":"disabled"}]`)
	rec, err := e.putRoutes(body, "1")
	if err != nil {
		t.Fatalf("增量新增 title 应成功：%v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	rows := e.routeMap()
	if len(rows) != 3 {
		t.Fatalf("应保留 default/asr 并新增 title，实际 %d 行：%#v", len(rows), rows)
	}
	if rows["default"].ExecutionLocation != "disabled" || rows["asr"].ExecutionLocation != "disabled" {
		t.Fatalf("未写行被改写：%#v", rows)
	}
	if rows["title"].ExecutionLocation != "disabled" {
		t.Fatalf("title 应为 disabled：%#v", rows["title"])
	}

	// GET 旧字段形状：routes 全量（含 disabled）+ policy_revision 递增到 2。
	getRec, err := e.getRoutes()
	if err != nil {
		t.Fatalf("GET 失败：%v", err)
	}
	var got struct {
		Routes         []desktopRouteInput `json:"routes"`
		PolicyRevision int64               `json:"policy_revision"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("GET 响应非法 JSON：%v body=%s", err, getRec.Body.String())
	}
	if got.PolicyRevision != 2 {
		t.Fatalf("GET policy_revision=%d，want 2", got.PolicyRevision)
	}
	if len(got.Routes) != 3 {
		t.Fatalf("GET routes 应返回全部 3 行（含 disabled），实际 %d", len(got.Routes))
	}

	// 第二次增量：把 title 改为合法 server 行；default/asr 原样保留。
	update := []byte(`[{"task_type":"title","execution_location":"server","provider_id":"` +
		e.providerID.String() + `","model":"srv-model"}]`)
	if _, err := e.putRoutes(update, "2"); err != nil {
		t.Fatalf("增量更新 title 为 server 应成功：%v", err)
	}
	rows = e.routeMap()
	if len(rows) != 3 {
		t.Fatalf("增量更新不得增删其他行，实际 %d 行", len(rows))
	}
	if rows["title"].ExecutionLocation != "server" || rows["title"].ProviderID == nil ||
		*rows["title"].ProviderID != e.providerID || rows["title"].Model != "srv-model" {
		t.Fatalf("title 未按载荷更新：%#v", rows["title"])
	}
	if rows["default"].ExecutionLocation != "disabled" || rows["asr"].ExecutionLocation != "disabled" {
		t.Fatalf("第二次增量后未写行被改写：%#v", rows)
	}
}

// TestDesktopRouteContractEmptyOverride Q10=A：空 route 列表合法且语义为清空全部覆盖。
func TestDesktopRouteContractEmptyOverride(t *testing.T) {
	t.Run("裸数组清空已有行", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		e.seedRevision(1)
		e.seedDisabledRoute("default")
		e.seedDisabledRoute("title")
		if _, err := e.putRoutes([]byte(`[]`), "1"); err != nil {
			t.Fatalf("routes:[] 应允许清空：%v", err)
		}
		if rows := e.routeRows(); len(rows) != 0 {
			t.Fatalf("空覆盖应删除全部行，实际 %d", len(rows))
		}
		rec, err := e.getRoutes()
		if err != nil {
			t.Fatal(err)
		}
		var got struct {
			Routes         []desktopRouteInput `json:"routes"`
			PolicyRevision int64               `json:"policy_revision"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if got.Routes == nil || len(got.Routes) != 0 {
			t.Fatalf("GET routes 应为空数组而非 null：%s", rec.Body.String())
		}
		if got.PolicyRevision != 2 {
			t.Fatalf("清空后 revision 应递增到 2，实际 %d", got.PolicyRevision)
		}
	})

	t.Run("全新设备空覆盖也合法", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		if _, err := e.putRoutes([]byte(`[]`), "1"); err != nil {
			t.Fatalf("无任何行时 routes:[] 也应合法（Q10）：%v", err)
		}
		if rows := e.routeRows(); len(rows) != 0 {
			t.Fatalf("不应产生行，实际 %d", len(rows))
		}
	})

	t.Run("对象体 routes 空数组", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		e.seedDisabledRoute("default")
		body := ai10MustJSON(t, map[string]any{"routes": []desktopRouteInput{}})
		if _, err := e.putRoutes(body, "1"); err != nil {
			t.Fatalf("对象体 {routes:[]} 应合法：%v", err)
		}
		if rows := e.routeRows(); len(rows) != 0 {
			t.Fatalf("对象体空覆盖应清空，实际 %d", len(rows))
		}
	})
}

// TestDesktopRouteContractDefaultSafety 保留“无 default 不得建立映射”的旧安全约束，
// 并验证可选 require_default=true 的旧严格校验。
func TestDesktopRouteContractDefaultSafety(t *testing.T) {
	t.Run("全新设备非空载荷缺 default 仍拒绝", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		_, err := e.putRoutes([]byte(`[{"task_type":"title","execution_location":"disabled"}]`), "1")
		ai10AssertAPIError(t, err, http.StatusUnprocessableEntity, "validation_failed", "默认任务")
		if rows := e.routeRows(); len(rows) != 0 {
			t.Fatalf("被拒绝的映射不得落库，实际 %d 行", len(rows))
		}
	})

	t.Run("库内已有 default 时省略 default 的增量允许", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		e.seedRevision(1)
		e.seedDisabledRoute("default")
		if _, err := e.putRoutes([]byte(`[{"task_type":"title","execution_location":"disabled"}]`), "1"); err != nil {
			t.Fatalf("已有 default 行时增量省略应允许：%v", err)
		}
	})

	t.Run("require_default=true 恢复载荷自带 default 严格校验", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		e.seedRevision(1)
		e.seedDisabledRoute("default")
		// 即使库内已有 default，严格模式仍要求本次载荷显式包含。
		strictBody := []byte(`{"routes":[{"task_type":"title","execution_location":"disabled"}],"require_default":true}`)
		_, err := e.putRoutes(strictBody, "1")
		ai10AssertAPIError(t, err, http.StatusUnprocessableEntity, "validation_failed", "默认任务")

		// 关闭严格参数后同一载荷成功（增量保留库内 default）。
		relaxedBody := []byte(`{"routes":[{"task_type":"title","execution_location":"disabled"}],"require_default":false}`)
		if _, err := e.putRoutes(relaxedBody, "1"); err != nil {
			t.Fatalf("require_default=false 应走增量新语义：%v", err)
		}
	})

	t.Run("严格模式下空覆盖同样按旧校验拒绝", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		body := []byte(`{"routes":[],"require_default":true}`)
		_, err := e.putRoutes(body, "1")
		ai10AssertAPIError(t, err, http.StatusUnprocessableEntity, "validation_failed", "默认任务")
	})
}

// TestDesktopRouteContractRowValidation 锁定显式行校验与 embedding 禁本机不退化。
func TestDesktopRouteContractRowValidation(t *testing.T) {
	e := ai10NewRouteEnv(t)
	cases := []struct {
		name    string
		body    string
		wantSub string
	}{
		{"未知 task", `[{"task_type":"nope_ai10","execution_location":"disabled"}]`, "未知"},
		{"image_alt 别名不建行", `[{"task_type":"image_alt","execution_location":"disabled"}]`, "未知"},
		{"hot_search 外部项不建行", `[{"task_type":"hot_search","execution_location":"disabled"}]`, "未知"},
		{"重复 task", `[{"task_type":"title","execution_location":"disabled"},{"task_type":"title","execution_location":"disabled"}]`, "重复"},
		{"非法执行位置", `[{"task_type":"title","execution_location":"weird"}]`, "执行位置"},
		{"disabled 不得带模型", `[{"task_type":"title","execution_location":"disabled","model":"x"}]`, "禁用"},
		{"embedding 拒绝 desktop", `[{"task_type":"embedding","execution_location":"desktop"}]`, "向量"},
		{"启用行缺主模型", `[{"task_type":"title","execution_location":"server","provider_id":"` + uuid.NewString() + `"}]`, "主模型"},
		{"备用供应商与模型必须成对", `[{"task_type":"title","execution_location":"server","provider_id":"` + e.providerID.String() +
			`","model":"srv-model","fallback_provider_id":"` + e.providerID.String() + `"}]`, "备用"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := e.putRoutes([]byte(tc.body), "1")
			ai10AssertAPIError(t, err, http.StatusUnprocessableEntity, "validation_failed", tc.wantSub)
		})
	}

	t.Run("非法 provider 归属在事务内拒绝且回滚", func(t *testing.T) {
		// 载荷带 default 通过前置校验；title 引用不存在的供应商，应在事务内 422 并回滚。
		body := []byte(`[{"task_type":"default","execution_location":"disabled"},
			{"task_type":"title","execution_location":"server","provider_id":"` + uuid.NewString() + `","model":"srv-model"}]`)
		_, err := e.putRoutes(body, "1")
		ai10AssertAPIError(t, err, http.StatusUnprocessableEntity, "validation_failed", "主备模型必须属于")
		if rows := e.routeRows(); len(rows) != 0 {
			t.Fatalf("事务回滚后不得残留任何行，实际 %d", len(rows))
		}
	})

	t.Run("合法 server 行保存成功", func(t *testing.T) {
		body := []byte(`[{"task_type":"default","execution_location":"disabled"},
			{"task_type":"title","execution_location":"server","provider_id":"` + e.providerID.String() + `","model":"srv-model"}]`)
		rec, err := e.putRoutes(body, "1")
		if err != nil {
			t.Fatalf("合法 server 行应保存成功：%v", err)
		}
		if rec.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
		}
		rows := e.routeMap()
		if rows["title"].ExecutionLocation != "server" || rows["title"].Model != "srv-model" {
			t.Fatalf("server 行未正确落库：%#v", rows["title"])
		}
	})
}

// TestDesktopRouteContractRevisionConflict 保留 expected_revision 乐观锁与版本头校验。
func TestDesktopRouteContractRevisionConflict(t *testing.T) {
	e := ai10NewRouteEnv(t)
	e.seedRevision(2)
	e.seedDisabledRoute("default")

	_, err := e.putRoutes([]byte(`[{"task_type":"default","execution_location":"disabled"}]`), "1")
	ai10AssertAPIError(t, err, http.StatusConflict, "desktop_route_stale", "任务映射已变化")
	if rows := e.routeRows(); len(rows) != 1 || rows[0].TaskType != "default" {
		t.Fatalf("冲突时不得改写路由行：%#v", rows)
	}
	var revision int64
	if err := env.srv.db.QueryRow(e.ctx, `SELECT revision FROM desktop_route_state
		WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3`, e.workspaceID, e.userID, e.deviceID).Scan(&revision); err != nil {
		t.Fatal(err)
	}
	if revision != 2 {
		t.Fatalf("冲突时 revision 不得递增，实际 %d", revision)
	}

	// 缺失/非法版本头仍按旧契约 422。
	_, err = e.putRoutes([]byte(`[]`), "0")
	ai10AssertAPIError(t, err, http.StatusUnprocessableEntity, "validation_failed", "版本")
}

// TestDesktopRouteContractLegacyFullPayload 旧客户端裸数组全量请求兼容，
// 且 Q3 增量语义下省略的新任务行不被删除。
func TestDesktopRouteContractLegacyFullPayload(t *testing.T) {
	t.Run("68 行全量 disabled 成功并原样返回", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		types := aiTaskTypes()
		if len(types) != 68 {
			t.Fatalf("前置条件：注册表应为 68 个真实路由键，实际 %d", len(types))
		}
		routes := make([]desktopRouteInput, 0, len(types))
		for _, taskType := range types {
			routes = append(routes, desktopRouteInput{TaskType: taskType, ExecutionLocation: "disabled"})
		}
		body := ai10MustJSON(t, routes)
		rec, err := e.putRoutes(body, "1")
		if err != nil {
			t.Fatalf("旧全量 68 行请求应成功：%v", err)
		}
		if rec.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
		}
		rows := e.routeRows()
		if len(rows) != 68 {
			t.Fatalf("应落库 68 行，实际 %d", len(rows))
		}
		for _, rt := range rows {
			if rt.ExecutionLocation != "disabled" {
				t.Fatalf("旧全量 disabled 行被改写：%#v", rt)
			}
		}
	})

	t.Run("旧 65 行请求不删省略的新任务行", func(t *testing.T) {
		e := ai10NewRouteEnv(t)
		e.seedRevision(1)
		// 模拟旧数据中已存在的 Q2 新任务显式行。
		e.seedDisabledRoute("video_beat_generate")

		legacy := make([]desktopRouteInput, 0, 65)
		for _, taskType := range aiTaskTypes() {
			if taskType == "daily_brief" || taskType == "skill_distill" || taskType == "video_beat_generate" {
				continue
			}
			legacy = append(legacy, desktopRouteInput{TaskType: taskType, ExecutionLocation: "disabled"})
		}
		if len(legacy) != 65 {
			t.Fatalf("旧客户端清单应为 65 行，实际 %d", len(legacy))
		}
		if _, err := e.putRoutes(ai10MustJSON(t, legacy), "1"); err != nil {
			t.Fatalf("旧 65 行全量请求应成功：%v", err)
		}
		rows := e.routeMap()
		if len(rows) != 66 {
			t.Fatalf("增量契约下应保留省略的 video_beat_generate，共 66 行，实际 %d", len(rows))
		}
		if _, ok := rows["video_beat_generate"]; !ok {
			t.Fatal("未写到的 video_beat_generate 行被删除")
		}
	})
}

// TestDesktopRouteContractGetShape GET 旧字段与无状态默认 revision 不变。
func TestDesktopRouteContractGetShape(t *testing.T) {
	e := ai10NewRouteEnv(t)

	// 全新设备：空 routes 数组 + 默认 revision=1。
	rec, err := e.getRoutes()
	if err != nil {
		t.Fatal(err)
	}
	var fresh struct {
		Routes         []desktopRouteInput `json:"routes"`
		PolicyRevision int64               `json:"policy_revision"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &fresh); err != nil {
		t.Fatal(err)
	}
	if fresh.Routes == nil || len(fresh.Routes) != 0 || fresh.PolicyRevision != 1 {
		t.Fatalf("全新设备 GET 形状异常：%s", rec.Body.String())
	}

	e.seedRevision(3)
	e.seedDisabledRoute("default")
	if _, err := env.srv.db.Exec(e.ctx, `INSERT INTO desktop_route
		(workspace_id,user_id,device_id,task_type,execution_location,provider_id,model)
		VALUES ($1,$2,$3,'title','server',$4,'srv-model')`,
		e.workspaceID, e.userID, e.deviceID, e.providerID); err != nil {
		t.Fatal(err)
	}
	rec, err = e.getRoutes()
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Routes         []desktopRouteInput `json:"routes"`
		PolicyRevision int64               `json:"policy_revision"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.PolicyRevision != 3 || len(got.Routes) != 2 {
		t.Fatalf("GET 应返回 2 行与 revision=3：%s", rec.Body.String())
	}
	byTask := map[string]desktopRouteInput{}
	for _, rt := range got.Routes {
		byTask[rt.TaskType] = rt
	}
	if byTask["default"].ExecutionLocation != "disabled" {
		t.Fatalf("disabled 行应原样返回：%#v", byTask["default"])
	}
	if byTask["title"].ExecutionLocation != "server" || byTask["title"].Model != "srv-model" {
		t.Fatalf("server 行应原样返回：%#v", byTask["title"])
	}
}
