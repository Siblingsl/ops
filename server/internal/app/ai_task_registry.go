package app

// AI 接入 API 简化改造（docs/52 §4.5，AI-02 / A01）：任务类型单一注册表（服务端唯一事实源）。
//
// 本文件只提供纯数据与派生函数，不接入任何调用方：
//   - AI-03：model_settings.go 的 taskTypes / taskLabel / getRoutes / putRoutes 改由本注册表派生
//   - AI-04：agent_tools_settings.go（AgentPerm，Q8=B 保持 55 项历史子集）与 r4.go（24/15）改由本注册表派生
//   - AI-05 / AI-06：服务端与桌面选路统一使用 aiInheritanceKeys(taskType, tier)
//   - AI-09：GET /ai/overview 任务目录直接读取注册表
//
// 已拍板口径（docs/53 §6.3，docs/90 D-279）：
//   - Q2=A：68 个真实路由键 = 原 65 项 + daily_brief / skill_distill / video_beat_generate；
//     image_alt 仅作 AliasOf=metric_screenshot 的别名（不建路由行）；hot_search 仅以
//     ExternalConfig="search_source" 记录（只供目录/总览展示，不写 model_route）。
//   - Q8=B：AgentPerm 保持 55 项历史子集（= 现行 settingsModelTaskTypes），不扩大智能体权限枚举。
//   - Q9=A：image_gen / embedding 标 Inherit=self（不回落 default），由 AI-05 / AI-06 修复选路。
//   - 零迁移：本文件不涉及数据库结构或数据。

// AITaskSpec 描述一个任务类型（路由键 / 别名 / 外部配置项）的注册信息。
type AITaskSpec struct {
	Type           string // 存 model_route.task_type / desktop_route.task_type 的键
	Label          string // 中文展示名（沿用 model_settings.go 既有 taskTypes 文案，缺失则补）
	Group          string // writing | planning | quality | cx | media | agent | voice | utility | ops
	Inherit        string // "default" | "tier_economy" | "tier_quality" | "metric_screenshot" | "self"；外部配置项为 ""
	Requires       string // "" | "tools" | "vision" | "image_gen" | "audio" | "embedding"
	Tierable       bool   // 是否受个人 cost_tier 覆盖（agent_chat / asr / tts / realtime / image_gen / embedding 为 false）
	Desktop        bool   // 是否允许本机执行（仅 embedding 为 false）
	AgentPerm      bool   // 是否出现在智能体按任务权限（Q8=B：55 项历史子集）
	PromptEdit     bool   // 是否进入提示词模板（24）
	PromptEval     bool   // 是否进入提示词对比测试（15）
	AliasOf        string // 仅展示/解析用别名（image_alt → metric_screenshot）；别名不写入路由表
	Kind           string // "task" | "default" | "tier" | "alias" | "external"
	ExternalConfig string // 外部配置项来源（hot_search → search_source）
}

// AITaskSpec.Kind 合法取值。
const (
	aiTaskKindTask     = "task"
	aiTaskKindDefault  = "default"
	aiTaskKindTier     = "tier"
	aiTaskKindAlias    = "alias"
	aiTaskKindExternal = "external"
)

// AITaskSpec.Inherit 合法取值。
const (
	aiInheritDefault      = "default"
	aiInheritTierEconomy  = "tier_economy"
	aiInheritTierQuality  = "tier_quality"
	aiInheritVisionTarget = "metric_screenshot"
	aiInheritSelf         = "self"
)

// AITaskSpec.Requires 合法取值。
const (
	aiRequiresTools     = "tools"
	aiRequiresVision    = "vision"
	aiRequiresImageGen  = "image_gen"
	aiRequiresAudio     = "audio"
	aiRequiresEmbedding = "embedding"
)

// aiTaskGroups 返回合法任务分组集合（固定顺序）。
func aiTaskGroups() []string {
	return []string{"writing", "planning", "quality", "cx", "media", "agent", "voice", "utility", "ops"}
}

// aiTaskRegistry 是任务类型唯一事实源。
// 前 65 项的顺序与文案严格等于 model_settings.go 原 taskTypes（不得重命名/改文案/调序）；
// 其后追加 Q2=A 的 3 个真实路由任务（daily_brief / skill_distill / video_beat_generate），
// 末尾的 image_alt（别名）与 hot_search（外部配置项）不进入真实路由键列表。
var aiTaskRegistry = []AITaskSpec{
	// ---- 原 65 项既有任务类型（顺序与文案严格保持） ----
	{Type: "default", Label: "默认模型", Group: "ops", Inherit: aiInheritSelf, Kind: aiTaskKindDefault, Desktop: true, AgentPerm: true},
	{Type: "topic_suggest", Label: "选题建议", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "topic_hot_suggest", Label: "热点选题", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "outline", Label: "大纲生成", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "section_draft", Label: "分段起稿", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "section_edit", Label: "改写 / 扩写 / 缩写", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "title", Label: "标题候选", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "summary", Label: "摘要生成", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "fact_flag", Label: "事实核查标注", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "rewrite_plan", Label: "改写规划", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "section_rewrite", Label: "分段改写", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "review_analysis", Label: "AI 复盘", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "style_summary", Label: "风格摘要", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "comic_storyboard", Label: "漫画分镜", Group: "media", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "comic_panel_text", Label: "漫画逐格文案", Group: "media", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "comic_rewrite", Label: "漫画派生改写", Group: "media", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "image_suggest", Label: "配图建议", Group: "media", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "image_gen", Label: "AI 出图", Group: "media", Inherit: aiInheritSelf, Requires: aiRequiresImageGen, Tierable: false, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "organize_notes", Label: "要点整理", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "section_continue", Label: "行内续写", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "hook_suggest", Label: "开头钩子", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "outline_review", Label: "大纲体检", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "copilot_chat", Label: "副驾驶对话", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "naturalize_suggest", Label: "去 AI 腔改写建议", Group: "writing", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "read_through", Label: "整篇通读", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "polish_check", Label: "表达体检", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "fix_suggest", Label: "检查项改法建议", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "topic_score", Label: "选题评分", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "profile_bootstrap", Label: "智能建档", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "account_positioning", Label: "账号运营方案", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "strategy_revise", Label: "运营方案调整", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "strategy_outline", Label: "内容大纲建议", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "cx_account_analyze", Label: "账号内容分析", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "cx_topic_diagnose", Label: "选题体检", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "cx_title_diagnose", Label: "标题与正文诊断", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "cx_visual_plan", Label: "社交组图计划", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "cx_profile_simulate", Label: "主页三秒印象模拟", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "cx_structure_extract", Label: "结构拆解", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "benchmark_decompose", Label: "竞对拆解", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "cx_rewrite_compare", Label: "改写度比对", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "cx_comment_reply", Label: "评论回复拟稿", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, PromptEdit: true, Kind: aiTaskKindTask},
	{Type: "hot_relevance", Label: "热点相关度", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "daily_recommend", Label: "每日推荐", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "reference_analyze", Label: "参考方法提炼", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, PromptEdit: true, PromptEval: true, Kind: aiTaskKindTask},
	{Type: "material_extract", Label: "素材提炼", Group: "utility", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "material_tag", Label: "素材标签", Group: "utility", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "inbox_triage", Label: "收件箱整理", Group: "utility", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "memory_distill", Label: "记忆提炼", Group: "utility", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "tag_suggest", Label: "话题推荐", Group: "utility", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "review_attribution", Label: "归因解读", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "work_breakdown", Label: "作品拆解", Group: "cx", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "weekly_digest", Label: "周报", Group: "ops", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "metric_screenshot", Label: "数据截图识别（需选支持图片输入的模型）", Group: "utility", Inherit: aiInheritDefault, Requires: aiRequiresVision, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "layout_suggest", Label: "排版建议", Group: "quality", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "skill_draft", Label: "技能草拟", Group: "agent", Inherit: aiInheritDefault, Tierable: true, Desktop: true, Kind: aiTaskKindTask},
	{Type: "agent_chat", Label: "智能体对话", Group: "agent", Inherit: aiInheritDefault, Requires: aiRequiresTools, Tierable: false, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "agent_summary", Label: "智能体摘要", Group: "agent", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "embedding", Label: "向量检索（embedding）", Group: "utility", Inherit: aiInheritSelf, Requires: aiRequiresEmbedding, Tierable: false, Desktop: false, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "tier_economy", Label: "经济档（覆盖各任务）", Group: "ops", Inherit: aiInheritDefault, Tierable: false, Desktop: true, AgentPerm: true, Kind: aiTaskKindTier},
	{Type: "tier_quality", Label: "质量档（覆盖各任务）", Group: "ops", Inherit: aiInheritDefault, Tierable: false, Desktop: true, AgentPerm: true, Kind: aiTaskKindTier},
	{Type: "asr", Label: "ASR 语音转写", Group: "voice", Inherit: aiInheritSelf, Requires: aiRequiresAudio, Tierable: false, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "tts", Label: "TTS 语音合成", Group: "voice", Inherit: aiInheritSelf, Requires: aiRequiresAudio, Tierable: false, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "realtime", Label: "实时语音（双向音频）", Group: "voice", Inherit: aiInheritSelf, Requires: aiRequiresAudio, Tierable: false, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "format_suggest", Label: "形态建议", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},
	{Type: "profile_suggest", Label: "账号风格识别", Group: "planning", Inherit: aiInheritDefault, Tierable: true, Desktop: true, AgentPerm: true, Kind: aiTaskKindTask},

	// ---- Q2=A 新增 3 个真实路由任务（可配置，GET/PUT /model-routes 65→68） ----
	// daily_brief：现行调用为 Tier:"economy"（brief.go），Inherit 记为 tier_economy；
	// 仍受 cost_tier 覆盖（Tierable=true），空 tier 时落 [daily_brief, default]。
	{Type: "daily_brief", Label: "今日智能简报", Group: "ops", Inherit: aiInheritTierEconomy, Tierable: true, Desktop: true, Kind: aiTaskKindTask},
	{Type: "skill_distill", Label: "技能提炼", Group: "ops", Inherit: aiInheritDefault, Tierable: true, Desktop: true, Kind: aiTaskKindTask},
	{Type: "video_beat_generate", Label: "视频分镜/节拍生成", Group: "media", Inherit: aiInheritDefault, Tierable: true, Desktop: true, Kind: aiTaskKindTask},

	// ---- 别名与外部配置项（不生成路由行、不进入 aiTaskTypes()） ----
	// image_alt：仅作 metric_screenshot 的别名（原 taskLabel 文案「图片替代文字建议」）；不写 model_route。
	{Type: "image_alt", Label: "图片替代文字建议", Group: "media", Inherit: aiInheritVisionTarget, Requires: aiRequiresVision, Desktop: true, AliasOf: "metric_screenshot", Kind: aiTaskKindAlias},
	// hot_search：仅目录/总览展示的外部配置项（服务商与模型由热点来源配置），不写 model_route。
	{Type: "hot_search", Label: "原生联网搜索", Group: "ops", ExternalConfig: "search_source", Kind: aiTaskKindExternal},
}

// aiPromptEditableTaskOrder 是提示词模板（r4.go editablePromptTasks）的 24 项及其既有顺序。
var aiPromptEditableTaskOrder = []string{
	"topic_suggest", "outline", "section_draft", "section_edit", "comic_storyboard", "image_suggest",
	"organize_notes", "style_summary", "review_analysis", "account_positioning", "strategy_revise",
	"strategy_outline", "cx_account_analyze", "cx_topic_diagnose", "cx_title_diagnose", "cx_visual_plan",
	"cx_comment_reply", "cx_rewrite_compare", "cx_structure_extract", "benchmark_decompose",
	"cx_profile_simulate", "hot_relevance", "daily_recommend", "reference_analyze",
}

// aiPromptEvalTaskOrder 是提示词对比测试（agent_tools_settings.go settingsEditableTasks）的 15 项及其既有顺序。
var aiPromptEvalTaskOrder = []string{
	"topic_suggest", "outline", "section_draft", "section_edit", "comic_storyboard", "image_suggest",
	"organize_notes", "style_summary", "review_analysis", "account_positioning", "strategy_revise",
	"strategy_outline", "hot_relevance", "daily_recommend", "reference_analyze",
}

// aiTaskSpec 按任务类型查找注册信息；第二个返回值表示是否登记。
func aiTaskSpec(taskType string) (AITaskSpec, bool) {
	for _, spec := range aiTaskRegistry {
		if spec.Type == taskType {
			return spec, true
		}
	}
	return AITaskSpec{}, false
}

// aiTaskTypes 返回真实路由键列表（Q2=A：65 + 3 = 68 项），供 GET/PUT /model-routes 与桌面 routeTypes 使用。
// 不含别名（image_alt）与外部配置项（hot_search）。每次调用返回新切片，调用方可安全修改。
func aiTaskTypes() []string {
	out := make([]string, 0, len(aiTaskRegistry))
	for _, spec := range aiTaskRegistry {
		if aiTaskIsRouteKey(spec) {
			out = append(out, spec.Type)
		}
	}
	return out
}

// aiTaskIsRouteKey 判断是否为可写 model_route 的真实路由键（排除别名与外部配置项）。
func aiTaskIsRouteKey(spec AITaskSpec) bool {
	return spec.Kind != aiTaskKindAlias && spec.Kind != aiTaskKindExternal
}

// aiTaskLabel 返回任务类型中文展示名（含别名与外部项）；未登记时与原 taskLabel 一致回退为 taskType 本身。
func aiTaskLabel(taskType string) string {
	if spec, ok := aiTaskSpec(taskType); ok && spec.Label != "" {
		return spec.Label
	}
	return taskType
}

// aiInheritanceKeys 生成服务器与桌面共用的路由继承键序列（唯一 key 生成逻辑，docs/52 §4.5 / §4.6）。
//
// 语义（与现行 resolveServerRouteTier 等价，特殊任务按 Q9/Q4 口径修正）：
//   - 别名（image_alt）：只解析到其目标键（metric_screenshot），不吃档位、不回落 default。
//   - Inherit=self（asr/tts/realtime/image_gen/embedding/default）：只查自身键，不吃档位、不回落 default。
//   - 外部配置项（hot_search）：不参与路由解析，仅返回自身键占位。
//   - Inherit=default / tier_economy / tier_quality：普通任务。
//     Tierable 且 tier 为 economy/quality → [tier_<tier>, task, default]；
//     否则 → [task, default]（daily_brief 空 tier 仍落 [daily_brief, default]；agent_chat 不吃档位）。
//   - 未登记的运行时任务（历史遗留，非路由键）：沿用现行通用口径 [tier_?, task, default]。
func aiInheritanceKeys(taskType, tier string) []string {
	spec, ok := aiTaskSpec(taskType)
	if !ok {
		if tier == "economy" || tier == "quality" {
			return []string{"tier_" + tier, taskType, "default"}
		}
		return []string{taskType, "default"}
	}
	switch spec.Kind {
	case aiTaskKindAlias:
		if spec.AliasOf != "" {
			return []string{spec.AliasOf}
		}
		return []string{spec.Type}
	case aiTaskKindExternal:
		return []string{spec.Type}
	}
	switch spec.Inherit {
	case aiInheritSelf:
		return []string{spec.Type}
	case aiInheritDefault, aiInheritTierEconomy, aiInheritTierQuality:
		if spec.Tierable && (tier == "economy" || tier == "quality") {
			return []string{"tier_" + tier, spec.Type, "default"}
		}
		return []string{spec.Type, "default"}
	}
	// 兜底：未知 Inherit 取值按普通任务处理，保证仍有 default 兜底。
	if spec.Tierable && (tier == "economy" || tier == "quality") {
		return []string{"tier_" + tier, spec.Type, "default"}
	}
	return []string{spec.Type, "default"}
}

// aiAgentPermTaskTypes 返回智能体按任务权限使用的任务类型（Q8=B：保持 55 项历史子集，顺序与原 settingsModelTaskTypes 一致）。
func aiAgentPermTaskTypes() []string {
	out := make([]string, 0, 55)
	for _, spec := range aiTaskRegistry {
		if aiTaskIsRouteKey(spec) && spec.AgentPerm {
			out = append(out, spec.Type)
		}
	}
	return out
}

// aiPromptEditableTasks 返回提示词模板可编辑任务类型（24 项，保持 r4.go editablePromptTasks 既有顺序）。
func aiPromptEditableTasks() []string {
	out := make([]string, len(aiPromptEditableTaskOrder))
	copy(out, aiPromptEditableTaskOrder)
	return out
}

// aiPromptEvalTasks 返回提示词对比测试任务类型（15 项，保持 settingsEditableTasks 既有顺序）。
func aiPromptEvalTasks() []string {
	out := make([]string, len(aiPromptEvalTaskOrder))
	copy(out, aiPromptEvalTaskOrder)
	return out
}
