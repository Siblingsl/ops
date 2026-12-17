package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"ops/internal/secure"
)

// DEV-DC03-S4（docs/45 §5.2⑧、§5.3、§6.2、§9.2）：设备快照存储与私有读取。
// 附件挂到工具消息的钩子归 S5；本文件只落 asset + snapshot 行并提供只读端点。

// decodeScreenshotBase64 解码回执截图并做格式/尺寸/体积硬校验（§5.2⑧）：
// JPEG/PNG 魔数、≤1.5MB、长边 200–2048。
func decodeScreenshotBase64(raw string) ([]byte, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, deviceErr(DeviceInvalidArgs, "截图不能为空")
	}
	data, err := base64.StdEncoding.DecodeString(raw)
	if err != nil {
		return nil, deviceErr(DeviceInvalidArgs, "截图不是合法的 Base64 数据")
	}
	if len(data) > deviceReceiptMaxBytes {
		return nil, deviceErr(DeviceInvalidArgs, "截图超过 1.5MB 限制")
	}
	if !isDeviceJPEG(data) && !isDevicePNG(data) {
		return nil, deviceErr(DeviceInvalidArgs, "截图必须是 JPEG 或 PNG 格式")
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, deviceErr(DeviceInvalidArgs, "截图无法解码")
	}
	longEdge := cfg.Width
	if cfg.Height > longEdge {
		longEdge = cfg.Height
	}
	if longEdge < deviceSnapshotMinEdge || longEdge > deviceSnapshotMaxEdge {
		return nil, deviceErr(DeviceInvalidArgs, "截图长边必须在 200~2048 像素之间")
	}
	return data, nil
}

func isDeviceJPEG(data []byte) bool {
	return len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF
}

func isDevicePNG(data []byte) bool {
	return len(data) >= 8 && data[0] == 0x89 && data[1] == 'P' && data[2] == 'N' && data[3] == 'G' &&
		data[4] == '\r' && data[5] == '\n' && data[6] == 0x1A && data[7] == '\n'
}

// storeDeviceSnapshot 把回执截图落为 asset + agent_device_snapshot 行；返回快照 ID、宽高、sha256。
func (s *Server) storeDeviceSnapshot(ctx context.Context, workspaceID, userID, conversationID, runID,
	deviceID, commandID uuid.UUID, raw []byte) (uuid.UUID, int, int, string, error) {
	data, mime, width, height, err := processImage(raw)
	if err != nil {
		return uuid.Nil, 0, 0, "", err
	}
	ext := ".jpg"
	if mime == "image/png" {
		ext = ".png"
	}
	snapshotID := uuid.New()
	rel := filepath.ToSlash(filepath.Join("assets", "device", snapshotID.String()+ext))
	if err := s.writeAssetFiles(rel, data, mime); err != nil {
		return uuid.Nil, 0, 0, "", err
	}
	digest := secure.SHA256Hex(data)
	assetID := uuid.New()
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO asset (id, workspace_id, account_id, work_id, storage_path, mime, width, height, bytes, sha256, position)
			VALUES ($1,$2,NULL,NULL,$3,$4,$5,$6,$7,$8,0)`,
			assetID, workspaceID, rel, mime, width, height, len(data), digest); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO agent_device_snapshot
			(id,workspace_id, user_id, conversation_id, run_id, device_id, command_id, asset_id, width, height, sha256)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
			snapshotID, workspaceID, userID, conversationID, nullUUID(runID), deviceID, commandID,
			assetID, width, height, digest)
		return err
	})
	if err != nil {
		removeAssetFiles(s.cfg.DataDir, rel)
		return uuid.Nil, 0, 0, "", err
	}
	return snapshotID, width, height, digest, nil
}

// readDeviceSnapshot 按本人 + 工作区读取未过期快照；不存在/已过期返回 404。
func (s *Server) readDeviceSnapshot(ctx context.Context, snapshotID, workspaceID, userID uuid.UUID) (string, []byte, error) {
	var storagePath, mime string
	var expiresAt time.Time
	err := s.db.QueryRow(ctx, `
		SELECT a.storage_path, a.mime, s.expires_at
		FROM agent_device_snapshot s JOIN asset a ON a.id=s.asset_id
		WHERE s.id=$1 AND s.workspace_id=$2 AND s.user_id=$3`, snapshotID, workspaceID, userID).
		Scan(&storagePath, &mime, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, deviceErr(DeviceNotFound, "设备或记录不存在，可能已被移除")
	}
	if err != nil {
		return "", nil, err
	}
	if expiresAt.Before(s.now()) {
		return "", nil, deviceErr(DeviceNotFound, "设备或记录不存在，可能已被移除")
	}
	data, err := s.assetBytes(&assetRow{ID: snapshotID, StoragePath: storagePath, Mime: mime})
	if err != nil {
		return "", nil, err
	}
	return mime, data, nil
}

// getDeviceSnapshot 处理 GET /agent/device/snapshots/{id}：本人 + 工作区 + 未过期返回 image/*。
func (s *Server) getDeviceSnapshot(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id == nil {
		return errUnauthenticated
	}
	snapshotID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return deviceErr(DeviceInvalidArgs, "快照 ID 必须是 UUID")
	}
	mime, data, err := s.readDeviceSnapshot(r.Context(), snapshotID, id.WorkspaceID, id.UserID)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	_, _ = w.Write(data)
	return nil
}
