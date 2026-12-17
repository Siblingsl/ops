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

	"github.com/google/uuid"
)

// DEV-DC03-S3（docs/45 §4.4、§5.1、§5.2③④④-2⑨、§5.3、§5.4）：
// 租约创建/幂等/互斥/预算、目标请求 fulfilled、撤销/接管幂等、桌面 pending/active 对账与 device-ack。
// 路由注册与 device_connector feature 开关注册归 S5；本文件直接调用内部实现与桌面 handler，
// 不经过 HTTP 路由（feature 闸门负例由 S5/F1 覆盖）。

type deviceGrantSeed struct {
	workspaceID uuid.UUID
	userID      uuid.UUID
	desktopID   uuid.UUID
	deviceID    uuid.UUID
	identity    *identity
	privateKey  ed25519.PrivateKey
	publicKey   ed25519.PublicKey
}

// seedDeviceGrantTest 建隔离的工作区/用户/桌面设备/手机设备；online 与 ai_consent 可控。
func seedDeviceGrantTest(t *testing.T, externalID string, online bool, consent bool) deviceGrantSeed {
	t.Helper()
	ctx := context.Background()
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO workspace(name) VALUES('dc-grant') RETURNING id`).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	// 桌面设备证明走 AI 作用域：测试显式打开桌面 AI 开关与工作区策略，让真实验签链路可执行。
	if err := env.srv.putSystemBool(ctx, desktopAIEnabledKey, true); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_ai_policy(workspace_id, enabled, allow_member_endpoints)
		VALUES($1, true, true) ON CONFLICT (workspace_id) DO UPDATE SET enabled=true, allow_member_endpoints=true`, ws); err != nil {
		t.Fatal(err)
	}
	var user uuid.UUID
	username := "dc-grant-" + uuid.NewString()[:8]
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO app_user(username,password_hash) VALUES($1,'x') RETURNING id`, username).Scan(&user); err != nil {
		t.Fatal(err)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var desktop uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO desktop_device(id,user_id,public_key,name,platform,version)
		VALUES(gen_random_uuid(),$1,$2,'测试桌面','windows-x64','1.0') RETURNING id`, user, pub).Scan(&desktop); err != nil {
		t.Fatal(err)
	}
	capabilities := `{"ai_consent":` + boolJSON(consent) + `,"runtime_version":"0.1.2","runtime_source":"bundled"}`
	lastSeen := "NULL"
	if online {
		lastSeen = "now()"
	}
	var device uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO agent_device
		(workspace_id,user_id,desktop_device_id,platform,external_id,name,os_version,connection,capabilities,online,last_seen_at)
		VALUES($1,$2,$3,'android',$4,'测试手机','14','usb',$5,$6,`+lastSeen+`) RETURNING id`,
		ws, user, desktop, externalID, capabilities, online).Scan(&device); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM agent_device_grant WHERE user_id=$1`, user)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM agent_device_target_request WHERE user_id=$1`, user)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM agent_device WHERE id=$1`, device)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM desktop_device WHERE id=$1`, desktop)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM app_user WHERE id=$1`, user)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM workspace WHERE id=$1`, ws)
	})
	return deviceGrantSeed{
		workspaceID: ws, userID: user, desktopID: desktop, deviceID: device,
		identity: &identity{UserID: user, WorkspaceID: ws, Role: "owner"},
		privateKey: priv, publicKey: pub,
	}
}

func boolJSON(v bool) string {
	if v {
		return "true"
	}
	return "false"
}

// seedExtraDevice 在既有 seed 名下再挂一台在线、已同意设备（供互斥/预算用例隔离设备）。
func seedExtraDevice(t *testing.T, seed deviceGrantSeed, externalID string) uuid.UUID {
	t.Helper()
	var device uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `INSERT INTO agent_device
		(workspace_id,user_id,desktop_device_id,platform,external_id,name,os_version,connection,capabilities,online,last_seen_at)
		VALUES($1,$2,$3,'android',$4,'备用手机','14','usb','{"ai_consent":true,"runtime_version":"0.1.2","runtime_source":"bundled"}',true,now())
		RETURNING id`, seed.workspaceID, seed.userID, seed.desktopID, externalID).Scan(&device); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM agent_device WHERE id=$1`, device)
	})
	return device
}

func seedDeviceConversation(t *testing.T, seed deviceGrantSeed) uuid.UUID {
	t.Helper()
	var conv uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`INSERT INTO agent_conversation(workspace_id,user_id) VALUES($1,$2) RETURNING id`,
		seed.workspaceID, seed.userID).Scan(&conv); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM agent_conversation WHERE id=$1`, conv)
	})
	return conv
}

func auditCount(t *testing.T, action, targetID string) int {
	t.Helper()
	var n int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM audit_log WHERE action=$1 AND target_id=$2`, action, targetID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// newDeviceDesktopRequest 构造带身份与桌面设备证明上下文的测试请求（桌面 handler 直调）。
func newDeviceDesktopRequest(seed deviceGrantSeed, method, path string, body any) (*httptest.ResponseRecorder, *http.Request) {
	var buf []byte
	if body != nil {
		buf, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(buf))
	ctx := context.WithValue(req.Context(), ctxMember, seed.identity)
	req = req.WithContext(ctx)
	// 真实走桌面证明信封：挑战记录写入服务端内存表，测试用种子桌面私钥签名。
	// 这样 handler 必须真正校验 operation/method/path/body 哈希与签名，而不是依赖测试注入上下文。
	operation := deviceOpGrantsPending
	if strings.HasSuffix(path, "/device-ack") {
		operation = deviceOpGrantAck
	}
	nonce := make([]byte, 16)
	_, _ = rand.Read(nonce)
	challenge := desktopChallenge{
		ID: uuid.New(), Nonce: nonce, UserID: seed.userID, SessionID: seed.identity.SessionID,
		WorkspaceID: seed.workspaceID, DeviceID: seed.desktopID, Operation: operation,
		Method: method, Path: path, BodyHash: sha256.Sum256(buf), PublicKey: seed.publicKey,
		ExpiresAt: time.Now().Add(5 * time.Minute),
	}
	env.srv.desktop.mu.Lock()
	env.srv.desktop.challenges[challenge.ID] = challenge
	env.srv.desktop.mu.Unlock()
	sig := ed25519.Sign(seed.privateKey, desktopSignaturePayload(challenge))
	req.Header.Set("X-OPS-Desktop-Challenge", challenge.ID.String())
	req.Header.Set("X-OPS-Desktop-Signature", base64.StdEncoding.EncodeToString(sig))
	return httptest.NewRecorder(), req
}

// ---- 创建租约：正常路径 + 视图形状 ----

func TestDeviceGrantCreateHappyPath(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-001", true, true)
	convID := seedDeviceConversation(t, seed)
	runID := uuid.New()

	view, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, &runID, seed.deviceID, "act", uuid.New())
	if err != nil {
		t.Fatalf("create grant: %v", err)
	}
	if view.State != "pending" || view.Scope != "act" {
		t.Fatalf("view state/scope = %s/%s", view.State, view.Scope)
	}
	if view.DeviceName != "测试手机" || view.Platform != "android" {
		t.Fatalf("device projection = %s/%s", view.DeviceName, view.Platform)
	}
	if len(view.ShortID) != 8 {
		t.Fatalf("short_id = %q", view.ShortID)
	}
	if !view.DeviceAckPending {
		t.Fatal("device_ack_pending 应为 true")
	}
	// expires_at 必须是 now()+60s（50–70s 容差）。
	expires, err := time.Parse(time.RFC3339, view.ExpiresAt)
	if err != nil {
		t.Fatalf("expires_at parse: %v", err)
	}
	ttl := time.Until(expires)
	if ttl < 50*time.Second || ttl > 70*time.Second {
		t.Fatalf("expires_at TTL = %v, want ~60s", ttl)
	}
	if auditCount(t, DeviceAuditGrantCreate, view.ID) != 1 {
		t.Fatal("缺少 device_grant_create 审计")
	}
}

// ---- request_id 幂等：同会话同编号返回原租约，优先于忙碌检查 ----

func TestDeviceGrantIdempotentByRequestID(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-002", true, true)
	convID := seedDeviceConversation(t, seed)
	requestID := uuid.New()

	first, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "observe", requestID)
	if err != nil {
		t.Fatalf("first grant: %v", err)
	}
	second, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "observe", requestID)
	if err != nil {
		t.Fatalf("idempotent replay: %v", err)
	}
	if first.ID != second.ID {
		t.Fatalf("幂等应返回原租约：%s vs %s", first.ID, second.ID)
	}
	var grants int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_device_grant WHERE conversation_id=$1 AND request_id=$2`, convID, requestID).Scan(&grants); err != nil {
		t.Fatal(err)
	}
	if grants != 1 {
		t.Fatalf("同 request_id 只应有 1 条租约，实际 %d", grants)
	}
}

// ---- 步骤 5：离线/未同步 → 409 device_offline ----

func TestDeviceGrantOfflineRejected(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-003", false, true)
	convID := seedDeviceConversation(t, seed)
	_, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "observe", uuid.New())
	assertDeviceErr(t, err, DeviceOffline)
}

// ---- 步骤 5b：ai_consent=false → 403 device_policy_denied ----

func TestDeviceGrantConsentDenied(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-004", true, false)
	convID := seedDeviceConversation(t, seed)
	_, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "observe", uuid.New())
	assertDeviceErr(t, err, DevicePolicyDenied)
}

// ---- 步骤 6：单 act 互斥 ----

func TestDeviceGrantActMutualExclusion(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-005", true, true)
	convID := seedDeviceConversation(t, seed)
	if _, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "act", uuid.New()); err != nil {
		t.Fatalf("first act grant: %v", err)
	}
	// 同用户第二张 act 活动租约（换另一台设备）→ 409 foreground_busy。
	other := seedExtraDevice(t, seed, "dc-serial-005b")
	_, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, other, "act", uuid.New())
	assertDeviceErr(t, err, DeviceForegroundBusy)
}

// ---- 步骤 6：同设备任意活动租约互斥 ----

func TestDeviceGrantSameDeviceMutualExclusion(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-006", true, true)
	convID := seedDeviceConversation(t, seed)
	if _, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "observe", uuid.New()); err != nil {
		t.Fatalf("first observe grant: %v", err)
	}
	_, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "observe", uuid.New())
	assertDeviceErr(t, err, DeviceForegroundBusy)
}

// ---- 步骤 7：observe 同一用户最多 3 个活动，第 4 个 429 device_budget_exceeded ----

func TestDeviceGrantObserveBudgetExceeded(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-007a", true, true)
	devices := []uuid.UUID{seed.deviceID}
	for i := 0; i < 2; i++ {
		devices = append(devices, seedExtraDevice(t, seed, "dc-serial-007-"+uuid.NewString()[:6]))
	}
	// 单会话同时只允许 1 个活动租约，因此每张 observe 租约落在独立会话。
	for _, dev := range devices {
		conv := seedDeviceConversation(t, seed)
		if _, err := env.srv.createDeviceGrant(context.Background(), seed.identity, conv, nil, dev, "observe", uuid.New()); err != nil {
			t.Fatalf("observe grant: %v", err)
		}
	}
	fourth := seedExtraDevice(t, seed, "dc-serial-007d")
	fourthConv := seedDeviceConversation(t, seed)
	_, err := env.srv.createDeviceGrant(context.Background(), seed.identity, fourthConv, nil, fourth, "observe", uuid.New())
	assertDeviceErr(t, err, DeviceBudgetExceeded)
}

// ---- 步骤 8：命中 pending target_request 同事务 fulfilled + fulfilled_grant_id ----

func TestDeviceGrantFulfillsTargetRequest(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-008", true, true)
	convID := seedDeviceConversation(t, seed)
	requestID := uuid.New()
	if _, err := env.srv.db.Exec(context.Background(), `INSERT INTO agent_device_target_request
		(workspace_id,user_id,conversation_id,run_id,request_id,state,expires_at)
		VALUES($1,$2,$3,NULL,$4,'pending',now()+interval '5 minutes')`,
		seed.workspaceID, seed.userID, convID, requestID); err != nil {
		t.Fatal(err)
	}
	view, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "act", requestID)
	if err != nil {
		t.Fatalf("grant: %v", err)
	}
	var state string
	var fulfilledGrant uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT state, fulfilled_grant_id FROM agent_device_target_request WHERE conversation_id=$1 AND request_id=$2`,
		convID, requestID).Scan(&state, &fulfilledGrant); err != nil {
		t.Fatal(err)
	}
	if state != "fulfilled" {
		t.Fatalf("target request state = %s", state)
	}
	if fulfilledGrant.String() != view.ID {
		t.Fatalf("fulfilled_grant_id = %s, want %s", fulfilledGrant, view.ID)
	}
}

// ---- 列出会话租约；撤销/接管幂等 ----

func TestDeviceGrantListRevokeHandoff(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-009", true, true)
	convID := seedDeviceConversation(t, seed)
	view, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "act", uuid.New())
	if err != nil {
		t.Fatalf("grant: %v", err)
	}

	// 列表包含新租约。
	list, err := env.srv.listDeviceGrants(context.Background(), seed.identity, convID)
	if err != nil {
		t.Fatalf("list grants: %v", err)
	}
	if len(list) != 1 || list[0].ID != view.ID {
		t.Fatalf("list grants = %+v", list)
	}

	// 撤销 → revoking；重复撤销幂等，generation 只递增一次。
	state, gen, err := env.srv.revokeDeviceGrant(context.Background(), seed.identity, uuid.MustParse(view.ID), DeviceAuditGrantRevoke)
	if err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if state != "revoking" || gen != 2 {
		t.Fatalf("revoke state/gen = %s/%d", state, gen)
	}
	state, gen, err = env.srv.revokeDeviceGrant(context.Background(), seed.identity, uuid.MustParse(view.ID), DeviceAuditGrantRevoke)
	if err != nil {
		t.Fatalf("idempotent revoke: %v", err)
	}
	if state != "revoking" || gen != 2 {
		t.Fatalf("幂等撤销 state/gen = %s/%d", state, gen)
	}
	if auditCount(t, DeviceAuditGrantRevoke, view.ID) != 1 {
		t.Fatal("device_grant_revoke 审计次数不符")
	}

	// 接管：另起一张 observe 租约，handoff 独立审计 device_handoff。
	second, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seedExtraDevice(t, seed, "dc-serial-009b"), "observe", uuid.New())
	if err != nil {
		t.Fatalf("second grant: %v", err)
	}
	handoffState, _, err := env.srv.revokeDeviceGrant(context.Background(), seed.identity, uuid.MustParse(second.ID), DeviceAuditHandoff)
	if err != nil {
		t.Fatalf("handoff: %v", err)
	}
	if handoffState != "revoking" {
		t.Fatalf("handoff state = %s", handoffState)
	}
	if auditCount(t, DeviceAuditHandoff, second.ID) != 1 {
		t.Fatal("缺少 device_handoff 审计")
	}
}

// ---- 目标请求：awaiting_user / already_granted / 列表 / dismiss 幂等 ----

func TestDeviceTargetRequestFlow(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-010", true, true)
	convID := seedDeviceConversation(t, seed)

	// 无活动租约 → awaiting_user。
	resp, status, err := env.srv.createDeviceTargetRequest(context.Background(), seed.identity, convID, uuid.Nil, uuid.New())
	if err != nil {
		t.Fatalf("target request: %v", err)
	}
	if status != http.StatusOK || resp["status"] != "awaiting_user" {
		t.Fatalf("resp = %#v status=%d", resp, status)
	}
	requestID := resp["request_id"].(string)

	// 轮询列表命中。
	list, err := env.srv.listDeviceTargetRequests(context.Background(), seed.identity, convID, "pending")
	if err != nil {
		t.Fatalf("list targets: %v", err)
	}
	if len(list) != 1 || list[0].RequestID != requestID {
		t.Fatalf("target list = %+v", list)
	}

	// dismiss → cancelled；重复 dismiss 幂等。
	targetID := list[0].ID
	for i := 0; i < 2; i++ {
		state, err := env.srv.dismissDeviceTargetRequest(context.Background(), seed.identity, uuid.MustParse(targetID))
		if err != nil {
			t.Fatalf("dismiss: %v", err)
		}
		if state != "cancelled" {
			t.Fatalf("dismiss state = %s", state)
		}
	}

	// 已有活动租约 → already_granted。
	if _, err := env.srv.db.Exec(context.Background(), `INSERT INTO agent_device_grant
		(workspace_id,user_id,conversation_id,run_id,device_id,scope,state,generation,request_id,device_ack_pending,expires_at)
		VALUES($1,$2,$3,NULL,$4,'act','active',1,gen_random_uuid(),false,now()+interval '30 minutes')`,
		seed.workspaceID, seed.userID, convID, seed.deviceID); err != nil {
		t.Fatal(err)
	}
	resp, status, err = env.srv.createDeviceTargetRequest(context.Background(), seed.identity, convID, uuid.Nil, uuid.New())
	if err != nil {
		t.Fatalf("already granted: %v", err)
	}
	if status != http.StatusOK || resp["status"] != "already_granted" {
		t.Fatalf("resp = %#v status=%d", resp, status)
	}
	grant, ok := resp["grant"].(deviceGrantView)
	if !ok || grant.DeviceID != seed.deviceID.String() {
		t.Fatalf("grant projection = %#v", resp["grant"])
	}
}

// ---- 桌面 pending/active 对账 + device-ack CAS / 代数冲突 ----

func TestDevicePendingActiveGrantsAndAck(t *testing.T) {
	seed := seedDeviceGrantTest(t, "dc-serial-011", true, true)
	convID := seedDeviceConversation(t, seed)
	view, err := env.srv.createDeviceGrant(context.Background(), seed.identity, convID, nil, seed.deviceID, "act", uuid.New())
	if err != nil {
		t.Fatalf("grant: %v", err)
	}

	// 待处理：grants 含 pending，active_grants 为空。
	rec, req := newDeviceDesktopRequest(seed, http.MethodGet, "/api/v1/agent/device-grants/pending", nil)
	if err := env.srv.handleDesktopDeviceGrantsPending(rec, req); err != nil {
		t.Fatalf("desktop pending: %v", err)
	}
	var pending struct {
		Grants       []deviceGrantDesktopView       `json:"grants"`
		ActiveGrants []deviceActiveGrantDesktopView `json:"active_grants"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &pending); err != nil {
		t.Fatalf("decode pending: %v", err)
	}
	if len(pending.Grants) != 1 || pending.Grants[0].ID != view.ID {
		t.Fatalf("desktop grants = %+v", pending.Grants)
	}
	if pending.Grants[0].Device.ExternalID != "dc-serial-011" {
		t.Fatalf("desktop device external_id = %q", pending.Grants[0].Device.ExternalID)
	}
	if len(pending.ActiveGrants) != 0 {
		t.Fatalf("active_grants 应为空，实际 %+v", pending.ActiveGrants)
	}

	// generation 不匹配 → 409 device_approval_conflict。
	_, _, err = env.srv.deviceGrantAck(context.Background(), seed.identity, seed.desktopID,
		uuid.MustParse(view.ID), deviceGrantAckBody{Ack: "active", Generation: 99})
	assertDeviceErr(t, err, DeviceApprovalConflict)

	// 正确 generation ack=active → active，expires 重置 30min。
	ackState, ackGen, err := env.srv.deviceGrantAck(context.Background(), seed.identity, seed.desktopID,
		uuid.MustParse(view.ID), deviceGrantAckBody{Ack: "active", Generation: 1})
	if err != nil {
		t.Fatalf("ack active: %v", err)
	}
	if ackState != "active" || ackGen != 1 {
		t.Fatalf("ack out = %s/%d", ackState, ackGen)
	}

	// 对账：active_grants 含该租约，grants 为空。
	rec2, req2 := newDeviceDesktopRequest(seed, http.MethodGet, "/api/v1/agent/device-grants/pending", nil)
	if err := env.srv.handleDesktopDeviceGrantsPending(rec2, req2); err != nil {
		t.Fatalf("desktop pending after ack: %v", err)
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &pending); err != nil {
		t.Fatalf("decode pending2: %v", err)
	}
	if len(pending.Grants) != 0 {
		t.Fatalf("ack 后 grants 应为空，实际 %+v", pending.Grants)
	}
	if len(pending.ActiveGrants) != 1 || pending.ActiveGrants[0].ID != view.ID {
		t.Fatalf("active_grants = %+v", pending.ActiveGrants)
	}

	// 撤销先把 active 置 revoking（generation 1→2），设备再 ack=revoked → revoked。
	_, revokeGen, err := env.srv.revokeDeviceGrant(context.Background(), seed.identity, uuid.MustParse(view.ID), DeviceAuditGrantRevoke)
	if err != nil {
		t.Fatalf("revoke before ack revoked: %v", err)
	}
	_, _, err = env.srv.deviceGrantAck(context.Background(), seed.identity, seed.desktopID,
		uuid.MustParse(view.ID), deviceGrantAckBody{Ack: "revoked", Generation: revokeGen, ErrorCode: "user_cancelled"})
	if err != nil {
		t.Fatalf("ack revoked: %v", err)
	}
	var state string
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT state FROM agent_device_grant WHERE id=$1`, view.ID).Scan(&state); err != nil {
		t.Fatal(err)
	}
	if state != "revoked" {
		t.Fatalf("grant state = %s", state)
	}
	if auditCount(t, DeviceAuditGrantRevoke, view.ID) < 1 {
		t.Fatal("ack revoked 缺少 device_grant_revoke 审计")
	}
	// 设备确认撤销的审计须带上 error_code 与 via=device_ack。
	var detail map[string]any
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT detail FROM audit_log WHERE action=$1 AND target_id=$2 AND detail->>'via'='device_ack'`,
		DeviceAuditGrantRevoke, view.ID).Scan(&detail); err != nil {
		t.Fatalf("缺少 device_ack 撤销审计: %v", err)
	}
	if detail["error_code"] != "user_cancelled" {
		t.Fatalf("审计 error_code = %v", detail["error_code"])
	}
}

// ---- 跨设备/跨用户：非本人租约 404 ----

func TestDeviceGrantNotOwnedNotFound(t *testing.T) {
	owner := seedDeviceGrantTest(t, "dc-serial-012", true, true)
	convID := seedDeviceConversation(t, owner)
	view, err := env.srv.createDeviceGrant(context.Background(), owner.identity, convID, nil, owner.deviceID, "observe", uuid.New())
	if err != nil {
		t.Fatalf("grant: %v", err)
	}
	other := seedDeviceGrantTest(t, "dc-serial-012b", true, true)
	_, err = env.srv.deviceGrantViewByID(context.Background(), other.identity, uuid.MustParse(view.ID))
	assertDeviceErr(t, err, DeviceNotFound)
}

// assertDeviceErr 校验错误为指定设备错误码。
func assertDeviceErr(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil {
		t.Fatalf("want error %s, got nil", code)
	}
	ae, ok := err.(*APIError)
	if !ok {
		t.Fatalf("want *APIError, got %T: %v", err, err)
	}
	if ae.Code != code {
		t.Fatalf("error code = %s, want %s (msg=%s)", ae.Code, code, ae.Message)
	}
}
