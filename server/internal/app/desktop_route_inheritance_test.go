package app

// AI-06（docs/53 §4.6；docs/52 §1.6.3/§4.6 第 1 条/§4.7 S-02/§5.2 A05/§5.4）：
// 桌面选路特殊任务不回退 default（P-05，Q9=A）。
//
// 本文件分四层锁定：
//  1. TestDesktopRouteInheritanceKeys：桌面 resolver 共用的候选 key 序列
//     （aiInheritanceKeys 是服务器/桌面唯一 key 生成逻辑）；
//  2. TestDesktopRouteInheritanceResolverSelection：真实 PostgreSQL 设备上下文 +
//     内存路由快照下的选择行为——普通任务吃档位、agent_chat 不吃档位、
//     asr/tts/realtime/image_gen/embedding 缺行不命中 desktop default、
//     image_alt→metric_screenshot、显式 disabled 优先；
//  3. TestDesktopRouteInheritanceEmbeddingPutRejected：PUT /desktop/routes 继续拒绝
//     task_type=embedding + execution_location=desktop（F-30，Desktop=false 保持）；
//  4. TestDesktopRouteInheritanceRouteTypes：desktopRouteTypes 由注册表派生为 68 个
//     真实路由键（Q2=A），不含 image_alt 别名与 hot_search 外部项，embedding 仍展示。
//
// 边界（AI-11 / Q3=A，主窗口 2026-12-28 裁决 A 扩写集）：本文件中“缺显式桌面行”的用例
// 已按 AI-11 新语义等价更新——显式行（含 disabled）优先不变；均未命中时回落
// resolveServerRouteTier，本夹具工作区无服务器路由，故返回服务器既有
// 503 ai_not_configured（旧 409 desktop_ai_route_unconfigured 不再由该路径返回）。
// 服务器已配置时回落成功的覆盖在 desktop_route_overlay_test.go。
// 显式行/disabled/embedding 守卫等其余断言一字未动。

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// TestDesktopRouteInheritanceKeys 锁定桌面候选键序列（与服务器共用 aiInheritanceKeys）。
func TestDesktopRouteInheritanceKeys(t *testing.T) {
	cases := []struct {
		name     string
		taskType string
		tier     string
		want     []string
	}{
		// 普通文本任务：[tier?, task, default]。
		{"普通任务-空档位", "outline", "", []string{"outline", "default"}},
		{"普通任务-economy", "outline", "economy", []string{"tier_economy", "outline", "default"}},
		{"普通任务-quality", "outline", "quality", []string{"tier_quality", "outline", "default"}},
		{"普通任务-standard不覆盖", "outline", "standard", []string{"outline", "default"}},

		// agent_chat 即使带档位也不吃 tier（F-31 个人 cost_tier 覆盖除外）。
		{"agent_chat-空档位", "agent_chat", "", []string{"agent_chat", "default"}},
		{"agent_chat-economy", "agent_chat", "economy", []string{"agent_chat", "default"}},
		{"agent_chat-quality", "agent_chat", "quality", []string{"agent_chat", "default"}},

		// 语音/出图/向量能力：任何档位都只查自身键，永不回落 desktop default。
		{"asr-economy", "asr", "economy", []string{"asr"}},
		{"tts-quality", "tts", "quality", []string{"tts"}},
		{"realtime-economy", "realtime", "economy", []string{"realtime"}},
		{"image_gen-economy", "image_gen", "economy", []string{"image_gen"}},
		{"embedding-quality", "embedding", "quality", []string{"embedding"}},

		// 别名：image_alt 只解析到 metric_screenshot，不吃档位、不回落 default。
		{"image_alt-空档位", "image_alt", "", []string{"metric_screenshot"}},
		{"image_alt-economy", "image_alt", "economy", []string{"metric_screenshot"}},

		// 未登记运行时任务沿用旧通用口径（桌面冷启动等历史 task 不被新注册表打断）。
		{"未登记任务-economy", "cold_start_e2e", "economy", []string{"tier_economy", "cold_start_e2e", "default"}},
		{"未登记任务-空档位", "cold_start_e2e", "", []string{"cold_start_e2e", "default"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := aiInheritanceKeys(tc.taskType, tc.tier)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("aiInheritanceKeys(%q, %q) = %v, want %v", tc.taskType, tc.tier, got, tc.want)
			}
		})
	}

	// 红线不变量：特殊能力/别名在任意档位下都不得出现 default 键（P-05）。
	for _, taskType := range []string{"asr", "tts", "realtime", "image_gen", "embedding", "image_alt"} {
		for _, tier := range []string{"", "economy", "quality", "standard"} {
			for _, key := range aiInheritanceKeys(taskType, tier) {
				if key == "default" {
					t.Fatalf("%s 在 tier=%q 时不得回落 default：%v", taskType, tier, aiInheritanceKeys(taskType, tier))
				}
			}
		}
	}
}

// ai06NewDevice 建立最小用户/工作区/成员/会话/设备，返回带 owner 身份的上下文与设备 ID。
// 设备行是 resolveDesktopRouteTier 设备活跃检查与 proof 校验的共同前置。
func ai06NewDevice(t *testing.T) (context.Context, uuid.UUID, uuid.UUID, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	userID, workspaceID, sessionID, deviceID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	username := "desktop_route_inh_" + userID.String()
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO app_user (id,username,password_hash) VALUES ($1,$2,'test')`, userID, username); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO workspace (id,name,created_by_user_id) VALUES ($1,'desktop route inheritance',$2)`, workspaceID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO workspace_member (workspace_id,user_id,role,status) VALUES ($1,$2,'owner','active')`, workspaceID, userID); err != nil {
		t.Fatal(err)
	}
	publicKey, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_device (id,user_id,public_key,name,platform)
		VALUES ($1,$2,$3,'ai06','windows-x64')`, deviceID, userID, publicKey); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM workspace WHERE id=$1`, workspaceID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM app_user WHERE id=$1`, userID)
	})
	authCtx := context.WithValue(ctx, ctxMember, &identity{
		UserID: userID, SessionID: sessionID, WorkspaceID: workspaceID, Role: "owner",
	})
	return authCtx, userID, workspaceID, deviceID
}

// ai06RequestWithSnapshot 构造已加载的内存快照请求，绕过 desktop_route 表与快照加载事务，
// 使选择行为测试只聚焦 key 序列与选中行后的分支。
func ai06RequestWithSnapshot(deviceID uuid.UUID, routes map[string]desktopRouteInput) desktopRequest {
	return desktopRequest{
		DeviceID:      deviceID,
		RouteRevision: 1,
		RouteSnapshot: &desktopRouteSnapshot{loaded: true, routeRevision: 1, routes: routes},
	}
}

func ai06DisabledRoute(taskType string) desktopRouteInput {
	return desktopRouteInput{TaskType: taskType, ExecutionLocation: "disabled"}
}

func ai06ServerEmptyRoute(taskType string) desktopRouteInput {
	// 无 provider/model：选中 server 行后会在 desktopMappedProviderRoute 入口返回
	// desktop_ai_config_stale，用它证明“选中了该行”，且不需要真实供应商数据。
	return desktopRouteInput{TaskType: taskType, ExecutionLocation: "server"}
}

func ai06AssertDesktopAPIError(t *testing.T, err error, status int, code string) *APIError {
	t.Helper()
	if err == nil {
		t.Fatalf("期望 %d %s 错误，实际解析成功", status, code)
	}
	var ae *APIError
	if !errors.As(err, &ae) {
		t.Fatalf("期望 *APIError，实际 %T: %v", err, err)
	}
	if ae.Status != status || ae.Code != code {
		t.Fatalf("期望 %d %s，实际 %d %s：%s", status, code, ae.Status, ae.Code, ae.Message)
	}
	return ae
}

// TestDesktopRouteInheritanceResolverSelection 在真实测试库设备上下文下锁定桌面选择行为。
func TestDesktopRouteInheritanceResolverSelection(t *testing.T) {
	ctx, _, _, deviceID := ai06NewDevice(t)

	cases := []struct {
		name       string
		taskType   string
		tier       string
		routes     map[string]desktopRouteInput
		wantStatus int
		wantCode   string
	}{
		{
			name: "普通任务空档位命中desktop default显式行", taskType: "title", tier: "",
			routes:     map[string]desktopRouteInput{"default": ai06DisabledRoute("default")},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},
		{
			name: "普通任务economy先查tier_economy键", taskType: "title", tier: "economy",
			routes:     map[string]desktopRouteInput{"tier_economy": ai06DisabledRoute("tier_economy")},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},
		{
			name: "普通任务economy缺tier行回退任务键", taskType: "title", tier: "economy",
			routes:     map[string]desktopRouteInput{"title": ai06DisabledRoute("title")},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},
		{
			name: "普通任务显式任务行优先于default", taskType: "title", tier: "",
			routes: map[string]desktopRouteInput{
				"title":   ai06DisabledRoute("title"),
				"default": ai06ServerEmptyRoute("default"),
			},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},
		{
			name: "agent_chat不吃economy档位（仅tier行时未配置）", taskType: "agent_chat", tier: "economy",
			routes:     map[string]desktopRouteInput{"tier_economy": ai06DisabledRoute("tier_economy")},
			wantStatus: http.StatusServiceUnavailable, wantCode: "ai_not_configured",
		},
		{
			name: "agent_chat自身键命中", taskType: "agent_chat", tier: "economy",
			routes:     map[string]desktopRouteInput{"agent_chat": ai06DisabledRoute("agent_chat")},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},

		// P-05 核心：特殊任务即使存在 desktop default 行也不得命中。
		{
			name: "asr缺专属行不命中desktop default", taskType: "asr", tier: "",
			routes:     map[string]desktopRouteInput{"default": ai06DisabledRoute("default")},
			wantStatus: http.StatusServiceUnavailable, wantCode: "ai_not_configured",
		},
		{
			name: "tts缺专属行不命中desktop default", taskType: "tts", tier: "economy",
			routes:     map[string]desktopRouteInput{"default": ai06DisabledRoute("default")},
			wantStatus: http.StatusServiceUnavailable, wantCode: "ai_not_configured",
		},
		{
			name: "realtime缺专属行不命中desktop default", taskType: "realtime", tier: "quality",
			routes:     map[string]desktopRouteInput{"default": ai06DisabledRoute("default")},
			wantStatus: http.StatusServiceUnavailable, wantCode: "ai_not_configured",
		},
		{
			name: "image_gen缺专属行不命中desktop default", taskType: "image_gen", tier: "economy",
			routes:     map[string]desktopRouteInput{"default": ai06DisabledRoute("default")},
			wantStatus: http.StatusServiceUnavailable, wantCode: "ai_not_configured",
		},
		{
			name: "embedding缺专属行不命中desktop default", taskType: "embedding", tier: "economy",
			routes:     map[string]desktopRouteInput{"default": ai06DisabledRoute("default")},
			wantStatus: http.StatusServiceUnavailable, wantCode: "ai_not_configured",
		},
		{
			name: "特殊任务显式disabled行优先于default", taskType: "asr", tier: "",
			routes: map[string]desktopRouteInput{
				"asr":     ai06DisabledRoute("asr"),
				"default": ai06ServerEmptyRoute("default"),
			},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},

		// image_alt 别名只走 metric_screenshot。
		{
			name: "image_alt解析metric_screenshot显式行", taskType: "image_alt", tier: "",
			routes:     map[string]desktopRouteInput{"metric_screenshot": ai06DisabledRoute("metric_screenshot")},
			wantStatus: http.StatusForbidden, wantCode: "desktop_ai_route_disabled",
		},
		{
			name: "image_alt不回落default且不吃档位", taskType: "image_alt", tier: "economy",
			routes:     map[string]desktopRouteInput{"default": ai06DisabledRoute("default")},
			wantStatus: http.StatusServiceUnavailable, wantCode: "ai_not_configured",
		},

		// F-30：embedding 即使存在旧异常 desktop 显式行，resolver 也必须拒绝，不得静默走本机。
		{
			name: "embedding旧异常desktop行被resolver拒绝", taskType: "embedding", tier: "",
			routes: map[string]desktopRouteInput{
				"embedding": {TaskType: "embedding", ExecutionLocation: "desktop"},
			},
			wantStatus: http.StatusUnprocessableEntity, wantCode: "validation_failed",
		},
		{
			name: "embedding server行允许进入服务器映射分支", taskType: "embedding", tier: "",
			routes: map[string]desktopRouteInput{
				"embedding": ai06ServerEmptyRoute("embedding"),
			},
			wantStatus: http.StatusConflict, wantCode: "desktop_ai_config_stale",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := ai06RequestWithSnapshot(deviceID, tc.routes)
			_, err := env.srv.resolveDesktopRouteTier(ctx, tc.taskType, tc.tier, req)
			ai06AssertDesktopAPIError(t, err, tc.wantStatus, tc.wantCode)
		})
	}
}

// TestDesktopRouteInheritanceEmbeddingPutRejected 锁定 PUT /desktop/routes 对
// embedding+desktop 的既有拒绝契约（AI-10 改契约时不得放宽本断言）。
func TestDesktopRouteInheritanceEmbeddingPutRejected(t *testing.T) {
	ctx := context.Background()
	userID, workspaceID, sessionID, deviceID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	username := "desktop_embedding_put_" + userID.String()
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO app_user (id,username,password_hash) VALUES ($1,$2,'test')`, userID, username); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO workspace (id,name,created_by_user_id) VALUES ($1,'desktop embedding put',$2)`, workspaceID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO workspace_member (workspace_id,user_id,role,status) VALUES ($1,$2,'owner','active')`, workspaceID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_device (id,user_id,public_key,name,platform)
		VALUES ($1,$2,$3,'ai06','windows-x64')`, deviceID, userID, make([]byte, ed25519.PublicKeySize)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_ai_policy (workspace_id,enabled) VALUES ($1,true)`, workspaceID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM workspace WHERE id=$1`, workspaceID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM app_user WHERE id=$1`, userID)
	})
	withDesktopAIEnabled(t, true)

	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `UPDATE desktop_device SET public_key=$3 WHERE id=$1 AND user_id=$2`, deviceID, userID, publicKey); err != nil {
		t.Fatal(err)
	}

	body := []byte(`[{"task_type":"embedding","execution_location":"desktop"}]`)
	challenge := desktopChallenge{
		ID: uuid.New(), Nonce: []byte("ai06-embedding-put"), UserID: userID, SessionID: sessionID,
		WorkspaceID: workspaceID, DeviceID: deviceID, Operation: "routes.update",
		Method: http.MethodPut, Path: "/api/v1/desktop/routes", BodyHash: sha256.Sum256(body),
		PublicKey: publicKey, ExpiresAt: time.Now().Add(time.Minute),
	}
	env.srv.desktop.mu.Lock()
	env.srv.desktop.challenges[challenge.ID] = challenge
	env.srv.desktop.mu.Unlock()
	t.Cleanup(func() {
		env.srv.desktop.mu.Lock()
		delete(env.srv.desktop.challenges, challenge.ID)
		env.srv.desktop.mu.Unlock()
	})

	req := httptest.NewRequest(http.MethodPut, challenge.Path, bytes.NewReader(body))
	req = req.WithContext(context.WithValue(ctx, ctxMember, &identity{
		UserID: userID, SessionID: sessionID, WorkspaceID: workspaceID, Role: "owner",
	}))
	req.Header.Set("X-OPS-Desktop-Device", deviceID.String())
	req.Header.Set("X-OPS-Desktop-Challenge", challenge.ID.String())
	req.Header.Set("X-OPS-Desktop-Signature", base64.StdEncoding.EncodeToString(ed25519.Sign(privateKey, desktopSignaturePayload(challenge))))
	req.Header.Set("X-OPS-Desktop-Policy", "1")
	rec := httptest.NewRecorder()

	err = env.srv.desktopPutRoutes(rec, req)
	ae := ai06AssertDesktopAPIError(t, err, http.StatusUnprocessableEntity, "validation_failed")
	if !strings.Contains(ae.Message, "向量") {
		t.Fatalf("embedding 禁本机错误文案应明确指向向量检索，实际：%s", ae.Message)
	}

	var routeCount int
	if err := env.srv.db.QueryRow(ctx,
		`SELECT count(*) FROM desktop_route WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3`,
		workspaceID, userID, deviceID).Scan(&routeCount); err != nil {
		t.Fatal(err)
	}
	if routeCount != 0 {
		t.Fatalf("被拒绝的 embedding desktop 行不得落库，实际 %d 行", routeCount)
	}
}

// TestDesktopRouteInheritanceRouteTypes 锁定 Q2=A：desktopRouteTypes 与注册表真实路由键
// 完全一致（68 项），不含 image_alt 别名与 hot_search 外部配置项；embedding 仍可展示但禁本机。
func TestDesktopRouteInheritanceRouteTypes(t *testing.T) {
	types := desktopRouteTypes()
	want := aiTaskTypes()
	if len(want) != 68 {
		t.Fatalf("aiTaskTypes 注册表真实路由键应为 68（Q2=A），实际 %d", len(want))
	}
	if len(types) != len(want) {
		t.Fatalf("desktopRouteTypes 数量 %d 与 aiTaskTypes %d 不一致", len(types), len(want))
	}
	for _, taskType := range want {
		if !types[taskType] {
			t.Fatalf("desktopRouteTypes 缺少注册路由键 %q", taskType)
		}
	}
	for _, excluded := range []string{"image_alt", "hot_search"} {
		if types[excluded] {
			t.Fatalf("desktopRouteTypes 不得包含 %q（Q2=A：别名/外部项不建行）", excluded)
		}
	}
	if !types["embedding"] {
		t.Fatal("embedding 仍应在 desktopRouteTypes 中返回用于展示（保存/解析禁本机由专门测试锁定）")
	}
	for _, added := range []string{"daily_brief", "skill_distill", "video_beat_generate"} {
		if !types[added] {
			t.Fatalf("Q2=A 新增真实任务 %q 必须出现在 desktopRouteTypes", added)
		}
	}
}
