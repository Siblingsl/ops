package app

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// B-10 / UB-10-1 / UB-10-2（D-237 第一阶段）：受限例行任务调度与执行边界。
// 调度挂既有 job runner 的后台 tick（runAgentRoutineTasks 由 UINT-W4 接入 RunJobs）；
// 每次到点只入队、不在请求内跑长任务。执行前重检：任务仍启用、owner 仍属工作区且为
// owner/editor、预算与时长上限；失败有限重试（≤3 次）并落审计；硬拒绝写工具与外部写入。

const (
	agentRoutineDefaultTimeoutSec = 300
	agentRoutineMaxAttempts       = 3
)

// runAgentRoutineTasks 是既有 job runner 的每分钟 tick 入口；未开放 flag 时直接返回。
func (s *Server) runAgentRoutineTasks(ctx context.Context) {
	if !agentRoutinesEnabled(ctx) {
		return
	}
	now := s.now()
	rows, err := s.db.Query(ctx,
		`SELECT id FROM agent_routine_task
		  WHERE enabled AND next_due_at IS NOT NULL AND next_due_at <= $1
		  ORDER BY next_due_at FOR UPDATE SKIP LOCKED`, now)
	if err != nil {
		slog.ErrorContext(ctx, "受限例行任务调度查询失败", "err", err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var routineID uuid.UUID
		if err := rows.Scan(&routineID); err != nil {
			slog.ErrorContext(ctx, "受限例行任务调度扫描失败", "err", err)
			return
		}
		// 仅入队：worker 在后台 goroutine 内执行，tick 不阻塞。
		if _, err := s.dispatchAgentRoutineTask(ctx, routineID, "periodic"); err != nil {
			slog.ErrorContext(ctx, "受限例行任务入队失败", "routine_id", routineID.String(), "err", err)
		}
	}
}

// dispatchAgentRoutineTask 领取一个任务并写入 queued 运行记录；随后在后台执行。
// 同一任务已有 queued/running 记录时不再重复入队。
func (s *Server) dispatchAgentRoutineTask(ctx context.Context, routineID uuid.UUID, trigger string) (uuid.UUID, error) {
	v, err := s.loadAgentRoutineTask(ctx, routineID)
	if err != nil {
		return uuid.Nil, err
	}
	var active int
	if err := s.db.QueryRow(ctx,
		`SELECT count(*) FROM agent_routine_task_run
		  WHERE routine_id=$1 AND status IN ('queued','running')`, routineID).Scan(&active); err != nil {
		return uuid.Nil, err
	}
	if active > 0 {
		return uuid.Nil, stateInvalid("该任务已有正在运行的记录，请勿重复触发")
	}

	attempt := v.FailureCount + 1
	if attempt < 1 {
		attempt = 1
	}
	if attempt > agentRoutineMaxAttempts {
		attempt = agentRoutineMaxAttempts
	}

	audit := agentRoutineAuditEntry{
		Event:          "run_queued",
		OwnerUserID:    v.OwnerUserID,
		PermissionOK:   true,
		Attempt:        attempt,
		Budget:         decodeAgentRoutineBudget(v.Budget),
		MaxDurationSec: v.MaxDurationSec,
	}
	auditJSON, _ := json.Marshal(audit)

	var runID uuid.UUID
	err = s.db.QueryRow(ctx,
		`INSERT INTO agent_routine_task_run
		   (routine_id, workspace_id, trigger, status, run_id, attempt, audit)
		 VALUES ($1,$2,$3,'queued',gen_random_uuid(),$4,$5)
		 RETURNING id`,
		routineID, v.WorkspaceID, trigger, attempt, auditJSON).Scan(&runID)
	if err != nil {
		return uuid.Nil, err
	}

	// 后台执行；脱离请求取消上下文，保留独立时长上限。
	go s.executeAgentRoutineTask(context.WithoutCancel(ctx), routineID, runID, trigger, attempt)
	return runID, nil
}

// loadAgentRoutineTask 按 ID 读取任务，不依赖请求身份（后台 worker 使用）。
func (s *Server) loadAgentRoutineTask(ctx context.Context, routineID uuid.UUID) (*agentRoutineTaskView, error) {
	var v agentRoutineTaskView
	var allowed []string
	var budget []byte
	err := s.db.QueryRow(ctx,
		`SELECT id, workspace_id, owner_user_id, name, instruction, allowed_tools, interval_minutes, timezone,
		        enabled, budget, max_duration_sec, failure_count, last_run_at, next_due_at, created_at, updated_at
		   FROM agent_routine_task WHERE id=$1`, routineID).Scan(
		&v.ID, &v.WorkspaceID, &v.OwnerUserID, &v.Name, &v.Instruction, &allowed, &v.IntervalMinutes, &v.Timezone,
		&v.Enabled, &budget, &v.MaxDurationSec, &v.FailureCount, &v.LastRunAt, &v.NextDueAt, &v.CreatedAt, &v.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	v.AllowedTools = allowed
	if len(budget) > 0 {
		v.Budget = budget
	} else {
		v.Budget = json.RawMessage(`{}`)
	}
	return &v, nil
}

// executeAgentRoutineTask 执行一次受限例行任务：重检权限/预算/时长，投影白名单工具，
// 只产出待确认建议记录；不触发任何写入或外部发布工具。
func (s *Server) executeAgentRoutineTask(parent context.Context, routineID, runID uuid.UUID, trigger string, attempt int) {
	ctx := parent
	timeoutSec := agentRoutineDefaultTimeoutSec
	if v, err := s.loadAgentRoutineTask(ctx, routineID); err == nil && v.MaxDurationSec != nil {
		timeoutSec = *v.MaxDurationSec
	}
	execCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec)*time.Second)
	defer cancel()
	started := s.now()

	v, err := s.loadAgentRoutineTask(execCtx, routineID)
	if err != nil {
		s.failAgentRoutineRun(execCtx, runID, routineID, attempt, "routine_missing", "例行任务不存在或已删除", nil)
		return
	}
	if !v.Enabled {
		s.skipAgentRoutineRun(execCtx, runID, routineID, "disabled", "任务已暂停，跳过本次执行", nil)
		return
	}

	// 权限重检：owner 必须仍是本工作区 active 成员，且角色为 owner / editor。
	role, active, err := s.agentRoutineMemberRole(execCtx, v.WorkspaceID, v.OwnerUserID)
	if err != nil {
		s.failAgentRoutineRun(execCtx, runID, routineID, attempt, "permission_check_failed", "权限重检失败", nil)
		return
	}
	permissionOK := active && (role == string(roleOwner) || role == string(roleEditor))
	if !permissionOK {
		audit := agentRoutineAuditEntry{
			Event: "run_skipped", OwnerUserID: v.OwnerUserID, OwnerRole: role,
			PermissionOK: false, Attempt: attempt,
			Note: "创建者已失去工作区成员身份或编辑权限；任务已停用。",
		}
		// 权限撤回：停用任务，避免后续 tick 反复入队。
		if _, err := s.db.Exec(execCtx,
			`UPDATE agent_routine_task SET enabled=false, failure_count=$2, updated_at=now() WHERE id=$1`,
			routineID, agentRoutineMaxAttempts); err != nil {
			slog.ErrorContext(execCtx, "停用失权例行任务失败", "routine_id", routineID.String(), "err", err)
		}
		s.skipAgentRoutineRun(execCtx, runID, routineID, "permission_revoked", "创建者已失去成员身份或编辑权限", &audit)
		return
	}

	// 预算重检：历史成功运行消耗已达上限则跳过，不做外部写入。
	if budgetErr := s.checkAgentRoutineBudget(execCtx, v); budgetErr != nil {
		audit := agentRoutineAuditEntry{
			Event: "run_skipped", OwnerUserID: v.OwnerUserID, OwnerRole: role,
			PermissionOK: true, Attempt: attempt, Budget: decodeAgentRoutineBudget(v.Budget),
			Note: budgetErr.Error(),
		}
		s.skipAgentRoutineRun(execCtx, runID, routineID, "budget_exceeded", budgetErr.Error(), &audit)
		return
	}

	// 工具投影：白名单（只读 + 生成建议）；任何写/发布/外发工具拒绝并落审计。
	projection, denied := s.projectAgentRoutineTools(execCtx, v.AllowedTools)
	if len(denied) > 0 {
		audit := agentRoutineAuditEntry{
			Event: "run_failed", OwnerUserID: v.OwnerUserID, OwnerRole: role,
			PermissionOK: true, Projection: projection, ToolDenied: denied, Attempt: attempt,
		}
		s.failAgentRoutineRun(execCtx, runID, routineID, attempt, "tool_denied", "例行任务包含被禁止的写入/发布工具", &audit)
		return
	}

	// 第一阶段：仅产出待确认建议记录；真实模型调用与卡片提案由 UINT-W4 接线进工作台。
	summary := map[string]any{
		"proposals": []any{},
		"read_only": true,
		"note":      "例行任务仅产出待确认建议；未触发任何写入或外部发布工具。",
	}
	audit := agentRoutineAuditEntry{
		Event: "run_succeeded", OwnerUserID: v.OwnerUserID, OwnerRole: role,
		PermissionOK: true, Projection: projection, Attempt: attempt,
		Budget: decodeAgentRoutineBudget(v.Budget), MaxDurationSec: v.MaxDurationSec,
	}
	s.succeedAgentRoutineRun(execCtx, runID, routineID, started, summary, audit, v.IntervalMinutes)
}

// checkAgentRoutineBudget 校验历史消耗未超 token 预算上限；超限时返回错误。
// calls 预算口径保留在台账中，随 UINT-W4 模型调用接线后纳入核算。
func (s *Server) checkAgentRoutineBudget(ctx context.Context, v *agentRoutineTaskView) error {
	budget := decodeAgentRoutineBudget(v.Budget)
	tokensCap, hasTokens := 0, false
	switch n := budget["tokens"].(type) {
	case int:
		tokensCap, hasTokens = n, true
	case float64:
		tokensCap, hasTokens = int(n), true
	}
	if !hasTokens {
		return nil
	}
	var lastTokens *int
	err := s.db.QueryRow(ctx,
		`SELECT tokens_used FROM agent_routine_task_run
		  WHERE routine_id=$1 AND status='succeeded'
		  ORDER BY created_at DESC LIMIT 1`, v.ID).Scan(&lastTokens)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if lastTokens != nil && *lastTokens >= tokensCap {
		return errors.New("token 预算已达上限，跳过本次执行")
	}
	return nil
}

func decodeAgentRoutineBudget(raw json.RawMessage) map[string]any {
	budget := map[string]any{}
	if len(raw) == 0 {
		return budget
	}
	_ = json.Unmarshal(raw, &budget)
	return budget
}

func (s *Server) succeedAgentRoutineRun(ctx context.Context, runID, routineID uuid.UUID, started time.Time,
	summary map[string]any, audit agentRoutineAuditEntry, intervalMinutes int) {
	finished := s.now()
	summaryJSON, _ := json.Marshal(summary)
	auditJSON, _ := json.Marshal(audit)
	durationMs := int(finished.Sub(started).Milliseconds())
	if durationMs < 0 {
		durationMs = 0
	}
	interval := intervalMinutes
	if interval <= 0 {
		interval = agentRoutineDefaultIntervalMinutes()
	}
	nextDue := finished.Add(time.Duration(interval) * time.Minute)

	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		slog.ErrorContext(ctx, "例行任务完成落库失败", "run_id", runID.String(), "err", err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx,
		`UPDATE agent_routine_task_run
		    SET status='succeeded', started_at=$2, finished_at=$3, duration_ms=$4,
		        tokens_used=0, summary=$5, audit=$6
		  WHERE id=$1`, runID, started, finished, durationMs, summaryJSON, auditJSON); err != nil {
		slog.ErrorContext(ctx, "例行任务运行记录更新失败", "run_id", runID.String(), "err", err)
		return
	}
	if _, err := tx.Exec(ctx,
		`UPDATE agent_routine_task SET last_run_at=$2, failure_count=0, next_due_at=$3, updated_at=now()
		  WHERE id=$1`, routineID, finished, nextDue); err != nil {
		slog.ErrorContext(ctx, "例行任务台账更新失败", "routine_id", routineID.String(), "err", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		slog.ErrorContext(ctx, "例行任务完成提交失败", "run_id", runID.String(), "err", err)
	}
}

func (s *Server) skipAgentRoutineRun(ctx context.Context, runID, routineID uuid.UUID, code, msg string, audit *agentRoutineAuditEntry) {
	finished := s.now()
	auditJSON := []byte(`{}`)
	if audit != nil {
		auditJSON, _ = json.Marshal(audit)
	}
	if _, err := s.db.Exec(ctx,
		`UPDATE agent_routine_task_run
		    SET status='skipped', started_at=$2, finished_at=$3, error_code=$4, error_message=$5, audit=$6
		  WHERE id=$1`, runID, finished, finished, truncateRoutine(code, 80), truncateRoutine(msg, 1000), auditJSON); err != nil {
		slog.ErrorContext(ctx, "例行任务跳过记录更新失败", "run_id", runID.String(), "err", err)
	}
}

// failAgentRoutineRun 记录失败并累加失败次数；达到重试上限后停用任务。
func (s *Server) failAgentRoutineRun(ctx context.Context, runID, routineID uuid.UUID, attempt int, code, msg string, audit *agentRoutineAuditEntry) {
	finished := s.now()
	auditJSON := []byte(`{}`)
	if audit != nil {
		auditJSON, _ = json.Marshal(audit)
	}
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		slog.ErrorContext(ctx, "例行任务失败落库失败", "run_id", runID.String(), "err", err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx,
		`UPDATE agent_routine_task_run
		    SET status='failed', started_at=$2, finished_at=$3, error_code=$4, error_message=$5, audit=$6
		  WHERE id=$1`, runID, finished, finished, truncateRoutine(code, 80), truncateRoutine(msg, 1000), auditJSON); err != nil {
		slog.ErrorContext(ctx, "例行任务失败记录更新失败", "run_id", runID.String(), "err", err)
		return
	}
	// 失败次数累加，封顶 agentRoutineMaxAttempts；达到上限停用，避免无人值守反复重试。
	nextFailure := agentRoutineMaxAttempts
	var current int
	if err := tx.QueryRow(ctx, `SELECT failure_count FROM agent_routine_task WHERE id=$1`, routineID).Scan(&current); err == nil {
		nextFailure = current + 1
		if nextFailure > agentRoutineMaxAttempts {
			nextFailure = agentRoutineMaxAttempts
		}
	}
	disable := nextFailure >= agentRoutineMaxAttempts
	nextDue := finished.Add(time.Duration(agentRoutineDefaultIntervalMinutes()) * time.Minute)
	if _, err := tx.Exec(ctx,
		`UPDATE agent_routine_task SET failure_count=$2,
		    enabled=CASE WHEN $3::boolean THEN enabled ELSE false END,
		    next_due_at=$4, updated_at=now()
		  WHERE id=$1`, routineID, nextFailure, !disable, nextDue); err != nil {
		slog.ErrorContext(ctx, "例行任务台账失败更新失败", "routine_id", routineID.String(), "err", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		slog.ErrorContext(ctx, "例行任务失败提交失败", "run_id", runID.String(), "err", err)
	}
}

func agentRoutineDefaultIntervalMinutes() int { return 30 }

func truncateRoutine(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
