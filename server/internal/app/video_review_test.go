package app

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"ops/internal/platformfmt"
)

// D-02 / UD-02-3：夹具数据跑通视频形态复盘聚合。
// 分桶口径来自 platformfmt 注册表；断言视频桶的完播率基点、平均观看时长、互动量、观看总时长与样本排序；
// 无指标作品不出桶（前端据此显示「暂无」）。
func TestVideoReviewBucketAggregation(t *testing.T) {
	ctx := context.Background()
	a := drAccount(t, "wechat_mp", "复盘聚合夹具号")
	var workspaceID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, a.ID).Scan(&workspaceID); err != nil {
		t.Fatal(err)
	}

	insertWork := func(format string) uuid.UUID {
		var id uuid.UUID
		if err := env.srv.db.QueryRow(ctx, `INSERT INTO work (account_id, title, content_format, status, published_at)
			VALUES ($1, $2, $3, 'published', now()) RETURNING id`, a.ID, "复盘作品-"+format, format).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	insertMetric := func(workID uuid.UUID, comp *int, avgView *int, watch *int64, likes, comments int) {
		if _, err := env.srv.db.Exec(ctx, `INSERT INTO metric_snapshot
			(work_id, captured_at, source, day_offset, reads, likes, comments, completion_rate_bp, avg_view_duration_sec, watch_time_sec)
			VALUES ($1, $2, 'manual', 7, $3, $4, $5, $6, $7, $8)`,
			workID, time.Now(), likes*10, likes, comments, comp, avgView, watch); err != nil {
			t.Fatal(err)
		}
	}

	v1 := insertWork("short_video")
	v2 := insertWork("short_video")
	n1 := insertWork("image_note")
	comp1, comp2 := 4235, 3800
	avg1, avg2 := 36, 42
	watch1, watch2 := int64(12345), int64(20000)
	insertMetric(v1, &comp1, &avg1, &watch1, 100, 20)
	insertMetric(v2, &comp2, &avg2, &watch2, 80, 15)
	insertMetric(n1, nil, nil, nil, 200, 30)

	t.Cleanup(func() {
		env.srv.db.Exec(context.Background(), `DELETE FROM metric_snapshot WHERE work_id IN (SELECT id FROM work WHERE account_id=$1)`, a.ID)
		env.srv.db.Exec(context.Background(), `DELETE FROM work WHERE account_id=$1`, a.ID)
	})

	buckets, err := env.srv.videoReviewBuckets(ctx, workspaceID)
	if err != nil {
		t.Fatal(err)
	}

	var video, note *VideoReviewBucket
	for i := range buckets {
		if buckets[i].AccountID != a.ID {
			continue
		}
		switch buckets[i].ContentFormat {
		case "short_video":
			video = &buckets[i]
		case "image_note":
			note = &buckets[i]
		}
	}
	if video == nil {
		t.Fatal("short_video 分桶未生成")
	}
	if video.Works != 2 {
		t.Fatalf("视频桶作品数=%d, want 2", video.Works)
	}
	if video.AvgCompletionBP == nil || *video.AvgCompletionBP != 4018 {
		t.Fatalf("平均完播基点=%v, want 4018", video.AvgCompletionBP)
	}
	if video.AvgViewDurationSec == nil || *video.AvgViewDurationSec != 39 {
		t.Fatalf("平均观看时长=%v, want 39", video.AvgViewDurationSec)
	}
	if video.Interactions != 215 {
		t.Fatalf("互动量=%d, want 215", video.Interactions)
	}
	if video.WatchTimeSec != 32345 {
		t.Fatalf("观看总时长=%d, want 32345", video.WatchTimeSec)
	}
	if len(video.Samples) != 2 {
		t.Fatalf("样本数=%d, want 2", len(video.Samples))
	}
	if video.Samples[0].WorkID != v1 || video.Samples[0].Interactions != 120 {
		t.Fatalf("样本排序应为互动更高的 v1: %+v", video.Samples[0])
	}
	if note == nil {
		t.Fatal("image_note 分桶未生成")
	}
	if note.AvgCompletionBP != nil || note.AvgViewDurationSec != nil || note.WatchTimeSec != 0 {
		t.Fatalf("图文桶不应带视频指标: %+v", note)
	}
	if note.Interactions != 230 {
		t.Fatalf("图文桶互动量=%d, want 230", note.Interactions)
	}

	// 注册表口径：已注册视频形态族必须为 video，标签由注册表派生，不做平台字面量特判。
	if def, ok := platformfmt.Def("wechat_channels", "short_video"); !ok || def.Family != platformfmt.FamilyVideo {
		t.Fatalf("注册表视频形态口径异常: %+v", def)
	}
}

// 无指标作品不出桶：空聚合返回空列表，供前端显示「暂无」。
func TestVideoReviewEmptyBucket(t *testing.T) {
	ctx := context.Background()
	a := drAccount(t, "xhs", "复盘空数据夹具号")
	var workspaceID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, a.ID).Scan(&workspaceID); err != nil {
		t.Fatal(err)
	}
	var wid uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO work (account_id, title, content_format, status, published_at)
		VALUES ($1, '空数据作品', 'image_note', 'published', now()) RETURNING id`, a.ID).Scan(&wid); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		env.srv.db.Exec(context.Background(), `DELETE FROM work WHERE account_id=$1`, a.ID)
	})

	buckets, err := env.srv.videoReviewBuckets(ctx, workspaceID)
	if err != nil {
		t.Fatal(err)
	}
	for i := range buckets {
		if buckets[i].AccountID == a.ID {
			t.Fatal("无指标作品不应进入复盘分桶")
		}
	}
}
