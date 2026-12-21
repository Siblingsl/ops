package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	platformDailyRunsPerSubject       = 3
	platformDailyWorkAttempts         = 60
	platformDailyDataQueries          = 300
	platformQueryPacing               = 5 * time.Second
	platformRunStaticRequests         = 500
	platformRunStaticBytes      int64 = 50 << 20
	// 单 run 闸门：一次采集运行最多读取的查询数与作品尝试数（20 文档 §13.3）。
	platformRunDataQueriesPerRun  = 100
	platformRunWorkAttemptsPerRun = 20
)

type platformBudgetDecision struct {
	Allowed       bool       `json:"allowed"`
	Reason        string     `json:"reason,omitempty"`
	NextAllowedAt *time.Time `json:"next_allowed_at,omitempty"`
}

type platformHeartbeatBudgetRequest struct {
	Kind        string `json:"kind"`
	WorkAttempt bool   `json:"work_attempt,omitempty"`
	Requests    int    `json:"requests,omitempty"`
	Bytes       int64  `json:"bytes,omitempty"`
}

func (s *Server) reservePlatformBudget(ctx context.Context, runID, deviceID uuid.UUID, generation int64, request platformHeartbeatBudgetRequest) (platformBudgetDecision, error) {
	if request.Kind != "data_query" && request.Kind != "static_resource" {
		return platformBudgetDecision{}, validation("预算请求类型无效")
	}
	if request.Kind == "data_query" && (request.Requests != 0 || request.Bytes != 0) {
		return platformBudgetDecision{}, validation("data_query 不接受静态资源计数")
	}
	if request.Kind == "static_resource" && (request.WorkAttempt || request.Requests <= 0 || request.Bytes < 0) {
		return platformBudgetDecision{}, validation("static_resource 计数无效")
	}
	decision := platformBudgetDecision{}
	err := s.withTx(ctx, func(tx pgx.Tx) error {
		var err error
		decision, err = s.reservePlatformRunQuery(ctx, tx, runID, deviceID, generation,
			request.WorkAttempt, request.Requests, request.Bytes, s.now())
		return err
	})
	return decision, err
}

func platformSubjectLock(ctx context.Context, tx pgx.Tx, platform, externalAccountKey string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,
		"platform-subject:"+platform+":"+externalAccountKey)
	return err
}

func (s *Server) platformSubjectDailyUsage(ctx context.Context, tx pgx.Tx, platform, externalAccountKey string, now time.Time) (runs, queries, workAttempts int, err error) {
	start := platformBudgetDayStart(now)
	err = tx.QueryRow(ctx, `SELECT count(*)::int,coalesce(sum(r.budget_query_count),0)::int,
		coalesce(sum(r.budget_work_attempts),0)::int
		FROM platform_sync_run r JOIN platform_connection c ON c.id=r.connection_id
		WHERE c.platform=$1 AND c.external_account_key=$2 AND r.created_at >= $3`,
		platform, externalAccountKey, start).Scan(&runs, &queries, &workAttempts)
	return
}

func platformBudgetDayStart(now time.Time) time.Time {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		loc = time.FixedZone("CST", 8*60*60)
	}
	local := now.In(loc)
	return time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
}

func platformBudgetNextWindow(now time.Time) time.Time {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		loc = time.FixedZone("CST", 8*60*60)
	}
	local := now.In(loc)
	today := time.Date(local.Year(), local.Month(), local.Day(), platformDailyWindowStart, 0, 0, 0, loc)
	if local.Before(today) {
		return today
	}
	return today.AddDate(0, 0, 1)
}

// platformCanReserveRun 是建单前的 run 数闸门：每主体（platform +
// external_account_key）每天的 run 数上限，取 `min(硬常量, 工作区策略)`。
//
// 查询/作品闸门由 `reservePlatformCollectionBatchTx` 在批次入库前把关；
// 静态资源闸门仍走心跳 `reservePlatformBudget`。
func (s *Server) platformCanReserveRun(ctx context.Context, tx pgx.Tx, workspaceID uuid.UUID, platform, externalAccountKey string, now time.Time) (bool, time.Time, error) {
	var dailyRunLimit int
	if err := tx.QueryRow(ctx, `SELECT daily_run_limit FROM platform_collection_policy WHERE workspace_id=$1`, workspaceID).Scan(&dailyRunLimit); err != nil {
		return false, time.Time{}, err
	}
	if !platformWithinDailyWindow(now, s.loc) {
		return false, platformBudgetNextWindow(now), nil
	}
	runs, _, _, err := s.platformSubjectDailyUsage(ctx, tx, platform, externalAccountKey, now)
	if err != nil {
		return false, time.Time{}, err
	}
	if runs >= minInt(platformDailyRunsPerSubject, dailyRunLimit) {
		return false, platformBudgetNextWindow(now), nil
	}
	return true, time.Time{}, nil
}

// reservePlatformRunQuery 是心跳预算申请（20 文档 §13.3）。
//
// 查询/作品闸门有两条生效路径：
//  1. 心跳 `budget_request`（本函数 ← reservePlatformBudget ← 心跳 handler，
//     被 `in.BudgetRequest != nil` 门控）；
//  2. 结果批次入库前的 `reservePlatformCollectionBatchTx`（服务端在观测写入前
//     申请额度，不依赖客户端是否上报 budget_request）。
//
// 静态资源闸门（500 请求 / 50MB）仍只由心跳路径申请；采集观测链路不计静态资源。
// 日查询/作品账本按主体真实累加，不再由建 run 时预扣。
func (s *Server) reservePlatformRunQuery(ctx context.Context, tx pgx.Tx, runID, deviceID uuid.UUID, generation int64,
	workAttempt bool, staticRequests int, staticBytes int64, now time.Time) (platformBudgetDecision, error) {
	decision := platformBudgetDecision{Allowed: false}
	var platform, externalAccountKey, status string
	var workspaceID uuid.UUID
	var operationID uuid.UUID
	var currentGeneration int64
	var queryCount, workCount, staticCount int
	var staticBytesUsed int64
	var lastQuery *time.Time
	if err := tx.QueryRow(ctx, `SELECT c.platform,c.external_account_key,r.status,r.operation_id,c.workspace_id,
		r.lease_generation,r.budget_query_count,r.budget_work_attempts,
		r.budget_static_requests,r.budget_static_bytes,r.last_data_query_at
		FROM platform_sync_run r JOIN platform_connection c ON c.id=r.connection_id
		WHERE r.id=$1 AND r.workspace_id=$2 AND c.user_id=$3 AND c.device_id=$4 FOR UPDATE OF r`,
		runID, ident(ctx).WorkspaceID, ident(ctx).UserID, deviceID).Scan(
		&platform, &externalAccountKey, &status, &operationID, &workspaceID, &currentGeneration, &queryCount, &workCount,
		&staticCount, &staticBytesUsed, &lastQuery); err != nil {
		return decision, err
	}
	if generation != currentGeneration || (status != platformRunStatusLeased && status != platformRunStatusRunning) {
		return decision, apiErr(409, "platform_lease_stale", "该任务已结束或已由新执行替代")
	}
	if err := platformSubjectLock(ctx, tx, platform, externalAccountKey); err != nil {
		return decision, err
	}
	if !platformWithinDailyWindow(now, s.loc) {
		next := platformBudgetNextWindow(now)
		decision.Reason = "daily_window"
		decision.NextAllowedAt = &next
		return decision, nil
	}
	if staticRequests > 0 || staticBytes > 0 {
		if staticRequests < 0 || staticBytes < 0 || staticCount+staticRequests > platformRunStaticRequests || staticBytesUsed+staticBytes > platformRunStaticBytes {
			decision.Reason = "static_resource_budget_exhausted"
			return decision, nil
		}
		if _, err := tx.Exec(ctx, `UPDATE platform_sync_run SET budget_static_requests=budget_static_requests+$2,
			budget_static_bytes=budget_static_bytes+$3 WHERE id=$1`, runID, staticRequests, staticBytes); err != nil {
			return decision, err
		}
		decision.Allowed = true
		return decision, nil
	}
	if workAttempt && workCount >= platformRunWorkAttemptsPerRun {
		decision.Reason = "run_work_budget_exhausted"
		return decision, nil
	}
	if queryCount >= platformRunDataQueriesPerRun {
		decision.Reason = "run_query_budget_exhausted"
		return decision, nil
	}
	if lastQuery != nil && now.Before(lastQuery.Add(platformQueryPacing)) {
		next := lastQuery.Add(platformQueryPacing)
		decision.Reason = "query_pacing"
		decision.NextAllowedAt = &next
		return decision, nil
	}
	_, dailyQueries, dailyWorks, err := s.platformSubjectDailyUsage(ctx, tx, platform, externalAccountKey, now)
	if err != nil {
		return decision, err
	}
	var dailyWorkLimit int
	if err := tx.QueryRow(ctx, `SELECT daily_work_limit FROM platform_collection_policy WHERE workspace_id=$1`, workspaceID).Scan(&dailyWorkLimit); err != nil {
		return decision, err
	}
	if dailyQueries >= platformDailyDataQueries || (workAttempt && dailyWorks >= minInt(platformDailyWorkAttempts, dailyWorkLimit)) {
		next := platformBudgetNextWindow(now)
		decision.Reason = "platform_budget_exhausted"
		decision.NextAllowedAt = &next
		if operationID != uuid.Nil {
			_, err = tx.Exec(ctx, `UPDATE platform_sync_operation SET status='waiting_budget',next_allowed_at=$2,
				pause_reason='budget',revision=revision+1,updated_at=$3 WHERE id=$1 AND status IN ('queued','running')`, operationID, next, now)
		}
		return decision, err
	}
	_, err = tx.Exec(ctx, `UPDATE platform_sync_run SET budget_query_count=budget_query_count+1,
		budget_work_attempts=budget_work_attempts+CASE WHEN $2 THEN 1 ELSE 0 END,last_data_query_at=$3 WHERE id=$1`,
		runID, workAttempt, now)
	if err != nil {
		return decision, err
	}
	decision.Allowed = true
	return decision, nil
}

// reservePlatformCollectionBatchTx 在结果批次入库前申请本 run 的查询/作品额度。
//
// 与心跳预算共用同一套闸门与账本：chargeQuery=true 的批次（作品目录/内容/指标页与
// v1 观测）计一次查询并受 5 秒节奏约束；workRows 为该批次去重后计入的作品观测数。
// 账号快照是账号级回读，不计查询页、不占作品额度。被拒时不写入任何观测；超限原因
// 沿用既有 stop_reason 枚举（budget）与 operation 的 waiting_budget /
// pause_reason='budget' 字段，不新增表结构。
//
// 闸门顺序：租约/身份 → 读取窗口 → 单 run 作品上限 → 单 run 查询上限 → 查询节奏 →
// 按主体日查询/作品上限。任一不满足即返回既有停止原因，不放行下一页。
func (s *Server) reservePlatformCollectionBatchTx(ctx context.Context, tx pgx.Tx,
	runID, deviceID uuid.UUID, generation int64, workRows int, chargeQuery bool) (platformBudgetDecision, error) {
	decision := platformBudgetDecision{Allowed: false}
	var platform, externalAccountKey, status string
	var workspaceID uuid.UUID
	var currentGeneration int64
	var queryCount, workCount int
	var lastQuery *time.Time
	if err := tx.QueryRow(ctx, `SELECT c.platform,c.external_account_key,r.status,c.workspace_id,
		r.lease_generation,r.budget_query_count,r.budget_work_attempts,r.last_data_query_at
		FROM platform_sync_run r JOIN platform_connection c ON c.id=r.connection_id
		WHERE r.id=$1 AND r.workspace_id=$2 AND c.user_id=$3 AND c.device_id=$4 FOR UPDATE OF r`,
		runID, ident(ctx).WorkspaceID, ident(ctx).UserID, deviceID).Scan(
		&platform, &externalAccountKey, &status, &workspaceID, &currentGeneration,
		&queryCount, &workCount, &lastQuery); err != nil {
		return decision, err
	}
	if generation != currentGeneration || (status != platformRunStatusLeased && status != platformRunStatusRunning) {
		return decision, apiErr(409, "platform_lease_stale", "该任务已结束或已由新执行替代")
	}
	if err := platformSubjectLock(ctx, tx, platform, externalAccountKey); err != nil {
		return decision, err
	}
	now := s.now()
	if !platformWithinDailyWindow(now, s.loc) {
		next := platformBudgetNextWindow(now)
		decision.Reason = "daily_window"
		decision.NextAllowedAt = &next
		return decision, nil
	}
	if workRows > 0 && workCount+workRows > platformRunWorkAttemptsPerRun {
		decision.Reason = "run_work_budget_exhausted"
		return decision, nil
	}
	if chargeQuery && queryCount >= platformRunDataQueriesPerRun {
		decision.Reason = "run_query_budget_exhausted"
		return decision, nil
	}
	if chargeQuery && lastQuery != nil && now.Before(lastQuery.Add(platformQueryPacing)) {
		next := lastQuery.Add(platformQueryPacing)
		decision.Reason = "query_pacing"
		decision.NextAllowedAt = &next
		return decision, nil
	}
	_, dailyQueries, dailyWorks, err := s.platformSubjectDailyUsage(ctx, tx, platform, externalAccountKey, now)
	if err != nil {
		return decision, err
	}
	var dailyWorkLimit int
	if err := tx.QueryRow(ctx, `SELECT daily_work_limit FROM platform_collection_policy WHERE workspace_id=$1`,
		workspaceID).Scan(&dailyWorkLimit); err != nil {
		return decision, err
	}
	if (chargeQuery && dailyQueries >= platformDailyDataQueries) ||
		(workRows > 0 && dailyWorks+workRows >= minInt(platformDailyWorkAttempts, dailyWorkLimit)) {
		next := platformBudgetNextWindow(now)
		decision.Reason = "platform_budget_exhausted"
		decision.NextAllowedAt = &next
		return decision, nil
	}
	queryDelta := 0
	if chargeQuery {
		queryDelta = 1
	}
	if _, err := tx.Exec(ctx, `UPDATE platform_sync_run SET budget_query_count=budget_query_count+$2,
		budget_work_attempts=budget_work_attempts+$3,
		last_data_query_at=CASE WHEN $2=1 THEN $4 ELSE last_data_query_at END WHERE id=$1`,
		runID, queryDelta, workRows, now); err != nil {
		return decision, err
	}
	decision.Allowed = true
	return decision, nil
}

// platformBudgetStopReason 把预算闸门原因映射到 `platform_sync_run.stop_reason`
// 登记枚举；节奏/窗口类原因不构成预算耗尽，保持空值，原值留在 counters.stop_reason_raw。
func platformBudgetStopReason(reason string) *string {
	switch reason {
	case "run_query_budget_exhausted", "run_work_budget_exhausted", "platform_budget_exhausted":
		v := "budget"
		return &v
	}
	return nil
}

// platformBatchWorkRows 统计一个批次去重前将计入的作品观测数。重复行（同外部编号
// 重发）在入库路径内仍会被标 duplicate，不重复消耗作品额度；批次重试（同批次号
// + 同 body 哈希）在入库前幂等返回，不进入本统计。
func platformBatchWorkRows(batch platformResultBatch) int {
	if batch.ProtocolVersion == 1 {
		n := 0
		for _, row := range batch.Observations {
			if row.Scope == observationScopeWork {
				n++
			}
		}
		return n
	}
	switch batch.ResultType {
	case "work_catalog", "work_content":
		var payload struct {
			Items []json.RawMessage `json:"items"`
		}
		if json.Unmarshal(batch.Data, &payload) == nil {
			return len(payload.Items)
		}
	case "metrics":
		var payload struct {
			Observations []platformResultRow `json:"observations"`
		}
		if json.Unmarshal(batch.Data, &payload) == nil {
			n := 0
			for _, row := range payload.Observations {
				if row.Scope == observationScopeWork {
					n++
				}
			}
			return n
		}
	}
	return 0
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
