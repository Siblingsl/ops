package app

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// A-03（W1）采集预算/限速/证据留存补齐的定向测试。
//
// 覆盖：
//  1. TestCollectQueryBudgetExhausted：单 run 查询额度用尽后，下一批结果不再入库，
//     停止原因落库为既有枚举 budget；
//  2. TestCollectWorkBudgetExhausted：单 run 作品额度用尽后同样拒绝入库；
//  3. TestCollectDedupRetryDoesNotOverCount：同批次同内容重发走幂等回执，查询/作品
//     账本不重复累加；
//  4. TestEvidenceRetentionExpiryCleanup：超 24h 且未被批注引用的证据被清理，
//     未到期与被引用的保留（只测清理逻辑，不删生产数据）。

type collectBudgetState struct {
	QueryCount int
	WorkCount  int
	StopReason *string
	Counters   map[string]any
}

func platformRunBudgetState(t *testing.T, runID uuid.UUID) collectBudgetState {
	t.Helper()
	var st collectBudgetState
	var countersRaw []byte
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT budget_query_count,budget_work_attempts,stop_reason,counters
		 FROM platform_sync_run WHERE id=$1`, runID).
		Scan(&st.QueryCount, &st.WorkCount, &st.StopReason, &countersRaw); err != nil {
		t.Fatal(err)
	}
	st.Counters = map[string]any{}
	if len(countersRaw) > 0 {
		_ = json.Unmarshal(countersRaw, &st.Counters)
	}
	return st
}

func platformEvidenceExists(t *testing.T, evidenceID string) bool {
	t.Helper()
	var count int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_browser_evidence WHERE id=$1`, evidenceID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count > 0
}

// TestCollectQueryBudgetExhausted 查询额度（单 run 100 次读取）用尽：批次在入库前被
// 预算闸门拦下，返回 429，run 记录 stop_reason=budget，观测不落库。
func TestCollectQueryBudgetExhausted(t *testing.T) {
	f := newPlatformRunFixture(t, "xhs", "xhs_user_id:fixture-self")
	wk := f.bindWork(t, "查询预算耗尽样本", "6f0000000000000000000020")
	bindingRev, publishRev := workRevisions(t, wk.ID)
	env.srv.schedulePlatformRuns(context.Background())
	runID, gen, ok := f.claimWith(t)
	if !ok {
		t.Fatal("应能领到任务")
	}
	// 模拟本 run 已用尽单 run 查询额度。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE platform_sync_run SET budget_query_count=$2 WHERE id=$1`, runID, platformRunDataQueriesPerRun); err != nil {
		t.Fatal(err)
	}

	body := f.resultBody(t, runID, gen, 0, "6f0000000000000000000020", bindingRev, publishRev)
	st, raw := f.submit(t, runID, body)
	if st != http.StatusTooManyRequests {
		t.Fatalf("查询额度用尽应返回 429：%d %s", st, raw)
	}
	var errBody struct {
		Error struct {
			Code   string         `json:"code"`
			Detail map[string]any `json:"detail"`
		} `json:"error"`
	}
	_ = json.Unmarshal(raw, &errBody)
	if errBody.Error.Code != "platform_budget_exhausted" {
		t.Fatalf("错误码应为 platform_budget_exhausted：%s", errBody.Error.Code)
	}
	if reason, _ := errBody.Error.Detail["reason"].(string); reason != "run_query_budget_exhausted" {
		t.Fatalf("闸门原因应为 run_query_budget_exhausted：%v", errBody.Error.Detail["reason"])
	}

	s := platformRunBudgetState(t, runID)
	if s.StopReason == nil || *s.StopReason != "budget" {
		t.Fatalf("停止原因应落库为 budget：%v", s.StopReason)
	}
	if rawReason, _ := s.Counters["stop_reason_raw"].(string); rawReason != "run_query_budget_exhausted" {
		t.Fatalf("counters.stop_reason_raw 应为闸门原因：%v", s.Counters["stop_reason_raw"])
	}
	var observations int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM platform_metric_observation WHERE external_account_key=$1 AND external_id=$2`,
		f.externalKey(), "6f0000000000000000000020").Scan(&observations); err != nil {
		t.Fatal(err)
	}
	if observations != 0 {
		t.Fatalf("被拒批次不得写入观测：%d 条", observations)
	}
}

// TestCollectWorkBudgetExhausted 作品额度（单 run 20 个作品尝试）用尽：批次在入库前被
// 拦下，停止原因落库为 budget。
func TestCollectWorkBudgetExhausted(t *testing.T) {
	f := newPlatformRunFixture(t, "xhs", "xhs_user_id:fixture-self")
	wk := f.bindWork(t, "作品预算耗尽样本", "6f0000000000000000000021")
	bindingRev, publishRev := workRevisions(t, wk.ID)
	env.srv.schedulePlatformRuns(context.Background())
	runID, gen, ok := f.claimWith(t)
	if !ok {
		t.Fatal("应能领到任务")
	}
	// 模拟本 run 已用尽单 run 作品额度。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE platform_sync_run SET budget_work_attempts=$2 WHERE id=$1`, runID, platformRunWorkAttemptsPerRun); err != nil {
		t.Fatal(err)
	}

	body := f.resultBody(t, runID, gen, 0, "6f0000000000000000000021", bindingRev, publishRev)
	st, raw := f.submit(t, runID, body)
	if st != http.StatusTooManyRequests {
		t.Fatalf("作品额度用尽应返回 429：%d %s", st, raw)
	}
	var errBody struct {
		Error struct {
			Code   string         `json:"code"`
			Detail map[string]any `json:"detail"`
		} `json:"error"`
	}
	_ = json.Unmarshal(raw, &errBody)
	if reason, _ := errBody.Error.Detail["reason"].(string); reason != "run_work_budget_exhausted" {
		t.Fatalf("闸门原因应为 run_work_budget_exhausted：%v", errBody.Error.Detail["reason"])
	}

	s := platformRunBudgetState(t, runID)
	if s.StopReason == nil || *s.StopReason != "budget" {
		t.Fatalf("停止原因应落库为 budget：%v", s.StopReason)
	}
	if s.WorkCount != platformRunWorkAttemptsPerRun {
		t.Fatalf("被拒批次不应累加作品账本：%d", s.WorkCount)
	}
}

// TestCollectDedupRetryDoesNotOverCount 同批次同内容重发走幂等回执：查询/作品账本
// 各只累加一次，重试不重复计数。
func TestCollectDedupRetryDoesNotOverCount(t *testing.T) {
	f := newPlatformRunFixture(t, "xhs", "xhs_user_id:fixture-self")
	wk := f.bindWork(t, "去重重试样本", "6f0000000000000000000022")
	bindingRev, publishRev := workRevisions(t, wk.ID)
	env.srv.schedulePlatformRuns(context.Background())
	runID, gen, ok := f.claimWith(t)
	if !ok {
		t.Fatal("应能领到任务")
	}
	body := f.resultBody(t, runID, gen, 0, "6f0000000000000000000022", bindingRev, publishRev)

	stFirst, first := f.submit(t, runID, body)
	if stFirst != http.StatusOK {
		t.Fatalf("首次提交应成功：%d %s", stFirst, first)
	}
	sBefore := platformRunBudgetState(t, runID)
	if sBefore.QueryCount != 1 || sBefore.WorkCount != 1 {
		t.Fatalf("首次批次应累加 1 次查询、1 次作品：%+v", sBefore)
	}

	stRetry, second := f.submit(t, runID, body)
	if stRetry != http.StatusOK {
		t.Fatalf("同内容重发应返回原回执：%d %s", stRetry, second)
	}
	var receipt1, receipt2 struct {
		ReceiptID uuid.UUID `json:"receipt_id"`
	}
	_ = json.Unmarshal(first, &receipt1)
	_ = json.Unmarshal(second, &receipt2)
	if receipt1.ReceiptID != receipt2.ReceiptID {
		t.Fatal("重发应返回同一回执 ID")
	}
	sAfter := platformRunBudgetState(t, runID)
	if sAfter.QueryCount != 1 || sAfter.WorkCount != 1 {
		t.Fatalf("重发不得重复累加账本：查询=%d 作品=%d", sAfter.QueryCount, sAfter.WorkCount)
	}
}

// TestEvidenceRetentionExpiryCleanup 证据留存到期清理：超 24h 且无批注引用的删除，
// 未到期与被批注引用的保留。
func TestEvidenceRetentionExpiryCleanup(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "chrome_connect,browser_workspace,event_resume")
	providerID := env.ensureToolModel(t)
	conv := env.agentRunConversation(t, providerID)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })

	mkEvidence := func(origin, title string) string {
		var view browserEvidenceView
		env.mustJSON(t, "POST", "/api/v1/agent/browser/evidence", map[string]any{
			"conversation_id": conv.ID.String(),
			"origin":          origin,
			"title":           title,
			"kind":            "text",
		}, &view)
		return view.ID
	}

	stale := mkEvidence("https://example.com/stale-expired", "到期未引用证据")
	fresh := mkEvidence("https://example.com/fresh", "未到期证据")
	annotated := mkEvidence("https://example.com/annotated-expired", "到期被引用证据")

	// 仅把两条到期证据的 created_at 回拨到 25h 前；fresh 保持当前时间。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE agent_browser_evidence SET created_at=now()-interval '25 hours' WHERE id=$1`, stale); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE agent_browser_evidence SET created_at=now()-interval '25 hours' WHERE id=$1`, annotated); err != nil {
		t.Fatal(err)
	}
	var annotation struct {
		ID string `json:"id"`
	}
	env.mustJSON(t, "POST", "/api/v1/agent/browser/annotations", map[string]any{
		"conversation_id": conv.ID.String(),
		"evidence_id":     annotated,
		"selection_text":  "引用选区",
		"note":            "被批注引用，应保留",
	}, &annotation)

	if _, err := env.srv.CleanupStaleBrowserEvidence(context.Background()); err != nil {
		t.Fatal(err)
	}
	if platformEvidenceExists(t, stale) {
		t.Fatal("到期且未被引用的证据应被清理")
	}
	if !platformEvidenceExists(t, fresh) {
		t.Fatal("未到期证据应保留")
	}
	if !platformEvidenceExists(t, annotated) {
		t.Fatal("被批注引用的到期证据应保留")
	}
}

// reserveCollectBatchForTest 直接走结果批次入库前的预算闸门，避免依赖客户端心跳。
func reserveCollectBatchForTest(ctx context.Context, runID, deviceID uuid.UUID, generation int64, workRows int, chargeQuery bool) (platformBudgetDecision, error) {
	var decision platformBudgetDecision
	err := env.srv.withTx(ctx, func(tx pgx.Tx) error {
		var err error
		decision, err = env.srv.reservePlatformCollectionBatchTx(ctx, tx, runID, deviceID, generation, workRows, chargeQuery)
		return err
	})
	return decision, err
}

// TestCollectBatchBudgetConcurrentReservationRespectsCaps 本地并发模拟：同一 run 仅剩
// 3 个作品额度时，5 个并发批次各自申请 2 个作品，只能有 1 个放行（累计 19/20），
// 不得超扣，也不得把已放行的账本覆盖丢回更低值。
func TestCollectBatchBudgetConcurrentReservationRespectsCaps(t *testing.T) {
	f := newPlatformRunFixture(t, "xhs", "xhs_user_id:fixture-self")
	f.bindWork(t, "并发预算样本", "6f0000000000000000000023")
	env.srv.schedulePlatformRuns(context.Background())
	runID, gen, ok := f.claimWith(t)
	if !ok {
		t.Fatal("应能领到任务")
	}
	// 预算计费不累计，直接设置到 17/20；使用 chargeQuery=false 避免 5 秒节奏把并发
	// 场景退化成节奏拒绝，验证的是作品额度并发记账本身。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE platform_sync_run SET budget_work_attempts=17 WHERE id=$1`, runID); err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(context.Background(), ctxMember, &identity{WorkspaceID: f.Workspace, UserID: f.UserID})
	const workers = 5
	start := make(chan struct{})
	decisions := make([]platformBudgetDecision, workers)
	errs := make([]error, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			decisions[idx], errs[idx] = reserveCollectBatchForTest(ctx, runID, f.DeviceID, gen, 2, false)
		}(i)
	}
	close(start)
	wg.Wait()
	allowed := 0
	for i := 0; i < workers; i++ {
		if errs[i] != nil {
			t.Fatalf("并发预算申请 %d 返回错误：%v", i, errs[i])
		}
		if decisions[i].Allowed {
			allowed++
		} else if decisions[i].Reason != "run_work_budget_exhausted" {
			t.Fatalf("被拒批次应明确返回 run_work_budget_exhausted，实际 %q", decisions[i].Reason)
		}
	}
	if allowed != 1 {
		t.Fatalf("仅剩 3 个作品额度时并发 5×2 只能放行 1 个，实际 %d 个", allowed)
	}
	st := platformRunBudgetState(t, runID)
	if st.WorkCount != 19 {
		t.Fatalf("并发后作品账本应为 19/20，实际 %d", st.WorkCount)
	}
}

// TestCollectDailyWorkBudgetAllowsExactCapThenBlocks 钉住主体每日作品预算边界：
// 当天累计 + 本批次恰好达到上限时应放行，下一批次才拒绝（此前 >= 判断会提前拒绝
// 最后一条，使策略上限实际少 1）。
func TestCollectDailyWorkBudgetAllowsExactCapThenBlocks(t *testing.T) {
	f := newPlatformRunFixture(t, "xhs", "xhs_user_id:fixture-self")
	f.bindWork(t, "每日作品上限边界样本", "6f0000000000000000000024")
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE platform_collection_policy SET daily_work_limit=3 WHERE workspace_id=$1`, f.Workspace); err != nil {
		t.Fatal(err)
	}
	env.srv.schedulePlatformRuns(context.Background())
	runID, gen, ok := f.claimWith(t)
	if !ok {
		t.Fatal("应能领到任务")
	}
	ctx := context.WithValue(context.Background(), ctxMember, &identity{WorkspaceID: f.Workspace, UserID: f.UserID})
	first, err := reserveCollectBatchForTest(ctx, runID, f.DeviceID, gen, 2, false)
	if err != nil || !first.Allowed {
		t.Fatalf("首批 2 个作品应放行：%+v err=%v", first, err)
	}
	second, err := reserveCollectBatchForTest(ctx, runID, f.DeviceID, gen, 1, false)
	if err != nil || !second.Allowed {
		t.Fatalf("恰好达到每日上限（2+1=3）应放行，实际 %+v err=%v", second, err)
	}
	third, err := reserveCollectBatchForTest(ctx, runID, f.DeviceID, gen, 1, false)
	if err != nil {
		t.Fatal(err)
	}
	if third.Allowed || third.Reason != "platform_budget_exhausted" {
		t.Fatalf("超过每日上限应拒绝 platform_budget_exhausted，实际 %+v", third)
	}
	st := platformRunBudgetState(t, runID)
	if st.WorkCount != 3 {
		t.Fatalf("达到上限后作品账本应保持 3，实际 %d", st.WorkCount)
	}
}

// TestPlatformBudgetMultiDaySimulation 本地跨天循环模拟：连续 7 天每天最多 3 个 run，
// 当天用满后 next_allowed_at 指向次日 09:00，跨天后额度恢复；不依赖真实长跑时钟。
func TestPlatformBudgetMultiDaySimulation(t *testing.T) {
	const externalKey = "xhs_user_id:fixture-budget-longrun"
	f := newPlatformRunFixture(t, "xhs", externalKey)
	ctx := context.Background()
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	previousLoc := env.srv.loc
	env.srv.loc = shanghai
	t.Cleanup(func() { env.srv.loc = previousLoc })

	base := time.Date(2026, 11, 1, 10, 0, 0, 0, shanghai)
	for day := 0; day < 7; day++ {
		now := base.AddDate(0, 0, day)
		for i := 0; i < platformDailyRunsPerSubject; i++ {
			if _, err := env.srv.db.Exec(ctx, `INSERT INTO platform_sync_run
				(connection_id, workspace_id, account_id, trigger, task_kind, status,
				 authorization_revision, workspace_authorization_revision, created_at, finished_at)
				VALUES ($1,$2,$3,'daily','collect','succeeded',1,1,$4,$4)`,
				f.Connection, f.Workspace, f.Account.ID, now.Add(-time.Duration(i+1)*time.Minute)); err != nil {
				t.Fatal(err)
			}
		}
		var allowed bool
		var next time.Time
		if err := env.srv.withTx(ctx, func(tx pgx.Tx) error {
			var err error
			allowed, next, err = env.srv.platformCanReserveRun(ctx, tx, f.Workspace, "xhs", externalKey, now)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if allowed {
			t.Fatalf("第 %d 天已用满 %d 个 run 仍被放行", day+1, platformDailyRunsPerSubject)
		}
		wantNext := time.Date(now.Year(), now.Month(), now.Day(), 9, 0, 0, 0, shanghai).AddDate(0, 0, 1)
		if !next.Equal(wantNext) {
			t.Fatalf("第 %d 天 next_allowed_at 应为 %s，实际 %s", day+1, wantNext.Format(time.RFC3339), next.Format(time.RFC3339))
		}
		// 次日 09:00 应重新放行（前一天的 3 个 run 不再计入当日额度）。
		nextDay := wantNext.Add(time.Hour)
		if err := env.srv.withTx(ctx, func(tx pgx.Tx) error {
			var err error
			allowed, next, err = env.srv.platformCanReserveRun(ctx, tx, f.Workspace, "xhs", externalKey, nextDay)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if !allowed {
			t.Fatalf("第 %d 天次日上午应恢复额度，实际被挡到 %s", day+1, next.Format(time.RFC3339))
		}
	}
}
