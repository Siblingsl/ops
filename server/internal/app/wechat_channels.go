// C-05（UC-05-2/3，docs/44 §4.1）：微信视频号服务端校验与拒绝点发布兜底。
//
// 红线：OPS 只允许填写内容并保存草稿；任何直接提交意图在服务端第三层返回
// 409 direct_submit_not_supported。本文件不写平台、不批量执行、不提供“全部发表”入口。
//
// 短标题规格：6–16 字；雷区——中文标点、emoji/特殊符号、未闭合括号、首尾标点或空白。
// 双封面规格：3:4 竖版封面（cover_portrait）与 16:9 横版封面（cover_landscape），
// 字段口径复用 D-01 work_media_asset（role/width/height）。

package app

import (
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// ChannelsFieldError 是单字段校验失败描述，供 422 validationFields 与单测读取。
type ChannelsFieldError struct {
	Field   string `json:"field"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// 短标题允许的字符范围之外：中文标点（含全角括号/引号/顿号/省略号/破折号）、
// emoji 与其它装饰符号一律拒绝。
var channelsForbiddenPunctuation = map[rune]bool{
	'，': true, '。': true, '！': true, '？': true, '；': true, '：': true, '、': true,
	'“': true, '”': true, '‘': true, '’': true, '（': true, '）': true,
	'《': true, '》': true, '〈': true, '〉': true, '【': true, '】': true,
	'「': true, '」': true, '『': true, '』': true, '…': true, '—': true,
	'·': true, '～': true,
}

func channelsIsEmojiOrSymbol(r rune) bool {
	switch {
	case r >= 0x1F000 && r <= 0x1FAFF: // emoji 主区块与补充区块
		return true
	case r >= 0x2600 && r <= 0x27BF: // 杂项符号 / 装饰符号
		return true
	case r == 0xFE0F || r == 0x200D || r == 0x20E3: // 变体选择符 / ZWJ / 组合键帽
		return true
	case r >= 0x2190 && r <= 0x21FF: // 箭头符号按装饰符号处理，不进短标题
		return true
	}
	return false
}

// 括号配平检查：成对括号数量必须相等。
var channelsBracketPairs = []struct{ open, close rune }{
	{'(', ')'}, {'（', '）'}, {'[', ']'}, {'【', '】'}, {'《', '》'}, {'「', '」'}, {'『', '』'},
}

// ValidateChannelsShortTitle 校验视频号短标题。返回空切片表示通过。
func ValidateChannelsShortTitle(title string) []ChannelsFieldError {
	errs := []ChannelsFieldError{}
	add := func(code, msg string) {
		errs = append(errs, ChannelsFieldError{Field: "short_title", Code: code, Message: msg})
	}

	trimmed := strings.TrimSpace(title)
	runes := []rune(trimmed)
	if len(runes) < 6 {
		add("short_title_too_short", "短标题至少 6 个字")
	}
	if len(runes) > 16 {
		add("short_title_too_long", "短标题不能超过 16 个字")
	}
	if trimmed == "" {
		return errs
	}

	// 首尾标点/空白：trim 已去首尾空白，这里再拦首尾标点。
	first, _ := utf8.DecodeRuneInString(trimmed)
	last, _ := utf8.DecodeLastRuneInString(trimmed)
	if channelsForbiddenPunctuation[first] || channelsIsEmojiOrSymbol(first) {
		add("short_title_leading_punct", "短标题不能以标点或符号开头")
	}
	if channelsForbiddenPunctuation[last] || channelsIsEmojiOrSymbol(last) {
		add("short_title_trailing_punct", "短标题不能以标点或符号结尾")
	}

	for _, r := range runes {
		if channelsForbiddenPunctuation[r] {
			add("short_title_forbidden_punct", "短标题不允许使用中文标点")
			break
		}
		if channelsIsEmojiOrSymbol(r) {
			add("short_title_forbidden_symbol", "短标题不允许使用 emoji 或装饰符号")
			break
		}
	}

	// 括号配平：任一组成对数量不等即未闭合。
	for _, pair := range channelsBracketPairs {
		openCount := strings.Count(trimmed, string(pair.open))
		closeCount := strings.Count(trimmed, string(pair.close))
		if openCount != closeCount {
			add("short_title_unbalanced_bracket", "短标题括号未闭合")
			break
		}
	}

	return errs
}

// 封面宽高比与容差。3:4 ≈ 0.75；16:9 ≈ 1.7778；容差 ±0.05。
const (
	channelsPortraitRatio  = 3.0 / 4.0
	channelsLandscapeRatio = 16.0 / 9.0
	channelsCoverRatioTol  = 0.05
)

// ValidateChannelsCover 校验单张封面的角色与宽高比。返回 nil 表示通过。
func ValidateChannelsCover(role string, width, height int) *ChannelsFieldError {
	field := role
	if width <= 0 || height <= 0 {
		return &ChannelsFieldError{Field: field, Code: "cover_dimensions_invalid", Message: "封面宽高必须为正数"}
	}
	var expected float64
	switch role {
	case "cover_portrait":
		expected = channelsPortraitRatio
	case "cover_landscape":
		expected = channelsLandscapeRatio
	default:
		return &ChannelsFieldError{Field: field, Code: "cover_role_invalid", Message: "封面角色必须为 cover_portrait 或 cover_landscape"}
	}
	ratio := float64(width) / float64(height)
	diff := ratio - expected
	if diff < 0 {
		diff = -diff
	}
	if diff > channelsCoverRatioTol {
		return &ChannelsFieldError{Field: field, Code: "cover_ratio_mismatch", Message: "封面宽高比不符合规格（3:4 竖版 / 16:9 横版）"}
	}
	return nil
}

// channelsCoerceInt 兼容 JSON 数字（float64）与 Go 字面量（int/int64）两种形态。
func channelsCoerceInt(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	}
	return 0
}

// channelsManifestCover 对齐 D-01 work_media_asset 的封面字段口径。
type channelsManifestCover struct {
	Role   string `json:"role"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// ValidateChannelsManifest 校验视频号发布 manifest：短标题 + 双封面（3:4 与 16:9）。
// manifest 为 nil 或空时只返回封面缺失错误，不越界访问。
func ValidateChannelsManifest(manifest map[string]any) []ChannelsFieldError {
	errs := []ChannelsFieldError{}
	if manifest == nil {
		return append(errs, ChannelsFieldError{Field: "manifest", Code: "manifest_missing", Message: "发布 manifest 不能为空"})
	}

	// 短标题：兼容 fields.title 与 fields.short_title 两种落点。
	title := ""
	if fields, ok := manifest["fields"].(map[string]any); ok {
		if v, ok := fields["title"].(string); ok {
			title = v
		} else if v, ok := fields["short_title"].(string); ok {
			title = v
		}
	}
	if v, ok := manifest["short_title"].(string); ok && title == "" {
		title = v
	}
	errs = append(errs, ValidateChannelsShortTitle(title)...)

	// 双封面：优先 assets 数组（D-01 口径），其次 covers 数组。
	covers := []channelsManifestCover{}
	collect := func(raw any) {
		items, ok := raw.([]any)
		if !ok {
			return
		}
		for _, item := range items {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			role, _ := m["role"].(string)
			covers = append(covers, channelsManifestCover{Role: role, Width: channelsCoerceInt(m["width"]), Height: channelsCoerceInt(m["height"])})
		}
	}
	collect(manifest["assets"])
	if len(covers) == 0 {
		collect(manifest["covers"])
	}

	seenPortrait, seenLandscape := false, false
	for _, cover := range covers {
		if coverErr := ValidateChannelsCover(cover.Role, cover.Width, cover.Height); coverErr != nil {
			errs = append(errs, *coverErr)
		}
		if cover.Role == "cover_portrait" {
			seenPortrait = true
		}
		if cover.Role == "cover_landscape" {
			seenLandscape = true
		}
	}
	if !seenPortrait {
		errs = append(errs, ChannelsFieldError{Field: "cover_portrait", Code: "cover_portrait_missing", Message: "缺少 3:4 竖版封面"})
	}
	if !seenLandscape {
		errs = append(errs, ChannelsFieldError{Field: "cover_landscape", Code: "cover_landscape_missing", Message: "缺少 16:9 横版封面"})
	}
	return errs
}

// ChannelsSubmitNotSupported 是服务端第三层拒绝点发布的统一错误工厂（409）。
func ChannelsSubmitNotSupported() *APIError {
	return apiErr(http.StatusConflict, "direct_submit_not_supported",
		"视频号不允许由 OPS 直接点击发布；请保存草稿后由用户在视频号草稿箱人工发布")
}

// registerWechatChannelsRoutes 注册 C-05 视频号生态绑定路由。
// 由 UINT-W4 在 server.go 鉴权分组内挂载；本工单不修改 server.go。
// 路由仅限只读聚合与绑定关系管理，不含任何提交/批量/定时动作。
func registerWechatChannelsRoutes(r chi.Router, s *Server) {
	r.Get("/workspaces/ecosystem-links", s.h(s.listEcosystemLinks))
	r.Post("/workspaces/ecosystem-links", s.h(s.createEcosystemLink))
	r.Get("/workspaces/ecosystem-links/attribution", s.h(s.listEcosystemAttribution))
	r.Delete("/workspaces/ecosystem-links/{id}", s.h(s.deleteEcosystemLink))
}

// ecosystemLinkInput 是 POST /workspaces/ecosystem-links 的请求体。
type ecosystemLinkInput struct {
	WechatMPAccountID *uuid.UUID `json:"wechat_mp_account_id"`
	ChannelsAccountID *uuid.UUID `json:"channels_account_id"`
	ExtensionLink     *string    `json:"extension_link"`
}

// validEcosystemExtensionLink 校验可选的公众号文章扩展链接：必须是 https 且落在微信官方域名。
func validEcosystemExtensionLink(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", true
	}
	if len(trimmed) > 512 {
		return "", false
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return "", false
	}
	host := strings.ToLower(u.Hostname())
	if host != "mp.weixin.qq.com" && host != "weixin.qq.com" && !strings.HasSuffix(host, ".weixin.qq.com") {
		return "", false
	}
	return trimmed, true
}
