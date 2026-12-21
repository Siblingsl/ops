package crawl

import (
	"strings"
	"testing"
)

// UA-01-1 夹具 1：标准 Atom，正文在 <content type="html">（旧实现只读 <summary>，会丢正文）。
func TestFeedAtomContentExtracted(t *testing.T) {
	body := `<feed xmlns="http://www.w3.org/2005/Atom">
<entry><title>Atom 标题</title><link rel="alternate" href="/atom-a"/>
<content type="html"><p>正文 <b>加粗</b> 与 &amp; 符号片段</p></content></entry>
</feed>`
	items, err := ParseRSS([]byte(body), "https://example.com/feed")
	if err != nil || len(items) != 1 {
		t.Fatalf("atom parse %v %v", items, err)
	}
	want := "正文 加粗 与 & 符号片段"
	if items[0].Summary != want {
		t.Fatalf("atom content = %q, want %q", items[0].Summary, want)
	}
	if items[0].URL != "https://example.com/atom-a" {
		t.Fatalf("atom link = %q", items[0].URL)
	}
	if strings.ContainsAny(items[0].Summary, "<>") {
		t.Fatalf("atom body still carries markup: %q", items[0].Summary)
	}
}

// UA-01-1 夹具 2：RSS2，正文在 <description>（兼容旧字段行为不回归）。
func TestFeedRSS2DescriptionExtracted(t *testing.T) {
	body := `<rss><channel>
<item><title>RSS 标题</title><link>/rss-a</link><description>&lt;b&gt;摘要正文&lt;/b&gt; 换行  与  重复空格</description></item>
</channel></rss>`
	items, err := ParseRSS([]byte(body), "https://example.com/feed")
	if err != nil || len(items) != 1 {
		t.Fatalf("rss2 parse %v %v", items, err)
	}
	want := "摘要正文 换行 与 重复空格"
	if items[0].Summary != want {
		t.Fatalf("rss2 description = %q, want %q", items[0].Summary, want)
	}
	if items[0].URL != "https://example.com/rss-a" {
		t.Fatalf("rss2 link = %q", items[0].URL)
	}
}

// UA-01-1 夹具 3：RSS2 content:encoded，含 CDATA 包裹与 HTML；优先级高于 description。
func TestFeedRSSEncodedTakesPriority(t *testing.T) {
	body := `<rss><channel>
<item><title>编码正文标题</title><link>/enc-a</link>
<description>这是兜底摘要，不应被采用</description>
<content:encoded><![CDATA[<div><p>CDATA 内正文 &amp; 转义符</p></div>]]></content:encoded>
</item>
</channel></rss>`
	items, err := ParseRSS([]byte(body), "https://example.com/feed")
	if err != nil || len(items) != 1 {
		t.Fatalf("encoded parse %v %v", items, err)
	}
	want := "CDATA 内正文 & 转义符"
	if items[0].Summary != want {
		t.Fatalf("encoded body = %q, want %q", items[0].Summary, want)
	}
	if strings.Contains(items[0].Summary, "兜底摘要") {
		t.Fatalf("description fallback leaked: %q", items[0].Summary)
	}
}

// UA-01-1 夹具 4：空正文 + 坏 XML 条目。空正文不计错误只记 body_missing；坏条目不影响已解析条目。
func TestFeedEmptyBodyAndBadEntrySurvives(t *testing.T) {
	body := `<rss><channel>
<item><title>正常条目</title><link>/ok</link><description>可读正文 A</description></item>
<item><title>无正文条目</title><link>/empty</link></item>
<item><title>坏条目</title><link>/bad</link><description><unclosed markup></item>
</channel></rss>`
	res := parseFeed([]byte(body), "https://example.com/feed")
	if res.Err != nil {
		t.Fatalf("feed with bad entry must not hard-fail: %v", res.Err)
	}
	if len(res.Items) < 2 {
		t.Fatalf("items = %d, want at least 2 parsed entries: %+v", len(res.Items), res.Items)
	}
	if res.BodyMissing != 1 {
		t.Fatalf("body_missing = %d, want 1", res.BodyMissing)
	}
	if res.Items[0].Summary != "可读正文 A" {
		t.Fatalf("first body = %q", res.Items[0].Summary)
	}
	if res.Items[1].Summary != "" {
		t.Fatalf("empty body entry summary = %q, want empty", res.Items[1].Summary)
	}
}

// 兼容断言：Atom 无 <content> 时回退 <summary>；RSS2 无 encoded/content 时用 description（旧行为锁定）。
func TestFeedLegacyFieldsStillHonored(t *testing.T) {
	atom := `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>仅摘要</title><link rel="alternate" href="/s"/><summary>摘要文本</summary></entry></feed>`
	items, err := ParseRSS([]byte(atom), "https://example.com/feed")
	if err != nil || len(items) != 1 || items[0].Summary != "摘要文本" {
		t.Fatalf("atom summary fallback %v %v", items, err)
	}
	rss := `<rss><channel><item><title>仅描述</title><link>/d</link><description>描述文本</description></item></channel></rss>`
	items, err = ParseRSS([]byte(rss), "https://example.com/feed")
	if err != nil || len(items) != 1 || items[0].Summary != "描述文本" {
		t.Fatalf("rss description fallback %v %v", items, err)
	}
}

// 正文抽取单元：CDATA 剥离、标签去除、实体解码、空白折叠与限长。
func TestCleanFeedBody(t *testing.T) {
	cases := map[string]string{
		`<![CDATA[<p>Hello &amp; <b>World</b></p>]]>`: "Hello & World",
		"  多个   空格\n\t换行  ":                           "多个 空格 换行",
		"&lt;tag&gt; 文本":                              "文本",
	}
	for in, want := range cases {
		if got := cleanFeedBody(in); got != want {
			t.Fatalf("cleanFeedBody(%q) = %q, want %q", in, got, want)
		}
	}
	long := strings.Repeat("字", 600)
	if got := cut(cleanFeedBody(long), 500); len([]rune(got)) != 500 {
		t.Fatalf("cut length = %d", len([]rune(got)))
	}
}
