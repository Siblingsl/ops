package app

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"

	"ops/internal/platformfmt"
)

// C-06 UC-06-3：Bilibili 稿件发布校验（纯函数，不写库、不调平台接口）。
//
// 边界说明：
//   - 四形态（long_video / short_video / dynamic_post / column_article）在 platformfmt
//     注册表中当前为 planned；本文件只按注册表 Def 查询形态是否存在（含 planned），
//     不把 planned 改成 available，也不据此开放发布通道。开放平台发布属于后续决策。
//   - 校验不做 WBI 逆向、不抓私域接口；桌面端只填表存草稿，遇验证码交人工（见 desktop RulePack）。

// Bilibili 形态常量，与 platformfmt 注册表 bilibili 条目保持一致。
const (
	BilibiliFormatLongVideo     = "long_video"
	BilibiliFormatShortVideo    = "short_video"
	BilibiliFormatDynamicPost    = "dynamic_post"
	BilibiliFormatColumnArticle  = "column_article"
)

// BilibiliManifestInput 是提交给校验的稿件字段（ manifest 快照的 B站子集）。
type BilibiliManifestInput struct {
	Title       string
	Description string
	Tags        []string
	TID         string // 分区 tid（一级/二级分区编码）
	Copyright   string // "1" 自制 / "2" 转载
	SourceURL   string // 转载来源 URL（copyright=2 时必填）
	CoverRatio  string
	DynamicText string
	ImageCount  int
	// LongDescPartition 标识动漫/游戏等支持长简介的分区；简介上限放宽到 2000 字。
	LongDescPartition bool
}

// BilibiliIssue 是单条校验问题。
type BilibiliIssue struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// BilibiliValidation 是校验结果。
type BilibiliValidation struct {
	OK          bool            `json:"ok"`
	Format      string          `json:"format"`
	KnownFormat bool            `json:"known_format"`
	Issues      []BilibiliIssue `json:"issues"`
}

func bilibiliValidSourceURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return false
	}
	return u.Hostname() != ""
}

func bilibiliIsVideoFormat(format string) bool {
	return format == BilibiliFormatLongVideo || format == BilibiliFormatShortVideo
}

// ValidateBilibiliManifest 按形态校验 B站稿件字段；返回问题列表，空列表即通过。
func ValidateBilibiliManifest(format string, in BilibiliManifestInput) BilibiliValidation {
	v := BilibiliValidation{Format: format, Issues: []BilibiliIssue{}}

	def, known := platformfmt.Def("bilibili", format)
	v.KnownFormat = known
	if !known {
		v.Issues = append(v.Issues, BilibiliIssue{Field: "format", Message: "未知 Bilibili 形态"})
		v.OK = false
		return v
	}
	_ = def

	add := func(field, message string) {
		v.Issues = append(v.Issues, BilibiliIssue{Field: field, Message: message})
	}

	title := strings.TrimSpace(in.Title)
	description := strings.TrimSpace(in.Description)
	tags := cleanBilibiliTags(in.Tags)
	copyright := strings.TrimSpace(in.Copyright)
	tid := strings.TrimSpace(in.TID)

	// 标题长度（docs/44 §4.2 ③）：视频 ≤80 字；专栏 ≤40 字；动态正文 ≤1000 字。
	switch format {
	case BilibiliFormatColumnArticle:
		if title == "" {
			add("title", "专栏标题不能为空")
		} else if runeLen(title) > 40 {
			add("title", "专栏标题最长 40 字")
		}
	case BilibiliFormatDynamicPost:
		dynamicText := strings.TrimSpace(in.DynamicText)
		if dynamicText == "" {
			add("dynamic_text", "动态文案不能为空")
		} else if runeLen(dynamicText) > 1000 {
			add("dynamic_text", "动态文案最长 1000 字")
		}
	default:
		if title == "" {
			add("title", "稿件标题不能为空")
		} else if runeLen(title) > 80 {
			add("title", "稿件标题最长 80 字")
		}
	}

	// 简介长度：常规分区 250 字；长简介分区放宽到 2000 字；动态 ≤1000；专栏 ≤2000。
	descMax := 250
	switch format {
	case BilibiliFormatDynamicPost:
		descMax = 1000
	case BilibiliFormatColumnArticle:
		descMax = 2000
	default:
		if in.LongDescPartition {
			descMax = 2000
		}
	}
	if description != "" && runeLen(description) > descMax {
		add("description", "简介超出该分区字数上限")
	}

	// 标签：1–10 个（视频/动态/专栏一致）。
	if len(tags) < 1 {
		add("tags", "至少填写 1 个标签")
	} else if len(tags) > 10 {
		add("tags", "标签最多 10 个")
	}

	// 自制/转载：视频形态必填；转载必须填来源 URL。
	if bilibiliIsVideoFormat(format) {
		if copyright == "" {
			add("copyright", "请选择自制或转载")
		} else if copyright != "1" && copyright != "2" {
			add("copyright", "自制/转载标志必须为 1（自制）或 2（转载）")
		} else if copyright == "2" && !bilibiliValidSourceURL(in.SourceURL) {
			add("source_url", "转载稿件必须填写合法的来源 URL（http/https）")
		}
	} else if copyright != "" && copyright != "1" && copyright != "2" {
		add("copyright", "自制/转载标志必须为 1（自制）或 2（转载）")
	}

	// 分区：视频形态必填；动态/专栏可选。
	if bilibiliIsVideoFormat(format) && tid == "" {
		add("tid", "请选择投稿分区")
	}

	// 封面比例：长视频 16:9；短视频 9:16；动态/专栏不强制封面比例。
	switch format {
	case BilibiliFormatLongVideo:
		if in.CoverRatio != "" && in.CoverRatio != "16:9" {
			add("cover_ratio", "长视频封面比例须为 16:9")
		}
	case BilibiliFormatShortVideo:
		if in.CoverRatio != "" && in.CoverRatio != "9:16" {
			add("cover_ratio", "短视频封面比例须为 9:16")
		}
	}

	// 动态图片：最多 9 张。
	if format == BilibiliFormatDynamicPost && in.ImageCount > 9 {
		add("image_count", "动态配图最多 9 张")
	}

	v.OK = len(v.Issues) == 0
	return v
}

func cleanBilibiliTags(tags []string) []string {
	out := make([]string, 0, len(tags))
	seen := map[string]struct{}{}
	for _, tag := range tags {
		trimmed := strings.TrimSpace(tag)
		if trimmed == "" {
			continue
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

// bilibiliValidateHandler 校验 B站稿件快照；editor 及以上可写，工作区随会话身份隔离。
// 当前未在 server.go 注册（共享文件独占）；路由接线见 registerBilibiliRoutes。
func (s *Server) bilibiliValidateHandler(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var payload struct {
		Format            string `json:"format"`
		Title             string `json:"title"`
		Description       string `json:"description"`
		Tags              []string `json:"tags"`
		TID               string `json:"tid"`
		Copyright         string `json:"copyright"`
		SourceURL         string `json:"source_url"`
		CoverRatio        string `json:"cover_ratio"`
		DynamicText       string `json:"dynamic_text"`
		ImageCount        int    `json:"image_count"`
		LongDescPartition bool   `json:"long_desc_partition"`
	}
	if err := decode(r, &payload); err != nil {
		return err
	}
	result := ValidateBilibiliManifest(payload.Format, BilibiliManifestInput{
		Title:             payload.Title,
		Description:       payload.Description,
		Tags:              payload.Tags,
		TID:               payload.TID,
		Copyright:         payload.Copyright,
		SourceURL:         payload.SourceURL,
		CoverRatio:        payload.CoverRatio,
		DynamicText:       payload.DynamicText,
		ImageCount:        payload.ImageCount,
		LongDescPartition: payload.LongDescPartition,
	})
	if !result.OK {
		return apiErr(422, "validation_failed", "Bilibili 稿件校验未通过").With(map[string]any{"validation": result})
	}
	writeJSON(w, http.StatusOK, result)
	return nil
}

// registerBilibiliRoutes 供 UINT 接线：在认证 + editor 组内挂接 Bilibili 校验端点。
// 路由名不含 draft/batch/bulk/all/schedule/cron/publish-all/submit-all/freepublish/mass/send 等禁词。
// 当前未挂入 buildRouter（server.go 为共享独占文件），运行期不产生新路由。
func registerBilibiliRoutes(r chi.Router, s *Server) {
	r.Post("/works/{id}/bilibili/validate", s.h(s.bilibiliValidateHandler))
}
