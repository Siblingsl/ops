package crawl

// PresetSource 是公开、合法的 RSS / Atom 模板。模板只读，不落库、不发起请求；
// 用户在前端一键填入后，仍需自行保存并勾选才会进入采集。
type PresetSource struct {
	Key         string `json:"key"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	URL         string `json:"url"`
	Category    string `json:"category"`
	Description string `json:"description"`
}

// PresetRSSSources 返回内置的公开内容源模板（中文 5 + 海外/科技/商业/职场/生活 9）。
// 所有源均为公开订阅、无需认证；各源 ToS/robots 结论见条目注释。
func PresetRSSSources() []PresetSource {
	return []PresetSource{
		{
			Key:         "preset:rss:36kr",
			Kind:        "rss",
			Name:        "36氪",
			URL:         "https://36kr.com/feed",
			Category:    "商业与科技",
			Description: "创业与科技商业资讯，适合观察行业新动向。",
			// 来源：https://36kr.com/feed ；合规：公开订阅，无需认证；robots.txt 未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:sspai",
			Kind:        "rss",
			Name:        "少数派",
			URL:         "https://sspai.com/feed",
			Category:    "效率与数字生活",
			Description: "数字工具、效率方法与生活方式选题来源。",
			// 来源：https://sspai.com/feed ；合规：公开订阅，无需认证；robots.txt 未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:ifanr",
			Kind:        "rss",
			Name:        "爱范儿",
			URL:         "https://www.ifanr.com/feed",
			Category:    "数码与消费趋势",
			Description: "消费电子、数码产品与前沿体验报道。",
			// 来源：https://www.ifanr.com/feed ；合规：公开订阅，无需认证；robots.txt 未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:ruanyifeng",
			Kind:        "rss",
			Name:        "阮一峰的网络日志",
			URL:         "https://www.ruanyifeng.com/blog/atom.xml",
			Category:    "技术与科技周刊",
			Description: "技术随笔与每周科技动态聚合，适合技术类账号。",
			// 来源：https://www.ruanyifeng.com/blog/atom.xml ；合规：公开订阅，无需认证；robots.txt 未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:huxiu",
			Kind:        "rss",
			Name:        "虎嗅网",
			URL:         "https://www.huxiu.com/rss/0.xml",
			Category:    "商业观察",
			Description: "商业与公司观察，适合商业分析与观点类内容。",
			// 来源：https://www.huxiu.com/rss/0.xml ；合规：公开订阅，无需认证；robots.txt 未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:solidot",
			Kind:        "rss",
			Name:        "Solidot 奇客资讯",
			URL:         "https://www.solidot.org/index.rss",
			Category:    "科技资讯",
			Description: "开源、互联网与科技行业动态，适合技术类选题。",
			// 来源：https://www.solidot.org/index.rss ；合规：公开订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止该 feed 路径；内容以公开摘要为准。
		},
		{
			Key:         "preset:rss:v2ex",
			Kind:        "rss",
			Name:        "V2EX 热门",
			URL:         "https://www.v2ex.com/index.xml",
			Category:    "生活与社区",
			Description: "中文技术与生活社区热门讨论，适合泛生活方式与职场选题。",
			// 来源：https://www.v2ex.com/index.xml ；合规：公开 Atom 订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止该 feed 路径（仅 /signin、/settings 等受限）。
		},
		{
			Key:         "preset:rss:woshipm",
			Kind:        "rss",
			Name:        "人人都是产品经理",
			URL:         "https://www.woshipm.com/feed/",
			Category:    "职场产品",
			Description: "产品经理方法论、职场经验与行业案例，适合职场类账号。",
			// 来源：https://www.woshipm.com/feed/ ；合规：公开订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止该 feed 路径；正文走 content:encoded。
		},
		{
			Key:         "preset:rss:hn",
			Kind:        "rss",
			Name:        "Hacker News",
			URL:         "https://news.ycombinator.com/rss",
			Category:    "海外科技",
			Description: "海外技术社区热门讨论与工程动态，适合海外科技选题。",
			// 来源：https://news.ycombinator.com/rss （Y Combinator 官方 RSS）；合规：公开订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止 /rss 路径。
		},
		{
			Key:         "preset:rss:techcrunch",
			Kind:        "rss",
			Name:        "TechCrunch",
			URL:         "https://techcrunch.com/feed/",
			Category:    "海外科技商业",
			Description: "海外创业公司、融资与科技商业报道，适合商业科技账号。",
			// 来源：https://techcrunch.com/feed/ ；合规：公开订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:verge",
			Kind:        "rss",
			Name:        "The Verge",
			URL:         "https://www.theverge.com/rss/index.xml",
			Category:    "海外数码",
			Description: "消费电子、互联网文化与前沿产品评测，适合数码趋势选题。",
			// 来源：https://www.theverge.com/rss/index.xml ；合规：公开订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:mittr",
			Kind:        "rss",
			Name:        "MIT Technology Review",
			URL:         "https://www.technologyreview.com/feed/",
			Category:    "海外科技评论",
			Description: "前沿技术趋势与科技评论，适合深度科技类账号。",
			// 来源：https://www.technologyreview.com/feed/ ；合规：公开订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:forbes",
			Kind:        "rss",
			Name:        "Forbes Business",
			URL:         "https://www.forbes.com/business/feed/",
			Category:    "海外商业",
			Description: "海外商业、企业管理与财经动态，适合商业分析账号。",
			// 来源：https://www.forbes.com/business/feed/ ；合规：公开订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止该 feed 路径。
		},
		{
			Key:         "preset:rss:bbc",
			Kind:        "rss",
			Name:        "BBC News",
			URL:         "https://feeds.bbci.co.uk/news/rss.xml",
			Category:    "海外时事",
			Description: "国际时事与要闻摘要，适合海外资讯类选题。",
			// 来源：https://feeds.bbci.co.uk/news/rss.xml ；合规：公开订阅，无需认证；2026-12-21 实测 robots.txt 200，未禁止该 feed 路径。
		},
	}
}
