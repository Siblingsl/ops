package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// DEV-DC03-S4（docs/45 §5.2⑤⑥⑦⑧、§5.3、§6.2、§6.4、§9.2）：命令账本 / 确认卡 / 观察等待 / 快照 / 回执失败不重试。
// 路由注册、feature 开关注册与工具消息附件挂载归 S5；本文件直调内部实现与 handler，不经过 HTTP 路由。

type dc03Seed struct {
	seed         deviceGrantSeed
	workspaceID  uuid.UUID
	userID       uuid.UUID
	convID       uuid.UUID
	runID        uuid.UUID
	grantID      uuid.UUID
	ctx          context.Context
}

// dc03SeedGrant 造在线、ai_consent=true 的设备与活动租约（scope 由用例指定）。
func dc03SeedGrant(t *testing.T, scope string) dc03Seed {
	t.Helper()
	seed := seedDeviceGrantTest(t, "dc03-"+uuid.NewString()[:8], true, true)
	convID := seedDeviceConversation(t, seed)
	providerID := env.ensureToolModel(t)
	var runID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `
		INSERT INTO agent_run
		(conversation_id, workspace_id, user_id, trigger, status, stage, model_provider_id, model)
		VALUES ($1,$2,$3,'message','running','queued',$4,'mock-writer') RETURNING id`,
		convID, seed.workspaceID, seed.userID, providerID).Scan(&runID); err != nil {
		t.Fatal(err)
	}
	grantID := uuid.New()
	_, err := env.srv.db.Exec(context.Background(), `
		INSERT INTO agent_device_grant
		(id,workspace_id,user_id,conversation_id,run_id,device_id,scope,state,generation,request_id,device_ack_pending,expires_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,false,$10)`,
		grantID, seed.workspaceID, seed.userID, convID, runID, seed.deviceID, scope, 1,
		uuid.New(), time.Now().Add(30*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM agent_device_grant WHERE id=$1`, grantID)
	})
	ctx := context.WithValue(context.Background(), ctxMember, seed.identity)
	return dc03Seed{
		seed: seed, workspaceID: seed.workspaceID, userID: seed.userID,
		convID: convID, runID: runID, grantID: grantID, ctx: ctx,
	}
}

// dc03InsertCommand 直接插入一条命令账本行，返回命令 ID。
func dc03InsertCommand(t *testing.T, seed dc03Seed, action, state string, requiresConfirm bool) uuid.UUID {
	t.Helper()
	payload := map[string]any{"note": "测试观察"}
	if action == "tap" {
		payload = map[string]any{"x": 0.5, "y": 0.5}
	}
	payloadJSON, _ := json.Marshal(payload)
	id := uuid.New()
	_, err := env.srv.db.Exec(context.Background(), `
		INSERT INTO agent_device_command
		(id,grant_id,workspace_id,user_id,conversation_id,run_id,request_id,card_id,approval_hash,
		 action_kind,payload,input_hash,state,requires_confirmation,generation,deadline_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,'',$8,$9,$10,$11,$12,1,$13)`,
		id, seed.grantID, seed.workspaceID, seed.userID, seed.convID, seed.runID, uuid.New(),
		action, payloadJSON, deviceInputHash(action, payloadJSON), state, requiresConfirm,
		time.Now().Add(20*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// dc03PNG 生成一张长边达标（300×400）的 PNG 截图 Base64（回执体使用）。
func dc03PNG(t *testing.T, w, h int) string {
	t.Helper()
	return base64.StdEncoding.EncodeToString(dc03ImageBytes(t, w, h))
}

// dc03ImageBytes 生成一张长边达标 PNG 的原始字节（直落快照使用）。
func dc03ImageBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// TestDeviceObserveFlow：活动 observe 租约 → 命令入队 → 成功回执落快照 → 账本视图不含敏感字段。
func TestDeviceObserveFlow(t *testing.T) {
	seed := dc03SeedGrant(t, "observe")
	commandID := dc03InsertCommand(t, seed, "observe", "queued", false)

	row, err := scanDeviceCommand(env.srv.db.QueryRow(seed.ctx,
		"SELECT "+deviceCommandColumns+" FROM agent_device_command c WHERE c.id=$1", commandID))
	if err != nil {
		t.Fatal(err)
	}
	body := deviceReceiptBody{OK: true, ScreenshotBase64: dc03PNG(t, 300, 400)}
	body.Result.DurationMS = 120
	resultJSON, snapshotID, err := env.srv.deviceStoreReceiptSnapshot(seed.ctx, row, seed.seed.deviceID, body)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(seed.ctx, `
		UPDATE agent_device_command SET state='succeeded', result=$2::jsonb WHERE id=$1`, commandID, resultJSON); err != nil {
		t.Fatal(err)
	}
	v, err := env.srv.loadDeviceCommandView(seed.ctx, commandID)
	if err != nil {
		t.Fatal(err)
	}
	if v.State != "succeeded" || v.PreSnapshotID == "" {
		t.Fatalf("视图状态/快照缺失：%+v", v)
	}
	if v.PreSnapshotID != snapshotID {
		t.Fatalf("快照 ID 不一致：%s vs %s", v.PreSnapshotID, snapshotID)
	}
	// 视图不得序列化 approval_hash / request_id / payload 原文。
	raw, _ := json.Marshal(v)
	for _, forbidden := range []string{"approval_hash", "request_id", "\"payload\""} {
		if bytes.Contains(raw, []byte(forbidden)) {
			t.Fatalf("视图外泄字段 %s：%s", forbidden, raw)
		}
	}
}

// TestDeviceWriteRequiresCard：act 租约写动作不落命令，只落待确认卡并返回预览。
func TestDeviceWriteRequiresCard(t *testing.T) {
	seed := dc03SeedGrant(t, "act")
	// 预存一张 60s 内预览快照，避免内联辅助 observe 等待回执。
	if _, _, _, _, err := env.srv.storeDeviceSnapshot(seed.ctx, seed.workspaceID, seed.userID,
		seed.convID, seed.runID, seed.seed.deviceID, uuid.Nil, dc03ImageBytes(t, 300, 400)); err != nil {
		t.Fatal(err)
	}
	in := deviceCommandInput{
		ConversationID: seed.convID, RunID: seed.runID, Vision: true,
		Action: "tap", Payload: map[string]any{"x": 0.5, "y": 0.5},
	}
	out, err := env.srv.deviceCommandRun(seed.ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	if out["requires_confirmation"] != true {
		t.Fatalf("写类应要求确认：%+v", out)
	}
	if out["action_id"] == "" || out["card_id"] == "" {
		t.Fatalf("缺少卡片 ID：%+v", out)
	}
	// 确认前不得产生命令账本行。
	var commands int
	if err := env.srv.db.QueryRow(seed.ctx,
		`SELECT count(*) FROM agent_device_command WHERE grant_id=$1`, seed.grantID).Scan(&commands); err != nil {
		t.Fatal(err)
	}
	if commands != 0 {
		t.Fatalf("确认前不应插入命令，实际 %d 条", commands)
	}
}

// TestDeviceHardForbidden：敏感文本 / 电源键重复 / iOS 不支持键 / 未知动作全部被拒。
func TestDeviceHardForbidden(t *testing.T) {
	// E-13R UE-13-1：非 ASCII（中文/emoji/全角标点）在字符集闸门先被拒 → 422 device_invalid_args。
	// 原「桥 ok 不落字」用例曾假设中文可通过参数校验；该假设随字符集强校验作废，断言未被放宽。
	assertDeviceErr(t, validateDeviceActionArgs("text", map[string]any{"text": "验证码 1234"}), DeviceInvalidArgs)

	// 敏感文本 → 403 device_hard_forbidden。
	assertDeviceErr(t, deviceHardForbidden("text", map[string]any{"text": "请输入验证码"}, "android"), DeviceHardForbidden)

	// 电源键重复 → 403。
	assertDeviceErr(t, deviceHardForbidden("key", map[string]any{"name": "power", "repeat": 2}, "android"), DeviceHardForbidden)

	// iOS rotate → 422 device_action_not_supported。
	assertDeviceErr(t, deviceHardForbidden("key", map[string]any{"name": "rotate", "repeat": 1}, "ios"), DeviceActionNotSupported)

	// 未知动作 → 422 device_invalid_args。
	assertDeviceErr(t, validateDeviceActionArgs("slide", nil), DeviceInvalidArgs)
}

// TestDeviceBudget：10 分钟 60 条预算，超限判定为超额。
func TestDeviceBudget(t *testing.T) {
	seed := dc03SeedGrant(t, "observe")
	for i := 0; i < deviceCommandBudgetMax; i++ {
		dc03InsertCommand(t, seed, "observe", "queued", false)
	}
	exceeded, err := env.srv.deviceBudgetExceeded(seed.ctx, seed.userID)
	if err != nil {
		t.Fatal(err)
	}
	if !exceeded {
		t.Fatal("达到 60 条应判定预算超额")
	}
}

// TestDeviceCardCancel：待确认卡可取消、幂等；已取消后确认返回 409。
func TestDeviceCardCancel(t *testing.T) {
	seed := dc03SeedGrant(t, "act")
	if _, _, _, _, err := env.srv.storeDeviceSnapshot(seed.ctx, seed.workspaceID, seed.userID,
		seed.convID, seed.runID, seed.seed.deviceID, uuid.Nil, dc03ImageBytes(t, 300, 400)); err != nil {
		t.Fatal(err)
	}
	in := deviceCommandInput{
		ConversationID: seed.convID, RunID: seed.runID, Vision: true,
		Action: "tap", Payload: map[string]any{"x": 0.5, "y": 0.5},
	}
	out, err := env.srv.deviceCommandRun(seed.ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	cardID := uuid.MustParse(out["action_id"].(string))

	cancelReq := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/agent/device/cards/"+cardID.String()+"/cancel", nil)
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("card_id", cardID.String())
		req = req.WithContext(context.WithValue(seed.ctx, chi.RouteCtxKey, rctx))
		w := httptest.NewRecorder()
		if err := env.srv.cancelDeviceCard(w, req); err != nil {
			t.Fatalf("取消卡片：%v", err)
		}
		return w
	}
	cancelReq()
	cancelReq() // 幂等：重复取消不报错

	card, err := env.srv.loadDeviceCard(seed.ctx, cardID, seed.userID)
	if err != nil {
		t.Fatal(err)
	}
	if card == nil || card.Status != "cancelled" {
		t.Fatalf("卡片状态应为 cancelled：%+v", card)
	}

	// 已取消卡片再次确认 → 409 device_approval_conflict（直调内部校验，feature 闸门在 handler 层归 S5）。
	body := deviceConfirmBody{
		RunID:        seed.runID.String(),
		RequestID:    uuid.New().String(),
		CardID:       cardID.String(),
		ApprovalHash: card.Params.ApprovalHash,
	}
	_, err = env.srv.confirmDeviceCommandRequest(seed.ctx, seed.seed.identity, body)
	assertDeviceErr(t, err, DeviceApprovalConflict)
}

// TestDeviceHandoffCancelsPendingCard（R-8 / D-5）：AI 等待确认时人工接管 → 租约 revoking，
// 且绑定该租约的待确认卡自动取消（落 rejected → 投影 cancelled），重复接管幂等。
func TestDeviceHandoffCancelsPendingCard(t *testing.T) {
	seed := dc03SeedGrant(t, "act")
	if _, _, _, _, err := env.srv.storeDeviceSnapshot(seed.ctx, seed.workspaceID, seed.userID,
		seed.convID, seed.runID, seed.seed.deviceID, uuid.Nil, dc03ImageBytes(t, 300, 400)); err != nil {
		t.Fatal(err)
	}
	in := deviceCommandInput{
		ConversationID: seed.convID, RunID: seed.runID, Vision: true,
		Action: "tap", Payload: map[string]any{"x": 0.5, "y": 0.5},
	}
	out, err := env.srv.deviceCommandRun(seed.ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	cardID := uuid.MustParse(out["action_id"].(string))
	// 接管前卡片应为 pending。
	var status string
	if err := env.srv.db.QueryRow(seed.ctx, `SELECT status FROM agent_action WHERE id=$1`, cardID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "pending" {
		t.Fatalf("接管前卡片应为 pending，实际 %s", status)
	}

	state, gen, err := env.srv.revokeDeviceGrant(context.Background(), seed.seed.identity, seed.grantID, DeviceAuditHandoff)
	if err != nil {
		t.Fatalf("人工接管失败：%v", err)
	}
	if state != "revoking" || gen < 2 {
		t.Fatalf("接管后租约应 revoking 且 generation 递增：state=%s gen=%d", state, gen)
	}
	var finished bool
	if err := env.srv.db.QueryRow(seed.ctx,
		`SELECT status, finished_at IS NOT NULL FROM agent_action WHERE id=$1`, cardID).Scan(&status, &finished); err != nil {
		t.Fatal(err)
	}
	if status != "rejected" || !finished {
		t.Fatalf("接管后待确认卡应落 rejected 并写 finished_at：status=%s finished=%v", status, finished)
	}
	card, err := env.srv.loadDeviceCard(seed.ctx, cardID, seed.userID)
	if err != nil || card == nil || card.Status != "cancelled" {
		t.Fatalf("卡片视图应投影为 cancelled：%+v err=%v", card, err)
	}
	// 幂等：重复接管仍成功，卡片保持 rejected。
	state2, _, err := env.srv.revokeDeviceGrant(context.Background(), seed.seed.identity, seed.grantID, DeviceAuditHandoff)
	if err != nil || state2 != "revoking" {
		t.Fatalf("重复接管幂等失败：state=%s err=%v", state2, err)
	}
	// 已取消卡片不能再确认入队。
	_, err = env.srv.confirmDeviceCommandRequest(seed.ctx, seed.seed.identity, deviceConfirmBody{
		RunID: seed.runID.String(), RequestID: uuid.New().String(), CardID: cardID.String(), ApprovalHash: card.Params.ApprovalHash,
	})
	assertDeviceErr(t, err, DeviceApprovalConflict)
}

// TestDeviceSnapshotAccess：本人 + 工作区可读；他人/过期返回 404。
func TestDeviceSnapshotAccess(t *testing.T) {
	seed := dc03SeedGrant(t, "observe")
	snapshotID, _, _, _, err := env.srv.storeDeviceSnapshot(seed.ctx, seed.workspaceID, seed.userID,
		seed.convID, seed.runID, seed.seed.deviceID, uuid.Nil, dc03ImageBytes(t, 300, 400))
	if err != nil {
		t.Fatal(err)
	}
	mime, data, err := env.srv.readDeviceSnapshot(seed.ctx, snapshotID, seed.workspaceID, seed.userID)
	if err != nil {
		t.Fatal(err)
	}
	if mime != "image/png" || len(data) == 0 {
		t.Fatalf("快照读取异常：mime=%s bytes=%d", mime, len(data))
	}
	// 他人工作区/用户 → 404。
	_, _, err = env.srv.readDeviceSnapshot(seed.ctx, snapshotID, uuid.New(), uuid.New())
	assertDeviceErr(t, err, DeviceNotFound)

	// 过期 → 404。
	if _, err := env.srv.db.Exec(seed.ctx,
		`UPDATE agent_device_snapshot SET expires_at=now()-interval '1 minute' WHERE id=$1`, snapshotID); err != nil {
		t.Fatal(err)
	}
	_, _, err = env.srv.readDeviceSnapshot(seed.ctx, snapshotID, seed.workspaceID, seed.userID)
	assertDeviceErr(t, err, DeviceNotFound)
}

// TestDeviceReceiptFailureNoRetry：失败回执置 failed；重复回执不重试、不翻转状态。
func TestDeviceReceiptFailureNoRetry(t *testing.T) {
	seed := dc03SeedGrant(t, "act")
	commandID := dc03InsertCommand(t, seed, "tap", "dispatched", true)

	failBody := deviceReceiptBody{OK: false, ErrorCode: DeviceActionFailed, ErrorMessage: "动作未生效"}
	v, _, err := env.srv.receiveDeviceCommand(seed.ctx, seed.seed.desktopID, commandID, failBody)
	if err != nil {
		t.Fatal(err)
	}
	if v.State != "failed" {
		t.Fatalf("失败回执应置 failed：%+v", v)
	}
	// 第二次失败回执：已退出 dispatched，409 且不进入重试队列；库内状态保持 failed。
	_, _, err = env.srv.receiveDeviceCommand(seed.ctx, seed.seed.desktopID, commandID, failBody)
	assertDeviceErr(t, err, DeviceApprovalConflict)
	var state string
	if err := env.srv.db.QueryRow(seed.ctx, `SELECT state FROM agent_device_command WHERE id=$1`, commandID).Scan(&state); err != nil {
		t.Fatal(err)
	}
	if state != "failed" {
		t.Fatalf("库内状态应为 failed：%s", state)
	}
}
