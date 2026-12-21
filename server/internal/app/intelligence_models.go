package app

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
)

// A-07 / UA-07-5：Reddit 情报引擎 DTO、校验与行扫描。
// 契约依据 docs/44 §5.2 / §6.1；所有写接口只接受单条对象，数组请求体 422。

// IntelligenceSource 雷达配置（intelligence_source 行）。
type IntelligenceSource struct {
	ID           uuid.UUID       `json:"id"`
	Provider     string          `json:"provider"`
	Tier         string          `json:"tier"`
	Subreddit    string          `json:"subreddit"`
	SortMode     string          `json:"sort_mode"`
	FlairFilters json.RawMessage `json:"flair_filters"`
	MinScore     int             `json:"min_score"`
	MinComments  int             `json:"min_comments"`
	IntervalMin  int             `json:"interval_min"`
	Enabled      bool            `json:"enabled"`
	PausedUntil  *time.Time      `json:"paused_until,omitempty"`
	FailCount    int             `json:"fail_count"`
	LastOKAt     *time.Time      `json:"last_ok_at,omitempty"`
	LastError    string          `json:"last_error"`
	CreatedAt    time.Time       `json:"created_at"`
	UpdatedAt    time.Time       `json:"updated_at"`
}

// IntelligenceSignal 情报信号（intelligence_signal 行）。
type IntelligenceSignal struct {
	ID                uuid.UUID       `json:"id"`
	SourceID          *uuid.UUID      `json:"source_id,omitempty"`
	Provider          string          `json:"provider"`
	ExternalID        string          `json:"external_id"`
	Subreddit         string          `json:"subreddit"`
	CanonicalURL      string          `json:"canonical_url"`
	TitleOrig         string          `json:"title_orig"`
	TitleZh           string          `json:"title_zh"`
	SummaryZh         string          `json:"summary_zh"`
	SignalType        string          `json:"signal_type"`
	KeywordsBilingual []string        `json:"keywords_bilingual"`
	MetricsJSON       json.RawMessage `json:"metrics_json"`
	VelocityScore     *float64        `json:"velocity_score,omitempty"`
	DebateRatio       *float64        `json:"debate_ratio,omitempty"`
	CrossBorderGap    string          `json:"cross_border_gap"`
	RiskFlags         []string        `json:"risk_flags"`
	SynthesisJSON     json.RawMessage `json:"synthesis_json"`
	IngestTier        string          `json:"ingest_tier"`
	Status            string          `json:"status"`
	AdoptedTopicID    *uuid.UUID      `json:"adopted_topic_id,omitempty"`
	FirstSeenAt       time.Time       `json:"first_seen_at"`
	LastSeenAt        time.Time       `json:"last_seen_at"`
}

var intelSortModes = map[string]bool{
	"rising": true, "hot": true, "top_day": true, "top_week": true, "controversial": true,
}
var intelSignalTypes = map[string]bool{
	"trend_breakout": true, "pain_point": true, "debate": true, "tool_showcase": true, "case_study": true,
}
var intelGapLevels = map[string]bool{"high": true, "medium": true, "low": true, "unknown": true}

var subredditRe = regexp.MustCompile(`^[A-Za-z0-9_]{3,21}$`)

// validateSubreddit 规整并校验 Subreddit 名（去 r/ 前缀，只存裸名）。
func validateSubreddit(raw string) (string, error) {
	sub := strings.TrimSpace(raw)
	sub = strings.TrimPrefix(sub, "r/")
	sub = strings.TrimPrefix(sub, "R/")
	if !subredditRe.MatchString(sub) {
		return "", validation("Subreddit 名只能含字母、数字与下划线，长度 3–21")
	}
	return sub, nil
}

// normalizeRedditURL 校验并规整 Reddit 帖子链接；非 Reddit 链接拒绝。
func normalizeRedditURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
		return "", validation("链接必须为不含账号信息的 HTTP(S) 地址")
	}
	host := strings.ToLower(u.Hostname())
	if host != "reddit.com" && host != "www.reddit.com" && host != "old.reddit.com" && host != "np.reddit.com" {
		return "", validation("只接受 Reddit 帖子链接")
	}
	u.Scheme = "https"
	u.User = nil
	return u.String(), nil
}

// decodeIntelligenceObject 解码单条 JSON 对象请求体；数组请求体 422（仿 HC-22 单对象闸门）。
func decodeIntelligenceObject(r *http.Request, v any) error {
	raw, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, 8<<20))
	if err != nil {
		return requestFormatError(r.Context(), err)
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) > 0 && trimmed[0] == '[' {
		return apiErr(422, "validation_failed", "请求体必须是单个 JSON 对象，不能是数组")
	}
	if err := rejectDuplicateJSONKeys(raw); err != nil {
		return validation("请求包含重复字段，请检查后重试")
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return requestFormatError(r.Context(), err)
	}
	return nil
}

const intelTitleMax = 300
const intelSummaryMax = 500

func truncateIntel(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > n {
		return string(r[:n])
	}
	return string(r)
}

const intelSourceCols = `id, provider, tier, subreddit, sort_mode, flair_filters, min_score, min_comments,
	interval_min, enabled, paused_until, fail_count, last_ok_at, last_error, created_at, updated_at`

type intelScanner interface {
	Scan(dest ...any) error
}

func scanIntelSource(row intelScanner) (IntelligenceSource, error) {
	var src IntelligenceSource
	err := row.Scan(&src.ID, &src.Provider, &src.Tier, &src.Subreddit, &src.SortMode, &src.FlairFilters,
		&src.MinScore, &src.MinComments, &src.IntervalMin, &src.Enabled, &src.PausedUntil, &src.FailCount,
		&src.LastOKAt, &src.LastError, &src.CreatedAt, &src.UpdatedAt)
	return src, err
}

const intelSignalCols = `id, source_id, provider, external_id, subreddit, canonical_url, title_orig, title_zh,
	summary_zh, signal_type, keywords_bilingual, metrics_json, velocity_score, debate_ratio,
	cross_border_gap, risk_flags, synthesis_json, ingest_tier, status, adopted_topic_id,
	first_seen_at, last_seen_at`

func scanIntelSignal(row intelScanner) (IntelligenceSignal, error) {
	var sig IntelligenceSignal
	err := row.Scan(&sig.ID, &sig.SourceID, &sig.Provider, &sig.ExternalID, &sig.Subreddit, &sig.CanonicalURL,
		&sig.TitleOrig, &sig.TitleZh, &sig.SummaryZh, &sig.SignalType, &sig.KeywordsBilingual, &sig.MetricsJSON,
		&sig.VelocityScore, &sig.DebateRatio, &sig.CrossBorderGap, &sig.RiskFlags, &sig.SynthesisJSON,
		&sig.IngestTier, &sig.Status, &sig.AdoptedTopicID, &sig.FirstSeenAt, &sig.LastSeenAt)
	return sig, err
}
