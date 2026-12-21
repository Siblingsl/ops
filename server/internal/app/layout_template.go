package app

// B-12 / D-235：工作区级组件化排版模板库服务端接口。
// 区块类型：标题/正文/引用/图片/卡片/分割线/CTA/二维码；主题 Token：颜色/字号/间距/圆角/阴影。
// 红线：不做第三方模板市场；不提供批量/全部执行类接口；写入仅经本工单接口逐份保存。
// 工作区隔离：所有查询按当前会话 workspace 过滤；仅模板创建者可删除。

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/layout"
)

// layoutTemplateDTO 是 layout_template 的对外投影。
type layoutTemplateDTO struct {
	ID            uuid.UUID      `json:"id"`
	WorkspaceID   uuid.UUID      `json:"workspace_id"`
	Name          string         `json:"name"`
	Platform      string         `json:"platform"`
	Blocks        []layout.Block `json:"blocks"`
	Theme         layout.Theme   `json:"theme"`
	SchemaVersion int            `json:"schema_version"`
	CreatedBy     uuid.UUID      `json:"created_by"`
	Revision      int            `json:"revision"`
	CreatedAt     string         `json:"created_at"`
	UpdatedAt     string         `json:"updated_at"`
}

// layoutTemplateInput 是创建/更新/导入的请求负载。
type layoutTemplateInput struct {
	Name          string         `json:"name"`
	Platform      string         `json:"platform"`
	Blocks        []layout.Block `json:"blocks"`
	Theme         layout.Theme   `json:"theme"`
	SchemaVersion int            `json:"schema_version"`
}

// layoutTemplatePayload 是导入/导出的 JSON 负载（不含服务端审计字段）。
type layoutTemplatePayload struct {
	Name          string         `json:"name"`
	Platform      string         `json:"platform"`
	Blocks        []layout.Block `json:"blocks"`
	Theme         layout.Theme   `json:"theme"`
	SchemaVersion int            `json:"schema_version"`
}

// validateLayoutInput 校验平台、schema 版本、区块与主题 Token；版本不符返回 422。
func validateLayoutInput(in *layoutTemplateInput) error {
	in.Name = strings.TrimSpace(in.Name)
	in.Platform = strings.TrimSpace(in.Platform)
	if in.Name == "" {
		return validation("模板名称不能为空")
	}
	if runeLen(in.Name) > 20 {
		return validation("模板名称不能超过 20 个字")
	}
	if !layout.ValidPlatform(in.Platform) {
		return validationFields("请选择模板所属平台", map[string]string{"platform": "请选择模板所属平台"})
	}
	if in.SchemaVersion != layout.SchemaVersion {
		return apiErr(http.StatusUnprocessableEntity, "schema_mismatch", "模板 schema 版本与当前版本不符，无法导入")
	}
	if errs := layout.ValidateBlocks(in.Blocks); len(errs) > 0 {
		return validation(strings.Join(errs, "；"))
	}
	if errs := layout.ValidateThemeTokens(in.Theme.Tokens); len(errs) > 0 {
		return validation(strings.Join(errs, "；"))
	}
	return nil
}

// layoutTemplateFor 按 id + 当前工作区解析模板；跨工作区或不存在一律 404。
func (s *Server) layoutTemplateFor(ctx context.Context, id uuid.UUID) (*layoutTemplateDTO, error) {
	var dto layoutTemplateDTO
	var blocksRaw, themeRaw []byte
	var createdAt, updatedAt string
	err := s.db.QueryRow(ctx,
		`SELECT id, workspace_id, name, platform, blocks, theme, schema_version, created_by, revision,
		        to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SSOF'), to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSOF')
		   FROM layout_template
		  WHERE id=$1 AND workspace_id=$2`,
		id, ident(ctx).WorkspaceID).Scan(
		&dto.ID, &dto.WorkspaceID, &dto.Name, &dto.Platform, &blocksRaw, &themeRaw,
		&dto.SchemaVersion, &dto.CreatedBy, &dto.Revision, &createdAt, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(blocksRaw, &dto.Blocks)
	_ = json.Unmarshal(themeRaw, &dto.Theme)
	if dto.Blocks == nil {
		dto.Blocks = []layout.Block{}
	}
	dto.CreatedAt = createdAt
	dto.UpdatedAt = updatedAt
	return &dto, nil
}

// registerLayoutTemplateRoutes 由 UINT-W4 在已鉴权 chi 分组内挂载；
// 路径前缀 /api/v1；沿用 requireSession/requireCSRF/blockViewerWrites 既有中间件。
func (s *Server) registerLayoutTemplateRoutes(r chi.Router) {
	r.Get("/layout-templates", s.h(s.listLayoutTemplates))
	r.Post("/layout-templates", s.h(s.createLayoutTemplate))
	r.Post("/layout-templates/import", s.h(s.importLayoutTemplate))
	r.Get("/layout-templates/{id}", s.h(s.getLayoutTemplate))
	r.Put("/layout-templates/{id}", s.h(s.updateLayoutTemplate))
	r.Delete("/layout-templates/{id}", s.h(s.deleteLayoutTemplate))
	r.Post("/layout-templates/{id}/render", s.h(s.renderLayoutTemplate))
	r.Get("/layout-templates/{id}/export", s.h(s.exportLayoutTemplate))
	r.Post("/layout-templates/{id}/copy", s.h(s.copyLayoutTemplate))
	r.Put("/layout-templates/{id}/rename", s.h(s.renameLayoutTemplate))
}

// listLayoutTemplates 列出当前工作区全部模板（按创建时间倒序）。
func (s *Server) listLayoutTemplates(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	rows, err := s.db.Query(ctx,
		`SELECT id, workspace_id, name, platform, blocks, theme, schema_version, created_by, revision,
		        to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SSOF'), to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSOF')
		   FROM layout_template
		  WHERE workspace_id=$1
		  ORDER BY created_at DESC`,
		ident(ctx).WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []layoutTemplateDTO{}
	for rows.Next() {
		var dto layoutTemplateDTO
		var blocksRaw, themeRaw []byte
		var createdAt, updatedAt string
		if err := rows.Scan(&dto.ID, &dto.WorkspaceID, &dto.Name, &dto.Platform, &blocksRaw, &themeRaw,
			&dto.SchemaVersion, &dto.CreatedBy, &dto.Revision, &createdAt, &updatedAt); err != nil {
			return err
		}
		_ = json.Unmarshal(blocksRaw, &dto.Blocks)
		_ = json.Unmarshal(themeRaw, &dto.Theme)
		if dto.Blocks == nil {
			dto.Blocks = []layout.Block{}
		}
		dto.CreatedAt = createdAt
		dto.UpdatedAt = updatedAt
		out = append(out, dto)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, out)
}

// createLayoutTemplate 新建模板；editor/owner 可写。
func (s *Server) createLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in layoutTemplateInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if err := validateLayoutInput(&in); err != nil {
		return err
	}
	blocksRaw, _ := json.Marshal(in.Blocks)
	themeRaw, _ := json.Marshal(in.Theme)
	var id uuid.UUID
	if err := s.db.QueryRow(r.Context(),
		`INSERT INTO layout_template
		   (workspace_id, name, platform, blocks, theme, schema_version, created_by, revision)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,1)
		 RETURNING id`,
		ident(r.Context()).WorkspaceID, in.Name, in.Platform, blocksRaw, themeRaw,
		layout.SchemaVersion, ident(r.Context()).UserID).Scan(&id); err != nil {
		return err
	}
	dto, err := s.layoutTemplateFor(r.Context(), id)
	if err != nil {
		return err
	}
	return ok(w, dto)
}

// getLayoutTemplate 读取单条模板。
func (s *Server) getLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	dto, err := s.layoutTemplateFor(r.Context(), id)
	if err != nil {
		return err
	}
	return ok(w, dto)
}

// updateLayoutTemplate 更新模板内容；revision 自增。
func (s *Server) updateLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	existing, err := s.layoutTemplateFor(ctx, id)
	if err != nil {
		return err
	}
	var in layoutTemplateInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if err := validateLayoutInput(&in); err != nil {
		return err
	}
	blocksRaw, _ := json.Marshal(in.Blocks)
	themeRaw, _ := json.Marshal(in.Theme)
	newRevision := existing.Revision + 1
	tag, err := s.db.Exec(ctx,
		`UPDATE layout_template
		    SET name=$3, platform=$4, blocks=$5, theme=$6, schema_version=$7, revision=$8, updated_at=now()
		  WHERE id=$1 AND workspace_id=$2`,
		id, ident(ctx).WorkspaceID, in.Name, in.Platform, blocksRaw, themeRaw, layout.SchemaVersion, newRevision)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	dto, err := s.layoutTemplateFor(ctx, id)
	if err != nil {
		return err
	}
	return ok(w, dto)
}

// deleteLayoutTemplate 仅创建者可删除；其他成员一律 404，不泄露存在性。
func (s *Server) deleteLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	existing, err := s.layoutTemplateFor(ctx, id)
	if err != nil {
		return err
	}
	if existing.CreatedBy != ident(ctx).UserID {
		return errNotFound
	}
	tag, err := s.db.Exec(ctx,
		`DELETE FROM layout_template WHERE id=$1 AND workspace_id=$2 AND created_by=$3`,
		id, ident(ctx).WorkspaceID, ident(ctx).UserID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	return ok(w, map[string]bool{"deleted": true})
}

// renderLayoutTemplate 把模板渲染为公众号兼容的内联 HTML（样式全内联、无 script、文本转义）。
func (s *Server) renderLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	dto, err := s.layoutTemplateFor(r.Context(), id)
	if err != nil {
		return err
	}
	if errs := layout.ValidateBlocks(dto.Blocks); len(errs) > 0 {
		return validation(strings.Join(errs, "；"))
	}
	if errs := layout.ValidateThemeTokens(dto.Theme.Tokens); len(errs) > 0 {
		return validation(strings.Join(errs, "；"))
	}
	html := layout.Render(dto.Blocks, dto.Theme.Tokens)
	return ok(w, map[string]string{"html": html})
}

// importLayoutTemplate 导入 JSON 模板；schema_version 不符返回 422。
func (s *Server) importLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in layoutTemplateInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if err := validateLayoutInput(&in); err != nil {
		return err
	}
	blocksRaw, _ := json.Marshal(in.Blocks)
	themeRaw, _ := json.Marshal(in.Theme)
	var id uuid.UUID
	if err := s.db.QueryRow(r.Context(),
		`INSERT INTO layout_template
		   (workspace_id, name, platform, blocks, theme, schema_version, created_by, revision)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,1)
		 RETURNING id`,
		ident(r.Context()).WorkspaceID, in.Name, in.Platform, blocksRaw, themeRaw,
		layout.SchemaVersion, ident(r.Context()).UserID).Scan(&id); err != nil {
		return err
	}
	dto, err := s.layoutTemplateFor(r.Context(), id)
	if err != nil {
		return err
	}
	return ok(w, dto)
}

// exportLayoutTemplate 导出模板 JSON 负载（schema_version 随响应回传）。
func (s *Server) exportLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	dto, err := s.layoutTemplateFor(r.Context(), id)
	if err != nil {
		return err
	}
	payload := layoutTemplatePayload{
		Name:          dto.Name,
		Platform:      dto.Platform,
		Blocks:        dto.Blocks,
		Theme:         dto.Theme,
		SchemaVersion: dto.SchemaVersion,
	}
	return ok(w, payload)
}

// copyLayoutTemplate 复制当前模板为新副本；副本创建者为当前用户，revision 重置为 1。
func (s *Server) copyLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	existing, err := s.layoutTemplateFor(ctx, id)
	if err != nil {
		return err
	}
	blocksRaw, _ := json.Marshal(existing.Blocks)
	themeRaw, _ := json.Marshal(existing.Theme)
	copyName := truncateRunes(existing.Name, 14) + "（副本）"
	var copyID uuid.UUID
	if err := s.db.QueryRow(ctx,
		`INSERT INTO layout_template
		   (workspace_id, name, platform, blocks, theme, schema_version, created_by, revision)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,1)
		 RETURNING id`,
		ident(ctx).WorkspaceID, copyName, existing.Platform, blocksRaw, themeRaw,
		existing.SchemaVersion, ident(ctx).UserID).Scan(&copyID); err != nil {
		return err
	}
	dto, err := s.layoutTemplateFor(ctx, copyID)
	if err != nil {
		return err
	}
	return ok(w, dto)
}

// renameLayoutTemplate 仅修改模板名称；revision 自增。
func (s *Server) renameLayoutTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	existing, err := s.layoutTemplateFor(ctx, id)
	if err != nil {
		return err
	}
	var in struct {
		Name string `json:"name"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return validation("模板名称不能为空")
	}
	if runeLen(in.Name) > 20 {
		return validation("模板名称不能超过 20 个字")
	}
	newRevision := existing.Revision + 1
	tag, err := s.db.Exec(ctx,
		`UPDATE layout_template SET name=$3, revision=$4, updated_at=now()
		  WHERE id=$1 AND workspace_id=$2`,
		id, ident(ctx).WorkspaceID, in.Name, newRevision)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	dto, err := s.layoutTemplateFor(ctx, id)
	if err != nil {
		return err
	}
	return ok(w, dto)
}
