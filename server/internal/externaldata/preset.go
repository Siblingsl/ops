// Package externaldata 把千瓜 / 蝉妈妈 / 灰豚（及手动录入）用户自行导出的报表
// （CSV / XLSX / 链接文本；截图复用既有 metric_screenshot 流程，不在本包另起 OCR 链路）
// 统一解析为工作区外部数据事实的中间结构。合规口径见 D-236：不做绕过登录、验证码、反爬的自动抓取。
package externaldata

// 标准字段 key，导入批次的 mapping jsonb 即「标准字段 -> 报表列名」。
const (
	FieldExternalKey = "external_key" // 账号唯一标识 或 作品 ID / 链接
	FieldDisplayName = "display_name" // 账号昵称（账号事实）
	FieldPlatform    = "platform"      // 平台（xhs / douyin / wechat_mp 等）
	FieldCapturedAt  = "captured_at"  // 数据采集时间（账号事实）
	FieldTitle       = "title"        // 作品标题（作品事实）
	FieldPublishAt   = "publish_at"   // 作品发布时间（作品事实）
)

// 报表提供方枚举，与迁移 CHECK 约束一致。
const (
	ProviderQianGua  = "qiangua"
	ProviderChanMaMa = "chanmama"
	ProviderHuiTun   = "huitun"
	ProviderManual   = "manual"
)

// ValidProvider 校验提供方取值。
func ValidProvider(p string) bool {
	switch p {
	case ProviderQianGua, ProviderChanMaMa, ProviderHuiTun, ProviderManual:
		return true
	}
	return false
}

// Preset 描述某提供方常见导出列名到标准字段的别名映射；预览步骤允许用户改映射。
type Preset struct {
	Provider       string
	AccountAliases map[string][]string
	WorkAliases    map[string][]string
}

// presets 汇总三家平台常见导出列名。别名顺序即优先级；匹配时忽略大小写与首尾空白。
var presets = map[string]Preset{
	ProviderQianGua: {
		Provider: ProviderQianGua,
		AccountAliases: map[string][]string{
			FieldExternalKey: {"昵称", "账号昵称", "达人号", "账号号", "主页链接", "账号链接"},
			FieldDisplayName: {"昵称", "账号昵称", "达人昵称", "达人号", "账号号"},
			FieldPlatform:    {"平台", "渠道"},
			FieldCapturedAt:  {"采集时间", "数据时间", "统计时间", "抓取时间"},
		},
		WorkAliases: map[string][]string{
			FieldExternalKey: {"作品链接", "笔记链接", "作品ID", "笔记ID", "作品标题", "笔记标题"},
			FieldTitle:       {"作品标题", "笔记标题", "标题"},
			FieldPlatform:    {"平台", "渠道"},
			FieldPublishAt:   {"发布时间", "发布日期", "发布时间戳"},
		},
	},
	ProviderChanMaMa: {
		Provider: ProviderChanMaMa,
		AccountAliases: map[string][]string{
			FieldExternalKey: {"昵称", "抖音号", "达人昵称", "主页链接", "账号链接"},
			FieldDisplayName: {"昵称", "抖音号", "达人昵称"},
			FieldPlatform:     {"平台", "渠道"},
			FieldCapturedAt:  {"采集时间", "数据时间", "统计时间", "抓取时间"},
		},
		WorkAliases: map[string][]string{
			FieldExternalKey: {"作品链接", "视频链接", "作品ID", "视频ID", "作品标题", "视频标题"},
			FieldTitle:       {"作品标题", "视频标题", "标题"},
			FieldPlatform:    {"平台", "渠道"},
			FieldPublishAt:   {"发布时间", "发布日期", "发布时间戳"},
		},
	},
	ProviderHuiTun: {
		Provider: ProviderHuiTun,
		AccountAliases: map[string][]string{
			FieldExternalKey: {"昵称", "账号昵称", "账号号", "主页链接", "账号链接"},
			FieldDisplayName: {"昵称", "账号昵称", "账号号"},
			FieldPlatform:     {"平台", "渠道"},
			FieldCapturedAt:  {"采集时间", "数据时间", "统计时间", "抓取时间"},
		},
		WorkAliases: map[string][]string{
			FieldExternalKey: {"作品链接", "视频链接", "作品ID", "视频ID", "作品标题", "视频标题"},
			FieldTitle:       {"作品标题", "视频标题", "标题"},
			FieldPlatform:    {"平台", "渠道"},
			FieldPublishAt:   {"发布时间", "发布日期", "发布时间戳"},
		},
	},
	ProviderManual: {
		Provider: ProviderManual,
		AccountAliases: map[string][]string{
			FieldExternalKey: {"账号标识", "账号链接", "主页链接"},
			FieldDisplayName: {"昵称", "账号名称"},
			FieldPlatform:     {"平台"},
			FieldCapturedAt:  {"采集时间", "数据时间"},
		},
		WorkAliases: map[string][]string{
			FieldExternalKey: {"作品链接", "作品ID", "链接"},
			FieldTitle:       {"作品标题", "标题"},
			FieldPlatform:    {"平台"},
			FieldPublishAt:   {"发布时间", "发布日期"},
		},
	},
}

// PresetFor 返回提供方预设；未知提供方返回 nil。
func PresetFor(provider string) *Preset {
	p, ok := presets[provider]
	if !ok {
		return nil
	}
	return &p
}

// DefaultMapping 按预设别名在表头中自动匹配「标准字段 -> 列名」；表头未命中的字段不出现在映射里。
func DefaultMapping(provider string, headers []string) map[string]string {
	preset := PresetFor(provider)
	mapping := map[string]string{}
	if preset == nil {
		return mapping
	}
	normalized := make([]string, len(headers))
	for i, h := range headers {
		normalized[i] = normalizeHeader(h)
	}
	aliases := map[string][]string{}
	for k, v := range preset.AccountAliases {
		aliases[k] = append(aliases[k], v...)
	}
	for k, v := range preset.WorkAliases {
		aliases[k] = append(aliases[k], v...)
	}
	for field, names := range aliases {
		for _, alias := range names {
			want := normalizeHeader(alias)
			for i, h := range normalized {
				if h == want {
					if _, taken := mapping[field]; !taken {
						mapping[field] = headers[i]
					}
					break
				}
			}
			if _, ok := mapping[field]; ok {
				break
			}
		}
	}
	return mapping
}

func normalizeHeader(h string) string {
	out := make([]rune, 0, len(h))
	space := false
	for _, r := range h {
		switch {
		case r == ' ' || r == '\t' || r == '\u3000':
			if !space {
				out = append(out, ' ')
			}
			space = true
		default:
			out = append(out, r)
			space = false
		}
	}
	return string(out)
}
