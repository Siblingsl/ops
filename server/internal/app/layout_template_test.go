package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"ops/internal/layout"
)

// B-12 / D-235：排版模板接口权限矩阵与工作区隔离。
// 路由挂载由 UINT-W4 在 server.go 鉴权分组内调用 registerLayoutTemplateRoutes；
// 这里按既有在途工单惯例直接调用 handler + ctxMember 身份注入，不依赖路由已注册。

type layoutCall struct {
	status int
	body   []byte
}

func (env *testEnv) callLayout(t *testing.T, h handlerFunc, id *identity, method, path string, body any, params map[string]string) layoutCall {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rdr)
	routeCtx := chi.NewRouteContext()
	for k, v := range params {
		routeCtx.URLParams.Add(k, v)
	}
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, routeCtx))
	req = req.WithContext(context.WithValue(req.Context(), ctxMember, id))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, req)
	return layoutCall{status: rr.Code, body: rr.Body.Bytes()}
}

func assertLayoutErr(t *testing.T, call layoutCall, wantCode string) {
	t.Helper()
	if call.status == http.StatusOK {
		t.Fatalf("want error %s, got 200: %s", wantCode, call.body)
	}
	var payload struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(call.body, &payload); err != nil {
		t.Fatalf("error body: %v / %s", err, call.body)
	}
	if payload.Error.Code != wantCode {
		t.Fatalf("error code = %s, want %s; body=%s", payload.Error.Code, wantCode, call.body)
	}
}

func layoutValidInput() layoutTemplateInput {
	return layoutTemplateInput{
		Name:     "欢迎模板",
		Platform: "wechat_mp",
		Blocks: []layout.Block{
			{ID: "b1", Type: layout.BlockHeading, Props: map[string]any{"text": "欢迎标题"}},
			{ID: "b2", Type: layout.BlockParagraph, Props: map[string]any{"text": "正文段落"}},
		},
		Theme:         layout.Theme{Name: "默认主题", Tokens: layout.DefaultThemeTokens()},
		SchemaVersion: layout.SchemaVersion,
	}
}

func decodeLayoutDTO(t *testing.T, call layoutCall) layoutTemplateDTO {
	t.Helper()
	if call.status != http.StatusOK {
		t.Fatalf("want 200, got %d: %s", call.status, call.body)
	}
	var dto layoutTemplateDTO
	if err := json.Unmarshal(call.body, &dto); err != nil {
		t.Fatalf("decode dto: %v / %s", err, call.body)
	}
	return dto
}

// TestLayoutTemplateCRUD：owner 可新建/读取/更新/复制/导出/渲染/删除；editor 不可删，viewer 写入 403。
func TestLayoutTemplateCRUD(t *testing.T) {
	owner := ownerIdentity(t)

	create := env.callLayout(t, env.srv.createLayoutTemplate, owner, "POST", "/api/v1/layout-templates", layoutValidInput(), nil)
	dto := decodeLayoutDTO(t, create)
	if dto.Name != "欢迎模板" || dto.Platform != "wechat_mp" || dto.Revision != 1 {
		t.Fatalf("新建模板异常：%+v", dto)
	}
	if len(dto.Blocks) != 2 {
		t.Fatalf("区块数=%d，want 2", len(dto.Blocks))
	}

	// 读取单条。
	got := env.callLayout(t, env.srv.getLayoutTemplate, owner, "GET", "/api/v1/layout-templates/"+dto.ID.String(), nil,
		map[string]string{"id": dto.ID.String()})
	gotDTO := decodeLayoutDTO(t, got)
	if gotDTO.ID != dto.ID {
		t.Fatalf("读取模板 id 异常：%+v", gotDTO)
	}

	// 更新（revision 自增）。
	updated := layoutValidInput()
	updated.Name = "欢迎模板二"
	put := env.callLayout(t, env.srv.updateLayoutTemplate, owner, "PUT", "/api/v1/layout-templates/"+dto.ID.String(), updated,
		map[string]string{"id": dto.ID.String()})
	putDTO := decodeLayoutDTO(t, put)
	if putDTO.Name != "欢迎模板二" || putDTO.Revision != 2 {
		t.Fatalf("更新模板异常：%+v", putDTO)
	}

	// 列表包含该模板。
	list := env.callLayout(t, env.srv.listLayoutTemplates, owner, "GET", "/api/v1/layout-templates", nil, nil)
	var listDTOs []layoutTemplateDTO
	if list.status != http.StatusOK {
		t.Fatalf("列表: %d %s", list.status, list.body)
	}
	if err := json.Unmarshal(list.body, &listDTOs); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range listDTOs {
		if item.ID == dto.ID {
			found = true
		}
	}
	if !found {
		t.Fatal("列表未包含新建模板")
	}

	// 渲染：内联 HTML，文本转义，无 script。
	render := env.callLayout(t, env.srv.renderLayoutTemplate, owner, "POST", "/api/v1/layout-templates/"+dto.ID.String()+"/render", nil,
		map[string]string{"id": dto.ID.String()})
	if render.status != http.StatusOK {
		t.Fatalf("渲染: %d %s", render.status, render.body)
	}
	var renderOut struct {
		HTML string `json:"html"`
	}
	if err := json.Unmarshal(render.body, &renderOut); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(renderOut.HTML, "<section") || !strings.Contains(renderOut.HTML, "欢迎标题") {
		t.Fatalf("渲染 HTML 异常：%s", renderOut.HTML)
	}
	if strings.Contains(strings.ToLower(renderOut.HTML), "<script") {
		t.Fatalf("渲染输出含 script：%s", renderOut.HTML)
	}

	// 导出 JSON 负载。
	export := env.callLayout(t, env.srv.exportLayoutTemplate, owner, "GET", "/api/v1/layout-templates/"+dto.ID.String()+"/export", nil,
		map[string]string{"id": dto.ID.String()})
	var payload layoutTemplatePayload
	if export.status != http.StatusOK {
		t.Fatalf("导出: %d %s", export.status, export.body)
	}
	if err := json.Unmarshal(export.body, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.SchemaVersion != layout.SchemaVersion || payload.Name != "欢迎模板二" {
		t.Fatalf("导出负载异常：%+v", payload)
	}

	// 复制：新副本、名字带「副本」、创建者为当前用户。
	copy := env.callLayout(t, env.srv.copyLayoutTemplate, owner, "POST", "/api/v1/layout-templates/"+dto.ID.String()+"/copy", nil,
		map[string]string{"id": dto.ID.String()})
	copyDTO := decodeLayoutDTO(t, copy)
	if copyDTO.ID == dto.ID || !strings.HasSuffix(copyDTO.Name, "（副本）") {
		t.Fatalf("复制模板异常：%+v", copyDTO)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM layout_template WHERE id=$1 OR id=$2`, dto.ID, copyDTO.ID)
	})

	// editor 非创建者：删除 404；viewer：写入 403。
	editorIdentity, _ := seedWorkspaceMember(t, "editor")
	editorDel := env.callLayout(t, env.srv.deleteLayoutTemplate, editorIdentity, "DELETE", "/api/v1/layout-templates/"+dto.ID.String(), nil,
		map[string]string{"id": dto.ID.String()})
	assertLayoutErr(t, editorDel, "not_found")

	viewerIdentity, _ := seedWorkspaceMember(t, "viewer")
	viewerDel := env.callLayout(t, env.srv.deleteLayoutTemplate, viewerIdentity, "DELETE", "/api/v1/layout-templates/"+dto.ID.String(), nil,
		map[string]string{"id": dto.ID.String()})
	assertLayoutErr(t, viewerDel, "forbidden")

	// owner 删除成功；再读 404。
	ownerDel := env.callLayout(t, env.srv.deleteLayoutTemplate, owner, "DELETE", "/api/v1/layout-templates/"+dto.ID.String(), nil,
		map[string]string{"id": dto.ID.String()})
	if ownerDel.status != http.StatusOK {
		t.Fatalf("owner 删除: %d %s", ownerDel.status, ownerDel.body)
	}
	gone := env.callLayout(t, env.srv.getLayoutTemplate, owner, "GET", "/api/v1/layout-templates/"+dto.ID.String(), nil,
		map[string]string{"id": dto.ID.String()})
	assertLayoutErr(t, gone, "not_found")
}

// TestLayoutTemplateImportVersionMismatch：schema_version 不符必须 422。
func TestLayoutTemplateImportVersionMismatch(t *testing.T) {
	owner := ownerIdentity(t)
	in := layoutValidInput()
	in.SchemaVersion = 99
	call := env.callLayout(t, env.srv.importLayoutTemplate, owner, "POST", "/api/v1/layout-templates/import", in, nil)
	assertLayoutErr(t, call, "schema_mismatch")
}

// TestLayoutTemplateIsolation：跨工作区模板不可见（404），列表不包含。
func TestLayoutTemplateIsolation(t *testing.T) {
	owner := ownerIdentity(t)

	var foreignWS uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`INSERT INTO workspace(name) VALUES('排版模板隔离') RETURNING id`).Scan(&foreignWS); err != nil {
		t.Fatal(err)
	}
	rawBlocks, _ := json.Marshal([]layout.Block{{ID: "f1", Type: layout.BlockHeading, Props: map[string]any{"text": "外部标题"}}})
	rawTheme, _ := json.Marshal(layout.Theme{Name: "外部主题", Tokens: layout.DefaultThemeTokens()})
	var foreignID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`INSERT INTO layout_template (workspace_id, name, platform, blocks, theme, schema_version, created_by, revision)
		 VALUES ($1,'外部模板','wechat_mp',$2,$3,$4,$5,1) RETURNING id`,
		foreignWS, rawBlocks, rawTheme, layout.SchemaVersion, owner.UserID).Scan(&foreignID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM layout_template WHERE id=$1`, foreignID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM workspace WHERE id=$1`, foreignWS)
	})

	// 注意：外部行 created_by 挂在 owner 名下，但 workspace 不同；解析必须按 workspace 隔离 404。
	foreignGet := env.callLayout(t, env.srv.getLayoutTemplate, owner, "GET", "/api/v1/layout-templates/"+foreignID.String(), nil,
		map[string]string{"id": foreignID.String()})
	assertLayoutErr(t, foreignGet, "not_found")

	list := env.callLayout(t, env.srv.listLayoutTemplates, owner, "GET", "/api/v1/layout-templates", nil, nil)
	var listDTOs []layoutTemplateDTO
	if list.status != http.StatusOK {
		t.Fatalf("列表: %d %s", list.status, list.body)
	}
	if err := json.Unmarshal(list.body, &listDTOs); err != nil {
		t.Fatal(err)
	}
	for _, item := range listDTOs {
		if item.ID == foreignID {
			t.Fatal("跨工作区模板不应出现在列表")
		}
	}
}

// TestLayoutTemplateValidation：非法平台 / 非法区块类型 / 空名称必须 422。
func TestLayoutTemplateValidation(t *testing.T) {
	owner := ownerIdentity(t)

	badPlatform := layoutValidInput()
	badPlatform.Platform = "douyin"
	assertLayoutErr(t, env.callLayout(t, env.srv.createLayoutTemplate, owner, "POST", "/api/v1/layout-templates", badPlatform, nil), "validation_failed")

	badBlock := layoutValidInput()
	badBlock.Blocks = []layout.Block{{ID: "x1", Type: layout.BlockType("video"), Props: map[string]any{}}}
	assertLayoutErr(t, env.callLayout(t, env.srv.createLayoutTemplate, owner, "POST", "/api/v1/layout-templates", badBlock, nil), "validation_failed")

	emptyName := layoutValidInput()
	emptyName.Name = "   "
	assertLayoutErr(t, env.callLayout(t, env.srv.createLayoutTemplate, owner, "POST", "/api/v1/layout-templates", emptyName, nil), "validation_failed")
}
