package app

import (
	"context"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DEV-DC03-S2（docs/45 §5.1、§5.2②⑨、§5.4）：本人设备列表与设备能力投影。
// 路由注册归 S5（agent.go）；本文件导出可被同包 S5 调用的 handler。

// deviceDeviceView 是 GET /agent/devices 的单台设备投影（§5.2②）。
// 严格不含 external_id；对外标识只给 short_id。
type deviceDeviceView struct {
	ID               string `json:"id"`
	Platform         string `json:"platform"`
	Name             string `json:"name"`
	ShortID          string `json:"short_id"`
	State            string `json:"state"`
	Online           bool   `json:"online"`
	Connection       string `json:"connection"`
	DesktopOnline    bool   `json:"desktop_online"`
	LastSeenAt       string `json:"last_seen_at"`
	ActiveGrantID    string `json:"active_grant_id,omitempty"`
	ActiveGrantScope string `json:"active_grant_scope,omitempty"`
}

// deviceGuard 照抄 computerGuard（§5.4）：代访问（AdminOverride）与 viewer 一律 403；
// 只有 owner/editor 可使用设备连接器。设备列表端点不经过此 guard（viewer 只读本人设备）。
// S3 device_connector_grants.go 直接复用本闸门。
func (s *Server) deviceGuard(id *identity) error {
	if id == nil {
		return errUnauthenticated
	}
	if id.AdminOverride {
		return deviceAPIErr(DevicePolicyDenied)
	}
	if id.Role == "viewer" {
		return deviceAPIErr(DevicePolicyDenied)
	}
	return nil
}

// handleListAgentDevices 处理 GET /agent/devices：只返回本人设备（workspace+user 过滤），
// 字段严格按 §5.2②；desktop_online 按最近 sync ≤20s 计算；active_grant_id/scope 读时计算，
// 不返回已过期租约。响应中绝不含 external_id。
func (s *Server) handleListAgentDevices(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	rows, err := s.db.Query(r.Context(), `
		SELECT d.id::text, d.platform, d.name, d.external_id, d.connection, d.online,
			COALESCE(to_char(d.last_seen_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),''),
			(d.last_seen_at IS NOT NULL AND d.last_seen_at >= now() - interval '20 seconds') AS desktop_online,
			COALESCE((SELECT g.id::text FROM agent_device_grant g
				WHERE g.device_id=d.id AND g.state='active'
				  AND (g.expires_at IS NULL OR g.expires_at > now())
				ORDER BY g.created_at DESC LIMIT 1),'') AS grant_id,
			COALESCE((SELECT g.scope FROM agent_device_grant g
				WHERE g.device_id=d.id AND g.state='active'
				  AND (g.expires_at IS NULL OR g.expires_at > now())
				ORDER BY g.created_at DESC LIMIT 1),'') AS grant_scope
		FROM agent_device d
		WHERE d.workspace_id=$1 AND d.user_id=$2
		ORDER BY d.last_seen_at DESC NULLS LAST, d.created_at DESC`,
		id.WorkspaceID, id.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()

	devices := []deviceDeviceView{}
	for rows.Next() {
		var v deviceDeviceView
		var externalID, grantID, grantScope string
		if err := rows.Scan(&v.ID, &v.Platform, &v.Name, &externalID, &v.Connection,
			&v.Online, &v.LastSeenAt, &v.DesktopOnline, &grantID, &grantScope); err != nil {
			return err
		}
		v.ShortID = deviceShortID(v.Platform, externalID)
		if v.Online {
			v.State = "device"
		} else {
			v.State = "offline"
		}
		if grantID != "" {
			v.ActiveGrantID = grantID
			v.ActiveGrantScope = grantScope
		}
		devices = append(devices, v)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, map[string]any{"devices": devices})
}

// deviceLatestSnapshot 是能力投影读取的最近一次 sync 摘要。
type deviceLatestSnapshot struct {
	RowExists     bool
	Consent       bool
	RuntimeVersion string
	RuntimeSource  string
	OnlineCount    int
}

// deviceLatestSnapshot 读取本人最近一次设备 sync 的运行时摘要与在线设备数。
func (s *Server) deviceLatestSnapshot(ctx context.Context, workspaceID, userID uuid.UUID) (deviceLatestSnapshot, error) {
	var snap deviceLatestSnapshot
	if err := s.db.QueryRow(ctx, `
		SELECT COALESCE(capabilities->>'ai_consent','false') = 'true',
			COALESCE(capabilities->>'runtime_version',''),
			COALESCE(capabilities->>'runtime_source','')
		FROM agent_device
		WHERE workspace_id=$1 AND user_id=$2
		ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`,
		workspaceID, userID).Scan(&snap.Consent, &snap.RuntimeVersion, &snap.RuntimeSource); err != nil {
		if err == pgx.ErrNoRows {
			return snap, nil
		}
		return snap, err
	}
	snap.RowExists = true
	if err := s.db.QueryRow(ctx, `
		SELECT count(*) FROM agent_device
		WHERE workspace_id=$1 AND user_id=$2 AND online=true`,
		workspaceID, userID).Scan(&snap.OnlineCount); err != nil {
		return snap, err
	}
	return snap, nil
}

// handleDeviceCapabilities 处理 GET /agent/device/capabilities：能力快照（§5.2⑨）。
// available = feature 开 && 角色 owner/editor && 本人有在线设备 && ai_consent && model_vision_ok；
// 任一不满足 available=false 且 reason 取对应错误码。viewer 与代访问按 §5.4 403。
func (s *Server) handleDeviceCapabilities(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.deviceGuard(id); err != nil {
		return err
	}
	ctx := r.Context()

	snap, err := s.deviceLatestSnapshot(ctx, id.WorkspaceID, id.UserID)
	if err != nil {
		return err
	}

	// model_vision_ok 取当前会话/模型（沿用既有能力投影取法：agentModels 的默认/首个模型）。
	modelVisionOK := false
	if models, _, _, modelErr := s.agentModels(ctx); modelErr == nil {
		for _, m := range models {
			if m.IsDefault {
				modelVisionOK = m.Vision
				break
			}
		}
		if !modelVisionOK && len(models) > 0 {
			modelVisionOK = models[0].Vision
		}
	}

	featureOn := agentWorkbenchFeatures()[deviceConnectorFeature]
	roleOK := !id.AdminOverride && id.Role != "viewer"

	available := featureOn && roleOK && snap.OnlineCount > 0 && snap.Consent && modelVisionOK
	reason := ""
	switch {
	case !featureOn:
		reason = DeviceFeatureUnavailable
	case !roleOK:
		reason = DevicePolicyDenied
	case snap.OnlineCount == 0:
		reason = DeviceOffline
	case !snap.Consent:
		reason = DevicePolicyDenied
	case !modelVisionOK:
		reason = DeviceModelNoVision
	}

	deviceState := "unknown"
	switch {
	case snap.OnlineCount > 0:
		deviceState = "connected"
	case snap.RowExists:
		deviceState = "none"
	}

	runtimeState := "unknown"
	if snap.RowExists {
		runtimeState = "ready"
		if snap.RuntimeSource == "missing" {
			runtimeState = "missing"
		}
	}

	return ok(w, map[string]any{
		"available":       available,
		"reason":          reason,
		"device_state":    deviceState,
		"connected_devices": snap.OnlineCount,
		"runtime_state":   runtimeState,
		"runtime_version": snap.RuntimeVersion,
		"ai_consent":      snap.Consent,
		"vision_required": true,
		"model_vision_ok": modelVisionOK,
		"actions":         []string{"observe", "tap", "swipe", "scroll", "text", "key"},
		"limits": map[string]any{
			"budget_window_seconds":    600,
			"budget_max_commands":      60,
			"grant_max_seconds":        1800,
			"observe_deadline_seconds": 20,
			"action_deadline_seconds":  15,
		},
	})
}
