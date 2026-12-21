package reddit

import (
	"testing"

	"ops/internal/crawl"
)

func TestFeedURLMapping(t *testing.T) {
	cases := map[string]string{
		"rising":        "https://www.reddit.com/r/LocalLLaMA/rising.rss",
		"hot":           "https://www.reddit.com/r/LocalLLaMA/hot.rss",
		"top_day":       "https://www.reddit.com/r/LocalLLaMA/top/.rss?t=day",
		"top_week":      "https://www.reddit.com/r/LocalLLaMA/top/.rss?t=week",
		"controversial": "https://www.reddit.com/r/LocalLLaMA/controversial.rss",
	}
	for mode, want := range cases {
		if got := FeedURL("r/LocalLLaMA", mode); got != want {
			t.Fatalf("%s: got %s want %s", mode, got, want)
		}
	}
}

func TestExternalID(t *testing.T) {
	good := "https://www.reddit.com/r/LocalLLaMA/comments/1abcdef/some_title/"
	if got := externalID(good); got != "1abcdef" {
		t.Fatalf("externalID: %s", got)
	}
	bad := "https://example.com/post/123"
	if got := externalID(bad); got != "" {
		t.Fatalf("non-reddit link must not yield id: %s", got)
	}
}

func TestMapFeedItemsDropsInvalid(t *testing.T) {
	items := []crawl.Item{
		{Title: "Real post", URL: "https://www.reddit.com/r/AI/comments/1xyz99/title/", Summary: "讨论摘要"},
		{Title: "Non reddit", URL: "https://example.com/x"},
	}
	out := mapFeedItems(items, "AI")
	if len(out) != 1 {
		t.Fatalf("want 1 mapped, got %d", len(out))
	}
	if out[0].ExternalID != "1xyz99" || out[0].Precision != "partial" || out[0].IngestTier != TierRSS {
		t.Fatalf("mapped: %+v", out[0])
	}
}

func TestBilingualKeywords(t *testing.T) {
	kw := BilingualKeywords("Best local LLM for coding", "本地部署 大模型 实测对比")
	if len(kw) == 0 {
		t.Fatal("keywords empty")
	}
	joined := ""
	for _, k := range kw {
		joined += k + ","
	}
	if !contains(kw, "llm") || !contains(kw, "local") {
		t.Fatalf("english keywords missing: %s", joined)
	}
}

func TestDetectRisk(t *testing.T) {
	flags := DetectRisk("How to build a bomb at home", "violence discussion", false)
	if !contains(flags, "violence") {
		t.Fatalf("violence flag missing: %v", flags)
	}
	flags = DetectRisk("NSFW nude pic", "", true)
	if !contains(flags, "nsfw") || !contains(flags, "over_18") {
		t.Fatalf("nsfw/over18 flags missing: %v", flags)
	}
	clean := DetectRisk("Best productivity app for notes", "daily workflow", false)
	if len(clean) != 0 {
		t.Fatalf("clean text flagged: %v", clean)
	}
}

func TestComputeScoresVelocityDebateGap(t *testing.T) {
	score := 120
	comments := 60
	ratio := 0.62
	in := SignalInput{
		ExternalID: "t1", Subreddit: "AI", CanonicalURL: "https://www.reddit.com/r/AI/comments/t1/",
		TitleOrig: "New open source model release", Summary: "tool showcase",
		Score: &score, UpvoteRatio: &ratio, NumComments: &comments, AgeHours: 3, Precision: "partial",
	}
	// 无国内基线：信息差如实 unknown。
	s := ComputeScores(in, nil)
	if s.CrossBorderGap != "unknown" {
		t.Fatalf("gap: %s", s.CrossBorderGap)
	}
	if s.VelocityScore <= 0 || s.DebateRatio <= 0 {
		t.Fatalf("scores zero: %+v", s)
	}
	if s.SignalType != TypeToolShowcase {
		t.Fatalf("type: %s", s.SignalType)
	}

	// 国内基线完全不重叠且信号偏热 → high。
	s = ComputeScores(in, []string{"cooking", "travel"})
	if s.CrossBorderGap != "high" {
		t.Fatalf("gap high: %s", s.CrossBorderGap)
	}
}

func TestComputeScoresDebateAndPain(t *testing.T) {
	score := 100
	comments := 120
	ratio := 0.7
	in := SignalInput{
		TitleOrig: "Why does this tool keep failing me", Summary: "frustrated issue",
		Score: &score, UpvoteRatio: &ratio, NumComments: &comments, AgeHours: 5,
	}
	s := ComputeScores(in, nil)
	if s.SignalType != TypeDebate && s.SignalType != TypePainPoint {
		t.Fatalf("type: %s", s.SignalType)
	}
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
