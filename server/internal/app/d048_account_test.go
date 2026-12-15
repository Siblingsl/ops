package app

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"

	"ops/internal/platformfmt"
)

// D-123（取代 D-048 第 5.2 节的类型锁定）：账号类型改为「同平台内可迁移，但必须显式确认」。
// 未确认时不得静默修改；矩阵外类型仍然拒绝；重复传同值是兼容行为，业务资料可继续修改。
func TestD048AccountTypeLocked(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "wechat_mp", "name": "类型锁定号", "content_format": "comic"}, &a)
	p := "/api/v1/accounts/" + a.ID.String()

	// 未带 confirm_type_change → 409 confirm_required
	ae := env.expectErr(t, "PATCH", p, map[string]string{"content_format": "long_article"}, "confirm_required")
	if !strings.Contains(ae.Error.Message, "确认") {
		t.Fatalf("message should require confirmation: %s", ae.Error.Message)
	}
	env.expectErr(t, "PATCH", p, map[string]any{"content_format": "long_article", "confirm": true}, "confirm_required")
	// 矩阵外类型（带确认）→ validation_failed
	env.expectErr(t, "PATCH", p, map[string]any{"content_format": "nonsense", "confirm_type_change": true}, "validation_failed")
	// 跨平台（xhs 专属类型）→ validation_failed
	env.expectErr(t, "PATCH", p, map[string]any{"content_format": "image_note", "confirm_type_change": true}, "validation_failed")

	var a2 Account
	env.mustJSON(t, "PATCH", p, map[string]any{"name": "改名不改类型", "content_format": "comic"}, &a2)
	if a2.ContentFormat != "comic" || a2.Name != "改名不改类型" {
		t.Fatalf("same-value update must keep type and apply name: %+v", a2)
	}

	var a3 Account
	env.mustJSON(t, "PATCH", p, map[string]any{"type_note": "面向转型工程师的实战复盘"}, &a3)
	if a3.TypeNote != "面向转型工程师的实战复盘" || a3.ContentFormat != "comic" {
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
