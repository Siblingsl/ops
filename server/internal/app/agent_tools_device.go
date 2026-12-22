package app

import (
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DEV-DC03-S5（docs/45 §6.1、§6.2、附录 B）：真实手机连接器模型工具目录与工具门薄 handler。
// 命令执行/租约/账本/快照实现归 S1-S4（device_connector_*.go，本文件只读引用）；
// 本文件只做工具注册与两个无内部实现的工具门入口（设备列表、人工接管）。
// 命令结果投影复用 deviceCommandModelProject（device_connector_common.go）。

// deviceConnectorTools 注册 §6.1 的 9 个设备工具。
func deviceConnectorTools() []AgentTool {
	tools := []AgentTool{
		{
			Name: "device_list", Domain: "device", Kind: toolR, Method: http.MethodPost,
			Path:        "/tools/device/devices",
			Description: "列出本人已连接的真实手机（名称、平台、在线、是否有授权）。",
			MinRole:     roleEditor,
		},
		{
			Name: "device_request_target", Domain: "device", Kind: toolR, Method: http.MethodPost,
			Path:        "/tools/device/target-requests",
			Description: "当前没有设备租约时，请用户在本机选择要交给 AI 的手机与权限范围；不要替用户猜测目标。",
			MinRole:     roleEditor,
		},
		{
			Name: "device_request_handoff", Domain: "device", Kind: toolR, Method: http.MethodPost,
			Path:        "/tools/device/handoff",
			Description: "请求人工接管：立即撤销 AI 对手机的授权。",
			MinRole:     roleEditor,
		},
		{
			Name: "device_observe", Domain: "device", Kind: toolR, Method: http.MethodPost,
			Path:        "/tools/device/commands",
			Description: "读取手机当前屏幕截图与设备状态；写动作后必须重新观察，失败不要自动重试。",
			Params:      []ToolParam{pBody("note", `{"type":"string","maxLength":80}`, false, "U")},
			Fixed:       map[string]any{"action": "observe"},
			Project:     deviceCommandModelProject, MinRole: roleEditor,
		},
		{
			Name: "device_tap", Domain: "device", Kind: toolW, Method: http.MethodPost,
			Path:        "/tools/device/commands",
			Description: "点按手机屏幕归一化坐标 (x,y)，0..1。写类动作只生成确认卡，须用户逐张确认后执行。",
			Params: []ToolParam{
				pBody("x", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
				pBody("y", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
				pBody("reason", `{"type":"string","maxLength":120}`, false, "U"),
			},
			Fixed:   map[string]any{"action": "tap"},
			Project: deviceCommandModelProject, MinRole: roleEditor,
		},
		{
			Name: "device_swipe", Domain: "device", Kind: toolW, Method: http.MethodPost,
			Path:        "/tools/device/commands",
			Description: "在手机屏幕上从起点滑到终点（归一化坐标 0..1）。写类动作只生成确认卡，须用户逐张确认后执行。",
			Params: []ToolParam{
				pBody("x1", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
				pBody("y1", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
				pBody("x2", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
				pBody("y2", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
				pBody("duration_ms", `{"type":"integer","minimum":120,"maximum":1500}`, true, "U"),
				pBody("reason", `{"type":"string","maxLength":120}`, false, "U"),
			},
			Fixed:   map[string]any{"action": "swipe"},
			Project: deviceCommandModelProject, MinRole: roleEditor,
		},
		{
			Name: "device_scroll", Domain: "device", Kind: toolW, Method: http.MethodPost,
			Path:        "/tools/device/commands",
			Description: "在手机屏幕上按方向滚动（dx/dy 取 -1/0/1，不能同时为 0）。写类动作只生成确认卡，须用户逐张确认后执行。",
			Params: []ToolParam{
				pBody("x", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
				pBody("y", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
				pBody("dx", `{"type":"integer","enum":[-1,0,1]}`, true, "U"),
				pBody("dy", `{"type":"integer","enum":[-1,0,1]}`, true, "U"),
				pBody("reason", `{"type":"string","maxLength":120}`, false, "U"),
			},
			Fixed:   map[string]any{"action": "scroll"},
			Project: deviceCommandModelProject, MinRole: roleEditor,
		},
		{
			Name: "device_text", Domain: "device", Kind: toolW, Method: http.MethodPost,
			Path:        "/tools/device/commands",
			Description: "向当前文本控件输入 ASCII 文本（1..200 字；非 ASCII 字符会被服务端拒绝：Android/iOS 真机实测中文/emoji/全角标点不会落字，中文请提示用户人工粘贴）。写类动作只生成确认卡，须用户逐张确认后执行。",
			Params: []ToolParam{
				pBody("text", `{"type":"string","minLength":1,"maxLength":200}`, true, "U"),
				pBody("reason", `{"type":"string","maxLength":120}`, false, "U"),
			},
			Fixed:   map[string]any{"action": "text"},
			Project: deviceCommandModelProject, MinRole: roleEditor,
		},
		{
			Name: "device_key", Domain: "device", Kind: toolW, Method: http.MethodPost,
			Path:        "/tools/device/commands",
			Description: "按设备按键（home/back/recents/power/volume_up/volume_down/mute/enter/delete/rotate/notifications/quick_settings/keyboard/wake/paste）。写类动作只生成确认卡，须用户逐张确认后执行。",
			Params: []ToolParam{
				pBody("name", `{"type":"string","enum":["home","back","recents","power","volume_up","volume_down","mute","enter","delete","rotate","notifications","quick_settings","keyboard","wake","paste"]}`, true, "U"),
				pBody("repeat", `{"type":"integer","minimum":1,"maximum":3}`, false, "U"),
				pBody("reason", `{"type":"string","maxLength":120}`, false, "U"),
			},
			Fixed:   map[string]any{"action": "key"},
			Project: deviceCommandModelProject, MinRole: roleEditor,
		},
	}
	// 写类命令的 vision 由运行循环从当前模型能力注入（agentRunState.Vision），模型不可见。
	for i := range tools {
		if tools[i].Kind == toolW {
			tools[i].Human = []HumanField{hBody("vision", schemaBool)}
		}
	}
	return tools
}

// handleToolDeviceList POST /tools/device/devices：工具门设备列表，复用本人设备投影。
func (s *Server) handleToolDeviceList(w http.ResponseWriter, r *http.Request) error {
	return s.handleListAgentDevices(w, r)
}

// handleToolDeviceHandoff POST /tools/device/handoff：无参人工接管。
// 找到当前会话/run 的活动租约即幂等撤销（审计 device_handoff）；无活动租约返回 noop。
func (s *Server) handleToolDeviceHandoff(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	principal := agentPrincipalOf(r.Context())
	if principal == nil || principal.ConversationID == uuid.Nil {
		return deviceErr(DeviceInvalidArgs, "缺少会话上下文")
	}
	var active *deviceGrantActive
	txErr := s.withTx(r.Context(), func(tx pgx.Tx) error {
		var err error
		active, err = deviceGrantActiveForConversation(r.Context(), tx, id, principal.ConversationID, principal.RunID)
		return err
	})
	if txErr != nil {
		return txErr
	}
	if active == nil {
		return ok(w, map[string]any{"status": "no_active_grant", "hint": "当前没有活动设备租约，无需接管。"})
	}
	state, generation, err := s.revokeDeviceGrant(r.Context(), id, active.ID, DeviceAuditHandoff)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{
		"status":     "revoking",
		"grant_id":   active.ID.String(),
		"state":      state,
		"generation": generation,
		"hint":       "已请求人工接管；停止全部设备工具调用，等待用户重新授权。",
	})
}
