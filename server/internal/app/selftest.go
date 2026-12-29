package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ops/internal/ai"
)

// DEV-U101（12 文档）：模型供应商能力自检。一次探测 对话连通 / JSON 模式 / 流式输出 /
// 文生图 / 原生联网搜索 五项能力，给出每项成败、耗时与可读诊断；接口地址没有已核验的
// 搜索契约时跳过搜索项。自检直接调用 ai 适配层、不写 ai_call，避免污染用量统计与质量看板。
func (s *Server) selftestProvider(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	ws := ident(ctx).WorkspaceID
	var in struct {
		Model string `json:"model"`
	}
	_ = decode(r, &in)
	var base string
	var enc []byte
	var models []string
	if err := s.db.QueryRow(ctx, `SELECT base_url, api_key_enc, models FROM model_provider WHERE id=$1 AND workspace_id=$2 AND execution_location='server'`, id, ws).Scan(&base, &enc, &models); err != nil {
		return err
	}
	key, err := s.box.Decrypt(enc)
	if err != nil {
		return err
	}
	model := strings.TrimSpace(in.Model)
	if model == "" && len(models) > 0 {
		model = models[0]
	}
	if model == "" {
		return validation("该供应商没有配置可用模型")
	}

	results := []selftestProbe{}
	mask := func(err error) string {
		return truncate(strings.ReplaceAll(err.Error(), key, "****"), 300)
	}
	run := func(key, label string, fn func(ctx context.Context) (string, error)) {
		// 探针超时随 OPS_FIRST_TOKEN_TIMEOUT 放宽（默认 25s 不变）：慢网关（reasoning
		// 模型首 token 常超 15s）下 25s 会把可用的 chat/tools 误判为不可用（2026-11-10）。
		probeTimeout := 25 * time.Second
		if s.firstTokenTimeout > probeTimeout {
			probeTimeout = s.firstTokenTimeout + 10*time.Second
		}
		pctx, cancel := context.WithTimeout(ctx, probeTimeout)
		defer cancel()
		start := s.now()
		detail, perr := fn(pctx)
		p := selftestProbe{Key: key, Label: label, LatencyMS: s.now().Sub(start).Milliseconds()}
		if perr != nil {
			p.Detail = mask(perr)
		} else {
			p.OK = true
			p.Detail = truncate(detail, 200)
		}
		results = append(results, p)
	}

	run("chat", "对话连通", func(ctx context.Context) (string, error) {
		text, _, _, _, err := ai.Stream(ctx, s.aiHTTP, ai.Request{BaseURL: base, APIKey: key, Model: model,
			Messages: []ai.Message{{Role: "user", Content: "请只回复：连接正常\n\n任务：connectivity_test"}}}, nil)
		if err != nil {
			return "", err
		}
		return "回复：" + truncate(text, 40), nil
	})
	run("json", "JSON 模式", func(ctx context.Context) (string, error) {
		text, _, _, _, err := ai.Stream(ctx, s.aiHTTP, ai.Request{BaseURL: base, APIKey: key, Model: model, JSON: true,
			Messages: []ai.Message{{Role: "user", Content: "只输出一个 JSON 对象：{\"ok\":true}，不要输出任何其他内容。\n\n任务：material_tag"}}}, nil)
		if err != nil {
			return "", err
		}
		var v map[string]any
		if e := json.Unmarshal([]byte(ai.ExtractJSON(text)), &v); e != nil {
			return "", fmt.Errorf("输出不是可解析的 JSON（任务需要 JSON 输出，请检查模型是否支持 JSON 模式）：%s", truncate(text, 80))
		}
		return "JSON 输出可解析", nil
	})
	run("stream", "流式输出", func(ctx context.Context) (string, error) {
		chunks := 0
		_, _, _, _, err := ai.Stream(ctx, s.aiHTTP, ai.Request{BaseURL: base, APIKey: key, Model: model,
			Messages: []ai.Message{{Role: "user", Content: "请用大约 60 字概括一位内容作者的写作风格。\n\n任务：style_summary"}}}, func(string) { chunks++ })
		if err != nil {
			return "", err
		}
		if chunks < 2 {
			return "", fmt.Errorf("没有收到分块的流式输出（收到 %d 块），逐段起草的实时显示会退化", chunks)
		}
		return fmt.Sprintf("收到 %d 个流式分块", chunks), nil
	})
	run("image", "文生图", func(ctx context.Context) (string, error) {
		res, err := ai.GenerateImage(ctx, s.aiHTTP, ai.ImageRequest{BaseURL: base, APIKey: key, Model: model,
			Prompt: "自检测试图：浅蓝底色上的一个圆形，画面干净", Size: "256x256"})
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("返回图片 %d 字节（%s）", len(res.Bytes), res.MIME), nil
	})
	if endpoint, okE := s.searchEndpoint(base); okE {
		run("search", "原生联网搜索", func(ctx context.Context) (string, error) {
			res, _, err := ai.Search(ctx, s.aiHTTP, endpoint, key, model, "内容运营 自检")
			if err != nil {
				return "", err
			}
			return fmt.Sprintf("返回 %d 条带来源的结果", len(res)), nil
		})
	} else {
		results = append(results, selftestProbe{Key: "search", Label: "原生联网搜索", Skipped: true,
			Detail: "该接口地址没有已核验的原生联网搜索契约（目前支持百炼 DashScope 与火山方舟），已跳过"})
	}

	// D-117（16 文档第 7.2 节）：智能体所需的原生工具调用与看图能力。
	probeTool := ai.Tool{Type: "function", Function: ai.ToolFunction{
		Name: "ops_probe_echo", Description: "回显参数，用于能力自检",
		Parameters: json.RawMessage(`{"type":"object","properties":{"value":{"type":"string"}},"required":["value"]}`),
	}}
	run("tools", "工具调用", func(ctx context.Context) (string, error) {
		msgs := []ai.Message{{Role: "user", Content: "调用 ops_probe_echo，value 填 ok"}}
		_, _, calls, _, err := ai.Stream(ctx, s.aiHTTP, ai.Request{BaseURL: base, APIKey: key, Model: model,
			Tools: []ai.Tool{probeTool}, ToolChoice: "auto", Messages: msgs}, nil)
		if err != nil {
			return "", err
		}
		var call *ai.ToolCall
		for i := range calls {
			if calls[i].Function.Name == "ops_probe_echo" {
				call = &calls[i]
				break
			}
		}
		if call == nil {
			return "", fmt.Errorf("模型没有调用 ops_probe_echo（本轮返回 %d 个工具调用）", len(calls))
		}
		var args struct {
			Value string `json:"value"`
		}
		if e := json.Unmarshal([]byte(call.Function.Arguments), &args); e != nil || args.Value != "ok" {
			return "", fmt.Errorf("ops_probe_echo 的参数不是 {\"value\":\"ok\"}：%s", truncate(call.Function.Arguments, 80))
		}
		follow := []ai.Message{msgs[0],
			{Role: "assistant", ToolCalls: calls},
			{Role: "tool", ToolCallID: call.ID, Name: "ops_probe_echo", Content: `{"value":"ok"}`}}
		text, _, _, _, err := ai.Stream(ctx, s.aiHTTP, ai.Request{BaseURL: base, APIKey: key, Model: model,
			Tools: []ai.Tool{probeTool}, ToolChoice: "auto", Messages: follow}, nil)
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(text) == "" {
			return "", fmt.Errorf("回传工具结果后模型没有返回文字")
		}
		return "工具调用与结果回传正常", nil
	})
	run("vision", "看图", func(ctx context.Context) (string, error) {
		text, _, _, _, err := ai.Stream(ctx, s.aiHTTP, ai.Request{BaseURL: base, APIKey: key, Model: model,
			Messages: []ai.Message{{Role: "user", Content: "图片是什么颜色？只回答颜色", Images: []string{probeRedPNG}}}}, nil)
		if err != nil {
			return "", err
		}
		if !strings.Contains(text, "红") {
			return "", fmt.Errorf("模型没有识别出红色（回复：%s）", truncate(text, 40))
		}
		return "识别到红色", nil
	})

	passed := 0
	usable := 0
	for _, p := range results {
		if p.Skipped {
			continue
		}
		usable++
		if p.OK {
			passed++
		}
	}
	// D-117（16 文档第 7.2 节）：按供应商 + 模型覆盖保存工具调用与看图能力。
	// OPT-A01：桌面端三槽位只认 chat/tools/vision 三项核心能力，单独回传，避免
	// 出图、搜索等非核心探针失败时把可用写作模型误标为不可用。
	// AI-07（docs/52 §4.4 S-03；Q4=A / D-279）：detail 统一为 probes/derived/criteria/
	// tested_at 结构，同时保留旧顶层 chat/tools/vision 字符串摘要；核心判定、
	// last_test_ok 与 tools_ok/vision_ok 计算完全不变（仍 chat && tools && vision，
	// 不引入 JSON 新硬门；CL-11 scope 不做）。
	chatOK, toolsOK, visionOK := selftestCoreFlags(results)
	coreOK := chatOK && toolsOK && visionOK
	// 写作/智能体/识图只依赖 chat+tools+vision；文生图、原生搜索等可选探针
	// 失败或跳过时，不得把可用模型误标为“供应商测试未通过”。
	allOK := coreOK
	summary := fmt.Sprintf("自检完成：%d/%d 项通过（模型 %s）", passed, usable, model)
	// 核心三项通过、但可选探针（文生图/原生搜索等）失败时，摘要必须如实写
	// “核心可用”，而不是只报含可选探针的总数。旧写法 `!allOK && coreOK`
	// 因 allOK 恒等于 coreOK 而永假，导致这条分支从未生效。
	if coreOK && passed < usable {
		summary = fmt.Sprintf("核心 3 项通过（对话/工具/看图）；可选探针 %d/%d（模型 %s）", passed, usable, model)
	}
	capabilityDetail := buildSelftestCapabilityDetail(results, s.now().UTC())
	detailJSON, _ := json.Marshal(capabilityDetail)
	var paused []agentRoutineModelPause
	if err := s.withTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE model_provider SET last_test_at=now(), last_test_ok=$2, last_test_result=$3 WHERE id=$1 AND workspace_id=$4`,
			id, allOK, summary, ws); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO model_capability (provider_id, model, workspace_id, tools_ok, vision_ok, detail, tested_at)
			VALUES ($1,$2,$3,$4,$5,$6,now())
			ON CONFLICT (provider_id, model) DO UPDATE SET tools_ok=excluded.tools_ok, vision_ok=excluded.vision_ok,
			detail=excluded.detail, tested_at=excluded.tested_at`,
			id, model, ws, toolsOK, visionOK, detailJSON); err != nil {
			return err
		}
		var err error
		paused, err = s.pauseUnavailableAgentRoutinesForProviderTx(ctx, tx, ws, id)
		return err
	}); err != nil {
		return err
	}
	s.notifyAgentRoutineModelPauses(ctx, ws, paused)
	return ok(w, map[string]any{
		"model": model, "summary": summary, "ok": allOK, "results": results,
		"chat_ok": chatOK, "tools_ok": toolsOK, "vision_ok": visionOK, "core_ok": coreOK,
	})
}

// probeRedPNG is a built-in 64×64 pure red PNG used by the vision probe (16 文档第 7.2 节).
const probeRedPNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAS0lEQVR42u3PQQkAAAgAsetfWiP4FgYrsKZeS0BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEDgsqnc8OJg6Ln3AAAAAElFTkSuQmCC"

// AI-07（docs/52 §4.4 S-03、docs/53 §4.7）：服务器自检统一 capability detail。
// 仅做加法：旧版 {"chat":string,"tools":string,"vision":string} 顶层字符串键原样保留，
// 核心判定（chat && tools && vision）、last_test_ok、tools_ok/vision_ok 均不变（Q4=A，D-279）。
const selftestCriteriaServerCore = "server-core-chat-tools-vision"

// selftestProbe 是单次探针结果，同时用于自检响应 results 与落库 detail.probes。
type selftestProbe struct {
	Key       string `json:"key"`
	Label     string `json:"label"`
	OK        bool   `json:"ok"`
	Skipped   bool   `json:"skipped"`
	LatencyMS int64  `json:"latency_ms"`
	Detail    string `json:"detail"`
}

// selftestDerived 是由探针结果派生的能力布尔；服务器无音频探针，audio_ok 恒为 false（结构占位）。
type selftestDerived struct {
	TextOK     bool `json:"text_ok"`
	JSONOK     bool `json:"json_ok"`
	StreamOK   bool `json:"stream_ok"`
	ToolsOK    bool `json:"tools_ok"`
	VisionOK   bool `json:"vision_ok"`
	ImageGenOK bool `json:"image_gen_ok"`
	SearchOK   bool `json:"search_ok"`
	AudioOK    bool `json:"audio_ok"`
}

// selftestCapabilityDetail 是 model_capability.detail 的统一 JSON 结构（合法 JSON 文本，无表结构变更）。
// Chat/Tools/Vision 为旧顶层键，保持原字符串摘要语义（truncate 300 字），兼容旧前端与旧读取。
type selftestCapabilityDetail struct {
	Probes   []selftestProbe `json:"probes"`
	Derived  selftestDerived `json:"derived"`
	Criteria string          `json:"criteria"`
	TestedAt time.Time       `json:"tested_at"`

	Chat   string `json:"chat"`
	Tools  string `json:"tools"`
	Vision string `json:"vision"`
}

// selftestCoreFlags 保持历史核心口径：仅 chat/tools/vision 三项参与，返回各自探针 OK。
// 跳过/缺失探针的 OK 为 false，与旧实现中 p.OK 的取值一致。
func selftestCoreFlags(results []selftestProbe) (chatOK, toolsOK, visionOK bool) {
	for _, p := range results {
		switch p.Key {
		case "chat":
			chatOK = p.OK
		case "tools":
			toolsOK = p.OK
		case "vision":
			visionOK = p.OK
		}
	}
	return chatOK, toolsOK, visionOK
}

// buildSelftestCapabilityDetail 把 7 项探针（chat/json/stream/image/search/tools/vision）
// 装入统一结构，派生 derived 布尔，并填充旧版 chat/tools/vision 字符串摘要键。
func buildSelftestCapabilityDetail(results []selftestProbe, testedAt time.Time) selftestCapabilityDetail {
	d := selftestCapabilityDetail{
		Probes:   append([]selftestProbe(nil), results...),
		Criteria: selftestCriteriaServerCore,
		TestedAt: testedAt,
	}
	for _, p := range results {
		switch p.Key {
		case "chat":
			d.Chat = truncate(p.Detail, 300)
			d.Derived.TextOK = p.OK
		case "json":
			d.Derived.JSONOK = p.OK
		case "stream":
			d.Derived.StreamOK = p.OK
		case "tools":
			d.Tools = truncate(p.Detail, 300)
			d.Derived.ToolsOK = p.OK
		case "vision":
			d.Vision = truncate(p.Detail, 300)
			d.Derived.VisionOK = p.OK
		case "image":
			d.Derived.ImageGenOK = p.OK
		case "search":
			// 跳过的搜索探针 OK=false，derived.search_ok 同样为 false（未核验即不视为可用）。
			d.Derived.SearchOK = p.OK
		}
	}
	return d
}

// parseSelftestCapabilityDetail 兼容解析 model_capability.detail：
// 新统一结构可直接解析；旧版仅含 chat/tools/vision 字符串的 JSON 也可解析（probes/derived 为零值）。
func parseSelftestCapabilityDetail(raw []byte) (selftestCapabilityDetail, error) {
	var d selftestCapabilityDetail
	if len(raw) == 0 {
		d.Probes = []selftestProbe{}
		return d, nil
	}
	if err := json.Unmarshal(raw, &d); err != nil {
		return d, err
	}
	if d.Probes == nil {
		d.Probes = []selftestProbe{}
	}
	return d, nil
}
