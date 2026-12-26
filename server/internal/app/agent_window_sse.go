// BW-13（docs/51；规格 docs/50 §6.3、§12.2 R8/R9/R14/R15）：
// 窗口域四个 SSE 事件的唯一写入入口。
//
// 现有 SSE 端点（agent_events.go 的 getAgentConversationEvents）持续读取 agent_event 表，
// 因此这里沿用同一事件账本与事件序号：写入 agent_event 即进入既有 ack→start→delta→run_status→done
// 序列化管道，不改变旧事件形状，也不另建推送通道。
package app

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
)

const (
	AgentWindowEventStep              = "agent_window_step"
	AgentWindowEventStatus            = "agent_window_status"
	AgentWindowEventTakeoverRequested = "agent_window_takeover_requested"
	AgentWindowEventMemoryUpdated     = "agent_window_memory_updated"
)

// AgentWindowSSEStatusPayload 对应 shared/agent-events.ts 的 AgentWindowStatusEventData。
type AgentWindowSSEStatusPayload struct {
	WindowID      string `json:"window_id"`
	SandboxStatus string `json:"sandbox_status"`
	ControlState  string `json:"control_state"`
	Epoch         int64  `json:"epoch"`
}

// AgentWindowSSEStepPayload 对应 AgentWindowStepEventData；只投影中文标题与摘要，不含参数 JSON/ref 原串。
type AgentWindowSSEStepPayload struct {
	WindowID    string `json:"window_id"`
	WindowLabel string `json:"window_label"`
	StepID      string `json:"step_id"`
	Tool        string `json:"tool"`
	Title       string `json:"title"`
	Detail      string `json:"detail,omitempty"`
	Status      string `json:"status"`
	StartedAt   string `json:"started_at"`
	DurationMS  int64  `json:"duration_ms"`
	Epoch       int64  `json:"epoch"`
}

// AgentWindowSSEMemoryUpdatedPayload 对应 AgentWindowMemoryUpdatedEventData（不带记忆正文）。
type AgentWindowSSEMemoryUpdatedPayload struct {
	WindowID  string `json:"window_id"`
	UpdatedAt string `json:"updated_at"`
	HasMemory bool   `json:"has_memory"`
}

// AgentWindowSSETakeoverRequestedPayload 对应 AgentWindowTakeoverRequestedEventData。
type AgentWindowSSETakeoverRequestedPayload struct {
	WindowID     string `json:"window_id"`
	WindowLabel  string `json:"window_label"`
	Reason       string `json:"reason"`
	Instructions string `json:"instructions"`
	ConfirmID    string `json:"confirm_id"`
}

var (
	agentWindowSandboxStatuses = map[string]bool{
		"stopped": true, "starting": true, "running": true, "hibernated": true, "error": true,
	}
	agentWindowControlStates = map[string]bool{
		"idle": true, "agent_controlled": true, "awaiting_takeover": true, "user_controlled": true,
	}
	agentWindowStepStatuses = map[string]bool{
		"running": true, "ok": true, "failed": true, "skipped": true,
	}
)

func agentWindowEventNow(s *Server) time.Time {
	if s != nil && s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}

// emitAgentWindowEvent 追加写 agent_event；SSE 端点按 event_seq 增量读取并推出，失败返回错误由调用方决定降级。
func (s *Server) emitAgentWindowEvent(ctx context.Context, conversationID uuid.UUID, runID *uuid.UUID,
	eventType string, payload any) error {
	if s == nil || s.db == nil {
		return errors.New("agent window event store unavailable")
	}
	if conversationID == uuid.Nil {
		return apiErr(400, "validation_failed", "窗口事件缺少会话")
	}
	_, err := s.appendAgentEvent(ctx, conversationID, runID, eventType, payload)
	return err
}

// emitAgentWindowStatus 写 agent_window_status：右栏状态点与控制条据此更新。
func (s *Server) emitAgentWindowStatus(ctx context.Context, conversationID uuid.UUID, runID *uuid.UUID,
	payload AgentWindowSSEStatusPayload) error {
	payload.WindowID = strings.TrimSpace(payload.WindowID)
	payload.SandboxStatus = strings.TrimSpace(payload.SandboxStatus)
	payload.ControlState = strings.TrimSpace(payload.ControlState)
	if err := validateAgentWindowEventID("window_id", payload.WindowID); err != nil {
		return err
	}
	if !agentWindowSandboxStatuses[payload.SandboxStatus] {
		return fmt.Errorf("invalid window sandbox status: %q", payload.SandboxStatus)
	}
	if !agentWindowControlStates[payload.ControlState] {
		return fmt.Errorf("invalid window control state: %q", payload.ControlState)
	}
	if payload.Epoch < 1 {
		return errors.New("window event epoch must be >= 1")
	}
	return s.emitAgentWindowEvent(ctx, conversationID, runID, AgentWindowEventStatus, payload)
}

// emitAgentWindowStep 写 agent_window_step：只接受中文标题/摘要，拒绝参数 JSON 与 ref 原串直出。
func (s *Server) emitAgentWindowStep(ctx context.Context, conversationID uuid.UUID, runID *uuid.UUID,
	payload AgentWindowSSEStepPayload) error {
	payload.WindowID = strings.TrimSpace(payload.WindowID)
	payload.WindowLabel = strings.TrimSpace(payload.WindowLabel)
	payload.StepID = strings.TrimSpace(payload.StepID)
	payload.Tool = NormalizeAgentWindowToolName(strings.TrimSpace(payload.Tool))
	payload.Title = strings.TrimSpace(payload.Title)
	payload.Detail = strings.TrimSpace(payload.Detail)
	payload.Status = strings.TrimSpace(payload.Status)
	payload.StartedAt = strings.TrimSpace(payload.StartedAt)

	if err := validateAgentWindowEventID("window_id", payload.WindowID); err != nil {
		return err
	}
	if err := validateAgentWindowEventCopy("window_label", payload.WindowLabel, true, 120); err != nil {
		return err
	}
	if err := validateAgentWindowEventID("step_id", payload.StepID); err != nil {
		return err
	}
	if len(payload.StepID) > 128 {
		return errors.New("window step_id too long")
	}
	spec, ok := AgentWindowToolSpecByName(payload.Tool)
	if !ok {
		aux, auxOK := AgentWindowAuxGateSpecByName(payload.Tool)
		if !auxOK {
			return fmt.Errorf("unknown window tool: %q", payload.Tool)
		}
		payload.Tool = NormalizeAgentWindowToolName(aux.Name)
		if payload.Title == "" {
			payload.Title = aux.Title
		}
	} else {
		payload.Tool = spec.Name
		if payload.Title == "" {
			payload.Title = spec.Title
		}
	}
	if err := validateAgentWindowEventCopy("title", payload.Title, true, 80); err != nil {
		return err
	}
	if !containsHan(payload.Title) || strings.Contains(strings.ToLower(payload.Title), "bwin_") ||
		strings.Contains(strings.ToLower(payload.Title), "bwin:") {
		return errors.New("window step title must be Chinese tool copy")
	}
	if payload.Detail != "" {
		if err := validateAgentWindowEventCopy("detail", payload.Detail, false, 280); err != nil {
			return err
		}
	}
	if !agentWindowStepStatuses[payload.Status] {
		return fmt.Errorf("invalid window step status: %q", payload.Status)
	}
	if payload.StartedAt == "" {
		payload.StartedAt = agentWindowEventNow(s).Format(time.RFC3339)
	} else if _, err := time.Parse(time.RFC3339Nano, payload.StartedAt); err != nil {
		return errors.New("window step started_at must be RFC3339")
	}
	if payload.DurationMS < 0 {
		return errors.New("window step duration_ms must be >= 0")
	}
	if payload.Epoch < 1 {
		return errors.New("window event epoch must be >= 1")
	}
	return s.emitAgentWindowEvent(ctx, conversationID, runID, AgentWindowEventStep, payload)
}

// emitAgentWindowMemoryUpdated 写 agent_window_memory_updated：只通知刷新，不携带记忆正文。
func (s *Server) emitAgentWindowMemoryUpdated(ctx context.Context, conversationID uuid.UUID, runID *uuid.UUID,
	payload AgentWindowSSEMemoryUpdatedPayload) error {
	payload.WindowID = strings.TrimSpace(payload.WindowID)
	payload.UpdatedAt = strings.TrimSpace(payload.UpdatedAt)
	if err := validateAgentWindowEventID("window_id", payload.WindowID); err != nil {
		return err
	}
	if payload.UpdatedAt == "" {
		payload.UpdatedAt = agentWindowEventNow(s).Format(time.RFC3339)
	} else if _, err := time.Parse(time.RFC3339Nano, payload.UpdatedAt); err != nil {
		return errors.New("window memory updated_at must be RFC3339")
	}
	return s.emitAgentWindowEvent(ctx, conversationID, runID, AgentWindowEventMemoryUpdated, payload)
}

// emitAgentWindowTakeoverRequested 写 agent_window_takeover_requested：接管卡数据来源。
func (s *Server) emitAgentWindowTakeoverRequested(ctx context.Context, conversationID uuid.UUID, runID *uuid.UUID,
	payload AgentWindowSSETakeoverRequestedPayload) error {
	payload.WindowID = strings.TrimSpace(payload.WindowID)
	payload.WindowLabel = strings.TrimSpace(payload.WindowLabel)
	payload.Reason = strings.TrimSpace(payload.Reason)
	payload.Instructions = strings.TrimSpace(payload.Instructions)
	payload.ConfirmID = strings.TrimSpace(payload.ConfirmID)
	if err := validateAgentWindowEventID("window_id", payload.WindowID); err != nil {
		return err
	}
	if err := validateAgentWindowEventCopy("window_label", payload.WindowLabel, true, 120); err != nil {
		return err
	}
	if err := validateAgentWindowEventCopy("reason", payload.Reason, true, 200); err != nil {
		return err
	}
	if payload.Instructions != "" {
		if err := validateAgentWindowEventCopy("instructions", payload.Instructions, false, 500); err != nil {
			return err
		}
	}
	if err := validateAgentWindowEventID("confirm_id", payload.ConfirmID); err != nil {
		return err
	}
	return s.emitAgentWindowEvent(ctx, conversationID, runID, AgentWindowEventTakeoverRequested, payload)
}

func validateAgentWindowEventID(field, value string) error {
	if value == "" {
		return fmt.Errorf("%s is required", field)
	}
	if len(value) > 128 || strings.ContainsAny(value, "{}<>\"'\r\n\t") {
		return fmt.Errorf("%s is invalid", field)
	}
	return nil
}

func validateAgentWindowEventCopy(field, value string, required bool, maxRunes int) error {
	if value == "" {
		if required {
			return fmt.Errorf("%s is required", field)
		}
		return nil
	}
	if !utf8ValidString(value) || len([]rune(value)) > maxRunes {
		return fmt.Errorf("%s is too long or invalid", field)
	}
	if strings.ContainsAny(value, "{}\x00\r\n") || strings.Contains(strings.ToLower(value), "win-ref:") {
		return fmt.Errorf("%s must not contain parameter JSON or raw refs", field)
	}
	return nil
}

func utf8ValidString(value string) bool {
	for _, r := range value {
		if r == unicode.ReplacementChar {
			return false
		}
		if unicode.IsControl(r) && r != ' ' {
			return false
		}
	}
	return true
}

func containsHan(value string) bool {
	for _, r := range value {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}
