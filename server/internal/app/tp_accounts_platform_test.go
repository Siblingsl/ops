package app

import (
	"encoding/json"
	"testing"

	"ops/internal/platformfmt"
)

// TP-B09：三平台建档平台白名单与默认形态（D-232 R-10）回归测试。
// 默认形态必须来自 platformfmt 注册表各平台 DefaultFormat，不得写死不存在的形态。
func TestTPAccountsPlatformDefault(t *testing.T) {
	cases := []struct {
		platform string
		want     string
	}{
		{"toutiao", "long_article"},
		{"wechat_channels", "short_video"},
		{"bilibili", "long_video"},
	}
	for _, tc := range cases {
		t.Run(tc.platform, func(t *testing.T) {
			st, b := env.do("POST", "/api/v1/accounts", map[string]any{"platform": tc.platform, "name": "三平台默认-" + tc.platform})
			if st != 200 {
				t.Fatalf("create %s: want 200, got %d %s", tc.platform, st, b)
			}
			m := decodeMap(t, b)
			if m["content_format"] != tc.want {
				t.Fatalf("%s default content_format = %v, want %s", tc.platform, m["content_format"], tc.want)
			}
			arr, ok := m["preferred_formats"].([]any)
			if !ok || len(arr) != 0 {
				t.Fatalf("%s preferred_formats should be empty array, got %#v", tc.platform, m["preferred_formats"])
			}
			// 与注册表 DefaultFormat 一致，且默认形态确为该平台 available 形态。
			def, ok := platformfmt.DefaultFormat(tc.platform)
			if !ok || def != tc.want {
				t.Fatalf("%s registry DefaultFormat = %q (%v), want %s", tc.platform, def, ok, tc.want)
			}
			if !platformfmt.Valid(tc.platform, tc.want) {
				t.Fatalf("%s default format %s should be valid", tc.platform, tc.want)
			}
			var a Account
			if err := json.Unmarshal(b, &a); err != nil {
				t.Fatal(err)
			}
			var got Account
			env.mustJSON(t, "GET", "/api/v1/accounts/"+a.ID.String(), nil, &got)
			if got.ContentFormat != tc.want {
				t.Fatalf("%s GET content_format = %q, want %s", tc.platform, got.ContentFormat, tc.want)
			}
		})
	}

	// 未知平台与 planned 平台（youtube）仍按白名单拒绝。
	expectAccountFieldError(t, "POST", "/api/v1/accounts", map[string]any{"platform": "unknown", "name": "未知平台"}, "platform", "请选择有效的平台")
	expectAccountFieldError(t, "POST", "/api/v1/accounts", map[string]any{"platform": "youtube", "name": "计划平台"}, "platform", "请选择有效的平台")

	// planned 形态仍拒绝：bilibili 动态、视频号图文均为 planned。
	expectAccountFieldError(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": "bilibili", "name": "计划形态", "content_format": "dynamic_post",
	}, "content_format", "该平台不支持这种内容形态")
	expectAccountFieldError(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": "wechat_channels", "name": "计划形态", "content_format": "image_note",
	}, "content_format", "该平台不支持这种内容形态")
	expectAccountFieldError(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": "toutiao", "name": "不存在形态", "content_format": "short_video",
	}, "content_format", "该平台不支持这种内容形态")
	expectAccountFieldError(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": "bilibili", "name": "计划偏好", "preferred_formats": []string{"dynamic_post"},
	}, "preferred_formats", "该平台不支持所选常用形态")
}
