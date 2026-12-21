package layout

import (
	"fmt"
	"html"
	"strings"
)

// Render 把区块序列按主题 Token 渲染为公众号兼容的内联 HTML。
// 约束：所有样式内联；不输出 script；用户文本统一转义；图片/二维码链接仅放行 https/http 或占位符。
// 卡片区块渲染为样式化内联卡片（标题 + 正文）；小红书卡片 PNG 管线复用不在本包内实现。
func Render(blocks []Block, theme ThemeTokens) string {
	var sb strings.Builder
	t := theme
	if t == (ThemeTokens{}) {
		t = DefaultThemeTokens()
	}
	sb.WriteString(fmt.Sprintf(
		`<section style="background:%s;color:%s;padding:%gpx;border-radius:%gpx;box-shadow:%s;font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue','PingFang SC','Microsoft YaHei',sans-serif;max-width:100%%;box-sizing:border-box">`,
		t.Colors.Background, t.Colors.Text, t.Spacing.Padding, t.BorderRadius, t.Shadow))
	for _, block := range blocks {
		sb.WriteString(renderBlock(block, t))
	}
	sb.WriteString(`</section>`)
	return sb.String()
}

func esc(v string) string {
	return html.EscapeString(v)
}

func alignOf(props map[string]any) string {
	switch asString(props["align"]) {
	case "center", "right":
		return asString(props["align"])
	}
	return "left"
}

func renderBlock(block Block, t ThemeTokens) string {
	switch block.Type {
	case BlockHeading:
		text := asString(block.Props["text"])
		return fmt.Sprintf(
			`<h2 style="font-size:%gpx;color:%s;text-align:%s;margin:%gpx 0;line-height:1.4">%s</h2>`,
			t.FontSize.Heading, t.Colors.Primary, alignOf(block.Props), t.Spacing.Block, esc(text))
	case BlockParagraph:
		text := asString(block.Props["text"])
		return fmt.Sprintf(
			`<p style="font-size:%gpx;color:%s;line-height:1.7;margin:%gpx 0;text-align:%s">%s</p>`,
			t.FontSize.Body, t.Colors.Text, t.Spacing.Block, alignOf(block.Props), esc(text))
	case BlockQuote:
		text := asString(block.Props["text"])
		caption := asString(block.Props["caption"])
		out := fmt.Sprintf(
			`<blockquote style="border-left:3px solid %s;padding:%gpx;margin:%gpx 0;color:%s;font-size:%gpx;line-height:1.7">%s</blockquote>`,
			t.Colors.Accent, t.Spacing.Padding, t.Spacing.Block, t.Colors.Muted, t.FontSize.Quote, esc(text))
		if caption != "" {
			out += fmt.Sprintf(
				`<p style="color:%s;font-size:13px;margin:0 0 %gpx 0">— %s</p>`,
				t.Colors.Muted, t.Spacing.Block, esc(caption))
		}
		return out
	case BlockImage:
		return renderImage(block, t)
	case BlockCard:
		title := asString(block.Props["title"])
		body := asString(block.Props["body"])
		return fmt.Sprintf(
			`<div style="border:1px solid %s;border-radius:%gpx;padding:%gpx;margin:%gpx 0;background:%s;box-shadow:%s"><h3 style="font-size:%gpx;color:%s;margin:0 0 %gpx 0">%s</h3><p style="font-size:%gpx;color:%s;line-height:1.7;margin:0">%s</p></div>`,
			t.Colors.Border, t.BorderRadius, t.Spacing.Padding, t.Spacing.Block, t.Colors.Background, t.Shadow,
			t.FontSize.Heading, t.Colors.Primary, t.Spacing.Block, esc(title),
			t.FontSize.Body, t.Colors.Text, esc(body))
	case BlockDivider:
		return fmt.Sprintf(
			`<hr style="border:none;border-top:1px solid %s;margin:%gpx 0"/>`,
			t.Colors.Border, t.Spacing.Section)
	case BlockCTA:
		return renderCTA(block, t)
	case BlockQrcode:
		return renderQrcode(block, t)
	}
	return ""
}

func renderImage(block Block, t ThemeTokens) string {
	url := strings.TrimSpace(asString(block.Props["image_url"]))
	alt := asString(block.Props["image_alt"])
	caption := asString(block.Props["caption"])
	if url == "" {
		return fmt.Sprintf(
			`<figure style="margin:%gpx 0;text-align:%s"><div style="background:%s;border:1px dashed %s;border-radius:%gpx;padding:%gpx;color:%s;font-size:13px">图片占位%s</div></figure>`,
			t.Spacing.Block, alignOf(block.Props), t.Colors.Background, t.Colors.Border, t.BorderRadius, t.Spacing.Padding, t.Colors.Muted, esc(alt))
	}
	if !IsAllowedImageURL(url) {
		// 非法链接不写入 src，避免脚本注入；保留 alt 提示。
		return fmt.Sprintf(
			`<figure style="margin:%gpx 0;text-align:%s"><div style="background:%s;border:1px dashed %s;border-radius:%gpx;padding:%gpx;color:%s;font-size:13px">图片链接无效%s</div></figure>`,
			t.Spacing.Block, alignOf(block.Props), t.Colors.Background, t.Colors.Border, t.BorderRadius, t.Spacing.Padding, t.Colors.Muted, esc(alt))
	}
	out := fmt.Sprintf(
		`<figure style="margin:%gpx 0;text-align:%s"><img src="%s" alt="%s" style="max-width:100%%;border-radius:%gpx;display:block;margin:0 auto"/></figure>`,
		t.Spacing.Block, alignOf(block.Props), esc(url), esc(alt), t.BorderRadius)
	if caption != "" {
		out += fmt.Sprintf(
			`<figcaption style="color:%s;font-size:13px;margin-top:6px;text-align:%s">%s</figcaption>`,
			t.Colors.Muted, alignOf(block.Props), esc(caption))
	}
	return out
}

func renderCTA(block Block, t ThemeTokens) string {
	label := asString(block.Props["button_label"])
	url := strings.TrimSpace(asString(block.Props["button_url"]))
	if label == "" {
		label = "查看详情"
	}
	if !IsAllowedImageURL(url) || url == "" {
		// 非法/空链接不输出 href，按钮不可跳转，避免注入。
		return fmt.Sprintf(
			`<div style="text-align:%s;margin:%gpx 0"><span style="display:inline-block;background:%s;color:%s;border-radius:%gpx;padding:12px 24px;font-size:%gpx">%s</span></div>`,
			alignOf(block.Props), t.Spacing.Block, t.Colors.Accent, t.Colors.OnAccent, t.BorderRadius, t.FontSize.Cta, esc(label))
	}
	return fmt.Sprintf(
		`<div style="text-align:%s;margin:%gpx 0"><a href="%s" style="display:inline-block;background:%s;color:%s;border-radius:%gpx;padding:12px 24px;font-size:%gpx;text-decoration:none">%s</a></div>`,
		alignOf(block.Props), t.Spacing.Block, esc(url), t.Colors.Accent, t.Colors.OnAccent, t.BorderRadius, t.FontSize.Cta, esc(label))
}

func renderQrcode(block Block, t ThemeTokens) string {
	url := strings.TrimSpace(asString(block.Props["qrcode_url"]))
	alt := asString(block.Props["qrcode_alt"])
	if !IsAllowedImageURL(url) || url == "" {
		return fmt.Sprintf(
			`<figure style="margin:%gpx 0;text-align:%s"><div style="background:%s;border:1px dashed %s;border-radius:%gpx;padding:%gpx;color:%s;font-size:13px">二维码占位%s</div></figure>`,
			t.Spacing.Block, alignOf(block.Props), t.Colors.Background, t.Colors.Border, t.BorderRadius, t.Spacing.Padding, t.Colors.Muted, esc(alt))
	}
	return fmt.Sprintf(
		`<figure style="margin:%gpx 0;text-align:%s"><img src="%s" alt="%s" style="max-width:160px;border-radius:%gpx;display:block;margin:0 auto"/></figure>`,
		t.Spacing.Block, alignOf(block.Props), esc(url), esc(alt), t.BorderRadius)
}
