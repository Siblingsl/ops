package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DEV-DC03-S2（docs/45 §5.1、§5.2①、§4.3）：桌面设备同步。
// 路由注册归 S5（agent.go）；本文件导出可被同包 S5 调用的 handler。

// deviceConnectorSyncProofOp 是 sync 端点的桌面证明操作名；
// 注册进 desktopOperations 由 S5 路由接线完成
// （路径 /api/v1/desktop/device-connectors/sync，AI scope，Limit 复用 desktopMaxModelRequest）。
const deviceConnectorSyncProofOp = "device.connector.sync"

const deviceSyncMaxDevices = 20

var devicePlatforms = map[string]bool{"android": true, "ios": true}

// deviceStates 对齐 docs/45 §7.1 DeviceSummary.state：
// device / unauthorized / unpaired / offline / unknown；只有 device 视为在线。
var deviceStates = map[string]bool{
	"device": true, "unauthorized": true, "unpaired": true, "offline": true, "unknown": true,
}

var deviceConnections = map[string]bool{"usb": true, "wireless": true, "unknown": true}

// deviceRuntimeSources 对齐 docs/45 §7.2 RuntimeStatus.source。
var deviceRuntimeSources = map[string]bool{"bundled": true, "override": true, "env": true, "missing": true}

type deviceSyncRuntimeInput struct {
	Name      string `json:"name"`
	Version   string `json:"version"`
	Available bool   `json:"available"`
	Source    string `json:"source"`
	AIConsent bool   `json:"ai_consent"`
}

type deviceSyncDeviceInput struct {
	Platform   string `json:"platform"`
	ExternalID string `json:"external_id"`
	Name       string `json:"name"`
	State      string `json:"state"`
	Connection string `json:"connection"`
	OSVersion  string `json:"os_version"`
}

type deviceSyncRequest struct {
	Runtime deviceSyncRuntimeInput  `json:"runtime"`
	Devices []deviceSyncDeviceInput `json:"devices"`
}

// deviceAuditEntry 汇总一次同步需要落审计的事件，事务提交后再写审计日志。
type deviceAuditEntry struct {
	TargetID uuid.UUID
	Detail   map[string]any
}

// stripControlChars 去除 NUL 等控制字符（§4.3：名称/版本清洗控制字符）。
func stripControlChars(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= 32 && r != 127 {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// validate 校验单台上报设备并归一化可清洗字段；external_id 长度 1–128，不进入日志/响应。
func (in *deviceSyncDeviceInput) validate() error {
	if !devicePlatforms[in.Platform] {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	externalID := strings.TrimSpace(in.ExternalID)
	if len(externalID) < 1 || len(externalID) > 128 {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	in.ExternalID = externalID
	if !deviceStates[in.State] {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	if in.Connection == "" {
		in.Connection = "usb"
	}
	if !deviceConnections[in.Connection] {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	in.Name = truncateRunes(stripControlChars(in.Name), 80)
	in.OSVersion = truncateRunes(stripControlChars(in.OSVersion), 40)
	return nil
}

// deviceConnectorProofDevice 解析本次请求已完成验签的桌面设备。
// 上下文已带验签设备（测试注入或 S5 中间件接线）时直接取用；否则走标准桌面证明校验。
// 设备 ID 只来自验签后的挑战，不接受请求头/请求体自报。
func (s *Server) deviceConnectorProofDevice(r *http.Request) (uuid.UUID, error) {
	if deviceID, ok := desktopVerifiedDevice(r.Context()); ok {
		return deviceID, nil
	}
	if _, _, err := s.desktopReadAndVerifyProof(r, deviceConnectorSyncProofOp); err != nil {
		return uuid.Nil, err
	}
	return s.desktopDeviceOfProof(r)
}

// handleDesktopDeviceConnectorSync 处理 POST /desktop/device-connectors/sync：
// 上报运行时与设备列表（upsert + 在线刷新）。
// 契约：≤20 台；external_id 长度 1–128；state 枚举；本次未出现的本桌面设备 online=false；
// state != "device" 也 online=false 但保留行；capabilities 整体覆盖为
// {"ai_consent","runtime_version","runtime_source"}；审计仅在首次出现/状态变化时记 device_sync。
func (s *Server) handleDesktopDeviceConnectorSync(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	deviceID, err := s.deviceConnectorProofDevice(r)
	if err != nil {
		return err
	}
	var req deviceSyncRequest
	if err := decode(r, &req); err != nil {
		return err
	}
	if len(req.Devices) > deviceSyncMaxDevices {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	if !deviceRuntimeSources[req.Runtime.Source] {
		return deviceAPIErr(DeviceInvalidArgs)
	}
	runtimeVersion := truncateRunes(strings.TrimSpace(req.Runtime.Version), 40)

	caps := map[string]any{
		"ai_consent":      req.Runtime.AIConsent,
		"runtime_version": runtimeVersion,
		"runtime_source":  req.Runtime.Source,
	}
	capsJSON, _ := json.Marshal(caps)

	now := s.now()
	seen := map[string]bool{}
	var audits []deviceAuditEntry

	err = s.withTx(r.Context(), func(tx pgx.Tx) error {
		for _, in := range req.Devices {
			if err := in.validate(); err != nil {
				return err
			}
			key := in.Platform + "\x00" + in.ExternalID
			seen[key] = true

			var oldOnline bool
			var oldID uuid.UUID
			lookupErr := tx.QueryRow(r.Context(), `SELECT id, online FROM agent_device
				WHERE workspace_id=$1 AND user_id=$2 AND desktop_device_id=$3 AND platform=$4 AND external_id=$5`,
				id.WorkspaceID, id.UserID, deviceID, in.Platform, in.ExternalID).
				Scan(&oldID, &oldOnline)
			existing := lookupErr == nil
			if lookupErr != nil && lookupErr != pgx.ErrNoRows {
				return lookupErr
			}

			newOnline := in.State == "device"
			upsertedID := oldID
			if !existing {
				upsertedID = uuid.New()
			}
			_, execErr := tx.Exec(r.Context(), `
				INSERT INTO agent_device
					(id, workspace_id, user_id, desktop_device_id, platform, external_id,
					 name, os_version, connection, capabilities, online, last_seen_at)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
				ON CONFLICT (workspace_id, user_id, desktop_device_id, platform, external_id)
				DO UPDATE SET name=EXCLUDED.name, os_version=EXCLUDED.os_version,
					connection=EXCLUDED.connection, capabilities=EXCLUDED.capabilities,
					online=EXCLUDED.online, last_seen_at=EXCLUDED.last_seen_at, updated_at=now()`,
				upsertedID, id.WorkspaceID, id.UserID, deviceID, in.Platform, in.ExternalID,
				in.Name, in.OSVersion, in.Connection, capsJSON, newOnline, now)
			if execErr != nil {
				return execErr
			}

			// 审计仅在首次出现或在线状态变化时记 device_sync（§5.4）；detail 不含 external_id。
			if !existing || oldOnline != newOnline {
				audits = append(audits, deviceAuditEntry{
					TargetID: upsertedID,
					Detail: map[string]any{
						"platform":  in.Platform,
						"short_id":  deviceShortID(in.Platform, in.ExternalID),
						"state":     in.State,
						"online":    newOnline,
						"runtime_source": req.Runtime.Source,
					},
				})
			}
		}

		// 本次未出现的本桌面设备置 online=false（保留行）；在线→离线同样记一次状态变化审计。
		rows, queryErr := tx.Query(r.Context(), `SELECT id, platform, external_id, online FROM agent_device
			WHERE workspace_id=$1 AND user_id=$2 AND desktop_device_id=$3`,
			id.WorkspaceID, id.UserID, deviceID)
		if queryErr != nil {
			return queryErr
		}
		defer rows.Close()
		for rows.Next() {
			var rowID uuid.UUID
			var platform, externalID string
			var online bool
			if scanErr := rows.Scan(&rowID, &platform, &externalID, &online); scanErr != nil {
				return scanErr
			}
			key := platform + "\x00" + externalID
			if !seen[key] && online {
				if _, execErr := tx.Exec(r.Context(), `UPDATE agent_device
					SET online=false, last_seen_at=now(), updated_at=now() WHERE id=$1`, rowID); execErr != nil {
					return execErr
				}
				audits = append(audits, deviceAuditEntry{
					TargetID: rowID,
					Detail: map[string]any{
						"platform":  platform,
						"short_id":  deviceShortID(platform, externalID),
						"state":     "offline",
						"online":    false,
					},
				})
			}
		}
		return rows.Err()
	})
	if err != nil {
		return err
	}

	for _, entry := range audits {
		s.audit(r.Context(), DeviceAuditSync, "agent_device", entry.TargetID.String(), "ok", entry.Detail)
	}

	return ok(w, map[string]any{
		"ok":          true,
		"devices":     len(req.Devices),
		"server_time": now.UTC().Format(time.RFC3339),
	})
}
