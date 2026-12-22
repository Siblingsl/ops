package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/platformfmt"
)

// B-14 / D-242（U00-09 已批 D-240 顺延）：多形态逐篇内容转换。
// 红线：显式逐篇（源作品 → 预览 → 用户确认 → 新作品）；预览不写作品；确认后生成新作品并保留原作品与来源关系；
// 不批量、不定时、不入发布自动链路。反向组合待 owner D-242 拍板，本工单不实现。

const (
	contentConversionFeature = "content_conversion"
	conversionPreviewTTL     = 30 * time.Minute
)

// contentConversionEnabled 参照 conversation_share 的开关模式：DB 特性表或 env 列出即生效；未登记前默认关。
func contentConversionEnabled(ctx context.Context) bool {
	if gates := runtimeGatesServer.Load(); gates != nil && gates.agentWorkbenchFeatures(ctx)[contentConversionFeature] {
		return true
	}
	for _, name := range strings.Split(os.Getenv(agentWorkbenchFeatureEnv), ",") {
		if strings.TrimSpace(name) == contentConversionFeature {
			return true
		}
	}
	return false
}

func requireContentConversion(ctx context.Context) error {
	if contentConversionEnabled(ctx) {
		return nil
	}
	return apiErr(409, "agent_feature_unavailable", "内容转换功能尚未开放")
}

// registerContentConversionRoutes 供 UINT-W4 接入认证分组；本工单不写入 server.go。
func (s *Server) registerContentConversionRoutes(r chi.Router) {
	r.Post("/works/{id}/conversions/preview", s.h(s.contentConversionPreview))
	r.Post("/works/{id}/conversions", s.h(s.contentConversionCreate))
	r.Get("/works/{id}/conversions", s.h(s.contentConversionList))
}

type conversionPreviewRequest struct {
	TargetPlatform string `json:"target_platform"`
	TargetFormat   string `json:"target_format"`
	Nonce          string `json:"nonce"`
}

type conversionCreateRequest struct {
	PreviewID      string `json:"preview_id"`
	Nonce          string `json:"nonce"`
	TargetPlatform string `json:"target_platform"`
	TargetFormat   string `json:"target_format"`
}

type conversionOutputSection struct {
	Heading   string `json:"heading"`
	KeyPoint  string `json:"key_point"`
	ContentMD string `json:"content_md"`
}

type conversionAIOutput struct {
	Title         string                    `json:"title"`
	Sections      []conversionOutputSection `json:"sections"`
	RetainedFacts []string                  `json:"retained_facts"`
}

type conversionRecordDTO struct {
	ID             uuid.UUID  `json:"id"`
	SourceWorkID   uuid.UUID  `json:"source_work_id"`
	TargetWorkID   *uuid.UUID `json:"target_work_id"`
	TargetPlatform string     `json:"target_platform"`
	TargetFormat   string     `json:"target_format"`
	MatrixVersion  string     `json:"matrix_version"`
	PromptVersion  string     `json:"prompt_version"`
	InputHash      string     `json:"input_hash"`
	Status         string     `json:"status"`
	NeedsReview    bool       `json:"needs_review"`
	Unverified     []string   `json:"unverified"`
	ErrorCode      string     `json:"error_code"`
	ErrorText      string     `json:"error_text"`
	CreatedAt      time.Time  `json:"created_at"`
}

type conversionRow struct {
	ID             uuid.UUID
	WorkspaceID    uuid.UUID
	SourceWorkID   uuid.UUID
	TargetWorkID   *uuid.UUID
	TargetPlatform string
	TargetFormat   string
	MatrixVersion  string
	PromptVersion  string
	InputHash      string
	Nonce          *string
	Status         string
	NeedsReview    bool
	ReviewDetail   []byte
	ErrorCode      string
	ErrorText      string
	CreatedBy      uuid.UUID
	CreatedAt      time.Time
}

func conversionTargetAvailable(platform, format string) (platformfmt.FormatDef, error) {
	desc, ok := platformfmt.Descriptor(platform)
	if !ok || desc.Status != platformfmt.StatusAvailable {
		return platformfmt.FormatDef{}, validation("该平台暂不可用")
	}
	def, ok := platformfmt.Def(platform, format)
	if !ok || def.Status != platformfmt.StatusAvailable {
		return platformfmt.FormatDef{}, validation("该形态暂不可用")
	}
	return def, nil
}

func conversionRuleFor(sourceFormat, platform, format string) (*conversionRule, error) {
	rule := lookupConversion(sourceFormat, platform, format)
	if rule == nil {
		return nil, validation("该组合不在当前转换矩阵内")
	}
	switch rule.Status {
	case conversionRuleAllowed:
		return rule, nil
	case conversionRuleDelegated:
		return nil, validation(rule.Reason)
	case conversionRulePlanned:
		return nil, validation("该组合待 owner 勾选：" + rule.Reason)
	}
	return nil, validation("该组合暂不支持")
}

type conversionSourceSection struct {
	Heading   string `json:"heading"`
	KeyPoint  string `json:"key_point"`
	ContentMD string `json:"content_md"`
}

func conversionSourceText(title, viewpoint string, secs []Section) string {
	var b strings.Builder
	b.WriteString(title)
	b.WriteString("\n")
	b.WriteString(viewpoint)
	for _, s := range secs {
		b.WriteString("\n")
		b.WriteString(s.Heading)
		b.WriteString("\n")
		b.WriteString(s.KeyPoint)
		b.WriteString("\n")
		b.WriteString(s.ContentMD)
	}
	return b.String()
}

func conversionInputHash(title, viewpoint string, secs []Section) string {
	snap := struct {
		Title     string                    `json:"title"`
		Viewpoint string                    `json:"viewpoint"`
		Sections  []conversionSourceSection `json:"sections"`
	}{Title: title, Viewpoint: viewpoint, Sections: []conversionSourceSection{}}
	for _, s := range secs {
		snap.Sections = append(snap.Sections, conversionSourceSection{Heading: s.Heading, KeyPoint: s.KeyPoint, ContentMD: s.ContentMD})
	}
	raw, _ := json.Marshal(snap)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func conversionOutline(secs []Section) []map[string]string {
	out := []map[string]string{}
	for _, s := range secs {
		out = append(out, map[string]string{"heading": s.Heading, "key_point": s.KeyPoint})
	}
	return out
}

func conversionDecodeBody(r *http.Request, dst any) error {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return apiErr(400, "bad_request", "读取请求体失败")
	}
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return validation("请求体为空")
	}
	// 拒绝数组/批量入参：本工单只支持显式逐篇转换。
	if strings.HasPrefix(trimmed, "[") {
		return validation("不支持批量/数组入参")
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return validation("请求参数无效")
	}
	return nil
}

func conversionNilIfEmpty(n string) *string {
	if n == "" {
		return nil
	}
	return &n
}

func (s *Server) dbLoadConversion(ctx context.Context, id uuid.UUID) (*conversionRow, error) {
	var row conversionRow
	err := s.db.QueryRow(ctx, `SELECT id, workspace_id, source_work_id, target_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status, needs_review, review_detail, error_code, error_text, created_by, created_at
		FROM work_conversion WHERE id=$1`, id).Scan(
		&row.ID, &row.WorkspaceID, &row.SourceWorkID, &row.TargetWorkID, &row.TargetPlatform, &row.TargetFormat,
		&row.MatrixVersion, &row.PromptVersion, &row.InputHash, &row.Nonce, &row.Status, &row.NeedsReview,
		&row.ReviewDetail, &row.ErrorCode, &row.ErrorText, &row.CreatedBy, &row.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Server) findConversionByNonce(ctx context.Context, sourceWorkID uuid.UUID, nonce string) (*conversionRow, error) {
	if nonce == "" {
		return nil, nil
	}
	var row conversionRow
	err := s.db.QueryRow(ctx, `SELECT id, workspace_id, source_work_id, target_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status, needs_review, review_detail, error_code, error_text, created_by, created_at
		FROM work_conversion WHERE workspace_id=$1 AND source_work_id=$2 AND nonce=$3`,
		ident(ctx).WorkspaceID, sourceWorkID, nonce).Scan(
		&row.ID, &row.WorkspaceID, &row.SourceWorkID, &row.TargetWorkID, &row.TargetPlatform, &row.TargetFormat,
		&row.MatrixVersion, &row.PromptVersion, &row.InputHash, &row.Nonce, &row.Status, &row.NeedsReview,
		&row.ReviewDetail, &row.ErrorCode, &row.ErrorText, &row.CreatedBy, &row.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Server) conversionRecordDTO(_ context.Context, row *conversionRow) conversionRecordDTO {
	dto := conversionRecordDTO{
		ID: row.ID, SourceWorkID: row.SourceWorkID, TargetWorkID: row.TargetWorkID,
		TargetPlatform: row.TargetPlatform, TargetFormat: row.TargetFormat,
		MatrixVersion: row.MatrixVersion, PromptVersion: row.PromptVersion, InputHash: row.InputHash,
		Status: row.Status, NeedsReview: row.NeedsReview, ErrorCode: row.ErrorCode, ErrorText: row.ErrorText,
		CreatedAt: row.CreatedAt,
	}
	var detail struct {
		Unverified []string `json:"unverified"`
	}
	_ = json.Unmarshal(row.ReviewDetail, &detail)
	dto.Unverified = detail.Unverified
	return dto
}

func (s *Server) contentConversionPreview(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireContentConversion(ctx); err != nil {
		return err
	}
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return errNotFound
	}

	var req conversionPreviewRequest
	if err := conversionDecodeBody(r, &req); err != nil {
		return err
	}
	platform := strings.TrimSpace(req.TargetPlatform)
	format := strings.TrimSpace(req.TargetFormat)

	rule, err := conversionRuleFor(m.ContentFormat, platform, format)
	if err != nil {
		return err
	}
	if _, err := conversionTargetAvailable(platform, format); err != nil {
		return err
	}
	if !conversionSourceSupported(m.ContentFormat) {
		return validation("当前来源形态不在转换矩阵覆盖范围内")
	}

	secs, err := s.loadSections(ctx, nil, m.ID)
	if err != nil {
		return err
	}
	inputHash := conversionInputHash(m.Title, m.Viewpoint, secs)

	retainedFacts := []string{}
	for _, sec := range secs {
		if strings.TrimSpace(sec.KeyPoint) != "" {
			retainedFacts = append(retainedFacts, sec.KeyPoint)
		}
	}

	nonce := strings.TrimSpace(req.Nonce)
	row, err := s.findConversionByNonce(ctx, m.ID, nonce)
	if err != nil {
		return err
	}
	if row == nil {
		var newID uuid.UUID
		err := s.db.QueryRow(ctx, `INSERT INTO work_conversion
			(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
			ident(ctx).WorkspaceID, m.ID, platform, format, conversionMatrixVersion, conversionPromptVersion, inputHash, conversionNilIfEmpty(nonce), conversionStatusPreviewed, ident(ctx).UserID).Scan(&newID)
		if err != nil {
			return err
		}
		row = &conversionRow{
			ID: newID, WorkspaceID: ident(ctx).WorkspaceID, SourceWorkID: m.ID,
			TargetPlatform: platform, TargetFormat: format, MatrixVersion: conversionMatrixVersion,
			PromptVersion: conversionPromptVersion, InputHash: inputHash,
			Status: conversionStatusPreviewed, CreatedAt: time.Now(),
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"preview_id":      row.ID,
		"input_hash":      inputHash,
		"target_platform": platform,
		"target_format":   format,
		"rule":            map[string]any{"retain": rule.Retain, "rewrite": rule.Rewrite, "forbid": rule.Forbid},
		"outline":         conversionOutline(secs),
		"structural_diff": []string{
			"标题按目标形态重写，事实与结论不变",
			"段落切分与条目数量按目标形态调整",
		},
		"retained_facts":   retainedFacts,
		"estimated_impact": "转换后生成新作品；原作品与来源关系保留；不进入发布自动链路。",
	})
	return nil
}

func (s *Server) contentConversionCreate(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireContentConversion(ctx); err != nil {
		return err
	}
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return errNotFound
	}

	var req conversionCreateRequest
	if err := conversionDecodeBody(r, &req); err != nil {
		return err
	}

	previewID, err := uuid.Parse(strings.TrimSpace(req.PreviewID))
	if err != nil {
		return validation("preview_id 无效")
	}
	row, err := s.dbLoadConversion(ctx, previewID)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if row.SourceWorkID != m.ID {
		return errNotFound
	}

	if row.Status == conversionStatusCreated {
		writeJSON(w, http.StatusOK, s.conversionRecordDTO(ctx, row))
		return nil
	}
	if row.Status != conversionStatusPreviewed {
		return apiErr(409, "conversion_source_changed", "预览已失效，请重新生成预览")
	}
	if time.Since(row.CreatedAt) > conversionPreviewTTL {
		return apiErr(409, "conversion_source_changed", "预览已过期，请重新生成预览")
	}

	secs, err := s.loadSections(ctx, nil, m.ID)
	if err != nil {
		return err
	}
	currentHash := conversionInputHash(m.Title, m.Viewpoint, secs)
	if currentHash != row.InputHash {
		return apiErr(409, "conversion_source_changed", "来源作品已变更，请重新生成预览")
	}
	platform := strings.TrimSpace(req.TargetPlatform)
	format := strings.TrimSpace(req.TargetFormat)
	if platform != row.TargetPlatform || format != row.TargetFormat {
		return validation("目标形态与预览不一致")
	}

	nonce := strings.TrimSpace(req.Nonce)
	if nonce != "" {
		existing, err := s.findConversionByNonce(ctx, m.ID, nonce)
		if err != nil {
			return err
		}
		if existing != nil && existing.Status == conversionStatusCreated {
			writeJSON(w, http.StatusOK, s.conversionRecordDTO(ctx, existing))
			return nil
		}
	}

	out := conversionAIOutput{}
	if _, err := s.runAIJSON(ctx, aiTask{Type: conversionTaskType, Account: m.Account, WorkID: &m.ID, User: conversionPrompt(m, row, secs)}, &out, func() error {
		if len(out.Sections) == 0 {
			return errors.New("转换结果缺少段落")
		}
		return nil
	}); err != nil {
		s.markConversionFailed(ctx, row, "ai_error", truncateRunes(err.Error(), 500))
		return apiErr(502, "ai_unavailable", "AI 转换失败，请稍后重试")
	}

	sourceText := conversionSourceText(m.Title, m.Viewpoint, secs)
	fidelity := assessConversionFidelity(sourceText, out.Sections)

	newTitle := strings.TrimSpace(out.Title)
	if newTitle == "" {
		newTitle = truncateRunes(m.Title, 64)
	}

	family, _ := platformfmt.Family(row.TargetPlatform, row.TargetFormat)
	var targetWorkID uuid.UUID
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO work
			(account_id, content_format, format_family, title, viewpoint, source_work_id, source_revision, status, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,'drafting',$8) RETURNING id`,
			m.Account.ID, row.TargetFormat, family, newTitle, m.Viewpoint, m.ID, m.Revision, ident(ctx).UserID).Scan(&targetWorkID); err != nil {
			return err
		}
		for i, sec := range out.Sections {
			if _, err := tx.Exec(ctx, `INSERT INTO work_section(work_id, position, heading, key_point, content_md, origin)
				VALUES ($1,$2,$3,$4,$5,'ai')`,
				targetWorkID, i, strings.TrimSpace(sec.Heading), strings.TrimSpace(sec.KeyPoint), strings.TrimSpace(sec.ContentMD)); err != nil {
				return err
			}
		}
		detail, _ := json.Marshal(map[string]any{"unverified": fidelity.Unverified, "missing_sections": fidelity.MissingSections})
		_, err := tx.Exec(ctx, `UPDATE work_conversion SET target_work_id=$2, status=$3, needs_review=$4, review_detail=$5, error_code='', error_text='' WHERE id=$1`,
			row.ID, targetWorkID, conversionStatusCreated, fidelity.NeedsReview, detail)
		return err
	})
	if err != nil {
		return err
	}

	row.TargetWorkID = &targetWorkID
	row.Status = conversionStatusCreated
	row.NeedsReview = fidelity.NeedsReview

	writeJSON(w, http.StatusOK, map[string]any{
		"conversion":     s.conversionRecordDTO(ctx, row),
		"target_work_id": targetWorkID,
		"target_title":   newTitle,
	})
	return nil
}

func (s *Server) markConversionFailed(ctx context.Context, row *conversionRow, code, text string) {
	_, _ = s.db.Exec(ctx, `UPDATE work_conversion SET status=$2, error_code=$3, error_text=$4 WHERE id=$1`,
		row.ID, conversionStatusFailed, code, truncateRunes(text, 500))
	row.Status = conversionStatusFailed
}

func conversionPrompt(m *workMeta, row *conversionRow, secs []Section) string {
	source := truncateRunes(conversionSourceText(m.Title, m.Viewpoint, secs), 12000)
	return strings.Join([]string{
		"你是内容形态转换助手。请把来源作品转换为目标形态：" + platformfmt.PlatformLabel(row.TargetPlatform) + " / " + row.TargetFormat + "。",
		"必须保留：事实与关键数字、引用来源与出处、立场与核心结论；不得新增案例、数据、引语、人物或机构。",
		"标题、段落和 retained_facts 必须基于下方来源作品实际内容重写；不得输出【待补充】、TODO、TBD 等占位符，也不得假设来源为空。来源没有的细节用概括表述或写入 retained_facts 标注待核实。",
		"## 来源作品\n" + source,
		"输出 JSON：{\"title\":\"标题\",\"sections\":[{\"heading\":\"小标题\",\"key_point\":\"要点\",\"content_md\":\"正文\"}],\"retained_facts\":[\"保留事实\"]}。",
	}, "\n")
}

func (s *Server) contentConversionList(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireContentConversion(ctx); err != nil {
		return err
	}
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return errNotFound
	}
	rows, err := s.db.Query(ctx, `SELECT id, workspace_id, source_work_id, target_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status, needs_review, review_detail, error_code, error_text, created_by, created_at
		FROM work_conversion WHERE workspace_id=$1 AND source_work_id=$2 ORDER BY created_at DESC`, ident(ctx).WorkspaceID, m.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []conversionRecordDTO{}
	for rows.Next() {
		var row conversionRow
		if err := rows.Scan(&row.ID, &row.WorkspaceID, &row.SourceWorkID, &row.TargetWorkID, &row.TargetPlatform, &row.TargetFormat,
			&row.MatrixVersion, &row.PromptVersion, &row.InputHash, &row.Nonce, &row.Status, &row.NeedsReview,
			&row.ReviewDetail, &row.ErrorCode, &row.ErrorText, &row.CreatedBy, &row.CreatedAt); err != nil {
			return err
		}
		list = append(list, s.conversionRecordDTO(ctx, &row))
	}
	writeJSON(w, http.StatusOK, list)
	return nil
}
