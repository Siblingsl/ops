// BW-41（docs/51 §4.41；规格 docs/50 §6.1/§6.5/§13.8）：
// 桌面 MCP 网关审计回写：POST /desktop/browser-window/mcp/audit。
//
// 设计：
//   - desktop proof 验签（一次性挑战 + Ed25519 + 设备仍归属当前用户且未撤销）；
//   - 鉴权后写 agent_window_audit kind=mcp_session_open|mcp_tool_call|mcp_session_close；
//   - 兼容 §6.1 冻结的单事件请求体，也支持 {events:[...]} 批量（≤100）；
//   - event_id 幂等（同工作区重复 event_id 不重复入库，计入 duplicates）；
//   - detail 脱敏白名单：client/token_prefix/tool/window_id/args_digest/result_code/error_code/
//     duration_ms/session_id/event/event_id；绝不接收页面正文、参数原值或完整 token；
//   - 不暴露给模型工具；不注册路由（BW-52 统一接线）。
package app

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	// awMcpAuditProofOperation 是本端点专用 desktop proof 操作名。
	// 与 BW-07/BW-33 同理：desktop_proof.go 白名单为冻结文件，不在本卡修改；
	// BW-52 接线时可将本端点统一收敛回共享 desktopReadAndVerifyProof。
	awMcpAuditProofOperation = "browser.window.mcp.audit"
	awMcpAuditPath           = "/api/v1/desktop/browser-window/mcp/audit"
	awMcpAuditMaxBodyBytes   = 1 << 20 // 1 MiB
	awMcpAuditMaxBatch       = 100
	awMcpAuditMaxDurationMS  = 24 * 60 * 60 * 1000
)

var errWindowMcpAuditWindowNotFound = apiErr(404, "window_not_found", "窗口不存在或已删除")
var errWindowMcpAuditParams = apiErr(400, "window_params_invalid", "MCP 审计参数不正确")

type windowMcpAuditEvent struct {
	EventID     string `json:"event_id"`
	SessionID   string `json:"session_id"`
	Event       string `json:"event"`
	Tool        string `json:"tool"`
	WindowID    string `json:"window_id"`
	ArgsDigest  string `json:"args_digest"`
	ResultCode  string `json:"result_code"`
	Result      string `json:"result"`
	ErrorCode   string `json:"error_code"`
	DurationMS  *int   `json:"duration_ms"`
	TokenPrefix string `json:"token_prefix"`
	Client      string `json:"client"`
}

type windowMcpAuditRequest struct {
	EventID     string                `json:"event_id"`
	SessionID   string                `json:"session_id"`
	Event       string                `json:"event"`
	Tool        string                `json:"tool"`
	WindowID    string                `json:"window_id"`
	ArgsDigest  string                `json:"args_digest"`
	ResultCode  string                `json:"result_code"`
	Result      string                `json:"result"`
	ErrorCode   string                `json:"error_code"`
	DurationMS  *int                  `json:"duration_ms"`
	TokenPrefix string                `json:"token_prefix"`
	Client      string                `json:"client"`
	Events      []windowMcpAuditEvent `json:"events"`
}

func (r *windowMcpAuditRequest) singleEvent() windowMcpAuditEvent {
	return windowMcpAuditEvent{
		EventID:     r.EventID,
		SessionID:   r.SessionID,
		Event:       r.Event,
		Tool:        r.Tool,
		WindowID:    r.WindowID,
		ArgsDigest:  r.ArgsDigest,
		ResultCode:  r.ResultCode,
		Result:      r.Result,
		ErrorCode:   r.ErrorCode,
		DurationMS:  r.DurationMS,
		TokenPrefix: r.TokenPrefix,
		Client:      r.Client,
	}
}

// windowMcpAuditSafeASCII 校验可见 ASCII 字符串（无空白/控制字符），并做长度上限。
func windowMcpAuditSafeASCII(s string, max int, allowSpace bool) bool {
	if s == "" {
		return false
	}
	if utf8.RuneCountInString(s) > max {
		return false
	}
	for _, c := range s {
		if c == ' ' && allowSpace {
			continue
		}
		if c < 0x21 || c > 0x7e || unicode.IsControl(c) {
			return false
		}
	}
	return true
}

func windowMcpAuditTrim(s string) string { return strings.TrimSpace(s) }

// awMcpAuditVerifyProof 本端点专用 desktop proof 验签（语义对齐 desktopReadAndVerifyProof；
// 因为 desktopOperations 白名单在冻结文件 desktop_proof.go，本卡独占写集不含该文件）。
// 验签通过返回设备 ID；设备必须归属当前用户且未撤销；工作区成员必须可写（owner/editor）。
func (s *Server) awMcpAuditVerifyProof(r *http.Request, body []byte) (uuid.UUID, error) {
	id, role, err := s.windowGovernanceMember(r.Context())
	if err != nil {
		return uuid.Nil, err
	}
	if role == "viewer" {
		return uuid.Nil, apiErr(403, "window_role_forbidden", "只读成员无权回写 MCP 审计")
	}
	if s.desktop == nil {
		return uuid.Nil, apiErr(503, "desktop_unavailable", "桌面证明服务暂不可用")
	}

	challengeID, err := uuid.Parse(strings.TrimSpace(r.Header.Get("X-OPS-Desktop-Challenge")))
	if err != nil || challengeID == uuid.Nil {
		return uuid.Nil, apiErr(403, "desktop_device_proof_invalid", "设备证明缺失或已过期，请重试")
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(r.Header.Get("X-OPS-Desktop-Signature")))
	if err != nil || len(sig) != ed25519.SignatureSize {
		return uuid.Nil, apiErr(403, "desktop_device_proof_invalid", "设备证明格式不正确")
	}

	s.desktop.mu.Lock()
	c, exists := s.desktop.challenges[challengeID]
	delete(s.desktop.challenges, challengeID) // 一次消费，防重放
	s.desktop.mu.Unlock()

	if !exists || !c.ExpiresAt.After(s.now()) ||
		c.Operation != awMcpAuditProofOperation ||
		c.UserID != id.UserID || c.SessionID != id.SessionID || c.WorkspaceID != id.WorkspaceID ||
		c.Method != http.MethodPost || c.Path != r.URL.Path ||
		!desktopHashMatches(c.BodyHash, body) {
		return uuid.Nil, apiErr(403, "desktop_device_proof_invalid", "设备证明与当前请求不匹配，请重试")
	}
	if !ed25519.Verify(ed25519.PublicKey(c.PublicKey), desktopSignaturePayload(c), sig) {
		return uuid.Nil, apiErr(403, "desktop_device_proof_invalid", "设备签名验证失败，请重新连接设备")
	}

	var liveKey []byte
	if err := s.db.QueryRow(r.Context(), `
		SELECT public_key FROM desktop_device
		 WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL`,
		c.DeviceID, id.UserID).Scan(&liveKey); err != nil || !bytes.Equal(liveKey, c.PublicKey) {
		return uuid.Nil, apiErr(403, "desktop_device_revoked", "该设备已撤销或不可用")
	}
	return c.DeviceID, nil
}

func windowMcpAuditKind(event string) (string, bool) {
	switch event {
	case "open":
		return "mcp_session_open", true
	case "call":
		return "mcp_tool_call", true
	case "close":
		return "mcp_session_close", true
	default:
		return "", false
	}
}

// windowMcpAuditPrepare 校验单条 MCP 审计并转成统一审计条目。
// 窗口归属按 workspace_id + user_id 校验；不存在/跨用户/跨工作区统一 404 window_not_found。
func (s *Server) windowMcpAuditPrepare(ctx context.Context, id *identity, event windowMcpAuditEvent) (windowAuditEntry, error) {
	event.EventID = windowMcpAuditTrim(event.EventID)
	event.SessionID = windowMcpAuditTrim(event.SessionID)
	event.Event = windowMcpAuditTrim(event.Event)
	event.Tool = windowMcpAuditTrim(event.Tool)
	event.WindowID = windowMcpAuditTrim(event.WindowID)
	event.ArgsDigest = windowMcpAuditTrim(event.ArgsDigest)
	event.ResultCode = windowMcpAuditTrim(event.ResultCode)
	event.Result = windowMcpAuditTrim(event.Result)
	event.ErrorCode = windowMcpAuditTrim(event.ErrorCode)
	event.TokenPrefix = windowMcpAuditTrim(event.TokenPrefix)
	event.Client = windowMcpAuditTrim(event.Client)
	if event.ResultCode == "" {
		event.ResultCode = event.Result
	}

	kind, ok := windowMcpAuditKind(event.Event)
	if !ok {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if !windowMcpAuditSafeASCII(event.SessionID, 128, false) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.EventID != "" && !windowMcpAuditSafeASCII(event.EventID, 128, false) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.Event == "call" && !windowMcpAuditSafeASCII(event.Tool, 128, false) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.Event != "call" && event.Tool != "" && !windowMcpAuditSafeASCII(event.Tool, 128, false) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.ArgsDigest != "" && !windowMcpAuditSafeASCII(event.ArgsDigest, 128, false) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.ResultCode != "" && !windowMcpAuditSafeASCII(event.ResultCode, 64, false) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.ErrorCode != "" && !windowMcpAuditSafeASCII(event.ErrorCode, 64, false) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.TokenPrefix != "" && !windowMcpAuditSafeASCII(event.TokenPrefix, 64, false) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.Client != "" && !windowMcpAuditSafeASCII(event.Client, 64, true) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}
	if event.DurationMS != nil && (*event.DurationMS < 0 || *event.DurationMS > awMcpAuditMaxDurationMS) {
		return windowAuditEntry{}, errWindowMcpAuditParams
	}

	var windowID *uuid.UUID
	if event.WindowID != "" {
		parsed, err := uuid.Parse(event.WindowID)
		if err != nil || parsed == uuid.Nil {
			return windowAuditEntry{}, errWindowMcpAuditParams
		}
		var owned bool
		if err := s.db.QueryRow(ctx, `
			SELECT EXISTS(SELECT 1 FROM agent_window
			               WHERE id=$1 AND workspace_id=$2 AND user_id=$3)`,
			parsed, id.WorkspaceID, id.UserID).Scan(&owned); err != nil {
			return windowAuditEntry{}, err
		}
		if !owned {
			return windowAuditEntry{}, errWindowMcpAuditWindowNotFound
		}
		windowID = &parsed
	}

	detail := map[string]any{
		"session_id": event.SessionID,
		"event":      event.Event,
	}
	if event.EventID != "" {
		detail["event_id"] = event.EventID
	}
	if event.Client != "" {
		detail["client"] = event.Client
	}
	if event.TokenPrefix != "" {
		detail["token_prefix"] = event.TokenPrefix
	}
	if event.Tool != "" {
		detail["tool"] = event.Tool
	}
	if windowID != nil {
		detail["window_id"] = windowID.String()
	}
	if event.ArgsDigest != "" {
		detail["args_digest"] = event.ArgsDigest
	}
	if event.ResultCode != "" {
		detail["result_code"] = event.ResultCode
	}
	if event.ErrorCode != "" {
		detail["error_code"] = event.ErrorCode
	}
	if event.DurationMS != nil {
		detail["duration_ms"] = *event.DurationMS
	}

	userID := id.UserID
	return windowAuditEntry{
		WorkspaceID: id.WorkspaceID,
		UserID:      &userID,
		WindowID:    windowID,
		Kind:        kind,
		Detail:      detail,
	}, nil
}

// handleDesktopBrowserMcpAudit POST /desktop/browser-window/mcp/audit
// 桌面 MCP 网关审计回写（desktop proof 鉴权；异步补报幂等；不暴露给模型工具）。
func (s *Server) handleDesktopBrowserMcpAudit(w http.ResponseWriter, r *http.Request) error {
	body, err := io.ReadAll(io.LimitReader(r.Body, awMcpAuditMaxBodyBytes+1))
	if err != nil {
		return apiErr(400, "window_params_invalid", "无法读取 MCP 审计请求体")
	}
	if len(body) > awMcpAuditMaxBodyBytes {
		return apiErr(413, "window_payload_too_large", "MCP 审计请求体超过允许大小")
	}
	if _, err := s.awMcpAuditVerifyProof(r, body); err != nil {
		return err
	}
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	if err := rejectDuplicateJSONKeys(body); err != nil {
		return errWindowMcpAuditParams
	}
	var req windowMcpAuditRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return errWindowMcpAuditParams
	}
	events := req.Events
	if len(events) == 0 {
		events = []windowMcpAuditEvent{req.singleEvent()}
	}
	if len(events) == 0 || len(events) > awMcpAuditMaxBatch {
		return errWindowMcpAuditParams
	}

	entries := make([]windowAuditEntry, 0, len(events))
	for _, event := range events {
		entry, err := s.windowMcpAuditPrepare(r.Context(), id, event)
		if err != nil {
			return err
		}
		entries = append(entries, entry)
	}

	tx, err := s.db.Begin(r.Context())
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	accepted, duplicates := 0, 0
	for _, entry := range entries {
		written, err := s.writeWindowAuditIdempotent(r.Context(), tx, entry)
		if err != nil {
			return err
		}
		if written {
			accepted++
		} else {
			duplicates++
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		return err
	}
	slog.DebugContext(r.Context(), "MCP 审计已回写",
		"workspace_id", id.WorkspaceID, "accepted", accepted, "duplicates", duplicates)
	return ok(w, map[string]any{
		"ok":         true,
		"accepted":   accepted,
		"duplicates": duplicates,
	})
}
