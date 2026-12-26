package app

import (
	"errors"
	"strings"
	"testing"
)

func TestTPPlatformExternalKey(t *testing.T) {
	wantPrefixes := map[string][]string{
		"wechat_mp":       {"wechat_biz:"},
		"xhs":             {"xhs_user_id:"},
		"toutiao":         {"toutiao_user_id:", "toutiao_creator:"},
		"bilibili":        {"bilibili_mid:"},
		"wechat_channels": {"wechat_channels_finder:"},
	}
	if len(platformExternalKeyKinds) != len(wantPrefixes) {
		t.Fatalf("platformExternalKeyKinds 平台数量 = %d，期望 %d", len(platformExternalKeyKinds), len(wantPrefixes))
	}
	for platform, want := range wantPrefixes {
		got, ok := platformExternalKeyKinds[platform]
		if !ok || strings.Join(got, ",") != strings.Join(want, ",") {
			t.Fatalf("platformExternalKeyKinds[%q] = %v，期望 %v", platform, got, want)
		}
	}
}

func TestNormalizeExternalAccountKey(t *testing.T) {
	validCases := []struct {
		name     string
		platform string
		key      string
		want     string
	}{
		{"wechat_mp", "wechat_mp", "wechat_biz:gh_abc123", "wechat_biz:gh_abc123"},
		{"xhs", "xhs", "xhs_user_id:5f8a1234", "xhs_user_id:5f8a1234"},
		{"toutiao_new", "toutiao", "toutiao_user_id:1029384756", "toutiao_user_id:1029384756"},
		{"toutiao_legacy", "toutiao", "toutiao_creator:creator_99", "toutiao_creator:creator_99"},
		{"bilibili", "bilibili", "bilibili_mid:12345678", "bilibili_mid:12345678"},
		{"wechat_channels", "wechat_channels", "wechat_channels_finder:v2_finder_abc", "wechat_channels_finder:v2_finder_abc"},
		{"trim_outer_space_keeps_prefix", "toutiao", "  toutiao_creator:legacy_1  ", "toutiao_creator:legacy_1"},
		{"max_len_256", "bilibili", "bilibili_mid:" + strings.Repeat("a", 256-len("bilibili_mid:")), "bilibili_mid:" + strings.Repeat("a", 256-len("bilibili_mid:"))},
	}
	for _, tc := range validCases {
		t.Run("valid_"+tc.name, func(t *testing.T) {
			got, err := normalizeExternalAccountKey(tc.platform, tc.key)
			if err != nil {
				t.Fatalf("normalizeExternalAccountKey(%q, %q) 意外报错: %v", tc.platform, tc.key, err)
			}
			if got != tc.want {
				t.Fatalf("返回值 = %q，期望保持原字符串 %q", got, tc.want)
			}
		})
	}

	invalidCases := []struct {
		name     string
		platform string
		key      string
		wantCode string
	}{
		{"empty_platform", "", "bilibili_mid:123", "platform_not_supported"},
		{"unknown_platform_douyin", "douyin", "douyin_sec_uid:abc", "platform_not_supported"},
		{"wechat_mp_reject_xhs_prefix", "wechat_mp", "xhs_user_id:123", "validation_failed"},
		{"wechat_mp_reject_toutiao_prefix", "wechat_mp", "toutiao_user_id:123", "validation_failed"},
		{"xhs_reject_bilibili_prefix", "xhs", "bilibili_mid:123456", "validation_failed"},
		{"xhs_reject_channels_prefix", "xhs", "wechat_channels_finder:abc", "validation_failed"},
		{"bilibili_reject_wechat_biz_prefix", "bilibili", "wechat_biz:gh_1", "validation_failed"},
		{"channels_reject_bilibili_prefix", "wechat_channels", "bilibili_mid:9988", "validation_failed"},
		{"toutiao_reject_xhs_prefix", "toutiao", "xhs_user_id:123", "validation_failed"},
		{"empty_key", "bilibili", "", "validation_failed"},
		{"whitespace_only_key", "bilibili", "   ", "validation_failed"},
		{"prefix_only_bilibili", "bilibili", "bilibili_mid:", "validation_failed"},
		{"prefix_only_toutiao_new", "toutiao", "toutiao_user_id:", "validation_failed"},
		{"prefix_only_toutiao_legacy", "toutiao", "toutiao_creator:", "validation_failed"},
		{"prefix_only_channels", "wechat_channels", "wechat_channels_finder:", "validation_failed"},
		{"prefix_only_wechat_mp", "wechat_mp", "wechat_biz:", "validation_failed"},
		{"prefix_only_xhs", "xhs", "xhs_user_id:", "validation_failed"},
		{"trailing_spaces_suffix_empty", "bilibili", "bilibili_mid:   ", "validation_failed"},
		{"over_256_chars", "bilibili", "bilibili_mid:" + strings.Repeat("b", 256), "validation_failed"},
	}
	for _, tc := range invalidCases {
		t.Run("invalid_"+tc.name, func(t *testing.T) {
			got, err := normalizeExternalAccountKey(tc.platform, tc.key)
			if err == nil {
				t.Fatalf("normalizeExternalAccountKey(%q, %q) 期望报错，实际返回 %q", tc.platform, tc.key, got)
			}
			if got != "" {
				t.Fatalf("报错时返回值应为空字符串，实际为 %q", got)
			}
			var api *APIError
			if !errors.As(err, &api) {
				t.Fatalf("错误类型应为 *APIError，实际为 %T: %v", err, err)
			}
			if api.Status != 422 || api.Code != tc.wantCode {
				t.Fatalf("错误状态/编码 = (%d, %q)，期望 (422, %q)", api.Status, api.Code, tc.wantCode)
			}
		})
	}
}
