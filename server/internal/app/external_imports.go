package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/externaldata"
)

// A-02 / UA-02-3：外部数据报表导入预览 / 提交 / 历史。
// 红线：不做批量或自动外部写入；事实落库由用户在预览后逐条确认提交。
// 路由由 UINT-W4 在 server.go 鉴权分组内接入 registerExternalDataRoutes；本工单不修改共享路由表。

// externalProviderLabel 提供方中文标签，用于来源默认命名。
var externalProviderLabel = map[string]string{
	externaldata.ProviderQianGua:  "千瓜",
	externaldata.ProviderChanMaMa: "蝉妈妈",
	externaldata.ProviderHuiTun:   "灰豚",
	externaldata.ProviderManual:   "手动录入",
}

// externalImportDTO 是导入批次投影。
type externalImportDTO struct {
	ID         uuid.UUID               `json:"id"`
	SourceID   *uuid.UUID              `json:"source_id"`
	Format     string                  `json:"format"`
	Provider   string                  `json:"provider"`
	FileName   string                  `json:"file_name"`
	FileSHA256 string                  `json:"file_sha256"`
	Headers    []string                `json:"headers"`
	Mapping    map[string]string       `json:"mapping"`
	RowCount   int                     `json:"row_count"`
	Status     string                  `json:"status"`
	Records    []externaldata.Record   `json:"records,omitempty"`
	Errors     []externaldata.RowError `json:"errors"`
	Idempotent bool                    `json:"idempotent"`
	CreatedAt  time.Time               `json:"created_at"`
	CommittedAt *time.Time             `json:"committed_at,omitempty"`
}

// externalPreviewJSON 是 link_text / JSON 提交的请求体。
type externalPreviewJSON struct {
	Format   string            `json:"format"`
	Provider string            `json:"provider"`
	SourceID string            `json:"source_id,omitempty"`
	FileName string            `json:"file_name,omitempty"`
	Text     string            `json:"text,omitempty"`
	Mapping  map[string]string `json:"mapping,omitempty"`
}

// externalPreviewInput 归一化后的预览输入。
type externalPreviewInput struct {
	Format   string
	Provider string
	SourceID *uuid.UUID
	FileName string
	Text     string
	Mapping  map[string]string
	Raw      []byte
}

// registerExternalDataRoutes 由 UINT-W4 接入 server.go 鉴权分组（沿用 registerConversationShareRoutes 签名）。
// 路径前缀 /api/v1；写路由沿用 requireSession/requireCSRF/blockViewerWrites 既有中间件。
func (s *Server) registerExternalDataRoutes(r chi.Router) {
	r.Post("/external-imports/preview", s.h(s.previewExternalImport))
	r.Post("/external-imports/{id}/commit", s.h(s.commitExternalImport))
	r.Get("/external-imports", s.h(s.listExternalImports))
	r.Get("/external-sources", s.h(s.listExternalSources))
}

// registerExternalDataRoutesFunc 包级入口，供 UINT-W4 按需要直接调用。
func registerExternalDataRoutesFunc(s *Server, r chi.Router) {
	s.registerExternalDataRoutes(r)
}

// parsePreviewRequest 兼容 multipart 文件上传与 JSON 链接文本两种入口。
func (s *Server) parsePreviewRequest(w http.ResponseWriter, r *http.Request) (*externalPreviewInput, error) {
	in := &externalPreviewInput{Mapping: map[string]string{}}
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
		r.Body = http.MaxBytesReader(w, r.Body, externaldata.MaxFileBytes+1)
		file, header, err := r.FormFile("file")
		if err != nil {
			return nil, validation("请选择要上传的 CSV 文件（不超过 20MB）")
		}
		defer file.Close()
		raw, err := io.ReadAll(io.LimitReader(file, externaldata.MaxFileBytes+1))
		if err != nil {
			var pe *externaldata.Error
			if errors.As(err, &pe) {
				return nil, externalDataAPIError(err)
			}
			return nil, err
		}
		in.Raw = raw
		in.FileName = strings.TrimSpace(header.Filename)
		in.Provider = strings.TrimSpace(r.FormValue("provider"))
		in.Format = externaldata.FormatFromName(in.FileName)
		if sid := strings.TrimSpace(r.FormValue("source_id")); sid != "" {
			parsed, err := uuid.Parse(sid)
			if err != nil {
				return nil, validation("来源 ID 无效")
			}
			in.SourceID = &parsed
		}
		if mappingText := strings.TrimSpace(r.FormValue("mapping")); mappingText != "" {
			if err := json.Unmarshal([]byte(mappingText), &in.Mapping); err != nil {
				return nil, validation("列映射格式无效")
			}
		}
		return in, nil
	}

	var body externalPreviewJSON
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	in.Format = strings.TrimSpace(body.Format)
	in.Provider = strings.TrimSpace(body.Provider)
	in.FileName = strings.TrimSpace(body.FileName)
	in.Text = strings.TrimSpace(body.Text)
	if body.Mapping != nil {
		in.Mapping = body.Mapping
	}
	if sid := strings.TrimSpace(body.SourceID); sid != "" {
		parsed, err := uuid.Parse(sid)
		if err != nil {
			return nil, validation("来源 ID 无效")
		}
		in.SourceID = &parsed
	}
	if in.Format == "link_text" {
		in.Raw = []byte(in.Text)
	}
	return in, nil
}

// externalDataAPIError 把解析包错误映射为带稳定错误码的 4xx 响应。
func externalDataAPIError(err error) *APIError {
	var pe *externaldata.Error
	if errors.As(err, &pe) {
		status := http.StatusUnprocessableEntity
		if pe.Code == "file_too_large" {
			status = http.StatusRequestEntityTooLarge
		}
		return apiErr(status, pe.Code, pe.Message)
	}
	return apiErr(http.StatusInternalServerError, "internal", err.Error())
}

// previewExternalImport 解析报表并落一条预览批次；同 file_sha256 重复提交返回已有记录。
func (s *Server) previewExternalImport(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	in, err := s.parsePreviewRequest(w, r)
	if err != nil {
		return err
	}
	if !externaldata.ValidProvider(in.Provider) {
		return validation("数据平台来源无效（千瓜 / 蝉妈妈 / 灰豚 / 手动）")
	}
	switch in.Format {
	case "csv", "xlsx", "link_text":
	case "image":
		return apiErr(422, "image_import_unavailable", "截图导入复用既有手动核对流程，本入口暂不支持图片文件")
	default:
		return validation("报表格式无效（CSV / XLSX / 链接文本）")
	}

	var result *externaldata.Result
	switch in.Format {
	case "csv":
		result, err = externaldata.ParseCSV(bytes.NewReader(in.Raw), in.Provider, in.Mapping)
	case "xlsx":
		result, err = externaldata.ParseXLSX(bytes.NewReader(in.Raw), in.Provider, in.Mapping)
	case "link_text":
		result, err = externaldata.ParseLinkText(in.Text, in.Provider, in.Mapping)
	}
	if err != nil {
		return externalDataAPIError(err)
	}

	hash := sha256.Sum256(in.Raw)
	fileSHA := hex.EncodeToString(hash[:])
	id := ident(ctx)

	// 幂等：同工作区同文件摘要的已有批次直接返回，不重复落库。
	var existing externalImportDTO
	var mappingRaw, previewRaw, errorRaw []byte
	err = s.db.QueryRow(ctx,
		`SELECT i.id, i.source_id, i.format, s.provider, i.file_name, i.file_sha256, i.mapping, i.row_count, i.status,
		       i.preview, i.error, i.created_at, i.committed_at
		  FROM external_data_import i
		  LEFT JOIN external_data_source s ON s.id = i.source_id
		 WHERE i.workspace_id=$1 AND i.file_sha256=$2
		 ORDER BY i.created_at DESC LIMIT 1`, id.WorkspaceID, fileSHA).
		Scan(&existing.ID, &existing.SourceID, &existing.Format, &existing.Provider, &existing.FileName,
			&existing.FileSHA256, &mappingRaw, &existing.RowCount, &existing.Status,
			&previewRaw, &errorRaw, &existing.CreatedAt, &existing.CommittedAt)
	if err == nil {
		existing.Mapping = decodeMapping(mappingRaw)
		existing.Headers = mappingColumnValues(existing.Mapping)
		existing.Records = decodePreviewRecords(previewRaw)
		existing.Errors = decodeRowErrors(previewRaw)
		existing.Idempotent = true
		return ok(w, existing)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	// 来源：显式传入则校验工作区归属；否则按提供方 + 文件名新建/复用。
	var sourceID uuid.UUID
	if in.SourceID != nil {
		source, err := s.externalSourceFor(ctx, *in.SourceID)
		if err != nil {
			return err
		}
		sourceID = source.ID
	} else {
		label := externalProviderLabel[in.Provider]
		name := in.FileName
		if name == "" {
			name = "链接文本"
		}
		sourceID, err = s.upsertExternalSource(ctx, in.Provider, label+" · "+name, id.UserID)
		if err != nil {
			return err
		}
	}

	previewPayload, _ := json.Marshal(map[string]any{
		"records":  result.Records,
		"errors":   result.Errors,
		"row_count": result.RowCount,
	})
	mappingPayload, _ := json.Marshal(result.Mapping)

	var importID uuid.UUID
	var createdAt time.Time
	err = s.db.QueryRow(ctx,
		`INSERT INTO external_data_import
		   (workspace_id, source_id, format, file_name, file_sha256, mapping, row_count, status, preview, error, created_by)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,'preview',$8,'{}',$9)
		 RETURNING id, created_at`,
		id.WorkspaceID, sourceID, in.Format, in.FileName, fileSHA, mappingPayload, result.RowCount,
		previewPayload, id.UserID).Scan(&importID, &createdAt)
	if err != nil {
		return err
	}

	dto := externalImportDTO{
		ID:         importID,
		SourceID:   &sourceID,
		Format:     in.Format,
		Provider:   in.Provider,
		FileName:   in.FileName,
		FileSHA256: fileSHA,
		Headers:    result.Headers,
		Mapping:    result.Mapping,
		RowCount:   result.RowCount,
		Status:     "preview",
		Records:    result.Records,
		Errors:     result.Errors,
		Idempotent: false,
		CreatedAt:  createdAt,
	}
	return ok(w, dto)
}

// commitExternalImport 把预览批次的事实落库；重复提交幂等返回已有结果。
func (s *Server) commitExternalImport(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	importID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	id := ident(ctx)

	var (
		sourceID    *uuid.UUID
		format      string
		provider    string
		status      string
		preview     []byte
		committedAt *time.Time
	)
	err = s.db.QueryRow(ctx,
		`SELECT i.source_id, i.format, s.provider, i.status, i.preview, i.committed_at
		   FROM external_data_import i
		   LEFT JOIN external_data_source s ON s.id = i.source_id
		  WHERE i.id=$1 AND i.workspace_id=$2`, importID, id.WorkspaceID).
		Scan(&sourceID, &format, &provider, &status, &preview, &committedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}

	// 已提交：幂等返回，不重复写事实。
	if status == "committed" {
		return ok(w, map[string]any{
			"import_id":    importID,
			"status":       "committed",
			"idempotent":   true,
			"committed_at": committedAt,
		})
	}

	var stored struct {
		Records []externaldata.Record   `json:"records"`
		Errors  []externaldata.RowError `json:"errors"`
	}
	if err := json.Unmarshal(preview, &stored); err != nil {
		return stateInvalid("预览数据损坏，请重新导入")
	}

	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	accountCount, workCount := 0, 0
	for _, record := range stored.Records {
		switch record.Kind {
		case externaldata.KindAccount:
			tag, err := tx.Exec(ctx,
				`INSERT INTO external_account_fact
				   (workspace_id, provider, platform, external_key, display_name, captured_at, metrics, import_id)
				 VALUES ($1,$2,$3,$4,$5,COALESCE($6,now()),$7,$8)
				 ON CONFLICT (workspace_id, provider, external_key, captured_at) DO NOTHING`,
				id.WorkspaceID, provider, record.Platform, record.ExternalKey, record.DisplayName,
				record.CapturedAt, mustJSON(record.Metrics), importID)
			if err != nil {
				return err
			}
			accountCount += int(tag.RowsAffected())
		case externaldata.KindWork:
			tag, err := tx.Exec(ctx,
				`INSERT INTO external_work_fact
				   (workspace_id, provider, platform, external_key, title, publish_at, captured_at, metrics, import_id)
				 VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7,now()),$8,$9)
				 ON CONFLICT (workspace_id, provider, external_key, captured_at) DO NOTHING`,
				id.WorkspaceID, provider, record.Platform, record.ExternalKey, record.Title,
				record.PublishAt, record.CapturedAt, mustJSON(record.Metrics), importID)
			if err != nil {
				return err
			}
			workCount += int(tag.RowsAffected())
		}
	}

	if _, err := tx.Exec(ctx,
		`UPDATE external_data_import SET status='committed', committed_at=now()
		  WHERE id=$1 AND workspace_id=$2 AND status<>'committed'`, importID, id.WorkspaceID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}

	return ok(w, map[string]any{
		"import_id":     importID,
		"status":        "committed",
		"idempotent":    false,
		"account_count": accountCount,
		"work_count":    workCount,
	})
}

// listExternalImports 列出当前工作区导入批次；可按 source_id 过滤；viewer 403。
func (s *Server) listExternalImports(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	id := ident(ctx)
	query := `SELECT i.id, i.source_id, i.format, s.provider, i.file_name, i.file_sha256, i.mapping, i.row_count, i.status,
	                 i.preview, i.error, i.created_at, i.committed_at
		    FROM external_data_import i
		    LEFT JOIN external_data_source s ON s.id = i.source_id
		   WHERE i.workspace_id=$1`
	args := []any{id.WorkspaceID}
	if sid := strings.TrimSpace(r.URL.Query().Get("source_id")); sid != "" {
		parsed, err := uuid.Parse(sid)
		if err != nil {
			return validation("来源 ID 无效")
		}
		query += " AND source_id=$2"
		args = append(args, parsed)
	}
	query += " ORDER BY created_at DESC"

	rows, err := s.db.Query(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []externalImportDTO{}
	for rows.Next() {
		var dto externalImportDTO
		var mapping, preview, errorsRaw []byte
		if err := rows.Scan(&dto.ID, &dto.SourceID, &dto.Format, &dto.Provider, &dto.FileName,
			&dto.FileSHA256, &mapping, &dto.RowCount, &dto.Status, &preview, &errorsRaw,
			&dto.CreatedAt, &dto.CommittedAt); err != nil {
			return err
		}
		dto.Mapping = decodeMapping(mapping)
		dto.Errors = decodeRowErrors(preview)
		list = append(list, dto)
	}
	return ok(w, list)
}

// mappingColumnValues 取映射中已绑定的列名，保持稳定顺序，供预览回显表头选项。
func mappingColumnValues(mapping map[string]string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, col := range mapping {
		if col != "" && !seen[col] {
			seen[col] = true
			out = append(out, col)
		}
	}
	return out
}

// decodeMapping 把映射 jsonb 解码为「标准字段 -> 列名」map；空值/损坏值返回空 map。
func decodeMapping(raw []byte) map[string]string {
	out := map[string]string{}
	if len(raw) == 0 {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	return out
}

// decodeRowErrors 从预览 jsonb 中还原逐行错误；损坏值返回空切片。
func decodeRowErrors(raw []byte) []externaldata.RowError {
	var stored struct {
		Errors []externaldata.RowError `json:"errors"`
	}
	if len(raw) == 0 {
		return []externaldata.RowError{}
	}
	_ = json.Unmarshal(raw, &stored)
	if stored.Errors == nil {
		return []externaldata.RowError{}
	}
	return stored.Errors
}

// decodePreviewRecords 从预览 jsonb 中还原解析记录；损坏/空值返回空切片。
// 幂等回放已有批次时，响应需与首次预览一致地带回记录，不能只返回空 Records。
func decodePreviewRecords(raw []byte) []externaldata.Record {
	var stored struct {
		Records []externaldata.Record `json:"records"`
	}
	if len(raw) == 0 {
		return []externaldata.Record{}
	}
	_ = json.Unmarshal(raw, &stored)
	if stored.Records == nil {
		return []externaldata.Record{}
	}
	return stored.Records
}
