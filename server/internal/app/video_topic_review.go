package app

import (
	"context"
	"net/http"

	"github.com/google/uuid"

	"ops/internal/platformfmt"
)

// D-05 / UD-05-4：同题横向复盘（只读）。
// 按 source_work_id 家族与/或同 topic 聚合跨平台/跨形态作品与指标快照；只做聚合与汇总，
// 不做写操作，不产出未经验证的 AI 结论。

type topicReviewWork struct {
	WorkID             uuid.UUID  `json:"work_id"`
	SourceWorkID       *uuid.UUID `json:"source_work_id,omitempty"`
	Title              string     `json:"title"`
	Platform           string     `json:"platform"`
	PlatformLabel      string     `json:"platform_label"`
	ContentFormat      string     `json:"content_format"`
	FormatLabel        string     `json:"format_label"`
	FormatFamily       string     `json:"format_family"`
	Status             string     `json:"status"`
	Reads              *int64     `json:"reads,omitempty"`
	Impressions        *int64     `json:"impressions,omitempty"`
	Interactions       int64      `json:"interactions"`
	CompletionRateBP   *int       `json:"completion_rate_bp,omitempty"`
	AvgViewDurationSec *int       `json:"avg_view_duration_sec,omitempty"`
	WatchTimeSec       int64      `json:"watch_time_sec"`
}

type topicReviewResult struct {
	WorkID  uuid.UUID          `json:"work_id"`
	TopicID *uuid.UUID         `json:"topic_id,omitempty"`
	Works   []topicReviewWork  `json:"works"`
	Summary map[string]any     `json:"summary"`
}

// topicReviewFamily 递归收集某篇作品的来源家族（向上到根，向下到派生）。
func (s *Server) topicReviewFamily(ctx context.Context, workspaceID, workID uuid.UUID) ([]uuid.UUID, error) {
	rows, err := s.db.Query(ctx, `
		WITH RECURSIVE root AS (
			SELECT w.id, w.source_work_id FROM work w
			WHERE w.id=$1 AND w.deleted_at IS NULL
			UNION ALL
			SELECT p.id, p.source_work_id FROM work p
			JOIN root ON p.id=root.source_work_id
			JOIN platform_account a ON a.id=p.account_id
			WHERE p.deleted_at IS NULL AND a.workspace_id=$2
		), chain AS (
			SELECT id FROM root
			UNION ALL
			SELECT d.id FROM work d JOIN chain ON d.source_work_id=chain.id
			JOIN platform_account da ON da.id=d.account_id
			WHERE d.deleted_at IS NULL AND da.workspace_id=$2
		)
		SELECT id FROM chain`, workID, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []uuid.UUID{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// topicReview 聚合同题家族作品及其最近 7 日指标快照。
func (s *Server) topicReview(ctx context.Context, m *workMeta) (*topicReviewResult, error) {
	ws := ident(ctx).WorkspaceID

	var topicID *uuid.UUID
	if err := s.db.QueryRow(ctx, `SELECT topic_id FROM work WHERE id=$1`, m.ID).Scan(&topicID); err != nil {
		return nil, err
	}

	family, err := s.topicReviewFamily(ctx, ws, m.ID)
	if err != nil {
		return nil, err
	}

	rows, err := s.db.Query(ctx, `
		SELECT w.id, w.source_work_id, w.title, a.platform, w.content_format, w.status,
			m.reads, m.impressions, COALESCE(m.interactions, 0), m.completion_rate_bp,
			m.avg_view_duration_sec, COALESCE(m.watch_time_sec, 0)
		FROM work w
		JOIN platform_account a ON a.id=w.account_id
		LEFT JOIN work_metric_d7 m ON m.work_id=w.id
		WHERE a.workspace_id=$1 AND w.deleted_at IS NULL
		  AND (w.id = ANY($2) OR ($3::uuid IS NOT NULL AND w.topic_id=$3::uuid))
		ORDER BY w.created_at`, ws, family, topicID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	works := []topicReviewWork{}
	for rows.Next() {
		var w topicReviewWork
		if err := rows.Scan(&w.WorkID, &w.SourceWorkID, &w.Title, &w.Platform, &w.ContentFormat, &w.Status,
			&w.Reads, &w.Impressions, &w.Interactions, &w.CompletionRateBP, &w.AvgViewDurationSec, &w.WatchTimeSec); err != nil {
			return nil, err
		}
		if def, ok := platformfmt.Def(w.Platform, w.ContentFormat); ok {
			w.FormatLabel = def.Label
			w.FormatFamily = string(def.Family)
		} else {
			w.FormatLabel = w.ContentFormat
		}
		w.PlatformLabel = platformfmt.PlatformLabel(w.Platform)
		works = append(works, w)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return &topicReviewResult{
		WorkID:  m.ID,
		TopicID: topicID,
		Works:   works,
		Summary: reviewSummary(works),
	}, nil
}

// reviewSummary 汇总计数与指标合计/均值；不写业务结论。
func reviewSummary(works []topicReviewWork) map[string]any {
	platforms := map[string]int{}
	families := map[string]int{}
	var reads, impressions, interactions, watchTime int64
	compSum, compN := 0, 0
	viewSum, viewN := 0, 0
	for _, w := range works {
		platforms[w.Platform]++
		if w.FormatFamily != "" {
			families[w.FormatFamily]++
		}
		if w.Reads != nil {
			reads += *w.Reads
		}
		if w.Impressions != nil {
			impressions += *w.Impressions
		}
		interactions += w.Interactions
		watchTime += w.WatchTimeSec
		if w.CompletionRateBP != nil {
			compSum += *w.CompletionRateBP
			compN++
		}
		if w.AvgViewDurationSec != nil {
			viewSum += *w.AvgViewDurationSec
			viewN++
		}
	}
	summary := map[string]any{
		"works":        len(works),
		"platforms":    platforms,
		"families":    families,
		"reads":        reads,
		"impressions": impressions,
		"interactions": interactions,
		"watch_time_sec": watchTime,
	}
	if compN > 0 {
		summary["avg_completion_rate_bp"] = compSum / compN
	}
	if viewN > 0 {
		summary["avg_view_duration_sec"] = viewSum / viewN
	}
	return summary
}

// videoTopicReview 返回当前作品的同题横向复盘（只读）。
func (s *Server) videoTopicReview(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	result, err := s.topicReview(r.Context(), m)
	if err != nil {
		return err
	}
	return ok(w, result)
}
