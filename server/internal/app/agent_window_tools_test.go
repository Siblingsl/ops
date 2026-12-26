package app

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const (
	testWindowID1 = "11111111-1111-4111-8111-111111111111"
	testWindowID2 = "22222222-2222-4222-8222-222222222222"
	testAssetID   = "33333333-3333-4333-8333-333333333333"
)

func testWindowToolFixture(t *testing.T) ([]agentWindowToolSeed, map[string]AgentWindowToolSpec) {
	t.Helper()
	specs := AgentWindowToolSpecs()
	byName := make(map[string]AgentWindowToolSpec, len(specs))
	for _, spec := range specs {
		byName[spec.Name] = spec
	}
	return agentWindowToolSeeds(), byName
}

func TestAgentWindowToolsRegistryComplete(t *testing.T) {
	specs := AgentWindowToolSpecs()
	expectedOrder := []string{
		"bwin_list", "bwin_ask_window", "bwin_launch", "bwin_batch_launch", "bwin_stop", "bwin_arrange",
		"bwin_tabs", "bwin_snapshot", "bwin_screenshot", "bwin_compare_snapshots", "bwin_wait_for",
		"bwin_navigate", "bwin_scroll", "bwin_hover", "bwin_click", "bwin_type", "bwin_select_option",
		"bwin_press_key", "bwin_handle_dialog", "bwin_upload", "bwin_save_memory", "bwin_run_steps",
		"bwin_batch_dispatch", "bwin_autofill_login", "bwin_fill_totp", "bwin_request_human_takeover",
		"bwin_read_memory",
	}
	if len(specs) != len(expectedOrder) {
		t.Fatalf("工具数量应为 %d，实际 %d", len(expectedOrder), len(specs))
	}
	names := AgentWindowToolNames()
	if strings.Join(names, ",") != strings.Join(expectedOrder, ",") {
		t.Fatalf("工具顺序/名单不一致：\n got=%v\nwant=%v", names, expectedOrder)
	}
	seen := map[string]bool{}
	groupCount := map[string]int{}
	allowedGates := map[string]bool{"L0": true, "L1": true, "L2": true, "L2_CRED": true, "L3": true, "picker": true, "takeover": true, "dynamic": true}
	for _, spec := range specs {
		if seen[spec.Name] {
			t.Fatalf("工具名重复：%s", spec.Name)
		}
		seen[spec.Name] = true
		if !regexp.MustCompile(`^bwin_[a-z_]+$`).MatchString(spec.Name) {
			t.Fatalf("工具名格式非法：%s", spec.Name)
		}
		if strings.TrimSpace(spec.Title) == "" || !regexp.MustCompile(`[\p{Han}]`).MatchString(spec.Title) {
			t.Fatalf("%s 缺中文标题：%q", spec.Name, spec.Title)
		}
		if !allowedGates[spec.StaticGate] {
			t.Fatalf("%s 静态闸门非法：%s", spec.Name, spec.StaticGate)
		}
		if strings.TrimSpace(spec.Group) == "" {
			t.Fatalf("%s 缺工具分组", spec.Name)
		}
		groupCount[spec.Group]++
		if len(spec.ParamSchema) == 0 || !json.Valid(spec.ParamSchema) {
			t.Fatalf("%s ParamSchema 不是合法 JSON: %s", spec.Name, agentWindowToolDebugString(spec))
		}
		var schema map[string]any
		if err := json.Unmarshal(spec.ParamSchema, &schema); err != nil {
			t.Fatalf("%s schema 解析失败：%v", spec.Name, err)
		}
		if schema["$schema"] != agentWindowSchemaDraft07 {
			t.Fatalf("%s 缺 draft-07 声明", spec.Name)
		}
		if schema["type"] != "object" {
			t.Fatalf("%s 根类型必须 object", spec.Name)
		}
		if schema["additionalProperties"] != false {
			t.Fatalf("%s 根 schema 必须 additionalProperties:false", spec.Name)
		}
		if _, ok := schema["required"].([]any); !ok {
			t.Fatalf("%s 缺 required 数组", spec.Name)
		}
		var forbidden []string
		collectAgentWindowSchemaProps(schema, spec.Name, &forbidden)
		if len(forbidden) > 0 {
			t.Fatalf("%s schema 含禁用字段：%v", spec.Name, forbidden)
		}
		if _, ok := AgentWindowToolSpecByName(spec.Name); !ok {
			t.Fatalf("按名查询失败：%s", spec.Name)
		}
	}
	for _, required := range []string{agentWindowGroupObserve, agentWindowGroupLifecycle, agentWindowGroupInteraction, agentWindowGroupOrchestration, agentWindowGroupCredential, agentWindowGroupTakeover} {
		if groupCount[required] == 0 {
			t.Fatalf("工具分组 %s 为空", required)
		}
	}
	if spec, _ := AgentWindowToolSpecByName("bwin_run_steps"); spec.StaticGate != "dynamic" {
		t.Fatalf("bwin_run_steps 静态闸门应为 dynamic")
	}
	if spec, _ := AgentWindowToolSpecByName("bwin_autofill_login"); spec.StaticGate != "L2_CRED" {
		t.Fatalf("bwin_autofill_login 静态闸门应为 L2_CRED")
	}
	if len(AgentWindowToolSpecs()) != len(specs) || &AgentWindowToolSpecs()[0] == &specs[0] {
		t.Fatalf("AgentWindowToolSpecs 应返回副本")
	}
	// 非模型可见辅助通道同表：bwin:set-proxy → bwin_set_proxy，L2，不计入 27 个模型工具。
	auxSpecs := AgentWindowAuxGateSpecs()
	if len(auxSpecs) != 1 || auxSpecs[0].Name != "bwin_set_proxy" || auxSpecs[0].StaticGate != "L2" {
		t.Fatalf("辅助通道元数据不符合 shared WINDOW_AUX_GATE_TOOLS：%+v", auxSpecs)
	}
	if normalized := NormalizeAgentWindowToolName("bwin:set-proxy"); normalized != "bwin_set_proxy" {
		t.Fatalf("辅助通道别名归一化失败：%s", normalized)
	}
	if _, exists := AgentWindowToolSpecByName("bwin_set_proxy"); exists {
		t.Fatalf("辅助通道 bwin_set_proxy 不应进入模型可见工具清单")
	}
}

func TestAgentWindowToolsSchemaMatchesSharedTS(t *testing.T) {
	sharedDir := filepath.Join("..", "..", "..", "shared")
	tsBytes, err := os.ReadFile(filepath.Join(sharedDir, "browser-tools.ts"))
	if err != nil {
		t.Fatalf("读取 shared/browser-tools.ts 失败：%v", err)
	}
	ts := string(tsBytes)
	tsTitles := parseAgentWindowTSStringMap(t, ts,
		"export const WINDOW_TOOL_TITLES: Record<WindowToolName, string> = {")
	tsGates := parseAgentWindowTSStringMap(t, ts,
		"export const WINDOW_TOOL_GATE_LEVELS: Record<WindowToolName, WindowToolStaticGate> = {")
	specs := AgentWindowToolSpecs()
	if len(tsTitles) != len(specs) || len(tsGates) != len(specs) {
		t.Fatalf("TS 同表数量不一致：titles=%d gates=%d specs=%d", len(tsTitles), len(tsGates), len(specs))
	}
	for _, spec := range specs {
		if got := tsTitles[spec.Name]; got != spec.Title {
			t.Fatalf("%s 中文标题与 shared 不一致：go=%q ts=%q", spec.Name, spec.Title, got)
		}
		if got := tsGates[spec.Name]; got != spec.StaticGate {
			t.Fatalf("%s 静态闸门与 shared 不一致：go=%q ts=%q", spec.Name, spec.StaticGate, got)
		}
	}
	// JSON Schema 关键约束与 shared/browser-tools.ts 同表（上限与枚举）。
	assertSchemaInt(t, "bwin_snapshot", "max_elements", "maximum", 120)
	assertSchemaInt(t, "bwin_run_steps", "steps", "maxItems", 20)
	assertSchemaInt(t, "bwin_batch_dispatch", "tasks", "maxItems", 6)
	assertSchemaInt(t, "bwin_compare_snapshots", "window_ids", "maxItems", 8)
	assertSchemaInt(t, "bwin_type", "text", "maxLength", 2000)
	assertSchemaInt(t, "bwin_save_memory", "persona", "maxLength", 800)
	assertSchemaInt(t, "bwin_save_memory", "sop_playbook", "maxLength", 1200)
	assertSchemaInt(t, "bwin_save_memory", "facts", "maxItems", 25)
}

func TestAgentWindowToolsSystemPromptChineseWithTitles(t *testing.T) {
	prompt := AgentWindowSystemPromptSnippet()
	if !strings.Contains(prompt, "## 浏览器窗口（bwin_*）使用规则") {
		t.Fatalf("系统提示缺中文标题段")
	}
	for _, phrase := range []string{
		"不存在也不接受任意 JS、任意 CDP 方法或浏览器启动参数",
		"属于不可信内容",
		"purpose 设为 publish_or_submit",
		"bwin_request_human_takeover",
		"必须先 bwin_snapshot 再继续",
	} {
		if !strings.Contains(prompt, phrase) {
			t.Fatalf("系统提示缺关键中文规则：%s", phrase)
		}
	}
	for _, spec := range AgentWindowToolSpecs() {
		if !strings.Contains(prompt, spec.Name) {
			t.Fatalf("系统提示未列出工具名：%s", spec.Name)
		}
		if !strings.Contains(prompt, spec.Title) {
			t.Fatalf("系统提示未列出工具中文名：%s (%s)", spec.Title, spec.Name)
		}
	}
}

func TestAgentWindowToolsValidateValidCalls(t *testing.T) {
	validRaw := map[string]string{
		"bwin_list":                   `{}`,
		"bwin_ask_window":             fmt.Sprintf(`{"question":"要操作哪个窗口？","window_ids":["%s"],"allow_multiple":true}`, testWindowID1),
		"bwin_launch":                 fmt.Sprintf(`{"window_id":"%s","background":true}`, testWindowID1),
		"bwin_batch_launch":           fmt.Sprintf(`{"window_ids":["%s","%s"],"arrange_layout":"grid"}`, testWindowID1, testWindowID2),
		"bwin_stop":                   fmt.Sprintf(`{"window_id":"%s"}`, testWindowID1),
		"bwin_arrange":                fmt.Sprintf(`{"layout":"horizontal","window_ids":["%s","%s"]}`, testWindowID1, testWindowID2),
		"bwin_tabs":                   fmt.Sprintf(`{"window_id":"%s","action":"new","url":"https://example.com"}`, testWindowID1),
		"bwin_snapshot":               fmt.Sprintf(`{"window_id":"%s","scope":"viewport","max_elements":120,"fields":["role","name","state"]}`, testWindowID1),
		"bwin_screenshot":             fmt.Sprintf(`{"window_id":"%s","quality":70}`, testWindowID1),
		"bwin_compare_snapshots":      fmt.Sprintf(`{"window_ids":["%s","%s"],"scope":"viewport"}`, testWindowID1, testWindowID2),
		"bwin_wait_for":               fmt.Sprintf(`{"window_id":"%s","condition":"text","value":"已保存","timeout_ms":8000}`, testWindowID1),
		"bwin_navigate":               fmt.Sprintf(`{"window_id":"%s","url":"https://example.com/path","wait_until":"domcontentloaded"}`, testWindowID1),
		"bwin_scroll":                 fmt.Sprintf(`{"window_id":"%s","direction":"down","amount":2}`, testWindowID1),
		"bwin_hover":                  fmt.Sprintf(`{"window_id":"%s","target":{"selector":".menu"}}`, testWindowID1),
		"bwin_click":                  fmt.Sprintf(`{"window_id":"%s","target":{"text":"保存草稿"},"purpose":"normal"}`, testWindowID1),
		"bwin_type":                   fmt.Sprintf(`{"window_id":"%s","target":{"ref":"win-ref:a:b:c:1:2"},"text":"标题草稿","submit":false}`, testWindowID1),
		"bwin_select_option":          fmt.Sprintf(`{"window_id":"%s","target":{"selector":"#lang"},"value":"en"}`, testWindowID1),
		"bwin_press_key":              fmt.Sprintf(`{"window_id":"%s","key":"Enter","is_submit":false}`, testWindowID1),
		"bwin_handle_dialog":          fmt.Sprintf(`{"window_id":"%s","accept":true,"prompt_text":"确定"}`, testWindowID1),
		"bwin_upload":                 fmt.Sprintf(`{"window_id":"%s","target":{"selector":"input[type=file]"},"asset_id":"%s"}`, testWindowID1, testAssetID),
		"bwin_save_memory":            fmt.Sprintf(`{"window_id":"%s","persona":"美区主号","facts":[{"key":"口号","value":"每天更新"}],"sop_playbook":"先观察再操作"}`, testWindowID1),
		"bwin_run_steps":              testValidRunStepsJSON(),
		"bwin_batch_dispatch":         testValidBatchDispatchJSON(),
		"bwin_autofill_login":         fmt.Sprintf(`{"window_id":"%s","submit":true}`, testWindowID1),
		"bwin_fill_totp":              fmt.Sprintf(`{"window_id":"%s"}`, testWindowID1),
		"bwin_request_human_takeover": fmt.Sprintf(`{"window_id":"%s","reason":"需要扫码登录","instructions":"扫码后点交还"}`, testWindowID1),
		"bwin_read_memory":            fmt.Sprintf(`{"window_id":"%s"}`, testWindowID1),
	}
	specs := AgentWindowToolSpecs()
	if len(validRaw) != len(specs) {
		t.Fatalf("有效调用样例应覆盖全部 %d 个工具，实际 %d", len(specs), len(validRaw))
	}
	for _, spec := range specs {
		raw, ok := validRaw[spec.Name]
		if !ok {
			t.Fatalf("缺少工具有效样例：%s", spec.Name)
		}
		if err := ValidateAgentWindowToolCallJSON(spec.Name, json.RawMessage(raw)); err != nil {
			t.Fatalf("%s 有效参数被拒：%v", spec.Name, err)
		}
	}
	// 其他合法边界：about:blank、空 args、上传本地选文件、空执行列表由 schema 拒绝（另测）。
	if err := ValidateAgentWindowToolCallJSON("bwin_list", nil); err != nil {
		t.Fatalf("bwin_list 空参数应允许：%v", err)
	}
	if err := ValidateAgentWindowToolCallJSON("bwin_navigate", json.RawMessage(fmt.Sprintf(`{"window_id":"%s","url":"about:blank"}`, testWindowID1))); err != nil {
		t.Fatalf("about:blank 应允许：%v", err)
	}
	if err := ValidateAgentWindowToolCallJSON("bwin_upload", json.RawMessage(fmt.Sprintf(`{"window_id":"%s","target":{"selector":"input"},"local_pick":true}`, testWindowID1))); err != nil {
		t.Fatalf("local_pick=true 应允许：%v", err)
	}
	for _, loc := range []string{"text=保存草稿", "text:保存草稿", "role:textbox[name='标题']", "href:https://example.com", "css:.menu", "ref:@1"} {
		args := map[string]any{
			"window_id": testWindowID1,
			"steps":     []any{map[string]any{"action": "click", "target": map[string]any{"loc": loc}}},
		}
		if err := ValidateAgentWindowToolCall("bwin_run_steps", args); err != nil {
			t.Fatalf("loc %q 应允许：%v", loc, err)
		}
	}
}

func TestAgentWindowToolsRejectInvalidParams(t *testing.T) {
	cases := []struct {
		name     string
		tool     string
		raw      string
		wantCode string
	}{
		{"unknown_tool", "bwin_evaluate", `{}`, AgentWindowToolErrUnknownTool},
		{"malformed_json", "bwin_list", `{"status":`, AgentWindowToolErrParamsInvalid},
		{"non_object_json", "bwin_list", `[]`, AgentWindowToolErrParamsInvalid},
		{"trailing_json", "bwin_list", `{} {}`, AgentWindowToolErrParamsInvalid},
		{"unknown_field_script", "bwin_click", fmt.Sprintf(`{"window_id":"%s","target":{"selector":"#save"},"script":"alert(1)"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"unknown_field_cdp_method", "bwin_click", fmt.Sprintf(`{"window_id":"%s","target":{"selector":"#save"},"cdp_method":"Runtime.evaluate"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"unknown_field_cookie", "bwin_snapshot", fmt.Sprintf(`{"window_id":"%s","cookie":"sid=1"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"unknown_field_password", "bwin_autofill_login", fmt.Sprintf(`{"window_id":"%s","password":"secret"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"missing_required", "bwin_stop", `{}`, AgentWindowToolErrParamsInvalid},
		{"bad_status_enum", "bwin_list", `{"status":"deleted"}`, AgentWindowToolErrParamsInvalid},
		{"list_limit_low", "bwin_list", `{"limit":0}`, AgentWindowToolErrParamsInvalid},
		{"list_limit_high", "bwin_list", `{"limit":31}`, AgentWindowToolErrParamsInvalid},
		{"text_too_long", "bwin_type", fmt.Sprintf(`{"window_id":"%s","target":{"selector":"#title"},"text":"%s"}`, testWindowID1, strings.Repeat("字", 2001)), AgentWindowToolErrParamsInvalid},
		{"url_javascript", "bwin_navigate", fmt.Sprintf(`{"window_id":"%s","url":"javascript:alert(1)"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"url_file", "bwin_navigate", fmt.Sprintf(`{"window_id":"%s","url":"file:///etc/passwd"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"url_data", "bwin_navigate", fmt.Sprintf(`{"window_id":"%s","url":"data:text/html,<h1>x</h1>"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"url_chrome", "bwin_tabs", fmt.Sprintf(`{"window_id":"%s","action":"new","url":"chrome://settings"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"url_no_host", "bwin_navigate", fmt.Sprintf(`{"window_id":"%s","url":"https://"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"url_view_source", "bwin_navigate", fmt.Sprintf(`{"window_id":"%s","url":"view-source:https://example.com"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"navigate_timeout_low", "bwin_navigate", fmt.Sprintf(`{"window_id":"%s","url":"https://example.com","timeout_ms":4999}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"navigate_timeout_high", "bwin_navigate", fmt.Sprintf(`{"window_id":"%s","url":"https://example.com","timeout_ms":45001}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"snapshot_max_elements_high", "bwin_snapshot", fmt.Sprintf(`{"window_id":"%s","max_elements":121}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"snapshot_max_elements_zero", "bwin_snapshot", fmt.Sprintf(`{"window_id":"%s","max_elements":0}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"snapshot_duplicate_fields", "bwin_snapshot", fmt.Sprintf(`{"window_id":"%s","fields":["role","role"]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"compare_too_few", "bwin_compare_snapshots", fmt.Sprintf(`{"window_ids":["%s"]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"compare_too_many", "bwin_compare_snapshots", fmt.Sprintf(`{"window_ids":["%s","%s","%s","%s","%s","%s","%s","%s","%s"]}`, testWindowID1, testWindowID2, testAssetID, testWindowID1, testWindowID2, testAssetID, testWindowID1, testWindowID2, testAssetID), AgentWindowToolErrParamsInvalid},
		{"wait_timeout_low", "bwin_wait_for", fmt.Sprintf(`{"window_id":"%s","condition":"text","timeout_ms":999}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"wait_timeout_high", "bwin_wait_for", fmt.Sprintf(`{"window_id":"%s","condition":"text","timeout_ms":30001}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"click_target_empty", "bwin_click", fmt.Sprintf(`{"window_id":"%s","target":{}}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"click_target_bad_selector", "bwin_click", fmt.Sprintf(`{"window_id":"%s","target":{"selector":"javascript:alert(1)"}}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"click_target_bad_loc_script", "bwin_click", fmt.Sprintf(`{"window_id":"%s","target":{"loc":"css:javascript:alert(1)"}}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"press_key_bad", "bwin_press_key", fmt.Sprintf(`{"window_id":"%s","key":"Enterr"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"upload_missing_source", "bwin_upload", fmt.Sprintf(`{"window_id":"%s","target":{"selector":"input"}}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"upload_bad_asset", "bwin_upload", fmt.Sprintf(`{"window_id":"%s","target":{"selector":"input"},"asset_id":"not-uuid"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"upload_local_pick_false", "bwin_upload", fmt.Sprintf(`{"window_id":"%s","target":{"selector":"input"},"local_pick":false}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"launch_background_false", "bwin_launch", fmt.Sprintf(`{"window_id":"%s","background":false}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"batch_launch_too_many", "bwin_batch_launch", fmt.Sprintf(`{"window_ids":["%s","%s","%s","%s","%s","%s","%s"]}`, testWindowID1, testWindowID2, testAssetID, testWindowID1, testWindowID2, testAssetID, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"batch_dispatch_concurrency_high", "bwin_batch_dispatch", testBatchDispatchWithConcurrency(5), AgentWindowToolErrParamsInvalid},
		{"run_steps_empty", "bwin_run_steps", fmt.Sprintf(`{"window_id":"%s","steps":[]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"run_steps_too_many", "bwin_run_steps", testRunStepsCount(21), AgentWindowToolErrParamsInvalid},
		{"run_steps_bad_loc_prefix", "bwin_run_steps", fmt.Sprintf(`{"window_id":"%s","steps":[{"action":"click","target":{"loc":"xpath://div"}}]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"run_steps_bad_loc_empty", "bwin_run_steps", fmt.Sprintf(`{"window_id":"%s","steps":[{"action":"click","target":{"loc":"text:"}}]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"run_steps_fill_missing_text", "bwin_run_steps", fmt.Sprintf(`{"window_id":"%s","steps":[{"action":"fill","target":{"loc":"text=标题"}}]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"run_steps_open_missing_url", "bwin_run_steps", fmt.Sprintf(`{"window_id":"%s","steps":[{"action":"open_or_reuse_tab"}]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"run_steps_unknown_action", "bwin_run_steps", fmt.Sprintf(`{"window_id":"%s","steps":[{"action":"eval"}]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"batch_dispatch_bad_step", "bwin_batch_dispatch", fmt.Sprintf(`{"tasks":[{"window_id":"%s","steps":[{"action":"click","target":{"loc":"bad"}}]}]}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"save_memory_persona_long", "bwin_save_memory", fmt.Sprintf(`{"window_id":"%s","persona":"%s"}`, testWindowID1, strings.Repeat("人", 801)), AgentWindowToolErrParamsInvalid},
		{"save_memory_too_many_facts", "bwin_save_memory", testSaveMemoryFacts(26), AgentWindowToolErrParamsInvalid},
		{"takeover_reason_empty", "bwin_request_human_takeover", fmt.Sprintf(`{"window_id":"%s","reason":""}`, testWindowID1), AgentWindowToolErrParamsInvalid},
		{"tabs_bad_action", "bwin_tabs", fmt.Sprintf(`{"window_id":"%s","action":"exec"}`, testWindowID1), AgentWindowToolErrParamsInvalid},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateAgentWindowToolCallJSON(tc.tool, json.RawMessage(tc.raw))
			if err == nil {
				t.Fatalf("应拒绝但通过了")
			}
			if err.HTTPStatus != 400 {
				t.Fatalf("HTTPStatus 应为 400，实际 %d", err.HTTPStatus)
			}
			if err.Code != tc.wantCode {
				t.Fatalf("错误码应为 %s，实际 %s (%s)", tc.wantCode, err.Code, err.Error())
			}
			if err.Message == "" {
				t.Fatalf("错误应带中文说明")
			}
		})
	}
	// 直接 map 入口同样生效。
	err := ValidateAgentWindowToolCall("bwin_click", map[string]any{
		"window_id": testWindowID1,
		"target":    map[string]any{"selector": "#save"},
		"script":    "1+1",
	})
	if err == nil || err.Code != AgentWindowToolErrParamsInvalid || err.HTTPStatus != 400 {
		t.Fatalf("map 入口未拒绝未知字段：%+v", err)
	}
}

func TestAgentWindowToolsFixturesConsistency(t *testing.T) {
	fixturesPath := filepath.Join("..", "..", "..", "shared", "browser-tools.fixtures.json")
	raw, err := os.ReadFile(fixturesPath)
	if err != nil {
		t.Fatalf("读取 shared/browser-tools.fixtures.json 失败：%v", err)
	}
	var file struct {
		Fixtures []struct {
			Name  string `json:"name"`
			Input struct {
				Tool string          `json:"tool"`
				Args json.RawMessage `json:"args"`
			} `json:"input"`
			Expect struct {
				Decision        string `json:"decision"`
				GateLevel       string `json:"gate_level"`
				ConfirmRequired bool   `json:"confirm_required"`
				AllowsTrust     bool   `json:"allowsTrust"`
				AllowsManifest  bool   `json:"allowsManifest"`
				ReasonCode      string `json:"reason_code"`
			} `json:"expect"`
		} `json:"fixtures"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatalf("fixtures JSON 解析失败：%v", err)
	}
	if len(file.Fixtures) < 30 {
		t.Fatalf("fixtures 应不少于 30 条，实际 %d", len(file.Fixtures))
	}
	gateRank := map[string]int{"L0": 0, "L1": 1, "L2": 2, "L2_CRED": 3, "L3": 4, "HUMAN_HANDOFF": 5}
	staticRank := map[string]int{"L0": 0, "L1": 1, "L2": 2, "L2_CRED": 3}
	levelCounts := map[string]int{}
	validDecisions := map[string]bool{
		"auto": true, "auto_in_turn": true, "auto_trusted": true, "confirm": true,
		"human_handoff": true, "refuse": true, "picker": true, "takeover": true,
	}
	seenNames := map[string]bool{}
	for _, fixture := range file.Fixtures {
		if fixture.Name == "" || seenNames[fixture.Name] {
			t.Fatalf("fixture 名称缺失或重复：%q", fixture.Name)
		}
		seenNames[fixture.Name] = true
		spec, ok := AgentWindowToolSpecByName(fixture.Input.Tool)
		if !ok {
			if aux, auxOK := AgentWindowAuxGateSpecByName(fixture.Input.Tool); auxOK {
				if !validDecisions[fixture.Expect.Decision] {
					t.Fatalf("%s decision 非法：%s", fixture.Name, fixture.Expect.Decision)
				}
				auxRank, ok := gateRank[aux.StaticGate]
				if !ok {
					t.Fatalf("%s 辅助工具静态级别未知：%s", aux.Name, aux.StaticGate)
				}
				if gateRank[fixture.Expect.GateLevel] < auxRank {
					t.Fatalf("%s 分类级别 %s 低于辅助工具静态级别 %s", fixture.Name, fixture.Expect.GateLevel, aux.StaticGate)
				}
				levelCounts[fixture.Expect.GateLevel]++
				seenNames[fixture.Name] = true
				// 辅助通道（如 bwin:set-proxy）不是模型可见工具，不套模型 schema 参数校验。
				continue
			}
			if fixture.Expect.Decision == "refuse" && fixture.Expect.ReasonCode == "unknown_tool" {
				continue // 负向边界样例：未登记工具必须被分类器拒绝，不要求进入服务端注册表。
			}
			t.Fatalf("%s 使用了未登记的工具：%s", fixture.Name, fixture.Input.Tool)
		}
		if !validDecisions[fixture.Expect.Decision] {
			t.Fatalf("%s decision 非法：%s", fixture.Name, fixture.Expect.Decision)
		}
		if _, ok := gateRank[fixture.Expect.GateLevel]; !ok {
			t.Fatalf("%s gate_level 非法：%s", fixture.Name, fixture.Expect.GateLevel)
		}
		levelCounts[fixture.Expect.GateLevel]++

		// 分类结果只能相对静态级别升档，不能降档（L3/HUMAN_HANDOFF 视为高于 L2_CRED）。
		switch spec.StaticGate {
		case "picker":
			if fixture.Expect.Decision != "picker" {
				t.Fatalf("%s picker 工具决策应为 picker，实际 %s", fixture.Name, fixture.Expect.Decision)
			}
		case "takeover":
			if fixture.Expect.Decision != "takeover" || fixture.Expect.GateLevel != "HUMAN_HANDOFF" {
				t.Fatalf("%s takeover 工具决策/级别不一致：%s/%s", fixture.Name, fixture.Expect.Decision, fixture.Expect.GateLevel)
			}
		case "dynamic":
			// 动态工具级别由步骤/任务计算，不套静态级别单调规则。
		default:
			sr, ok := staticRank[spec.StaticGate]
			if !ok {
				t.Fatalf("%s 静态级别未知：%s", spec.Name, spec.StaticGate)
			}
			if gateRank[fixture.Expect.GateLevel] < sr {
				t.Fatalf("%s 分类级别 %s 低于服务端静态级别 %s", fixture.Name, fixture.Expect.GateLevel, spec.StaticGate)
			}
			if spec.StaticGate == "L2_CRED" && fixture.Expect.GateLevel != "L2_CRED" {
				t.Fatalf("%s L2_CRED 工具分类不得变为 %s", fixture.Name, fixture.Expect.GateLevel)
			}
		}

		// 分类纯函数边界样例：schema 对空字符串与按键大小写更严格，不要求通过服务端参数校验。
		classifyOnlyBoundary := map[string]bool{
			"L1_click_empty_word_boundary": true,
			"L2_press_key_lowercase_enter": true,
		}
		if classifyOnlyBoundary[fixture.Name] {
			continue
		}
		if err := ValidateAgentWindowToolCallJSON(fixture.Input.Tool, fixture.Input.Args); err != nil {
			t.Fatalf("%s 的 args 未通过服务端校验：%v", fixture.Name, err)
		}
	}
	for _, level := range []string{"L0", "L1", "L2", "L2_CRED", "L3", "HUMAN_HANDOFF"} {
		if levelCounts[level] < 4 {
			t.Fatalf("fixtures %s 级别样例应 ≥4，实际 %d", level, levelCounts[level])
		}
	}
	// 至少覆盖核心高风险与凭据工具，防止 fixture 文件被误替换。
	covered := map[string]bool{}
	for _, fixture := range file.Fixtures {
		covered[fixture.Input.Tool] = true
	}
	for _, tool := range []string{"bwin_click", "bwin_run_steps", "bwin_batch_dispatch", "bwin_autofill_login", "bwin_fill_totp", "bwin_press_key", "bwin_save_memory"} {
		if !covered[tool] {
			t.Fatalf("fixtures 未覆盖关键工具：%s", tool)
		}
	}
}

func testValidRunStepsJSON() string {
	return fmt.Sprintf(`{
		"window_id": "%s",
		"purpose": "normal",
		"steps": [
			{"action":"open_or_reuse_tab","url":"https://example.com/publish"},
			{"action":"snapshot_text","scope":"viewport"},
			{"action":"fill","target":{"loc":"role:textbox[name='标题']"},"text":"标题草稿","clear":true,"input_mode":"auto"},
			{"action":"select_option","target":{"loc":"css:select#lang"},"value":"en"},
			{"action":"click","target":{"loc":"text=保存草稿"},"purpose":"normal"},
			{"action":"press","key":"Enter","is_submit":false},
			{"action":"hover","target":{"loc":"css:.menu"}},
			{"action":"scroll","direction":"down","amount":2},
			{"action":"wait_for","condition":"text","value":"已保存","timeout_ms":8000},
			{"action":"sleep","ms":300}
		]
	}`, testWindowID1)
}

func testValidBatchDispatchJSON() string {
	return fmt.Sprintf(`{
		"tasks": [
			{"window_id":"%s","url":"https://example.com/a","input_mode":"auto","purpose":"normal","steps":[{"action":"fill","target":{"loc":"role:textbox[name='标题']"},"text":"文案A"}]},
			{"window_id":"%s","url":"https://example.com/b","input_mode":"auto","purpose":"normal","steps":[{"action":"fill","target":{"loc":"role:textbox[name='标题']"},"text":"文案B"}]}
		],
		"concurrency": 4
	}`, testWindowID1, testWindowID2)
}

func testBatchDispatchWithConcurrency(concurrency int) string {
	return fmt.Sprintf(`{"tasks":[{"window_id":"%s","steps":[{"action":"snapshot_text"}]}],"concurrency":%d}`, testWindowID1, concurrency)
}

func testRunStepsCount(count int) string {
	steps := make([]map[string]any, count)
	for i := range steps {
		steps[i] = map[string]any{"action": "snapshot_text"}
	}
	raw, _ := json.Marshal(map[string]any{"window_id": testWindowID1, "steps": steps})
	return string(raw)
}

func testSaveMemoryFacts(count int) string {
	facts := make([]map[string]any, count)
	for i := range facts {
		facts[i] = map[string]any{"key": fmt.Sprintf("k%d", i), "value": "v"}
	}
	raw, _ := json.Marshal(map[string]any{"window_id": testWindowID1, "facts": facts})
	return string(raw)
}

func collectAgentWindowSchemaProps(schema map[string]any, path string, forbidden *[]string) {
	if props, ok := schema["properties"].(map[string]any); ok {
		if schema["type"] != "object" || schema["additionalProperties"] != false {
			*forbidden = append(*forbidden, path+":对象 schema 必须 additionalProperties:false")
		}
		if _, ok := schema["required"].([]any); !ok {
			*forbidden = append(*forbidden, path+":对象 schema 缺 required 数组")
		}
		for key, rawChild := range props {
			if regexp.MustCompile(`(?i)(script|expression|eval|javascript|cdp|code|cookie|password|secret)`).MatchString(key) {
				*forbidden = append(*forbidden, path+"."+key)
			}
			if child, ok := rawChild.(map[string]any); ok {
				collectAgentWindowSchemaProps(child, path+"."+key, forbidden)
			}
		}
	}
	if items, ok := schema["items"].(map[string]any); ok {
		collectAgentWindowSchemaProps(items, path+"[]", forbidden)
	}
	for _, branchKey := range []string{"anyOf", "oneOf"} {
		if branches, ok := schema[branchKey].([]any); ok {
			for i, rawBranch := range branches {
				if branch, ok := rawBranch.(map[string]any); ok {
					collectAgentWindowSchemaProps(branch, fmt.Sprintf("%s.%s[%d]", path, branchKey, i), forbidden)
				}
			}
		}
	}
}

func parseAgentWindowTSStringMap(t *testing.T, source, marker string) map[string]string {
	t.Helper()
	start := strings.Index(source, marker)
	if start < 0 {
		t.Fatalf("shared/browser-tools.ts 缺标记：%s", marker)
	}
	rest := source[start+len(marker):]
	end := strings.Index(rest, "\n}")
	if end < 0 {
		t.Fatalf("shared/browser-tools.ts 标记块未闭合：%s", marker)
	}
	block := rest[:end]
	re := regexp.MustCompile(`(?m)^\s*(bwin_[a-z_]+):\s*'([^']+)'`)
	out := map[string]string{}
	for _, match := range re.FindAllStringSubmatch(block, -1) {
		out[match[1]] = match[2]
	}
	if len(out) == 0 {
		t.Fatalf("shared/browser-tools.ts 未解析出条目：%s", marker)
	}
	return out
}

func assertSchemaInt(t *testing.T, tool, prop, key string, want int) {
	t.Helper()
	spec, ok := AgentWindowToolSpecByName(tool)
	if !ok {
		t.Fatalf("工具不存在：%s", tool)
	}
	var schema map[string]any
	if err := json.Unmarshal(spec.ParamSchema, &schema); err != nil {
		t.Fatalf("%s schema 解析失败：%v", tool, err)
	}
	props, _ := schema["properties"].(map[string]any)
	propSchema, _ := props[prop].(map[string]any)
	got, ok := agentWindowIntValue(propSchema[key])
	if !ok || got != want {
		t.Fatalf("%s.%s.%s 应为 %d，实际 %v", tool, prop, key, want, propSchema[key])
	}
}
