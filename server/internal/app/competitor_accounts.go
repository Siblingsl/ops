package app

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"ops/internal/externaldata"
)

// A-08 / UA-08-2~4：工作区级竞品账号库 CRUD。
// 红线：数据只来自已导入/已授权来源（external_account_fact / external_work_fact）；
// 不做未授权抓取；不提供批量或全部执行入口。路由由 UINT-W4 在鉴权分组内调用
// registerCompetitorRoutes，本工单不修改共享路由表。

// competitorAccountDTO 是竞品账号投影。
type competitorAccountDTO struct {
	ID          uuid.UUID `json:"id"`
	Name        string    `json:"name"`
	Provider    string    `json:"provider"`
	Platform    string    `json:"platform"`
	ExternalKey string    `json:"external_key"`
	Note        string    `json:"note"`
	CreatedBy   uuid.UUID `json:"created_by"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// registerCompetitorRoutes 由 UINT-W4 接入 server.go 鉴权分组（沿用 registerConversationShareRoutes 签名）。
// 路径前缀 /api/v1；写路由沿用 requireSession/requireCSRF/blockViewerWrites 既有中间件。
func (s *Server) registerCompetitorRoutes(r chi.Router) {
	r.Post("/competitors/accounts", s.h(s.createCompetitorAccount))
	r.Get("/competitors/accounts", s.h(s.listCompetitorAccounts))
	r.Patch("/competitors/accounts/{id}", s.h(s.patchCompetitorAccount))
	r.Delete("/competitors/accounts/{id}", s.h(s.deleteCompetitorAccount))

	r.Post("/competitors/watches", s.h(s.createCompetitorWatch))
	r.Get("/competitors/watches", s.h(s.listCompetitorWatches))
	r.Patch("/competitors/watches/{id}", s.h(s.patchCompetitorWatch))

	r.Post("/competitors/snapshots/refresh", s.h(s.refreshCompetitorSnapshot))
	r.Get("/competitors/ranking", s.h(s.competitorRanking))
	r.Get("/competitors/compare", s.h(s.competitorCompare))
	r.Get("/competitors/{id}/trends", s.h(s.competitorTrends))
	r.Get("/competitors/opportunities", s.h(s.competitorOpportunities))
	r.Get("/competitors/export.csv", s.h(s.competitorExportCSV))
}

// competitorAccountInput 新建/更新竞品账号的请求体。
type competitorAccountInput struct {
	Name        string `json:"name"`
	Provider    string `json:"provider"`
	Platform    string `json:"platform"`
	ExternalKey string `json:"external_key"`
	Note        string `json:"note"`
}

// sanitizeCompetitorAccount 校验并归一化账号入参；返回错误文案。
func sanitizeCompetitorAccount(in competitorAccountInput) (competitorAccountInput, error) {
	in.Name = strings.TrimSpace(in.Name)
	in.Provider = strings.TrimSpace(in.Provider)
	in.Platform = strings.TrimSpace(in.Platform)
	in.ExternalKey = strings.TrimSpace(in.ExternalKey)
	in.Note = strings.TrimSpace(in.Note)
	if in.Name == "" {
		return in, validation("账号名称不能为空")
	}
	if !externaldata.ValidProvider(in.Provider) {
		return in, validation("数据来源必须为 qiangua / chanmama / huitun / manual")
	}
	if in.ExternalKey == "" {
		return in, validation("账号标识（昵称 / ID / 链接）不能为空")
	}
	return in, nil
}

// createCompetitorAccount 由编辑者在当前工作区登记一个对标账号。
func (s *Server) createCompetitorAccount(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	var in competitorAccountInput
	if err := decode(r, &in); err != nil {
		return err
	}
	in, err := sanitizeCompetitorAccount(in)
	if err != nil {
		return err
	}
	id := ident(ctx)
	var dto competitorAccountDTO
	err = s.db.QueryRow(ctx,
		`INSERT INTO competitor_account
		   (workspace_id, name, provider, platform, external_key, note, created_by, created_at, updated_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,now(),now())
		 RETURNING id, name, provider, platform, external_key, note, created_by, created_at, updated_at`,
		id.WorkspaceID, in.Name, in.Provider, in.Platform, in.ExternalKey, in.Note, id.UserID,
	).Scan(&dto.ID, &dto.Name, &dto.Provider, &dto.Platform, &dto.ExternalKey, &dto.Note, &dto.CreatedBy, &dto.CreatedAt, &dto.UpdatedAt)
	if err != nil {
		if isCompetitorDuplicateKey(err) {
			return validation("该来源 + 平台 + 标识的账号已在本工作区登记")
		}
		return err
	}
	s.audit(ctx, "competitor_account_create", "competitor_account", dto.ID.String(), "ok", map[string]any{"provider": dto.Provider})
	return ok(w, dto)
}

// listCompetitorAccounts 返回当前工作区全部竞品账号（按名称排序）。
func (s *Server) listCompetitorAccounts(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	rows, err := s.db.Query(r.Context(),
		`SELECT id, name, provider, platform, external_key, note, created_by, created_at, updated_at
		   FROM competitor_account
		  WHERE workspace_id=$1
		  ORDER BY name, created_at`, id.WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []competitorAccountDTO{}
	for rows.Next() {
		var dto competitorAccountDTO
		if err := rows.Scan(&dto.ID, &dto.Name, &dto.Provider, &dto.Platform, &dto.ExternalKey, &dto.Note, &dto.CreatedBy, &dto.CreatedAt, &dto.UpdatedAt); err != nil {
			return err
		}
		list = append(list, dto)
	}
	return ok(w, list)
}

// competitorAccountFor 按 ID 取当前工作区账号；跨工作区返回 404，不泄露存在性。
func (s *Server) competitorAccountFor(ctx context.Context, accountID uuid.UUID) (*competitorAccountDTO, error) {
	id := ident(ctx)
	var dto competitorAccountDTO
	err := s.db.QueryRow(ctx,
		`SELECT id, name, provider, platform, external_key, note, created_by, created_at, updated_at
		   FROM competitor_account
		  WHERE id=$1 AND workspace_id=$2`, accountID, id.WorkspaceID,
	).Scan(&dto.ID, &dto.Name, &dto.Provider, &dto.Platform, &dto.ExternalKey, &dto.Note, &dto.CreatedBy, &dto.CreatedAt, &dto.UpdatedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, errNotFound
		}
		return nil, err
	}
	return &dto, nil
}

// patchCompetitorAccount 更新账号名称 / 平台 / 标识 / 备注。
func (s *Server) patchCompetitorAccount(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	accountID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	existing, err := s.competitorAccountFor(ctx, accountID)
	if err != nil {
		return err
	}
	var in competitorAccountInput
	if err := decode(r, &in); err != nil {
		return err
	}
	// PATCH 允许只传部分字段：未传的沿用现有值。
	if strings.TrimSpace(in.Name) == "" {
		in.Name = existing.Name
	}
	if strings.TrimSpace(in.Provider) == "" {
		in.Provider = existing.Provider
	}
	if strings.TrimSpace(in.Platform) == "" {
		in.Platform = existing.Platform
	}
	if strings.TrimSpace(in.ExternalKey) == "" {
		in.ExternalKey = existing.ExternalKey
	}
	in, err = sanitizeCompetitorAccount(in)
	if err != nil {
		return err
	}
	id := ident(ctx)
	var dto competitorAccountDTO
	err = s.db.QueryRow(ctx,
		`UPDATE competitor_account
		    SET name=$2, provider=$3, platform=$4, external_key=$5, note=$6, updated_at=now()
		  WHERE id=$1 AND workspace_id=$7
		 RETURNING id, name, provider, platform, external_key, note, created_by, created_at, updated_at`,
		accountID, in.Name, in.Provider, in.Platform, in.ExternalKey, in.Note, id.WorkspaceID,
	).Scan(&dto.ID, &dto.Name, &dto.Provider, &dto.Platform, &dto.ExternalKey, &dto.Note, &dto.CreatedBy, &dto.CreatedAt, &dto.UpdatedAt)
	if err != nil {
		if isCompetitorDuplicateKey(err) {
			return validation("该来源 + 平台 + 标识的账号已在本工作区登记")
		}
		return err
	}
	s.audit(ctx, "competitor_account_patch", "competitor_account", dto.ID.String(), "ok", nil)
	return ok(w, dto)
}

// deleteCompetitorAccount 移除账号及其订阅配置；快照随级联删除。
func (s *Server) deleteCompetitorAccount(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	accountID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	if _, err := s.competitorAccountFor(ctx, accountID); err != nil {
		return err
	}
	id := ident(ctx)
	if _, err := s.db.Exec(ctx, `DELETE FROM competitor_account WHERE id=$1 AND workspace_id=$2`, accountID, id.WorkspaceID); err != nil {
		return err
	}
	s.audit(ctx, "competitor_account_delete", "competitor_account", accountID.String(), "ok", nil)
	return ok(w, map[string]any{"ok": true, "id": accountID.String()})
}

// isCompetitorDuplicateKey 识别唯一约束冲突（23505）。
func isCompetitorDuplicateKey(err error) bool {
	var pgErr *pgconn.PgError
	if ok := errors.As(err, &pgErr); ok && pgErr.Code == "23505" {
		return true
	}
	return false
}
