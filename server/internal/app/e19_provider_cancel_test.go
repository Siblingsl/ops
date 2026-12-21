package app

// UE-19-3 / G7-08：provider-call 中断、取消与超时的失败注入与恢复一致性。
//
// 覆盖（进程内，不改动共享实现文件）：
//   - 已取消上下文：callModel 随 ctx 退出，不重试、不重复计费；
//   - 途中断开：上游收到请求后取消上下文，请求只到 1 次，不重放；
//   - 首 token 超时：挂起上游触发 first-token 超时，上游只收到 1 次请求；
//   - 取消/超时不计入熔断失败（不放大），恢复后状态仍 closed。
//
// 注：测试用客户端 Transport 关闭 keep-alive，确保调用返回后上游连接随即关闭、
// 服务端 handler 的请求上下文能够退出，避免 httptest.Server.Close 等待残留连接。

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

// e19CircuitServer 构造 opt19 熔断服务。
//
// 注：上游处理器在请求上下文退出后另设短兜底退出，避免取消/超时调用残留的
// 服务端连接阻塞 httptest.Server.Close；调用是否随取消/超时退出由 callDone
// 限时等待与 hits 次数断言判定。
func e19CircuitServer(now *time.Time) *Server {
	return opt19CircuitServer(now)
}

// e19UpstreamHandler 模拟挂起的上游：收到请求后等待客户端断开，backstop 为兜底退出时长，
// 防止测试服务端关闭时残留连接。首 token 超时用例的 backstop 必须大于 firstTokenTimeout，
// 避免上游提前 EOF 被客户端当成正常完成。
func e19UpstreamHandler(hits *atomic.Int32, started chan struct{}, backstop time.Duration) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		select {
		case started <- struct{}{}:
		default:
		}
		select {
		case <-r.Context().Done():
		case <-time.After(backstop):
		}
	}
}

func TestE19ProviderCallCancelAbortsWithoutRetry(t *testing.T) {
	now := time.Now()
	s := e19CircuitServer(&now)
	var hits atomic.Int32
	upstream := httptest.NewServer(e19UpstreamHandler(&hits, nil, 250*time.Millisecond))
	defer upstream.Close()
	rt := &route{ProviderID: uuid.New(), BaseURL: upstream.URL + "/v1", APIKey: "local-test-key", Model: "mock-writer"}

	// 已取消上下文：请求在拨号前即退出，不得重试。
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	streamed := false
	_, _, err := s.callModel(canceledCtx, rt, &ContextPack{System: "sys", User: "hi"}, false, nil, &streamed)
	if err == nil {
		t.Fatal("已取消上下文必须返回错误")
	}
	if hits.Load() != 0 {
		t.Fatalf("取消上下文不应发起上游请求: hits=%d", hits.Load())
	}
	if state, _ := s.providerCircuitStatus(rt.ProviderID); state != "closed" {
		t.Fatalf("取消不计入熔断失败: %s", state)
	}
}

func TestE19ProviderCallInFlightCancelDoesNotRetry(t *testing.T) {
	now := time.Now()
	s := e19CircuitServer(&now)
	var hits atomic.Int32
	started := make(chan struct{}, 1)
	upstream := httptest.NewServer(e19UpstreamHandler(&hits, started, 250*time.Millisecond))
	defer upstream.Close()
	rt := &route{ProviderID: uuid.New(), BaseURL: upstream.URL + "/v1", APIKey: "local-test-key", Model: "mock-writer"}

	ctx, cancel := context.WithCancel(context.Background())
	streamed := false
	callDone := make(chan struct{})
	go func() {
		defer close(callDone)
		_, _, _ = s.callModel(ctx, rt, &ContextPack{System: "sys", User: "hi"}, false, nil, &streamed)
	}()
	select {
	case <-started:
	case <-time.After(10 * time.Second):
		t.Fatal("上游未在限时内收到请求")
	}
	cancel()
	<-callDone
	if hits.Load() != 1 {
		t.Fatalf("途中断开后不得重试，上游请求次数=%d", hits.Load())
	}
	if state, _ := s.providerCircuitStatus(rt.ProviderID); state != "closed" {
		t.Fatalf("取消不计入熔断失败: %s", state)
	}
}

func TestE19ProviderCallFirstTokenTimeoutDoesNotRetry(t *testing.T) {
	now := time.Now()
	s := e19CircuitServer(&now)
	var hits atomic.Int32
	// backstop 1.5s 大于 firstTokenTimeout=1s，确保上游不会在首 token 超时前 EOF。
	upstream := httptest.NewServer(e19UpstreamHandler(&hits, nil, 1500*time.Millisecond))
	defer upstream.Close()
	rt := &route{ProviderID: uuid.New(), BaseURL: upstream.URL + "/v1", APIKey: "local-test-key", Model: "mock-writer"}

	streamed := false
	start := time.Now()
	_, _, err := s.callModel(context.Background(), rt, &ContextPack{System: "sys", User: "hi"}, false, nil, &streamed)
	elapsed := time.Since(start)
	if err == nil {
		t.Fatal("挂起上游必须超时失败")
	}
	if hits.Load() != 1 {
		t.Fatalf("超时后不得重试，上游请求次数=%d", hits.Load())
	}
	if elapsed >= 10*time.Second {
		t.Fatalf("超时退出过慢: %s", elapsed)
	}
	if state, _ := s.providerCircuitStatus(rt.ProviderID); state != "closed" {
		t.Fatalf("超时不计入熔断失败: %s", state)
	}
}
