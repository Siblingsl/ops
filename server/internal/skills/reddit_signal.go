package skills

// A-07 / UA-07-8：builtin:reddit_signal_synthesis 技能定义、四类改编模板与反洗稿规则。
//
// 接入（UINT-W3 已登记）：A-07 已将本条目追加进 builtinSkills 切片（第 14 项）；
// 计数守卫 13→14 位于 builtin.go checkBuiltinRegistry 与
// skills/canon_test.go、app/skills_completeness_test.go、app/skills_canon_test.go。
// TaskTypes 按 docs/44 §8 取允许清单内的 topic_suggest / organize_notes。

// RedditAdaptTemplate 一类改编骨架。
type RedditAdaptTemplate struct {
	Key      string   `json:"key"`
	Name     string   `json:"name"`
	Format   string   `json:"content_format"`
	Skeleton []string `json:"skeleton"`
}

// RedditAdaptTemplates 四类改编模板：长文 / 短视频 / 图文 / 口播。
var RedditAdaptTemplates = []RedditAdaptTemplate{
	{
		Key:    "long_article",
		Name:   "长文深度拆解",
		Format: "long_article",
		Skeleton: []string{
			"场景与背景：信号来自哪个社区、在讨论什么",
			"真实痛点：社区集中抱怨或受阻的环节",
			"讨论分歧：共识与反对意见分别是什么",
			"我们的判断：结合本土观察给出观点，标注待核实事实",
			"本土对照：与国内同类现象的差异与可借鉴点",
			"行动建议：读者可落地的一步",
		},
	},
	{
		Key:    "short_video",
		Name:   "短视频脚本",
		Format: "short_video",
		Skeleton: []string{
			"钩子：用一个具体现象或反常识结论开场",
			"问题：海外用户在为什么事卡住",
			"现象：社区高赞讨论的关键点",
			"观点：创作者的判断与理由，不搬运原帖结论",
			"互动引导：留下一个本土相关的问题",
		},
	},
	{
		Key:    "image_note",
		Name:   "图文笔记",
		Format: "image_note",
		Skeleton: []string{
			"标题：一句话点出海外信号与本土关联",
			"要点卡片：3–5 条结构化结论",
			"避坑清单：哪些说法需要核实",
			"行动号召：收藏 / 评论你的本土经历",
		},
	},
	{
		Key:    "oral_script",
		Name:   "口播稿",
		Format: "oral_script",
		Skeleton: []string{
			"开场：直接抛出海外社区正在热议的话题",
			"现象：用口语复述讨论焦点（已改写，不连续照搬）",
			"争议：不同立场的分歧点",
			"个人观点：创作者结合自身经验给出判断",
			"收尾：一句可转发的结论与互动提问",
		},
	},
}

// AntiPlagiarismRules 反洗稿 / 事实合规规则（HC-24 上下文摘要约束）。
var AntiPlagiarismRules = []string{
	"禁止连续 16 字复述原帖；引用社区讨论必须改写句式并标注“社区讨论反映”。",
	"未独立核实的事实标注待核实，不得把社区观点写成定论。",
	"每条改编必须补充本土观察与创作者个人观点，不做信息搬运。",
	"contextpack 只注入结构化摘要与用户确认观点，不注入原帖长文。",
	"风险命中（暴力 / NSFW / 政治 / 仇恨 / 灾害）的信号不得直接改编，先人工复核。",
}

// BuiltinRedditSignal 是 builtin:reddit_signal_synthesis 的内置定义。
var BuiltinRedditSignal = Builtin{
	Key: "builtin:reddit_signal_synthesis",
	Fields: SkillFields{
		Name:    "Reddit 信号提炼与改编",
		Summary: "把海外社区信号提炼为共识/反对/痛点/线索，落地为四类改编骨架",
		Triggers: "海外情报、Reddit 信号、社区趋势、痛点提炼、选题改编、信息差",
		Instructions: "1. 输入只允许信号的结构化字段：标题、社区、关键词、结构化线索、用户已确认观点；不得读取或复述原帖长文。\n" +
			"2. 先提炼核心共识、反对质疑、真实痛点与可跟进线索；区分“社区观点”与“已核实事实”，未核实项标注待核实。\n" +
			"3. 反洗稿：禁止连续 16 字照搬原帖；引用必须改写句式。\n" +
			"4. 改编必须补本土观察与创作者个人观点，禁止单纯搬运。\n" +
			"5. 按四类模板之一产出骨架：long_article / short_video / image_note / oral_script。\n" +
			"6. 命中暴力、NSFW、政治、仇恨、灾害等风险标签的信号，先交人工复核，不直接成文。",
		// UINT-W3 接线：平台取注册表当前 available 平台（wechat_mp/xhs/toutiao；planned 平台不可选），
		// 形态留空表示不限（四类改编模板见 RedditAdaptTemplates）；TaskTypes 取允许清单内两项。
		Platforms:      []string{"wechat_mp", "xhs", "toutiao"},
		ContentFormats: []string{},
		TaskTypes:      []string{"topic_suggest", "organize_notes"},
		TaskEnabled:    true,
		AgentEnabled:   true,
		Status:         "active",
	},
	Version: 1,
}
