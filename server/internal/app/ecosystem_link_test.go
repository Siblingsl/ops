package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// C-05（UC-05-3）：公众号 ↔ 视频号生态绑定 API。
// 权限 requireOwner + 工作区隔离；路由挂载由 UINT-W4 在 server.go 鉴权分组内调用
// registerWechatChannelsRoutes；这里按既有在途工单惯例直接调用 handler + ctxMember 身份注入。

type ecosystemCall struct {
	status int
	body   []byte
}

func (env *testEnv) callEco(t *testing.T, h handlerFunc, id *identity, method, path string, body any, params map[string]string) ecosystemCall {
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
	return ecosystemCall{status: rr.Code, body: rr.Body.Bytes()}
}

func assertEcoErr(t *testing.T, call ecosystemCall, wantCode string) {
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

// insertChannelsAccount 插入视频号占位账号。
// 当前 DB 平台 CHECK 已在 00142 Up 摘除（UC-04-4 放开 wechat_channels 时再补约束）；
// 用例结束后删除占位账号，避免污染同库其它用例。
func insertChannelsAccount(t *testing.T) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	var id uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO platform_account
		(workspace_id, platform, name, content_format)
		VALUES ($1,'wechat_channels','测试视频号','long_video') RETURNING id`, ownerWS(t)).Scan(&id); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM platform_account WHERE id=$1`, id)
	})
	return id
}

func TestEcosystemLinkOwnerCRUDAndAttribution(t *testing.T) {
	fx := env.accounts(t)
	channelsID := insertChannelsAccount(t)
	owner := ownerIdentity(t)

	// 创建绑定。
	createBody := map[string]any{
		"wechat_mp_account_id": fx.wechat.ID,
		"channels_account_id":  channelsID,
		"extension_link":       "https://mp.weixin.qq.com/s/c05-sample",
	}
	call := env.callEco(t, env.srv.createEcosystemLink, owner, http.MethodPost, "/api/v1/workspaces/ecosystem-links", createBody, nil)
	if call.status != http.StatusOK {
		t.Fatalf("create status = %d, body=%s", call.status, call.body)
	}
	var created struct {
		Link ecosystemLinkDTO `json:"link"`
	}
	if err := json.Unmarshal(call.body, &created); err != nil {
		t.Fatal(err)
	}
	if created.Link.WechatMPAccountID != fx.wechat.ID || created.Link.ChannelsAccountID != channelsID {
		t.Fatalf("link accounts mismatch: %+v", created.Link)
	}
	if created.Link.MPAccountName != "测试公众号" || created.Link.ChannelsAccountName != "测试视频号" {
		t.Fatalf("link names: %+v", created.Link)
	}

	// 列表回读。
	listCall := env.callEco(t, env.srv.listEcosystemLinks, owner, http.MethodGet, "/api/v1/workspaces/ecosystem-links", nil, nil)
	if listCall.status != http.StatusOK {
		t.Fatalf("list status = %d, body=%s", listCall.status, listCall.body)
	}
	var list struct {
		Links []ecosystemLinkDTO `json:"links"`
	}
	if err := json.Unmarshal(listCall.body, &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Links) != 1 {
		t.Fatalf("links = %d，want 1", len(list.Links))
	}

	// 同对账号重复绑定走 upsert，不新增行。
	upsertBody := map[string]any{
		"wechat_mp_account_id": fx.wechat.ID,
		"channels_account_id":  channelsID,
		"extension_link":       "https://mp.weixin.qq.com/s/c05-upsert",
	}
	upsertCall := env.callEco(t, env.srv.createEcosystemLink, owner, http.MethodPost, "/api/v1/workspaces/ecosystem-links", upsertBody, nil)
	if upsertCall.status != http.StatusOK {
		t.Fatalf("upsert status = %d, body=%s", upsertCall.status, upsertCall.body)
	}
	listCall2 := env.callEco(t, env.srv.listEcosystemLinks, owner, http.MethodGet, "/api/v1/workspaces/ecosystem-links", nil, nil)
	if err := json.Unmarshal(listCall2.body, &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Links) != 1 {
		t.Fatalf("upsert 后 links = %d，want 1", len(list.Links))
	}

	// 归因只读聚合：两侧已发布作品计数。
	attrCall := env.callEco(t, env.srv.listEcosystemAttribution, owner, http.MethodGet, "/api/v1/workspaces/ecosystem-links/attribution", nil, nil)
	if attrCall.status != http.StatusOK {
		t.Fatalf("attribution status = %d, body=%s", attrCall.status, attrCall.body)
	}
	var attr struct {
		Links []struct {
			Link ecosystemLinkDTO `json:"link"`
			Works struct {
				MPPublishedWorks       int `json:"wechat_mp_published_works"`
				ChannelsPublishedWorks  int `json:"channels_published_works"`
			} `json:"published_works"`
		} `json:"links"`
	}
	if err := json.Unmarshal(attrCall.body, &attr); err != nil {
		t.Fatal(err)
	}
	if len(attr.Links) != 1 {
		t.Fatalf("attribution links = %d，want 1", len(attr.Links))
	}

	// 解绑。
	delCall := env.callEco(t, env.srv.deleteEcosystemLink, owner, http.MethodDelete, "/api/v1/workspaces/ecosystem-links/"+created.Link.ID.String(), nil, map[string]string{"id": created.Link.ID.String()})
	if delCall.status != http.StatusOK {
		t.Fatalf("delete status = %d, body=%s", delCall.status, delCall.body)
	}
	listCall3 := env.callEco(t, env.srv.listEcosystemLinks, owner, http.MethodGet, "/api/v1/workspaces/ecosystem-links", nil, nil)
	if err := json.Unmarshal(listCall3.body, &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Links) != 0 {
		t.Fatalf("delete 后 links = %d，want 0", len(list.Links))
	}
}

func TestEcosystemLinkPermissionAndIsolation(t *testing.T) {
	fx := env.accounts(t)
	channelsID := insertChannelsAccount(t)
	owner := ownerIdentity(t)

	// 先建一条绑定，供隔离/权限用例删除。
	createBody := map[string]any{
		"wechat_mp_account_id": fx.wechat.ID,
		"channels_account_id":  channelsID,
	}
	createdCall := env.callEco(t, env.srv.createEcosystemLink, owner, http.MethodPost, "/api/v1/workspaces/ecosystem-links", createBody, nil)
	if createdCall.status != http.StatusOK {
		t.Fatalf("setup create status = %d, body=%s", createdCall.status, createdCall.body)
	}
	var created struct {
		Link ecosystemLinkDTO `json:"link"`
	}
	_ = json.Unmarshal(createdCall.body, &created)

	// editor 与 viewer 均无权写/读绑定。
	editor, _ := seedWorkspaceMember(t, "editor")
	viewer := &identity{UserID: uuid.MustParse(ownerUserID(t)), WorkspaceID: ownerWS(t), Role: "viewer"}
	for _, id := range []*identity{editor, viewer} {
		assertEcoErr(t, env.callEco(t, env.srv.createEcosystemLink, id, http.MethodPost, "/api/v1/workspaces/ecosystem-links", createBody, nil), "forbidden")
		assertEcoErr(t, env.callEco(t, env.srv.listEcosystemLinks, id, http.MethodGet, "/api/v1/workspaces/ecosystem-links", nil, nil), "forbidden")
		assertEcoErr(t, env.callEco(t, env.srv.listEcosystemAttribution, id, http.MethodGet, "/api/v1/workspaces/ecosystem-links/attribution", nil, nil), "forbidden")
		assertEcoErr(t, env.callEco(t, env.srv.deleteEcosystemLink, id, http.MethodDelete, "/api/v1/workspaces/ecosystem-links/"+created.Link.ID.String(), nil, map[string]string{"id": created.Link.ID.String()}), "forbidden")
	}

	// 未知账号 → not_found。
	unknown := uuid.New()
	assertEcoErr(t, env.callEco(t, env.srv.createEcosystemLink, owner, http.MethodPost, "/api/v1/workspaces/ecosystem-links",
		map[string]any{"wechat_mp_account_id": unknown, "channels_account_id": channelsID}, nil), "not_found")

	// 用 xhs 账号充当视频号账号 → 字段校验失败。
	assertEcoErr(t, env.callEco(t, env.srv.createEcosystemLink, owner, http.MethodPost, "/api/v1/workspaces/ecosystem-links",
		map[string]any{"wechat_mp_account_id": fx.wechat.ID, "channels_account_id": fx.xhs.ID}, nil), "validation_failed")

	// 跨工作区：另一个工作区 owner 看不到/删不掉本工作区绑定。
	ctx := context.Background()
	var otherWS uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO workspace (name) VALUES ('隔离测试工作区') RETURNING id`).Scan(&otherWS); err != nil {
		t.Fatal(err)
	}
	otherOwner := &identity{UserID: uuid.MustParse(ownerUserID(t)), WorkspaceID: otherWS, Role: "owner"}
	assertEcoErr(t, env.callEco(t, env.srv.deleteEcosystemLink, otherOwner, http.MethodDelete, "/api/v1/workspaces/ecosystem-links/"+created.Link.ID.String(), nil, map[string]string{"id": created.Link.ID.String()}), "not_found")
	otherList := env.callEco(t, env.srv.listEcosystemLinks, otherOwner, http.MethodGet, "/api/v1/workspaces/ecosystem-links", nil, nil)
	var otherLinks struct {
		Links []ecosystemLinkDTO `json:"links"`
	}
	if err := json.Unmarshal(otherList.body, &otherLinks); err != nil {
		t.Fatal(err)
	}
	if len(otherLinks.Links) != 0 {
		t.Fatalf("跨工作区可见绑定 %d 条，want 0", len(otherLinks.Links))
	}
}

func TestEcosystemLinkExtensionLinkValidation(t *testing.T) {
	fx := env.accounts(t)
	channelsID := insertChannelsAccount(t)
	owner := ownerIdentity(t)

	badCases := []map[string]any{
		{"wechat_mp_account_id": fx.wechat.ID, "channels_account_id": channelsID, "extension_link": "http://mp.weixin.qq.com/s/insecure"},
		{"wechat_mp_account_id": fx.wechat.ID, "channels_account_id": channelsID, "extension_link": "https://example.com/article/123"},
	}
	for _, body := range badCases {
		assertEcoErr(t, env.callEco(t, env.srv.createEcosystemLink, owner, http.MethodPost, "/api/v1/workspaces/ecosystem-links", body, nil), "validation_failed")
	}
}
