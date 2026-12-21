package app

import (
	"net/http"
	"testing"
)

// TestWechatChannelsShortTitleRules：6–16 字、中文标点/emoji/未闭合括号/首尾标点雷区。
func TestWechatChannelsShortTitleRules(t *testing.T) {
	valid := []string{
		"周末一起去看海",
		"一条关于海边散步的记录",
		"深圳周末两日骑行路线",
	}
	for _, title := range valid {
		if errs := ValidateChannelsShortTitle(title); len(errs) != 0 {
			t.Fatalf("标题 %q 应通过，errors=%+v", title, errs)
		}
	}

	cases := []struct {
		title string
		code  string
	}{
		{"短", "short_title_too_short"},
		{"这是一个足足有十七个字的视频号短标题用来测试超长截断", "short_title_too_long"},
		{"你好，世界", "short_title_forbidden_punct"},
		{"标题🙂带表情", "short_title_forbidden_symbol"},
		{"括号（未闭合", "short_title_unbalanced_bracket"},
		{"。开头标点", "short_title_leading_punct"},
		{"结尾标点。", "short_title_trailing_punct"},
		{"", "short_title_too_short"},
	}
	for _, tc := range cases {
		errs := ValidateChannelsShortTitle(tc.title)
		if len(errs) == 0 {
			t.Fatalf("标题 %q 应被拒绝", tc.title)
		}
		found := false
		for _, e := range errs {
			if e.Code == tc.code {
				found = true
			}
		}
		if !found {
			t.Fatalf("标题 %q 应含错误码 %s，实际 %+v", tc.title, tc.code, errs)
		}
	}
}

// TestWechatChannelsCoverRatios：3:4 竖版 / 16:9 横版双封面规格。
func TestWechatChannelsCoverRatios(t *testing.T) {
	valid := []struct {
		role   string
		width  int
		height int
	}{
		{"cover_portrait", 1080, 1440},
		{"cover_portrait", 810, 1080},
		{"cover_landscape", 1280, 720},
		{"cover_landscape", 1920, 1080},
	}
	for _, c := range valid {
		if err := ValidateChannelsCover(c.role, c.width, c.height); err != nil {
			t.Fatalf("封面 %s %dx%d 应通过: %+v", c.role, c.width, c.height, err)
		}
	}

	invalid := []struct {
		role   string
		width  int
		height int
		code   string
	}{
		{"cover_portrait", 1080, 1080, "cover_ratio_mismatch"},
		{"cover_landscape", 1080, 1440, "cover_ratio_mismatch"},
		{"cover_portrait", 0, 1440, "cover_dimensions_invalid"},
		{"cover_banner", 1280, 720, "cover_role_invalid"},
	}
	for _, c := range invalid {
		err := ValidateChannelsCover(c.role, c.width, c.height)
		if err == nil {
			t.Fatalf("封面 %s %dx%d 应被拒绝", c.role, c.width, c.height)
		}
		if err.Code != c.code {
			t.Fatalf("封面 %s %dx%d 错误码 = %s，want %s", c.role, c.width, c.height, err.Code, c.code)
		}
	}
}

// TestWechatChannelsManifestDoubleCover：manifest 必须同时含 3:4 与 16:9 封面。
func TestWechatChannelsManifestDoubleCover(t *testing.T) {
	validManifest := map[string]any{
		"fields": map[string]any{"title": "周末一起去看海"},
		"assets": []any{
			map[string]any{"role": "cover_portrait", "width": 1080, "height": 1440},
			map[string]any{"role": "cover_landscape", "width": 1280, "height": 720},
		},
	}
	if errs := ValidateChannelsManifest(validManifest); len(errs) != 0 {
		t.Fatalf("合法 manifest 应通过: %+v", errs)
	}

	missingLandscape := map[string]any{
		"fields": map[string]any{"title": "周末一起去看海"},
		"assets": []any{
			map[string]any{"role": "cover_portrait", "width": 1080, "height": 1440},
		},
	}
	errs := ValidateChannelsManifest(missingLandscape)
	if !containsChannelsField(errs, "cover_landscape_missing") {
		t.Fatalf("缺少横版封面应报错: %+v", errs)
	}

	badTitle := map[string]any{
		"fields": map[string]any{"title": "标题，带逗号"},
		"assets": []any{
			map[string]any{"role": "cover_portrait", "width": 1080, "height": 1440},
			map[string]any{"role": "cover_landscape", "width": 1280, "height": 720},
		},
	}
	if !containsChannelsField(ValidateChannelsManifest(badTitle), "short_title_forbidden_punct") {
		t.Fatal("短标题雷区应在 manifest 校验中暴露")
	}
}

// TestWechatChannelsSubmitRejected409：服务端第三层拒绝点发布。
func TestWechatChannelsSubmitRejected409(t *testing.T) {
	err := ChannelsSubmitNotSupported()
	if err.Status != http.StatusConflict {
		t.Fatalf("status = %d，want 409", err.Status)
	}
	if err.Code != "direct_submit_not_supported" {
		t.Fatalf("code = %s，want direct_submit_not_supported", err.Code)
	}
}

func containsChannelsField(errs []ChannelsFieldError, code string) bool {
	for _, e := range errs {
		if e.Code == code {
			return true
		}
	}
	return false
}
