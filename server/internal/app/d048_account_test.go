package app

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"ops/internal/platformfmt"
)

// D-232（取代 D-048/D-123 的账号类型锁定与确认门）：content_format 语义降级为「默认形态」，
// 修改默认形态无需 confirm_type_change（旧字段接受并忽略）；非法/跨平台形态 422；
// 旧客户端带 confirm_type_change 的合法修改直接生效且响应为裸 Account。
func TestD048AccountTypeLocked(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "wechat_mp", "name": "类型锁定号", "content_format": "comic"}, &a)
	p := "/api/v1/accounts/" + a.ID.String()

	// 无确认门：旧 payload 带 confirm_type_change 直接改默认形态生效，响应为裸 Account（无 type_change）。
	var changed Account
	env.mustJSON(t, "PATCH", p, map[string]any{"content_format": "long_article", "confirm_type_change": true}, &changed)
	if changed.ContentFormat != "long_article" || changed.ID != a.ID {
		t.Fatalf("default format change: %+v", changed)
	}
	// 非法 / 跨平台形态 → 422 validation_failed 且字段落在 content_format。
	expectAccountFieldError(t, "PATCH", p, map[string]any{"content_format": "nonsense"}, "content_format", "该平台不支持这种内容形态")
	expectAccountFieldError(t, "PATCH", p, map[string]any{"content_format": "image_note", "confirm_type_change": true}, "content_format", "该平台不支持这种内容形态")

	var a2 Account
	env.mustJSON(t, "PATCH", p, map[string]any{"name": "改名不改类型", "content_format": "long_article"}, &a2)
	if a2.ContentFormat != "long_article" || a2.Name != "改名不改类型" {
		t.Fatalf("same-value update must keep type and apply name: %+v", a2)
	}

	var a3 Account
	env.mustJSON(t, "PATCH", p, map[string]any{"type_note": "面向转型工程师的实战复盘"}, &a3)
	if a3.TypeNote != "面向转型工程师的实战复盘" || a3.ContentFormat != "long_article" {
		t.Fatalf("type_note update: %+v", a3)
	}
}

// D-232：原 FormatMatrix 已由 platformfmt 注册表取代；本用例改为断言注册表约束，
// 并保留「代码类型矩阵与数据库约束必须一致」的原覆盖意图。
func TestD048FormatMatrixConstraints(t *testing.T) {
	_ = env.accounts(t)
	// legacy 三平台形态 key 集合与原矩阵等价，且 Valid 行为等价（D-232）。
	legacy := map[string][]string{
		"wechat_mp": {"long_article", "qa_article", "briefing", "card_post", "script", "comic"},
		"xhs":       {"image_note", "list_note", "card_post", "script", "comic"},
		"toutiao":   {"long_article", "micro_post"},
	}
	for platform, want := range legacy {
		defs := platformfmt.Formats(platform, false)
		got := make([]string, 0, len(defs))
		for _, d := range defs {
			got = append(got, d.Key)
			if !platformfmt.Valid(platform, d.Key) {
				t.Fatalf("Valid(%s,%s) should be true", platform, d.Key)
			}
		}
		if len(got) != len(want) {
			t.Fatalf("%s formats = %v, want %v", platform, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%s formats = %v, want %v", platform, got, want)
			}
		}
	}
	for _, c := range [][2]string{{"wechat_mp", "image_note"}, {"xhs", "long_article"}, {"toutiao", "comic"}, {"wechat_mp", "bogus"}} {
		if platformfmt.Valid(c[0], c[1]) {
			t.Fatalf("Valid(%s,%s) should be false", c[0], c[1])
		}
	}

	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "xhs", "name": "迁移约束测试", "content_format": "image_note"}, &a)
	ctx := context.Background()
	var ws uuid.UUID
	if e := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, a.ID).Scan(&ws); e != nil {
		t.Fatal(e)
	}
	for platform, formats := range legacy {
		for _, f := range formats {
			var id uuid.UUID
			e := env.srv.db.QueryRow(ctx, `INSERT INTO platform_account(workspace_id,platform,name,content_format) VALUES($1,$2,'约束组合',$3) RETURNING id`, ws, platform, f).Scan(&id)
			if e != nil {
				t.Fatalf("valid combo %s/%s rejected by database: %v", platform, f, e)
			}
			_, _ = env.srv.db.Exec(ctx, `DELETE FROM platform_account WHERE id=$1`, id)
		}
	}
	// D-232：00142 已删除数据库枚举 CHECK，非法组合由应用层注册表拒绝（原 DB 层断言迁移到接口层）。
	for _, c := range [][2]string{{"wechat_mp", "image_note"}, {"wechat_mp", "list_note"}, {"xhs", "long_article"}, {"xhs", "qa_article"}, {"xhs", "briefing"}, {"wechat_mp", "bogus"}, {"toutiao", "comic"}, {"toutiao", "image_note"}} {
		env.expectErr(t, "POST", "/api/v1/accounts", map[string]string{"platform": c[0], "name": "非法组合", "content_format": c[1]}, "validation_failed")
	}
}
