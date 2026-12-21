package app

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"ops/internal/platformfmt"
)

// D-05 / UD-05-2：beats ↔ 口播稿纯函数互转与确定性测试。

func TestVideoBeatsToScript(t *testing.T) {
	beats := []beatRecord{
		{Position: 1, BeatType: "hook", ChapterTitle: "开场钩子", StartSec: ptrFloat64(0),
			SpokenScript: "先抛一个熟悉的场景", VisualCue: "近景", OnScreenText: "痛点是什么", InteractionCue: "评论区接龙"},
		{Position: 2, BeatType: "core_point", ChapterTitle: "核心观点", StartSec: ptrFloat64(8),
			TargetDurationSec: ptrFloat64(20), SpokenScript: "把做法拆成三步", VisualCue: "步骤演示"},
	}
	script := beatsToScript(beats)
	for _, want := range []string{"# 口播脚本", "## 00:00 开场钩子", "- 口播：先抛一个熟悉的场景", "- 画面：近景",
		"- 花字：痛点是什么", "- 互动：评论区接龙", "## 00:08 核心观点", "- 口播：把做法拆成三步"} {
		if !strings.Contains(script, want) {
			t.Fatalf("脚本缺少 %q\n%s", want, script)
		}
	}
}

func TestVideoScriptToBeats(t *testing.T) {
	script := `# 口播脚本

## 00:00 开场钩子
- 口播：先抛一个熟悉的场景
- 画面：近景

## 00:08 核心观点
- 口播：把做法拆成三步
- 花字：三步落地

## 00:28 收尾
- 口播：总结一下，欢迎评论区交流
`
	beats := scriptToBeats(script)
	if len(beats) != 3 {
		t.Fatalf("解析 beats = %d，want 3", len(beats))
	}
	if beats[0].BeatType != "hook" || beats[2].BeatType != "cta" || beats[1].BeatType != "context" {
		t.Fatalf("节拍类型 = %s/%s/%s", beats[0].BeatType, beats[1].BeatType, beats[2].BeatType)
	}
	if beats[0].ChapterTitle != "开场钩子" || beats[1].ChapterTitle != "核心观点" || beats[2].ChapterTitle != "收尾" {
		t.Fatalf("章节标题 = %+v", beats)
	}
	if beats[0].StartSec == nil || *beats[0].StartSec != 0 || beats[1].StartSec == nil || *beats[1].StartSec != 8 {
		t.Fatalf("时间码解析错误 = %+v", beats)
	}
	if beats[0].SpokenScript != "先抛一个熟悉的场景" || beats[2].SpokenScript != "总结一下，欢迎评论区交流" {
		t.Fatalf("口播文案 = %+v", beats)
	}
	if beats[1].OnScreenText != "三步落地" {
		t.Fatalf("花字解析错误 = %q", beats[1].OnScreenText)
	}
	if beats[0].Origin != "human" {
		t.Fatalf("候选 beats origin = %q，want human", beats[0].Origin)
	}
}

func TestVideoScriptToBeatsParagraphFallback(t *testing.T) {
	script := "第一段先讲背景。\n\n第二段给出做法。\n\n第三段做总结。"
	beats := scriptToBeats(script)
	if len(beats) != 3 {
		t.Fatalf("段落切分 = %d，want 3", len(beats))
	}
	if beats[0].BeatType != "hook" || beats[2].BeatType != "cta" {
		t.Fatalf("首尾节拍类型错误 = %s/%s", beats[0].BeatType, beats[2].BeatType)
	}
}

func ptrFloat64(v float64) *float64 { return &v }

// TestVideoSliceCandidates：beats 派生切片时间码；无 beats 时按时长等分兜底。
func TestVideoSliceCandidates(t *testing.T) {
	beats := []beatRecord{
		{Position: 1, ChapterTitle: "开场", StartSec: ptrFloat64(0), TargetDurationSec: ptrFloat64(10), SpokenScript: "第一句钩子。第二句补充。"},
		{Position: 2, ChapterTitle: "中段", StartSec: ptrFloat64(10), TargetDurationSec: ptrFloat64(20), SpokenScript: "展开讲解。"},
	}
	cands := buildSliceCandidates(beats, 30)
	if len(cands) != 2 {
		t.Fatalf("候选切片 = %d，want 2", len(cands))
	}
	if cands[0].StartSec != 0 || cands[0].EndSec != 10 || cands[1].StartSec != 10 || cands[1].EndSec != 30 {
		t.Fatalf("时间码 = %+v", cands)
	}
	if cands[0].Title != "开场" || !strings.Contains(cands[0].HookText, "第一句钩子") {
		t.Fatalf("标题/钩子 = %+v", cands[0])
	}
	if cands[0].Source != "beat" {
		t.Fatalf("来源 = %q，want beat", cands[0].Source)
	}

	auto := buildSliceCandidates(nil, 90)
	if len(auto) == 0 || len(auto) > maxSliceCandidates {
		t.Fatalf("兜底切片数量 = %d", len(auto))
	}
	if auto[0].Source != "auto" {
		t.Fatalf("兜底来源 = %q，want auto", auto[0].Source)
	}
}

// TestVideoDeriveTargetsCrossPlatform：HC-09 不变量——任何派生目标平台都不得等于来源平台。
func TestVideoDeriveTargetsCrossPlatform(t *testing.T) {
	for _, p := range platformfmt.Platforms() {
		platform := p.Key
		for _, def := range platformfmt.Formats(platform, false) {
			for _, target := range platformfmt.DeriveTargets(platform, def.Key) {
				pf, fmt, ok := strings.Cut(target, ":")
				if !ok {
					t.Fatalf("非法目标键 %s", target)
				}
				if pf == platform {
					t.Fatalf("HC-09 违反：%s:%s 派生到同平台 %s", platform, def.Key, target)
				}
				if _, ok := platformfmt.Def(pf, fmt); !ok {
					t.Fatalf("目标 %s 未在注册表登记", target)
				}
			}
		}
	}
}

// --- HTTP 层（由测试本地注册路由；UINT-W6 在 server.go 接线后走生产路由）---

func deriveTestRouter(id *identity) *httptest.Server {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			ctx := context.WithValue(req.Context(), ctxMember, id)
			next.ServeHTTP(w, req.WithContext(ctx))
		})
	})
	r.Route("/api/v1", func(r chi.Router) {
		registerVideoDeriveRoutes(r, env.srv)
	})
	return httptest.NewServer(r)
}

func deriveSeedWork(t *testing.T) (uuid.UUID, identity) {
	wk := drWork(t, drAccount(t, "wechat_mp", "派生账号"), "派生作品", "drafting", nil)
	var wsID uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT a.workspace_id FROM work w JOIN platform_account a ON a.id=w.account_id WHERE w.id=$1`,
		wk.ID).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	return wk.ID, identity{WorkspaceID: wsID, Role: "editor", UserID: uuid.Nil}
}

func TestVideoDeriveTargetsHandler(t *testing.T) {
	workID, id := deriveSeedWork(t)
	hs := deriveTestRouter(&id)
	defer hs.Close()

	st, body := httpGet(t, hs.URL+"/api/v1/works/"+workID.String()+"/derive-targets")
	if st != http.StatusOK {
		t.Fatalf("derive-targets => %d %s", st, body)
	}
	var view struct {
		SourcePlatform string `json:"source_platform"`
		SourceFormat   string `json:"source_format"`
		Targets        []struct {
			Platform  string `json:"platform"`
			Format    string `json:"format"`
			Available bool   `json:"available"`
			Planned   bool   `json:"planned"`
		} `json:"targets"`
	}
	if err := json.Unmarshal(body, &view); err != nil {
		t.Fatal(err)
	}
	if view.SourcePlatform != "wechat_mp" || view.SourceFormat != "long_article" {
		t.Fatalf("来源 = %+v", view)
	}
	if len(view.Targets) == 0 {
		t.Fatal("派生目标建议为空")
	}
	for _, target := range view.Targets {
		if target.Platform == "wechat_mp" {
			t.Fatalf("同平台派生目标未被拒绝：%+v", target)
		}
	}
}

func TestVideoScriptPreviewHandler(t *testing.T) {
	workID, id := deriveSeedWork(t)
	hs := deriveTestRouter(&id)
	defer hs.Close()

	beats := []map[string]any{
		{"beat_type": "hook", "chapter_title": "开场", "start_sec": 0, "target_duration_sec": 8, "spoken_script": "先抛痛点"},
		{"beat_type": "cta", "chapter_title": "收尾", "start_sec": 8, "spoken_script": "欢迎留言"},
	}
	st, body := httpPost(t, hs.URL+"/api/v1/works/"+workID.String()+"/script-preview", map[string]any{"beats": beats})
	if st != http.StatusOK {
		t.Fatalf("beats→脚本 => %d %s", st, body)
	}
	var out struct {
		Script string `json:"script"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.Script, "开场") || !strings.Contains(out.Script, "先抛痛点") {
		t.Fatalf("脚本渲染错误：%s", out.Script)
	}

	st, body = httpPost(t, hs.URL+"/api/v1/works/"+workID.String()+"/script-preview",
		map[string]any{"script": "## 00:00 第一章\n- 口播：第一句\n\n## 00:10 第二章\n- 口播：第二句"})
	if st != http.StatusOK {
		t.Fatalf("脚本→beats => %d %s", st, body)
	}
	var beatsOut struct {
		Beats []beatRecord `json:"beats"`
		Draft bool         `json:"draft"`
	}
	if err := json.Unmarshal(body, &beatsOut); err != nil {
		t.Fatal(err)
	}
	if len(beatsOut.Beats) != 2 || !beatsOut.Draft {
		t.Fatalf("候选 beats = %+v draft=%v", beatsOut.Beats, beatsOut.Draft)
	}

	// 二选一校验：同时提供 beats 与 script → 422。
	st, _ = httpPost(t, hs.URL+"/api/v1/works/"+workID.String()+"/script-preview",
		map[string]any{"beats": beats, "script": "x"})
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("同时入参 => %d，want 422", st)
	}
}

func TestVideoSliceSaveListDelete(t *testing.T) {
	workID, id := deriveSeedWork(t)
	hs := deriveTestRouter(&id)
	defer hs.Close()

	// 先落两条 beats，预览应基于 beats 生成候选。
	env.mustJSON(t, "PUT", "/api/v1/works/"+workID.String()+"/beats", map[string]any{
		"beats": []map[string]any{
			{"beat_type": "hook", "chapter_title": "开场", "start_sec": 0, "target_duration_sec": 10, "spoken_script": "钩子一句"},
			{"beat_type": "cta", "chapter_title": "收尾", "start_sec": 10, "target_duration_sec": 15, "spoken_script": "收尾一句"},
		},
	}, nil)

	st, body := httpGet(t, hs.URL+"/api/v1/works/"+workID.String()+"/slice-lists/preview")
	if st != http.StatusOK {
		t.Fatalf("预览 => %d %s", st, body)
	}
	var preview struct {
		Candidates []sliceCandidate `json:"candidates"`
	}
	if err := json.Unmarshal(body, &preview); err != nil {
		t.Fatal(err)
	}
	if len(preview.Candidates) != 2 {
		t.Fatalf("候选 = %d，want 2", len(preview.Candidates))
	}

	// 显式选中两条保存。
	slices := []map[string]any{
		{"start_sec": 0, "end_sec": 10, "title": "开场切片", "hook_text": "钩子一句", "subtitle_suggestion": "开场字幕"},
		{"start_sec": 10, "end_sec": 25, "title": "收尾切片", "hook_text": "收尾一句", "subtitle_suggestion": "收尾字幕"},
	}
	st, body = httpPost(t, hs.URL+"/api/v1/works/"+workID.String()+"/slice-lists", map[string]any{"slices": slices})
	if st != http.StatusOK {
		t.Fatalf("保存 => %d %s", st, body)
	}
	var saved struct {
		Slices []sliceRecord `json:"slices"`
	}
	if err := json.Unmarshal(body, &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.Slices) != 2 || saved.Slices[0].Position != 1 || saved.Slices[1].Position != 2 {
		t.Fatalf("已保存切片 = %+v", saved.Slices)
	}

	st, body = httpGet(t, hs.URL+"/api/v1/works/"+workID.String()+"/slice-lists")
	if st != http.StatusOK {
		t.Fatalf("查询 => %d %s", st, body)
	}
	var list struct {
		Slices []sliceRecord `json:"slices"`
	}
	if err := json.Unmarshal(body, &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Slices) != 2 {
		t.Fatalf("清单 = %d，want 2", len(list.Slices))
	}

	// 删除单条。
	st, body = httpDelete(t, hs.URL+"/api/v1/works/"+workID.String()+"/slice-lists/"+list.Slices[0].ID.String())
	if st != http.StatusOK {
		t.Fatalf("删除 => %d %s", st, body)
	}
	st, body = httpGet(t, hs.URL+"/api/v1/works/"+workID.String()+"/slice-lists")
	if err := json.Unmarshal(body, &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Slices) != 1 {
		t.Fatalf("删除后清单 = %d，want 1", len(list.Slices))
	}

	// 非法时间码 → 422。
	st, _ = httpPost(t, hs.URL+"/api/v1/works/"+workID.String()+"/slice-lists",
		map[string]any{"slices": []map[string]any{{"start_sec": 10, "end_sec": 10}}})
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("非法时间码 => %d，want 422", st)
	}
}

func TestVideoTopicReviewHandler(t *testing.T) {
	workID, id := deriveSeedWork(t)
	hs := deriveTestRouter(&id)
	defer hs.Close()

	st, body := httpGet(t, hs.URL+"/api/v1/works/"+workID.String()+"/topic-review")
	if st != http.StatusOK {
		t.Fatalf("topic-review => %d %s", st, body)
	}
	var result struct {
		Works []struct {
			WorkID  uuid.UUID `json:"work_id"`
			Platform string   `json:"platform"`
			FormatLabel string `json:"format_label"`
		} `json:"works"`
		Summary map[string]any `json:"summary"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Works) == 0 {
		t.Fatal("复盘作品列表为空")
	}
	found := false
	for _, w := range result.Works {
		if w.WorkID == workID {
			found = true
		}
	}
	if !found {
		t.Fatal("复盘结果未包含来源作品")
	}
	if result.Summary["works"] == nil {
		t.Fatal("汇总缺少 works 计数")
	}
}

func httpGet(t *testing.T, url string) (int, []byte) {
	t.Helper()
	resp, err := http.DefaultClient.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func httpPost(t *testing.T, url string, body any) (int, []byte) {
	t.Helper()
	raw, _ := json.Marshal(body)
	resp, err := http.Post(url, "application/json", strings.NewReader(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func httpDelete(t *testing.T, url string) (int, []byte) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodDelete, url, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}
