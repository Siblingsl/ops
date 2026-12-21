package app

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// B-10 / UB-10-1（D-237 第一阶段）：受限例行任务 CRUD。
// 口径：仅只读 / 生成建议 / 待确认动作卡片；不做定时外部写入，不做无人值守发布。
// 路由注册方法 registerAgentRoutineRoutes 由 UINT-W4 接入 server.go 鉴权分组；
// 本文件不修改 agent_workbench.go / agent_run.go / agent_catalog.go 等共享文件。

const agentRoutineFeatureFlag = "agent_routines"

// agentRoutinesEnabled 判定例行任务功能是否开放。DB 特性表由 UINT-W4 登记该 flag；
// 进程 env OPS_AGENT_WORKBENCH_FEATURES 显式列出同样生效（单测与应急隔离兼容）。未登记前默认关。
func agentRoutinesEnabled(ctx context.Context) bool {
	if s := runtimeGatesServer.Load(); s != nil && s.agentWorkbenchFeatures(ctx)[agentRoutineFeatureFlag] {
		return true
	}
	for _, name := range strings.Split(os.Getenv(agentWorkbenchFeatureEnv), ",") {
		if strings.TrimSpace(name) == agentRoutineFeatureFlag {
			return true
		}
	}
	return false
}

func requireAgentRoutine(ctx context.Context) error {
	if agentRoutinesEnabled(ctx) {
		return nil
	}
	return apiErr(409, "agent_feature_unavailable", "例行任务功能尚未开放")
}

// agentRoutineTaskView 是 agent_routine_task 的只读投影（API 响应）。
type agentRoutineTaskView struct {
	ID              uuid.UUID       `json:"id"`
	WorkspaceID     uuid.UUID       `json:"-"`
	OwnerUserID     uuid.UUID       `json:"owner_user_id"`
	Name            string          `json:"name"`
	Instruction     string          `json:"instruction"`
	AllowedTools    []string        `json:"allowed_tools"`
	IntervalMinutes int             `json:"interval_minutes"`
	Timezone        string          `json:"timezone"`
	Enabled         bool            `json:"enabled"`
	Budget          json.RawMessage `json:"budget"`
	MaxDurationSec  *int            `json:"max_duration_sec,omitempty"`
	FailureCount    int             `json:"failure_count"`
	LastRunAt       *time.Time      `json:"last_run_at,omitempty"`
	NextDueAt       *time.Time      `json:"next_due_at,omitempty"`
	CreatedAt       time.Time       `json:"created_at"`
	UpdatedAt       time.Time       `json:"updated_at"`
}

// agentRoutineTaskRunView 是 agent_routine_task_run 的只读投影。
type agentRoutineTaskRunView struct {
	ID           uuid.UUID       `json:"id"`
	RoutineID    uuid.UUID       `json:"routine_id"`
	Trigger      string          `json:"trigger"`
	Status       string          `json:"status"`
	RunID        uuid.UUID       `json:"run_id"`
	Attempt      int             `json:"attempt"`
	DurationMs   *int            `json:"duration_ms,omitempty"`
	TokensUsed   *int            `json:"tokens_used,omitempty"`
	ErrorCode    string          `json:"error_code,omitempty"`
	ErrorMessage string          `json:"error_message,omitempty"`
	Summary      json.RawMessage `json:"summary"`
	Audit        json.RawMessage `json:"audit"`
	StartedAt    *time.Time      `json:"started_at,omitempty"`
	FinishedAt   *time.Time      `json:"finished_at,omitempty"`
	CreatedAt    time.Time       `json:"created_at"`
}

type agentRoutineTaskInput struct {
	Name            string          `json:"name"`
	Instruction     string          `json:"instruction"`
	AllowedTools    []string        `json:"allowed_tools"`
	IntervalMinutes *int            `json:"interval_minutes"`
	Timezone        string          `json:"timezone"`
	Enabled         *bool           `json:"enabled"`
	Budget          json.RawMessage `json:"budget"`
	MaxDurationSec  *int            `json:"max_duration_sec"`
}

// registerAgentRoutineRoutes 由 UINT-W4 在鉴权分组内调用，与既有 registerConversationShareRoutes 同构。
// W7 修复：B-10 受限例行任务使用独立命名空间 /agent/restricted-routines，避免覆盖 agent.go 中既有 routines 的 /agent/routines。
func (s *Server) registerAgentRoutineRoutes(r chi.Router) {
	r.Get("/agent/restricted-routines", s.h(s.listAgentRoutineTasks))
	r.Post("/agent/restricted-routines", s.h(s.createAgentRoutineTask))
	r.Get("/agent/restricted-routines/{id}", s.h(s.getAgentRoutineTask))
	r.Patch("/agent/restricted-routines/{id}", s.h(s.patchAgentRoutineTask))
	r.Delete("/agent/restricted-routines/{id}", s.h(s.deleteAgentRoutineTask))
	r.Get("/agent/restricted-routines/{id}/runs", s.h(s.listAgentRoutineTaskRuns))
	r.Get("/agent/restricted-routines/{id}/runs/{runId}", s.h(s.getAgentRoutineTaskRun))
	r.Post("/agent/restricted-routines/{id}/runs", s.h(s.startAgentRoutineTaskRun))
}

// agentRoutineMemberRole 重检目标用户在工作区的成员身份与角色；非 active 或非 owner/editor 视为无权。
func (s *Server) agentRoutineMemberRole(ctx context.Context, workspaceID, userID uuid.UUID) (role string, active bool, err error) {
	var status string
	err = s.db.QueryRow(ctx,
		`SELECT role, status FROM workspace_member WHERE workspace_id=$1 AND user_id=$2`,
		workspaceID, userID).Scan(&role, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return role, status == "active", nil
}

// agentRoutineTaskCanManage 写操作权限：必须是当前工作区 owner / editor；非本人一律 404，不泄露存在性。
func (s *Server) agentRoutineTaskCanManage(ctx context.Context, v *agentRoutineTaskView) error {
	id := ident(ctx)
	if id == nil {
		return errUnauthenticated
	}
	if v.OwnerUserID != id.UserID {
		return errNotFound
	}
	if id.Role != string(roleOwner) && id.Role != string(roleEditor) {
		return errNotFound
	}
	return nil
}

// getAgentRoutineTaskOwned 按 ID + 工作区取例行任务；不存在或跨工作区返回 404。
func (s *Server) getAgentRoutineTaskOwned(ctx context.Context, routineID uuid.UUID) (*agentRoutineTaskView, error) {
	id := ident(ctx)
	if id == nil {
		return nil, errUnauthenticated
	}
	v, err := s.scanAgentRoutineTask(ctx,
		`SELECT id, workspace_id, owner_user_id, name, instruction, allowed_tools, interval_minutes, timezone, enabled,
		        budget, max_duration_sec, failure_count, last_run_at, next_due_at, created_at, updated_at
		   FROM agent_routine_task
		  WHERE id=$1 AND workspace_id=$2`, routineID, id.WorkspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	return v, nil
}

func (s *Server) scanAgentRoutineTask(ctx context.Context, query string, args ...any) (*agentRoutineTaskView, error) {
	var v agentRoutineTaskView
	var allowed []string
	var budget []byte
	err := s.db.QueryRow(ctx, query, args...).Scan(
		&v.ID, &v.WorkspaceID, &v.OwnerUserID, &v.Name, &v.Instruction, &allowed, &v.IntervalMinutes, &v.Timezone, &v.Enabled,
		&budget, &v.MaxDurationSec, &v.FailureCount, &v.LastRunAt, &v.NextDueAt, &v.CreatedAt, &v.UpdatedAt)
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

func (s *Server) listAgentRoutineTasks(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentRoutine(ctx); err != nil {
		return err
	}
	id := ident(ctx)
	rows, err := s.db.Query(ctx,
		`SELECT id, workspace_id, owner_user_id, name, instruction, allowed_tools, interval_minutes, timezone, enabled,
		        budget, max_duration_sec, failure_count, last_run_at, next_due_at, created_at, updated_at
		   FROM agent_routine_task
		  WHERE workspace_id=$1 AND owner_user_id=$2
		  ORDER BY updated_at DESC`, id.WorkspaceID, id.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []agentRoutineTaskView{}
	for rows.Next() {
		v, err := s.scanAgentRoutineTaskRow(rows)
		if err != nil {
			return err
		}
		list = append(list, *v)
	}
	return ok(w, list)
}

// agentRoutineRowScanner 兼容 QueryRow 与 rows.Rows 的扫描接口。
type agentRoutineRowScanner interface {
	Scan(dest ...any) error
}

func (s *Server) scanAgentRoutineTaskRow(row agentRoutineRowScanner) (*agentRoutineTaskView, error) {
	var v agentRoutineTaskView
	var allowed []string
	var budget []byte
	if err := row.Scan(
		&v.ID, &v.WorkspaceID, &v.OwnerUserID, &v.Name, &v.Instruction, &allowed, &v.IntervalMinutes, &v.Timezone, &v.Enabled,
		&budget, &v.MaxDurationSec, &v.FailureCount, &v.LastRunAt, &v.NextDueAt, &v.CreatedAt, &v.UpdatedAt); err != nil {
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

func (s *Server) createAgentRoutineTask(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentRoutine(ctx); err != nil {
		return err
	}
	id := ident(ctx)
	if id == nil {
		return errUnauthenticated
	}
	var in agentRoutineTaskInput
	if err := decode(r, &in); err != nil {
		return err
	}
	name := strings.TrimSpace(in.Name)
	instruction := strings.TrimSpace(in.Instruction)
	if name == "" || len(name) > 100 {
		return validation("任务名称长度需在 1–100 字")
	}
	if instruction == "" || len(instruction) > 4000 {
		return validation("任务指令长度需在 1–4000 字")
	}
	interval := 15
	if in.IntervalMinutes != nil {
		interval = *in.IntervalMinutes
	}
	if interval < 15 || interval > 1440 {
		return validation("执行间隔需在 15–1440 分钟之间")
	}
	timezone := strings.TrimSpace(in.Timezone)
	if timezone == "" {
		timezone = "Asia/Shanghai"
	}
	if _, err := time.LoadLocation(timezone); err != nil {
		return validation("时区无效，请使用 IANA 时区名（如 Asia/Shanghai）")
	}
	allowed, err := validateAgentRoutineTools(in.AllowedTools)
	if err != nil {
		return err
	}
	budget, err := normalizeAgentRoutineBudget(in.Budget)
	if err != nil {
		return err
	}
	maxDuration := in.MaxDurationSec
	if maxDuration != nil && (*maxDuration < 1 || *maxDuration > 3600) {
		return validation("单次时长上限需在 1–3600 秒之间")
	}
	enabled := false
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	now := s.now()
	var routineID uuid.UUID
	err = s.db.QueryRow(ctx,
		`INSERT INTO agent_routine_task
		   (workspace_id, owner_user_id, name, instruction, allowed_tools, interval_minutes, timezone,
		    enabled, budget, max_duration_sec, next_due_at, created_at, updated_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(),now())
		 RETURNING id`,
		id.WorkspaceID, id.UserID, name, instruction, allowed, interval, timezone,
		enabled, budget, maxDuration, now.Add(time.Duration(interval)*time.Minute)).Scan(&routineID)
	if err != nil {
		return err
	}
	v, err := s.getAgentRoutineTaskOwned(ctx, routineID)
	if err != nil {
		return err
	}
	return ok(w, v)
}

func (s *Server) getAgentRoutineTask(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentRoutine(ctx); err != nil {
		return err
	}
	routineID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	v, err := s.getAgentRoutineTaskOwned(ctx, routineID)
	if err != nil {
		return err
	}
	if err := s.agentRoutineTaskCanManage(ctx, v); err != nil {
		return err
	}
	return ok(w, v)
}

func (s *Server) patchAgentRoutineTask(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentRoutine(ctx); err != nil {
		return err
	}
	routineID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	v, err := s.getAgentRoutineTaskOwned(ctx, routineID)
	if err != nil {
		return err
	}
	if err := s.agentRoutineTaskCanManage(ctx, v); err != nil {
		return err
	}
	var in agentRoutineTaskInput
	if err := decode(r, &in); err != nil {
		return err
	}

	name := v.Name
	if strings.TrimSpace(in.Name) != "" {
		name = strings.TrimSpace(in.Name)
		if len(name) > 100 {
			return validation("任务名称长度需在 1–100 字")
		}
	}
	instruction := v.Instruction
	if strings.TrimSpace(in.Instruction) != "" {
		instruction = strings.TrimSpace(in.Instruction)
		if len(instruction) > 4000 {
			return validation("任务指令长度需在 1–4000 字")
		}
	}
	interval := v.IntervalMinutes
	if in.IntervalMinutes != nil {
		interval = *in.IntervalMinutes
		if interval < 15 || interval > 1440 {
			return validation("执行间隔需在 15–1440 分钟之间")
		}
	}
	timezone := v.Timezone
	if strings.TrimSpace(in.Timezone) != "" {
		timezone = strings.TrimSpace(in.Timezone)
		if _, err := time.LoadLocation(timezone); err != nil {
			return validation("时区无效，请使用 IANA 时区名（如 Asia/Shanghai）")
		}
	}
	allowed := v.AllowedTools
	if in.AllowedTools != nil {
		allowed, err = validateAgentRoutineTools(in.AllowedTools)
		if err != nil {
			return err
		}
	}
	budget, err := normalizeAgentRoutineBudget(in.Budget)
	if err != nil {
		return err
	}
	maxDuration := v.MaxDurationSec
	if in.MaxDurationSec != nil {
		maxDuration = in.MaxDurationSec
		if *maxDuration < 1 || *maxDuration > 3600 {
			return validation("单次时长上限需在 1–3600 秒之间")
		}
	}
	enabled := v.Enabled
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	nextDue := v.NextDueAt
	if enabled && (nextDue == nil || nextDue.Before(s.now())) {
		nextDue = ptrTimeRoutine(s.now().Add(time.Duration(interval) * time.Minute))
	}
	if !enabled {
		nextDue = nil
	}

	_, err = s.db.Exec(ctx,
		`UPDATE agent_routine_task
		    SET name=$2, instruction=$3, allowed_tools=$4, interval_minutes=$5, timezone=$6,
		        enabled=$7, budget=$8, max_duration_sec=$9, next_due_at=$10, updated_at=now()
		  WHERE id=$1 AND workspace_id=$11`,
		routineID, name, instruction, allowed, interval, timezone,
		enabled, budget, maxDuration, nextDue, ident(ctx).WorkspaceID)
	if err != nil {
		return err
	}
	updated, err := s.getAgentRoutineTaskOwned(ctx, routineID)
	if err != nil {
		return err
	}
	return ok(w, updated)
}

func (s *Server) deleteAgentRoutineTask(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentRoutine(ctx); err != nil {
		return err
	}
	routineID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	v, err := s.getAgentRoutineTaskOwned(ctx, routineID)
	if err != nil {
		return err
	}
	if err := s.agentRoutineTaskCanManage(ctx, v); err != nil {
		return err
	}
	_, err = s.db.Exec(ctx,
		`DELETE FROM agent_routine_task WHERE id=$1 AND workspace_id=$2`,
		routineID, ident(ctx).WorkspaceID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true, "id": routineID.String()})
}

func (s *Server) listAgentRoutineTaskRuns(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentRoutine(ctx); err != nil {
		return err
	}
	routineID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	v, err := s.getAgentRoutineTaskOwned(ctx, routineID)
	if err != nil {
		return err
	}
	if err := s.agentRoutineTaskCanManage(ctx, v); err != nil {
		return err
	}
	rows, err := s.db.Query(ctx,
		`SELECT id, routine_id, trigger, status, run_id, attempt, duration_ms, tokens_used,
		        error_code, error_message, summary, audit, started_at, finished_at, created_at
		   FROM agent_routine_task_run
		  WHERE routine_id=$1
		  ORDER BY created_at DESC LIMIT 50`, routineID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []agentRoutineTaskRunView{}
	for rows.Next() {
		run, err := scanAgentRoutineTaskRun(rows)
		if err != nil {
			return err
		}
		list = append(list, *run)
	}
	return ok(w, list)
}

func (s *Server) getAgentRoutineTaskRun(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentRoutine(ctx); err != nil {
		return err
	}
	routineID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	runID, err := pathID(r, "runId")
	if err != nil {
		return err
	}
	v, err := s.getAgentRoutineTaskOwned(ctx, routineID)
	if err != nil {
		return err
	}
	if err := s.agentRoutineTaskCanManage(ctx, v); err != nil {
		return err
	}
	run, err := scanAgentRoutineTaskRun(s.db.QueryRow(ctx,
		`SELECT id, routine_id, trigger, status, run_id, attempt, duration_ms, tokens_used,
		        error_code, error_message, summary, audit, started_at, finished_at, created_at
		   FROM agent_routine_task_run
		  WHERE id=$1 AND routine_id=$2`, runID, routineID))
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	return ok(w, run)
}

// startAgentRoutineTaskRun 由用户手动触发一次例行任务；仍受只读/提案边界与预算、时长上限约束。
// 不提供批量执行入口；每次调用只针对单个任务。
func (s *Server) startAgentRoutineTaskRun(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentRoutine(ctx); err != nil {
		return err
	}
	routineID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	v, err := s.getAgentRoutineTaskOwned(ctx, routineID)
	if err != nil {
		return err
	}
	if err := s.agentRoutineTaskCanManage(ctx, v); err != nil {
		return err
	}
	runID, err := s.dispatchAgentRoutineTask(ctx, routineID, "manual")
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true, "routine_id": routineID.String(), "run_id": runID.String()})
}

func scanAgentRoutineTaskRun(row agentRoutineRowScanner) (*agentRoutineTaskRunView, error) {
	var run agentRoutineTaskRunView
	var summary, audit []byte
	if err := row.Scan(
		&run.ID, &run.RoutineID, &run.Trigger, &run.Status, &run.RunID, &run.Attempt, &run.DurationMs,
		&run.TokensUsed, &run.ErrorCode, &run.ErrorMessage, &summary, &audit, &run.StartedAt,
		&run.FinishedAt, &run.CreatedAt); err != nil {
		return nil, err
	}
	run.Summary = summary
	if len(run.Summary) == 0 {
		run.Summary = json.RawMessage(`{}`)
	}
	run.Audit = audit
	if len(run.Audit) == 0 {
		run.Audit = json.RawMessage(`{}`)
	}
	return &run, nil
}

// normalizeAgentRoutineBudget 校验预算 JSON 对象；tokens / calls 必须是非负整数。
func normalizeAgentRoutineBudget(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return json.RawMessage(`{}`), nil
	}
	var budget map[string]any
	if err := json.Unmarshal(raw, &budget); err != nil {
		return nil, validation("预算字段必须是 JSON 对象")
	}
	for _, key := range []string{"tokens", "calls"} {
		if v, ok := budget[key]; ok {
			switch n := v.(type) {
			case float64:
				if n < 0 || n != float64(int(n)) {
					return nil, validation("预算 " + key + " 必须是非负整数")
				}
				budget[key] = int(n)
			default:
				return nil, validation("预算 " + key + " 必须是非负整数")
			}
		}
	}
	out, _ := json.Marshal(budget)
	return out, nil
}

func ptrTimeRoutine(t time.Time) *time.Time { return &t }

// logAgentRoutineAudit 仅记录日志；结构化审计已落 run.audit。
func logAgentRoutineAudit(ctx context.Context, msg string, fields any) {
	slog.DebugContext(ctx, msg, "routine", fields)
}
