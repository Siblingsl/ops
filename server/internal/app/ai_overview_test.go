package app

// AI-09（docs/52 §4.8 / §4.4 流程 D，docs/53 §4.9）：GET /ai/overview 测试。
// 覆盖：HTTP 契约、成员可读（editor/viewer）、admin_override 桌面 null、
// 无密钥字段、issues ①～⑱ 纯函数表驱动、roles 影响/覆盖数、tasks 68 目录、
// 桌面限制、只读不改数据。不删/跳/放宽任何既有测试。

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func ai09Bool(v bool) *bool { return &v }

func ai09FindIssue(list []AIOverviewIssue, code string) *AIOverviewIssue {
	for i := range list {
		if list[i].Code == code {
			return &list[i]
		}
	}
	return nil
}

func ai09ProvMap(s aiOverviewSnapshot) map[uuid.UUID]aiOverviewSnapProvider {
	m := map[uuid.UUID]aiOverviewSnapProvider{}
	for _, p := range s.Providers {
		m[p.ID] = p
	}
	return m
}

// ai09BaseSnap 构造一份全绿快照，供 issues 表驱动用例逐项破坏。
func ai09BaseSnap() aiOverviewSnapshot {
	pid := uuid.MustParse("11111111-1111-4111-8111-111111111111")
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	key := func(model string) string { return aiOverviewCapKey(pid, model) }
	s := aiOverviewSnapshot{
		Providers: []aiOverviewSnapProvider{{
			ID: pid, Name: "测试供应商", BaseURL: "https://ai.example.test/v1",
			KeyMask: "sk-***abcd", Status: "active", Models: []string{"m-main", "m-vis", "m-img", "m-audio"},
			CircuitState: "closed",
		}},
		Routes: map[string]aiOverviewSnapRoute{
			"default":           {ProviderID: &pid, Model: "m-main"},
			"metric_screenshot": {ProviderID: &pid, Model: "m-vis"},
			"image_gen":         {ProviderID: &pid, Model: "m-img"},
			"asr":               {ProviderID: &pid, Model: "m-audio"},
			"tts":               {ProviderID: &pid, Model: "m-audio"},
			"realtime":          {ProviderID: &pid, Model: "m-audio"},
			"tier_economy":      {ProviderID: &pid, Model: "m-main"},
		},
		Caps: map[string]Capability{
			key("m-main"):  {Model: "m-main", ToolsOK: ai09Bool(true), VisionOK: ai09Bool(true), TestedAt: &now},
			key("m-vis"):   {Model: "m-vis", VisionOK: ai09Bool(true), TestedAt: &now},
			key("m-audio"): {Model: "m-audio", TestedAt: &now},
		},
		AudioOK: map[string]*bool{
			key("m-audio"): ai09Bool(true),
		},
		TokensToday:        10,
		LimitEnabled:       true,
		DailyTokens:        1000,
		SamplingConfigured: true,
		WeeklyDraftEnabled: true,
		Search:             AIOverviewSearch{Configured: true, ProviderKind: "native", Status: "enabled"},
		Desktop: &AIOverviewDesktop{
			Available: true, GlobalEnabled: true, PolicyEnabled: true, AllowMemberEndpoints: true,
			AuthorizationRevision: 3, DeviceCount: 1, OnlineConnections: 1,
			RouteRevision: 5, Applied: true,
		},
	}
	return s
}

// ---------- HTTP 契约 ----------

func TestAIOverviewHTTPContract(t *testing.T) {
	st, body := env.do("GET", "/api/v1/ai/overview", nil)
	if st != http.StatusOK {
		t.Fatalf("GET /ai/overview => %d %s", st, body)
	}
	// 无密钥字段：不得出现密文列名、明文 key 或播种的开发密钥。
	for _, secret := range []string{"api_key_enc", `"api_key"`, "local-dev-key", "test-key"} {
		if bytes.Contains(body, []byte(secret)) {
			t.Fatalf("overview 响应不得包含 %q：%s", secret, body)
		}
	}

	var resp AIOverviewResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		t.Fatalf("响应不是合法 JSON：%v\n%s", err, body)
	}
	if len(resp.Tasks) != len(aiTaskTypes()) || len(resp.Tasks) != 68 {
		t.Fatalf("tasks 必须为注册表 68 个真实路由键，got %d（注册表 %d）", len(resp.Tasks), len(aiTaskTypes()))
	}
	if len(resp.Roles) != 8 {
		t.Fatalf("roles 应有 8 张角色卡，got %d", len(resp.Roles))
	}
	if resp.Readiness.Issues == nil || resp.Issues == nil {
		t.Fatal("issues 必须为数组（空态为 []，不能为 null）")
	}
	if len(resp.Providers) == 0 {
		t.Fatal("dev 测试环境应播种本地模拟供应商")
	}
	if resp.Settings.AILimitDailyTokens <= 0 {
		t.Fatalf("settings.ai_limit_daily_tokens 应有默认值：%+v", resp.Settings)
	}
	if resp.Search.Status == "" {
		t.Fatal("search.status 不能为空（unconfigured/enabled/disabled）")
	}

	// tasks 与注册表逐项一致，且带齐冻结字段。
	byType := map[string]AIOverviewTask{}
	for _, task := range resp.Tasks {
		byType[task.TaskType] = task
		if task.Label == "" || task.Group == "" || task.Kind == "" {
			t.Fatalf("task %s 缺少 label/group/kind：%+v", task.TaskType, task)
		}
		if task.InferredSource == "" {
			t.Fatalf("task %s 缺少 inferred_source", task.TaskType)
		}
	}
	for _, taskType := range aiTaskTypes() {
		if _, ok := byType[taskType]; !ok {
			t.Fatalf("tasks 缺少注册表键 %s", taskType)
		}
	}
	// 别名/外部项不进 tasks，但在独立数组说明（Q2=A）。
	for _, alias := range resp.TaskAliases {
		if alias.TaskType == "image_alt" && alias.AliasOf != "metric_screenshot" {
			t.Fatalf("image_alt 别名指向错误：%+v", alias)
		}
		if _, ok := byType[alias.TaskType]; ok {
			t.Fatalf("别名 %s 不得进入 tasks 路由目录", alias.TaskType)
		}
	}
	foundExternal := false
	for _, ext := range resp.ExternalTasks {
		if ext.TaskType == "hot_search" && ext.ExternalConfig == "search_source" {
			foundExternal = true
		}
		if _, ok := byType[ext.TaskType]; ok {
			t.Fatalf("外部项 %s 不得进入 tasks 路由目录", ext.TaskType)
		}
	}
	if !foundExternal {
		t.Fatal("external_tasks 必须包含 hot_search → search_source")
	}

	// 既有 /ai/status 字段保持不变（AI-09 不得改既有接口）。
	st, statusBody := env.do("GET", "/api/v1/ai/status", nil)
	if st != http.StatusOK {
		t.Fatalf("GET /ai/status => %d", st)
	}
	var statusMap map[string]json.RawMessage
	if err := json.Unmarshal(statusBody, &statusMap); err != nil {
		t.Fatal(err)
	}
	wantKeys := map[string]bool{"ready": true, "vision_route": true, "image_route": true, "tokens_today": true}
	if len(statusMap) != len(wantKeys) {
		t.Fatalf("/ai/status 字段集合被改动：%s", statusBody)
	}
	for k := range wantKeys {
		if _, ok := statusMap[k]; !ok {
			t.Fatalf("/ai/status 缺少既有字段 %s", k)
		}
	}
}

// ---------- 非 owner 成员可读 ----------

func TestAIOverviewMemberReadable(t *testing.T) {
	for _, role := range []string{"editor", "viewer"} {
		var inv struct {
			Code string `json:"code"`
		}
		env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites",
			map[string]any{"role": role, "max_uses": 1, "days": 1}, &inv)
		member := env.registerClient(t, "ai09-"+role+"-"+uuid.NewString()[:8], testPassword)
		if st, body := member.do("POST", "/api/v1/workspaces/join", map[string]any{"code": inv.Code, "switch": true}); st != http.StatusOK {
			member.restore(env)
			t.Fatalf("%s join: %d %s", role, st, body)
		}
		var me struct {
			CSRF string `json:"csrf_token"`
		}
		member.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
		member.csrf = me.CSRF

		var resp AIOverviewResponse
		member.mustJSON(t, "GET", "/api/v1/ai/overview", nil, &resp)
		if len(resp.Tasks) != 68 {
			t.Fatalf("%s 可读但 tasks 数量异常：%d", role, len(resp.Tasks))
		}
		if resp.Desktop == nil || !resp.Desktop.Available {
			t.Fatalf("%s 普通成员应拿到桌面只读投影（非 null）：%+v", role, resp.Desktop)
		}
		member.restore(env)
	}
}

// ---------- admin_override 桌面信息 null ----------

func TestAIOverviewAdminOverrideDesktopNull(t *testing.T) {
	wsID := env.me(t).Workspace.ID
	// 夹具 owner 不是超管；按 d132 既有模式登录永久超管 skyeder 进入代访问。
	st, body := env.do("POST", "/api/v1/auth/login", map[string]string{"username": "skyeder", "password": testAdminPassword})
	if st != http.StatusOK {
		t.Fatalf("登录超管失败：%d %s", st, body)
	}
	defer func() {
		// 无论断言是否失败都恢复 owner 会话，避免污染同包后续用例。
		if rst, rb := env.do("POST", "/api/v1/auth/login", map[string]string{"username": "owner", "password": testPassword}); rst != http.StatusOK {
			t.Errorf("恢复 owner 会话失败：%d %s", rst, rb)
		}
		env.csrf = env.me(t).CSRF
	}()
	env.csrf = env.me(t).CSRF

	env.mustJSON(t, "POST", "/api/v1/admin/workspaces/"+wsID+"/enter", map[string]any{}, nil)
	var me struct {
		AdminOverride bool   `json:"admin_override"`
		CSRF          string `json:"csrf_token"`
	}
	env.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
	if !me.AdminOverride {
		t.Fatal("前置条件失败：admin_override 未生效")
	}
	env.csrf = me.CSRF

	var resp AIOverviewResponse
	env.mustJSON(t, "GET", "/api/v1/ai/overview", nil, &resp)
	if resp.Desktop != nil {
		t.Fatalf("admin_override 时 desktop 必须为 null（按 /desktop/policy 现有策略），got %+v", resp.Desktop)
	}
	for _, issue := range resp.Issues {
		if strings.HasPrefix(issue.Code, "desktop_") {
			t.Fatalf("admin_override 不可读桌面时不得生成桌面 issue：%s", issue.Code)
		}
	}

	env.mustJSON(t, "POST", "/api/v1/admin/workspaces/exit", map[string]any{}, nil)
}

// ---------- issues ①～⑱ 表驱动（纯函数） ----------

func TestAIOverviewIssuesBranches(t *testing.T) {
	cases := []struct {
		name     string
		wantCode string
		wantSev  string
		setup    func(*aiOverviewSnapshot)
	}{
		{"① 无供应商", "ai_no_provider", "error", func(s *aiOverviewSnapshot) { s.Providers = nil }},
		{"② 缺 default 路由", "ai_default_route_missing", "error", func(s *aiOverviewSnapshot) { delete(s.Routes, "default") }},
		{"③ default 供应商停用", "ai_default_provider_unavailable", "error", func(s *aiOverviewSnapshot) { s.Providers[0].Status = "disabled" }},
		{"④ 主模型未自检", "ai_main_model_not_tested", "warning", func(s *aiOverviewSnapshot) {
			pid := s.Providers[0].ID
			delete(s.Caps, aiOverviewCapKey(pid, "m-main"))
		}},
		{"⑤ 主模型 tools_ok=false", "ai_main_tools_unavailable", "error", func(s *aiOverviewSnapshot) {
			pid := s.Providers[0].ID
			c := s.Caps[aiOverviewCapKey(pid, "m-main")]
			c.ToolsOK = ai09Bool(false)
			s.Caps[aiOverviewCapKey(pid, "m-main")] = c
		}},
		{"⑥ 无视觉路由", "ai_vision_route_missing", "warning", func(s *aiOverviewSnapshot) { delete(s.Routes, "metric_screenshot") }},
		{"⑦ 视觉能力失败", "ai_vision_capability_failed", "error", func(s *aiOverviewSnapshot) {
			pid := s.Providers[0].ID
			c := s.Caps[aiOverviewCapKey(pid, "m-vis")]
			c.VisionOK = ai09Bool(false)
			s.Caps[aiOverviewCapKey(pid, "m-vis")] = c
		}},
		{"⑧ 无 image_gen 专属路由", "ai_image_gen_route_missing", "warning", func(s *aiOverviewSnapshot) { delete(s.Routes, "image_gen") }},
		{"⑨ 语音路由缺失", "ai_voice_route_missing", "warning", func(s *aiOverviewSnapshot) {
			delete(s.Routes, "asr")
			delete(s.Routes, "tts")
			delete(s.Routes, "realtime")
		}},
		{"⑩ 语音能力错配", "ai_voice_route_mismatch", "error", func(s *aiOverviewSnapshot) {
			pid := s.Providers[0].ID
			s.AudioOK[aiOverviewCapKey(pid, "m-audio")] = ai09Bool(false)
		}},
		{"⑪ 预算达 80%", "ai_budget_near_limit", "warning", func(s *aiOverviewSnapshot) { s.TokensToday = 850 }},
		{"⑫ 预算达 100%", "ai_budget_exceeded", "error", func(s *aiOverviewSnapshot) { s.TokensToday = 1000 }},
		{"⑬ 供应商熔断", "ai_provider_circuit_open", "error", func(s *aiOverviewSnapshot) { s.Providers[0].CircuitState = "open" }},
		{"⑭ 桌面全局开关关", "desktop_global_disabled", "warning", func(s *aiOverviewSnapshot) { s.Desktop.GlobalEnabled = false }},
		{"⑮ 桌面工作区策略关", "desktop_policy_disabled", "warning", func(s *aiOverviewSnapshot) { s.Desktop.PolicyEnabled = false }},
		{"⑯ 无本机设备", "desktop_device_offline", "warning", func(s *aiOverviewSnapshot) {
			s.Desktop.DeviceCount = 0
			s.Desktop.OnlineConnections = 0
		}},
		{"⑯ 桌面通道离线", "desktop_device_offline", "warning", func(s *aiOverviewSnapshot) {
			s.Desktop.DeviceCount = 2
			s.Desktop.OnlineConnections = 0
		}},
		{"⑰ 路由版本过期/草稿未应用", "desktop_route_revision_stale", "warning", func(s *aiOverviewSnapshot) {
			s.Desktop.StaleRouteDevices = 1
		}},
		{"⑱ 授权版本变更", "desktop_authorization_revision_changed", "error", func(s *aiOverviewSnapshot) {
			s.Desktop.StaleAuthConnections = 1
		}},
	}

	// 全绿基线不应产生任何 issue（防止误报）。
	healthy := ai09BaseSnap()
	if got := buildAIOverviewIssues(healthy, ai09ProvMap(healthy)); len(got) != 0 {
		t.Fatalf("全绿快照不应有 issue，got %+v", got)
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			snap := ai09BaseSnap()
			tc.setup(&snap)
			issues := buildAIOverviewIssues(snap, ai09ProvMap(snap))
			issue := ai09FindIssue(issues, tc.wantCode)
			if issue == nil {
				t.Fatalf("缺少 %s；实际 issues=%+v", tc.wantCode, issues)
			}
			if issue.Severity != tc.wantSev {
				t.Fatalf("%s severity=%s，want %s", tc.wantCode, issue.Severity, tc.wantSev)
			}
			if issue.Message == "" || issue.ActionLabel == "" || issue.ActionTarget == "" {
				t.Fatalf("%s 文案/动作不完整：%+v", tc.wantCode, issue)
			}
			// action_target 只允许内部路由/锚点，禁止外部 URL。
			if strings.Contains(issue.ActionTarget, "://") || !strings.HasPrefix(issue.ActionTarget, "/") {
				t.Fatalf("%s action_target 必须是内部路由：%q", tc.wantCode, issue.ActionTarget)
			}
		})
	}
}

// ---------- roles 影响数/覆盖数与来源 ----------

func TestAIOverviewRolesCountsAndSources(t *testing.T) {
	snap := ai09BaseSnap()
	// 显式覆盖一个默认继承任务 outline。
	pid := snap.Providers[0].ID
	snap.Routes["outline"] = aiOverviewSnapRoute{ProviderID: &pid, Model: "m-main"}

	resp := buildAIOverview(snap)
	roles := map[string]AIOverviewRole{}
	for _, role := range resp.Roles {
		roles[role.Key] = role
	}

	writing := roles["writing"]
	if writing.Source != "custom" || writing.OverrideCount != 1 {
		t.Fatalf("writing 角色来源/覆盖数错误：%+v", writing)
	}
	if writing.AffectedCount <= 0 {
		t.Fatalf("writing 影响数应统计继承 default 的任务，got %d", writing.AffectedCount)
	}
	affectedBefore := writing.AffectedCount
	// 再显式覆盖一个继承任务，影响数应恰好减 1。
	snap.Routes["title"] = aiOverviewSnapRoute{ProviderID: &pid, Model: "m-main"}
	resp2 := buildAIOverview(snap)
	for _, role := range resp2.Roles {
		if role.Key == "writing" {
			if role.AffectedCount != affectedBefore-1 {
				t.Fatalf("新增显式覆盖后影响数应 %d→%d，got %d", affectedBefore, affectedBefore-1, role.AffectedCount)
			}
			if role.OverrideCount != 1 {
				t.Fatalf("title 不是 writing 角色槽位，override_count 不应增加：%d", role.OverrideCount)
			}
		}
	}

	economy := roles["economy"]
	if economy.Source != "custom" || economy.OverrideCount != 1 || economy.AffectedCount <= 0 {
		t.Fatalf("economy 角色应识别 tier_economy 覆盖与受影响任务：%+v", economy)
	}
	quality := roles["quality"]
	if quality.Source != "inherit_default" || quality.OverrideCount != 0 {
		t.Fatalf("quality 无 tier_quality 时应继承 default：%+v", quality)
	}
	vision := roles["vision"]
	if vision.Source != "custom" || vision.OverrideCount != 1 || vision.Model != "m-vis" {
		t.Fatalf("vision 角色错误：%+v", vision)
	}
	search := roles["search"]
	if search.Source != "external_configured" {
		t.Fatalf("search 角色应为外部配置来源：%+v", search)
	}
}

// ---------- tasks 目录字段（注册表 68 + 能力标记） ----------

func TestAIOverviewTasksCatalogFields(t *testing.T) {
	st, body := env.do("GET", "/api/v1/ai/overview", nil)
	if st != http.StatusOK {
		t.Fatalf("GET overview => %d %s", st, body)
	}
	var resp AIOverviewResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		t.Fatal(err)
	}
	byType := map[string]AIOverviewTask{}
	for _, task := range resp.Tasks {
		byType[task.TaskType] = task
	}
	embedding, ok := byType["embedding"]
	if !ok || embedding.DesktopSupported || !embedding.AgentPerm || embedding.Requires != "embedding" {
		t.Fatalf("embedding 标记错误：%+v", embedding)
	}
	imageGen := byType["image_gen"]
	if imageGen.Requires != "image_gen" || imageGen.InheritKey != "self" {
		t.Fatalf("image_gen 应为 self + requires image_gen：%+v", imageGen)
	}
	agentChat := byType["agent_chat"]
	if agentChat.Requires != "tools" || !agentChat.AgentPerm {
		t.Fatalf("agent_chat 标记错误：%+v", agentChat)
	}
	asr := byType["asr"]
	if asr.Requires != "audio" || !asr.DesktopSupported {
		t.Fatalf("asr 标记错误：%+v", asr)
	}
	// 每个任务都带继承键与桌面/智能体标记（布尔字段必须存在，JSON 反序列化零值也可断言语义）。
	for _, task := range resp.Tasks {
		if task.InheritKey == "" && task.Kind != "default" {
			t.Fatalf("task %s 缺少 inherit_key", task.TaskType)
		}
	}
}

// ---------- admin_override 纯函数层：desktop=nil 时跳过桌面 issues ----------

func TestAIOverviewDesktopNilSkipsIssues(t *testing.T) {
	snap := ai09BaseSnap()
	snap.Desktop = nil
	resp := buildAIOverview(snap)
	if resp.Desktop != nil {
		t.Fatal("Desktop 应为 null")
	}
	for _, issue := range resp.Issues {
		if strings.HasPrefix(issue.Code, "desktop_") {
			t.Fatalf("desktop=nil 时不得生成桌面 issue：%s", issue.Code)
		}
	}
	if resp.Readiness.DesktopApplied {
		t.Fatal("desktop 不可读时 desktop_applied 必须为 false")
	}
}

// ---------- 空态：无供应商/缺 default，readiness=false ----------

func TestAIOverviewEmptyState(t *testing.T) {
	resp := buildAIOverview(aiOverviewSnapshot{})
	if resp.Readiness.Ready || resp.Readiness.ServerReady {
		t.Fatal("空快照 readiness 必须为 false")
	}
	if ai09FindIssue(resp.Issues, "ai_no_provider") == nil {
		t.Fatal("空态必须有 ① ai_no_provider")
	}
	if ai09FindIssue(resp.Issues, "ai_default_route_missing") == nil {
		t.Fatal("空态必须有 ② ai_default_route_missing")
	}
	if len(resp.Tasks) != 68 {
		t.Fatalf("即使空态任务目录仍应为 68，got %d", len(resp.Tasks))
	}
	for _, task := range resp.Tasks {
		if task.InferredSource != "unconfigured" {
			t.Fatalf("空态任务 %s 应为 unconfigured，got %s", task.TaskType, task.InferredSource)
		}
	}
}

// ---------- 只读：GET 前后关键表计数不变 ----------

func TestAIOverviewReadOnlyDoesNotMutate(t *testing.T) {
	ctx := context.Background()
	tables := []string{
		"model_provider", "model_route", "model_capability", "app_setting",
		"desktop_route", "desktop_route_state", "desktop_ai_policy",
		"crawl_source", "ai_call", "desktop_device",
	}
	counts := map[string]int64{}
	for _, table := range tables {
		var n int64
		if err := env.srv.db.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		counts[table] = n
	}

	for i := 0; i < 2; i++ {
		st, body := env.do("GET", "/api/v1/ai/overview", nil)
		if st != http.StatusOK {
			t.Fatalf("GET overview => %d %s", st, body)
		}
	}

	for _, table := range tables {
		var n int64
		if err := env.srv.db.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil {
			t.Fatalf("recount %s: %v", table, err)
		}
		if n != counts[table] {
			t.Fatalf("GET /ai/overview 不得写表 %s：before=%d after=%d", table, counts[table], n)
		}
	}
}
