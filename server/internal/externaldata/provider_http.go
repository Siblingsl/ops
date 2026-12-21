package externaldata

import (
	"net/http"
	"strconv"
	"strings"
	"time"
)

// HTTPClient 包装可注入 Transport 的 http.Client，统一处理鉴权头与错误状态码。
// 真实三家平台在授权后接入时复用本客户端；当前框架仅以合同测试覆盖。
type HTTPClient struct {
	client *http.Client
}

// NewHTTPClient 构造 HTTP 客户端；transport 为 nil 时使用默认 Transport。
// 合同测试注入 mock RoundTripper，不发起真实网络请求。
func NewHTTPClient(transport http.RoundTripper) *HTTPClient {
	return &HTTPClient{client: &http.Client{Transport: transport}}
}

// Do 发起请求；把 401 映射为 ErrCredentialExpired，429 映射为带 Retry-After 的 RateLimitError。
// 调用方负责关闭成功响应的 Body。
func (h *HTTPClient) Do(req *http.Request) (*http.Response, error) {
	resp, err := h.client.Do(req)
	if err != nil {
		return nil, err
	}
	switch resp.StatusCode {
	case http.StatusUnauthorized:
		_ = resp.Body.Close()
		return nil, ErrCredentialExpired
	case http.StatusTooManyRequests:
		retryAfter := ParseRetryAfter(resp.Header.Get("Retry-After"))
		_ = resp.Body.Close()
		return nil, &RateLimitError{RetryAfter: retryAfter, Message: "外部平台限流"}
	}
	return resp, nil
}

// BearerToken 注入 Bearer 鉴权头；凭证或 token 为空时不注入。
func BearerToken(req *http.Request, cred *Credential) {
	if cred == nil || cred.Token == "" {
		return
	}
	req.Header.Set("Authorization", "Bearer "+cred.Token)
}

// APIKeyHeader 按平台约定把 AccessKey / Secret 注入请求头；不做默认封装，留待授权后适配器声明。
func APIKeyHeader(req *http.Request, cred *Credential, keyHeader, secretHeader string) {
	if cred == nil {
		return
	}
	if keyHeader != "" {
		req.Header.Set(keyHeader, cred.AccessKey)
	}
	if secretHeader != "" {
		req.Header.Set(secretHeader, cred.Secret)
	}
}

// ParseRetryAfter 解析 Retry-After 头：支持秒数与 HTTP 日期两种格式；无法解析返回 0。
func ParseRetryAfter(header string) time.Duration {
	header = strings.TrimSpace(header)
	if header == "" {
		return 0
	}
	if seconds, err := strconv.Atoi(header); err == nil {
		if seconds < 0 {
			return 0
		}
		return time.Duration(seconds) * time.Second
	}
	if t, err := http.ParseTime(header); err == nil {
		d := time.Until(t)
		if d < 0 {
			return 0
		}
		return d
	}
	return 0
}
