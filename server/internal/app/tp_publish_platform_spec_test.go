package app

import (
	"strings"
	"testing"
	"time"
)

func TestTPPublishPlatformSpecSupportedPlatforms(t *testing.T) {
	for _, platform := range []string{"wechat_mp", "xhs", "toutiao", "bilibili", "wechat_channels"} {
		if !publishPlatformSupported(platform) {
			t.Errorf("publishPlatformSupported(%q) = false, want true", platform)
		}
		spec, ok := publishPlatformSpecFor(platform)
		if !ok || spec.Platform != platform {
			t.Errorf("publishPlatformSpecFor(%q) = (%+v, %v), want matching spec", platform, spec, ok)
		}
	}
	if publishPlatformSupported("unknown_platform") {
		t.Errorf("publishPlatformSupported(unknown_platform) = true, want false")
	}
}

func TestTPPublishPlatformSpecToutiaoUnchanged(t *testing.T) {
	spec, ok := publishPlatformSpecFor("toutiao")
	if !ok {
		t.Fatal("toutiao spec missing")
	}
	if !spec.CoverRequired || spec.TitleMin != 1 || spec.TitleMax != 30 || spec.BodyMax != 0 ||
		spec.TagMin != 0 || spec.TagMax != 5 || spec.SummaryMax != 0 ||
		!spec.AllowURLs || !spec.AllowContact || !spec.AllowQRCode {
		t.Errorf("toutiao spec changed unexpectedly: %+v", spec)
	}
	if len(spec.CoverRatios) != 2 ||
		spec.CoverRatios[0] != (publishRatio{3, 4}) ||
		spec.CoverRatios[1] != (publishRatio{4, 3}) {
		t.Errorf("toutiao CoverRatios changed unexpectedly: %+v", spec.CoverRatios)
	}
}

func TestTPPublishPlatformSpecBilibiliAndChannelsRules(t *testing.T) {
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	ctx := publishValidationContext{Options: publishValidationOptions{Now: now}}

	bili, ok := publishPlatformSpecFor("bilibili")
	if !ok {
		t.Fatal("bilibili spec missing")
	}
	if bili.TitleMin != 1 || bili.TitleMax != 80 || bili.BodyMax != 2000 || bili.TagMin != 1 || bili.TagMax != 10 ||
		bili.CoverRequired || len(bili.CoverRatios) != 0 || !bili.AllowURLs || !bili.AllowContact || bili.AllowQRCode {
		t.Errorf("unexpected bilibili spec: %+v", bili)
	}
	// B站不强制封面，但缺标签会被 tag_count 拦截。
	biliBody := strings.Repeat("简介", 10)
	biliPayload := PublishManifestPayload{Fields: PublishManifestFields{
		Title: "B站投稿标题", BodyMD: biliBody, BodyText: biliBody, Tags: []string{},
	}}
	biliValidation := validatePublishManifest("bilibili", biliPayload, ctx)
	if publishValidationState(biliValidation) != "invalid" {
		t.Fatalf("expected bilibili without tags invalid, got %+v", biliValidation.Checks)
	}
	for _, check := range biliValidation.Checks {
		if check.Field == "cover_asset_id" && !check.OK {
			t.Errorf("bilibili cover should not be required: %+v", check)
		}
	}
	biliPayload.Fields.Tags = []string{"编程"}
	biliValidation = validatePublishManifest("bilibili", biliPayload, ctx)
	if publishValidationState(biliValidation) != "valid" {
		t.Errorf("expected valid bilibili manifest, got %+v", biliValidation.Checks)
	}

	ch, ok := publishPlatformSpecFor("wechat_channels")
	if !ok {
		t.Fatal("wechat_channels spec missing")
	}
	if ch.TitleMin != 6 || ch.TitleMax != 16 || ch.BodyMax != 1000 || ch.TagMin != 0 || ch.TagMax != 0 ||
		ch.CoverRequired || len(ch.CoverRatios) != 0 || !ch.AllowURLs || ch.AllowContact || ch.AllowQRCode {
		t.Errorf("unexpected wechat_channels spec: %+v", ch)
	}
	// 视频号 5 字标题触发 block，不卡封面与 tags 数。
	chPayload := PublishManifestPayload{Fields: PublishManifestFields{
		Title: "一二三四五", BodyMD: "视频号正文", BodyText: "视频号正文", Tags: []string{},
	}}
	chValidation := validatePublishManifest("wechat_channels", chPayload, ctx)
	foundBlock := false
	for _, check := range chValidation.Checks {
		if !check.OK && check.Severity == "block" {
			foundBlock = true
			if check.Field == "tags" || check.Field == "cover_asset_id" {
				t.Errorf("unexpected block on %s: %+v", check.Field, check)
			}
		}
	}
	if !foundBlock {
		t.Fatalf("expected 5-rune title to produce a block check, got %+v", chValidation.Checks)
	}
	if publishValidationState(chValidation) != "invalid" {
		t.Errorf("expected invalid validation state for 5-rune title")
	}

	chPayload.Fields.Title = "一二三四五六"
	chValidation = validatePublishManifest("wechat_channels", chPayload, ctx)
	if publishValidationState(chValidation) != "valid" {
		t.Errorf("expected 6-rune title to be valid, got %+v", chValidation.Checks)
	}
}
