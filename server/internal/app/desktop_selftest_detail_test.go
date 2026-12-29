package app

// AI-08（docs/53 §4.8、docs/52 §4.4 S-03 / §5.2 A04 / §5.4 自检 detail 行；Q4=A / D-279；
// 主窗口裁决 A 扩写集）：桌面自检 detail 统一结构测试。
//
// 覆盖：
//  1. 落库 detail 含 5 探针 probes / derived / criteria=desktop-core-text-json / tested_at，
//     且顶层旧 5 布尔键（text/json/tools/vision/image_gen）保留；
//  2. 核心通过仍为 text && json：tools/vision/image_gen 失败不改变 last_test_ok（Q4=A）；
//  3. 旧版 5 布尔 map detail 与仅 derived 的新结构均可被宽容解析；非法 JSON 错误语义不变；
//  4. config_revision 不匹配时保存被拒、旧结果不被覆盖，GET 自检结果标记 stale（F-14/F-16/F-42）；
//  5. desktopMappedProviderRoute 与 desktopValidateRouteProvider 两处读取器可解析新结构，
//     且 text/tools/vision/image_gen 校验门语义不变（裁决 A 步骤 3a）。
//
// 不修改探针实现、HTTP 响应字段、config_revision 绑定与既有测试。

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// desktopDetailFixture 构造一套最小可用的桌面模型自检夹具（用户/工作区/会话/设备/策略/供应商）。
type desktopDetailFixture struct {
	userID      uuid.UUID
	workspaceID uuid.UUID
	sessionID   uuid.UUID
	deviceID    uuid.UUID
	providerID  uuid.UUID
	model       string
	revision    int64
}

func seedDesktopDetailFixture(t *testing.T, revision int64) desktopDetailFixture {
	t.Helper()
	ctx := context.Background()
	f := desktopDetailFixture{
		userID: uuid.New(), workspaceID: uuid.New(), sessionID: uuid.New(),
		deviceID: uuid.New(), providerID: uuid.New(), model: "local-detail-model", revision: revision,
	}
	mustExec := func(query string, args ...any) {
		t.Helper()
		if _, err := env.srv.db.Exec(ctx, query, args...); err != nil {
			t.Fatalf("夹具写入失败 [%s]: %v", query, err)
		}
	}
	username := "ai08_detail_" + f.userID.String()
	mustExec(`INSERT INTO app_user (id,username,password_hash) VALUES ($1,$2,'test')`, f.userID, username)
	mustExec(`INSERT INTO workspace (id,name,created_by_user_id) VALUES ($1,'ai08 detail',$2)`, f.workspaceID, f.userID)
	mustExec(`INSERT INTO workspace_member (workspace_id,user_id,role,status) VALUES ($1,$2,'owner','active')`,
		f.workspaceID, f.userID)
	// token_hash 唯一：同包既有桌面测试会留下全零 hash 会话，固定值会撞唯一约束。
	tokenHash := make([]byte, 32)
	if _, err := rand.Read(tokenHash); err != nil {
		t.Fatal(err)
	}
	mustExec(`INSERT INTO session (id,user_id,current_workspace_id,token_hash,expires_at)
		VALUES ($1,$2,$3,$4,$5)`, f.sessionID, f.userID, f.workspaceID, tokenHash, time.Now().Add(time.Hour))
	mustExec(`INSERT INTO desktop_device (id,user_id,public_key,name,platform) VALUES ($1,$2,$3,'ai08','windows-x64')`,
		f.deviceID, f.userID, make([]byte, 32))
	mustExec(`INSERT INTO desktop_ai_policy (workspace_id,enabled,authorization_revision) VALUES ($1,true,1)`,
		f.workspaceID)
	mustExec(`INSERT INTO model_provider
		(id,workspace_id,name,models,base_url,api_key_enc,status,execution_location,
		 desktop_user_id,desktop_device_id,desktop_endpoint_kind,desktop_config_revision)
		VALUES ($1,$2,'本机模型',ARRAY[$3],NULL,NULL,'active','desktop',$4,$5,'loopback',$6)`,
		f.providerID, f.workspaceID, f.model, f.userID, f.deviceID, revision)

	t.Cleanup(func() {
		cleanupCtx := context.Background()
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM model_capability WHERE provider_id=$1`, f.providerID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM desktop_route WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3`,
			f.workspaceID, f.userID, f.deviceID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM model_provider WHERE id=$1`, f.providerID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM desktop_route_state WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3`,
			f.workspaceID, f.userID, f.deviceID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM desktop_ai_policy WHERE workspace_id=$1`, f.workspaceID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM desktop_device WHERE id=$1`, f.deviceID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM session WHERE id=$1`, f.sessionID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM workspace_member WHERE workspace_id=$1`, f.workspaceID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM workspace WHERE id=$1`, f.workspaceID)
		_, _ = env.srv.db.Exec(cleanupCtx, `DELETE FROM app_user WHERE id=$1`, f.userID)
	})
	return f
}

func (f desktopDetailFixture) upsertCapability(t *testing.T, raw []byte, revision int64) {
	t.Helper()
	_, err := env.srv.db.Exec(context.Background(), `INSERT INTO model_capability
		(provider_id,model,workspace_id,tools_ok,vision_ok,detail,tested_at,config_revision)
		VALUES ($1,$2,$3,$4,$5,$6,now(),$7)
		ON CONFLICT (provider_id,model) DO UPDATE SET
			tools_ok=excluded.tools_ok, vision_ok=excluded.vision_ok, detail=excluded.detail,
			tested_at=now(), config_revision=excluded.config_revision`,
		f.providerID, f.model, f.workspaceID, true, true, raw, revision)
	if err != nil {
		t.Fatalf("写入 model_capability 失败: %v", err)
	}
}

func ai08FiveResults() []desktopModelTestResult {
	return []desktopModelTestResult{
		{Key: "text", Label: "文本与流式输出", OK: true, LatencyMS: 11, Detail: "收到有效文本响应"},
		{Key: "json", Label: "JSON 输出", OK: true, LatencyMS: 12, Detail: "JSON 可解析"},
		{Key: "tools", Label: "原生工具调用", OK: true, LatencyMS: 13, Detail: "收到预期的虚拟工具调用"},
		{Key: "vision", Label: "图片识别", OK: true, LatencyMS: 14, Detail: "识别到红色"},
		{Key: "image_gen", Label: "图片生成", OK: true, LatencyMS: 15, Detail: "收到 image/png 图片"},
	}
}

// TestDesktopSelftestDetailBuildStructure 纯函数锁定统一结构与旧顶层键并存。
func TestDesktopSelftestDetailBuildStructure(t *testing.T) {
	results := ai08FiveResults()
	// 刻意让可选探针失败，验证 derived/顶层键如实反映（核心判定另测）。
	results[2].OK = false // tools
	results[4].OK = false // image_gen
	testedAt := time.Unix(1700000000, 0).UTC()
	d := buildDesktopCapabilityDetail(results, true, true, false, true, false, testedAt)

	if d.Criteria != "desktop-core-text-json" {
		t.Fatalf("criteria 异常: %q（常量 %q）", d.Criteria, desktopCriteriaCoreTextJSON)
	}
	if !d.TestedAt.Equal(testedAt) {
		t.Fatalf("tested_at 应透传: %v", d.TestedAt)
	}
	wantOrder := []string{"text", "json", "tools", "vision", "image_gen"}
	if len(d.Probes) != 5 {
		t.Fatalf("probes 应为 5 项，实际 %d", len(d.Probes))
	}
	for i, wantKey := range wantOrder {
		if d.Probes[i].Key != wantKey {
			t.Fatalf("探针顺序/键不符：位置 %d 期望 %s 实际 %s", i, wantKey, d.Probes[i].Key)
		}
		if d.Probes[i].Label == "" {
			t.Fatalf("探针 %s 缺少 label", wantKey)
		}
	}
	// 顶层旧 5 布尔键与 derived 同源。
	if !d.TextOK || !d.JSONOK || d.ToolsOK || !d.VisionOK || d.ImageGenOK {
		t.Fatalf("顶层旧布尔键异常: %+v", d)
	}
	if d.Derived != (desktopCapabilityDerived{
		TextOK: true, JSONOK: true, ToolsOK: false, VisionOK: true, ImageGenOK: false,
	}) {
		t.Fatalf("derived 异常: %+v", d.Derived)
	}

	raw, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatal(err)
	}
	for _, key := range desktopCapabilityBoolKeys {
		var b bool
		if err := json.Unmarshal(top[key], &b); err != nil {
			t.Fatalf("顶层旧键 %s 必须是布尔值: %v; raw=%s", key, err, string(top[key]))
		}
	}
	if _, ok := top["probes"]; !ok {
		t.Fatal("缺少 probes 数组")
	}
	if _, ok := top["derived"]; !ok {
		t.Fatal("缺少 derived 对象")
	}
	if _, ok := top["criteria"]; !ok {
		t.Fatal("缺少 criteria")
	}
	if _, ok := top["tested_at"]; !ok {
		t.Fatal("缺少 tested_at")
	}

	// 往返解析不丢字段。
	parsed, err := parseDesktopCapabilityDetail(raw)
	if err != nil {
		t.Fatalf("统一结构应可被宽容解析: %v", err)
	}
	if !parsed["text_ok"] || !parsed["json_ok"] || parsed["tools_ok"] || !parsed["vision_ok"] || parsed["image_gen_ok"] {
		t.Fatalf("解析结果异常: %+v", parsed)
	}
}

// TestDesktopSelftestDetailCoreSemantics 锁定 Q4=A 桌面核心口径 text && json。
func TestDesktopSelftestDetailCoreSemantics(t *testing.T) {
	cases := []struct {
		name       string
		text, json bool
		wantCore   bool
	}{
		{"text+json 通过", true, true, true},
		{"text 失败核心失败", false, true, false},
		{"json 失败核心失败", true, false, false},
		{"两者均失败", false, false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := desktopSelfTestCoreOK(tc.text, tc.json); got != tc.wantCore {
				t.Fatalf("desktopSelfTestCoreOK(%v,%v)=%v want %v", tc.text, tc.json, got, tc.wantCore)
			}
		})
	}
	// tools/vision/image_gen 不是核心谓词入参：仅 text/json 决定 allOK，
	// 其失败在落库测试 TestDesktopSelftestDetailSaveAndRevisionGuard 中验证 last_test_ok 不变。
}

// TestDesktopSelftestDetailLegacyParse 覆盖旧 5 布尔 map、derived 回退与错误语义。
func TestDesktopSelftestDetailLegacyParse(t *testing.T) {
	// 1) 旧版落库形状：顶层 5 布尔 map。
	legacy := []byte(`{"text_ok":true,"json_ok":false,"tools_ok":true,"vision_ok":false,"image_gen_ok":true}`)
	caps, err := parseDesktopCapabilityDetail(legacy)
	if err != nil {
		t.Fatalf("旧 map detail 必须可解析: %v", err)
	}
	wantLegacy := map[string]bool{
		"text_ok": true, "json_ok": false, "tools_ok": true, "vision_ok": false, "image_gen_ok": true,
	}
	for k, want := range wantLegacy {
		if caps[k] != want {
			t.Fatalf("旧键 %s=%v want %v（全量 %+v）", k, caps[k], want, caps)
		}
	}

	// 2) 新统一结构：嵌套 probes/derived 不得导致整体解码失败（裁决 A 阻塞点）。
	unified := []byte(`{
		"probes":[{"key":"text","label":"文本","ok":true,"skipped":false,"latency_ms":1,"detail":"ok"}],
		"derived":{"text_ok":true,"json_ok":true,"tools_ok":false,"vision_ok":true,"image_gen_ok":false},
		"criteria":"desktop-core-text-json","tested_at":"2026-12-28T10:00:00Z",
		"text_ok":true,"json_ok":true,"tools_ok":false,"vision_ok":true,"image_gen_ok":false
	}`)
	caps, err = parseDesktopCapabilityDetail(unified)
	if err != nil {
		t.Fatalf("新统一结构必须可解析: %v", err)
	}
	if !caps["text_ok"] || !caps["json_ok"] || caps["tools_ok"] || !caps["vision_ok"] || caps["image_gen_ok"] {
		t.Fatalf("新结构顶层布尔读取异常: %+v", caps)
	}

	// 3) 仅 derived（无顶层旧键）时回退读取。
	derivedOnly := []byte(`{
		"probes":[],"criteria":"desktop-core-text-json",
		"derived":{"text_ok":true,"json_ok":true,"tools_ok":true,"vision_ok":false,"image_gen_ok":true}
	}`)
	caps, err = parseDesktopCapabilityDetail(derivedOnly)
	if err != nil {
		t.Fatalf("derived-only 结构应可解析: %v", err)
	}
	if !caps["text_ok"] || !caps["json_ok"] || !caps["tools_ok"] || caps["vision_ok"] || !caps["image_gen_ok"] {
		t.Fatalf("derived 回退异常: %+v", caps)
	}

	// 4) 顶层键优先于 derived（即使两者不一致）。
	conflict := []byte(`{"text_ok":false,"derived":{"text_ok":true}}`)
	caps, err = parseDesktopCapabilityDetail(conflict)
	if err != nil {
		t.Fatal(err)
	}
	if caps["text_ok"] {
		t.Fatal("顶层旧键必须优先于 derived")
	}

	// 5) 空值/null 容错为空 map；语法错误与顶层非对象仍返回错误（错误返回语义不变）。
	for _, raw := range [][]byte{nil, []byte(""), []byte("   "), []byte("null")} {
		caps, err = parseDesktopCapabilityDetail(raw)
		if err != nil || caps == nil {
			t.Fatalf("空 detail 应返回空 map 且无错误: raw=%q err=%v caps=%v", string(raw), err, caps)
		}
	}
	if _, err := parseDesktopCapabilityDetail([]byte(`{"text_ok":`)); err == nil {
		t.Fatal("非法 JSON 必须返回错误")
	}
	if _, err := parseDesktopCapabilityDetail([]byte(`[1,2,3]`)); err == nil {
		t.Fatal("顶层为数组时必须返回错误（保持旧 map 解码错误语义）")
	}
	// 未知嵌套字段（probes 数组/对象）被忽略，不再整体报错。
	if _, err := parseDesktopCapabilityDetail([]byte(`{"text_ok":true,"probes":[{"x":1}],"extra":{"a":[1]}}`)); err != nil {
		t.Fatalf("未知嵌套字段应被忽略: %v", err)
	}
}

// TestDesktopSelftestDetailSaveAndRevisionGuard 走真实保存链路：统一结构落库、
// 可选探针失败不影响 last_test_ok；config_revision 变化后保存被拒且旧结果不被覆盖；
// GET 自检结果在 revision 不匹配时标记 stale（“结果未生效”语义不变）。
func TestDesktopSelftestDetailSaveAndRevisionGuard(t *testing.T) {
	f := seedDesktopDetailFixture(t, 1)
	withDesktopAIEnabled(t, true)

	// 注册就绪的内存连接与代际，使 saveDesktopModelCapabilities 的连接/授权校验通过。
	connID := uuid.New()
	ready := make(chan struct{})
	close(ready)
	conn := &desktopConnection{
		id: connID, generation: 1, userID: f.userID, sessionID: f.sessionID,
		workspaceID: f.workspaceID, deviceID: f.deviceID, authorizationRev: 1,
		ready: ready, done: make(chan struct{}),
		configs: map[uuid.UUID]int64{f.providerID: 1},
	}
	env.srv.desktop.mu.Lock()
	env.srv.desktop.connections[connID] = conn
	env.srv.desktop.generations[desktopGenerationKey(f.userID, f.workspaceID, f.deviceID)] = 1
	env.srv.desktop.mu.Unlock()
	t.Cleanup(func() {
		env.srv.desktop.mu.Lock()
		delete(env.srv.desktop.connections, connID)
		delete(env.srv.desktop.generations, desktopGenerationKey(f.userID, f.workspaceID, f.deviceID))
		env.srv.desktop.mu.Unlock()
	})

	test := desktopModelTest{
		ID: uuid.New(), UserID: f.userID, SessionID: f.sessionID, WorkspaceID: f.workspaceID,
		DeviceID: f.deviceID, ConnectionID: connID, Generation: 1, RouteRevision: 1, AuthorizationRev: 1,
		ProviderID: f.providerID, Model: f.model, ConfigRevision: 1,
	}
	results := ai08FiveResults()
	// 核心 text/json 通过；tools/vision/image_gen 失败：Q4=A 下 allOK 仍为 true。
	results[2].OK = false
	results[3].OK = false
	results[4].OK = false
	const firstSummary = "AI08 首次保存摘要"
	if err := env.srv.saveDesktopModelCapabilities(test, results, true, true, false, false, false, true, firstSummary); err != nil {
		t.Fatalf("首次保存应成功: %v", err)
	}

	var raw []byte
	var toolsCol, visionCol bool
	var lastTestOK bool
	var lastResult string
	err := env.srv.db.QueryRow(context.Background(), `
		SELECT c.detail, c.tools_ok, c.vision_ok, p.last_test_ok, p.last_test_result
		FROM model_capability c JOIN model_provider p ON p.id=c.provider_id
		WHERE c.provider_id=$1 AND c.model=$2`, f.providerID, f.model).
		Scan(&raw, &toolsCol, &visionCol, &lastTestOK, &lastResult)
	if err != nil {
		t.Fatalf("回读失败: %v", err)
	}
	if !json.Valid(raw) {
		t.Fatalf("detail 必须是合法 JSON: %s", string(raw))
	}
	var detail desktopCapabilityDetail
	if err := json.Unmarshal(raw, &detail); err != nil {
		t.Fatalf("统一结构反序列化失败: %v", err)
	}
	if detail.Criteria != desktopCriteriaCoreTextJSON || len(detail.Probes) != 5 || detail.TestedAt.IsZero() {
		t.Fatalf("落库统一结构异常: %+v", detail)
	}
	if !detail.TextOK || !detail.JSONOK || detail.ToolsOK || detail.VisionOK || detail.ImageGenOK {
		t.Fatalf("顶层旧布尔键与传入不一致: %+v", detail)
	}
	if detail.Derived != (desktopCapabilityDerived{TextOK: true, JSONOK: true}) {
		t.Fatalf("derived 应如实反映可选失败: %+v", detail.Derived)
	}
	if toolsCol || visionCol {
		t.Fatalf("tools_ok/vision_ok 列应保持 false: %v/%v", toolsCol, visionCol)
	}
	// Q4=A：可选探针失败不改变 last_test_ok（核心 text && json 通过）。
	if !lastTestOK || lastResult != firstSummary {
		t.Fatalf("last_test_ok/result 异常: ok=%v result=%q", lastTestOK, lastResult)
	}

	// 配置版本变化（模拟客户端配置已更新）：再次保存必须被拒，且不得覆盖既有结果。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE model_provider SET desktop_config_revision=2 WHERE id=$1`, f.providerID); err != nil {
		t.Fatal(err)
	}
	staleResults := ai08FiveResults()
	staleResults[0].OK = false // 即使本次 text 失败，也不应落库
	if err := env.srv.saveDesktopModelCapabilities(test, staleResults, false, true, true, true, true, false, "过期保存摘要"); err == nil {
		t.Fatal("config_revision 不匹配时保存必须失败（结果未生效）")
	}
	var rawAfter []byte
	var lastResultAfter string
	var lastOKAfter bool
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT c.detail, p.last_test_result, p.last_test_ok
		 FROM model_capability c JOIN model_provider p ON p.id=c.provider_id
		 WHERE c.provider_id=$1 AND c.model=$2`, f.providerID, f.model).
		Scan(&rawAfter, &lastResultAfter, &lastOKAfter); err != nil {
		t.Fatal(err)
	}
	if string(rawAfter) != string(raw) {
		t.Fatalf("过期保存不得覆盖 detail：before=%s after=%s", string(raw), string(rawAfter))
	}
	if lastResultAfter != firstSummary || !lastOKAfter {
		t.Fatalf("过期保存不得覆盖 provider 摘要/状态: %q/%v", lastResultAfter, lastOKAfter)
	}

	// GET /desktop/model-tests/{id} 在 revision 不匹配时标记 stale/config_changed。
	staleTest := desktopModelTest{
		ID: uuid.New(), UserID: f.userID, SessionID: f.sessionID, WorkspaceID: f.workspaceID,
		DeviceID: f.deviceID, ProviderID: f.providerID, Model: f.model, ConfigRevision: 1,
		Status: "completed", Stage: "completed", ExpiresAt: time.Now().Add(time.Minute),
	}
	env.srv.desktop.mu.Lock()
	env.srv.desktop.modelTests[staleTest.ID] = staleTest
	env.srv.desktop.mu.Unlock()
	t.Cleanup(func() {
		env.srv.desktop.mu.Lock()
		delete(env.srv.desktop.modelTests, staleTest.ID)
		env.srv.desktop.mu.Unlock()
	})
	req := httptest.NewRequest(http.MethodGet, "/api/v1/desktop/model-tests/"+staleTest.ID.String(), nil)
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("id", staleTest.ID.String())
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	req = req.WithContext(context.WithValue(req.Context(), ctxMember,
		&identity{UserID: f.userID, SessionID: f.sessionID, WorkspaceID: f.workspaceID, Role: "owner"}))
	req.Header.Set("X-OPS-Desktop-Device", f.deviceID.String())
	rec := httptest.NewRecorder()
	if err := env.srv.desktopGetModelTest(rec, req); err != nil {
		t.Fatalf("GET 自检结果应正常返回 stale 状态: %v", err)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是合法 JSON: %v body=%s", err, rec.Body.String())
	}
	if body["status"] != "stale" || body["stage"] != "config_changed" {
		t.Fatalf("revision 不匹配应标记 stale/config_changed，实际 %v/%v", body["status"], body["stage"])
	}
}

// TestDesktopSelftestDetailRouteReaders 覆盖裁决 A 两处读取器：
// desktopValidateRouteProvider（PUT /desktop/routes 校验）与
// desktopMappedProviderRoute（桌面业务选路）均可解析新统一结构，校验门语义不变。
func TestDesktopSelftestDetailRouteReaders(t *testing.T) {
	f := seedDesktopDetailFixture(t, 1)
	ctx := context.Background()
	pid := f.providerID

	allTrue := buildDesktopCapabilityDetail(ai08FiveResults(), true, true, true, true, true, time.Now().UTC())
	unifiedAll, _ := json.Marshal(allTrue)
	unifiedTextFail, _ := json.Marshal(buildDesktopCapabilityDetail(ai08FiveResults(),
		false, true, true, true, true, time.Now().UTC()))
	unifiedToolsFail, _ := json.Marshal(buildDesktopCapabilityDetail(ai08FiveResults(),
		true, true, false, true, true, time.Now().UTC()))
	unifiedVisionFail, _ := json.Marshal(buildDesktopCapabilityDetail(ai08FiveResults(),
		true, true, true, false, true, time.Now().UTC()))
	unifiedImageFail, _ := json.Marshal(buildDesktopCapabilityDetail(ai08FiveResults(),
		true, true, true, true, false, time.Now().UTC()))
	legacyAll := []byte(`{"text_ok":true,"json_ok":true,"tools_ok":true,"vision_ok":true,"image_gen_ok":true}`)
	derivedOnly, _ := json.Marshal(map[string]any{
		"probes":   []any{},
		"criteria": desktopCriteriaCoreTextJSON,
		"derived": map[string]bool{
			"text_ok": true, "json_ok": true, "tools_ok": true, "vision_ok": true, "image_gen_ok": true,
		},
	})

	// ---- desktopValidateRouteProvider（PUT 校验，事务内） ----
	validateCases := []struct {
		name       string
		raw        []byte
		taskType   string
		wantErrSub string // 空表示期望通过
	}{
		{"新结构全通过-默认任务", unifiedAll, "default", ""},
		{"新结构 text 失败", unifiedTextFail, "default", "文本能力自检"},
		{"新结构 agent_chat tools 失败", unifiedToolsFail, "agent_chat", "工具调用"},
		{"新结构识图 vision 失败", unifiedVisionFail, "metric_screenshot", "识图"},
		{"新结构出图 image_gen 失败", unifiedImageFail, "image_gen", "出图"},
		{"旧 5 布尔 map 全通过", legacyAll, "default", ""},
		{"仅 derived 全通过", derivedOnly, "default", ""},
	}
	for _, tc := range validateCases {
		t.Run("validate/"+tc.name, func(t *testing.T) {
			f.upsertCapability(t, tc.raw, 1)
			tx, err := env.srv.db.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(ctx)
			route := desktopRouteInput{
				TaskType: tc.taskType, ExecutionLocation: "desktop",
				ProviderID: &pid, Model: f.model,
			}
			err = desktopValidateRouteProvider(ctx, tx, route, f.workspaceID, f.userID, f.deviceID)
			if tc.wantErrSub == "" {
				if err != nil {
					t.Fatalf("期望校验通过，实际错误: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErrSub) {
				t.Fatalf("期望错误包含 %q，实际: %v", tc.wantErrSub, err)
			}
		})
	}

	// 注：jsonb 列在写入时即拒绝非法 JSON（22P02），语法错误/顶层非对象的错误语义由
	// TestDesktopSelftestDetailLegacyParse 在解析器层锁定；DB 层只覆盖可入库的合法 JSON。

	// ---- desktopMappedProviderRoute（业务选路） ----
	conn := &desktopConnection{configs: map[uuid.UUID]int64{f.providerID: 1}}
	id := &identity{UserID: f.userID, WorkspaceID: f.workspaceID, Role: "owner"}
	mappedCases := []struct {
		name     string
		raw      []byte
		taskType string
		wantCode string // 空表示期望成功
	}{
		{"新结构全通过", unifiedAll, "default", ""},
		{"新结构 text 失败被门拦截", unifiedTextFail, "default", "desktop_ai_capability_unsupported"},
		{"新结构 agent_chat tools 失败", unifiedToolsFail, "agent_chat", "desktop_ai_capability_unsupported"},
		{"旧 map 全通过", legacyAll, "default", ""},
		{"仅 derived 全通过", derivedOnly, "default", ""},
	}
	for _, tc := range mappedCases {
		t.Run("mapped/"+tc.name, func(t *testing.T) {
			f.upsertCapability(t, tc.raw, 1)
			mapping := desktopRouteInput{
				TaskType: tc.taskType, ExecutionLocation: "desktop", ProviderID: &pid, Model: f.model,
			}
			got, err := env.srv.desktopMappedProviderRoute(ctx, mapping, id, f.deviceID, conn, desktopPolicy{}, 1)
			if tc.wantCode != "" {
				var apiErr *APIError
				if !errors.As(err, &apiErr) || apiErr.Code != tc.wantCode {
					t.Fatalf("期望 APIError %s，实际: %v", tc.wantCode, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("期望选路成功，实际: %v", err)
			}
			if got == nil || got.ProviderID != pid || got.Model != f.model {
				t.Fatalf("返回路由坐标异常: %+v", got)
			}
			if !got.JSONOK || !got.ToolsOK || !got.VisionOK || !got.ImageGenOK {
				t.Fatalf("能力布尔应从 detail 映射到 route: %+v", got)
			}
		})
	}

	// 非法 JSON 在选路读取器同样返回原始解码错误（错误语义不变）。
	f.upsertCapability(t, []byte(`[1,2,3]`), 1)
	mapping := desktopRouteInput{TaskType: "default", ExecutionLocation: "desktop", ProviderID: &pid, Model: f.model}
	if _, err := env.srv.desktopMappedProviderRoute(ctx, mapping, id, f.deviceID, conn, desktopPolicy{}, 1); err == nil {
		t.Fatal("顶层数组 detail 必须返回解码错误")
	}
}
