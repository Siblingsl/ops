// Package reddit 承载 Reddit 海外情报引擎的采集、归一化与三维评分（docs/44 §4.4）。
//
// 合规边界（不可越线）：
//   - Tier 2A RSS 只走既有 crawl.Client（无认证、crawl.UserAgent），不在本包实例化
//     绕过统一客户端的网络请求（守 HC-23/24）；
//   - 不抓取未认证 reddit.com/.json 强爬接口；不做 Reddit 账号运营、发帖或评论；
//   - 入库只保留结构化信号与受限长度摘录，不持久化原帖长文（HC-24 反洗稿）。
package reddit

import "time"

// IngestTier 标记信号的采集通道。
type IngestTier string

const (
	TierOAuth  IngestTier = "oauth"  // Tier 1：官方 OAuth Data API（预留即插即用）
	TierRSS    IngestTier = "rss"     // Tier 2A：Subreddit 公开 Atom RSS
	TierDesktop IngestTier = "desktop" // Tier 2B：桌面用户浏览一键摘取
	TierSearch IngestTier = "search"  // Tier 3：站点检索 / 手工粘贴
)

// SignalType 情报信号分类（docs/44 §4.4 第 2 项）。
type SignalType string

const (
	TypeTrendBreakout SignalType = "trend_breakout" // 趋势爆发
	TypePainPoint     SignalType = "pain_point"     // 真实痛点
	TypeDebate        SignalType = "debate"          // 争议辩论
	TypeToolShowcase  SignalType = "tool_showcase"  // 工具实测
	TypeCaseStudy     SignalType = "case_study"     // 案例复盘
)

// RadarPreset 是只读预置 Subreddit 雷达包（用户勾选启用，零落库）。
type RadarPreset struct {
	Key          string         `json:"key"`
	Name         string         `json:"name"`
	Description  string         `json:"description"`
	Subreddits   []string       `json:"subreddits"`
	SortMode     string         `json:"sort_mode"`
	FlairFilters map[string]any `json:"flair_filters"`
	MinScore     int            `json:"min_score"`
	MinComments  int            `json:"min_comments"`
}

// SignalInput 是归一化后的待入库信号；原始长文不在此结构内传递。
type SignalInput struct {
	ExternalID   string     `json:"external_id"`
	Subreddit    string     `json:"subreddit"`
	CanonicalURL string     `json:"canonical_url"`
	TitleOrig    string     `json:"title_orig"`
	Summary      string     `json:"summary"` // 受限长度摘录（≤500 字），非原帖正文
	Score        *int       `json:"score,omitempty"`
	UpvoteRatio  *float64   `json:"upvote_ratio,omitempty"`
	NumComments  *int       `json:"num_comments,omitempty"`
	AgeHours     float64    `json:"age_hours"`
	Precision    string     `json:"precision"` // full（OAuth 完整）| partial（RSS/摘取缺精确分数）
	IngestTier   IngestTier `json:"ingest_tier"`
}

// Scores 是爆发 / 争议 / 信息差三维确定性评分结果。
type Scores struct {
	VelocityScore  float64    `json:"velocity_score"`
	DebateRatio    float64    `json:"debate_ratio"`
	CrossBorderGap string    `json:"cross_border_gap"` // high|medium|low|unknown
	RiskFlags      []string   `json:"risk_flags"`
	SignalType     SignalType `json:"signal_type"`
}

// RateLimit 记录从 OAuth 响应头解析出的动态限速状态（预留；RSS 通道不使用）。
type RateLimit struct {
	Remaining int       `json:"remaining"`
	ResetAt   time.Time `json:"reset_at"`
	RetryAfter time.Duration `json:"retry_after"`
}
