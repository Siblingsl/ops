package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DEV-DC03-S3（docs/45 §4.4、§5.1、§5.2③④④-2⑨、§5.3、§5.4）：
// 会话级设备租约、目标请求、撤销/接管、设备确认与 pending/active 对账。
// 本文件只导出 handler（路由注册归 S5）；不注册任何路由、不改公共文件。
// 桌面端点的设备证明信封（挑战/签名/操作白名单）由 S5 随路由接线，
// handler 只认验签后写入上下文的桌面设备 ID（desktopVerifiedDevice），
// 并强制只操作该桌面设备名下的租约。

// 桌面设备证明操作名（S5 在 desktopOperations 白名单登记；AI 作用域）。
const (
	deviceOpGrantsPending = "device.grants.pending"
	deviceOpGrantAck      = "device.grants.ack"
)

// 租约时长（§4.4 / §5.2③⑧）。
const (
	deviceGrantPendingTTL    = 60 * time.Second
	deviceGrantActiveTTL     = 30 * time.Minute
	deviceTargetRequestTTL   = 5 * time.Minute
	deviceDesktopSyncMaxAge  = 20 * time.Second
	deviceGrantObserveMaxAct = 3
)

// deviceGuard 由 S2（agent_device_capabilities.go）定义，本文件直接复用（§5.4）。

// ---- 租约视图（渲染器/模型投影；绝不含 external_id）----

// deviceGrantView 是 §5.2③ 定义的 grantView：不含 external_id、不含 after_event_seq。
type deviceGrantView struct {
	ID               string `json:"id"`
	ConversationID   string `json:"conversation_id"`
	RunID            string `json:"run_id,omitempty"`
	DeviceID         string `json:"device_id"`
	DeviceName       string `json:"device_name"`
	Platform         string `json:"platform"`
	ShortID          string `json:"short_id"`
	Scope            string `json:"scope"`
	State            string `json:"state"`
	Generation       int64  `json:"generation"`
	DeviceAckPending bool   `json:"device_ack_pending"`
	CreatedAt        string `json:"created_at"`
	ExpiresAt        string `json:"expires_at"`
}

// deviceGrantDesktopDevice 是桌面端点专属的设备投影（仅此端点允许返回 external_id，§5.1）。
type deviceGrantDesktopDevice struct {
	ExternalID string `json:"external_id"`
	Platform   string `json:"platform"`
	Name       string `json:"name"`
}

// deviceGrantDesktopView 是桌面待处理列表项（pending/revoking）。
type deviceGrantDesktopView struct {
	ID               string                   `json:"id"`
	ConversationID   string                   `json:"conversation_id"`
	RunID            string                   `json:"run_id,omitempty"`
	DeviceID         string                   `json:"device_id"`
	Scope            string                   `json:"scope"`
	State            string                   `json:"state"`
	Generation       int64                    `json:"generation"`
	DeviceAckPending bool                     `json:"device_ack_pending"`
	ExpiresAt        string                   `json:"expires_at"`
	Device           deviceGrantDesktopDevice `json:"device"`
}

// deviceActiveGrantDesktopView 是桌面 active_grants 对账项（§5.2④）。
type deviceActiveGrantDesktopView struct {
	ID             string                   `json:"id"`
	ConversationID string                   `json:"conversation_id"`
	Scope          string                   `json:"scope"`
	Generation     int64                    `json:"generation"`
	ExpiresAt      string                   `json:"expires_at"`
	Device         deviceGrantDesktopDevice `json:"device"`
}

// deviceGrantViewColumns 是租约 + 设备联表的 SELECT 列（按下方 scan 顺序）。
const deviceGrantViewColumns = `
	g.id::text, g.conversation_id::text, COALESCE(g.run_id::text,''), g.device_id::text,
	d.name, d.platform, d.external_id, g.scope, g.state, g.generation, g.device_ack_pending,
	to_char(g.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
	COALESCE(to_char(g.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'')`

func scanDeviceGrantView(row pgx.Row) (deviceGrantView, error) {
	var v deviceGrantView
	var externalID string
	err := row.Scan(&v.ID, &v.ConversationID, &v.RunID, &v.DeviceID,
		&v.DeviceName, &v.Platform, &externalID, &v.Scope, &v.State, &v.Generation,
		&v.DeviceAckPending, &v.CreatedAt, &v.ExpiresAt)
	if err != nil {
		return v, err
	}
	v.ShortID = deviceShortID(v.Platform, externalID)
	return v, nil
}

func scanDeviceGrantDesktopView(row pgx.Row) (deviceGrantDesktopView, error) {
	var v deviceGrantDesktopView
	var externalID string
	err := row.Scan(&v.ID, &v.ConversationID, &v.RunID, &v.DeviceID,
		&v.Scope, &v.State, &v.Generation, &v.DeviceAckPending, &v.ExpiresAt,
		&externalID, &v.Device.Platform, &v.Device.Name)
	if err != nil {
		return v, err
	}
	v.Device.ExternalID = externalID
	return v, nil
}

// expireDeviceGrantsReadTime 读时把已到期的 pending/active 落库为 expired（§4.4；清理任务归 S4）。
func (s *Server) expireDeviceGrantsReadTime(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `UPDATE agent_device_grant
		SET state='expired', updated_at=now()
		WHERE state IN ('pending','active') AND expires_at <= now()`)
	return err
}

// ---- 创建租约 POST /agent/conversations/{id}/device-grants ----

type deviceGrantCreateBody struct {
	DeviceID  string `json:"device_id"`
	Scope     string `json:"scope"`
	RunID     string `json:"run_id"`
	RequestID string `json:"request_id"`
}

// handleCreateDeviceGrant 校验顺序严格按 §5.2③ 第 1–8 步：
// 1 feature 开关；2 deviceGuard；3 会话归属；4 request_id 幂等优先；
// 5 设备在线/桌面在线；5b ai_consent；6 单 act 互斥 + 同设备互斥；
// 7 observe ≤3；8 插 pending（60s）、旧 pending 置 expired、命中 target_request 同事务 fulfilled。
func (s *Server) handleCreateDeviceGrant(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	// 步骤 1：feature 开关。
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	// 步骤 2：角色/代访问闸门。
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	conversationID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceAPIErr(DeviceNotFound)
	}
	var body deviceGrantCreateBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body); err != nil {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	deviceID, err := uuid.Parse(strings.TrimSpace(body.DeviceID))
	if err != nil {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	if body.Scope != "observe" && body.Scope != "act" {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	requestID, err := uuid.Parse(strings.TrimSpace(body.RequestID))
	if err != nil {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	var runID *uuid.UUID
	if strings.TrimSpace(body.RunID) != "" {
		parsed, err := uuid.Parse(strings.TrimSpace(body.RunID))
		if err != nil {
			return deviceAPIErr(DeviceInvalidArgs)
		}
		runID = &parsed
	}

	view, err := s.createDeviceGrant(r.Context(), id, conversationID, runID, deviceID, body.Scope, requestID)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"grant": view})
	return nil
}

// createDeviceGrant 是创建租约的内部实现（handler 与 S4 复用），不含 HTTP 包装。
func (s *Server) createDeviceGrant(ctx context.Context, id *identity, conversationID uuid.UUID,
	runID *uuid.UUID, deviceID uuid.UUID, scope string, requestID uuid.UUID) (deviceGrantView, error) {
	// 步骤 3：会话存在且属于本人工作区/本人，否则 404。
	var conversationExists bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM agent_conversation
		WHERE id=$1 AND workspace_id=$2 AND user_id=$3)`,
		conversationID, id.WorkspaceID, id.UserID).Scan(&conversationExists); err != nil {
		return deviceGrantView{}, err
	}
	if !conversationExists {
		return deviceGrantView{}, deviceAPIErr(DeviceNotFound)
	}

	// 步骤 4：request_id 幂等（优先于忙碌检查）；同编号直接返回原租约。
	var existingID uuid.UUID
	err := s.db.QueryRow(ctx, `SELECT id FROM agent_device_grant
		WHERE conversation_id=$1 AND request_id=$2`, conversationID, requestID).Scan(&existingID)
	if err == nil {
		return s.deviceGrantViewByID(ctx, id, existingID)
	}
	if err != pgx.ErrNoRows {
		return deviceGrantView{}, err
	}

	// 步骤 5：设备属于本人、在线且桌面最近同步 ≤20s；否则 409 device_offline。
	var (
		online        bool
		lastSeenAt    sql.NullTime
		desktopID     uuid.UUID
		aiConsent     bool
		deviceRevoked bool
	)
	err = s.db.QueryRow(ctx, `SELECT d.online, d.last_seen_at, d.desktop_device_id,
			COALESCE((d.capabilities->>'ai_consent')::boolean, false),
			(d.desktop_device_id IS NOT NULL AND dd.revoked_at IS NOT NULL)
		FROM agent_device d
		LEFT JOIN desktop_device dd ON dd.id = d.desktop_device_id
		WHERE d.id=$1 AND d.workspace_id=$2 AND d.user_id=$3`,
		deviceID, id.WorkspaceID, id.UserID).
		Scan(&online, &lastSeenAt, &desktopID, &aiConsent, &deviceRevoked)
	if err == pgx.ErrNoRows {
		return deviceGrantView{}, deviceAPIErr(DeviceNotFound)
	}
	if err != nil {
		return deviceGrantView{}, err
	}
	recentSync := !lastSeenAt.Time.IsZero() && lastSeenAt.Time.After(s.now().Add(-deviceDesktopSyncMaxAge))
	if !online || !recentSync || deviceRevoked {
		return deviceGrantView{}, deviceAPIErr(DeviceOffline)
	}
	// 步骤 5b：最近一次 sync 的 ai_consent 必须为 true；否则 403 device_policy_denied。
	if !aiConsent {
		return deviceGrantView{}, deviceAPIErr(DevicePolicyDenied)
	}

	grantID := uuid.New()
	txErr := s.withTx(ctx, func(tx pgx.Tx) error {
		// 步骤 6：同用户已有活动 act 租约（含 pending）→ 409；同设备已有任意活动租约 → 409。
		var busyAct bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM agent_device_grant
			WHERE user_id=$1 AND workspace_id=$2 AND scope='act'
			  AND state IN ('pending','active') AND (expires_at IS NULL OR expires_at > now()))`,
			id.UserID, id.WorkspaceID).Scan(&busyAct); err != nil {
			return err
		}
		if busyAct {
			return deviceAPIErr(DeviceForegroundBusy)
		}
		var busyDevice bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM agent_device_grant
			WHERE device_id=$1 AND user_id=$2 AND workspace_id=$3
			  AND state IN ('pending','active') AND (expires_at IS NULL OR expires_at > now()))`,
			deviceID, id.UserID, id.WorkspaceID).Scan(&busyDevice); err != nil {
			return err
		}
		if busyDevice {
			return deviceAPIErr(DeviceForegroundBusy)
		}
		// 步骤 7：observe 租约同一用户最多 3 个活动；超出 429。
		if scope == "observe" {
			var observeCount int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM agent_device_grant
				WHERE user_id=$1 AND workspace_id=$2 AND scope='observe'
				  AND state IN ('pending','active') AND (expires_at IS NULL OR expires_at > now())`,
				id.UserID, id.WorkspaceID).Scan(&observeCount); err != nil {
				return err
			}
			if observeCount >= deviceGrantObserveMaxAct {
				return deviceAPIErr(DeviceBudgetExceeded)
			}
		}
		// 步骤 8：同会话旧 pending 置 expired；插入新 pending（60s）。
		if _, err := tx.Exec(ctx, `UPDATE agent_device_grant
			SET state='expired', updated_at=now()
			WHERE conversation_id=$1 AND user_id=$2 AND state='pending'`,
			conversationID, id.UserID); err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `INSERT INTO agent_device_grant
			(workspace_id,user_id,conversation_id,run_id,device_id,scope,state,generation,request_id,device_ack_pending,expires_at)
			VALUES ($1,$2,$3,$4,$5,$6,'pending',1,$7,true,now()+interval '60 seconds')
			RETURNING id::text`,
			id.WorkspaceID, id.UserID, conversationID, runID, deviceID, scope, requestID).
			Scan(&grantID)
		if err != nil {
			return err
		}
		// 命中 pending 的 target_request：同事务置 fulfilled + fulfilled_grant_id。
		if _, err := tx.Exec(ctx, `UPDATE agent_device_target_request
			SET state='fulfilled', fulfilled_grant_id=$1
			WHERE conversation_id=$2 AND request_id=$3 AND state='pending'`,
			grantID, conversationID, requestID); err != nil {
			return err
		}
		// 审计：device_grant_create（detail 不记 external_id 与截图内容）。
		return s.auditTx(ctx, tx, DeviceAuditGrantCreate, "device_grant", grantID.String(), "ok",
			map[string]any{"scope": scope, "device_id": deviceID.String()})
	})
	if txErr != nil {
		return deviceGrantView{}, txErr
	}
	// 视图与 short_id 由联表读出；external_id 本身不进视图。
	return s.deviceGrantViewByID(ctx, id, grantID)
}

// deviceGrantViewByID 按租约 ID 取渲染器视图；跨用户/工作区返回 404。
func (s *Server) deviceGrantViewByID(ctx context.Context, id *identity, grantID uuid.UUID) (deviceGrantView, error) {
	row := s.db.QueryRow(ctx, `SELECT `+deviceGrantViewColumns+`
		FROM agent_device_grant g JOIN agent_device d ON d.id = g.device_id
		WHERE g.id=$1 AND g.user_id=$2 AND g.workspace_id=$3`, grantID, id.UserID, id.WorkspaceID)
	view, err := scanDeviceGrantView(row)
	if err == pgx.ErrNoRows {
		return deviceGrantView{}, deviceAPIErr(DeviceNotFound)
	}
	if err != nil {
		return deviceGrantView{}, err
	}
	return view, nil
}

// ---- 列出会话租约 GET /agent/conversations/{id}/device-grants ----

// handleListDeviceGrants 返回会话租约（读时把过期 pending/active 置 expired；§5.2⑨）。
func (s *Server) handleListDeviceGrants(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	conversationID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceAPIErr(DeviceNotFound)
	}
	grants, err := s.listDeviceGrants(r.Context(), id, conversationID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"grants": grants})
}

// listDeviceGrants 列出会话本人租约；读时先收敛已过期 pending/active。
func (s *Server) listDeviceGrants(ctx context.Context, id *identity, conversationID uuid.UUID) ([]deviceGrantView, error) {
	if err := s.expireDeviceGrantsReadTime(ctx); err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `SELECT `+deviceGrantViewColumns+`
		FROM agent_device_grant g JOIN agent_device d ON d.id = g.device_id
		WHERE g.conversation_id=$1 AND g.user_id=$2 AND g.workspace_id=$3
		ORDER BY g.created_at DESC LIMIT 50`, conversationID, id.UserID, id.WorkspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	grants := []deviceGrantView{}
	for rows.Next() {
		view, err := scanDeviceGrantView(rows)
		if err != nil {
			return nil, err
		}
		grants = append(grants, view)
	}
	return grants, nil
}

// ---- 撤销 / 接管 ----

// revokeDeviceGrant 把 pending/active 租约幂等转入 revoking；auditAction 区分撤销与接管。
// 返回最新状态与 generation；终态租约重复调用按幂等返回当前状态，不存在返回 404。
// 租约撤销/接管时，同一租约绑定的待确认 device_command 卡一并取消（agent_action 落 rejected，
// 对外投影为 cancelled；docs/45 §8.3.C「若 AI 正在等确认，卡片自动取消」）。
func (s *Server) revokeDeviceGrant(ctx context.Context, id *identity, grantID uuid.UUID, auditAction string) (string, int64, error) {
	var newState string
	var newGeneration int64
	var conversationID uuid.UUID
	err := s.db.QueryRow(ctx, `UPDATE agent_device_grant
		SET state='revoking', device_ack_pending=true, generation=generation+1, updated_at=now()
		WHERE id=$1 AND user_id=$2 AND workspace_id=$3 AND state IN ('pending','active')
		RETURNING state, generation, conversation_id`,
		grantID, id.UserID, id.WorkspaceID).Scan(&newState, &newGeneration, &conversationID)
	if err == pgx.ErrNoRows {
		// 幂等：已在 revoking/revoked/expired 的租约重复撤销不报错，返回当前状态。
		var currentState string
		var currentGeneration int64
		err := s.db.QueryRow(ctx, `SELECT state, generation, conversation_id FROM agent_device_grant
			WHERE id=$1 AND user_id=$2 AND workspace_id=$3`,
			grantID, id.UserID, id.WorkspaceID).Scan(&currentState, &currentGeneration, &conversationID)
		if err == pgx.ErrNoRows {
			return "", 0, deviceAPIErr(DeviceNotFound)
		}
		if err != nil {
			return "", 0, err
		}
		if err := s.cancelPendingDeviceCardsForGrant(ctx, id, conversationID, grantID); err != nil {
			return "", 0, err
		}
		return currentState, currentGeneration, nil
	}
	if err != nil {
		return "", 0, err
	}
	if err := s.cancelPendingDeviceCardsForGrant(ctx, id, conversationID, grantID); err != nil {
		return "", 0, err
	}
	s.audit(ctx, auditAction, "device_grant", grantID.String(), "ok",
		map[string]any{"scope": "", "from_state": "pending/active"})
	return newState, newGeneration, nil
}

// cancelPendingDeviceCardsForGrant 把绑定到该租约的待确认卡落 rejected（终态；UI 投影为「已取消」），
// 并借 agentMutateActions 写入 action.updated 事件，让对话页无需刷新即可更新卡片状态。
func (s *Server) cancelPendingDeviceCardsForGrant(ctx context.Context, id *identity, conversationID, grantID uuid.UUID) error {
	if conversationID == uuid.Nil {
		return nil
	}
	_, err := s.agentMutateActions(ctx, conversationID, `UPDATE agent_action
		SET status='rejected', finished_at=now(), revision=revision+1
		WHERE user_id=$1 AND workspace_id=$2 AND conversation_id=$3
		  AND tool_name='device_command' AND status IN ('pending','needs_input')
		  AND params->>'grant_id'=$4`,
		id.UserID, id.WorkspaceID, conversationID, grantID.String())
	return err
}

// handleRevokeDeviceGrant DELETE /agent/device-grants/{id}：撤销租约（→revoking，幂等）。
func (s *Server) handleRevokeDeviceGrant(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	grantID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceAPIErr(DeviceNotFound)
	}
	state, generation, err := s.revokeDeviceGrant(r.Context(), id, grantID, DeviceAuditGrantRevoke)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"grant": map[string]any{"id": grantID.String(), "state": state, "generation": generation},
	})
	return nil
}

// handleHandoffDeviceGrant POST /agent/device-grants/{id}/handoff：人工接管（同撤销语义，审计 device_handoff）。
func (s *Server) handleHandoffDeviceGrant(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	grantID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceAPIErr(DeviceNotFound)
	}
	state, generation, err := s.revokeDeviceGrant(r.Context(), id, grantID, DeviceAuditHandoff)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"grant": map[string]any{"id": grantID.String(), "state": state, "generation": generation},
	})
	return nil
}

// ---- 目标请求（device_request_target → DevicePicker）----

// deviceTargetRequestView 是渲染器轮询项（§5.1 / §5.2④-2）。
type deviceTargetRequestView struct {
	ID        string `json:"id"`
	RequestID string `json:"request_id"`
	RunID     string `json:"run_id,omitempty"`
	ExpiresAt string `json:"expires_at"`
}

// handleToolDeviceTargetRequestsCreate POST /tools/device/target-requests（工具门调用）。
// 已有活动租约 → already_granted；否则旧 pending 置 expired，插入新行（5 分钟过期）。
func (s *Server) handleToolDeviceTargetRequestsCreate(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	principal := agentPrincipalOf(r.Context())
	if principal == nil || principal.ConversationID == uuid.Nil {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	var body struct {
		RunID     string `json:"run_id"`
		RequestID string `json:"request_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body); err != nil {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	requestID, err := uuid.Parse(strings.TrimSpace(body.RequestID))
	if err != nil {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	runID := principal.RunID
	if strings.TrimSpace(body.RunID) != "" {
		parsed, err := uuid.Parse(strings.TrimSpace(body.RunID))
		if err != nil {
			return deviceAPIErr(DeviceInvalidArgs)
		}
		runID = parsed
	}

	resp, status, err := s.createDeviceTargetRequest(r.Context(), id, principal.ConversationID, runID, requestID)
	if err != nil {
		return err
	}
	writeJSON(w, status, resp)
	return nil
}

// createDeviceTargetRequest 是目标请求的内部实现；返回响应体与 HTTP 状态。
func (s *Server) createDeviceTargetRequest(ctx context.Context, id *identity, conversationID uuid.UUID,
	runID uuid.UUID, requestID uuid.UUID) (map[string]any, int, error) {
	var alreadyGranted uuid.UUID
	var targetExpires string
	txErr := s.withTx(ctx, func(tx pgx.Tx) error {
		// 已有活动租约（run 匹配优先，其次会话级）→ 直接返回租约摘要。
		active, err := deviceGrantActiveForConversation(ctx, tx, id, conversationID, runID)
		if err != nil {
			return err
		}
		if active != nil {
			alreadyGranted = active.ID
			return nil
		}
		// 同会话旧 pending 目标请求置 expired（部分唯一索引兜底）。
		if _, err := tx.Exec(ctx, `UPDATE agent_device_target_request
			SET state='expired'
			WHERE conversation_id=$1 AND user_id=$2 AND state='pending'`,
			conversationID, id.UserID); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `INSERT INTO agent_device_target_request
			(workspace_id,user_id,conversation_id,run_id,request_id,state,expires_at)
			VALUES ($1,$2,$3,$4,$5,'pending',now()+interval '5 minutes')
			RETURNING to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
			id.WorkspaceID, id.UserID, conversationID, nilUUIDPtr(runID), requestID).
			Scan(&targetExpires)
	})
	if txErr != nil {
		return nil, 0, txErr
	}
	if alreadyGranted != uuid.Nil {
		view, err := s.deviceGrantViewByID(ctx, id, alreadyGranted)
		if err != nil {
			return nil, 0, err
		}
		return map[string]any{
			"status": "already_granted", "grant": view,
			"hint": "已有活动设备租约；直接继续即可，不要重复请求选择设备。",
		}, http.StatusOK, nil
	}
	return map[string]any{
		"status":     "awaiting_user",
		"request_id": requestID.String(),
		"expires_at": targetExpires,
		"hint":       "已请求用户在本机选择手机；等待用户授权，不要重复调用 device_request_target。",
	}, http.StatusOK, nil
}

// handleListDeviceTargetRequests GET /agent/conversations/{id}/device-target-requests?state=pending。
func (s *Server) handleListDeviceTargetRequests(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	conversationID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceAPIErr(DeviceNotFound)
	}
	state := strings.TrimSpace(r.URL.Query().Get("state"))
	if state == "" {
		state = "pending"
	}
	requests, err := s.listDeviceTargetRequests(r.Context(), id, conversationID, state)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"requests": requests})
}

// listDeviceTargetRequests 列出会话本人目标请求；读时先收敛已过期 pending。
func (s *Server) listDeviceTargetRequests(ctx context.Context, id *identity, conversationID uuid.UUID, state string) ([]deviceTargetRequestView, error) {
	// 读时把过期 pending 落库 expired（§4.6 清理任务同口径；读路径先收敛一次）。
	if _, err := s.db.Exec(ctx, `UPDATE agent_device_target_request
		SET state='expired' WHERE state='pending' AND expires_at <= now()`); err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `SELECT id::text, request_id::text, COALESCE(run_id::text,''),
		to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
		FROM agent_device_target_request
		WHERE conversation_id=$1 AND user_id=$2 AND workspace_id=$3 AND state=$4
		ORDER BY created_at DESC LIMIT 20`, conversationID, id.UserID, id.WorkspaceID, state)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	requests := []deviceTargetRequestView{}
	for rows.Next() {
		var v deviceTargetRequestView
		if err := rows.Scan(&v.ID, &v.RequestID, &v.RunID, &v.ExpiresAt); err != nil {
			return nil, err
		}
		requests = append(requests, v)
	}
	return requests, nil
}

// handleDismissDeviceTargetRequest POST /agent/device-target-requests/{id}/dismiss：
// pending→cancelled，幂等（终态重复调用返回当前状态；不存在 404）。
func (s *Server) handleDismissDeviceTargetRequest(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := requireDeviceFeature(); err != nil {
		return err
	}
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	targetID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceAPIErr(DeviceNotFound)
	}
	state, err := s.dismissDeviceTargetRequest(r.Context(), id, targetID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"id": targetID.String(), "state": state})
}

// dismissDeviceTargetRequest 取消目标请求；终态幂等返回当前状态，不存在 404。
func (s *Server) dismissDeviceTargetRequest(ctx context.Context, id *identity, targetID uuid.UUID) (string, error) {
	var state string
	err := s.db.QueryRow(ctx, `UPDATE agent_device_target_request
		SET state='cancelled'
		WHERE id=$1 AND user_id=$2 AND workspace_id=$3 AND state='pending'
		RETURNING state`, targetID, id.UserID, id.WorkspaceID).Scan(&state)
	if err == pgx.ErrNoRows {
		err = s.db.QueryRow(ctx, `SELECT state FROM agent_device_target_request
			WHERE id=$1 AND user_id=$2 AND workspace_id=$3`, targetID, id.UserID, id.WorkspaceID).Scan(&state)
		if err == pgx.ErrNoRows {
			return "", deviceAPIErr(DeviceNotFound)
		}
		if err != nil {
			return "", err
		}
	} else if err != nil {
		return "", err
	}
	return state, nil
}

// ---- 桌面待处理 / active 对账 ----

// handleDesktopDeviceGrantsPending GET /agent/device-grants/pending（桌面证明）。
// grants：本桌面设备名下 pending/revoking；active_grants：当前 active（读时到期置 expired 后返回）。
func (s *Server) handleDesktopDeviceGrantsPending(w http.ResponseWriter, r *http.Request) error {
	if _, _, err := s.desktopReadAndVerifyProof(r, deviceOpGrantsPending); err != nil {
		return err
	}
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	desktopID, verified := desktopVerifiedDevice(r.Context())
	if !verified {
		return apiErr(403, "desktop_device_proof_invalid", "设备证明缺失或已过期，请重试")
	}
	ctx := r.Context()
	if err := s.expireDeviceGrantsReadTime(ctx); err != nil {
		return err
	}

	grantRows, err := s.db.Query(ctx, `SELECT g.id::text, g.conversation_id::text, COALESCE(g.run_id::text,''),
		g.device_id::text, g.scope, g.state, g.generation, g.device_ack_pending,
		COALESCE(to_char(g.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),''),
		d.external_id, d.platform, d.name
		FROM agent_device_grant g JOIN agent_device d ON d.id = g.device_id
		WHERE d.desktop_device_id=$1 AND g.user_id=$2 AND g.workspace_id=$3
		  AND g.state IN ('pending','revoking')
		ORDER BY g.created_at DESC`, desktopID, id.UserID, id.WorkspaceID)
	if err != nil {
		return err
	}
	defer grantRows.Close()
	grants := []deviceGrantDesktopView{}
	for grantRows.Next() {
		v, err := scanDeviceGrantDesktopView(grantRows)
		if err != nil {
			return err
		}
		grants = append(grants, v)
	}

	activeRows, err := s.db.Query(ctx, `SELECT g.id::text, g.conversation_id::text, g.scope, g.generation,
		COALESCE(to_char(g.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),''),
		d.external_id, d.platform, d.name
		FROM agent_device_grant g JOIN agent_device d ON d.id = g.device_id
		WHERE d.desktop_device_id=$1 AND g.user_id=$2 AND g.workspace_id=$3 AND g.state='active'
		ORDER BY g.created_at DESC`, desktopID, id.UserID, id.WorkspaceID)
	if err != nil {
		return err
	}
	defer activeRows.Close()
	activeGrants := []deviceActiveGrantDesktopView{}
	for activeRows.Next() {
		var v deviceActiveGrantDesktopView
		if err := activeRows.Scan(&v.ID, &v.ConversationID, &v.Scope, &v.Generation, &v.ExpiresAt,
			&v.Device.ExternalID, &v.Device.Platform, &v.Device.Name); err != nil {
			return err
		}
		activeGrants = append(activeGrants, v)
	}

	return ok(w, map[string]any{"grants": grants, "active_grants": activeGrants})
}

// ---- 设备确认 POST /agent/device-grants/{id}/device-ack ----

type deviceGrantAckBody struct {
	Ack        string `json:"ack"`
	Generation int64  `json:"generation"`
	ErrorCode  string `json:"error_code"`
}

// handleDesktopDeviceGrantAck 桌面确认：ack=active 仅 pending 且 generation 匹配 → active；
// ack=revoked：revoking（或 pending）→ revoked；generation 不匹配 409 device_approval_conflict。
func (s *Server) handleDesktopDeviceGrantAck(w http.ResponseWriter, r *http.Request) error {
	if _, _, err := s.desktopReadAndVerifyProof(r, deviceOpGrantAck); err != nil {
		return err
	}
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	desktopID, verified := desktopVerifiedDevice(r.Context())
	if !verified {
		return apiErr(403, "desktop_device_proof_invalid", "设备证明缺失或已过期，请重试")
	}
	grantID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceAPIErr(DeviceNotFound)
	}
	var body deviceGrantAckBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body); err != nil {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	if body.Ack != "active" && body.Ack != "revoked" {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	state, generation, err := s.deviceGrantAck(r.Context(), id, desktopID, grantID, body)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"id": grantID.String(), "state": state, "generation": generation})
}

// deviceGrantAck 执行设备确认的内部实现；返回新状态与 generation。
func (s *Server) deviceGrantAck(ctx context.Context, id *identity, desktopID uuid.UUID,
	grantID uuid.UUID, body deviceGrantAckBody) (string, int64, error) {
	var (
		state      string
		generation int64
		scope      string
	)
	err := s.db.QueryRow(ctx, `SELECT g.state, g.generation, g.scope
		FROM agent_device_grant g JOIN agent_device d ON d.id = g.device_id
		WHERE g.id=$1 AND g.user_id=$2 AND g.workspace_id=$3 AND d.desktop_device_id=$4`,
		grantID, id.UserID, id.WorkspaceID, desktopID).Scan(&state, &generation, &scope)
	if err == pgx.ErrNoRows {
		return "", 0, deviceAPIErr(DeviceNotFound)
	}
	if err != nil {
		return "", 0, err
	}
	// generation 必须精确匹配；不接受 0 作为「未提供」退让（对齐 computer ack）。
	if body.Generation != generation {
		return "", 0, deviceAPIErr(DeviceApprovalConflict)
	}

	next := "active"
	allowedStates := "'pending'"
	if body.Ack == "revoked" {
		next = "revoked"
		allowedStates = "'revoking','pending'"
	}
	if (body.Ack == "active" && state != "pending") || (body.Ack == "revoked" && state != "revoking" && state != "pending") {
		return "", 0, deviceAPIErr(DeviceApprovalConflict)
	}

	var expiresExpr string
	if next == "active" {
		expiresExpr = "now()+interval '30 minutes'"
	} else {
		expiresExpr = "expires_at"
	}
	tag, err := s.db.Exec(ctx, `UPDATE agent_device_grant
		SET state=$4, device_ack_pending=false, expires_at=`+expiresExpr+`, updated_at=now()
		WHERE id=$1 AND user_id=$2 AND workspace_id=$3 AND state IN (`+allowedStates+`) AND generation=$5`,
		grantID, id.UserID, id.WorkspaceID, next, generation)
	if err != nil {
		return "", 0, err
	}
	if tag.RowsAffected() == 0 {
		return "", 0, deviceAPIErr(DeviceApprovalConflict)
	}

	if next == "revoked" {
		s.audit(ctx, DeviceAuditGrantRevoke, "device_grant", grantID.String(), "ok",
			map[string]any{"scope": scope, "error_code": strings.TrimSpace(body.ErrorCode), "via": "device_ack"})
	}
	return next, generation, nil
}

// nilUUIDPtr 返回 nil 接口（run_id 为空时），避免 *uuid.UUID 零值落库。
func nilUUIDPtr(u uuid.UUID) any {
	if u == uuid.Nil {
		return nil
	}
	return u
}
