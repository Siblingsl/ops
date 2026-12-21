package app

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"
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
