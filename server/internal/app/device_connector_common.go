package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DEV-DC03-S1（docs/45 §4.4 / §4.5 / §5.3 / §5.4 / §6.1–§6.2）：设备连接器公共基础。
// 错误码常量、HTTP 状态与中文提示表、哈希、活动租约查找、模型投影字段白名单与审计 action。
// 路由注册、handler 与工具目录归 S2/S3/S4/S5；本文件只放跨工单复用的常量与纯辅助函数，
// 不引入对既有 agent_* 文件的改动。

// ---- §5.3 错误码（19 个，逐字照抄主文档）----

const (
	// DeviceFeatureUnavailable：flag `device_connector` 关（409）。
	DeviceFeatureUnavailable = "agent_feature_unavailable"
	DeviceNotFound           = "device_not_found"
	DeviceOffline            = "device_offline"
	DeviceUnauthorized       = "device_unauthorized"
	DeviceGrantMissing       = "device_grant_missing"
	DeviceForegroundBusy     = "device_foreground_busy"
	DeviceApprovalConflict    = "device_approval_conflict"
	DeviceHardForbidden      = "device_hard_forbidden"
	DeviceScopeDenied        = "device_scope_denied"
	DevicePolicyDenied       = "device_policy_denied"
	DeviceModelNoVision      = "device_model_no_vision"
	DeviceInvalidArgs        = "device_invalid_args"
	DeviceBudgetExceeded     = "device_budget_exceeded"
	DeviceTimeout            = "device_timeout"
	DeviceActionFailed       = "device_action_failed"
	DeviceActionNotSupported = "device_action_not_supported"
	DeviceRuntimeUnavailable  = "device_runtime_unavailable"
	DeviceTransportError     = "device_transport_error"
	DeviceInternal           = "device_internal"
)

// deviceErrorHTTPStatus 是 §5.3 每码对应的 HTTP 状态（REST 语义，与 computer 先例同口径）。
var deviceErrorHTTPStatus = map[string]int{
	DeviceFeatureUnavailable: http.StatusConflict,
	DeviceNotFound:           http.StatusNotFound,
	DeviceOffline:            http.StatusConflict,
	DeviceUnauthorized:       http.StatusConflict,
	DeviceGrantMissing:       http.StatusConflict,
	DeviceForegroundBusy:     http.StatusConflict,
	DeviceApprovalConflict:    http.StatusConflict,
	DeviceHardForbidden:      http.StatusForbidden,
	DeviceScopeDenied:        http.StatusForbidden,
	DevicePolicyDenied:       http.StatusForbidden,
	DeviceModelNoVision:      http.StatusConflict,
	DeviceInvalidArgs:        http.StatusUnprocessableEntity,
	DeviceBudgetExceeded:     http.StatusTooManyRequests,
	DeviceTimeout:            http.StatusConflict,
	DeviceActionFailed:       http.StatusConflict,
	DeviceActionNotSupported: http.StatusUnprocessableEntity,
	DeviceRuntimeUnavailable: http.StatusConflict,
	DeviceTransportError:     http.StatusBadGateway,
	DeviceInternal:           http.StatusInternalServerError,
}

// deviceErrorHints 是 §5.3 的中文提示表；每个码独立文案，不共用兜底句
// （对齐 renderer/lib/computer-api.ts 的 COMPUTER_ERROR_HINTS 风格）。
var deviceErrorHints = map[string]string{
	DeviceFeatureUnavailable: "设备连接器尚未启用，请联系管理员在智能体能力中打开。",
	DeviceNotFound:           "设备或记录不存在，可能已被移除。",
	DeviceOffline:            "手机未连接或已断开；请检查数据线、解锁屏幕并保持 USB 调试授权后重试。",
	DeviceUnauthorized:       "手机尚未授权此电脑：Android 请在手机上点「允许 USB 调试」，iPhone 请点「信任此电脑」。",
	DeviceGrantMissing:       "尚未授权任何手机；请先请用户选择设备。",
	DeviceForegroundBusy:     "已有设备正在被操作，请先停止它，再选择新的手机。",
	DeviceApprovalConflict:   "这次操作的内容或授权版本已变化，请重新生成确认卡后再确认。",
	DeviceHardForbidden:      "该操作属于设备硬禁区（支付、密码、系统授权、发布等），任何情况下都不会自动执行；请人工处理。",
	DeviceScopeDenied:        "当前授权只允许观察，不允许操作；请用户选择「允许操作」后重试。",
	DevicePolicyDenied:       "当前身份或设置不允许使用设备连接器（观察者、代访问或未同意截图发送）。",
	DeviceModelNoVision:      "当前模型不能看图，无法在手机上操作；请切换支持看图的模型。",
	DeviceInvalidArgs:        "请求参数不合法（坐标需 0–1、文本超长或含控制符等）。",
	DeviceBudgetExceeded:     "操作次数已达上限（10 分钟 60 次），请稍后再试。",
	DeviceTimeout:            "操作超时，无法确认是否已生效；请先人工核对手机画面，不要重复操作。",
	DeviceActionFailed:       "动作没有达到预期结果；请重新观察后再决定。",
	DeviceActionNotSupported: "这台手机不支持该操作（例如 iPhone 不支持程序化旋转）。",
	DeviceRuntimeUnavailable: "内置手机投屏组件未能启动（可能被系统安全软件拦截或在「设置 → 手机设备」被覆盖）。可在设置页「重新检测」或恢复默认路径后重试。",
	DeviceTransportError:     "本机投屏会话异常；请重试或重新连接手机。",
	DeviceInternal:           "设备连接器内部错误；请重新观察，仍失败时人工接管。",
}

// deviceAPIErr 按错误码取 HTTP 状态与中文提示构造 *APIError；表外码由调用方兜底。
func deviceAPIErr(code string) *APIError {
	status := deviceErrorHTTPStatus[code]
	if status == 0 {
		status = http.StatusInternalServerError
	}
	hint := deviceErrorHints[code]
	if hint == "" {
		hint = deviceErrorHints[DeviceInternal]
	}
	return apiErr(status, code, hint)
}

// ---- §5.4 审计 action 常量 ----

const (
	DeviceAuditSync             = "device_sync"
	DeviceAuditGrantCreate      = "device_grant_create"
	DeviceAuditGrantRevoke      = "device_grant_revoke"
	DeviceAuditHandoff          = "device_handoff"
	DeviceAuditCommandQueued    = "device_command_queued"
	DeviceAuditCommandConfirmed = "device_command_confirmed"
	DeviceAuditCommandReceipt   = "device_command_receipt"
	DeviceAuditHardForbidden     = "device_hard_forbidden"
)

// deviceConnectorFeature 是 docs/45 §3.5 的设备连接器开关名（默认关；注册进
// agentWorkbenchFeatureNames 归 S5，本工单不改既有文件）。
const deviceConnectorFeature = "device_connector"

// requireDeviceFeature 校验 device_connector 特性开关；未启用返回
// agent_feature_unavailable（对齐既有 requireAgentFeature 调用点；开关注册归 S5）。
func requireDeviceFeature() error {
	if agentWorkbenchFeatures()[deviceConnectorFeature] {
		return nil
	}
	return deviceAPIErr(DeviceFeatureUnavailable)
}

// ---- §6.1/§6.2 动作枚举与 payload 白名单 ----

// deviceCommandActionKinds 是 §4.2 CHECK 的 6 个固定语义。
var deviceCommandActionKinds = map[string]bool{
	"observe": true, "tap": true, "swipe": true, "scroll": true, "text": true, "key": true,
}

// deviceCommandActionPayloadKeys 是每个 kind 的 payload 白名单键（§6.2）；
// 模型不得塞白名单之外的键（422 device_invalid_args）。
var deviceCommandActionPayloadKeys = map[string]map[string]bool{
	"observe": {"note": true},
	"tap":     {"x": true, "y": true, "reason": true},
	"swipe":   {"x1": true, "y1": true, "x2": true, "y2": true, "duration_ms": true, "reason": true},
	"scroll":  {"x": true, "y": true, "dx": true, "dy": true, "reason": true},
	"text":    {"text": true, "reason": true},
	"key":     {"name": true, "repeat": true, "reason": true},
}

// deviceKeyNames 是 §6.2 `key` 动作允许的按键枚举；iOS 不支持 rotate（422）。
var deviceKeyNames = map[string]bool{
	"home": true, "back": true, "recents": true, "power": true, "volume_up": true,
	"volume_down": true, "mute": true, "enter": true, "delete": true, "rotate": true,
	"notifications": true, "quick_settings": true, "keyboard": true, "wake": true, "paste": true,
}

// ---- §4.4 哈希（与 computer 实现同构）----

// deviceInputHash：sha256(action_kind + "." + canonicalJSON(payload))，
// 与 computerInputHash 同构；payload 必须是已归一的 JSON 字节（键序/数字形态一致），
// 跨请求同语义不同键序产出同 hash。
func deviceInputHash(action string, payload []byte) string {
	sum := sha256.Sum256(append([]byte(action+"."), payload...))
	return fmt.Sprintf("%x", sum)
}

// deviceApprovalHash 绑定「动作 + 载荷 + 审批版本」；卡片确认后换载荷或 generation 都会失配。
func deviceApprovalHash(action string, payload []byte, generation int64) string {
	base := deviceInputHash(action, payload)
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s.%d", base, generation)))
	return fmt.Sprintf("%x", sum)
}

// deviceShortID 是 §4.3 对外脱敏标识：sha256(platform + ":" + external_id) 前 8 位 hex。
// external_id 本身不进 API 响应、模型返回值、日志或审计 detail。
func deviceShortID(platform, externalID string) string {
	sum := sha256.Sum256([]byte(platform + ":" + externalID))
	return hex.EncodeToString(sum[:])[:8]
}

// ---- §4.5-3 模型投影字段白名单 ----

// deviceCommandModelProjectStrippedFields 是模型可见结果必须剥离的内部凭据/句柄字段。
var deviceCommandModelProjectStrippedFields = []string{
	"grant_id", "card_id", "approval_hash", "request_id", "device_id",
}

// deviceCommandModelProjectRetainedFields 是允许出现在模型可见结果中的设备侧/动作摘要字段。
var deviceCommandModelProjectRetainedFields = []string{
	"device_name", "platform", "short_id", "action_kind", "summary",
	"state", "result", "error_code", "error_message",
}

// deviceCommandModelProject 是 run 内命令响应的模型投影：
// 剥离 grant_id / card_id / approval_hash / request_id / device_id——模型不持租约句柄与审批凭据
// （§4.5-3；照 computerCommandModelProject 在结果投影中剥离内部字段）。
func deviceCommandModelProject(_ int, body []byte) any {
	var v map[string]any
	if err := json.Unmarshal(body, &v); err != nil {
		return json.RawMessage(body)
	}
	for _, key := range deviceCommandModelProjectStrippedFields {
		delete(v, key)
	}
	return v
}

// ---- §4.4 活动租约查找 ----

// deviceGrantActive 是会话内活动租约的投影行（S3/S4 读时按此结构取用）。
type deviceGrantActive struct {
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
}

// deviceGrantActiveForConversation 按 §4.4 规则查找会话活动租约：
// 优先 run_id 等于当前 run；其次 run_id IS NULL 的会话级租约（DevicePicker 手动授权）。
// 只取 state='active' 且未过期的行；查询必带 workspace_id=$ AND user_id=$（docs/45 §838），
// 跨工作区/用户不命中；无活动租约返回 (nil, nil)。
func deviceGrantActiveForConversation(ctx context.Context, tx pgx.Tx, id *identity, conversationID, runID uuid.UUID) (*deviceGrantActive, error) {
	if id == nil {
		return nil, errUnauthenticated
	}
	var g deviceGrantActive
	var runIDPtr *uuid.UUID
	err := tx.QueryRow(ctx, `
		SELECT id, workspace_id, user_id, conversation_id, run_id, device_id,
		       scope, state, generation, request_id, expires_at
		FROM agent_device_grant
		WHERE conversation_id = $1 AND workspace_id = $2 AND user_id = $3
		  AND state = 'active'
		  AND (expires_at IS NULL OR expires_at > now())
		ORDER BY CASE WHEN run_id = $4 THEN 0 WHEN run_id IS NULL THEN 1 ELSE 2 END,
		         created_at DESC
		LIMIT 1`, conversationID, id.WorkspaceID, id.UserID, runID).
		Scan(&g.ID, &g.WorkspaceID, &g.UserID, &g.ConversationID, &runIDPtr,
			&g.DeviceID, &g.Scope, &g.State, &g.Generation, &g.RequestID, &g.ExpiresAt)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if runIDPtr != nil {
		g.RunID = *runIDPtr
	}
	return &g, nil
}
