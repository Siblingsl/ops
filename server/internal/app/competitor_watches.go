package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// A-08 / UA-08-3：竞品账号订阅观测配置。
// 红线：本工单不做定时调度；节奏配置仅落库，实际快照由手动刷新接口单次触发。
// 不提供批量开关入口。

// competitorWatchDTO 是订阅观测配置投影。
type competitorWatchDTO struct {
	ID                   uuid.UUID  `json:"id"`
	CompetitorAccountID  uuid.UUID  `json:"competitor_account_id"`
	MetricKeys           []string   `json:"metric_keys"`
	Enabled              bool       `json:"enabled"`
	IntervalMinutes      *int       `json:"interval_minutes"` // null = 每日（daily）
	CreatedBy            uuid.UUID  `json:"created_by"`
	CreatedAt            time.Time  `json:"created_at"`
	UpdatedAt            time.Time  `json:"updated_at"`
}

// competitorWatchInput 新建/更新订阅的请求体。
type competitorWatchInput struct {
	CompetitorAccountID string   `json:"competitor_account_id"`
	MetricKeys          []string `json:"metric_keys"`
	Enabled             *bool    `json:"enabled"`
	IntervalMinutes     *int     `json:"interval_minutes"`
}

// competitorKnownMetrics 允许订阅勾选的标准指标键。
var competitorKnownMetrics = map[string]bool{
	"fans":     true,
	"likes":    true,
	"collects": true,
	"comments": true,
	"plays":    true,
	"shares":   true,
}

// sanitizeCompetitorWatch 校验并归一化订阅入参；返回账号 UUID 与清洗后的指标键。
func sanitizeCompetitorWatch(in competitorWatchInput) (uuid.UUID, []string, *bool, *int, error) {
	accountID, err := uuid.Parse(strings.TrimSpace(in.CompetitorAccountID))
	if err != nil || accountID == uuid.Nil {
		return uuid.Nil, nil, nil, nil, validation("竞品账号 ID 无效")
	}
	keys := make([]string, 0, len(in.MetricKeys))
	seen := map[string]bool{}
	for _, k := range in.MetricKeys {
		k = strings.TrimSpace(k)
		if k == "" || seen[k] || !competitorKnownMetrics[k] {
			continue
		}
		seen[k] = true
		keys = append(keys, k)
	}
	if in.IntervalMinutes != nil && *in.IntervalMinutes < 15 {
		return uuid.Nil, nil, nil, nil, validation("观测间隔非空时必须 ≥15 分钟；留空表示每日")
	}
	return accountID, keys, in.Enabled, in.IntervalMinutes, nil
}

// createCompetitorWatch 为当前工作区的竞品账号建立订阅观测配置（同账号唯一）。
func (s *Server) createCompetitorWatch(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	var in competitorWatchInput
	if err := decode(r, &in); err != nil {
		return err
	}
	accountID, keys, enabled, interval, err := sanitizeCompetitorWatch(in)
	if err != nil {
		return err
	}
	if _, err := s.competitorAccountFor(ctx, accountID); err != nil {
		return err
	}
	id := ident(ctx)
	enabledVal := false
	if enabled != nil {
		enabledVal = *enabled
	}
	keysJSON, _ := json.Marshal(keys)
	var dto competitorWatchDTO
	err = s.db.QueryRow(ctx,
		`INSERT INTO competitor_watch
		   (workspace_id, competitor_account_id, metric_keys, enabled, interval_minutes, created_by, created_at, updated_at)
		 VALUES ($1,$2,$3,$4,$5,$6,now(),now())
		 ON CONFLICT (workspace_id, competitor_account_id) DO UPDATE
		   SET metric_keys=EXCLUDED.metric_keys, enabled=EXCLUDED.enabled,
		       interval_minutes=EXCLUDED.interval_minutes, updated_at=now()
		 RETURNING id, competitor_account_id, metric_keys, enabled, interval_minutes, created_by, created_at, updated_at`,
		id.WorkspaceID, accountID, keysJSON, enabledVal, interval, id.UserID,
	).Scan(&dto.ID, &dto.CompetitorAccountID, &dto.MetricKeys, &dto.Enabled, &dto.IntervalMinutes, &dto.CreatedBy, &dto.CreatedAt, &dto.UpdatedAt)
	if err != nil {
		return err
	}
	s.audit(ctx, "competitor_watch_create", "competitor_watch", dto.ID.String(), "ok", map[string]any{"enabled": dto.Enabled})
	return ok(w, dto)
}

// listCompetitorWatches 返回当前工作区全部订阅配置。
func (s *Server) listCompetitorWatches(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	rows, err := s.db.Query(r.Context(),
		`SELECT id, competitor_account_id, metric_keys, enabled, interval_minutes, created_by, created_at, updated_at
		   FROM competitor_watch
		  WHERE workspace_id=$1
		  ORDER BY created_at`, id.WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []competitorWatchDTO{}
	for rows.Next() {
		var dto competitorWatchDTO
		if err := rows.Scan(&dto.ID, &dto.CompetitorAccountID, &dto.MetricKeys, &dto.Enabled, &dto.IntervalMinutes, &dto.CreatedBy, &dto.CreatedAt, &dto.UpdatedAt); err != nil {
			return err
		}
		list = append(list, dto)
	}
	return ok(w, list)
}

// competitorWatchFor 按 ID 取当前工作区订阅配置；跨工作区返回 404。
func (s *Server) competitorWatchFor(ctx context.Context, watchID uuid.UUID) (*competitorWatchDTO, error) {
	id := ident(ctx)
	var dto competitorWatchDTO
	err := s.db.QueryRow(ctx,
		`SELECT id, competitor_account_id, metric_keys, enabled, interval_minutes, created_by, created_at, updated_at
		   FROM competitor_watch
		  WHERE id=$1 AND workspace_id=$2`, watchID, id.WorkspaceID,
	).Scan(&dto.ID, &dto.CompetitorAccountID, &dto.MetricKeys, &dto.Enabled, &dto.IntervalMinutes, &dto.CreatedBy, &dto.CreatedAt, &dto.UpdatedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, errNotFound
		}
		return nil, err
	}
	return &dto, nil
}

// patchCompetitorWatch 更新订阅指标、开关与节奏。
func (s *Server) patchCompetitorWatch(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	watchID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	existing, err := s.competitorWatchFor(ctx, watchID)
	if err != nil {
		return err
	}
	var in competitorWatchInput
	if err := decode(r, &in); err != nil {
		return err
	}
	// PATCH 允许只传部分字段：未传的沿用现有值。
	if strings.TrimSpace(in.CompetitorAccountID) == "" {
		in.CompetitorAccountID = existing.CompetitorAccountID.String()
	}
	if in.MetricKeys == nil {
		in.MetricKeys = existing.MetricKeys
	}
	if in.Enabled == nil {
		enabled := existing.Enabled
		in.Enabled = &enabled
	}
	if in.IntervalMinutes == nil {
		in.IntervalMinutes = existing.IntervalMinutes
	}
	accountID, keys, enabled, interval, err := sanitizeCompetitorWatch(in)
	if err != nil {
		return err
	}
	if _, err := s.competitorAccountFor(ctx, accountID); err != nil {
		return err
	}
	id := ident(ctx)
	keysJSON, _ := json.Marshal(keys)
	var dto competitorWatchDTO
	err = s.db.QueryRow(ctx,
		`UPDATE competitor_watch
		    SET competitor_account_id=$2, metric_keys=$3, enabled=$4, interval_minutes=$5, updated_at=now()
		  WHERE id=$1 AND workspace_id=$6
		 RETURNING id, competitor_account_id, metric_keys, enabled, interval_minutes, created_by, created_at, updated_at`,
		watchID, accountID, keysJSON, *enabled, interval, id.WorkspaceID,
	).Scan(&dto.ID, &dto.CompetitorAccountID, &dto.MetricKeys, &dto.Enabled, &dto.IntervalMinutes, &dto.CreatedBy, &dto.CreatedAt, &dto.UpdatedAt)
	if err != nil {
		return err
	}
	s.audit(ctx, "competitor_watch_patch", "competitor_watch", dto.ID.String(), "ok", nil)
	return ok(w, dto)
}
