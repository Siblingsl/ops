package main

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestVerifyCLIExitCodeMatrix：退出码 1/2/3/4/6 稳定映射 + 未分类错误归 1。
func TestVerifyCLIExitCodeMatrix(t *testing.T) {
	cases := []struct {
		err  error
		want int
	}{
		{cliParamError("param", nil), exitParam},
		{cliGateError("gate", nil), exitGate},
		{cliNetworkError("network", nil), exitNetwork},
		{cliBuildError("build", nil), exitBuild},
		{errors.New("plain runtime failure"), exitVerifyFail},
	}
	for _, c := range cases {
		if got := cliExitCode(c.err); got != c.want {
			t.Fatalf("cliExitCode(%v)=%d，期望 %d", c.err, got, c.want)
		}
	}
	// 包装后仍可经 errors.As 取到分类码。
	wrapped := fmt.Errorf("导出失败：%w", cliGateError("stage", nil))
	if got := cliExitCode(wrapped); got != exitGate {
		t.Fatalf("包装后退出码=%d，期望 %d", got, exitGate)
	}
	// HTTP 状态分类：401/403 门禁 2；404/410 构建 4；其余网络 3。
	statusCases := map[int]int{
		http.StatusUnauthorized: exitGate,
		http.StatusForbidden:    exitGate,
		http.StatusNotFound:     exitBuild,
		http.StatusGone:         exitBuild,
		http.StatusBadGateway:   exitNetwork,
		http.StatusFound:        exitNetwork,
	}
	for status, want := range statusCases {
		if got := classifyHTTPStatus(status); got != want {
			t.Fatalf("classifyHTTPStatus(%d)=%d，期望 %d", status, got, want)
		}
	}
}

// TestValidateCLIBaseURLMapsToParamExitCode：不合规 base-url 归参数错误（退出码 6）。
func TestValidateCLIBaseURLMapsToParamExitCode(t *testing.T) {
	_, err := verifyRemote("http://evil.example.com", "ops_session=test", "b1")
	if err == nil {
		t.Fatal("不合规 base-url 应报错")
	}
	if got := cliExitCode(err); got != exitParam {
		t.Fatalf("base-url 非法退出码=%d，期望 %d（%v）", got, exitParam, err)
	}
}

// TestEnsureExportConflictReturnsGateCode2：目标非空/不是目录归门禁（退出码 2）。
func TestEnsureExportConflictReturnsGateCode2(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "keep.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ensureExportDir(dir, false); err == nil || cliExitCode(err) != exitGate {
		t.Fatalf("非空目录未覆盖应报 2，实际 %v", err)
	}
	// 目标是文件而非目录。
	file := filepath.Join(t.TempDir(), "a-file")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ensureExportDir(file, false); err == nil || cliExitCode(err) != exitGate {
		t.Fatalf("文件目标应报 2，实际 %v", err)
	}
}

// TestWriteExportFileAtomicNoLeftover：原子写盘成功后目录内无临时文件残留，内容完整。
func TestWriteExportFileAtomicNoLeftover(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "article.html")
	payload := []byte("<html>atomic</html>")
	if err := writeExportFile(target, payload, false); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(target)
	if err != nil || string(got) != string(payload) {
		t.Fatalf("落盘内容不符：%q / %v", got, err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".ops-export-") {
			t.Fatalf("临时文件残留：%s", e.Name())
		}
	}
	// 未带 --overwrite 重复写必须拒绝（退出码 2，门禁）。
	if err := writeExportFile(target, []byte("v2"), false); err == nil || cliExitCode(err) != exitGate {
		t.Fatalf("已存在未覆盖应报 2，实际 %v", err)
	}
	if err := writeExportFile(target, []byte("v2"), true); err != nil {
		t.Fatalf("--overwrite 应放行：%v", err)
	}
	got, _ = os.ReadFile(target)
	if string(got) != "v2" {
		t.Fatalf("覆盖后内容应为 v2，实际 %q", got)
	}
}

// TestEnsureExportBuildStagingCleanupOnFailure：导出半途失败时目标目录无半文件、
// 父目录无暂存目录残留；错误保留细粒度分类码。
func TestEnsureExportBuildStagingCleanupOnFailure(t *testing.T) {
	artifacts := map[string][]byte{"article.html": []byte("<html>remote</html>")}
	manifest, canonicalHash := testManifest(t, artifacts)

	var targetHit bool
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/builds/b1/manifest.json", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(manifest)
	})
	mux.HandleFunc("/api/v1/builds/b1/artifacts/", func(w http.ResponseWriter, r *http.Request) {
		targetHit = true
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte("boom"))
	})
	mux.HandleFunc("/api/v1/builds/b1/evidence.csv", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("x\n"))
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	outDir := filepath.Join(t.TempDir(), "out")
	report := verifyReport{Schema: "ops.verify-report/v1", Scope: "server_build", OK: true,
		CanonicalManifestSHA256: canonicalHash}
	err := exportBuild(server.URL, "ops_session=test", "b1", outDir, report, false)
	if err == nil {
		t.Fatal("产物 500 时导出应失败")
	}
	if !targetHit {
		t.Fatal("未请求产物端点，用例未触达失败路径")
	}
	// 失败分类：5xx 归网络（退出码 3），错误链保留分类码。
	if got := cliExitCode(err); got != exitNetwork {
		t.Fatalf("5xx 退出码=%d，期望 %d（%v）", got, exitNetwork, err)
	}
	// 目标目录不得有已落盘文件（半文件）。
	entries, err := os.ReadDir(outDir)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
	} else if len(entries) != 0 {
		names := make([]string, 0, len(entries))
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("失败后目标目录不应残留文件：%v", names)
	}
	// 父目录不得遗留 staging 暂存目录。
	parent := filepath.Dir(outDir)
	parentEntries, err := os.ReadDir(parent)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range parentEntries {
		if strings.HasPrefix(e.Name(), ".ops-export-stage-") {
			t.Fatalf("暂存目录残留：%s", e.Name())
		}
	}
}

// TestVerifyRemoteUnauthorizedMapsToGateCode2：远程 401/403 归权限门禁（退出码 2）。
func TestVerifyRemoteUnauthorizedMapsToGateCode2(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/builds/b1/manifest.json", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	_, err := verifyRemote(server.URL, "ops_session=bad", "b1")
	if err == nil {
		t.Fatal("401 应报错")
	}
	if got := cliExitCode(err); got != exitGate {
		t.Fatalf("401 退出码=%d，期望 %d（%v）", got, exitGate, err)
	}
}

// TestVerifyRemoteCrossOriginRedirectNotFollowed：跨源 3xx 不跟随，且不带凭证到第三方源。
func TestVerifyRemoteCrossOriginRedirectNotFollowed(t *testing.T) {
	thirdPartyHit := false
	third := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		thirdPartyHit = true
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("跨源第三方端点不得收到 Cookie/Authorization")
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer third.Close()

	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Location", third.URL+"/callback")
		w.WriteHeader(http.StatusFound)
	}))
	defer origin.Close()

	_, _, err := httpGet(newOpsHTTPClient(5), origin.URL+"/api/v1/builds/b1/manifest.json", "ops_session=secret")
	if err == nil {
		t.Fatal("3xx 未跟随应报错")
	}
	if thirdPartyHit {
		t.Fatal("客户端不应自动跟随跨源重定向到第三方")
	}
}

// TestVerifyRemoteSessionExpiredMidSequenceMapsToGateCode2：会话在多请求序列中途失效
// （清单已成功，后续产物/证据请求 401/403）→ 稳定退出码 2，中文失权提示，不按网络/校验差异归类。
func TestVerifyRemoteSessionExpiredMidSequenceMapsToGateCode2(t *testing.T) {
	for _, status := range []int{http.StatusUnauthorized, http.StatusForbidden} {
		artifacts := map[string][]byte{"article.html": []byte("<html>remote</html>")}
		manifest, _ := testManifest(t, artifacts)
		var manifestHit, artifactHit bool
		mux := http.NewServeMux()
		mux.HandleFunc("/api/v1/builds/b1/manifest.json", func(w http.ResponseWriter, r *http.Request) {
			manifestHit = true
			_, _ = w.Write(manifest)
		})
		mux.HandleFunc("/api/v1/builds/b1/artifacts/", func(w http.ResponseWriter, r *http.Request) {
			artifactHit = true
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":{"code":"unauthorized"}}`))
		})
		mux.HandleFunc("/api/v1/builds/b1/evidence.csv", func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte("x\n"))
		})
		server := httptest.NewServer(mux)
		_, err := verifyRemote(server.URL, "ops_session=test", "b1")
		server.Close()
		if err == nil {
			t.Fatalf("status %d 中途失权应报错", status)
		}
		if !manifestHit || !artifactHit {
			t.Fatal("用例须在清单之后的产物请求阶段失权")
		}
		if got := cliExitCode(err); got != exitGate {
			t.Fatalf("中途失权退出码=%d，期望 %d（%v）", got, exitGate, err)
		}
		if !strings.Contains(err.Error(), "会话") && !strings.Contains(err.Error(), "401") && !strings.Contains(err.Error(), "403") {
			t.Fatalf("错误应给出中文/失权提示：%v", err)
		}
	}
}

// TestExportBuildSessionExpiredMidSequenceCleansStaging：导出序列中途 403 → 退出码 2，
// 目标目录不留半文件，父目录不留 staging 暂存目录。
func TestExportBuildSessionExpiredMidSequenceCleansStaging(t *testing.T) {
	artifacts := map[string][]byte{"article.html": []byte("<html>remote</html>")}
	manifest, canonicalHash := testManifest(t, artifacts)
	var artifactHit bool
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/builds/b1/manifest.json", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(manifest)
	})
	mux.HandleFunc("/api/v1/builds/b1/artifacts/", func(w http.ResponseWriter, r *http.Request) {
		artifactHit = true
		w.WriteHeader(http.StatusForbidden)
	})
	mux.HandleFunc("/api/v1/builds/b1/evidence.csv", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("x\n"))
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	outDir := filepath.Join(t.TempDir(), "out")
	report := verifyReport{Schema: "ops.verify-report/v1", Scope: "server_build", OK: true,
		CanonicalManifestSHA256: canonicalHash}
	err := exportBuild(server.URL, "ops_session=test", "b1", outDir, report, false)
	if err == nil || !artifactHit {
		t.Fatal("产物 403 应在中途失败")
	}
	if got := cliExitCode(err); got != exitGate {
		t.Fatalf("中途失权退出码=%d，期望 %d（%v）", got, exitGate, err)
	}
	entries, err := os.ReadDir(outDir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		names := make([]string, 0, len(entries))
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("失败后目标目录不应残留半文件：%v", names)
	}
	parentEntries, err := os.ReadDir(filepath.Dir(outDir))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range parentEntries {
		if strings.HasPrefix(e.Name(), ".ops-export-stage-") {
			t.Fatalf("暂存目录残留：%s", e.Name())
		}
	}
}

// TestVerifyRemotePrivacyUnacknowledgedMapsToGateCode2：WARN 未确认门禁（服务端稳定码
// privacy_unacknowledged，兼容旧内部码 privacy_ack_required）→ 退出码 2、稳定原因
// privacy_unacknowledged、引导 UI 文案；CLI 不代确认、不写入回执。
func TestVerifyRemotePrivacyUnacknowledgedMapsToGateCode2(t *testing.T) {
	for _, code := range []string{"privacy_unacknowledged", "privacy_ack_required"} {
		mux := http.NewServeMux()
		mux.HandleFunc("/api/v1/builds/b1/manifest.json", func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"error":{"code":"` + code + `","message":"请先逐项确认当前隐私报告的 WARN 项"}}`))
		})
		server := httptest.NewServer(mux)
		_, err := verifyRemote(server.URL, "ops_session=test", "b1")
		server.Close()
		if err == nil {
			t.Fatalf("code=%s 应报错", code)
		}
		if got := cliExitCode(err); got != exitGate {
			t.Fatalf("WARN 未确认退出码=%d，期望 %d（%v）", got, exitGate, err)
		}
		var ce *cliError
		if !errors.As(err, &ce) || ce.Reason() != cliReasonPrivacyUnacknowledged {
			t.Fatalf("稳定原因应为 privacy_unacknowledged：%v", err)
		}
		if !strings.Contains(err.Error(), "UI") {
			t.Fatalf("应给出引导到 UI 确认的文案：%v", err)
		}
	}
}

// TestCLIHTTPGetIsReadOnlyAndDoesNotSendCSRFToken：httpGet 只构造 GET，且不携带
// X-CSRF-Token（只读 CLI 不需要 CSRF token，见服务端 requireCSRF 仅校验非 GET/HEAD）。
func TestCLIHTTPGetIsReadOnlyAndDoesNotSendCSRFToken(t *testing.T) {
	var method, token string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method = r.Method
		token = r.Header.Get("X-CSRF-Token")
		_, _ = w.Write([]byte("ok"))
	}))
	defer srv.Close()
	_, _, err := httpGet(newOpsHTTPClient(5*time.Second), srv.URL+"/x", "ops_session=test")
	if err != nil {
		t.Fatal(err)
	}
	if method != http.MethodGet {
		t.Fatalf("只读 CLI 只能发 GET，实际 %s", method)
	}
	if token != "" {
		t.Fatal("只读 CLI 不得携带 X-CSRF-Token")
	}
}

// TestExportSafeRedirectPolicyStripsCrossOriginCredentials：CheckRedirect 策略单元测试。
func TestExportSafeRedirectPolicyStripsCrossOriginCredentials(t *testing.T) {
	originURL, _ := url.Parse("https://ops.example.com/api/v1/builds/b1")
	crossURL, _ := url.Parse("https://evil.example.com/callback")
	sameURL, _ := url.Parse("https://ops.example.com/other")

	req, _ := http.NewRequest(http.MethodGet, crossURL.String(), nil)
	req.Header.Set("Cookie", "ops_session=secret")
	req.Header.Set("Authorization", "Bearer token")
	via := []*http.Request{{URL: originURL}}
	if err := cliCheckRedirect(req, via); !errors.Is(err, http.ErrUseLastResponse) {
		t.Fatalf("默认必须不跟随重定向，err=%v", err)
	}
	if req.Header.Get("Cookie") != "" || req.Header.Get("Authorization") != "" {
		t.Fatal("跨源跳转前必须剥离 Cookie/Authorization")
	}

	// 同源跳转保留凭证。
	req2, _ := http.NewRequest(http.MethodGet, sameURL.String(), nil)
	req2.Header.Set("Cookie", "ops_session=secret")
	if err := cliCheckRedirect(req2, via); !errors.Is(err, http.ErrUseLastResponse) {
		t.Fatalf("默认必须不跟随重定向，err=%v", err)
	}
	if req2.Header.Get("Cookie") != "ops_session=secret" {
		t.Fatal("同源跳转应保留 Cookie")
	}
}
