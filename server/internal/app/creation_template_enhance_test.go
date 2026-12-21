package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// B-07 / UB-07-2/3：模板版本快照、复制、标签筛选、效果归因与画像推荐。
// 新路由未在 server.go 接线（归 UINT-W2），这里用本地 router 直挂验证。

func enhanceRouter() chi.Router {
	r := chi.NewRouter()
	r.Use(env.srv.requireSession, env.srv.requireCSRF, env.srv.blockViewerWrites)
	r.Route("/api/v1", func(apiR chi.Router) {
		env.srv.registerCreationTemplateEnhanceRoutes(apiR)
	})
	return r
}

func (e *testEnv) callRouter(t *testing.T, router http.Handler, client *http.Client, csrf, method, path string, in any) (int, []byte) {
	t.Helper()
	var body io.Reader
	if in != nil {
		b, _ := json.Marshal(in)
		body = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, body)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-CSRF-Token", csrf)
	u, _ := url.Parse(e.http.URL)
	for _, c := range client.Jar.Cookies(u) {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec.Code, rec.Body.Bytes()
}

func (e *testEnv) enhanceCall(t *testing.T, client *http.Client, csrf, method, path string, in any) (int, []byte) {
	return e.callRouter(t, enhanceRouter(), client, csrf, method, path, in)
}

func (e *testEnv) mustEnhanceJSON(t *testing.T, method, path string, in, out any) {
	t.Helper()
	st, b := e.enhanceCall(t, e.client, e.csrf, method, path, in)
	if st != http.StatusOK {
		t.Fatalf("%s %s => %d %s", method, path, st, b)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatalf("%s %s decode: %v (%s)", method, path, err, b)
		}
	}
}

// TestCreationTemplateTagFilter：列表按标签过滤；新建/更新写入 tags/meta/revision 与版本快照。
func TestCreationTemplateTagFilter(t *testing.T) {
	_, ws, _ := env.agentSession(t)
	if _, err := env.srv.db.Exec(context.Background(), `DELETE FROM creation_template WHERE workspace_id=$1`, ws); err != nil {
		t.Fatal(err)
	}

	var created CreationTemplate
	env.mustJSON(t, "POST", "/api/v1/creation-templates", map[string]any{
		"platform":       "wechat_mp",
		"content_format": "card_post",
		"name":           "卡片模板增强",
		"structure":      []map[string]any{{"heading": "结论"}, {"heading": "怎么做"}},
		"prompt_addon":   "一句一卡片。",
		"section_min":    3,
		"section_max":    6,
		"tone":           "精炼",
		"tags":           []string{"卡片", "清单"},
		"meta":           map[string]any{"source": "manual"},
	}, &created)
	if created.Revision != 1 || len(created.Tags) != 2 || created.Meta["source"] != "manual" {
		t.Fatalf("创建模板元数据异常：%+v", created)
	}

	// 版本快照：创建后 1 条，快照字段与模板一致。
	var versions []templateVersionView
	env.mustEnhanceJSON(t, "GET", "/api/v1/creation-templates/"+created.ID.String()+"/versions", nil, &versions)
	if len(versions) != 1 || versions[0].Revision != 1 || versions[0].Snapshot["name"] != created.Name {
		t.Fatalf("创建版本快照异常：%+v", versions)
	}

	// 更新：revision 递增，新增一条快照。
	env.mustJSON(t, "PUT", "/api/v1/creation-templates/"+created.ID.String(), map[string]any{
		"platform":       "wechat_mp",
		"content_format": "card_post",
		"name":           "卡片模板增强",
		"structure":      []map[string]any{{"heading": "结论"}, {"heading": "怎么做"}, {"heading": "记住"}},
		"prompt_addon":   "一句一卡片。",
		"section_min":    3,
		"section_max":    6,
		"tone":           "精炼",
		"tags":           []string{"清单"},
	}, &created)
	if created.Revision != 2 {
		t.Fatalf("更新后 revision 应为 2：%+v", created)
	}
	env.mustEnhanceJSON(t, "GET", "/api/v1/creation-templates/"+created.ID.String()+"/versions", nil, &versions)
	if len(versions) != 2 || versions[0].Revision != 2 {
		t.Fatalf("更新版本快照异常：%+v", versions)
	}

	// 标签过滤：命中标签在列，未命中排除。
	var list []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?content_format=card_post&tag=清单", nil, &list)
	for _, tpl := range list {
		if tpl.ID == created.ID {
			goto TagMatched
		}
	}
	t.Fatal("标签「清单」过滤未命中目标模板")
TagMatched:
	env.mustJSON(t, "GET", "/api/v1/creation-templates?content_format=card_post&tag=不存在标签", nil, &list)
	for _, tpl := range list {
		if tpl.ID == created.ID {
			t.Fatal("未命中标签不应出现在列表")
		}
	}
}

// TestCreationTemplateCopyIndependent：复制产出独立 ID，复制结构/标签/元数据，不复制运行时数据。
func TestCreationTemplateCopyIndependent(t *testing.T) {
	_, ws, _ := env.agentSession(t)
	if _, err := env.srv.db.Exec(context.Background(), `DELETE FROM creation_template WHERE workspace_id=$1`, ws); err != nil {
		t.Fatal(err)
	}

	var src CreationTemplate
	env.mustJSON(t, "POST", "/api/v1/creation-templates", map[string]any{
		"platform":       "wechat_mp",
		"content_format": "card_post",
		"name":           "源模板",
		"structure":      []map[string]any{{"heading": "论点"}, {"heading": "论据"}},
		"prompt_addon":   "保留本地例子。",
		"section_min":    3,
		"section_max":    5,
		"tone":           "平实",
		"tags":           []string{"卡片"},
		"meta":           map[string]any{"source": "manual"},
	}, &src)

	var copy CreationTemplate
	env.mustEnhanceJSON(t, "POST", "/api/v1/creation-templates/"+src.ID.String()+"/copy", nil, &copy)
	if copy.ID == src.ID || copy.Builtin {
		t.Fatalf("复制必须生成独立工作区模板 ID：src=%s copy=%s", src.ID, copy.ID)
	}
	if copy.Name != "源模板 副本" || copy.Revision != 1 {
		t.Fatalf("副本命名/修订号异常：%+v", copy)
	}
	if len(copy.Structure) != 2 || copy.PromptAddon != src.PromptAddon || copy.Tags[0] != "卡片" {
		t.Fatalf("副本未复制结构/提示词/标签：%+v", copy)
	}
	if copy.Meta["source"] != "manual" {
		t.Fatalf("副本未复制元数据：%+v", copy.Meta)
	}

	// 运行时数据不复制：新模板名下没有作品；源模板的作品也不被挂到副本。
	var workCount int
	if err := env.srv.db.QueryRow(context.Background(), `SELECT count(*) FROM work WHERE template_id=$1`, copy.ID).Scan(&workCount); err != nil {
		t.Fatal(err)
	}
	if workCount != 0 {
		t.Fatalf("副本不应复制运行时作品：%d", workCount)
	}

	// 副本可独立再复制一次，仍为新 ID。
	var second CreationTemplate
	env.mustEnhanceJSON(t, "POST", "/api/v1/creation-templates/"+copy.ID.String()+"/copy", nil, &second)
	if second.ID == copy.ID || second.ID == src.ID {
		t.Fatalf("二次复制必须仍是独立 ID：%+v", second)
	}
}

// TestCreationTemplateImpact：按模板聚合作品数、检查通过率与复盘指标可用项。
func TestCreationTemplateImpact(t *testing.T) {
	_, ws, _ := env.agentSession(t)
	if _, err := env.srv.db.Exec(context.Background(), `DELETE FROM creation_template WHERE workspace_id=$1`, ws); err != nil {
		t.Fatal(err)
	}

	var account Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": "wechat_mp", "name": "模板归因账号", "content_format": "long_article",
	}, &account)

	var tpl CreationTemplate
	env.mustJSON(t, "POST", "/api/v1/creation-templates", map[string]any{
		"platform":       "wechat_mp",
		"content_format": "long_article",
		"name":           "归因模板",
		"structure":      []map[string]any{{"heading": "观点"}, {"heading": "论据"}},
		"section_min":    3,
		"section_max":    6,
		"tags":           []string{"观点"},
	}, &tpl)

	var work struct {
		ID uuid.UUID `json:"id"`
	}
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "归因作品"}, &work)
	if _, err := env.srv.db.Exec(context.Background(), `UPDATE work SET template_id=$1 WHERE id=$2`, tpl.ID, work.ID); err != nil {
		t.Fatal(err)
	}

	// 直接落一条检查运行与通过项（绕过大纲/起草 AI 链路）。
	var runID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `INSERT INTO check_run (work_id, revision, target_platform, fact_status)
		VALUES ($1,1,'wechat_mp','done') RETURNING id`, work.ID).Scan(&runID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(context.Background(), `INSERT INTO check_item (check_run_id, category, passed, fingerprint, message)
		VALUES ($1,'format',true,'fp-impact-1','格式通过')`, runID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(context.Background(), `INSERT INTO check_item (check_run_id, category, passed, fingerprint, message)
		VALUES ($1,'sensitive',false,'fp-impact-2','敏感待改')`, runID); err != nil {
		t.Fatal(err)
	}

	var impact creationTemplateImpact
	env.mustEnhanceJSON(t, "GET", "/api/v1/creation-templates/impact?template_id="+tpl.ID.String(), nil, &impact)
	if impact.WorkCount != 1 || impact.CheckItems != 2 || impact.CheckPassed != 1 {
		t.Fatalf("归因计数异常：%+v", impact)
	}
	if impact.CheckPassRate < 0.49 || impact.CheckPassRate > 0.51 {
		t.Fatalf("检查通过率应为 0.5：%+v", impact)
	}
	if impact.WorksWithCheck != 1 || impact.WorksWithPublish != 0 {
		t.Fatalf("复盘可用项计数异常：%+v", impact)
	}
	found := false
	for _, m := range impact.AvailableMetrics {
		if m == "check_pass_rate" {
			found = true
		}
	}
	if !found {
		t.Fatalf("可用指标缺 check_pass_rate：%+v", impact.AvailableMetrics)
	}

	// 跨工作区模板不出现在归因结果（隔离）。
	var foreignWS uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `INSERT INTO workspace(name) VALUES('模板归因隔离') RETURNING id`).Scan(&foreignWS); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal([]TemplateStep{{Heading: "外部"}})
	var foreignID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `INSERT INTO creation_template (workspace_id, content_format, name, structure)
		VALUES ($1,'long_article','外部归因模板',$2) RETURNING id`, foreignWS, raw).Scan(&foreignID); err != nil {
		t.Fatal(err)
	}
	var foreign creationTemplateImpact
	env.mustEnhanceJSON(t, "GET", "/api/v1/creation-templates/impact?template_id="+foreignID.String(), nil, &foreign)
	if foreign.WorkCount != 0 {
		t.Fatalf("跨工作区模板归因必须为 0：%+v", foreign)
	}
}

// TestCreationTemplateRecommended：账号定位标签 ∩ 模板标签 + 平台/形态匹配打分，只读建议。
func TestCreationTemplateRecommended(t *testing.T) {
	_, ws, _ := env.agentSession(t)
	if _, err := env.srv.db.Exec(context.Background(), `DELETE FROM creation_template WHERE workspace_id=$1`, ws); err != nil {
		t.Fatal(err)
	}

	var account Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": "wechat_mp", "name": "推荐账号", "content_format": "long_article",
	}, &account)
	if _, err := env.srv.db.Exec(context.Background(), `INSERT INTO account_profile (account_id, positioning_tags)
		VALUES ($1,$2) ON CONFLICT (account_id) DO UPDATE SET positioning_tags=$2`, account.ID, []string{"观点", "职场"}); err != nil {
		t.Fatal(err)
	}

	var match CreationTemplate
	env.mustJSON(t, "POST", "/api/v1/creation-templates", map[string]any{
		"platform":       "wechat_mp",
		"content_format": "long_article",
		"name":           "观点匹配模板",
		"structure":      []map[string]any{{"heading": "观点"}},
		"tags":           []string{"观点"},
	}, &match)

	var recommended []recommendedTemplate
	env.mustEnhanceJSON(t, "GET", "/api/v1/creation-templates/recommended?account_id="+account.ID.String(), nil, &recommended)
	if len(recommended) == 0 {
		t.Fatal("推荐结果为空")
	}
	var hit *recommendedTemplate
	for i := range recommended {
		if recommended[i].Template.ID == match.ID {
			hit = &recommended[i]
		}
	}
	if hit == nil {
		t.Fatalf("匹配模板未进入推荐：%+v", recommended)
	}
	if hit.TagOverlap < 1 || !hit.MatchesPlatform || !hit.MatchesFormat || hit.Score <= 0 {
		t.Fatalf("匹配打分异常：%+v", hit)
	}
	if len(hit.Reasons) == 0 {
		t.Fatalf("推荐理由为空：%+v", hit)
	}

	// 无标签/形态/平台都不匹配的模板不进建议（分数 0 被过滤）。
	var other CreationTemplate
	env.mustJSON(t, "POST", "/api/v1/creation-templates", map[string]any{
		"platform":       "xhs",
		"content_format": "image_note",
		"name":           "不匹配模板",
		"structure":      []map[string]any{{"heading": "笔记"}},
		"tags":           []string{"美食"},
	}, &other)
	env.mustEnhanceJSON(t, "GET", "/api/v1/creation-templates/recommended?account_id="+account.ID.String(), nil, &recommended)
	for _, item := range recommended {
		if item.Template.ID == other.ID {
			t.Fatalf("不匹配模板不应进入推荐：%+v", item)
		}
	}
}

// TestCreationTemplateWritePermission：viewer 写模板（含复制）403，可读。
func TestCreationTemplateWritePermission(t *testing.T) {
	_, ws, _ := env.agentSession(t)
	if _, err := env.srv.db.Exec(context.Background(), `DELETE FROM creation_template WHERE workspace_id=$1`, ws); err != nil {
		t.Fatal(err)
	}
	var tpl CreationTemplate
	env.mustJSON(t, "POST", "/api/v1/creation-templates", map[string]any{
		"platform":       "wechat_mp",
		"content_format": "long_article",
		"name":           "权限模板",
		"structure":      []map[string]any{{"heading": "观点"}},
		"tags":           []string{"观点"},
	}, &tpl)

	guest := env.registerClient(t, "tpl-viewer-"+uuid.NewString()[:8], testPassword)
	t.Cleanup(func() { guest.restore(env) })
	guest.restore(env)
	var invite struct {
		Code string `json:"code"`
	}
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": "viewer", "max_uses": 1, "days": 1}, &invite)
	guest.mustJSON(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": invite.Code, "switch": true}, nil)
	var me struct {
		CSRF string `json:"csrf_token"`
	}
	guest.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
	guest.csrf = me.CSRF

	// 读：viewer 可读列表（主路由已注册）与版本（增强路由直挂）。
	st, body := env.callRouter(t, env.srv.Router(), guest.client, guest.csrf, "GET", "/api/v1/creation-templates?content_format=long_article", nil)
	if st != http.StatusOK {
		t.Fatalf("viewer 读列表应 200：%d %s", st, body)
	}
	st, body = env.enhanceCall(t, guest.client, guest.csrf, "GET", "/api/v1/creation-templates/"+tpl.ID.String()+"/versions", nil)
	if st != http.StatusOK {
		t.Fatalf("viewer 读版本应 200：%d %s", st, body)
	}

	// 写：复制必须 403 forbidden。
	st, body = env.enhanceCall(t, guest.client, guest.csrf, "POST", "/api/v1/creation-templates/"+tpl.ID.String()+"/copy", nil)
	if st != http.StatusForbidden {
		t.Fatalf("viewer 复制模板应 403：%d %s", st, body)
	}
	var apiErr apiError
	_ = json.Unmarshal(body, &apiErr)
	if apiErr.Error.Code != "forbidden" {
		t.Fatalf("viewer 复制错误码应为 forbidden：%+v", apiErr)
	}
}
