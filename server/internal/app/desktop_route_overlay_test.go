package app

// AI-11（docs/53 §4.11；docs/52 §4.6 第 2/4/5/6 条、§5.2 A05、§5.4 桌面增量覆盖行；
// Q3=A/Q10=A/Q9=A，D-279；主窗口 2026-12-28 裁决 A）：
// 桌面路由解析“显式覆盖 + 未写回落服务器 + 快照坐标固定”。
//
// 覆盖：
//  1. 显式 desktop_route 行（server/desktop/disabled）优先，disabled 不得被服务器回落绕过；
//  2. 均未命中时回落 resolveServerRouteTier 同名服务器路由（含特殊任务与 image_alt 别名）；
//  3. asr/tts/realtime/image_gen/embedding 未写时回落服务器，而非 desktop default；
//  4. 普通文本任务存在 desktop default 行时先命中 default；空覆盖=全部跟随服务器；
//  5. 旧全量 68 行（含 disabled）按显式行优先旧语义解析，行为不变；
//  6. 未写且服务器未配置：503 ai_not_configured（旧 409 desktop_ai_route_unconfigured 不再返回）；
//  7. 同一桌面快照首次解析后固定主/备坐标，中途服务器路由变化不漂移；新快照读取新路由；
//  8. 版本冲突 / 授权版本过期 / 通道离线 / 策略未允许等 desktop_ai_* 错误码语义不变。
//
// 本文件只新增测试；PUT/GET 契约归 AI-10（desktop_route_contract_test.go），
// 服务器选路归 AI-05（aicore.go / ai_route_inheritance_test.go）。

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
)

// ai11OverlayEnv 是 AI-11 解析层测试的最小真实 PG 夹具：独立用户/工作区/设备/策略 +
// 一个可用的 server 供应商（含加密密钥与多模型），默认无 model_route、无 desktop_route。
type ai11OverlayEnv struct {
	t                 *testing.T
	ctx               context.Context
	userID            uuid.UUID
	workspaceID       uuid.UUID
	sessionID         uuid.UUID
	deviceID          uuid.UUID
	providerID        uuid.UUID
	provider2ID       uuid.UUID
	desktopProviderID uuid.UUID
}

func ai11NewOverlayEnv(t *testing.T) *ai11OverlayEnv {
	t.Helper()
	ctx := context.Background()
	userID, workspaceID, sessionID, deviceID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	providerID, provider2ID, desktopProviderID := uuid.New(), uuid.New(), uuid.New()
	e := &ai11OverlayEnv{
		t: t, ctx: ctx, userID: userID, workspaceID: workspaceID, sessionID: sessionID,
		deviceID: deviceID, providerID: providerID, provider2ID: provider2ID,
		desktopProviderID: desktopProviderID,
	}
	mustExec := func(query string, args ...any) {
		t.Helper()
		if _, err := env.srv.db.Exec(ctx, query, args...); err != nil {
			t.Fatalf("AI-11 夹具写入失败 [%s]: %v", query, err)
		}
	}
	username := "ai11_overlay_" + userID.String()
	mustExec(`INSERT INTO app_user (id,username,password_hash) VALUES ($1,$2,'test')`, userID, username)
	mustExec(`INSERT INTO workspace (id,name,created_by_user_id) VALUES ($1,'ai11 overlay',$2)`, workspaceID, userID)
	mustExec(`INSERT INTO workspace_member (workspace_id,user_id,role,status) VALUES ($1,$2,'owner','active')`,
		workspaceID, userID)
	tokenHash := make([]byte, 32)
	if _, err := rand.Read(tokenHash); err != nil {
		t.Fatal(err)
	}
	mustExec(`INSERT INTO session (id,user_id,current_workspace_id,token_hash,expires_at)
		VALUES ($1,$2,$3,$4,$5)`, sessionID, userID, workspaceID, tokenHash, time.Now().Add(time.Hour))
	publicKey, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(`INSERT INTO desktop_device (id,user_id,public_key,name,platform)
		VALUES ($1,$2,$3,'ai11','windows-x64')`, deviceID, userID, publicKey)
	mustExec(`INSERT INTO desktop_ai_policy (workspace_id,enabled,authorization_revision) VALUES ($1,true,1)`,
		workspaceID)
	enc, err := env.srv.box.Encrypt("ai11-test-key-not-a-secret")
	if err != nil {
		t.Fatal(err)
	}
	models := []string{
		"srv-default", "srv-title", "srv-asr", "srv-tts", "srv-realtime",
		"srv-imagegen", "srv-embed", "srv-vision", "srv-explicit", "srv-fallback",
	}
	mustExec(`INSERT INTO model_provider
		(id,workspace_id,name,base_url,api_key_enc,models,execution_location,status)
		VALUES ($1,$2,'ai11-server','http://127.0.0.1:9/v1',$3,$4,'server','active')`,
		providerID, workspaceID, enc, models)
	mustExec(`INSERT INTO model_provider
		(id,workspace_id,name,base_url,api_key_enc,models,execution_location,status)
		VALUES ($1,$2,'ai11-server-fb','http://127.0.0.1:9/v1',$3,$4,'server','active')`,
		provider2ID, workspaceID, enc, []string{"srv-fallback"})
	// desktop 作用域供应商：desktop_route 的 FK 与 scope guard 要求供应商归属本用户/设备；
	// 通道离线/授权版本用例在真正连接校验前即返回，无需真实 WSS 连接。
	mustExec(`INSERT INTO model_provider
		(id,workspace_id,name,base_url,api_key_enc,models,execution_location,
		 desktop_user_id,desktop_device_id,desktop_endpoint_kind,status)
		VALUES ($1,$2,'ai11-desktop',NULL,NULL,$3,'desktop',$4,$5,'loopback','active')`,
		desktopProviderID, workspaceID, []string{"srv-title"}, userID, deviceID)
	withDesktopAIEnabled(t, true)
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = env.srv.db.Exec(bg, `DELETE FROM model_route WHERE workspace_id=$1`, workspaceID)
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
	})
	return e
}

func (e *ai11OverlayEnv) authCtx() context.Context {
	return context.WithValue(e.ctx, ctxMember, &identity{
		UserID: e.userID, SessionID: e.sessionID, WorkspaceID: e.workspaceID, Role: "owner",
	})
}

func (e *ai11OverlayEnv) request(snapshot *desktopRouteSnapshot, revision int64) desktopRequest {
	return desktopRequest{DeviceID: e.deviceID, RouteRevision: revision, RouteSnapshot: snapshot}
}

// ai11PreloadedSnapshot 构造已加载内存快照，选择行为测试不依赖 desktop_route 表。
func ai11PreloadedSnapshot(routes map[string]desktopRouteInput) *desktopRouteSnapshot {
	return &desktopRouteSnapshot{loaded: true, routeRevision: 1, authorizationRevision: 1, routes: routes}
}

func ai11ServerRow(providerID uuid.UUID, model string) desktopRouteInput {
	return desktopRouteInput{TaskType: "", ExecutionLocation: "server", ProviderID: &providerID, Model: model}
}

func (e *ai11OverlayEnv) seedServerRoute(taskType, model string) {
	e.t.Helper()
	ai05SetRoute(e.t, e.ctx, e.workspaceID, e.providerID, taskType, model)
}

func (e *ai11OverlayEnv) seedDesktopRoute(taskType, location string, providerID uuid.UUID, model string) {
	e.t.Helper()
	if _, err := env.srv.db.Exec(e.ctx, `INSERT INTO desktop_route
		(workspace_id,user_id,device_id,task_type,execution_location,provider_id,model)
		VALUES ($1,$2,$3,$4,$5,$6,$7)`,
		e.workspaceID, e.userID, e.deviceID, taskType, location, providerID, model); err != nil {
		e.t.Fatalf("seed desktop_route %s: %v", taskType, err)
	}
}

// seedDesktopDisabledRoute 按表约束写入 disabled 行（provider 必须为 NULL、model 为空串）。
func (e *ai11OverlayEnv) seedDesktopDisabledRoute(taskType string) {
	e.t.Helper()
	if _, err := env.srv.db.Exec(e.ctx, `INSERT INTO desktop_route
		(workspace_id,user_id,device_id,task_type,execution_location,provider_id,model,fallback_provider_id,fallback_model)
		VALUES ($1,$2,$3,$4,'disabled',NULL,'',NULL,'')`,
		e.workspaceID, e.userID, e.deviceID, taskType); err != nil {
		e.t.Fatalf("seed disabled desktop_route %s: %v", taskType, err)
	}
}

func (e *ai11OverlayEnv) resolve(t *testing.T, taskType, tier string, snapshot *desktopRouteSnapshot) (*route, error) {
	t.Helper()
	return env.srv.resolveDesktopRouteTier(e.authCtx(), taskType, tier, e.request(snapshot, 1))
}

// TestDesktopRouteOverlayExplicitPrecedenceAndFallback 表驱动锁定 Q3=A 选择顺序。
func TestDesktopRouteOverlayExplicitPrecedenceAndFallback(t *testing.T) {
	e := ai11NewOverlayEnv(t)
	// 服务器同名路由（含特殊任务与别名目标）全部就绪，用于证明回落确实走到服务器。
	for taskType, model := range map[string]string{
		"default":           "srv-default",
		"title":             "srv-title",
		"asr":               "srv-asr",
		"tts":               "srv-tts",
		"realtime":          "srv-realtime",
		"image_gen":         "srv-imagegen",
		"embedding":         "srv-embed",
		"metric_screenshot": "srv-vision",
	} {
		e.seedServerRoute(taskType, model)
	}

	cases := []struct {
		name       string
		taskType   string
		tier       string
		routes     map[string]desktopRouteInput
		wantModel  string
		wantStatus int
		wantCode   string
	}{
		{
			name: "普通任务无桌面行回落服务器同名路由", taskType: "title",
			routes:    map[string]desktopRouteInput{},
			wantModel: "srv-title",
		},
		{
			name: "普通任务有desktop default disabled行时先命中default并停用", taskType: "title",
			routes: map[string]desktopRouteInput{
				"default": {TaskType: "default", ExecutionLocation: "disabled"},
			},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},
		{
			name: "普通任务desktop default server行优先于服务器title路由", taskType: "title",
			routes: map[string]desktopRouteInput{
				"default": ai11ServerRow(e.providerID, "srv-default"),
			},
			wantModel: "srv-default",
		},
		{
			name: "显式title disabled优先且不被服务器回落绕过", taskType: "title",
			routes: map[string]desktopRouteInput{
				"title": {TaskType: "title", ExecutionLocation: "disabled"},
			},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},
		{
			name: "显式title server行优先于服务器model_route", taskType: "title",
			routes: map[string]desktopRouteInput{
				"title": ai11ServerRow(e.providerID, "srv-explicit"),
			},
			wantModel: "srv-explicit",
		},
		{
			name: "asr未写回落服务器且不被desktop default劫持", taskType: "asr",
			routes: map[string]desktopRouteInput{
				"default": {TaskType: "default", ExecutionLocation: "disabled"},
			},
			wantModel: "srv-asr",
		},
		{
			name: "tts未写回落服务器且不被desktop default劫持", taskType: "tts", tier: "economy",
			routes: map[string]desktopRouteInput{
				"default": {TaskType: "default", ExecutionLocation: "disabled"},
			},
			wantModel: "srv-tts",
		},
		{
			name: "realtime未写回落服务器且不被desktop default劫持", taskType: "realtime", tier: "quality",
			routes: map[string]desktopRouteInput{
				"default": {TaskType: "default", ExecutionLocation: "disabled"},
			},
			wantModel: "srv-realtime",
		},
		{
			name: "image_gen未写回落服务器而非desktop default", taskType: "image_gen", tier: "economy",
			routes: map[string]desktopRouteInput{
				"default": {TaskType: "default", ExecutionLocation: "disabled"},
			},
			wantModel: "srv-imagegen",
		},
		{
			name: "embedding未写回落服务器（仅禁desktop本机，不禁server）", taskType: "embedding", tier: "quality",
			routes: map[string]desktopRouteInput{
				"default": {TaskType: "default", ExecutionLocation: "disabled"},
			},
			wantModel: "srv-embed",
		},
		{
			name: "image_alt经metric_screenshot回落服务器", taskType: "image_alt",
			routes:    map[string]desktopRouteInput{},
			wantModel: "srv-vision",
		},
		{
			name: "image_alt不读desktop default只走metric_screenshot", taskType: "image_alt", tier: "economy",
			routes: map[string]desktopRouteInput{
				"default": {TaskType: "default", ExecutionLocation: "disabled"},
			},
			wantModel: "srv-vision",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rt, err := e.resolve(t, tc.taskType, tc.tier, ai11PreloadedSnapshot(tc.routes))
			if tc.wantCode != "" {
				ai06AssertDesktopAPIError(t, err, tc.wantStatus, tc.wantCode)
				return
			}
			if err != nil {
				t.Fatalf("期望成功解析 %s，实际错误：%v", tc.taskType, err)
			}
			if rt.Model != tc.wantModel {
				t.Fatalf("解析模型=%q，want %q（task=%s）", rt.Model, tc.wantModel, tc.taskType)
			}
		})
	}
}

// TestDesktopRouteOverlayLegacyFullDisabledRows 旧全量 68 行显式 disabled 数据语义不变：
// 即使服务器已配置同名路由，显式 disabled 仍优先返回 403，不被回落绕过。
func TestDesktopRouteOverlayLegacyFullDisabledRows(t *testing.T) {
	e := ai11NewOverlayEnv(t)
	for _, taskType := range aiTaskTypes() {
		e.seedServerRoute(taskType, "srv-default")
	}
	routes := map[string]desktopRouteInput{}
	for _, taskType := range aiTaskTypes() {
		routes[taskType] = desktopRouteInput{TaskType: taskType, ExecutionLocation: "disabled"}
	}
	snapshot := ai11PreloadedSnapshot(routes)
	for _, taskType := range aiTaskTypes() {
		_, err := e.resolve(t, taskType, "", snapshot)
		ai06AssertDesktopAPIError(t, err, http.StatusForbidden, "desktop_ai_route_disabled")
	}
}

// TestDesktopRouteOverlayServerUnconfigured 无显式行且服务器也未配置时，
// 按服务器现有语义返回 503 ai_not_configured；旧 desktop_ai_route_unconfigured 不再返回。
func TestDesktopRouteOverlayServerUnconfigured(t *testing.T) {
	e := ai11NewOverlayEnv(t) // 不种任何 model_route
	for _, taskType := range []string{"title", "asr", "image_gen", "embedding", "image_alt"} {
		_, err := e.resolve(t, taskType, "", ai11PreloadedSnapshot(map[string]desktopRouteInput{}))
		ae := ai06AssertDesktopAPIError(t, err, http.StatusServiceUnavailable, "ai_not_configured")
		if ae.Code == "desktop_ai_route_unconfigured" {
			t.Fatalf("%s 不应再返回旧码 desktop_ai_route_unconfigured", taskType)
		}
	}
}

// TestDesktopRouteOverlayEmptyOverrideFollowsServer 真实 PG 快照加载：
// desktop_route 空表（空覆盖）= 全部跟随服务器；写入显式行后新快照按显式行解析。
func TestDesktopRouteOverlayEmptyOverrideFollowsServer(t *testing.T) {
	e := ai11NewOverlayEnv(t)
	e.seedServerRoute("title", "srv-title")

	// 空 desktop_route 表 + 无 state 行：快照默认 revision=1。
	req := e.request(&desktopRouteSnapshot{}, 1)
	snapshot, err := env.srv.desktopRouteSnapshotFor(e.authCtx(), req, e.workspaceID, e.userID)
	if err != nil {
		t.Fatalf("加载空覆盖快照失败：%v", err)
	}
	if len(snapshot.routes) != 0 {
		t.Fatalf("空覆盖快照不应含显式行，实际 %d", len(snapshot.routes))
	}
	rt, err := env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", req)
	if err != nil {
		t.Fatalf("空覆盖应回落服务器 title 路由：%v", err)
	}
	if rt.Model != "srv-title" {
		t.Fatalf("空覆盖解析模型=%q，want srv-title", rt.Model)
	}

	// 模拟用户保存显式 disabled default（revision 递增到 2），新请求新快照必须命中显式行。
	e.seedDesktopDisabledRoute("default")
	if _, err := env.srv.db.Exec(e.ctx, `INSERT INTO desktop_route_state
		(workspace_id,user_id,device_id,revision) VALUES ($1,$2,$3,2)
		ON CONFLICT (workspace_id,user_id,device_id) DO UPDATE SET revision=2`,
		e.workspaceID, e.userID, e.deviceID); err != nil {
		t.Fatal(err)
	}
	req2 := e.request(&desktopRouteSnapshot{}, 2)
	_, err = env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", req2)
	ai06AssertDesktopAPIError(t, err, http.StatusForbidden, "desktop_ai_route_disabled")
}

// TestDesktopRouteOverlaySnapshotPinsCoordinates 同一桌面快照首次回落固定主/备坐标，
// 中途服务器 model_route 变更不漂移；新快照重新读取服务器路由。
func TestDesktopRouteOverlaySnapshotPinsCoordinates(t *testing.T) {
	e := ai11NewOverlayEnv(t)
	e.seedServerRoute("title", "srv-title")
	// 备用模型坐标。
	if _, err := env.srv.db.Exec(e.ctx, `UPDATE model_route
		SET fallback_provider_id=$2, fallback_model=$3
		WHERE workspace_id=$1 AND task_type='title'`,
		e.workspaceID, e.provider2ID, "srv-fallback"); err != nil {
		t.Fatal(err)
	}

	snapshot := ai11PreloadedSnapshot(map[string]desktopRouteInput{})
	req := e.request(snapshot, 1)
	first, err := env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", req)
	if err != nil {
		t.Fatalf("首次回落解析失败：%v", err)
	}
	if first.Model != "srv-title" || first.ProviderID != e.providerID {
		t.Fatalf("首次主坐标异常：%+v", first)
	}
	if first.Fallback == nil || first.Fallback.Model != "srv-fallback" || first.Fallback.ProviderID != e.provider2ID {
		t.Fatalf("首次备用坐标异常：%+v", first.Fallback)
	}

	// 中途服务器路由切到新主/备模型。
	e.seedServerRoute("title", "srv-title-b")
	if _, err := env.srv.db.Exec(e.ctx, `UPDATE model_route
		SET fallback_provider_id=$2, fallback_model=$3
		WHERE workspace_id=$1 AND task_type='title'`,
		e.workspaceID, e.provider2ID, "srv-fallback-b"); err != nil {
		t.Fatal(err)
	}

	// 同一快照再次解析：必须仍返回首次固定的主/备坐标（缓存重建路径）。
	second, err := env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", req)
	if err != nil {
		t.Fatalf("同快照二次解析失败：%v", err)
	}
	if second.Model != "srv-title" || second.ProviderID != e.providerID {
		t.Fatalf("快照主坐标漂移：got %s/%s want srv-title/%s", second.Model, second.ProviderID, e.providerID)
	}
	if second.Fallback == nil || second.Fallback.Model != "srv-fallback" {
		t.Fatalf("快照备用坐标漂移：%+v", second.Fallback)
	}

	// 新快照（新请求）应读取当前服务器路由 B。
	fresh := e.request(ai11PreloadedSnapshot(map[string]desktopRouteInput{}), 1)
	third, err := env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", fresh)
	if err != nil {
		t.Fatalf("新快照解析失败：%v", err)
	}
	if third.Model != "srv-title-b" {
		t.Fatalf("新快照应读取新服务器路由，got %q want srv-title-b", third.Model)
	}
}

// TestDesktopRouteOverlayDesktopBranchErrorsUnchanged 锁定显式 desktop 行进入本机通道分支后，
// 版本冲突/授权版本/通道离线/策略未允许错误码不被回落改造削弱。
func TestDesktopRouteOverlayDesktopBranchErrorsUnchanged(t *testing.T) {
	t.Run("路由版本冲突409", func(t *testing.T) {
		e := ai11NewOverlayEnv(t)
		if _, err := env.srv.db.Exec(e.ctx, `INSERT INTO desktop_route_state
			(workspace_id,user_id,device_id,revision) VALUES ($1,$2,$3,2)`,
			e.workspaceID, e.userID, e.deviceID); err != nil {
			t.Fatal(err)
		}
		req := e.request(&desktopRouteSnapshot{}, 1)
		_, err := env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", req)
		ai06AssertDesktopAPIError(t, err, http.StatusConflict, "desktop_ai_config_stale")
	})

	t.Run("授权版本过期403", func(t *testing.T) {
		e := ai11NewOverlayEnv(t)
		if _, err := env.srv.db.Exec(e.ctx, `UPDATE desktop_ai_policy SET authorization_revision=2
			WHERE workspace_id=$1`, e.workspaceID); err != nil {
			t.Fatal(err)
		}
		e.seedDesktopRoute("title", "desktop", e.desktopProviderID, "srv-title")
		req := e.request(&desktopRouteSnapshot{}, 1)
		// 首次快照加载到授权版本 2；随后工作区授权版本升到 3。
		if _, err := env.srv.desktopRouteSnapshotFor(e.authCtx(), req, e.workspaceID, e.userID); err != nil {
			t.Fatalf("预载快照失败：%v", err)
		}
		if _, err := env.srv.db.Exec(e.ctx, `UPDATE desktop_ai_policy SET authorization_revision=3
			WHERE workspace_id=$1`, e.workspaceID); err != nil {
			t.Fatal(err)
		}
		_, err := env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", req)
		ai06AssertDesktopAPIError(t, err, http.StatusForbidden, "desktop_ai_forbidden")
	})

	t.Run("通道离线503且显式desktop行优先于服务器回落", func(t *testing.T) {
		e := ai11NewOverlayEnv(t)
		e.seedServerRoute("title", "srv-title") // 服务器已配置，但显式 desktop 行必须走通道分支
		e.seedDesktopRoute("title", "desktop", e.desktopProviderID, "srv-title")
		req := e.request(&desktopRouteSnapshot{}, 1) // 无 ConnectionID/Generation
		_, err := env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", req)
		ai06AssertDesktopAPIError(t, err, http.StatusServiceUnavailable, "desktop_ai_offline")
	})

	t.Run("工作区策略未允许403", func(t *testing.T) {
		e := ai11NewOverlayEnv(t)
		if _, err := env.srv.db.Exec(e.ctx, `UPDATE desktop_ai_policy SET enabled=false
			WHERE workspace_id=$1`, e.workspaceID); err != nil {
			t.Fatal(err)
		}
		e.seedDesktopRoute("title", "desktop", e.desktopProviderID, "srv-title")
		req := e.request(&desktopRouteSnapshot{}, 1)
		_, err := env.srv.resolveDesktopRouteTier(e.authCtx(), "title", "", req)
		ai06AssertDesktopAPIError(t, err, http.StatusForbidden, "desktop_ai_forbidden")
	})
}
