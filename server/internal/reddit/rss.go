package reddit

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"ops/internal/crawl"
)

// commentIDRe 从帖子链接解析 Reddit 外部 ID（t3_ 前缀之后的部分）。
var commentIDRe = regexp.MustCompile(`/comments/([a-z0-9]+)/`)

// Limits 构造雷达源采集限额。interval_min ≥15 由迁移 CHECK 与接口校验双重保证；
// 其余默认值与既有 crawl.Limits 口径一致（连续失败 3 次、暂停 6 小时）。
func Limits(intervalMin, maxItems, dailyRequests int) crawl.Limits {
	return crawl.Limits{
		Enabled:       true,
		IntervalMin:  intervalMin,
		MaxItems:     maxItems,
		DailyRequests: dailyRequests,
		FailLimit:    3,
		PauseHours:   6,
	}
}

// FeedURL 按 sort_mode 拼 Subreddit 公开 Atom RSS 地址（Tier 2A，零审批）。
func FeedURL(subreddit, sortMode string) string {
	sub := strings.TrimPrefix(strings.TrimSpace(subreddit), "r/")
	switch sortMode {
	case "rising":
		return fmt.Sprintf("https://www.reddit.com/r/%s/rising.rss", sub)
	case "hot":
		return fmt.Sprintf("https://www.reddit.com/r/%s/hot.rss", sub)
	case "top_day":
		return fmt.Sprintf("https://www.reddit.com/r/%s/top/.rss?t=day", sub)
	case "top_week":
		return fmt.Sprintf("https://www.reddit.com/r/%s/top/.rss?t=week", sub)
	case "controversial":
		return fmt.Sprintf("https://www.reddit.com/r/%s/controversial.rss", sub)
	default:
		return fmt.Sprintf("https://www.reddit.com/r/%s/hot.rss", sub)
	}
}

// externalID 从 canonical URL 解析帖子 ID；非 reddit 评论链接返回空串。
func externalID(rawURL string) string {
	m := commentIDRe.FindStringSubmatch(rawURL)
	if len(m) < 2 {
		return ""
	}
	return m[1]
}

// FetchRSS 经既有 crawl.Client 拉取一个 Subreddit 的公开 RSS。
//
// 合规：无认证、统一 crawl.UserAgent、走 robots 与日限额；不在本包另起 HTTP 客户端；
// 不读取未认证 reddit.com/.json 强爬接口。RSS 缺精确分数与深层评论，precision 标 partial。
func FetchRSS(ctx context.Context, client *crawl.Client, subreddit, sortMode string, lim crawl.Limits) ([]SignalInput, error) {
	if client == nil {
		return nil, fmt.Errorf("crawl client 未注入")
	}
	sub := strings.TrimPrefix(strings.TrimSpace(subreddit), "r/")
	if sub == "" {
		return nil, fmt.Errorf("subreddit 不能为空")
	}
	feedURL := FeedURL(sub, sortMode)
	src := crawl.Source{Key: "reddit:" + sub, Kind: "rss", URL: feedURL}
	body, _, err := client.ReadValidated(ctx, src, lim, nil)
	if err != nil {
		return nil, err
	}
	items, err := crawl.ParseRSS(body, feedURL)
	if err != nil {
		return nil, err
	}
	out := mapFeedItems(items, sub)
	if len(out) == 0 {
		return nil, fmt.Errorf("RSS 未返回有效条目")
	}
	return out, nil
}

// mapFeedItems 把 crawl.Item 映射为 SignalInput；纯函数，便于离线夹具测试。
// RSS 缺精确分数与深层评论，指标缺省、precision=partial。
func mapFeedItems(items []crawl.Item, sub string) []SignalInput {
	out := make([]SignalInput, 0, len(items))
	for _, it := range items {
		ext := externalID(it.URL)
		if ext == "" {
			continue
		}
		out = append(out, SignalInput{
			ExternalID:   ext,
			Subreddit:    sub,
			CanonicalURL: it.URL,
			TitleOrig:    NormalizeText(it.Title),
			Summary:      truncateRunes(NormalizeText(it.Summary), 500),
			Precision:    "partial",
			IngestTier:   TierRSS,
		})
	}
	return out
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}
