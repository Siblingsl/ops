package app

import (
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// legacyTaskTypes65 是 model_settings.go 原 taskTypes 的 65 项顺序与文案快照（独立 oracle，不从源码读取）。
var legacyTaskTypes65 = []struct{ Type, Label string }{
	{"default", "默认模型"},
	{"topic_suggest", "选题建议"},
	{"topic_hot_suggest", "热点选题"},
	{"outline", "大纲生成"},
	{"section_draft", "分段起稿"},
	{"section_edit", "改写 / 扩写 / 缩写"},
	{"title", "标题候选"},
	{"summary", "摘要生成"},
	{"fact_flag", "事实核查标注"},
	{"rewrite_plan", "改写规划"},
	{"section_rewrite", "分段改写"},
	{"review_analysis", "AI 复盘"},
	{"style_summary", "风格摘要"},
	{"comic_storyboard", "漫画分镜"},
	{"comic_panel_text", "漫画逐格文案"},
	{"comic_rewrite", "漫画派生改写"},
	{"image_suggest", "配图建议"},
	{"image_gen", "AI 出图"},
	{"organize_notes", "要点整理"},
	{"section_continue", "行内续写"},
	{"hook_suggest", "开头钩子"},
	{"outline_review", "大纲体检"},
	{"copilot_chat", "副驾驶对话"},
	{"naturalize_suggest", "去 AI 腔改写建议"},
	{"read_through", "整篇通读"},
	{"polish_check", "表达体检"},
	{"fix_suggest", "检查项改法建议"},
	{"topic_score", "选题评分"},
	{"profile_bootstrap", "智能建档"},
	{"account_positioning", "账号运营方案"},
	{"strategy_revise", "运营方案调整"},
	{"strategy_outline", "内容大纲建议"},
	{"cx_account_analyze", "账号内容分析"},
	{"cx_topic_diagnose", "选题体检"},
	{"cx_title_diagnose", "标题与正文诊断"},
	{"cx_visual_plan", "社交组图计划"},
	{"cx_profile_simulate", "主页三秒印象模拟"},
	{"cx_structure_extract", "结构拆解"},
	{"benchmark_decompose", "竞对拆解"},
	{"cx_rewrite_compare", "改写度比对"},
	{"cx_comment_reply", "评论回复拟稿"},
	{"hot_relevance", "热点相关度"},
	{"daily_recommend", "每日推荐"},
	{"reference_analyze", "参考方法提炼"},
	{"material_extract", "素材提炼"},
	{"material_tag", "素材标签"},
	{"inbox_triage", "收件箱整理"},
	{"memory_distill", "记忆提炼"},
	{"tag_suggest", "话题推荐"},
	{"review_attribution", "归因解读"},
	{"work_breakdown", "作品拆解"},
	{"weekly_digest", "周报"},
	{"metric_screenshot", "数据截图识别（需选支持图片输入的模型）"},
	{"layout_suggest", "排版建议"},
	{"skill_draft", "技能草拟"},
	{"agent_chat", "智能体对话"},
	{"agent_summary", "智能体摘要"},
	{"embedding", "向量检索（embedding）"},
	{"tier_economy", "经济档（覆盖各任务）"},
	{"tier_quality", "质量档（覆盖各任务）"},
	{"asr", "ASR 语音转写"},
	{"tts", "TTS 语音合成"},
	{"realtime", "实时语音（双向音频）"},
	{"format_suggest", "形态建议"},
	{"profile_suggest", "账号风格识别"},
}

// agentPerm55 是 Q8=B 拍板的历史 55 项子集（= 原 agent_tools_settings.go settingsModelTaskTypes 顺序快照）。
var agentPerm55 = []string{
	"default", "topic_suggest", "topic_hot_suggest", "outline", "section_draft", "section_edit", "title", "summary",
	"fact_flag", "rewrite_plan", "section_rewrite", "review_analysis", "style_summary", "comic_storyboard",
	"comic_panel_text", "comic_rewrite", "image_suggest", "image_gen", "organize_notes", "section_continue",
	"hook_suggest", "outline_review", "copilot_chat", "naturalize_suggest", "read_through", "polish_check", "fix_suggest", "topic_score",
	"profile_bootstrap", "account_positioning", "strategy_revise", "strategy_outline", "hot_relevance",
	"daily_recommend", "reference_analyze", "material_extract", "material_tag", "inbox_triage", "memory_distill",
	"tag_suggest", "review_attribution", "work_breakdown", "weekly_digest", "metric_screenshot", "layout_suggest",
	"agent_chat", "agent_summary", "embedding", "tier_economy", "tier_quality", "asr", "tts", "realtime",
	"format_suggest", "profile_suggest",
}

// promptEdit24 是提示词模板 24 项及其既有顺序（r4.go editablePromptTasks 快照）。
var promptEdit24 = []string{
	"topic_suggest", "outline", "section_draft", "section_edit", "comic_storyboard", "image_suggest",
	"organize_notes", "style_summary", "review_analysis", "account_positioning", "strategy_revise",
	"strategy_outline", "cx_account_analyze", "cx_topic_diagnose", "cx_title_diagnose", "cx_visual_plan",
	"cx_comment_reply", "cx_rewrite_compare", "cx_structure_extract", "benchmark_decompose",
	"cx_profile_simulate", "hot_relevance", "daily_recommend", "reference_analyze",
}

// promptEval15 是提示词对比测试 15 项及其既有顺序（settingsEditableTasks 快照）。
var promptEval15 = []string{
	"topic_suggest", "outline", "section_draft", "section_edit", "comic_storyboard", "image_suggest",
	"organize_notes", "style_summary", "review_analysis", "account_positioning", "strategy_revise",
	"strategy_outline", "hot_relevance", "daily_recommend", "reference_analyze",
}

func TestAITaskRegistryInvariants(t *testing.T) {
	seen := map[string]bool{}
	validGroups := map[string]bool{}
	for _, g := range aiTaskGroups() {
		if validGroups[g] {
			t.Fatalf("aiTaskGroups 含重复分组 %q", g)
		}
		validGroups[g] = true
	}
	wantGroups := []string{"writing", "planning", "quality", "cx", "media", "agent", "voice", "utility", "ops"}
	if !reflect.DeepEqual(aiTaskGroups(), wantGroups) {
		t.Fatalf("aiTaskGroups 合法集合变化：got %v, want %v", aiTaskGroups(), wantGroups)
	}
	validInherit := map[string]bool{"": true, aiInheritDefault: true, aiInheritTierEconomy: true, aiInheritTierQuality: true, aiInheritVisionTarget: true, aiInheritSelf: true}
	validRequires := map[string]bool{"": true, aiRequiresTools: true, aiRequiresVision: true, aiRequiresImageGen: true, aiRequiresAudio: true, aiRequiresEmbedding: true}
	validKinds := map[string]bool{aiTaskKindTask: true, aiTaskKindDefault: true, aiTaskKindTier: true, aiTaskKindAlias: true, aiTaskKindExternal: true}

	for _, spec := range aiTaskRegistry {
		if strings.TrimSpace(spec.Type) == "" {
			t.Fatal("注册表存在空 Type")
		}
		if seen[spec.Type] {
			t.Fatalf("注册表 Type 重复：%q", spec.Type)
		}
		seen[spec.Type] = true
		if strings.TrimSpace(spec.Label) == "" {
			t.Fatalf("%s: Label 为空", spec.Type)
		}
		if !validGroups[spec.Group] {
			t.Fatalf("%s: 非法 Group %q", spec.Type, spec.Group)
		}
		if !validKinds[spec.Kind] {
			t.Fatalf("%s: 非法 Kind %q", spec.Type, spec.Kind)
		}
		if !validInherit[spec.Inherit] {
			t.Fatalf("%s: 非法 Inherit %q", spec.Type, spec.Inherit)
		}
		if !validRequires[spec.Requires] {
			t.Fatalf("%s: 非法 Requires %q", spec.Type, spec.Requires)
		}
		switch spec.Kind {
		case aiTaskKindAlias:
			if spec.AliasOf == "" {
				t.Fatalf("%s: 别名缺少 AliasOf", spec.Type)
			}
			target, ok := aiTaskSpec(spec.AliasOf)
			if !ok || target.Kind != aiTaskKindTask {
				t.Fatalf("%s: 别名目标 %q 不存在或不是真实任务", spec.Type, spec.AliasOf)
			}
			if aiTaskIsRouteKey(spec) {
				t.Fatalf("%s: 别名不得作为路由键", spec.Type)
			}
			if spec.Inherit != aiInheritVisionTarget || spec.Tierable || spec.AgentPerm || spec.PromptEdit || spec.PromptEval || spec.ExternalConfig != "" {
				t.Fatalf("%s: 别名标记不自洽：%+v", spec.Type, spec)
			}
		case aiTaskKindExternal:
			if spec.ExternalConfig == "" || spec.Inherit != "" || aiTaskIsRouteKey(spec) {
				t.Fatalf("%s: 外部配置项标记不自洽：%+v", spec.Type, spec)
			}
			if spec.Tierable || spec.Desktop || spec.AgentPerm || spec.PromptEdit || spec.PromptEval || spec.AliasOf != "" {
				t.Fatalf("%s: 外部配置项不应带执行/权限标记：%+v", spec.Type, spec)
			}
		case aiTaskKindDefault:
			if spec.Inherit != aiInheritSelf || spec.Tierable || spec.AliasOf != "" || spec.ExternalConfig != "" {
				t.Fatalf("%s: default 标记不自洽：%+v", spec.Type, spec)
			}
		case aiTaskKindTier:
			if spec.Inherit != aiInheritDefault || spec.Tierable || spec.AliasOf != "" || spec.ExternalConfig != "" {
				t.Fatalf("%s: tier 标记不自洽：%+v", spec.Type, spec)
			}
		case aiTaskKindTask:
			if spec.AliasOf != "" || spec.ExternalConfig != "" {
				t.Fatalf("%s: 真实任务不应带 AliasOf/ExternalConfig：%+v", spec.Type, spec)
			}
			if spec.Inherit == aiInheritSelf && spec.Tierable {
				t.Fatalf("%s: Inherit=self 与 Tierable=true 不自洽", spec.Type)
			}
			if spec.Inherit == aiInheritVisionTarget || spec.Inherit == "" {
				t.Fatalf("%s: 真实任务的 Inherit 非法：%q", spec.Type, spec.Inherit)
			}
			if spec.Tierable && spec.Inherit == "" {
				t.Fatalf("%s: Tierable 任务必须声明 Inherit", spec.Type)
			}
		}
		if spec.Type == "agent_chat" && spec.Tierable {
			t.Fatal("agent_chat 不得受 cost_tier 覆盖")
		}
		if spec.Type == "embedding" {
			if spec.Desktop {
				t.Fatal("embedding 的 Desktop 必须保持 false")
			}
			if spec.Inherit != aiInheritSelf || spec.Tierable {
				t.Fatalf("embedding 必须 Inherit=self 且 Tierable=false：%+v", spec)
			}
		} else if spec.Kind == aiTaskKindTask || spec.Kind == aiTaskKindDefault || spec.Kind == aiTaskKindTier || spec.Kind == aiTaskKindAlias {
			if !spec.Desktop {
				t.Fatalf("%s: 仅 embedding 的 Desktop 为 false", spec.Type)
			}
		}
	}
	// 别名目标必须存在且已核对；确保别名只登记了 image_alt。
	for _, spec := range aiTaskRegistry {
		if spec.Kind == aiTaskKindAlias && spec.Type != "image_alt" {
			t.Fatalf("出现未预期别名 %q", spec.Type)
		}
		if spec.Kind == aiTaskKindExternal && spec.Type != "hot_search" {
			t.Fatalf("出现未预期外部配置项 %q", spec.Type)
		}
	}
	if len(aiTaskRegistry) != 70 {
		t.Fatalf("注册表条目数应为 65+3+2=70，got %d", len(aiTaskRegistry))
	}
}

func TestAITaskRegistryLegacyOrderAndLabelsSnapshot(t *testing.T) {
	got := aiTaskTypes()
	if len(got) != 68 {
		t.Fatalf("Q2=A 真实路由键应为 65+3=68，got %d", len(got))
	}
	for i, want := range legacyTaskTypes65 {
		if got[i] != want.Type {
			t.Fatalf("第 %d 个真实路由键顺序/名称变化：got %q, want %q", i, got[i], want.Type)
		}
		if label := aiTaskLabel(want.Type); label != want.Label {
			t.Fatalf("%s 文案变化：got %q, want %q", want.Type, label, want.Label)
		}
		spec, ok := aiTaskSpec(want.Type)
		if !ok {
			t.Fatalf("%s 未登记", want.Type)
		}
		if spec.Label != want.Label {
			t.Fatalf("%s 注册表 Label 与快照不一致：got %q, want %q", want.Type, spec.Label, want.Label)
		}
	}
	// 注册表前 65 项就是原 65 项（别名/外部项不在前缀内）。
	for i, want := range legacyTaskTypes65 {
		if aiTaskRegistry[i].Type != want.Type {
			t.Fatalf("注册表第 %d 项应为 %q，got %q", i, want.Type, aiTaskRegistry[i].Type)
		}
	}
	// 未登记类型回退为原样字符串（与原 taskLabel 一致）。
	if label := aiTaskLabel("totally_unknown_task"); label != "totally_unknown_task" {
		t.Fatalf("未知任务标签应回退为自身，got %q", label)
	}
	if label := aiTaskLabel("image_alt"); label != "图片替代文字建议" {
		t.Fatalf("image_alt 别名标签错误：%q", label)
	}
	if label := aiTaskLabel("hot_search"); label != "原生联网搜索" {
		t.Fatalf("hot_search 外部项标签错误：%q", label)
	}
}

func TestAITaskRegistryNewTasksAliasAndExternal(t *testing.T) {
	got := aiTaskTypes()
	wantNew := []string{"daily_brief", "skill_distill", "video_beat_generate"}
	for i, typ := range wantNew {
		if got[65+i] != typ {
			t.Fatalf("新增真实任务第 %d 个应为 %q，got %q", i, typ, got[65+i])
		}
	}
	for _, excluded := range []string{"image_alt", "hot_search"} {
		for _, typ := range got {
			if typ == excluded {
				t.Fatalf("真实路由键列表不得包含 %q", excluded)
			}
		}
	}
	brief, ok := aiTaskSpec("daily_brief")
	if !ok {
		t.Fatal("daily_brief 未登记")
	}
	if brief.Label != "今日智能简报" || brief.Group != "ops" || brief.Inherit != aiInheritTierEconomy || !brief.Tierable || !brief.Desktop || brief.Kind != aiTaskKindTask {
		t.Fatalf("daily_brief 规格不符：%+v", brief)
	}
	if brief.AgentPerm || brief.PromptEdit || brief.PromptEval {
		t.Fatalf("daily_brief 不应进入 Q8=B 历史权限/提示词集合：%+v", brief)
	}
	distill, ok := aiTaskSpec("skill_distill")
	if !ok {
		t.Fatal("skill_distill 未登记")
	}
	if distill.Label != "技能提炼" || distill.Group != "ops" || distill.Inherit != aiInheritDefault || !distill.Tierable || !distill.Desktop || distill.Kind != aiTaskKindTask {
		t.Fatalf("skill_distill 规格不符：%+v", distill)
	}
	beats, ok := aiTaskSpec("video_beat_generate")
	if !ok {
		t.Fatal("video_beat_generate 未登记")
	}
	if beats.Label != "视频分镜/节拍生成" || beats.Group != "media" || beats.Inherit != aiInheritDefault || !beats.Tierable || !beats.Desktop || beats.Kind != aiTaskKindTask {
		t.Fatalf("video_beat_generate 规格不符：%+v", beats)
	}
	for _, typ := range wantNew {
		if strings.HasPrefix(typ, "cx_") {
			t.Fatalf("新增任务命名异常：%q", typ)
		}
	}
	alias, ok := aiTaskSpec("image_alt")
	if !ok {
		t.Fatal("image_alt 别名未登记")
	}
	if alias.Kind != aiTaskKindAlias || alias.AliasOf != "metric_screenshot" || alias.Inherit != aiInheritVisionTarget {
		t.Fatalf("image_alt 别名规格不符：%+v", alias)
	}
	external, ok := aiTaskSpec("hot_search")
	if !ok {
		t.Fatal("hot_search 外部项未登记")
	}
	if external.Kind != aiTaskKindExternal || external.ExternalConfig != "search_source" || external.Label != "原生联网搜索" {
		t.Fatalf("hot_search 外部项规格不符：%+v", external)
	}
}

func TestAITaskRegistryInheritanceKeys(t *testing.T) {
	cases := []struct {
		name     string
		taskType string
		tier     string
		want     []string
	}{
		// 普通任务吃档位
		{"普通任务-无档位", "outline", "", []string{"outline", "default"}},
		{"普通任务-economy", "outline", "economy", []string{"tier_economy", "outline", "default"}},
		{"普通任务-quality", "outline", "quality", []string{"tier_quality", "outline", "default"}},
		{"普通任务-standard不吃档", "outline", "standard", []string{"outline", "default"}},
		// daily_brief：economy 与现行 resolveRouteTier 等价，空 tier 仍落 [daily_brief, default]
		{"daily_brief-economy", "daily_brief", "economy", []string{"tier_economy", "daily_brief", "default"}},
		{"daily_brief-空tier", "daily_brief", "", []string{"daily_brief", "default"}},
		// 新增任务
		{"skill_distill-无档位", "skill_distill", "", []string{"skill_distill", "default"}},
		{"skill_distill-economy", "skill_distill", "economy", []string{"tier_economy", "skill_distill", "default"}},
		{"video_beat_generate-无档位", "video_beat_generate", "", []string{"video_beat_generate", "default"}},
		{"video_beat_generate-quality", "video_beat_generate", "quality", []string{"tier_quality", "video_beat_generate", "default"}},
		// agent_chat 不吃档位
		{"agent_chat-无档位", "agent_chat", "", []string{"agent_chat", "default"}},
		{"agent_chat-economy", "agent_chat", "economy", []string{"agent_chat", "default"}},
		{"agent_chat-quality", "agent_chat", "quality", []string{"agent_chat", "default"}},
		// 语音：永不回落 default
		{"asr-无档位", "asr", "", []string{"asr"}},
		{"asr-economy", "asr", "economy", []string{"asr"}},
		{"asr-quality", "asr", "quality", []string{"asr"}},
		{"tts-无档位", "tts", "", []string{"tts"}},
		{"tts-economy", "tts", "economy", []string{"tts"}},
		{"tts-quality", "tts", "quality", []string{"tts"}},
		{"realtime-无档位", "realtime", "", []string{"realtime"}},
		{"realtime-quality", "realtime", "quality", []string{"realtime"}},
		// 特殊能力：永不回落 default（Q9=A 由 AI-05/AI-06 修选路）
		{"image_gen-无档位", "image_gen", "", []string{"image_gen"}},
		{"image_gen-economy", "image_gen", "economy", []string{"image_gen"}},
		{"embedding-无档位", "embedding", "", []string{"embedding"}},
		{"embedding-quality", "embedding", "quality", []string{"embedding"}},
		// 别名 → metric_screenshot（不吃档位、不回落 default）
		{"image_alt-无档位", "image_alt", "", []string{"metric_screenshot"}},
		{"image_alt-economy", "image_alt", "economy", []string{"metric_screenshot"}},
		// metric_screenshot 本身是普通任务
		{"metric_screenshot-economy", "metric_screenshot", "economy", []string{"tier_economy", "metric_screenshot", "default"}},
		// default / tier 键
		{"default-无档位", "default", "", []string{"default"}},
		{"default-quality", "default", "quality", []string{"default"}},
		{"tier_economy-无档位", "tier_economy", "", []string{"tier_economy", "default"}},
		{"tier_quality-无档位", "tier_quality", "", []string{"tier_quality", "default"}},
		// 外部配置项仅占位自身键
		{"hot_search", "hot_search", "", []string{"hot_search"}},
		{"hot_search-economy", "hot_search", "economy", []string{"hot_search"}},
		// 未登记运行时任务沿用现行通用口径
		{"未登记-无档位", "legacy_runtime_task", "", []string{"legacy_runtime_task", "default"}},
		{"未登记-economy", "legacy_runtime_task", "economy", []string{"tier_economy", "legacy_runtime_task", "default"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := aiInheritanceKeys(tc.taskType, tc.tier)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("aiInheritanceKeys(%q, %q) = %v, want %v", tc.taskType, tc.tier, got, tc.want)
			}
		})
	}
	// 特殊任务与别名任何档位都不得出现 default
	for _, typ := range []string{"asr", "tts", "realtime", "image_gen", "embedding", "image_alt"} {
		for _, tier := range []string{"", "economy", "quality", "standard"} {
			for _, key := range aiInheritanceKeys(typ, tier) {
				if key == "default" {
					t.Fatalf("%s 在 tier=%q 时不得回落 default：%v", typ, tier, aiInheritanceKeys(typ, tier))
				}
			}
		}
	}
}

func TestAITaskRegistryDerivedLists(t *testing.T) {
	if got := aiAgentPermTaskTypes(); !reflect.DeepEqual(got, agentPerm55) {
		t.Fatalf("Q8=B：aiAgentPermTaskTypes() 应等于历史 55 项且顺序一致：got %d 项 %v", len(got), got)
	}
	if got := len(aiAgentPermTaskTypes()); got != 55 {
		t.Fatalf("AgentPerm 应为 55 项，got %d", got)
	}
	if got := aiPromptEditableTasks(); !reflect.DeepEqual(got, promptEdit24) {
		t.Fatalf("aiPromptEditableTasks() 应为 24 项且保持既有顺序：got %d 项 %v", len(got), got)
	}
	if got := len(aiPromptEditableTasks()); got != 24 {
		t.Fatalf("PromptEdit 应为 24 项，got %d", got)
	}
	if got := aiPromptEvalTasks(); !reflect.DeepEqual(got, promptEval15) {
		t.Fatalf("aiPromptEvalTasks() 应为 15 项且保持既有顺序：got %d 项 %v", len(got), got)
	}
	if got := len(aiPromptEvalTasks()); got != 15 {
		t.Fatalf("PromptEval 应为 15 项，got %d", got)
	}

	// PromptEdit/PromptEval 布尔标记集合必须与派生顺序表完全一致（双向）。
	editSet := map[string]bool{}
	for _, typ := range aiPromptEditableTasks() {
		editSet[typ] = true
	}
	evalSet := map[string]bool{}
	for _, typ := range aiPromptEvalTasks() {
		evalSet[typ] = true
	}
	editFlagCount, evalFlagCount := 0, 0
	for _, spec := range aiTaskRegistry {
		if spec.PromptEdit {
			editFlagCount++
			if !editSet[spec.Type] {
				t.Fatalf("%s: PromptEdit=true 但不在 aiPromptEditableTasks()", spec.Type)
			}
		}
		if spec.PromptEval {
			evalFlagCount++
			if !evalSet[spec.Type] {
				t.Fatalf("%s: PromptEval=true 但不在 aiPromptEvalTasks()", spec.Type)
			}
		}
	}
	if editFlagCount != len(aiPromptEditableTasks()) || evalFlagCount != len(aiPromptEvalTasks()) {
		t.Fatalf("提示词布尔标记数与派生表不一致：edit=%d/%d eval=%d/%d", editFlagCount, len(aiPromptEditableTasks()), evalFlagCount, len(aiPromptEvalTasks()))
	}
	// 顺序表里的每一项都必须被正确登记并带对应布尔标记；PromptEval ⊂ PromptEdit。
	for _, typ := range aiPromptEditableTasks() {
		spec, ok := aiTaskSpec(typ)
		if !ok || !spec.PromptEdit {
			t.Fatalf("%s: 在 aiPromptEditableTasks() 中但注册表未标 PromptEdit", typ)
		}
	}
	for _, typ := range aiPromptEvalTasks() {
		spec, ok := aiTaskSpec(typ)
		if !ok || !spec.PromptEval {
			t.Fatalf("%s: 在 aiPromptEvalTasks() 中但注册表未标 PromptEval", typ)
		}
		if !editSet[typ] {
			t.Fatalf("%s: PromptEval 应属于 PromptEdit 子集", typ)
		}
	}
}

func TestAITaskRegistryBoundaryMarkers(t *testing.T) {
	// F-22 / F-31：分类与继承边界（Tierable / Desktop 标记锁定）
	if got := aiTaskTypes(); len(got) != 68 {
		t.Fatalf("F-20/F-22：真实路由键应为 68，got %d", len(got))
	}
	noTier := map[string]bool{"default": true, "image_gen": true, "embedding": true, "asr": true, "tts": true, "realtime": true, "agent_chat": true, "tier_economy": true, "tier_quality": true}
	for _, typ := range aiTaskTypes() {
		spec, _ := aiTaskSpec(typ)
		if spec.Tierable == noTier[typ] {
			t.Fatalf("%s: Tierable=%v 与锁定口径不一致", typ, spec.Tierable)
		}
		if typ == "embedding" {
			if spec.Desktop {
				t.Fatal("F-23：embedding 的 Desktop 必须为 false")
			}
		} else if !spec.Desktop {
			t.Fatalf("F-23：%s 的 Desktop 应为 true", typ)
		}
	}
	// F-30 / F-35 / F-36：Q8=B 保持 55 项历史子集，新增 3 项与 cx_* 不进入智能体权限
	perm := map[string]bool{}
	for _, typ := range aiAgentPermTaskTypes() {
		perm[typ] = true
	}
	for _, typ := range []string{"daily_brief", "skill_distill", "video_beat_generate", "cx_account_analyze", "cx_topic_diagnose", "cx_title_diagnose", "cx_visual_plan", "cx_profile_simulate", "cx_structure_extract", "benchmark_decompose", "cx_rewrite_compare", "cx_comment_reply", "skill_draft", "image_alt", "hot_search"} {
		if perm[typ] {
			t.Fatalf("Q8=B：%s 不应进入 AgentPerm", typ)
		}
	}
	for _, typ := range []string{"default", "agent_chat", "metric_screenshot", "asr", "tts", "realtime", "embedding", "image_gen", "tier_economy", "tier_quality"} {
		if !perm[typ] {
			t.Fatalf("Q8=B：历史 55 项应包含 %s", typ)
		}
	}
	// F-36：工具枚举仍以 AgentPerm 排序（顺序稳定）
	if aiAgentPermTaskTypes()[0] != "default" || aiAgentPermTaskTypes()[54] != "profile_suggest" {
		t.Fatalf("AgentPerm 顺序异常：首=%q 末=%q", aiAgentPermTaskTypes()[0], aiAgentPermTaskTypes()[54])
	}
	// F-55：24 个提示词模板与 15 个对比测试入口不变
	if len(aiPromptEditableTasks()) != 24 || len(aiPromptEvalTasks()) != 15 {
		t.Fatalf("F-55：提示词入口数量应为 24/15，got %d/%d", len(aiPromptEditableTasks()), len(aiPromptEvalTasks()))
	}
	// 能力门标记
	wantRequires := map[string]string{"metric_screenshot": "vision", "image_alt": "vision", "image_gen": "image_gen", "embedding": "embedding", "asr": "audio", "tts": "audio", "realtime": "audio", "agent_chat": "tools"}
	for typ, want := range wantRequires {
		spec, ok := aiTaskSpec(typ)
		if !ok || spec.Requires != want {
			t.Fatalf("%s: Requires 应为 %q，got %+v", typ, want, spec)
		}
	}
	// F-23：别名/外部项不进真实路由键但登记在册
	if _, ok := aiTaskSpec("image_alt"); !ok {
		t.Fatal("image_alt 别名应登记在册")
	}
	if _, ok := aiTaskSpec("hot_search"); !ok {
		t.Fatal("hot_search 外部项应登记在册")
	}
	// 派生函数返回副本：修改返回值不得污染注册表
	types := aiTaskTypes()
	types[0] = "mutated"
	if aiTaskTypes()[0] != "default" {
		t.Fatal("aiTaskTypes() 返回值被外部修改后污染了注册表")
	}
	edit := aiPromptEditableTasks()
	edit[0] = "mutated"
	if aiPromptEditableTasks()[0] != "topic_suggest" {
		t.Fatal("aiPromptEditableTasks() 返回值被外部修改后污染了顺序表")
	}
	evalList := aiPromptEvalTasks()
	evalList[0] = "mutated"
	if aiPromptEvalTasks()[0] != "topic_suggest" {
		t.Fatal("aiPromptEvalTasks() 返回值被外部修改后污染了顺序表")
	}
	permList := aiAgentPermTaskTypes()
	permList[0] = "mutated"
	if aiAgentPermTaskTypes()[0] != "default" {
		t.Fatal("aiAgentPermTaskTypes() 返回值被外部修改后污染了注册表")
	}
}

// legacyUnregisteredRuntimeTasks 是非测试源码中历史遗留、未纳入 65/68 路由键注册表的运行时任务键。
// 它们不是 model_route 的可配置任务：panel_review 显式指定 Route 调用；content_conversion（B-14）走默认路由回落。
// 本清单已如实报告主窗口待裁决（docs/52 §4.5 假设运行时任务全部在注册表内）；除这两个外任何未登记字面量都会使测试失败。
var legacyUnregisteredRuntimeTasks = map[string]bool{
	"panel_review":       true,
	"content_conversion": true,
}

// TestAITaskRegistryMatchesRuntimeLiterals 扫描 server/internal/app 非测试源码中所有 aiTask{...} 字面量的 Type，
// 确保运行时使用的任务类型均被注册表覆盖（白名单仅允许上述两个历史遗留运行时键）。
func TestAITaskRegistryMatchesRuntimeLiterals(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("读取包目录失败：%v", err)
	}
	identAssign := regexp.MustCompile(`([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]*)"`)
	typeLiteral := regexp.MustCompile(`\bType:\s*"([^"]*)"`)
	typeIdent := regexp.MustCompile(`\bType:\s*([A-Za-z_][A-Za-z0-9_]*)`)
	consts := map[string]string{}
	sources := map[string]string{}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(".", name))
		if err != nil {
			t.Fatalf("读取 %s 失败：%v", name, err)
		}
		src := string(data)
		sources[name] = src
		for _, m := range identAssign.FindAllStringSubmatch(src, -1) {
			if _, exists := consts[m[1]]; !exists {
				consts[m[1]] = m[2]
			}
		}
	}
	used := map[string]string{} // taskType -> 首次出现文件
	literalCount := 0
	const marker = "aiTask{"
	for _, name := range sortedKeys(sources) {
		src := sources[name]
		for idx := 0; ; {
			pos := strings.Index(src[idx:], marker)
			if pos < 0 {
				break
			}
			start := idx + pos + len(marker) - 1 // 指向 '{'
			end := matchBrace(src, start)
			if end < 0 {
				t.Fatalf("%s 中 aiTask{ 括号不匹配", name)
			}
			block := src[start+1 : end]
			idx = end
			literalCount++
			var typ string
			if m := typeLiteral.FindStringSubmatch(block); m != nil {
				typ = m[1]
			} else if m := typeIdent.FindStringSubmatch(block); m != nil {
				val, ok := consts[m[1]]
				if !ok {
					t.Fatalf("%s 中 aiTask 的 Type 常量 %q 无法解析", name, m[1])
				}
				typ = val
			} else {
				t.Fatalf("%s 中 aiTask 字面量缺少可解析的 Type 字段：%q", name, block)
			}
			if _, seen := used[typ]; !seen {
				used[typ] = name
			}
		}
	}
	if literalCount < 40 {
		t.Fatalf("扫描到的 aiTask 字面量过少（%d），扫描逻辑可能失效", literalCount)
	}
	for _, must := range []string{"daily_brief", "skill_distill", "video_beat_generate", "image_alt", "metric_screenshot"} {
		if _, ok := used[must]; !ok {
			t.Fatalf("未在运行时字面量中扫描到 %q，扫描覆盖异常", must)
		}
	}
	for typ, file := range used {
		if _, ok := aiTaskSpec(typ); ok {
			continue
		}
		if legacyUnregisteredRuntimeTasks[typ] {
			continue
		}
		t.Fatalf("运行时任务类型 %q（%s）未在 ai_task_registry.go 中登记", typ, file)
	}
	// 反向确认：遗留白名单确实仍在使用（若源码已移除，应清理白名单）。
	for typ := range legacyUnregisteredRuntimeTasks {
		if _, ok := used[typ]; !ok {
			t.Fatalf("遗留白名单 %q 已不在运行时字面量中，请清理", typ)
		}
	}
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	// 简单插入排序，避免引入额外依赖且保证遍历顺序稳定。
	for i := 1; i < len(keys); i++ {
		for j := i; j > 0 && keys[j] < keys[j-1]; j-- {
			keys[j], keys[j-1] = keys[j-1], keys[j]
		}
	}
	return keys
}

// matchBrace 返回 src[open]（'{'）对应闭合 '}' 的下标；跳过字符串/原始字符串/字符字面量。
func matchBrace(src string, open int) int {
	depth := 0
	for i := open; i < len(src); i++ {
		c := src[i]
		switch c {
		case '"':
			i++
			for i < len(src) {
				if src[i] == '\\' {
					i += 2
					continue
				}
				if src[i] == '"' || src[i] == '\n' {
					break
				}
				i++
			}
		case '`':
			i++
			for i < len(src) && src[i] != '`' {
				i++
			}
		case '\'':
			i++
			for i < len(src) {
				if src[i] == '\\' {
					i += 2
					continue
				}
				if src[i] == '\'' || src[i] == '\n' {
					break
				}
				i++
			}
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return -1
}
