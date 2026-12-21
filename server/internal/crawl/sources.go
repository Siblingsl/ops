package crawl

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strings"
)

type Item struct {
	Title    string `json:"title"`
	URL      string `json:"url"`
	Rank     int    `json:"rank"`
	Heat     string `json:"heat"`
	Category string `json:"category"`
	Summary  string `json:"summary"`
}
type HotSource interface {
	Key() string
	Kind() string
	Fetch(context.Context, Limits) ([]Item, Outcome, error)
}
type Adapter struct {
	Client *Client
	Source Source
}

func (a Adapter) Key() string  { return a.Source.Key }
func (a Adapter) Kind() string { return a.Source.Kind }
func (a Adapter) Fetch(ctx context.Context, l Limits) ([]Item, Outcome, error) {
	var clean []Item
	var bodyMissing int
	_, out, err := a.Client.ReadValidated(ctx, a.Source, l, func(b []byte) error {
		var res FeedParseResult
		switch {
		case a.Source.Kind == "rss":
			res = parseFeed(b, a.Source.URL)
		case a.Source.Key == "baidu":
			items, e := ParseBaidu(b)
			res = FeedParseResult{Items: items, Err: e}
		case a.Source.Key == "toutiao":
			items, e := ParseToutiao(b)
			res = FeedParseResult{Items: items, Err: e}
		case a.Source.Kind == "aggregator":
			var items []Item
			e := json.Unmarshal(b, &items)
			res = FeedParseResult{Items: items, Err: e}
		default:
			res = FeedParseResult{Err: errors.New("未知榜单来源")}
		}
		if res.Err != nil {
			return res.Err
		}
		clean = []Item{}
		seen := map[string]bool{}
		for _, item := range res.Items {
			item.Title = strings.TrimSpace(item.Title)
			u, e := url.Parse(item.URL)
			if e != nil || u.Host == "" || u.User != nil || u.Scheme != "https" && u.Scheme != "http" || item.Title == "" || seen[item.Title+item.URL] {
				continue
			}
			seen[item.Title+item.URL] = true
			item.Title = cut(item.Title, 200)
			item.Summary = cut(plain(item.Summary), 500)
			clean = append(clean, item)
			if len(clean) >= l.MaxItems {
				break
			}
		}
		bodyMissing = res.BodyMissing
		if len(clean) == 0 {
			return errors.New("订阅源未返回有效标题和链接：可能已改版、需要登录或暂时不可用，请稍后重试或更换来源")
		}
		return nil
	})
	out.BodyMissing = bodyMissing
	return clean, out, err
}
func cut(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

var tags = regexp.MustCompile(`<[^>]*>`)

func plain(s string) string {
	return strings.TrimSpace(html.UnescapeString(tags.ReplaceAllString(s, " ")))
}

func ParseBaidu(b []byte) ([]Item, error) {
	// Baidu embeds its public board payload in an s-data HTML comment.
	re := regexp.MustCompile(`(?s)<!--\s*s-data:(.*?)-->`)
	for _, m := range re.FindAllSubmatch(b, -1) {
		var root any
		if json.Unmarshal(m[1], &root) == nil {
			items := jsonBoard(root, "baidu")
			if len(items) > 0 {
				return items, nil
			}
		}
	}
	var root any
	if err := json.Unmarshal(b, &root); err == nil {
		return jsonBoard(root, "baidu"), nil
	}
	return nil, errors.New("百度榜单数据结构已变化")
}
func ParseToutiao(b []byte) ([]Item, error) {
	var root any
	if err := json.Unmarshal(b, &root); err != nil {
		return nil, errors.New("头条榜单不是有效 JSON")
	}
	items := jsonBoard(root, "toutiao")
	if len(items) == 0 {
		return nil, errors.New("头条榜单数据结构已变化")
	}
	return items, nil
}
func jsonBoard(root any, key string) []Item {
	out := []Item{}
	var visit func(any)
	visit = func(v any) {
		switch x := v.(type) {
		case []any:
			for _, a := range x {
				visit(a)
			}
		case map[string]any:
			title, link, heat := "", "", ""
			if key == "baidu" {
				title, _ = x["query"].(string)
				link, _ = x["rawUrl"].(string)
				if link == "" {
					link, _ = x["url"].(string)
				}
				if h, ok := x["hotScore"]; ok {
					heat = fmt.Sprint(h)
				}
			} else {
				title, _ = x["Title"].(string)
				link, _ = x["Url"].(string)
				if h, ok := x["HotValue"]; ok {
					heat = fmt.Sprint(h)
				}
			}
			if title != "" && link != "" {
				out = append(out, Item{Title: title, URL: link, Rank: len(out) + 1, Heat: heat})
				return
			}
			// Keep traversal order deterministic: only known public board container fields.
			for _, k := range []string{"data", "cards", "content", "component", "list", "items"} {
				if value, ok := x[k]; ok {
					visit(value)
				}
			}
		}
	}
	visit(root)
	return out
}

// FeedParseResult 是一份 RSS / Atom 订阅的解析结果。BodyMissing 统计正文抽取为空的条目数；
// 空正文不视为解析错误，仅在计数中留痕。
type FeedParseResult struct {
	Items       []Item
	BodyMissing int
	Err         error
}

// innerText 承载条目正文族元素的内层 XML 原文（,innerxml 不能与元素名同写，故用包装结构），
// 再统一去标签、解码实体，避免内嵌子元素文本被字符串字段丢弃。
type innerText struct {
	Inner string `xml:",innerxml"`
}

// rssEntry 对应 RSS2 <item>：link 为文本节点；content:encoded / media:description
// 按 XML 本地名 encoded / description 读取。
type rssEntry struct {
	Title       string    `xml:"title"`
	Link        string    `xml:"link"`
	Description innerText `xml:"description"`
	Summary     innerText `xml:"summary"`
	Content     innerText `xml:"content"`
	Encoded     innerText `xml:"encoded"`
}
type atomEntry struct {
	Title   string     `xml:"title"`
	Links   []atomLink `xml:"link"`
	Summary innerText  `xml:"summary"`
	Content innerText  `xml:"content"`
}
type atomLink struct {
	Href string `xml:"href,attr"`
	Rel  string `xml:"rel,attr"`
}

// ParseRSS 解析 RSS2 / Atom 订阅；保留旧签名供既有调用与兼容测试使用。
func ParseRSS(b []byte, base string) ([]Item, error) {
	res := parseFeed(b, base)
	if res.Err != nil {
		return nil, res.Err
	}
	return res.Items, nil
}

// parseFeed 宽容解析整份订阅：条目级字段解析失败只影响该条目，已解析出的其余条目不丢弃；
// 一份订阅连一条有效条目都没有时才返回解析错误。
func parseFeed(b []byte, base string) FeedParseResult {
	res := FeedParseResult{Items: []Item{}}
	var rss struct {
		Channel struct {
			Items []rssEntry `xml:"item"`
		} `xml:"channel"`
	}
	if err := xml.Unmarshal(b, &rss); err == nil || len(rss.Channel.Items) > 0 {
		for _, e := range rss.Channel.Items {
			res.Items = append(res.Items, rssFeedItem(e, base, len(res.Items)+1, &res.BodyMissing))
		}
	}
	if len(res.Items) == 0 {
		var atom struct {
			Entries []atomEntry `xml:"entry"`
		}
		if err := xml.Unmarshal(b, &atom); err == nil || len(atom.Entries) > 0 {
			for _, e := range atom.Entries {
				res.Items = append(res.Items, atomFeedItem(e, base, len(res.Items)+1, &res.BodyMissing))
			}
		}
	}
	if len(res.Items) == 0 {
		res.Err = errors.New("无效 RSS / Atom：未解析到条目，请确认地址为公开订阅源或稍后重试")
	}
	return res
}

func rssFeedItem(e rssEntry, base string, rank int, missing *int) Item {
	body := extractFeedBody(e.Encoded.Inner, e.Content.Inner, e.Summary.Inner, e.Description.Inner)
	if body == "" {
		*missing++
	}
	return Item{Title: strings.TrimSpace(e.Title), URL: absolute(base, strings.TrimSpace(e.Link)), Rank: rank, Summary: body}
}

func atomFeedItem(e atomEntry, base string, rank int, missing *int) Item {
	link := ""
	for _, l := range e.Links {
		if l.Rel == "" || l.Rel == "alternate" {
			link = strings.TrimSpace(l.Href)
			break
		}
	}
	body := extractFeedBody(e.Content.Inner, e.Summary.Inner)
	if body == "" {
		*missing++
	}
	return Item{Title: strings.TrimSpace(e.Title), URL: absolute(base, link), Rank: rank, Summary: body}
}

// extractFeedBody 按优先级取条目正文：content:encoded → Atom content → summary → description
// （media:description 按 description 本地名归入末位兜底）。
func extractFeedBody(fields ...string) string {
	for _, f := range fields {
		if body := cleanFeedBody(f); body != "" {
			return body
		}
	}
	return ""
}

// cleanFeedBody 去除 CDATA 包裹、转义实体与 HTML 标签，归一化空白并折叠重复片段。
func cleanFeedBody(s string) string {
	s = stripCDATA(s)
	s = html.UnescapeString(s)
	s = tags.ReplaceAllString(s, " ")
	s = strings.Join(strings.Fields(s), " ")
	return strings.TrimSpace(s)
}

// stripCDATA 剥离 <![CDATA[ ... ]]> 包裹，保留其中文本。
func stripCDATA(s string) string {
	if !strings.Contains(s, "<![CDATA[") {
		return s
	}
	var b strings.Builder
	rest := s
	for {
		i := strings.Index(rest, "<![CDATA[")
		if i < 0 {
			b.WriteString(rest)
			break
		}
		b.WriteString(rest[:i])
		rest = rest[i+len("<![CDATA["):]
		j := strings.Index(rest, "]]>")
		if j < 0 {
			break
		}
		b.WriteString(rest[:j])
		rest = rest[j+len("]]>"):]
	}
	return b.String()
}
func absolute(base, link string) string {
	b, e := url.Parse(base)
	if e != nil {
		return ""
	}
	u, e := url.Parse(strings.TrimSpace(link))
	if e != nil || link == "" {
		return ""
	}
	return b.ResolveReference(u).String()
}
