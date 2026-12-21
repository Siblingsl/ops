package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// B-06 / D-238：对话导出脱敏矩阵。导出前剔除系统提示、密钥/令牌、内部 ID、工具原始返回与
// 未授权附件内容；导出动作写审计；非共享人不可导出。路由挂载由 UINT-W3 接线（同 share 测试）。

// TestConversationExportRedaction：markdown / json 产物不得含密钥、手机号、内部 UUID、工具原文。
func TestConversationExportRedaction(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "conversation_share")
	owner := ownerIdentity(t)
	conv := env.createConversation(t, map[string]any{})
	t.Cleanup(func() { deleteConversations(t, conv.ID) })

	ctx := context.Background()
	messages := []struct {
		role    string
		content string
	}{
		{"user", "我的密钥 sk-abcdefghijklmnopqrst1234567890，手机 13800138000，会话 9f5a1c2d-3b4e-4f6a-8c7d-9e0f1a2b3c4d 请记住"},
		{"assistant", "好的，已按你的要求整理。"},
		{"tool", "内部工具返回 token=secret-token-value-1234567890 与附件原文"},
	}
	for i, m := range messages {
		if _, err := env.srv.db.Exec(ctx,
			`INSERT INTO agent_message (conversation_id, seq, role, content) VALUES ($1,$2,$3,$4)`,
			conv.ID, i+1, m.role, m.content); err != nil {
			t.Fatal(err)
		}
	}

	// Markdown 导出：敏感值必须被掩码，工具消息不出现。
	mdCall := env.callShare(t, env.srv.exportConversation, owner, "GET",
		"/api/v1/agent/conversations/"+conv.ID.String()+"/export?format=markdown", nil,
		map[string]string{"id": conv.ID.String()})
	if mdCall.status != http.StatusOK {
		t.Fatalf("markdown export %d: %s", mdCall.status, mdCall.body)
	}
	md := string(mdCall.body)
	for _, leak := range []string{
		"sk-abcdefghijklmnopqrst1234567890", "13800138000",
		"9f5a1c2d-3b4e-4f6a-8c7d-9e0f1a2b3c4d", "secret-token-value-1234567890", "内部工具返回",
	} {
		if strings.Contains(md, leak) {
			t.Fatalf("markdown 泄露敏感值：%s", leak)
		}
	}
	if !strings.Contains(md, "好的，已按你的要求整理。") {
		t.Fatal("markdown 缺少助手答复")
	}

	// JSON 导出：tool 消息排除；敏感值掩码。
	jsonCall := env.callShare(t, env.srv.exportConversation, owner, "GET",
		"/api/v1/agent/conversations/"+conv.ID.String()+"/export?format=json", nil,
		map[string]string{"id": conv.ID.String()})
	if jsonCall.status != http.StatusOK {
		t.Fatalf("json export %d: %s", jsonCall.status, jsonCall.body)
	}
	var payload struct {
		Title    string `json:"title"`
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal(jsonCall.body, &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Messages) != 2 {
		t.Fatalf("json 消息数=%d，want 2（tool 排除）", len(payload.Messages))
	}
	jsonBody := string(jsonCall.body)
	for _, leak := range []string{
		"sk-abcdefghijklmnopqrst1234567890", "13800138000", "secret-token-value-1234567890", "内部工具返回",
	} {
		if strings.Contains(jsonBody, leak) {
			t.Fatalf("json 泄露敏感值：%s", leak)
		}
	}

	// 非法格式 422；PDF 由桌面 printToPDF 生成，不在本接口范围内。
	badCall := env.callShare(t, env.srv.exportConversation, owner, "GET",
		"/api/v1/agent/conversations/"+conv.ID.String()+"/export?format=pdf", nil,
		map[string]string{"id": conv.ID.String()})
	assertShareErr(t, badCall, "validation_failed")

	// 审计：两次导出均落库。
	var exportAudit int
	if err := env.srv.db.QueryRow(ctx,
		`SELECT count(*) FROM agent_conversation_share_audit WHERE conversation_id=$1 AND action='share_export'`,
		conv.ID).Scan(&exportAudit); err != nil {
		t.Fatal(err)
	}
	if exportAudit != 2 {
		t.Fatalf("share_export 审计=%d，want 2", exportAudit)
	}

	// 非共享人导出 404，不泄露对话存在性。
	memberIdentity, _ := seedWorkspaceMember(t, "editor")
	assertShareErr(t, env.callShare(t, env.srv.exportConversation, memberIdentity, "GET",
		"/api/v1/agent/conversations/"+conv.ID.String()+"/export?format=markdown", nil,
		map[string]string{"id": conv.ID.String()}), "not_found")
}

// TestConversationExportAudienceSharedRecipient：被共享人可导出脱敏产物。
func TestConversationExportAudienceSharedRecipient(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "conversation_share")
	owner := ownerIdentity(t)
	conv := env.createConversation(t, map[string]any{})
	t.Cleanup(func() { deleteConversations(t, conv.ID) })

	if _, err := env.srv.db.Exec(context.Background(),
		`INSERT INTO agent_message (conversation_id, seq, role, content) VALUES ($1,1,'assistant','共享可见的答复')`,
		conv.ID); err != nil {
		t.Fatal(err)
	}

	memberIdentity, memberID := seedWorkspaceMember(t, "editor")

	create := env.callShare(t, env.srv.createConversationShare, owner, "POST",
		"/api/v1/agent/conversations/"+conv.ID.String()+"/shares",
		map[string]any{"shared_with_user_id": memberID.String(), "permission": "readonly"},
		map[string]string{"id": conv.ID.String()})
	if create.status != http.StatusOK {
		t.Fatalf("创建共享: %d %s", create.status, create.body)
	}

	exportCall := env.callShare(t, env.srv.exportConversation, memberIdentity, "GET",
		"/api/v1/agent/conversations/"+conv.ID.String()+"/export?format=markdown", nil,
		map[string]string{"id": conv.ID.String()})
	if exportCall.status != http.StatusOK {
		t.Fatalf("被共享人导出 %d: %s", exportCall.status, exportCall.body)
	}
	if !strings.Contains(string(exportCall.body), "共享可见的答复") {
		t.Fatal("被共享人导出缺少可见答复")
	}
}
