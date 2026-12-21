package app

// UE-19-3 / G7-07：任务目标预算并发认领与账务一致性。
//
// 口径：同一对话并发发起多条消息，run_budget=1；
//   - 恰好 1 条被受理（202），其余以 agent_goal_budget_reached 拒绝；
//   - agent_run 恰好 1 条，used_runs 不超扣（=1）、不丢账；
//   - 并发下 -race 干净。
//
// 预算闸门在事务内 FOR UPDATE 读取并条件扣减；本测试固化该串行化与账务边界。

import (
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestE19GoalBudgetConcurrentClaimNoOverdeduct(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "goals,event_resume,run_control,plans")
	providerID := env.ensureToolModel(t)
	conversation := env.agentRunConversation(t, providerID)
	t.Cleanup(func() { deleteConversations(t, conversation.ID) })

	var created struct {
		Goal agentGoalView `json:"goal"`
	}
	env.mustJSON(t, http.MethodPost, agentRunPath(conversation, "goal"), map[string]any{
		"request_id": uuid.NewString(), "objective": "并发预算认领验收",
		"criteria":   []map[string]any{{"text": "形成可核验结论"}},
		"account_id": conversation.AccountID.String(),
		"model":      map[string]any{"provider_id": providerID, "model": "mock-writer"},
		"run_budget": 1, "seconds_budget": 1800,
	}, &created)
	if created.Goal.ID == uuid.Nil {
		t.Fatalf("创建目标失败: %+v", created.Goal)
	}

	const concurrent = 5
	type result struct {
		status int
		code   string
	}
	results := make([]result, concurrent)
	var wg sync.WaitGroup
	for index := 0; index < concurrent; index++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			status, body := env.do(http.MethodPost, agentRunPath(conversation, "messages"), map[string]any{
				"text":       "并发预算认领消息",
				"request_id": uuid.NewString(), "protocol_version": 2,
			})
			var ae apiError
			_ = json.Unmarshal(body, &ae)
			results[i] = result{status: status, code: ae.Error.Code}
		}(index)
	}
	wg.Wait()

	accepted, rejected := 0, 0
	for _, r := range results {
		switch r.status {
		case http.StatusAccepted:
			accepted++
		case http.StatusTooManyRequests, http.StatusConflict:
			rejected++
			if r.code != "agent_goal_budget_reached" {
				t.Fatalf("拒绝错误码异常: %d %s", r.status, r.code)
			}
		default:
			t.Fatalf("意外响应: %d %s", r.status, r.code)
		}
	}
	if accepted != 1 {
		t.Fatalf("预算=1 时恰好 1 条受理，实际受理 %d（拒绝 %d）", accepted, rejected)
	}
	if rejected != concurrent-1 {
		t.Fatalf("其余消息应被预算闸门拒绝: 拒绝 %d / %d", rejected, concurrent-1)
	}

	// 等待受理运行结束，再核对账务。
	for i := 0; i < 300; i++ {
		var active bool
		if err := env.srv.db.QueryRow(t.Context(), `SELECT EXISTS(SELECT 1 FROM agent_run WHERE conversation_id=$1 AND status IN ('queued','running'))`, conversation.ID).Scan(&active); err != nil {
			t.Fatal(err)
		}
		if !active {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	var runCount int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM agent_run WHERE conversation_id=$1`, conversation.ID).Scan(&runCount); err != nil {
		t.Fatal(err)
	}
	if runCount != 1 {
		t.Fatalf("agent_run 恰好 1 条，实际 %d", runCount)
	}

	var usedRuns, usedSeconds, usedTokens int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT used_runs,used_seconds,used_tokens FROM agent_goal WHERE id=$1`, created.Goal.ID).
		Scan(&usedRuns, &usedSeconds, &usedTokens); err != nil {
		t.Fatal(err)
	}
	if usedRuns != 1 {
		t.Fatalf("used_runs 不得超扣或丢账: %d", usedRuns)
	}
	if usedSeconds > 1800 || usedTokens < 0 {
		t.Fatalf("秒/代币预算账务越界: seconds=%d tokens=%d", usedSeconds, usedTokens)
	}
}

// W7 回归固化：同一对话内目标预算已耗尽且仍有在途 run 时，预算拒绝（429 agent_goal_budget_reached）
// 必须先于通用并发闸门（409 agent_run_busy），避免并发受理时序导致拒绝码漂移。
func TestE19GoalBudgetExhaustedPrecedesBusyGate(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "goals,event_resume,run_control,plans")
	providerID := env.ensureToolModel(t)
	conversation := env.agentRunConversation(t, providerID)
	t.Cleanup(func() { deleteConversations(t, conversation.ID) })
	me := env.me(t)
	userID, err := uuid.Parse(me.UserID)
	if err != nil {
		t.Fatal(err)
	}
	wsID, err := uuid.Parse(me.Workspace.ID)
	if err != nil {
		t.Fatal(err)
	}
	pid, err := uuid.Parse(providerID)
	if err != nil {
		t.Fatal(err)
	}
	var created struct {
		Goal agentGoalView `json:"goal"`
	}
	env.mustJSON(t, http.MethodPost, agentRunPath(conversation, "goal"), map[string]any{
		"request_id": uuid.NewString(), "objective": "预算耗尽优先于并发闸门",
		"criteria":   []map[string]any{{"text": "返回预算耗尽"}},
		"account_id": conversation.AccountID.String(),
		"model":      map[string]any{"provider_id": providerID, "model": "mock-writer"},
		"run_budget": 1, "seconds_budget": 1800,
	}, &created)
	if created.Goal.ID == uuid.Nil {
		t.Fatalf("创建目标失败: %+v", created.Goal)
	}
	// 模拟已受理一次运行（used_runs=1）且该运行仍在途（running）。
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE agent_goal SET used_runs=1 WHERE id=$1`, created.Goal.ID); err != nil {
		t.Fatal(err)
	}
	agentInsertRun(t, conversation.ID, wsID, userID, pid, "running", "message")
	status, body := env.do(http.MethodPost, agentRunPath(conversation, "messages"), map[string]any{
		"text": "预算耗尽优先于忙", "request_id": uuid.NewString(), "protocol_version": 2,
	})
	if status != http.StatusTooManyRequests || apiCode(body) != "agent_goal_budget_reached" {
		t.Fatalf("预算已耗尽且存在在途 run 应返回 429 agent_goal_budget_reached，实际 %d %s", status, body)
	}
}
