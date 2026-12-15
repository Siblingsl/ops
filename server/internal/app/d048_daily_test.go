package app

import (
	"context"
	"fmt"
	"testing"

	"github.com/google/uuid"
)

// D-232 §4.6 / §7.4：每日推荐不再锁账号默认形态：
//   - wechat_mp 账号收到 comic 推荐可生成、可采用、可开写，作品快照 format_family='comic'，账号默认不被改写；
//   - 模型给出平台非法形态时丢弃重试一次后降级到偏好链首项；
//   - 空形态回退偏好链（preferred_formats[0] → content_format → 平台默认）；
//   - 非法选题形态开写 422，合法非默认形态选题可创建并开写。
func TestD048DailyMixedFormatAndFallback(t *testing.T) {
	_ = env.accounts(t)
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": "wechat_mp", "name": "混合形态日推号", "content_format": "long_article",
		"preferred_formats": []string{"card_post", "comic"},
	}, &a)
	p := "/api/v1/accounts/" + a.ID.String()
	env.mustJSON(t, "PATCH", p, map[string]any{"daily_push_limit": 20}, nil)
	opts, call := positioningOptions(t, p)
	f := opts[0].StrategyFields
	f.DailySettings = map[string]any{"generate": "off"}
	env.mustJSON(t, "POST", p+"/strategy", map[string]any{"niche": f.Niche, "audience": f.Audience, "differentiation": f.Differentiation,
		"persona": f.Persona, "pillars": f.Pillars, "cadence": f.Cadence, "stage": "cold_start", "keywords": f.Keywords,
		"daily_settings": f.DailySettings, "ai_call_id": call}, nil)

	old := env.llm.ForceDailyFormat
	t.Cleanup(func() { env.llm.ForceDailyFormat = old })

	// 1) 模型给出平台合法但非账号默认的形态（comic）：生成成功，不静默改成账号默认。
	env.llm.ForceDailyFormat = "comic"
	var d Daily
	env.mustJSON(t, "POST", p+"/daily/regenerate", nil, &d)
	if len(d.Items) == 0 {
		t.Fatal("daily items empty")
	}
	for _, item := range d.Items {
		if item.Format != "comic" {
			t.Fatalf("item format = %s, want comic", item.Format)
		}
	}
	var after Account
	env.mustJSON(t, "GET", p, nil, &after)
	if after.ContentFormat != "long_article" || len(after.PreferredFormats) != 2 || after.PreferredFormats[0] != "card_post" {
		t.Fatalf("account mutated after daily with comic: %+v", after)
	}
	// 采用 + 开写：题格式为 comic，作品快照 content_format=comic、format_family=comic。
	var adopted struct {
		TopicID uuid.UUID `json:"topic_id"`
	}
	env.mustJSON(t, "POST", fmt.Sprintf("/api/v1/daily/%s/items/0/adopt", d.ID), map[string]any{"planned_today": true}, &adopted)
	var tf string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT coalesce(format,'') FROM topic WHERE id=$1`, adopted.TopicID).Scan(&tf); e != nil || tf != "comic" {
		t.Fatalf("adopted topic format = %q err=%v, want comic", tf, e)
	}
	var started struct {
		WorkID uuid.UUID `json:"work_id"`
	}
	env.mustJSON(t, "POST", fmt.Sprintf("/api/v1/daily/%s/items/0/start", d.ID), nil, &started)
	var wf, ff string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT content_format, format_family FROM work WHERE id=$1`, started.WorkID).Scan(&wf, &ff); e != nil || wf != "comic" || ff != "comic" {
		t.Fatalf("daily work = %s/%s err=%v, want comic/comic", wf, ff, e)
	}
	// 直接 start 另一条推荐（不经 adopt）同样按推荐形态建作品。
	var started2 struct {
		WorkID uuid.UUID `json:"work_id"`
	}
	env.mustJSON(t, "POST", fmt.Sprintf("/api/v1/daily/%s/items/1/start", d.ID), nil, &started2)
	if e := env.srv.db.QueryRow(context.Background(), `SELECT content_format, format_family FROM work WHERE id=$1`, started2.WorkID).Scan(&wf, &ff); e != nil || wf != "comic" || ff != "comic" {
		t.Fatalf("direct start work = %s/%s err=%v, want comic/comic", wf, ff, e)
	}

	// 2) 模型给出平台非法形态（image_note 对 wechat_mp 非法）：丢弃重试后降级到偏好链首项 card_post。
	env.llm.ForceDailyFormat = "image_note"
	var fallback Daily
	env.mustJSON(t, "POST", p+"/daily/regenerate", nil, &fallback)
	if len(fallback.Items) == 0 {
		t.Fatal("fallback daily items empty")
	}
	for _, item := range fallback.Items {
		if item.Format != "card_post" {
			t.Fatalf("invalid-format item = %s, want preferred card_post", item.Format)
		}
	}

	// 3) 模型输出空白形态：同样回退偏好链首项。
	env.llm.ForceDailyFormat = " "
	var blankFormat Daily
	env.mustJSON(t, "POST", p+"/daily/regenerate", nil, &blankFormat)
	for _, item := range blankFormat.Items {
		if item.Format != "card_post" {
			t.Fatalf("blank-format item = %s, want preferred card_post", item.Format)
		}
	}

	// 4) 历史推荐（空 format）采用/开写按偏好链回退，不报 422。
	ctx := context.Background()
	var rec uuid.UUID
	items := `[{"title":"历史空形态推荐","angle":"角度","audience":"读者","hook":"钩子","needed_materials":[],"format":"","reason":"理由","basis":[{"type":"pillar","name":"实战复盘"}],"primary":true}]`
	if e := env.srv.db.QueryRow(ctx, `INSERT INTO daily_recommendation(account_id,date,version,items,trigger) VALUES($1,current_date,99,$2,'manual') RETURNING id`, a.ID, items).Scan(&rec); e != nil {
		t.Fatal(e)
	}
	var hist struct {
		WorkID uuid.UUID `json:"work_id"`
	}
	env.mustJSON(t, "POST", fmt.Sprintf("/api/v1/daily/%s/items/0/start", rec), nil, &hist)
	if e := env.srv.db.QueryRow(ctx, `SELECT content_format, format_family FROM work WHERE id=$1`, hist.WorkID).Scan(&wf, &ff); e != nil || wf != "card_post" || ff != "card" {
		t.Fatalf("historical empty-format work = %s/%s err=%v, want card_post/card", wf, ff, e)
	}

	// 5) 选题形态：合法非默认（comic）可创建并开写；非法形态创建 422、历史非法选题开写 422。
	var created struct {
		Topic Topic `json:"topic"`
	}
	env.mustJSON(t, "POST", p+"/topics", map[string]any{"title": "显式漫画选题", "format": "comic"}, &created)
	topic := created.Topic
	if topic.Format != "comic" {
		t.Fatalf("topic format = %s, want comic", topic.Format)
	}
	var topicWork Work
	env.mustJSON(t, "POST", "/api/v1/topics/"+topic.ID.String()+"/works", nil, &topicWork)
	if e := env.srv.db.QueryRow(ctx, `SELECT content_format, format_family FROM work WHERE id=$1`, topicWork.ID).Scan(&wf, &ff); e != nil || wf != "comic" || ff != "comic" {
		t.Fatalf("topic work = %s/%s err=%v, want comic/comic", wf, ff, e)
	}
	expectAccountFieldError(t, "POST", p+"/topics", map[string]any{"title": "非法形态选题", "format": "image_note"},
		"format", "该平台不支持这种内容形态")
	var badTopic uuid.UUID
	if e := env.srv.db.QueryRow(ctx, `INSERT INTO topic(account_id,title,angle,format) VALUES($1,'历史非法形态选题','角度','image_note') RETURNING id`, a.ID).Scan(&badTopic); e != nil {
		t.Fatal(e)
	}
	expectAccountFieldError(t, "POST", "/api/v1/topics/"+badTopic.String()+"/works", nil,
		"content_format", "来源内容形态不受该平台支持")
}
