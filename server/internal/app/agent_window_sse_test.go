// BW-13：窗口域 SSE 事件载荷契约测试（docs/50 §6.3 / §12.2 R8/R9/R14/R15）。
package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
)

type agentWindowTestEvent struct {
	Seq  int64
	Type string
	Raw  string
}

func readAgentWindowTestEvents(t *testing.T, conversationID uuid.UUID) []agentWindowTestEvent {
	t.Helper()
	rows, err := env.srv.db.Query(context.Background(), `SELECT event_seq,type,payload::text
		FROM agent_event WHERE conversation_id=$1 ORDER BY event_seq`, conversationID)
	if err != nil {
		t.Fatalf("读取 agent_event 失败：%v", err)
	}
	defer rows.Close()
	var out []agentWindowTestEvent
	for rows.Next() {
		var e agentWindowTestEvent
		if err := rows.Scan(&e.Seq, &e.Type, &e.Raw); err != nil {
			t.Fatalf("扫描 agent_event 失败：%v", err)
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("遍历 agent_event 失败：%v", err)
	}
	return out
}

func agentWindowTestKeys(t *testing.T, raw string) map[string]any {
	t.Helper()
	var payload map[string]any
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		t.Fatalf("事件载荷不是合法 JSON 对象：%v raw=%s", err, raw)
	}
	return payload
}

func TestAgentWindowSSEEventNamesMatchSharedContract(t *testing.T) {
	sourceBytes, err := os.ReadFile(filepath.Join("..", "..", "..", "shared", "agent-events.ts"))
	if err != nil {
		t.Fatalf("读取 shared/agent-events.ts 失败：%v", err)
	}
	source := string(sourceBytes)
	for _, name := range []string{
		AgentWindowEventStep, AgentWindowEventStatus, AgentWindowEventTakeoverRequested, AgentWindowEventMemoryUpdated,
	} {
		if !strings.Contains(source, "'"+name+"'") {
			t.Fatalf("shared/agent-events.ts 缺少事件名 %s", name)
		}
	}
}

func filterAgentWindowTestEvents(events []agentWindowTestEvent, types ...string) []agentWindowTestEvent {
	want := map[string]bool{}
	for _, item := range types {
		want[item] = true
	}
	out := events[:0]
	for _, event := range events {
		if want[event.Type] {
			out = append(out, event)
		}
	}
	return out
}

func TestAgentWindowSSEStatusStepMemoryPayloads(t *testing.T) {
	conversation := env.createConversation(t, map[string]any{})
	defer deleteConversations(t, conversation.ID)
	ctx := context.Background()
	srv := env.srv

	if err := srv.emitAgentWindowStatus(ctx, conversation.ID, nil, AgentWindowSSEStatusPayload{
		WindowID: "11111111-1111-4111-8111-111111111111", SandboxStatus: "running",
		ControlState: "agent_controlled", Epoch: 3,
	}); err != nil {
		t.Fatalf("emitAgentWindowStatus 失败：%v", err)
	}
	if err := srv.emitAgentWindowStep(ctx, conversation.ID, nil, AgentWindowSSEStepPayload{
		WindowID: "11111111-1111-4111-8111-111111111111", WindowLabel: "#1 美区主号",
		StepID: "step-1", Tool: "bwin_type", Title: "", Detail: "已填写「标题」输入框（42 字）",
		Status: "ok", StartedAt: "2026-12-26T09:31:02+08:00", DurationMS: 1280, Epoch: 3,
	}); err != nil {
		t.Fatalf("emitAgentWindowStep 失败：%v", err)
	}
	if err := srv.emitAgentWindowMemoryUpdated(ctx, conversation.ID, nil, AgentWindowSSEMemoryUpdatedPayload{
		WindowID: "11111111-1111-4111-8111-111111111111", HasMemory: true,
	}); err != nil {
		t.Fatalf("emitAgentWindowMemoryUpdated 失败：%v", err)
	}
	if err := srv.emitAgentWindowTakeoverRequested(ctx, conversation.ID, nil, AgentWindowSSETakeoverRequestedPayload{
		WindowID: "11111111-1111-4111-8111-111111111111", WindowLabel: "#1 美区主号",
		Reason: "需要你完成验证码验证", Instructions: "请在窗口中完成验证码后交还 AI",
		ConfirmID: "confirm-1",
	}); err != nil {
		t.Fatalf("emitAgentWindowTakeoverRequested 失败：%v", err)
	}

	events := filterAgentWindowTestEvents(readAgentWindowTestEvents(t, conversation.ID),
		AgentWindowEventStatus, AgentWindowEventStep, AgentWindowEventMemoryUpdated, AgentWindowEventTakeoverRequested)
	if len(events) != 4 {
		t.Fatalf("应写入 4 条窗口事件，实际 %d：%+v", len(events), events)
	}
	if events[0].Type != AgentWindowEventStatus || events[1].Type != AgentWindowEventStep ||
		events[2].Type != AgentWindowEventMemoryUpdated || events[3].Type != AgentWindowEventTakeoverRequested {
		t.Fatalf("事件类型顺序不符：%+v", events)
	}
	for i := 1; i < len(events); i++ {
		if events[i].Seq <= events[i-1].Seq {
			t.Fatalf("事件序号未单调递增：%+v", events)
		}
	}

	status := agentWindowTestKeys(t, events[0].Raw)
	if len(status) != 4 || status["window_id"] != "11111111-1111-4111-8111-111111111111" ||
		status["sandbox_status"] != "running" || status["control_state"] != "agent_controlled" || status["epoch"] != float64(3) {
		t.Fatalf("agent_window_status 载荷不符：%v", status)
	}

	step := agentWindowTestKeys(t, events[1].Raw)
	if len(step) != 10 || step["window_label"] != "#1 美区主号" || step["step_id"] != "step-1" ||
		step["tool"] != "bwin_type" || step["title"] != "填写文本" || step["detail"] != "已填写「标题」输入框（42 字）" ||
		step["status"] != "ok" || step["started_at"] != "2026-12-26T09:31:02+08:00" ||
		step["duration_ms"] != float64(1280) || step["epoch"] != float64(3) {
		t.Fatalf("agent_window_step 载荷不符：%v", step)
	}
	for _, forbidden := range []string{"args", "params", "ref", "window_ref", "selector", "target"} {
		if _, exists := step[forbidden]; exists {
			t.Fatalf("agent_window_step 不得包含参数/ref 字段 %q：%v", forbidden, step)
		}
	}

	memory := agentWindowTestKeys(t, events[2].Raw)
	if len(memory) != 3 || memory["window_id"] != "11111111-1111-4111-8111-111111111111" ||
		memory["has_memory"] != true || strings.TrimSpace(memory["updated_at"].(string)) == "" {
		t.Fatalf("agent_window_memory_updated 载荷不符：%v", memory)
	}

	takeover := agentWindowTestKeys(t, events[3].Raw)
	if len(takeover) != 5 || takeover["window_label"] != "#1 美区主号" || takeover["reason"] != "需要你完成验证码验证" ||
		takeover["instructions"] != "请在窗口中完成验证码后交还 AI" || takeover["confirm_id"] != "confirm-1" {
		t.Fatalf("agent_window_takeover_requested 载荷不符：%v", takeover)
	}
}

func TestAgentWindowSSEStepOmitsEmptyDetailAndSupportsAuxAlias(t *testing.T) {
	conversation := env.createConversation(t, map[string]any{})
	defer deleteConversations(t, conversation.ID)
	if err := env.srv.emitAgentWindowStep(context.Background(), conversation.ID, nil, AgentWindowSSEStepPayload{
		WindowID: "w-2", WindowLabel: "#2 官号", StepID: "step-proxy", Tool: "bwin:set-proxy",
		Status: "running", DurationMS: 0, Epoch: 1,
	}); err != nil {
		t.Fatalf("辅助代理通道别名应被接受：%v", err)
	}
	events := filterAgentWindowTestEvents(readAgentWindowTestEvents(t, conversation.ID), AgentWindowEventStep)
	if len(events) != 1 {
		t.Fatalf("应写入 1 条事件：%+v", events)
	}
	step := agentWindowTestKeys(t, events[0].Raw)
	if step["tool"] != "bwin_set_proxy" || step["title"] != "修改窗口代理" || step["status"] != "running" {
		t.Fatalf("辅助代理事件归一化/中文标题不符：%v", step)
	}
	if _, exists := step["detail"]; exists {
		t.Fatalf("空 detail 应省略而非输出空串：%v", step)
	}
	if step["started_at"] == nil || step["started_at"] == "" {
		t.Fatalf("started_at 为空时应自动补 RFC3339 时间：%v", step)
	}
}

func TestAgentWindowSSERejectsInvalidPayloadWithoutWritingEvents(t *testing.T) {
	conversation := env.createConversation(t, map[string]any{})
	defer deleteConversations(t, conversation.ID)
	ctx := context.Background()
	srv := env.srv
	validStep := AgentWindowSSEStepPayload{
		WindowID: "w-1", WindowLabel: "#1 美区主号", StepID: "step-1", Tool: "bwin_click",
		Status: "running", DurationMS: 10, Epoch: 1,
	}
	if err := srv.emitAgentWindowStatus(ctx, conversation.ID, nil, AgentWindowSSEStatusPayload{}); err == nil {
		t.Fatal("缺少 window_id 的状态事件应被拒绝")
	}
	if err := srv.emitAgentWindowStatus(ctx, conversation.ID, nil, AgentWindowSSEStatusPayload{
		WindowID: "w-1", SandboxStatus: "running", ControlState: "hacked", Epoch: 1,
	}); err == nil {
		t.Fatal("非法 control_state 应被拒绝")
	}
	if err := srv.emitAgentWindowStatus(ctx, conversation.ID, nil, AgentWindowSSEStatusPayload{
		WindowID: "w-1", SandboxStatus: "running", ControlState: "idle", Epoch: 0,
	}); err == nil {
		t.Fatal("epoch=0 应被拒绝")
	}

	invalidSteps := []AgentWindowSSEStepPayload{}
	bad := validStep
	bad.Tool = "bwin_unknown"
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.Title = "bwin_click"
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.Title = "Click element"
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.Detail = "win-ref:a:b:c:1:2"
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.Detail = `{"selector":"#save"}`
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.Status = "done"
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.StartedAt = "昨天"
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.DurationMS = -1
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.Epoch = 0
	invalidSteps = append(invalidSteps, bad)
	bad = validStep
	bad.StepID = ""
	invalidSteps = append(invalidSteps, bad)
	for i, step := range invalidSteps {
		if err := srv.emitAgentWindowStep(ctx, conversation.ID, nil, step); err == nil {
			t.Fatalf("非法 step 载荷 #%d 应被拒绝：%+v", i, step)
		}
	}
	if err := srv.emitAgentWindowMemoryUpdated(ctx, conversation.ID, nil, AgentWindowSSEMemoryUpdatedPayload{
		WindowID: "w-1", UpdatedAt: "not-a-time",
	}); err == nil {
		t.Fatal("非法 updated_at 应被拒绝")
	}
	if err := srv.emitAgentWindowTakeoverRequested(ctx, conversation.ID, nil, AgentWindowSSETakeoverRequestedPayload{
		WindowID: "w-1", WindowLabel: "#1 美区主号", Reason: "", ConfirmID: "c-1",
	}); err == nil {
		t.Fatal("缺少 reason 的接管事件应被拒绝")
	}
	if err := srv.emitAgentWindowStatus(ctx, uuid.Nil, nil, AgentWindowSSEStatusPayload{
		WindowID: "w-1", SandboxStatus: "running", ControlState: "idle", Epoch: 1,
	}); err == nil {
		t.Fatal("缺少会话的事件应被拒绝")
	}

	events := filterAgentWindowTestEvents(readAgentWindowTestEvents(t, conversation.ID),
		AgentWindowEventStatus, AgentWindowEventStep, AgentWindowEventMemoryUpdated, AgentWindowEventTakeoverRequested)
	if len(events) != 0 {
		t.Fatalf("非法载荷不得写入 agent_event：%+v", events)
	}
}

func TestAgentWindowSSELeavesLegacyEventsUntouched(t *testing.T) {
	conversation := env.createConversation(t, map[string]any{})
	defer deleteConversations(t, conversation.ID)
	ctx := context.Background()
	if _, err := env.srv.appendAgentEvent(ctx, conversation.ID, nil, "run.stage", map[string]any{"stage": "tool"}); err != nil {
		t.Fatalf("写入旧事件失败：%v", err)
	}
	if err := env.srv.emitAgentWindowStatus(ctx, conversation.ID, nil, AgentWindowSSEStatusPayload{
		WindowID: "w-1", SandboxStatus: "running", ControlState: "agent_controlled", Epoch: 2,
	}); err != nil {
		t.Fatalf("写入窗口事件失败：%v", err)
	}
	events := filterAgentWindowTestEvents(readAgentWindowTestEvents(t, conversation.ID), "run.stage", AgentWindowEventStatus)
	if len(events) != 2 {
		t.Fatalf("应有 2 条事件：%+v", events)
	}
	if events[0].Type != "run.stage" {
		t.Fatalf("旧事件类型被改写：%+v", events)
	}
	legacy := agentWindowTestKeys(t, events[0].Raw)
	if len(legacy) != 1 || legacy["stage"] != "tool" {
		t.Fatalf("旧事件载荷形状被改写：%v", legacy)
	}
}
