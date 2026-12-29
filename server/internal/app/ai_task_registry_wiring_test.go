package app

// AI-03（docs/53 §4.3，docs/52 §4.5/§4.8 S-01）：model_settings.go 与 ai_task_registry.go
// 的接线契约测试。
//
// 覆盖：
//   - GET /model-routes 列表与注册表 aiTaskTypes() 一致：原 65 项顺序/文案快照不变，
//     Q2=A 追加 daily_brief / skill_distill / video_beat_generate 共 68 项；
//     image_alt 别名与 hot_search 外部项不生成路由行；
//   - 响应每行 JSON 字段集合与键顺序保持旧契约（仅 6 个旧字段，不 additive group/requires）；
//   - PUT /model-routes 接受 3 个新真实任务、拒绝未知 task_type 及别名/外部项；
//   - 旧客户端全量 65 行请求仍合法，空 provider 删除行、备用模型配对语义不变；
//   - 保留的 taskTypes 变量与 taskLabel 包装函数行为兼容（含别名/外部项/未知回退）。
//
// 测试共享 ops_test 库（包内测试串行，无 t.Parallel）；凡 PUT 改动的路由均在结束时
// 按测试开始时快照原样恢复，避免污染后续 ux01 等用例依赖的种子 default 路由。

import (
	"bytes"
	"context"
	"encoding/json"
	"reflect"
	"testing"

	"github.com/google/uuid"
)

// wiringRouteRow 与 getRoutes 的 Route 结构同形（仅用于解码断言，不替代生产结构）。
type wiringRouteRow struct {
	TaskType           string     `json:"task_type"`
	Label              string     `json:"label"`
	ProviderID         *uuid.UUID `json:"provider_id"`
	Model              string     `json:"model"`
	FallbackProviderID *uuid.UUID `json:"fallback_provider_id"`
	FallbackModel      string     `json:"fallback_model"`
}

// wiringRouteJSONKeys 按 JSON 原文顺序提取对象键，用于锁定旧字段顺序。
func wiringRouteJSONKeys(t *testing.T, raw json.RawMessage) []string {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(raw))
	open, err := dec.Token()
	if err != nil || open != json.Delim('{') {
		t.Fatalf("路由行应为 JSON 对象：%v raw=%s", err, raw)
	}
	keys := []string{}
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			t.Fatalf("读取路由行键失败：%v", err)
		}
		keys = append(keys, keyTok.(string))
		var val json.RawMessage
		if err := dec.Decode(&val); err != nil {
			t.Fatalf("读取路由行值失败：%v", err)
		}
	}
	return keys
}

func wiringRouteMap(rows []wiringRouteRow) map[string]wiringRouteRow {
	out := make(map[string]wiringRouteRow, len(rows))
	for _, row := range rows {
		out[row.TaskType] = row
	}
	return out
}

type wiringRouteSnapshot struct {
	TaskType           string
	ProviderID         *uuid.UUID
	Model              string
	FallbackProviderID *uuid.UUID
	FallbackModel      string
}

// wiringSnapshotModelRoutes 快照当前工作区全部 model_route 行。
func wiringSnapshotModelRoutes(t *testing.T, ws uuid.UUID) []wiringRouteSnapshot {
	t.Helper()
	rows, err := env.srv.db.Query(context.Background(), `
		SELECT task_type, provider_id, model, fallback_provider_id, fallback_model
		FROM model_route WHERE workspace_id=$1 ORDER BY task_type`, ws)
	if err != nil {
		t.Fatalf("快照 model_route 失败：%v", err)
	}
	defer rows.Close()
	var snap []wiringRouteSnapshot
	for rows.Next() {
		var r wiringRouteSnapshot
		if err := rows.Scan(&r.TaskType, &r.ProviderID, &r.Model, &r.FallbackProviderID, &r.FallbackModel); err != nil {
			t.Fatalf("扫描快照失败：%v", err)
		}
		snap = append(snap, r)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return snap
}

// wiringRestoreModelRoutes 清空并按快照恢复工作区路由（仅测试清理使用）。
func wiringRestoreModelRoutes(t *testing.T, ws uuid.UUID, snap []wiringRouteSnapshot) {
	t.Helper()
	ctx := context.Background()
	if _, err := env.srv.db.Exec(ctx, `DELETE FROM model_route WHERE workspace_id=$1`, ws); err != nil {
		t.Errorf("恢复路由前清空失败：%v", err)
		return
	}
	for _, r := range snap {
		if _, err := env.srv.db.Exec(ctx, `
			INSERT INTO model_route (workspace_id, task_type, provider_id, model, fallback_provider_id, fallback_model)
			VALUES ($1,$2,$3,$4,$5,$6)`,
			ws, r.TaskType, r.ProviderID, r.Model, r.FallbackProviderID, r.FallbackModel); err != nil {
			t.Errorf("恢复路由 %s 失败：%v", r.TaskType, err)
			return
		}
	}
}

// wiringCreateProvider 创建仅本测试使用的供应商；清理顺序由调用方保证（先注册路由恢复，
// 再注册本供应商清理，LIFO 下恢复先于供应商删除执行）。
func wiringCreateProvider(t *testing.T) *Provider {
	t.Helper()
	env.reauth(t)
	var p Provider
	env.mustJSON(t, "POST", "/api/v1/model-providers", map[string]any{
		"name":     "AI-03 wiring 模拟供应商",
		"base_url": env.mock.URL + "/v1",
		"api_key":  "wiring-test-key",
		"models":   []string{"mock-writer", "mock-fast"},
	}, &p)
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = env.srv.db.Exec(ctx, `DELETE FROM model_route WHERE provider_id=$1`, p.ID)
		_, _ = env.srv.db.Exec(ctx, `DELETE FROM model_provider WHERE id=$1`, p.ID)
	})
	return &p
}

// TestAITaskRegistryWiringGetRoutesMatchesRegistry 验证 GET 列表、顺序、字段形状与注册表一致。
func TestAITaskRegistryWiringGetRoutesMatchesRegistry(t *testing.T) {
	var rawRows []json.RawMessage
	env.mustJSON(t, "GET", "/api/v1/model-routes", nil, &rawRows)
	if len(rawRows) != 68 {
		t.Fatalf("Q2=A：GET /model-routes 应为 68 行，got %d", len(rawRows))
	}

	var rows []wiringRouteRow
	for _, raw := range rawRows {
		var row wiringRouteRow
		if err := json.Unmarshal(raw, &row); err != nil {
			t.Fatalf("解码路由行失败：%v raw=%s", err, raw)
		}
		rows = append(rows, row)
	}

	wantTypes := aiTaskTypes()
	if len(wantTypes) != 68 {
		t.Fatalf("aiTaskTypes() 应为 68，got %d", len(wantTypes))
	}
	for i, wantType := range wantTypes {
		if rows[i].TaskType != wantType {
			t.Fatalf("第 %d 行 task_type 顺序不一致：got %q, want %q", i, rows[i].TaskType, wantType)
		}
		if rows[i].Label != aiTaskLabel(wantType) {
			t.Fatalf("第 %d 行 %s label 不一致：got %q, want %q", i, wantType, rows[i].Label, aiTaskLabel(wantType))
		}
	}

	// 旧 65 项顺序与中文文案快照（独立 oracle，见 ai_task_registry_test.go）。
	if len(legacyTaskTypes65) != 65 {
		t.Fatalf("测试 oracle 应为 65 项，got %d", len(legacyTaskTypes65))
	}
	for i, want := range legacyTaskTypes65 {
		if rows[i].TaskType != want.Type || rows[i].Label != want.Label {
			t.Fatalf("旧 65 项第 %d 行漂移：got {%q,%q}, want {%q,%q}",
				i, rows[i].TaskType, rows[i].Label, want.Type, want.Label)
		}
	}
	wantNew := []string{"daily_brief", "skill_distill", "video_beat_generate"}
	for i, want := range wantNew {
		if rows[65+i].TaskType != want {
			t.Fatalf("新增任务第 %d 行应为 %q，got %q", i, want, rows[65+i].TaskType)
		}
	}

	// image_alt 别名与 hot_search 外部项不得作为路由行返回。
	for _, row := range rows {
		if row.TaskType == "image_alt" || row.TaskType == "hot_search" {
			t.Fatalf("GET /model-routes 不得包含别名/外部项路由行：%s", row.TaskType)
		}
	}

	// 每行 JSON 字段集合与键顺序锁定为旧 6 字段（不加 group/requires 等 additive 字段）。
	wantKeys := []string{"task_type", "label", "provider_id", "model", "fallback_provider_id", "fallback_model"}
	for i, raw := range rawRows {
		if got := wiringRouteJSONKeys(t, raw); !reflect.DeepEqual(got, wantKeys) {
			t.Fatalf("第 %d 行 JSON 键顺序/集合变化：got %v, want %v", i, got, wantKeys)
		}
	}

	// 保留的 taskTypes 变量必须由注册表派生为同形状 68 项，供 desktop_models.go 等消费方零 diff。
	if len(taskTypes) != 68 {
		t.Fatalf("taskTypes 变量应为 68 项，got %d", len(taskTypes))
	}
	if !reflect.DeepEqual(taskTypes[:65], legacyTaskTypes65) {
		t.Fatal("taskTypes 前 65 项与旧快照不一致")
	}
	for i, want := range wantNew {
		if taskTypes[65+i].Type != want {
			t.Fatalf("taskTypes 第 %d 项应为 %q，got %q", 65+i, want, taskTypes[65+i].Type)
		}
	}
}

// TestAITaskRegistryWiringTaskLabelCompat 锁定保留函数 taskLabel 的兼容文案与回退。
func TestAITaskRegistryWiringTaskLabelCompat(t *testing.T) {
	for _, want := range legacyTaskTypes65 {
		if got := taskLabel(want.Type); got != want.Label {
			t.Fatalf("taskLabel(%q) = %q, want %q", want.Type, got, want.Label)
		}
	}
	if got := taskLabel("image_alt"); got != "图片替代文字建议" {
		t.Fatalf("image_alt 别名文案变化：%q", got)
	}
	if got := taskLabel("hot_search"); got != "原生联网搜索" {
		t.Fatalf("hot_search 外部项文案变化：%q", got)
	}
	if got := taskLabel("totally_unknown_task"); got != "totally_unknown_task" {
		t.Fatalf("未知任务应回退原值，got %q", got)
	}
}

// TestAITaskRegistryWiringPutNewTasksAndRejectUnknown 验证 PUT 白名单与新任务可写。
func TestAITaskRegistryWiringPutNewTasksAndRejectUnknown(t *testing.T) {
	ws := env.wsID(t)
	snap := wiringSnapshotModelRoutes(t, ws)
	t.Cleanup(func() { wiringRestoreModelRoutes(t, ws, snap) })
	p := wiringCreateProvider(t)

	newTasks := []string{"daily_brief", "skill_distill", "video_beat_generate"}
	req := make([]map[string]any, 0, len(newTasks))
	for _, taskType := range newTasks {
		req = append(req, map[string]any{
			"task_type":   taskType,
			"provider_id": p.ID.String(),
			"model":       "mock-writer",
		})
	}
	var resp []wiringRouteRow
	env.mustJSON(t, "PUT", "/api/v1/model-routes", req, &resp)
	if len(resp) != 68 {
		t.Fatalf("PUT 响应应返回 68 行列表，got %d", len(resp))
	}
	by := wiringRouteMap(resp)
	for _, taskType := range newTasks {
		row, ok := by[taskType]
		if !ok {
			t.Fatalf("PUT 响应缺少新任务 %s", taskType)
		}
		if row.ProviderID == nil || *row.ProviderID != p.ID || row.Model != "mock-writer" {
			t.Fatalf("%s 保存结果不符：%+v", taskType, row)
		}
		var n int
		if err := env.srv.db.QueryRow(context.Background(),
			`SELECT count(*) FROM model_route WHERE workspace_id=$1 AND task_type=$2 AND provider_id=$3 AND model=$4`,
			ws, taskType, p.ID, "mock-writer").Scan(&n); err != nil || n != 1 {
			t.Fatalf("%s 未持久化：n=%d err=%v", taskType, n, err)
		}
	}

	// 未知 task_type 拒绝（错误码沿用 validation_failed，语义不变）。
	env.expectErr(t, "PUT", "/api/v1/model-routes", []map[string]any{{
		"task_type": "totally_unknown_task", "provider_id": p.ID.String(), "model": "mock-writer",
	}}, "validation_failed")

	// 别名与外部配置项不是路由键，同样拒绝写入 model_route。
	for _, excluded := range []string{"image_alt", "hot_search"} {
		env.expectErr(t, "PUT", "/api/v1/model-routes", []map[string]any{{
			"task_type": excluded, "provider_id": p.ID.String(), "model": "mock-writer",
		}}, "validation_failed")
	}

	// 被拒绝的键不得出现在 GET 列表。
	var after []wiringRouteRow
	env.mustJSON(t, "GET", "/api/v1/model-routes", nil, &after)
	for _, row := range after {
		if row.TaskType == "totally_unknown_task" || row.TaskType == "image_alt" || row.TaskType == "hot_search" {
			t.Fatalf("被拒绝的任务键出现在 GET 列表：%s", row.TaskType)
		}
	}
}

// TestAITaskRegistryWiringLegacyFullRequestAndDeleteSemantics 验证旧全量 65 行请求兼容、
// 空 provider 删除行与备用模型配对校验语义不变。
func TestAITaskRegistryWiringLegacyFullRequestAndDeleteSemantics(t *testing.T) {
	ws := env.wsID(t)
	snap := wiringSnapshotModelRoutes(t, ws)
	t.Cleanup(func() { wiringRestoreModelRoutes(t, ws, snap) })
	p := wiringCreateProvider(t)

	// 旧桌面/旧客户端在 Q2=A 前提交的全量 65 行数组（仅旧字段，每行带供应商与模型）。
	full := make([]map[string]any, 0, len(legacyTaskTypes65))
	for _, want := range legacyTaskTypes65 {
		full = append(full, map[string]any{
			"task_type":   want.Type,
			"provider_id": p.ID.String(),
			"model":       "mock-writer",
		})
	}
	var resp []wiringRouteRow
	env.mustJSON(t, "PUT", "/api/v1/model-routes", full, &resp)
	if len(resp) != 68 {
		t.Fatalf("旧全量请求成功后应返回 68 行，got %d", len(resp))
	}
	by := wiringRouteMap(resp)
	for _, want := range legacyTaskTypes65 {
		row, ok := by[want.Type]
		if !ok || row.ProviderID == nil || *row.ProviderID != p.ID || row.Model != "mock-writer" {
			t.Fatalf("旧全量请求未正确保存 %s：ok=%v row=%+v", want.Type, ok, row)
		}
	}

	// 备用供应商/模型配对字段仍可保存并在响应中原样返回。
	var fbResp []wiringRouteRow
	env.mustJSON(t, "PUT", "/api/v1/model-routes", []map[string]any{{
		"task_type":            "summary",
		"provider_id":          p.ID.String(),
		"model":                "mock-writer",
		"fallback_provider_id": p.ID.String(),
		"fallback_model":       "mock-fast",
	}}, &fbResp)
	fb := wiringRouteMap(fbResp)["summary"]
	if fb.FallbackProviderID == nil || *fb.FallbackProviderID != p.ID || fb.FallbackModel != "mock-fast" {
		t.Fatalf("备用模型配对保存/返回异常：%+v", fb)
	}

	// 空 provider + 空 model 仍表示删除该任务路由行（旧语义不变）。
	var delResp []wiringRouteRow
	env.mustJSON(t, "PUT", "/api/v1/model-routes", []map[string]any{{
		"task_type":   "title",
		"provider_id": nil,
		"model":       "",
	}}, &delResp)
	title := wiringRouteMap(delResp)["title"]
	if title.ProviderID != nil || title.Model != "" {
		t.Fatalf("空 provider 应删除路由行并返回空值行：%+v", title)
	}
	var n int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM model_route WHERE workspace_id=$1 AND task_type='title'`, ws).Scan(&n); err != nil || n != 0 {
		t.Fatalf("title 路由行应已删除：n=%d err=%v", n, err)
	}

	// 旧语义：备用供应商/模型任一缺失时整体归一化为空（服务端不做配对强校验，
	// 配对强校验在 PUT /desktop/routes；此处仅锁定归一化行为不被本次改造改变）。
	var clearFb []wiringRouteRow
	env.mustJSON(t, "PUT", "/api/v1/model-routes", []map[string]any{{
		"task_type":            "summary",
		"provider_id":          p.ID.String(),
		"model":                "mock-writer",
		"fallback_provider_id": p.ID.String(),
	}}, &clearFb)
	cleared := wiringRouteMap(clearFb)["summary"]
	if cleared.FallbackProviderID != nil || cleared.FallbackModel != "" {
		t.Fatalf("备用字段缺失时应归一化为空：%+v", cleared)
	}
}
