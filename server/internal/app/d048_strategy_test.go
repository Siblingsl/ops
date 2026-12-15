package app

import (
	"context"
	"strconv"
	"testing"

	"ops/internal/platformfmt"
)

// D-232 §4.6 / §7.4：运营方案与起号问卷去掉账号类型锁：
//   - cadence.format 允许留空（不限/混合）或任一平台 available 形态，不再等于账号默认形态；
//   - 起号问卷 format 可选（空走偏好链，非空须 Valid），非法形态 422；
//   - 槽位按 cadence.format（首选）+ 可用形态轮转生成，采用按注册表校验，历史非法槽位形态 422；
//   - 恢复历史版本：合法混合形态可恢复，非法形态拒绝。
func TestD048StrategyMixedFormatCadence(t *testing.T) {
	a, path := v4Account(t, "方案混合形态")
	opts, call := positioningOptions(t, path)
	base := map[string]any{"niche": opts[0].Niche, "audience": opts[0].Audience, "differentiation": opts[0].Differentiation,
		"persona": opts[0].Persona, "pillars": opts[0].Pillars, "stage": "cold_start", "keywords": opts[0].Keywords,
		"daily_settings": opts[0].DailySettings}
	saveWithCadence := func(format string) map[string]any {
		body := map[string]any{}
		for k, v := range base {
			body[k] = v
		}
		c := opts[0].Cadence
		c.Format = format
		body["cadence"] = c
		body["ai_call_id"] = call
		return body
	}

	// 1) 起号问卷：显式指定非账号默认的合法形态（xhs:comic）不再被拒绝；非法形态 422；空形态可用。
	question := map[string]any{"domain": "互联网运营", "experiences": "在电商公司做了五年用户增长，带过三人小团队", "weekly_hours": 6}
	q := map[string]any{}
	for k, v := range question {
		q[k] = v
	}
	q["format"] = "comic"
	ev := lastEvent(t, env.sse(t, path+"/strategy/options", q))
	if ev.Name != "done" {
		t.Fatalf("positioning with non-default valid format: %s %s", ev.Name, ev.Data)
	}
	q["format"] = "micro_post"
	env.expectErr(t, "POST", path+"/strategy/options", q, "validation_failed")
	delete(q, "format")
	ev = lastEvent(t, env.sse(t, path+"/strategy/options", q))
	if ev.Name != "done" {
		t.Fatalf("positioning with empty format: %s %s", ev.Name, ev.Data)
	}
	// 旧文案不应再出现账号类型锁。
	if ev.Name == "done" && len(ev.Data) == 0 {
		t.Fatal("empty positioning result")
	}

	// 2) cadence.format = comic（非账号默认、平台合法）可保存并启用。
	env.mustJSON(t, "POST", path+"/strategy", saveWithCadence("comic"), nil)
	var view strategyView
	env.mustJSON(t, "GET", path+"/strategy", nil, &view)
	if view.Active == nil || view.Active.Cadence.Format != "comic" {
		t.Fatalf("active cadence after comic save: %+v", view.Active)
	}
	comicVersion := view.Active.Version

	// 3) cadence.format 留空（不限/混合）可保存并启用，不再自动补齐账号默认形态。
	env.mustJSON(t, "POST", path+"/strategy", saveWithCadence(""), nil)
	env.mustJSON(t, "GET", path+"/strategy", nil, &view)
	if view.Active == nil || view.Active.Cadence.Format != "" {
		t.Fatalf("active cadence after mixed save: %+v", view.Active)
	}
	mixedVersion := view.Active.Version

	// 4) 非法形态 422，不改变当前启用版本。
	env.expectErr(t, "POST", path+"/strategy", saveWithCadence("micro_post"), "validation_failed")

	// 5) 恢复历史版本：合法的非默认形态（comic）可恢复；非法形态（micro_post）被拒。
	env.mustJSON(t, "POST", path+"/strategy/versions/"+strconv.Itoa(comicVersion)+"/restore", nil, nil)
	env.mustJSON(t, "GET", path+"/strategy", nil, &view)
	if view.Active == nil || view.Active.Cadence.Format != "comic" {
		t.Fatalf("active cadence after restore comic: %+v", view.Active)
	}
	if _, e := env.srv.db.Exec(context.Background(),
		`UPDATE account_strategy SET cadence=jsonb_set(cadence,'{format}','"micro_post"') WHERE account_id=$1 AND version=$2`, a.ID, mixedVersion); e != nil {
		t.Fatal(e)
	}
	ae := env.expectErr(t, "POST", path+"/strategy/versions/"+strconv.Itoa(mixedVersion)+"/restore", nil, "validation_failed")
	if ae.Error.Message == "" {
		t.Fatal("empty restore error")
	}

	// 6) 大纲槽位以 cadence.format（comic）为首选，槽位形态均为平台合法形态。
	env.mustJSON(t, "POST", path+"/plan/suggest", nil, nil)
	var plan struct {
		Slots []PlanSlot `json:"slots"`
	}
	env.mustJSON(t, "GET", path+"/plan", nil, &plan)
	if len(plan.Slots) < 3 {
		t.Fatalf("want >= 3 plan slots, got %d", len(plan.Slots))
	}
	if plan.Slots[0].Format != "comic" {
		t.Fatalf("first slot format = %s, want cadence.format comic", plan.Slots[0].Format)
	}
	for _, s := range plan.Slots {
		if s.Format != "" && !platformfmt.Valid(a.Platform, s.Format) {
			t.Fatalf("slot format %s invalid for platform %s", s.Format, a.Platform)
		}
	}
	// 采用首个槽位：主题形态 = 槽位形态 comic。
	var adopted struct {
		TopicID string `json:"topic_id"`
	}
	env.mustJSON(t, "POST", "/api/v1/plan-slots/"+plan.Slots[0].ID.String()+"/adopt", map[string]string{"title": "槽位采用测试"}, &adopted)
	var tf string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT coalesce(format,'') FROM topic WHERE id=$1`, adopted.TopicID).Scan(&tf); e != nil || tf != "comic" {
		t.Fatalf("adopted topic format: %s %v, want comic", tf, e)
	}
	// 空槽位形态按偏好回退链解析（账号默认 image_note）。
	if _, e := env.srv.db.Exec(context.Background(), `UPDATE account_plan_slot SET format='' WHERE id=$1`, plan.Slots[1].ID); e != nil {
		t.Fatal(e)
	}
	var adoptedEmpty struct {
		TopicID string `json:"topic_id"`
	}
	env.mustJSON(t, "POST", "/api/v1/plan-slots/"+plan.Slots[1].ID.String()+"/adopt", map[string]string{"title": "空形态槽位采用"}, &adoptedEmpty)
	if e := env.srv.db.QueryRow(context.Background(), `SELECT coalesce(format,'') FROM topic WHERE id=$1`, adoptedEmpty.TopicID).Scan(&tf); e != nil || tf != "image_note" {
		t.Fatalf("empty-format slot topic = %s err=%v, want preferred fallback image_note", tf, e)
	}
	// 历史非法槽位形态：明确 422，不静默替换。
	if _, e := env.srv.db.Exec(context.Background(), `UPDATE account_plan_slot SET format='micro_post' WHERE id=$1`, plan.Slots[2].ID); e != nil {
		t.Fatal(e)
	}
	expectAccountFieldError(t, "POST", "/api/v1/plan-slots/"+plan.Slots[2].ID.String()+"/adopt", map[string]string{"title": "非法槽位"},
		"content_format", "该槽位形态已不受平台支持，请重新生成方案")
}
