package app

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// D-232 §4.9：AI 上下文七段顺序与预算、画像不编造、无作品不锁账号默认形态。

func d232WorkspaceCtx(t *testing.T, accountID uuid.UUID) context.Context {
	t.Helper()
	ctx := context.Background()
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `SELECT workspace_id FROM platform_account WHERE id=$1`, accountID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	return context.WithValue(ctx, ctxMember, &identity{WorkspaceID: ws})
}

func d232Slot(t *testing.T, pack *ContextPack, name string) Slot {
	t.Helper()
	for _, sl := range pack.Slots {
		if sl.Name == name {
			return sl
		}
	}
	t.Fatalf("slot %s missing: %+v", name, pack.Slots)
	return Slot{}
}

func d232SlotIndex(pack *ContextPack, name string) int {
	for i, sl := range pack.Slots {
		if sl.Name == name {
			return i
		}
	}
	return -1
}

func TestD232AccountPreferredFormatChain(t *testing.T) {
	cases := []struct {
		name string
		a    Account
		want string
	}{
		{"preferred 首项优先", Account{Platform: "xhs", ContentFormat: "comic", PreferredFormats: []string{"list_note", "card_post"}}, "list_note"},
		{"非法 preferred 跳过取 content_format", Account{Platform: "xhs", ContentFormat: "comic", PreferredFormats: []string{"bogus"}}, "comic"},
		{"非法 content_format 回退平台默认", Account{Platform: "xhs", ContentFormat: "bogus", PreferredFormats: []string{"bogus"}}, "image_note"},
		{"toutiao 空默认回退 long_article", Account{Platform: "toutiao"}, "long_article"},
	}
	for _, tc := range cases {
		if got := accountPreferredFormat(&tc.a); got != tc.want {
			t.Errorf("%s: got %q want %q", tc.name, got, tc.want)
		}
	}
}

func TestD232ContextPackSevenSegmentsNoWork(t *testing.T) {
	// D-232 §4.9 预算常量：平台 500、画像 900、风格 1500、历史表现 600、当前作品 500。
	wantBudgets := map[string]int{"platform": 500, "profile": 900, "style": 1500, "performance": 600, "work_brief": 500}
	for name, want := range wantBudgets {
		if got := slotBudgets[name]; got != want {
			t.Fatalf("slotBudgets[%s]=%d want %d", name, got, want)
		}
	}
	a, path := v4Account(t, "D232上下文无作品")
	env.mustJSON(t, "PATCH", path, map[string]any{"preferred_formats": []string{"list_note"}}, nil)
	var acc Account
	env.mustJSON(t, "GET", path, nil, &acc)
	jctx := d232WorkspaceCtx(t, a.ID)
	pack, err := env.srv.buildContext(jctx, aiTask{Type: "title", Account: &acc, User: "x"})
	if err != nil {
		t.Fatal(err)
	}
	// 段序：rules(0) → platform(1) → profile(2) → style → work_brief（§4.9 七段骨架）。
	if len(pack.Slots) < 4 || pack.Slots[0].Name != "rules" || pack.Slots[1].Name != "platform" || pack.Slots[2].Name != "profile" {
		t.Fatalf("context pack slot order: %+v", pack.Slots)
	}
	idxProfile, idxWorkBrief := d232SlotIndex(pack, "profile"), d232SlotIndex(pack, "work_brief")
	if idxWorkBrief <= idxProfile {
		t.Fatalf("work_brief should follow profile: profile=%d work_brief=%d", idxProfile, idxWorkBrief)
	}
	if styleIdx := d232SlotIndex(pack, "style"); styleIdx >= 0 && styleIdx <= idxProfile {
		t.Fatalf("style should follow profile: profile=%d style=%d", idxProfile, styleIdx)
	}
	platform := d232Slot(t, pack, "platform")
	if platform.Budget != 500 || platform.Chars > 500 || platform.Label != "平台与形态" {
		t.Fatalf("platform slot: %+v", platform)
	}
	profile := d232Slot(t, pack, "profile")
	if profile.Budget != 900 || profile.Chars > 900 {
		t.Fatalf("profile slot: %+v", profile)
	}
	workBrief := d232Slot(t, pack, "work_brief")
	if workBrief.Budget != 600 || workBrief.Chars > 600 {
		t.Fatalf("no-work scenarios should use 600 budget: %+v", workBrief)
	}
	for _, want := range []string{
		"## 平台与形态",
		"当前平台：小红书（xhs）",
		"可用形态：image_note 图文笔记｜list_note 清单/合集笔记｜card_post 图文卡片｜script 口播脚本｜comic 漫画",
		"默认形态：清单/合集笔记", // preferred_formats[0] 回退，不锁 content_format=image_note
		"画像未完善",
		"## 平台可用形态与适用场景",
		"- 图文笔记（image_note）：",
		"- 清单/合集笔记（list_note）：",
	} {
		if !strings.Contains(pack.System, want) {
			t.Fatalf("system missing %q:\n%s", want, pack.System)
		}
	}
	for _, unwanted := range []string{"## 当前作品", "当前作品形态：", "定位标签：", "默认形态：图文笔记"} {
		if strings.Contains(pack.System, unwanted) {
			t.Fatalf("no-work context must not contain %q:\n%s", unwanted, pack.System)
		}
	}
}

func TestD232ContextPackWithWorkUsesWorkFormat(t *testing.T) {
	a, path := v4Account(t, "D232上下文有作品")
	var wk Work
	env.mustJSON(t, "POST", path+"/works", map[string]string{"title": "D232 跨形态作品", "content_format": "card_post"}, &wk)
	if wk.ContentFormat != "card_post" || wk.FormatFamily != "card" {
		t.Fatalf("work format snapshot: %q %q", wk.ContentFormat, wk.FormatFamily)
	}
	// 账号默认形态保持 image_note；画像写入超长受众用于验证 900 字预算裁剪且保留标签与人设。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE account_profile SET positioning_tags='{干货教程型}', target_audience=$2, persona_tone='克制、实操', banned_words='{夸张承诺}' WHERE account_id=$1`,
		a.ID, strings.Repeat("读者", 600)); err != nil {
		t.Fatal(err)
	}
	var acc Account
	env.mustJSON(t, "GET", path, nil, &acc)
	jctx := d232WorkspaceCtx(t, a.ID)
	pack, err := env.srv.buildContext(jctx, aiTask{Type: "section_draft", Account: &acc, WorkID: &wk.ID, User: "x"})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"本作品类型：图文卡片",
		"形态族：card",
		"当前作品形态：card_post 图文卡片",
		"## 当前作品",
		"当前作品形态：图文卡片（card_post）",
		"形态族：card",
		"结构约定：",
		"定位标签：干货教程型",
		"人设与语气：克制、实操",
	} {
		if !strings.Contains(pack.System, want) {
			t.Fatalf("system missing %q:\n%s", want, pack.System)
		}
	}
	for _, unwanted := range []string{"默认形态：", "## 平台可用形态与适用场景"} {
		if strings.Contains(pack.System, unwanted) {
			t.Fatalf("work context must not contain %q:\n%s", unwanted, pack.System)
		}
	}
	profile := d232Slot(t, pack, "profile")
	if profile.Budget != 900 || profile.Chars > 900 || !profile.Truncated {
		t.Fatalf("profile should be truncated to 900 budget: %+v", profile)
	}
	platform := d232Slot(t, pack, "platform")
	if platform.Budget != 500 || platform.Chars > 500 || platform.Truncated {
		t.Fatalf("platform slot: %+v", platform)
	}
	workBrief := d232Slot(t, pack, "work_brief")
	if workBrief.Budget != 500 || workBrief.Chars > 500 {
		t.Fatalf("work_brief should use 500 budget: %+v", workBrief)
	}
	idxPlatform, idxProfile, idxWorkBrief := d232SlotIndex(pack, "platform"), d232SlotIndex(pack, "profile"), d232SlotIndex(pack, "work_brief")
	if !(idxPlatform < idxProfile && idxProfile < idxWorkBrief) {
		t.Fatalf("slot order platform=%d profile=%d work_brief=%d", idxPlatform, idxProfile, idxWorkBrief)
	}
}
