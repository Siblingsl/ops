package externaldata

import (
	"context"
	"sync"
	"time"
)

// Provider 是外部数据平台适配器统一接口。
//
// 合规口径（U00-03 / D-236）：仅官方开放 API 或书面授权后才允许自动采集。
// 真实三家平台（千瓜 / 蝉妈妈 / 灰豚）在取得授权前全部 disabled；
// 本文件只交付接口契约、注册表与框架桩，不实现自动抓取。
type Provider interface {
	// Probe 探测连通性与凭证有效性；不抓取业务数据。
	Probe(ctx context.Context) error
	// FetchAccount 按账号标识拉取账号事实；未命中返回 ErrAccountNotFound。
	FetchAccount(ctx context.Context, externalKey string) (*Record, error)
	// FetchWorks 按账号标识拉取其作品事实；可返回空切片与 nil 错误。
	FetchWorks(ctx context.Context, externalKey string) ([]Record, error)
	// Normalize 把平台原始载荷归一化为标准 Record；载荷类型由适配器约定。
	Normalize(raw any) (*Record, error)
}

// Provider 错误码（稳定，供 API 层映射为 4xx / 5xx）。
const (
	CodeProviderNotRegistered = "provider_not_registered"
	CodeProviderDisabled      = "provider_disabled"
	CodeProviderNotAuthorized = "provider_not_authorized"
	CodeCredentialExpired     = "credential_expired"
	CodeCredentialMissing     = "credential_missing"
	CodeRateLimited           = "rate_limited"
	CodeCircuitOpen           = "circuit_open"
	CodeAccountNotFound       = "external_account_not_found"
)

var (
	ErrProviderNotRegistered = &Error{Code: CodeProviderNotRegistered, Message: "外部数据平台未注册"}
	ErrProviderDisabled      = &Error{Code: CodeProviderDisabled, Message: "外部数据平台尚未开放"}
	ErrProviderNotAuthorized = &Error{Code: CodeProviderNotAuthorized, Message: "该平台未取得官方 API 授权或书面授权，仅支持手动导入报表"}
	ErrCredentialExpired     = &Error{Code: CodeCredentialExpired, Message: "凭证已过期，请重新授权"}
	ErrCredentialMissing     = &Error{Code: CodeCredentialMissing, Message: "尚未配置平台凭证"}
	ErrCircuitOpen           = &Error{Code: CodeCircuitOpen, Message: "外部平台暂时不可用，熔断中"}
	ErrAccountNotFound       = &Error{Code: CodeAccountNotFound, Message: "未找到对应外部账号"}
)

// RateLimitError 携带 429 响应的 Retry-After；等待时长为 0 表示未给出该头。
type RateLimitError struct {
	RetryAfter time.Duration
	Message    string
}

func (e *RateLimitError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return "外部平台限流"
}

// ProviderInfo 是注册表中对外可见的平台元数据。
type ProviderInfo struct {
	Name   string
	Label  string
	Status string // enabled | disabled
	Reason string
}

var (
	registryMu    sync.RWMutex
	registry      = map[string]Provider{}
	registryInfos = map[string]ProviderInfo{}
)

// Register 按名称注册 Provider；同名覆盖（测试与后续接线使用）。
func Register(name string, p Provider, info ProviderInfo) {
	registryMu.Lock()
	defer registryMu.Unlock()
	registry[name] = p
	info.Name = name
	registryInfos[name] = info
}

// GetProvider 按名称取 Provider；未注册返回 ErrProviderNotRegistered。
func GetProvider(name string) (Provider, error) {
	registryMu.RLock()
	defer registryMu.RUnlock()
	p, ok := registry[name]
	if !ok {
		return nil, ErrProviderNotRegistered
	}
	return p, nil
}

// ListProviders 返回全部已注册平台元数据，名称顺序稳定（按字典序）。
func ListProviders() []ProviderInfo {
	registryMu.RLock()
	defer registryMu.RUnlock()
	names := make([]string, 0, len(registryInfos))
	for name := range registryInfos {
		names = append(names, name)
	}
	sortStrings(names)
	out := make([]ProviderInfo, 0, len(names))
	for _, name := range names {
		out = append(out, registryInfos[name])
	}
	return out
}

// disabledProvider 未授权 / 未开放平台的占位实现；任何方法都返回明确合规错误。
type disabledProvider struct{}

func (d *disabledProvider) Probe(_ context.Context) error { return ErrProviderNotAuthorized }
func (d *disabledProvider) FetchAccount(_ context.Context, _ string) (*Record, error) {
	return nil, ErrProviderNotAuthorized
}
func (d *disabledProvider) FetchWorks(_ context.Context, _ string) ([]Record, error) {
	return nil, ErrProviderNotAuthorized
}
func (d *disabledProvider) Normalize(_ any) (*Record, error) { return nil, ErrProviderNotAuthorized }

// mockProvider 仅用于合同测试的内存桩：不发起任何网络请求。
type mockProvider struct {
	accounts map[string]*Record
	works    map[string][]Record
	probeErr error
}

func (m *mockProvider) Probe(_ context.Context) error { return m.probeErr }

func (m *mockProvider) FetchAccount(_ context.Context, externalKey string) (*Record, error) {
	rec, ok := m.accounts[externalKey]
	if !ok {
		return nil, ErrAccountNotFound
	}
	return rec, nil
}

func (m *mockProvider) FetchWorks(_ context.Context, externalKey string) ([]Record, error) {
	return m.works[externalKey], nil
}

func (m *mockProvider) Normalize(raw any) (*Record, error) {
	payload, ok := raw.(map[string]any)
	if !ok {
		return nil, ErrAccountNotFound
	}
	rec := Record{
		Kind:        KindAccount,
		ExternalKey: stringField(payload, FieldExternalKey),
		DisplayName: stringField(payload, FieldDisplayName),
		Title:       stringField(payload, FieldTitle),
		Platform:    stringField(payload, FieldPlatform),
		Metrics:     map[string]any{},
	}
	if rec.Title != "" {
		rec.Kind = KindWork
	}
	for k, v := range payload {
		if reservedField(k) {
			continue
		}
		rec.Metrics[k] = v
	}
	return &rec, nil
}

func init() {
	// 测试桩：合同测试专用，不接网络。
	Register("mock", &mockProvider{
		accounts: map[string]*Record{},
		works:    map[string][]Record{},
	}, ProviderInfo{Label: "测试桩", Status: "enabled", Reason: "合同测试专用"})

	// 真实三家：未取得官方 API / 书面授权前全部 disabled（见 docs/42-evidence/A-06/README.md）。
	disabledReason := "未取得官方开放 API 或书面授权；当前仅支持用户自行导出报表导入"
	for _, p := range []struct{ name, label string }{
		{ProviderQianGua, "千瓜"},
		{ProviderChanMaMa, "蝉妈妈"},
		{ProviderHuiTun, "灰豚"},
	} {
		Register(p.name, &disabledProvider{},
			ProviderInfo{Label: p.label, Status: "disabled", Reason: disabledReason})
	}
}

func stringField(payload map[string]any, key string) string {
	v, ok := payload[key]
	if !ok {
		return ""
	}
	s, _ := v.(string)
	return s
}

func reservedField(k string) bool {
	switch k {
	case FieldExternalKey, FieldDisplayName, FieldTitle, FieldPlatform, FieldCapturedAt, FieldPublishAt:
		return true
	}
	return false
}

func sortStrings(names []string) {
	for i := 1; i < len(names); i++ {
		for j := i; j > 0 && names[j-1] > names[j]; j-- {
			names[j-1], names[j] = names[j], names[j-1]
		}
	}
}
