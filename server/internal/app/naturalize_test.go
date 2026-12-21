package app

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// 准备一篇带一段套话正文的作品，返回作品 ID 与段落 ID。
func naturalizeFixtureWork(t *testing.T) (string, string, Work) {
	t.Helper()
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "自然化验收"}, &work)
	id := work.ID.String()
	env.mustJSON(t, "PATCH", "/api/v1/works/"+id, map[string]any{"viewpoint": "按可信材料把步骤讲清楚", "base_revision": work.Revision}, nil)
	env.mustJSON(t, "GET", "/api/v1/works/"+id, nil, &work)
	env.mustJSON(t, "PUT", "/api/v1/works/"+id+"/outline", map[string]any{
		"confirm": true, "base_revision": work.Revision,
		"items": []map[string]string{{"heading": "开场", "key_point": "按依据解释"}},
	}, &work)
	env.mustJSON(t, "GET", "/api/v1/works/"+id, nil, &work)
	if len(work.Sections) == 0 {
		t.Fatal("大纲确认后应有段落")
	}
	sec := work.Sections[0]
	cliche := "首先，随着新媒体的发展，我们非常重视内容。这是态度，是观点，更是立场。其次，以上就是本文介绍的全部内容。"
	env.mustJSON(t, "PATCH", "/api/v1/sections/"+sec.ID.String(), map[string]any{
		"content_md": cliche, "base_revision": sec.Revision,
	}, nil)
	env.mustJSON(t, "GET", "/api/v1/works/"+id, nil, &work)
	return id, sec.ID.String(), work
}

func naturalizeSectionRow(t *testing.T, workID, sectionID string) (string, int) {
	t.Helper()
	var content string
	var revision int
	err := env.srv.db.QueryRow(context.Background(),
		`SELECT content_md, revision FROM work_section WHERE id=$1 AND work_id=$2`, sectionID, workID).
		Scan(&content, &revision)
	if err != nil {
		t.Fatalf("查询段落失败：%v", err)
	}
	return content, revision
}

// analyze 为纯规则只读：返回线索且不改库。
func TestNaturalizeAnalyzeDoesNotWrite(t *testing.T) {
	workID, sectionID, _ := naturalizeFixtureWork(t)
	beforeContent, beforeRevision := naturalizeSectionRow(t, workID, sectionID)

	var resp struct {
		Findings []NaturalizeFinding `json:"findings"`
		Summary  struct {
			Findings             int            `json:"findings"`
			SectionsWithFindings int            `json:"sections_with_findings"`
			ByRule               map[string]int `json:"by_rule"`
		} `json:"summary"`
	}
	env.mustJSON(t, "POST", "/api/v1/works/"+workID+"/naturalize/analyze", map[string]any{}, &resp)
	if len(resp.Findings) == 0 {
		t.Fatal("套话正文应命中规则线索")
	}
	if resp.Summary.Findings != len(resp.Findings) {
		t.Fatalf("summary 计数不一致：%+v", resp.Summary)
	}
	for _, f := range resp.Findings {
		if f.SectionID.String() != sectionID {
			t.Fatalf("线索归属段落异常：%+v", f)
		}
	}
	afterContent, afterRevision := naturalizeSectionRow(t, workID, sectionID)
	if afterContent != beforeContent || afterRevision != beforeRevision {
		t.Fatalf("analyze 不得写库：正文 %q→%q，revision %d→%d", beforeContent, afterContent, beforeRevision, afterRevision)
	}
}

// suggest 调模型产 1–3 条建议、登记账本，但不写作品/段落。
func TestNaturalizeSuggestLedgerAndNoWrite(t *testing.T) {
	workID, sectionID, _ := naturalizeFixtureWork(t)
	beforeContent, beforeRevision := naturalizeSectionRow(t, workID, sectionID)

	const reply = `{"suggestions":[{"label":"更口语","text":"改后的整段文字，保留原意与事实。","note":"去掉了套话"}]}`
	env.llm.PushReplies(reply)

	var resp struct {
		Suggestions []naturalizeSuggestion `json:"suggestions"`
		AICallID    string                 `json:"ai_call_id"`
	}
	env.mustJSON(t, "POST", "/api/v1/works/"+workID+"/naturalize/suggest", map[string]any{
		"section_id": sectionID, "rule_id": "transition_overload", "excerpt": "首先",
	}, &resp)
	if len(resp.Suggestions) < 1 || len(resp.Suggestions) > 3 {
		t.Fatalf("建议数量须为 1–3，got %d", len(resp.Suggestions))
	}
	if resp.AICallID == "" {
		t.Fatal("应返回 ai_call_id")
	}

	var calls int
	err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM ai_call WHERE workspace_id=$1 AND task_type='naturalize_suggest' AND work_id=$2`,
		ownerWS(t), uuid.MustParse(workID)).Scan(&calls)
	if err != nil {
		t.Fatalf("查询账本失败：%v", err)
	}
	if calls < 1 {
		t.Fatal("suggest 应登记 ai_call 账本（task_type=naturalize_suggest）")
	}

	afterContent, afterRevision := naturalizeSectionRow(t, workID, sectionID)
	if afterContent != beforeContent || afterRevision != beforeRevision {
		t.Fatalf("suggest 不得写库：正文 %q→%q，revision %d→%d", beforeContent, afterContent, beforeRevision, afterRevision)
	}
}

// 权限：viewer 可只读 analyze，不能触发 suggest（计 AI 费用）；跨租户访问 404。
func TestNaturalizePermission(t *testing.T) {
	workID, sectionID, _ := naturalizeFixtureWork(t)

	invite := struct {
		Code string `json:"code"`
	}{}
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": "viewer", "max_uses": 1, "days": 1}, &invite)
	viewer := env.registerClient(t, "nat-viewer-"+uuid.NewString()[:8], testPassword)
	t.Cleanup(func() { viewer.restore(env) })
	viewer.mustJSON(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": invite.Code, "switch": true}, nil)

	// viewer 被中心闸门 blockViewerWrites 拒绝（analyze/suggest 均为 POST；
	// 若后续要放行观察者只读分析，需在 auth.go viewerMutateAllowed 白名单登记，属接线项）。
	viewer.expectErr(t, "POST", "/api/v1/works/"+workID+"/naturalize/analyze", map[string]any{}, "forbidden")
	viewer.expectErr(t, "POST", "/api/v1/works/"+workID+"/naturalize/suggest", map[string]any{
		"section_id": sectionID, "rule_id": "transition_overload", "excerpt": "首先",
	}, "forbidden")
	viewer.restore(env)

	// 跨租户陌生用户：分析接口 404。
	stranger := env.registerClient(t, "nat-stranger-"+uuid.NewString()[:8], testPassword)
	stranger.expectErr(t, "POST", "/api/v1/works/"+workID+"/naturalize/analyze", map[string]any{}, "not_found")
	stranger.restore(env)
}

// 文案底线：规则与响应中不得出现规避检测类承诺措辞。
func TestNaturalizeNoForbiddenWording(t *testing.T) {
	for _, r := range naturalizeRules {
		joined := r.Label + r.Message + r.Hint
		for _, bad := range []string{"规避", "绕过检测", "过检测", "过 AI 检测", "拟人"} {
			if strings.Contains(joined, bad) {
				t.Fatalf("规则 %s 含违规措辞 %q", r.ID, bad)
			}
		}
	}
}
