package app

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// B-14 / D-242：多形态逐篇转换测试。
// 覆盖：矩阵允许/拒绝、跨工作区 404、viewer 403、数组/批量入参 422、nonce 幂等、源变更 409、
// 保真校验 needs_review、flag 关闭 409、路由/表名禁词守卫。真实模型抽检无产品侧 Key，仅做合同级测试。

func conversionTestIdentity(ws uuid.UUID, role string, userID uuid.UUID) *identity {
	return &identity{WorkspaceID: ws, Role: role, UserID: userID}
}

func conversionTestRouter(id *identity) *httptest.Server {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			ctx := context.WithValue(req.Context(), ctxMember, id)
			next.ServeHTTP(w, req.WithContext(ctx))
		})
	})
	r.Route("/api/v1", func(r chi.Router) {
		env.srv.registerContentConversionRoutes(r)
	})
	return httptest.NewServer(r)
}

func conversionCall(t *testing.T, hs *httptest.Server, method, path string, body any, raw []byte, headers map[string]string) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if raw != nil {
		reader = strings.NewReader(string(raw))
	} else if body != nil {
		b, _ := json.Marshal(body)
		reader = strings.NewReader(string(b))
	}
	req, _ := http.NewRequest(method, hs.URL+path, reader)
	if reader != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func seedConversionWork(t *testing.T, ctx context.Context, accountID uuid.UUID, title, viewpoint, heading, keyPoint, contentMD string) uuid.UUID {
	t.Helper()
	var wid uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO work (account_id, title, content_format, status, viewpoint)
		VALUES ($1,$2,'long_article','drafting',$3) RETURNING id`,
		accountID, title, viewpoint).Scan(&wid); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO work_section (work_id, position, heading, key_point, content_md, origin)
		VALUES ($1,0,$2,$3,$4,'ai')`, wid, heading, keyPoint, contentMD); err != nil {
		t.Fatal(err)
	}
	return wid
}

func TestContentConversionMatrixRules(t *testing.T) {
	var allowed, delegated, planned int
	for i := range conversionMatrix {
		switch conversionMatrix[i].Status {
		case conversionRuleAllowed:
			allowed++
		case conversionRuleDelegated:
			delegated++
		case conversionRulePlanned:
			planned++
		}
	}
	if allowed != 10 || delegated != 3 || planned != 4 {
		t.Fatalf("matrix counts: allowed=%d delegated=%d planned=%d", allowed, delegated, planned)
	}

	// allowed 规则放行。
	if _, err := conversionRuleFor(conversionSourceArticle, "wechat_mp", "briefing"); err != nil {
		t.Fatalf("allowed rule should pass: %v", err)
	}
	// delegated 路由到既有实现，不开放本工单入口。
	if _, err := conversionRuleFor(conversionSourceArticle, "toutiao", "long_article"); err == nil {
		t.Fatal("delegated 组合必须被拒绝")
	}
	// planned 反向组合待 owner 勾选。
	if _, err := conversionRuleFor("qa_article", "wechat_mp", "long_article"); err == nil {
		t.Fatal("planned 组合必须被拒绝")
	}
	// 未命中组合。
	if _, err := conversionRuleFor(conversionSourceArticle, "wechat_mp", "micro_post"); err == nil {
		t.Fatal("未命中组合必须被拒绝")
	}

	if !conversionSourceSupported(conversionSourceArticle) || !conversionSourceSupported(conversionSourceScript) {
		t.Fatal("long_article / script 应被首期矩阵支持")
	}
	if conversionSourceSupported("qa_article") || conversionSourceSupported("list_note") {
		t.Fatal("反向形态不应被首期矩阵支持")
	}
}

func TestContentConversionFidelityChecks(t *testing.T) {
	// 干净产物：数字与事实均来自来源。
	src := "标题\n立场\n要点：3 个事实\n正文：2026 年发布，转化率 12%。"
	sections := []conversionOutputSection{
		{Heading: "结论", KeyPoint: "要点", ContentMD: "2026 年发布，转化率 12%。"},
	}
	f := assessConversionFidelity(src, sections)
	if f.NeedsReview || len(f.MissingSections) != 0 || len(f.Unverified) != 0 {
		t.Fatalf("干净产物不应 needs_review: %+v", f)
	}

	// 缺段：空段必须标 needs_review。
	empty := assessConversionFidelity(src, []conversionOutputSection{{Heading: "", ContentMD: ""}})
	if !empty.NeedsReview || len(empty.MissingSections) == 0 {
		t.Fatalf("空段必须标 needs_review: %+v", empty)
	}

	// 无来源数字：未出现的百分比进入待核实。
	fake := assessConversionFidelity(src, []conversionOutputSection{
		{Heading: "结论", ContentMD: "转化率高达 88%，新增案例若干。"},
	})
	if !fake.NeedsReview || len(fake.Unverified) == 0 {
		t.Fatalf("无来源数字必须进入待核实: %+v", fake)
	}

	// 内联占位标注：正文写出【待核实】/TODO/TBD 必须标 needs_review，不静默通过。
	placeholder := assessConversionFidelity(src, []conversionOutputSection{
		{Heading: "结论", ContentMD: "材料不全，【待核实：具体案例来源未提供】。"},
	})
	if !placeholder.NeedsReview || len(placeholder.Unverified) == 0 {
		t.Fatalf("内联占位标注必须进入待核实: %+v", placeholder)
	}
}

func TestContentConversionDecodeBodyRejectsArray(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/works/x/conversions/preview", strings.NewReader(`[{"target_platform":"xhs"}]`))
	var body conversionPreviewRequest
	if err := conversionDecodeBody(req, &body); err == nil {
		t.Fatal("数组/批量入参必须被拒绝")
	}

	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/works/x/conversions/preview", strings.NewReader(`{"target_platform":"xhs","target_format":"list_note"}`))
	var body2 conversionPreviewRequest
	if err := conversionDecodeBody(req2, &body2); err != nil {
		t.Fatalf("合法对象入参应通过: %v", err)
	}
	if body2.TargetPlatform != "xhs" {
		t.Fatalf("target_platform 解析错误: %+v", body2)
	}
}

func TestContentConversionFeatureLockedByDefault(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "")
	ctx := context.Background()
	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT id FROM app_user ORDER BY created_at LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	wid := seedConversionWork(t, ctx, f.wechat.ID, "默认关闭作品", "立场", "要点", "关键事实", "正文")

	hs := conversionTestRouter(conversionTestIdentity(ws, "owner", userID))
	defer hs.Close()

	st, body := conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+wid.String()+"/conversions/preview",
		map[string]string{"target_platform": "wechat_mp", "target_format": "briefing"}, nil, nil)
	if st != http.StatusConflict {
		t.Fatalf("flag 关闭应 409, got %d %s", st, body)
	}
	var apiErr struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &apiErr)
	if apiErr.Error.Code != "agent_feature_unavailable" {
		t.Fatalf("code 应为 agent_feature_unavailable, got %q", apiErr.Error.Code)
	}
}

func TestContentConversionPreviewAllowed(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "content_conversion")
	ctx := context.Background()
	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT id FROM app_user ORDER BY created_at LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	wid := seedConversionWork(t, ctx, f.wechat.ID, "预览验收作品", "立场", "要点：3 个事实", "关键事实", "2026 年发布。")

	hs := conversionTestRouter(conversionTestIdentity(ws, "owner", userID))
	defer hs.Close()

	st, body := conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+wid.String()+"/conversions/preview",
		map[string]string{"target_platform": "wechat_mp", "target_format": "briefing"}, nil, nil)
	if st != http.StatusOK {
		t.Fatalf("preview 应 200, got %d %s", st, body)
	}
	var preview struct {
		PreviewID string `json:"preview_id"`
		InputHash string `json:"input_hash"`
		Rule      struct {
			Retain []string `json:"retain"`
		} `json:"rule"`
		RetainedFacts []string `json:"retained_facts"`
	}
	if err := json.Unmarshal(body, &preview); err != nil {
		t.Fatal(err)
	}
	if preview.PreviewID == "" || preview.InputHash == "" {
		t.Fatal("preview_id / input_hash 不能为空")
	}
	if len(preview.Rule.Retain) == 0 || preview.Rule.Retain[0] != "事实与关键数字" {
		t.Fatalf("retain 规则缺失: %+v", preview.Rule.Retain)
	}
	if len(preview.RetainedFacts) == 0 {
		t.Fatal("保留事实清单不应为空")
	}
}

func TestContentConversionRejectsDelegatedAndPlanned(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "content_conversion")
	ctx := context.Background()
	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT id FROM app_user ORDER BY created_at LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	wid := seedConversionWork(t, ctx, f.wechat.ID, "拒绝组合作品", "立场", "要点", "事实", "正文")

	hs := conversionTestRouter(conversionTestIdentity(ws, "owner", userID))
	defer hs.Close()

	// delegated：C-01 头条既有实现承接。
	st, body := conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+wid.String()+"/conversions/preview",
		map[string]string{"target_platform": "toutiao", "target_format": "long_article"}, nil, nil)
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("delegated 应 422, got %d %s", st, body)
	}
	// planned：反向组合待 owner 勾选。
	st, body = conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+wid.String()+"/conversions/preview",
		map[string]string{"target_platform": "wechat_mp", "target_format": "micro_post"}, nil, nil)
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("未命中组合应 422, got %d %s", st, body)
	}
}

func TestContentConversionArrayBodyRejected422(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "content_conversion")
	ctx := context.Background()
	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT id FROM app_user ORDER BY created_at LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	wid := seedConversionWork(t, ctx, f.wechat.ID, "批量入参作品", "立场", "要点", "事实", "正文")

	hs := conversionTestRouter(conversionTestIdentity(ws, "owner", userID))
	defer hs.Close()

	st, body := conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+wid.String()+"/conversions/preview",
		nil, []byte(`[{"target_platform":"xhs","target_format":"list_note"}]`), nil)
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("数组入参应 422, got %d %s", st, body)
	}
}

func TestContentConversionCrossWorkspace404(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "content_conversion")
	ctx := context.Background()

	var otherWS, otherAccountID, otherWorkID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO workspace (name) VALUES ('ws-b14-other') RETURNING id`).Scan(&otherWS); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO platform_account (id, workspace_id, platform, name, content_format)
		VALUES (gen_random_uuid(),$1,'wechat_mp','b14-other','long_article') RETURNING id`, otherWS).Scan(&otherAccountID); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO work (id, account_id, content_format, title)
		VALUES (gen_random_uuid(),$1,'long_article','他区作品') RETURNING id`, otherAccountID).Scan(&otherWorkID); err != nil {
		t.Fatal(err)
	}

	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT id FROM app_user ORDER BY created_at LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	// 身份属于 owner 工作区，却访问他区作品。
	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}

	hs := conversionTestRouter(conversionTestIdentity(ws, "owner", userID))
	defer hs.Close()

	st, body := conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+otherWorkID.String()+"/conversions/preview",
		map[string]string{"target_platform": "wechat_mp", "target_format": "briefing"}, nil, nil)
	if st != http.StatusNotFound {
		t.Fatalf("跨工作区应 404, got %d %s", st, body)
	}
}

func TestContentConversionViewer403(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "content_conversion")
	ctx := context.Background()
	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT id FROM app_user ORDER BY created_at LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	wid := seedConversionWork(t, ctx, f.wechat.ID, "观察者作品", "立场", "要点", "事实", "正文")

	hs := conversionTestRouter(conversionTestIdentity(ws, "viewer", userID))
	defer hs.Close()

	st, body := conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+wid.String()+"/conversions/preview",
		map[string]string{"target_platform": "wechat_mp", "target_format": "briefing"}, nil, nil)
	if st != http.StatusForbidden {
		t.Fatalf("viewer 应 403, got %d %s", st, body)
	}
}

func TestContentConversionSourceChanged409(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "content_conversion")
	ctx := context.Background()
	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT id FROM app_user ORDER BY created_at LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	wid := seedConversionWork(t, ctx, f.wechat.ID, "源变更作品", "立场", "要点：3 个事实", "关键事实", "2026 年发布。")

	// 旧预览记录：input_hash 与当前作品不一致。
	var previewID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO work_conversion
		(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, status, created_by)
		VALUES ($1,$2,'wechat_mp','briefing',$3,$4,'stale-hash','previewed',$5) RETURNING id`,
		ws, wid, conversionMatrixVersion, conversionPromptVersion, userID).Scan(&previewID); err != nil {
		t.Fatal(err)
	}

	hs := conversionTestRouter(conversionTestIdentity(ws, "owner", userID))
	defer hs.Close()

	st, body := conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+wid.String()+"/conversions",
		map[string]string{"preview_id": previewID.String(), "target_platform": "wechat_mp", "target_format": "briefing"}, nil, nil)
	if st != http.StatusConflict {
		t.Fatalf("源变更应 409, got %d %s", st, body)
	}
	var apiErr struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &apiErr)
	if apiErr.Error.Code != "conversion_source_changed" {
		t.Fatalf("code 应为 conversion_source_changed, got %q", apiErr.Error.Code)
	}
}

func TestContentConversionNonceIdempotent(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "content_conversion")
	ctx := context.Background()
	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT id FROM app_user ORDER BY created_at LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	wid := seedConversionWork(t, ctx, f.wechat.ID, "幂等验收作品", "立场", "要点", "事实", "正文")

	secs, err := env.srv.loadSections(ctx, nil, wid)
	if err != nil {
		t.Fatal(err)
	}
	currentHash := conversionInputHash("幂等验收作品", "立场", secs)

	// 预览行：nonce 留空（唯一索引按 nonce 幂等，已存在的 created 记录携带同 nonce）。
	var previewID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO work_conversion
		(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, status, created_by)
		VALUES ($1,$2,'wechat_mp','briefing',$3,$4,$5,'previewed',$6) RETURNING id`,
		ws, wid, conversionMatrixVersion, conversionPromptVersion, currentHash, userID).Scan(&previewID); err != nil {
		t.Fatal(err)
	}
	// 同 nonce 已存在的 created 记录（幂等命中目标）。
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO work_conversion
		(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status, created_by)
		VALUES ($1,$2,'wechat_mp','briefing',$3,$4,$5,'nonce-b14','created',$6)`,
		ws, wid, conversionMatrixVersion, conversionPromptVersion, currentHash, userID); err != nil {
		t.Fatal(err)
	}

	hs := conversionTestRouter(conversionTestIdentity(ws, "owner", userID))
	defer hs.Close()

	st, body := conversionCall(t, hs, http.MethodPost, "/api/v1/works/"+wid.String()+"/conversions",
		map[string]string{
			"preview_id":      previewID.String(),
			"nonce":           "nonce-b14",
			"target_platform": "wechat_mp",
			"target_format":   "briefing",
		}, nil, nil)
	if st != http.StatusOK {
		t.Fatalf("幂等命中应 200, got %d %s", st, body)
	}
	var dto struct {
		Status       string     `json:"status"`
		TargetWorkID *uuid.UUID `json:"target_work_id"`
	}
	_ = json.Unmarshal(body, &dto)
	if dto.Status != conversionStatusCreated {
		t.Fatalf("应返回已存在的 created 记录, got %q", dto.Status)
	}
}

func readFileSource(p string) (string, error) {
	b, err := os.ReadFile(p)
	return string(b), err
}

func TestContentConversionRouteAndTableGuard(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	dir := filepath.Dir(file)

	appSource, err := readFileSource(filepath.Join(dir, "content_conversion.go"))
	if err != nil {
		t.Fatal(err)
	}
	migrationSource, err := readFileSource(filepath.Join(dir, "..", "db", "migrations", "00154_work_conversion.sql"))
	if err != nil {
		t.Fatal(err)
	}

	// 整词匹配禁词：draft/batch/bulk/schedule/cron；drafting、allowed 等派生词不误伤。
	forbiddenRe := regexp.MustCompile(`(?i)\b(draft|batch|bulk|schedule|cron)\b`)
	for _, path := range []string{
		"/works/{id}/conversions/preview",
		"/works/{id}/conversions",
	} {
		if forbiddenRe.MatchString(path) {
			t.Fatalf("路由路径 %s 含禁词", path)
		}
	}
	for _, src := range []string{appSource, migrationSource} {
		if forbiddenRe.MatchString(src) {
			t.Fatalf("源码/迁移含禁词: %s", forbiddenRe.FindString(src))
		}
	}
}

func TestContentConversionPromptIncludesSourceContent(t *testing.T) {
	m := &workMeta{Title: "真实来源标题", Viewpoint: "真实来源观点"}
	row := &conversionRow{TargetPlatform: "wechat_mp", TargetFormat: "qa_article"}
	secs := []Section{{Heading: "来源小标题", KeyPoint: "来源要点", ContentMD: "来源正文 42% 事实"}}
	prompt := conversionPrompt(m, row, secs)
	for _, want := range []string{"真实来源标题", "真实来源观点", "来源小标题", "来源要点", "来源正文 42% 事实", "不得输出【待补充】"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("conversionPrompt 缺少来源内容或约束 %q: %s", want, prompt)
		}
	}
}
