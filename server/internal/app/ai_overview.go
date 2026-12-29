package app

// GET /ai/overview（docs/52 §4.8 / §4.4 流程 D，AI-09 / A02）：
// AI 接入页只读聚合接口。
//
// 边界（docs/53 §4.9、§2.4 冻结契约）：
//   - 只读 GET，不新增任何写能力；权限同 GET /ai/status（登录工作区成员可读，
//     写接口仍走原 owner/editor 鉴权；overview 结果不用于权限判断或业务门禁）。
//   - 响应不含 api_key_enc / 明文密钥 / 明文代理凭证；providers 仅复用列表可见摘要。
//   - admin_override 代访问工作区时桌面总览按现有 /desktop/policy 策略返回 desktop:null。
//   - issues 生成器 buildAIOverviewIssues 为纯函数，覆盖流程 D ①～⑱ 全部分支，便于表驱动测试。
//   - issue.action_target 只允许内部前端路由/锚点标识，不拼接任意外部 URL。

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// ---------- 响应结构（字段名以本实现与 AI-15 前端类型一致为准，来源 docs/52 §4.8） ----------

// AIOverviewIssue 是一条只读诊断问题。
type AIOverviewIssue struct {
	Code         string         `json:"code"`
	Severity     string         `json:"severity"` // error | warning | info
	Message      string         `json:"message"`
	ActionLabel  string         `json:"action_label"`
	ActionTarget string         `json:"action_target"` // 仅内部路由/锚点，不是 URL
	Detail       map[string]any `json:"detail,omitempty"`
}

// AIOverviewReadiness 是顶部状态条就绪摘要。
type AIOverviewReadiness struct {
	Ready          bool              `json:"ready"`
	ServerReady    bool              `json:"server_ready"`
	DesktopApplied bool              `json:"desktop_applied"`
	Issues         []AIOverviewIssue `json:"issues"`
}

// AIOverviewCapability 是角色/模型能力摘要（不含密钥）。
type AIOverviewCapability struct {
	Tested   bool       `json:"tested"`
	ToolsOK  *bool      `json:"tools_ok,omitempty"`
	VisionOK *bool      `json:"vision_ok,omitempty"`
	AudioOK  *bool      `json:"audio_ok,omitempty"`
	TestedAt *time.Time `json:"tested_at,omitempty"`
}

// AIOverviewRole 是角色卡有效值/影响数/覆盖数。
type AIOverviewRole struct {
	Key                string                `json:"key"`
	Title              string                `json:"title"`
	TaskTypes          []string              `json:"task_types"`
	ProviderID         *uuid.UUID            `json:"provider_id"`
	Model              string                `json:"model"`
	FallbackProviderID *uuid.UUID            `json:"fallback_provider_id"`
	FallbackModel      string                `json:"fallback_model"`
	Source             string                `json:"source"` // custom | inherit_default | inherit_tier_economy | inherit_tier_quality | external | unconfigured
	AffectedCount      int                   `json:"affected_count"`
	OverrideCount      int                   `json:"override_count"`
	Capability         *AIOverviewCapability `json:"capability,omitempty"`
}

// AIOverviewTask 是任务目录中的一个真实路由键（68 项，来自 aiTaskRegistry）。
type AIOverviewTask struct {
	TaskType           string     `json:"task_type"`
	Label              string     `json:"label"`
	Group              string     `json:"group"`
	InheritKey         string     `json:"inherit_key"`
	Requires           string     `json:"requires"`
	DesktopSupported   bool       `json:"desktop_supported"`
	AgentPerm          bool       `json:"agent_perm"`
	Kind               string     `json:"kind"`
	InferredSource     string     `json:"inferred_source"` // custom | inherit_<hitKey> | unconfigured
	ProviderID         *uuid.UUID `json:"provider_id"`
	Model              string     `json:"model"`
	FallbackProviderID *uuid.UUID `json:"fallback_provider_id"`
	FallbackModel      string     `json:"fallback_model"`
}

// AIOverviewAlias 是不建路由行的别名说明（image_alt → metric_screenshot）。
type AIOverviewAlias struct {
	TaskType string `json:"task_type"`
	Label    string `json:"label"`
	AliasOf  string `json:"alias_of"`
}

// AIOverviewExternalTask 是仅展示的外部配置项（hot_search → search_source）。
type AIOverviewExternalTask struct {
	TaskType       string `json:"task_type"`
	Label          string `json:"label"`
	ExternalConfig string `json:"external_config"`
}

// AIOverviewProvider 是供应商摘要（与 GET /model-providers 可见字段一致，无 api_key_enc）。
type AIOverviewProvider struct {
	ID                uuid.UUID    `json:"id"`
	Name              string       `json:"name"`
	BaseURL           string       `json:"base_url"`
	KeyMask           string       `json:"key_mask"`
	Status            string       `json:"status"`
	Models            []string     `json:"models"`
	CircuitState      string       `json:"circuit_state"`
	RetryAfterSeconds int          `json:"retry_after_seconds"`
	LastTestAt        *time.Time   `json:"last_test_at"`
	LastTestOK        *bool        `json:"last_test_ok"`
	Capabilities      []Capability `json:"capabilities"`
}

// AIOverviewSettings 是设置摘要（只给状态，不给可编辑控件；编辑仍走原设置接口）。
type AIOverviewSettings struct {
	AILimitEnabled           bool `json:"ai_limit_enabled"`
	AILimitDailyTokens       int  `json:"ai_limit_daily_tokens"`
	AISamplingConfigured     bool `json:"ai_sampling_configured"`
	ReviewWeeklyDraftEnabled bool `json:"review_weekly_draft_enabled"`
}

// AIOverviewSearch 是联网搜索外部项状态（独立于模型路由）。
type AIOverviewSearch struct {
	Configured   bool   `json:"configured"`
	ProviderKind string `json:"provider_kind"`
	Status       string `json:"status"` // unconfigured | enabled | disabled
}

// AIOverviewDesktop 是桌面 AI 只读诊断投影；admin_override 时整个字段为 null。
type AIOverviewDesktop struct {
	Available             bool  `json:"available"`
	GlobalEnabled         bool  `json:"global_enabled"`
	PolicyEnabled         bool  `json:"policy_enabled"`
	AllowMemberEndpoints  bool  `json:"allow_member_endpoints"`
	AuthorizationRevision int64 `json:"authorization_revision"`
	DeviceCount           int   `json:"device_count"`
	OnlineConnections     int   `json:"online_connections"`
	RouteRevision         int64 `json:"route_revision"`
	StaleRouteDevices     int   `json:"stale_route_devices"`
	StaleAuthConnections  int   `json:"stale_auth_connections"`
	DraftPending          bool  `json:"draft_pending"`
	Applied               bool  `json:"applied"`
}

// AIOverviewResponse 是 GET /ai/overview 的完整响应。
type AIOverviewResponse struct {
	Readiness     AIOverviewReadiness      `json:"readiness"`
	Issues        []AIOverviewIssue        `json:"issues"`
	Roles         []AIOverviewRole         `json:"roles"`
	Tasks         []AIOverviewTask         `json:"tasks"`
	TaskAliases   []AIOverviewAlias        `json:"task_aliases"`
	ExternalTasks []AIOverviewExternalTask `json:"external_tasks"`
	Providers     []AIOverviewProvider     `json:"providers"`
	Settings      AIOverviewSettings       `json:"settings"`
	Search        AIOverviewSearch         `json:"search"`
	Desktop       *AIOverviewDesktop       `json:"desktop"`
}

// ---------- 内部快照（handler 从 DB/运行时采集，纯函数据此构建响应与 issues） ----------

type aiOverviewSnapProvider struct {
	ID                uuid.UUID
	Name              string
	BaseURL           string
	KeyMask           string
	Status            string
	Models            []string
	CircuitState      string
	RetryAfterSeconds int
	LastTestAt        *time.Time
	LastTestOK        *bool
	Caps              []Capability
}

type aiOverviewSnapRoute struct {
	ProviderID         *uuid.UUID
	Model              string
	FallbackProviderID *uuid.UUID
	FallbackModel      string
}

type aiOverviewSnapshot struct {
	Providers []aiOverviewSnapProvider
	Routes    map[string]aiOverviewSnapRoute
	// Caps 键为 providerID|model，来自 model_capability（含旧 tools_ok/vision_ok）。
	Caps map[string]Capability
	// AudioOK 来自自检 detail.derived.audio_ok；仅显式 true/false 时存在。
	AudioOK map[string]*bool

	TokensToday  int
	LimitEnabled bool
	DailyTokens  int

	SamplingConfigured bool
	WeeklyDraftEnabled bool
	Search             AIOverviewSearch
	Desktop            *AIOverviewDesktop // nil = 不可读（admin_override），跳过桌面 issues
}

// 内部路由/锚点标识（禁止拼接外部 URL；AI-15 按这些锚点做页内定位）。
const (
	aiOverviewTargetProviders = "/settings/models?focus=providers"
	aiOverviewTargetRoles     = "/settings/models?focus=roles"
	aiOverviewTargetAdvanced  = "/settings/models?focus=advanced"
	aiOverviewTargetBudget    = "/settings/budget"
	aiOverviewTargetDesktop   = "/settings/desktop-ai"
	aiOverviewTargetDevices   = "/settings/local/ai"
	aiOverviewTargetSearch    = "/settings/hot-sources"
)

// aiOverviewRoleDefs 定义角色卡与对应路由键（docs/52 §4.1 / §4.8）。
var aiOverviewRoleDefs = []struct {
	Key   string
	Title string
	Tasks []string
}{
	{Key: "writing", Title: "写作与对话", Tasks: []string{"default", "agent_chat"}},
	{Key: "economy", Title: "轻量辅助", Tasks: []string{"tier_economy"}},
	{Key: "quality", Title: "质量档", Tasks: []string{"tier_quality"}},
	{Key: "vision", Title: "视觉识图", Tasks: []string{"metric_screenshot"}},
	{Key: "image_gen", Title: "AI 出图", Tasks: []string{"image_gen"}},
	{Key: "voice", Title: "语音（转写 / 合成 / 实时）", Tasks: []string{"asr", "tts", "realtime"}},
	{Key: "embedding", Title: "向量检索", Tasks: []string{"embedding"}},
	{Key: "search", Title: "联网搜索", Tasks: []string{"hot_search"}},
}

func aiOverviewCapKey(providerID uuid.UUID, model string) string {
	return providerID.String() + "|" + model
}

// resolveOverviewRoute 按注册表继承键顺序找第一个有效显式路由（纯函数，不查库）。
func resolveOverviewRoute(routes map[string]aiOverviewSnapRoute, taskType, tier string) (string, aiOverviewSnapRoute, bool) {
	for _, key := range aiInheritanceKeys(taskType, tier) {
		rt, ok := routes[key]
		if !ok || rt.ProviderID == nil || strings.TrimSpace(rt.Model) == "" {
			continue
		}
		return key, rt, true
	}
	return "", aiOverviewSnapRoute{}, false
}

func overviewRouteValid(rt aiOverviewSnapRoute) bool {
	return rt.ProviderID != nil && strings.TrimSpace(rt.Model) != ""
}

// buildAIOverview 由快照构建完整响应（纯函数；HTTP handler 只负责采集快照）。
func buildAIOverview(in aiOverviewSnapshot) AIOverviewResponse {
	if in.Routes == nil {
		in.Routes = map[string]aiOverviewSnapRoute{}
	}
	if in.Caps == nil {
		in.Caps = map[string]Capability{}
	}
	if in.AudioOK == nil {
		in.AudioOK = map[string]*bool{}
	}

	providers := make([]AIOverviewProvider, 0, len(in.Providers))
	provByID := map[uuid.UUID]aiOverviewSnapProvider{}
	for _, p := range in.Providers {
		provByID[p.ID] = p
		caps := p.Caps
		if caps == nil {
			caps = []Capability{}
		}
		providers = append(providers, AIOverviewProvider{
			ID: p.ID, Name: p.Name, BaseURL: p.BaseURL, KeyMask: p.KeyMask, Status: p.Status,
			Models: p.Models, CircuitState: p.CircuitState, RetryAfterSeconds: p.RetryAfterSeconds,
			LastTestAt: p.LastTestAt, LastTestOK: p.LastTestOK, Capabilities: caps,
		})
	}

	tasks := buildAIOverviewTasks(in)
	roles := buildAIOverviewRoles(in)
	issues := buildAIOverviewIssues(in, provByID)

	serverReady := false
	if rt, ok := in.Routes["default"]; ok && overviewRouteValid(rt) {
		if p, exists := provByID[*rt.ProviderID]; exists && p.Status == "active" {
			serverReady = true
		}
	}
	desktopApplied := false
	if d := in.Desktop; d != nil {
		desktopApplied = d.GlobalEnabled && d.PolicyEnabled && d.DeviceCount > 0 &&
			d.OnlineConnections > 0 && !d.DraftPending && d.StaleAuthConnections == 0 && d.StaleRouteDevices == 0
	}

	aliases := []AIOverviewAlias{}
	external := []AIOverviewExternalTask{}
	for _, spec := range aiTaskRegistry {
		switch spec.Kind {
		case aiTaskKindAlias:
			aliases = append(aliases, AIOverviewAlias{TaskType: spec.Type, Label: spec.Label, AliasOf: spec.AliasOf})
		case aiTaskKindExternal:
			external = append(external, AIOverviewExternalTask{TaskType: spec.Type, Label: spec.Label, ExternalConfig: spec.ExternalConfig})
		}
	}

	return AIOverviewResponse{
		Readiness: AIOverviewReadiness{
			Ready:          serverReady,
			ServerReady:    serverReady,
			DesktopApplied: desktopApplied,
			Issues:         issues,
		},
		Issues:        issues,
		Roles:         roles,
		Tasks:         tasks,
		TaskAliases:   aliases,
		ExternalTasks: external,
		Providers:     providers,
		Settings: AIOverviewSettings{
			AILimitEnabled:           in.LimitEnabled,
			AILimitDailyTokens:       in.DailyTokens,
			AISamplingConfigured:     in.SamplingConfigured,
			ReviewWeeklyDraftEnabled: in.WeeklyDraftEnabled,
		},
		Search:  in.Search,
		Desktop: in.Desktop,
	}
}

// buildAIOverviewTasks 输出 68 个真实路由键的目录与有效来源/主备模型。
func buildAIOverviewTasks(in aiOverviewSnapshot) []AIOverviewTask {
	out := make([]AIOverviewTask, 0, 68)
	for _, taskType := range aiTaskTypes() {
		spec, _ := aiTaskSpec(taskType)
		item := AIOverviewTask{
			TaskType:         taskType,
			Label:            spec.Label,
			Group:            spec.Group,
			InheritKey:       spec.Inherit,
			Requires:         spec.Requires,
			DesktopSupported: spec.Desktop,
			AgentPerm:        spec.AgentPerm,
			Kind:             spec.Kind,
		}
		own, hasOwn := in.Routes[taskType]
		hitKey, resolved, ok := resolveOverviewRoute(in.Routes, taskType, "")
		switch {
		case hasOwn && overviewRouteValid(own):
			item.InferredSource = "custom"
			item.ProviderID = own.ProviderID
			item.Model = own.Model
			item.FallbackProviderID = own.FallbackProviderID
			item.FallbackModel = own.FallbackModel
		case ok:
			item.InferredSource = "inherit_" + hitKey
			item.ProviderID = resolved.ProviderID
			item.Model = resolved.Model
			item.FallbackProviderID = resolved.FallbackProviderID
			item.FallbackModel = resolved.FallbackModel
		default:
			item.InferredSource = "unconfigured"
		}
		out = append(out, item)
	}
	return out
}

// buildAIOverviewRoles 计算角色卡有效值、来源、影响数与显式覆盖数。
func buildAIOverviewRoles(in aiOverviewSnapshot) []AIOverviewRole {
	roles := make([]AIOverviewRole, 0, len(aiOverviewRoleDefs))
	for _, def := range aiOverviewRoleDefs {
		role := AIOverviewRole{Key: def.Key, Title: def.Title, TaskTypes: append([]string{}, def.Tasks...)}

		// 显式覆盖数：角色槽位键上存在有效路由行。
		for _, task := range def.Tasks {
			if rt, ok := in.Routes[task]; ok && overviewRouteValid(rt) {
				role.OverrideCount++
			}
		}

		if def.Key == "search" {
			role.Source = "external"
			if in.Search.Configured {
				role.Source = "external_configured"
			}
			roles = append(roles, role)
			continue
		}

		primary := def.Tasks[0]
		// 角色主槽位优先取自身显式行；否则按继承键解析有效路由。
		hitKey, rt, ok := resolveOverviewRoute(in.Routes, primary, roleTier(def.Key))
		if !ok {
			role.Source = "unconfigured"
		} else {
			role.ProviderID = rt.ProviderID
			role.Model = rt.Model
			role.FallbackProviderID = rt.FallbackProviderID
			role.FallbackModel = rt.FallbackModel
			if own, exists := in.Routes[primary]; exists && overviewRouteValid(own) {
				role.Source = "custom"
			} else {
				role.Source = "inherit_" + hitKey
			}
			role.Capability = buildRoleCapability(in, *rt.ProviderID, rt.Model)
		}

		role.AffectedCount = countRoleAffected(in, def.Key, def.Tasks)
		roles = append(roles, role)
	}
	return roles
}

func roleTier(roleKey string) string {
	switch roleKey {
	case "economy":
		return "economy"
	case "quality":
		return "quality"
	default:
		return ""
	}
}

// countRoleAffected 统计继承该角色主路由、且自身无显式覆盖的真实任务数（展示口径，非权限判断）。
func countRoleAffected(in aiOverviewSnapshot, roleKey string, roleTasks []string) int {
	if roleKey != "writing" && roleKey != "economy" && roleKey != "quality" {
		return 0
	}
	primary := roleTasks[0]
	excluded := map[string]bool{}
	for _, t := range roleTasks {
		excluded[t] = true
	}
	// default/tier 槽位本身是路由键但不计入“被影响的业务任务”。
	excluded["default"] = true
	excluded["tier_economy"] = true
	excluded["tier_quality"] = true

	tier := roleTier(roleKey)
	count := 0
	for _, taskType := range aiTaskTypes() {
		spec, ok := aiTaskSpec(taskType)
		if !ok || spec.Kind != aiTaskKindTask || excluded[taskType] {
			continue
		}
		if own, exists := in.Routes[taskType]; exists && overviewRouteValid(own) {
			continue // 显式覆盖任务不受角色默认值影响
		}
		hitKey, _, resolved := resolveOverviewRoute(in.Routes, taskType, tier)
		if resolved && hitKey == primary {
			count++
		}
	}
	return count
}

func buildRoleCapability(in aiOverviewSnapshot, providerID uuid.UUID, model string) *AIOverviewCapability {
	key := aiOverviewCapKey(providerID, model)
	cap, exists := in.Caps[key]
	out := &AIOverviewCapability{}
	if exists {
		out.ToolsOK = cap.ToolsOK
		out.VisionOK = cap.VisionOK
		out.TestedAt = cap.TestedAt
		out.Tested = cap.TestedAt != nil
	}
	if audio, ok := in.AudioOK[key]; ok {
		out.AudioOK = audio
	}
	if !exists && out.AudioOK == nil {
		return nil
	}
	return out
}

// ---------- issues 生成器（纯函数，流程 D ①～⑱） ----------

func addAIOverviewIssue(list *[]AIOverviewIssue, code, severity, message, actionLabel, actionTarget string, detail map[string]any) {
	*list = append(*list, AIOverviewIssue{
		Code: code, Severity: severity, Message: message,
		ActionLabel: actionLabel, ActionTarget: actionTarget, Detail: detail,
	})
}

// buildAIOverviewIssues 逐项生成流程 D 的 18 类诊断；条件不满足时不生成对应 issue。
func buildAIOverviewIssues(in aiOverviewSnapshot, provByID map[uuid.UUID]aiOverviewSnapProvider) []AIOverviewIssue {
	issues := []AIOverviewIssue{}
	activeProvider := func(id *uuid.UUID) (aiOverviewSnapProvider, bool) {
		if id == nil {
			return aiOverviewSnapProvider{}, false
		}
		p, ok := provByID[*id]
		if !ok || p.Status != "active" {
			return aiOverviewSnapProvider{}, false
		}
		return p, true
	}
	capFor := func(pid uuid.UUID, model string) (Capability, bool) {
		c, ok := in.Caps[aiOverviewCapKey(pid, model)]
		return c, ok
	}

	// ① 未配置任何供应商。
	if len(in.Providers) == 0 {
		addAIOverviewIssue(&issues, "ai_no_provider", "error",
			"还没有添加任何 AI 服务，请先添加供应商并填写密钥。",
			"添加 AI 服务", aiOverviewTargetProviders, nil)
	}

	// ② 缺 default 路由；③ default 指向已停用/不存在供应商。
	defaultRT, hasDefault := in.Routes["default"]
	defaultValid := hasDefault && overviewRouteValid(defaultRT)
	if !defaultValid {
		addAIOverviewIssue(&issues, "ai_default_route_missing", "error",
			"尚未设置「写作与对话」默认模型（default 路由缺失），AI 写作与智能体对话将无法调用。",
			"去设置默认模型", aiOverviewTargetRoles, nil)
	} else if _, ok := activeProvider(defaultRT.ProviderID); !ok {
		addAIOverviewIssue(&issues, "ai_default_provider_unavailable", "error",
			"默认模型指向的供应商已停用或不存在，请重新选择可用的 AI 服务与模型。",
			"检查供应商", aiOverviewTargetProviders,
			map[string]any{"provider_id": defaultRT.ProviderID.String()})
	} else {
		// ④ 主模型未做自检；⑤ 主模型 tools_ok=false。
		cap, capOK := capFor(*defaultRT.ProviderID, defaultRT.Model)
		if !capOK || cap.TestedAt == nil {
			addAIOverviewIssue(&issues, "ai_main_model_not_tested", "warning",
				"主写作模型尚未完成能力自检，建议先运行「对话 + 工具调用」自检再用于写作与智能体。",
				"去自检", aiOverviewTargetProviders,
				map[string]any{"model": defaultRT.Model})
		} else if cap.ToolsOK != nil && !*cap.ToolsOK {
			addAIOverviewIssue(&issues, "ai_main_tools_unavailable", "error",
				"主写作模型自检未通过工具调用（tools_ok=false），不能用于「写作与对话」与智能体工具。",
				"重新自检", aiOverviewTargetProviders,
				map[string]any{"model": defaultRT.Model})
		}
	}

	// ⑥ 视觉模型未配置（无 metric_screenshot 路由）；⑦ 视觉模型 vision_ok=false。
	visionRT, hasVision := in.Routes["metric_screenshot"]
	if !hasVision || !overviewRouteValid(visionRT) {
		addAIOverviewIssue(&issues, "ai_vision_route_missing", "warning",
			"尚未配置视觉识图模型（metric_screenshot 路由缺失），数据截图识别与配图理解不可用。",
			"配置视觉模型", aiOverviewTargetRoles, nil)
	} else if p, ok := activeProvider(visionRT.ProviderID); ok {
		if cap, capOK := capFor(*visionRT.ProviderID, visionRT.Model); capOK && cap.VisionOK != nil && !*cap.VisionOK {
			addAIOverviewIssue(&issues, "ai_vision_capability_failed", "error",
				"视觉模型自检未通过看图能力（vision_ok=false），请更换支持图片输入的模型或重新自检。",
				"重新自检", aiOverviewTargetProviders,
				map[string]any{"model": visionRT.Model, "provider": p.Name})
		}
	}

	// ⑧ 图像生成未配置：image_gen 必须有专属路由，不得把 default 当已配置。
	if rt, ok := in.Routes["image_gen"]; !ok || !overviewRouteValid(rt) {
		addAIOverviewIssue(&issues, "ai_image_gen_route_missing", "warning",
			"尚未配置 AI 出图模型（image_gen 专属路由缺失）；出图任务不会回退使用文本默认模型。",
			"配置出图模型", aiOverviewTargetRoles, nil)
	}

	// ⑨ 语音未配置：asr/tts/realtime 至少各对应或合并明确提示。
	voiceTasks := []string{"asr", "tts", "realtime"}
	missingVoice := []string{}
	for _, task := range voiceTasks {
		if rt, ok := in.Routes[task]; !ok || !overviewRouteValid(rt) {
			missingVoice = append(missingVoice, task)
		}
	}
	if len(missingVoice) > 0 {
		addAIOverviewIssue(&issues, "ai_voice_route_missing", "warning",
			"语音能力尚未完整配置（缺少："+strings.Join(missingVoice, "、")+"）；语音转写、合成或实时对话将不可用。",
			"配置语音模型", aiOverviewTargetRoles,
			map[string]any{"missing_tasks": missingVoice})
	}

	// ⑩ asr/tts/realtime 错配：指向不可用供应商或自检明确不支持音频。
	mismatchedVoice := []string{}
	for _, task := range voiceTasks {
		rt, ok := in.Routes[task]
		if !ok || !overviewRouteValid(rt) {
			continue
		}
		if _, active := activeProvider(rt.ProviderID); !active {
			mismatchedVoice = append(mismatchedVoice, task+":provider_unavailable")
			continue
		}
		if audio, exists := in.AudioOK[aiOverviewCapKey(*rt.ProviderID, rt.Model)]; exists && audio != nil && !*audio {
			mismatchedVoice = append(mismatchedVoice, task+":audio_unsupported")
		}
	}
	if len(mismatchedVoice) > 0 {
		addAIOverviewIssue(&issues, "ai_voice_route_mismatch", "error",
			"语音路由存在错配："+strings.Join(mismatchedVoice, "、")+"；请改配支持音频的供应商与模型。",
			"检查语音路由", aiOverviewTargetAdvanced,
			map[string]any{"mismatched_tasks": mismatchedVoice})
	}

	// ⑪ 每日 token 达 80%；⑫ 达 100%（仅在启用上限且额度为正时判定）。
	if in.LimitEnabled && in.DailyTokens > 0 {
		switch {
		case in.TokensToday >= in.DailyTokens:
			addAIOverviewIssue(&issues, "ai_budget_exceeded", "error",
				"今日 AI token 用量已达到每日上限（"+strconv.Itoa(in.TokensToday)+" / "+strconv.Itoa(in.DailyTokens)+"），新的 AI 调用将被暂停。",
				"调整每日上限", aiOverviewTargetBudget,
				map[string]any{"tokens_today": in.TokensToday, "daily_tokens": in.DailyTokens})
		case in.TokensToday*10 >= in.DailyTokens*8:
			addAIOverviewIssue(&issues, "ai_budget_near_limit", "warning",
				"今日 AI token 用量已达每日上限的 80%（"+strconv.Itoa(in.TokensToday)+" / "+strconv.Itoa(in.DailyTokens)+"），请注意用量。",
				"查看用量与上限", aiOverviewTargetBudget,
				map[string]any{"tokens_today": in.TokensToday, "daily_tokens": in.DailyTokens})
		}
	}

	// ⑬ 供应商熔断中。
	openProviders := []string{}
	for _, p := range in.Providers {
		if p.CircuitState == "open" {
			openProviders = append(openProviders, p.Name)
		}
	}
	if len(openProviders) > 0 {
		addAIOverviewIssue(&issues, "ai_provider_circuit_open", "error",
			"以下 AI 服务处于熔断状态，短时间内不会继续请求："+strings.Join(openProviders, "、")+"；恢复后会自动重试。",
			"查看供应商", aiOverviewTargetProviders,
			map[string]any{"providers": openProviders})
	}

	// ⑭～⑱ 桌面相关：admin_override 时 Desktop=nil，整体跳过（不可读，不生成桌面诊断）。
	if d := in.Desktop; d != nil {
		// ⑭ 桌面全局开关未开。
		if !d.GlobalEnabled {
			addAIOverviewIssue(&issues, "desktop_global_disabled", "warning",
				"服务端尚未开启桌面 AI 全局开关，此电脑（本机）能力不可用。",
				"前往系统管理开启", aiOverviewTargetDesktop, nil)
		}
		// ⑮ 桌面工作区策略未开。
		if !d.PolicyEnabled {
			addAIOverviewIssue(&issues, "desktop_policy_disabled", "warning",
				"当前工作区尚未启用桌面 AI 策略，本机模型与任务映射不可用。",
				"配置工作区策略", aiOverviewTargetDesktop, nil)
		}
		// ⑯ 无本机设备 / 桌面通道离线（仅在全局与策略均开启时判定，避免与 ⑭⑮ 重复噪音）。
		if d.GlobalEnabled && d.PolicyEnabled {
			switch {
			case d.DeviceCount == 0:
				addAIOverviewIssue(&issues, "desktop_device_offline", "warning",
					"当前账号还没有已登记的本机设备，请在「此电脑」页签完成桌面端配对。",
					"配对本机设备", aiOverviewTargetDevices,
					map[string]any{"reason": "no_device"})
			case d.OnlineConnections == 0:
				addAIOverviewIssue(&issues, "desktop_device_offline", "warning",
					"本机设备已登记但桌面通道当前离线，请打开桌面端并确认网络与登录状态。",
					"查看本机状态", aiOverviewTargetDevices,
					map[string]any{"reason": "channel_offline", "device_count": d.DeviceCount})
			}
		}
		// ⑰ 桌面路由版本过期或草稿未应用。
		if d.DraftPending || d.StaleRouteDevices > 0 {
			addAIOverviewIssue(&issues, "desktop_route_revision_stale", "warning",
				"桌面路由草稿尚未应用或本机路由版本已过期，请在「此电脑」页签重新应用并确认版本。",
				"处理桌面路由", aiOverviewTargetDevices,
				map[string]any{"stale_route_devices": d.StaleRouteDevices, "draft_pending": d.DraftPending})
		}
		// ⑱ 授权版本变化（在线通道仍使用旧 authorization_revision）。
		if d.StaleAuthConnections > 0 {
			addAIOverviewIssue(&issues, "desktop_authorization_revision_changed", "error",
				"桌面 AI 授权版本已变更，旧通道已失效；请在桌面端重新认证后再使用本机能力。",
				"重新认证", aiOverviewTargetDesktop,
				map[string]any{"stale_auth_connections": d.StaleAuthConnections, "authorization_revision": d.AuthorizationRevision})
		}
	}

	return issues
}

// ---------- HTTP handler 与快照采集 ----------

func (s *Server) aiOverview(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id := ident(ctx)
	if id == nil {
		return errUnauthorized
	}
	ws := id.WorkspaceID

	snap := s.loadAIOverviewSnapshot(ctx, ws, id.AdminOverride && id.SystemAdmin)

	w.Header().Set("Cache-Control", "no-store")
	return ok(w, buildAIOverview(snap))
}

// loadAIOverviewSnapshot 采集只读快照；桌面子查询失败时降级为零值并记录日志，不拖垮整个总览。
func (s *Server) loadAIOverviewSnapshot(ctx context.Context, ws uuid.UUID, adminOverride bool) aiOverviewSnapshot {
	snap := aiOverviewSnapshot{Routes: map[string]aiOverviewSnapRoute{}, Caps: map[string]Capability{}, AudioOK: map[string]*bool{}}

	// 供应商摘要（复用 providerCols / scanProvider，密钥只解密为 mask，不进入响应结构）。
	if rows, err := s.db.Query(ctx, `SELECT `+providerCols+` FROM model_provider
		WHERE workspace_id=$1 AND execution_location='server' ORDER BY created_at`, ws); err == nil {
		for rows.Next() {
			p, scanErr := s.scanProvider(rows)
			if scanErr != nil {
				rows.Close()
				slog.Error("ai overview scan provider failed", "err", scanErr)
				break
			}
			snap.Providers = append(snap.Providers, aiOverviewSnapProvider{
				ID: p.ID, Name: p.Name, BaseURL: p.BaseURL, KeyMask: p.KeyMask, Status: p.Status,
				Models: p.Models, CircuitState: p.CircuitState, RetryAfterSeconds: p.RetryAfter,
				LastTestAt: p.LastTestAt, LastTestOK: p.LastTestOK, Caps: p.Capabilities,
			})
		}
		rows.Close()
	} else {
		slog.Error("ai overview load providers failed", "err", err)
	}

	// 能力明细（含 AI-07 统一 detail 中的 derived.audio_ok，best-effort 解析）。
	if rows, err := s.db.Query(ctx, `SELECT c.provider_id, c.model, c.tools_ok, c.vision_ok, c.tested_at, c.detail
		FROM model_capability c JOIN model_provider p ON p.id=c.provider_id AND p.workspace_id=c.workspace_id
		WHERE c.workspace_id=$1 AND p.execution_location='server'`, ws); err == nil {
		for rows.Next() {
			var pid uuid.UUID
			var cap Capability
			var detail []byte
			if err := rows.Scan(&pid, &cap.Model, &cap.ToolsOK, &cap.VisionOK, &cap.TestedAt, &detail); err != nil {
				continue
			}
			key := aiOverviewCapKey(pid, cap.Model)
			snap.Caps[key] = cap
			var parsed struct {
				Derived struct {
					AudioOK *bool `json:"audio_ok"`
				} `json:"derived"`
			}
			if len(detail) > 0 {
				_ = json.Unmarshal(detail, &parsed)
			}
			if parsed.Derived.AudioOK != nil {
				snap.AudioOK[key] = parsed.Derived.AudioOK
			}
		}
		rows.Close()
	}

	// 服务器路由（显式行；有效来源由纯函数按继承键解析）。
	if rows, err := s.db.Query(ctx, `SELECT task_type, provider_id, model, fallback_provider_id, fallback_model
		FROM model_route WHERE workspace_id=$1`, ws); err == nil {
		for rows.Next() {
			var taskType, model, fallbackModel string
			var pid, fallbackPID *uuid.UUID
			if err := rows.Scan(&taskType, &pid, &model, &fallbackPID, &fallbackModel); err != nil {
				continue
			}
			snap.Routes[taskType] = aiOverviewSnapRoute{
				ProviderID: pid, Model: model, FallbackProviderID: fallbackPID, FallbackModel: fallbackModel,
			}
		}
		rows.Close()
	} else {
		slog.Error("ai overview load routes failed", "err", err)
	}

	// 用量与设置摘要。
	snap.TokensToday = s.tokensToday(ctx)
	limit := s.loadLimit(ctx)
	snap.LimitEnabled = limit.Enabled
	snap.DailyTokens = limit.DailyTokens
	var samplingExists bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM app_setting WHERE workspace_id=$1 AND key='ai_sampling')`, ws).Scan(&samplingExists); err == nil {
		snap.SamplingConfigured = samplingExists
	}
	snap.WeeklyDraftEnabled = s.weeklyDraftSetting(ctx, ws) == "on"

	// 联网搜索外部项（crawl_source kind=search，key=search:<ws>；不读取 config 中的密文）。
	var searchEnabled bool
	var searchEngine string
	if err := s.db.QueryRow(ctx, `SELECT coalesce(enabled,false), coalesce(config->>'engine','')
		FROM crawl_source WHERE key=$1`, "search:"+ws.String()).Scan(&searchEnabled, &searchEngine); err == nil {
		snap.Search.Configured = searchEnabled
		snap.Search.ProviderKind = searchEngine
		if searchEnabled {
			snap.Search.Status = "enabled"
		} else {
			snap.Search.Status = "disabled"
		}
	} else {
		snap.Search.Status = "unconfigured"
	}

	// 桌面投影：admin_override 按现有 /desktop/policy 策略不可读 → null（不返回任何桌面诊断）。
	if !adminOverride {
		snap.Desktop = s.loadAIOverviewDesktop(ctx, ws, ident(ctx).UserID)
	}

	return snap
}

// loadAIOverviewDesktop 采集工作区策略 + 本人设备/在线通道/版本诊断（只读，不做写操作）。
func (s *Server) loadAIOverviewDesktop(ctx context.Context, ws, userID uuid.UUID) *AIOverviewDesktop {
	d := &AIOverviewDesktop{Available: true}
	d.GlobalEnabled = s.desktopAIEnabled(ctx)

	policy, err := s.desktopPolicy(ctx, ws)
	if err != nil {
		slog.Error("ai overview load desktop policy failed", "err", err)
	} else {
		d.PolicyEnabled = policy.Enabled
		d.AllowMemberEndpoints = policy.AllowMemberEndpoints
		d.AuthorizationRevision = policy.AuthorizationRevision
	}

	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM desktop_device
		WHERE user_id=$1 AND revoked_at IS NULL`, userID).Scan(&d.DeviceCount); err != nil {
		slog.Error("ai overview load devices failed", "err", err)
	}

	// 每设备路由版本（desktop_route_state）。
	stateRev := map[uuid.UUID]int64{}
	if rows, err := s.db.Query(ctx, `SELECT device_id, revision FROM desktop_route_state
		WHERE workspace_id=$1 AND user_id=$2`, ws, userID); err == nil {
		for rows.Next() {
			var deviceID uuid.UUID
			var rev int64
			if rows.Scan(&deviceID, &rev) == nil {
				stateRev[deviceID] = rev
				if rev > d.RouteRevision {
					d.RouteRevision = rev
				}
			}
		}
		rows.Close()
	}

	// 在线连接（内存运行时）：比对路由版本与授权版本。
	s.desktop.mu.Lock()
	for _, c := range s.desktop.connections {
		if c == nil || c.workspaceID != ws || c.userID != userID {
			continue
		}
		d.OnlineConnections++
		if stateRev[c.deviceID] > 0 && c.routeRevision < stateRev[c.deviceID] {
			d.StaleRouteDevices++
		}
		if d.AuthorizationRevision > 0 && c.authorizationRev != d.AuthorizationRevision {
			d.StaleAuthConnections++
		}
	}
	s.desktop.mu.Unlock()

	d.DraftPending = d.StaleRouteDevices > 0
	d.Applied = d.GlobalEnabled && d.PolicyEnabled && d.DeviceCount > 0 &&
		d.OnlineConnections > 0 && d.StaleRouteDevices == 0 && d.StaleAuthConnections == 0
	return d
}
