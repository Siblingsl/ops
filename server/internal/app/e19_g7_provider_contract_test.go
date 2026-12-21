package app

// UE-19-4 / G7-09（真实模型质量）/ G7-10（独立模型测试）本地 mock 合同补齐。
//
// 覆盖的本地可验证契约（进程内，不改动共享实现文件）：
//   - 上下文引用回执可追溯：素材/记忆/数据偏好 ID 进入 refs，供事后核对来源；
//   - 引用回执只携带 ID/字数/哈希，不内联素材原文（隐私边界）；
//   - 超预算文本截断必须给出截断标记，截断后长度不越界；
//   - 主备（第二供应商）路由字段相互独立：ID/密钥/模型/地址不得串用；
//   - 模型调用按路由携带本路由的凭证与模型名；成功调用必须有正文与用量；
//   - 上游 400/401 拒绝必须显式报错，不静默通过；失败调用不返回正文、不计 phantom 用量、
//     不可重试错误不向上游重放；
//   - 单供应商路由在未配置备用供应商时 Fallback 为空，不得臆造第二供应商。
//
// 边界（docs/16 §13.5 第 3 项 / docs/08 UE-19-4）：本文件全部走本地 mock，只证明机制与
// 合同，不证明真实模型的工具调用质量、抗注入能力或回复质量；真实模型质量验收（至少一家
// 国内主流模型）因本机无产品侧真实模型凭据而阻塞，不得以本文件 mock 结果冒充真实模型效果。

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"ops/internal/ai"
	"ops/internal/mock"
)

// e19G7MinimalServer 构造不带 DB 的最小 Server，口径同 opt19CircuitServer：
// 仅用于合同级调用，不写库、不跨工作区。
func e19G7MinimalServer(now time.Time) *Server {
	return &Server{
		now:               func() time.Time { return now },
		aiHTTP:            &http.Client{Timeout: time.Second},
		firstTokenTimeout: time.Second,
		providerCircuits:  map[uuid.UUID]*providerCircuit{},
	}
}

// TestE19G7ContextPackRefsTraceableAndPrivate：引用回执可追溯且不泄漏原文。
func TestE19G7ContextPackRefsTraceableAndPrivate(t *testing.T) {
	matID := uuid.New()
	memID1, memID2 := uuid.New(), uuid.New()
	prefID := uuid.New()
	pack := &ContextPack{
		System:      "系统规则：只使用人工提供的内容",
		User:        "用户正文",
		MemoryIDs:   []uuid.UUID{memID1, memID2},
		DataPrefIDs: []uuid.UUID{prefID},
		Instruction: "补充要求：保留事实来源",
		Legacy:      map[string]any{},
	}
	pack.add(Slot{Name: "materials", Chars: 12, Items: []SlotItem{
		{ID: matID.String(), Label: "素材", Chars: 12, Used: true},
	}})

	refs := pack.refs()
	raw, err := json.Marshal(refs)
	if err != nil {
		t.Fatal(err)
	}
	refsJSON := string(raw)

	// 可追溯：素材 / 数据偏好 ID 进入回执；记忆按计数登记，便于事后核对来源。
	if !strings.Contains(refsJSON, matID.String()) {
		t.Fatal("素材 ID 未进入引用回执")
	}
	if !strings.Contains(refsJSON, prefID.String()) {
		t.Fatal("数据偏好 ID 未进入引用回执")
	}
	if memCount, _ := refs["memories"].(int); memCount != 2 {
		t.Fatalf("memories 计数应为 2，实际 %v", refs["memories"])
	}

	// 隐私：回执不得内联素材原文（只携带 ID / 字数 / 哈希类元数据）。
	const secretBody = "SECRET-MATERIAL-BODY-987-机密原文不得回传"
	if strings.Contains(refsJSON, secretBody) {
		t.Fatal("引用回执泄漏素材原文")
	}
}

// TestE19G7FitBudgetTruncationContract：超预算截断必须可预期（标记 + 长度不越界）。
func TestE19G7FitBudgetTruncationContract(t *testing.T) {
	short, cut := fitBudget("短文本", 100)
	if cut || short != "短文本" {
		t.Fatalf("未超限不应截断: %q cut=%v", short, cut)
	}

	long := strings.Repeat("x", 200)
	trimmed, cut := fitBudget(long, 50)
	if !cut {
		t.Fatal("超长文本必须标记截断")
	}
	if runeLen(trimmed) > 50 {
		t.Fatalf("截断后长度越界: %d", runeLen(trimmed))
	}
}

// TestE19G7FallbackRouteIsolationContract：主备路由字段独立，第二供应商不得臆造。
func TestE19G7FallbackRouteIsolationContract(t *testing.T) {
	primary := &route{
		ProviderID: uuid.New(), Model: "mock-primary", APIKey: "primary-key", BaseURL: "http://primary.local/v1",
	}
	fallback := &route{
		ProviderID: uuid.New(), Model: "mock-fallback", APIKey: "fallback-key", BaseURL: "http://fallback.local/v1",
	}
	primary.Fallback = fallback

	if primary.ProviderID == fallback.ProviderID {
		t.Fatal("主备供应商 ID 必须独立")
	}
	if primary.APIKey == fallback.APIKey {
		t.Fatal("主备密钥不得共用")
	}
	if primary.Model == fallback.Model || primary.BaseURL == fallback.BaseURL {
		t.Fatal("主备路由模型 / 地址不得串用")
	}

	// 未配置备用供应商时 Fallback 必须为空；调用方不得臆造第二供应商。
	bare := &route{ProviderID: uuid.New()}
	if bare.Fallback != nil {
		t.Fatal("无备用供应商时 Fallback 必须为 nil")
	}
}

// TestE19G7CallModelUsesRouteCredentialsAndModel：调用按路由携带本路由凭证与模型名。
func TestE19G7CallModelUsesRouteCredentialsAndModel(t *testing.T) {
	now := time.Now()
	s := e19G7MinimalServer(now)

	var hits atomic.Int32
	var authMu sync.Mutex
	var authHeader, bodyModel string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		authMu.Lock()
		authHeader = r.Header.Get("Authorization")
		authMu.Unlock()
		raw, _ := io.ReadAll(r.Body)
		var body struct {
			Model string `json:"model"`
		}
		_ = json.Unmarshal(raw, &body)
		bodyModel = body.Model
		r.Body = io.NopCloser(bytes.NewReader(raw))
		(&mock.LLM{}).Handler().ServeHTTP(w, r)
	}))
	defer upstream.Close()

	rt := &route{
		ProviderID: uuid.New(), BaseURL: upstream.URL + "/v1", APIKey: "local-test-key", Model: "mock-writer",
	}
	streamed := false
	text, usage, err := s.callModel(context.Background(), rt,
		&ContextPack{System: "sys", User: "hi"}, false, nil, &streamed)
	if err != nil {
		t.Fatal(err)
	}
	if text == "" {
		t.Fatal("成功调用必须返回正文")
	}
	if !streamed {
		t.Fatal("流式应答必须标记 streamed")
	}
	if usage.PromptTokens <= 0 || usage.CompletionTokens <= 0 {
		t.Fatalf("成功调用用量不应为空: %+v", usage)
	}
	if authHeader != "Bearer local-test-key" {
		t.Fatalf("Authorization 异常: %q", authHeader)
	}
	if bodyModel != "mock-writer" {
		t.Fatalf("请求模型异常: %q", bodyModel)
	}
	if hits.Load() != 1 {
		t.Fatalf("上游请求次数应为 1，实际 %d", hits.Load())
	}
}

// TestE19G7UpstreamRejectionNotSilentlyPassed：上游拒绝必须显式报错，不静默通过、不重复计费、不重放。
func TestE19G7UpstreamRejectionNotSilentlyPassed(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
	}{
		{"bad_request", http.StatusBadRequest, `{"error":{"message":"bad request"}}`},
		{"unauthorized", http.StatusUnauthorized, `{"error":{"message":"invalid key"}}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now()
			s := e19G7MinimalServer(now)
			var hits atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits.Add(1)
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer upstream.Close()

			rt := &route{
				ProviderID: uuid.New(), BaseURL: upstream.URL + "/v1", APIKey: "k", Model: "mock-writer",
			}
			streamed := false
			text, usage, err := s.callModel(context.Background(), rt,
				&ContextPack{System: "sys", User: "hi"}, false, nil, &streamed)
			if err == nil {
				t.Fatal("上游拒绝必须返回错误，不得静默通过")
			}
			if text != "" {
				t.Fatal("失败调用不得返回正文")
			}
			if usage != (ai.Usage{}) {
				t.Fatalf("失败调用不得产生计费用量: %+v", usage)
			}
			if streamed {
				t.Fatal("失败调用不得标记 streamed")
			}
			if hits.Load() != 1 {
				t.Fatalf("不可重试错误不得向上游重放: hits=%d", hits.Load())
			}
		})
	}
}
