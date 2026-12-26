package app

import "testing"

func TestValidPlatformContentType(t *testing.T) {
	cases := []struct {
		platform string
		value    string
		want     bool
	}{
		{"xhs", "image_note", true},
		{"xhs", "video_note", true},
		{"wechat_mp", "wechat_article", true},
		{"toutiao", "toutiao_article", true},
		{"toutiao", "toutiao_micro_post", true},
		{"bilibili", "bilibili_video", true},
		{"bilibili", "bilibili_column", true},
		{"bilibili", "bilibili_dynamic", true},
		{"wechat_channels", "wechat_channels_video", true},
		{"wechat_channels", "wechat_channels_image", true},
		// 跨平台类型必须拒绝
		{"xhs", "bilibili_video", false},
		{"bilibili", "image_note", false},
		{"toutiao", "wechat_article", false},
		{"wechat_channels", "toutiao_article", false},
		{"wechat_mp", "wechat_channels_video", false},
		// 未知平台与空值必须拒绝
		{"douyin", "bilibili_video", false},
		{"", "image_note", false},
		{"bilibili", "", false},
	}
	for _, tc := range cases {
		if got := validPlatformContentType(tc.platform, tc.value); got != tc.want {
			t.Errorf("validPlatformContentType(%q, %q) = %v, want %v", tc.platform, tc.value, got, tc.want)
		}
	}
}

func TestTPPlatformSyncResultsPublicURL(t *testing.T) {
	valid := []struct {
		platform string
		raw      string
		media    bool
	}{
		{"xhs", "https://creator.xiaohongshu.com/explore/abc", false},
		{"wechat_mp", "https://mp.weixin.qq.com/s/abc", false},
		{"toutiao", "https://www.toutiao.com/article/123", false},
		{"toutiao", "https://mp.toutiao.com/profile_v4/index", false},
		{"bilibili", "https://www.bilibili.com/video/BV1xx", false},
		{"bilibili", "https://member.bilibili.com/platform/upload-manager", false},
		{"bilibili", "https://i0.hdslb.com/bfs/archive/a.jpg", true},
		{"bilibili", "https://hdslb.com/a.jpg", true},
		{"bilibili", "https://s1.biliimg.com/a.png", true},
		{"wechat_channels", "https://channels.weixin.qq.com/web/pages/feed", false},
		{"wechat_channels", "https://weixin.qq.com/sph/abc", false},
	}
	for _, tc := range valid {
		if !validPlatformPublicURL(tc.platform, tc.raw, tc.media) {
			t.Errorf("validPlatformPublicURL(%q, %q, %v) = false, want true", tc.platform, tc.raw, tc.media)
		}
	}
	// 媒体 CDN 域名只在 media 为真时放行
	if validPlatformPublicURL("bilibili", "https://i0.hdslb.com/a.jpg", false) {
		t.Error("bilibili media host must be rejected when media=false")
	}

	invalid := []struct {
		platform string
		raw      string
		media    bool
	}{
		{"bilibili", "https://evil-bilibili.com/video/BV1xx", false},
		{"bilibili", "https://bilibili.com.evil.org/video/BV1xx", false},
		{"bilibili", "https://www.bilibili.com.evil.org/video/BV1xx", false},
		{"bilibili", "https://evil-hdslb.com/a.jpg", true},
		{"bilibili", "https://hdslb.com.evil.org/a.jpg", true},
		{"toutiao", "https://mp.toutiao.com.evil.cn/article/1", false},
		{"toutiao", "https://www.toutiao.com.evil.cn/article/1", false},
		{"wechat_channels", "https://weixin.qq.com.evil.org/sph/abc", false},
		{"wechat_channels", "https://channels.weixin.qq.com.evil.org/x", false},
		// 非 https 与空值拒绝
		{"bilibili", "http://www.bilibili.com/video/BV1xx", false},
		{"bilibili", "", false},
		{"toutiao", "", false},
		{"unknown", "https://www.toutiao.com/article/1", false},
	}
	for _, tc := range invalid {
		if validPlatformPublicURL(tc.platform, tc.raw, tc.media) {
			t.Errorf("validPlatformPublicURL(%q, %q, %v) = true, want false", tc.platform, tc.raw, tc.media)
		}
	}
}
