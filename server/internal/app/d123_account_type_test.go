package app

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"

	"ops/internal/platformfmt"
)

// D-123 / DEV-415 / D-232：账号默认形态可在同平台内修改（D-232 起无确认门、不再返回
// type_change 结构）。已有作品按作品级快照保持原类型，修改默认形态不动历史数据；
// 新建作品按账号当前默认形态创建（D-232 §7.4）。

// T-123-1 / T-123-7：修改默认形态成功、落库，响应为裸 Account（D-232 无 type_change）。
func TestD123AccountTypeMigrate(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "wechat_mp", "name": "迁移号", "content_format": "long_article"}, &a)
	p := "/api/v1/accounts/" + a.ID.String()

	var out Account
	env.mustJSON(t, "PATCH", p, map[string]any{"content_format": "comic"}, &out)
	if out.ContentFormat != "comic" {
		t.Fatalf("type not migrated: %+v", out)
	}
	var got Account
	env.mustJSON(t, "GET", p, nil, &got)
	if got.ContentFormat != "comic" {
		t.Fatalf("persisted type: %s", got.ContentFormat)
	}
}

// T-123-2：迁移后旧作品仍可按原类型推送（长图文走图文草稿）。
func TestD123ExistingWorkKeepsOwnFormat(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "wechat_mp", "name": "混合态号", "content_format": "long_article"}, &a)
	p := "/api/v1/accounts/" + a.ID.String()
	wk := env.readyWork(t, a, "把复杂的事情讲清楚")
	if wk.Status != "ready" {
		t.Fatalf("want ready, got %s", wk.Status)
	}
	env.reauth(t)
	env.mustJSON(t, "PUT", "/api/v1/accounts/"+a.ID.String()+"/wechat-credential",
		map[string]string{"app_id": "wx-d100-appid", "app_secret": "d100-app-secret-abcdef"}, nil)

	env.mustJSON(t, "PATCH", p, map[string]any{"content_format": "comic"}, nil)
	var got Account
	env.mustJSON(t, "GET", p, nil, &got)
	if got.ContentFormat != "comic" {
		t.Fatalf("migrate failed: %s", got.ContentFormat)
	}

	// 旧的长图文作品仍按长图文推送
	var after Work
	env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String(), nil, &after)
	if after.ContentFormat != "long_article" {
		t.Fatalf("work format changed: %s", after.ContentFormat)
	}
	body := "这是用于迁移回归的正文。"
	for i := range after.Sections {
		sec := after.Sections[i]
		if sec.ContentMD == "" {
			env.mustJSON(t, "PATCH", "/api/v1/sections/"+sec.ID.String(),
				map[string]any{"content_md": body + string(rune('0'+i)), "base_revision": sec.Revision}, nil)
		}
	}
	evs := env.sse(t, "/api/v1/works/"+wk.ID.String()+"/wechat/push", map[string]any{
		"revision": after.Revision, "html": "<p>" + body + "</p>", "fields": map[string]any{}})
	last := lastEvent(t, evs)
	if last.Name != "done" {
		t.Fatalf("push after migrate: %s %s", last.Name, last.Data)
	}
}

// T-123-3：迁移后新建作品使用新类型。
func TestD123NewWorkUsesNewFormat(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "wechat_mp", "name": "新作品类型", "content_format": "long_article"}, &a)
	p := "/api/v1/accounts/" + a.ID.String()
	env.mustJSON(t, "PATCH", p, map[string]any{"content_format": "comic"}, nil)
	var wk Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]string{"title": "迁移后的新作品"}, &wk)
	if wk.ContentFormat != "comic" {
		t.Fatalf("new work format: %s", wk.ContentFormat)
	}
}

// T-123-4 / D-232：修改默认形态无确认门，直接生效（旧 confirm_type_change 字段忽略）。
func TestD123DefaultFormatChangeNoConfirm(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "xhs", "name": "无确认门", "content_format": "image_note"}, &a)
	p := "/api/v1/accounts/" + a.ID.String()
	var changed Account
	env.mustJSON(t, "PATCH", p, map[string]string{"content_format": "comic"}, &changed)
	if changed.ContentFormat != "comic" {
		t.Fatalf("default format not changed: %s", changed.ContentFormat)
	}
	var got Account
	env.mustJSON(t, "GET", p, nil, &got)
	if got.ContentFormat != "comic" {
		t.Fatalf("persisted default format: %s", got.ContentFormat)
	}
}

// T-123-5：跨平台与矩阵外类型拒绝。
func TestD123TypeChangeRejectsCrossPlatform(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "wechat_mp", "name": "跨平台门", "content_format": "comic"}, &a)
	p := "/api/v1/accounts/" + a.ID.String()
	env.expectErr(t, "PATCH", p, map[string]any{"content_format": "image_note"}, "validation_failed")
	env.expectErr(t, "PATCH", p, map[string]any{"content_format": "nonsense"}, "validation_failed")
	var got Account
	env.mustJSON(t, "GET", p, nil, &got)
	if got.ContentFormat != "comic" {
		t.Fatalf("type changed on rejected attempt: %s", got.ContentFormat)
	}
}

// T-123-8：迁出 comic 后角色卡仍可管理（comic.go:55 兜底：仍有漫画作品时放行）。
func TestD123CharacterCardsAfterLeavingComic(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "wechat_mp", "name": "转出漫画", "content_format": "comic"}, &a)
	var wk Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]string{"title": "转出前的漫画"}, &wk)
	env.mustJSON(t, "PUT", "/api/v1/works/"+wk.ID.String()+"/storyboard", map[string]any{
		"panels": []map[string]any{
			{"scene": "场景一", "action": "动作", "shot": "中景", "narration": "旁白", "dialogue": "对白"},
			{"scene": "场景二", "action": "动作", "shot": "近景", "narration": "旁白", "dialogue": "对白"},
		},
		"confirm": true,
	}, nil)

	env.mustJSON(t, "PATCH", "/api/v1/accounts/"+a.ID.String(), map[string]any{
		"content_format": "long_article"}, nil)

	st, body := env.do("POST", "/api/v1/accounts/"+a.ID.String()+"/characters", map[string]any{
		"name": "小砚", "appearance": "黑发", "personality": "冷静", "catchphrase": "先看证据"})
	if st != 200 {
		t.Fatalf("character create after leaving comic: %d %s", st, body)
	}
	var ch struct {
		ID uuid.UUID `json:"id"`
	}
	if err := json.Unmarshal(body, &ch); err != nil {
		t.Fatal(err)
	}
	if ch.ID == uuid.Nil {
		t.Fatal("character card not created")
	}
}

// T-123-6：viewer 成员无权迁移账号类型，且失败后类型保持不变。
func TestD123TypeChangeForbiddenForViewer(t *testing.T) {
	a, _ := v4Account(t, "类型迁移权限")
	guest := env.registerClient(t, "d100-viewer-"+uuid.NewString()[:8], testPassword)
	t.Cleanup(func() { guest.restore(env) })
	guest.restore(env)
	var invite struct {
		Code string `json:"code"`
	}
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": "viewer", "max_uses": 1, "days": 1}, &invite)
	guest.mustJSON(t, "POST", "/api/v1/workspaces/join", map[string]any{"code": invite.Code, "switch": true}, nil)
	var me struct {
		CSRF string `json:"csrf_token"`
	}
	guest.mustJSON(t, "GET", "/api/v1/auth/me", nil, &me)
	guest.csrf = me.CSRF
	guest.expectErr(t, "PATCH", "/api/v1/accounts/"+a.ID.String(), map[string]any{
		"content_format": "comic"}, "forbidden")
	guest.restore(env)
	var got Account
	env.mustJSON(t, "GET", "/api/v1/accounts/"+a.ID.String(), nil, &got)
	if got.ContentFormat != "image_note" {
		t.Fatalf("viewer changed account type: %s", got.ContentFormat)
	}
}

// T-123-10 / D-232 §4.6：槽位可混合多形态（不再全部锁账号默认形态）；修改账号默认形态后，
// 旧槽位采用不再因形态与账号默认不同被拒，而是按槽位自身形态建选题；启用新版本方案后
// 未采用的槽位按新偏好链（content_format 优先）+ 平台 available 形态重建。
func TestD123PlanSlotsRebuiltAfterMigrate(t *testing.T) {
	a, path := v4Account(t, "槽位迁移")
	opts, call := positioningOptions(t, path)
	ok := opts[0].StrategyFields
	ok.Cadence.Format = ""
	strategyBody := func(niche string) map[string]any {
		return map[string]any{"niche": niche, "audience": ok.Audience, "differentiation": ok.Differentiation,
			"persona": ok.Persona, "pillars": ok.Pillars, "cadence": ok.Cadence, "stage": "cold_start",
			"keywords": ok.Keywords, "daily_settings": ok.DailySettings}
	}
	first := strategyBody(ok.Niche)
	first["ai_call_id"] = call
	env.mustJSON(t, "POST", path+"/strategy", first, nil)
	var plan struct {
		Slots []PlanSlot `json:"slots"`
	}
	env.mustJSON(t, "GET", path+"/plan", nil, &plan)
	if len(plan.Slots) == 0 {
		t.Fatal("no slots")
	}
	mixed := false
	for _, s := range plan.Slots {
		if !platformfmt.Valid(a.Platform, s.Format) {
			t.Fatalf("pre-migrate slot format invalid for %s: %s", a.Platform, s.Format)
		}
		if s.Format != a.ContentFormat {
			mixed = true
		}
	}
	if !mixed {
		t.Fatalf("D-232 槽位应按平台 available 形态轮转混合，实际全部为 %s", a.ContentFormat)
	}
	// 取最后一个槽位采用，避免占用首个 cadence 日，便于校验重建后的首个新槽位为首选形态。
	old := plan.Slots[len(plan.Slots)-1]

	env.mustJSON(t, "PATCH", path, map[string]any{"content_format": "comic"}, nil)

	// D-232：迁移前的旧槽位可直接采用（无跨类型 409），按槽位自身形态建选题。
	var adoptedOld struct {
		TopicID string `json:"topic_id"`
	}
	env.mustJSON(t, "POST", "/api/v1/plan-slots/"+old.ID.String()+"/adopt",
		map[string]string{"title": "迁移前的旧槽位"}, &adoptedOld)
	var oldFormat string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT coalesce(format,'') FROM topic WHERE id=$1`, adoptedOld.TopicID).Scan(&oldFormat); e != nil || oldFormat != old.Format {
		t.Fatalf("adopted old slot topic format: %q want %q (%v)", oldFormat, old.Format, e)
	}
	var acc Account
	env.mustJSON(t, "GET", path, nil, &acc)
	if acc.ContentFormat != "comic" {
		t.Fatalf("migrate failed: %s", acc.ContentFormat)
	}

	// 启用新版本方案：今天起未采用的槽位按账号当前默认形态（comic）+ available 形态重建。
	env.mustJSON(t, "POST", path+"/strategy", strategyBody(ok.Niche+"（迁移后）"), nil)
	plan.Slots = nil
	env.mustJSON(t, "GET", path+"/plan", nil, &plan)
	if len(plan.Slots) == 0 {
		t.Fatal("slots not rebuilt")
	}
	var target *PlanSlot
	adoptedOldSeen := false
	for i := range plan.Slots {
		s := &plan.Slots[i]
		if s.ID == old.ID {
			if s.Status != "adopted" || s.Format != old.Format {
				t.Fatalf("adopted slot changed after rebuild: %+v", s)
			}
			adoptedOldSeen = true
			continue
		}
		if s.Status == "adopted" {
			t.Fatalf("nothing else was adopted, got adopted slot %s", s.ID)
		}
		if !platformfmt.Valid(a.Platform, s.Format) {
			t.Fatalf("rebuilt slot format invalid for %s: %s", a.Platform, s.Format)
		}
		if target == nil && s.Format == "comic" {
			target = s
		}
	}
	if !adoptedOldSeen {
		t.Fatal("adopted slot missing after rebuild")
	}
	if target == nil {
		t.Fatalf("rebuilt slots should include migrated default format comic: %+v", plan.Slots)
	}
	var adopted struct {
		TopicID string `json:"topic_id"`
	}
	env.mustJSON(t, "POST", "/api/v1/plan-slots/"+target.ID.String()+"/adopt",
		map[string]string{"title": "迁移后的新槽位"}, &adopted)
	var tf string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT coalesce(format,'') FROM topic WHERE id=$1`, adopted.TopicID).Scan(&tf); e != nil || tf != "comic" {
		t.Fatalf("adopted topic format: %s %v", tf, e)
	}
	var stale int
	if e := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM account_plan_slot WHERE account_id=$1 AND status<>'adopted'
		 AND format NOT IN ('image_note','list_note','card_post','script','comic')`, a.ID).Scan(&stale); e != nil || stale != 0 {
		t.Fatalf("stale invalid slots remain: %d %v", stale, e)
	}
}

// T-123-11 / D-232：生成任务带作品上下文时，提示词档案用作品级类型并标「本作品类型」，
// 不能把迁移前的旧作品类型误标成账号默认形态（§4.9 新文案「默认形态」）。
func TestD123ProfileTextUsesWorkFormat(t *testing.T) {
	a, path := v4Account(t, "提示词类型")
	var wk Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]string{"title": "迁移前的图文笔记"}, &wk)
	env.mustJSON(t, "PATCH", path, map[string]any{"content_format": "comic"}, nil)
	var acc Account
	env.mustJSON(t, "GET", path, nil, &acc)
	if acc.ContentFormat != "comic" {
		t.Fatalf("migrate failed: %s", acc.ContentFormat)
	}
	ctx := context.Background()
	prof, err := env.srv.loadProfile(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	withWork := env.srv.profileText(ctx, &acc, prof, &wk.ID)
	if !strings.Contains(withWork, "本作品类型：图文笔记") {
		t.Fatalf("work context should label the work format: %s", withWork)
	}
	if strings.Contains(withWork, "默认形态：") {
		t.Fatalf("work context must not label the old format as the account default format: %s", withWork)
	}
	without := env.srv.profileText(ctx, &acc, prof, nil)
	if !strings.Contains(without, "默认形态：漫画") {
		t.Fatalf("account context should use the account default format: %s", without)
	}
}

// T-123-12：看板待办行带作品级类型（§2.7），迁移后新旧作品类型混杂也能逐行标注。
func TestD123DashboardTodosCarryWorkFormat(t *testing.T) {
	a, path := v4Account(t, "看板类型")
	var older Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]string{"title": "迁移前的作品"}, &older)
	env.mustJSON(t, "PATCH", path, map[string]any{"content_format": "comic"}, nil)
	var newer Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]string{"title": "迁移后的作品"}, &newer)

	var dash struct {
		Todos []struct {
			WorkID string `json:"work_id"`
			Format string `json:"content_format"`
		} `json:"todos"`
	}
	env.mustJSON(t, "GET", path+"/dashboard", nil, &dash)
	seen := map[string]string{}
	for _, td := range dash.Todos {
		seen[td.WorkID] = td.Format
	}
	if seen[older.ID.String()] != "image_note" {
		t.Fatalf("older work format on dashboard: %q (todos=%+v)", seen[older.ID.String()], dash.Todos)
	}
	if seen[newer.ID.String()] != "comic" {
		t.Fatalf("newer work format on dashboard: %q (todos=%+v)", seen[newer.ID.String()], dash.Todos)
	}
}

// T-123-9 / D-232 §4.6：账号默认形态变更后，迁移前生成的推荐若形态仍受平台支持，
// 可直接采用并按推荐项自身形态建选题/作品（删除跨类型 409，不改写账号默认形态）；
// 仅当推荐项形态不受该平台支持时返回 422。
func TestD123AdoptDailyRecommendationAfterMigrate(t *testing.T) {
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": "xhs", "name": "推荐迁移号", "content_format": "image_note"}, &a)

	rows := []map[string]any{
		{"title": "迁移前的图文笔记推荐", "angle": "从真实实践切入", "format": "image_note",
			"hook": "一个具体问题", "needed_materials": []string{"个人经历"}},
		{"title": "迁移前的清单形态推荐", "angle": "给出可执行清单", "format": "list_note",
			"hook": "一张清单", "needed_materials": []string{"个人经历"}},
		{"title": "平台不支持的形态推荐", "angle": "非法形态", "format": "long_article",
			"hook": "无", "needed_materials": []string{}},
	}
	b, _ := json.Marshal(rows)
	var recID uuid.UUID
	day := env.srv.today().Format("2006-01-02")
	if err := env.srv.db.QueryRow(context.Background(),
		`INSERT INTO daily_recommendation (account_id, date, items, trigger) VALUES ($1,$2,$3,'manual') RETURNING id`,
		a.ID, day, b).Scan(&recID); err != nil {
		t.Fatal(err)
	}

	// 迁移账号默认形态到 comic，再采用形态仍合法的跨类型推荐项（list_note）。
	env.mustJSON(t, "PATCH", "/api/v1/accounts/"+a.ID.String(), map[string]any{
		"content_format": "comic"}, nil)

	var adopted struct {
		TopicID string  `json:"topic_id"`
		WorkID  *string `json:"work_id"`
	}
	env.mustJSON(t, "POST", "/api/v1/daily/"+recID.String()+"/items/1/adopt", map[string]any{}, &adopted)
	var topicFormat string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT coalesce(format,'') FROM topic WHERE id=$1`, adopted.TopicID).Scan(&topicFormat); e != nil || topicFormat != "list_note" {
		t.Fatalf("adopted topic format: %q want list_note (%v)", topicFormat, e)
	}
	var started struct {
		WorkID *string `json:"work_id"`
	}
	env.mustJSON(t, "POST", "/api/v1/daily/"+recID.String()+"/items/1/start", map[string]any{}, &started)
	if started.WorkID == nil {
		t.Fatalf("start should create work, got %+v", started)
	}
	var wf, wfam string
	if e := env.srv.db.QueryRow(context.Background(),
		`SELECT coalesce(content_format,''), coalesce(format_family,'') FROM work WHERE id=$1`, *started.WorkID).Scan(&wf, &wfam); e != nil || wf != "list_note" || wfam != "note" {
		t.Fatalf("work format=%q family=%q err=%v", wf, wfam, e)
	}
	var acc Account
	env.mustJSON(t, "GET", "/api/v1/accounts/"+a.ID.String(), nil, &acc)
	if acc.ContentFormat != "comic" {
		t.Fatalf("account default format should stay comic: %s", acc.ContentFormat)
	}

	// 形态不受平台支持的推荐项：采用/开写均 422，不静默降级也不建作品。
	ae := env.expectErr(t, "POST", "/api/v1/daily/"+recID.String()+"/items/2/adopt", map[string]any{}, "validation_failed")
	if !strings.Contains(ae.Error.Message, "不受该平台支持") {
		t.Fatalf("adopt should explain unsupported format: %s", ae.Error.Message)
	}
	env.expectErr(t, "POST", "/api/v1/daily/"+recID.String()+"/items/2/start", nil, "validation_failed")
	var n int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM work WHERE account_id=$1`, a.ID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("only the valid recommendation should create a work: %d", n)
	}
}
