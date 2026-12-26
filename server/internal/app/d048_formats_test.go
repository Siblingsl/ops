package app

import (
	"context"
	"strings"
	"testing"

	"ops/internal/platformfmt"
)

// D-232：结构约定提示词统一来自平台形态注册表（platformfmt.AIBrief），
// 业务包不再维护第二份全局 formatBriefs 表；旧有文案逐项保留在注册表内。
func TestD232FormatBriefFromRegistry(t *testing.T) {
	pairs := [][2]string{
		{"wechat_mp", "long_article"}, {"wechat_mp", "qa_article"}, {"wechat_mp", "briefing"},
		{"wechat_mp", "card_post"}, {"wechat_mp", "script"}, {"wechat_mp", "comic"},
		{"xhs", "image_note"}, {"xhs", "list_note"}, {"xhs", "card_post"}, {"xhs", "script"}, {"xhs", "comic"},
		{"toutiao", "long_article"}, {"toutiao", "micro_post"},
	}
	for _, p := range pairs {
		got := platformFormatBrief(p[0], p[1])
		if got == "" || got != platformfmt.AIBrief(p[0], p[1]) {
			t.Fatalf("platformFormatBrief(%s, %s) 应来自注册表且非空: %q", p[0], p[1], got)
		}
		if formatBrief(p[1]) == "" {
			t.Fatalf("formatBrief(%s) 不应为空", p[1])
		}
	}
	if formatBrief("bogus") != "" {
		t.Fatal("未知形态 formatBrief 应返回空串")
	}
	if platformFormatBrief("wechat_mp", "bogus") != "" {
		t.Fatal("未知形态 platformFormatBrief 应返回空串")
	}
	for _, c := range []struct {
		platform, format, contains string
	}{
		{"wechat_mp", "long_article", "公众号长图文"},
		{"wechat_mp", "qa_article", "核心问题"},
		{"wechat_mp", "briefing", "一句话导语"},
		{"wechat_mp", "card_post", "图文卡片"},
		{"wechat_mp", "script", "镜1：场景"},
		{"wechat_mp", "comic", "漫画"},
		{"xhs", "image_note", "小红书图文笔记"},
		{"xhs", "list_note", "钩子导语"},
		{"toutiao", "long_article", "今日头条文章"},
		{"toutiao", "micro_post", "微头条"},
	} {
		if got := platformFormatBrief(c.platform, c.format); !strings.Contains(got, c.contains) {
			t.Fatalf("%s/%s 结构约定缺少「%s」: %q", c.platform, c.format, c.contains, got)
		}
	}
}

// D-232 / D-261：开放视频号与 B站后 17 个 available 形态的检查规则集分派键（Def.Checks）与发布通道（Def.PublishChannel）逐项等价。
func TestD232ChecksAndPublishChannelMatrix(t *testing.T) {
	type row struct {
		platform, format string
		checks           string
		channel          string
	}
	want := []row{
		{"wechat_mp", "long_article", "wechat_article", platformfmt.ChannelWechatNewsDraft},
		{"wechat_mp", "qa_article", "wechat_article", platformfmt.ChannelWechatNewsDraft},
		{"wechat_mp", "briefing", "wechat_article", platformfmt.ChannelWechatNewsDraft},
		{"wechat_mp", "card_post", "card_post", platformfmt.ChannelWechatNewspicDraft},
		{"wechat_mp", "script", "script", platformfmt.ChannelWechatNewsDraft},
		{"wechat_mp", "comic", "comic", platformfmt.ChannelWechatNewspicDraft},
		{"xhs", "image_note", "xhs_note", platformfmt.ChannelXhsPack},
		{"xhs", "list_note", "xhs_note", platformfmt.ChannelXhsPack},
		{"xhs", "card_post", "card_post", platformfmt.ChannelXhsPack},
		{"xhs", "script", "script", platformfmt.ChannelXhsPack},
		{"xhs", "comic", "comic", platformfmt.ChannelXhsPack},
		{"toutiao", "long_article", "toutiao_article", platformfmt.ChannelToutiaoPack},
		{"toutiao", "micro_post", "toutiao_micro", platformfmt.ChannelToutiaoPack},
		{"wechat_channels", "long_video", "video_channels", platformfmt.ChannelChannelsDraft},
		{"wechat_channels", "short_video", "video_channels", platformfmt.ChannelChannelsDraft},
		{"bilibili", "long_video", "video_bilibili", platformfmt.ChannelBilibiliDraft},
		{"bilibili", "short_video", "video_bilibili", platformfmt.ChannelBilibiliDraft},
	}
	if len(want) != 17 {
		t.Fatalf("D-261 available 形态应为 17 个，got %d", len(want))
	}
	for _, w := range want {
		checks := platformfmt.Checks(w.platform, w.format)
		if len(checks) != 1 || checks[0] != w.checks {
			t.Fatalf("Checks(%s, %s) = %v, want [%s]", w.platform, w.format, checks, w.checks)
		}
		channel, ok := platformfmt.PublishChannel(w.platform, w.format)
		if !ok || channel != w.channel {
			t.Fatalf("PublishChannel(%s, %s) = %q/%v, want %s", w.platform, w.format, channel, ok, w.channel)
		}
	}
	if len(platformfmt.Checks("wechat_mp", "bogus")) != 0 {
		t.Fatal("未知形态不应有检查规则")
	}
	if _, ok := platformfmt.PublishChannel("wechat_mp", "bogus"); ok {
		t.Fatal("未知形态不应有发布通道")
	}
	// planned 平台/形态不可达（无发布通道且非 Valid）。
	if _, ok := platformfmt.PublishChannel("wechat_channels", "image_note"); ok {
		t.Fatal("planned 形态不应返回可用发布通道")
	}
	if _, ok := platformfmt.PublishChannel("bilibili", "dynamic_post"); ok || platformfmt.Valid("bilibili", "dynamic_post") {
		t.Fatal("planned 形态不应 Valid 或返回可用发布通道")
	}
}

// D-048 第 9 节：文字类新类型必须有真实工作流。每个类型走完 大纲→起草→检查→就绪 闭环，
// 且大纲/起草提示词注入了类型专属的结构约定。
func TestD048TextTypeWorkflows(t *testing.T) {
	cases := []struct{ platform, format string }{
		{"wechat_mp", "qa_article"},
		{"wechat_mp", "briefing"},
		{"wechat_mp", "script"},
		{"xhs", "list_note"},
		{"xhs", "script"},
	}
	for _, c := range cases {
		var a Account
		env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{"platform": c.platform, "name": "文字类型-" + c.format, "content_format": c.format}, &a)
		wk := env.readyWork(t, a, "把复杂的事情讲清楚")
		if wk.ContentFormat != c.format || wk.Status != "ready" {
			t.Fatalf("%s/%s: format=%s status=%s", c.platform, c.format, wk.ContentFormat, wk.Status)
		}
	}

	// 最后一个案例是 xhs/script：验证大纲与起草提示词确实带上了脚本类型的结构要求。
	var ws string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT workspace_id FROM platform_account WHERE content_format='script' AND platform='xhs' LIMIT 1`).Scan(&ws); e != nil {
		t.Fatal(e)
	}
	v, ok := env.srv.lastPacks.Load(ws + "/outline")
	if !ok {
		t.Fatal("no outline pack snapshot")
	}
	snap := v.(evalSnapshot)
	if !strings.Contains(snap.System+snap.UserRest, "镜1：场景") {
		t.Fatal("script outline prompt missing type brief")
	}
	v, ok = env.srv.lastPacks.Load(ws + "/section_draft")
	if !ok {
		t.Fatal("no section_draft pack snapshot")
	}
	snap = v.(evalSnapshot)
	if !strings.Contains(snap.System+snap.UserRest, "【画面】") {
		t.Fatal("script draft prompt missing type brief")
	}
}
