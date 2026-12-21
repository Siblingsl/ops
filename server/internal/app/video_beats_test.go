package app

import (
	"encoding/json"
	"net/http"
	"testing"
)

// D-01 / UD-01-3：分镜 PUT/GET 校验与落库。
func TestBeatsPutListAndValidate(t *testing.T) {
	wk := drWork(t, drAccount(t, "xhs", "分镜账号"), "分镜作品", "draft", nil)
	base := "/api/v1/works/" + wk.ID.String() + "/beats"

	beats := []map[string]any{
		{"beat_type": "hook", "chapter_title": "开场钩子", "start_sec": 0, "target_duration_sec": 8, "spoken_script": "前 3 秒抛出痛点", "visual_cue": "近景", "on_screen_text": "痛点是什么", "interaction_cue": "评论区接龙"},
		{"beat_type": "core_point", "chapter_title": "核心观点", "start_sec": 8, "target_duration_sec": 20, "spoken_script": "把做法拆成三步", "visual_cue": "步骤演示", "on_screen_text": "三步落地", "interaction_cue": ""},
	}
	var saved struct {
		Beats []beatRecord `json:"beats"`
	}
	env.mustJSON(t, "PUT", base, map[string]any{"beats": beats}, &saved)
	if len(saved.Beats) != 2 {
		t.Fatalf("保存分镜 = %d 拍，want 2", len(saved.Beats))
	}
	if saved.Beats[0].Origin != "human" {
		t.Fatal("人工 PUT 的分镜 origin 必须为 human")
	}

	var list struct {
		Beats []beatRecord `json:"beats"`
	}
	env.mustJSON(t, "GET", base, nil, &list)
	if len(list.Beats) != 2 || list.Beats[1].Position != 2 {
		t.Fatalf("GET 分镜 = %+v", list.Beats)
	}

	// 位置不连续 → 422。
	gap := []map[string]any{
		{"beat_type": "hook", "chapter_title": "A", "position": 1},
		{"beat_type": "cta", "chapter_title": "B", "position": 3},
	}
	if st, b := env.do("PUT", base, map[string]any{"beats": gap}); st != http.StatusUnprocessableEntity {
		t.Fatalf("位置不连续 => %d %s，want 422", st, b)
	}
	// 时间码递减 → 422。
	backward := []map[string]any{
		{"beat_type": "hook", "chapter_title": "A", "start_sec": 10},
		{"beat_type": "cta", "chapter_title": "B", "start_sec": 3},
	}
	if st, b := env.do("PUT", base, map[string]any{"beats": backward}); st != http.StatusUnprocessableEntity {
		t.Fatalf("时间码递减 => %d %s，want 422", st, b)
	}
}

// HC-02：没有作者填写的核心观点，不得调模型生成分镜（409 human_step_required / H-02）。
func TestBeatsGenerateRequiresViewpoint(t *testing.T) {
	wk := drWork(t, drAccount(t, "xhs", "观点前置账号"), "观点前置作品", "draft", nil)
	base := "/api/v1/works/" + wk.ID.String() + "/beats/generate"

	st, b := env.do("POST", base, map[string]any{})
	if st != http.StatusConflict {
		t.Fatalf("无观点生成 => %d %s，want 409", st, b)
	}
	var ae APIError
	_ = json.Unmarshal(b, &ae)
	if ae.Code != "human_step_required" {
		t.Fatalf("错误码 = %s，want human_step_required", ae.Code)
	}
	detail, _ := ae.Detail.(map[string]any)
	if detail["checkpoint"] != "H-02" {
		t.Fatalf("checkpoint = %v，want H-02", detail["checkpoint"])
	}

	// 观点补齐后：AI 只返回草稿计划，不落库覆盖最终稿。
	env.mustJSON(t, "PATCH", "/api/v1/works/"+wk.ID.String(), map[string]string{"viewpoint": "把复杂的事情拆成可执行的一小步"}, nil)
	env.llm.PushReplies(`{"beats":[{"beat_type":"hook","chapter_title":"开场钩子","start_sec":0,"target_duration_sec":8,"spoken_script":"先抛一个读者熟悉的场景","visual_cue":"","on_screen_text":"","interaction_cue":""}]}`)

	var out struct {
		Beats    []beatRecord `json:"beats"`
		Draft    bool         `json:"draft"`
		AICallID string       `json:"ai_call_id"`
	}
	env.mustJSON(t, "POST", base, map[string]any{}, &out)
	if !out.Draft || len(out.Beats) != 1 || out.Beats[0].Origin != "ai" {
		t.Fatalf("AI 草稿 = %+v", out.Beats)
	}
	if out.AICallID == "" {
		t.Fatal("AI 任务调用未登记 ai_call")
	}

	// 草稿不得覆盖已落库分镜：GET 仍为空。
	var list struct {
		Beats []beatRecord `json:"beats"`
	}
	env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String()+"/beats", nil, &list)
	if len(list.Beats) != 0 {
		t.Fatalf("AI 草稿不得落库，已落库 %d 拍", len(list.Beats))
	}
}

// SRT 反推：解析字幕生成草稿节拍，不落库；空/非法字幕 422。
func TestBeatsFromSubtitle(t *testing.T) {
	wk := drWork(t, drAccount(t, "xhs", "字幕反推账号"), "字幕反推作品", "draft", nil)
	base := "/api/v1/works/" + wk.ID.String() + "/beats/from-subtitle"

	srt := "1\n00:00:01,000 --> 00:00:03,000\n第一句台词\n\n2\n00:00:03,500 --> 00:00:06,000\n第二句台词"
	var out struct {
		Beats []beatRecord `json:"beats"`
		Draft bool         `json:"draft"`
	}
	env.mustJSON(t, "POST", base, map[string]string{"subtitle": srt}, &out)
	if !out.Draft || len(out.Beats) != 2 {
		t.Fatalf("字幕反推 = %+v", out.Beats)
	}
	if out.Beats[0].BeatType != "hook" || out.Beats[1].BeatType != "cta" {
		t.Fatalf("首拍/末拍类型 = %s/%s", out.Beats[0].BeatType, out.Beats[1].BeatType)
	}
	if out.Beats[0].StartSec == nil || *out.Beats[0].StartSec != 1.0 {
		t.Fatalf("首拍时间码 = %v", out.Beats[0].StartSec)
	}

	if st, b := env.do("POST", base, map[string]string{"subtitle": "  "}); st != http.StatusUnprocessableEntity {
		t.Fatalf("空字幕 => %d %s，want 422", st, b)
	}
	if st, b := env.do("POST", base, map[string]string{"subtitle": "没有时间轴的纯文本"}); st != http.StatusUnprocessableEntity {
		t.Fatalf("非法字幕 => %d %s，want 422", st, b)
	}

	// 反推草稿经人工 PUT 后才落库。
	env.mustJSON(t, "PUT", "/api/v1/works/"+wk.ID.String()+"/beats", map[string]any{"beats": out.Beats}, nil)
	var list struct {
		Beats []beatRecord `json:"beats"`
	}
	env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String()+"/beats", nil, &list)
	if len(list.Beats) != 2 {
		t.Fatalf("人工确认后落库 = %d 拍，want 2", len(list.Beats))
	}
}

// viewer 对分镜写操作 403。
func TestBeatsViewerForbidden(t *testing.T) {
	wk := drWork(t, drAccount(t, "xhs", "分镜访客账号"), "分镜访客作品", "draft", nil)
	base := "/api/v1/works/" + wk.ID.String() + "/beats"

	var inv struct {
		Code string `json:"code"`
	}
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": "viewer", "max_uses": 3, "days": 7}, &inv)
	viewer := env.registerClient(t, "beats-viewer", testPassword)
	defer viewer.restore(env)
	if st, body := viewer.do("POST", "/api/v1/workspaces/join", map[string]any{"code": inv.Code, "switch": true}); st != 200 {
		t.Fatalf("viewer 加入: %d %s", st, body)
	}
	if st, b := viewer.do("PUT", base, map[string]any{"beats": []any{}}); st != http.StatusForbidden {
		t.Fatalf("viewer PUT => %d %s，want 403", st, b)
	}
	if st, b := viewer.do("POST", base+"/generate", map[string]any{}); st != http.StatusForbidden {
		t.Fatalf("viewer generate => %d %s，want 403", st, b)
	}
}
