package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// A-02 / UA-02-3：第三方数据平台（千瓜 / 蝉妈妈 / 灰豚 / 手动）外部数据来源。
// 合规口径见 D-236：只导入用户自行导出的报表；不做绕过登录、验证码、反爬的自动抓取。
// 路由由 UINT-W4 在 server.go 鉴权分组内接入 registerExternalDataRoutes；本工单不修改共享路由表。

// externalSourceDTO 是来源列表项投影。
type externalSourceDTO struct {
	ID        uuid.UUID      `json:"id"`
	Provider  string         `json:"provider"`
	Name      string         `json:"name"`
	Status    string         `json:"status"`
	Config    map[string]any `json:"config"`
	CreatedAt time.Time      `json:"created_at"`
}

// decodeJSONMap 把 jsonb 列解码为 map；空值/损坏值返回空 map。
func decodeJSONMap(raw []byte) map[string]any {
	out := map[string]any{}
	if len(raw) == 0 {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	return out
}

// listExternalSources 列出当前工作区的全部外部数据来源；viewer 403。
func (s *Server) listExternalSources(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	id := ident(ctx)
	rows, err := s.db.Query(ctx,
		`SELECT id, provider, name, status, config, created_at
		   FROM external_data_source
		  WHERE workspace_id=$1
		  ORDER BY created_at DESC`, id.WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []externalSourceDTO{}
	for rows.Next() {
		var dto externalSourceDTO
		var config []byte
		if err := rows.Scan(&dto.ID, &dto.Provider, &dto.Name, &dto.Status, &config, &dto.CreatedAt); err != nil {
			return err
		}
		dto.Config = decodeJSONMap(config)
		list = append(list, dto)
	}
	return ok(w, list)
}

// upsertExternalSource 复用同工作区同 provider 同名称的来源；不存在则新建。
// 调用方需已完成工作区身份校验。
func (s *Server) upsertExternalSource(ctx context.Context, provider, name string, createdBy uuid.UUID) (uuid.UUID, error) {
	id := ident(ctx)
	var sourceID uuid.UUID
	err := s.db.QueryRow(ctx,
		`SELECT id FROM external_data_source
		  WHERE workspace_id=$1 AND provider=$2 AND name=$3`,
		id.WorkspaceID, provider, name).Scan(&sourceID)
	if err == nil {
		return sourceID, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, err
	}
	err = s.db.QueryRow(ctx,
		`INSERT INTO external_data_source
		   (workspace_id, provider, name, status, config, created_by)
		 VALUES ($1,$2,$3,'active','{}',$4)
		 RETURNING id`,
		id.WorkspaceID, provider, name, createdBy).Scan(&sourceID)
	return sourceID, err
}

// externalSourceFor 校验来源属于当前工作区；不属于返回 errNotFound（不泄露存在性）。
func (s *Server) externalSourceFor(ctx context.Context, sourceID uuid.UUID) (*externalSourceDTO, error) {
	id := ident(ctx)
	var dto externalSourceDTO
	var config []byte
	err := s.db.QueryRow(ctx,
		`SELECT id, provider, name, status, config, created_at
		   FROM external_data_source
		  WHERE id=$1 AND workspace_id=$2`, sourceID, id.WorkspaceID).
		Scan(&dto.ID, &dto.Provider, &dto.Name, &dto.Status, &config, &dto.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	dto.Config = decodeJSONMap(config)
	return &dto, nil
}
