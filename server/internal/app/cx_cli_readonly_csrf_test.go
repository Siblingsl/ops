package app

import (
	"bytes"
	"io"
	"net/http"
	"testing"
)

// Q-CX-07 / B-13 CSRF 核验：只读 CLI 只发 GET/HEAD，服务端 requireCSRF 只对非 GET/HEAD
// 比对 X-CSRF-Token（auth.go requireCSRF）。本用例证明：不携带 token 的 GET 放行；
// 无 token 的写请求必须被 403 csrf_invalid 拒绝，因此只读 CLI 无需回传 CSRF token。
func TestRequireCSRFAllowsReadOnlyGetAndRejectsWriteWithoutToken(t *testing.T) {
	// 只读 GET：不带 X-CSRF-Token，requireCSRF 跳过比对，应随会话鉴权放行。
	getReq, _ := http.NewRequest(http.MethodGet, env.http.URL+"/api/v1/auth/me", nil)
	getResp, err := env.client.Do(getReq)
	if err != nil {
		t.Fatal(err)
	}
	defer getResp.Body.Close()
	if getResp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(getResp.Body)
		t.Fatalf("只读 GET 不应被 CSRF 中间件拒绝：status=%d body=%s", getResp.StatusCode, body)
	}

	// 写请求：不带 token 必须 403 csrf_invalid（中间件在业务 handler 之前拦截）。
	postReq, _ := http.NewRequest(http.MethodPost, env.http.URL+"/api/v1/auth/logout", nil)
	postResp, err := env.client.Do(postReq)
	if err != nil {
		t.Fatal(err)
	}
	defer postResp.Body.Close()
	body, _ := io.ReadAll(postResp.Body)
	if postResp.StatusCode != http.StatusForbidden || !bytes.Contains(body, []byte(`"csrf_invalid"`)) {
		t.Fatalf("无 token 写请求应被 CSRF 拒绝：status=%d body=%s", postResp.StatusCode, body)
	}
}
