package app

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"ops/internal/platformfmt"
)

// D-01 / UD-01-2：混合媒体资产（work_media_asset）。
// 云端只存轻量结构化事实；大视频实体留在本机（desktop_local），仅登记哈希/规格/路径索引，
// 大文件不经过服务端。规格预检在服务端按平台形态注册表重算，不采信客户端自报通过。

type mediaSpecIssue struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

type mediaSpecCheck struct {
	Checked bool            `json:"checked"`
	Passed  bool            `json:"passed"`
	Issues  []mediaSpecIssue `json:"issues"`
	Source  string          `json:"source"`
}

type mediaAssetInput struct {
	Role             string          `json:"role"`
	LanguageCode     *string         `json:"language_code"`
	StorageMode      string          `json:"storage_mode"`
	CloudAssetID     *uuid.UUID      `json:"cloud_asset_id"`
	OriginDeviceID   *string         `json:"origin_device_id"`
	LocalPathHash    *string         `json:"local_path_hash"`
	FileName         string          `json:"file_name"`
	Mime             string          `json:"mime"`
	Container        *string         `json:"container"`
	VideoCodec       *string         `json:"video_codec"`
	AudioCodec       *string         `json:"audio_codec"`
	FileBytes        *int64          `json:"file_bytes"`
	SHA256           *string         `json:"sha256"`
	DurationMs       *int            `json:"duration_ms"`
	Width            *int            `json:"width"`
	Height           *int            `json:"height"`
	FPS              *float64        `json:"fps"`
	BitrateKbps      *int            `json:"bitrate_kbps"`
	KeyframeAssetIDs []uuid.UUID     `json:"keyframe_asset_ids"`
	SubtitleContent  *string         `json:"subtitle_content"`
	CoverSafeArea    json.RawMessage `json:"cover_safe_area"`
}

type mediaAssetRecord struct {
	ID               uuid.UUID       `json:"id"`
	WorkspaceID      uuid.UUID       `json:"workspace_id"`
	WorkID           uuid.UUID       `json:"work_id"`
	Role             string          `json:"role"`
	LanguageCode     string          `json:"language_code"`
	StorageMode      string          `json:"storage_mode"`
	CloudAssetID     *uuid.UUID      `json:"cloud_asset_id"`
	OriginDeviceID   *string         `json:"origin_device_id"`
	LocalPathHash    *string         `json:"local_path_hash"`
	FileName         string          `json:"file_name"`
	Mime             string          `json:"mime"`
	Container        *string         `json:"container"`
	VideoCodec       *string         `json:"video_codec"`
	AudioCodec       *string         `json:"audio_codec"`
	FileBytes        *int64          `json:"file_bytes"`
	SHA256           *string         `json:"sha256"`
	DurationMs       *int            `json:"duration_ms"`
	Width            *int            `json:"width"`
	Height           *int            `json:"height"`
	FPS              *float64        `json:"fps"`
	BitrateKbps      *int            `json:"bitrate_kbps"`
	KeyframeAssetIDs []uuid.UUID     `json:"keyframe_asset_ids"`
	SubtitleContent  *string         `json:"subtitle_content"`
	SpecCheck        mediaSpecCheck  `json:"spec_check"`
	CoverSafeArea    json.RawMessage `json:"cover_safe_area"`
	Revision         int             `json:"revision"`
	CreatedAt        time.Time       `json:"created_at"`
	UpdatedAt        time.Time       `json:"updated_at"`
}

var mediaAssetRoles = map[string]bool{
	"primary_video": true, "cover_landscape": true, "cover_portrait": true,
	"cover_ab_variant": true, "subtitle_track": true, "audio_temp": true,
}

var mediaStorageModes = map[string]bool{
	"desktop_local": true, "cloud_asset": true, "inline_text": true,
}

var allowedVideoContainers = map[string]bool{"mp4": true, "mov": true, "webm": true}
var allowedVideoCodecs = map[string]bool{"h264": true, "hevc": true, "av1": true}

const maxSubtitleBytes = 512 * 1024

func (s *Server) listMediaAssets(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	rows, err := s.db.Query(r.Context(), `SELECT id, workspace_id, work_id, role, language_code, storage_mode,
		cloud_asset_id, origin_device_id, local_path_hash, file_name, mime, container, video_codec, audio_codec,
		file_bytes, sha256, duration_ms, width, height, fps, bitrate_kbps, keyframe_asset_ids, subtitle_content,
		spec_check, cover_safe_area, revision, created_at, updated_at
		FROM work_media_asset WHERE work_id=$1 ORDER BY role, created_at`, m.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []mediaAssetRecord{}
	for rows.Next() {
		rec, err := scanMediaAsset(rows)
		if err != nil {
			return err
		}
		list = append(list, rec)
	}
	return ok(w, map[string]any{"assets": list})
}

func (s *Server) createMediaAsset(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in mediaAssetInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if !mediaAssetRoles[in.Role] {
		return validation("资产角色不合法")
	}
	if !mediaStorageModes[in.StorageMode] {
		return validation("存储模式不合法")
	}
	if err := validateMediaAssetInput(&in); err != nil {
		return err
	}

	// 同一作品 + 角色 + 哈希去重：已存在则直接返回既有资产，不重复登记。
	if in.SHA256 != nil && *in.SHA256 != "" {
		existing, err := scanMediaAsset(s.db.QueryRow(r.Context(), `SELECT id, workspace_id, work_id, role, language_code, storage_mode,
			cloud_asset_id, origin_device_id, local_path_hash, file_name, mime, container, video_codec, audio_codec,
			file_bytes, sha256, duration_ms, width, height, fps, bitrate_kbps, keyframe_asset_ids, subtitle_content,
			spec_check, cover_safe_area, revision, created_at, updated_at
			FROM work_media_asset WHERE work_id=$1 AND role=$2 AND sha256=$3`, m.ID, in.Role, *in.SHA256))
		if err == nil {
			return ok(w, map[string]any{"asset": existing, "duplicate": true})
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}

	check := s.precheckMedia(m, &in)
	specJSON, _ := json.Marshal(check)

	langCode := ""
	if in.LanguageCode != nil {
		langCode = strings.TrimSpace(*in.LanguageCode)
	}
	originDevice := trimPtr(in.OriginDeviceID)
	localPathHash := trimPtr(in.LocalPathHash)
	container := trimPtr(in.Container)
	videoCodec := trimPtr(in.VideoCodec)
	audioCodec := trimPtr(in.AudioCodec)
	cloudAssetID := in.CloudAssetID
	sha := trimPtr(in.SHA256)
	keyframes := in.KeyframeAssetIDs
	if keyframes == nil {
		keyframes = []uuid.UUID{}
	}
	var subtitleContent *string
	if in.SubtitleContent != nil {
		c := strings.TrimSpace(*in.SubtitleContent)
		subtitleContent = &c
	}

	row := mediaAssetRecord{
		WorkspaceID:      ident(r.Context()).WorkspaceID,
		WorkID:           m.ID,
		Role:             in.Role,
		LanguageCode:     langCode,
		StorageMode:      in.StorageMode,
		CloudAssetID:     cloudAssetID,
		OriginDeviceID:   originDevice,
		LocalPathHash:    localPathHash,
		FileName:         strings.TrimSpace(in.FileName),
		Mime:             strings.TrimSpace(in.Mime),
		Container:        container,
		VideoCodec:       videoCodec,
		AudioCodec:       audioCodec,
		FileBytes:        in.FileBytes,
		SHA256:           sha,
		DurationMs:       in.DurationMs,
		Width:            in.Width,
		Height:           in.Height,
		FPS:              in.FPS,
		BitrateKbps:      in.BitrateKbps,
		KeyframeAssetIDs: keyframes,
		SubtitleContent:  subtitleContent,
		SpecCheck:        check,
		CoverSafeArea:    in.CoverSafeArea,
		Revision:         1,
	}

	err = s.db.QueryRow(r.Context(), `INSERT INTO work_media_asset
		(workspace_id, work_id, role, language_code, storage_mode, cloud_asset_id, origin_device_id, local_path_hash,
		 file_name, mime, container, video_codec, audio_codec, file_bytes, sha256, duration_ms, width, height, fps,
		 bitrate_kbps, keyframe_asset_ids, subtitle_content, spec_check, cover_safe_area, revision)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,1)
		RETURNING id, created_at, updated_at`,
		row.WorkspaceID, row.WorkID, row.Role, row.LanguageCode, row.StorageMode, row.CloudAssetID, row.OriginDeviceID,
		row.LocalPathHash, row.FileName, row.Mime, row.Container, row.VideoCodec, row.AudioCodec, row.FileBytes, row.SHA256,
		row.DurationMs, row.Width, row.Height, row.FPS, row.BitrateKbps, row.KeyframeAssetIDs, row.SubtitleContent,
		specJSON, row.CoverSafeArea).Scan(&row.ID, &row.CreatedAt, &row.UpdatedAt)
	if err != nil {
		return err
	}
	s.audit(r.Context(), "media_asset_create", "work_media_asset", row.ID.String(), "ok", map[string]any{
		"work_id": m.ID.String(), "role": row.Role, "passed": check.Passed,
	})
	return ok(w, map[string]any{"asset": row, "duplicate": false})
}

func (s *Server) deleteMediaAsset(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	mid, err := pathID(r, "mid")
	if err != nil {
		return err
	}
	tag, err := s.db.Exec(r.Context(), `DELETE FROM work_media_asset WHERE id=$1 AND work_id=$2 AND workspace_id=$3`,
		mid, m.ID, ident(r.Context()).WorkspaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	s.audit(r.Context(), "media_asset_delete", "work_media_asset", mid.String(), "ok", map[string]any{"work_id": m.ID.String()})
	return ok(w, map[string]any{"deleted": mid.String()})
}

func validateMediaAssetInput(in *mediaAssetInput) error {
	if strings.TrimSpace(in.FileName) == "" && in.StorageMode != "inline_text" {
		return validation("文件名不能为空")
	}
	if len([]rune(in.FileName)) > 255 {
		return validation("文件名过长（不超过 255 字）")
	}
	if in.FileBytes != nil && *in.FileBytes < 0 {
		return validation("文件大小不能为负")
	}
	if in.DurationMs != nil && *in.DurationMs < 0 {
		return validation("时长不能为负")
	}
	if in.Width != nil && *in.Width < 0 {
		return validation("宽度不能为负")
	}
	if in.Height != nil && *in.Height < 0 {
		return validation("高度不能为负")
	}
	if in.FPS != nil && *in.FPS < 0 {
		return validation("帧率不能为负")
	}
	if in.BitrateKbps != nil && *in.BitrateKbps < 0 {
		return validation("码率不能为负")
	}
	switch in.StorageMode {
	case "desktop_local":
		if in.LocalPathHash == nil || strings.TrimSpace(*in.LocalPathHash) == "" {
			return validation("本机资产必须登记本机路径哈希")
		}
	case "cloud_asset":
		if in.CloudAssetID == nil {
			return validation("云端资产必须登记云端资产标识")
		}
	case "inline_text":
		if in.SubtitleContent == nil || strings.TrimSpace(*in.SubtitleContent) == "" {
			return validation("内联文本资产必须包含文本内容")
		}
	}
	if in.SubtitleContent != nil && len([]byte(*in.SubtitleContent)) > maxSubtitleBytes {
		return validation("字幕文本超过 512KB 上限")
	}
	if in.Role == "subtitle_track" && in.Mime != "" {
		mt := strings.ToLower(strings.TrimSpace(in.Mime))
		if !strings.HasPrefix(mt, "text/vtt") && !strings.HasPrefix(mt, "application/x-subrip") &&
			!strings.HasPrefix(mt, "text/plain") && !strings.HasPrefix(mt, "application/srt") {
			return validation("字幕类型 MIME 不合法")
		}
	}
	return nil
}

// precheckMedia 服务端按注册表规格重算预检结果；客户端请求体里的任何 passed/自检结论都不被采信。
func (s *Server) precheckMedia(m *workMeta, in *mediaAssetInput) mediaSpecCheck {
	issues := []mediaSpecIssue{}
	source := "generic"
	def, defOK := platformfmt.Def(m.Account.Platform, m.ContentFormat)
	if defOK {
		source = "registry"
	}

	isVideo := in.Role == "primary_video"
	isCover := in.Role == "cover_landscape" || in.Role == "cover_portrait" || in.Role == "cover_ab_variant"

	if isVideo {
		container := ""
		if in.Container != nil {
			container = strings.ToLower(strings.TrimSpace(*in.Container))
		}
		codec := ""
		if in.VideoCodec != nil {
			codec = strings.ToLower(strings.TrimSpace(*in.VideoCodec))
		}
		if container == "" {
			issues = append(issues, mediaSpecIssue{Field: "container", Message: "缺少容器格式信息"})
		} else if !allowedVideoContainers[container] {
			issues = append(issues, mediaSpecIssue{Field: "container", Message: "容器格式 " + container + " 不受支持（仅 mp4/mov/webm）"})
		}
		if codec == "" {
			issues = append(issues, mediaSpecIssue{Field: "video_codec", Message: "缺少视频编码信息"})
		} else if !allowedVideoCodecs[codec] {
			issues = append(issues, mediaSpecIssue{Field: "video_codec", Message: "视频编码 " + codec + " 不受支持（仅 h264/hevc/av1）"})
		}
		if in.DurationMs != nil {
			secs := float64(*in.DurationMs) / 1000
			if defOK {
				if def.Media.VideoMinSeconds > 0 && secs < float64(def.Media.VideoMinSeconds) {
					issues = append(issues, mediaSpecIssue{Field: "duration_ms", Message: "时长短于平台最短要求"})
				}
				if def.Media.VideoMaxSeconds > 0 && secs > float64(def.Media.VideoMaxSeconds) {
					issues = append(issues, mediaSpecIssue{Field: "duration_ms", Message: "时长超过平台上限"})
				}
			}
			if secs <= 0 {
				issues = append(issues, mediaSpecIssue{Field: "duration_ms", Message: "时长必须大于 0"})
			}
		}
		if in.Width != nil && in.Height != nil && *in.Width > 0 && *in.Height > 0 {
			ratio := float64(*in.Width) / float64(*in.Height)
			if defOK && len(def.Media.AspectRatios) > 0 && !matchesAspect(ratio, def.Media.AspectRatios) {
				issues = append(issues, mediaSpecIssue{Field: "width", Message: "画幅比例不在平台允许范围：" + strings.Join(def.Media.AspectRatios, "/")})
			}
			if *in.Width > 8192 || *in.Height > 8192 {
				issues = append(issues, mediaSpecIssue{Field: "width", Message: "分辨率超过 8192 上限"})
			}
		}
		if in.BitrateKbps != nil && *in.BitrateKbps > 50000 {
			issues = append(issues, mediaSpecIssue{Field: "bitrate_kbps", Message: "码率超过 50000 kbps 上限"})
		}
	}

	if isCover && in.Width != nil && in.Height != nil && *in.Width > 0 && *in.Height > 0 {
		ratio := float64(*in.Width) / float64(*in.Height)
		if defOK && len(def.Media.CoverRatios) > 0 && !matchesAspect(ratio, def.Media.CoverRatios) {
			issues = append(issues, mediaSpecIssue{Field: "width", Message: "封面比例不在平台允许范围：" + strings.Join(def.Media.CoverRatios, "/")})
		}
	}

	return mediaSpecCheck{Checked: true, Passed: len(issues) == 0, Issues: issues, Source: source}
}

func matchesAspect(ratio float64, allowed []string) bool {
	refs := map[string]float64{
		"16:9": 16.0 / 9, "9:16": 9.0 / 16, "3:4": 3.0 / 4, "4:3": 4.0 / 3, "1:1": 1,
	}
	for _, a := range allowed {
		ref, ok := refs[strings.TrimSpace(a)]
		if !ok {
			continue
		}
		if mathAbs(ratio-ref)/ref <= 0.04 {
			return true
		}
	}
	return false
}

func mathAbs(x float64) float64 {
	if x < 0 {
		return -x
	}
	return x
}

func trimPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := strings.TrimSpace(*p)
	return &v
}

func scanMediaAsset(rows pgx.Row) (mediaAssetRecord, error) {
	var rec mediaAssetRecord
	var specRaw json.RawMessage
	err := rows.Scan(&rec.ID, &rec.WorkspaceID, &rec.WorkID, &rec.Role, &rec.LanguageCode, &rec.StorageMode,
		&rec.CloudAssetID, &rec.OriginDeviceID, &rec.LocalPathHash, &rec.FileName, &rec.Mime, &rec.Container,
		&rec.VideoCodec, &rec.AudioCodec, &rec.FileBytes, &rec.SHA256, &rec.DurationMs, &rec.Width,
		&rec.Height, &rec.FPS, &rec.BitrateKbps, &rec.KeyframeAssetIDs, &rec.SubtitleContent,
		&specRaw, &rec.CoverSafeArea, &rec.Revision, &rec.CreatedAt, &rec.UpdatedAt)
	if err != nil {
		return rec, err
	}
	if len(specRaw) > 0 {
		_ = json.Unmarshal(specRaw, &rec.SpecCheck)
	}
	return rec, nil
}
