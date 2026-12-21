package app

import (
	"net/http"
	"regexp"
	"strings"
	"time"
)

// B-06 / D-238：对话导出。导出前强制脱敏：剔除系统提示、工具密钥/令牌、内部 ID、
// 工具原始返回与未授权附件内容；导出动作写审计。PDF 由桌面 webContents.printToPDF 生成，
// 本接口只提供 markdown / json 两种脱敏产物。

// conversationExportUUIDRe 命中标准 UUID 形态（内部记录 ID），导出时替换为占位。
var conversationExportUUIDRe = regexp.MustCompile(`(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)

// exportMessage 是导出产物中的单条消息投影；不含 message_id / run_id / 工具调用快照。
type exportMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// conversationExportRedact 对导出文本做脱敏：先按工作区密钥/手机号/登录态掩码，再抹除内部 UUID。
func conversationExportRedact(content string, secrets []string) string {
	content = agentRedactText(content, secrets)
	// sk- 形态密钥与内部 UUID 在导出产物中一律掩码（D-238：密钥/令牌/内部 ID 不落地）。
	content = agentSecretSkRe.ReplaceAllString(content, agentHidden)
	content = conversationExportUUIDRe.ReplaceAllString(content, "[已隐藏ID]")
	return content
}

// conversationExportRoleLabel 导出 Markdown 中的角色展示名。
func conversationExportRoleLabel(role string) string {
	switch role {
	case "user":
		return "你"
	case "assistant":
		return "助手"
	case "system_note":
		return "备注"
	default:
		return role
	}
}

func conversationExportMarkdown(title string, messages []exportMessage) string {
	var b strings.Builder
	b.WriteString("# " + strings.ReplaceAll(strings.TrimSpace(title), "\n", " ") + "\n\n")
	for _, m := range messages {
		b.WriteString("## " + conversationExportRoleLabel(m.Role) + "\n\n")
		b.WriteString(m.Content)
		b.WriteString("\n\n")
	}
	return b.String()
}

// conversationExportFilename 生成下载文件名；保留中文与常见字母数字，其余折叠为连字符。
func conversationExportFilename(title string, format string) string {
	base := strings.TrimSpace(title)
	if base == "" {
		base = "对话导出"
	}
	base = strings.Map(func(r rune) rune {
		switch {
		case r >= '0' && r <= '9', r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= 0x4E00 && r <= 0x9FFF:
			return r
		default:
			return '-'
		}
	}, base)
	base = strings.Trim(base, "-")
	if base == "" {
		base = "conversation-export"
	}
	ext := format
	if format == "markdown" {
		ext = "md"
	}
	return base + "." + ext
}

// exportConversation 生成脱敏后的对话 Markdown / JSON；仅对话本人或有效被共享人可调用。
func (s *Server) exportConversation(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireConversationShare(ctx); err != nil {
		return err
	}
	conversationID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	aud, err := s.conversationAudienceFor(ctx, conversationID)
	if err != nil {
		return err
	}
	format := strings.TrimSpace(queryText(r, "format"))
	if format == "" {
		format = "markdown"
	}
	if format != "markdown" && format != "json" {
		return validation("导出格式仅支持 markdown 或 json")
	}

	var title string
	if err := s.db.QueryRow(ctx,
		`SELECT title FROM agent_conversation WHERE id=$1 AND workspace_id=$2`,
		conversationID, ident(ctx).WorkspaceID).Scan(&title); err != nil {
		return err
	}

	// 仅导出用户/助手/备注消息；工具原始返回与操作卡片结果不进入导出产物。
	secrets := s.agentSecretValues(ctx, ident(ctx).WorkspaceID)
	rows, err := s.db.Query(ctx,
		`SELECT role, content FROM agent_message
		  WHERE conversation_id=$1 AND role IN ('user','assistant','system_note')
		  ORDER BY seq`, conversationID)
	if err != nil {
		return err
	}
	defer rows.Close()
	messages := []exportMessage{}
	for rows.Next() {
		var role, content string
		if err := rows.Scan(&role, &content); err != nil {
			return err
		}
		messages = append(messages, exportMessage{Role: role, Content: conversationExportRedact(content, secrets)})
	}

	// 导出写审计；detail 不含消息正文。
	audience := "owner"
	if aud.Share != nil {
		audience = "shared:" + aud.Share.Permission
	}
	s.shareAudit(ctx, nil, conversationID, "share_export", "conversation", map[string]any{
		"format":   format,
		"audience": audience,
		"messages": len(messages),
	})

	filename := conversationExportFilename(title, format)
	if format == "json" {
		payload := map[string]any{
			"title":           title,
			"exported_at":     time.Now().Format(time.RFC3339),
			"format":          "json",
			"attachments_redacted": true,
			"messages":        messages,
		}
		w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
		return ok(w, payload)
	}

	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
	_, _ = w.Write([]byte(conversationExportMarkdown(title, messages)))
	return nil
}
