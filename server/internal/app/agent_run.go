package app

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/ai"
)

// 运行循环（16 文档第 6 节）。本文件实现一次运行的状态、轮次循环、限额、取消、
// 截止、无效调用熔断、模型调用与 ai_call 落库；续跑与重新生成在 agent_continue.go，
// 上下文组装在 agent_context.go，卡片提出在 agent_propose.go。

// agentRunState 是一次运行在内存中的状态（第 6.1 节）。
type agentRunState struct {
	RunID               uuid.UUID
	ConversationID      uuid.UUID
	WorkspaceID         uuid.UUID
	UserID              uuid.UUID
	SessionID           uuid.UUID
	Trigger             string // message | continue | regenerate | edit
	ProtocolVersion     int
	Mode                string
	ExecutionOrigin     string
	GoalID              *uuid.UUID
	RoutineID           *uuid.UUID
	RoutineOccurrenceID *uuid.UUID
	// DEV-A13：委派归属与承接标记。子 run 由派发创建时写 DelegationGroupID/DelegationID；
	// 承接 run 由 agentStartRunTx 写 DelegationGroupID，DelegationAdopted 表示已注入子结果摘要。
	DelegationGroupID *uuid.UUID
	DelegationID      *uuid.UUID
	DelegationAdopted bool
	// AllowSubagents 表示用户在输入台明确开启本次任务的并行拆分；未开启时模型看不到
	// delegate_task / stop_delegation，避免默认产生额外子 run 与费用。
	AllowSubagents bool
	// RoundsLimit 为单次 run 的轮次上限（0 表示用 agentMaxRounds）；子 run 取 4 轮（27 §11.3.3）。
	RoundsLimit int
	// AllowedTools 是委派显式允许的工具；空表示不额外限制（仍受角色可见性约束）。
	AllowedTools []string
	// WideDomains 记录模型在本轮通过 load_tool_domain(include_all=true) 临时展开的领域。
	// 仅影响工具下发；执行侧仍按已加载领域与角色校验（OPT-A02）。
	WideDomains       map[string]bool
	StartedAt         time.Time
	GoalUsedSeconds   int
	GoalUsedTokens    int
	GoalSecondsBudget int
	GoalTokenBudget   *int
	RuntimeModel      *agentRuntimeModel
	AccountID         *uuid.UUID
	Model             agentModelRef
	ProviderName      string
	Vision            bool

	// 第 6.5 节的运行内计数。
	Rounds             int
	ReadCalls          int
	GenerateCalls      int
	ActionsProposed    int
	InvalidCalls       int
	PromptTokens       int
	CompletionTokens   int
	ExternalRead       bool
	CardsThisRound     int
	OrchestrationCalls int
	AwaitingInput      bool
	// REF41 A6：角色 bot（白名单/预算）。
	RoleID string
	Role   *AgentRole
	// REF41 A1：反谎报三闸的运行内状态与收尾记录。
	FabricationNudges int
	Demo              bool
	Outcome           string
	TruthCheckRaw     []byte
	RawFinalText      string
	FinalTextOverride *string

	Domains  []string
	Deadline time.Time
	BatchID  uuid.UUID

	// Summary 是对话的历史摘要（第 6.8 节第 3 项）。
	Summary string
	// SummaryUptoSeq 是摘要覆盖到的消息序号（第 6.8 节第 3 项）。
	SummaryUptoSeq int
	// FN-12：旁问只读上下文（创建时快照）与独立 token 预算。
	Kind            string
	SideContext     string
	SideTokenBudget int

	// ErrCode、ErrMsg 是运行失败时写入 agent_run 的错误（第 11.6 节）。
	ErrCode string
	ErrMsg  string

	MessageKey        string
	PartialOutput     string
	PartialChunkIndex int
	DeltaEventCount   int
	StartEventSeq     int64
	LastSnapshotAt    time.Time
	ToolStartedAt     time.Time
	documentLoads     map[uuid.UUID]int
}

// agentModelPayload 是一轮模型调用的输入（不含系统规则，由 agent_context.go 组装）。
type agentModelPayload struct {
	Messages   []ai.Message
	Tools      []ai.Tool
	ToolChoice string
	Round      int
}

// agentRoundResult 是一轮模型调用的结果。
type agentRoundResult struct {
	Text     string
	Usage    ai.Usage
	Calls    []ai.ToolCall
	Finish   string
	CallID   uuid.UUID
	Fallback bool
}

// agentRunReason 是 run 结束原因的取值（第 6.1 节第 3 项、第 6.4 节）。
const (
	agentReasonRoundLimit = "round_limit"
	agentReasonDeadline   = "deadline"
)

// ---------- 工具可见性与工具定义（第 9.1 节） ----------

// agentToolVisible 判断条目对当前身份是否可见。可见性只是体验层面的过滤，真正的权限由
// 被调用的既有接口判定：猜不到名字只会得到 unknown_tool（第 9.1 节第 1 项）。
func agentToolVisible(t *AgentTool, id *identity) bool {
	if id == nil {
		return false
	}
	switch t.MinRole {
	case roleOwner:
		if id.Role != "owner" {
			return false
		}
	case roleSystemAdmin:
		if !id.SystemAdmin || id.AdminOverride {
			return false
		}
	}
	// 观察者只看到 GET 形式的 R 工具（第 9.1 节表格）。
	if id.Role == "viewer" && !(t.Kind == toolR && t.Method == "GET") {
		return false
	}
	return true
}

// agentToolsFor 返回本轮发给模型的工具定义：元工具 + 已加载领域中对当前角色可见的条目。
// agentToolSchema 把目录条目的入参定义转成 JSON Schema（第 3.1 节）。
func agentToolSchema(params []ToolParam) json.RawMessage {
	props := map[string]json.RawMessage{}
	required := []string{}
	for _, p := range params {
		if p.Schema != nil {
			props[p.Name] = p.Schema
		}
		if p.Required {
			required = append(required, p.Name)
		}
	}
	schema := map[string]any{"type": "object", "properties": props}
	if len(required) > 0 {
		schema["required"] = required
	}
	b, err := json.Marshal(schema)
	if err != nil {
		return js(`{"type":"object"}`)
	}
	return b
}

// OPT-A02：单次下发的业务工具只保留各领域的高频核心工具，避免把全部 200+ 条目录
// 压进上下文。`load_tool_domain(include_all=true)` 可按领域临时展开，仍然一次只
// 展开已加载领域（最多 3 个），因此不会回到全量下发。
var agentCoreToolNames = map[string]bool{
	// accounts
	"accounts__list": true, "accounts__get": true, "accounts__brief": true,
	// materials
	"materials__list": true, "materials__get": true, "materials__create": true,
	"materials__retrieve": true, "materials__extract": true,
	// writing
	"outline__generate": true, "outline__save": true, "sections__draft": true,
	"sections__rewrite": true, "sections__edit": true, "works__titles": true,
	// works
	"works__list": true, "works__get": true, "works__read_sections": true,
	"works__create": true, "works__update": true, "works__set_viewpoint": true,
	// topics
	"topics__list": true, "topics__suggest": true, "topics__create": true, "topics__start_work": true,
	// profile
	"profile__get": true, "profile__bootstrap": true, "style__list": true,
	"memory__list": true, "skills__list": true,
	// review
	"review__dashboard": true, "review__top_works": true, "metrics__list": true, "reviews__create": true,
	// publish
	"checks__latest": true, "checks__start": true, "checks__report": true,
	"wechat__push": true, "xhs__create_pack": true,
	// ops
	"daily__get": true, "hot__items": true, "references__list": true, "plan__get": true,
	// settings
	"ai__status": true, "usage__get": true, "models__routes": true,
	// visual
	"assets__library": true, "cards__generate_image": true, "panels__generate_image": true,
	// templates / workspace / admin
	"templates__list": true, "workspace__list": true,
	"admin__system_settings": true, "admin__usage": true, "admin__users": true, "admin__workspaces": true,
	// 冻结能力开启后仍只给最小可用集
	"browser_observe": true, "browser_navigate": true, "browser_get_context": true, "browser_extract": true,
	"computer_observe": true, "computer_request_target": true, "computer_click_target": true, "computer_type_target": true,
	"mcp__list_connections": true, "delegate_task": true, "stop_delegation": true, "memory__propose_candidate": true,
}

// 元工具同样只保留工作流必需的入口；get_skill_context 仍可按名调用，但不再默认占 schema。
var agentCoreMetaToolNames = map[string]bool{
	"get_context": true, "load_tool_domain": true, "global_search": true, "load_skill": true,
	"make_link": true, "request_input": true, "present_artifact": true, "report_capability_gap": true,
	"present_plan": true, "update_plan_step": true, "report_goal_progress": true,
}

// agentToolsFor 返回本轮发给模型的工具定义：精简元工具 + 已加载领域中的核心工具。
// 业务工具单次最多 agentCoreToolBudget 条，超过时按领域加载顺序轮转，最近加载的领域优先。
func agentToolsFor(st *agentRunState, id *identity) []ai.Tool {
	out := []ai.Tool{}
	catalog := agentCatalog()
	metaOut := []ai.Tool{}
	for i := range catalog {
		t := &catalog[i]
		if t.Domain != "" {
			continue
		}
		if !agentCoreMetaToolNames[t.Name] || !agentMetaFeatureAllowed(st, t) ||
			!agentRunToolAllowed(st, t, id) || !agentRoleAllowed(st.Role, t.Name) {
			continue
		}
		metaOut = append(metaOut, ai.Tool{Type: "function", Function: ai.ToolFunction{
			Name: t.Name, Description: t.Description,
			Parameters: agentToolParametersForRun(st, t),
		}})
	}
	out = append(out, metaOut...)

	// 去重并保留加载顺序：st.Domains 末尾是最近加载的领域。
	loaded := make([]string, 0, len(st.Domains))
	seen := map[string]bool{}
	for _, d := range st.Domains {
		if !seen[d] {
			seen[d] = true
			loaded = append(loaded, d)
		}
	}
	byDomain := map[string][]*AgentTool{}
	for i := range catalog {
		t := &catalog[i]
		if t.Domain == "" || !seen[t.Domain] || !agentDomainFeatureAllowed(st, t.Domain) {
			continue
		}
		if !st.WideDomains[t.Domain] && !agentCoreToolNames[t.Name] {
			continue
		}
		if !agentRunToolAllowed(st, t, id) || !agentMetaFeatureAllowed(st, t) || !agentRoleAllowed(st.Role, t.Name) {
			continue
		}
		byDomain[t.Domain] = append(byDomain[t.Domain], t)
	}
	business := 0
	for round := 0; business < agentCoreToolBudget; round++ {
		added := false
		for i := len(loaded) - 1; i >= 0 && business < agentCoreToolBudget; i-- {
			d := loaded[i]
			if round >= len(byDomain[d]) {
				continue
			}
			t := byDomain[d][round]
			out = append(out, ai.Tool{Type: "function", Function: ai.ToolFunction{
				Name: t.Name, Description: t.Description, Parameters: agentToolSchema(t.Params),
			}})
			business++
			added = true
		}
		if !added {
			break
		}
	}
	return out
}

// agentCoreToolBudget 是单次请求下发的业务工具上限（OPT-A02）。
const agentCoreToolBudget = 15

// agentToolParametersForRun 只为 load_tool_domain 动态收窄领域枚举；其余条目沿用目录定义。
func agentToolParametersForRun(st *agentRunState, t *AgentTool) json.RawMessage {
	if t.Name != "load_tool_domain" {
		return agentToolSchema(t.Params)
	}
	schema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"domain": map[string]any{
				"type": "string", "enum": agentLoadableDomainNames(st),
				"description": "要加载的领域；冻结能力不会出现在枚举中",
			},
			"include_all": map[string]any{
				"type": "boolean", "description": "仅本次运行临时展开该领域非核心工具；默认只返回核心工具",
			},
		},
		"required": []string{"domain"},
	}
	b, err := json.Marshal(schema)
	if err != nil {
		return js(`{"type":"object"}`)
	}
	return b
}

// agentLoadableDomainNames 按当前特性开关过滤冻结领域；空表示所有领域都被冻结。
func agentLoadableDomainNames(st *agentRunState) []string {
	out := []string{}
	for _, d := range agentDomains {
		if agentDomainFeatureAllowed(st, d.Name) {
			out = append(out, d.Name)
		}
	}
	return out
}

// agentDomainFeatureAllowed 把冻结能力的特性开关落到领域上：关闭时领域不可加载、
// 已加载的工具也不可见，模型只能得到 unknown_tool。
func agentDomainFeatureAllowed(st *agentRunState, domain string) bool {
	features := agentWorkbenchFeatures()
	switch domain {
	case "browser":
		return features["chrome_connect"] || features["browser_workspace"]
	case "computer":
		return features["computer_use"]
	case "device":
		return features[deviceConnectorFeature]
	case "mcp":
		return features["plugin_mcp"]
	case "subagent":
		return features["subagents"] && st != nil && st.AllowSubagents
	case "memory":
		return features["personal_memories"]
	default:
		return true
	}
}

func agentDomainFrozenError(domain string) error {
	return apiErr(http.StatusConflict, "capability_frozen",
		"该能力当前已冻结关闭："+domain+"。请先在设置中开启对应能力，或改用核心工具完成当前任务")
}

// loadedTool 在“已加载领域 + 元工具”中按名称查找条目；领域未加载、角色不可见、
// 能力已冻结都视为未加载，使模型只能得到 unknown_tool（第 6.6 节、第 3.3 节第 2 项）。
func (st *agentRunState) loadedTool(id *identity, name string) *AgentTool {
	t := agentTool(name)
	if t == nil {
		return nil
	}
	if t.Domain == "" {
		// 元工具始终可用，仍受角色可见性约束。
		if agentMetaFeatureAllowed(st, t) && agentRunToolAllowed(st, t, id) {
			return t
		}
		return nil
	}
	if !agentDomainFeatureAllowed(st, t.Domain) {
		return nil
	}
	for _, d := range st.Domains {
		if d == t.Domain && agentRunToolAllowed(st, t, id) && agentMetaFeatureAllowed(st, t) {
			return t
		}
	}
	return nil
}

func agentMetaFeatureAllowed(st *agentRunState, t *AgentTool) bool {
	if t == nil {
		return false
	}
	if t.Name == "present_artifact" {
		features := agentWorkbenchFeatures()
		return features["artifacts"] && (st == nil || st.ExecutionOrigin != "routine" || features["routines"])
	}
	if t.Name == "present_goal_progress" { // 预留：若后续新增该别名，同样走 goals 开关
		return agentWorkbenchFeatures()["goals"]
	}
	if t.Name == "present_plan" || t.Name == "update_plan_step" {
		return agentWorkbenchFeatures()["plans"]
	}
	if t.Name == "report_goal_progress" {
		return agentWorkbenchFeatures()["goals"]
	}
	if t.Name == "delegate_task" || t.Name == "stop_delegation" {
		return agentWorkbenchFeatures()["subagents"] && st != nil && st.AllowSubagents
	}
	return true
}

// ---------- 模型解析与调用（第 7.4、6.1 节） ----------

// agentResolveModel 解析对话所选模型：校验已通过工具调用自检、取供应商地址与密钥、
// 读取“看图”能力，并解析备用模型（第 7.4 节第 1、3、5 项）。
func (s *Server) agentResolveModel(ctx context.Context, st *agentRunState) (*route, error) {
	if request, ok := desktopRequestOf(ctx); ok {
		mapped, err := s.resolveDesktopRouteTier(ctx, "agent_chat", "", request)
		if err != nil {
			return nil, err
		}
		if mapped.ProviderID == st.Model.ProviderID && mapped.Model == st.Model.Model {
			st.Vision, st.ProviderName = mapped.VisionOK, mapped.ProviderName
			return mapped, nil
		}
		if mapped.Fallback != nil && mapped.Fallback.ProviderID == st.Model.ProviderID && mapped.Fallback.Model == st.Model.Model {
			chosen := *mapped.Fallback
			chosen.Fallback = mapped
			st.Vision, st.ProviderName = chosen.VisionOK, chosen.ProviderName
			return &chosen, nil
		}
		return nil, apiErr(422, "agent_model_unsupported", "所选模型不属于当前客户端 AI 的智能体路由，请重新选择")
	}
	models, _, _, err := s.agentModels(ctx)
	if err != nil {
		return nil, err
	}
	found := false
	for _, m := range models {
		if m.ProviderID == st.Model.ProviderID && m.Model == st.Model.Model {
			found = true
			st.Vision = m.Vision
			break
		}
	}
	if !found {
		return nil, apiErr(422, "agent_model_unsupported", "所选模型未通过工具调用自检或已不可用，请重新选择")
	}
	var enc []byte
	rt := &route{ProviderID: st.Model.ProviderID, Model: st.Model.Model}
	if err := s.db.QueryRow(ctx, `SELECT name, base_url, api_key_enc, simulated FROM model_provider
		WHERE id=$1 AND workspace_id=$2 AND execution_location='server' AND status='active'`, st.Model.ProviderID, st.WorkspaceID).
		Scan(&rt.ProviderName, &rt.BaseURL, &enc, &rt.Simulated); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apiErr(422, "agent_model_unsupported", "所选模型的供应商已删除，请重新选择")
		}
		return nil, err
	}
	// REF41 A2-A1/A2-A2：simulated 供应商生产拒绝（不自动回退避免静默换模型）；
	// 开发放行并标记 demo（st.Demo 由收尾与 demo 工具阻断共同消费）。
	if rt.Simulated {
		// 生产环境直接拒绝（agentCheckSimulatedProvider 内含 cfg.Dev 判断）。
		if _, err := s.agentCheckSimulatedProvider(ctx, st.Model.ProviderID.String()); err != nil {
			return nil, err
		}
		st.Demo = true
	} else if strings.Contains(rt.ProviderName, "模拟") {
		// 兼容既有开发注册的“本地模拟模型”名称语义（无 simulated 列数据的旧行）。
		st.Demo = true
	}
	if rt.APIKey, err = s.box.Decrypt(enc); err != nil {
		return nil, err
	}
	st.ProviderName = rt.ProviderName

	// 备用模型取指向当前所选模型的路由行（第 7.4 节第 5 项），且备用模型也必须 tools_ok=true。
	var fbProvider *uuid.UUID
	var fbModel string
	if err := s.db.QueryRow(ctx, `SELECT r.fallback_provider_id, coalesce(r.fallback_model,'') FROM model_route r
		JOIN model_provider p ON p.id=r.provider_id
		WHERE r.workspace_id=$1 AND p.id=$2 AND r.model=$3 AND p.execution_location='server' AND p.status='active'
		ORDER BY (r.task_type='agent_chat') DESC LIMIT 1`, st.WorkspaceID, st.Model.ProviderID, st.Model.Model).
		Scan(&fbProvider, &fbModel); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		// BE-02：无备用路由属预期（NoRows）；其它查询失败必须可观测，仍继续主模型。
		s.observeFailure(ctx, slog.LevelWarn, "备用模型路由查询失败", observeFields{
			ErrorCode: "agent_run_fallback_route_failed", Route: "internal/agent/run/fallback_route",
			Extras: map[string]any{"run_id": st.RunID.String(), "err": err.Error()},
		})
	}
	if fbProvider != nil && strings.TrimSpace(fbModel) != "" {
		fb := route{ProviderID: *fbProvider, Model: strings.TrimSpace(fbModel)}
		var fenc []byte
		if err := s.db.QueryRow(ctx, `SELECT name, base_url, api_key_enc FROM model_provider
			WHERE id=$1 AND workspace_id=$2 AND execution_location='server' AND status='active'`, *fbProvider, st.WorkspaceID).
			Scan(&fb.ProviderName, &fb.BaseURL, &fenc); err == nil {
			if fb.APIKey, err = s.box.Decrypt(fenc); err == nil {
				for _, m := range models {
					if m.ProviderID == fb.ProviderID && m.Model == fb.Model {
						rt.Fallback = &fb
						break
					}
				}
			}
		}
	}
	return rt, nil
}

// agentCallModel 调用一次模型并写 ai_call（第 6.1 节第 2.2、2.5 项）。
func (s *Server) agentCallModel(ctx context.Context, st *agentRunState, rt *route, p agentModelPayload,
	send func(string, any)) (agentRoundResult, error) {
	out := agentRoundResult{}
	if err := s.checkLimit(ctx); err != nil {
		return out, err
	}
	if err := s.agentGoalBoundary(ctx, st); err != nil {
		return out, err
	}
	attempts := []*route{rt}
	if rt.Fallback != nil {
		attempts = append(attempts, rt.Fallback)
		if v, _ := ctx.Value(ctxPreferFallback).(bool); v {
			attempts = attempts[1:]
		}
	}
	var lastErr, err error
	streamed := false
	for i, cur := range attempts {
		if st.RuntimeModel != nil && (st.RuntimeModel.ProviderID != cur.ProviderID || st.RuntimeModel.Model != cur.Model) {
			if err := s.agentRecordRuntimeConfig(context.WithoutCancel(ctx), st, cur); err != nil {
				return out, err
			}
		}
		var got atomic.Bool
		out.Text, out.Usage, out.Calls, out.Finish, lastErr = s.streamAgentRound(ctx, st, cur, p, &got, send)
		status, errText := "ok", ""
		if lastErr != nil {
			status, errText = "failed", lastErr.Error()
			if ctx.Err() != nil {
				status = "cancelled"
			}
		}
		if got.Load() {
			streamed = true
		}
		fallbackUsed := cur.ProviderID != rt.ProviderID || cur.Model != rt.Model
		out.CallID, err = s.writeAgentAICall(ctx, st, cur, p, status, errText, out.Usage, fallbackUsed)
		if err != nil {
			return out, err
		}
		out.Fallback = fallbackUsed
		if lastErr == nil {
			return out, nil
		}
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		if i+1 < len(attempts) && !streamed && retryable(lastErr) {
			slog.Warn("智能体主模型不可用，切换备用模型", "run_id", st.RunID.String(), "err", lastErr)
			continue
		}
		var unavailable *APIError
		if errors.As(lastErr, &unavailable) && unavailable.Code == "ai_provider_unavailable" {
			return out, unavailable
		}
		return out, upstreamFailureAPIError(lastErr, st.ProviderName)
	}
	return out, lastErr
}

// streamAgentRound 是一次模型调用，带第 15 秒首字超时与熔断（D-054、D-069）。
func (s *Server) streamAgentRound(ctx context.Context, st *agentRunState, rt *route, p agentModelPayload,
	got *atomic.Bool, send func(string, any)) (string, ai.Usage, []ai.ToolCall, string, error) {
	attempt, err := s.beginProviderCall(rt.ProviderID)
	if err != nil {
		return "", ai.Usage{}, nil, "", err
	}
	actx, cancel := context.WithCancel(ctx)
	defer cancel()
	var desktopTimeout *desktopModelTimeout
	if rt.Desktop != nil {
		desktopTimeout = newDesktopModelTimeout(s.desktopFirstContentBudget(), desktopModelIdleTimeout, cancel)
		defer desktopTimeout.Stop()
	} else {
		timer := time.AfterFunc(s.firstTokenTimeout, func() {
			if !got.Load() {
				cancel()
			}
		})
		defer timer.Stop()
	}
	limit := agentMaxOutputTokens
	callRoute := rt
	if rt.Desktop != nil && !st.Deadline.IsZero() {
		copyRoute := *rt
		copyExecution := *rt.Desktop
		copyExecution.Deadline = st.Deadline
		copyRoute.Desktop = &copyExecution
		callRoute = &copyRoute
	}
	modelCtx, client := s.aiClientForRoute(actx, callRoute)
	text, usage, calls, finish, err := ai.Stream(modelCtx, client, ai.Request{
		BaseURL: rt.BaseURL, APIKey: rt.APIKey, Model: rt.Model,
		Messages:   p.Messages,
		Tools:      p.Tools,
		ToolChoice: p.ToolChoice,
		Round:      p.Round,
		MaxTokens:  &limit,
		OnActivity: func() {
			if rt.Desktop != nil {
				got.Store(true)
				desktopTimeout.Activity()
			}
		},
	}, func(d string) {
		got.Store(true)
		if send != nil {
			send("delta", map[string]string{"text": d})
		}
	})
	if send != nil {
		send("delta_flush", nil)
	}
	var timeoutErr error
	if desktopTimeout != nil {
		timeoutErr = desktopTimeout.Error()
	}
	if timeoutErr != nil {
		err = timeoutErr
	} else if err != nil && ctx.Err() == nil && actx.Err() != nil && !got.Load() {
		err = errFirstToken
	}
	s.finishProviderCall(rt.ProviderID, attempt, ctx, err)
	return text, usage, calls, finish, err
}

// writeAgentAICall 写一条 ai_call（第 6.1 节第 2.5 项）。
func (s *Server) writeAgentAICall(ctx context.Context, st *agentRunState, rt *route, p agentModelPayload,
	status, errText string, usage ai.Usage, fallbackUsed bool) (uuid.UUID, error) {
	names := make([]string, 0, len(p.Tools))
	for _, t := range p.Tools {
		names = append(names, t.Function.Name)
	}
	refs := map[string]any{"agent": map[string]any{
		"run_id": st.RunID.String(), "round": p.Round, "tools": names,
		"mode": agentEffectiveMode(st.Mode, ident(ctx).Role), "execution_origin": st.ExecutionOrigin,
	}}
	if fallbackUsed {
		refs["fallback_used"] = true
		refs["fallback_model"] = rt.ProviderName + " / " + rt.Model
	}
	snap := agentSkillCallSnapshot(st)
	if snap != nil {
		refs["skills"] = skillSharedRefs(snap)
	}
	private, ownerID, err := snap.privateRefs()
	if err != nil {
		return uuid.Nil, err
	}
	raw, _ := json.Marshal(refs)
	var id uuid.UUID
	err = s.db.QueryRow(context.WithoutCancel(ctx), `INSERT INTO ai_call
		(workspace_id, account_id, work_id, task_type, provider, model, template_version, context_refs,
		 prompt_tokens, completion_tokens, status, error, context_owner_user_id, private_context_refs)
		VALUES ($1,$2,$3,'agent_chat',$4,$5,1,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
		st.WorkspaceID, st.AccountID, nil, rt.ProviderName, rt.Model, raw,
		usage.PromptTokens, usage.CompletionTokens, status, truncate(errText, 500), ownerID, private).Scan(&id)
	return id, err
}

// ---------- 轮次循环（第 6.1 节） ----------

// errAgentToolInvalid 是连续无效工具调用达到上限时的终止错误（第 6.5 节）。
var errAgentToolInvalid = errors.New("连续无效工具调用达到上限")

// agentRun 执行一次运行。send 为 nil 表示客户端已断开，运行继续到结束（第 6.8 节第 1 项）。
// 返回值是运行终态与 reason，供调用方判断是否触发续跑。
func (s *Server) agentRun(ctx context.Context, st *agentRunState, rt *route, send func(string, any)) (status, reason string) {
	id := ident(ctx)
	status, reason = "completed", ""
	defer func() { s.finishAgentRun(ctx, st, status, reason, send) }()
	st.StartedAt = s.now()
	if send != nil {
		send("run", map[string]any{"run_id": st.RunID, "status": "running"})
	}
	runSeconds := agentRunSeconds
	if st.ExecutionOrigin == "routine" {
		runSeconds = 300
	}
	if st.ExecutionOrigin == "delegation" {
		runSeconds = delegationBudgetPerTaskSeconds
	}
	st.Deadline = s.now().Add(time.Duration(runSeconds) * time.Second)
	if st.GoalID != nil {
		remaining := st.GoalSecondsBudget - st.GoalUsedSeconds
		if remaining <= 0 {
			status, reason = "completed", "goal_budget"
			return
		}
		if remaining < agentRunSeconds {
			st.Deadline = s.now().Add(time.Duration(remaining) * time.Second)
		}
	}
	if st.Trigger == "compact" {
		if err := s.agentCompactOnce(ctx, st, rt, send); err != nil {
			status = "failed"
			s.agentRunError(st, err)
			if ctx.Err() != nil {
				status = "stopped"
			}
		}
		return status, reason
	}

	for st.Rounds < st.maxRounds() {
		// 第 6.1 节第 2.1 项：取消标记、截止时间；第 9.3 节第 2 项：维护模式。
		if ctx.Err() != nil {
			status = "stopped"
			return
		}
		var persistedStage string
		if err := s.db.QueryRow(ctx, `SELECT stage FROM agent_run WHERE id=$1 AND status IN ('queued','running')`, st.RunID).Scan(&persistedStage); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				status = "stopped"
			} else {
				status = "failed"
				s.agentRunError(st, err)
			}
			return
		}
		if persistedStage == "stopping" {
			status = "stopped"
			return
		}
		if !s.now().Before(st.Deadline) {
			status, reason = "completed", agentReasonDeadline
			return
		}
		if on, err := s.systemBool(ctx, "maintenance_mode", false); err == nil && on && !id.SystemAdmin {
			status = "stopped"
			return
		}
		if agentWorkbenchFeatures()["run_control"] {
			if err := s.agentConsumeSteers(ctx, st); err != nil {
				if ctx.Err() != nil {
					status = "stopped"
				} else {
					status = "failed"
					s.agentRunError(st, err)
				}
				return
			}
		}
		release, err := s.waitAIWorker(ctx, func() {
			if send != nil {
				send("stage", map[string]string{"stage": "queued"})
			}
		})
		if err != nil {
			if ctx.Err() != nil {
				status = "stopped"
			} else {
				status = "failed"
				s.agentRunError(st, err)
			}
			return
		}
		res, rerr := s.agentRound(ctx, st, rt, id, send)
		release()
		if rerr != nil {
			if ctx.Err() != nil {
				status = "stopped"
			} else if errors.Is(rerr, errAgentGoalBudgetReached) {
				status, reason = "completed", "goal_budget"
			} else if errors.Is(rerr, errAgentGoalPaused) {
				status = "stopped"
			} else if errors.Is(rerr, errAgentToolInvalid) {
				status = "failed"
				st.ErrCode = "agent_tool_invalid"
				st.ErrMsg = "连续多次调用了不存在的工具或参数不正确，本次运行已停止"
			} else {
				status = "failed"
				s.agentRunError(st, rerr)
			}
			return
		}
		if st.AwaitingInput {
			status = "awaiting_input"
			return
		}
		if ctx.Err() != nil {
			status = "stopped"
			return
		}
		if len(res.Calls) == 0 {
			// 第 6.1 节第 2.7 项：没有工具调用。A1 三闸在 agentRound 落库前已执行：
			// 第一次无证据声称本轮以纠正提示返回，继续循环；其余情况文本已按
			// demo/改写落库，运行完成。
			if strings.HasPrefix(res.Text, "你声称完成了：") {
				st.Rounds++
				continue
			}
			return
		}
		if st.CardsThisRound > 0 {
			// 第 5.2 节第 8 项、第 6.1 节第 2.9 项：说明轮后进入 awaiting_confirmation。
			st.Rounds++
			note, nerr := s.agentExplanationRound(ctx, st, rt, send)
			if nerr != nil {
				if ctx.Err() != nil {
					status = "stopped"
				} else {
					status = "failed"
					s.agentRunError(st, nerr)
				}
				return
			}
			if strings.TrimSpace(note) != "" {
				// BE-02：说明轮已成功；落库失败不回滚已提出的卡片，但必须可观测。
				if _, err := s.agentSaveAssistantText(ctx, st, note); err != nil {
					s.observeFailure(ctx, slog.LevelWarn, "说明轮助手消息落库失败", observeFields{
						ErrorCode: "agent_run_explanation_save_failed", Route: "internal/agent/run/explanation",
						Extras: map[string]any{"run_id": st.RunID.String(), "err": err.Error()},
					})
				}
			}
			status = "awaiting_confirmation"
			return
		}
	}
	// 第 6.1 节第 3 项：轮次用尽。REF41 A2-A3/A2-A4：不返回“completed”空话，
	// 生成三段结构化收尾（计划步骤/动作卡片/未答问题，纯模板不调模型），
	// outcome=partial、reason=round_limit；awaiting_confirmation 已在上方 return 优先。
	wrapUp := s.agentBuildWrapUp(ctx, st.RunID.String())
	st.TruthCheckRaw = agentTruthWithWrapUp(st.TruthCheckRaw, wrapUp)
	if _, err := s.agentSaveAssistantText(ctx, st, agentWrapUpText(wrapUp)); err != nil {
		s.agentRunError(st, err)
		status = "failed"
		return status, reason
	}
	st.Outcome = "partial"
	status, reason = "completed", agentReasonRoundLimit
	return status, reason
}

// agentRunError 把错误翻译成 agent_run 上的错误码与提示。
func (s *Server) agentRunError(st *agentRunState, err error) {
	var ae *APIError
	if errors.As(err, &ae) {
		st.ErrCode = ae.Code
		st.ErrMsg = ae.Message
		return
	}
	st.ErrCode = "internal"
	st.ErrMsg = truncate(err.Error(), 300)
}

// agentRound 执行一轮：组装上下文、调用模型、保存助手消息、逐个处理工具调用。
func (s *Server) agentRound(ctx context.Context, st *agentRunState, rt *route, id *identity,
	send func(string, any)) (agentRoundResult, error) {
	st.Rounds++
	st.MessageKey = st.RunID.String() + ":" + strconv.Itoa(st.Rounds)
	st.PartialOutput = ""
	st.PartialChunkIndex = 0
	if send != nil {
		send("stage", map[string]string{"stage": "thinking"})
	}
	// DEV-SK3 / 8.2 节：每轮复核当前活动技能区；失效返回 skill_context_changed 停止运行。
	if st.AccountID != nil {
		if acc, accErr := s.account(ctx, *st.AccountID); accErr == nil {
			if err := s.agentSkillVerifyActive(ctx, st, acc); err != nil {
				return agentRoundResult{}, err
			}
		}
	}
	msgs, err := s.agentBuildMessages(ctx, st, id)
	if err != nil {
		return agentRoundResult{}, err
	}
	tools := agentToolsFor(st, id)
	res, err := s.agentCallModel(ctx, st, rt, agentModelPayload{
		Messages: msgs, Tools: tools, ToolChoice: "auto", Round: st.Rounds,
	}, send)
	if err != nil {
		return agentRoundResult{}, err
	}
	st.PromptTokens += res.Usage.PromptTokens
	st.CompletionTokens += res.Usage.CompletionTokens
	// REF41 A1：零工具调用的最终回答先过“声称—证据”三闸（只查最终回答，
	// 不查中间推理；有证据不误伤；模拟模型 demo 前缀不 nudge）。
	if len(res.Calls) == 0 {
		simulated := st.Demo || strings.Contains(st.ProviderName, "模拟")
		if simulated {
			st.Demo = true
		}
		rewritten, check := s.agentFinalizeTruth(ctx, st, res.Text, simulated)
		if !simulated && check.Evidence == 0 && len(check.Claims) > 0 && st.FabricationNudges == 0 {
			// 第一次：注入纠正提示（不落声称原文为最终回答），继续循环。
			st.FabricationNudges++
			st.RawFinalText = res.Text
			st.TruthCheckRaw = agentTruthMarshal(check)
			if _, err := s.agentSaveAssistantText(ctx, st, rewritten); err != nil {
				return agentRoundResult{}, err
			}
			res.Text = rewritten
			return res, nil
		}
		if rewritten != res.Text {
			// 第二次拦截或模拟演示：改写后文本落库，原文收尾写 raw_final_text。
			st.RawFinalText = res.Text
			if !simulated && len(check.Blocked) > 0 {
				st.Outcome = "partial"
			}
			res.Text = rewritten
		}
		st.TruthCheckRaw = agentTruthMarshal(check)
	}
	if _, err := s.agentSaveAssistantCall(ctx, st, res); err != nil {
		return agentRoundResult{}, err
	}
	st.CardsThisRound = 0
	// REF41 A2-A2：demo 阻断在卡片执行入口（agent_execute），提案阶段保留——
	// 卡片提案本身不是外部副作用，用户确认后的真实执行才被 demo_blocked 拦截。
	if err := s.agentHandleToolGroup(ctx, st, id, res.Calls, send); err != nil {
		return agentRoundResult{}, err
	}
	return res, nil
}

// agentExplanationRound 是第 5.2 节第 8 项的说明轮：不带工具定义，也不发送 tool_choice。
// 本次把它计入轮次（消耗模型输出），已在 90 文档登记。
func (s *Server) agentExplanationRound(ctx context.Context, st *agentRunState, rt *route,
	send func(string, any)) (string, error) {
	st.MessageKey = st.RunID.String() + ":explanation:" + strconv.Itoa(st.Rounds)
	st.PartialOutput = ""
	st.PartialChunkIndex = 0
	msgs, err := s.agentBuildMessages(ctx, st, ident(ctx))
	if err != nil {
		return "", err
	}
	res, err := s.agentCallModel(ctx, st, rt, agentModelPayload{Messages: msgs, Round: st.Rounds}, send)
	if err != nil {
		return "", err
	}
	st.PromptTokens += res.Usage.PromptTokens
	st.CompletionTokens += res.Usage.CompletionTokens
	return res.Text, nil
}

// ---------- 消息写入 ----------

// agentInsertMessage 写入一条消息并推进对话的 seq 与 last_message_at（第 10 节）。
func (s *Server) agentInsertMessage(ctx context.Context, st *agentRunState, role, content string,
	toolCalls any, toolCallID, toolName string, attachments []uuid.UUID, callID *uuid.UUID) (*agentMessageView, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	view, err := s.agentInsertMessageTx(ctx, tx, st, role, content, toolCalls, toolCallID, toolName, attachments, callID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return view, nil
}

func (s *Server) agentInsertMessageTx(ctx context.Context, tx pgx.Tx, st *agentRunState, role, content string,
	toolCalls any, toolCallID, toolName string, attachments []uuid.UUID, callID *uuid.UUID) (*agentMessageView, error) {
	if attachments == nil {
		attachments = []uuid.UUID{}
	}
	var seq int
	if err := tx.QueryRow(ctx, `UPDATE agent_conversation
		SET next_seq = next_seq + 1, last_message_at = now(), updated_at = now()
		WHERE id=$1 RETURNING next_seq`, st.ConversationID).Scan(&seq); err != nil {
		return nil, err
	}
	messageKey := ""
	if role == "assistant" {
		messageKey = st.MessageKey
	}
	view := agentMessageView{Seq: seq, Role: role, Content: content, AICallID: callID, RunID: &st.RunID,
		MessageKey: messageKey}
	if err := tx.QueryRow(ctx, `INSERT INTO agent_message
		(conversation_id, seq, run_id, role, content, tool_calls, tool_call_id, tool_name, attachment_ids, ai_call_id, message_key)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, created_at`,
		st.ConversationID, seq, st.RunID, role, content, toolCalls, toolCallID, toolName, attachments, callID, messageKey).
		Scan(&view.ID, &view.CreatedAt); err != nil {
		return nil, err
	}
	if role == "assistant" || role == "action_result" || role == "system_note" || role == "user" {
		if _, err := appendAgentEventTx(ctx, tx, st.ConversationID, &st.RunID, "message.saved", map[string]any{
			"message_id": view.ID, "seq": view.Seq, "role": role, "content": content, "message_key": messageKey,
		}, nil); err != nil {
			return nil, err
		}
	}
	if role == "assistant" {
		if _, err := tx.Exec(ctx, `UPDATE agent_run SET partial_message_key='',partial_output='',partial_chunk_index=0,
			partial_updated_at=NULL WHERE id=$1`, st.RunID); err != nil {
			return nil, err
		}
	}
	view.Attachments = []agentAttachmentView{}
	return &view, nil
}

// agentSaveAssistantCall 保存助手消息（文字 + tool_calls，第 6.1 节第 2.6 项）。
func (s *Server) agentSaveAssistantCall(ctx context.Context, st *agentRunState, res agentRoundResult) (*agentMessageView, error) {
	var toolCalls any
	if len(res.Calls) > 0 {
		arr := make([]map[string]any, 0, len(res.Calls))
		for _, c := range res.Calls {
			arr = append(arr, map[string]any{
				"id": c.ID, "name": c.Function.Name, "arguments": c.Function.Arguments,
			})
		}
		toolCalls = arr
	}
	content := res.Text
	// REF41 A1-A5：改写后文本落 agent_message.content，原文由收尾写 raw_final_text。
	if st.FinalTextOverride != nil && *st.FinalTextOverride != "" {
		content = *st.FinalTextOverride
	}
	return s.agentInsertMessage(ctx, st, "assistant", content, toolCalls, "", "", nil, &res.CallID)
}

// agentSaveAssistantText 保存一条纯文字助手消息（说明轮或系统提示）。
func (s *Server) agentSaveAssistantText(ctx context.Context, st *agentRunState, text string) (*agentMessageView, error) {
	return s.agentInsertMessage(ctx, st, "assistant", text, nil, "", "", nil, nil)
}

// agentToolRecord 是一个工具调用的结果：交给模型的投影与落库的完整脱敏原文。
type agentToolRecord struct {
	Model   []byte
	Raw     []byte
	Summary string
	// Attachments 是随工具结果消息落库的附件（当前仅 device_observe 快照截图）。
	Attachments []uuid.UUID
}

// agentToolOutcome 在同一短事务内提交脱敏工具结果与tool.ended，提交后才投影旧SSE。
func (s *Server) agentToolOutcome(ctx context.Context, st *agentRunState, call ai.ToolCall, rec agentToolRecord,
	ok bool, send func(string, any)) error {
	status := "done"
	if !ok {
		status = "error"
	}
	return s.agentCommitToolOutcome(ctx, st, call, rec, status, send)
}

// agentToolError 返回一种工具级错误，并计入连续无效调用（第 6.6 节）。
func (s *Server) agentToolError(ctx context.Context, st *agentRunState, call ai.ToolCall, code, msg string,
	send func(string, any)) error {
	st.InvalidCalls++
	payload, _ := json.Marshal(map[string]any{"ok": false, "error": map[string]any{"code": code, "message": msg}})
	if err := s.agentToolOutcome(ctx, st, call, agentToolRecord{Model: payload, Raw: payload, Summary: msg}, false, send); err != nil {
		return err
	}
	if st.InvalidCalls >= agentMaxInvalidCalls {
		return errAgentToolInvalid
	}
	return nil
}

// ---------- 工具调用处理（第 6.1 节第 2.8 项、第 6.6 节） ----------

// agentHandleToolCall 按返回顺序处理一个工具调用。
func (s *Server) agentHandleToolCall(ctx context.Context, st *agentRunState, id *identity,
	call ai.ToolCall, send func(string, any)) error {
	st.ToolStartedAt = s.now()
	if err := s.agentToolStarted(context.WithoutCancel(ctx), st, call, send); err != nil {
		if errors.Is(err, context.Canceled) {
			st.ToolStartedAt = time.Time{}
			return s.agentCancelledTool(ctx, st, call, send)
		}
		return err
	}
	if ctx.Err() != nil {
		return s.agentCancelledTool(ctx, st, call, send)
	}
	name := call.Function.Name
	// REF41 A6-A3：角色白名单强制（逐次调用前检查；越权 tool_not_allowed 不执行）。
	if !agentRoleAllowed(st.Role, name) {
		return s.agentToolError(ctx, st, call, "tool_not_allowed", "角色白名单不允许调用 "+name, send)
	}
	raw := strings.TrimSpace(call.Function.Arguments)
	if raw == "" {
		raw = "{}"
	}
	var args map[string]any
	if err := json.Unmarshal([]byte(raw), &args); err != nil {
		return s.agentToolError(ctx, st, call, "invalid_arguments", "工具参数不是合法 JSON："+err.Error(), send)
	}
	t := st.loadedTool(id, name)
	if t == nil {
		return s.agentToolError(ctx, st, call, "unknown_tool", "还不知道这个工具；先用 load_tool_domain 加载对应领域", send)
	}
	// delegate_task 的会话与父 run 标识由当前运行权威注入：模型无从得知这两个 UUID，
	// 让模型填写会造成必填参数缺失或伪造。模型参数无法覆盖注入值。
	if t.Name == "delegate_task" {
		args["conversationId"] = st.ConversationID.String()
		args["parent_run_id"] = st.RunID.String()
	}
	if err := s.agentGoalBoundary(ctx, st); err != nil {
		return s.agentToolLimitWithCode(ctx, st, call, "agent_goal_budget_reached", "任务目标预算已达到，本次不再处理工具调用", send)
	}
	clean := map[string]any{}
	for _, p := range t.Params {
		v, ok := args[p.Name]
		if !ok || v == nil {
			if p.Required {
				return s.agentToolError(ctx, st, call, "invalid_arguments", "缺少参数 "+p.Name, send)
			}
			continue
		}
		got, err := agentValidateParam(p, v)
		if err != nil {
			return s.agentToolError(ctx, st, call, "invalid_arguments", err.Error(), send)
		}
		clean[p.Name] = got
	}
	st.InvalidCalls = 0

	// 本地元工具不经分发器（第 3.3 节第 3 项）。
	if t.Path == "" {
		if st.ExecutionOrigin == "routine" && !agentRoutineToolAllowed(t, clean) {
			return s.agentToolError(ctx, st, call, "unknown_tool", "例行任务不能调用此元工具或参数", send)
		}
		return s.agentMetaTool(ctx, st, t, call, clean, send)
	}

	switch t.Kind {
	case toolR, toolG:
		limit, label := agentMaxReads, "读取"
		if t.Kind == toolG {
			limit, label = agentMaxGenerates, "生成"
		}
		used := st.ReadCalls
		if t.Kind == toolG {
			used = st.GenerateCalls
		}
		if used >= limit {
			// 第 6.5 节：限额已满返回 agent_limit_reached，不计入连续无效。
			return s.agentToolLimit(ctx, st, call, "本次运行的"+label+"次数已达上限，请先用已读到的内容回答或减少调用", send)
		}
		if t.Kind == toolR {
			st.ReadCalls++
		} else {
			st.GenerateCalls++
		}
		if agentToolExternal(t.Name) {
			// 第 6.3 节第 3 项：读过外部来源，本运行提出的卡片带来源提示。
			st.ExternalRead = true
		}
		return s.agentToolDispatch(ctx, st, t, call, clean, send)
	case toolW, toolH, toolX:
		// 设备写类工具走自己的确认卡链路：/tools/device/commands 内校验租约/视觉/硬禁区，
		// 生成 preview 后落 tool_name='device_command' 卡（docs/45 §5.2⑥）。不能再交给
		// agentPropose 生成通用 tool_name='device_tap' 卡片，否则会与设备卡并存且 ActionCards
		// 无法渲染成手机操作确认卡。
		if t.Domain == "device" {
			return s.agentToolDispatch(ctx, st, t, call, clean, send)
		}
		return s.agentPropose(ctx, st, id, t, call, clean, send)
	}
	return s.agentToolError(ctx, st, call, "unknown_tool", "该工具当前不可用", send)
}

// agentToolLimit 返回限额类工具错误（不计入连续无效，第 6.6 节）。
func (s *Server) agentToolLimit(ctx context.Context, st *agentRunState, call ai.ToolCall, msg string,
	send func(string, any)) error {
	return s.agentToolLimitWithCode(ctx, st, call, "agent_limit_reached", msg, send)
}

// agentToolLimitWithCode 返回带自定义错误码的限额类工具错误（不计入连续无效）。
func (s *Server) agentToolLimitWithCode(ctx context.Context, st *agentRunState, call ai.ToolCall, code, msg string,
	send func(string, any)) error {
	payload, _ := json.Marshal(map[string]any{"ok": false, "error": map[string]any{"code": code, "message": msg}})
	return s.agentToolOutcome(ctx, st, call, agentToolRecord{Model: payload, Raw: payload, Summary: msg}, false, send)
}

// agentToolDispatch 经分发器执行一次 R / G 工具调用。
func (s *Server) agentToolDispatch(ctx context.Context, st *agentRunState, t *AgentTool, call ai.ToolCall,
	args map[string]any, send func(string, any)) error {
	if !agentRunToolAllowed(st, t, ident(ctx)) || st.ExecutionOrigin == "routine" && !agentRoutineToolAllowed(t, args) {
		return s.agentToolError(ctx, st, call, "unknown_tool", "当前模式或来源不可调用此工具", send)
	}
	if st.ExecutionOrigin == "routine" {
		if err := s.validateAgentRoutineToolArgs(ctx, st, t, args); err != nil {
			var apiError *APIError
			if errors.As(err, &apiError) {
				return s.agentToolError(ctx, st, call, apiError.Code, apiError.Message, send)
			}
			return err
		}
	}
	if ctx.Err() != nil {
		return s.agentCancelledTool(ctx, st, call, send)
	}
	if err := s.agentGoalBoundary(ctx, st); err != nil {
		return s.agentToolLimitWithCode(ctx, st, call, "agent_goal_budget_reached", "任务目标预算已达到，本次不再调用工具", send)
	}
	ctx = context.WithoutCancel(ctx)
	secrets := s.agentSecretValues(ctx, st.WorkspaceID)
	started := s.now()
	timeout := agentReadTimeout
	if t.Kind == toolG {
		timeout = agentGenerateTimeout
	}
	res, err := s.dispatchAgentTool(ctx, agentDispatchRequest{
		Principal: agentPrincipal{SessionID: st.SessionID, UserID: st.UserID, WorkspaceID: st.WorkspaceID,
			ConversationID: st.ConversationID, RunID: st.RunID,
			RoutineID: agentRunRoutineID(st), RoutineOccurrenceID: agentRunRoutineOccurrenceID(st)},
		Tool:    t,
		Args:    args,
		// 设备写工具把本次运行的模型视觉能力作为内部人工字段 vision 注入请求体，
		// 服务端据此执行 device_model_no_vision 门控（模型不可见、不可覆盖）。
		Human:   map[string]any{"vision": st.Vision},
		Timeout: timeout,
	})
	if err != nil {
		payload, _ := json.Marshal(map[string]any{"ok": false, "error": map[string]any{"code": "timeout", "message": "工具调用超时或失败：" + truncate(err.Error(), 200)}})
		return s.agentToolOutcome(ctx, st, call, agentToolRecord{Model: payload, Raw: payload, Summary: "调用失败"}, false, send)
	}
	summary := agentToolSummary(res.Model)
	rec := agentToolRecord{Model: res.Model, Summary: summary}
	if res.Status >= 400 {
		rec.Model = agentErrorEnvelope(res.Status, res.Raw)
		rec.Raw = agentRawResultForStorage(res.Status, res.Raw, secrets)
		rec.Summary = summary
		if st.ExecutionOrigin == "routine" && (res.Status == http.StatusUnauthorized || res.Status == http.StatusForbidden) {
			s.pauseAgentRoutineForRevocation(ctx, st)
		}
		return s.agentToolOutcome(ctx, st, call, rec, false, send)
	}
	rec.Raw = agentRawResultForStorage(res.Status, res.Raw, secrets)
	// §6.8：device_observe 成功结果携带快照 ID，作为附件挂到本次工具结果消息，
	// 下一轮组装消息时按 own run + st.Vision + 每消息 ≤4 图规则转成 msg.Images。
	if t.Name == "device_observe" {
		rec.Attachments = s.deviceObserveAttachments(ctx, res.Raw)
	}
	// 第 4.4 节第 6 项：G 类结果回写来源 ai_call_id，执行阶段据此为段落注入 applied。
	// 标签必须在消息落库之后回写：先落库再打标，否则 UPDATE 匹配不到行。
	tagErr := s.agentToolOutcome(ctx, st, call, rec, true, send)
	s.agentTagSourceCall(ctx, st, t.Name, call.ID, started, res.Done)
	if tagErr == nil && t.Kind == toolG {
		if err := s.agentProjectGArtifact(ctx, st, t.Name, call.ID, args, rec.Raw); err != nil {
			slog.Error("agent artifact projection failed", "tool_name", t.Name, "error", err)
		}
	}
	return tagErr
}

// agentTagSourceCall 把来源 AI 调用写回该工具结果消息（第 4.4 节第 6 项）。
func (s *Server) agentTagSourceCall(ctx context.Context, st *agentRunState, toolName, callID string, from time.Time, done json.RawMessage) {
	if agentToolSourceKind(toolName) != agentSrcG {
		return
	}
	source := uuid.Nil
	if agentSkillDefSourceTools[toolName] && len(done) > 0 {
		var d struct {
			AICallID string `json:"ai_call_id"`
		}
		if json.Unmarshal(done, &d) == nil {
			if id, err := uuid.Parse(d.AICallID); err == nil {
				source = id
			}
		}
	}
	if source == uuid.Nil {
		source = s.agentLinkAICall(ctx, st.WorkspaceID, from, s.now().Add(time.Second))
	}
	if source == uuid.Nil {
		return
	}
	// BE-02：溯源打标失败不阻断已成功的工具结果，但必须可观测。
	if _, err := s.db.Exec(ctx, `UPDATE agent_message SET ai_call_id=$1
		WHERE conversation_id=$2 AND tool_call_id=$3`, source, st.ConversationID, callID); err != nil {
		s.observeFailure(ctx, slog.LevelWarn, "工具结果溯源打标失败", observeFields{
			ErrorCode: "agent_run_tag_source_failed", Route: "internal/agent/run/tag_source",
			Extras: map[string]any{"run_id": st.RunID.String(), "tool_call_id": callID, "err": err.Error()},
		})
	}
}

// deviceObserveAttachments 从 observe 成功结果体解析快照 ID，作为工具结果消息附件。
func (s *Server) deviceObserveAttachments(ctx context.Context, raw []byte) []uuid.UUID {
	var body struct {
		SnapshotID string `json:"snapshot_id"`
	}
	if json.Unmarshal(raw, &body) != nil || strings.TrimSpace(body.SnapshotID) == "" {
		return nil
	}
	snapshotID, err := uuid.Parse(body.SnapshotID)
	if err != nil {
		return nil
	}
	return []uuid.UUID{snapshotID}
}

// agentToolSummary 取工具结果的一行摘要，用于 tool 事件与折叠行。
func agentToolSummary(model []byte) string {
	var v any
	if err := json.Unmarshal(model, &v); err != nil {
		return truncate(strings.TrimSpace(string(model)), 120)
	}
	return truncate(firstLine(strings.TrimSpace(string(model))), 120)
}

// ---------- 运行收尾（第 6.1 节第 4 项） ----------

// finishAgentRun 更新 agent_run 的终态、写回 loaded_domains，并在有客户端时发送 done。
func (s *Server) finishAgentRun(ctx context.Context, st *agentRunState, status, reason string, send func(string, any)) {
	finished := s.now()
	finishCtx := context.WithoutCancel(ctx)
	tx, txErr := s.db.Begin(finishCtx)
	if txErr == nil {
		defer tx.Rollback(finishCtx)
		_, txErr = tx.Exec(finishCtx, `SELECT id FROM agent_conversation WHERE id=$1 FOR UPDATE`, st.ConversationID)
		var stage string
		if txErr == nil {
			txErr = tx.QueryRow(finishCtx, `SELECT stage FROM agent_run WHERE id=$1`, st.RunID).Scan(&stage)
		}
		if stage == "stopping" {
			status, reason = "stopped", ""
			st.ErrCode, st.ErrMsg = "", ""
		}
		if txErr == nil {
			// REF41 A1：outcome 默认 completed；partial 由第二次拦截写入；demo 为模拟模型标记。
			outcome := st.Outcome
			if outcome == "" {
				if st.Demo {
					outcome = "partial"
				} else {
					outcome = "completed"
				}
			}
			if status != "completed" {
				outcome = map[string]string{"failed": "failed", "stopped": "stopped",
					"awaiting_input": "awaiting_input", "awaiting_confirmation": "awaiting_confirmation"}[status]
				if outcome == "" {
					outcome = "completed"
				}
			}
			truthRaw := st.TruthCheckRaw
			if len(truthRaw) == 0 {
				truthRaw = []byte("{}")
			}
			rawFinal := st.RawFinalText
			// REF41 A8：成本与 token 在同一收尾事务里落库；计算失败按未定价（NULL）处理，
			// 不改变 run 状态，也不阻断收尾。
			costMicros, costCurrency := s.agentRunCostForRunTx(finishCtx, tx, st)
			txErr = tx.QueryRow(finishCtx, `UPDATE agent_run SET status=$2, stage=$3, reason=$4,
		rounds=$5, read_calls=$6, generate_calls=$7, actions_proposed=$8, prompt_tokens=$9,
		completion_tokens=$10, external_read=$11, error_code=$12, error_message=$13, finished_at=$14,
		fabrication_nudges=$15, outcome=$16, demo=$17, final_check=$18, raw_final_text=$19,
		cost_micros=$20, cost_currency=$21
		WHERE id=$1 AND status IN ('queued','running') RETURNING finished_at`, st.RunID, status, status, reason,
				st.Rounds, st.ReadCalls, st.GenerateCalls, st.ActionsProposed, st.PromptTokens, st.CompletionTokens,
				st.ExternalRead, st.ErrCode, st.ErrMsg, finished,
				st.FabricationNudges, outcome, st.Demo, truthRaw, rawFinal, costMicros, costCurrency).Scan(&finished)
		}
		if txErr == nil && st.ExecutionOrigin != "routine" {
			txErr = agentMarkRunSteersForReviewTx(finishCtx, tx, st.ConversationID, st.RunID)
		}
		// DEV-A13：记录父 run 结束（必要时组转 waiting_user），并结算承接 run 的父汇总预留。
		if txErr == nil {
			txErr = s.finishDelegationTx(finishCtx, tx, st)
		}
		var goalNotice string
		if txErr == nil && st.GoalID != nil && st.ExecutionOrigin != "routine" {
			goalNotice, txErr = s.finishAgentGoalTx(finishCtx, tx, st, status, reason)
		}
		var routineNotice *agentRoutineNotice
		if txErr == nil && st.ExecutionOrigin == "routine" {
			routineNotice, txErr = s.finishAgentRoutineTx(finishCtx, tx, st, status, reason)
		}
		if txErr == nil && status == "stopped" && agentWorkbenchFeatures()["run_control"] {
			_, txErr = tx.Exec(finishCtx, `UPDATE agent_conversation SET input_queue_paused=true WHERE id=$1`, st.ConversationID)
		}
		if txErr == nil {
			_, txErr = appendAgentEventTx(finishCtx, tx, st.ConversationID, &st.RunID, "run.ended", map[string]any{
				"status": status, "reason": reason, "error_code": st.ErrCode,
			}, nil)
		}
		if txErr == nil {
			txErr = tx.Commit(finishCtx)
		}
		if txErr == nil && goalNotice != "" {
			s.notify(finishCtx, st.WorkspaceID, st.UserID, "agent_goal", "AI 对话有结果", "AI 对话有结果或需要处理", "/agent/c/"+st.ConversationID.String(), "agent_goal:"+st.RunID.String()+":"+goalNotice)
		}
		if txErr == nil && routineNotice != nil {
			s.notify(finishCtx, routineNotice.WorkspaceID, routineNotice.UserID, "agent_routine", routineNotice.Title,
				routineNotice.Body, "/agent?panel=task&item="+st.RoutineID.String(), routineNotice.Key)
		}
	}
	if txErr != nil {
		slog.ErrorContext(finishCtx, "智能体运行终态或事件保存失败", "run_id", st.RunID.String(), "err", txErr)
	}
	if txErr == nil && st.ExecutionOrigin != "delegation" {
		// DEV-A13：父 run 已交出活动位，派发本 run 创建但尚未派发的子任务。
		s.dispatchPendingDelegationsOfParent(context.WithoutCancel(ctx), st.RunID)
	}
	if len(st.Domains) > 0 {
		// BE-02：loaded_domains 回写失败不影响终态已提交，但下次加载域会偏旧——Warn 可观测。
		if _, err := s.db.Exec(context.WithoutCancel(ctx), `UPDATE agent_conversation SET loaded_domains=$2, updated_at=now() WHERE id=$1`,
			st.ConversationID, st.Domains); err != nil {
			s.observeFailure(finishCtx, slog.LevelWarn, "运行结束回写 loaded_domains 失败", observeFields{
				ErrorCode: "agent_run_loaded_domains_failed", Route: "internal/agent/run/finish",
				Extras: map[string]any{"run_id": st.RunID.String(), "conversation_id": st.ConversationID.String(), "err": err.Error()},
			})
		}
	}
	s.unregisterAgentRun(st.RunID)
	agentReleaseSkillState(st.RunID)
	if st.ExecutionOrigin != "routine" {
		s.maybeSummarize(ctx, st)
	}
	if txErr == nil && st.ExecutionOrigin != "routine" && agentWorkbenchFeatures()["run_control"] {
		queueIdentity := &identity{UserID: st.UserID, WorkspaceID: st.WorkspaceID, SessionID: st.SessionID}
		if current := ident(finishCtx); current != nil {
			copy := *current
			copy.UserID, copy.WorkspaceID, copy.SessionID = st.UserID, st.WorkspaceID, st.SessionID
			queueIdentity = &copy
		}
		queueCtx := context.WithValue(finishCtx, ctxMember, queueIdentity)
		if err := s.agentStartNextQueuedInput(queueCtx, st.ConversationID); err != nil {
			slog.WarnContext(finishCtx, "启动排队输入失败", "conversation_id", st.ConversationID.String(), "err", err)
		}
	}
	if txErr == nil && st.GoalID != nil && st.ExecutionOrigin != "routine" {
		if err := s.agentContinueGoalBackground(finishCtx, st.ConversationID, *st.GoalID); err != nil && !errors.Is(err, errAgentGoalNoContinuation) {
			slog.WarnContext(finishCtx, "目标自动续跑未启动", "goal_id", st.GoalID.String(), "err", err)
		}
	}
	if send != nil {
		if txErr != nil {
			send("error", map[string]any{"code": "internal", "message": "运行状态保存失败，请刷新核对；不要直接重复已执行操作"})
			return
		}
		stage := "waiting_confirmation"
		if status != "awaiting_confirmation" {
			stage = status
		}
		send("done", map[string]any{
			"status": status, "reason": reason, "stage": stage,
			"usage":           map[string]int{"prompt_tokens": st.PromptTokens, "completion_tokens": st.CompletionTokens},
			"pending_actions": s.agentCountPending(ctx, st.ConversationID),
		})
	}
}

// agentCountPending 返回对话中未结束卡片数量（第 11.4 节 done.pending_actions）。
func (s *Server) agentCountPending(ctx context.Context, convID uuid.UUID) int {
	var n int
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM agent_action
		WHERE conversation_id=$1 AND status IN ('pending','executing','needs_input')`, convID).Scan(&n); err != nil {
		// BE-02：计数失败时 done 事件仍发 0，但必须可观测（避免静默低估待处理卡片）。
		s.observeFailure(ctx, slog.LevelWarn, "待处理操作卡片计数失败", observeFields{
			ErrorCode: "agent_run_pending_count_failed", Route: "internal/agent/run/pending_count",
			Extras: map[string]any{"conversation_id": convID.String(), "err": err.Error()},
		})
		return 0
	}
	return n
}

// agentExternalTools 是读取外部来源的条目（第 6.3 节第 3 项、第 5.8 节第 6 项）。
// 附录 A 没有逐条标注 external，这里按文档列举的“热点、对标参考、收件箱、素材、附件”集中登记；
// 修改本集合需要与来源校验（第 4 节）一起核对。
var agentExternalTools = map[string]bool{
	"materials__list": true, "materials__get": true, "materials__usage": true,
	"materials__duplicates": true, "materials__extract": true, "materials__tag_suggest": true,
	"materials__retrieve": true,
	"inbox__list":         true,
	"hot__get":            true, "hot__items": true, "hot__trends": true,
	"references__list":    true,
	"topics__hot_suggest": true,
	"global_search":       true,
}

// agentToolExternal 判断条目是否读取外部来源。
func agentToolExternal(name string) bool { return agentExternalTools[name] }

// ---------- 取消与重启恢复（第 6.7 节第 4 项、第 6.8 节第 2 项） ----------

// registerAgentRun / unregisterAgentRun 维护运行取消句柄。
func (s *Server) registerAgentRun(id uuid.UUID, cancel context.CancelFunc) {
	s.agentRunMu.Lock()
	s.agentRunCancels[id] = cancel
	s.agentRunMu.Unlock()
}

func (s *Server) unregisterAgentRun(id uuid.UUID) {
	s.agentRunMu.Lock()
	delete(s.agentRunCancels, id)
	s.agentRunMu.Unlock()
}

// agentCancelRun 设置取消标记（第 6.7 节第 4 项）：模型流立即中断，进行中的 R / G 调用
// 受自身超时约束（读取 15 秒、生成 90 秒）后其结果照常落库以保证 tool_call 一一对应，
// 但循环在校验点停止，已创建的卡片保留为 pending。
func (s *Server) agentCancelRun(id uuid.UUID) bool {
	s.agentRunMu.Lock()
	cancel, ok := s.agentRunCancels[id]
	s.agentRunMu.Unlock()
	if !ok {
		return false
	}
	cancel()
	return true
}

// recoverAgentRuns 在服务启动时把 queued/running 的运行改为 interrupted（第 6.8 节第 2 项）。
func (s *Server) recoverAgentRuns(ctx context.Context) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `UPDATE agent_run SET status='failed',stage='failed', error_code='interrupted',
		error_message='服务重启，本次运行已中断', finished_at=now()
		WHERE status IN ('queued','running') RETURNING id,conversation_id`)
	if err != nil {
		return err
	}
	type recoveredResource struct{ id, conversationID uuid.UUID }
	runs := []recoveredResource{}
	for rows.Next() {
		var run recoveredResource
		if err := rows.Scan(&run.id, &run.conversationID); err != nil {
			rows.Close()
			return err
		}
		runs = append(runs, run)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, run := range runs {
		if _, err := appendAgentEventTx(ctx, tx, run.conversationID, &run.id, "run.ended", map[string]any{
			"status": "failed", "error_code": "interrupted", "reason": "interrupted",
		}, nil); err != nil {
			return err
		}
	}
	// 第 5.1 节第 4 条：重启时 executing 的卡片改为 failed(result_unknown)。
	_, err = mutateAgentActionsTx(ctx, tx, `UPDATE agent_action SET status='failed',
		error=jsonb_build_object('code','result_unknown','message','服务重启时正在执行，结果未知，请到对应页面核对')
		WHERE status='executing'`)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// RecoverAgentRunsOnBoot 供服务启动流程调用（第 6.8 节第 2 项）。
func (s *Server) RecoverAgentRunsOnBoot(ctx context.Context) error { return s.recoverAgentRuns(ctx) }
