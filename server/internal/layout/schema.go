// Package layout 是 B-12 / D-235 组件化排版模板的服务端模型与渲染引擎。
// 与 shared/layout-template.ts 保持同构：区块类型、主题 Token、校验口径两端一致。
// 渲染输出必须满足：所有样式内联、无 script、用户文本转义防 XSS、图片链接仅 https/http 或占位符。
package layout

import (
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strings"
)

// SchemaVersion 与 shared/layout-template.ts 的 LAYOUT_SCHEMA_VERSION 对齐。
const SchemaVersion = 1

// Platform 模板目标平台。
type Platform string

const (
	PlatformWechatMP Platform = "wechat_mp"
	PlatformXHS      Platform = "xiaohongshu"
)

// ValidPlatform 判断平台是否在允许清单内。
func ValidPlatform(p string) bool {
	return Platform(p) == PlatformWechatMP || Platform(p) == PlatformXHS
}

// BlockType 区块类型枚举。
type BlockType string

const (
	BlockHeading  BlockType = "heading"
	BlockParagraph BlockType = "paragraph"
	BlockQuote    BlockType = "quote"
	BlockImage    BlockType = "image"
	BlockCard     BlockType = "card"
	BlockDivider  BlockType = "divider"
	BlockCTA      BlockType = "cta"
	BlockQrcode   BlockType = "qrcode"
)

// ValidBlockType 判断类型是否在允许清单内。
func ValidBlockType(t string) bool {
	switch BlockType(t) {
	case BlockHeading, BlockParagraph, BlockQuote, BlockImage,
		BlockCard, BlockDivider, BlockCTA, BlockQrcode:
		return true
	}
	return false
}

// Block 单条排版区块；Props 为按类型收敛后的属性映射。
type Block struct {
	ID    string         `json:"id"`
	Type  BlockType      `json:"type"`
	Props map[string]any `json:"props"`
}

// ThemeColors 主题颜色 Token。
type ThemeColors struct {
	Primary    string `json:"primary"`
	Accent     string `json:"accent"`
	Text       string `json:"text"`
	Muted      string `json:"muted"`
	Background string `json:"background"`
	Border     string `json:"border"`
	OnAccent   string `json:"onAccent"`
}

// ThemeFontSize 字号 Token（px）。
type ThemeFontSize struct {
	Heading float64 `json:"heading"`
	Body    float64 `json:"body"`
	Quote   float64 `json:"quote"`
	Cta     float64 `json:"cta"`
}

// ThemeSpacing 间距 Token（px）。
type ThemeSpacing struct {
	Section float64 `json:"section"`
	Block   float64 `json:"block"`
	Padding float64 `json:"padding"`
}

// ThemeTokens 主题 Token 集合：颜色 / 字号 / 间距 / 圆角 / 阴影。
type ThemeTokens struct {
	Colors       ThemeColors  `json:"colors"`
	FontSize     ThemeFontSize `json:"fontSize"`
	Spacing      ThemeSpacing  `json:"spacing"`
	BorderRadius float64      `json:"borderRadius"`
	Shadow       string       `json:"shadow"`
}

// Theme 命名主题（模板可内嵌，也可复用命名主题）。
type Theme struct {
	ID    string      `json:"id,omitempty"`
	Name  string      `json:"name"`
	Tokens ThemeTokens `json:"tokens"`
}

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$`)

func asString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func asNumber(v any, fallback float64) float64 {
	switch n := v.(type) {
	case float64:
		if math.IsNaN(n) {
			return fallback
		}
		return n
	case int:
		return float64(n)
	case int64:
		return float64(n)
	}
	return fallback
}

func clampSize(v any, fallback, min, max float64) float64 {
	n := asNumber(v, fallback)
	if n < min {
		return min
	}
	if n > max {
		return max
	}
	return n
}

// DefaultThemeTokens 返回内置默认主题 Token。
func DefaultThemeTokens() ThemeTokens {
	return ThemeTokens{
		Colors: ThemeColors{
			Primary:    "#1a1a1a",
			Accent:     "#2f6fed",
			Text:       "#222222",
			Muted:      "#777777",
			Background: "#ffffff",
			Border:     "#e5e5e5",
			OnAccent:   "#ffffff",
		},
		FontSize: ThemeFontSize{Heading: 22, Body: 16, Quote: 15, Cta: 16},
		Spacing:  ThemeSpacing{Section: 24, Block: 12, Padding: 16},
		BorderRadius: 10,
		Shadow:    "0 2px 8px rgba(0, 0, 0, 0.08)",
	}
}

// IsAllowedImageURL 仅放行 https/http；空串视为占位符。
// 禁止 data: / javascript: / 相对路径。
func IsAllowedImageURL(raw string) bool {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return true
	}
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http"
}

// ValidateThemeTokens 校验主题 Token；返回错误信息列表（空 = 通过）。
func ValidateThemeTokens(t ThemeTokens) []string {
	var errors []string
	colorKeys := map[string]string{
		"primary": t.Colors.Primary, "accent": t.Colors.Accent, "text": t.Colors.Text,
		"muted": t.Colors.Muted, "background": t.Colors.Background, "border": t.Colors.Border,
		"onAccent": t.Colors.OnAccent,
	}
	for key, value := range colorKeys {
		if !hexColor.MatchString(value) {
			errors = append(errors, fmt.Sprintf("theme.tokens.colors.%s 必须为合法十六进制颜色", key))
		}
	}
	if t.BorderRadius < 0 {
		errors = append(errors, "theme.tokens.borderRadius 必须为非负数字")
	}
	if strings.TrimSpace(t.Shadow) == "" {
		errors = append(errors, "theme.tokens.shadow 不能为空")
	}
	return errors
}

// ValidateBlocks 校验区块序列；返回错误信息列表（空 = 通过）。
func ValidateBlocks(blocks []Block) []string {
	var errors []string
	seen := map[string]bool{}
	for index, block := range blocks {
		if !ValidBlockType(string(block.Type)) {
			errors = append(errors, fmt.Sprintf("blocks[%d] 类型非法：%s", index, block.Type))
			continue
		}
		if block.ID == "" {
			errors = append(errors, fmt.Sprintf("blocks[%d] 缺少 id", index))
		} else if seen[block.ID] {
			errors = append(errors, fmt.Sprintf("blocks[%d] id 重复：%s", index, block.ID))
		} else {
			seen[block.ID] = true
		}
		switch block.Type {
		case BlockImage:
			if url := asString(block.Props["image_url"]); !IsAllowedImageURL(url) {
				errors = append(errors, fmt.Sprintf("blocks[%d] 链接必须为 https/http 或占位符", index))
			}
		case BlockQrcode:
			if url := asString(block.Props["qrcode_url"]); !IsAllowedImageURL(url) {
				errors = append(errors, fmt.Sprintf("blocks[%d] 链接必须为 https/http 或占位符", index))
			}
		}
	}
	return errors
}

// ValidateTemplate 聚合区块与主题校验；schema_version 由调用方对照 SchemaVersion。
func ValidateTemplate(blocks []Block, theme Theme) []string {
	return append(ValidateBlocks(blocks), ValidateThemeTokens(theme.Tokens)...)
}
