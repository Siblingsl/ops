package app

import "testing"

func TestTPPlatformLabel(t *testing.T) {
	want := map[string]string{
		"wechat_mp":       "公众号",
		"xhs":             "小红书",
		"toutiao":         "今日头条",
		"bilibili":        "哔哩哔哩",
		"wechat_channels": "微信视频号",
	}
	for platform, label := range want {
		got := platformLabel(platform)
		if got == "平台" {
			t.Errorf("platformLabel(%q) 返回兜底值「平台」，期望 %q", platform, label)
		}
		if got != label {
			t.Errorf("platformLabel(%q) = %q, want %q", platform, got, label)
		}
	}
	if got := platformLabel("unknown_platform"); got != "平台" {
		t.Errorf("platformLabel(unknown_platform) = %q, want 平台", got)
	}
}
