package app

import (
	"os"
	"strings"

	"ops/internal/platformfmt"
)

// D-232：新建作品形态解析（规格 §4.4）。
// 优先级：平台校验 → 回滚锁总闸 → 模板校验（前置）→ 来源优先 → 模板隐含 → 显式请求 → 偏好/默认回退。

// accountFormatLocked 仅进程启动时读取一次 OPS_ACCOUNT_FORMAT_LOCK，避免运行期切换导致锁语义漂移。
var accountFormatLocked = strings.TrimSpace(os.Getenv("OPS_ACCOUNT_FORMAT_LOCK")) == "1"

type creationFormatInput struct {
	Account          *Account
	Requested        string // 用户显式选择或 AI 建议（注册表校验前的原值）
	TemplatePlatform string // 由 template_id 解析出的模板所属平台（内置或表记录；legacy 通用为 ""）
	TemplateFormat   string // 由 template_id 解析出的模板形态（服务端查询，不信任前端）
	SourceFormat     string // 派生/导入/选题/推荐/槽位等来源的作品形态
	SourcePlatform   string // 来源平台（仅用于派生校验与审计，不参与解析分支）
}

// isLegacyPlatform 返回是否属于改造前的 legacy 三平台（D-232）。
func isLegacyPlatform(platform string) bool {
	switch platform {
	case "wechat_mp", "xhs", "toutiao":
		return true
	default:
		return false
	}
}

// templateMatchesPlatform 是模板与平台匹配的唯一规则（规格 §4.5、拆分文档 §2.4-D）：
// 通用模板（platform=""）仅对 legacy 三平台同 key 形态生效；平台模板须同平台且形态合法。
// 禁止直接写 Valid(t.Platform, t.ContentFormat)：空平台恒为 false，会把全部 legacy 通用模板判死。
func templateMatchesPlatform(t *CreationTemplate, platform string) bool {
	if t == nil {
		return false
	}
	if strings.TrimSpace(t.Platform) == "" {
		return isLegacyPlatform(platform) && platformfmt.Valid(platform, t.ContentFormat)
	}
	return t.Platform == platform && platformfmt.Valid(platform, t.ContentFormat)
}

func tplPlatform(tpl *CreationTemplate) string {
	if tpl == nil {
		return ""
	}
	return strings.TrimSpace(tpl.Platform)
}

func tplFormat(tpl *CreationTemplate) string {
	if tpl == nil {
		return ""
	}
	return strings.TrimSpace(tpl.ContentFormat)
}

func creationFormatFieldErr(field, msg string) error {
	return validationFields(msg, map[string]string{field: msg})
}

func creationFormatFamily(platform, format string) string {
	family, _ := platformfmt.Family(platform, format)
	return family
}

// resolveCreationFormat 是全部新建作品入口的共享解析规则（规格 §4.4）。
func resolveCreationFormat(in creationFormatInput) (format, family string, err error) {
	if in.Account == nil || !platformfmt.ValidPlatform(in.Account.Platform) {
		return "", "", creationFormatFieldErr("platform", "该平台暂不可用")
	}
	a := in.Account
	platform := a.Platform
	requested := strings.TrimSpace(in.Requested)
	source := strings.TrimSpace(in.SourceFormat)
	templatePlatform := strings.TrimSpace(in.TemplatePlatform)
	templateFormat := strings.TrimSpace(in.TemplateFormat)

	// 1b. 回滚锁总闸：必须早于来源/模板/显式请求，否则会被后续提前返回绕过。
	if accountFormatLocked {
		def := strings.TrimSpace(a.ContentFormat)
		if !platformfmt.Valid(platform, def) {
			return "", "", creationFormatFieldErr("content_format", "请选择作品形态")
		}
		if (source != "" && source != def) ||
			(templateFormat != "" && templateFormat != def) ||
			(requested != "" && requested != def) {
			return "", "", creationFormatFieldErr("content_format", "该平台的新作品必须使用账号当前类型")
		}
		return def, creationFormatFamily(platform, def), nil
	}

	// 2. 模板校验前置：模板存在时先校验平台/形态与冲突，不返回值。
	if templateFormat != "" || templatePlatform != "" {
		matched := false
		if templatePlatform == "" {
			matched = isLegacyPlatform(platform) && platformfmt.Valid(platform, templateFormat)
		} else {
			matched = templatePlatform == platform && platformfmt.Valid(platform, templateFormat)
		}
		if !matched {
			return "", "", creationFormatFieldErr("template_id", "模板与平台/形态不匹配")
		}
		if requested != "" && requested != templateFormat {
			return "", "", creationFormatFieldErr("content_format", "作品形态与模板不一致")
		}
		if source != "" && source != templateFormat {
			return "", "", creationFormatFieldErr("content_format", "作品形态与模板不一致")
		}
	}

	// 3. 来源优先。
	if source != "" {
		if !platformfmt.Valid(platform, source) {
			return "", "", creationFormatFieldErr("content_format", "来源内容形态不受该平台支持")
		}
		if requested != "" && requested != source {
			return "", "", creationFormatFieldErr("content_format", "作品形态与来源不一致")
		}
		return source, creationFormatFamily(platform, source), nil
	}

	// 4. 模板隐含。
	if templateFormat != "" {
		return templateFormat, creationFormatFamily(platform, templateFormat), nil
	}

	// 5. 显式请求。
	if requested != "" {
		if !platformfmt.Valid(platform, requested) {
			return "", "", creationFormatFieldErr("content_format", "该平台不支持这种内容形态")
		}
		return requested, creationFormatFamily(platform, requested), nil
	}

	// 6. 账号偏好/默认回退链：preferred_formats[0] → content_format → DefaultFormat。
	if len(a.PreferredFormats) > 0 {
		first := strings.TrimSpace(a.PreferredFormats[0])
		if first != "" && platformfmt.Valid(platform, first) {
			return first, creationFormatFamily(platform, first), nil
		}
	}
	if def := strings.TrimSpace(a.ContentFormat); def != "" && platformfmt.Valid(platform, def) {
		return def, creationFormatFamily(platform, def), nil
	}
	if def, ok := platformfmt.DefaultFormat(platform); ok && platformfmt.Valid(platform, def) {
		return def, creationFormatFamily(platform, def), nil
	}
	return "", "", creationFormatFieldErr("content_format", "请选择作品形态")
}
