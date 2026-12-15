package app

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// DV2-91：PATCH /prompt-eval/runs/{id} 与同页保存/删除用例一致，仅工作区所有者可写。
// 用直接插入的 eval case/run 建样本，避免为权限测试额外触发模型调用。
func TestDV291EvalVerdictOwnerOnly(t *testing.T) {
	me := env.me(t)
	wsID := uuid.MustParse(me.Workspace.ID)
	userID := uuid.MustParse(me.UserID)

	var caseID, runID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `INSERT INTO prompt_eval_case (workspace_id, task_type, name, context_snapshot, created_by)
		VALUES ($1,'topic_suggest','DV2-91 权限用例','{"system":"","user_rest":""}'::jsonb,$2) RETURNING id`,
		wsID, userID).Scan(&caseID); err != nil {
		t.Fatalf("insert eval case: %v", err)
	}
	if err := env.srv.db.QueryRow(context.Background(), `INSERT INTO prompt_eval_run (case_id, template_a, template_b, output_a, output_b, created_by)
		VALUES ($1,'旧版提示词','新版提示词','旧版输出','新版输出',$2) RETURNING id`,
		caseID, userID).Scan(&runID); err != nil {
		t.Fatalf("insert eval run: %v", err)
	}

	// owner 成功保存结论。
	env.mustJSON(t, "PATCH", "/api/v1/prompt-eval/runs/"+runID.String(), map[string]any{"verdict": "b_better"}, nil)
	var verdict string
	if err := env.srv.db.QueryRow(context.Background(), `SELECT verdict FROM prompt_eval_run WHERE id=$1`, runID).Scan(&verdict); err != nil {
		t.Fatalf("read verdict: %v", err)
	}
	if verdict != "b_better" {
		t.Fatalf("owner verdict not saved: %q", verdict)
	}

	// editor 被 requireOwner 拦截，403 文案沿用既有口径。
	editor := skillJoinMember(t, "editor")
	denied := gExpectErr(t, editor, "PATCH", "/api/v1/prompt-eval/runs/"+runID.String(), map[string]any{"verdict": "a_better"}, "forbidden")
	if !strings.Contains(denied.Error.Message, "需要工作区所有者权限") {
		t.Fatalf("403 message = %q", denied.Error.Message)
	}
	if err := env.srv.db.QueryRow(context.Background(), `SELECT verdict FROM prompt_eval_run WHERE id=$1`, runID).Scan(&verdict); err != nil {
		t.Fatalf("reread verdict: %v", err)
	}
	if verdict != "b_better" {
		t.Fatalf("editor changed verdict: %q", verdict)
	}
}