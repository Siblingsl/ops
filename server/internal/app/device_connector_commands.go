package app

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DEV-DC03-S4（docs/45 §4.2 / §4.4 / §4.5 / §5.2⑤⑥⑦⑧ / §5.3 / §6.2 / §6.4）：
// 设备命令账本、确认卡校验/取消、观察等待、桌面派发与回执、命令列表。
// 路由注册归 S5；本文件只导出 handler 与可被 S5 工具适配器调用的内部函数。
// 卡片存储沿用既有 agent_action 表（tool_name='device_command'），绑定
// grant_id / generation / payload / approval_hash（服务端存，不外发）。

// ---- 预算 / 超时 / 卡片 TTL 常量（§6.7、§4.4、§6.4）----

const (
	deviceCommandBudgetWindow    = 10 * time.Minute
	deviceCommandBudgetMax       = 60
	deviceObserveDeadline         = 20 * time.Second
	deviceActionDeadline         = 15 * time.Second
	deviceCommandWaitBudget       = 35 * time.Second
	deviceCommandWaitPoll         = 200 * time.Millisecond
	deviceCardTTL                 = 5 * time.Minute
	deviceInlineObserveBudget     = 8 * time.Second
	deviceReceiptMaxBytes         = 1500 * 1024
	deviceSnapshotMinEdge         = 200
	deviceSnapshotMaxEdge         = 2048
)

// ---- 视图 ----

// deviceCommandView 是 §5.2⑦ 的命令账本视图；不含 payload 原文、approval_hash、request_id。
type deviceCommandView struct {
	ID              string          `json:"id"`
	CardID          string          `json:"card_id,omitempty"`
	GrantID         string          `json:"grant_id"`
	ActionKind      string          `json:"action_kind"`
	State           string          `json:"state"`
	Summary         string          `json:"summary,omitempty"`
	PreSnapshotID   string          `json:"pre_snapshot_id,omitempty"`
	PostSnapshotID  string          `json:"post_snapshot_id,omitempty"`
	ErrorCode       string          `json:"error_code,omitempty"`
	ErrorMessage    string          `json:"error_message,omitempty"`
	Result          json.RawMessage `json:"result,omitempty"`
	CreatedAt       string          `json:"created_at"`
	UpdatedAt       string          `json:"updated_at"`
}

// deviceCommandRow 是 agent_device_command 账本行的服务端内存结构。
type deviceCommandRow struct {
	ID                   uuid.UUID
	GrantID              uuid.UUID
	WorkspaceID          uuid.UUID
	UserID               uuid.UUID
	ConversationID       uuid.UUID
	RunID                uuid.UUID
	RequestID            uuid.UUID
	CardID               uuid.UUID
	ApprovalHash         string
	ActionKind           string
	Payload              json.RawMessage
	InputHash            string
	State                string
	RequiresConfirmation bool
	Generation           int64
	DeadlineAt           time.Time
	DispatchedAt         *time.Time
	Result               json.RawMessage
	ErrorCode            string
	CreatedAt            time.Time
	UpdatedAt            time.Time
}

// deviceCommandColumns 与 scanDeviceCommand 一一对应（不含 payload/result）。
const deviceCommandColumns = `c.id::text, c.grant_id::text, c.workspace_id::text, c.user_id::text,
	c.conversation_id::text, COALESCE(c.run_id::text,''), c.request_id::text,
	COALESCE(c.card_id::text,''), COALESCE(c.approval_hash,''), c.action_kind,
	COALESCE(c.payload, 'null'::jsonb), c.input_hash, c.state, c.requires_confirmation, c.generation,
	COALESCE(to_char(c.deadline_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
	COALESCE(to_char(c.dispatched_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
	COALESCE(c.result, 'null'::jsonb), COALESCE(c.error_code,''),
	to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
	to_char(c.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`

func scanDeviceCommand(row pgx.Row) (*deviceCommandRow, error) {
	var v deviceCommandRow
	var runID, cardID, deadlineAt, dispatchedAt, result, createdAt, updatedAt string
	err := row.Scan(&v.ID, &v.GrantID, &v.WorkspaceID, &v.UserID, &v.ConversationID, &runID,
		&v.RequestID, &cardID, &v.ApprovalHash, &v.ActionKind, &v.Payload, &v.InputHash,
		&v.State, &v.RequiresConfirmation, &v.Generation, &deadlineAt, &dispatchedAt,
		&result, &v.ErrorCode, &createdAt, &updatedAt)
	if err != nil {
		return nil, err
	}
	if runID != "" {
		v.RunID, err = uuid.Parse(runID)
		if err != nil {
			return nil, err
		}
	}
	if cardID != "" {
		v.CardID, err = uuid.Parse(cardID)
		if err != nil {
			return nil, err
		}
	}
	if deadlineAt != "" {
		if t, err := time.Parse(time.RFC3339, deadlineAt); err == nil {
			v.DeadlineAt = t
		}
	}
	if dispatchedAt != "" {
		t, _ := time.Parse(time.RFC3339, dispatchedAt)
		v.DispatchedAt = &t
	}
	if createdAt != "" {
		if t, err := time.Parse(time.RFC3339, createdAt); err == nil {
			v.CreatedAt = t
		}
	}
	if updatedAt != "" {
		if t, err := time.Parse(time.RFC3339, updatedAt); err == nil {
			v.UpdatedAt = t
		}
	}
	if len(result) > 0 && string(result) != "null" {
		v.Result = json.RawMessage(result)
	}
	return &v, nil
}

// deviceGrantRecord 是命令校验所需的活动租约 + 设备投影行。
type deviceGrantRecord struct {
	ID             uuid.UUID
	WorkspaceID    uuid.UUID
	UserID         uuid.UUID
	ConversationID uuid.UUID
	RunID          uuid.UUID
	DeviceID       uuid.UUID
	Scope          string
	State          string
	Generation     int64
	RequestID      uuid.UUID
	ExpiresAt      time.Time
	Platform       string
	ExternalID     string
	Name           string
	Online         bool
	AIConsent      bool
}

// deviceCommandGuard 照抄 computerGuard 的角色闸门；错误码按 §5.4 用 device_policy_denied。
func (s *Server) deviceCommandGuard(id *identity) error {
	if id == nil {
		return errUnauthenticated
	}
	if id.AdminOverride {
		return deviceErr(DevicePolicyDenied, "代访问期间不能使用手机设备")
	}
	if id.Role == "viewer" {
		return deviceErr(DevicePolicyDenied, "观察者角色未开放手机设备控制")
	}
	return nil
}

// deviceErr 按错误码取 HTTP 状态，保留调用方的具体中文消息；错误码表外收敛到内部错误。
func deviceErr(code, msg string) *APIError {
	status := deviceErrorHTTPStatus[code]
	if status == 0 {
		status = http.StatusInternalServerError
	}
	return apiErr(status, code, msg)
}

// loadActiveDeviceGrant 按 §4.4 规则找会话活动租约：优先 run_id 匹配，其次 run_id IS NULL。
// 无活动租约返回 (nil, nil)；查询必带 workspace_id=$ AND user_id=$（docs/45 §838），
// 跨工作区/用户一律不命中，不泄露存在性。
func (s *Server) loadActiveDeviceGrant(ctx context.Context, id *identity, conversationID, runID uuid.UUID) (*deviceGrantRecord, error) {
	if id == nil {
		return nil, errUnauthenticated
	}
	var g deviceGrantRecord
	var grantRunID uuid.UUID
	err := s.db.QueryRow(ctx, `
		SELECT g.id, g.workspace_id, g.user_id, g.conversation_id, COALESCE(g.run_id,'00000000-0000-0000-0000-000000000000'::uuid),
		       g.device_id, g.scope, g.state, g.generation, g.request_id, g.expires_at,
		       d.platform, d.external_id, d.name, d.online,
		       COALESCE((d.capabilities->>'ai_consent') = 'true', false)
		FROM agent_device_grant g JOIN agent_device d ON d.id=g.device_id
		WHERE g.conversation_id=$1 AND g.workspace_id=$2 AND g.user_id=$3
		  AND g.state='active' AND g.expires_at > now()
		ORDER BY CASE WHEN g.run_id = $4 THEN 0 WHEN g.run_id IS NULL THEN 1 ELSE 2 END,
		         g.created_at DESC
		LIMIT 1`, conversationID, id.WorkspaceID, id.UserID, runID).
		Scan(&g.ID, &g.WorkspaceID, &g.UserID, &g.ConversationID, &grantRunID,
			&g.DeviceID, &g.Scope, &g.State, &g.Generation, &g.RequestID, &g.ExpiresAt,
			&g.Platform, &g.ExternalID, &g.Name, &g.Online, &g.AIConsent)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	g.RunID = grantRunID
	return &g, nil
}

// loadDeviceGrantByID 按 grant_id 加载租约 + 设备，带工作区/用户归属校验；不属于本人返回 nil。
func (s *Server) loadDeviceGrantByID(ctx context.Context, grantID, workspaceID, userID uuid.UUID) (*deviceGrantRecord, error) {
	var g deviceGrantRecord
	err := s.db.QueryRow(ctx, `
		SELECT g.id, g.workspace_id, g.user_id, g.conversation_id, COALESCE(g.run_id,'00000000-0000-0000-0000-000000000000'::uuid),
		       g.device_id, g.scope, g.state, g.generation, g.request_id, g.expires_at,
		       d.platform, d.external_id, d.name, d.online,
		       COALESCE((d.capabilities->>'ai_consent') = 'true', false)
		FROM agent_device_grant g JOIN agent_device d ON d.id=g.device_id
		WHERE g.id=$1 AND g.workspace_id=$2 AND g.user_id=$3`, grantID, workspaceID, userID).
		Scan(&g.ID, &g.WorkspaceID, &g.UserID, &g.ConversationID, &g.RunID,
			&g.DeviceID, &g.Scope, &g.State, &g.Generation, &g.RequestID, &g.ExpiresAt,
			&g.Platform, &g.ExternalID, &g.Name, &g.Online, &g.AIConsent)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &g, nil
}

// deviceBudgetExceeded 校验每用户 10 分钟 60 条命令预算（含 observe，§6.7）。
func (s *Server) deviceBudgetExceeded(ctx context.Context, userID uuid.UUID) (bool, error) {
	var n int
	err := s.db.QueryRow(ctx, `
		SELECT count(*) FROM agent_device_command
		WHERE user_id=$1 AND created_at > now() - interval '10 minutes'`, userID).Scan(&n)
	if err != nil {
		return false, err
	}
	return n >= deviceCommandBudgetMax, nil
}

// ---- 工具入口：POST /tools/device/commands ----

// deviceCommandInput 是工具适配器（S5）组装的命令入参；模型只填动作参数，
// conversation/run/request 由会话 principal 与工具门注入。
type deviceCommandInput struct {
	ConversationID uuid.UUID
	RunID          uuid.UUID
	RequestID      uuid.UUID
	Vision         bool
	Action         string
	Payload        map[string]any
}

// handleToolDeviceCommand 是 /tools/device/commands 的 HTTP handler；校验后转 runDeviceCommand。
func (s *Server) handleToolDeviceCommand(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	if err := s.deviceCommandGuard(id); err != nil {
		return err
	}
	var raw map[string]any
	if err := decode(r, &raw); err != nil {
		return err
	}
	body := struct {
		ConversationID string
		RunID          string
		RequestID      string
		Vision         bool
		Action         string
		Payload        map[string]any
	}{
		ConversationID: payloadString(raw, "conversation_id"),
		RunID:          payloadString(raw, "run_id"),
		RequestID:      payloadString(raw, "request_id"),
		Action:         payloadString(raw, "action"),
	}
	if v, ok := raw["vision"].(bool); ok {
		body.Vision = v
	}
	if p, ok := raw["payload"].(map[string]any); ok {
		body.Payload = p
	} else if raw["payload"] != nil {
		return deviceErr(DeviceInvalidArgs, "payload 必须是对象")
	}
	// 模型工具目录把动作参数平铺在 body（pBody("x")/pBody("text")），不是嵌套 payload；
	// 这里归一成 payload（与 computer 工具链同口径，docs/45 §6.1 / 附录 B）。
	deviceFlatPayloadKeys := map[string]bool{
		"note": true, "x": true, "y": true, "reason": true,
		"x1": true, "y1": true, "x2": true, "y2": true, "duration_ms": true,
		"dx": true, "dy": true, "text": true, "name": true, "repeat": true,
	}
	envelopeKeys := map[string]bool{
		"conversation_id": true, "run_id": true, "request_id": true,
		"vision": true, "action": true, "payload": true,
	}
	for k, v := range raw {
		if envelopeKeys[k] {
			continue
		}
		if !deviceFlatPayloadKeys[k] {
			return deviceErr(DeviceInvalidArgs, "动作 "+body.Action+" 不允许参数 "+k)
		}
		if body.Payload == nil {
			body.Payload = map[string]any{}
		}
		if _, exists := body.Payload[k]; !exists {
			body.Payload[k] = v
		}
	}
	in := deviceCommandInput{
		Vision:  body.Vision,
		Action:  body.Action,
		Payload: body.Payload,
	}
	if in.Payload == nil {
		in.Payload = map[string]any{}
	}
	// 与 computer 工具链同口径：会话/run 全部服务端自查，模型不持租约句柄、
	// 不可指定归属（docs/45 §6.1、§4.4）；body 不带 conversation_id/run_id 归属。
	principal := agentPrincipalOf(r.Context())
	if principal == nil || principal.ConversationID == uuid.Nil {
		return deviceErr(DeviceInvalidArgs, "该接口只能由会话任务内的工具调用发起")
	}
	in.ConversationID = principal.ConversationID
	in.RunID = principal.RunID
	if body.RequestID != "" {
		if rid, err := uuid.Parse(body.RequestID); err == nil {
			in.RequestID = rid
		}
	}
	out, err := s.runDeviceCommand(r.Context(), in)
	if err != nil {
		return err
	}
	return ok(w, out)
}

// runDeviceCommand 是命令账本入口：先过 feature 闸门，再走 deviceCommandRun 分支。
func (s *Server) runDeviceCommand(ctx context.Context, in deviceCommandInput) (map[string]any, error) {
	if err := requireDeviceFeature(); err != nil {
		return nil, err
	}
	return s.deviceCommandRun(ctx, in)
}

// deviceCommandRun 是命令账本的核心分支（可被测试与 S5 直调；闸门由调用方负责）。
func (s *Server) deviceCommandRun(ctx context.Context, in deviceCommandInput) (map[string]any, error) {
	if err := validateDeviceActionArgs(in.Action, in.Payload); err != nil {
		return nil, err
	}
	grant, err := s.loadActiveDeviceGrant(ctx, ident(ctx), in.ConversationID, in.RunID)
	if err != nil {
		return nil, err
	}
	if grant == nil {
		return nil, deviceErr(DeviceGrantMissing, "尚未授权任何手机；请先请用户选择设备")
	}
	if !grant.AIConsent {
		return nil, deviceErr(DevicePolicyDenied, "当前身份或设置不允许使用设备连接器（观察者、代访问或未同意截图发送）")
	}
	// 会话级租约 run_id 可为空（授权时未绑定 run）；本次命令来自某个 run 时，
	// 命令/快照/确认卡统一绑定到该 run（agent_action.run_id NOT NULL）。
	if in.RunID != uuid.Nil {
		grant.RunID = in.RunID
	}

	if in.Action == "observe" {
		return s.deviceRunObserve(ctx, grant, in)
	}
	return s.deviceRunWrite(ctx, grant, in)
}

// deviceRunObserve 登记 observe 命令并同步等待桌面回执（deadline 20s，等待预算 35s）。
func (s *Server) deviceRunObserve(ctx context.Context, grant *deviceGrantRecord, in deviceCommandInput) (map[string]any, error) {
	return s.enqueueObserve(ctx, grant, in, deviceObserveDeadline, deviceCommandWaitBudget)
}

// enqueueObserve 预算校验后登记 observe 命令并等待回执；deadline 与等待预算由调用方给出。
func (s *Server) enqueueObserve(ctx context.Context, grant *deviceGrantRecord, in deviceCommandInput,
	deadline, waitBudget time.Duration) (map[string]any, error) {
	exceeded, err := s.deviceBudgetExceeded(ctx, grant.UserID)
	if err != nil {
		return nil, err
	}
	if exceeded {
		return nil, deviceErr(DeviceBudgetExceeded, "操作次数已达上限（10 分钟 60 次），请稍后再试")
	}
	payloadJSON, _ := json.Marshal(in.Payload)
	inputHash := deviceInputHash(in.Action, payloadJSON)
	requestID := in.RequestID
	if requestID == uuid.Nil {
		requestID = uuid.New()
	}
	commandID := uuid.New()
	deadlineAt := s.now().Add(deadline)
	if _, err := s.db.Exec(ctx, `
		INSERT INTO agent_device_command
		(id, grant_id, workspace_id, user_id, conversation_id, run_id, request_id,
		 action_kind, payload, input_hash, state, requires_confirmation, generation, deadline_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued',false,$11,$12)`,
		commandID, grant.ID, grant.WorkspaceID, grant.UserID, grant.ConversationID,
		nullUUID(grant.RunID), requestID, in.Action, payloadJSON, inputHash, grant.Generation, deadlineAt); err != nil {
		return nil, err
	}
	s.audit(ctx, DeviceAuditCommandQueued, "agent_device_command", commandID.String(), "ok", map[string]any{
		"action_kind": in.Action, "grant_id": grant.ID.String(),
	})
	return s.waitForDeviceCommand(ctx, commandID, waitBudget)
}

// deviceRunWrite 写类分支：vision 门控 → 租约 scope/generation → 硬禁区 → 预算 → 预览快照 → 落确认卡。
func (s *Server) deviceRunWrite(ctx context.Context, grant *deviceGrantRecord, in deviceCommandInput) (map[string]any, error) {
	// §5.2⑥ 步骤 1：当前模型必须能看图。
	if !in.Vision {
		return nil, deviceErr(DeviceModelNoVision, "当前模型不能看图，无法在手机上安全操作，请更换支持看图的模型")
	}
	// 步骤 2：租约必须是 act 且 generation 匹配。
	if grant.Scope != "act" {
		return nil, deviceErr(DeviceScopeDenied, "当前授权只允许观察，不允许操作；请用户选择「允许操作」后重试")
	}
	// 步骤 3：硬禁区校验（敏感文本 / 电源键滥用 / 平台不支持键）。
	if err := deviceHardForbidden(in.Action, in.Payload, grant.Platform); err != nil {
		s.audit(ctx, DeviceAuditHardForbidden, "agent_device_command", grant.ID.String(), "denied", map[string]any{
			"action_kind": in.Action,
		})
		return nil, err
	}
	// 步骤 4：预算。
	exceeded, err := s.deviceBudgetExceeded(ctx, grant.UserID)
	if err != nil {
		return nil, err
	}
	if exceeded {
		return nil, deviceErr(DeviceBudgetExceeded, "操作次数已达上限（10 分钟 60 次），请稍后再试")
	}
	// 步骤 5：预览快照。60s 内最新快照；否则内联辅助 observe（最多 8s）；失败不落卡。
	previewSnapshotID, err := s.devicePreviewSnapshot(ctx, grant)
	if err != nil {
		return nil, err
	}
	// 步骤 6：过期同租约旧待确认卡，落新卡（不插 command、不执行）。
	cardID, _, summary, err := s.createDeviceCard(ctx, grant, in.Action, in.Payload, previewSnapshotID)
	if err != nil {
		return nil, err
	}
	// 步骤 7：模型预览（card_id 在模型侧投影为 action_id；approval_hash 不外发）。
	return map[string]any{
		"requires_confirmation": true,
		"action_id":              cardID.String(),
		"card_id":                cardID.String(),
		"summary":                summary,
		"hint":                   "已生成确认卡片，等待用户逐张确认后执行；不要重复提交",
		"preview_snapshot_id":    previewSnapshotID,
		"action_kind":            in.Action,
		"device": map[string]any{
			"name":      grant.Name,
			"platform":  grant.Platform,
			"short_id":  deviceShortID(grant.Platform, grant.ExternalID),
		},
	}, nil
}

// devicePreviewSnapshot 取设备 60s 内最新快照；无则内联一条辅助 observe 并等待（≤8s）。
// 预览取图失败（超时/离线）返回 409，不创建确认卡（§5.2⑥ 步骤 5）。
func (s *Server) devicePreviewSnapshot(ctx context.Context, grant *deviceGrantRecord) (string, error) {
	var snapshotID uuid.UUID
	err := s.db.QueryRow(ctx, `
		SELECT id FROM agent_device_snapshot
		WHERE device_id=$1 AND created_at > now() - interval '60 seconds'
		ORDER BY created_at DESC, id DESC LIMIT 1`, grant.DeviceID).Scan(&snapshotID)
	switch err {
	case nil:
		return snapshotID.String(), nil
	case pgx.ErrNoRows:
	default:
		return "", err
	}
	// 内联辅助 observe：复用 observe 入队与等待逻辑，预算窗口 8s。
	aux := deviceCommandInput{
		ConversationID: grant.ConversationID,
		RunID:          grant.RunID,
		Action:         "observe",
		Payload:        map[string]any{"note": "写入前画面预览"},
	}
	out, err := s.enqueueObserve(ctx, grant, aux, deviceInlineObserveBudget, deviceInlineObserveBudget)
	if err != nil {
		return "", err
	}
	if id, _ := out["snapshot_id"].(string); id != "" {
		return id, nil
	}
	return "", deviceErr(DeviceTimeout, "操作超时，无法确认是否已生效；请先人工核对手机画面，不要重复操作")
}

// ---- 确认卡：落卡 / 校验 / 取消 ----

// deviceCardParams 是 agent_action.params 中绑定的执行凭据（服务端存，不外发模型）。
type deviceCardParams struct {
	GrantID           string         `json:"grant_id"`
	ConversationID    string         `json:"conversation_id"`
	Generation        int64          `json:"generation"`
	ActionKind        string         `json:"action_kind"`
	Payload           map[string]any `json:"payload"`
	ApprovalHash      string         `json:"approval_hash"`
	DeviceID          string         `json:"device_id"`
	DeviceName        string         `json:"device_name"`
	Platform          string         `json:"platform"`
	ShortID           string         `json:"short_id"`
	PreviewSnapshotID string         `json:"preview_snapshot_id"`
}

// createDeviceCard 落一张 device_command 待确认卡；同租约旧 pending 卡先过期。
// 返回 cardID、approvalHash、服务端模板摘要。
func (s *Server) createDeviceCard(ctx context.Context, grant *deviceGrantRecord, action string,
	payload map[string]any, previewSnapshotID string) (uuid.UUID, string, string, error) {
	payloadJSON, _ := json.Marshal(payload)
	approvalHash := deviceApprovalHash(action, payloadJSON, grant.Generation)
	shortID := deviceShortID(grant.Platform, grant.ExternalID)
	summary := deviceActionSummary(action, payload, grant.Name, grant.Platform)
	params := deviceCardParams{
		GrantID:           grant.ID.String(),
		ConversationID:    grant.ConversationID.String(),
		Generation:        grant.Generation,
		ActionKind:        action,
		Payload:           payload,
		ApprovalHash:      approvalHash,
		DeviceID:          grant.DeviceID.String(),
		DeviceName:        grant.Name,
		Platform:          grant.Platform,
		ShortID:           shortID,
		PreviewSnapshotID: previewSnapshotID,
	}
	paramsJSON, _ := json.Marshal(params)
	preview := map[string]any{
		"title":             "手机操作确认",
		"summary":           summary,
		"device_name":       grant.Name,
		"platform":          grant.Platform,
		"short_id":          shortID,
		"action_kind":       action,
		"preview_snapshot_id": previewSnapshotID,
		"notices":           []string{"执行后可能改变手机内容；出现未知结果请人工核对，不要重复操作"},
	}
	previewJSON, _ := json.Marshal(preview)
	targetKey := grant.ID.String() + "#" + approvalHash[:12]

	// 旧待确认卡过期（同一租约唯一开放卡；§6.4 同 agent_computer_commands 先例）。
	_, _ = s.agentMutateActions(ctx, grant.ConversationID, `
		UPDATE agent_action SET status='expired', revision=revision+1
		WHERE user_id=$1 AND tool_name='device_command' AND target_key=$2
		  AND status IN ('pending','needs_input')`, grant.UserID, targetKey)

	var cardID uuid.UUID
	err := s.withTx(ctx, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			INSERT INTO agent_action
			(conversation_id, run_id, batch_id, workspace_id, user_id, tool_call_id, tool_name, kind,
			 target_type, target_id, target_key, status, params, preview, fingerprint, expires_at)
			VALUES ($1,$2,$3,$4,$5,$6,'device_command','W','device',$7,$8,'pending',
			 $9::jsonb,$10::jsonb,$11, now() + interval '5 minutes')
			RETURNING id`,
			grant.ConversationID, nullUUID(grant.RunID), uuid.New(), grant.WorkspaceID, grant.UserID,
			"device:"+uuid.NewString(), grant.DeviceID.String(), targetKey,
			paramsJSON, previewJSON, approvalHash).Scan(&cardID); err != nil {
			return err
		}
		return appendAgentActionEventTx(ctx, tx, cardID, false)
	})
	if err != nil {
		return uuid.Nil, "", "", err
	}
	return cardID, approvalHash, summary, nil
}

// deviceCardRecord 是加载出的确认卡视图（含服务端绑定凭据）。
type deviceCardRecord struct {
	ID         uuid.UUID
	UserID     uuid.UUID
	Status     string
	Params     deviceCardParams
	Fingerprint string
	ExpiresAt  time.Time
}

// loadDeviceCard 按 card_id 加载本人卡片；不存在/不属于本人返回 nil（404 语义，不泄露存在性）。
func (s *Server) loadDeviceCard(ctx context.Context, cardID, userID uuid.UUID) (*deviceCardRecord, error) {
	var c deviceCardRecord
	var params []byte
	err := s.db.QueryRow(ctx, `
		SELECT id, user_id, status, COALESCE(params, '{}'::jsonb), fingerprint, expires_at
		FROM agent_action
		WHERE id=$1 AND user_id=$2 AND tool_name='device_command'`, cardID, userID).
		Scan(&c.ID, &c.UserID, &c.Status, &params, &c.Fingerprint, &c.ExpiresAt)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(params, &c.Params)
	// agent_action 终态枚举不含 cancelled；用户取消待确认卡落 rejected，对外统一投影为 cancelled。
	if c.Status == "rejected" {
		c.Status = "cancelled"
	}
	return &c, nil
}

// confirmDeviceCommand 处理 POST /agent/device/commands：卡片本人/pending/hash 一致后入队写命令。
// deviceConfirmBody 是 POST /agent/device/commands 的确认入队体。
type deviceConfirmBody struct {
	RunID        string `json:"run_id"`
	RequestID    string `json:"request_id"`
	CardID       string `json:"card_id"`
	ApprovalHash string `json:"approval_hash"`
}

func (s *Server) confirmDeviceCommand(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	if err := s.deviceCommandGuard(id); err != nil {
		return err
	}
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	var body deviceConfirmBody
	if err := decode(r, &body); err != nil {
		return err
	}
	v, err := s.confirmDeviceCommandRequest(r.Context(), id, body)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"command": v})
	return nil
}

// confirmDeviceCommandRequest 执行卡片本人/pending/hash 一致性校验后入队；特征闸门在 handler 层。
func (s *Server) confirmDeviceCommandRequest(ctx context.Context, id *identity, body deviceConfirmBody) (deviceCommandView, error) {
	cardID, err := uuid.Parse(body.CardID)
	if err != nil {
		return deviceCommandView{}, deviceErr(DeviceInvalidArgs, "card_id 必须是 UUID")
	}
	requestID, err := uuid.Parse(body.RequestID)
	if err != nil {
		return deviceCommandView{}, deviceErr(DeviceInvalidArgs, "request_id 必须是 UUID")
	}
	var runID uuid.UUID
	if strings.TrimSpace(body.RunID) != "" {
		if runID, err = uuid.Parse(strings.TrimSpace(body.RunID)); err != nil {
			return deviceCommandView{}, deviceErr(DeviceInvalidArgs, "run_id 必须是 UUID")
		}
	}
	card, err := s.loadDeviceCard(ctx, cardID, id.UserID)
	if err != nil {
		return deviceCommandView{}, err
	}
	if card == nil {
		return deviceCommandView{}, deviceErr(DeviceNotFound, "设备或记录不存在，可能已被移除")
	}
	// 卡片状态 / 指纹 / 绑定一致性校验；失配 409 device_approval_conflict。
	if card.Status != "pending" {
		return deviceCommandView{}, deviceErr(DeviceApprovalConflict, "这次操作的内容或授权版本已变化，请重新生成确认卡后再确认")
	}
	if card.Fingerprint == "" || card.Fingerprint != body.ApprovalHash ||
		card.Params.ApprovalHash != body.ApprovalHash {
		return deviceCommandView{}, deviceErr(DeviceApprovalConflict, "这次操作的内容或授权版本已变化，请重新生成确认卡后再确认")
	}
	grantID, err := uuid.Parse(card.Params.GrantID)
	if err != nil {
		return deviceCommandView{}, deviceErr(DeviceApprovalConflict, "卡片绑定的授权已失效，请重新生成确认卡")
	}
	// 校验租约仍 active、generation 与卡片一致、scope=act、设备在线。
	grant, err := s.loadDeviceGrantByID(ctx, grantID, id.WorkspaceID, id.UserID)
	if err != nil {
		return deviceCommandView{}, err
	}
	if grant == nil || grant.State != "active" || grant.Generation != card.Params.Generation ||
		grant.Scope != "act" || !grant.Online {
		return deviceCommandView{}, deviceErr(DeviceApprovalConflict, "这次操作的内容或授权版本已变化，请重新生成确认卡后再确认")
	}

	// 同 request_id 幂等：返回原命令视图。
	var existingID uuid.UUID
	err = s.db.QueryRow(ctx, `
		SELECT id FROM agent_device_command WHERE grant_id=$1 AND request_id=$2`,
		grantID, requestID).Scan(&existingID)
	if err == nil {
		return s.loadDeviceCommandView(ctx, existingID)
	}
	if err != pgx.ErrNoRows {
		return deviceCommandView{}, err
	}

	payloadJSON, _ := json.Marshal(card.Params.Payload)
	inputHash := deviceInputHash(card.Params.ActionKind, payloadJSON)
	deadline := s.now().Add(deviceActionDeadline)
	commandID := uuid.New()
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		// 卡片 pending → executing（CAS；同一张卡不能再发起第二条命令）。
		tag, err := tx.Exec(ctx, `
			UPDATE agent_action SET status='executing', executed_at=now(), revision=revision+1
			WHERE id=$1 AND status='pending'`, cardID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return deviceErr(DeviceApprovalConflict, "这次操作的内容或授权版本已变化，请重新生成确认卡后再确认")
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO agent_device_command
			(grant_id, workspace_id, user_id, conversation_id, run_id, request_id, card_id, approval_hash,
			 action_kind, payload, input_hash, state, requires_confirmation, generation, deadline_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'queued',true,$12,$13)`,
			grantID, grant.WorkspaceID, grant.UserID, grant.ConversationID, nullUUID(runID), requestID,
			cardID, card.Params.ApprovalHash, card.Params.ActionKind, payloadJSON, inputHash,
			grant.Generation, deadline)
		return err
	})
	if err != nil {
		return deviceCommandView{}, err
	}
	s.audit(ctx, DeviceAuditCommandConfirmed, "agent_device_command", commandID.String(), "ok", map[string]any{
		"action_kind": card.Params.ActionKind, "grant_id": grantID.String(), "card_id": cardID.String(),
	})
	return s.loadDeviceCommandView(ctx, commandID)
}

// cancelDeviceCard 处理 POST /agent/device/cards/{card_id}/cancel：pending→cancelled 幂等；已消费 409。
func (s *Server) cancelDeviceCard(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	if err := s.deviceCommandGuard(id); err != nil {
		return err
	}
	cardID, err := uuid.Parse(chi.URLParam(r, "card_id"))
	if err != nil {
		return deviceErr(DeviceInvalidArgs, "card_id 必须是 UUID")
	}
	card, err := s.loadDeviceCard(r.Context(), cardID, id.UserID)
	if err != nil {
		return err
	}
	if card == nil {
		return deviceErr(DeviceNotFound, "设备或记录不存在，可能已被移除")
	}
	switch card.Status {
	case "pending":
		convID, _ := uuid.Parse(card.Params.ConversationID)
		if _, err := s.agentMutateActions(r.Context(), convID, `
			UPDATE agent_action SET status='rejected', finished_at=now(), revision=revision+1
			WHERE id=$1 AND status='pending'`, cardID); err != nil {
			return err
		}
	case "cancelled":
		// 幂等：重复取消不报错。
	default:
		return deviceErr(DeviceApprovalConflict, "卡片已执行或已失效，不能再取消")
	}
	return ok(w, map[string]any{"card_id": cardID.String(), "status": "cancelled"})
}

// listDeviceCommands 处理 GET /agent/device/commands?conversation_id=&limit=50。
func (s *Server) listDeviceCommands(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	if err := s.deviceCommandGuard(id); err != nil {
		return err
	}
	conversationID, err := uuid.Parse(r.URL.Query().Get("conversation_id"))
	if err != nil {
		return deviceErr(DeviceInvalidArgs, "conversation_id 必须是 UUID")
	}
	limit := 50
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := parseIntLimit(raw, 1, 200); err == nil {
			limit = n
		}
	}
	rows, err := s.db.Query(r.Context(), `
		SELECT `+deviceCommandColumns+`
		FROM agent_device_command c JOIN agent_device_grant g ON g.id=c.grant_id
		WHERE c.conversation_id=$1 AND g.workspace_id=$2 AND g.user_id=$3
		ORDER BY c.created_at DESC LIMIT $4`, conversationID, id.WorkspaceID, id.UserID, limit)
	if err != nil {
		return err
	}
	defer rows.Close()
	commands := []deviceCommandView{}
	for rows.Next() {
		row, err := scanDeviceCommand(rows)
		if err != nil {
			return err
		}
		v, err := s.projectDeviceCommandView(r.Context(), row)
		if err != nil {
			return err
		}
		commands = append(commands, v)
	}
	return ok(w, map[string]any{"commands": commands})
}

// loadDeviceCommandView 按命令 ID 投影账本视图（本人归属由调用方保证）。
func (s *Server) loadDeviceCommandView(ctx context.Context, commandID uuid.UUID) (deviceCommandView, error) {
	row, err := scanDeviceCommand(s.db.QueryRow(ctx,
		"SELECT "+deviceCommandColumns+" FROM agent_device_command c WHERE c.id=$1", commandID))
	if err != nil {
		return deviceCommandView{}, err
	}
	return s.projectDeviceCommandView(ctx, row)
}

// projectDeviceCommandView 把账本行投影为对外视图；剥离 payload 原文 / approval_hash / request_id。
func (s *Server) projectDeviceCommandView(ctx context.Context, row *deviceCommandRow) (deviceCommandView, error) {
	v := deviceCommandView{
		ID:         row.ID.String(),
		GrantID:    row.GrantID.String(),
		ActionKind: row.ActionKind,
		State:      row.State,
		ErrorCode:  row.ErrorCode,
		CreatedAt:  row.CreatedAt.Format(time.RFC3339),
		UpdatedAt:  row.UpdatedAt.Format(time.RFC3339),
	}
	if row.CardID != uuid.Nil {
		v.CardID = row.CardID.String()
	}
	if len(row.Result) > 0 && string(row.Result) != "null" {
		v.Result = row.Result
		var result struct {
			SnapshotID         string `json:"snapshot_id"`
			PostSnapshotID     string `json:"post_snapshot_id"`
			ErrorMessage       string `json:"error_message"`
		}
		_ = json.Unmarshal(row.Result, &result)
		v.ErrorMessage = result.ErrorMessage
	}
	// 预/后快照：按命令关联的快照行先后顺序解析（首条=预览，末条=后截图）。
	pre, post, err := s.deviceSnapshotIDsForCommand(ctx, row.ID)
	if err != nil {
		return v, err
	}
	v.PreSnapshotID = pre
	v.PostSnapshotID = post
	v.Summary = deviceActionSummary(row.ActionKind, row.payloadAsMap(), "", "")
	return v, nil
}

// deviceSnapshotIDsForCommand 返回命令关联快照的首/末 ID（无则空串）。
func (s *Server) deviceSnapshotIDsForCommand(ctx context.Context, commandID uuid.UUID) (string, string, error) {
	rows, err := s.db.Query(ctx, `
		SELECT id FROM agent_device_snapshot WHERE command_id=$1
		ORDER BY created_at ASC, id ASC`, commandID)
	if err != nil {
		return "", "", err
	}
	defer rows.Close()
	ids := []uuid.UUID{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return "", "", err
		}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return "", "", nil
	}
	pre := ids[0].String()
	post := ""
	if len(ids) > 1 {
		post = ids[len(ids)-1].String()
	}
	return pre, post, nil
}

// payloadAsMap 解析命令 payload 为 map（失败返回 nil，不影响视图）。
func (row *deviceCommandRow) payloadAsMap() map[string]any {
	if len(row.Payload) == 0 || string(row.Payload) == "null" {
		return nil
	}
	var m map[string]any
	_ = json.Unmarshal(row.Payload, &m)
	return m
}

// parseIntLimit 解析分页 limit，夹在 [min,max]。
func parseIntLimit(raw string, min, max int) (int, error) {
	var n int
	if _, err := fmt.Sscanf(raw, "%d", &n); err != nil {
		return 0, err
	}
	if n < min {
		n = min
	}
	if n > max {
		n = max
	}
	return n, nil
}

// ---- 动作参数白名单与硬禁区（§6.2、§9.2）----

// deviceCommandPayloadKeys 按动作限定允许的参数键；未知键直接 422。
var deviceCommandPayloadKeys = map[string]map[string]bool{
	"observe": {"note": true},
	"tap":     {"x": true, "y": true, "reason": true},
	"swipe":   {"x1": true, "y1": true, "x2": true, "y2": true, "duration_ms": true, "reason": true},
	"scroll":  {"x": true, "y": true, "dx": true, "dy": true, "reason": true},
	"text":    {"text": true},
	"key":     {"name": true, "repeat": true},
}

// deviceSensitiveTextRe 是永不允许进入文本/按键参数的敏感内容（§9.2）。
var deviceSensitiveTextRe = regexp.MustCompile(`(?i)支付密码|银行卡|卡号|验证码|校验码|身份证|恢复出厂|抹掉|退出\s*Apple\s*ID|屏幕使用时间密码|锁屏密码`)

// deviceControlCharRe 拒绝 C0/C1 控制符（\t\n\r 除外），与既有 computerTextRe 同标准。
var deviceControlCharRe = regexp.MustCompile(`^[^\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]*$`)

// deviceASCIIOnly 判断字符串是否全部为 ASCII（rune ≤ 0x7F）。设备文本输入仅 ASCII 可用。
func deviceASCIIOnly(s string) bool {
	for _, r := range s {
		if r > 0x7F {
			return false
		}
	}
	return true
}

func payloadFloat(payload map[string]any, key string) (float64, bool) {
	v, ok := payload[key]
	if !ok || v == nil {
		return 0, false
	}
	switch n := v.(type) {
	case float64:
		return n, true
	case int:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	}
	return 0, false
}

func payloadInt(payload map[string]any, key string) (int, bool) {
	v, ok := payload[key]
	if !ok || v == nil {
		return 0, false
	}
	switch n := v.(type) {
	case float64:
		return int(n), true
	case int:
		return n, true
	case json.Number:
		i, err := n.Int64()
		return int(i), err == nil
	}
	return 0, false
}

func payloadString(payload map[string]any, key string) string {
	if v, ok := payload[key].(string); ok {
		return v
	}
	return ""
}

// validateDeviceActionArgs 校验动作白名单、参数键、取值范围与格式；不做平台硬禁区判断。
func validateDeviceActionArgs(action string, payload map[string]any) error {
	allowed, ok := deviceCommandPayloadKeys[action]
	if !ok {
		return deviceErr(DeviceInvalidArgs, "不支持的设备动作："+action)
	}
	for k := range payload {
		if !allowed[k] {
			return deviceErr(DeviceInvalidArgs, "动作 "+action+" 不允许参数 "+k)
		}
	}
	switch action {
	case "observe":
		if note := payloadString(payload, "note"); len([]rune(note)) > 80 {
			return deviceErr(DeviceInvalidArgs, "note 不能超过 80 字")
		}
	case "tap":
		x, xok := payloadFloat(payload, "x")
		y, yok := payloadFloat(payload, "y")
		if !xok || !yok || !deviceValidCoord(x) || !deviceValidCoord(y) {
			return deviceErr(DeviceInvalidArgs, "x、y 必须是 0~1 的坐标（最多 4 位小数）")
		}
		if reason := payloadString(payload, "reason"); len([]rune(reason)) > 120 {
			return deviceErr(DeviceInvalidArgs, "reason 不能超过 120 字")
		}
	case "swipe":
		x1, _ := payloadFloat(payload, "x1")
		y1, _ := payloadFloat(payload, "y1")
		x2, _ := payloadFloat(payload, "x2")
		y2, _ := payloadFloat(payload, "y2")
		if !deviceValidCoord(x1) || !deviceValidCoord(y1) || !deviceValidCoord(x2) || !deviceValidCoord(y2) {
			return deviceErr(DeviceInvalidArgs, "滑动坐标必须是 0~1（最多 4 位小数）")
		}
		dur, dok := payloadInt(payload, "duration_ms")
		if !dok || dur < 120 || dur > 1500 {
			return deviceErr(DeviceInvalidArgs, "duration_ms 必须在 120~1500 毫秒之间")
		}
		if dist := deviceCoordDist(x1, y1, x2, y2); dist <= 0.01 {
			return deviceErr(DeviceInvalidArgs, "滑动起止点距离过近，需要真正的滑动距离")
		}
	case "scroll":
		x, xok := payloadFloat(payload, "x")
		y, yok := payloadFloat(payload, "y")
		if !xok || !yok || !deviceValidCoord(x) || !deviceValidCoord(y) {
			return deviceErr(DeviceInvalidArgs, "滚动坐标必须是 0~1（最多 4 位小数）")
		}
		dx, _ := payloadInt(payload, "dx")
		dy, _ := payloadInt(payload, "dy")
		if (dx != -1 && dx != 0 && dx != 1) || (dy != -1 && dy != 0 && dy != 1) || (dx == 0 && dy == 0) {
			return deviceErr(DeviceInvalidArgs, "dx、dy 只能取 -1/0/1，且不能同时为 0")
		}
	case "text":
		text := payloadString(payload, "text")
		runes := []rune(text)
		if len(runes) < 1 || len(runes) > 200 {
			return deviceErr(DeviceInvalidArgs, "文本长度必须在 1~200 字之间")
		}
		if !deviceControlCharRe.MatchString(text) {
			return deviceErr(DeviceInvalidArgs, "文本包含无法保存的控制字符")
		}
		// E-13R UE-13-1：上游 phonebeam HID 仅 US ASCII，非 ASCII（中文/emoji/全角标点等）不会落字，
		// 在服务端明确拒绝（错误码稳定为 device_invalid_args，422），不静默放宽。
		if !deviceASCIIOnly(text) {
			return deviceErr(DeviceInvalidArgs, "文本仅支持 ASCII；中文、emoji、全角标点等非 ASCII 字符无法落到手机，请人工粘贴到手机")
		}
	case "key":
		name := payloadString(payload, "name")
		if !deviceKeyNames[name] {
			return deviceErr(DeviceInvalidArgs, "不支持的按键："+name)
		}
		repeat, _ := payloadInt(payload, "repeat")
		if repeat < 1 || repeat > 3 {
			return deviceErr(DeviceInvalidArgs, "repeat 必须在 1~3 次之间")
		}
	}
	return nil
}

// deviceValidCoord 校验坐标 0~1 且最多 4 位小数。
func deviceValidCoord(v float64) bool {
	if v < 0 || v > 1 {
		return false
	}
	return math.Round(v*10000)/10000 == v
}

func deviceCoordDist(x1, y1, x2, y2 float64) float64 {
	dx, dy := x2-x1, y2-y1
	return math.Sqrt(dx*dx + dy*dy)
}

// deviceHardForbidden 执行平台相关硬禁区：敏感文本、电源键重复、iOS 不支持的键。
func deviceHardForbidden(action string, payload map[string]any, platform string) error {
	if action == "text" {
		if deviceSensitiveTextRe.MatchString(payloadString(payload, "text")) {
			return deviceErr(DeviceHardForbidden, "目标命中硬禁区，永远拒绝")
		}
		return nil
	}
	if action == "key" {
		name := payloadString(payload, "name")
		repeat, _ := payloadInt(payload, "repeat")
		if name == "power" && repeat > 1 {
			return deviceErr(DeviceHardForbidden, "电源键不允许重复按下")
		}
		if platform == "ios" && name == "rotate" {
			return deviceErr(DeviceActionNotSupported, "当前设备不支持该按键")
		}
	}
	return nil
}

// deviceActionSummary 生成服务端模板摘要（不写模型原文；§6.4 模板）。
func deviceActionSummary(action string, payload map[string]any, name, platform string) string {
	device := name
	if platform != "" {
		device = name + "（" + platform + "）"
	}
	switch action {
	case "observe":
		return "观察 " + device + " 当前画面"
	case "tap":
		x, _ := payloadFloat(payload, "x")
		y, _ := payloadFloat(payload, "y")
		return fmt.Sprintf("在 %s 上点按屏幕 (%.0f%%, %.0f%%)", device, x*100, y*100)
	case "swipe":
		x1, _ := payloadFloat(payload, "x1")
		y1, _ := payloadFloat(payload, "y1")
		x2, _ := payloadFloat(payload, "x2")
		y2, _ := payloadFloat(payload, "y2")
		return fmt.Sprintf("在 %s 上滑动 (%.0f%%, %.0f%%) → (%.0f%%, %.0f%%)", device, x1*100, y1*100, x2*100, y2*100)
	case "scroll":
		dx, _ := payloadInt(payload, "dx")
		dy, _ := payloadInt(payload, "dy")
		return fmt.Sprintf("在 %s 上滚动 (%d, %d)", device, dx, dy)
	case "text":
		text := payloadString(payload, "text")
		return fmt.Sprintf("输入文本：“%s”（%d 个字）", text, len([]rune(text)))
	case "key":
		return "按键 " + payloadString(payload, "name")
	}
	return action
}

// ---- 观察等待 ----

// waitForDeviceCommand 轮询命令终态；deadline 20s，等待预算 35s（§5.2⑤）。
// 终态返回成功体；失败/超时按错误码返回 409；预算用完按超时返回，不擅自标失败。
func (s *Server) waitForDeviceCommand(ctx context.Context, commandID uuid.UUID, budget time.Duration) (map[string]any, error) {
	deadline := time.Now().Add(budget)
	for {
		row, err := scanDeviceCommand(s.db.QueryRow(ctx,
			"SELECT "+deviceCommandColumns+" FROM agent_device_command c WHERE c.id=$1", commandID))
		if err != nil {
			return nil, err
		}
		switch row.State {
		case "succeeded":
			return s.deviceObserveSuccessBody(ctx, row)
		case "failed":
			failMsg := row.ErrorCode
			var failResult struct {
				ErrorMessage string `json:"error_message"`
			}
			if len(row.Result) > 0 {
				_ = json.Unmarshal(row.Result, &failResult)
				if failResult.ErrorMessage != "" {
					failMsg = failResult.ErrorMessage
				}
			}
			return nil, deviceErr(deviceFallbackErrorCode(row.ErrorCode), failMsg)
		case "expired":
			return nil, deviceErr(DeviceTimeout, "操作超时，无法确认是否已生效；请先人工核对手机画面，不要重复操作")
		}
		if time.Now().After(deadline) {
			return nil, deviceErr(DeviceTimeout, "操作超时，无法确认是否已生效；请先人工核对手机画面，不要重复操作")
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(deviceCommandWaitPoll):
		}
	}
}

// deviceFallbackErrorCode 把未登记的回执错误码收敛到内部错误；不向模型泄露原始枚举。
func deviceFallbackErrorCode(code string) string {
	if code == "" {
		return DeviceActionFailed
	}
	if _, ok := deviceErrorHints[code]; ok {
		return code
	}
	return DeviceActionFailed
}

// deviceObserveSuccessBody 组装 §5.2⑤ 成功体（不含 grant_id/card_id/approval_hash/request_id）。
func (s *Server) deviceObserveSuccessBody(ctx context.Context, row *deviceCommandRow) (map[string]any, error) {
	var result struct {
		SnapshotID  string `json:"snapshot_id"`
		Width       int    `json:"width"`
		Height      int    `json:"height"`
		Rotation    int    `json:"rotation"`
		ObservedAt  string `json:"observed_at"`
		DurationMS  int    `json:"duration_ms"`
		ErrorMessage string `json:"error_message"`
	}
	if len(row.Result) > 0 && string(row.Result) != "null" {
		_ = json.Unmarshal(row.Result, &result)
	}
	var platform, externalID, name string
	_ = s.db.QueryRow(ctx, `
		SELECT d.platform, d.external_id, d.name FROM agent_device_grant g
		JOIN agent_device d ON d.id=g.device_id WHERE g.id=$1`, row.GrantID).
		Scan(&platform, &externalID, &name)
	body := map[string]any{
		"ok":           true,
		"snapshot_id":  result.SnapshotID,
		"width":        result.Width,
		"height":       result.Height,
		"rotation":     result.Rotation,
		"observed_at":  result.ObservedAt,
		"duration_ms":  result.DurationMS,
		"device": map[string]any{
			"name":     name,
			"platform": platform,
			"short_id": deviceShortID(platform, externalID),
		},
	}
	return body, nil
}

// ---- 桌面执行器端点（pending / dispatch / receipt；路由与证明操作注册归 S5）----

// desktopDeviceVerified 读取验签通过的桌面设备 ID；未通过证明返回 403。
func (s *Server) desktopDeviceVerified(r *http.Request) (uuid.UUID, error) {
	// 桌面证明挑战里签的是 desktop_proof.go 登记的操作名（与 desktop/src/client/device.ts 一致），
	// 不能按方法+路径临时拼名，否则服务端 challenge.Operation 永不匹配。
	op := ""
	switch {
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/agent/device/commands/pending"):
		op = "device.commands.pending"
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/dispatch"):
		op = "device.commands.dispatch"
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/receipt"):
		op = "device.commands.receipt"
	}
	if op == "" {
		return uuid.Nil, apiErr(403, "desktop_device_proof_invalid", "设备证明缺失或已过期，请重试")
	}
	_, _, err := s.desktopReadAndVerifyProof(r, op)
	if err != nil {
		return uuid.Nil, err
	}
	deviceID, ok := desktopVerifiedDevice(r.Context())
	if !ok {
		return uuid.Nil, apiErr(403, "desktop_device_proof_invalid", "设备证明缺失或已过期，请重试")
	}
	return deviceID, nil
}

// pendingDeviceCommands GET /agent/device/commands/pending：queued 未过期，仅本桌面设备。
func (s *Server) pendingDeviceCommands(w http.ResponseWriter, r *http.Request) error {
	desktopID, err := s.desktopDeviceVerified(r)
	if err != nil {
		return err
	}
	rows, err := s.db.Query(r.Context(), `
		SELECT c.id::text, COALESCE(c.run_id::text,''), c.action_kind, COALESCE(c.payload,'null'::jsonb),
		       COALESCE(to_char(c.deadline_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
		       c.generation, g.id::text,
		       d.external_id, d.platform, d.name, d.id::text
		FROM agent_device_command c
		JOIN agent_device_grant g ON g.id=c.grant_id
		JOIN agent_device d ON d.id=g.device_id
		WHERE d.desktop_device_id=$1 AND c.state='queued'
		  AND (c.deadline_at IS NULL OR c.deadline_at > now())
		  AND g.state='active' AND g.expires_at > now()
		ORDER BY c.created_at ASC LIMIT 50`, desktopID)
	if err != nil {
		return err
	}
	defer rows.Close()
	commands := []map[string]any{}
	for rows.Next() {
		var id, runID, actionKind, payloadRaw, deadline string
		var generation int64
		var grantID, deviceID, externalID, platform, name string
		if err := rows.Scan(&id, &runID, &actionKind, &payloadRaw, &deadline, &generation,
			&grantID, &externalID, &platform, &name, &deviceID); err != nil {
			return err
		}
		commands = append(commands, map[string]any{
			"id":          id,
			"grant_id":    grantID,
			"run_id":      runID,
			"action_kind": actionKind,
			"payload":     json.RawMessage(payloadRaw),
			"deadline_at": deadline,
			"generation":  generation,
			"device": map[string]any{
				"external_id": externalID,
				"platform":    platform,
				"name":        name,
				"short_id":    deviceShortID(platform, externalID),
				"device_id":   deviceID,
			},
		})
	}
	return ok(w, map[string]any{"commands": commands})
}

// dispatchDeviceCommand POST /agent/device/commands/{id}/dispatch：CAS queued→dispatched。
func (s *Server) dispatchDeviceCommand(w http.ResponseWriter, r *http.Request) error {
	desktopID, err := s.desktopDeviceVerified(r)
	if err != nil {
		return err
	}
	commandID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceErr(DeviceInvalidArgs, "命令 ID 必须是 UUID")
	}
	var body struct {
		Generation int64 `json:"generation"`
	}
	_ = decode(r, &body)

	// 归属校验：命令所属设备必须是本桌面设备。
	var grantID, deviceID, externalID, platform, conversationID string
	var scope string
	var generation int64
	err = s.db.QueryRow(r.Context(), `
		SELECT g.id::text, d.id::text, d.external_id, d.platform, g.conversation_id::text, g.scope, g.generation
		FROM agent_device_command c
		JOIN agent_device_grant g ON g.id=c.grant_id
		JOIN agent_device d ON d.id=g.device_id
		WHERE c.id=$1 AND d.desktop_device_id=$2`, commandID, desktopID).
		Scan(&grantID, &deviceID, &externalID, &platform, &conversationID, &scope, &generation)
	if err == pgx.ErrNoRows {
		return deviceErr(DeviceNotFound, "设备或记录不存在，可能已被移除")
	}
	if err != nil {
		return err
	}
	if body.Generation != 0 && body.Generation != generation {
		return deviceErr(DeviceApprovalConflict, "租约版本已变化，请重新领取命令")
	}

	// 过期先置 expired，返回 409 device_timeout。
	var state string
	var deadlineAt time.Time
	if err := s.db.QueryRow(r.Context(), `SELECT state, deadline_at FROM agent_device_command WHERE id=$1`,
		commandID).Scan(&state, &deadlineAt); err != nil {
		return err
	}
	if state == "queued" && deadlineAt.Before(s.now()) {
		_, _ = s.db.Exec(r.Context(), `UPDATE agent_device_command SET state='expired', updated_at=now() WHERE id=$1 AND state='queued'`, commandID)
		return deviceErr(DeviceTimeout, "命令已过期，请重新发起")
	}
	tag, err := s.db.Exec(r.Context(), `
		UPDATE agent_device_command SET state='dispatched', dispatched_at=now(), updated_at=now()
		WHERE id=$1 AND state='queued'`, commandID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		// CAS 未命中：返回当前命令状态，不重复派发。
		row, err := s.loadDeviceCommandView(r.Context(), commandID)
		if err != nil {
			return err
		}
		return ok(w, map[string]any{"command": row, "claimed": false})
	}

	var payloadRaw json.RawMessage
	var actionKind, deadline string
	_ = s.db.QueryRow(r.Context(), `
		SELECT action_kind, COALESCE(payload,'null'::jsonb),
		       COALESCE(to_char(deadline_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')
		FROM agent_device_command WHERE id=$1`, commandID).Scan(&actionKind, &payloadRaw, &deadline)

	writeJSON(w, http.StatusAccepted, map[string]any{
		"command": map[string]any{
			"id":                commandID.String(),
			"action_kind":       actionKind,
			"payload":           payloadRaw,
			"deadline_at":       deadline,
			"device_external_id": externalID,
			"platform":         platform,
			"device_id":         deviceID,
		},
		"grant": map[string]any{
			"id":              grantID,
			"scope":           scope,
			"generation":      generation,
			"conversation_id": conversationID,
		},
		"claimed": true,
	})
	return nil
}

// deviceReceiptBody 是桌面回执请求体（§5.2⑧）。
type deviceReceiptBody struct {
	OK          bool `json:"ok"`
	Result      struct {
		DurationMS         int    `json:"duration_ms"`
		PostSnapshotSHA256 string `json:"post_snapshot_sha256"`
	} `json:"result"`
	ScreenshotBase64 string `json:"screenshot_base64"`
	Width            int    `json:"width"`
	Height           int    `json:"height"`
	ErrorCode        string `json:"error_code"`
	ErrorMessage     string `json:"error_message"`
}

// receiptDeviceCommand POST /agent/device/commands/{id}/receipt：仅 dispatched；终态收敛。
func (s *Server) receiptDeviceCommand(w http.ResponseWriter, r *http.Request) error {
	desktopID, err := s.desktopDeviceVerified(r)
	if err != nil {
		return err
	}
	commandID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceErr(DeviceInvalidArgs, "命令 ID 必须是 UUID")
	}
	var body deviceReceiptBody
	if err := decode(r, &body); err != nil {
		return err
	}
	v, snapshotID, err := s.receiveDeviceCommand(r.Context(), desktopID, commandID, body)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"command": v, "snapshot_id": snapshotID})
	return nil
}

// receiveDeviceCommand 是回执内部实现（可被测试与 S5 直调）；验签设备归属由调用方保证。
func (s *Server) receiveDeviceCommand(ctx context.Context, desktopID, commandID uuid.UUID,
	body deviceReceiptBody) (deviceCommandView, string, error) {
	row, err := scanDeviceCommand(s.db.QueryRow(ctx,
		"SELECT "+deviceCommandColumns+" FROM agent_device_command c WHERE c.id=$1", commandID))
	if err == pgx.ErrNoRows {
		return deviceCommandView{}, "", deviceErr(DeviceNotFound, "设备或记录不存在，可能已被移除")
	}
	if err != nil {
		return deviceCommandView{}, "", err
	}
	// 归属：命令所属设备必须是本桌面设备。
	var own bool
	if err := s.db.QueryRow(ctx, `
		SELECT EXISTS(SELECT 1 FROM agent_device_command c
		JOIN agent_device_grant g ON g.id=c.grant_id
		JOIN agent_device d ON d.id=g.device_id
		WHERE c.id=$1 AND d.desktop_device_id=$2)`, commandID, desktopID).Scan(&own); err != nil {
		return deviceCommandView{}, "", err
	}
	if !own {
		return deviceCommandView{}, "", deviceErr(DeviceNotFound, "设备或记录不存在，可能已被移除")
	}
	if row.State != "dispatched" {
		return deviceCommandView{}, "", deviceErr(DeviceApprovalConflict, "命令当前状态不允许回执")
	}

	if !body.OK {
		if body.ErrorCode == "" {
			body.ErrorCode = DeviceActionFailed
		}
		failResult, _ := json.Marshal(map[string]any{
			"error_code":    body.ErrorCode,
			"error_message": body.ErrorMessage,
		})
		if _, err := s.db.Exec(ctx, `
			UPDATE agent_device_command SET state='failed', error_code=$2, result=$3::jsonb, updated_at=now()
			WHERE id=$1 AND state='dispatched'`, commandID, body.ErrorCode, failResult); err != nil {
			return deviceCommandView{}, "", err
		}
		// 失败卡同步 failed，不重试（§5.2⑧）。
		if row.CardID != uuid.Nil {
			_, _ = s.db.Exec(ctx, `
				UPDATE agent_action SET status='failed', finished_at=now(),
					error=jsonb_build_object('code',$2,'message',$3), revision=revision+1
				WHERE id=$1 AND status='executing'`, row.CardID, body.ErrorCode, body.ErrorMessage)
		}
		s.audit(ctx, DeviceAuditCommandReceipt, "agent_device_command", commandID.String(), "failed", map[string]any{
			"action_kind": row.ActionKind, "error_code": body.ErrorCode,
		})
		v, err := s.loadDeviceCommandView(ctx, commandID)
		return v, "", err
	}

	// 成功回执：observe 必须带截图；写类后截图可选。
	var deviceID uuid.UUID
	if err := s.db.QueryRow(ctx, `
		SELECT d.id FROM agent_device_command c
		JOIN agent_device_grant g ON g.id=c.grant_id
		JOIN agent_device d ON d.id=g.device_id
		WHERE c.id=$1 AND d.desktop_device_id=$2`, commandID, desktopID).Scan(&deviceID); err != nil {
		return deviceCommandView{}, "", err
	}
	resultJSON, snapshotID, err := s.deviceStoreReceiptSnapshot(ctx, row, deviceID, body)
	if err != nil {
		return deviceCommandView{}, "", err
	}
	if _, err := s.db.Exec(ctx, `
		UPDATE agent_device_command SET state='succeeded', result=$2::jsonb, updated_at=now()
		WHERE id=$1 AND state='dispatched'`, commandID, resultJSON); err != nil {
		return deviceCommandView{}, "", err
	}
	if row.CardID != uuid.Nil {
		_, _ = s.db.Exec(ctx, `
			UPDATE agent_action SET status='succeeded', finished_at=now(), revision=revision+1
			WHERE id=$1 AND status='executing'`, row.CardID)
	}
	s.audit(ctx, DeviceAuditCommandReceipt, "agent_device_command", commandID.String(), "ok", map[string]any{
		"action_kind": row.ActionKind, "snapshot_id": snapshotID,
	})
	v, err := s.loadDeviceCommandView(ctx, commandID)
	return v, snapshotID, err
}

// deviceStoreReceiptSnapshot 按动作类型校验并落快照；返回命令 result JSON 与快照 ID。
// 附件挂到工具消息的钩子由 S5 接线（本工单不改既有消息附件表）。
func (s *Server) deviceStoreReceiptSnapshot(ctx context.Context, row *deviceCommandRow, deviceID uuid.UUID,
	body deviceReceiptBody) (string, string, error) {
	if row.ActionKind == "observe" {
		if strings.TrimSpace(body.ScreenshotBase64) == "" {
			return "", "", deviceErr(DeviceInvalidArgs, "观察回执必须携带截图")
		}
		data, err := decodeScreenshotBase64(body.ScreenshotBase64)
		if err != nil {
			return "", "", err
		}
		snapshotID, width, height, sha256, err := s.storeDeviceSnapshot(ctx, row.WorkspaceID, row.UserID,
			row.ConversationID, row.RunID, deviceID, row.ID, data)
		if err != nil {
			return "", "", err
		}
		observedAt := s.now().UTC().Format(time.RFC3339)
		result := map[string]any{
			"snapshot_id":  snapshotID.String(),
			"width":       width,
			"height":      height,
			"rotation":     0,
			"observed_at":  observedAt,
			"duration_ms":  body.Result.DurationMS,
			"sha256":      sha256,
		}
		resultJSON, _ := json.Marshal(result)
		return string(resultJSON), snapshotID.String(), nil
	}

	// 写类：后截图可选；提供则落快照。
	postSnapshotID := ""
	if strings.TrimSpace(body.ScreenshotBase64) != "" {
		data, err := decodeScreenshotBase64(body.ScreenshotBase64)
		if err != nil {
			return "", "", err
		}
		sid, _, _, _, err := s.storeDeviceSnapshot(ctx, row.WorkspaceID, row.UserID,
			row.ConversationID, row.RunID, deviceID, row.ID, data)
		if err != nil {
			return "", "", err
		}
		postSnapshotID = sid.String()
	}
	result := map[string]any{
		"duration_ms":           body.Result.DurationMS,
		"post_snapshot_id":      postSnapshotID,
		"post_snapshot_sha256": body.Result.PostSnapshotSHA256,
	}
	resultJSON, _ := json.Marshal(result)
	return string(resultJSON), postSnapshotID, nil
}

