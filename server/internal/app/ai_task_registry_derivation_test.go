package app

// AI-04 智能体工具枚举与提示词清单派生测试（docs/53 §4.4，Q8=B / D-279）。
//
// 本文件为 AI-04 独占新文件，锁定：
//  1. settingsModelTaskTypes 与 aiAgentPermTaskTypes() 完全相等且顺序一致（历史 55 项，不含 Q2=A 新增 3 项）；
//  2. settingsEditableTasks 与 aiPromptEvalTasks() 一致（15 项）；
//  3. editablePromptTasks 的任务/标签顺序与 aiPromptEditableTasks() 一致（24 项），
//     且 24 个模板 Label/Default 快照（含默认文本哈希）未改；
//  4. models__set_route 的 task_type 参数枚举与 settingsModelTaskTypes 一致；
//     prompt_eval__* / prompts__update 的枚举与 settingsEditableTasks 一致；
//  5. 其他 settings 工具的名称/权限/参数结构（含描述、Target、二次确认、Human 字段）快照不变。
//
// 快照指纹采集自 AI-04 改造前源码（2026-12-28），派生改造为行为保持型，指纹必须逐字一致。

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"reflect"
	"testing"
)

// ---- 1. 智能体按任务权限清单：55 项历史子集（Q8=B） ----

func TestAITaskRegistryDerivationModelTaskTypes(t *testing.T) {
	if !reflect.DeepEqual(settingsModelTaskTypes, aiAgentPermTaskTypes()) {
		t.Fatalf("settingsModelTaskTypes 必须与 aiAgentPermTaskTypes() 完全相等且同序：\ngot  %v\nwant %v",
			settingsModelTaskTypes, aiAgentPermTaskTypes())
	}
	if len(settingsModelTaskTypes) != 55 {
		t.Fatalf("Q8=B：settingsModelTaskTypes 应保持历史 55 项，got %d", len(settingsModelTaskTypes))
	}
	// 与 AI-02 锁定的历史 55 项独立快照比对（顺序一致）。
	if !reflect.DeepEqual(settingsModelTaskTypes, agentPerm55) {
		t.Fatalf("settingsModelTaskTypes 与 agentPerm55 历史快照不一致：\ngot  %v\nwant %v",
			settingsModelTaskTypes, agentPerm55)
	}
	// Q8=B：Q2=A 新增 3 个真实路由任务、cx_* 提示词任务与 skill_draft 均不得进入智能体权限枚举。
	banned := []string{
		"daily_brief", "skill_distill", "video_beat_generate",
		"cx_account_analyze", "cx_topic_diagnose", "cx_title_diagnose", "cx_visual_plan",
		"cx_profile_simulate", "cx_structure_extract", "benchmark_decompose",
		"cx_rewrite_compare", "cx_comment_reply", "skill_draft",
		"image_alt", "hot_search",
	}
	for _, typ := range banned {
		for _, got := range settingsModelTaskTypes {
			if got == typ {
				t.Fatalf("Q8=B：%s 不应进入 settingsModelTaskTypes", typ)
			}
		}
	}
	if settingsModelTaskTypes[0] != "default" || settingsModelTaskTypes[54] != "profile_suggest" {
		t.Fatalf("55 项顺序锚点变化：首=%q 末=%q", settingsModelTaskTypes[0], settingsModelTaskTypes[54])
	}
}

// ---- 2. 提示词对比测试清单：15 项 ----

func TestAITaskRegistryDerivationEvalTaskTypes(t *testing.T) {
	if !reflect.DeepEqual(settingsEditableTasks, aiPromptEvalTasks()) {
		t.Fatalf("settingsEditableTasks 必须与 aiPromptEvalTasks() 完全相等且同序：\ngot  %v\nwant %v",
			settingsEditableTasks, aiPromptEvalTasks())
	}
	if len(settingsEditableTasks) != 15 {
		t.Fatalf("settingsEditableTasks 应为 15 项，got %d", len(settingsEditableTasks))
	}
	if !reflect.DeepEqual(settingsEditableTasks, promptEval15) {
		t.Fatalf("settingsEditableTasks 与 promptEval15 历史快照不一致：\ngot  %v\nwant %v",
			settingsEditableTasks, promptEval15)
	}
}

// ---- 3. 提示词模板清单：24 项顺序/标签/默认文本快照 ----

// ai04PromptSnapshot 是 r4.go editablePromptTasks 改造前的 Type/Label/Default 快照。
// DefaultSHA256 锁定模板默认正文（含引用的 cx*DefaultPrompt 常量展开后的运行时文本），
// DefaultLen 便于哈希不符时定位；任何正文/默认值改动都必须由主窗口按等价更新卡处理。
var ai04PromptSnapshot = []struct {
	Type          string
	Label         string
	DefaultLen    int
	DefaultSHA256 string
}{
	{"topic_suggest", "选题建议", 39, "b0a06978a97ff635cfba135b5f40844683b2216ce8b01b9c0c606a6f465939d1"},
	{"outline", "大纲生成", 33, "e530f99a68791c381199ca58901a71940275feeb638142b8c1d02df1b1fcfbbb"},
	{"section_draft", "分段起稿", 42, "c7b044b64d971a7b6ef8c7f34e9ee37626b7afd0f7d7a10515286df08096b17f"},
	{"section_edit", "改写扩写缩写", 30, "b9767a3704ac2b5f9188bd405e3a749b806b35b5b882a13439bedb5106687681"},
	{"comic_storyboard", "漫画分镜", 21, "059f30ff2577cad2616ad584544d40e034973b474171ce4f484824a7b3fc4983"},
	{"image_suggest", "配图建议", 39, "b2991eb67da1300ff810fb9c2c8a72672515ccca8f3fc53ffedacda28add009e"},
	{"organize_notes", "要点整理", 33, "8b6d135cdfbdf9a370945a5e701fe7f84eb2faa5a905f2b1a07ff090bb843dc0"},
	{"style_summary", "风格摘要", 21, "1eac85db5c7a5357387846d18a16942e023434341539cbd391f00f9914f55fe7"},
	{"review_analysis", "AI 复盘", 30, "bc37c06305bc1cc14a18aeb7872e8885e269ec616bc5fe160d5c384c610a7bf6"},
	{"account_positioning", "账号运营方案", 84, "00d1c6fb8004ab9f5fdc878c80f38b57b27c3329c38d85c6cda41956770503a4"},
	{"strategy_revise", "运营方案调整", 75, "48a9a1480f23ea9fe7a482db63bdece10a98eee41ee4f84efca214024fae17aa"},
	{"strategy_outline", "内容大纲建议", 75, "b55a8163e9192bb123acb9c82167c93e01129f3b5af42e9bc76f043f6b3026fa"},
	{"cx_account_analyze", "账号内容分析", 347, "21c9e906b39c033599438d9e77eb56b3d5e7269ee98e28c9d96851733c02d28d"},
	{"cx_topic_diagnose", "选题体检", 386, "30386ec820fb060e7dc83af16f182c1b6a419a39405a0457e6639ed97cd76100"},
	{"cx_title_diagnose", "标题与正文诊断", 405, "706e9dc848dd534ec19c13cede02e179321492c8091bc23555c78b7d85dbc8ae"},
	{"cx_visual_plan", "社交组图计划", 511, "7efd3f47c4f95b39067f58080d812ad9424d467ec6af3b091b5b0520d6769c16"},
	{"cx_comment_reply", "评论回复拟稿", 217, "d41437f2e8b6e957ef1c0bf668f4fa0c346ec5dc7302441bbc01723c2f222ba0"},
	{"cx_rewrite_compare", "改写度比对", 249, "b2adb27b4d7ecb590a11122f4c634fe1d451e2aa94e526b07c57ecc2780c7510"},
	{"cx_structure_extract", "结构拆解", 293, "27d25678d5b237ea509ba535041988e85290c9c933bd815dcd991ff34502566b"},
	{"benchmark_decompose", "竞对拆解", 326, "a8b22573cfe7a3b3f6b8a47d5559b7f5bb8a395ed2c5c888aca2ba2c14e95548"},
	{"cx_profile_simulate", "主页三秒印象模拟", 392, "453ad76350ed3d870fb5c9cf1762c30557b976f2e49a134bb40cc5177cb07932"},
	{"hot_relevance", "热点相关度", 63, "e8daadf5242b1258b9199fd392fb5ad266caad4449e4f59833689ceb18cc5a89"},
	{"daily_recommend", "每日推荐", 84, "73f080a8fb5cef953a073a6341e62db8a95cc8353ab28b27045814e74ea334f6"},
	{"reference_analyze", "参考方法提炼", 69, "2efb048d374bbd15e0d83107a8f1cc8e7a9ae39e751af9b8849c4776a8b4e155"},
}

func TestAITaskRegistryDerivationPromptTasks(t *testing.T) {
	if len(editablePromptTasks) != 24 {
		t.Fatalf("editablePromptTasks 应为 24 项，got %d", len(editablePromptTasks))
	}
	gotTypes := make([]string, len(editablePromptTasks))
	for i, def := range editablePromptTasks {
		gotTypes[i] = def.Type
	}
	if !reflect.DeepEqual(gotTypes, aiPromptEditableTasks()) {
		t.Fatalf("editablePromptTasks 类型/顺序必须与 aiPromptEditableTasks() 一致：\ngot  %v\nwant %v",
			gotTypes, aiPromptEditableTasks())
	}
	if !reflect.DeepEqual(gotTypes, promptEdit24) {
		t.Fatalf("editablePromptTasks 与 promptEdit24 历史快照不一致：\ngot  %v\nwant %v", gotTypes, promptEdit24)
	}
	if len(ai04PromptSnapshot) != 24 {
		t.Fatalf("测试快照本身应为 24 条，got %d", len(ai04PromptSnapshot))
	}
	for i, want := range ai04PromptSnapshot {
		got := editablePromptTasks[i]
		if got.Type != want.Type {
			t.Fatalf("第 %d 项 Type 变化：got %q, want %q", i, got.Type, want.Type)
		}
		if got.Label != want.Label {
			t.Fatalf("%s Label 变化：got %q, want %q", want.Type, got.Label, want.Label)
		}
		if len(got.Default) != want.DefaultLen {
			t.Fatalf("%s Default 长度变化：got %d, want %d（模板正文不得改动）", want.Type, len(got.Default), want.DefaultLen)
		}
		sum := sha256.Sum256([]byte(got.Default))
		if hex.EncodeToString(sum[:]) != want.DefaultSHA256 {
			t.Fatalf("%s Default 文本哈希变化（模板正文/默认值不得改动）：got %s, want %s",
				want.Type, hex.EncodeToString(sum[:]), want.DefaultSHA256)
		}
	}
}

// ---- 4. 工具参数枚举与派生清单一致 ----

func ai04ToolParam(t *testing.T, toolName, paramName string) ToolParam {
	t.Helper()
	tool := agentTool(toolName)
	if tool == nil {
		t.Fatalf("工具 %q 不在智能体工具目录", toolName)
	}
	for _, p := range tool.Params {
		if p.Name == paramName {
			return p
		}
	}
	t.Fatalf("工具 %q 缺少参数 %q", toolName, paramName)
	return ToolParam{}
}

// ai04SchemaEnum 同时支持顶层 enum 与 array.items.enum（prompt_eval__replay）。
func ai04SchemaEnum(t *testing.T, p ToolParam) []string {
	t.Helper()
	var schema struct {
		Enum  []string `json:"enum"`
		Items *struct {
			Enum []string `json:"enum"`
		} `json:"items"`
	}
	if err := json.Unmarshal(p.Schema, &schema); err != nil {
		t.Fatalf("参数 schema 非法 JSON：%s: %v", string(p.Schema), err)
	}
	if schema.Enum != nil {
		return schema.Enum
	}
	if schema.Items != nil {
		return schema.Items.Enum
	}
	t.Fatalf("参数 schema 未含 enum：%s", string(p.Schema))
	return nil
}

func TestAITaskRegistryDerivationToolEnums(t *testing.T) {
	// models__set_route 的 task_type 枚举必须与 settingsModelTaskTypes（55 项）逐字同序。
	setRoute := ai04ToolParam(t, "models__set_route", "task_type")
	if got := ai04SchemaEnum(t, setRoute); !reflect.DeepEqual(got, settingsModelTaskTypes) {
		t.Fatalf("models__set_route.task_type 枚举必须与 settingsModelTaskTypes 一致：\ngot  %v\nwant %v",
			got, settingsModelTaskTypes)
	} else if len(got) != 55 {
		t.Fatalf("models__set_route.task_type 枚举应为 55 项，got %d", len(got))
	}

	// 提示词相关工具的枚举继续使用 15 项 settingsEditableTasks（派生前后同值）。
	cases := []struct {
		tool  string
		param string
	}{
		{"prompts__update", "taskType"},
		{"prompt_eval__cases", "task_type"},
		{"prompt_eval__create_case", "task_type"},
		{"prompt_eval__replay", "task_types"},
	}
	for _, tc := range cases {
		p := ai04ToolParam(t, tc.tool, tc.param)
		if got := ai04SchemaEnum(t, p); !reflect.DeepEqual(got, settingsEditableTasks) {
			t.Fatalf("%s.%s 枚举必须与 settingsEditableTasks(15) 一致：\ngot  %v\nwant %v",
				tc.tool, tc.param, got, settingsEditableTasks)
		}
	}
}

// ---- 5. 其他 settings 工具名称/权限/参数结构快照 ----

type ai04ParamFingerprint struct {
	Name     string `json:"name"`
	In       string `json:"in"`
	Field    string `json:"field,omitempty"`
	Schema   string `json:"schema"`
	Required bool   `json:"required"`
	Source   string `json:"source,omitempty"`
	Editable bool   `json:"editable,omitempty"`
}

type ai04ToolFingerprint struct {
	Name          string                 `json:"name"`
	Domain        string                 `json:"domain"`
	Kind          string                 `json:"kind"`
	Method        string                 `json:"method"`
	Path          string                 `json:"path"`
	Description   string                 `json:"description"`
	MinRole       string                 `json:"min_role"`
	Gate          string                 `json:"gate,omitempty"`
	Target        TargetRule             `json:"target"`
	SecondConfirm *SecondConfirm         `json:"second_confirm,omitempty"`
	Notes         string                 `json:"notes,omitempty"`
	ExecTimeout   int64                  `json:"exec_timeout_ns,omitempty"`
	Params        []ai04ParamFingerprint `json:"params"`
	Human         []HumanField           `json:"human,omitempty"`
}

func ai04Fingerprint(tool *AgentTool) string {
	fp := ai04ToolFingerprint{
		Name: tool.Name, Domain: tool.Domain, Kind: string(tool.Kind),
		Method: tool.Method, Path: tool.Path, Description: tool.Description,
		MinRole: string(tool.MinRole), Gate: tool.Gate, Target: tool.Target,
		SecondConfirm: tool.SecondConfirm, Notes: tool.Notes,
		ExecTimeout: int64(tool.ExecTimeout), Human: tool.Human,
	}
	for _, p := range tool.Params {
		fp.Params = append(fp.Params, ai04ParamFingerprint{
			Name: p.Name, In: p.In, Field: p.Field, Schema: string(p.Schema),
			Required: p.Required, Source: p.Source, Editable: p.Editable,
		})
	}
	raw, err := json.Marshal(fp)
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// ai04SettingsToolNames 是 agentToolsSettings 改造前的 39 个工具及注册顺序。
var ai04SettingsToolNames = []string{
	"audit__list", "models__providers", "models__routes", "models__set_route",
	"models__test", "models__selftest", "ai__status", "usage__get",
	"quality__board", "quality__calls", "ai_jobs__list", "ai_jobs__get",
	"ai_jobs__cancel", "feedback__post", "settings__get", "settings__update",
	"words__list", "words__create", "words__delete", "prompts__list",
	"prompts__update", "prompt_eval__cases", "prompt_eval__runs", "prompt_eval__create_case",
	"prompt_eval__delete_case", "prompt_eval__create_run", "prompt_eval__replay",
	"prompt_eval__update_run", "trash__list", "trash__restore", "trash__purge",
	"notifications__list", "notifications__read", "notifications__read_all",
	"prefs__get", "prefs__update", "demo__import", "demo__clear", "system__info",
}

// ai04SettingsToolHashes 是 39 个 settings 工具完整稳定指纹（含名称/权限/参数 schema/描述/Target/确认）。
var ai04SettingsToolHashes = map[string]string{
	"audit__list":              "864b62969e18b24bfe9f575a4a8fd270ea3e88d8ee89a1ee06233e89c240cdda",
	"models__providers":        "5d4ad99d7c497afe8b2499fcdfb3f73cd79643ce20c0fbfe72bc85ed4b4aaefb",
	"models__routes":           "be784ff5a713eadfd2c43ca04c5aa8df10dafec8b78000633518f74afa38e864",
	"models__set_route":        "65b6c0281708a743167d7a3a78074df5d8453f01f6c31f21c844cd9d786c7b5a",
	"models__test":             "decf9f7a226bfe77509a8ab80cc2aeca2b8c012f1ab14d8179525b998c8ee94d",
	"models__selftest":         "a94a33d023f1face45bf05b953ca7b59345cac6e531e895da0d5a92497eca897",
	"ai__status":               "f7501f0439a478dc1078bd0e3dc513050979b104f852d7dcf320d73cb03e779b",
	"usage__get":               "8f7b11c873b34ed034a865d64d3e903df644e37c226afb71c700c28d74aa5bac",
	"quality__board":           "893eb09f1a3f9ca09d3c3ac1833e2ab9fdbb65d1296cf5a2622f856a970b662b",
	"quality__calls":           "047747f1088cbb69673df872f9a8d65d15668d1551a97e17b87cc7a830b40c3b",
	"ai_jobs__list":            "4e8044ad27ddc94dca0b8010a46af1e800b5c8f5856f84302a92e143535013c9",
	"ai_jobs__get":             "0204b11acff6bf36c95dfcc968457d6018d427357f91a4ad1b3840c5b4665ec6",
	"ai_jobs__cancel":          "d397521af21ac925353ebfdcae93f5b13d2f1a61f4567a247f6fd7f0f41512ab",
	"feedback__post":           "d94f25737d693f2b4d21f1de89ed66a896399009934ca2f4abea1b3ed561430f",
	"settings__get":            "05e04f93f32fb93b202359aa5d6a5fc9e23ddac119f479a39ea7d91156ff2903",
	"settings__update":         "a7b7005cebdf96acebed201878e4c96d39bc4c38032c9f2b7c90474f74d5709b",
	"words__list":              "180d613b7aa7824eab30716c7153cd40f01928abe86137747f98fe5d2ab9e193",
	"words__create":            "dc41f9c6405db4e759c9f2d95b50f715efd4fbb8d7b2922e4ff4306189e7248c",
	"words__delete":            "80f5c245d55e447a5b0482d47240bb614783409452d757f81c7dbffb6dd6d996",
	"prompts__list":            "1a4303b2666d048d4f9f8421c029e53b13a86bdf04a2f546ceea41b04ebccee7",
	"prompts__update":          "dfbab9298d36ae71181ecd11614bf6a93d21d02f78cec4a1336eb94a6d357264",
	"prompt_eval__cases":       "8c9d3eaef46c20713f832a512ed3c3b4fd683f14b2c7b56c3c8c1cb180ba484f",
	"prompt_eval__runs":        "ae7f8b8977d0ee9881941f5e9875e9d49ec74ccb9669b3ec1d1e2d0143dbd94c",
	"prompt_eval__create_case": "88d1e1a1a4afde1b6d5d5a942120690d9687787980cf793b1aa957cf7812d309",
	"prompt_eval__delete_case": "518fd851b1f5af45241814cd984a836bf1d071916f024b0845ba16b16a735ed3",
	"prompt_eval__create_run":  "1517992ceb044be70cfffa1fb6855ce79fecf654cf47b0d0a6153abd27dc9354",
	"prompt_eval__replay":      "58814418a7c9459c67962223ca9097e1a338b51aa31a5a4952cd96b0ab132a43",
	"prompt_eval__update_run":  "709e19067b57747312f79ace7000686ed747d0dcc59404866a7fdcc70f0325b7",
	"trash__list":              "650e3ccf13247ace0fab0d0b891624b4b51b9a598ce2a67c6dcdc18d5246a723",
	"trash__restore":           "b57585bed1b3f86c78ecd6cb235293899adc0fc35bd368238422a29e2bcf062f",
	"trash__purge":             "1d731fe509d7c366a0adc84990b3b0c94bd96bbfff3d9d88db5598bca81b6210",
	"notifications__list":      "73a0039889af2e97b9fd690095ad140e1f27f647bf79c20b1bdec9a8dd57ab82",
	"notifications__read":      "0d8d7b3f35cff80605db58a66574303b09331c03473aa6f13c21c8af234c7d11",
	"notifications__read_all":  "92b62f42a6c6d7f7e2b9e9c367defc2d6ae5a85a835f117a24209326e449504e",
	"prefs__get":               "2b883f69269a1478b8cb14b4597cf590c822366f5b1a6937306749c6000f2f92",
	"prefs__update":            "1303e586dcc79bb1fdd61c45bed88aaae5b8e73b596712eb6c6daeff3119eb14",
	"demo__import":             "3074c8f8dfdb4ee9375e5ab2fe936219b4f551756b68b5bc0e102391347a2871",
	"demo__clear":              "86147b2d09a7bcc3817712c39583a8f13ffb7b4e1b6820109bec4bb7ed048093",
	"system__info":             "23af0588612793c153bc49304abd13d7d4372fb3ef3b81be513066b010d34777",
}

func TestAITaskRegistryDerivationSettingsToolsSnapshot(t *testing.T) {
	if len(agentToolsSettings) != len(ai04SettingsToolNames) {
		t.Fatalf("settings 工具总数变化：got %d, want %d", len(agentToolsSettings), len(ai04SettingsToolNames))
	}
	gotNames := make([]string, len(agentToolsSettings))
	for i, tool := range agentToolsSettings {
		gotNames[i] = tool.Name
	}
	if !reflect.DeepEqual(gotNames, ai04SettingsToolNames) {
		t.Fatalf("settings 工具名称/顺序快照变化：\ngot  %v\nwant %v", gotNames, ai04SettingsToolNames)
	}
	for _, tool := range agentToolsSettings {
		wantHash, ok := ai04SettingsToolHashes[tool.Name]
		if !ok {
			t.Fatalf("工具 %q 缺少基线指纹", tool.Name)
		}
		if gotHash := ai04Fingerprint(&tool); gotHash != wantHash {
			t.Fatalf("工具 %q 名称/权限/参数结构/描述快照变化：\ngot  %s\nwant %s", tool.Name, gotHash, wantHash)
		}
	}
	if len(ai04SettingsToolHashes) != len(ai04SettingsToolNames) {
		t.Fatalf("指纹表条目数 %d 与名称表 %d 不一致", len(ai04SettingsToolHashes), len(ai04SettingsToolNames))
	}
}
