package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func tpManualGuardAccount(t *testing.T, platform, format, name string) Account {
	t.Helper()
	_ = env.accounts(t)
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": platform, "name": name, "content_format": format,
	}, &a)
	return a
}

func tpManualGuardCreateTask(t *testing.T, wk Work, platform, mode string) PublishTask {
	t.Helper()
	var result createPublishTasksResult
	env.mustJSON(t, "POST", "/api/v1/works/"+wk.ID.String()+"/publish-tasks", map[string]any{
		"platforms": []string{platform}, "mode": mode,
	}, &result)
	if len(result.Tasks) != 1 {
		t.Fatalf("create P2 task: %+v", result)
	}
	return result.Tasks[0]
}

func tpManualGuardAssertRejected(t *testing.T, label string, st int, body []byte) {
	t.Helper()
	if st != http.StatusConflict {
		t.Fatalf("%s submit-now => %d %s, want 409", label, st, body)
	}
	var ae apiError
	if err := json.Unmarshal(body, &ae); err != nil {
		t.Fatalf("%s decode error: %v (%s)", label, err, body)
	}
	if ae.Error.Code != "direct_submit_not_supported" {
		t.Fatalf("%s error code = %q, want direct_submit_not_supported (%s)", label, ae.Error.Code, body)
	}
	if !strings.Contains(string(body), "direct_submit_not_supported") {
		t.Fatalf("%s body missing direct_submit_not_supported: %s", label, body)
	}
}

// TestTPPublishManualSubmitGuard 验证四平台 submit-now 在任何状态下统一 409，
// 不写 submit_intent、不产生事件，也不触发任何桌面/浏览器派发；允许通道不受影响。
func TestTPPublishManualSubmitGuard(t *testing.T) {
	forbidden := []struct {
		platform string
		format   string
		title    string
		tags     []string
	}{
		{"xhs", "image_note", "提交红线小红书作品", []string{"测试"}},
		{"toutiao", "long_article", "提交红线头条作品", []string{"测试"}},
		{"bilibili", "long_video", "提交红线B站作品", []string{"测试"}},
		{"wechat_channels", "short_video", "视频号提交红线作品", []string{}},
	}
	for _, tc := range forbidden {
		tc := tc
		t.Run(tc.platform, func(t *testing.T) {
			a := tpManualGuardAccount(t, tc.platform, tc.format, "TP-B04-"+tc.platform)
			wk := publishTestWork(t, a, tc.title, 900, 1200, tc.tags)
			var task PublishTask
			switch tc.platform {
			case "bilibili":
				// B站清单要求成片视频与投稿分区：先补齐夹具，再 PATCH tid。
				tpManifestInsertPrimaryVideo(t, wk, strings.Repeat("a", 64), "demo.mp4")
				m := publishBuild(t, wk.ID.String(), "bilibili")
				merged := map[string]any{}
				for k, v := range m.Payload.Fields.PlatformFields {
					merged[k] = v
				}
				merged["tid"] = "17"
				merged["tid_label"] = "测试分区"
				var patched PublishManifest
				env.mustJSON(t, "PATCH", "/api/v1/works/"+wk.ID.String()+"/publish-manifests/bilibili",
					map[string]any{"platform_fields": merged}, &patched)
				if patched.ValidationState != "valid" {
					t.Fatalf("bilibili manifest after tid patch = %s, checks=%+v",
						patched.ValidationState, patched.Validation.Checks)
				}
				// 重建 manifest 会把 tid 重置为空，这里直接创建任务以保留已 PATCH 的分区。
				task = tpManualGuardCreateTask(t, wk, tc.platform, "desktop")
			case "wechat_channels":
				// 视频号清单要求双封面与成片视频；已有封面资产复用为竖版封面。
				var coverID uuid.UUID
				if err := env.srv.db.QueryRow(context.Background(),
					`SELECT cover_asset_id FROM work WHERE id=$1`, wk.ID).Scan(&coverID); err != nil {
					t.Fatal(err)
				}
				tpManifestInsertCloudCover(t, wk, "cover_portrait", Asset{ID: coverID})
				landscape := env.upload(t, wk.ID.String(), testPNG(960, 540))
				tpManifestInsertCloudCover(t, wk, "cover_landscape", landscape)
				tpManifestInsertPrimaryVideo(t, wk, strings.Repeat("b", 64), "clip.mp4")
				m := publishBuild(t, wk.ID.String(), "wechat_channels")
				if m.ValidationState != "valid" {
					t.Fatalf("wechat_channels manifest = %s, checks=%+v",
						m.ValidationState, m.Validation.Checks)
				}
				task = tpManualGuardCreateTask(t, wk, tc.platform, "desktop")
			default:
				task = p2CreateTask(t, a, wk, tc.platform, "desktop")
			}

			// 非 filled 也必须优先返回 direct_submit_not_supported，而不是状态错误。
			st0, body0 := env.doHeader("POST", "/api/v1/publish-tasks/"+task.ID.String()+"/submit-now", nil,
				map[string]string{"Idempotency-Key": "tp-b04-" + uuid.NewString()})
			tpManualGuardAssertRejected(t, tc.platform+" non-filled", st0, body0)

			p6TaskAt(t, task.ID, "filled", 3, 1, "desktop")
			eventsBefore := p2EventCount(t, task.ID)
			st, body := env.doHeader("POST", "/api/v1/publish-tasks/"+task.ID.String()+"/submit-now", nil,
				map[string]string{"Idempotency-Key": "tp-b04-" + uuid.NewString()})
			tpManualGuardAssertRejected(t, tc.platform+" filled", st, body)

			loaded, err := scanPublishTask(env.srv.db.QueryRow(context.Background(),
				`SELECT `+publishTaskCols+` FROM publish_task t WHERE t.id=$1`, task.ID))
			if err != nil {
				t.Fatal(err)
			}
			if intent, ok := publishTaskSubmitIntent(loaded.Evidence); ok && intent != nil {
				t.Fatalf("%s task must not receive submit_intent: %v", tc.platform, intent)
			}
			if loaded.State != "filled" || loaded.StateVersion != 3 {
				t.Fatalf("%s task mutated: state=%s version=%d", tc.platform, loaded.State, loaded.StateVersion)
			}
			if p2EventCount(t, task.ID) != eventsBefore {
				t.Fatalf("%s submit-now rejection must not append events", tc.platform)
			}
		})
	}

	// 允许通道（公众号桌面通道）行为不被误伤：非 filled 仍是状态错误，filled 正常排队意图。
	t.Run("allowed_wechat_mp", func(t *testing.T) {
		a := tpManualGuardAccount(t, "wechat_mp", "long_article", "TP-B04-公众号")
		wk := publishTestWork(t, a, "公众号提交通道不受影响", 900, 1200, []string{"测试"})
		task := p2CreateTask(t, a, wk, "wechat_mp", "desktop")

		st0, body0 := env.doHeader("POST", "/api/v1/publish-tasks/"+task.ID.String()+"/submit-now", nil,
			map[string]string{"Idempotency-Key": "tp-b04-" + uuid.NewString()})
		if st0 != http.StatusConflict || !strings.Contains(string(body0), "publish_task_state_invalid") {
			t.Fatalf("wechat_mp non-filled submit-now => %d %s, want 409 publish_task_state_invalid", st0, body0)
		}

		p6TaskAt(t, task.ID, "filled", 3, 1, "desktop")
		var out map[string]any
		env.mustJSONHeader(t, "POST", "/api/v1/publish-tasks/"+task.ID.String()+"/submit-now", nil, &out,
			map[string]string{"Idempotency-Key": "tp-b04-" + uuid.NewString()})
		if out["reason"] != "intent_queued" {
			t.Fatalf("wechat_mp submit-now reason = %v, want intent_queued", out["reason"])
		}
		intent, _ := out["intent"].(map[string]any)
		if intent == nil || intent["state"] != "queued" {
			t.Fatalf("wechat_mp submit intent = %v, want queued", intent)
		}
	})
}
