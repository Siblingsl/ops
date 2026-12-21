package app

import (
	"strings"
	"testing"
)

func bilibiliValidBase(format string) BilibiliManifestInput {
	base := BilibiliManifestInput{
		Title:       "实测一款降噪耳机的真实表现",
		Description: "围绕体验逐项实测，结论与适用场景说明。",
		Tags:        []string{"实测", "数码"},
		TID:         "188",
		Copyright:  "1",
		CoverRatio:  "16:9",
		DynamicText: "正片已发，聊聊这次实测的三个关键点。",
		ImageCount:  3,
	}
	switch format {
	case BilibiliFormatShortVideo:
		base.CoverRatio = "9:16"
	case BilibiliFormatDynamicPost:
		base.TID = ""
		base.Copyright = ""
	case BilibiliFormatColumnArticle:
		base.TID = ""
		base.Copyright = ""
		base.CoverRatio = ""
	}
	return base
}

func TestBilibiliValidationKnownFormats(t *testing.T) {
	for _, format := range []string{
		BilibiliFormatLongVideo,
		BilibiliFormatShortVideo,
		BilibiliFormatDynamicPost,
		BilibiliFormatColumnArticle,
	} {
		result := ValidateBilibiliManifest(format, bilibiliValidBase(format))
		if !result.OK {
			t.Errorf("%s 合法输入应通过，issues: %+v", format, result.Issues)
		}
		if !result.KnownFormat {
			t.Errorf("%s 应在注册表中存在（含 planned）", format)
		}
	}
}

func TestBilibiliValidationTitleLength(t *testing.T) {
	// 专栏标题 41 字失败。
	column := bilibiliValidBase(BilibiliFormatColumnArticle)
	column.Title = strings.Repeat("长", 41)
	if result := ValidateBilibiliManifest(BilibiliFormatColumnArticle, column); result.OK {
		t.Fatal("专栏标题 41 字应被拒绝")
	}
	// 视频标题 81 字失败。
	video := bilibiliValidBase(BilibiliFormatLongVideo)
	video.Title = strings.Repeat("视", 81)
	if result := ValidateBilibiliManifest(BilibiliFormatLongVideo, video); result.OK {
		t.Fatal("视频标题 81 字应被拒绝")
	}
	// 专栏标题 40 字通过。
	column.Title = strings.Repeat("长", 40)
	if result := ValidateBilibiliManifest(BilibiliFormatColumnArticle, column); !result.OK {
		t.Errorf("专栏标题 40 字应通过，issues: %+v", result.Issues)
	}
}

func TestBilibiliValidationTags(t *testing.T) {
	none := bilibiliValidBase(BilibiliFormatLongVideo)
	none.Tags = nil
	if result := ValidateBilibiliManifest(BilibiliFormatLongVideo, none); result.OK {
		t.Fatal("无标签应被拒绝")
	}
	tooMany := bilibiliValidBase(BilibiliFormatLongVideo)
	tooMany.Tags = []string{"a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"}
	if result := ValidateBilibiliManifest(BilibiliFormatLongVideo, tooMany); result.OK {
		t.Fatal("11 个标签应被拒绝")
	}
}

func TestBilibiliValidationCopyright(t *testing.T) {
	// 转载缺来源 URL。
	repost := bilibiliValidBase(BilibiliFormatLongVideo)
	repost.Copyright = "2"
	repost.SourceURL = ""
	if result := ValidateBilibiliManifest(BilibiliFormatLongVideo, repost); result.OK {
		t.Fatal("转载缺来源 URL 应被拒绝")
	}
	// 来源 URL 非法。
	repost.SourceURL = "not-a-url"
	if result := ValidateBilibiliManifest(BilibiliFormatLongVideo, repost); result.OK {
		t.Fatal("非法来源 URL 应被拒绝")
	}
	// 转载合法 URL 通过。
	repost.SourceURL = "https://example.com/episode/123"
	if result := ValidateBilibiliManifest(BilibiliFormatLongVideo, repost); !result.OK {
		t.Errorf("转载合法 URL 应通过，issues: %+v", result.Issues)
	}
	// 自制不填来源。
	self := bilibiliValidBase(BilibiliFormatLongVideo)
	if result := ValidateBilibiliManifest(BilibiliFormatLongVideo, self); !result.OK {
		t.Errorf("自制稿件应通过，issues: %+v", result.Issues)
	}
}

func TestBilibiliValidationCoverRatio(t *testing.T) {
	long := bilibiliValidBase(BilibiliFormatLongVideo)
	long.CoverRatio = "9:16"
	if result := ValidateBilibiliManifest(BilibiliFormatLongVideo, long); result.OK {
		t.Fatal("长视频 9:16 封面应被拒绝")
	}
	short := bilibiliValidBase(BilibiliFormatShortVideo)
	short.CoverRatio = "16:9"
	if result := ValidateBilibiliManifest(BilibiliFormatShortVideo, short); result.OK {
		t.Fatal("短视频 16:9 封面应被拒绝")
	}
}

func TestBilibiliValidationUnknownFormat(t *testing.T) {
	result := ValidateBilibiliManifest("reel", bilibiliValidBase(BilibiliFormatLongVideo))
	if result.KnownFormat {
		t.Fatal("未知形态不应命中注册表")
	}
	if result.OK {
		t.Fatal("未知形态不应通过校验")
	}
}

func TestBilibiliValidationDynamicImageCount(t *testing.T) {
	dynamic := bilibiliValidBase(BilibiliFormatDynamicPost)
	dynamic.ImageCount = 10
	if result := ValidateBilibiliManifest(BilibiliFormatDynamicPost, dynamic); result.OK {
		t.Fatal("动态 10 张配图应被拒绝")
	}
}

func TestBilibiliMetricsRatios(t *testing.T) {
	in := BilibiliMetricInput{
		Views:     1000,
		Likes:     30,
		Coins:     20,
		Favorites: 10,
		Danmaku:   5,
		Comments:  4,
		Shares:    3,
	}
	meta := MapBilibiliMetrics(in)
	if meta.CoinPlayRatioBP != 200 {
		t.Errorf("coin_play_ratio_bp = %d, want 200", meta.CoinPlayRatioBP)
	}
	if meta.FavPlayRatioBP != 100 {
		t.Errorf("fav_play_ratio_bp = %d, want 100", meta.FavPlayRatioBP)
	}
	// triple = (30+20+10)/1000 ×10000 = 600
	if meta.TripleRateBP != 600 {
		t.Errorf("triple_rate_bp = %d, want 600", meta.TripleRateBP)
	}
	if meta.Coins != 20 || meta.Danmaku != 5 {
		t.Errorf("coins/danmaku 应原样映射: %+v", meta)
	}
}

func TestBilibiliMetricsZeroViews(t *testing.T) {
	meta := MapBilibiliMetrics(BilibiliMetricInput{Views: 0, Coins: 10, Favorites: 5, Likes: 2})
	if meta.CoinPlayRatioBP != 0 || meta.FavPlayRatioBP != 0 || meta.TripleRateBP != 0 {
		t.Errorf("播放为 0 时派生比率必须为 0，got %+v", meta)
	}
}

func TestBilibiliMetricFieldMapping(t *testing.T) {
	keys := map[string]bool{}
	for _, m := range BilibiliMetricFieldMapping() {
		keys[m.MetaKey] = true
	}
	for _, want := range []string{"coins", "danmaku", "coin_play_ratio_bp", "fav_play_ratio_bp", "triple_rate_bp", "completion_rate_bp"} {
		if !keys[want] {
			t.Errorf("指标口径映射缺少 %s", want)
		}
	}
}

func TestBilibiliRegistryFormats(t *testing.T) {
	formats := BilibiliRegistryFormats()
	want := map[string]bool{
		BilibiliFormatLongVideo:    true,
		BilibiliFormatShortVideo:   true,
		BilibiliFormatDynamicPost:  true,
		BilibiliFormatColumnArticle: true,
	}
	got := map[string]bool{}
	for _, f := range formats {
		got[f] = true
	}
	for f := range want {
		if !got[f] {
			t.Errorf("注册表缺少 bilibili 形态 %s", f)
		}
	}
}
