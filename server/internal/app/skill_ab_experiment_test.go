package app

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// experimentRouter 本地直挂统计路由（实际接线归 UINT-W2，本工单不改 server.go）。
func experimentRouter() chi.Router {
	r := chi.NewRouter()
	r.Use(env.srv.requireSession, env.srv.requireCSRF, env.srv.blockViewerWrites)
	env.srv.registerSkillExperimentRoutes(r)
	return r
}

func (e *testEnv) mustExperimentJSON(t *testing.T, method, path string, in, out any) {
	t.Helper()
	st, b := e.callRouter(t, experimentRouter(), e.client, e.csrf, method, path, in)
	if st != http.StatusOK {
		t.Fatalf("%s %s => %d %s", method, path, st, b)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatalf("%s %s decode: %v (%s)", method, path, err, b)
		}
	}
}

// UB-08-2：候选集 A/B 排除原因旁路记录 + 采用率对照统计（只读建议，不自动切换技能）。
func TestSkillABExperimentExclusionLogAndAdoption(t *testing.T) {
	fx := env.accounts(t)
	ws := ownerWS(t)
	ctx := context.Background()
	suffix := uuid.NewString()[:8]

	in := skillBaseFields("A/B 排除-" + suffix)
	in["scope"] = "workspace"
	in["platforms"] = []string{"xhs"}
	in["publish_confirmation"] = map[string]any{"confirmed": true, "digest": skillDigest(t, "create", nil, "workspace", nil, in)}
	skill := skillCreateSkill(t, in)
	sid := skillIDOf(t, skill)

	var bind struct {
		Public struct {
			BaseRevision string `json:"base_revision"`
		} `json:"public"`
	}
	env.mustJSON(t, "GET", "/api/v1/accounts/"+fx.wechat.ID.String()+"/skill-bindings", nil, &bind)
	env.mustJSON(t, "PUT", "/api/v1/accounts/"+fx.wechat.ID.String()+"/skill-bindings/public/"+sid.String(),
		map[string]any{"enabled": true, "base_revision": bind.Public.BaseRevision}, nil)

	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(ctx, `DELETE FROM skill_exclusion_log WHERE skill_id=$1`, sid)
		_, _ = env.srv.db.Exec(ctx, `DELETE FROM skill_outcome WHERE skill_id=$1`, sid)
	})

	uid := uuidOf(env.me(t).UserID)
	_, err := env.srv.resolveSkillSet(ctx, SkillResolveInput{
		WorkspaceID: ws, Account: &fx.wechat, ActorKind: "user", ActorUserID: &uid,
		Surface: "task", TaskType: "title", TargetFormat: fx.wechat.ContentFormat,
	})
	if err != nil {
		t.Fatal(err)
	}

	var excluded int
	if err := env.srv.db.QueryRow(ctx, `SELECT count(*) FROM skill_exclusion_log WHERE workspace_id=$1 AND skill_id=$2 AND exclusion_reason=$3`,
		ws, sid, skillReasonPlatform).Scan(&excluded); err != nil {
		t.Fatal(err)
	}
	if excluded == 0 {
		t.Fatal("platform-mismatched public skill must be recorded in exclusion log")
	}

	// 统计 API：只读返回排除原因与采用率；未采用时 Adopted=0、AdoptRate=0。
	var resp struct {
		Skills []skillABSkillStat `json:"skills"`
	}
	env.mustExperimentJSON(t, "GET", "/skills/experiment/ab", nil, &resp)
	var stat *skillABSkillStat
	for i := range resp.Skills {
		if resp.Skills[i].SkillID == sid {
			stat = &resp.Skills[i]
		}
	}
	if stat == nil {
		t.Fatalf("excluded skill must appear in experiment stats: %+v", resp.Skills)
	}
	if stat.Excluded != excluded {
		t.Fatalf("excluded count=%d, want %d", stat.Excluded, excluded)
	}
	if stat.Reasons[skillReasonPlatform] != excluded {
		t.Fatalf("reasons breakdown missing platform_mismatch: %+v", stat.Reasons)
	}
	if stat.Adopted != 0 || stat.AdoptRate != 0 {
		t.Fatalf("unadopted skill must have Adopted=0 AdoptRate=0: %+v", stat)
	}

	// 后续被采用：adopted 计数来自 skill_outcome，采用率 = adopted / excluded。
	callID := uuid.New()
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO ai_call (id, workspace_id, account_id, task_type, provider, model, template_version, status)
		VALUES ($1,$2,$3,'title','mock','mock',1,'ok')`, callID, ws, fx.wechat.ID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = env.srv.db.Exec(ctx, `DELETE FROM ai_call WHERE id=$1`, callID) })
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO skill_outcome (workspace_id, skill_id, task_type, ai_call_id, adopted)
		VALUES ($1,$2,'title',$3,true)`, ws, sid, callID); err != nil {
		t.Fatal(err)
	}

	env.mustExperimentJSON(t, "GET", "/skills/experiment/ab", nil, &resp)
	for i := range resp.Skills {
		if resp.Skills[i].SkillID != sid {
			continue
		}
		if resp.Skills[i].Adopted != 1 {
			t.Fatalf("adopted count=%d, want 1", resp.Skills[i].Adopted)
		}
		want := 1.0 / float64(excluded)
		if resp.Skills[i].AdoptRate < want-0.0001 || resp.Skills[i].AdoptRate > want+0.0001 {
			t.Fatalf("adopt_rate=%.4f, want %.4f", resp.Skills[i].AdoptRate, want)
		}
	}

	// 个人技能不进排除日志（隐私边界）。
	personal := skillPersonalCreate(t, "A/B 个人-"+suffix)
	pid := skillIDOf(t, personal)
	_, _ = env.srv.resolveSkillSet(ctx, SkillResolveInput{
		WorkspaceID: ws, Account: &fx.wechat, ActorKind: "user", ActorUserID: &uid,
		Surface: "task", TaskType: "title", TargetFormat: fx.wechat.ContentFormat,
	})
	var personalRows int
	if err := env.srv.db.QueryRow(ctx, `SELECT count(*) FROM skill_exclusion_log WHERE skill_id=$1`, pid).Scan(&personalRows); err != nil {
		t.Fatal(err)
	}
	if personalRows != 0 {
		t.Fatalf("personal skill must not appear in exclusion log: %d rows", personalRows)
	}
}
