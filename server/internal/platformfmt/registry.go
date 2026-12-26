package platformfmt

import (
	"bytes"
	"encoding/json"
	"sort"
)

// D-232：平台与形态注册表是唯一真源。
// 业务代码统一通过本文件导出的只读 API 查询平台/形态能力，不再维护第二份清单。

type Status string

const (
	StatusAvailable Status = "available"
	StatusPlanned   Status = "planned"
	StatusHidden    Status = "hidden"
)

// 形态族（跨平台抽象，仅用于派生/对比/汇总/AI 理解）
const (
	FamilyArticle = "article"
	FamilyNote    = "note"
	FamilyCard    = "card"
	FamilyComic   = "comic"
	FamilyScript  = "script"
	FamilyVideo   = "video"
	FamilyDynamic = "dynamic"
	FamilyAudio   = "audio"
)

// 工作流 / 编辑器分派键（前端按此选择布局，不再按 format key 写 if）
const (
	WorkflowLongform  = "longform"
	WorkflowShortnote = "shortnote"
	WorkflowCard      = "card"
	WorkflowComic     = "comic"
	WorkflowScript    = "script"
	WorkflowVideo     = "video"
	WorkflowDynamic   = "dynamic"

	EditorFull   = "full"
	EditorSimple = "simple"
	EditorCard   = "card"
	EditorComic  = "comic"
	EditorScript = "script"
	EditorVideo  = "video"
)

// 发布通道键（只有 available 形态可被分派到真实发布器；planned 仅占位）
const (
	ChannelWechatNewsDraft    = "wechat_news_draft"
	ChannelWechatNewspicDraft = "wechat_newspic_draft"
	ChannelXhsPack            = "xhs_pack"
	ChannelToutiaoPack        = "toutiao_pack"
	ChannelChannelsDraft      = "channels_draft"  // planned
	ChannelBilibiliDraft      = "bilibili_draft"  // planned
	ChannelYoutubePrivate     = "youtube_private" // planned
)

type PlatformCaps struct {
	Publish     bool `json:"publish"`      // 有真实发布器/发布包
	DraftWrite  bool `json:"draft_write"`  // 可写平台草稿
	Collect     bool `json:"collect"`      // 可采集平台数据
	Metrics     bool `json:"metrics"`      // 可回收指标
	AutoCollect bool `json:"auto_collect"` // 支持桌面端自动采集
	Video       bool `json:"video"`        // 支持视频形态
}

// ChannelSpec 是某平台在某发布通道（api/desktop/manual）上的声明式能力（C-04 UC-04-2）。
// 通道维度与 FormatDef.PublishChannel（写入目标）是不同概念，不得混用。
type ChannelSpec struct {
	Channel        string   `json:"channel"` // api | desktop | manual
	Supported      bool     `json:"supported"`
	Requires       []string `json:"requires"`
	Why            string   `json:"why"`
	DefaultOn      bool     `json:"default_on"`
	AdapterVersion string   `json:"adapter_version"`
}

// MetricFieldDef 是平台指标字段 schema（C-04 UC-04-2）：标准漏斗字段 + 单位 + 漏斗层级。
type MetricFieldDef struct {
	Key    string `json:"key"`
	Label  string `json:"label"`
	Unit   string `json:"unit"`   // times | users | seconds | bp | count
	Family string `json:"family"` // L1_impressions | L2_reads | L4_interactions | L5_conversion
}

type PlatformDescriptor struct {
	Key                  string           `json:"key"`
	Label                string           `json:"label"`
	ShortLabel           string           `json:"short_label"` // PlatformMark 单字
	Tone                 string           `json:"tone"`        // success | danger | ink | accent | confirm（映射现有语义 Token）
	Status               Status           `json:"status"`
	Order                int              `json:"order"`
	DefaultFormat        string           `json:"default_format"`
	Primary              bool             `json:"primary"`      // 新建账号默认露出
	Experimental         bool             `json:"experimental"` // 收进「更多实验平台」
	LoginMode            string           `json:"login_mode"`   // oauth_wechat | browser_session | pack_only | oauth_video
	Capabilities         PlatformCaps     `json:"capabilities"`
	Formats              []FormatDef      `json:"formats"`
	RulePackKey          string           `json:"rule_pack_key"`        // 桌面 RulePack 引用键（rules/<key>.json）
	DirectSubmitPolicy   string           `json:"direct_submit_policy"` // forbidden | private_draft_only | explicit_once
	ExternalKeyPrefix    string           `json:"external_key_prefix"`  // 外部账号标识前缀
	SupportsBenchmark    bool             `json:"supports_benchmark"`
	SupportsCommentInbox bool             `json:"supports_comment_inbox"`
	Channels             []ChannelSpec    `json:"channels"`
	MetricsSchema        []MetricFieldDef `json:"metrics_schema"`
	Version              string           `json:"version"`
}

type MediaDef struct {
	VideoRequired     bool     `json:"video_required"`
	VideoMinSeconds   int      `json:"video_min_seconds"` // 0 = 不限
	VideoMaxSeconds   int      `json:"video_max_seconds"` // 0 = 不限
	AspectRatios      []string `json:"aspect_ratios"`     // 9:16 / 16:9 / 1:1
	CoverRatios       []string `json:"cover_ratios"`      // 3:4 / 16:9 ...
	ImageMin          int      `json:"image_min"`
	ImageMax          int      `json:"image_max"` // 0 = 不限
	ShortTitleMin     int      `json:"short_title_min"`
	ShortTitleMax     int      `json:"short_title_max"`
	MediaMode         string   `json:"media_mode"` // text_image | video_required | hybrid
	SubtitleSupported bool     `json:"subtitle_supported"`
	ChaptersRequired  bool     `json:"chapters_required"`
	DualCoverRequired bool     `json:"dual_cover_required"`
}

type FormatDef struct {
	Key            string   `json:"key"`
	Label          string   `json:"label"`
	Family         string   `json:"family"`
	Workflow       string   `json:"workflow"`
	Editor         string   `json:"editor"`
	PublishChannel string   `json:"publish_channel"`
	Checks         []string `json:"checks"` // 检查规则集分派键，见 §4.8
	Templates      bool     `json:"templates"`
	Import         bool     `json:"import"`
	Media          MediaDef `json:"media"`
	MetricsBucket  string   `json:"metrics_bucket"` // 固定 = family + ":" + key
	DeriveTargets  []string `json:"derive_targets"` // "platform:format"
	AIBrief        string   `json:"ai_brief"`
	Status         Status   `json:"status"`
	Version        string   `json:"version"`
}

// registry 在包初始化时构建一次，之后只读；所有公开 API 返回副本，保证并发安全。
var registry = buildRegistry()

func buildRegistry() []PlatformDescriptor {
	list := platformDescriptors()
	sort.SliceStable(list, func(i, j int) bool {
		ri, rj := statusRank(list[i].Status), statusRank(list[j].Status)
		if ri != rj {
			return ri < rj
		}
		return list[i].Order < list[j].Order
	})
	return list
}

func statusRank(s Status) int {
	switch s {
	case StatusAvailable:
		return 0
	case StatusPlanned:
		return 1
	default:
		return 2
	}
}

func cloneStrings(in []string) []string {
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func cloneMedia(m MediaDef) MediaDef {
	m.AspectRatios = cloneStrings(m.AspectRatios)
	m.CoverRatios = cloneStrings(m.CoverRatios)
	return m
}

func cloneChannels(channels []ChannelSpec) []ChannelSpec {
	out := make([]ChannelSpec, len(channels))
	for i, ch := range channels {
		ch.Requires = cloneStrings(ch.Requires)
		out[i] = ch
	}
	return out
}

func cloneMetricsSchema(schema []MetricFieldDef) []MetricFieldDef {
	return append([]MetricFieldDef(nil), schema...)
}

func cloneFormat(f FormatDef) FormatDef {
	f.Checks = cloneStrings(f.Checks)
	f.DeriveTargets = cloneStrings(f.DeriveTargets)
	f.Media = cloneMedia(f.Media)
	return f
}

func clonePlatform(p PlatformDescriptor) PlatformDescriptor {
	formats := make([]FormatDef, len(p.Formats))
	for i, f := range p.Formats {
		formats[i] = cloneFormat(f)
	}
	p.Formats = formats
	p.Channels = cloneChannels(p.Channels)
	p.MetricsSchema = cloneMetricsSchema(p.MetricsSchema)
	return p
}

// Platforms 返回 available 按 Order 升序在前、planned 按 Order 升序在后的全部平台；hidden 不返回。
func Platforms() []PlatformDescriptor {
	out := make([]PlatformDescriptor, 0, len(registry))
	for _, p := range registry {
		if p.Status == StatusHidden {
			continue
		}
		out = append(out, clonePlatform(p))
	}
	return out
}

// AvailablePlatforms 返回全部 available 平台（按 Order 升序）。
func AvailablePlatforms() []PlatformDescriptor {
	out := make([]PlatformDescriptor, 0, len(registry))
	for _, p := range registry {
		if p.Status == StatusAvailable {
			out = append(out, clonePlatform(p))
		}
	}
	return out
}

// Descriptor 查询平台描述符（含 planned/hidden）。
func Descriptor(platform string) (PlatformDescriptor, bool) {
	for _, p := range registry {
		if p.Key == platform {
			return clonePlatform(p), true
		}
	}
	return PlatformDescriptor{}, false
}

// Formats 返回平台形态；includePlanned 为 false 时只返回 available 形态。
func Formats(platform string, includePlanned bool) []FormatDef {
	out := []FormatDef{}
	for _, p := range registry {
		if p.Key != platform {
			continue
		}
		for _, f := range p.Formats {
			if f.Status == StatusAvailable || (includePlanned && f.Status == StatusPlanned) {
				out = append(out, cloneFormat(f))
			}
		}
		return out
	}
	return out
}

// Def 查询形态定义；存在即返回（含 planned），不判断 available。
func Def(platform, format string) (FormatDef, bool) {
	for _, p := range registry {
		if p.Key != platform {
			continue
		}
		for _, f := range p.Formats {
			if f.Key == format {
				return cloneFormat(f), true
			}
		}
		return FormatDef{}, false
	}
	return FormatDef{}, false
}

// ValidPlatform 仅对 available 平台返回 true。
func ValidPlatform(platform string) bool {
	for _, p := range registry {
		if p.Key == platform {
			return p.Status == StatusAvailable
		}
	}
	return false
}

// Valid 仅当平台 available、形态存在且形态 available 时为 true。
func Valid(platform, format string) bool {
	for _, p := range registry {
		if p.Key != platform {
			continue
		}
		if p.Status != StatusAvailable {
			return false
		}
		for _, f := range p.Formats {
			if f.Key == format {
				return f.Status == StatusAvailable
			}
		}
		return false
	}
	return false
}

// Family 返回形态族；形态存在即返回（含 planned）。
func Family(platform, format string) (string, bool) {
	f, ok := Def(platform, format)
	if !ok {
		return "", false
	}
	return f.Family, true
}

// DefaultFormat 仅对 available 平台返回默认形态。
func DefaultFormat(platform string) (string, bool) {
	for _, p := range registry {
		if p.Key == platform {
			if p.Status != StatusAvailable {
				return "", false
			}
			return p.DefaultFormat, true
		}
	}
	return "", false
}

// DeriveTargets 返回形态的派生目标列表（"platform:format"）副本。
func DeriveTargets(platform, format string) []string {
	f, ok := Def(platform, format)
	if !ok {
		return []string{}
	}
	return cloneStrings(f.DeriveTargets)
}

// PublishChannel 仅对 Valid 的形态返回发布通道。
func PublishChannel(platform, format string) (string, bool) {
	if !Valid(platform, format) {
		return "", false
	}
	f, ok := Def(platform, format)
	if !ok {
		return "", false
	}
	return f.PublishChannel, true
}

// Checks 返回形态的检查规则集分派键副本。
func Checks(platform, format string) []string {
	f, ok := Def(platform, format)
	if !ok {
		return []string{}
	}
	return cloneStrings(f.Checks)
}

// AIBrief 返回形态的结构约定提示词。
func AIBrief(platform, format string) string {
	f, ok := Def(platform, format)
	if !ok {
		return ""
	}
	return f.AIBrief
}

// PlatformLabel 返回平台中文名；未知回退原 key。
func PlatformLabel(platform string) string {
	p, ok := Descriptor(platform)
	if !ok {
		return platform
	}
	return p.Label
}

// FormatLabel 返回平台内形态中文名；未知回退 format key。
func FormatLabel(platform, format string) string {
	f, ok := Def(platform, format)
	if !ok {
		return format
	}
	return f.Label
}

// MetricsBucket 返回形态指标分桶键。
func MetricsBucket(platform, format string) (string, bool) {
	f, ok := Def(platform, format)
	if !ok {
		return "", false
	}
	return f.MetricsBucket, true
}

// ExportJSON 输出确定性 JSON（平台 Order、形态注册顺序、固定两空格缩进、尾换行），供生成与守卫使用。
func ExportJSON() []byte {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(Platforms()); err != nil {
		panic(err)
	}
	return buf.Bytes()
}

func mkFormat(f FormatDef) FormatDef {
	if f.Checks == nil {
		f.Checks = []string{}
	}
	if f.DeriveTargets == nil {
		f.DeriveTargets = []string{}
	}
	if f.Media.AspectRatios == nil {
		f.Media.AspectRatios = []string{}
	}
	if f.Media.CoverRatios == nil {
		f.Media.CoverRatios = []string{}
	}
	if f.Media.MediaMode == "" {
		if f.Media.VideoRequired {
			f.Media.MediaMode = "video_required"
		} else {
			f.Media.MediaMode = "text_image"
		}
	}
	if f.MetricsBucket == "" {
		f.MetricsBucket = f.Family + ":" + f.Key
	}
	return f
}

// standardMetricsSchema 是全平台通用五级漏斗字段 schema（C-04 UC-04-2）；
// 平台专属字段（如 B站投币/弹幕）在对应平台开放时追加到本注册表，不写散落在业务代码里。
func standardMetricsSchema() []MetricFieldDef {
	return []MetricFieldDef{
		{Key: "impressions", Label: "曝光", Unit: "times", Family: "L1_impressions"},
		{Key: "reads", Label: "阅读或播放", Unit: "times", Family: "L2_reads"},
		{Key: "likes", Label: "点赞", Unit: "count", Family: "L4_interactions"},
		{Key: "favorites", Label: "收藏", Unit: "count", Family: "L4_interactions"},
		{Key: "comments", Label: "评论", Unit: "count", Family: "L4_interactions"},
		{Key: "shares", Label: "分享", Unit: "count", Family: "L4_interactions"},
		{Key: "follows_gained", Label: "净涨粉", Unit: "users", Family: "L5_conversion"},
	}
}

// plannedChannels 是尚未开放写入通道的平台占位三行：全部不支持、默认关闭。
func plannedChannels() []ChannelSpec {
	return []ChannelSpec{
		{Channel: "api", Supported: false, Requires: []string{}, Why: "该平台发布通道尚未开放", DefaultOn: false, AdapterVersion: ""},
		{Channel: "desktop", Supported: false, Requires: []string{}, Why: "该平台发布通道尚未开放", DefaultOn: false, AdapterVersion: ""},
		{Channel: "manual", Supported: false, Requires: []string{}, Why: "该平台发布通道尚未开放", DefaultOn: false, AdapterVersion: ""},
	}
}

func imageMedia(min, max int) MediaDef {
	return MediaDef{ImageMin: min, ImageMax: max}
}

func videoMedia(videoMaxSeconds int, aspectRatios, coverRatios []string, shortTitleMin, shortTitleMax int) MediaDef {
	return MediaDef{
		VideoRequired:   true,
		VideoMaxSeconds: videoMaxSeconds,
		AspectRatios:    aspectRatios,
		CoverRatios:     coverRatios,
		ShortTitleMin:   shortTitleMin,
		ShortTitleMax:   shortTitleMax,
	}
}

func platformDescriptors() []PlatformDescriptor {
	return []PlatformDescriptor{
		{
			Key:           "wechat_mp",
			Label:         "微信公众号",
			ShortLabel:    "公",
			Tone:          "success",
			Status:        StatusAvailable,
			Order:         10,
			DefaultFormat: "long_article",
			Primary:       true,
			Experimental:  false,
			LoginMode:     "oauth_wechat",
			Capabilities: PlatformCaps{
				Publish: true, DraftWrite: true, Collect: true, Metrics: true, AutoCollect: true, Video: false,
			},
			RulePackKey:          "wechat_mp",
			DirectSubmitPolicy:   "explicit_once",
			ExternalKeyPrefix:    "wechat_biz:",
			SupportsBenchmark:    true,
			SupportsCommentInbox: true,
			Channels: []ChannelSpec{
				{Channel: "api", Supported: true, Requires: []string{"app_id_secret"}, Why: "仅加草稿，不群发", DefaultOn: true, AdapterVersion: "wechat-mp-api-v1"},
				{Channel: "desktop", Supported: false, Requires: []string{}, Why: "公众号桌面通道尚未开放", DefaultOn: false, AdapterVersion: ""},
				{Channel: "manual", Supported: true, Requires: []string{}, Why: "人工复制发布包", DefaultOn: true, AdapterVersion: "manual-v1"},
			},
			MetricsSchema: standardMetricsSchema(),
			Version:       "1",
			Formats: []FormatDef{
				mkFormat(FormatDef{
					Key: "long_article", Label: "长图文", Family: FamilyArticle,
					Workflow: WorkflowLongform, Editor: EditorFull, PublishChannel: ChannelWechatNewsDraft,
					Checks: []string{"wechat_article"}, Templates: true, Import: true,
					Media:         imageMedia(0, 0),
					DeriveTargets: []string{"xhs:image_note", "toutiao:long_article", "toutiao:micro_post", "bilibili:long_video", "youtube:long_video", "wechat_channels:short_video", "youtube:short_video"},
					AIBrief:       "公众号长图文：围绕一个主题展开，开头给出核心信息与阅读价值，正文用小标题分 4–8 段，每段先结论后论据；适配公众号排版（标题、摘要、封面由作品字段单独维护）。",
					Status:        StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "qa_article", Label: "问答体长图文", Family: FamilyArticle,
					Workflow: WorkflowLongform, Editor: EditorFull, PublishChannel: ChannelWechatNewsDraft,
					Checks: []string{"wechat_article"}, Templates: true, Import: false,
					Media:   imageMedia(0, 0),
					AIBrief: "问答体长图文：大纲按「核心问题 → 追问拆解 → 直接回答 → 展开论据与例子 → 小结行动」组织；小标题可以写成读者会问的问题；每段先给结论再解释。",
					Status:  StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "briefing", Label: "资讯简报", Family: FamilyArticle,
					Workflow: WorkflowLongform, Editor: EditorFull, PublishChannel: ChannelWechatNewsDraft,
					Checks: []string{"wechat_article"}, Templates: true, Import: false,
					Media:   imageMedia(0, 0),
					AIBrief: "资讯简报：大纲按「一句话导语 → 若干条目（每条一个小标题与要点）→ 来源与核实提示」组织；总篇幅比长图文短，条目并列、信息密度高、句子精炼。",
					Status:  StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "card_post", Label: "图文卡片", Family: FamilyCard,
					Workflow: WorkflowCard, Editor: EditorCard, PublishChannel: ChannelWechatNewspicDraft,
					Checks: []string{"card_post"}, Templates: true, Import: false,
					Media:   imageMedia(1, 0),
					AIBrief: "图文卡片：大纲即卡片清单，每项是一张卡片；小标题是卡片标题（8 字以内），本段要点是卡片正文（两三行以内、可直接照做或收藏）；确认大纲后逐卡生成配图。",
					Status:  StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "script", Label: "口播脚本", Family: FamilyScript,
					Workflow: WorkflowScript, Editor: EditorScript, PublishChannel: ChannelWechatNewsDraft,
					Checks: []string{"script"}, Templates: true, Import: false,
					Media:   MediaDef{},
					AIBrief: "口播脚本：大纲按镜头组织，每段是一个镜头，小标题用「镜1：场景」格式；每段正文先写口播词，再用【画面】一行标注画面提示。产出物是脚本文档，不生成视频。",
					Status:  StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "comic", Label: "漫画", Family: FamilyComic,
					Workflow: WorkflowComic, Editor: EditorComic, PublishChannel: ChannelWechatNewspicDraft,
					Checks: []string{"comic"}, Templates: true, Import: false,
					Media:         imageMedia(1, 0),
					DeriveTargets: []string{"xhs:comic"},
					AIBrief:       "漫画：先确定角色卡与分镜脚本，再逐格写文案并生成/回传图片；每格画面描述清晰、人物一致，台词简短。",
					Status:        StatusAvailable, Version: "1",
				}),
			},
		},
		{
			Key:           "xhs",
			Label:         "小红书",
			ShortLabel:    "红",
			Tone:          "danger",
			Status:        StatusAvailable,
			Order:         20,
			DefaultFormat: "image_note",
			Primary:       true,
			Experimental:  false,
			LoginMode:     "browser_session",
			Capabilities: PlatformCaps{
				Publish: true, DraftWrite: true, Collect: true, Metrics: true, AutoCollect: true, Video: false,
			},
			RulePackKey:          "xhs",
			DirectSubmitPolicy:   "forbidden",
			ExternalKeyPrefix:    "xhs_user_id:",
			SupportsBenchmark:    true,
			SupportsCommentInbox: true,
			Channels: []ChannelSpec{
				{Channel: "api", Supported: false, Requires: []string{}, Why: "网页无官方发布接口，仅桌面填写", DefaultOn: false, AdapterVersion: ""},
				{Channel: "desktop", Supported: true, Requires: []string{"desktop_online", "account_login", "adapter_calibrated"}, Why: "网页无官方发布接口，只填不点", DefaultOn: true, AdapterVersion: "xhs-fill-v1"},
				{Channel: "manual", Supported: true, Requires: []string{}, Why: "人工复制发布包", DefaultOn: true, AdapterVersion: "manual-v1"},
			},
			MetricsSchema: standardMetricsSchema(),
			Version:       "1",
			Formats: []FormatDef{
				mkFormat(FormatDef{
					Key: "image_note", Label: "图文笔记", Family: FamilyNote,
					Workflow: WorkflowShortnote, Editor: EditorSimple, PublishChannel: ChannelXhsPack,
					Checks: []string{"xhs_note"}, Templates: true, Import: false,
					Media:         imageMedia(1, 18),
					DeriveTargets: []string{"wechat_mp:long_article", "toutiao:long_article", "toutiao:micro_post", "wechat_channels:short_video"},
					AIBrief:       "小红书图文笔记：多图 + 短文；标题抓人但不夸张，正文口语化、短句分行，开头给钩子、结尾给行动建议；可带话题标签，配图另行准备。",
					Status:        StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "list_note", Label: "清单/合集笔记", Family: FamilyNote,
					Workflow: WorkflowShortnote, Editor: EditorSimple, PublishChannel: ChannelXhsPack,
					Checks: []string{"xhs_note"}, Templates: true, Import: false,
					Media:   imageMedia(1, 18),
					AIBrief: "清单/合集笔记：大纲按「钩子导语 → 编号清单项（每项一句结论加一句理由）→ 收尾行动建议」组织；条目并列、可直接照做，语言口语化。",
					Status:  StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "card_post", Label: "图文卡片", Family: FamilyCard,
					Workflow: WorkflowCard, Editor: EditorCard, PublishChannel: ChannelXhsPack,
					Checks: []string{"card_post"}, Templates: true, Import: false,
					Media:   imageMedia(1, 0),
					AIBrief: "图文卡片：大纲即卡片清单，每项是一张卡片；小标题是卡片标题（8 字以内），本段要点是卡片正文（两三行以内、可直接照做或收藏）；确认大纲后逐卡生成配图。",
					Status:  StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "script", Label: "口播脚本", Family: FamilyScript,
					Workflow: WorkflowScript, Editor: EditorScript, PublishChannel: ChannelXhsPack,
					Checks: []string{"script"}, Templates: true, Import: false,
					Media:   MediaDef{},
					AIBrief: "口播脚本：大纲按镜头组织，每段是一个镜头，小标题用「镜1：场景」格式；每段正文先写口播词，再用【画面】一行标注画面提示。产出物是脚本文档，不生成视频。",
					Status:  StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "comic", Label: "漫画", Family: FamilyComic,
					Workflow: WorkflowComic, Editor: EditorComic, PublishChannel: ChannelXhsPack,
					Checks: []string{"comic"}, Templates: true, Import: false,
					Media:         imageMedia(1, 0),
					DeriveTargets: []string{"wechat_mp:comic"},
					AIBrief:       "漫画：先确定角色卡与分镜脚本，再逐格写文案并生成/回传图片；每格画面描述清晰、人物一致，台词简短。",
					Status:        StatusAvailable, Version: "1",
				}),
			},
		},
		{
			Key:           "toutiao",
			Label:         "今日头条",
			ShortLabel:    "头",
			Tone:          "ink",
			Status:        StatusAvailable,
			Order:         30,
			DefaultFormat: "long_article",
			Primary:       false,
			Experimental:  true,
			LoginMode:     "browser_session",
			Capabilities: PlatformCaps{
				Publish: true, DraftWrite: true,
			},
			RulePackKey:          "toutiao",
			DirectSubmitPolicy:   "forbidden",
			ExternalKeyPrefix:    "toutiao_user_id:",
			SupportsBenchmark:    false,
			SupportsCommentInbox: false,
			Channels: []ChannelSpec{
				{Channel: "api", Supported: false, Requires: []string{}, Why: "网页无官方发布接口，仅桌面填写", DefaultOn: false, AdapterVersion: ""},
				{Channel: "desktop", Supported: true, Requires: []string{"desktop_online", "account_login"}, Why: "网页无官方发布接口，只填不点", DefaultOn: true, AdapterVersion: "toutiao-fill-v1"},
				{Channel: "manual", Supported: true, Requires: []string{}, Why: "人工复制发布包", DefaultOn: true, AdapterVersion: "manual-v1"},
			},
			MetricsSchema: standardMetricsSchema(),
			Version:       "1",
			Formats: []FormatDef{
				mkFormat(FormatDef{
					Key: "long_article", Label: "文章", Family: FamilyArticle,
					Workflow: WorkflowLongform, Editor: EditorFull, PublishChannel: ChannelToutiaoPack,
					Checks: []string{"toutiao_article"}, Templates: true, Import: false,
					Media:         imageMedia(0, 0),
					DeriveTargets: []string{"wechat_mp:long_article", "xhs:image_note"},
					AIBrief:       "今日头条文章：围绕一个明确主题展开，开头尽早给出核心信息，正文按段落和小标题组织论述；不要套用公众号摘要、作者栏或封面规则。",
					Status:        StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "micro_post", Label: "微头条", Family: FamilyDynamic,
					Workflow: WorkflowDynamic, Editor: EditorSimple, PublishChannel: ChannelToutiaoPack,
					Checks: []string{"toutiao_micro"}, Templates: true, Import: false,
					Media:   imageMedia(0, 9),
					AIBrief: "微头条：用一个清晰观点串起 1 到 3 个短段落；先写本人观察或结论，再补事实和理由；不扩写成长文章，不编造经历。",
					Status:  StatusAvailable, Version: "1",
				}),
			},
		},
		{
			Key:           "wechat_channels",
			Label:         "微信视频号",
			ShortLabel:    "视",
			Tone:          "accent",
			Status:        StatusAvailable,
			Order:         40,
			DefaultFormat: "short_video",
			Primary:       false,
			Experimental:  false,
			LoginMode:     "browser_session",
			Capabilities: PlatformCaps{
				Publish: true, DraftWrite: true, Collect: true, Metrics: true, AutoCollect: false, Video: true,
			},
			RulePackKey:          "wechat_channels",
			DirectSubmitPolicy:   "forbidden",
			ExternalKeyPrefix:    "wechat_channels_finder:",
			SupportsBenchmark:    false,
			SupportsCommentInbox: false,
			Channels: []ChannelSpec{
				{Channel: "api", Supported: false, Requires: []string{}, Why: "视频号无个人通用官方发布 OpenAPI，仅桌面填表存草稿", DefaultOn: false, AdapterVersion: ""},
				{Channel: "desktop", Supported: true, Requires: []string{"desktop_online", "account_login"}, Why: "桌面浏览器会话填写并优先存草稿，人工点发表", DefaultOn: true, AdapterVersion: "channels-fill-v1"},
				{Channel: "manual", Supported: true, Requires: []string{}, Why: "人工复制发布包", DefaultOn: true, AdapterVersion: "manual-v1"},
			},
			MetricsSchema: standardMetricsSchema(),
			Version:       "1",
			Formats: []FormatDef{
				mkFormat(FormatDef{
					Key: "long_video", Label: "视频（正片）", Family: FamilyVideo,
					Workflow: WorkflowVideo, Editor: EditorVideo, PublishChannel: ChannelChannelsDraft,
					Checks: []string{"video_channels"}, Templates: false, Import: false,
					Media:   videoMedia(0, []string{"9:16", "16:9"}, []string{"3:4", "16:9"}, 6, 16),
					AIBrief: "视频号正片：竖屏或横屏视频脚本，前 3 秒给钩子，正文按「开场—展开—收束」组织；短标题 6–16 字，封面按 3:4 或 16:9 单独准备。",
					Status:  StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "short_video", Label: "短视频", Family: FamilyVideo,
					Workflow: WorkflowVideo, Editor: EditorVideo, PublishChannel: ChannelChannelsDraft,
					Checks: []string{"video_channels"}, Templates: false, Import: false,
					Media:         videoMedia(0, []string{"9:16"}, []string{"3:4", "16:9"}, 6, 16),
					DeriveTargets: []string{"bilibili:dynamic_post", "youtube:community_post", "toutiao:micro_post", "xhs:image_note"},
					AIBrief:       "视频号短视频：单点价值、节奏紧凑，前 2 秒给冲突或结论；短标题 6–16 字，竖屏 9:16。",
					Status:        StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "image_note", Label: "图文", Family: FamilyNote,
					Workflow: WorkflowShortnote, Editor: EditorSimple, PublishChannel: ChannelChannelsDraft,
					Checks: []string{"channels_note"}, Templates: false, Import: false,
					Media:   imageMedia(1, 9),
					AIBrief: "视频号图文：短图文配多张图片，标题直接点明主题，正文口语化、短句分行，开头给结论或看点；图片另行准备，可挂公众号文章扩展链接。",
					Status:  StatusPlanned, Version: "0",
				}),
			},
		},
		{
			Key:           "bilibili",
			Label:         "哔哩哔哩",
			ShortLabel:    "哔",
			Tone:          "accent",
			Status:        StatusAvailable,
			Order:         50,
			DefaultFormat: "long_video",
			Primary:       false,
			Experimental:  false,
			LoginMode:     "browser_session",
			Capabilities: PlatformCaps{
				Publish: true, DraftWrite: true, Collect: true, Metrics: true, AutoCollect: false, Video: true,
			},
			RulePackKey:          "bilibili",
			DirectSubmitPolicy:   "forbidden",
			ExternalKeyPrefix:    "bilibili_mid:",
			SupportsBenchmark:    true,
			SupportsCommentInbox: false,
			Channels: []ChannelSpec{
				{Channel: "api", Supported: false, Requires: []string{}, Why: "个人通用官方 API 不可用，桌面浏览器会话填表存草稿", DefaultOn: false, AdapterVersion: ""},
				{Channel: "desktop", Supported: true, Requires: []string{"desktop_online", "account_login"}, Why: "桌面 RulePack 填表只存草稿，不代点投稿", DefaultOn: true, AdapterVersion: "bilibili-fill-v1"},
				{Channel: "manual", Supported: true, Requires: []string{}, Why: "人工复制发布包", DefaultOn: true, AdapterVersion: "manual-v1"},
			},
			MetricsSchema: standardMetricsSchema(),
			Version:       "1",
			Formats: []FormatDef{
				mkFormat(FormatDef{
					Key: "long_video", Label: "正片视频", Family: FamilyVideo,
					Workflow: WorkflowVideo, Editor: EditorVideo, PublishChannel: ChannelBilibiliDraft,
					Checks: []string{"video_bilibili"}, Templates: false, Import: false,
					Media:         videoMedia(0, []string{"16:9"}, []string{"16:9"}, 0, 0),
					DeriveTargets: []string{"wechat_channels:short_video", "youtube:short_video", "wechat_mp:long_article", "xhs:image_note", "youtube:community_post", "toutiao:micro_post", "youtube:long_video"},
					AIBrief:       "B站正片视频：围绕主题做完整叙事，开头交代看点，分段递进，结尾给总结或下期钩子；需分区、标签与自制/转载信息。",
					Status:        StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "short_video", Label: "短视频", Family: FamilyVideo,
					Workflow: WorkflowVideo, Editor: EditorVideo, PublishChannel: ChannelBilibiliDraft,
					Checks: []string{"video_bilibili"}, Templates: false, Import: false,
					Media:         videoMedia(0, []string{"9:16"}, []string{}, 0, 0),
					DeriveTargets: []string{"youtube:community_post", "toutiao:micro_post"},
					AIBrief:       "B站短视频：单点、快节奏，竖屏优先；标题与封面需明确卖点。",
					Status:        StatusAvailable, Version: "1",
				}),
				mkFormat(FormatDef{
					Key: "dynamic_post", Label: "动态", Family: FamilyDynamic,
					Workflow: WorkflowDynamic, Editor: EditorSimple, PublishChannel: ChannelBilibiliDraft,
					Checks: []string{"bilibili_dynamic"}, Templates: false, Import: false,
					Media:   imageMedia(0, 9),
					AIBrief: "B站动态：短文本 + 最多 9 图，口语化、信息直接，可带话题。",
					Status:  StatusPlanned, Version: "0",
				}),
				mkFormat(FormatDef{
					Key: "column_article", Label: "专栏", Family: FamilyArticle,
					Workflow: WorkflowLongform, Editor: EditorFull, PublishChannel: ChannelBilibiliDraft,
					Checks: []string{"bilibili_column"}, Templates: true, Import: false,
					Media:         imageMedia(0, 0),
					DeriveTargets: []string{"youtube:long_video"},
					AIBrief:       "B站专栏：结构清晰的长文，标题与摘要明确，正文用小标题分段，适配专栏编辑器与封面字段。",
					Status:        StatusPlanned, Version: "0",
				}),
			},
		},
		{
			Key:           "youtube",
			Label:         "YouTube",
			ShortLabel:    "管",
			Tone:          "accent",
			Status:        StatusPlanned,
			Order:         60,
			DefaultFormat: "long_video",
			Primary:       false,
			Experimental:  false,
			LoginMode:     "oauth_video",
			Capabilities: PlatformCaps{
				Video: true,
			},
			RulePackKey:          "youtube",
			DirectSubmitPolicy:   "private_draft_only",
			ExternalKeyPrefix:    "youtube_channel:",
			SupportsBenchmark:    false,
			SupportsCommentInbox: false,
			Channels:             plannedChannels(),
			MetricsSchema:        standardMetricsSchema(),
			Version:              "0",
			Formats: []FormatDef{
				mkFormat(FormatDef{
					Key: "long_video", Label: "长视频", Family: FamilyVideo,
					Workflow: WorkflowVideo, Editor: EditorVideo, PublishChannel: ChannelYoutubePrivate,
					Checks: []string{"video_youtube"}, Templates: false, Import: false,
					Media:         videoMedia(0, []string{"16:9"}, []string{"16:9"}, 0, 0),
					DeriveTargets: []string{"wechat_mp:long_article", "xhs:image_note", "bilibili:column_article", "bilibili:dynamic_post", "toutiao:micro_post"},
					AIBrief:       "YouTube 长视频：开头 30 秒说明收益与结构，章节清晰，适合加 Chapters 与字幕；标题与缩略图单独准备。",
					Status:        StatusPlanned, Version: "0",
				}),
				mkFormat(FormatDef{
					Key: "short_video", Label: "Shorts", Family: FamilyVideo,
					Workflow: WorkflowVideo, Editor: EditorVideo, PublishChannel: ChannelYoutubePrivate,
					Checks: []string{"youtube_short"}, Templates: false, Import: false,
					Media:         videoMedia(180, []string{"9:16", "1:1"}, []string{}, 0, 0),
					DeriveTargets: []string{"bilibili:dynamic_post", "toutiao:micro_post"},
					AIBrief:       "YouTube Shorts：≤180 秒、竖屏或方形，单点价值，前 2 秒抓注意力。",
					Status:        StatusPlanned, Version: "0",
				}),
				mkFormat(FormatDef{
					Key: "community_post", Label: "社区帖子", Family: FamilyDynamic,
					Workflow: WorkflowDynamic, Editor: EditorSimple, PublishChannel: ChannelYoutubePrivate,
					Checks: []string{"youtube_community"}, Templates: false, Import: false,
					Media:   imageMedia(0, 0),
					AIBrief: "YouTube 社区帖子：短文本配图片或投票，口语化、信息直接，先给结论或提问，结尾引导评论；不写成长视频脚本。",
					Status:  StatusPlanned, Version: "0",
				}),
			},
		},
	}
}
