package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// B-10 / UB-10-4：受限例行任务守卫测试。
// 红线：例行任务上下文只允许只读 + 提案工具；写/发布/外发工具一律拒绝并落审计；
// flag 关闭时路由 409；跨工作区 / 非 owner 404；预算与时长上限；失败有限重试。
// 路由挂载由 UINT-W4 在鉴权分组内调用 registerAgentRoutineRoutes；这里直接调用 handler + ctxMember 注入。

func (env *testEnv) callRoutine(t *testing.T, h handlerFunc, id *identity, method, path string, body any, params map[string]string) shareCall {
	t.Helper()
	var rdr *http.Request
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = httptest.NewRequest(method, path, bytes.NewReader(b))
	} else {
		rdr = httptest.NewRequest(method, path, nil)
	}
	routeCtx := chi.NewRouteContext()
	for k, v := range params {
		routeCtx.URLParams.Add(k, v)
	}
	rdr = rdr.WithContext(context.WithValue(rdr.Context(), chi.RouteCtxKey, routeCtx))
	rdr = rdr.WithContext(context.WithValue(rdr.Context(), ctxMember, id))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, rdr)
	return shareCall{status: rr.Code, body: rr.Body.Bytes()}
}

// TestAgentRoutineFeatureFlagOff：flag 默认关时，例行任务入口一律 409，不泄露存在性。
func TestAgentRoutineFeatureFlagOff(t *testing.T) {
	owner := ownerIdentity(t)

	list := env.callRoutine(t, env.srv.listAgentRoutineTasks, owner, "GET", "/api/v1/agent/restricted-routines", nil, nil)
	assertShareErr(t, list, "agent_feature_unavailable")

	create := env.callRoutine(t, env.srv.createAgentRoutineTask, owner, "POST", "/api/v1/agent/restricted-routines",
		validRoutineInput(), nil)
	assertShareErr(t, create, "agent_feature_unavailable")

	fakeID := uuid.NewString()
	get := env.callRoutine(t, env.srv.getAgentRoutineTask, owner, "GET", "/api/v1/agent/restricted-routines/"+fakeID,
		nil, map[string]string{"id": fakeID})
	assertShareErr(t, get, "agent_feature_unavailable")

	runs := env.callRoutine(t, env.srv.listAgentRoutineTaskRuns, owner, "GET",
		"/api/v1/agent/restricted-routines/"+fakeID+"/runs", nil, map[string]string{"id": fakeID})
	assertShareErr(t, runs, "agent_feature_unavailable")
}

// TestAgentRoutineRejectsMutatingTools：写/发布/外发工具不得进入 allowed_tools；投影硬拒绝。
func TestAgentRoutineRejectsMutatingTools(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentRoutineFeatureFlag)
	owner := ownerIdentity(t)

	// 登记阶段：混入写工具必须被校验拒绝。
	in := validRoutineInput()
	in.AllowedTools = []string{"global_search", "wechat__push"}
	create := env.callRoutine(t, env.srv.createAgentRoutineTask, owner, "POST", "/api/v1/agent/restricted-routines", in, nil)
	if create.status == http.StatusOK {
		t.Fatalf("写工具必须被拒绝，got 200: %s", create.body)
	}
	var ae apiError
	_ = json.Unmarshal(create.body, &ae)
	if ae.Error.Code != "validation_failed" {
		t.Fatalf("want validation_failed, got %s: %s", ae.Error.Code, create.body)
	}

	// 投影阶段：R/G 保留；W/H/X 与未知工具拒绝并落 tool_denied 审计。
	projection, denied := env.srv.projectAgentRoutineTools(context.Background(),
		[]string{"global_search", "outline__generate", "wechat__push", "sections__create", "unknown__routine_tool"})
	allowed := map[string]bool{}
	for _, ref := range projection {
		allowed[ref.Name] = true
		if ref.Kind != string(toolR) && ref.Kind != string(toolG) {
			t.Fatalf("投影出现非只读/生成建议工具：%s kind=%s", ref.Name, ref.Kind)
		}
	}
	if !allowed["global_search"] || !allowed["outline__generate"] {
		t.Fatalf("只读/生成建议工具应保留，projection=%+v", projection)
	}
	if len(allowed) != 2 {
		t.Fatalf("投影只应含 R/G 工具，got=%+v", projection)
	}
	deniedReasons := map[string]string{}
	for _, d := range denied {
		deniedReasons[d.Tool] = d.Reason
	}
	if deniedReasons["wechat__push"] != "mutating_tool" {
		t.Fatalf("发布工具应被标记 mutating_tool，denied=%+v", denied)
	}
	if deniedReasons["sections__create"] != "mutating_tool" {
		t.Fatalf("写入工具应被标记 mutating_tool，denied=%+v", denied)
	}
	if deniedReasons["unknown__routine_tool"] != "unknown_tool" {
		t.Fatalf("未知工具应被标记 unknown_tool，denied=%+v", denied)
	}
}

// TestAgentRoutinePermissionIsolation：非 owner（editor/viewer）一律 404，不泄露任务存在性。
func TestAgentRoutinePermissionIsolation(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentRoutineFeatureFlag)
	owner := ownerIdentity(t)
	editor, _ := seedWorkspaceMember(t, "editor")
	viewer, _ := seedWorkspaceMember(t, "viewer")

	create := env.callRoutine(t, env.srv.createAgentRoutineTask, owner, "POST", "/api/v1/agent/restricted-routines", validRoutineInput(), nil)
	if create.status != http.StatusOK {
		t.Fatalf("owner 创建例行任务失败：%d %s", create.status, create.body)
	}
	var created agentRoutineTaskView
	if err := json.Unmarshal(create.body, &created); err != nil {
		t.Fatal(err)
	}

	for _, who := range []*identity{editor, viewer} {
		get := env.callRoutine(t, env.srv.getAgentRoutineTask, who, "GET",
			"/api/v1/agent/restricted-routines/"+created.ID.String(), nil, map[string]string{"id": created.ID.String()})
		assertShareErr(t, get, "not_found")

		patch := env.callRoutine(t, env.srv.patchAgentRoutineTask, who, "PATCH",
			"/api/v1/agent/restricted-routines/"+created.ID.String(), map[string]any{"name": "越权改名"}, map[string]string{"id": created.ID.String()})
		assertShareErr(t, patch, "not_found")

		del := env.callRoutine(t, env.srv.deleteAgentRoutineTask, who, "DELETE",
			"/api/v1/agent/restricted-routines/"+created.ID.String(), nil, map[string]string{"id": created.ID.String()})
		assertShareErr(t, del, "not_found")
	}
}

// TestAgentRoutineBudgetGuard：历史消耗达到 token 预算上限时跳过执行并落审计。
func TestAgentRoutineBudgetGuard(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentRoutineFeatureFlag)
	owner := ownerIdentity(t)

	in := validRoutineInput()
	in.Budget = json.RawMessage(`{"tokens": 1}`)
	create := env.callRoutine(t, env.srv.createAgentRoutineTask, owner, "POST", "/api/v1/agent/restricted-routines", in, nil)
	if create.status != http.StatusOK {
		t.Fatalf("owner 创建例行任务失败：%d %s", create.status, create.body)
	}
	var created agentRoutineTaskView
	if err := json.Unmarshal(create.body, &created); err != nil {
		t.Fatal(err)
	}

	// 伪造一次已成功运行，token 消耗刚好达到上限。
	if _, err := env.srv.db.Exec(context.Background(),
		`INSERT INTO agent_routine_task_run (routine_id, workspace_id, trigger, status, run_id, tokens_used, summary, audit)
		 VALUES ($1,$2,'manual','succeeded',gen_random_uuid(),1,'{}','{}')`,
		created.ID, owner.WorkspaceID); err != nil {
		t.Fatal(err)
	}

	runID, err := env.srv.dispatchAgentRoutineTask(context.Background(), created.ID, "manual")
	if err != nil {
		t.Fatalf("入队失败：%v", err)
	}
	run := waitAgentRoutineRun(t, runID)
	if run.Status != "skipped" {
		t.Fatalf("预算超限应跳过，status=%s error=%s", run.Status, run.ErrorMessage)
	}
	if run.ErrorCode != "budget_exceeded" {
		t.Fatalf("error_code=budget_exceeded，got=%s", run.ErrorCode)
	}
	var audit agentRoutineAuditEntry
	if err := json.Unmarshal(run.Audit, &audit); err != nil {
		t.Fatal(err)
	}
	if audit.PermissionOK != true || audit.Event != "run_skipped" {
		t.Fatalf("审计应记录跳过与权限重检，audit=%+v", audit)
	}
}

// TestAgentRoutineRetryLimit：失败次数封顶 3 次；达到上限后任务停用，不再无人值守重试。
func TestAgentRoutineRetryLimit(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentRoutineFeatureFlag)
	owner := ownerIdentity(t)

	create := env.callRoutine(t, env.srv.createAgentRoutineTask, owner, "POST", "/api/v1/agent/restricted-routines", validRoutineInput(), nil)
	if create.status != http.StatusOK {
		t.Fatalf("owner 创建例行任务失败：%d %s", create.status, create.body)
	}
	var created agentRoutineTaskView
	if err := json.Unmarshal(create.body, &created); err != nil {
		t.Fatal(err)
	}

	for attempt := 1; attempt <= agentRoutineMaxAttempts; attempt++ {
		// 直接落一次失败运行，模拟工具被拒 / 执行失败；不经过后台 goroutine 避免竞态。
		var runID uuid.UUID
		if err := env.srv.db.QueryRow(context.Background(),
			`INSERT INTO agent_routine_task_run (routine_id, workspace_id, trigger, status, run_id, attempt, audit)
			 VALUES ($1,$2,'retry','queued',gen_random_uuid(),$3,'{}') RETURNING id`,
			created.ID, owner.WorkspaceID, attempt).Scan(&runID); err != nil {
			t.Fatalf("第 %d 次运行记录写入失败：%v", attempt, err)
		}
		env.srv.failAgentRoutineRun(context.Background(), runID, created.ID, attempt, "tool_denied", "禁止工具", nil)
	}

	var failureCount int
	var enabled bool
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT failure_count, enabled FROM agent_routine_task WHERE id=$1`, created.ID).
		Scan(&failureCount, &enabled); err != nil {
		t.Fatal(err)
	}
	if failureCount != agentRoutineMaxAttempts {
		t.Fatalf("failure_count 应封顶 %d，got=%d", agentRoutineMaxAttempts, failureCount)
	}
	if enabled {
		t.Fatalf("达到重试上限后任务必须停用")
	}
}

// TestAgentRoutinePeriodicTickInjectClock：注入时钟，到点任务被 tick 领取；重复 tick 不重复入队。
func TestAgentRoutinePeriodicTickInjectClock(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentRoutineFeatureFlag)
	owner := ownerIdentity(t)

	create := env.callRoutine(t, env.srv.createAgentRoutineTask, owner, "POST", "/api/v1/agent/restricted-routines", validRoutineInput(), nil)
	if create.status != http.StatusOK {
		t.Fatalf("owner 创建例行任务失败：%d %s", create.status, create.body)
	}
	var created agentRoutineTaskView
	if err := json.Unmarshal(create.body, &created); err != nil {
		t.Fatal(err)
	}

	// 固定时钟：把下次到期时间拨到过去，不依赖真实等待。
	originalNow := env.srv.now
	fixed := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	env.srv.now = func() time.Time { return fixed }
	defer func() { env.srv.now = originalNow }()

	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE agent_routine_task SET enabled=true, next_due_at=$2 WHERE id=$1`, created.ID, fixed.Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}

	env.srv.runAgentRoutineTasks(context.Background())

	var runID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT id FROM agent_routine_task_run WHERE routine_id=$1 ORDER BY created_at DESC LIMIT 1`,
		created.ID).Scan(&runID); err != nil {
		t.Fatalf("首次 tick 应产生 1 条运行记录：%v", err)
	}
	lastRun := waitAgentRoutineRun(t, runID)
	if lastRun.Status != "succeeded" {
		t.Fatalf("只读例行任务应成功，status=%s error=%s", lastRun.Status, lastRun.ErrorMessage)
	}

	// 重复 tick：已有完成记录，不得再次入队。
	env.srv.runAgentRoutineTasks(context.Background())
	var runCount int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_routine_task_run WHERE routine_id=$1`, created.ID).Scan(&runCount); err != nil {
		t.Fatal(err)
	}
	if runCount != 1 {
		t.Fatalf("重复 tick 不得重复入队，runs=%d", runCount)
	}
}

func validRoutineInput() agentRoutineTaskInput {
	return agentRoutineTaskInput{
		Name:            "每周选题建议",
		Instruction:     "只读汇总本周候选选题，并提出待用户确认的建议卡片；不执行任何写入或发布。",
		AllowedTools:    []string{"global_search"},
		IntervalMinutes: ptrInt(30),
		Timezone:        "Asia/Shanghai",
		Enabled:         ptrBool(true),
		Budget:          json.RawMessage(`{}`),
		MaxDurationSec:  ptrInt(300),
	}
}

func ptrInt(v int) *int    { return &v }
func ptrBool(v bool) *bool { return &v }

func waitAgentRoutineRun(t *testing.T, runID uuid.UUID) agentRoutineTaskRunView {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		var run agentRoutineTaskRunView
		var summary, audit []byte
		err := env.srv.db.QueryRow(context.Background(),
			`SELECT id, routine_id, trigger, status, run_id, attempt, duration_ms, tokens_used,
			        error_code, error_message, summary, audit, started_at, finished_at, created_at
			   FROM agent_routine_task_run WHERE id=$1`, runID).Scan(
			&run.ID, &run.RoutineID, &run.Trigger, &run.Status, &run.RunID, &run.Attempt, &run.DurationMs,
			&run.TokensUsed, &run.ErrorCode, &run.ErrorMessage, &summary, &audit, &run.StartedAt,
			&run.FinishedAt, &run.CreatedAt)
		if err == nil {
			run.Summary = summary
			run.Audit = audit
			if run.Status != "queued" && run.Status != "running" {
				return run
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("例行任务运行 %s 未在时限内收尾", runID)
	return agentRoutineTaskRunView{}
}
