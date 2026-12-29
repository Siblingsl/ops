package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// AI-07（docs/53 §4.7、docs/52 §4.4 S-03）：服务器自检 detail 统一结构测试。
// 覆盖：落库 JSON 合法且含 7 探针/derived/criteria/tested_at、旧顶层字符串键保留、
// 核心判定 chat && tools && vision 语义不变（tools/vision 失败、仅 image/json 失败）、
// 旧版 detail JSON 读取兼容。不改变任何探针实现与 last_test_ok/tools_ok/vision_ok 计算。

// TestSelftestDetailPersistedStructure 走真实 HTTP 自检并回读 model_capability.detail。
func TestSelftestDetailPersistedStructure(t *testing.T) {
	env.reauth(t)
	resetMockLLMQueue(t)
	var created Provider
	env.mustJSON(t, "POST", "/api/v1/model-providers", map[string]any{
		"name": "AI-07 detail 统一", "base_url": env.mock.URL + "/v1", "api_key": "selftest-detail-key",
		"models": []string{"mock-writer"},
	}, &created)
	t.Cleanup(func() {
		env.do("DELETE", "/api/v1/model-providers/"+created.ID.String(), map[string]any{"confirm": true})
	})

	var resp struct {
		OK       bool            `json:"ok"`
		ChatOK   bool            `json:"chat_ok"`
		ToolsOK  bool            `json:"tools_ok"`
		VisionOK bool            `json:"vision_ok"`
		CoreOK   bool            `json:"core_ok"`
		Results  []selftestProbe `json:"results"`
	}
	env.mustJSON(t, "POST", "/api/v1/model-providers/"+created.ID.String()+"/selftest",
		map[string]any{"model": "mock-writer"}, &resp)
	if !resp.ChatOK || !resp.ToolsOK || !resp.VisionOK || !resp.CoreOK || !resp.OK {
		t.Fatalf("mock-writer 核心三项与 ok 应保持通过：%+v", resp)
	}

	var raw []byte
	var toolsCol, visionCol, lastTestOK bool
	err := env.srv.db.QueryRow(context.Background(), `
		SELECT c.detail, c.tools_ok, c.vision_ok, p.last_test_ok
		FROM model_capability c JOIN model_provider p ON p.id = c.provider_id
		WHERE c.provider_id=$1 AND c.model=$2`, created.ID, "mock-writer").
		Scan(&raw, &toolsCol, &visionCol, &lastTestOK)
	if err != nil {
		t.Fatalf("回读 model_capability 失败: %v", err)
	}
	if !json.Valid(raw) {
		t.Fatalf("detail 必须是合法 JSON 文本: %s", string(raw))
	}

	var detail selftestCapabilityDetail
	if err := json.Unmarshal(raw, &detail); err != nil {
		t.Fatalf("统一结构反序列化失败: %v; raw=%s", err, string(raw))
	}
	if detail.Criteria != "server-core-chat-tools-vision" {
		t.Fatalf("criteria 不符（常量 %q）: %q", selftestCriteriaServerCore, detail.Criteria)
	}
	if detail.TestedAt.IsZero() {
		t.Fatal("tested_at 必须写入")
	}
	wantOrder := []string{"chat", "json", "stream", "image", "search", "tools", "vision"}
	if len(detail.Probes) != len(wantOrder) {
		t.Fatalf("probes 应含 7 项，实际 %d: %+v", len(detail.Probes), detail.Probes)
	}
	byKey := map[string]selftestProbe{}
	for i, p := range detail.Probes {
		if p.Key != wantOrder[i] {
			t.Fatalf("探针顺序/键不符：位置 %d 期望 %s 实际 %s（全量 %+v）", i, wantOrder[i], p.Key, detail.Probes)
		}
		if p.Label == "" {
			t.Fatalf("探针 %s 缺少 label", p.Key)
		}
		byKey[p.Key] = p
	}

	// derived 与各探针 OK 严格对应（跳过的 search 为 false）；audio 无服务器探针恒 false。
	wantDerived := map[string]bool{
		"text_ok":      byKey["chat"].OK,
		"json_ok":      byKey["json"].OK,
		"stream_ok":    byKey["stream"].OK,
		"tools_ok":     byKey["tools"].OK,
		"vision_ok":    byKey["vision"].OK,
		"image_gen_ok": byKey["image"].OK,
		"search_ok":    byKey["search"].OK,
		"audio_ok":     false,
	}
	gotDerived := map[string]bool{
		"text_ok": detail.Derived.TextOK, "json_ok": detail.Derived.JSONOK,
		"stream_ok": detail.Derived.StreamOK, "tools_ok": detail.Derived.ToolsOK,
		"vision_ok": detail.Derived.VisionOK, "image_gen_ok": detail.Derived.ImageGenOK,
		"search_ok": detail.Derived.SearchOK, "audio_ok": detail.Derived.AudioOK,
	}
	for k, want := range wantDerived {
		if gotDerived[k] != want {
			t.Fatalf("derived.%s=%v，期望与探针一致 %v（detail=%+v）", k, gotDerived[k], want, detail.Derived)
		}
	}

	// 旧顶层键 chat/tools/vision 必须仍是 JSON 字符串，且摘要与响应探针 detail 一致。
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatal(err)
	}
	respByKey := map[string]selftestProbe{}
	for _, p := range resp.Results {
		respByKey[p.Key] = p
	}
	for _, k := range []string{"chat", "tools", "vision"} {
		var s string
		if err := json.Unmarshal(top[k], &s); err != nil {
			t.Fatalf("旧顶层键 %s 必须保留为字符串: %v; raw=%s", k, err, string(top[k]))
		}
		if s == "" {
			t.Fatalf("旧顶层键 %s 摘要不应为空", k)
		}
		if want := respByKey[k].Detail; s != truncate(want, 300) {
			t.Fatalf("旧键 %s 摘要语义变化：stored=%q want=%q", k, s, truncate(want, 300))
		}
	}

	// 布尔列与 last_test_ok 计算不变。
	if !toolsCol || !visionCol || !lastTestOK {
		t.Fatalf("tools_ok/vision_ok/last_test_ok 应保持 true：%v/%v/%v", toolsCol, visionCol, lastTestOK)
	}
	if !detail.Derived.ToolsOK || !detail.Derived.VisionOK {
		t.Fatalf("detail.derived 核心布尔应与列一致：%+v", detail.Derived)
	}
}

// TestSelftestDetailCoreSemantics 用纯函数表驱动锁定核心判定口径（Q4=A：不引入 JSON 新硬门）。
func TestSelftestDetailCoreSemantics(t *testing.T) {
	okProbe := func(key string) selftestProbe {
		return selftestProbe{Key: key, Label: key, OK: true, Detail: "ok"}
	}
	failProbe := func(key string) selftestProbe {
		return selftestProbe{Key: key, Label: key, OK: false, Detail: "boom"}
	}
	skipProbe := func(key string) selftestProbe {
		return selftestProbe{Key: key, Label: key, Skipped: true, Detail: "skipped"}
	}
	allKeys := []string{"chat", "json", "stream", "image", "search", "tools", "vision"}
	allPass := func() []selftestProbe {
		ps := make([]selftestProbe, 0, len(allKeys))
		for _, k := range allKeys {
			ps = append(ps, okProbe(k))
		}
		return ps
	}

	cases := []struct {
		name       string
		mutate     func([]selftestProbe) []selftestProbe
		wantChat   bool
		wantTools  bool
		wantVision bool
		wantCore   bool
	}{
		{name: "全部通过", mutate: func(ps []selftestProbe) []selftestProbe { return ps },
			wantChat: true, wantTools: true, wantVision: true, wantCore: true},
		{name: "tools 失败核心失败", mutate: func(ps []selftestProbe) []selftestProbe {
			for i := range ps {
				if ps[i].Key == "tools" {
					ps[i] = failProbe("tools")
				}
			}
			return ps
		}, wantChat: true, wantTools: false, wantVision: true, wantCore: false},
		{name: "vision 失败核心失败", mutate: func(ps []selftestProbe) []selftestProbe {
			for i := range ps {
				if ps[i].Key == "vision" {
					ps[i] = failProbe("vision")
				}
			}
			return ps
		}, wantChat: true, wantTools: true, wantVision: false, wantCore: false},
		{name: "chat 失败核心失败", mutate: func(ps []selftestProbe) []selftestProbe {
			for i := range ps {
				if ps[i].Key == "chat" {
					ps[i] = failProbe("chat")
				}
			}
			return ps
		}, wantChat: false, wantTools: true, wantVision: true, wantCore: false},
		{name: "仅 image 失败不改核心通过", mutate: func(ps []selftestProbe) []selftestProbe {
			for i := range ps {
				if ps[i].Key == "image" {
					ps[i] = failProbe("image")
				}
			}
			return ps
		}, wantChat: true, wantTools: true, wantVision: true, wantCore: true},
		{name: "仅 json 失败不改核心通过（Q4=A 无 JSON 硬门）", mutate: func(ps []selftestProbe) []selftestProbe {
			for i := range ps {
				if ps[i].Key == "json" {
					ps[i] = failProbe("json")
				}
			}
			return ps
		}, wantChat: true, wantTools: true, wantVision: true, wantCore: true},
		{name: "search 跳过不改核心通过", mutate: func(ps []selftestProbe) []selftestProbe {
			for i := range ps {
				if ps[i].Key == "search" {
					ps[i] = skipProbe("search")
				}
			}
			return ps
		}, wantChat: true, wantTools: true, wantVision: true, wantCore: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ps := tc.mutate(allPass())
			chatOK, toolsOK, visionOK := selftestCoreFlags(ps)
			if chatOK != tc.wantChat || toolsOK != tc.wantTools || visionOK != tc.wantVision {
				t.Fatalf("flags=(%v,%v,%v) want=(%v,%v,%v)", chatOK, toolsOK, visionOK,
					tc.wantChat, tc.wantTools, tc.wantVision)
			}
			if core := chatOK && toolsOK && visionOK; core != tc.wantCore {
				t.Fatalf("core=%v want %v", core, tc.wantCore)
			}
			d := buildSelftestCapabilityDetail(ps, time.Unix(1700000000, 0).UTC())
			if d.Criteria != selftestCriteriaServerCore || d.TestedAt.Unix() != 1700000000 {
				t.Fatalf("criteria/tested_at 异常: %+v", d)
			}
			if len(d.Probes) != 7 {
				t.Fatalf("probes 数量应为 7: %d", len(d.Probes))
			}
			// 失败/跳过探针的派生与旧字符串键如实反映。
			for _, p := range ps {
				switch p.Key {
				case "image":
					if !p.OK && d.Derived.ImageGenOK {
						t.Fatal("image 失败时 derived.image_gen_ok 应为 false")
					}
				case "json":
					if !p.OK && d.Derived.JSONOK {
						t.Fatal("json 失败时 derived.json_ok 应为 false")
					}
				case "search":
					if p.Skipped && d.Derived.SearchOK {
						t.Fatal("search 跳过时 derived.search_ok 应为 false")
					}
				case "tools":
					if !p.OK && d.Tools != "boom" {
						t.Fatalf("tools 旧字符串键应保留失败摘要: %q", d.Tools)
					}
				case "chat":
					if !p.OK && d.Chat != "boom" {
						t.Fatalf("chat 旧字符串键应保留失败摘要: %q", d.Chat)
					}
				case "vision":
					if !p.OK && d.Vision != "boom" {
						t.Fatalf("vision 旧字符串键应保留失败摘要: %q", d.Vision)
					}
				}
			}
		})
	}
}

// TestSelftestDetailLegacyCompatibility 验证旧版 detail 与新版并存读取。
func TestSelftestDetailLegacyCompatibility(t *testing.T) {
	// 旧版落库形态：仅三个字符串键。
	legacyRaw := []byte(`{"chat":"旧对话摘要","tools":"旧工具摘要","vision":"旧看图摘要"}`)
	legacy, err := parseSelftestCapabilityDetail(legacyRaw)
	if err != nil {
		t.Fatalf("旧 detail 必须可解析: %v", err)
	}
	if legacy.Chat != "旧对话摘要" || legacy.Tools != "旧工具摘要" || legacy.Vision != "旧看图摘要" {
		t.Fatalf("旧字符串键丢失: %+v", legacy)
	}
	if legacy.Probes == nil || len(legacy.Probes) != 0 {
		t.Fatalf("旧 detail 无 probes 时应初始化为空切片: %+v", legacy.Probes)
	}
	// 旧读取方 map[string]string 仍可直接读旧数据。
	var oldMap map[string]string
	if err := json.Unmarshal(legacyRaw, &oldMap); err != nil {
		t.Fatalf("旧 map[string]string 读取应继续可用: %v", err)
	}
	if oldMap["tools"] != "旧工具摘要" {
		t.Fatalf("旧 map 读取异常: %+v", oldMap)
	}

	// 新版结构往返：probes/derived/criteria/tested_at 与旧字符串键同时存在。
	now := time.Now().UTC()
	d := buildSelftestCapabilityDetail([]selftestProbe{
		{Key: "chat", Label: "对话连通", OK: true, LatencyMS: 12, Detail: "回复：连接正常"},
		{Key: "tools", Label: "工具调用", OK: true, LatencyMS: 34, Detail: "工具调用与结果回传正常"},
		{Key: "vision", Label: "看图", OK: true, LatencyMS: 56, Detail: "识别到红色"},
	}, now)
	raw, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := parseSelftestCapabilityDetail(raw)
	if err != nil {
		t.Fatalf("新 detail 往返解析失败: %v", err)
	}
	if parsed.Criteria != selftestCriteriaServerCore || len(parsed.Probes) != 3 ||
		!parsed.Derived.TextOK || !parsed.Derived.ToolsOK || !parsed.Derived.VisionOK {
		t.Fatalf("新 detail 往返内容异常: %+v", parsed)
	}
	if parsed.Chat != "回复：连接正常" || parsed.Tools != "工具调用与结果回传正常" || parsed.Vision != "识别到红色" {
		t.Fatalf("新 detail 旧字符串键异常: %+v", parsed)
	}
	// 松散旧前端式 map[string]any 读取：三个旧键仍是字符串而非对象。
	var loose map[string]any
	if err := json.Unmarshal(raw, &loose); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"chat", "tools", "vision"} {
		if _, ok := loose[k].(string); !ok {
			t.Fatalf("新 JSON 顶层 %s 必须是字符串，实际 %T", k, loose[k])
		}
	}
	if _, ok := loose["probes"].([]any); !ok {
		t.Fatal("新 JSON 必须包含 probes 数组")
	}
	if _, ok := loose["derived"].(map[string]any); !ok {
		t.Fatal("新 JSON 必须包含 derived 对象")
	}
}
