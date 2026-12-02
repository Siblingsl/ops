package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"ops/internal/ai"
)

func newDesktopCancellationTestState() (*Server, *desktopConnection, *desktopPending) {
	p := &desktopPending{
		id: uuid.New(), started: make(chan desktopResponseStart, 1),
		responseQueue: make(chan []byte, desktopInflightChunks), responseDone: make(chan struct{}),
		credits: make(chan struct{}, desktopInflightChunks), requestDone: make(chan struct{}),
		responseLimit: 1024,
	}
	c := &desktopConnection{
		control: make(chan desktopFrame, 4), done: make(chan struct{}),
		pending: map[uuid.UUID]*desktopPending{p.id: p},
	}
	return &Server{now: time.Now}, c, p
}

func assertDesktopCancelFrame(t *testing.T, c *desktopConnection, wantReason string) {
	t.Helper()
	select {
	case frame := <-c.control:
		var message desktopWireMessage
		if err := json.Unmarshal(frame.data, &message); err != nil {
			t.Fatal(err)
		}
		if message.Type != "request.cancel" || message.ErrorCode != wantReason {
			t.Fatalf("unexpected cancellation frame: %#v", message)
		}
	default:
		t.Fatal("request.cancel was not sent to the desktop worker")
	}
}

func assertDesktopPendingClosed(t *testing.T, s *Server, c *desktopConnection, p *desktopPending) {
	t.Helper()
	select {
	case <-p.requestDone:
	default:
		t.Fatal("cancelled request was left open")
	}
	if s.desktopPendingOf(c, p.id) != nil {
		t.Fatal("cancelled request remained pending")
	}
}

func TestDesktopCallCancellationEmitsCancelFrame(t *testing.T) {
	t.Run("HTTP context canceled before response", func(t *testing.T) {
		s, c, p := newDesktopCancellationTestState()
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		req := &http.Request{Method: http.MethodPost, Body: io.NopCloser(strings.NewReader("")), ContentLength: 0}
		if _, err := s.desktopUploadAndWait(ctx, c, p, req); !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context cancellation, got %v", err)
		}
		assertDesktopCancelFrame(t, c, "cancelled")
		assertDesktopPendingClosed(t, s, c, p)
	})

	t.Run("downstream stops reading response", func(t *testing.T) {
		s, c, p := newDesktopCancellationTestState()
		reader, writer := io.Pipe()
		p.response = writer
		p.responseQueue <- []byte("upstream response")
		if err := reader.Close(); err != nil {
			t.Fatal(err)
		}
		s.desktopPumpResponse(c, p, writer)
		assertDesktopCancelFrame(t, c, "response_consumer_closed")
		assertDesktopPendingClosed(t, s, c, p)
	})
}

func TestDesktopSlowResponseConsumerKeepsControlResponsive(t *testing.T) {
	s := &Server{now: time.Now}
	requestID := uuid.New()
	p := &desktopPending{
		id: requestID, responseStarted: true,
		responseQueue: make(chan []byte, desktopInflightChunks),
		responseDone:  make(chan struct{}), requestDone: make(chan struct{}),
		responseLimit: int64(desktopInflightChunks * desktopChunkBytes),
	}
	c := &desktopConnection{
		control: make(chan desktopFrame, 4), done: make(chan struct{}),
		pending: map[uuid.UUID]*desktopPending{requestID: p},
	}
	chunk := make([]byte, desktopChunkBytes)
	for i := 0; i < desktopInflightChunks; i++ {
		p.responseQueue <- chunk
	}

	reader, writer := io.Pipe()
	p.response = writer
	pumpDone := make(chan struct{})
	go func() {
		s.desktopPumpResponse(c, p, writer)
		close(pumpDone)
	}()
	deadline := time.Now().Add(time.Second)
	for len(p.responseQueue) == desktopInflightChunks && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if got := len(p.responseQueue); got != desktopInflightChunks-1 {
		t.Fatalf("slow consumer should hold one chunk at the pipe and bound the queue to %d chunks; queued=%d", desktopInflightChunks-1, got)
	}

	if err := s.desktopHandleMessage(c, []byte(`{"type":"channel.heartbeat"}`)); err != nil {
		t.Fatalf("heartbeat must remain processable while the response consumer is blocked: %v", err)
	}
	frame := <-c.control
	var heartbeat desktopWireMessage
	if err := json.Unmarshal(frame.data, &heartbeat); err != nil || heartbeat.Type != "channel.heartbeat_ack" {
		t.Fatalf("unexpected heartbeat response while response window is full: message=%+v err=%v", heartbeat, err)
	}

	if err := reader.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-pumpDone:
	case <-time.After(time.Second):
		t.Fatal("closing the downstream reader should release the blocked response pump")
	}
	assertDesktopCancelFrame(t, c, "response_consumer_closed")
	assertDesktopPendingClosed(t, s, c, p)
}

func TestDesktopTransportErrorsDoNotRetryAsProviderFailures(t *testing.T) {
	for _, testCase := range []struct {
		name string
		err  error
		want bool
	}{
		{name: "offline error response", err: &ai.UpstreamError{Status: http.StatusBadGateway,
			Body: `{"error":{"code":"desktop_ai_offline"}}`}},
		{name: "protocol error response", err: &ai.UpstreamError{Status: http.StatusBadGateway,
			Body: `{"error":{"code":"desktop_ai_protocol"}}`}},
		{name: "transport interruption", err: errDesktopModelTransport},
		{name: "stream rejection", err: errDesktopModelStream},
		{name: "provider server error remains retryable", err: &ai.UpstreamError{Status: http.StatusServiceUnavailable}, want: true},
		{name: "provider rate limit remains retryable", err: &ai.UpstreamError{Status: http.StatusTooManyRequests}, want: true},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			if got := retryable(testCase.err); got != testCase.want {
				t.Fatalf("retryable(%v)=%v, want %v", testCase.err, got, testCase.want)
			}
		})
	}
	for _, code := range []string{"offline", "timeout", "unauthorized", "redirect", "protocol", "unknown"} {
		if mapped := desktopUpstreamErrorCode(code); !strings.HasPrefix(mapped, "desktop_ai_") {
			t.Fatalf("worker error %q has unclassified code %q", code, mapped)
		}
	}
}

func TestDesktopRequestBudgetsMatchExistingBrowserLimits(t *testing.T) {
	server := &Server{now: time.Now}
	newRouter := func(pattern string) chi.Router {
		router := chi.NewRouter()
		router.Use(requestReadDeadline(router))
		router.Use(server.desktopRequestContext)
		router.Post(pattern, func(w http.ResponseWriter, r *http.Request) {
			request, ok := desktopRequestOf(r.Context())
			if !ok {
				t.Error("desktop request context was not attached")
				return
			}
			modelDeadline := request.ModelDeadline
			if modelDeadline.IsZero() {
				modelDeadline = time.Time{}
			}
			if !modelDeadline.IsZero() {
				w.Header().Set("X-Model-Deadline", modelDeadline.Format(time.RFC3339Nano))
			}
		})
		return router
	}
	deviceID := uuid.NewString()
	run := func(t *testing.T, router chi.Router, target, contentType string) (time.Time, time.Time, bool) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, target, strings.NewReader("{}"))
		req.Header.Set("X-OPS-Desktop-Device", deviceID)
		req.Header.Set("X-OPS-Desktop-Policy", "1")
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, req)
		parse := func(name string) time.Time {
			value := recorder.Header().Get(name)
			if value == "" {
				return time.Time{}
			}
			parsed, err := time.Parse(time.RFC3339Nano, value)
			if err != nil {
				t.Fatal(err)
			}
			return parsed
		}
		return parse("X-Request-Deadline"), parse("X-Model-Deadline"), recorder.Code == http.StatusOK
	}

	t.Run("ordinary JSON leaves five seconds for the browser response", func(t *testing.T) {
		router := newRouter("/api/v1/works/{id}/generate-image")
		started := time.Now()
		_, modelDeadline, ok := run(t, router, "/api/v1/works/"+uuid.NewString()+"/generate-image", "application/json")
		if !ok || modelDeadline.IsZero() {
			t.Fatal("desktop JSON request deadlines were not attached")
		}
		if got := modelDeadline.Sub(started).Round(time.Second); got != 25*time.Second {
			t.Fatalf("ordinary model deadline=%s, want 25s", got)
		}
	})

	t.Run("multipart shares the 120-second browser budget", func(t *testing.T) {
		router := newRouter("/api/v1/accounts/{accountId}/metrics/screenshots")
		started := time.Now()
		_, modelDeadline, ok := run(t, router, "/api/v1/accounts/"+uuid.NewString()+"/metrics/screenshots", "multipart/form-data; boundary=test")
		if !ok || modelDeadline.IsZero() {
			t.Fatal("desktop upload deadlines were not attached")
		}
		if got := modelDeadline.Sub(started).Round(time.Second); got != 115*time.Second {
			t.Fatalf("upload model deadline=%s, want 115s", got)
		}
	})

	t.Run("streaming jobs retain their independent model budget", func(t *testing.T) {
		for _, route := range []struct{ pattern, path string }{
			{"/api/v1/accounts/{accountId}/topics/suggest", "/api/v1/accounts/" + uuid.NewString() + "/topics/suggest"},
			{"/api/v1/accounts/{accountId}/topics/hot-suggest", "/api/v1/accounts/" + uuid.NewString() + "/topics/hot-suggest"},
			{"/api/v1/sections/{id}/draft", "/api/v1/sections/" + uuid.NewString() + "/draft"},
			{"/api/v1/agent/conversations/{id}/messages", "/api/v1/agent/conversations/" + uuid.NewString() + "/messages"},
			{"/api/v1/agent/conversations/{id}/continue", "/api/v1/agent/conversations/" + uuid.NewString() + "/continue"},
			{"/api/v1/agent/conversations/{id}/regenerate", "/api/v1/agent/conversations/" + uuid.NewString() + "/regenerate"},
			{"/api/v1/agent/conversations/{id}/messages/{messageId}/edit", "/api/v1/agent/conversations/" + uuid.NewString() + "/messages/" + uuid.NewString() + "/edit"},
		} {
			router := newRouter(route.pattern)
			_, modelDeadline, ok := run(t, router, route.path, "application/json")
			if !ok || !modelDeadline.IsZero() {
				t.Fatalf("streaming request %s inherited a short model budget: %v", route.pattern, modelDeadline)
			}
			if !streamingRequests["POST "+route.pattern] {
				t.Fatalf("streaming request %s is missing from streamingRequests", route.pattern)
			}
		}
	})
}

func TestInheritDesktopRequestPreservesExecutionBoundary(t *testing.T) {
	request := desktopRequest{
		DeviceID: uuid.New(), ConnectionID: uuid.New(), Generation: 4, RouteRevision: 9,
		ModelDeadline: time.Now().Add(25 * time.Second), RouteSnapshot: &desktopRouteSnapshot{},
	}
	source := withDesktopRequest(context.Background(), request)
	target := inheritDesktopRequest(source, context.Background())
	got, ok := desktopRequestOf(target)
	if !ok || got != request {
		t.Fatalf("background job must preserve the initiating desktop context: got %#v, present=%v", got, ok)
	}
	background := inheritDesktopRequestForBackground(source, context.Background())
	backgroundRequest, ok := desktopRequestOf(background)
	if !ok || !backgroundRequest.ModelDeadline.IsZero() || backgroundRequest.RouteSnapshot != request.RouteSnapshot {
		t.Fatalf("background jobs must preserve routing scope without inheriting the request deadline: %#v", backgroundRequest)
	}
	if _, ok := desktopRequestOf(inheritDesktopRequest(context.Background(), context.Background())); ok {
		t.Fatal("server-originated background jobs must not gain desktop context")
	}
}

func TestDesktopAIClientUsesRequestModelDeadline(t *testing.T) {
	now := time.Now()
	server := &Server{now: func() time.Time { return now }}
	request := desktopRequest{ModelDeadline: now.Add(25 * time.Second)}
	ctx := withDesktopRequest(context.Background(), request)
	route := &route{Desktop: &desktopExecution{Deadline: now.Add(5 * time.Minute)}}
	before := time.Now()
	clientCtx, client := server.aiClientForRoute(ctx, route)
	after := time.Now()
	execution := clientCtx.Value(desktopExecutionContextKey{}).(desktopExecution)
	if !execution.Deadline.Equal(request.ModelDeadline) {
		t.Fatalf("desktop model deadline=%s, want %s", execution.Deadline, request.ModelDeadline)
	}
	minTimeout, maxTimeout := request.ModelDeadline.Sub(after), request.ModelDeadline.Sub(before)
	if client.Timeout < minTimeout || client.Timeout > maxTimeout {
		t.Fatalf("desktop model client timeout=%s, want [%s, %s]", client.Timeout, minTimeout, maxTimeout)
	}
}

func TestDesktopRouteSnapshotSurvivesMappingUpdateOnlyForStartedTask(t *testing.T) {
	ctx := context.Background()
	userID, workspaceID, deviceID := uuid.New(), uuid.New(), uuid.New()
	username := "desktop_snapshot_" + userID.String()
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO app_user (id, username, password_hash) VALUES ($1,$2,'test')`, userID, username); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO workspace (id, name, created_by_user_id) VALUES ($1,'desktop snapshot test',$2)`, workspaceID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_device (id,user_id,public_key,name,platform) VALUES ($1,$2,$3,'test','windows-x64')`,
		deviceID, userID, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_route_state (workspace_id,user_id,device_id,revision) VALUES ($1,$2,$3,2)`,
		workspaceID, userID, deviceID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_route (workspace_id,user_id,device_id,task_type,execution_location,model)
		VALUES ($1,$2,$3,'default','disabled','')`, workspaceID, userID, deviceID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM workspace WHERE id=$1`, workspaceID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM app_user WHERE id=$1`, userID)
	})

	request := desktopRequest{DeviceID: deviceID, RouteRevision: 2, RouteSnapshot: &desktopRouteSnapshot{}}
	snapshot, err := env.srv.desktopRouteSnapshotFor(ctx, request, workspaceID, userID)
	if err != nil {
		t.Fatalf("load route snapshot: %v", err)
	}
	if snapshot.routes["default"].ExecutionLocation != "disabled" {
		t.Fatalf("unexpected initial mapping: %#v", snapshot.routes)
	}
	if _, err := env.srv.db.Exec(ctx, `DELETE FROM desktop_route WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3`,
		workspaceID, userID, deviceID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `UPDATE desktop_route_state SET revision=3 WHERE workspace_id=$1 AND user_id=$2 AND device_id=$3`,
		workspaceID, userID, deviceID); err != nil {
		t.Fatal(err)
	}
	continued, err := env.srv.desktopRouteSnapshotFor(ctx, request, workspaceID, userID)
	if err != nil || continued.routes["default"].ExecutionLocation != "disabled" {
		t.Fatalf("started task must keep its immutable route snapshot: snapshot=%#v err=%v", continued, err)
	}
	if _, err := env.srv.desktopRouteSnapshotFor(ctx,
		desktopRequest{DeviceID: deviceID, RouteRevision: 2, RouteSnapshot: &desktopRouteSnapshot{}}, workspaceID, userID); err == nil {
		t.Fatal("new request with stale route revision must not reuse the old mapping")
	}
}

func TestDesktopUpstreamErrorDoesNotCompletePartialResponse(t *testing.T) {
	requestID := uuid.New()
	p := &desktopPending{
		id: requestID, responseStarted: true, responseDone: make(chan struct{}),
		responseQueue: make(chan []byte, 4), requestDone: make(chan struct{}), responseLimit: 1024,
	}
	p.responseQueue <- []byte("partial response")
	c := &desktopConnection{pending: map[uuid.UUID]*desktopPending{requestID: p}, done: make(chan struct{})}
	s := &Server{now: time.Now}

	raw := []byte(`{"type":"upstream.error","request_id":"` + requestID.String() + `","error_code":"credential_echo"}`)
	if err := s.desktopHandleMessage(c, raw); err != nil {
		t.Fatalf("upstream.error 应被接受：%v", err)
	}

	reader, writer := io.Pipe()
	p.response = writer
	go s.desktopPumpResponse(c, p, writer)
	body, err := io.ReadAll(reader)
	if string(body) != "partial response" {
		t.Fatalf("应保留已读取字节供解析器拒绝不完整响应，得到 %q", body)
	}
	if err == nil || err.Error() != "客户端模型响应被安全过滤或意外中止" {
		t.Fatalf("中止必须以读取错误结束，避免把截断响应视为成功，得到 %v", err)
	}
}

func TestDesktopUpstreamErrorRequiresHeadersAndAllowlistedCode(t *testing.T) {
	for _, tc := range []struct {
		name    string
		started bool
		code    string
	}{
		{name: "before headers", started: false, code: "credential_echo"},
		{name: "unknown code", started: true, code: "raw_error"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requestID := uuid.New()
			p := &desktopPending{id: requestID, responseStarted: tc.started, responseDone: make(chan struct{})}
			c := &desktopConnection{pending: map[uuid.UUID]*desktopPending{requestID: p}}
			raw := []byte(`{"type":"upstream.error","request_id":"` + requestID.String() + `","error_code":"` + tc.code + `"}`)
			if err := (&Server{now: time.Now}).desktopHandleMessage(c, raw); err == nil {
				t.Fatal("非法 upstream.error 应被拒绝")
			}
			select {
			case <-p.responseDone:
				t.Fatal("非法 upstream.error 不得结束响应")
			default:
			}
		})
	}
}

func TestDesktopRetryAfterRejectsUnsafeValues(t *testing.T) {
	for _, value := range []string{"", "-1", "999999", "0\r\nSet-Cookie: x=y", "not a date"} {
		if desktopRetryAfterAllowed(value) {
			t.Errorf("不应转发非法 Retry-After %q", value)
		}
	}
	if !desktopRetryAfterAllowed("30") || !desktopRetryAfterAllowed("Wed, 21 Oct 2015 07:28:00 GMT") {
		t.Fatal("应接受有限秒数和有效 HTTP 日期")
	}
	h := desktopResponseHeaders(desktopResponseStart{contentType: "application/json", retryAfter: "1\r\nX-Leak: yes"})
	if h.Get("Retry-After") != "" || h.Get("X-Leak") != "" {
		t.Fatalf("不安全的上游响应头被转发：%v", h)
	}
}

func TestDesktopControlFramesAreBoundedInBothDirections(t *testing.T) {
	c := &desktopConnection{control: make(chan desktopFrame, 1), done: make(chan struct{})}
	if err := (&Server{now: time.Now}).desktopSendJSON(c, desktopWireMessage{Type: "channel.heartbeat"}); err != nil {
		t.Fatalf("合法控制消息应可发送：%v", err)
	}
	if err := (&Server{now: time.Now}).desktopSendJSON(c, desktopWireMessage{
		Type: "request.open", Model: string(make([]byte, desktopMaxControlBytes)),
	}); err == nil {
		t.Fatal("超过 16 KiB 的控制消息必须拒绝发送")
	}
	if err := (&Server{now: time.Now}).desktopHandleMessage(c, make([]byte, desktopMaxControlBytes+1)); err == nil {
		t.Fatal("超过 16 KiB 的控制消息必须拒绝接收")
	}
}

func TestDesktopControlFramesAreRateLimited(t *testing.T) {
	c := &desktopConnection{}
	now := time.Date(2026, 10, 16, 0, 0, 0, 0, time.UTC)
	for i := 0; i < desktopControlBurst; i++ {
		if !c.allowControlFrame(false, now) {
			t.Fatalf("burst 内第 %d 条控制消息不应被限流", i+1)
		}
	}
	if c.allowControlFrame(false, now) {
		t.Fatal("超过控制消息突发额度后必须限流")
	}
	if !c.allowControlFrame(false, now.Add(time.Second)) {
		t.Fatal("额度应按每秒速率恢复")
	}
}

func newDesktopWriteLoopHarness(t *testing.T) (*Server, *desktopConnection, *websocket.Conn, func()) {
	t.Helper()
	hold := make(chan struct{})
	serverConnCh := make(chan *websocket.Conn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		serverConnCh <- conn
		<-hold
	}))
	dialCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	client, _, err := websocket.Dial(dialCtx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		srv.Close()
		t.Fatalf("dial desktop test channel: %v", err)
	}
	client.SetReadLimit(2 * desktopChunkBytes)
	serverConn := <-serverConnCh
	c := &desktopConnection{
		conn: serverConn, control: make(chan desktopFrame, 64),
		data: make(chan desktopFrame, desktopInflightChunks),
		done: make(chan struct{}), pending: map[uuid.UUID]*desktopPending{},
	}
	cleanup := func() {
		close(c.done)
		close(hold)
		client.CloseNow()
		serverConn.CloseNow()
		srv.Close()
	}
	return &Server{now: time.Now}, c, client, cleanup
}

func readDesktopTestFrame(t *testing.T, ctx context.Context, conn *websocket.Conn) (websocket.MessageType, []byte) {
	t.Helper()
	kind, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read desktop test frame: %v", err)
	}
	return kind, data
}

func TestDesktopWriteLoopPreservesRequestEndOrder(t *testing.T) {
	s, c, client, cleanup := newDesktopWriteLoopHarness(t)
	t.Cleanup(cleanup)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	go func() { _ = s.desktopWriteLoop(c) }()

	body := bytes.Repeat([]byte{0xAB}, 2*desktopChunkBytes+3)
	p := &desktopPending{
		id: uuid.New(), started: make(chan desktopResponseStart, 1),
		credits: make(chan struct{}, desktopInflightChunks), requestDone: make(chan struct{}),
		responseQueue: make(chan []byte, desktopInflightChunks), responseDone: make(chan struct{}),
		responseLimit: 1 << 20,
	}
	for i := 0; i < desktopInflightChunks; i++ {
		p.credits <- struct{}{}
	}
	c.pending[p.id] = p
	errCh := make(chan error, 1)
	go func() {
		_, err := s.desktopUploadAndWait(ctx, c, p, httptest.NewRequest(http.MethodPost, "/desktop", bytes.NewReader(body)))
		errCh <- err
	}()

	wantChunks := (len(body) + desktopChunkBytes - 1) / desktopChunkBytes
	for i := 0; i < wantChunks; i++ {
		kind, data := readDesktopTestFrame(t, ctx, client)
		if kind != websocket.MessageBinary {
			t.Fatalf("第 %d 帧应为二进制分块，实际为 %v", i, kind)
		}
		if len(data) < 20 {
			t.Fatalf("第 %d 帧缺少分块头", i)
		}
		if seq := binary.BigEndian.Uint32(data[16:20]); seq != uint32(i) {
			t.Fatalf("第 %d 帧序号为 %d", i, seq)
		}
		start, end := i*desktopChunkBytes, (i+1)*desktopChunkBytes
		if end > len(body) {
			end = len(body)
		}
		if !bytes.Equal(data[20:], body[start:end]) {
			t.Fatalf("第 %d 帧内容与请求体不一致", i)
		}
	}
	kind, data := readDesktopTestFrame(t, ctx, client)
	if kind != websocket.MessageText {
		t.Fatalf("request.end 应为文本帧，实际为 %v", kind)
	}
	var end desktopWireMessage
	if err := json.Unmarshal(data, &end); err != nil {
		t.Fatalf("解析 request.end: %v", err)
	}
	if end.Type != "request.end" || end.RequestID != p.id || end.Sequence != uint32(wantChunks) {
		t.Fatalf("request.end 不匹配: %#v", end)
	}
	cancel()
	select {
	case <-errCh:
	case <-time.After(2 * time.Second):
		t.Fatal("desktopUploadAndWait 未在取消后返回")
	}
}

func TestDesktopWriteLoopKeepsControlPriority(t *testing.T) {
	s, c, client, cleanup := newDesktopWriteLoopHarness(t)
	t.Cleanup(cleanup)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c.data <- desktopFrame{kind: websocket.MessageBinary, data: []byte("payload")}
	c.control <- desktopFrame{
		kind: websocket.MessageText, data: []byte(`{"type":"channel.heartbeat_ack"}`),
	}
	go func() { _ = s.desktopWriteLoop(c) }()

	kind, data := readDesktopTestFrame(t, ctx, client)
	if kind != websocket.MessageText || string(data) != `{"type":"channel.heartbeat_ack"}` {
		t.Fatalf("控制帧应优先发送，实际 kind=%v data=%s", kind, data)
	}
	kind, data = readDesktopTestFrame(t, ctx, client)
	if kind != websocket.MessageBinary || string(data) != "payload" {
		t.Fatalf("数据帧应随后发送，实际 kind=%v data=%s", kind, data)
	}
}

func TestDesktopResponseChunkBurstWithinByteCreditPreservesOrder(t *testing.T) {
	s := &Server{now: time.Now}
	requestID := uuid.New()
	p := &desktopPending{
		id: requestID, responseStarted: true, responseSeq: 0,
		responseQueue:  make(chan []byte, desktopInflightChunks),
		responseDone:   make(chan struct{}),
		requestDone:    make(chan struct{}),
		responseCredit: int64(desktopInflightChunks * desktopChunkBytes),
		responseLimit:  1 << 20,
	}
	c := &desktopConnection{
		control: make(chan desktopFrame, 4), done: make(chan struct{}),
		pending: map[uuid.UUID]*desktopPending{requestID: p},
	}

	var want bytes.Buffer
	for i := 0; i < 16; i++ {
		body := bytes.Repeat([]byte{byte('a' + i)}, 120)
		want.Write(body)
		if err := s.desktopHandleResponseChunk(c, desktopResponseChunk(requestID, uint32(i), body)); err != nil {
			t.Fatalf("第 %d 个 120B 小分块在 256KiB 授信内应被接收，实际失败：%v", i, err)
		}
	}
	if err := s.desktopHandleMessage(c, []byte(`{"type":"upstream.end","request_id":"`+requestID.String()+`"}`)); err != nil {
		t.Fatalf("尾帧 upstream.end 应被接受：%v", err)
	}

	reader, writer := io.Pipe()
	p.response = writer
	pumpDone := make(chan struct{})
	go func() {
		s.desktopPumpResponse(c, p, writer)
		close(pumpDone)
	}()
	got, err := io.ReadAll(reader)
	if err != nil {
		t.Fatalf("读取保序响应失败：%v", err)
	}
	if !bytes.Equal(got, want.Bytes()) {
		t.Fatalf("小分块突发后响应顺序或字节内容被破坏：got=%d want=%d", len(got), want.Len())
	}
	select {
	case <-pumpDone:
	case <-time.After(time.Second):
		t.Fatal("响应泵未在 upstream.end 后结束")
	}

	t.Run("exceeding remaining byte credit is rejected", func(t *testing.T) {
		p2 := &desktopPending{
			id: uuid.New(), responseStarted: true,
			responseQueue:  make(chan []byte, desktopInflightChunks),
			responseDone:   make(chan struct{}),
			requestDone:    make(chan struct{}),
			responseCredit: 4,
			responseLimit:  1 << 20,
		}
		c2 := &desktopConnection{
			control: make(chan desktopFrame, 4), done: make(chan struct{}),
			pending: map[uuid.UUID]*desktopPending{p2.id: p2},
		}
		if err := s.desktopHandleResponseChunk(c2, desktopResponseChunk(p2.id, 0, []byte("12345"))); err == nil {
			t.Fatal("超过剩余 responseCredit 的分块必须被拒绝")
		}
	})
}

func TestDesktopCancelledRequestAbsorbsLateClientFrames(t *testing.T) {
	s, c, p := newDesktopCancellationTestState()
	p.responseStarted = true
	reader, writer := io.Pipe()
	p.response = writer
	p.responseQueue <- []byte("upstream response")
	if err := reader.Close(); err != nil {
		t.Fatal(err)
	}
	s.desktopPumpResponse(c, p, writer)
	assertDesktopCancelFrame(t, c, "response_consumer_closed")

	if err := s.desktopHandleResponseChunk(c, desktopResponseChunk(p.id, 0, []byte("late chunk"))); err != nil {
		t.Fatalf("取消后的在途响应分块不得杀断连接：%v", err)
	}
	for _, raw := range []string{
		`{"type":"upstream.end","request_id":"` + p.id.String() + `"}`,
		`{"type":"upstream.error","request_id":"` + p.id.String() + `","error_code":"upstream_stream_failed"}`,
		`{"type":"credit","request_id":"` + p.id.String() + `","direction":"request","count":65536}`,
		`{"type":"upstream.headers","request_id":"` + p.id.String() + `","status":200,"content_type":"text/event-stream"}`,
		`{"type":"request.error","request_id":"` + p.id.String() + `","error_code":"offline"}`,
	} {
		if err := s.desktopHandleMessage(c, []byte(raw)); err != nil {
			t.Fatalf("取消后的在途控制帧 %s 不得杀断连接：%v", raw, err)
		}
	}

	unknown := uuid.New()
	if err := s.desktopHandleResponseChunk(c, desktopResponseChunk(unknown, 0, []byte("forged"))); err == nil {
		t.Fatal("从未开启过的未知响应 request_id 必须继续报错")
	}
	for _, raw := range []string{
		`{"type":"upstream.end","request_id":"` + unknown.String() + `"}`,
		`{"type":"credit","request_id":"` + unknown.String() + `","direction":"request","count":65536}`,
		`{"type":"upstream.headers","request_id":"` + unknown.String() + `","status":200,"content_type":"text/event-stream"}`,
		`{"type":"request.error","request_id":"` + unknown.String() + `","error_code":"offline"}`,
	} {
		if err := s.desktopHandleMessage(c, []byte(raw)); err == nil {
			t.Fatalf("未知控制帧 %s 必须继续报错", raw)
		}
	}

	c.mu.Lock()
	for i := 0; i < desktopMaxCancelledRequests+6; i++ {
		c.rememberCancelledRequestLocked(uuid.New())
	}
	if len(c.cancelledRequests) != desktopMaxCancelledRequests {
		c.mu.Unlock()
		t.Fatalf("cancelledRequests 容量=%d，期望=%d", len(c.cancelledRequests), desktopMaxCancelledRequests)
	}
	if _, ok := c.cancelledRequests[p.id]; ok {
		c.mu.Unlock()
		t.Fatal("cancelledRequests 超过 64 条后未按 FIFO 淘汰最早的请求")
	}
	c.mu.Unlock()
}

func TestDesktopResponseCreditCoalescesSmallChunks(t *testing.T) {
	s := &Server{now: time.Now}
	requestID := uuid.New()
	p := &desktopPending{
		id: requestID, responseStarted: true,
		responseQueue:  make(chan []byte, desktopInflightChunks),
		responseDone:   make(chan struct{}),
		requestDone:    make(chan struct{}),
		responseCredit: int64(desktopInflightChunks * desktopChunkBytes),
		responseLimit:  1 << 20,
	}
	c := &desktopConnection{
		control: make(chan desktopFrame, 64), done: make(chan struct{}),
		pending: map[uuid.UUID]*desktopPending{requestID: p},
	}
	reader, writer := io.Pipe()
	p.response = writer
	readDone := make(chan []byte, 1)
	go func() {
		body, _ := io.ReadAll(reader)
		readDone <- body
	}()
	pumpDone := make(chan struct{})
	go func() {
		s.desktopPumpResponse(c, p, writer)
		close(pumpDone)
	}()

	chunk := bytes.Repeat([]byte{'x'}, 512)
	for i := 0; i < 200; i++ {
		p.responseQueue <- chunk
	}
	p.endResponse()
	select {
	case <-pumpDone:
	case <-time.After(2 * time.Second):
		t.Fatal("响应泵未结束")
	}
	body := <-readDone
	if len(body) != 200*len(chunk) {
		t.Fatalf("响应泵输出字节数=%d，期望=%d", len(body), 200*len(chunk))
	}
	if got := len(c.control); got != 1 {
		t.Fatalf("100KiB 小分块应只合并为 1 条 response.credit，实际=%d", got)
	}
	frame := <-c.control
	var credit desktopWireMessage
	if err := json.Unmarshal(frame.data, &credit); err != nil {
		t.Fatal(err)
	}
	if credit.Type != "response.credit" || credit.Count != desktopChunkBytes {
		t.Fatalf("合并后的 response.credit 不匹配：%#v", credit)
	}

	t.Run("control queue full rolls back response credit", func(t *testing.T) {
		p2 := &desktopPending{
			id: uuid.New(), responseStarted: true,
			responseQueue: make(chan []byte, desktopInflightChunks),
			responseDone:  make(chan struct{}), requestDone: make(chan struct{}),
			responseLimit: 1 << 20,
		}
		c2 := &desktopConnection{
			control: make(chan desktopFrame, 1), done: make(chan struct{}),
			pending: map[uuid.UUID]*desktopPending{p2.id: p2},
		}
		c2.control <- desktopFrame{kind: websocket.MessageText, data: []byte(`{"type":"channel.heartbeat_ack"}`)}
		reader2, writer2 := io.Pipe()
		p2.response = writer2
		p2.responseQueue <- bytes.Repeat([]byte{'z'}, desktopChunkBytes)
		p2.endResponse()
		go func() { _, _ = io.Copy(io.Discard, reader2) }()
		s.desktopPumpResponse(c2, p2, writer2)
		p2.responseMu.Lock()
		credit := p2.responseCredit
		p2.responseMu.Unlock()
		if credit != 0 {
			t.Fatalf("控制队列满时 responseCredit 未回滚，实际=%d", credit)
		}
	})
}
