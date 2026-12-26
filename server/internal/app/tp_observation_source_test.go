package app

import (
	"encoding/json"
	"testing"
	"time"
)

func TestTPPlatformObservationSourceAcceptsBrowserSources(t *testing.T) {
	asOf := time.Date(2026, 12, 25, 8, 0, 0, 0, time.UTC)
	sources := []string{
		"wechat_browser",
		"xhs_browser",
		"toutiao_browser",
		"bilibili_browser",
		"wechat_channels_browser",
	}
	for _, source := range sources {
		source := source
		t.Run(source, func(t *testing.T) {
			externalID := "external-work-1"
			in := platformObservationInput{
				Scope:              observationScopeWork,
				Source:             source,
				TemporalKind:       observationTemporalCumulative,
				AsOfAt:             &asOf,
				ExternalID:         &externalID,
				ExternalAccountKey: "platform_user_id:fixture-1",
				MappingVersion:     1,
				Values:             map[string]json.RawMessage{"view_times": json.RawMessage(`1`)},
			}
			if err := validatePlatformObservation(&in); err != nil {
				t.Fatalf("source %q 应通过校验，实际返回 %v", source, err)
			}
		})
	}
}

func TestTPPlatformObservationSourceRejectsUnknownSource(t *testing.T) {
	asOf := time.Date(2026, 12, 25, 8, 0, 0, 0, time.UTC)
	externalID := "external-work-1"
	in := platformObservationInput{
		Scope:              observationScopeWork,
		Source:             "bilibili_api",
		TemporalKind:       observationTemporalCumulative,
		AsOfAt:             &asOf,
		ExternalID:         &externalID,
		ExternalAccountKey: "platform_user_id:fixture-1",
		MappingVersion:     1,
		Values:             map[string]json.RawMessage{"view_times": json.RawMessage(`1`)},
	}
	if err := validatePlatformObservation(&in); err == nil {
		t.Fatal("未知 source bilibili_api 应被拒绝")
	}
}

func TestTPPlatformMetricSourceMapping(t *testing.T) {
	cases := map[string]string{
		"xhs":             "xhs_browser",
		"wechat_mp":       "wechat_browser",
		"toutiao":         "toutiao_browser",
		"bilibili":        "bilibili_browser",
		"wechat_channels": "wechat_channels_browser",
		"unknown":         "",
	}
	for platform, want := range cases {
		if got := platformMetricSource(platform); got != want {
			t.Errorf("platformMetricSource(%q) = %q, want %q", platform, got, want)
		}
	}
}
