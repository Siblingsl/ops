package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/domain/compliance"
	"ops/internal/platformfmt"
)

type CheckItem struct {
	ID          uuid.UUID      `json:"id"`
	Category    string         `json:"category"`
	Passed      bool           `json:"passed"`
	MatchedText string         `json:"matched_text"`
	Location    map[string]any `json:"location"`
	Message     string         `json:"message"`
	Detail      string         `json:"detail"`
	Resolution  *string        `json:"resolution"`
	ResolvedAt  *time.Time     `json:"resolved_at"`
	fingerprint string
}

type CheckRun struct {
	ID                       uuid.UUID       `json:"id"`
	Revision                 int             `json:"revision"`
	TargetPlatform           string          `json:"target_platform"`
	FactStatus               string          `json:"fact_status"`
	CompletedAt              *time.Time      `json:"completed_at"`
	CreatedAt                time.Time       `json:"created_at"`
	OpsStandardBasis         json.RawMessage `json:"ops_standard_basis,omitempty"`
	StandardChanged          bool            `json:"standard_changed"`
	Stale                    bool            `json:"stale"`
	MaterialBasisStale       bool            `json:"material_basis_stale"`
	MaterialBasisUnavailable int             `json:"material_basis_unavailable"`
	Items                    []CheckItem     `json:"items"`
	Total                    int             `json:"total"`
	Confirmed                int             `json:"confirmed"`
	Blocking                 int             `json:"blocking"`
}

var allowedResolutions = map[string][]string{
	"sensitive":     {"modified", "kept"},
	"fact":          {"verified", "modified"},
	"ai_disclosure": {"acknowledged"},
	"similarity":    {"acknowledged", "modified"},
	"ad_law":        {"acknowledged", "modified"},
	"stale":         {"verified", "modified"},
	"rewrite":       {"acknowledged", "modified"},
}

var pendingMarker = compliance.PendingMarker

func sentenceAround(text string, idx, n int) string {
	return compliance.SentenceAround(text, idx, n)
}

func fingerprint(category, matched, sentence string) string {
	return compliance.Fingerprint(category, matched, sentence)
}

type textField struct {
	Name      string
	SectionID *uuid.UUID
	Label     string
	Text      string
}

func workFields(w *Work) []textField {
	f := []textField{{Name: "title", Label: "标题", Text: w.Title}}
	if w.Summary != "" {
		f = append(f, textField{Name: "summary", Label: "摘要", Text: w.Summary})
	}
	for i := range w.Sections {
		sec := w.Sections[i]
		label := fmt.Sprintf("第 %d 段", i+1)
		if sec.Heading != "" {
			f = append(f, textField{Name: "heading", SectionID: &w.Sections[i].ID, Label: label + "小标题", Text: sec.Heading})
		}
		f = append(f, textField{Name: "section", SectionID: &w.Sections[i].ID, Label: label, Text: sec.ContentMD})
	}
	for i := range w.Panels {
		p := w.Panels[i]
		label := fmt.Sprintf("第 %d 格", p.Position)
		id := p.ID
		if p.Narration != "" {
			f = append(f, textField{Name: "narration", SectionID: &id, Label: label + "旁白", Text: p.Narration})
		}
		if p.Dialogue != "" {
			f = append(f, textField{Name: "dialogue", SectionID: &id, Label: label + "对白", Text: p.Dialogue})
		}
	}
	return f
}

func loc(f textField) map[string]any {
	m := map[string]any{"field": f.Name, "label": f.Label}
	if f.SectionID != nil {
		m["section_id"] = f.SectionID.String()
	}
	return m
}

func formatItem(rule string, passed bool, msg, detail string, location map[string]any) CheckItem {
	if location == nil {
		location = map[string]any{}
	}
	return CheckItem{Category: "format", Passed: passed, Message: msg, Detail: detail, Location: location, fingerprint: "format|" + rule}
}

func (s *Server) buildRuleItems(ctx context.Context, w *Work, htmlChars, htmlBytes int) ([]CheckItem, error) {
	var items []CheckItem
	add := func(it CheckItem) { items = append(items, it) }
	title := runeLen(w.Title)
	comic := w.ContentFormat == "comic"
	// D-232：按注册表 Def.Checks 分派检查规则集（§4.8），不再按平台/形态硬编码分支；
	// 规则内容与 legacy 13 形态保持逐项等价。
	checks := platformfmt.Checks(w.Platform, w.ContentFormat)
	if len(checks) == 0 {
		if platformfmt.ValidPlatform(w.Platform) {
			return nil, fmt.Errorf("不支持的作品形态：%s/%s", w.Platform, w.ContentFormat)
		}
		return nil, fmt.Errorf("不支持的作品平台：%s", w.Platform)
	}
	wechatTextItems := func() {
		add(formatItem("title", title > 0 && title <= 32, fmt.Sprintf("标题 %d / 32 字", title), "公众号标题不能为空且不超过 32 字", map[string]any{"field": "title"}))
		add(formatItem("summary", runeLen(w.Summary) <= 120, fmt.Sprintf("摘要 %d / 120 字", runeLen(w.Summary)), "摘要不超过 120 字；留空时微信会抓取正文前 54 字", map[string]any{"field": "summary"}))
		add(formatItem("author", runeLen(w.WechatFields.Author) <= 16, fmt.Sprintf("作者 %d / 16 字", runeLen(w.WechatFields.Author)), "", nil))
		add(formatItem("source_url", len(w.WechatFields.SourceURL) <= 1024, "阅读原文链接长度", "不超过 1KB", nil))
		add(formatItem("cover", w.CoverAssetID != nil && len(w.CoverCrops) > 0, "封面与裁剪区域", "需要设置封面，并确认 2.35:1 和 1:1 两个裁剪区域", map[string]any{"field": "cover"}))
		if htmlChars > 0 {
			add(formatItem("html", htmlChars < 20000 && htmlBytes < 1<<20, fmt.Sprintf("排版后 HTML %d / 20000 字符，%.0f KB / 1024 KB", htmlChars, float64(htmlBytes)/1024),
				"超出时请删减内容或减少样式", nil))
		}
	}
	xhsTitleItem := func() {
		add(formatItem("title", title > 0, fmt.Sprintf("标题 %d 字", title), "标题不能为空；字数上限待核实（V-012）", map[string]any{"field": "title"}))
	}
	xhsImagesItem := func() {
		n := len(w.Assets)
		add(formatItem("images", n >= 1 && n <= 18, fmt.Sprintf("图片 %d 张（需要 1–18 张）", n), "小红书图文笔记至少 1 张图片", map[string]any{"field": "images"}))
	}
	for _, key := range checks {
		switch key {
		case "wechat_article":
			// wechat_mp: long_article / qa_article / briefing → 公众号文字作品检查。
			wechatTextItems()
		case "card_post":
			// wechat_mp:card_post、xhs:card_post → 图文卡片检查（图片消息/组图口径不变）。
			switch w.Platform {
			case "wechat_mp":
				add(formatItem("title", title > 0 && title <= 32, fmt.Sprintf("标题 %d / 32 字", title), "公众号标题不能为空且不超过 32 字", map[string]any{"field": "title"}))
			case "xhs":
				xhsTitleItem()
				xhsImagesItem()
			}
		case "comic":
			// wechat_mp:comic、xhs:comic → 漫画检查（分镜/逐格图片在下方统一追加）。
			switch w.Platform {
			case "wechat_mp":
				add(formatItem("title", title > 0 && title <= 32, fmt.Sprintf("标题 %d / 32 字", title), "公众号标题不能为空且不超过 32 字", map[string]any{"field": "title"}))
			case "xhs":
				xhsTitleItem()
			}
		case "script":
			// wechat_mp:script、xhs:script → 文字作品检查（按文字类处理，不生成视频）。
			switch w.Platform {
			case "wechat_mp":
				wechatTextItems()
			case "xhs":
				xhsTitleItem()
				xhsImagesItem()
			}
		case "xhs_note":
			// xhs: image_note / list_note → 小红书笔记检查。
			xhsTitleItem()
			xhsImagesItem()
		case "toutiao_article":
			// toutiao:long_article → 头条长文检查。
			add(formatItem("title", title > 0, fmt.Sprintf("发布标题 %d 字", title), "标题不能为空；平台字数上限待实测（V-025）", map[string]any{"field": "title"}))
			add(formatItem("images", true, fmt.Sprintf("配图 %d 张（可选）", len(w.Assets)), "头条图片数量上限待实测（V-025）；无图不阻止创作", map[string]any{"field": "images"}))
		case "toutiao_micro":
			// toutiao:micro_post → 微头条检查。
			add(formatItem("title", title > 0, fmt.Sprintf("内部名称 %d 字", title), "仅系统内识别和检索，不会作为微头条发布标题导出", map[string]any{"field": "title"}))
			add(formatItem("images", true, fmt.Sprintf("配图 %d 张（可选）", len(w.Assets)), "头条图片数量上限待实测（V-025）；无图不阻止创作", map[string]any{"field": "images"}))
		case "video_channels":
			// 视频号短视频/正片（TP-Q03 真机验收补齐）：短标题 + 描述 + 成片与双封面规格。
			add(formatItem("title", title >= 6 && title <= 16, fmt.Sprintf("短标题 %d / 16 字", title), "视频号短标题需为 6–16 字", map[string]any{"field": "title"}))
			var bodyText strings.Builder
			for _, sec := range w.Sections {
				if text := strings.TrimSpace(sec.ContentMD); text != "" {
					bodyText.WriteString(text)
					bodyText.WriteString("\n")
				}
			}
			bodyLen := runeLen(strings.TrimSpace(bodyText.String()))
			add(formatItem("body", bodyLen > 0 && bodyLen <= 1000, fmt.Sprintf("视频描述 %d / 1000 字", bodyLen), "视频描述需非空且不超过 1000 字", map[string]any{"field": "body_text"}))
			mediaOK := map[string]bool{}
			rows, qerr := s.db.Query(ctx, `SELECT role FROM work_media_asset
				WHERE work_id=$1 AND workspace_id=$2
				  AND role IN ('primary_video', 'cover_portrait', 'cover_landscape')
				  AND COALESCE((spec_check->>'passed')::boolean, false)`, w.ID, ident(ctx).WorkspaceID)
			if qerr != nil {
				return nil, qerr
			}
			for rows.Next() {
				var role string
				if serr := rows.Scan(&role); serr != nil {
					rows.Close()
					return nil, serr
				}
				mediaOK[role] = true
			}
			if serr := rows.Err(); serr != nil {
				rows.Close()
				return nil, serr
			}
			rows.Close()
			add(formatItem("primary_video", mediaOK["primary_video"], "成片视频与规格预检", "需先登记本机成片视频并通过规格预检", map[string]any{"field": "media_assets.primary_video"}))
			add(formatItem("cover_portrait", mediaOK["cover_portrait"], "3:4 竖版封面", "需登记 3:4 竖版封面并通过规格预检", map[string]any{"field": "media_assets.cover_portrait"}))
			add(formatItem("cover_landscape", mediaOK["cover_landscape"], "16:9 横版封面", "需登记 16:9 横版封面并通过规格预检", map[string]any{"field": "media_assets.cover_landscape"}))
		default:
			return nil, fmt.Errorf("当前作品形态的检查规则尚未实现：%s", key)
		}
	}
	oversize := 0
	for _, a := range w.Assets {
		if a.Bytes > maxStoredBytes {
			oversize++
		}
	}
	// 没有图片时不生成这条检查：否则「图片 0 张，均不超过 1MB」会与「需要 1–18 张」并列，
	// 一条通过一条失败，读者无法判断到底该看哪条。
	if len(w.Assets) > 0 {
		message, detail := fmt.Sprintf("图片 %d 张，均不超过 1MB", len(w.Assets)), ""
		if w.Platform == "toutiao" {
			message = fmt.Sprintf("图片 %d 张，符合系统上传限制", len(w.Assets))
			detail = "这是系统存储限制，不代表头条平台图片大小上限；平台规则待实测（V-025）"
		}
		add(formatItem("image_size", oversize == 0, message, detail, nil))
	}
	if comic {
		missingImg, missingText := 0, 0
		for _, p := range w.Panels {
			if p.AssetID == nil {
				missingImg++
			}
			if strings.TrimSpace(p.Narration) == "" && strings.TrimSpace(p.Dialogue) == "" {
				missingText++
			}
		}
		maxImg := 20
		if w.Platform == "xhs" {
			maxImg = 18
		}
		n := len(w.Panels) - missingImg
		add(formatItem("panels", len(w.Panels) >= 2 && missingText == 0, fmt.Sprintf("分镜 %d 格，%d 格无旁白/对白", len(w.Panels), missingText), "请先确认分镜并补齐逐格文案", map[string]any{"field": "panels"}))
		add(formatItem("panel_images", missingImg == 0 && n >= 1 && n <= maxImg, fmt.Sprintf("回传图片 %d / %d 格（上限 %d）", n, len(w.Panels), maxImg), "每一格都需要回传图片后才能发布", map[string]any{"field": "images"}))
	} else {
		empty := 0
		for _, sec := range w.Sections {
			if strings.TrimSpace(sec.ContentMD) == "" {
				empty++
			}
		}
		// NW-D3：0 段时给专门的项并带 sections 深链，让用户能点回正文。
		if len(w.Sections) == 0 {
			it := formatItem("sections", false, "还没有正文，先确认大纲并起草", "大纲确认后，按大纲逐段起草；这里不会替你写正文", map[string]any{"field": "sections"})
			add(it)
		} else {
			add(formatItem("sections", empty == 0, fmt.Sprintf("正文 %d 段，%d 段为空", len(w.Sections), empty), "每一段都需要有内容，空段可以删除", map[string]any{"field": "sections"}))
		}
	}
	for _, f := range workFields(w) {
		for _, mm := range pendingMarker.FindAllStringIndex(f.Text, -1) {
			add(formatItem("pending|"+f.Label+"|"+f.Text[mm[0]:mm[1]], false, "残留待核实标记："+f.Text[mm[0]:mm[1]],
				"请补充真实信息或删除这句话", loc(f)))
			items[len(items)-1].MatchedText = f.Text[mm[0]:mm[1]]
		}
	}

	// 敏感词：基础词库 + 自定义词库 + 账号禁用词（Aho-Corasick 级别的规模用逐词查找即可）。
	words, err := s.checkWords(ctx, w.AccountID)
	if err != nil {
		return nil, err
	}
	hits := 0
	for _, f := range workFields(w) {
		for _, wd := range words {
			if wd.w == "" {
				continue
			}
			off := 0
			for hits < 60 {
				i := strings.Index(f.Text[off:], wd.w)
				if i < 0 {
					break
				}
				i += off
				sent := sentenceAround(f.Text, i, len(wd.w))
				items = append(items, CheckItem{Category: "sensitive", MatchedText: wd.w, Location: loc(f),
					Message: fmt.Sprintf("「%s」命中%s", wd.w, sourceLabel[wd.source]), Detail: sent, fingerprint: fingerprint("sensitive", wd.w, sent)})
				hits++
				off = i + len(wd.w)
			}
		}
	}
	disclosure := "发布时在公众号文末或后台声明内容使用了 AI 辅助"
	if w.Platform == "xhs" {
		disclosure = "发布时在「笔记内容声明」中勾选「笔记含 AI 合成内容」"
	} else if w.Platform == "toutiao" {
		disclosure = "发布前查看头条发布页当前的 AI 内容声明选项，并按真实创作情况处理；具体位置与规则待实测（V-029）"
	}
	items = append(items, CheckItem{Category: "ai_disclosure", Message: "AI 声明", Detail: disclosure, Location: map[string]any{}, fingerprint: "ai_disclosure|" + w.Platform})

	// FR-M9-07 广告法极限词（提示项，需确认）
	adHits := 0
	for _, f := range workFields(w) {
		for _, wd := range adWords {
			if adHits >= 20 {
				break
			}
			off := 0
			for adHits < 20 {
				i := strings.Index(f.Text[off:], wd)
				if i < 0 {
					break
				}
				i += off
				sent := sentenceAround(f.Text, i, len(wd))
				items = append(items, CheckItem{Category: "ad_law", MatchedText: wd, Location: loc(f),
					Message: fmt.Sprintf("广告法极限词「%s」", wd), Detail: "建议改为可核实的表述，或删去绝对化用词。原文：" + sent,
					fingerprint: fingerprint("ad_law", wd, sent)})
				adHits++
				off = i + len([]byte(wd))
			}
		}
	}

	// FR-M9-06 同质化提示：与本账号其他作品标题/正文相似度
	if sim, err := s.similarWorks(ctx, w); err == nil {
		for _, title := range sim {
			items = append(items, CheckItem{Category: "similarity", Message: "与历史作品相似：「" + title + "」",
				Detail: "仅作自查提示，不阻止发布。可改标题/角度或确认已知悉。", Location: map[string]any{"field": "title"},
				fingerprint: fingerprint("similarity", title, w.Title)})
		}
	}

	// Reference bodies are used only for private similarity checks, never generation context.
	rr, re := s.db.Query(ctx, `SELECT id,title,body_text FROM reference_item r WHERE (account_id=$1 OR EXISTS(SELECT 1 FROM account_reference ar WHERE ar.reference_id=r.id AND ar.account_id=$1)) AND workspace_id=$2 AND deleted_at IS NULL AND body_text<>'' AND fetched_at>$3`, w.AccountID, ident(ctx).WorkspaceID, s.now().AddDate(0, 0, -7))
	if re == nil {
		for rr.Next() {
			var rid uuid.UUID
			var title, body string
			if rr.Scan(&rid, &title, &body) == nil {
				for _, f := range workFields(w) {
					if overlapLong(body, f.Text) {
						items = append(items, CheckItem{Category: "similarity", Message: "与对标参考文字重合：《" + title + "》", Detail: "请检查是否复用了原句；只借鉴写作方法。", Location: map[string]any{"field": f.Name, "reference_id": rid}, fingerprint: fingerprint("similarity", rid.String(), f.Text)})
						break
					}
				}
			}
		}
		rr.Close()
	}
	// EX-D-04 引用的数据类素材已过有效期
	srows, err := s.db.Query(ctx, `SELECT DISTINCT m.id, m.content, to_char(m.valid_until,'YYYY-MM-DD') FROM material m
		WHERE m.valid_until IS NOT NULL AND m.valid_until < $2::date AND m.deleted_at IS NULL
		AND (m.id IN (SELECT material_id FROM work_material WHERE work_id=$1)
		  OR m.id IN (SELECT unnest(material_ids) FROM work_section WHERE work_id=$1 AND deleted_at IS NULL))`, w.ID, s.now().In(s.loc).Format("2006-01-02"))
	if err == nil {
		for srows.Next() {
			var id uuid.UUID
			var content, until string
			if srows.Scan(&id, &content, &until) == nil {
				items = append(items, CheckItem{Category: "stale", MatchedText: truncate(content, 60), Location: map[string]any{"material_id": id.String()},
					Message: "数据可能已过时：" + truncate(content, 30), Detail: "这条素材的有效期到 " + until + "，请核实数据是否仍然准确，或换用新数据。",
					fingerprint: fingerprint("stale", id.String(), until)})
			}
		}
		srows.Close()
	}
	return items, nil
}

// adWords are the 广告法极限词 shared by the formal check and live lint.
var adWords = compliance.AdWords

type checkWord struct{ w, source string }

var sourceLabel = compliance.SourceLabels

// checkWords is the word list used by both the formal check and /lint, so their results agree (EX-E-09).
func (s *Server) checkWords(ctx context.Context, accountID uuid.UUID) ([]checkWord, error) {
	var words []checkWord
	rows, err := s.db.Query(ctx, `SELECT word, source FROM sensitive_word WHERE workspace_id=$1 AND deleted_at IS NULL`, ident(ctx).WorkspaceID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var x checkWord
		if err := rows.Scan(&x.w, &x.source); err == nil {
			words = append(words, x)
		}
	}
	rows.Close()
	p, err := s.loadProfile(ctx, accountID)
	if err != nil {
		return nil, err
	}
	for _, b := range p.BannedWords {
		words = append(words, checkWord{b, "account"})
	}
	return words, nil
}

func (s *Server) similarWorks(ctx context.Context, w *Work) ([]string, error) {
	rows, err := s.db.Query(ctx, `SELECT title FROM work WHERE account_id=$1 AND id<>$2 AND deleted_at IS NULL AND title<>''
		AND similarity(title, $3) > 0.4 ORDER BY similarity(title, $3) DESC LIMIT 3`, w.AccountID, w.ID, w.Title)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err == nil && t != w.Title {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *Server) insertItems(ctx context.Context, tx pgx.Tx, workID, runID uuid.UUID, items []CheckItem) error {
	var currentBasis string
	if err := tx.QueryRow(ctx, `SELECT material_basis_hash FROM check_run WHERE id=$1 AND work_id=$2`, runID, workID).Scan(&currentBasis); err != nil {
		return err
	}
	type priorResolution struct {
		Value string
		Basis string
	}
	prev := map[string]priorResolution{}
	rows, err := tx.Query(ctx, `SELECT DISTINCT ON (ci.fingerprint) ci.fingerprint, ci.resolution, cr.material_basis_hash FROM check_item ci
		JOIN check_run cr ON cr.id=ci.check_run_id WHERE cr.work_id=$1 AND ci.resolution IS NOT NULL AND ci.category<>'format'
		ORDER BY ci.fingerprint, ci.resolved_at DESC`, workID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var fp string
		var res priorResolution
		if err := rows.Scan(&fp, &res.Value, &res.Basis); err != nil {
			rows.Close()
			return err
		}
		prev[fp] = res
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, it := range items {
		var res *string
		var resolvedAt *time.Time
		if previous, ok := prev[it.fingerprint]; ok && it.Category != "format" {
			if it.Category != "fact" || previous.Basis == currentBasis {
				value := previous.Value
				res = &value
				now := s.now()
				resolvedAt = &now
			}
		}
		locJSON, _ := json.Marshal(it.Location)
		if _, err := tx.Exec(ctx, `INSERT INTO check_item (check_run_id, category, passed, fingerprint, matched_text, location, message, detail, resolution, resolved_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, runID, it.Category, it.Passed, it.fingerprint, it.MatchedText, locJSON, it.Message, it.Detail, res, resolvedAt); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) startCheck(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if m.Status == "published" {
		return stateInvalid("作品已发布，不需要再检查")
	}
	if err := m.editable(); err != nil {
		return err
	}
	var in struct {
		HTMLChars int `json:"html_chars"`
		HTMLBytes int `json:"html_bytes"`
	}
	_ = decode(r, &in)
	ctx := r.Context()
	wk, err := s.loadWork(ctx, m.ID)
	if err != nil {
		return err
	}
	items, err := s.buildRuleItems(ctx, wk, in.HTMLChars, in.HTMLBytes)
	if err != nil {
		return err
	}
	_, routeErr := s.resolveRoute(ctx, "fact_flag")
	factStatus := "pending"
	if routeErr != nil {
		factStatus = "failed"
		items = append(items, CheckItem{Category: "fact", Message: "AI 事实核查不可用（未配置模型）",
			Detail: "请人工通读全文，逐一核实其中的数据、引语、时间和绝对化表达", Location: map[string]any{}, fingerprint: fingerprint("fact", "manual", wk.ID.String()+fmt.Sprint(wk.Revision))})
	}
	var runID uuid.UUID
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		if err := s.checkWorkRevision(ctx, tx, m, &wk.Revision); err != nil {
			return err
		}
		basisHash, err := s.materialBasisHash(ctx, tx, m.ID, true)
		if err != nil {
			return err
		}
		if err := s.addVersion(ctx, tx, m.ID, "check"); err != nil {
			return err
		}
		// DEV-CX13-F：冻结当前生效的运营标准快照（无标准为 NULL，不阻断）。
		standardBasis, err := s.freezeStandardBasis(ctx, tx, m.Account.ID)
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `INSERT INTO check_run (work_id, revision, target_platform, fact_status, material_basis_hash, ops_standard_basis) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
			m.ID, wk.Revision, wk.Platform, factStatus, basisHash, standardBasis).Scan(&runID); err != nil {
			return err
		}
		if err := s.insertItems(ctx, tx, m.ID, runID, items); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE work SET status='checking', updated_at=now() WHERE id=$1 AND status<>'published'`, m.ID)
		return err
	})
	if err != nil {
		return err
	}
	if factStatus == "pending" {
		_, err := s.startBackgroundJob(ctx, jobSpec{TaskType: "fact_flag", Label: "事实核查" + titleOr(wk.Title), Link: "/works/" + m.ID.String() + "/check",
			AccountID: &m.Account.ID, WorkID: &m.ID}, func(jctx context.Context) (any, error) {
			s.runFactCheck(jctx, wk, m.Account, runID)
			return map[string]any{"run_id": runID}, nil
		})
		if err != nil {
			return err
		}
	}
	return s.writeLatestCheck(w, r, m.ID)
}

// runFactCheck asks the model for verbatim quotes and locates them server-side (06 文档第 5.8 节).
func (s *Server) runFactCheck(ctx context.Context, wk *Work, a *Account, runID uuid.UUID) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	materialIDs := append([]uuid.UUID(nil), wk.MaterialIDs...)
	seenMaterials := map[uuid.UUID]bool{}
	for _, id := range materialIDs {
		seenMaterials[id] = true
	}
	for _, sec := range wk.Sections {
		for _, id := range sec.MaterialIDs {
			if !seenMaterials[id] {
				materialIDs = append(materialIDs, id)
				seenMaterials[id] = true
			}
		}
	}
	materialTexts := map[uuid.UUID]string{}
	var err error
	if len(materialIDs) > 0 {
		var rows pgx.Rows
		rows, err = s.db.Query(ctx, `SELECT id, content FROM material WHERE id=ANY($1) AND workspace_id=$2 AND deleted_at IS NULL
			AND (account_id IS NULL OR account_id=$3)`, materialIDs, ident(ctx).WorkspaceID, wk.AccountID)
		if err == nil {
			for rows.Next() {
				var id uuid.UUID
				var content string
				if scanErr := rows.Scan(&id, &content); scanErr != nil {
					err = scanErr
					break
				}
				materialTexts[id] = content
			}
			if err == nil {
				err = rows.Err()
			}
			rows.Close()
		}
	}
	var b strings.Builder
	for _, sec := range wk.Sections {
		fmt.Fprintf(&b, "【段落 id=%s】%s\n%s\n", sec.ID, sec.Heading, sec.ContentMD)
	}
	for _, p := range wk.Panels {
		body := strings.TrimSpace(p.Narration + "\n" + p.Dialogue)
		if body == "" {
			continue
		}
		fmt.Fprintf(&b, "【段落 id=%s】第 %d 格\n%s\n", p.ID, p.Position, body)
	}
	unit := "段落"
	if wk.ContentFormat == "comic" {
		unit = "分格"
	}
	user := fmt.Sprintf(`## 待核查的文章
标题：%s

%s
## 任务说明
找出文中需要人工处理的事实句子：具体数据、引语、时间、人物或机构，以及"最、第一、绝对"等绝对化断言。逐条判断作者提供的关联素材是否含有能直接对应该句的出处。有直接出处时 support_status 填 supported，并给出素材 id 和素材中逐字摘录的引句；没有直接出处时填 unverified，不要猜测出处。素材支撑不代表事实真实，也不要判断真假。正文 quote 必须是原文中逐字摘录的完整句子，不要改写；section_id 填句子所在%s的 id。未能直接引用素材的句子仍须列出并说明待核实原因。

## 输出格式
只输出 JSON：{"items":[{"section_id":"%s id","quote":"原文句子","claim_type":"data|quote|absolute|time|entity","reason":"为什么需要核实","support_status":"supported|unverified","material_id":"素材 id 或空字符串","material_quote":"素材中的逐字引句或空字符串"}]}`, wk.Title, b.String(), unit, unit)
	var out struct {
		Items []struct {
			SectionID     string `json:"section_id"`
			Quote         string `json:"quote"`
			ClaimType     string `json:"claim_type"`
			Reason        string `json:"reason"`
			SupportStatus string `json:"support_status"`
			MaterialID    string `json:"material_id"`
			MaterialQuote string `json:"material_quote"`
		} `json:"items"`
	}
	if err == nil {
		_, err = s.runAIJSON(ctx, aiTask{Type: "fact_flag", Account: a, WorkID: &wk.ID, User: user, SkipStyle: true, Materials: materialIDs}, &out, nil)
	}
	claimLabel := map[string]string{"data": "数据", "quote": "引语", "absolute": "绝对化断言", "time": "时间", "entity": "人物或机构"}
	var items []CheckItem
	status := "done"
	if err != nil {
		status = "failed"
		msg := err.Error()
		if ae, ok := err.(*APIError); ok {
			msg = ae.Message
		}
		items = append(items, CheckItem{Category: "fact", Message: "AI 事实核查失败", Detail: msg + "。请人工通读全文，逐一核实数据、引语和绝对化表达。",
			Location: map[string]any{}, fingerprint: fingerprint("fact", "manual", runID.String())})
	}
	type textLoc struct {
		ID    uuid.UUID
		Label string
		Field string
		Text  string
	}
	locs := []textLoc{}
	for i, sec := range wk.Sections {
		locs = append(locs, textLoc{ID: sec.ID, Label: fmt.Sprintf("段落「%s」", nz(sec.Heading, fmt.Sprint(i+1))), Field: "section", Text: sec.ContentMD})
	}
	for _, p := range wk.Panels {
		body := strings.TrimSpace(p.Narration + "\n" + p.Dialogue)
		locs = append(locs, textLoc{ID: p.ID, Label: fmt.Sprintf("第 %d 格", p.Position), Field: "panel", Text: body})
	}
	byID := map[string]textLoc{}
	for _, l := range locs {
		byID[l.ID.String()] = l
	}
	strip := func(s string) string {
		return strings.Map(func(r rune) rune {
			if unicode.IsSpace(r) {
				return -1
			}
			return r
		}, s)
	}
	for _, it := range out.Items {
		quote := strings.TrimSpace(it.Quote)
		if quote == "" {
			continue
		}
		location := map[string]any{"found": false}
		candidates := locs
		if preferred, okLoc := byID[it.SectionID]; okLoc {
			candidates = []textLoc{preferred}
		}
		for _, c := range candidates {
			if strings.Contains(c.Text, quote) || strings.Contains(strip(c.Text), strip(quote)) {
				location = map[string]any{"found": true, "field": c.Field, "section_id": c.ID.String(), "label": c.Label}
				break
			}
		}
		message := "需要核实的" + nz(claimLabel[it.ClaimType], "内容")
		detail := it.Reason
		if it.SupportStatus == "supported" {
			materialID, parseErr := uuid.Parse(it.MaterialID)
			materialQuote := strings.TrimSpace(it.MaterialQuote)
			if parseErr == nil && materialQuote != "" && strings.Contains(materialTexts[materialID], materialQuote) {
				location["material_support"] = map[string]string{"material_id": materialID.String(), "quote": materialQuote}
				message = "有素材支撑的" + nz(claimLabel[it.ClaimType], "内容")
				detail = "关联素材中有对应出处；这不代表系统已验证事实真实性，仍需你逐条确认。"
			}
		}
		items = append(items, CheckItem{Category: "fact", MatchedText: quote, Location: location,
			Message: message, Detail: detail, fingerprint: fingerprint("fact", quote, quote)})
	}
	err = s.withTx(context.WithoutCancel(ctx), func(tx pgx.Tx) error {
		var revision int
		if err := tx.QueryRow(context.WithoutCancel(ctx), `SELECT revision FROM work WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, wk.ID).Scan(&revision); err != nil {
			return err
		}
		if revision != wk.Revision {
			_, err := tx.Exec(context.WithoutCancel(ctx), `UPDATE check_run SET fact_status='failed' WHERE id=$1`, runID)
			return err
		}
		matches, err := s.runMaterialBasisMatches(context.WithoutCancel(ctx), tx, wk.ID, runID)
		if err != nil {
			return err
		}
		if !matches {
			_, err := tx.Exec(context.WithoutCancel(ctx), `UPDATE check_run SET fact_status='failed' WHERE id=$1`, runID)
			return err
		}
		if err := s.insertItems(ctx, tx, wk.ID, runID, items); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE check_run SET fact_status=$2 WHERE id=$1`, runID, status)
		return err
	})
	if err != nil {
		slog.Error("保存事实核查结果失败", "err", err)
	}
}

func (s *Server) loadLatestCheck(ctx context.Context, workID uuid.UUID) (*CheckRun, error) {
	var run CheckRun
	// 修订号优先取「最新检查」：数据库时钟回拨时（WSL2/Docker 容器时钟漂移）
	// created_at 可能倒挂，按修订号排序可稳定取到新修订的运行（同修订号运行内容相同，次序无观测差异）。
	var savedBasis string
	err := s.db.QueryRow(ctx, `SELECT id, revision, target_platform, fact_status, completed_at, created_at, material_basis_hash, ops_standard_basis FROM check_run WHERE work_id=$1 ORDER BY revision DESC, created_at DESC LIMIT 1`, workID).
		Scan(&run.ID, &run.Revision, &run.TargetPlatform, &run.FactStatus, &run.CompletedAt, &run.CreatedAt, &savedBasis, &run.OpsStandardBasis)
	if err != nil {
		return nil, err
	}
	var rev int
	if err := s.db.QueryRow(ctx, `SELECT revision FROM work WHERE id=$1`, workID).Scan(&rev); err != nil {
		return nil, err
	}
	run.Stale = rev != run.Revision
	currentBasis, err := s.materialBasisHash(ctx, s.db, workID, false)
	if err != nil {
		return nil, err
	}
	run.MaterialBasisStale = savedBasis == "" || savedBasis != currentBasis
	// DEV-CX13-F：冻结的标准快照与当前生效标准对比；不一致只提示"新标准可用"，
	// 不自动迁移历史结论、不清除人工确认。
	run.StandardChanged = s.standardChangedSinceRun(ctx, workID, run.OpsStandardBasis)
	run.MaterialBasisUnavailable, err = materialBasisUnavailableCount(ctx, s.db, workID)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `SELECT id, category, passed, matched_text, location, message, detail, resolution, resolved_at FROM check_item
		WHERE check_run_id=$1 ORDER BY CASE category WHEN 'format' THEN 0 WHEN 'sensitive' THEN 1 WHEN 'fact' THEN 2 ELSE 3 END, created_at`, run.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	run.Items = []CheckItem{}
	materialSupportIDs := []uuid.UUID{}
	for rows.Next() {
		var it CheckItem
		var locJSON []byte
		if err := rows.Scan(&it.ID, &it.Category, &it.Passed, &it.MatchedText, &locJSON, &it.Message, &it.Detail, &it.Resolution, &it.ResolvedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(locJSON, &it.Location)
		if support, ok := it.Location["material_support"].(map[string]any); ok {
			if rawID, ok := support["material_id"].(string); ok {
				if id, err := uuid.Parse(rawID); err == nil {
					materialSupportIDs = append(materialSupportIDs, id)
				}
			}
		}
		run.Items = append(run.Items, it)
		if it.Category == "format" {
			if it.Passed {
				continue
			}
			run.Blocking++
			continue
		}
		run.Total++
		if it.Resolution != nil {
			run.Confirmed++
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(materialSupportIDs) > 0 {
		visible := map[uuid.UUID]bool{}
		visibleRows, err := s.db.Query(ctx, `SELECT m.id FROM material m
			JOIN work w ON w.id=$1
			JOIN platform_account a ON a.id=w.account_id
			WHERE m.id=ANY($2) AND m.workspace_id=a.workspace_id AND m.deleted_at IS NULL
				AND (m.account_id IS NULL OR m.account_id=w.account_id)`, workID, materialSupportIDs)
		if err != nil {
			return nil, err
		}
		for visibleRows.Next() {
			var id uuid.UUID
			if err := visibleRows.Scan(&id); err != nil {
				visibleRows.Close()
				return nil, err
			}
			visible[id] = true
		}
		if err := visibleRows.Err(); err != nil {
			visibleRows.Close()
			return nil, err
		}
		visibleRows.Close()
		for i := range run.Items {
			support, ok := run.Items[i].Location["material_support"].(map[string]any)
			if !ok {
				continue
			}
			rawID, ok := support["material_id"].(string)
			id, parseErr := uuid.Parse(rawID)
			if !ok || parseErr != nil || !visible[id] {
				delete(run.Items[i].Location, "material_support")
				run.Items[i].Message = "需要核实的事实"
				run.Items[i].Detail = "原引用素材已删除或不在当前作品可见范围，不能作为当前核查依据。"
			}
		}
	}
	return &run, nil
}

func (s *Server) writeLatestCheck(w http.ResponseWriter, r *http.Request, workID uuid.UUID) error {
	run, err := s.loadLatestCheck(r.Context(), workID)
	if err == pgx.ErrNoRows {
		return ok(w, map[string]any{"run": nil})
	}
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"run": run})
}

func (s *Server) latestCheck(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	return s.writeLatestCheck(w, r, m.ID)
}

// CK-04: retryFactCheck 单独重跑一次事实核查，不重建整轮检查。
// 用户卡在「需人工」时，可以先只重试事实核查；其它检查项与已确认结果不受影响。
func (s *Server) retryFactCheck(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if err := m.editable(); err != nil {
		return err
	}
	ctx := r.Context()
	var runID uuid.UUID
	var factStatus string
	var runRevision int
	if err := s.db.QueryRow(ctx, `SELECT id, fact_status, revision FROM check_run WHERE work_id=$1
		ORDER BY revision DESC, created_at DESC LIMIT 1`, m.ID).Scan(&runID, &factStatus, &runRevision); err != nil {
		if err == pgx.ErrNoRows {
			return stateInvalid("这篇作品还没有检查记录，请先开始检查")
		}
		return err
	}
	wk, err := s.loadWork(ctx, m.ID)
	if err != nil {
		return err
	}
	if runRevision != wk.Revision {
		return stateInvalid("作品内容已改动，这次检查结果已过期，请重新检查")
	}
	if factStatus == "pending" {
		return stateInvalid("事实核查正在进行中，请稍候")
	}
	// 重试前先清掉上一轮事实核查留下的条目，避免旧结论和新结论同时出现。
	if err := s.withTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM check_item WHERE check_run_id=$1 AND category='fact'`, runID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE check_run SET fact_status='pending' WHERE id=$1`, runID)
		return err
	}); err != nil {
		return err
	}
	if _, err := s.startBackgroundJob(ctx, jobSpec{TaskType: "fact_flag", Label: "事实核查" + titleOr(wk.Title),
		Link: "/works/" + m.ID.String() + "/check", AccountID: &m.Account.ID, WorkID: &m.ID}, func(jctx context.Context) (any, error) {
		s.runFactCheck(jctx, wk, m.Account, runID)
		return map[string]any{"run_id": runID}, nil
	}); err != nil {
		return err
	}
	s.audit(ctx, "fact_check_retry", "work", m.ID.String(), "ok", map[string]any{})
	return s.writeLatestCheck(w, r, m.ID)
}

// resolveCheckItem sets one item at a time; there is no bulk endpoint (H-04, HC-04).
func (s *Server) resolveCheckItem(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	var workID, runID uuid.UUID
	var category string
	if err := s.db.QueryRow(ctx, `SELECT cr.work_id, cr.id, ci.category FROM check_item ci JOIN check_run cr ON cr.id=ci.check_run_id WHERE ci.id=$1`, id).
		Scan(&workID, &runID, &category); err != nil {
		return err
	}
	m, err := s.workMeta(ctx, workID)
	if err != nil {
		return err
	}
	latest, err := s.loadLatestCheck(ctx, m.ID)
	if err != nil {
		return err
	}
	if latest.ID != runID {
		return stateInvalid("这是旧的检查结果，请刷新")
	}
	if latest.MaterialBasisStale {
		return materialBasisStaleError()
	}
	var in struct {
		Resolution *string `json:"resolution"`
		Reason     *string `json:"reason"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Resolution != nil {
		allowed := false
		for _, a := range allowedResolutions[category] {
			if a == *in.Resolution {
				allowed = true
			}
		}
		if !allowed {
			return validation("这一项不能这样处理（格式问题必须修改后重新检查）")
		}
		if err := validateRewriteReason(category, *in.Resolution, in.Reason); err != nil {
			return err
		}
	}
	var resolvedAt *time.Time
	if in.Resolution != nil {
		t := s.now()
		resolvedAt = &t
	}
	// rewrite 的 acknowledged 理由（20..500 码点）落 resolution_note；其余类别 reason 忽略。
	var note *string
	if category == "rewrite" && in.Reason != nil {
		trimmed := strings.TrimSpace(*in.Reason)
		note = &trimmed
	}
	var resolver *uuid.UUID
	if resolvedAt != nil {
		resolver = &ident(ctx).UserID
	}
	if _, err := s.db.Exec(ctx, `UPDATE check_item SET resolution=$2, resolved_at=$3, resolved_by=$4, resolution_note=coalesce($5,resolution_note) WHERE id=$1`, id, in.Resolution, resolvedAt, resolver, note); err != nil {
		return err
	}
	s.audit(ctx, "check_resolve", "check_item", id.String(), "ok", map[string]any{"work_id": m.ID.String(), "resolution": in.Resolution})
	return s.writeLatestCheck(w, r, m.ID)
}

func (s *Server) completeCheck(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	run, err := s.loadLatestCheck(ctx, m.ID)
	if err == pgx.ErrNoRows {
		return humanStep("H-04", "请先发起发布前检查")
	}
	if err != nil {
		return err
	}
	if run.MaterialBasisStale {
		return materialBasisStaleError()
	}
	if run.Stale {
		return stateInvalid("内容在检查后又修改过，请重新检查")
	}
	if run.FactStatus == "pending" {
		return stateInvalid("事实核查还在进行，请稍等")
	}
	if run.Blocking > 0 {
		return humanStep("H-04", fmt.Sprintf("还有 %d 项格式问题需要修改", run.Blocking))
	}
	if run.Confirmed < run.Total {
		return humanStep("H-04", fmt.Sprintf("还有 %d 项需要逐项确认", run.Total-run.Confirmed))
	}
	var status string
	var reviewer *uuid.UUID
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		var revision int
		if err := tx.QueryRow(ctx, `SELECT revision FROM work WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, m.ID).Scan(&revision); err != nil {
			return err
		}
		if revision != run.Revision {
			return stateInvalid("内容在检查后又修改过，请重新检查")
		}
		var latestID uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM check_run WHERE work_id=$1 ORDER BY revision DESC, created_at DESC LIMIT 1`, m.ID).Scan(&latestID); err != nil {
			return err
		}
		if latestID != run.ID {
			return stateInvalid("已有新的检查记录，请刷新后重新检查")
		}
		if err := s.checkRunMaterialBasis(ctx, tx, m.ID, run.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE check_run SET completed_at=now() WHERE id=$1`, run.ID); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `UPDATE work SET status = CASE WHEN review_required AND reviewed_at IS NULL THEN 'reviewing' ELSE 'ready' END,
			review_round = review_round + CASE WHEN review_required AND reviewed_at IS NULL THEN 1 ELSE 0 END,
			updated_at=now()
			WHERE id=$1 AND status IN ('checking','drafting') RETURNING status, reviewer_id`, m.ID).Scan(&status, &reviewer); err != nil && err != pgx.ErrNoRows {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, "check_complete", "work", m.ID.String(), "ok", map[string]any{"items": run.Total})
	if status == "reviewing" {
		id := ident(ctx)
		s.notifyWorkspace(ctx, id.WorkspaceID, []string{"owner"}, "review_request", titleOr(m.Title)+"等待审阅", "检查已完成，审阅通过后才能推送或生成发布包",
			"/works/"+m.ID.String()+"/check", "review:"+m.ID.String()+":"+fmt.Sprint(m.Revision))
		if reviewer != nil && *reviewer != id.UserID {
			s.notify(ctx, id.WorkspaceID, *reviewer, "review_request", titleOr(m.Title)+"等待你审阅", "", "/works/"+m.ID.String()+"/check", "")
		}
	}
	return s.writeWork(w, r, m.ID)
}

// approveReview is H-09: an owner (or the assigned reviewer) confirms a reviewing work before push / pack (HC-19).
func (s *Server) approveReview(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	id := ident(ctx)
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		var status string
		var reviewer, assignee *uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT status, reviewer_id, assignee_id FROM work WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, m.ID).
			Scan(&status, &reviewer, &assignee); err != nil {
			return err
		}
		if status != "reviewing" {
			return stateInvalid("这篇作品不在待审阅状态")
		}
		isReviewer := reviewer != nil && *reviewer == id.UserID && (assignee == nil || *assignee != id.UserID)
		if id.Role != "owner" && !isReviewer && !(id.SystemAdmin && id.AdminOverride) {
			return apiErr(403, "forbidden", "只有工作区所有者或指定的审阅人可以审阅通过（负责人不能审阅自己负责的作品）")
		}
		if err := s.checkLatestMaterialBasis(ctx, tx, m.ID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE work SET status='ready', reviewed_by=$2, reviewed_at=now(), updated_at=now() WHERE id=$1 AND status='reviewing'`,
			m.ID, id.UserID)
		return err
	})
	if err != nil {
		return err
	}
	s.audit(ctx, "review_approve", "work", m.ID.String(), "ok", map[string]any{"checkpoint": "H-09"})
	return s.writeWork(w, r, m.ID)
}

// CK-03: returnReview allows the owner or designated reviewer to return a work from reviewing back to drafting with a note.
// It reuses the comment table and touches content to bump revision and rollback status to drafting.
func (s *Server) returnReview(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	id := ident(ctx)
	var in struct {
		Note      string      `json:"note"`
		SectionID *uuid.UUID  `json:"section_id,omitempty"`
		Mentions  []uuid.UUID `json:"mentions,omitempty"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Note = strings.TrimSpace(in.Note)
	if in.Note == "" {
		return validation("请填写退回原因")
	}
	if runeLen(in.Note) > 2000 {
		return validation("退回原因最多 2000 字")
	}
	var commentID uuid.UUID
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		var status string
		var reviewer, assignee *uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT status, reviewer_id, assignee_id FROM work WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, m.ID).
			Scan(&status, &reviewer, &assignee); err != nil {
			return err
		}
		if status != "reviewing" {
			return stateInvalid("这篇作品不在待审阅状态")
		}
		isReviewer := reviewer != nil && *reviewer == id.UserID && (assignee == nil || *assignee != id.UserID)
		if id.Role != "owner" && !isReviewer && !(id.SystemAdmin && id.AdminOverride) {
			return apiErr(403, "forbidden", "只有工作区所有者或指定的审阅人可以退回（负责人不能退回自己负责的作品）")
		}
		if err := s.checkLatestMaterialBasis(ctx, tx, m.ID); err != nil {
			return err
		}
		if in.SectionID != nil {
			var x uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT id FROM work_section WHERE id=$1 AND work_id=$2`, *in.SectionID, m.ID).Scan(&x); err != nil {
				return validation("段落不存在")
			}
		}
		mentions := s.resolveMentions(ctx, in.Note, in.Mentions)
		if err := tx.QueryRow(ctx, `INSERT INTO comment (work_id, section_id, anchor_text, body, author_id, mentions) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
			m.ID, in.SectionID, "", in.Note, id.UserID, mentions).Scan(&commentID); err != nil {
			return err
		}
		return s.touchContent(ctx, tx, m.ID)
	})
	if err != nil {
		return err
	}
	s.audit(ctx, "review_return", "work", m.ID.String(), "ok", map[string]any{})
	// Notify assignee if any, otherwise notify workspace owners
	// XC-03：退回原因写在批注里，通知要带 ?comment=<id>，作者点开直接落到那条批注上。
	returnLink := "/works/" + m.ID.String() + "?comment=" + commentID.String()
	var assignee *uuid.UUID
	if err := s.db.QueryRow(ctx, `SELECT assignee_id FROM work WHERE id=$1`, m.ID).Scan(&assignee); err != nil {
		slog.Error("获取负责人失败", "err", err)
	} else if assignee != nil && *assignee != id.UserID {
		s.notify(ctx, id.WorkspaceID, *assignee, "review_returned", titleOr(m.Title)+"被退回修改", "审阅人要求你修改后重新提交检查", returnLink, "")
	} else {
		s.notifyWorkspace(ctx, id.WorkspaceID, []string{"owner"}, "review_returned", titleOr(m.Title)+"被退回修改", "请通知作者修改后重新提交检查", returnLink, "")
	}
	return ok(w, map[string]any{"work": m.ID, "comment_id": commentID.String()})
}

// CK-06: exitCheck allows exiting the checking state and returning to drafting.
func (s *Server) exitCheck(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM work WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, m.ID).Scan(&status); err != nil {
			return err
		}
		if status != "checking" {
			return stateInvalid("这篇作品不在检查中，无法退出")
		}
		_, err := tx.Exec(ctx, `UPDATE work SET status='drafting', updated_at=now() WHERE id=$1 AND status='checking'`, m.ID)
		return err
	})
	if err != nil {
		return err
	}
	s.audit(ctx, "check_exit", "work", m.ID.String(), "ok", map[string]any{})
	return s.writeWork(w, r, m.ID)
}

// fixSuggest proposes 1–3 rewrites of the single hit sentence of one check item (EX-H-02).
// There is no batch variant; applying a fix changes the content, so the item must be checked and confirmed again (HC-18).
func (s *Server) fixSuggest(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	var workID uuid.UUID
	var category, matched, message, detail string
	var locJSON []byte
	if err := s.db.QueryRow(ctx, `SELECT cr.work_id, ci.category, ci.matched_text, ci.message, ci.detail, ci.location FROM check_item ci
		JOIN check_run cr ON cr.id=ci.check_run_id WHERE ci.id=$1`, id).Scan(&workID, &category, &matched, &message, &detail, &locJSON); err != nil {
		return err
	}
	if category != "sensitive" && category != "ad_law" && category != "fact" {
		return validation("这一类检查项不支持 AI 修复建议")
	}
	m, err := s.workMeta(ctx, workID)
	if err != nil {
		return err
	}
	var loc map[string]any
	_ = json.Unmarshal(locJSON, &loc)
	var paragraph string
	if sid, okID := loc["section_id"].(string); okID {
		_ = s.db.QueryRow(ctx, `SELECT content_md FROM work_section WHERE id=$1 AND work_id=$2`, sid, workID).Scan(&paragraph)
	}
	sentence := matched
	if category != "fact" {
		sentence = detail
		if i := strings.Index(detail, "原文："); i >= 0 {
			sentence = detail[i+len("原文："):]
		}
		if paragraph != "" && matched != "" {
			if i := strings.Index(paragraph, matched); i >= 0 {
				sentence = sentenceAround(paragraph, i, len(matched))
			}
		}
	}
	if strings.TrimSpace(sentence) == "" {
		return validation("找不到命中的句子，请在原文中手动修改")
	}
	user := fmt.Sprintf(`## 检查项
命中原因：%s
命中内容：%s
命中的句子：%s
所在段落：
%s

## 任务说明
只改写命中的这一句，给出 1 到 3 个候选，保持原意，去掉或替换有问题的表达；不新增事实。

## 输出格式
只输出 JSON：{"variants":[{"text":"改写后的句子","note":"改了什么"}]}`, message, matched, sentence, truncate(nz(paragraph, "（无）"), 1500))
	var out struct {
		Variants []variant `json:"variants"`
	}
	res, err := s.runAIJSON(ctx, aiTask{Type: "fix_suggest", Account: m.Account, WorkID: &m.ID, User: user, SkipStyle: true, Tier: "economy"}, &out, func() error {
		if len(out.Variants) == 0 {
			return fmt.Errorf("没有候选")
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(out.Variants) > 3 {
		out.Variants = out.Variants[:3]
	}
	return ok(w, map[string]any{"item_id": id, "sentence": sentence, "section_id": loc["section_id"], "variants": out.Variants,
		"ai_call_id": res.CallID, "refs": res.Refs})
}

// standardChangedSinceRun 对比 check_run 冻结的标准快照与当前生效标准：
// 快照缺失（无标准时启动的检查）不提示；当前无生效标准也不提示；
// version 或 content_hash 任一不同即提示。
func (s *Server) standardChangedSinceRun(ctx context.Context, workID uuid.UUID, basis json.RawMessage) bool {
	if len(basis) == 0 {
		return false
	}
	var frozen struct {
		Version     int    `json:"version"`
		ContentHash string `json:"content_hash"`
	}
	if json.Unmarshal(basis, &frozen) != nil || frozen.Version < 1 {
		return false
	}
	var currentVersion int
	var currentHash string
	var tzName string
	if err := s.db.QueryRow(ctx, `SELECT ap.timezone FROM work w JOIN account_profile ap ON ap.account_id = w.account_id WHERE w.id = $1`, workID).Scan(&tzName); err == nil && strings.TrimSpace(tzName) == "" {
		tzName = "Asia/Shanghai"
	} else if err != nil {
		tzName = "Asia/Shanghai"
	}
	if _, err := time.LoadLocation(tzName); err != nil {
		tzName = "Asia/Shanghai"
	}
	err := s.db.QueryRow(ctx, `SELECT os.version, os.content_hash
		FROM ops_standard os
		JOIN work w ON w.account_id = os.account_id
		WHERE w.id = $1 AND os.effective_from <= (now() AT TIME ZONE $2)::date
		ORDER BY os.effective_from DESC, os.version DESC LIMIT 1`, workID, tzName).
		Scan(&currentVersion, &currentHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return false
	}
	if err != nil {
		return false
	}
	return currentVersion != frozen.Version || currentHash != frozen.ContentHash
}
