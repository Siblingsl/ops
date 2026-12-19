package app

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// DEV-DC03-S5（docs/45 §3.4、§3.5、§5.1、§6、§10.7）：目录/路由/开关/侧问与委派/快照入模型接线核验。
// 内部实现复用 S1-S4；本文件只断言 S5 收口面。

func TestDeviceConnectorCatalogShape(t *testing.T) {
	expected := map[string]struct {
		kind    ToolKind
		method  string
		path    string
		fixed   string
		project bool
	}{
		"device_list":            {toolR, "POST", "/tools/device/devices", "", false},
		"device_request_target":  {toolR, "POST", "/tools/device/target-requests", "", false},
		"device_request_handoff": {toolR, "POST", "/tools/device/handoff", "", false},
		"device_observe":         {toolR, "POST", "/tools/device/commands", "observe", true},
		"device_tap":             {toolW, "POST", "/tools/device/commands", "tap", true},
		"device_swipe":           {toolW, "POST", "/tools/device/commands", "swipe", true},
		"device_scroll":          {toolW, "POST", "/tools/device/commands", "scroll", true},
		"device_text":            {toolW, "POST", "/tools/device/commands", "text", true},
		"device_key":             {toolW, "POST", "/tools/device/commands", "key", true},
	}
	deviceCount := 0
	for _, tool := range agentCatalog() {
		if tool.Domain == "device" {
			deviceCount++
		}
	}
	for name, want := range expected {
		tool := agentTool(name)
		if tool == nil {
			t.Errorf("缺少设备工具 %s", name)
			continue
		}
		if tool.Kind != want.kind {
			t.Errorf("%s 类别 %s，期望 %s", name, tool.Kind, want.kind)
		}
		if tool.Method != want.method || tool.Path != want.path {
			t.Errorf("%s 路由 %s %s，期望 %s %s", name, tool.Method, tool.Path, want.method, want.path)
		}
		if tool.MinRole != roleEditor {
			t.Errorf("%s 最低角色 %s，期望 editor", name, tool.MinRole)
		}
		if want.fixed != "" {
			if fixed, _ := tool.Fixed["action"].(string); fixed != want.fixed {
				t.Errorf("%s 固定动作 %q，期望 %q", name, fixed, want.fixed)
			}
		}
		if want.project && tool.Project == nil {
			t.Errorf("%s 缺少模型投影（内部字段剥离）", name)
		}
		// 红线：设备工具名称/描述不得含批量、全部、定时、脚本类字样。
		low := strings.ToLower(tool.Name + " " + tool.Description)
		for _, tok := range []string{"batch", "all", "execute_all", "script", "shell", "schedule", "cron"} {
			if strings.Contains(low, tok) {
				t.Errorf("%s 名称/描述含禁用字样 %s", name, tok)
			}
		}
	}
	if deviceCount != 9 {
		t.Errorf("device 域工具数 %d，期望 9", deviceCount)
	}
	// G8/R-3/R-5 真机实测（rt-r235-o5 / r45-ios text-oracle / rt-r5-ios-text）：Android 与 iOS 文本输入均仅 ASCII 落地，
	// v1 工具描述须如实限制双平台并提示中文人工粘贴（不得暗示 iOS 可输入中文）。
	if textTool := agentTool("device_text"); textTool != nil && (!strings.Contains(textTool.Description, "ASCII") || !strings.Contains(textTool.Description, "中文") || !strings.Contains(textTool.Description, "iOS")) {
		t.Errorf("device_text 描述须写明仅 ASCII（Android/iOS）与中文人工粘贴，实际 %q", textTool.Description)
	}
}

func TestDeviceConnectorFeatureDefaultOff(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "")
	st := &agentRunState{ConversationID: uuid.New(), Vision: true}
	if agentDomainFeatureAllowed(st, "device") {
		t.Fatal("device_connector 默认关闭时，device 域不应可见")
	}
	t.Setenv(agentWorkbenchFeatureEnv, deviceConnectorFeature)
	if !agentDomainFeatureAllowed(st, "device") {
		t.Fatal("device_connector 开启后，device 域应可见")
	}
}

func TestDeviceConnectorRoutesRegistered(t *testing.T) {
	want := []string{
		"POST /api/v1/desktop/device-connectors/sync",
		"GET /api/v1/agent/devices",
		"GET /api/v1/agent/device/capabilities",
		"POST /api/v1/agent/conversations/{id}/device-grants",
		"GET /api/v1/agent/conversations/{id}/device-grants",
		"GET /api/v1/agent/conversations/{id}/device-target-requests",
		"POST /api/v1/agent/device-target-requests/{id}/dismiss",
		"DELETE /api/v1/agent/device-grants/{id}",
		"POST /api/v1/agent/device-grants/{id}/handoff",
		"GET /api/v1/agent/device-grants/pending",
		"POST /api/v1/agent/device-grants/{id}/device-ack",
		"POST /api/v1/tools/device/devices",
		"POST /api/v1/tools/device/target-requests",
		"POST /api/v1/tools/device/handoff",
		"POST /api/v1/tools/device/commands",
		"POST /api/v1/agent/device/commands",
		"POST /api/v1/agent/device/cards/{card_id}/cancel",
		"GET /api/v1/agent/device/commands/pending",
		"POST /api/v1/agent/device/commands/{id}/dispatch",
		"POST /api/v1/agent/device/commands/{id}/receipt",
		"GET /api/v1/agent/device/commands",
		"GET /api/v1/agent/device/snapshots/{id}",
	}
	routes := map[string]bool{}
	for _, r := range agentRouteList(env.srv.Router()) {
		routes[r.Method+" "+r.Path] = true
	}
	for _, route := range want {
		if !routes[route] {
			t.Errorf("未注册路由 %s", route)
		}
	}
}

func TestDeviceConnectorSideAndDelegationGuard(t *testing.T) {
	seed := dc03SeedGrant(t, "act")
	side := &agentRunState{Kind: "side", ConversationID: seed.convID}
	for _, name := range []string{"device_request_target", "device_tap", "device_text", "device_key"} {
		tool := agentTool(name)
		if tool == nil {
			t.Fatalf("缺少工具 %s", name)
		}
		if agentRunToolAllowed(side, tool, seed.seed.identity) {
			t.Errorf("旁问会话不应放行设备工具 %s", name)
		}
	}
	// v1：子智能体委派白名单不包含任何 device_* 工具（§6.7）。
	delegated, err := delegationAllowedTools(nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"device_list", "device_observe", "device_tap", "device_text"} {
		if slices.Contains(delegated, name) {
			t.Errorf("委派白名单不应包含设备工具 %s", name)
		}
	}
}

// TestDeviceObserveImageReachesModel：observe 快照挂到 tool 结果消息后，
// 组装模型消息时按 own run + st.Vision + 每消息 ≤4 图规则转成 msg.Images。
func TestDeviceObserveImageReachesModel(t *testing.T) {
	seed := dc03SeedGrant(t, "act")
	snapshotID, _, _, _, err := env.srv.storeDeviceSnapshot(seed.ctx, seed.workspaceID, seed.userID,
		seed.convID, seed.runID, seed.seed.deviceID, uuid.Nil, dc03ImageBytes(t, 300, 400))
	if err != nil {
		t.Fatal(err)
	}

	st := &agentRunState{
		WorkspaceID: seed.workspaceID, UserID: seed.userID,
		ConversationID: seed.convID, Vision: true,
	}
	msg, err := env.srv.agentMessageForModel(seed.ctx, st, seed.seed.identity, agentRawMessage{
		Role:        "tool",
		ToolName:    "device_observe",
		ToolCallID:  "call-device-observe",
		Content:     `{"action":"observe","snapshot_id":"` + snapshotID.String() + `"}`,
		Attachments: []uuid.UUID{snapshotID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !st.Vision {
		t.Fatal("测试基线应为看图模型")
	}
	if len(msg.Images) == 0 {
		t.Fatal("observe 快照未挂到 tool 消息")
	}
	if len(msg.Images) > agentMaxImagesToModel {
		t.Fatalf("图片数 %d 超过每消息上限 %d", len(msg.Images), agentMaxImagesToModel)
	}
	if !strings.HasPrefix(msg.Images[0], "data:image/png;base64,") {
		t.Fatalf("快照数据 URL 形态异常：%s", msg.Images[0][:min(40, len(msg.Images[0]))])
	}

	// 非看图模型不挂图。
	noVision := &agentRunState{WorkspaceID: seed.workspaceID, UserID: seed.userID, ConversationID: seed.convID, Vision: false}
	msgNV, err := env.srv.agentMessageForModel(context.Background(), noVision, seed.seed.identity, agentRawMessage{
		Role: "tool", ToolName: "device_observe", ToolCallID: "call-device-observe",
		Content: `{"snapshot_id":"` + snapshotID.String() + `"}`, Attachments: []uuid.UUID{snapshotID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(msgNV.Images) != 0 {
		t.Fatal("非看图模型不应收到 observe 截图")
	}
}
