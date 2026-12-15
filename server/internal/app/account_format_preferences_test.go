package app

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// D-232 §4.3 / §7.4：账号常用形态偏好与默认形态接口契约测试。
// 覆盖 AC-01（不选形态创建落平台默认）、AC-11（画像写入权限接口侧）、AC-12（planned 平台拒绝）。

func decodeMap(t *testing.T, b []byte) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("decode response map: %v (%s)", err, b)
	}
	return m
}

// expectAccountFieldError 断言 422 validation_failed 且 fields 精确到指定字段与文案。
func expectAccountFieldError(t *testing.T, method, path string, in any, field, want string) {
	t.Helper()
	st, b := env.do(method, path, in)
	var out struct {
		Error struct {
			Code    string            `json:"code"`
			Message string            `json:"message"`
			Fields  map[string]string `json:"fields"`
		} `json:"error"`
	}
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatalf("%s %s decode error body: %v (%s)", method, path, err, b)
	}
	if st != 422 || out.Error.Code != "validation_failed" {
		t.Fatalf("%s %s: want 422 validation_failed, got %d %s", method, path, st, b)
	}
	if got := out.Error.Fields[field]; got != want {
		t.Fatalf("%s %s: fields.%s = %q, want %q (%s)", method, path, field, got, want, b)
	}
}

func TestAccountFormatCreateDefaults(t *testing.T) {
	// AC-01：不传 content_format 且偏好留空 → 平台默认形态，preferred_formats 为 []。
	defaults := map[string]string{
		"wechat_mp": "long_article",
		"xhs":       "image_note",
		"toutiao":   "long_article",
	}
	for platform, want := range defaults {
		st, b := env.do("POST", "/api/v1/accounts", map[string]any{"platform": platform, "name": "默认形态-" + platform})
		if st != 200 {
			t.Fatalf("create %s without content_format: %d %s", platform, st, b)
		}
		m := decodeMap(t, b)
		if m["content_format"] != want {
			t.Fatalf("%s default content_format = %v, want %s", platform, m["content_format"], want)
		}
		arr, ok := m["preferred_formats"].([]any)
		if !ok || len(arr) != 0 {
			t.Fatalf("%s preferred_formats should be empty array, got %#v", platform, m["preferred_formats"])
		}
		var a Account
		if err := json.Unmarshal(b, &a); err != nil {
			t.Fatal(err)
		}
		var got Account
		env.mustJSON(t, "GET", "/api/v1/accounts/"+a.ID.String(), nil, &got)
		if got.ContentFormat != want || got.PreferredFormats == nil || len(got.PreferredFormats) != 0 {
			t.Fatalf("%s GET after create: %+v", platform, got)
		}
	}

	// 偏好提供且不传 content_format → 默认形态取 preferred_formats[0]，去重保留首次顺序。
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform":          "wechat_mp",
		"name":              "偏好首项",
		"preferred_formats": []string{"card_post", "long_article", "card_post"},
	}, &a)
	if a.ContentFormat != "card_post" {
		t.Fatalf("default should follow preferred_formats[0]: %s", a.ContentFormat)
	}
	if strings.Join(a.PreferredFormats, ",") != "card_post,long_article" {
		t.Fatalf("preferred_formats should dedupe keep first: %v", a.PreferredFormats)
	}

	// 显式 content_format 不要求出现在偏好中，也不会被自动加入偏好列表。
	var b Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform":          "wechat_mp",
		"name":              "显式默认",
		"content_format":    "comic",
		"preferred_formats": []string{"long_article"},
	}, &b)
	if b.ContentFormat != "comic" || strings.Join(b.PreferredFormats, ",") != "long_article" {
		t.Fatalf("explicit default must not be added to preferences: %+v", b)
	}

	// 空偏好数组：仍落平台默认。
	var c Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": "xhs", "name": "空偏好", "preferred_formats": []string{},
	}, &c)
	if c.ContentFormat != "image_note" || c.PreferredFormats == nil || len(c.PreferredFormats) != 0 {
		t.Fatalf("empty preferred_formats create: %+v", c)
	}
}

func TestAccountFormatValidation(t *testing.T) {
	tooMany := make([]string, 9)
	for i := range tooMany {
		tooMany[i] = "long_article"
	}
	cases := []struct {
		name  string
		body  map[string]any
		field string
		want  string
	}{
		{"platform missing", map[string]any{"name": "缺平台"}, "platform", "请选择有效的平台"},
		{"platform unknown", map[string]any{"platform": "unknown", "name": "未知平台"}, "platform", "请选择有效的平台"},
		{"platform planned", map[string]any{"platform": "bilibili", "name": "计划平台"}, "platform", "请选择有效的平台"},
		{"platform non-string", map[string]any{"platform": 123, "name": "非字符串平台"}, "platform", "请选择有效的平台"},
		{"name empty", map[string]any{"platform": "wechat_mp", "name": "   "}, "name", "请填写账号名称"},
		{"name too long", map[string]any{"platform": "wechat_mp", "name": strings.Repeat("名", 61)}, "name", "账号名称不能超过 60 个字"},
		{"preferred over limit", map[string]any{"platform": "wechat_mp", "name": "偏好超限", "preferred_formats": tooMany}, "preferred_formats", "该平台不支持所选常用形态"},
		{"preferred unsupported", map[string]any{"platform": "wechat_mp", "name": "偏好不支持", "preferred_formats": []string{"image_note"}}, "preferred_formats", "该平台不支持所选常用形态"},
		{"preferred unknown", map[string]any{"platform": "wechat_mp", "name": "偏好未知", "preferred_formats": []string{"nonsense"}}, "preferred_formats", "该平台不支持所选常用形态"},
		{"preferred non-array", map[string]any{"platform": "wechat_mp", "name": "偏好非数组", "preferred_formats": "long_article"}, "preferred_formats", "该平台不支持所选常用形态"},
		{"preferred non-string element", map[string]any{"platform": "wechat_mp", "name": "偏好非字符串", "preferred_formats": []any{1}}, "preferred_formats", "该平台不支持所选常用形态"},
		{"content_format unsupported", map[string]any{"platform": "wechat_mp", "name": "默认不支持", "content_format": "image_note"}, "content_format", "该平台不支持这种内容形态"},
		{"content_format unknown", map[string]any{"platform": "wechat_mp", "name": "默认未知", "content_format": "nonsense"}, "content_format", "该平台不支持这种内容形态"},
		{"content_format non-string", map[string]any{"platform": "wechat_mp", "name": "默认非字符串", "content_format": 123}, "content_format", "该平台不支持这种内容形态"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			expectAccountFieldError(t, "POST", "/api/v1/accounts", tc.body, tc.field, tc.want)
		})
	}
	// AC-12：planned 平台直接 API 创建被拒。
	expectAccountFieldError(t, "POST", "/api/v1/accounts", map[string]any{"platform": "bilibili", "name": "AC-12"}, "platform", "请选择有效的平台")
}

func TestAccountFormatPatch(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform":          "wechat_mp",
		"name":              "偏好补丁",
		"content_format":    "long_article",
		"preferred_formats": []string{"long_article"},
	}, &a)
	p := "/api/v1/accounts/" + a.ID.String()

	// PATCH 偏好全量替换 + 去重；只改偏好不改默认形态。
	var got Account
	env.mustJSON(t, "PATCH", p, map[string]any{
		"preferred_formats": []string{"card_post", "long_article", "card_post"},
	}, &got)
	if strings.Join(got.PreferredFormats, ",") != "card_post,long_article" {
		t.Fatalf("patch preferred replace/dedupe: %v", got.PreferredFormats)
	}
	if got.ContentFormat != "long_article" {
		t.Fatalf("changing preferences must not change default format: %s", got.ContentFormat)
	}

	// PATCH preferred_formats: [] 清空偏好，不影响默认形态。
	env.mustJSON(t, "PATCH", p, map[string]any{"preferred_formats": []string{}}, &got)
	if got.PreferredFormats == nil || len(got.PreferredFormats) != 0 || got.ContentFormat != "long_article" {
		t.Fatalf("clear preferences must keep default: %+v", got)
	}

	// preferred_formats: null 按未传处理，保持原值。
	env.mustJSON(t, "PATCH", p, map[string]any{"preferred_formats": []string{"script"}}, &got)
	env.mustJSON(t, "PATCH", p, map[string]any{"preferred_formats": nil, "name": "偏好补丁改名"}, &got)
	if strings.Join(got.PreferredFormats, ",") != "script" || got.Name != "偏好补丁改名" {
		t.Fatalf("null preferred_formats should be treated as omitted: %+v", got)
	}

	// 修改默认形态无需确认门，返回裸 Account（无 type_change 字段）。
	st, raw := env.do("PATCH", p, map[string]any{"content_format": "comic"})
	if st != 200 {
		t.Fatalf("patch content_format without confirm: %d %s", st, raw)
	}
	m := decodeMap(t, raw)
	if _, exists := m["type_change"]; exists {
		t.Fatalf("PATCH response must be bare Account without type_change: %s", raw)
	}
	if m["content_format"] != "comic" {
		t.Fatalf("default format not changed: %v", m["content_format"])
	}
	// 显式默认形态不改偏好列表（不自动加入）。
	env.mustJSON(t, "GET", p, nil, &got)
	if got.ContentFormat != "comic" || strings.Join(got.PreferredFormats, ",") != "script" {
		t.Fatalf("explicit default persisted without touching preferences: %+v", got)
	}

	// 旧客户端 payload（confirm_type_change: true）兼容接受并忽略。
	env.mustJSON(t, "PATCH", p, map[string]any{"content_format": "long_article", "confirm_type_change": true}, &got)
	if got.ContentFormat != "long_article" {
		t.Fatalf("legacy confirm_type_change payload should still update default: %+v", got)
	}

	// platform 传了忽略；画像字段传了忽略。
	env.mustJSON(t, "PATCH", p, map[string]any{
		"platform":         "xhs",
		"positioning_tags": []string{"不应写入"},
		"style_summary":    "不应写入",
	}, &got)
	if got.Platform != "wechat_mp" {
		t.Fatalf("platform must be immutable/ignored: %s", got.Platform)
	}
	var prof Profile
	env.mustJSON(t, "GET", p+"/profile", nil, &prof)
	if len(prof.PositioningTags) != 0 || prof.StyleSummary != "" {
		t.Fatalf("profile fields must be ignored by account PATCH: %+v", prof)
	}

	// 非法默认形态 / 非法偏好 422 且不落库。
	expectAccountFieldError(t, "PATCH", p, map[string]any{"content_format": "image_note"}, "content_format", "该平台不支持这种内容形态")
	expectAccountFieldError(t, "PATCH", p, map[string]any{"preferred_formats": []string{"image_note"}}, "preferred_formats", "该平台不支持所选常用形态")
	expectAccountFieldError(t, "PATCH", p, map[string]any{"preferred_formats": "long_article"}, "preferred_formats", "该平台不支持所选常用形态")
	tooMany := make([]string, 9)
	for i := range tooMany {
		tooMany[i] = "long_article"
	}
	expectAccountFieldError(t, "PATCH", p, map[string]any{"preferred_formats": tooMany}, "preferred_formats", "该平台不支持所选常用形态")
	// 未开 ALLOW_NULL 时显式 null 与空串均 422「默认形态不能为空」。
	expectAccountFieldError(t, "PATCH", p, map[string]any{"content_format": nil}, "content_format", "默认形态不能为空")
	expectAccountFieldError(t, "PATCH", p, map[string]any{"content_format": ""}, "content_format", "默认形态不能为空")
	env.mustJSON(t, "GET", p, nil, &got)
	if got.ContentFormat != "long_article" || strings.Join(got.PreferredFormats, ",") != "script" {
		t.Fatalf("rejected patches must not persist: %+v", got)
	}
}

func TestAccountFormatAllowNull(t *testing.T) {
	t.Setenv("OPS_ACCOUNT_FORMAT_ALLOW_NULL", "1")
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform":          "wechat_mp",
		"name":              "可空默认",
		"content_format":    "long_article",
		"preferred_formats": []string{"card_post"},
	}, &a)
	p := "/api/v1/accounts/" + a.ID.String()

	// 显式 null 落库 NULL，响应 content_format 仍为字符串 ""，不回退偏好。
	st, raw := env.do("PATCH", p, map[string]any{"content_format": nil})
	if st != 200 {
		t.Fatalf("explicit null with ALLOW_NULL=1: %d %s", st, raw)
	}
	m := decodeMap(t, raw)
	if v, ok := m["content_format"].(string); !ok || v != "" {
		t.Fatalf("content_format must be empty string not null: %#v", m["content_format"])
	}
	if strings.Join(a.PreferredFormats, ",") != "card_post" {
		// 新建账号响应可能已有偏好；此处只验证后续 GET。
	}
	var got Account
	env.mustJSON(t, "GET", p, nil, &got)
	if got.ContentFormat != "" || strings.Join(got.PreferredFormats, ",") != "card_post" {
		t.Fatalf("null default should persist as empty string, preferences kept: %+v", got)
	}

	// 显式 null 且同时传偏好：直接落 NULL、不回退偏好。
	st, raw = env.do("PATCH", p, map[string]any{"content_format": nil, "preferred_formats": []string{"script"}})
	if st != 200 {
		t.Fatalf("explicit null with preferences: %d %s", st, raw)
	}
	env.mustJSON(t, "GET", p, nil, &got)
	if got.ContentFormat != "" || strings.Join(got.PreferredFormats, ",") != "script" {
		t.Fatalf("explicit null must not fall back to preferences: %+v", got)
	}

	// 遗留 NULL 且未显式传 content_format：按 preferred_formats[0] → DefaultFormat 回填非空。
	env.mustJSON(t, "PATCH", p, map[string]any{"name": "回填默认"}, &got)
	if got.ContentFormat != "script" {
		t.Fatalf("NULL default should backfill from preferred_formats[0]: %q", got.ContentFormat)
	}

	// 偏好为空时回填平台默认。
	env.mustJSON(t, "PATCH", p, map[string]any{"content_format": nil, "preferred_formats": []string{}}, &got)
	env.mustJSON(t, "PATCH", p, map[string]any{"type_note": "仅改补充说明"}, &got)
	if got.ContentFormat != "long_article" {
		t.Fatalf("NULL default with empty preferences should backfill platform default: %q", got.ContentFormat)
	}

	// ALLOW_NULL 只影响显式 null：非法形态仍然 422。
	expectAccountFieldError(t, "PATCH", p, map[string]any{"content_format": "image_note"}, "content_format", "该平台不支持这种内容形态")

	// 列表接口对 NULL 默认形态返回空串字符串，不返回 null。
	env.mustJSON(t, "PATCH", p, map[string]any{"content_format": nil}, &got)
	_, listRaw := env.do("GET", "/api/v1/accounts", nil)
	var list []map[string]any
	if err := json.Unmarshal(listRaw, &list); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range list {
		if item["id"] == a.ID.String() {
			found = true
			if v, ok := item["content_format"].(string); !ok || v != "" {
				t.Fatalf("list content_format must be empty string: %#v", item["content_format"])
			}
			if arr, ok := item["preferred_formats"].([]any); !ok || arr == nil {
				t.Fatalf("list preferred_formats must be array: %#v", item["preferred_formats"])
			}
		}
	}
	if !found {
		t.Fatalf("created account missing from list")
	}
}

// TestProfileWritePermission：D-232 要求 PUT /accounts/{id}/profile 与 profile__update 对齐，
// 补 requireEditor：viewer 只读（GET 正常、PUT 403），editor/owner 可写。
func TestProfileWritePermission(t *testing.T) {
	var acc Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": "xhs", "name": "画像权限", "content_format": "image_note",
	}, &acc)
	path := "/api/v1/accounts/" + acc.ID.String() + "/profile"

	joinWorkspace := func(role string) *guestClient {
		t.Helper()
		g := env.registerClient(t, "profile-"+role+"-"+uuid.NewString()[:8], testPassword)
		t.Cleanup(func() { g.restore(env) })
		g.restore(env)
		var invite struct {
			Code string `json:"code"`
		}
		env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": role, "max_uses": 1, "days": 1}, &invite)
		g.mustJSON(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": invite.Code, "switch": true}, nil)
		var me struct {
			CSRF string `json:"csrf_token"`
		}
		g.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
		g.csrf = me.CSRF
		return g
	}

	viewer := joinWorkspace("viewer")
	viewer.mustJSON(t, "GET", path, nil, nil)
	viewer.expectErr(t, "PUT", path, map[string]any{"style_summary": "viewer 越权写入"}, "forbidden")
	viewer.restore(env)
	var prof Profile
	env.mustJSON(t, "GET", path, nil, &prof)
	if prof.StyleSummary != "" {
		t.Fatalf("viewer profile write must not persist: %+v", prof)
	}

	editor := joinWorkspace("editor")
	editor.mustJSON(t, "PUT", path, map[string]any{"style_summary": "editor 可写画像"}, nil)
	editor.restore(env)
	env.mustJSON(t, "GET", path, nil, &prof)
	if prof.StyleSummary != "editor 可写画像" {
		t.Fatalf("editor profile write should persist: %+v", prof)
	}

	// owner-only 行为保留：editor 修改库存水位配置仍 403。
	editor.use()
	if st, body := editor.do("PUT", path, map[string]any{"topic_stock_policy": map[string]int{"target_ready": 10, "warn_ready": 5}}); st != 403 {
		t.Fatalf("editor topic_stock_policy must remain owner-only: %d %s", st, body)
	}
	editor.restore(env)
}
