package platformfmt

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

// D-232：平台与形态注册表不变量、API 语义与黄金文件一致性守卫。

var availablePublisherChannels = map[string]bool{
	ChannelWechatNewsDraft:    true,
	ChannelWechatNewspicDraft: true,
	ChannelXhsPack:            true,
	ChannelToutiaoPack:        true,
	ChannelChannelsDraft:      true,
	ChannelBilibiliDraft:      true,
}

var allowedFamilies = map[string]bool{
	FamilyArticle: true,
	FamilyNote:    true,
	FamilyCard:    true,
	FamilyComic:   true,
	FamilyScript:  true,
	FamilyVideo:   true,
	FamilyDynamic: true,
	FamilyAudio:   true,
}

var allowedTones = map[string]bool{
	"success": true,
	"danger":  true,
	"ink":     true,
	"accent":  true,
	"confirm": true,
}

var allowedPolicies = map[string]bool{
	"forbidden":          true,
	"private_draft_only": true,
	"explicit_once":      true,
}

var allowedChannels = map[string]bool{
	"api":     true,
	"desktop": true,
	"manual":  true,
}

func TestRegistryGolden(t *testing.T) {
	want, err := os.ReadFile("testdata/registry.golden.json")
	if err != nil {
		t.Fatalf("读取黄金文件失败（请先执行 go run ./cmd/ops registry export > internal/platformfmt/testdata/registry.golden.json）：%v", err)
	}
	got := ExportJSON()
	if !bytes.Equal(got, want) {
		t.Fatalf("ExportJSON() 与黄金文件不一致\n got=%s\nwant=%s", got, want)
	}
}

func TestRegistryInvariants(t *testing.T) {
	platforms := Platforms()
	seenPlatform := map[string]bool{}
	for _, p := range platforms {
		if p.Key == "" || seenPlatform[p.Key] {
			t.Fatalf("平台 Key 为空或重复：%q", p.Key)
		}
		seenPlatform[p.Key] = true
		if p.Label == "" || p.Version == "" || p.LoginMode == "" {
			t.Fatalf("平台 %s 缺少必填字段：%+v", p.Key, p)
		}
		if utf8.RuneCountInString(p.ShortLabel) != 1 {
			t.Fatalf("平台 %s 的 ShortLabel 必须为 1 个字符，实际为 %q", p.Key, p.ShortLabel)
		}
		if !allowedTones[p.Tone] {
			t.Fatalf("平台 %s 的 Tone=%q 不在允许集合", p.Key, p.Tone)
		}
		if len(p.Formats) == 0 {
			t.Fatalf("平台 %s 的 Formats 不能为空", p.Key)
		}
		if p.DefaultFormat == "" {
			t.Fatalf("平台 %s 缺少 DefaultFormat", p.Key)
		}
		foundDefault := false
		for _, f := range p.Formats {
			if f.Key == p.DefaultFormat {
				foundDefault = true
				break
			}
		}
		if !foundDefault {
			t.Fatalf("平台 %s 的 DefaultFormat=%q 不在自身形态中", p.Key, p.DefaultFormat)
		}
		if p.Status == StatusAvailable && !Valid(p.Key, p.DefaultFormat) {
			t.Fatalf("available 平台 %s 的 DefaultFormat=%q 必须合法", p.Key, p.DefaultFormat)
		}
		if p.Status == StatusPlanned {
			if _, ok := Def(p.Key, p.DefaultFormat); !ok {
				t.Fatalf("planned 平台 %s 的 DefaultFormat=%q 必须存在于自身形态中", p.Key, p.DefaultFormat)
			}
		}
		if p.RulePackKey == "" || p.ExternalKeyPrefix == "" {
			t.Fatalf("平台 %s 缺少 RulePackKey/ExternalKeyPrefix", p.Key)
		}
		if !allowedPolicies[p.DirectSubmitPolicy] {
			t.Fatalf("平台 %s 的 DirectSubmitPolicy=%q 非法", p.Key, p.DirectSubmitPolicy)
		}
		if len(p.Channels) != len(allowedChannels) {
			t.Fatalf("平台 %s 的 Channels 必须覆盖 api/desktop/manual 三行", p.Key)
		}
		seenChannel := map[string]bool{}
		for _, ch := range p.Channels {
			if !allowedChannels[ch.Channel] || seenChannel[ch.Channel] {
				t.Fatalf("平台 %s 通道 %q 非法或重复", p.Key, ch.Channel)
			}
			if ch.Requires == nil {
				t.Fatalf("平台 %s 通道 %s 的 Requires 不得为 nil", p.Key, ch.Channel)
			}
			seenChannel[ch.Channel] = true
		}
		if len(p.MetricsSchema) == 0 {
			t.Fatalf("平台 %s 的 MetricsSchema 不得为空", p.Key)
		}
		for _, mf := range p.MetricsSchema {
			if mf.Key == "" || mf.Unit == "" || mf.Family == "" {
				t.Fatalf("平台 %s 指标字段 schema 缺必填项：%+v", p.Key, mf)
			}
		}

		seenFormat := map[string]bool{}
		for _, f := range p.Formats {
			if f.Key == "" || seenFormat[f.Key] {
				t.Fatalf("平台 %s 形态 Key 为空或重复：%q", p.Key, f.Key)
			}
			seenFormat[f.Key] = true
			if f.Label == "" || f.AIBrief == "" || f.Family == "" || f.Workflow == "" || f.Editor == "" {
				t.Fatalf("形态 %s:%s 缺少必填字段", p.Key, f.Key)
			}
			if !allowedFamilies[f.Family] {
				t.Fatalf("形态 %s:%s 的 Family=%q 不在 8 族内", p.Key, f.Key, f.Family)
			}
			if f.MetricsBucket != f.Family+":"+f.Key {
				t.Fatalf("形态 %s:%s 的 MetricsBucket=%q，应为 %q", p.Key, f.Key, f.MetricsBucket, f.Family+":"+f.Key)
			}
			if f.Version == "" {
				t.Fatalf("形态 %s:%s 缺少 Version", p.Key, f.Key)
			}
			if f.Checks == nil || f.DeriveTargets == nil || f.Media.AspectRatios == nil || f.Media.CoverRatios == nil {
				t.Fatalf("形态 %s:%s 的数组字段不得为 nil", p.Key, f.Key)
			}
			if f.Status == StatusAvailable {
				if !availablePublisherChannels[f.PublishChannel] {
					t.Fatalf("available 形态 %s:%s 的发布通道 %q 未落在已注册发布器集合内", p.Key, f.Key, f.PublishChannel)
				}
			} else {
				if f.PublishChannel == "" {
					t.Fatalf("形态 %s:%s 缺少占位发布通道", p.Key, f.Key)
				}
				// 本期 channels_draft / bilibili_draft 由 available 与 planned 形态共用（§5.1 PublishChannel 不改）。
				if availablePublisherChannels[f.PublishChannel] && f.PublishChannel != ChannelChannelsDraft && f.PublishChannel != ChannelBilibiliDraft {
					t.Fatalf("planned 形态 %s:%s 的通道 %q 不得出现在发布器集合内", p.Key, f.Key, f.PublishChannel)
				}
			}
			for _, target := range f.DeriveTargets {
				parts := strings.Split(target, ":")
				if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
					t.Fatalf("形态 %s:%s 的 DeriveTargets 项 %q 必须为 platform:format", p.Key, f.Key, target)
				}
				if parts[0] == p.Key {
					t.Fatalf("形态 %s:%s 的派生目标 %q 不得指向同平台", p.Key, f.Key, target)
				}
				if _, ok := Descriptor(parts[0]); !ok {
					t.Fatalf("形态 %s:%s 的派生目标平台 %q 不存在", p.Key, f.Key, parts[0])
				}
				if _, ok := Def(parts[0], parts[1]); !ok {
					t.Fatalf("形态 %s:%s 的派生目标形态 %q 不存在", p.Key, f.Key, target)
				}
			}
		}
	}
}

func TestRegistryCounts(t *testing.T) {
	platforms := Platforms()
	if len(platforms) != 6 {
		t.Fatalf("平台数 = %d，期望 6", len(platforms))
	}
	available := AvailablePlatforms()
	if len(available) != 5 {
		t.Fatalf("available 平台数 = %d，期望 5", len(available))
	}
	wantAvailableFormats := map[string]int{"wechat_mp": 6, "xhs": 5, "toutiao": 2, "wechat_channels": 2, "bilibili": 2}
	availableFormats := 0
	for _, p := range available {
		if p.Status != StatusAvailable {
			t.Fatalf("AvailablePlatforms 返回了非 available 平台 %s", p.Key)
		}
		want, ok := wantAvailableFormats[p.Key]
		if !ok {
			t.Fatalf("意外的 available 平台 %s", p.Key)
		}
		got := len(Formats(p.Key, false))
		if got != want {
			t.Fatalf("平台 %s available 形态数 = %d，期望 %d", p.Key, got, want)
		}
		availableFormats += got
	}
	if availableFormats != 17 {
		t.Fatalf("available 形态总数 = %d，期望 17", availableFormats)
	}
	plannedFormats := 0
	plannedPlatforms := 0
	for _, p := range platforms {
		if p.Status == StatusPlanned {
			plannedPlatforms++
			plannedFormats += len(Formats(p.Key, true))
		}
	}
	if plannedPlatforms != 1 {
		t.Fatalf("planned 平台数 = %d，期望 1", plannedPlatforms)
	}
	if plannedFormats != 3 {
		t.Fatalf("planned 平台形态总数 = %d，期望 3", plannedFormats)
	}
	totalFormats := 0
	for _, p := range platforms {
		totalFormats += len(p.Formats)
	}
	if totalFormats != 23 {
		t.Fatalf("形态总数 = %d，期望 23", totalFormats)
	}
	// 平台排序：available 按 Order 在前，planned 按 Order 在后。
	wantOrder := []string{"wechat_mp", "xhs", "toutiao", "wechat_channels", "bilibili", "youtube"}
	gotOrder := make([]string, 0, len(platforms))
	for _, p := range platforms {
		gotOrder = append(gotOrder, p.Key)
	}
	if !reflect.DeepEqual(gotOrder, wantOrder) {
		t.Fatalf("平台顺序 = %v，期望 %v", gotOrder, wantOrder)
	}
}

func TestValidOnlyAvailable(t *testing.T) {
	for _, p := range []string{"wechat_mp", "xhs", "toutiao", "wechat_channels", "bilibili"} {
		if !ValidPlatform(p) {
			t.Fatalf("ValidPlatform(%q) 应为 true", p)
		}
	}
	for _, p := range []string{"youtube", "unknown"} {
		if ValidPlatform(p) {
			t.Fatalf("ValidPlatform(%q) 应为 false", p)
		}
	}
	if !Valid("wechat_mp", "long_article") || !Valid("xhs", "image_note") || !Valid("toutiao", "micro_post") ||
		!Valid("wechat_channels", "short_video") || !Valid("wechat_channels", "long_video") ||
		!Valid("bilibili", "long_video") || !Valid("bilibili", "short_video") {
		t.Fatalf("available 平台与形态组合应合法")
	}
	if Valid("wechat_mp", "image_note") || Valid("toutiao", "comic") || Valid("xhs", "long_article") {
		t.Fatalf("平台不支持的形态组合应非法")
	}
	if Valid("wechat_channels", "image_note") || Valid("bilibili", "dynamic_post") || Valid("bilibili", "column_article") || Valid("youtube", "long_video") {
		t.Fatalf("planned 平台/形态不得通过 Valid")
	}
	if Valid("wechat_mp", "bogus") || Valid("unknown", "long_article") {
		t.Fatalf("未知平台/形态不得通过 Valid")
	}
	if _, ok := Def("wechat_channels", "image_note"); !ok {
		t.Fatalf("Def 应可查询 planned 形态")
	}
	if got := Formats("wechat_channels", false); len(got) != 2 {
		t.Fatalf("Formats(wechat_channels, includePlanned=false) 应为 2，实际 %d", len(got))
	}
	if got := Formats("wechat_channels", true); len(got) != 3 {
		t.Fatalf("Formats(wechat_channels, includePlanned=true) 应为 3，实际 %d", len(got))
	}
}

func TestDeriveTargets(t *testing.T) {
	cases := []struct {
		platform, format string
		want             []string
	}{
		{"wechat_mp", "long_article", []string{"xhs:image_note", "toutiao:long_article", "toutiao:micro_post", "bilibili:long_video", "youtube:long_video", "wechat_channels:short_video", "youtube:short_video"}},
		{"wechat_mp", "comic", []string{"xhs:comic"}},
		{"xhs", "image_note", []string{"wechat_mp:long_article", "toutiao:long_article", "toutiao:micro_post", "wechat_channels:short_video"}},
		{"xhs", "comic", []string{"wechat_mp:comic"}},
		{"toutiao", "long_article", []string{"wechat_mp:long_article", "xhs:image_note"}},
		{"wechat_mp", "qa_article", []string{}},
		{"bilibili", "long_video", []string{"wechat_channels:short_video", "youtube:short_video", "wechat_mp:long_article", "xhs:image_note", "youtube:community_post", "toutiao:micro_post", "youtube:long_video"}},
		{"bilibili", "short_video", []string{"youtube:community_post", "toutiao:micro_post"}},
		{"bilibili", "column_article", []string{"youtube:long_video"}},
		{"wechat_channels", "short_video", []string{"bilibili:dynamic_post", "youtube:community_post", "toutiao:micro_post", "xhs:image_note"}},
		{"youtube", "long_video", []string{"wechat_mp:long_article", "xhs:image_note", "bilibili:column_article", "bilibili:dynamic_post", "toutiao:micro_post"}},
		{"youtube", "short_video", []string{"bilibili:dynamic_post", "toutiao:micro_post"}},
		{"unknown", "long_article", []string{}},
	}
	for _, c := range cases {
		got := DeriveTargets(c.platform, c.format)
		if !reflect.DeepEqual(got, c.want) {
			t.Fatalf("DeriveTargets(%s,%s) = %v，期望 %v", c.platform, c.format, got, c.want)
		}
	}
	// 返回副本：修改结果不得影响注册表内部数据。
	got := DeriveTargets("wechat_mp", "long_article")
	got[0] = "tampered"
	if again := DeriveTargets("wechat_mp", "long_article"); again[0] != "xhs:image_note" {
		t.Fatalf("DeriveTargets 未返回副本：%v", again)
	}
}

func TestExportDeterministic(t *testing.T) {
	a := ExportJSON()
	b := ExportJSON()
	if !bytes.Equal(a, b) {
		t.Fatalf("ExportJSON 两次调用结果不一致")
	}
	if len(a) == 0 || a[len(a)-1] != '\n' {
		t.Fatalf("ExportJSON 输出必须以换行结尾")
	}
	var decoded []map[string]any
	if err := json.Unmarshal(a, &decoded); err != nil {
		t.Fatalf("ExportJSON 输出不是合法 JSON：%v", err)
	}
	if len(decoded) != 6 {
		t.Fatalf("ExportJSON 平台数 = %d，期望 6", len(decoded))
	}
	if decoded[0]["key"] != "wechat_mp" || decoded[5]["key"] != "youtube" {
		t.Fatalf("ExportJSON 平台顺序不符合约定：first=%v last=%v", decoded[0]["key"], decoded[5]["key"])
	}
}

func TestRegistryAPICopies(t *testing.T) {
	// Descriptor 返回副本。
	p, ok := Descriptor("wechat_mp")
	if !ok {
		t.Fatalf("Descriptor(wechat_mp) 应存在")
	}
	p.Formats[0].Key = "tampered"
	p.Formats[0].Checks[0] = "tampered"
	p.Formats[0].Media.AspectRatios = append(p.Formats[0].Media.AspectRatios, "tampered")
	if got := Formats("wechat_mp", false)[0]; got.Key != "long_article" || got.Checks[0] != "wechat_article" || len(got.Media.AspectRatios) != 0 {
		t.Fatalf("Descriptor/Formats 未返回副本：%+v", got)
	}
	// Platforms 返回副本。
	ps := Platforms()
	ps[0].Formats[0].Label = "tampered"
	if got, _ := Def("wechat_mp", "long_article"); got.Label != "长图文" {
		t.Fatalf("Platforms 未返回副本：%q", got.Label)
	}

	if PlatformLabel("wechat_mp") != "微信公众号" || PlatformLabel("unknown") != "unknown" {
		t.Fatalf("PlatformLabel 行为不符合约定")
	}
	if FormatLabel("toutiao", "long_article") != "文章" || FormatLabel("toutiao", "bogus") != "bogus" {
		t.Fatalf("FormatLabel 行为不符合约定")
	}
	if f, ok := DefaultFormat("xhs"); !ok || f != "image_note" {
		t.Fatalf("DefaultFormat(xhs) = %q,%v", f, ok)
	}
	if f, ok := DefaultFormat("bilibili"); !ok || f != "long_video" {
		t.Fatalf("DefaultFormat(bilibili) = %q,%v", f, ok)
	}
	if _, ok := DefaultFormat("youtube"); ok {
		t.Fatalf("DefaultFormat(planned) 应返回 false")
	}
	if ch, ok := PublishChannel("wechat_mp", "long_article"); !ok || ch != ChannelWechatNewsDraft {
		t.Fatalf("PublishChannel(wechat_mp,long_article) = %q,%v", ch, ok)
	}
	if ch, ok := PublishChannel("bilibili", "long_video"); !ok || ch != ChannelBilibiliDraft {
		t.Fatalf("PublishChannel(bilibili,long_video) = %q,%v", ch, ok)
	}
	if _, ok := PublishChannel("bilibili", "dynamic_post"); ok {
		t.Fatalf("PublishChannel(planned format) 应返回 false")
	}
	if fam, ok := Family("xhs", "image_note"); !ok || fam != FamilyNote {
		t.Fatalf("Family(xhs,image_note) = %q,%v", fam, ok)
	}
	if bucket, ok := MetricsBucket("toutiao", "micro_post"); !ok || bucket != "dynamic:micro_post" {
		t.Fatalf("MetricsBucket(toutiao,micro_post) = %q,%v", bucket, ok)
	}
	if !reflect.DeepEqual(Checks("wechat_mp", "long_article"), []string{"wechat_article"}) {
		t.Fatalf("Checks 行为不符合约定")
	}
	if AIBrief("wechat_mp", "long_article") == "" || AIBrief("wechat_mp", "bogus") != "" {
		t.Fatalf("AIBrief 行为不符合约定")
	}
}
