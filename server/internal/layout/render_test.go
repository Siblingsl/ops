package layout

import (
	"strings"
	"testing"
)

func sampleBlocks() []Block {
	return []Block{
		{ID: "b1", Type: BlockHeading, Props: map[string]any{"text": "欢迎标题", "align": "left"}},
		{ID: "b2", Type: BlockParagraph, Props: map[string]any{"text": "正文段落"}},
		{ID: "b3", Type: BlockDivider, Props: map[string]any{}},
		{ID: "b4", Type: BlockImage, Props: map[string]any{"image_url": "", "image_alt": "示意图", "caption": "配图说明"}},
		{ID: "b5", Type: BlockQuote, Props: map[string]any{"text": "引用内容", "caption": "作者"}},
		{ID: "b6", Type: BlockCard, Props: map[string]any{"title": "卡片标题", "body": "卡片正文"}},
		{ID: "b7", Type: BlockCTA, Props: map[string]any{"button_label": "立即查看", "button_url": "https://example.com/cta"}},
		{ID: "b8", Type: BlockQrcode, Props: map[string]any{"qrcode_url": "https://example.com/qr.png", "qrcode_alt": "关注二维码"}},
	}
}

// TestRenderSnapshot 固定输入 → 固定 HTML（快照）。改动渲染口径必须同步更新本金色样本。
func TestRenderSnapshot(t *testing.T) {
	got := Render(sampleBlocks(), DefaultThemeTokens())
	want := `<section style="background:#ffffff;color:#222222;padding:16px;border-radius:10px;box-shadow:0 2px 8px rgba(0, 0, 0, 0.08);font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue','PingFang SC','Microsoft YaHei',sans-serif;max-width:100%;box-sizing:border-box"><h2 style="font-size:22px;color:#1a1a1a;text-align:left;margin:12px 0;line-height:1.4">欢迎标题</h2><p style="font-size:16px;color:#222222;line-height:1.7;margin:12px 0;text-align:left">正文段落</p><hr style="border:none;border-top:1px solid #e5e5e5;margin:24px 0"/><figure style="margin:12px 0;text-align:left"><div style="background:#ffffff;border:1px dashed #e5e5e5;border-radius:10px;padding:16px;color:#777777;font-size:13px">图片占位示意图</div></figure><blockquote style="border-left:3px solid #2f6fed;padding:16px;margin:12px 0;color:#777777;font-size:15px;line-height:1.7">引用内容</blockquote><p style="color:#777777;font-size:13px;margin:0 0 12px 0">— 作者</p><div style="border:1px solid #e5e5e5;border-radius:10px;padding:16px;margin:12px 0;background:#ffffff;box-shadow:0 2px 8px rgba(0, 0, 0, 0.08)"><h3 style="font-size:22px;color:#1a1a1a;margin:0 0 12px 0">卡片标题</h3><p style="font-size:16px;color:#222222;line-height:1.7;margin:0">卡片正文</p></div><div style="text-align:left;margin:12px 0"><a href="https://example.com/cta" style="display:inline-block;background:#2f6fed;color:#ffffff;border-radius:10px;padding:12px 24px;font-size:16px;text-decoration:none">立即查看</a></div><figure style="margin:12px 0;text-align:left"><img src="https://example.com/qr.png" alt="关注二维码" style="max-width:160px;border-radius:10px;display:block;margin:0 auto"/></figure></section>`
	if got != want {
		t.Fatalf("snapshot mismatch:\n got: %s\nwant: %s", got, want)
	}
}

// TestRenderEscapesXSS 用户文本必须转义，禁止输出可执行脚本。
func TestRenderEscapesXSS(t *testing.T) {
	blocks := []Block{
		{ID: "x1", Type: BlockHeading, Props: map[string]any{"text": "<script>alert('x')</script>"}},
		{ID: "x2", Type: BlockQuote, Props: map[string]any{"text": `<img src=x onerror=alert(1)>`}},
	}
	html := Render(blocks, DefaultThemeTokens())
	if strings.Contains(strings.ToLower(html), "<script") {
		t.Fatalf("渲染输出含 script 标签: %s", html)
	}
	if !strings.Contains(html, "&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;") {
		t.Fatalf("script 未被转义: %s", html)
	}
	// img 标签尖括号必须转义；onerror 仅作为纯文本出现在文本节点，不构成可执行属性。
	if strings.Contains(html, "<img") {
		t.Fatalf("img 标签未被转义: %s", html)
	}
	if !strings.Contains(html, "&lt;img src=x onerror=alert(1)&gt;") {
		t.Fatalf("img 标签未被转义: %s", html)
	}
}

// TestRenderRejectsImageURL 非法链接不写入 src，避免注入与占位图绕过。
func TestRenderRejectsImageURL(t *testing.T) {
	blocks := []Block{
		{ID: "u1", Type: BlockImage, Props: map[string]any{"image_url": "javascript:alert(1)", "image_alt": "坏图"}},
		{ID: "u2", Type: BlockQrcode, Props: map[string]any{"qrcode_url": "data:text/html,<script>alert(1)</script>", "qrcode_alt": "坏码"}},
	}
	html := Render(blocks, DefaultThemeTokens())
	if strings.Contains(html, "javascript:alert(1)") {
		t.Fatalf("javascript 链接写入渲染: %s", html)
	}
	if strings.Contains(html, "data:text/html") {
		t.Fatalf("data 链接写入渲染: %s", html)
	}
	if !strings.Contains(html, "图片链接无效坏图") {
		t.Fatalf("非法图片未降级为占位: %s", html)
	}
	if !strings.Contains(html, "二维码占位坏码") {
		t.Fatalf("非法二维码未降级为占位: %s", html)
	}
}

// TestValidateBlocks 重复 id / 非法类型 / 非法链接必须报错。
func TestValidateBlocks(t *testing.T) {
	blocks := []Block{
		{ID: "dup", Type: BlockHeading, Props: map[string]any{"text": "a"}},
		{ID: "dup", Type: BlockParagraph, Props: map[string]any{"text": "b"}},
		{ID: "bad", Type: BlockType("video"), Props: map[string]any{}},
		{ID: "img", Type: BlockImage, Props: map[string]any{"image_url": "ftp://x/y"}},
	}
	errors := ValidateBlocks(blocks)
	if len(errors) == 0 {
		t.Fatal("非法区块必须返回错误")
	}
	joined := strings.Join(errors, "\n")
	for _, want := range []string{"id 重复", "类型非法", "链接必须为 https/http"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("缺少错误 %s: %s", want, joined)
		}
	}
}
