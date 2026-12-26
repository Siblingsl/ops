package app

import (
	"context"
	"slices"
	"testing"
)

// docs/48 §6.6 / §20.8（TP-B06）：能力下发 5 平台与 v2 同步功能开关口径。
func tpSetRawSystemSetting(t *testing.T, key, rawJSON string) {
	t.Helper()
	ctx := context.Background()
	if _, err := env.srv.db.Exec(ctx, `
		INSERT INTO system_setting (key, value, updated_at) VALUES ($1, $2::jsonb, now())
		ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, key, rawJSON); err != nil {
		t.Fatalf("写入 %s=%s 失败: %v", key, rawJSON, err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM system_setting WHERE key=$1`, key)
	})
}

func tpReadPlatformCollection(t *testing.T) map[string]any {
	t.Helper()
	var raw map[string]any
	env.mustJSON(t, "GET", "/api/v1/desktop/capabilities", nil, &raw)
	pc, ok := raw["platform_collection"].(map[string]any)
	if !ok {
		t.Fatalf("platform_collection 必须是 JSON 对象，实际 %T", raw["platform_collection"])
	}
	return pc
}

func tpStringSlice(t *testing.T, v any) []string {
	t.Helper()
	raw, ok := v.([]any)
	if !ok {
		t.Fatalf("期望 JSON 数组，实际 %T (%v)", v, v)
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		s, ok := item.(string)
		if !ok {
			t.Fatalf("期望字符串元素，实际 %T", item)
		}
		out = append(out, s)
	}
	return out
}

func TestTPDesktopCapabilitySyncPlatformsAndCapabilities(t *testing.T) {
	withDesktopPlatformEnabled(t, true)
	setKillSwitch(t, false)

	pc := tpReadPlatformCollection(t)
	wantPlatforms := []string{"wechat_mp", "xhs", "toutiao", "bilibili", "wechat_channels"}
	gotPlatforms := tpStringSlice(t, pc["platforms"])
	if !slices.Equal(gotPlatforms, wantPlatforms) {
		t.Fatalf("platform_collection.platforms 应为 %v，实际 %v", wantPlatforms, gotPlatforms)
	}

	v2, ok := pc["v2"].(map[string]any)
	if !ok {
		t.Fatalf("platform_collection.v2 必须是对象，实际 %T", pc["v2"])
	}
	caps, ok := v2["platform_capabilities"].(map[string]any)
	if !ok {
		t.Fatalf("v2.platform_capabilities 必须是对象，实际 %T", v2["platform_capabilities"])
	}
	if len(caps) != len(wantPlatforms) {
		t.Fatalf("platform_capabilities 应含 %d 个平台，实际 %d: %v", len(wantPlatforms), len(caps), caps)
	}
	for _, platform := range wantPlatforms {
		entry, ok := caps[platform].(map[string]any)
		if !ok {
			t.Fatalf("platform_capabilities 缺少 %s 键或类型不对: %v", platform, caps[platform])
		}
		for _, field := range []string{"profile", "catalog", "content", "metrics"} {
			if entry[field] != "unknown" {
				t.Fatalf("%s.%s 初始值应为 unknown，实际 %v", platform, field, entry[field])
			}
		}
	}
}

func TestTPDesktopCapabilitySyncFeatureFlags(t *testing.T) {
	withDesktopPlatformEnabled(t, true)
	setKillSwitch(t, false)
	ctx := context.Background()

	for _, platform := range []string{"bilibili", "wechat_channels"} {
		platform := platform
		key := "platform_account_sync." + platform + ".enabled"

		t.Run(platform+"_false_jsonb_不开", func(t *testing.T) {
			tpSetRawSystemSetting(t, key, "false")
			got := env.srv.platformSyncFeaturePlatforms(ctx, "account_sync")
			if slices.Contains(got, platform) {
				t.Fatalf("写入 'false'::jsonb 后 %s 不应开启 account_sync: %v", platform, got)
			}
			pc := tpReadPlatformCollection(t)
			if slices.Contains(tpStringSlice(t, pc["account_sync_platforms"]), platform) {
				t.Fatalf("capabilities account_sync_platforms 不应含 %s: %v", platform, pc["account_sync_platforms"])
			}
		})

		t.Run(platform+"_json_字符串陷阱不开", func(t *testing.T) {
			tpSetRawSystemSetting(t, key, `"true"`)
			got := env.srv.platformSyncFeaturePlatforms(ctx, "account_sync")
			if slices.Contains(got, platform) {
				t.Fatalf("写入 JSON 字符串 '\"true\"' 不应开启 %s account_sync: %v", platform, got)
			}
			pc := tpReadPlatformCollection(t)
			if slices.Contains(tpStringSlice(t, pc["account_sync_platforms"]), platform) {
				t.Fatalf("字符串陷阱下 capabilities account_sync_platforms 不应含 %s", platform)
			}
		})

		t.Run(platform+"_true_jsonb_只开_account_sync", func(t *testing.T) {
			tpSetRawSystemSetting(t, key, "true")
			got := env.srv.platformSyncFeaturePlatforms(ctx, "account_sync")
			if !slices.Contains(got, platform) || !env.srv.platformSyncFeatureEnabled(ctx, "account_sync", platform) {
				t.Fatalf("写入 'true'::jsonb 后 %s 应开启 account_sync: %v", platform, got)
			}
			pc := tpReadPlatformCollection(t)
			if !slices.Contains(tpStringSlice(t, pc["account_sync_platforms"]), platform) {
				t.Fatalf("capabilities account_sync_platforms 应含 %s: %v", platform, pc["account_sync_platforms"])
			}
			metricsPlatforms := tpStringSlice(t, pc["metrics_refresh_platforms"])
			if slices.Contains(metricsPlatforms, platform) {
				t.Fatalf("未开启 %s metrics_refresh 开关时不得下发 metrics_refresh_platforms: %v", platform, metricsPlatforms)
			}
			if slices.Contains(got, "toutiao") {
				t.Fatalf("Q-TP-01=A 下 account_sync 不应含 toutiao: %v", got)
			}
		})
	}

	t.Run("toutiao_QTP01A_不进同步循环", func(t *testing.T) {
		tpSetRawSystemSetting(t, "platform_account_sync.toutiao.enabled", "true")
		got := env.srv.platformSyncFeaturePlatforms(ctx, "account_sync")
		if slices.Contains(got, "toutiao") || env.srv.platformSyncFeatureEnabled(ctx, "account_sync", "toutiao") {
			t.Fatalf("Q-TP-01=A 即使写入 toutiao account_sync=true 也不应放行: %v", got)
		}
		pc := tpReadPlatformCollection(t)
		if slices.Contains(tpStringSlice(t, pc["account_sync_platforms"]), "toutiao") {
			t.Fatalf("capabilities account_sync_platforms 默认 A 不得含 toutiao: %v", pc["account_sync_platforms"])
		}
		if slices.Contains(tpStringSlice(t, pc["metrics_refresh_platforms"]), "toutiao") {
			t.Fatal("capabilities metrics_refresh_platforms 不得含 toutiao")
		}
	})
}
