package app

import (
	"context"
	"math"
	"net/http"

	"github.com/google/uuid"

	"ops/internal/platformfmt"
)

// D-02 / UD-02-3：视频形态复盘聚合（只读）。
// 分桶口径对齐 C-04 提交的 platformfmt 注册表：桶键 = (account_id, content_format)，
// 形态标签/族由注册表派生，不写平台字面量特判；平台特有指标仍留在既有 metric_meta JSONB。

// VideoReviewSample 分桶内单条作品的复盘样本。
type VideoReviewSample struct {
	WorkID             uuid.UUID `json:"work_id"`
	Title              string    `json:"title"`
	CompletionRateBP   *int      `json:"completion_rate_bp,omitempty"`
	AvgViewDurationSec *int      `json:"avg_view_duration_sec,omitempty"`
	Interactions       int64     `json:"interactions"`
}

// VideoReviewBucket 一个 (账号, 形态) 分桶的复盘聚合结果。
type VideoReviewBucket struct {
	AccountID          uuid.UUID           `json:"account_id"`
	Platform           string              `json:"platform"`
	AccountName        string              `json:"account_name"`
	ContentFormat      string              `json:"content_format"`
	FormatLabel        string              `json:"format_label"`
	FormatFamily       string              `json:"format_family"`
	Works              int                 `json:"works"`
	AvgCompletionBP    *int                `json:"avg_completion_bp,omitempty"`
	AvgViewDurationSec *int                `json:"avg_view_duration_sec,omitempty"`
	Interactions       int64               `json:"interactions"`
	WatchTimeSec       int64               `json:"watch_time_sec"`
	AvgReads           *float64            `json:"avg_reads,omitempty"`
	Samples            []VideoReviewSample `json:"samples"`
}

// videoReviewBuckets 按账号 + 形态聚合 D7 复盘指标；无指标作品不出桶。
func (s *Server) videoReviewBuckets(ctx context.Context, workspaceID uuid.UUID) ([]VideoReviewBucket, error) {
	rows, err := s.db.Query(ctx, `
		SELECT w.account_id, a.platform, a.name, w.content_format,
		       count(*) AS works,
		       avg(m.completion_rate_bp), avg(m.avg_view_duration_sec),
		       coalesce(sum(m.interactions), 0), coalesce(sum(m.watch_time_sec), 0),
		       avg(m.reads)
		FROM work_metric_d7 m
		JOIN work w ON w.id = m.work_id
		JOIN platform_account a ON a.id = w.account_id
		WHERE a.workspace_id = $1 AND w.deleted_at IS NULL
		  AND w.status IN ('pushed','packed','published')
		GROUP BY w.account_id, a.platform, a.name, w.content_format
		ORDER BY w.account_id, w.content_format`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	buckets := make([]VideoReviewBucket, 0)
	for rows.Next() {
		var b VideoReviewBucket
		var avgComp, avgView *float64
		var avgReads *float64
		if err := rows.Scan(&b.AccountID, &b.Platform, &b.AccountName, &b.ContentFormat,
			&b.Works, &avgComp, &avgView, &b.Interactions, &b.WatchTimeSec, &avgReads); err != nil {
			return nil, err
		}
		if def, ok := platformfmt.Def(b.Platform, b.ContentFormat); ok {
			b.FormatLabel = def.Label
			b.FormatFamily = string(def.Family)
		} else {
			b.FormatLabel = b.ContentFormat
			b.FormatFamily = ""
		}
		if avgComp != nil {
			comp := int(math.Round(*avgComp))
			b.AvgCompletionBP = &comp
		}
		if avgView != nil {
			view := int(math.Round(*avgView))
			b.AvgViewDurationSec = &view
		}
		b.AvgReads = avgReads
		samples, err := s.videoReviewSamples(ctx, b.AccountID, b.ContentFormat)
		if err != nil {
			return nil, err
		}
		b.Samples = samples
		buckets = append(buckets, b)
	}
	return buckets, rows.Err()
}

// videoReviewSamples 取分桶内互动量前 5 的作品样本。
func (s *Server) videoReviewSamples(ctx context.Context, accountID uuid.UUID, contentFormat string) ([]VideoReviewSample, error) {
	rows, err := s.db.Query(ctx, `
		SELECT m.work_id, w.title, m.completion_rate_bp, m.avg_view_duration_sec, coalesce(m.interactions, 0)
		FROM work_metric_d7 m
		JOIN work w ON w.id = m.work_id
		WHERE w.account_id = $1 AND w.content_format = $2
		ORDER BY coalesce(m.interactions, 0) DESC, m.work_id
		LIMIT 5`, accountID, contentFormat)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]VideoReviewSample, 0)
	for rows.Next() {
		var x VideoReviewSample
		if err := rows.Scan(&x.WorkID, &x.Title, &x.CompletionRateBP, &x.AvgViewDurationSec, &x.Interactions); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// handleVideoReview 返回当前工作区的视频形态复盘分桶（只读接口）。
func (s *Server) handleVideoReview(w http.ResponseWriter, r *http.Request) error {
	buckets, err := s.videoReviewBuckets(r.Context(), ident(r.Context()).WorkspaceID)
	if err != nil {
		return err
	}
	return ok(w, buckets)
}
