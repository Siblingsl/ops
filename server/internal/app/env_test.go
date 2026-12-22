package app

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"ops/internal/config"
	"ops/internal/db"
	"ops/internal/documentparse"
	"ops/internal/mock"
)

// testEnv is one server backed by a fresh database and the local mock WeChat/model servers.
type testEnv struct {
	srv    *Server
	http   *httptest.Server
	mockWX *mock.Wechat
	mock   *httptest.Server
	llm    *mock.LLM
	client *http.Client
	csrf   string
	dbURL  string
}

const testPassword = "test-password-123"

// testAdminPassword is a throwaway value for the permanent super admin in tests only.
const testAdminPassword = "test-admin-pass-456"

var env *testEnv

func TestMain(m *testing.M) {
	if len(os.Args) == 2 && os.Args[1] == "__agent_document_parser" {
		if err := documentparse.RunWorker(); err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	if len(os.Args) == 6 && os.Args[1] == "__agent_routine_scheduler_worker" {
		if err := runAgentRoutineSchedulerWorker(os.Args[2], os.Args[3], os.Args[4], os.Args[5]); err != nil {
			fmt.Fprintln(os.Stderr, "例行任务调度工作进程失败：", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	if len(os.Args) == 5 && os.Args[1] == "__agent_routine_claim_crash_worker" {
		if err := runAgentRoutineClaimCrashWorker(os.Args[2], os.Args[3], os.Args[4]); err != nil {
			fmt.Fprintln(os.Stderr, "例行任务领取崩溃工作进程失败：", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	code, err := runWithEnv(m)
	if err != nil {
		fmt.Fprintln(os.Stderr, "测试环境准备失败：", err)
		fmt.Fprintln(os.Stderr, "请先启动本地数据库：docker compose -f deploy/docker-compose.dev.yml up -d")
		os.Exit(1)
	}
	os.Exit(code)
}

func runWithEnv(m *testing.M) (int, error) {
	admin := os.Getenv("OPS_TEST_ADMIN_URL")
	if admin == "" {
		admin = "postgres://ops:ops_dev_password@localhost:5440/ops?sslmode=disable"
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return 0, err
	}
	defer conn.Close(ctx)
	// All app tests use one fixed database. Serialize separate go test processes
	// before either process can drop and recreate it or run timing-sensitive tests.
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock(20261019, 1)`); err != nil {
		return 0, err
	}
	if _, err := conn.Exec(ctx, `DROP DATABASE IF EXISTS ops_test WITH (FORCE)`); err != nil {
		return 0, err
	}
	if _, err := conn.Exec(ctx, `CREATE DATABASE ops_test`); err != nil {
		return 0, err
	}
	u, _ := url.Parse(admin)
	u.Path = "/ops_test"
	dbURL := u.String()
	if err := db.Migrate(dbURL); err != nil {
		return 0, err
	}
	pool, err := db.Connect(ctx, dbURL)
	if err != nil {
		return 0, err
	}
	defer pool.Close()

	wx := mock.NewWechat()
	llm := &mock.LLM{}
	mux := http.NewServeMux()
	mux.Handle("/v1/", llm.Handler())
	mux.Handle("/robots.txt", mock.HotHandler())
	mux.Handle("/mock/hot/", mock.HotHandler())
	mux.Handle("/mock/page/", mock.HotHandler())
	mux.Handle("/", wx.Handler())
	mockSrv := httptest.NewServer(mux)
	defer mockSrv.Close()

	dataDir, err := os.MkdirTemp("", "ops-test-")
	if err != nil {
		return 0, err
	}
	defer os.RemoveAll(dataDir)
	key := bytes.Repeat([]byte{7}, 32)
	cfg := &config.Config{Dev: true, DatabaseURL: dbURL, DataDir: dataDir, MasterKey: key,
		WechatBase: mockSrv.URL, MockListen: strings.TrimPrefix(mockSrv.URL, "http://"),
		SystemAdminUser: "skyeder", SystemAdminPassword: testAdminPassword,
		AIWorkers: 3}
	srv, err := New(cfg, pool)
	if err != nil {
		return 0, err
	}
	if err := srv.SeedDevModel(ctx); err != nil {
		return 0, err
	}
	var hs *httptest.Server
	if listen := strings.TrimSpace(os.Getenv("OPS_TEST_API_LISTEN")); listen != "" {
		l, lerr := net.Listen("tcp", listen)
		if lerr != nil {
			return 0, fmt.Errorf("OPS_TEST_API_LISTEN %s 不可用: %w", listen, lerr)
		}
		hs = httptest.NewUnstartedServer(srv.Router())
		hs.Listener = l
		hs.Start()
	} else {
		hs = httptest.NewServer(srv.Router())
	}
	defer hs.Close()
	jar, _ := cookiejar.New(nil)
	env = &testEnv{srv: srv, http: hs, mockWX: wx, mock: mockSrv, llm: llm, client: &http.Client{Jar: jar, Timeout: 5 * time.Minute}, dbURL: dbURL}
	if st, body := env.do("POST", "/api/v1/auth/setup", map[string]string{"username": "owner", "password": testPassword}); st != 200 {
		return 0, fmt.Errorf("setup: %d %s", st, body)
	}
	if err := srv.EnsurePermanentAdmin(ctx); err != nil {
		return 0, err
	}
	var me struct {
		CSRF string `json:"csrf_token"`
	}
	env.mustJSON(nil, "GET", "/api/v1/auth/me", nil, &me)
	env.csrf = me.CSRF
	return m.Run(), nil
}

func (e *testEnv) request(method, path string, body io.Reader, contentType string) *http.Response {
	req, _ := http.NewRequest(method, e.http.URL+path, body)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.Header.Set("X-CSRF-Token", e.csrf)
	resp, err := e.client.Do(req)
	if err != nil {
		panic(err)
	}
	return resp
}

func (e *testEnv) do(method, path string, in any) (int, []byte) {
	var body io.Reader
	if in != nil {
		b, _ := json.Marshal(in)
		body = bytes.NewReader(b)
	}
	resp := e.request(method, path, body, "application/json")
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

// doHeader 同 do，但允许附加请求头（P6 幂等键等）；复用 do 的 reauth 语义由调用方处理。
func (e *testEnv) doHeader(method, path string, in any, headers map[string]string) (int, []byte) {
	var body io.Reader
	if in != nil {
		b, _ := json.Marshal(in)
		body = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, e.http.URL+path, body)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-CSRF-Token", e.csrf)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := e.client.Do(req)
	if err != nil {
		panic(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

// mustJSONHeader 同 mustJSON，但带请求头（P6 Idempotency-Key）。
func (e *testEnv) mustJSONHeader(t *testing.T, method, path string, in, out any, headers map[string]string) {
	t.Helper()
	st, b := e.doHeader(method, path, in, headers)
	if st != http.StatusOK {
		t.Fatalf("%s %s => %d %s", method, path, st, b)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatalf("%s %s decode: %v (%s)", method, path, err, b)
		}
	}
}

// mustJSONStatusHeader 同 mustJSONStatus，但带请求头。
func (e *testEnv) mustJSONStatusHeader(t *testing.T, method, path string, in, out any, want int, headers map[string]string) {
	t.Helper()
	st, b := e.doHeader(method, path, in, headers)
	if st != want {
		t.Fatalf("%s %s => %d (want %d) %s", method, path, st, want, b)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatalf("%s %s decode: %v (%s)", method, path, err, b)
		}
	}
}

// mustJSON performs a request that must succeed and decodes the response.
func (e *testEnv) mustJSON(t *testing.T, method, path string, in, out any) {
	e.mustJSONStatus(t, method, path, in, out, http.StatusOK)
}

// mustJSONStatus 同 mustJSON，但允许指定成功状态码（202 受理语义：D-188 / docs/06 §13.2）。
func (e *testEnv) mustJSONStatus(t *testing.T, method, path string, in, out any, want int) {
	st, b := e.do(method, path, in)
	// 乱序隔离（A22）：会话 reauth 窗口 5 分钟，长套件里后段用例的敏感操作会因窗口
	// 过期返回 403。测试会话等同用户重新输入一次密码后重试；"敏感操作必须 reauth"
	// 的产品语义仍由 TestHC30/TestModelConfigAndLimit 的负例覆盖（它们走 expectErr）。
	if st == 403 && path != "/api/v1/auth/reauth" && bytes.Contains(b, []byte(`"reauth_required"`)) {
		e.reauth(t)
		st, b = e.do(method, path, in)
	}
	if st != want {
		msg := fmt.Sprintf("%s %s => %d (want %d) %s", method, path, st, want, b)
		if t == nil {
			panic(msg)
		}
		t.Helper()
		t.Fatal(msg)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			t.Helper()
			t.Fatalf("%s %s decode: %v (%s)", method, path, err, b)
		}
	}
}

type apiError struct {
	Error struct {
		Code    string          `json:"code"`
		Message string          `json:"message"`
		Detail  json.RawMessage `json:"detail"`
	} `json:"error"`
}

// expectErr asserts the request fails with the given error code and returns the error.
func (e *testEnv) expectErr(t *testing.T, method, path string, in any, code string) apiError {
	t.Helper()
	st, b := e.do(method, path, in)
	var ae apiError
	_ = json.Unmarshal(b, &ae)
	if st < 400 || ae.Error.Code != code {
		t.Fatalf("%s %s: want error %s, got %d %s", method, path, code, st, b)
	}
	return ae
}

type sseEvent struct {
	Name string
	Data json.RawMessage
}

func (e *testEnv) sse(t *testing.T, path string, in any) []sseEvent {
	t.Helper()
	b, _ := json.Marshal(in)
	resp := e.request("POST", path, bytes.NewReader(b), "application/json")
	defer resp.Body.Close()
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("POST %s: not SSE: %d %s", path, resp.StatusCode, body)
	}
	var out []sseEvent
	var cur sseEvent
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 1<<20), 8<<20)
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "event: "):
			cur.Name = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			cur.Data = json.RawMessage(strings.TrimPrefix(line, "data: "))
		case line == "":
			if cur.Name != "" {
				out = append(out, cur)
			}
			cur = sseEvent{}
		}
	}
	return out
}

func lastEvent(t *testing.T, evs []sseEvent) sseEvent {
	t.Helper()
	if len(evs) == 0 {
		t.Fatal("no SSE events")
	}
	return evs[len(evs)-1]
}

func (e *testEnv) upload(t *testing.T, workID string, data []byte) Asset {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", "pic.png")
	_, _ = fw.Write(data)
	_ = mw.Close()
	resp := e.request("POST", "/api/v1/works/"+workID+"/assets", &buf, mw.FormDataContentType())
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		t.Fatalf("upload: %d %s", resp.StatusCode, b)
	}
	var a Asset
	_ = json.Unmarshal(b, &a)
	return a
}

func testPNG(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x % 256), uint8(y % 256), 120, 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func (e *testEnv) reauth(t *testing.T) {
	t.Helper()
	e.mustJSON(t, "POST", "/api/v1/auth/reauth", map[string]string{"password": testPassword}, nil)
}

// guestClient is a second browser session used for multi-tenant tests.
type guestClient struct {
	parent *testEnv
	client *http.Client
	csrf   string
	savedC *http.Client
	savedX string
}

func (e *testEnv) registerClient(t *testing.T, username, password string) *guestClient {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	g := &guestClient{
		parent: e,
		client: &http.Client{Jar: jar, Timeout: 5 * time.Minute},
		savedC: e.client,
		savedX: e.csrf,
	}
	e.client = g.client
	e.csrf = ""
	st, body := e.do("POST", "/api/v1/auth/register", map[string]string{"username": username, "password": password})
	if st != 200 {
		e.client, e.csrf = g.savedC, g.savedX
		t.Fatalf("register %s: %d %s", username, st, body)
	}
	var me struct {
		CSRF string `json:"csrf_token"`
	}
	e.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
	e.csrf = me.CSRF
	g.csrf = me.CSRF
	g.client = e.client
	return g
}

func (g *guestClient) restore(e *testEnv) {
	e.client = g.savedC
	e.csrf = g.savedX
}

func (g *guestClient) use() {
	g.parent.client = g.client
	g.parent.csrf = g.csrf
}

func (g *guestClient) do(method, path string, in any) (int, []byte) {
	g.use()
	st, b := g.parent.do(method, path, in)
	g.csrf = g.parent.csrf
	return st, b
}

func (g *guestClient) mustJSON(t *testing.T, method, path string, in, out any) {
	t.Helper()
	g.use()
	g.parent.mustJSON(t, method, path, in, out)
	g.csrf = g.parent.csrf
}

func (g *guestClient) expectErr(t *testing.T, method, path string, in any, code string) apiError {
	t.Helper()
	g.use()
	ae := g.parent.expectErr(t, method, path, in, code)
	g.csrf = g.parent.csrf
	return ae
}

type fixture struct {
	wechat Account
	xhs    Account
}

var fx *fixture

// accounts creates one WeChat and one Xiaohongshu account with working mock credentials, once.
func (e *testEnv) accounts(t *testing.T) *fixture {
	t.Helper()
	if fx != nil {
		return fx
	}
	f := &fixture{}
	e.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "wechat_mp", "name": "测试公众号", "content_format": "long_article"}, &f.wechat)
	e.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "xhs", "name": "测试小红书", "content_format": "image_note"}, &f.xhs)
	e.reauth(t)
	e.mustJSON(t, "PUT", "/api/v1/accounts/"+f.wechat.ID.String()+"/wechat-credential", map[string]string{"app_id": "wx1234567890", "app_secret": "s3cret-value-for-test"}, nil)
	var res map[string]any
	e.mustJSON(t, "POST", "/api/v1/accounts/"+f.wechat.ID.String()+"/wechat-credential/test", nil, &res)
	fx = f
	return f
}

// readyWork builds a work through the human checkpoints up to "ready" (checks confirmed one by one).
func (e *testEnv) readyWork(t *testing.T, a Account, viewpoint string) Work {
	t.Helper()
	var wk Work
	e.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]string{"title": "测试作品"}, &wk)
	id := wk.ID.String()
	e.mustJSON(t, "PATCH", "/api/v1/works/"+id, map[string]string{"viewpoint": viewpoint}, nil)
	var outline struct {
		Items []OutlineItem `json:"items"`
	}
	e.mustJSON(t, "POST", "/api/v1/works/"+id+"/outline/generate", nil, &outline)
	e.mustJSON(t, "PUT", "/api/v1/works/"+id+"/outline", map[string]any{"items": outline.Items[:2], "confirm": true}, &wk)
	for _, sec := range wk.Sections {
		ev := lastEvent(t, e.sse(t, "/api/v1/sections/"+sec.ID.String()+"/draft", nil))
		if ev.Name != "done" {
			t.Fatalf("draft: %s %s", ev.Name, ev.Data)
		}
	}
	asset := e.upload(t, id, testPNG(900, 500))
	patch := map[string]any{"title": "一篇用于测试的文章", "summary": "测试摘要"}
	if a.Platform == "wechat_mp" {
		patch["cover_asset_id"] = asset.ID
		patch["cover_crops"] = map[string]cropBox{"2.35_1": {0, 0.2, 1, 0.6}, "1_1": {0.2, 0, 0.75, 1}}
	}
	e.mustJSON(t, "PATCH", "/api/v1/works/"+id, patch, nil)
	e.confirmChecks(t, id)
	e.mustJSON(t, "GET", "/api/v1/works/"+id, nil, &wk)
	if wk.Status != "ready" {
		t.Fatalf("want ready, got %s", wk.Status)
	}
	return wk
}

func (e *testEnv) latestCheck(t *testing.T, workID string) *CheckRun {
	t.Helper()
	var out struct {
		Run *CheckRun `json:"run"`
	}
	for i := 0; i < 100; i++ {
		e.mustJSON(t, "GET", "/api/v1/works/"+workID+"/checks/latest", nil, &out)
		if out.Run != nil && out.Run.FactStatus != "pending" {
			return out.Run
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("fact check did not finish")
	return nil
}

func (e *testEnv) confirmChecks(t *testing.T, workID string) {
	t.Helper()
	e.mustJSON(t, "POST", "/api/v1/works/"+workID+"/checks", map[string]int{"html_chars": 3000, "html_bytes": 9000}, nil)
	run := e.latestCheck(t, workID)
	for _, it := range run.Items {
		if it.Category == "format" && !it.Passed && strings.HasPrefix(it.Message, "残留待核实标记") {
			// Resolve placeholders like an author would: rewrite the text, then re-check.
			e.fixPlaceholders(t, workID)
			e.mustJSON(t, "POST", "/api/v1/works/"+workID+"/checks", map[string]int{"html_chars": 3000, "html_bytes": 9000}, nil)
			run = e.latestCheck(t, workID)
			break
		}
	}
	for _, it := range run.Items {
		if it.Category == "format" {
			if !it.Passed {
				t.Fatalf("format item failed: %s %s", it.Message, it.Detail)
			}
			continue
		}
		if it.Resolution != nil {
			continue
		}
		res := allowedResolutions[it.Category][0]
		e.mustJSON(t, "PATCH", "/api/v1/check-items/"+it.ID.String(), map[string]string{"resolution": res}, nil)
	}
	e.mustJSON(t, "POST", "/api/v1/works/"+workID+"/checks/complete", nil, nil)
}

func (e *testEnv) fixPlaceholders(t *testing.T, workID string) {
	t.Helper()
	var wk Work
	e.mustJSON(t, "GET", "/api/v1/works/"+workID, nil, &wk)
	for _, sec := range wk.Sections {
		fixed := pendingMarker.ReplaceAllString(sec.ContentMD, "约三成")
		if fixed != sec.ContentMD {
			e.mustJSON(t, "PATCH", "/api/v1/sections/"+sec.ID.String(), map[string]any{"content_md": fixed, "base_revision": sec.Revision}, nil)
		}
	}
}

func testHTML(wk Work) string {
	var b strings.Builder
	for _, sec := range wk.Sections {
		fmt.Fprintf(&b, "<h2>%s</h2><p>%s</p>", sec.Heading, sec.ContentMD)
	}
	for _, a := range wk.Assets {
		fmt.Fprintf(&b, `<p><img src="%s"></p>`, a.URL)
	}
	return b.String()
}

func (e *testEnv) push(t *testing.T, wk Work, extra map[string]any) []sseEvent {
	t.Helper()
	in := map[string]any{"html": testHTML(wk), "revision": wk.Revision, "fields": wk.WechatFields}
	for k, v := range extra {
		in[k] = v
	}
	return e.sse(t, "/api/v1/works/"+wk.ID.String()+"/wechat/push", in)
}

// W7：共享测试账号隔离。全量回归中 AG05 三例偶发 429 agent_limit_reached：根因是此前用例
// 异步启动的运行/后台收尾仍占用同一 owner 账号的 agentMaxRunsPerUser 配额。只等待在途运行
// 自然收尾（不跳过、不放宽任何断言）；超时则直接失败暴露污染，不静默继续。
func waitForIdleAgentRuns(t *testing.T) {
	t.Helper()
	me := env.me(t)
	deadline := time.Now().Add(20 * time.Second)
	for {
		var active int
		if err := env.srv.db.QueryRow(context.Background(),
			`SELECT count(*) FROM agent_run WHERE user_id=$1 AND status IN ('queued','running')`, me.UserID).Scan(&active); err != nil {
			t.Fatal(err)
		}
		if active == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("共享测试账号仍有 %d 条在途运行未收尾，拒绝在污染状态下继续用例", active)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// freezeServerLocalClock 将 Server 时钟固定到“当前本地自然日”的指定时分（秒为 0），
// 供依赖自然日窗口/跨午夜边界的用例注入确定性时间锚点，避免真实跑测时钟接近 00:00/24:00 时抖动。
// 测试结束由 t.Cleanup 恢复原时钟；调用方需用返回值为本用例内写入的时间列赋值，保证独立于真实时间。
func freezeServerLocalClock(t *testing.T, hour, minute int) time.Time {
	t.Helper()
	original := env.srv.now
	base := original().In(env.srv.loc)
	fixed := time.Date(base.Year(), base.Month(), base.Day(), hour, minute, 0, 0, env.srv.loc)
	env.srv.now = func() time.Time { return fixed }
	t.Cleanup(func() { env.srv.now = original })
	return fixed
}

// resetMockLLMQueue 隔离共享 mock LLM 的全局固定回复队列：开始前清空上一用例遗留回复，
// 结束后再次清空本用例可能残留的排队回复，避免影响依赖真实探针行为的用例。
func resetMockLLMQueue(t *testing.T) {
	t.Helper()
	env.llm.ResetReplies()
	t.Cleanup(env.llm.ResetReplies)
}
