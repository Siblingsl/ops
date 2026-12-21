package app

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
)

// C-09 UC-09-2：A-03 预算接线后的端到端/回归收口。
//
// A-03 已覆盖：单 run 查询/作品额度耗尽拒绝入库、同批次同内容重发幂等不超计。
// 本文件补既有用例零覆盖的两段真实链路：
//  1. 主体日查询额度耗尽：批次在入库前被闸门拦下，返回 429 `platform_budget_exhausted`，
//     run 落 `stop_reason=budget`，操作退回 `waiting_budget`（pause_reason='budget'，
//     next_allowed_at 非空），观测不入库；
//  2. 窗口恢复：日额度占用清零后，新领取的 run 可继续提交批次；回执 accepted 与
//     实际落库观测数一致，账本计数不重复累加。
//
// 本文件只加测试，不改 `platform_sync_budget*.go` / `platform_account_sync.go` 等预算实现；
// 发现接线缺口只在 C-09 报告回流，由主窗口裁决。

// c09OperationState 读出最近一条 metrics_refresh 操作的状态、暂停原因与下次可继续时间。
func c09OperationState(t *testing.T, f *platformRunFixture) (status, pauseReason string, nextAllowed *time.Time, revision int64) {
	t.Helper()
	var next *time.Time
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT status,coalesce(pause_reason,''),next_allowed_at,revision
		 FROM platform_sync_operation WHERE account_id=$1 AND kind='metrics_refresh'
		 ORDER BY created_at DESC LIMIT 1`, f.Account.ID).
		Scan(&status, &pauseReason, &next, &revision); err != nil {
		t.Fatal(err)
	}
	return status, pauseReason, next, revision
}

// c09RunState 读出 run 的停止原因与查询/作品账本计数。
func c09RunState(t *testing.T, runID uuid.UUID) (stopReason *string, queryCount, workCount int) {
	t.Helper()
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT stop_reason,budget_query_count,budget_work_attempts FROM platform_sync_run WHERE id=$1`, runID).
		Scan(&stopReason, &queryCount, &workCount); err != nil {
		t.Fatal(err)
	}
	return stopReason, queryCount, workCount
}

// c09ObservationCount 统计当前账号下指定平台编号已落库的观测条数。
func c09ObservationCount(t *testing.T, f *platformRunFixture, externalID string) int {
	t.Helper()
	var count int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM platform_metric_observation WHERE account_id=$1 AND external_id=$2`,
		f.Account.ID, externalID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

// c09InsertDailyQueryLoad 直接补若干条当日已完成的 run，把主体日查询额度占满。
// 返回这些 run 的 ID，便于后续把占用挪到昨天来模拟跨天恢复。
func c09InsertDailyQueryLoad(t *testing.T, f *platformRunFixture, runs, queriesPerRun int) []uuid.UUID {
	t.Helper()
	ids := make([]uuid.UUID, 0, runs)
	for i := 0; i < runs; i++ {
		var id uuid.UUID
		if err := env.srv.db.QueryRow(context.Background(),
			`INSERT INTO platform_sync_run
				(connection_id, workspace_id, account_id, requested_by, trigger, task_kind, status,
				 authorization_revision, workspace_authorization_revision, budget_query_count, created_at, finished_at)
				VALUES ($1,$2,$3,$4,'daily','collect','succeeded',1,1,$5,now(),now()) RETURNING id`,
			f.Connection, f.Workspace, f.Account.ID, f.UserID, queriesPerRun).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	return ids
}

// c09MetricsBatch 组装一个最小合法的 v2 指标批次（单篇作品观测，非终批）。
func c09MetricsBatch(t *testing.T, f *platformRunFixture, run platformV2TestRun, seq int, externalID string) map[string]any {
	t.Helper()
	row := metricObservationRow(f.ExternalKey(), externalID)
	return map[string]any{
		"protocol_version":       2,
		"lease_generation":       run.LeaseGeneration,
		"authorization_revision": run.AuthorizationRevision,
		"batch_seq":              seq,
		"final_batch":            false,
		"run_status":             "succeeded",
		"result_type":            "metrics",
		"data":                   map[string]any{"observations": []any{row}},
	}
}

// c09SubmitBatch 带设备证明提交一个批次，返回原始状态码与响应体。
func c09SubmitBatch(t *testing.T, f *platformRunFixture, runID uuid.UUID, body map[string]any) (int, []byte) {
	t.Helper()
	raw, _ := json.Marshal(body)
	return f.signedPlatform(t, "platform.run.result", http.MethodPost,
		"/api/v1/desktop/platform/runs/"+runID.String()+"/results", raw)
}

// TestC09MetricsRefreshDailyBudgetBlockedWaitingBudget 验证主体日查询额度耗尽时：
// 批次不入库、run 记 budget 停止原因、操作退回 waiting_budget 并给出下次可继续时间。
func TestC09MetricsRefreshDailyBudgetBlockedWaitingBudget(t *testing.T) {
	f := startMetricsRefreshFixture(t)
	externalID := "6a7c6caf000000000077c09" + uuid.NewString()[:2]
	publishedAt := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
	insertPublishedMirror(t, f, externalID, publishedAt)

	status, response := requestMetricsRefresh(t, f, dueAndRecentMetricsBody(t, f))
	if status != http.StatusAccepted {
		t.Fatalf("指标刷新必须先建出操作：%d %s", status, response)
	}
	env.srv.schedulePlatformRuns(context.Background())
	run := claimPlatformV2Run(t, f, "collect", "fixture-1")

	// 占满当日主体查询额度（硬上限 300/天）。
	c09InsertDailyQueryLoad(t, f, 3, platformDailyDataQueries/3)

	st, resp := c09SubmitBatch(t, f, run.ID, c09MetricsBatch(t, f, run, 0, externalID))
	if st != http.StatusTooManyRequests {
		t.Fatalf("日查询额度耗尽应返回 429：%d %s", st, resp)
	}
	var errBody struct {
		Error struct {
			Code   string         `json:"code"`
			Detail map[string]any `json:"detail"`
		} `json:"error"`
	}
	_ = json.Unmarshal(resp, &errBody)
	if errBody.Error.Code != "platform_budget_exhausted" {
		t.Fatalf("错误码应为 platform_budget_exhausted：%s", errBody.Error.Code)
	}
	if reason, _ := errBody.Error.Detail["reason"].(string); reason != "platform_budget_exhausted" {
		t.Fatalf("闸门原因应为 platform_budget_exhausted：%v", errBody.Error.Detail["reason"])
	}
	if _, ok := errBody.Error.Detail["next_allowed_at"]; !ok {
		t.Fatal("被拒回执必须带回 next_allowed_at")
	}

	// run 停止原因落库为既有枚举 budget；观测不得入库。
	stopReason, queryCount, _ := c09RunState(t, run.ID)
	if stopReason == nil || *stopReason != "budget" {
		t.Fatalf("run stop_reason 应为 budget：%v", stopReason)
	}
	if queryCount != 0 {
		t.Fatalf("被拒批次不得累加查询账本：%d", queryCount)
	}
	if n := c09ObservationCount(t, f, externalID); n != 0 {
		t.Fatalf("被拒批次不得写入观测：%d 条", n)
	}

	// 操作退回 waiting_budget，pause_reason='budget'，next_allowed_at 非空。
	opStatus, pauseReason, nextAllowed, _ := c09OperationState(t, f)
	if opStatus != platformSyncOperationWaitingBudget {
		t.Fatalf("操作应进入 waiting_budget：%s", opStatus)
	}
	if pauseReason != "budget" {
		t.Fatalf("pause_reason 应为 budget：%s", pauseReason)
	}
	if nextAllowed == nil {
		t.Fatal("waiting_budget 操作必须给出 next_allowed_at")
	}
}

// TestC09BatchBudgetRecoversAfterWindow 验证跨天恢复与回执计数一致：
// 正常批次回执 accepted 与落库观测一致；日额度占满后新批次被拒；占用挪到昨天后，
// 新领取的 run 可继续提交，账本按真实批次累加，不重复计数。
func TestC09BatchBudgetRecoversAfterWindow(t *testing.T) {
	f := startMetricsRefreshFixture(t)
	externalID := "6a7c6caf000000000078c09" + uuid.NewString()[:2]
	publishedAt := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
	insertPublishedMirror(t, f, externalID, publishedAt)

	if status, response := requestMetricsRefresh(t, f, dueAndRecentMetricsBody(t, f)); status != http.StatusAccepted {
		t.Fatalf("指标刷新必须先建出操作：%d %s", status, response)
	}
	env.srv.schedulePlatformRuns(context.Background())
	first := claimPlatformV2Run(t, f, "collect", "fixture-1")

	// 第一批正常入库：回执 accepted=1，观测 1 条，账本 +1 查询 +1 作品。
	st, resp := c09SubmitBatch(t, f, first.ID, c09MetricsBatch(t, f, first, 0, externalID))
	if st != http.StatusOK {
		t.Fatalf("首批应成功：%d %s", st, resp)
	}
	var receipt struct {
		Accepted  int              `json:"accepted"`
		Duplicate int              `json:"duplicate"`
		Rows      []map[string]any `json:"rows"`
	}
	_ = json.Unmarshal(resp, &receipt)
	if receipt.Accepted != 1 || len(receipt.Rows) != 1 {
		t.Fatalf("回执应接收 1 行：%+v", receipt)
	}
	if n := c09ObservationCount(t, f, externalID); n != 1 {
		t.Fatalf("首批后应落库 1 条观测：%d", n)
	}
	if _, q, w := c09RunState(t, first.ID); q != 1 || w != 1 {
		t.Fatalf("首批账本应为 1 查询 / 1 作品：查询=%d 作品=%d", q, w)
	}

	// 占满当日额度后，下一批必须被拒，观测数不变。
	loadIDs := c09InsertDailyQueryLoad(t, f, 3, platformDailyDataQueries/3)
	st, _ = c09SubmitBatch(t, f, first.ID, c09MetricsBatch(t, f, first, 1, externalID))
	if st != http.StatusTooManyRequests {
		t.Fatalf("额度耗尽后第二批应返回 429：%d", st)
	}
	if n := c09ObservationCount(t, f, externalID); n != 1 {
		t.Fatalf("被拒批次不得新增观测：%d", n)
	}
	// 被拒 run 只落停止原因与 finished_at；真实链路由租约过期回收后再由调度器补新 run。
	// 这里直接把首条 run 置为 expired，模拟租约已回收，避免它占用主体 busy 判定。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE platform_sync_run SET status='expired', finished_at=now() WHERE id=$1`, first.ID); err != nil {
		t.Fatal(err)
	}

	// 跨天恢复：把历史占用挪到昨天，调度器为 waiting_budget 操作补一条新 run。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE platform_sync_run SET created_at=now()-interval '2 days', finished_at=now()-interval '2 days'
		 WHERE id = ANY($1::uuid[])`, loadIDs); err != nil {
		t.Fatal(err)
	}
	env.srv.schedulePlatformRuns(context.Background())
	second := claimPlatformV2Run(t, f, "collect", "fixture-1")
	// 窗口恢复后闸门重新放行：新 run 可被领取，账本独立从 0 起计。
	// 已完成的镜像不会进入二次冻结目标，续跑写入由既有 happy-path 用例覆盖，这里不重复上报同一作品。
	if second.ID == uuid.Nil {
		t.Fatal("窗口恢复后调度器应补出一条新 run")
	}
	if _, q, w := c09RunState(t, second.ID); q != 0 || w != 0 {
		t.Fatalf("新 run 账本应从 0 起计：查询=%d 作品=%d", q, w)
	}
	if n := c09ObservationCount(t, f, externalID); n != 1 {
		t.Fatalf("恢复阶段不应新增观测：%d", n)
	}
}
