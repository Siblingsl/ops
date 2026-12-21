package externaldata

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"ops/internal/secure"
)

// roundTripFunc 合同测试用 mock RoundTripper。
type roundTripFunc func(req *http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func newMockResponse(status int, body string) *http.Response {
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{},
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

// 未授权平台：三家真实 Provider 全部拒绝自动采集。
func TestDisabledProvidersReject(t *testing.T) {
	ctx := context.Background()
	for _, name := range []string{ProviderQianGua, ProviderChanMaMa, ProviderHuiTun} {
		p, err := GetProvider(name)
		if err != nil {
			t.Fatalf("GetProvider(%s): %v", name, err)
		}
		if err := p.Probe(ctx); err != ErrProviderNotAuthorized {
			t.Errorf("%s Probe = %v, want ErrProviderNotAuthorized", name, err)
		}
		if _, err := p.FetchAccount(ctx, "key-1"); err != ErrProviderNotAuthorized {
			t.Errorf("%s FetchAccount = %v, want ErrProviderNotAuthorized", name, err)
		}
		if _, err := p.FetchWorks(ctx, "key-1"); err != ErrProviderNotAuthorized {
			t.Errorf("%s FetchWorks = %v, want ErrProviderNotAuthorized", name, err)
		}
		if _, err := p.Normalize(map[string]any{}); err != ErrProviderNotAuthorized {
			t.Errorf("%s Normalize = %v, want ErrProviderNotAuthorized", name, err)
		}
	}
	info := map[string]ProviderInfo{}
	for _, p := range ListProviders() {
		info[p.Name] = p
	}
	for _, name := range []string{ProviderQianGua, ProviderChanMaMa, ProviderHuiTun} {
		if info[name].Status != "disabled" {
			t.Errorf("%s status = %q, want disabled", name, info[name].Status)
		}
	}
}

// 未注册 Provider 返回稳定错误码。
func TestUnknownProvider(t *testing.T) {
	if _, err := GetProvider("no-such-provider"); err != ErrProviderNotRegistered {
		t.Fatalf("GetProvider = %v, want ErrProviderNotRegistered", err)
	}
}

// mock 桩：成功取账号 / 作品并归一化、投影为事实行。
func TestMockProviderSuccess(t *testing.T) {
	ctx := context.Background()
	p, err := GetProvider("mock")
	if err != nil {
		t.Fatal(err)
	}
	mock := p.(*mockProvider)
	mock.accounts["acc-1"] = &Record{
		Kind:        KindAccount,
		ExternalKey: "acc-1",
		DisplayName: "示例账号",
		Platform:    "xhs",
		Metrics:     map[string]any{"fans": 12000},
	}
	mock.works["acc-1"] = []Record{{
		Kind:        KindWork,
		ExternalKey: "note-1",
		Title:       "示例笔记",
		Platform:    "xhs",
		Metrics:     map[string]any{"likes": 320},
	}}

	acc, err := p.FetchAccount(ctx, "acc-1")
	if err != nil {
		t.Fatal(err)
	}
	if acc.DisplayName != "示例账号" || acc.Metrics["fans"].(int) != 12000 {
		t.Fatalf("account record mismatch: %+v", acc)
	}
	works, err := p.FetchWorks(ctx, "acc-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(works) != 1 || works[0].Title != "示例笔记" {
		t.Fatalf("works mismatch: %+v", works)
	}

	norm, err := p.Normalize(map[string]any{
		FieldExternalKey: "acc-2", FieldDisplayName: "归一化账号", FieldPlatform: "douyin",
		"metric_a": 55,
	})
	if err != nil {
		t.Fatal(err)
	}
	if norm.DisplayName != "归一化账号" || norm.Metrics["metric_a"].(int) != 55 {
		t.Fatalf("normalize mismatch: %+v", norm)
	}

	row := NewAccountFactRow(ProviderQianGua, *acc)
	if row.Provider != ProviderQianGua || row.ExternalKey != "acc-1" || row.Metrics["fans"].(int) != 12000 {
		t.Fatalf("account fact row mismatch: %+v", row)
	}
	wrow := NewWorkFactRow(ProviderChanMaMa, works[0])
	if wrow.Provider != ProviderChanMaMa || wrow.Title != "示例笔记" {
		t.Fatalf("work fact row mismatch: %+v", wrow)
	}
	if !IsWorkRecord(works[0]) {
		t.Fatal("work record should be work kind")
	}
}

// 部分失败：账号未命中返回 ErrAccountNotFound；作品列表部分保留。
func TestMockPartialFailure(t *testing.T) {
	ctx := context.Background()
	p, _ := GetProvider("mock")
	mock := p.(*mockProvider)
	mock.works["acc-9"] = []Record{
		{Kind: KindWork, ExternalKey: "w-1", Title: "保留作品"},
	}

	if _, err := p.FetchAccount(ctx, "missing"); err != ErrAccountNotFound {
		t.Fatalf("FetchAccount = %v, want ErrAccountNotFound", err)
	}
	works, err := p.FetchWorks(ctx, "acc-9")
	if err != nil {
		t.Fatal(err)
	}
	if len(works) != 1 || works[0].Title != "保留作品" {
		t.Fatalf("partial works mismatch: %+v", works)
	}
	if _, err := p.Normalize("not-a-map"); err != ErrAccountNotFound {
		t.Fatalf("Normalize = %v, want ErrAccountNotFound", err)
	}
}

// HTTP 客户端：401 映射凭证过期；429 解析 Retry-After（秒数格式）。
func TestHTTPClientStatusCodes(t *testing.T) {
	calls := 0
	rt := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		switch calls {
		case 1:
			return newMockResponse(http.StatusOK, `{"ok":true}`), nil
		case 2:
			return newMockResponse(http.StatusUnauthorized, `{"err":"auth"}`), nil
		default:
			resp := newMockResponse(http.StatusTooManyRequests, `{"err":"rate"}`)
			resp.Header.Set("Retry-After", "12")
			return resp, nil
		}
	})
	client := NewHTTPClient(rt)

	req, _ := http.NewRequest(http.MethodGet, "https://example.test/ping", nil)
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()

	req, _ = http.NewRequest(http.MethodGet, "https://example.test/ping", nil)
	if _, err := client.Do(req); err != ErrCredentialExpired {
		t.Fatalf("401 = %v, want ErrCredentialExpired", err)
	}

	req, _ = http.NewRequest(http.MethodGet, "https://example.test/ping", nil)
	_, err = client.Do(req)
	rl, ok := err.(*RateLimitError)
	if !ok {
		t.Fatalf("429 = %v, want RateLimitError", err)
	}
	if rl.RetryAfter != 12*time.Second {
		t.Fatalf("RetryAfter = %v, want 12s", rl.RetryAfter)
	}
	future := time.Now().Add(time.Hour).UTC().Format(http.TimeFormat)
	if got := ParseRetryAfter(future); got <= 0 {
		t.Fatalf("date Retry-After parse = %v", got)
	}
	if got := ParseRetryAfter(""); got != 0 {
		t.Fatalf("empty Retry-After = %v", got)
	}
}

// 限速：间隔内拒绝，间隔后放行。
func TestRateLimiterInterval(t *testing.T) {
	now := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	lim := NewRateLimiter(100 * time.Millisecond)

	if ok, wait := lim.Allow(now); !ok || wait != 0 {
		t.Fatalf("first Allow = %v %v", ok, wait)
	}
	if ok, _ := lim.Allow(now.Add(50 * time.Millisecond)); ok {
		t.Fatal("second call within interval should be denied")
	}
	if ok, _ := lim.Allow(now.Add(100 * time.Millisecond)); !ok {
		t.Fatal("call after interval should be allowed")
	}
}

// 熔断：连续失败达阈值后打开；冷却后半开放探测，成功即恢复。
func TestCircuitBreaker(t *testing.T) {
	now := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	b := NewCircuitBreaker(2, time.Minute)

	b.Failure(now)
	if err := b.Allow(now); err != nil {
		t.Fatalf("below threshold should allow: %v", err)
	}
	b.Failure(now) // 第二次失败达到阈值 → 打开
	if err := b.Allow(now); err != ErrCircuitOpen {
		t.Fatalf("open breaker = %v, want ErrCircuitOpen", err)
	}
	// 冷却后进入半开放，允许一次探测。
	later := now.Add(2 * time.Minute)
	if err := b.Allow(later); err != nil {
		t.Fatalf("half-open should allow probe: %v", err)
	}
	// 半开放探测失败立即重新熔断。
	b.Failure(later)
	if err := b.Allow(later); err != ErrCircuitOpen {
		t.Fatalf("half-open failure should reopen: %v", err)
	}
	// 成功后重置。
	b.Success()
	if err := b.Allow(now); err != nil {
		t.Fatalf("after success reset: %v", err)
	}
}

// 凭证：既有 secure.Box 加密封存，密文不落明文；未配置返回 credential_missing。
func TestCredentialStoreEncrypted(t *testing.T) {
	box, err := secure.NewBox(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	store := NewMemoryCredentialStore(box)

	expires := time.Now().Add(time.Hour)
	cred := Credential{AccessKey: "ak-test", Secret: "sk-test-placeholder", Token: "tok-test", ExpiresAt: &expires}
	if err := store.Put("mock", cred); err != nil {
		t.Fatal(err)
	}

	got, err := store.Get("mock")
	if err != nil {
		t.Fatal(err)
	}
	if got.Secret != cred.Secret || got.Token != cred.Token || got.AccessKey != cred.AccessKey {
		t.Fatalf("credential roundtrip mismatch: %+v", got)
	}
	if got.Expired(time.Now().Add(2*time.Hour)) != true {
		t.Fatal("credential should be expired")
	}

	// 未注入 encryptor 的内存兜底仅限测试假值；缺凭证返回 ErrCredentialMissing。
	plain := NewMemoryCredentialStore(nil)
	if _, err := plain.Get("missing"); err != ErrCredentialMissing {
		t.Fatalf("missing = %v, want ErrCredentialMissing", err)
	}
}
