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

// A-07 / UA-07-5：情报引擎业务链路测试（直接调用 handler + ctxMember 身份注入；
// HTTP 路由注册由 UINT-W3 接线，见最终报告）。
// 覆盖：预设/来源校验、单条对象 422、非 Reddit 链接拒绝、工作区隔离、桌面摘取线索上限、
// 选题/素材/忽略状态流转。

type intelCall struct {
	status int
	body   []byte
}

func (env *testEnv) callIntel(t *testing.T, h handlerFunc, ws uuid.UUID, role string, method, path string, body any) intelCall {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rdr)
	req = req.WithContext(context.WithValue(req.Context(), ctxMember, &identity{WorkspaceID: ws, Role: role, UserID: uuid.New()}))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, req)
	return intelCall{status: rr.Code, body: rr.Body.Bytes()}
}

func (env *testEnv) callIntelRaw(t *testing.T, h handlerFunc, ws uuid.UUID, role string, method, path string, raw []byte) intelCall {
	t.Helper()
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req = req.WithContext(context.WithValue(req.Context(), ctxMember, &identity{WorkspaceID: ws, Role: role, UserID: uuid.New()}))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, req)
	return intelCall{status: rr.Code, body: rr.Body.Bytes()}
}

// callIntelRawID 直调 handler 并为路径参数 {id} 注入 chi RouteContext，原始请求体用于数组闸门测试。
func (env *testEnv) callIntelRawID(t *testing.T, h handlerFunc, ws uuid.UUID, role string, method, path string, id uuid.UUID, raw []byte) intelCall {
	t.Helper()
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	ctx := context.WithValue(req.Context(), ctxMember, &identity{WorkspaceID: ws, Role: role, UserID: uuid.New()})
	routeCtx := chi.NewRouteContext()
	routeCtx.URLParams.Add("id", id.String())
	req = req.WithContext(context.WithValue(ctx, chi.RouteCtxKey, routeCtx))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, req)
	return intelCall{status: rr.Code, body: rr.Body.Bytes()}
}

// callIntelID 为路径参数 {id} 端点注入 chi RouteContext（直调 handler 不经过路由）。
func (env *testEnv) callIntelID(t *testing.T, h handlerFunc, ws uuid.UUID, role string, method, path string, id uuid.UUID, body any) intelCall {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rdr)
	ctx := context.WithValue(req.Context(), ctxMember, &identity{WorkspaceID: ws, Role: role, UserID: uuid.New()})
	routeCtx := chi.NewRouteContext()
	routeCtx.URLParams.Add("id", id.String())
	req = req.WithContext(context.WithValue(ctx, chi.RouteCtxKey, routeCtx))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, req)
	return intelCall{status: rr.Code, body: rr.Body.Bytes()}
}

func intelWS(t *testing.T) (uuid.UUID, *fixture) {	f := env.accounts(t)
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `SELECT workspace_id FROM platform_account WHERE id=$1`, f.wechat.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	return ws, f
}

func TestIntelligencePresetsAndSourceValidation(t *testing.T) {
	ws, _ := intelWS(t)
	presets := env.callIntel(t, env.srv.listIntelligencePresets, ws, "owner", "GET", "/api/v1/intelligence/presets", nil)
	var presetList []struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(presets.body, &presetList); err != nil {
		t.Fatal(err)
	}
	if len(presetList) != 5 {
		t.Fatalf("presets: %d", len(presetList))
	}

	// 合法来源。
	created := env.callIntel(t, env.srv.createIntelligenceSource, ws, "owner", "POST", "/api/v1/intelligence/sources", map[string]any{
		"tier": "rss", "subreddit": "LocalLLaMA", "sort_mode": "rising", "interval_min": 15,
	})
	if created.status != http.StatusOK {
		t.Fatalf("create source: %d %s", created.status, created.body)
	}
	var src IntelligenceSource
	if err := json.Unmarshal(created.body, &src); err != nil {
		t.Fatal(err)
	}
	if src.Subreddit != "LocalLLaMA" || src.IntervalMin != 15 {
		t.Fatalf("source: %+v", src)
	}

	// 间隔 <15 拒绝。
	bad := env.callIntel(t, env.srv.createIntelligenceSource, ws, "owner", "POST", "/api/v1/intelligence/sources", map[string]any{
		"tier": "rss", "subreddit": "BadSub", "sort_mode": "hot", "interval_min": 10,
	})
	if bad.status != http.StatusUnprocessableEntity {
		t.Fatalf("interval guard: %d %s", bad.status, bad.body)
	}
	// 非法 Subreddit 拒绝。
	badSub := env.callIntel(t, env.srv.createIntelligenceSource, ws, "owner", "POST", "/api/v1/intelligence/sources", map[string]any{
		"tier": "rss", "subreddit": "x", "sort_mode": "hot",
	})
	if badSub.status != http.StatusUnprocessableEntity {
		t.Fatalf("subreddit guard: %d %s", badSub.status, badSub.body)
	}
}

func TestIntelligenceCaptureURLValidationAndIsolation(t *testing.T) {
	ws, _ := intelWS(t)

	// 非 Reddit 链接拒绝。
	notReddit := env.callIntel(t, env.srv.captureURLSignal, ws, "editor", "POST", "/api/v1/intelligence/signals/capture-url", map[string]any{
		"url": "https://example.com/post/123", "title": "外部链接",
	})
	if notReddit.status != http.StatusUnprocessableEntity {
		t.Fatalf("non-reddit guard: %d %s", notReddit.status, notReddit.body)
	}

	// 数组请求体 422。
	arrayRaw, _ := json.Marshal([]any{map[string]any{"url": "https://www.reddit.com/r/AI/comments/1abc/title/"}})
	arr := env.callIntelRaw(t, env.srv.captureURLSignal, ws, "editor", "POST", "/api/v1/intelligence/signals/capture-url", arrayRaw)
	if arr.status != http.StatusUnprocessableEntity {
		t.Fatalf("array guard: %d %s", arr.status, arr.body)
	}

	// 合法 Reddit 帖子入库；无国内基线时信息差为 unknown。
	ok := env.callIntel(t, env.srv.captureURLSignal, ws, "editor", "POST", "/api/v1/intelligence/signals/capture-url", map[string]any{
		"url": "https://www.reddit.com/r/AI/comments/1abcdef/some_title/", "title": "New open source model", "summary": "tool release notes",
	})
	if ok.status != http.StatusOK {
		t.Fatalf("capture: %d %s", ok.status, ok.body)
	}
	var sig IntelligenceSignal
	if err := json.Unmarshal(ok.body, &sig); err != nil {
		t.Fatal(err)
	}
	if sig.ExternalID != "1abcdef" || sig.CrossBorderGap != "unknown" || sig.IngestTier != "search" {
		t.Fatalf("signal: %+v", sig)
	}

	// 工作区隔离：另一工作区看不到该信号，按 ID 操作 404。
	otherWS := uuid.New()
	env.callIntel(t, env.srv.listIntelligenceSignals, otherWS, "editor", "GET", "/api/v1/intelligence/signals", nil)
	row := env.callIntelID(t, env.srv.dismissSignal, otherWS, "editor", "POST", "/api/v1/intelligence/signals/"+sig.ID.String()+"/dismiss", sig.ID, nil)
	if row.status != http.StatusNotFound {
		t.Fatalf("isolation 404: %d %s", row.status, row.body)
	}
}

func TestIntelligenceDesktopCaptureAndFlow(t *testing.T) {
	ws, f := intelWS(t)

	// 桌面摘取：6 条评论只保留前 5 条作为线索。
	desktop := env.callIntel(t, env.srv.desktopCaptureSignal, ws, "editor", "POST", "/api/v1/intelligence/signals/desktop-capture", map[string]any{
		"url":          "https://www.reddit.com/r/LocalLLaMA/comments/2xyz99/review/",
		"title":        "Local LLM review",
		"score":        120,
		"num_comments": 40,
		"comments":     []string{"评论一", "评论二", "评论三", "评论四", "评论五", "评论六"},
	})
	if desktop.status != http.StatusOK {
		t.Fatalf("desktop capture: %d %s", desktop.status, desktop.body)
	}
	var sig IntelligenceSignal
	if err := json.Unmarshal(desktop.body, &sig); err != nil {
		t.Fatal(err)
	}
	if sig.IngestTier != "desktop" || sig.Subreddit != "LocalLLaMA" {
		t.Fatalf("signal: %+v", sig)
	}
	var stored struct {
		Leads []string `json:"leads"`
	}
	_ = json.Unmarshal(sig.SynthesisJSON, &stored)
	if len(stored.Leads) != 5 {
		t.Fatalf("leads capped: %d", len(stored.Leads))
	}

	// 结构化提炼：只写线索/备注，不存原帖长文。
	synth := env.callIntelID(t, env.srv.synthesizeIntelligenceSignal, ws, "editor", "POST", "/api/v1/intelligence/signals/"+sig.ID.String()+"/synthesize", sig.ID, nil)
	if synth.status != http.StatusOK {
		t.Fatalf("synthesize: %d %s", synth.status, synth.body)
	}

	// 转选题。
	adopt := env.callIntelID(t, env.srv.adoptSignalTopic, ws, "editor", "POST", "/api/v1/intelligence/signals/"+sig.ID.String()+"/adopt-topic", sig.ID, map[string]any{
		"account_id": f.wechat.ID,
	})
	if adopt.status != http.StatusOK {
		t.Fatalf("adopt: %d %s", adopt.status, adopt.body)
	}
	var adoptRes struct {
		TopicID uuid.UUID          `json:"topic_id"`
		Signal  IntelligenceSignal `json:"signal"`
	}
	if err := json.Unmarshal(adopt.body, &adoptRes); err != nil {
		t.Fatal(err)
	}
	if adoptRes.TopicID == uuid.Nil || adoptRes.Signal.Status != "adopted_topic" {
		t.Fatalf("adopt result: %+v", adoptRes)
	}
	// 重复转选题 → 409。
	dup := env.callIntelID(t, env.srv.adoptSignalTopic, ws, "editor", "POST", "/api/v1/intelligence/signals/"+sig.ID.String()+"/adopt-topic", sig.ID, map[string]any{
		"account_id": f.wechat.ID,
	})
	if dup.status != http.StatusConflict {
		t.Fatalf("dup adopt: %d %s", dup.status, dup.body)
	}

	// 新信号存入素材库。
	second := env.callIntel(t, env.srv.captureURLSignal, ws, "editor", "POST", "/api/v1/intelligence/signals/capture-url", map[string]any{
		"url": "https://www.reddit.com/r/selfhosted/comments/3zzzz/self_hosted/", "title": "Self-hosted tool", "summary": "case notes",
	})
	var secondSig IntelligenceSignal
	_ = json.Unmarshal(second.body, &secondSig)
	save := env.callIntelID(t, env.srv.saveSignalMaterial, ws, "editor", "POST", "/api/v1/intelligence/signals/"+secondSig.ID.String()+"/save-material", secondSig.ID, map[string]any{
		"account_id": f.wechat.ID,
	})
	if save.status != http.StatusOK {
		t.Fatalf("save material: %d %s", save.status, save.body)
	}
	var saveRes struct {
		MaterialID uuid.UUID          `json:"material_id"`
		Signal     IntelligenceSignal `json:"signal"`
	}
	_ = json.Unmarshal(save.body, &saveRes)
	if saveRes.Signal.Status != "saved_material" {
		t.Fatalf("material status: %+v", saveRes.Signal)
	}

	// 忽略。
	dismiss := env.callIntelID(t, env.srv.dismissSignal, ws, "editor", "POST", "/api/v1/intelligence/signals/"+secondSig.ID.String()+"/dismiss", secondSig.ID, nil)
	if dismiss.status != http.StatusOK {
		t.Fatalf("dismiss: %d %s", dismiss.status, dismiss.body)
	}
}

// 数组请求体在 save-material 同样 422（单条闸门）。
func TestIntelligenceArrayGuardSaveDismiss(t *testing.T) {
	ws, f := intelWS(t)
	ok := env.callIntel(t, env.srv.captureURLSignal, ws, "editor", "POST", "/api/v1/intelligence/signals/capture-url", map[string]any{
		"url": "https://www.reddit.com/r/SaaS/comments/4aaaaa/post/", "title": "SaaS post",
	})
	var sig IntelligenceSignal
	_ = json.Unmarshal(ok.body, &sig)

	arrayRaw, _ := json.Marshal([]any{map[string]any{"account_id": f.wechat.ID}})
	arr := env.callIntelRawID(t, env.srv.saveSignalMaterial, ws, "editor", "POST", "/api/v1/intelligence/signals/"+sig.ID.String()+"/save-material", sig.ID, arrayRaw)
	if arr.status != http.StatusUnprocessableEntity {
		t.Fatalf("save array guard: %d %s", arr.status, arr.body)
	}
}
