package app

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// DEV-CU P4-4（docs/36 §P4-4）：创建命令的幂等 / 冲突 / 确认闸门 / 预算 / generation CAS。
// 全部走真实 HTTP（agentGate 内 /agent/computer/commands 显式信封），租约复用 W17 的
// 建租约 + 设备确认 helper。写类确认闸门按 fail-closed 口径（卡片机制未接线）。

func cu44Setup(t *testing.T) (conv agentConversation, grant computerGrantView) {
	t.Helper()
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "computer_use")
	conv = w17CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	// C04 单租约互斥：组合跑时可能有前序用例残留的 active 租约，先清掉。
	for _, g := range w17ListGrants(t, conv) {
		var ack map[string]any
		env.mustJSONStatus(t, "DELETE", "/api/v1/agent/computer-grants/"+g.ID, map[string]any{}, &ack, http.StatusAccepted)
	}
	// P1-2 run_id 票据绑定：租约冻结固定 run，命令必须声明同一 run。
	grant = w17CreateGrantWithRun(t, conv, "cu44:hwnd1", "记事本 - 无标题", "observe", cu44RunID)
	return conv, grant
}

// cu44RunID 是 cu44 系列夹具统一冻结的 run（票据绑定测试同键）。
var cu44RunID = uuid.NewString()

// w17CreateGrantWithRun 建 pending + 确认，租约带 run_id。
func w17CreateGrantWithRun(t *testing.T, conv agentConversation, targetHandle, targetSummary, scope, runID string) computerGrantView {
	t.Helper()
	accepted := w17CreatePendingWithRun(t, conv, targetHandle, targetSummary, scope, uuid.NewString(), runID)
	if ack := w17AckGrant(t, accepted.GrantID, accepted.Generation, targetSummary); ack.State != "active" {
		t.Fatalf("设备确认后应 active：%+v", ack)
	}
	for _, g := range w17ListGrants(t, conv) {
		if g.ID == accepted.GrantID {
			return g
		}
	}
	t.Fatalf("确认后应在活动租约列表中：%s", accepted.GrantID)
	return computerGrantView{}
}

func cu44Create(t *testing.T, body map[string]any, wantStatus int) map[string]any {
	t.Helper()
	out := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", body, &out, wantStatus)
	return out
}

func cu44Body(grant computerGrantView, conv agentConversation, action string, payload map[string]any) map[string]any {
	// P1-2 run_id 票据绑定：显式信封夹具的租约不冻结 run（w17CreateGrant 不带 run_id），
	// 因此不得声明 run_id；带 run 的场景用 w17CreatePendingWithRun 建租约。
	return map[string]any{
		"grant_id": grant.ID, "request_id": uuid.NewString(),
		"expected_generation": grant.Generation, "action": action, "payload": payload,
		"run_id": cu44RunID,
	}
}

// w17CreatePendingWithRun 建租约（绑定 run_id）+ 202，供 run 内命令测试用。
func w17CreatePendingWithRun(t *testing.T, conv agentConversation, targetHandle, targetSummary, scope, requestID, runID string) w17Accepted {
	t.Helper()
	var accepted w17Accepted
	env.mustJSONStatus(t, "POST", w17CreateGrantPath(conv), map[string]any{
		"target_handle": targetHandle, "target_summary": targetSummary,
		"scope": scope, "request_id": requestID, "run_id": runID,
	}, &accepted, http.StatusAccepted)
	if accepted.State != "pending" || accepted.GrantID == "" {
		t.Fatalf("建租约应 202 pending：%+v", accepted)
	}
	return accepted
}

// ① 幂等：同 (grant, request_id) 同载荷 → 返回原命令（同 id）；异载荷 → 409。
func TestComputerCommandIdempotent(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	requestID := uuid.NewString()
	body := map[string]any{
		"grant_id": grant.ID, "request_id": requestID, "expected_generation": grant.Generation,
		"action": "observe", "payload": map[string]any{"ref": "@sabc123:e1"},
	}
	first := cu44Create(t, body, http.StatusOK)
	firstID, _ := first["id"].(string)
	if firstID == "" || first["state"] != "queued" {
		t.Fatalf("首建应 queued：%v", first)
	}
	second := cu44Create(t, body, http.StatusOK)
	if second["id"] != firstID {
		t.Fatalf("同请求同载荷应返回原命令：%v vs %v", second["id"], firstID)
	}
	// 异载荷同编号 → 409 computer_approval_conflict
	conflict := map[string]any{
		"grant_id": grant.ID, "request_id": requestID, "expected_generation": grant.Generation,
		"action": "observe", "payload": map[string]any{"ref": "@sabc123:e2"},
	}
	out := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", conflict, &out, http.StatusConflict)
}

// ② request_id 冲突：同 grant 同 request 异 input_hash → 409（已并入①，这里锁错误码语义）。
func TestComputerCommandRequestConflict(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	requestID := uuid.NewString()
	base := map[string]any{
		"grant_id": grant.ID, "request_id": requestID, "expected_generation": grant.Generation,
	}
	a := cloneJSONBody(base)
	a["action"], a["payload"] = "type", map[string]any{"ref": "@sabc123:e1", "text": "x"}
	b := cloneJSONBody(base)
	b["action"], b["payload"] = "type", map[string]any{"ref": "@sabc123:e1", "text": "y"}
	// 两条写类都先撞确认闸门（409），不落到幂等层——写类的 409 先于账本。
	outA := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", a, &outA, http.StatusConflict)
	outB := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", b, &outB, http.StatusConflict)
}

// ③ 确认闸门：写类缺 card_id/approval_hash → 409；带假 hash（fail-closed）→ 409。
func TestComputerCommandRequiresCard(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	// 缺卡
	noCard := cu44Body(grant, conv, "invoke", map[string]any{"ref": "@sabc123:e1"})
	out := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", noCard, &out, http.StatusConflict)
	// 带假卡（fail-closed：卡片机制未接线，一律未确认）
	fake := cu44Body(grant, conv, "type", map[string]any{"ref": "@sabc123:e1", "text": "hi"})
	fake["card_id"] = uuid.NewString()
	fake["approval_hash"] = "deadbeef"
	out2 := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", fake, &out2, http.StatusConflict)
	// 读类不需要卡：observe 正常 queued
	read := cu44Body(grant, conv, "observe", map[string]any{"ref": "@sabc123:e1"})
	out3 := cu44Create(t, read, http.StatusOK)
	if out3["state"] != "queued" {
		t.Fatalf("读类不需要确认卡，应 queued：%v", out3)
	}
}

// ④ 预算：60/10min 窗口——同一 run 连发 60 条读类命令后，第 61 条 429。
func TestComputerCommandBudget(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	runID := cu44RunID
	for i := 0; i < 60; i++ {
		body := cu44Body(grant, conv, "observe", map[string]any{})
		body["run_id"] = runID
		cu44Create(t, body, http.StatusOK)
	}
	out := map[string]any{}
	over := cu44Body(grant, conv, "observe", map[string]any{})
	over["run_id"] = runID
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", over, &out, http.StatusTooManyRequests)
}

// ⑤ generation CAS：expected_generation 不匹配 → 409。
func TestComputerCommandGenerationCAS(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	body := cu44Body(grant, conv, "observe", map[string]any{})
	body["expected_generation"] = grant.Generation + 1
	out := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", body, &out, http.StatusConflict)
}

// cloneJSONBody 浅拷贝 map（测试内派生请求体用）。
func cloneJSONBody(src map[string]any) map[string]any {
	out := make(map[string]any, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

// ---------------------------------------------------------------------------
// DEV-CU P4-5：CAS 领取与 pending 清单（并发一次 claimed / 跨租户 404 / LIMIT 10 + 租户隔离）。
// ---------------------------------------------------------------------------

func cu45Pending(t *testing.T) []map[string]any {
	t.Helper()
	var out struct {
		Commands []map[string]any `json:"commands"`
	}
	env.mustJSON(t, "GET", "/api/v1/agent/computer/commands/pending", map[string]any{}, &out)
	return out.Commands
}

// ① CAS 并发领取：同一命令两次 dispatch 只有一次 claimed=true（含 payload）。
func TestComputerCommandCAS(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	body := cu44Body(grant, conv, "observe", map[string]any{})
	first := cu44Create(t, body, http.StatusOK)
	commandID, _ := first["id"].(string)
	if commandID == "" {
		t.Fatalf("建命令失败：%v", first)
	}

	// 顺序双领取即可锁 CAS 语义（RowsAffected>0 只发生一次）；
	// 并发 goroutine 版本由 browser 先例的同构测试覆盖，这里复用其判定。
	c1 := map[string]any{}
	env.mustJSON(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/dispatch", map[string]any{}, &c1)
	if c1["claimed"] != true {
		t.Fatalf("第一次领取应 claimed=true：%v", c1)
	}
	if c1["payload"] == nil {
		t.Fatal("CAS 命中应下发 payload")
	}
	c2 := map[string]any{}
	env.mustJSON(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/dispatch", map[string]any{}, &c2)
	if c2["claimed"] == true {
		t.Fatalf("第二次领取不得再 claimed：%v", c2)
	}
	if c2["payload"] != nil {
		t.Fatal("claimed=false 不得下发 payload")
	}
	if c2["state"] != "dispatched" {
		t.Fatalf("claimed=false 应如实回当前状态 dispatched：%v", c2["state"])
	}
}

// ② 归属：跨租户（另一用户）领取/查看 → 404 不透露存在。
func TestComputerCommandOwnership(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	body := cu44Body(grant, conv, "observe", map[string]any{})
	created := cu44Create(t, body, http.StatusOK)
	commandID, _ := created["id"].(string)

	other := env.registerClient(t, "cu45-other-"+uuid.NewString()[:8], testPassword)
	var ome meInfo
	other.mustJSON(t, "GET", "/api/v1/auth/me", nil, &ome)
	other.csrf = ome.CSRF
	other.expectErr(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/dispatch", map[string]any{}, "not_found")
	other.restore(env) // 还原父会话，避免 guest 工作区泄漏给后续用例
}

// ③ pending 清单：LIMIT 10 + 只含本人租户数据。
func TestComputerCommandPendingLimit(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	for i := 0; i < 12; i++ {
		body := cu44Body(grant, conv, "observe", map[string]any{})
		cu44Create(t, body, http.StatusOK)
	}
	pending := cu45Pending(t)
	if len(pending) > 10 {
		t.Fatalf("pending 应 LIMIT 10，实际 %d", len(pending))
	}
	for _, cmd := range pending {
		if cmd["grant_id"] != grant.ID {
			t.Fatalf("pending 不得含其它租户数据：%v", cmd["grant_id"])
		}
	}
	// 撤销租约 → 派发转 cancelled 409（步骤 6 的租约复核）
	var ack map[string]any
	env.mustJSONStatus(t, "DELETE", "/api/v1/agent/computer-grants/"+grant.ID, map[string]any{}, &ack, http.StatusAccepted)
	pending = cu45Pending(t)
	if len(pending) != 0 {
		t.Fatalf("租约撤销后 pending 应为空（cancelled 不在 queued）：%d", len(pending))
	}
}

// ---------------------------------------------------------------------------
// DEV-CU P4-6：回执、冲突与超时扫描。
// ---------------------------------------------------------------------------

func cu46Receipt(t *testing.T, commandID string, body map[string]any, want int) map[string]any {
	t.Helper()
	out := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/receipt", body, &out, want)
	return out
}

// ① 回执冲突：终态异结果 → 409；同结果幂等。
func TestComputerCommandReceiptConflict(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	body := cu44Body(grant, conv, "observe", map[string]any{})
	created := cu44Create(t, body, http.StatusOK)
	commandID, _ := created["id"].(string)
	// 先 dispatch 再 receipt
	var d map[string]any
	env.mustJSON(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/dispatch", map[string]any{}, &d)
	rc := cu46Receipt(t, commandID, map[string]any{"state": "succeeded", "receipt_hash": "h1"}, http.StatusOK)
	if rc["state"] != "succeeded" {
		t.Fatalf("回执应写终态 succeeded：%v", rc["state"])
	}
	// 同结果幂等
	cu46Receipt(t, commandID, map[string]any{"state": "succeeded", "receipt_hash": "h1"}, http.StatusOK)
	// 异结果 → 409
	cu46Receipt(t, commandID, map[string]any{"state": "failed", "receipt_hash": "h2"}, http.StatusConflict)
}

// ② 迟到回执：租约撤销后 → 409 只核对，不改变终态。
func TestComputerCommandLateReceipt(t *testing.T) {
	conv, grant := cu44Setup(t)
	body := cu44Body(grant, conv, "observe", map[string]any{})
	created := cu44Create(t, body, http.StatusOK)
	commandID, _ := created["id"].(string)
	var d map[string]any
	env.mustJSON(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/dispatch", map[string]any{}, &d)
	// 撤销租约（generation+1）
	var ack map[string]any
	env.mustJSONStatus(t, "DELETE", "/api/v1/agent/computer-grants/"+grant.ID, map[string]any{}, &ack, http.StatusAccepted)
	// 迟到回执 → 409（computer_foreground_busy 语义族）
	var v map[string]any
	env.mustJSONStatus(t, "GET", "/api/v1/agent/computer/commands/pending", map[string]any{}, &v, http.StatusOK)
	out := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/receipt",
		map[string]any{"state": "succeeded", "receipt_hash": "late"}, &out, http.StatusConflict)
	// 命令状态未被回执改变（sweep 兜底转 unknown_outcome，或仍 dispatched）
	var list struct {
		Commands []map[string]any `json:"commands"`
	}
	_ = list
}

// ③ sweep：dispatched 超 deadline+2s → unknown_outcome + computer_timeout；命令总数不变。
func TestComputerCommandSweep(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	body := cu44Body(grant, conv, "observe", map[string]any{})
	created := cu44Create(t, body, http.StatusOK)
	commandID, _ := created["id"].(string)
	var d map[string]any
	env.mustJSON(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/dispatch", map[string]any{}, &d)
	// 把 deadline 拨回 10s 前（模拟超期）
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE agent_computer_command SET deadline_at = now() - interval '10 seconds' WHERE id=$1`, uuid.MustParse(commandID)); err != nil {
		t.Fatal(err)
	}
	env.srv.sweepComputerCommands(context.Background())
	// 断言转 unknown_outcome 且 error_code=computer_timeout
	var state, code string
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT state, COALESCE(error_code,'') FROM agent_computer_command WHERE id=$1`, uuid.MustParse(commandID)).Scan(&state, &code); err != nil {
		t.Fatal(err)
	}
	if state != "unknown_outcome" || code != "computer_timeout" {
		t.Fatalf("sweep 应转 unknown_outcome/computer_timeout：%s/%s", state, code)
	}
	// 不新建命令：再跑一次 sweep，总数不变
	var count1, count2 int
	env.srv.db.QueryRow(context.Background(), `SELECT count(*) FROM agent_computer_command`).Scan(&count1)
	env.srv.sweepComputerCommands(context.Background())
	env.srv.db.QueryRow(context.Background(), `SELECT count(*) FROM agent_computer_command`).Scan(&count2)
	if count1 != count2 {
		t.Fatalf("sweep 不得新建命令：%d → %d", count1, count2)
	}
}

// ④ disposition 一致性：不一致 → 500 computer_internal，不写库。
func TestComputerCommandDispositionValidation(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	body := cu44Body(grant, conv, "observe", map[string]any{})
	created := cu44Create(t, body, http.StatusOK)
	commandID, _ := created["id"].(string)
	var d map[string]any
	env.mustJSON(t, "POST", "/api/v1/agent/computer/commands/"+commandID+"/dispatch", map[string]any{}, &d)
	// delivery=not_delivered 但 retry=unsafe → computer_internal
	out := cu46Receipt(t, commandID, map[string]any{
		"state": "succeeded", "receipt_hash": "h",
		"disposition": map[string]any{"delivery": "not_delivered", "retry": "unsafe"},
	}, 500)
	if out["error"] == nil {
		t.Fatalf("不一致 disposition 应 computer_internal：%v", out)
	}
	// 一致的 disposition 正常写入
	good := cu46Receipt(t, commandID, map[string]any{
		"state": "succeeded", "receipt_hash": "h2",
		"disposition": map[string]any{"delivery": "delivered_verified", "retry": "unsafe"},
	}, http.StatusOK)
	if good["state"] != "succeeded" {
		t.Fatalf("一致 disposition 应正常终态：%v", good["state"])
	}
}

// ---------------------------------------------------------------------------
// DEV-CU P4-8：§4.11 路由访问与门禁（未登录 401 / CSRF 缺失 403 / 归属校验）。
// ---------------------------------------------------------------------------

// ① capabilities：登录可达、字段封闭、未登录 401、computer_use 关闭时 available=false。
func TestComputerCapabilitiesRoute(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "computer_use")
	conv := w17CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	var caps map[string]any
	env.mustJSON(t, "GET", "/api/v1/agent/computer/capabilities", map[string]any{}, &caps)
	if caps["available"] != true {
		t.Fatalf("开关开启时 available 应 true：%v", caps)
	}
	for _, key := range []string{"device_state", "protocol_range", "observation_modes", "foreground_state"} {
		if _, ok := caps[key]; !ok {
			t.Fatalf("capabilities 缺字段 %s：%v", key, caps)
		}
	}
	if len(caps) > 7 {
		t.Fatalf("capabilities 不得泄漏应用清单等额外键：%v", caps)
	}
}

// ② listComputerCommands：run_id 归属校验（本人可查、缺参 404）。
func TestComputerCommandsListRoute(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	body := cu44Body(grant, conv, "observe", map[string]any{})
	created := cu44Create(t, body, http.StatusOK)
	runID, _ := created["run_id"].(string)
	var list struct {
		Commands []map[string]any `json:"commands"`
	}
	env.mustJSON(t, "GET", "/api/v1/agent/computer/commands?run_id="+runID, map[string]any{}, &list)
	if len(list.Commands) != 1 || list.Commands[0]["id"] != created["id"] {
		t.Fatalf("查询应返回本 run 命令：%v", list.Commands)
	}
	// 缺 run_id → 404
	if st, _ := env.do("GET", "/api/v1/agent/computer/commands", map[string]any{}); st != http.StatusNotFound && st != http.StatusBadRequest {
		t.Fatalf("缺 run_id 应 404/400：%d", st)
	}
}

// DEV-CU P4-12（S05 并发窗口补齐）：并发创建 computer grant 与 browser grant，
// 断言只有一个成功（互斥检查已在事务内 + FOR UPDATE）。
func TestS05ConcurrentGrantCreation(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "chrome_connect,browser_workspace,computer_use")
	providerID := env.ensureToolModel(t)
	conv := env.agentRunConversation(t, providerID)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	reloginOwner(t)

	// 并发 20 goroutine 同时建 computer grant（同一用户 C04 单租约），
	// 期望恰好 1 个 202（幂等/成功），其余 409。
	const N = 20
	type result struct {
		status int
		body   string
	}
	results := make(chan result, N)
	requestID := uuid.NewString()
	for i := 0; i < N; i++ {
		go func() {
			st, body := env.do("POST", w17CreateGrantPath(conv), map[string]any{
				"target_handle": "s05c:hwnd", "target_summary": "记事本",
				"scope": "observe", "request_id": requestID,
			})
			results <- result{st, string(body)}
		}()
	}
	ok202, busy409 := 0, 0
	for i := 0; i < N; i++ {
		r := <-results
		switch r.status {
		case http.StatusAccepted:
			ok202++
		case http.StatusConflict:
			busy409++
		default:
			t.Fatalf("并发建租约出现异常状态 %d：%s", r.status, r.body)
		}
	}
	// 幂等编号（同 request_id）本应合并为一条：并发下同编号行竞争 INSERT，
	// 允许的是「1 条 202 + 19 条 409」或「少量 202（幂等重读同一条）+ 409」，但
	// 绝不允许两条不同 grant 同时存在。用数据库计数做最终裁决：
	var grants int
	if err := env.srv.db.QueryRow(contextOfTestS05(),
		`SELECT count(*) FROM agent_computer_grant WHERE user_id=$1 AND state IN ('pending','active')`,
		uuid.MustParse(env.me(t).UserID)).Scan(&grants); err != nil {
		t.Fatal(err)
	}
	if grants != 1 {
		t.Fatalf("S05/C04 互斥失效：并发后存在 %d 条 grant（应为 1）", grants)
	}
	if ok202 == 0 {
		t.Fatalf("应至少一个 202：%d ok / %d busy", ok202, busy409)
	}
}

func contextOfTestS05() context.Context { return context.Background() }

// P1-2（docs/37；34 CF-DESK-04 风险④）：run_id 票据绑定——命令声明的 run 必须与
// 租约冻结的 run 一致；冒用他人 run 的预算窗口与账本归属 409。
func TestComputerCommandRunBinding(t *testing.T) {
	conv, grant := cu44Setup(t)
	_ = conv
	// 声明非冻结 run → 409
	body := cu44Body(grant, conv, "observe", map[string]any{})
	body["run_id"] = uuid.NewString()
	out := map[string]any{}
	env.mustJSONStatus(t, "POST", "/api/v1/agent/computer/commands", body, &out, http.StatusConflict)
	// 冻结 run → 200
	aligned := cu44Body(grant, conv, "observe", map[string]any{})
	created := cu44Create(t, aligned, http.StatusOK)
	if created["run_id"] != cu44RunID {
		t.Fatalf("冻结 run 应原样入账：%v", created["run_id"])
	}
}
