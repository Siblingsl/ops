package externaldata

import (
	"sync"
	"time"
)

// Credential 是外部平台访问凭证；Secret / Token 只在内存或加密字段中保存，不落明文。
type Credential struct {
	AccessKey string
	Secret    string
	Token     string
	// ExpiresAt 为零值表示长期有效；过期凭证在取用方校验。
	ExpiresAt *time.Time
	IssuedAt  time.Time
}

// Expired 判断凭证是否已过期；零值 ExpiresAt 视为长期有效。
func (c *Credential) Expired(now time.Time) bool {
	return c.ExpiresAt != nil && now.After(*c.ExpiresAt)
}

// Encryptor 走既有 secure.Box 封装；由 app 层注入，避免本包直接依赖加密实现细节。
type Encryptor interface {
	Encrypt(plain string) ([]byte, error)
	Decrypt(data []byte) (string, error)
}

// CredentialStore 凭证存取接口；当前为内存实现，不新增数据表。
type CredentialStore interface {
	Get(provider string) (*Credential, error)
	Put(provider string, cred Credential) error
}

type sealedSecret struct {
	accessKey string
	secret    []byte
	token     []byte
	expiresAt *time.Time
	issuedAt  time.Time
}

// MemoryCredentialStore 内存凭证存储；注入 Encryptor 时密文落内存，未注入时仅测试可用假值。
type MemoryCredentialStore struct {
	mu      sync.Mutex
	encrypt Encryptor
	secrets map[string]sealedSecret
}

// NewMemoryCredentialStore 构造内存存储；encryptor 为 nil 时退化为内存明文（仅限测试假值）。
func NewMemoryCredentialStore(encryptor Encryptor) *MemoryCredentialStore {
	return &MemoryCredentialStore{
		encrypt: encryptor,
		secrets: map[string]sealedSecret{},
	}
}

// Put 保存凭证；Secret / Token 经 Encryptor 加密后封存。
func (s *MemoryCredentialStore) Put(provider string, cred Credential) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	sealed := sealedSecret{
		accessKey: cred.AccessKey,
		expiresAt: cred.ExpiresAt,
		issuedAt:  cred.IssuedAt,
	}
	if s.encrypt != nil {
		secret, err := s.encrypt.Encrypt(cred.Secret)
		if err != nil {
			return err
		}
		token, err := s.encrypt.Encrypt(cred.Token)
		if err != nil {
			return err
		}
		sealed.secret, sealed.token = secret, token
	} else {
		sealed.secret = []byte(cred.Secret)
		sealed.token = []byte(cred.Token)
	}
	s.secrets[provider] = sealed
	return nil
}

// Get 取回凭证；解密失败或未保存返回 ErrCredentialExpired 语义外的未命中错误。
func (s *MemoryCredentialStore) Get(provider string) (*Credential, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	sealed, ok := s.secrets[provider]
	if !ok {
		return nil, ErrCredentialMissing
	}
	cred := &Credential{
		AccessKey: sealed.accessKey,
		ExpiresAt: sealed.expiresAt,
		IssuedAt:  sealed.issuedAt,
	}
	if s.encrypt != nil {
		secret, err := s.encrypt.Decrypt(sealed.secret)
		if err != nil {
			return nil, err
		}
		token, err := s.encrypt.Decrypt(sealed.token)
		if err != nil {
			return nil, err
		}
		cred.Secret, cred.Token = secret, token
	} else {
		cred.Secret, cred.Token = string(sealed.secret), string(sealed.token)
	}
	return cred, nil
}
