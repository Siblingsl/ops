package app

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/google/uuid"
)

// 16 文档第 9.5 节：密钥与敏感值的脱敏。
// 脱敏发生在三个位置：工具结果写入 agent_message 前、发送给模型前、卡片 preview 与 result 落库前。

// agentHidden 是命中的值被替换后的占位。
const agentHidden = "[已隐藏]"

// agentRedactKeys 是按 JSON 键名的脱敏名单（大小写不敏感）。
var agentRedactKeys = map[string]bool{
	"api_key":            true,
	"apikey":             true,
	"app_secret":         true,
	"secret":             true,
	"password":           true,
	"temporary_password": true,
	"token":              true,
	"access_token":       true,
	"csrf_token":         true,
	"key_mask":           true,
	"secret_mask":        true,
	"smtp":               true, // 整个对象
	"code":               true, // 邀请码（错误信封中的 error.code 例外，见 agentKeyRedactedAt）
	// TL-07（38 文档）：会话凭证与登录态不落工具事件/卡片/证据。
	// JSON 键常见连字符与驼峰变体，一并覆盖。
	"cookie":        true,
	"set_cookie":    true,
	"set-cookie":    true,
	"cookies":       true,
	"session_id":    true,
	"sessionid":     true,
	"session-id":    true,
	"authorization": true,
	"bearer":        true,
	"refresh_token": true,
	"id_token":      true,
}

// agentKeyRedactedAt 判断某个键在当前路径上是否应当整体脱敏。
func agentKeyRedactedAt(key string, path []string) bool {
	lk := strings.ToLower(key)
	if lk == "code" && len(path) > 0 && strings.EqualFold(path[len(path)-1], "error") {
		// 错误信封的 error.code 是错误码，模型需要它区分失败原因。
		return false
	}
	if agentRedactKeys[lk] {
		return true
	}
	return strings.HasSuffix(lk, "_enc")
}

// agentRedactValue 递归脱敏一个已解析的 JSON 值。
func agentRedactValue(v any, secrets []string) any {
	return agentRedactAt(v, secrets, nil)
}

func agentRedactAt(v any, secrets []string, path []string) any {
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			if agentKeyRedactedAt(k, path) {
				out[k] = agentHidden
				continue
			}
			out[k] = agentRedactAt(val, secrets, append(path, k))
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = agentRedactAt(val, secrets, path)
		}
		return out
	case string:
		return agentRedactText(x, secrets)
	default:
		return v
	}
}

// agentRedactText 按值匹配替换本工作区已保存的密钥原文；手机号与登录态赋值掩码（TL-07）。
func agentRedactText(s string, secrets []string) string {
	for _, sec := range secrets {
		if len(sec) >= 8 && strings.Contains(s, sec) {
			s = strings.ReplaceAll(s, sec, agentHidden)
		}
	}
	s = agentCookieValueRe.ReplaceAllString(s, "$1"+agentHidden)
	return agentMaskOutsideUUIDs(s, func(part string) string {
		return agentPhoneRe.ReplaceAllString(part, agentHidden)
	})
}

// agentMaskOutsideUUIDs 仅在 UUID 之外的片段执行替换，避免把 UUID 末段中的连续数字误脱敏。
func agentMaskOutsideUUIDs(s string, transform func(string) string) string {
	locs := agentUUIDRe.FindAllStringIndex(s, -1)
	if len(locs) == 0 {
		return transform(s)
	}
	var b strings.Builder
	last := 0
	for _, loc := range locs {
		b.WriteString(transform(s[last:loc[0]]))
		b.WriteString(s[loc[0]:loc[1]])
		last = loc[1]
	}
	b.WriteString(transform(s[last:]))
	return b.String()
}

// agentRedactJSONBytes 脱敏一段 JSON 文本；解析失败时按纯文本处理。
func agentRedactJSONBytes(raw []byte, secrets []string) []byte {
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return []byte(agentRedactText(string(raw), secrets))
	}
	b, err := json.Marshal(agentRedactValue(v, secrets))
	if err != nil {
		return []byte(agentRedactText(string(raw), secrets))
	}
	return b
}

// agentSecretValues 收集本工作区所有供应商密钥与公众号 AppSecret 的明文，供按值脱敏使用。
// 这些值只在进程内使用，绝不进入模型请求、对话消息、工具结果与日志。
func (s *Server) agentSecretValues(ctx context.Context, wsID uuid.UUID) []string {
	if wsID == uuid.Nil {
		return nil
	}
	var out []string
	rows, err := s.db.Query(ctx, `SELECT api_key_enc FROM model_provider WHERE workspace_id=$1 AND execution_location='server' AND octet_length(api_key_enc)>0`, wsID)
	if err == nil {
		for rows.Next() {
			var enc []byte
			if rows.Scan(&enc) != nil {
				continue
			}
			if plain, err := s.box.Decrypt(enc); err == nil && strings.TrimSpace(plain) != "" {
				out = append(out, strings.TrimSpace(plain))
			}
		}
		rows.Close()
	}
	rows2, err := s.db.Query(ctx, `SELECT c.app_secret_enc FROM wechat_credential c
		JOIN platform_account a ON a.id = c.account_id WHERE a.workspace_id=$1`, wsID)
	if err == nil {
		for rows2.Next() {
			var enc []byte
			if rows2.Scan(&enc) != nil {
				continue
			}
			if plain, err := s.box.Decrypt(enc); err == nil && strings.TrimSpace(plain) != "" {
				out = append(out, strings.TrimSpace(plain))
			}
		}
		rows2.Close()
	}
	return out
}

// agentContainsSecret 判断文本中是否出现疑似密钥或密码（第 9.5 节第 5 项）。
// 用户消息在接收时检查，命中时服务端返回 422 且不保存消息。
func agentContainsSecret(text string, secrets []string) bool {
	for _, sec := range secrets {
		if len(sec) >= 8 && strings.Contains(text, sec) {
			return true
		}
	}
	// Q-16（docs/41）：登录态赋值短值形态（token:/authorization:/sessionid: 等）不适用
	// 16 位阈值（TL-07：登录态值长度不定），入站文本闸与出站脱敏共用同一判定。
	return agentSecretLikePattern(text) || agentCookieValueRe.MatchString(text)
}

// agentSecretKeywordRe 命中「关键词后 20 个字符内出现长度 ≥ 16 的连续字母数字串」。
// Q-12（docs/41）：补中文变体「密匙/密碼/口令」与 passcode/pass phrase——与「密钥/密码」
// 同语义的常见写法不再漏检。
var agentSecretKeywordRe = regexp.MustCompile(
	`(?i)(secret|appsecret|apikey|api\s*key|token|password|pass\s*code|pass\s*phrase|密码|密碼|密钥|密匙|口令)[\s\S]{0,20}?[A-Za-z0-9]{16,}`)

// agentSecretSkRe 命中「sk- 开头、后接 20 个以上字母数字的串」。
var agentSecretSkRe = regexp.MustCompile(`sk-[A-Za-z0-9]{20,}`)

// agentPhoneRe 命中中国大陆手机号（TL-07：手机号不落工具事件/错误/证据）。
// RE2 无环视；用「非 ASCII 字母数字边界 + 手机段 + 非 ASCII 字母数字边界」的字符组等价表达，
// 避免在 UUID/长十六进制标识符等连续字母数字 token 中误伤。
var agentPhoneRe = regexp.MustCompile(`(?:^|[^0-9A-Za-z])(1[3-9]\d{9})(?:[^0-9A-Za-z]|$)`)

// agentUUIDRe 命中标准 UUID（8-4-4-4-12 十六进制）。
var agentUUIDRe = regexp.MustCompile(`(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)

// agentCookieValueRe 命中「cookie/bearer/token 等键词后的短赋值」（TL-07：登录态值长度不定，
// 不适用 16 位阈值）；键词与值之间允许空格/等号/冒号，值最多 64 个非空白字符替换为占位。
var agentCookieValueRe = regexp.MustCompile(
	`(?i)((?:set-?cookie|cookie|session-?id|sessionid|authorization|bearer|token)\s*[=: ]\s*)[^\s;,}]{1,64}`)

func agentSecretLikePattern(text string) bool {
	phoneText := agentUUIDRe.ReplaceAllString(text, " ")
	return agentSecretKeywordRe.MatchString(text) || agentSecretSkRe.MatchString(text) || agentPhoneRe.MatchString(phoneText)
}
