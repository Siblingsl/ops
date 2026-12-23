package app

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/xuri/excelize/v2"
)

// A-02 / UA-02-3：外部数据导入预览 / 提交 / 幂等 / 权限 / 工作区隔离。
// 路由挂载由 UINT-W4 在 server.go 鉴权分组内调用 registerExternalDataRoutes；
// 这里按既有在途工单惯例直接调用 handler + ctxMember 身份注入，不依赖路由已注册。

const extFixtureQianGuaAccount = `昵称,粉丝数,点赞数,收藏数,评论数,采集时间
示例账号A,12000,34000,8600,1200,2026-12-20 10:00:00
示例账号B,8600,21000,5400,860,2026-12-20 10:00:00
`

// externalMultipartRequest 构造 multipart 预览请求。
func externalMultipartRequest(t *testing.T, provider, fileName, csvText string) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", fileName)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fw.Write([]byte(csvText)); err != nil {
		t.Fatal(err)
	}
	_ = mw.WriteField("provider", provider)
	_ = mw.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/external-imports/preview", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return req
}

// callExternal 直接调用 handler 并注入身份；params 写入 chi 路由上下文。
func (env *testEnv) callExternal(t *testing.T, h handlerFunc, id *identity, method, path string, req *http.Request, params map[string]string) (int, []byte) {
	t.Helper()
	if req == nil {
		req = httptest.NewRequest(method, path, nil)
	}
	routeCtx := chi.NewRouteContext()
	for k, v := range params {
		routeCtx.URLParams.Add(k, v)
	}
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, routeCtx))
	req = req.WithContext(context.WithValue(req.Context(), ctxMember, id))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, req)
	return rr.Code, rr.Body.Bytes()
}

func assertExternalErr(t *testing.T, status int, body []byte, wantCode string) {
	t.Helper()
	if status == http.StatusOK {
		t.Fatalf("want error %s, got 200: %s", wantCode, body)
	}
	var payload struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("error body: %v / %s", err, body)
	}
	if payload.Error.Code != wantCode {
		t.Fatalf("error code = %s, want %s; body=%s", payload.Error.Code, wantCode, body)
	}
}

// TestExternalImportPreviewCommitIdempotent：预览解析 -> 提交落库 -> 重复提交幂等。
func TestExternalImportPreviewCommitIdempotent(t *testing.T) {
	owner := ownerIdentity(t)

	req := externalMultipartRequest(t, "qiangua", "accounts.csv", extFixtureQianGuaAccount)
	st, body := env.callExternal(t, env.srv.previewExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/preview", req, nil)
	if st != http.StatusOK {
		t.Fatalf("preview: %d %s", st, body)
	}
	var preview externalImportDTO
	if err := json.Unmarshal(body, &preview); err != nil {
		t.Fatalf("decode: %v", err)
	}
	// 乱序隔离（A22）：清理本用例落库的批次与事实行，避免重复跑/后续用例在共享库残留，
	// 导致下次预览按文件摘要命中已有批次（Idempotent=true、Records 被清空）。
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_account_fact WHERE import_id=$1`, preview.ID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_data_import WHERE id=$1`, preview.ID)
	})
	if len(preview.Records) != 2 {
		t.Fatalf("records=%d, want 2", len(preview.Records))
	}
	if len(preview.Errors) != 0 {
		t.Fatalf("errors=%v, want none", preview.Errors)
	}
	if preview.Mapping["external_key"] != "昵称" {
		t.Fatalf("mapping external_key=%s", preview.Mapping["external_key"])
	}
	if preview.Idempotent {
		t.Fatal("首次预览不应标记幂等")
	}

	// 提交落库。
	st, body = env.callExternal(t, env.srv.commitExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/"+preview.ID.String()+"/commit", nil,
		map[string]string{"id": preview.ID.String()})
	if st != http.StatusOK {
		t.Fatalf("commit: %d %s", st, body)
	}
	var committed struct {
		ImportID     uuid.UUID `json:"import_id"`
		Status       string    `json:"status"`
		AccountCount int       `json:"account_count"`
		WorkCount    int       `json:"work_count"`
	}
	if err := json.Unmarshal(body, &committed); err != nil {
		t.Fatalf("decode commit: %v", err)
	}
	if committed.Status != "committed" || committed.AccountCount != 2 || committed.WorkCount != 0 {
		t.Fatalf("commit summary: %+v", committed)
	}

	var factCount int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM external_account_fact WHERE import_id=$1`, preview.ID).Scan(&factCount); err != nil {
		t.Fatal(err)
	}
	if factCount != 2 {
		t.Fatalf("account facts=%d, want 2", factCount)
	}

	// 重复提交：幂等返回，不新增事实行。
	st, body = env.callExternal(t, env.srv.commitExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/"+preview.ID.String()+"/commit", nil,
		map[string]string{"id": preview.ID.String()})
	if st != http.StatusOK {
		t.Fatalf("re-commit: %d %s", st, body)
	}
	var again struct {
		Idempotent   bool `json:"idempotent"`
		AccountCount int  `json:"account_count"`
	}
	if err := json.Unmarshal(body, &again); err != nil {
		t.Fatalf("decode re-commit: %v", err)
	}
	if !again.Idempotent || again.AccountCount != 0 {
		t.Fatalf("re-commit summary: %+v", again)
	}
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM external_account_fact WHERE import_id=$1`, preview.ID).Scan(&factCount); err != nil {
		t.Fatal(err)
	}
	if factCount != 2 {
		t.Fatalf("重复提交后 facts=%d, want 2", factCount)
	}

	// 历史与来源列表可读。
	st, body = env.callExternal(t, env.srv.listExternalImports, owner, http.MethodGet,
		"/api/v1/external-imports", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("list imports: %d %s", st, body)
	}
	var imports []externalImportDTO
	if err := json.Unmarshal(body, &imports); err != nil {
		t.Fatalf("decode imports: %v", err)
	}
	if len(imports) != 1 {
		t.Fatalf("imports=%d, want 1", len(imports))
	}
	st, body = env.callExternal(t, env.srv.listExternalSources, owner, http.MethodGet,
		"/api/v1/external-sources", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("list sources: %d %s", st, body)
	}
	var sources []externalSourceDTO
	if err := json.Unmarshal(body, &sources); err != nil {
		t.Fatalf("decode sources: %v", err)
	}
	if len(sources) != 1 || sources[0].Provider != "qiangua" {
		t.Fatalf("sources=%+v", sources)
	}
}

// TestExternalImportViewerForbidden：viewer 对预览/提交/历史/来源一律 403。
func TestExternalImportViewerForbidden(t *testing.T) {
	viewer, _ := seedWorkspaceMember(t, "viewer")

	req := externalMultipartRequest(t, "qiangua", "accounts.csv", extFixtureQianGuaAccount)
	st, body := env.callExternal(t, env.srv.previewExternalImport, viewer, http.MethodPost,
		"/api/v1/external-imports/preview", req, nil)
	assertExternalErr(t, st, body, "forbidden")

	st, body = env.callExternal(t, env.srv.commitExternalImport, viewer, http.MethodPost,
		"/api/v1/external-imports/"+uuid.NewString()+"/commit", nil,
		map[string]string{"id": uuid.NewString()})
	assertExternalErr(t, st, body, "forbidden")

	st, body = env.callExternal(t, env.srv.listExternalImports, viewer, http.MethodGet,
		"/api/v1/external-imports", nil, nil)
	assertExternalErr(t, st, body, "forbidden")

	st, body = env.callExternal(t, env.srv.listExternalSources, viewer, http.MethodGet,
		"/api/v1/external-sources", nil, nil)
	assertExternalErr(t, st, body, "forbidden")
}

// TestExternalImportWorkspaceIsolation：其他工作区看不到本工作区批次，提交返回 not_found。
func TestExternalImportWorkspaceIsolation(t *testing.T) {
	owner := ownerIdentity(t)

	// 直接在主人工作区落一条预览批次（含一条账号事实记录）。
	var sourceID, importID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`INSERT INTO external_data_source (workspace_id, provider, name, created_by)
		 VALUES ($1,'chanmama','蝉妈妈隔离测试',$2) RETURNING id`,
		owner.WorkspaceID, owner.UserID).Scan(&sourceID); err != nil {
		t.Fatal(err)
	}
	previewJSON := `{"records":[{"kind":"account","row":2,"external_key":"隔离账号","display_name":"隔离账号","platform":"douyin","metrics":{"fans":100}}],"errors":[],"row_count":1}`
	if err := env.srv.db.QueryRow(context.Background(),
		`INSERT INTO external_data_import (workspace_id, source_id, format, file_name, file_sha256, mapping, row_count, status, preview, created_by)
		 VALUES ($1,$2,'csv','iso.csv','sha-iso','{}',1,'preview',$3,$4) RETURNING id`,
		owner.WorkspaceID, sourceID, previewJSON, owner.UserID).Scan(&importID); err != nil {
		t.Fatal(err)
	}

	// 乱序隔离（A22）：本用例在主人工作区落的预览批次/来源若残留，会把后续用例
	// （如 TestExternalImportPreviewCommitIdempotent 的历史列表 count=1 断言）挤成 2；
	// 用例结束清理这些夹具行，不污染共享工作区。
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_data_import WHERE id=$1`, importID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_data_source WHERE id=$1`, sourceID)
	})

	// 第二个工作区及其成员。
	ctx := context.Background()
	var otherWS, otherUser uuid.UUID
	if err := env.srv.db.QueryRow(ctx,
		`INSERT INTO workspace (name, created_by_user_id) VALUES ('隔离工作区',$1) RETURNING id`,
		owner.UserID).Scan(&otherWS); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(ctx,
		`INSERT INTO app_user (username, password_hash) VALUES ($1,'x') RETURNING id`,
		"ext-iso-"+uuid.NewString()[:8]).Scan(&otherUser); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx,
		`INSERT INTO workspace_member (workspace_id, user_id, role, status) VALUES ($1,$2,'owner','active')`,
		otherWS, otherUser); err != nil {
		t.Fatal(err)
	}
	other := &identity{UserID: otherUser, WorkspaceID: otherWS, Role: "owner"}

	st, body := env.callExternal(t, env.srv.listExternalImports, other, http.MethodGet,
		"/api/v1/external-imports", nil, nil)
	if st != http.StatusOK {
		t.Fatalf("list other ws: %d %s", st, body)
	}
	var imports []externalImportDTO
	if err := json.Unmarshal(body, &imports); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(imports) != 0 {
		t.Fatalf("其他工作区不应看到本工作区批次，got %d", len(imports))
	}

	st, body = env.callExternal(t, env.srv.commitExternalImport, other, http.MethodPost,
		"/api/v1/external-imports/"+importID.String()+"/commit", nil,
		map[string]string{"id": importID.String()})
	assertExternalErr(t, st, body, "not_found")
}

// externalXLSXFixture 在测试内生成一张 XLSX 内存包（写入 -> 读回），不提交二进制夹具。
func externalXLSXFixture(t *testing.T, rows [][]string) []byte {
	t.Helper()
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	for r, row := range rows {
		for c, v := range row {
			cell, err := excelize.CoordinatesToCellName(c+1, r+1)
			if err != nil {
				t.Fatal(err)
			}
			if err := f.SetCellValue(sheet, cell, v); err != nil {
				t.Fatal(err)
			}
		}
	}
	buf, err := f.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// TestExternalImportXLSXPreviewCommit：XLSX 预览解析 -> 提交落库 -> 重复提交幂等（端到端最小链路）。
func TestExternalImportXLSXPreviewCommit(t *testing.T) {
	owner := ownerIdentity(t)
	rows := [][]string{
		{"昵称", "粉丝数", "点赞数", "收藏数", "评论数", "采集时间"},
		{"示例账号A", "12,000", "34000", "8600", "1200", "2026-12-20 10:00:00"},
		{"示例账号B", "8,600", "21000", "5400", "860", "2026-12-20 10:00:00"},
	}
	raw := externalXLSXFixture(t, rows)
	req := externalMultipartRequest(t, "qiangua", "accounts.xlsx", string(raw))
	st, body := env.callExternal(t, env.srv.previewExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/preview", req, nil)
	if st != http.StatusOK {
		t.Fatalf("preview: %d %s", st, body)
	}
	var preview externalImportDTO
	if err := json.Unmarshal(body, &preview); err != nil {
		t.Fatalf("decode: %v", err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_account_fact WHERE import_id=$1`, preview.ID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_data_import WHERE id=$1`, preview.ID)
		if preview.SourceID != nil {
			_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_data_source WHERE id=$1`, *preview.SourceID)
		}
	})
	if len(preview.Records) != 2 {
		t.Fatalf("records=%d, want 2", len(preview.Records))
	}
	if len(preview.Errors) != 0 {
		t.Fatalf("errors=%v, want none", preview.Errors)
	}
	if preview.Format != "xlsx" {
		t.Fatalf("format=%s, want xlsx", preview.Format)
	}
	if preview.Mapping["external_key"] != "昵称" {
		t.Fatalf("mapping external_key=%s", preview.Mapping["external_key"])
	}

	// 提交落库。
	st, body = env.callExternal(t, env.srv.commitExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/"+preview.ID.String()+"/commit", nil,
		map[string]string{"id": preview.ID.String()})
	if st != http.StatusOK {
		t.Fatalf("commit: %d %s", st, body)
	}
	var committed struct {
		ImportID     uuid.UUID `json:"import_id"`
		Status       string    `json:"status"`
		AccountCount int       `json:"account_count"`
		WorkCount    int       `json:"work_count"`
	}
	if err := json.Unmarshal(body, &committed); err != nil {
		t.Fatalf("decode commit: %v", err)
	}
	if committed.Status != "committed" || committed.AccountCount != 2 || committed.WorkCount != 0 {
		t.Fatalf("commit summary: %+v", committed)
	}

	var factCount int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM external_account_fact WHERE import_id=$1`, preview.ID).Scan(&factCount); err != nil {
		t.Fatal(err)
	}
	if factCount != 2 {
		t.Fatalf("account facts=%d, want 2", factCount)
	}

	// 重复提交：幂等返回，不新增事实行。
	st, body = env.callExternal(t, env.srv.commitExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/"+preview.ID.String()+"/commit", nil,
		map[string]string{"id": preview.ID.String()})
	if st != http.StatusOK {
		t.Fatalf("re-commit: %d %s", st, body)
	}
	var again struct {
		Idempotent   bool `json:"idempotent"`
		AccountCount int  `json:"account_count"`
	}
	if err := json.Unmarshal(body, &again); err != nil {
		t.Fatalf("decode re-commit: %v", err)
	}
	if !again.Idempotent || again.AccountCount != 0 {
		t.Fatalf("re-commit summary: %+v", again)
	}
}

// TestExternalImportXLSXCorrupt：损坏 / 非 OOXML 包收口为 malformed_xlsx（422）。
func TestExternalImportXLSXCorrupt(t *testing.T) {
	owner := ownerIdentity(t)
	req := externalMultipartRequest(t, "qiangua", "report.xlsx", "fake-xlsx-bytes-not-a-zip")
	st, body := env.callExternal(t, env.srv.previewExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/preview", req, nil)
	assertExternalErr(t, st, body, "malformed_xlsx")
}

// TestExternalImportLinkText：链接文本入口解析为作品事实。
func TestExternalImportLinkText(t *testing.T) {
	owner := ownerIdentity(t)
	bodyReq := map[string]any{
		"format":   "link_text",
		"provider": "qiangua",
		"text":     "示例笔记一 https://www.xiaohongshu.com/explore/2002",
	}
	b, _ := json.Marshal(bodyReq)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/external-imports/preview", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	st, body := env.callExternal(t, env.srv.previewExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/preview", req, nil)
	if st != http.StatusOK {
		t.Fatalf("preview link: %d %s", st, body)
	}
	var preview externalImportDTO
	if err := json.Unmarshal(body, &preview); err != nil {
		t.Fatalf("decode: %v", err)
	}
	// 乱序隔离（A22）：预览会落一条 preview 批次；不清理会挤到后续用例的历史列表计数。
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_account_fact WHERE import_id=$1`, preview.ID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_data_import WHERE id=$1`, preview.ID)
		if preview.SourceID != nil {
			_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM external_data_source WHERE id=$1`, *preview.SourceID)
		}
	})
	if len(preview.Records) != 1 || preview.Records[0].Kind != "work" {
		t.Fatalf("records=%+v", preview.Records)
	}
	if preview.Records[0].Title != "示例笔记一" {
		t.Fatalf("title=%s", preview.Records[0].Title)
	}
}

// TestExternalImportInvalidProvider：提供方取值非法时 422。
func TestExternalImportInvalidProvider(t *testing.T) {
	owner := ownerIdentity(t)
	req := externalMultipartRequest(t, "unknown_provider", "accounts.csv", extFixtureQianGuaAccount)
	st, body := env.callExternal(t, env.srv.previewExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/preview", req, nil)
	assertExternalErr(t, st, body, "validation_failed")
}
