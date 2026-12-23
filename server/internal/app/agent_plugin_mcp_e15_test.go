package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// W19 E-15（RC-09 解冻，D-252.3.4）：补齐 run 内 tools/call 链路此前未被定向测试
// 覆盖的拒绝分支。本文件与既有 P05–P08 用例同口径：走真实根路由 + 真实账本，
// 不 mock 业务；只在 context 注入会话身份与 run 主体（与 dispatchAgentTool 内层
// 请求同形），不经模型参数预校验，以便直达端点自身的 schema 守卫。
//
// 覆盖：
//  - tool_name 非 mcp__ 前缀 → 422 validation_failed；
//  - 工具不在当前已启用目录 → 404 not_found；
//  - 入参违反冻结 input_schema（缺必填 / 额外字段 / 类型错误）→ 422 mcp_schema_invalid，
//    账本落 failed、error_code=mcp_schema_invalid，不派发、不出待回执；
//  - 非法 JSON / 超限请求体 → 400 bad_request；
//  - viewer 角色 → 403 plugin_policy_denied。

func e15CallMCPEndpoint(t *testing.T, id *identity, principal agentPrincipal, body []byte) (int, []byte) {
	t.Helper()
	var reader bytes.Reader
	if body != nil {
		reader = *bytes.NewReader(body)
	}
	rdr, err := http.NewRequest(http.MethodPost, "/api/v1/tools/mcp/calls", &reader)
	if err != nil {
		t.Fatal(err)
	}
	rdr.Header.Set("Content-Type", "application/json")
	rdr = rdr.WithContext(context.WithValue(rdr.Context(), ctxMember, id))
	rdr = rdr.WithContext(context.WithValue(rdr.Context(), agentPrincipalKey{}, &principal))
	rr := httptest.NewRecorder()
	env.srv.h(env.srv.runPluginMCPCall)(rr, rdr)
	return rr.Code, rr.Body.Bytes()
}

func e15DecodeError(t *testing.T, body []byte) (string, string) {
	t.Helper()
	var envelope struct {
		OK    bool `json:"ok"`
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		t.Fatalf("失败结果不是 JSON：%v (%s)", err, body)
	}
	return envelope.Error.Code, envelope.Error.Message
}

// e15LedgerRow 读取指定 run_id 最近一条账本行。账本状态机见 00092：
// dispatched/succeeded/failed/cancelled/unknown_outcome（无 received_at 列）。
func e15LedgerRow(t *testing.T, runID uuid.UUID) (state string, errorCode string, argsJSON string) {
	t.Helper()
	var row struct {
		state     string
		errorCode string
		argsJSON  string
	}
	err := env.srv.db.QueryRow(context.Background(),
		`SELECT state, COALESCE(error_code,''), COALESCE(args_json::text,'')
		 FROM agent_plugin_call WHERE run_id=$1 ORDER BY created_at DESC LIMIT 1`,
		runID).Scan(&row.state, &row.errorCode, &row.argsJSON)
	if err != nil {
		t.Fatalf("读取调用账本失败：%v", err)
	}
	return row.state, row.errorCode, row.argsJSON
}

func TestE15RunCallRejectsNonMcpPrefix(t *testing.T) {
	conn, sess, ws, user := w14RunSetup(t, "E15 Prefix", []map[string]any{
		{"name": "echo", "description_hash": "aa", "input_schema": map[string]any{
			"type": "object", "properties": map[string]any{"text": map[string]any{"type": "string"}},
			"required": []string{"text"},
		}},
	})
	id := &identity{UserID: user, WorkspaceID: ws, Role: "owner", SessionID: sess}
	principal := w14NewPrincipal(t, sess, ws, user)

	body, _ := json.Marshal(map[string]any{"tool_name": "echo"})
	status, resp := e15CallMCPEndpoint(t, id, principal, body)
	if status != http.StatusUnprocessableEntity {
		t.Fatalf("非 mcp__ 前缀应 422：%d %s", status, resp)
	}
	code, _ := e15DecodeError(t, resp)
	if code != "validation_failed" {
		t.Fatalf("错误码应为 validation_failed：%s", code)
	}
	// 拒绝不得产生账本行。
	var count int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_plugin_call WHERE run_id=$1`, principal.RunID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("前缀拒绝不应落账本行：%d", count)
	}
	_ = conn
}

func TestE15RunCallUnknownTool404(t *testing.T) {
	conn, sess, ws, user := w14RunSetup(t, "E15 Unknown", []map[string]any{
		{"name": "echo", "description_hash": "aa", "input_schema": map[string]any{
			"type": "object", "properties": map[string]any{"text": map[string]any{"type": "string"}},
		}},
	})
	id := &identity{UserID: user, WorkspaceID: ws, Role: "owner", SessionID: sess}
	principal := w14NewPrincipal(t, sess, ws, user)

	ghost := "mcp__" + sanitizeToolSegment(conn.Name) + "__ghost"
	body, _ := json.Marshal(map[string]any{"tool_name": ghost})
	status, resp := e15CallMCPEndpoint(t, id, principal, body)
	if status != http.StatusNotFound {
		t.Fatalf("目录外工具应 404：%d %s", status, resp)
	}
	code, _ := e15DecodeError(t, resp)
	if code != "not_found" {
		t.Fatalf("错误码应为 not_found：%s", code)
	}
	var count int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_plugin_call WHERE run_id=$1`, principal.RunID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("404 不应落账本行：%d", count)
	}
}

func TestE15SchemaInvalidRejectedAndLedgerFailed(t *testing.T) {
	conn, sess, ws, user := w14RunSetup(t, "E15 Schema", []map[string]any{
		{"name": "echo", "description_hash": "aa", "input_schema": map[string]any{
			"type":       "object",
			"properties": map[string]any{"text": map[string]any{"type": "string"}},
			"required":   []string{"text"}, "additionalProperties": false,
		}},
	})
	tools := w14DynamicTools(t, ws, user)
	tool := w14FindTool(t, tools, "mcp__"+sanitizeToolSegment(conn.Name)+"__echo")

	cases := []struct {
		name string
		args map[string]any
	}{
		{"缺少必填 text", map[string]any{}},
		{"额外字段 evil", map[string]any{"text": "ok", "evil": 1}},
		{"text 类型错误", map[string]any{"text": 123}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			id := &identity{UserID: user, WorkspaceID: ws, Role: "owner", SessionID: sess}
			principal := w14NewPrincipal(t, sess, ws, user)
			payload := map[string]any{"tool_name": tool.Name}
			for k, v := range tc.args {
				payload[k] = v
			}
			body, _ := json.Marshal(payload)
			status, resp := e15CallMCPEndpoint(t, id, principal, body)
			if status != http.StatusUnprocessableEntity {
				t.Fatalf("schema 不符应 422：%d %s", status, resp)
			}
			code, msg := e15DecodeError(t, resp)
			if code != "mcp_schema_invalid" {
				t.Fatalf("错误码应为 mcp_schema_invalid：%s (%s)", code, msg)
			}
			state, errorCode, argsJSON := e15LedgerRow(t, principal.RunID)
			if state != "failed" || errorCode != "mcp_schema_invalid" {
				t.Fatalf("账本应落 failed/mcp_schema_invalid：%s/%s", state, errorCode)
			}
			// 直接终态 failed：不得进入 dispatched/待回执；快照已落库（脱敏规则由 P06 覆盖）。
			if state == "dispatched" {
				t.Fatal("schema 拒绝不得派发（dispatched）")
			}
			_ = argsJSON
		})
	}
}

func TestE15MalformedAndOversizedBody400(t *testing.T) {
	_, sess, ws, user := w14RunSetup(t, "E15 Body", []map[string]any{
		{"name": "echo", "description_hash": "aa", "input_schema": map[string]any{
			"type": "object", "properties": map[string]any{"text": map[string]any{"type": "string"}},
		}},
	})
	id := &identity{UserID: user, WorkspaceID: ws, Role: "owner", SessionID: sess}
	principal := w14NewPrincipal(t, sess, ws, user)

	// 非法 JSON。
	status, resp := e15CallMCPEndpoint(t, id, principal, []byte("{not-json"))
	if status != http.StatusBadRequest {
		t.Fatalf("非法 JSON 应 400：%d %s", status, resp)
	}
	if code, _ := e15DecodeError(t, resp); code != "bad_request" {
		t.Fatalf("错误码应为 bad_request：%s", code)
	}

	// 超限请求体（>128KiB）。
	big := strings.Repeat("x", 140*1024)
	bigBody, _ := json.Marshal(map[string]any{"tool_name": "mcp__E15Body__echo", "text": big})
	status, resp = e15CallMCPEndpoint(t, id, principal, bigBody)
	if status != http.StatusBadRequest {
		t.Fatalf("超限请求体应 400：%d %s", status, resp)
	}
}

func TestE15ViewerRejected403(t *testing.T) {
	conn, sess, ws, user := w14RunSetup(t, "E15 Viewer", []map[string]any{
		{"name": "echo", "description_hash": "aa", "input_schema": map[string]any{}},
	})
	// viewer 身份：pluginGuard 拒绝，不进入目录反查与账本。
	viewer := &identity{UserID: user, WorkspaceID: ws, Role: "viewer", SessionID: sess}
	principal := w14NewPrincipal(t, sess, ws, user)
	tool := "mcp__" + sanitizeToolSegment(conn.Name) + "__echo"
	body, _ := json.Marshal(map[string]any{"tool_name": tool})
	status, resp := e15CallMCPEndpoint(t, viewer, principal, body)
	if status != http.StatusForbidden {
		t.Fatalf("viewer 应 403：%d %s", status, resp)
	}
	if code, _ := e15DecodeError(t, resp); code != "plugin_policy_denied" {
		t.Fatalf("错误码应为 plugin_policy_denied：%s", code)
	}
	var count int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_plugin_call WHERE run_id=$1`, principal.RunID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("viewer 拒绝不应落账本行：%d", count)
	}
}
