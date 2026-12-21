package reddit

// 预置 5 套 Subreddit 情报雷达包（docs/44 §4.4 第 1 项）。
// 只读模板：用户在情报页勾选启用后复制为 intelligence_source；本列表零落库、可增删建议。
// FlairFilters 预留白/黑名单；min_score / min_comments 为默认过滤阈值，可被单源配置覆盖。

// Presets 返回全部只读雷达包（顺序即前端展示顺序）。
func Presets() []RadarPreset {
	return []RadarPreset{
		{
			Key:         "ai_frontier",
			Name:        "AI 与大模型前沿",
			Description: "模型实测、开源工具与一线工程师讨论，抢首发窗口",
			Subreddits:  []string{"LocalLLaMA", "OpenAI", "ClaudeAI", "MachineLearning", "singularity"},
			SortMode:    "rising",
			FlairFilters: map[string]any{
				"include_flairs": []string{},
				"exclude_flairs": []string{"meme", "off-topic"},
			},
			MinScore:    20,
			MinComments: 5,
		},
		{
			Key:         "indie_saas",
			Name:        "独立开发与 SaaS 出海",
			Description: "独立产品、出海踩坑、增长案例与开源神工具",
			Subreddits:  []string{"selfhosted", "SideProject", "SaaS", "Entrepreneur", "indiehackers"},
			SortMode:    "top_week",
			FlairFilters: map[string]any{
				"include_flairs": []string{},
				"exclude_flairs": []string{},
			},
			MinScore:    30,
			MinComments: 10,
		},
		{
			Key:         "gadgets_efficiency",
			Name:        "科技数码与工具效率",
			Description: "硬核拆解、数码避坑与效率工具实测",
			Subreddits:  []string{"gadgets", "hardware", "Productivity", "HardwareUpgrade"},
			SortMode:    "hot",
			FlairFilters: map[string]any{
				"include_flairs": []string{},
				"exclude_flairs": []string{},
			},
			MinScore:    25,
			MinComments: 5,
		},
		{
			Key:         "creator_growth",
			Name:        "内容创作与 YouTube 增长",
			Description: "创作者增长、算法反馈与内容营销实战讨论",
			Subreddits:  []string{"NewTubers", "youtube", "CreatorEconomy", "ContentMarketing"},
			SortMode:    "controversial",
			FlairFilters: map[string]any{
				"include_flairs": []string{},
				"exclude_flairs": []string{},
			},
			MinScore:    10,
			MinComments: 15,
		},
		{
			Key:         "buyer_advice",
			Name:        "消费决策与生活避坑",
			Description: "高赞真实避坑、长期耐用消费与生活方式建议",
			Subreddits:  []string{"BuyItForLife", "Frugal", "PersonalFinance", "ProductReviews"},
			SortMode:    "top_week",
			FlairFilters: map[string]any{
				"include_flairs": []string{},
				"exclude_flairs": []string{},
			},
			MinScore:    40,
			MinComments: 20,
		},
	}
}

// PresetByKey 按 key 查预置包；未命中返回 nil。
func PresetByKey(key string) *RadarPreset {
	for i := range Presets() {
		if Presets()[i].Key == key {
			p := Presets()[i]
			return &p
		}
	}
	return nil
}
