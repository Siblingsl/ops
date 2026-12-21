package reddit

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
)

// Credential 是工作区级 Reddit OAuth 凭证（docs/44 §5.2 platform_oauth_credential 契约）。
// 00147 情报迁移不强建凭证表：加密存储由 app 层按 secure.Box 落地，本结构只定义字段契约。
type Credential struct {
	WorkspaceID     uuid.UUID
	Provider        string // 固定 reddit
	ClientID        string
	ClientSecretEnc []byte
	AccessTokenEnc  []byte
	RefreshTokenEnc []byte
	TokenExpiresAt  *time.Time
	Status          string // active|expired|revoked|error
}

// CredentialStore 预留即插即用存储契约；接入官方 OAuth 时由 app 层实现加密存取。
type CredentialStore interface {
	Load(ctx context.Context, workspaceID uuid.UUID) (*Credential, error)
	Save(ctx context.Context, cred *Credential) error
}

// OAuthClient 预留结构：当前不发起真实出站请求（Tier 1 满血通道待 OAuth 审批后接入）。
// 接入约束：只经本包出站；使用规范自定义 User-Agent；动态读取
// X-Ratelimit-Remaining / X-Ratelimit-Reset / Retry-After；硬限 ≤60 QPM。
type OAuthClient struct {
	store CredentialStore
	now   func() time.Time
}

// NewOAuthClient 构造预留客户端；store 可为 nil（未配置凭证时不进入 OAuth 通道）。
func NewOAuthClient(store CredentialStore) *OAuthClient {
	return &OAuthClient{store: store, now: time.Now}
}

// TokenValid 判断凭证是否在有效期内（留 60 秒余量，避免边界过期）。
func (c *OAuthClient) TokenValid(cred *Credential) bool {
	if cred == nil || cred.Status != "active" {
		return false
	}
	if cred.TokenExpiresAt == nil {
		return len(cred.AccessTokenEnc) > 0
	}
	return c.now().Before(cred.TokenExpiresAt.Add(-60 * time.Second))
}

// ParseRateLimit 从 OAuth 响应头解析动态限速状态（预留；RSS 通道不使用）。
func ParseRateLimit(header http.Header) RateLimit {
	rl := RateLimit{}
	if v := header.Get("X-Ratelimit-Remaining"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			rl.Remaining = n
		}
	}
	if v := header.Get("X-Ratelimit-Reset"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			rl.ResetAt = time.Unix(n, 0)
		}
	}
	if v := header.Get("Retry-After"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			rl.RetryAfter = time.Duration(n) * time.Second
		}
	}
	return rl
}
