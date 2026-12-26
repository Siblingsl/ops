package app

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

type windowAuditListResp struct {
	Items  []windowAuditEventDTO `json:"items"`
	Cursor string                `json:"cursor"`
}

func insertWindowGovAuditAt(t *testing.T, wsID uuid.UUID, userID, windowID *uuid.UUID,
	kind string, createdAt time.Time, detailJSON string) int64 {
	t.Helper()
	var u, w any
	if userID != nil {
		u = *userID
	}
	if windowID != nil {
		w = *windowID
	}
	var id int64
	if err := env.srv.db.QueryRow(context.Background(), `
		INSERT INTO agent_window_audit (workspace_id, user_id, window_id, kind, detail, created_at)
		VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING id`,
		wsID, u, w, kind, detailJSON, createdAt).Scan(&id); err != nil {
		t.Fatalf("insert audit: %v", err)
	}
	return id
}

// ---- 用例 1：统一写审计脱敏 / 截断 / 字段落库 / 读取二次脱敏 ----

func TestAgentWindowAuditWriteSanitizeAndList(t *testing.T) {
	w := newWindowGovWorkspace(t)
	owner := w.addMember(t, "owner")
	windowID := w.addWindow(t, owner.UserID, "审计脱敏窗口")
	actionID, manifestID := uuid.New(), uuid.New()
	ctx := context.Background()

	detail := map[string]any{
		"password":      "p@ssw0rd-raw",
		"token":         "omcp_abcdefgh123456",
		"cookie":        "sid=raw-cookie",
		"authorization": "Bearer raw-bearer-token",
		"page_text":     "页面机密正文",
		"draft":         "完整草稿正文",
		"body":          "html body",
		"html":          "<p>secret</p>",
		"screenshot":    "base64-image",
		"secret_note":   "raw-nested-secret-field",
		"nested": map[string]any{
			"ok":     "yes",
			"secret": "raw-nested-secret",
			"deep":   map[string]any{"a": "b"},
		},
		"long":         strings.Repeat("长", 260),
		"token_prefix": "mcp_ab12",
		"args_digest":  "sha256:abcd",
		"event_id":     "evt-safe-1",
		"note":         "联系 Bearer rawvalue123 获取",
		"arr":          []string{"ok", "sk-abcdef123456", "tail"},
	}
	err := env.srv.writeWindowAudit(ctx, nil, windowAuditEntry{
		WorkspaceID: w.wsID,
		UserID:      &owner.UserID,
		WindowID:    &windowID,
		ActionID:    &actionID,
		ManifestID:  &manifestID,
		Kind:        "takeover",
		Detail:      detail,
	})
	if err != nil {
		t.Fatalf("writeWindowAudit: %v", err)
	}

	// 落库行：列完整，detail 已脱敏/截断，原始敏感串不得存在。
	var (
		rowID                  int64
		gotUser, gotWindow     uuid.UUID
		gotAction, gotManifest uuid.UUID
		rawDetail              []byte
		createdAt              time.Time
	)
	if err := env.srv.db.QueryRow(ctx, `
		SELECT id, user_id, window_id, action_id, manifest_id, detail, created_at
		  FROM agent_window_audit
		 WHERE workspace_id=$1 AND kind='takeover' ORDER BY id DESC LIMIT 1`, w.wsID).
		Scan(&rowID, &gotUser, &gotWindow, &gotAction, &gotManifest, &rawDetail, &createdAt); err != nil {
		t.Fatalf("query audit row: %v", err)
	}
	if gotUser != owner.UserID || gotWindow != windowID || gotAction != actionID || gotManifest != manifestID {
		t.Fatalf("审计列落库不正确: user=%v window=%v action=%v manifest=%v", gotUser, gotWindow, gotAction, gotManifest)
	}
	if createdAt.IsZero() {
		t.Fatal("审计 created_at 不得为零值")
	}
	rawText := string(rawDetail)
	for _, leak := range []string{
		"p@ssw0rd-raw", "omcp_abcdefgh123456", "raw-cookie", "raw-bearer-token",
		"页面机密正文", "完整草稿正文", "raw-nested-secret", "raw-nested-secret-field",
		"sk-abcdef123456", "rawvalue123", "<p>secret</p>", "base64-image",
	} {
		if strings.Contains(rawText, leak) {
			t.Fatalf("落库审计 detail 泄漏敏感串 %q: %s", leak, rawText)
		}
	}
	stored := windowGovDecodeMap(t, rawDetail)
	for _, key := range []string{"password", "token", "cookie", "authorization", "page_text", "draft", "body", "html", "screenshot", "secret_note"} {
		if _, exists := stored[key]; exists {
			t.Fatalf("落库 detail 不应包含敏感 key %q: %s", key, rawText)
		}
	}
	if stored["token_prefix"] != "mcp_ab12" || stored["args_digest"] != "sha256:abcd" || stored["event_id"] != "evt-safe-1" {
		t.Fatalf("允许的安全投影字段被误删: %s", rawText)
	}
	if n := utf8.RuneCountInString(stored["long"].(string)); n > 200 {
		t.Fatalf("超长字符串必须截断到 200 字符，got %d", n)
	}
	if !strings.Contains(stored["note"].(string), "[REDACTED]") {
		t.Fatalf("值内 Bearer 凭据应脱敏: %v", stored["note"])
	}
	arr, _ := stored["arr"].([]any)
	if len(arr) != 3 || arr[1] != "[REDACTED_TOKEN]" {
		t.Fatalf("数组内 token 应脱敏并保留安全项: %v", stored["arr"])
	}
	nested, _ := stored["nested"].(map[string]any)
	if nested["ok"] != "yes" || nested["secret"] != nil {
		t.Fatalf("嵌套对象应过滤敏感 key 并保留安全项: %v", stored["nested"])
	}

	// 读取投影同样脱敏。
	items, next, err := env.srv.listWindowAudits(ctx, windowAuditFilter{WorkspaceID: w.wsID, Limit: 10})
	if err != nil {
		t.Fatalf("listWindowAudits: %v", err)
	}
	if next != "" || len(items) != 1 {
		t.Fatalf("list 结果 items=%d next=%q", len(items), next)
	}
	if items[0].ID != rowID {
		t.Fatalf("projected id=%d want %d", items[0].ID, rowID)
	}
	projectedText := string(items[0].Detail)
	for _, leak := range []string{"p@ssw0rd-raw", "omcp_abcdefgh123456", "raw-cookie", "raw-bearer-token", "页面机密正文"} {
		if strings.Contains(projectedText, leak) {
			t.Fatalf("读取投影泄漏 %q: %s", leak, projectedText)
		}
	}
	recent, err := env.srv.recentWindowAudits(ctx, w.wsID, 20)
	if err != nil || len(recent) != 1 {
		t.Fatalf("recentWindowAudits len=%d err=%v", len(recent), err)
	}

	// nil detail → '{}'；非法 kind / 空 workspace 拒绝。
	if err := env.srv.writeWindowAudit(ctx, nil, windowAuditEntry{
		WorkspaceID: w.wsID, UserID: &owner.UserID, Kind: "handback",
	}); err != nil {
		t.Fatalf("nil detail audit: %v", err)
	}
	var emptyDetail []byte
	if err := env.srv.db.QueryRow(ctx, `
		SELECT detail FROM agent_window_audit WHERE workspace_id=$1 AND kind='handback' ORDER BY id DESC LIMIT 1`,
		w.wsID).Scan(&emptyDetail); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(emptyDetail)) != "{}" {
		t.Fatalf("nil detail 应落库 '{}', got %s", emptyDetail)
	}
	if err := env.srv.writeWindowAudit(ctx, nil, windowAuditEntry{
		WorkspaceID: w.wsID, Kind: "bogus_kind",
	}); err == nil {
		t.Fatal("未知 kind 必须拒绝写入")
	}
	if err := env.srv.writeWindowAudit(ctx, nil, windowAuditEntry{
		WorkspaceID: uuid.Nil, Kind: "handback",
	}); err == nil {
		t.Fatal("空 workspace 必须拒绝写入")
	}
}

// ---- 用例 2：GET /agent/window-audit 权限 / 筛选 / 分页 / 越权 ----

func TestAgentWindowAuditListPermissionsFiltersAndPaging(t *testing.T) {
	w := newWindowGovWorkspace(t)
	owner := w.addMember(t, "owner")
	editor := w.addMember(t, "editor")
	viewer := w.addMember(t, "viewer")
	nonMember := w.addNonMember(t)

	foreign := newWindowGovWorkspace(t)
	foreignOwner := foreign.addMember(t, "owner")

	w1 := w.addWindow(t, owner.UserID, "窗口一")
	w2 := w.addWindow(t, editor.UserID, "窗口二")
	w3 := w.addWindow(t, viewer.UserID, "窗口三")
	w4 := w.addWindow(t, owner.UserID, "窗口四")
	fw := foreign.addWindow(t, foreignOwner.UserID, "外工作区窗口")

	base := time.Now().UTC().Add(-10 * 24 * time.Hour).Truncate(time.Second)
	idA1 := insertWindowGovAuditAt(t, w.wsID, &owner.UserID, &w1, "feature_toggle", base.Add(3*24*time.Hour),
		`{"feature":"agent_window_browser_enabled","enabled":true,"prev":false}`)
	_ = insertWindowGovAuditAt(t, w.wsID, &owner.UserID, &w2, "takeover", base.Add(4*24*time.Hour),
		`{"reason":"需要登录"}`)
	idA3 := insertWindowGovAuditAt(t, w.wsID, &editor.UserID, &w1, "publish_execute", base.Add(5*24*time.Hour),
		`{"result_code":"ok"}`)
	idA4 := insertWindowGovAuditAt(t, w.wsID, &viewer.UserID, &w3, "handback", base.Add(6*24*time.Hour),
		`{"note":"交还"}`)
	idA5 := insertWindowGovAuditAt(t, w.wsID, nil, nil, "manifest_create", base.Add(7*24*time.Hour),
		`{"password":"legacy-raw-pass","manifest":"kept"}`)
	idA6 := insertWindowGovAuditAt(t, foreign.wsID, &foreignOwner.UserID, &fw, "feature_toggle", base.Add(8*24*time.Hour),
		`{"feature":"agent_window_external_publish","enabled":false,"prev":true}`)
	idA7 := insertWindowGovAuditAt(t, w.wsID, &owner.UserID, &w4, "mcp_tool_call", base.Add(8*24*time.Hour),
		`{"event_id":"evt-`+uuid.NewString()+`","tool":"snapshot_page"}`)

	list := func(id *identity, query string) (int, []byte) {
		path := "/api/v1/agent/window-audit"
		if query != "" {
			path += "?" + query
		}
		return callWindowGovHandler(t, env.srv.handleAgentWindowAuditList, id, http.MethodGet, path, nil, nil)
	}
	decodeList := func(body []byte) windowAuditListResp {
		var resp windowAuditListResp
		if err := json.Unmarshal(body, &resp); err != nil {
			t.Fatalf("decode audit list: %v / %s", err, body)
		}
		return resp
	}
	idsOf := func(resp windowAuditListResp) map[int64]bool {
		out := map[int64]bool{}
		for _, it := range resp.Items {
			out[it.ID] = true
		}
		return out
	}

	// owner：可见本工作区全部（含系统 user_id=null 行），不含外工作区；详情二次脱敏。
	st, body := list(owner, "")
	if st != http.StatusOK {
		t.Fatalf("owner list status=%d body=%s", st, body)
	}
	resp := decodeList(body)
	if len(resp.Items) != 6 {
		t.Fatalf("owner 应看到本工作区 6 条审计，got %d: %s", len(resp.Items), body)
	}
	got := idsOf(resp)
	for _, want := range []int64{idA1, idA3, idA4, idA5, idA7} {
		if !got[want] {
			t.Fatalf("owner 列表缺少审计 id=%d: %s", want, body)
		}
	}
	if got[idA6] {
		t.Fatalf("owner 不得看到外工作区审计 id=%d", idA6)
	}
	for _, it := range resp.Items {
		if it.ID == idA5 {
			if strings.Contains(string(it.Detail), "legacy-raw-pass") || strings.Contains(string(it.Detail), `"password"`) {
				t.Fatalf("读取投影未二次脱敏历史脏数据: %s", it.Detail)
			}
			if d := windowGovDecodeMap(t, it.Detail); d["manifest"] != "kept" {
				t.Fatalf("读取投影误删安全字段: %s", it.Detail)
			}
		}
	}

	// editor / viewer：仅本人可见范围（即使伪造 user_id 查询参数也无效）。
	for _, tc := range []struct {
		name string
		id   *identity
		want int64
	}{
		{"editor", editor, idA3},
		{"viewer", viewer, idA4},
	} {
		st, body := list(tc.id, "user_id="+owner.UserID.String())
		if st != http.StatusOK {
			t.Fatalf("%s list status=%d body=%s", tc.name, st, body)
		}
		resp := decodeList(body)
		if len(resp.Items) != 1 || resp.Items[0].ID != tc.want {
			t.Fatalf("%s 只能看到本人审计 id=%d，got %+v", tc.name, tc.want, resp.Items)
		}
		if resp.Items[0].UserID == nil || *resp.Items[0].UserID != tc.id.UserID {
			t.Fatalf("%s 返回了非本人记录: %+v", tc.name, resp.Items[0])
		}
	}

	// 外工作区 owner 只能看到自己的 1 条。
	st, body = list(foreignOwner, "")
	if st != http.StatusOK {
		t.Fatalf("foreign owner list status=%d body=%s", st, body)
	}
	resp = decodeList(body)
	if len(resp.Items) != 1 || resp.Items[0].ID != idA6 {
		t.Fatalf("外工作区 owner 隔离失败: %+v", resp.Items)
	}

	// 筛选：kind / window_id / from-to / 组合。
	st, body = list(owner, "kind=feature_toggle")
	if st != http.StatusOK || len(decodeList(body).Items) != 1 || decodeList(body).Items[0].ID != idA1 {
		t.Fatalf("kind 筛选不正确: %d %s", st, body)
	}
	st, body = list(owner, "window_id="+w1.String())
	if st != http.StatusOK {
		t.Fatalf("window_id 筛选 status=%d body=%s", st, body)
	}
	resp = decodeList(body)
	if len(resp.Items) != 2 || !idsOf(resp)[idA1] || !idsOf(resp)[idA3] {
		t.Fatalf("window_id 筛选应返回 A1+A3，got %+v", resp.Items)
	}
	from := base.Add(5 * 24 * time.Hour).Format(time.RFC3339)
	to := base.Add(7 * 24 * time.Hour).Format(time.RFC3339)
	st, body = list(owner, "from="+from+"&to="+to)
	if st != http.StatusOK {
		t.Fatalf("时间筛选 status=%d body=%s", st, body)
	}
	resp = decodeList(body)
	if len(resp.Items) != 3 || !idsOf(resp)[idA3] || !idsOf(resp)[idA4] || !idsOf(resp)[idA5] {
		t.Fatalf("时间筛选应返回 A3/A4/A5，got %+v", resp.Items)
	}
	st, body = list(owner, "window_id="+w1.String()+"&kind=feature_toggle")
	if st != http.StatusOK || len(decodeList(body).Items) != 1 || decodeList(body).Items[0].ID != idA1 {
		t.Fatalf("组合筛选不正确: %d %s", st, body)
	}
	// 日期粒度筛选（to 含当天结束）。
	st, body = list(owner, "from="+base.Format("2006-01-02")+"&to="+base.Add(9*24*time.Hour).Format("2006-01-02"))
	if st != http.StatusOK || len(decodeList(body).Items) != 6 {
		t.Fatalf("日期粒度筛选应命中 6 条: %d %s", st, body)
	}

	// 分页：limit=2 循环取完，无重复、按 id 倒序、末页无 cursor。
	seen := map[int64]bool{}
	cursor := ""
	pages := 0
	var prevID int64 = 1 << 62
	for {
		q := "limit=2"
		if cursor != "" {
			q += "&cursor=" + cursor
		}
		st, body = list(owner, q)
		if st != http.StatusOK {
			t.Fatalf("分页 status=%d body=%s", st, body)
		}
		resp = decodeList(body)
		pages++
		for _, it := range resp.Items {
			if seen[it.ID] {
				t.Fatalf("分页出现重复 id=%d", it.ID)
			}
			if it.ID >= prevID {
				t.Fatalf("分页不是 id 倒序: %d after %d", it.ID, prevID)
			}
			prevID = it.ID
			seen[it.ID] = true
		}
		cursor = resp.Cursor
		if cursor == "" {
			break
		}
		if pages > 10 {
			t.Fatal("分页未终止")
		}
	}
	if pages != 3 || len(seen) != 6 {
		t.Fatalf("分页页数=%d 总数=%d，want 3 页 6 条", pages, len(seen))
	}

	// 非法参数 400；未登录 401；非成员 404。
	badQueries := []string{
		"window_id=not-a-uuid",
		"kind=bogus_kind",
		"from=not-a-time",
		"to=not-a-time",
		"from=" + base.Add(5*24*time.Hour).Format(time.RFC3339) + "&to=" + base.Format(time.RFC3339),
		"cursor=abc",
		"cursor=0",
		"limit=abc",
		"limit=0",
	}
	for _, q := range badQueries {
		st, body := list(owner, q)
		if st != http.StatusBadRequest || windowGovErrorCode(t, body) != "window_params_invalid" {
			t.Fatalf("非法查询 %q 应 400 window_params_invalid: %d %s", q, st, body)
		}
	}
	// limit 超上限按 200 截断而非报错。
	st, body = list(owner, "limit=999")
	if st != http.StatusOK {
		t.Fatalf("limit=999 status=%d body=%s", st, body)
	}
	st, body = list(nil, "")
	if st != http.StatusUnauthorized || windowGovErrorCode(t, body) != "unauthenticated" {
		t.Fatalf("未登录应 401: %d %s", st, body)
	}
	st, body = list(nonMember, "")
	if st != http.StatusNotFound || windowGovErrorCode(t, body) != "not_found" {
		t.Fatalf("非成员应 404 not_found: %d %s", st, body)
	}
}

// ---- 用例 3：180 天保留清理 helper ----

func TestAgentWindowAuditRetentionCleanup(t *testing.T) {
	if windowAuditRetentionDays != 180 {
		t.Fatalf("windowAuditRetentionDays=%d，want 180", windowAuditRetentionDays)
	}
	w := newWindowGovWorkspace(t)
	owner := w.addMember(t, "owner")
	now := time.Now().UTC().Truncate(time.Second)

	idOld1 := insertWindowGovAuditAt(t, w.wsID, &owner.UserID, nil, "handback", now.Add(-181*24*time.Hour), `{}`)
	idOld2 := insertWindowGovAuditAt(t, w.wsID, &owner.UserID, nil, "takeover", now.Add(-200*24*time.Hour), `{}`)
	idEdge := insertWindowGovAuditAt(t, w.wsID, &owner.UserID, nil, "handback", now.Add(-180*24*time.Hour), `{}`)
	idRecent := insertWindowGovAuditAt(t, w.wsID, &owner.UserID, nil, "handback", now.Add(-179*24*time.Hour), `{}`)

	deleted, err := env.srv.cleanupWindowAudit(context.Background(), now)
	if err != nil {
		t.Fatalf("cleanupWindowAudit: %v", err)
	}
	if deleted != 2 {
		t.Fatalf("清理条数=%d，want 2（严格早于 180 天的 2 条）", deleted)
	}
	var remaining []int64
	rows, err := env.srv.db.Query(context.Background(),
		`SELECT id FROM agent_window_audit WHERE workspace_id=$1 ORDER BY id`, w.wsID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		remaining = append(remaining, id)
	}
	if len(remaining) != 2 || remaining[0] != idEdge || remaining[1] != idRecent {
		t.Fatalf("清理后保留 id=%v，期望 [%d %d]（old ids %d/%d 应删除）", remaining, idEdge, idRecent, idOld1, idOld2)
	}
}

// ---- 用例 4：MCP 审计回写（desktop proof / 脱敏 / 幂等 / 批量 / 越权 / 参数） ----

type windowMcpTestDevice struct {
	id   uuid.UUID
	pub  ed25519.PublicKey
	priv ed25519.PrivateKey
}

func insertWindowMcpDevice(t *testing.T, userID uuid.UUID) windowMcpTestDevice {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	devID := uuid.New()
	if _, err := env.srv.db.Exec(context.Background(), `
		INSERT INTO desktop_device (id, user_id, public_key, name, platform)
		VALUES ($1,$2,$3,'BW-41 测试设备','windows-x64')`, devID, userID, []byte(pub)); err != nil {
		t.Fatalf("insert desktop_device: %v", err)
	}
	return windowMcpTestDevice{id: devID, pub: pub, priv: priv}
}

// buildMcpAuditRequest 生成合法挑战 + 签名请求；tweak 可改写挑战或请求头制造负例。
func buildMcpAuditRequest(t *testing.T, id *identity, dev windowMcpTestDevice, body []byte,
	tweakChallenge func(*desktopChallenge), tweakReq func(*http.Request), signWith ed25519.PrivateKey) (*http.Request, uuid.UUID) {
	t.Helper()
	c := desktopChallenge{
		ID:          uuid.New(),
		Nonce:       []byte("bw41-nonce-1234"),
		UserID:      id.UserID,
		SessionID:   id.SessionID,
		WorkspaceID: id.WorkspaceID,
		DeviceID:    dev.id,
		Operation:   awMcpAuditProofOperation,
		Method:      http.MethodPost,
		Path:        awMcpAuditPath,
		BodyHash:    sha256.Sum256(body),
		PublicKey:   append([]byte(nil), dev.pub...),
		ExpiresAt:   time.Now().Add(time.Minute),
	}
	if tweakChallenge != nil {
		tweakChallenge(&c)
	}
	env.srv.desktop.mu.Lock()
	env.srv.desktop.challenges[c.ID] = c
	env.srv.desktop.mu.Unlock()
	key := signWith
	if key == nil {
		key = dev.priv
	}
	sig := ed25519.Sign(key, desktopSignaturePayload(c))
	req := httptest.NewRequest(http.MethodPost, awMcpAuditPath, bytes.NewReader(body))
	req = req.WithContext(context.WithValue(req.Context(), ctxMember, id))
	req.Header.Set("X-OPS-Desktop-Challenge", c.ID.String())
	req.Header.Set("X-OPS-Desktop-Signature", base64.StdEncoding.EncodeToString(sig))
	if tweakReq != nil {
		tweakReq(req)
	}
	return req, c.ID
}

func runWindowMcpAuditReq(req *http.Request) (int, []byte) {
	rec := httptest.NewRecorder()
	env.srv.h(env.srv.handleDesktopBrowserMcpAudit)(rec, req)
	return rec.Code, rec.Body.Bytes()
}

func TestAgentWindowMcpAuditProofAuthAndBatchIdempotency(t *testing.T) {
	w := newWindowGovWorkspace(t)
	owner := w.addMember(t, "owner")
	editor := w.addMember(t, "editor")
	viewer := w.addMember(t, "viewer")
	nonMember := w.addNonMember(t)
	foreign := newWindowGovWorkspace(t)
	foreignOwner := foreign.addMember(t, "owner")

	windowID := w.addWindow(t, owner.UserID, "MCP 审计窗口")
	editorWindow := w.addWindow(t, editor.UserID, "Editor 窗口")
	foreignWindow := foreign.addWindow(t, foreignOwner.UserID, "外工作区窗口")
	dev := insertWindowMcpDevice(t, owner.UserID)
	editorDev := insertWindowMcpDevice(t, editor.UserID)
	foreignDev := insertWindowMcpDevice(t, foreignOwner.UserID)
	ctx := context.Background()

	// 1. 单事件（§6.1 冻结请求体）：成功写入 mcp_tool_call，未知敏感字段不得入库。
	single := map[string]any{
		"event_id":     "evt-bw41-1",
		"session_id":   "sess-1",
		"event":        "call",
		"tool":         "snapshot_page",
		"window_id":    windowID.String(),
		"args_digest":  "sha256:abcd",
		"result_code":  "ok",
		"duration_ms":  123,
		"token_prefix": "mcp_ab12",
		"client":       "Claude Code",
		// 故意塞入未知敏感字段：struct 忽略了它们，不得进入 detail。
		"token":    "omcp_full_secret_123456",
		"password": "raw-pass",
		"content":  "页面正文",
	}
	body, _ := json.Marshal(single)
	req, _ := buildMcpAuditRequest(t, owner, dev, body, nil, nil, nil)
	st, out := runWindowMcpAuditReq(req)
	if st != http.StatusOK {
		t.Fatalf("单事件审计写入 status=%d body=%s", st, out)
	}
	m := windowGovDecodeMap(t, out)
	if m["ok"] != true || m["accepted"] != float64(1) || m["duplicates"] != float64(0) {
		t.Fatalf("单事件响应不正确: %s", out)
	}
	var (
		auditID     int64
		auditUser   uuid.UUID
		auditWindow *uuid.UUID
		auditKind   string
		rawDetail   []byte
	)
	if err := env.srv.db.QueryRow(ctx, `
		SELECT id, user_id, window_id, kind, detail FROM agent_window_audit
		 WHERE workspace_id=$1 AND detail->>'event_id'='evt-bw41-1'`, w.wsID).
		Scan(&auditID, &auditUser, &auditWindow, &auditKind, &rawDetail); err != nil {
		t.Fatalf("query mcp audit: %v", err)
	}
	if auditUser != owner.UserID || auditWindow == nil || *auditWindow != windowID || auditKind != "mcp_tool_call" {
		t.Fatalf("MCP 审计列落库不正确: user=%v window=%v kind=%s", auditUser, auditWindow, auditKind)
	}
	detailText := string(rawDetail)
	for _, leak := range []string{"omcp_full_secret_123456", "raw-pass", "页面正文"} {
		if strings.Contains(detailText, leak) {
			t.Fatalf("MCP 审计 detail 泄漏未声明白名单字段 %q: %s", leak, detailText)
		}
	}
	detail := windowGovDecodeMap(t, rawDetail)
	wantDetail := map[string]any{
		"event_id": "evt-bw41-1", "session_id": "sess-1", "event": "call", "tool": "snapshot_page",
		"window_id": windowID.String(), "args_digest": "sha256:abcd", "result_code": "ok",
		"duration_ms": float64(123), "token_prefix": "mcp_ab12", "client": "Claude Code",
	}
	for k, want := range wantDetail {
		if detail[k] != want {
			t.Fatalf("MCP 审计 detail[%q]=%v want %v; detail=%s", k, detail[k], want, detailText)
		}
	}
	if _, exists := detail["token"]; exists {
		t.Fatalf("detail 不得包含 token: %s", detailText)
	}

	// 2. event_id 幂等：同工作区同 event_id 重试（新挑战）→ accepted=0 duplicates=1，库中仍 1 条。
	req2, _ := buildMcpAuditRequest(t, owner, dev, body, nil, nil, nil)
	st, out = runWindowMcpAuditReq(req2)
	if st != http.StatusOK {
		t.Fatalf("幂等重试 status=%d body=%s", st, out)
	}
	m = windowGovDecodeMap(t, out)
	if m["accepted"] != float64(0) || m["duplicates"] != float64(1) {
		t.Fatalf("重复 event_id 应 accepted=0/duplicates=1: %s", out)
	}
	var dupCount int
	if err := env.srv.db.QueryRow(ctx,
		`SELECT count(*) FROM agent_window_audit WHERE workspace_id=$1 AND detail->>'event_id'='evt-bw41-1'`,
		w.wsID).Scan(&dupCount); err != nil || dupCount != 1 {
		t.Fatalf("event_id 幂等后库内行数=%d err=%v，want 1", dupCount, err)
	}
	// 同 event_id 写其它工作区不冲突（幂等按工作区隔离）。
	foreignBody, _ := json.Marshal(map[string]any{
		"event_id": "evt-bw41-1", "session_id": "sess-foreign", "event": "open", "client": "Claude",
	})
	foreignReq, _ := buildMcpAuditRequest(t, foreignOwner, foreignDev, foreignBody, nil, nil, nil)
	st, out = runWindowMcpAuditReq(foreignReq)
	if st != http.StatusOK {
		t.Fatalf("外工作区同 event_id status=%d body=%s", st, out)
	}
	if m := windowGovDecodeMap(t, out); m["accepted"] != float64(1) || m["duplicates"] != float64(0) {
		t.Fatalf("event_id 幂等应仅限工作区内: %s", out)
	}

	// 3. 批量：open（无 window_id，client 含 Bearer 词需脱敏）+ call + close（无 event_id）+ 同批重复 event_id。
	batch := map[string]any{"events": []map[string]any{
		{"session_id": "sess-2", "event": "open", "client": "Claude Bearer super-secret-v1"},
		{"event_id": "evt-batch-call", "session_id": "sess-2", "event": "call", "tool": "click_element",
			"window_id": windowID.String(), "result_code": "none", "args_digest": "sha256:ef01"},
		{"event_id": "evt-batch-call", "session_id": "sess-2", "event": "call", "tool": "click_element",
			"window_id": windowID.String(), "result_code": "none", "args_digest": "sha256:ef01"},
		{"session_id": "sess-2", "event": "close", "error_code": "timeout", "duration_ms": 5000},
	}}
	batchBody, _ := json.Marshal(batch)
	req3, _ := buildMcpAuditRequest(t, owner, dev, batchBody, nil, nil, nil)
	st, out = runWindowMcpAuditReq(req3)
	if st != http.StatusOK {
		t.Fatalf("批量审计 status=%d body=%s", st, out)
	}
	m = windowGovDecodeMap(t, out)
	if m["accepted"] != float64(3) || m["duplicates"] != float64(1) {
		t.Fatalf("批量响应应 accepted=3/duplicates=1: %s", out)
	}
	var kindCount int
	if err := env.srv.db.QueryRow(ctx, `
		SELECT count(*) FROM agent_window_audit
		 WHERE workspace_id=$1 AND detail->>'session_id'='sess-2'`, w.wsID).Scan(&kindCount); err != nil || kindCount != 3 {
		t.Fatalf("批量落库行数=%d err=%v，want 3", kindCount, err)
	}
	var openDetail, callDetail, closeDetail []byte
	rows, err := env.srv.db.Query(ctx, `
		SELECT kind, detail FROM agent_window_audit
		 WHERE workspace_id=$1 AND detail->>'session_id'='sess-2' ORDER BY id`, w.wsID)
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for rows.Next() {
		var k string
		var d []byte
		if err := rows.Scan(&k, &d); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		kinds = append(kinds, k)
		switch k {
		case "mcp_session_open":
			openDetail = d
		case "mcp_tool_call":
			callDetail = d
		case "mcp_session_close":
			closeDetail = d
		}
	}
	rows.Close()
	if strings.Join(kinds, ",") != "mcp_session_open,mcp_tool_call,mcp_session_close" {
		t.Fatalf("批量 kinds=%v", kinds)
	}
	if strings.Contains(string(openDetail), "super-secret-v1") || !strings.Contains(string(openDetail), "[REDACTED]") {
		t.Fatalf("批量 open 的 client 值内 Bearer 应脱敏: %s", openDetail)
	}
	if d := windowGovDecodeMap(t, callDetail); d["tool"] != "click_element" || d["event_id"] != "evt-batch-call" {
		t.Fatalf("批量 call detail 不正确: %s", callDetail)
	}
	if d := windowGovDecodeMap(t, closeDetail); d["error_code"] != "timeout" || d["duration_ms"] != float64(5000) {
		t.Fatalf("批量 close detail 不正确: %s", closeDetail)
	}

	// 4. 参数校验 400：空批量 / 缺 session / call 缺 tool / 非法 event / 负数或超长 duration / 非法 window_id / 坏 JSON / 超批量。
	badPayloads := [][]byte{
		[]byte(`{"events":[]}`),
		[]byte(`{}`),
		[]byte(`{"session_id":"s","event":"call"}`),
		[]byte(`{"session_id":"s","event":"publish"}`),
		[]byte(`{"session_id":"s","event":"open","duration_ms":-1}`),
		[]byte(`{"session_id":"s","event":"open","duration_ms":86400001}`),
		[]byte(`{"session_id":"s","event":"open","window_id":"not-uuid"}`),
		[]byte(`{"session_id":"s","event":"open","client":"bad\nclient"}`),
		[]byte(`{"session_id":"s",`),
	}
	for i, payload := range badPayloads {
		req, _ := buildMcpAuditRequest(t, owner, dev, payload, nil, nil, nil)
		st, out := runWindowMcpAuditReq(req)
		if st != http.StatusBadRequest || windowGovErrorCode(t, out) != "window_params_invalid" {
			t.Fatalf("非法 payload #%d 应 400 window_params_invalid: %d %s (%s)", i, st, out, payload)
		}
	}
	many := make([]map[string]any, 0, awMcpAuditMaxBatch+1)
	for i := 0; i < awMcpAuditMaxBatch+1; i++ {
		many = append(many, map[string]any{"session_id": "s-big", "event": "open"})
	}
	manyBody, _ := json.Marshal(map[string]any{"events": many})
	reqBigBatch, _ := buildMcpAuditRequest(t, owner, dev, manyBody, nil, nil, nil)
	st, out = runWindowMcpAuditReq(reqBigBatch)
	if st != http.StatusBadRequest || windowGovErrorCode(t, out) != "window_params_invalid" {
		t.Fatalf("超过批量上限应 400: %d %s", st, out)
	}
	// 请求体超 1 MiB：验签前即 413。
	tooLarge := bytes.Repeat([]byte("a"), awMcpAuditMaxBodyBytes+1)
	reqLarge := httptest.NewRequest(http.MethodPost, awMcpAuditPath, bytes.NewReader(tooLarge))
	st, out = runWindowMcpAuditReq(reqLarge)
	if st != http.StatusRequestEntityTooLarge || windowGovErrorCode(t, out) != "window_payload_too_large" {
		t.Fatalf("超大请求体应 413 window_payload_too_large: %d %s", st, out)
	}

	// 5. 资源归属 / 角色 / 非成员 / 身份缺失。
	// editor 用自己设备回写 owner 的窗口 → 404 window_not_found。
	ownBody, _ := json.Marshal(map[string]any{
		"event_id": "evt-editor-foreign-window", "session_id": "s-ed", "event": "call",
		"tool": "snapshot_page", "window_id": windowID.String(),
	})
	reqEd, _ := buildMcpAuditRequest(t, editor, editorDev, ownBody, nil, nil, nil)
	st, out = runWindowMcpAuditReq(reqEd)
	if st != http.StatusNotFound || windowGovErrorCode(t, out) != "window_not_found" {
		t.Fatalf("回写他人窗口应 404 window_not_found: %d %s", st, out)
	}
	// editor 回写自己的窗口成功（owner/editor 均可写）。
	edOKBody, _ := json.Marshal(map[string]any{
		"event_id": "evt-editor-own", "session_id": "s-ed", "event": "open", "window_id": editorWindow.String(),
	})
	reqEdOK, _ := buildMcpAuditRequest(t, editor, editorDev, edOKBody, nil, nil, nil)
	st, out = runWindowMcpAuditReq(reqEdOK)
	if st != http.StatusOK {
		t.Fatalf("editor 回写自己窗口应成功: %d %s", st, out)
	}
	// 外工作区身份用自己设备回写本工作区的窗口 → 404 window_not_found。
	fb, _ := json.Marshal(map[string]any{
		"session_id": "s-f", "event": "call", "tool": "snapshot_page", "window_id": windowID.String(),
	})
	reqForeignOwner, _ := buildMcpAuditRequest(t, foreignOwner, foreignDev, fb, nil, nil, nil)
	st, out = runWindowMcpAuditReq(reqForeignOwner)
	if st != http.StatusNotFound || windowGovErrorCode(t, out) != "window_not_found" {
		t.Fatalf("外工作区回写本工作区窗口应 404 window_not_found: %d %s", st, out)
	}
	// 外工作区自己的窗口（foreignWindow）可正常回写。
	fbOwn, _ := json.Marshal(map[string]any{
		"session_id": "s-f-own", "event": "call", "tool": "snapshot_page", "window_id": foreignWindow.String(),
	})
	reqForeignOwn, _ := buildMcpAuditRequest(t, foreignOwner, foreignDev, fbOwn, nil, nil, nil)
	st, out = runWindowMcpAuditReq(reqForeignOwn)
	if st != http.StatusOK {
		t.Fatalf("外工作区回写自己的窗口应成功: %d %s", st, out)
	}

	// viewer 角色：403 window_role_forbidden（在挑战消费前即拒绝）。
	reqViewer, _ := buildMcpAuditRequest(t, viewer, dev, []byte(`{"session_id":"s-v","event":"open"}`), nil, nil, nil)
	st, out = runWindowMcpAuditReq(reqViewer)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "window_role_forbidden" {
		t.Fatalf("viewer 应 403 window_role_forbidden: %d %s", st, out)
	}
	// 非成员：404 not_found。
	reqNonMember, _ := buildMcpAuditRequest(t, nonMember, dev, []byte(`{"session_id":"s-n","event":"open"}`), nil, nil, nil)
	st, out = runWindowMcpAuditReq(reqNonMember)
	if st != http.StatusNotFound || windowGovErrorCode(t, out) != "not_found" {
		t.Fatalf("非成员应 404 not_found: %d %s", st, out)
	}
	// 无登录身份：401。
	noIDReq, _ := buildMcpAuditRequest(t, owner, dev, []byte(`{"session_id":"s-x","event":"open"}`),
		nil, func(r *http.Request) {
			r2 := r.WithContext(context.Background())
			*r = *r2
		}, nil)
	st, out = runWindowMcpAuditReq(noIDReq)
	if st != http.StatusUnauthorized || windowGovErrorCode(t, out) != "unauthenticated" {
		t.Fatalf("无身份应 401: %d %s", st, out)
	}

	// 6. desktop proof 校验：缺头 / 坏签名 / 过期 / 路径或 body 不匹配 / 重放 / 设备撤销 / 设备不属于用户。
	validBody := []byte(`{"session_id":"s-proof","event":"open"}`)
	// 缺头
	noHeaderReq := httptest.NewRequest(http.MethodPost, awMcpAuditPath, bytes.NewReader(validBody))
	noHeaderReq = noHeaderReq.WithContext(context.WithValue(noHeaderReq.Context(), ctxMember, owner))
	st, out = runWindowMcpAuditReq(noHeaderReq)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "desktop_device_proof_invalid" {
		t.Fatalf("缺 proof 应 403 desktop_device_proof_invalid: %d %s", st, out)
	}
	// 坏签名（换一把钥匙签）
	_, wrongPriv, _ := ed25519.GenerateKey(rand.Reader)
	badSigReq, _ := buildMcpAuditRequest(t, owner, dev, validBody, nil, nil, wrongPriv)
	st, out = runWindowMcpAuditReq(badSigReq)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "desktop_device_proof_invalid" {
		t.Fatalf("坏签名应 403: %d %s", st, out)
	}
	// 过期
	expiredReq, _ := buildMcpAuditRequest(t, owner, dev, validBody, func(c *desktopChallenge) {
		c.ExpiresAt = time.Now().Add(-time.Second)
	}, nil, nil)
	st, out = runWindowMcpAuditReq(expiredReq)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "desktop_device_proof_invalid" {
		t.Fatalf("过期挑战应 403: %d %s", st, out)
	}
	// 挑战 path 与请求不匹配
	wrongPathReq, _ := buildMcpAuditRequest(t, owner, dev, validBody, func(c *desktopChallenge) {
		c.Path = "/api/v1/desktop/browser-window/mcp/other"
	}, nil, nil)
	st, out = runWindowMcpAuditReq(wrongPathReq)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "desktop_device_proof_invalid" {
		t.Fatalf("挑战 path 不匹配应 403: %d %s", st, out)
	}
	// 挑战 body hash 与请求不匹配
	wrongBodyReq, _ := buildMcpAuditRequest(t, owner, dev, validBody, func(c *desktopChallenge) {
		c.BodyHash = sha256.Sum256([]byte("other-body"))
	}, nil, nil)
	st, out = runWindowMcpAuditReq(wrongBodyReq)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "desktop_device_proof_invalid" {
		t.Fatalf("挑战 body 不匹配应 403: %d %s", st, out)
	}
	// 重放：同一挑战第二次必然 403（一次消费）
	replayReq, _ := buildMcpAuditRequest(t, owner, dev, validBody, nil, nil, nil)
	st, out = runWindowMcpAuditReq(replayReq)
	if st != http.StatusOK {
		t.Fatalf("重放前置调用应成功: %d %s", st, out)
	}
	replayAgain := httptest.NewRequest(http.MethodPost, awMcpAuditPath, bytes.NewReader(validBody))
	replayAgain = replayAgain.WithContext(context.WithValue(replayAgain.Context(), ctxMember, owner))
	for _, h := range []string{"X-OPS-Desktop-Challenge", "X-OPS-Desktop-Signature"} {
		replayAgain.Header.Set(h, replayReq.Header.Get(h))
	}
	st, out = runWindowMcpAuditReq(replayAgain)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "desktop_device_proof_invalid" {
		t.Fatalf("挑战重放应 403: %d %s", st, out)
	}
	// 设备撤销：挑战有效但设备已撤销 → 403 desktop_device_revoked。
	revokedDev := insertWindowMcpDevice(t, owner.UserID)
	if _, err := env.srv.db.Exec(ctx, `UPDATE desktop_device SET revoked_at=now() WHERE id=$1`, revokedDev.id); err != nil {
		t.Fatal(err)
	}
	revokedReq, _ := buildMcpAuditRequest(t, owner, revokedDev, validBody, nil, nil, nil)
	st, out = runWindowMcpAuditReq(revokedReq)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "desktop_device_revoked" {
		t.Fatalf("已撤销设备应 403 desktop_device_revoked: %d %s", st, out)
	}
	// 挑战签名钥匙属于 owner 设备，但身份换成 editor（设备不属于该用户）→ 403 desktop_device_revoked。
	crossUserReq, _ := buildMcpAuditRequest(t, editor, dev, validBody, nil, nil, nil)
	st, out = runWindowMcpAuditReq(crossUserReq)
	if st != http.StatusForbidden || windowGovErrorCode(t, out) != "desktop_device_revoked" && windowGovErrorCode(t, out) != "desktop_device_proof_invalid" {
		t.Fatalf("设备与当前用户不匹配应 403: %d %s", st, out)
	}
	// 被撤销的设备不会再写任何审计（确认上面被拒请求没有落库）。
	var proofRows int
	if err := env.srv.db.QueryRow(ctx, `
		SELECT count(*) FROM agent_window_audit
		 WHERE workspace_id=$1 AND detail->>'session_id'='s-proof'`, w.wsID).Scan(&proofRows); err != nil {
		t.Fatal(err)
	}
	if proofRows != 1 {
		t.Fatalf("proof 负例不得落库；s-proof 应只有重放前置 1 条，got %d", proofRows)
	}
}
