package app

// DEV-416 / D-124 / D-140：创作模板。
// 一个"模板"同时决定结构、语气、段落区间和提示词补充；原 outline-templates 作为内置结构模板并入，
// 不再有第二套"模板"概念（D-140 决策 4）。
// D-232：模板增加所属平台（platform）；空串表示通用（旧），仅对 legacy 三平台同 key 形态生效。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/platformfmt"
)

type CreationTemplate struct {
	ID            uuid.UUID      `json:"id"`
	Platform      string         `json:"platform"`
	ContentFormat string         `json:"content_format"`
	Name          string         `json:"name"`
	Builtin       bool           `json:"builtin"`
	Structure     []TemplateStep `json:"structure"`
	PromptAddon   string         `json:"prompt_addon"`
	SectionMin    int            `json:"section_min"`
	SectionMax    int            `json:"section_max"`
	Tone          string         `json:"tone"`
	Tags          []string       `json:"tags"`
	Meta          map[string]any `json:"meta"`
	Revision      int            `json:"revision"`
	UpdatedAt     string         `json:"updated_at,omitempty"`
}

// TemplateStep is one outline slot of a template.
type TemplateStep struct {
	Heading  string `json:"heading"`
	KeyPoint string `json:"key_point"`
	Role     string `json:"role,omitempty"`
}

func templateSteps(headings ...string) []TemplateStep {
	out := make([]TemplateStep, 0, len(headings))
	for _, h := range headings {
		out = append(out, TemplateStep{Heading: h})
	}
	return out
}

// normalizeTemplateTags 去空白、去重并去掉空标签；meta 兜底为空对象。
func normalizeTemplateTags(t *CreationTemplate) {
	seen := map[string]bool{}
	out := make([]string, 0, len(t.Tags))
	for _, tag := range t.Tags {
		tag = strings.TrimSpace(tag)
		if tag == "" || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
	}
	t.Tags = out
	if t.Meta == nil {
		t.Meta = map[string]any{}
	}
}

// builtinCreationTemplates 每类不超过 2 个（D-124），避免模板长成第二套封闭枚举。
// D-232：现有 5 个内置模板保持 Platform=""（通用（旧），仅 legacy 三平台同 key 生效）与原 ID 公式不变。
func builtinCreationTemplates() []CreationTemplate {
	return []CreationTemplate{
		{Platform: "", ContentFormat: "long_article", Name: "观点文", Builtin: true, SectionMin: 3, SectionMax: 6, Tone: "克制、具体",
			Structure:   templateSteps("提出观点", "论据一", "论据二", "回应可能的反对意见", "回到观点"),
			PromptAddon: "论点先行，每个论据给出具体场景或数据；不要写成口号合集。"},
		{Platform: "", ContentFormat: "long_article", Name: "教程文", Builtin: true, SectionMin: 4, SectionMax: 8, Tone: "清楚、可执行",
			Structure:   templateSteps("要解决什么问题", "准备工作", "步骤一", "步骤二", "常见问题", "小结"),
			PromptAddon: "每一步都要能被读者照着做；缺少数据时留【待核实】，不要编造。"},
		{Platform: "", ContentFormat: "qa_article", Name: "单问深答", Builtin: true, SectionMin: 3, SectionMax: 5, Tone: "直接、有依据",
			Structure:   templateSteps("先把问题问清楚", "常见但不对的答案", "真正的原因", "可以怎么做"),
			PromptAddon: "只回答一个问题，不扩展到无关话题。"},
		{Platform: "", ContentFormat: "image_note", Name: "攻略笔记", Builtin: true, SectionMin: 3, SectionMax: 7, Tone: "口语、亲近",
			Structure:   templateSteps("为什么值得看", "具体做法", "踩过的坑", "一句话总结"),
			PromptAddon: "每段短，便于配图；不要长段落。"},
		{Platform: "", ContentFormat: "card_post", Name: "知识卡片", Builtin: true, SectionMin: 3, SectionMax: 6, Tone: "精炼",
			Structure:   templateSteps("一个结论", "为什么", "怎么做", "一句话记住"),
			PromptAddon: "每张卡片一个意思，句子尽量短。"},
	}
}

func (t CreationTemplate) structureText() string {
	parts := make([]string, 0, len(t.Structure))
	for _, s := range t.Structure {
		if strings.TrimSpace(s.Heading) != "" {
			parts = append(parts, strings.TrimSpace(s.Heading))
		}
	}
	return strings.Join(parts, " → ")
}

// findCreationTemplate resolves builtin or workspace template by id.
func (s *Server) findCreationTemplate(ctx context.Context, id uuid.UUID) (*CreationTemplate, error) {
	for _, t := range builtinCreationTemplates() {
		if templateStableID(t) == id {
			copy := t
			copy.ID = id
			return &copy, nil
		}
	}
	var t CreationTemplate
	if err := scanTemplateRow(s.db.QueryRow(ctx, `SELECT id, platform, content_format, name, builtin, structure, prompt_addon, section_min, section_max, tone, tags, meta, revision, to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSOF')
		FROM creation_template WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL`, id, ident(ctx).WorkspaceID), &t); err != nil {
		return nil, validation("模板不存在或已删除")
	}
	return &t, nil
}

// scanTemplateRow 读取一行 creation_template 到结构体；列顺序与 SQL 必须保持一致。
func scanTemplateRow(row pgx.Row, t *CreationTemplate) error {
	var raw, metaRaw []byte
	var updated string
	if err := row.Scan(&t.ID, &t.Platform, &t.ContentFormat, &t.Name, &t.Builtin, &raw, &t.PromptAddon,
		&t.SectionMin, &t.SectionMax, &t.Tone, &t.Tags, &metaRaw, &t.Revision, &updated); err != nil {
		return err
	}
	_ = json.Unmarshal(raw, &t.Structure)
	if len(metaRaw) > 0 {
		_ = json.Unmarshal(metaRaw, &t.Meta)
	}
	if t.Tags == nil {
		t.Tags = []string{}
	}
	if t.Meta == nil {
		t.Meta = map[string]any{}
	}
	if t.Revision <= 0 {
		t.Revision = 1
	}
	t.UpdatedAt = updated
	return nil
}

// templateStableID gives builtin templates a deterministic uuid so they need no rows in the table.
// D-232：旧通用模板保持 creation_template:<format>:<name>；带平台的内置模板使用 creation_template:<platform>:<format>:<name>。
func templateStableID(t CreationTemplate) uuid.UUID {
	key := "creation_template:" + t.ContentFormat + ":" + t.Name
	if strings.TrimSpace(t.Platform) != "" {
		key = "creation_template:" + t.Platform + ":" + t.ContentFormat + ":" + t.Name
	}
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte(key))
}

func (s *Server) listCreationTemplates(w http.ResponseWriter, r *http.Request) error {
	platform := strings.TrimSpace(r.URL.Query().Get("platform"))
	format := strings.TrimSpace(r.URL.Query().Get("content_format"))
	tag := strings.TrimSpace(r.URL.Query().Get("tag"))
	// D-232：传 platform 按 templateMatchesPlatform 过滤（平台模板 ∪ legacy 通用同 key 模板）；
	// 旧客户端不传 platform 时返回 legacy 三平台模板 + 通用模板，不返回新平台模板。
	matches := func(t *CreationTemplate) bool {
		if format != "" && t.ContentFormat != format {
			return false
		}
		if tag != "" && !slices.Contains(t.Tags, tag) {
			return false
		}
		if platform != "" {
			return templateMatchesPlatform(t, platform)
		}
		return strings.TrimSpace(t.Platform) == "" || isLegacyPlatform(t.Platform)
	}
	out := []CreationTemplate{}
	for _, t := range builtinCreationTemplates() {
		if !matches(&t) {
			continue
		}
		t.ID = templateStableID(t)
		out = append(out, t)
	}
	rows, err := s.db.Query(r.Context(), `SELECT id, platform, content_format, name, builtin, structure, prompt_addon, section_min, section_max, tone, tags, meta, revision, to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSOF')
		FROM creation_template WHERE workspace_id=$1 AND deleted_at IS NULL AND ($2='' OR content_format=$2) ORDER BY created_at`, ident(r.Context()).WorkspaceID, format)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var t CreationTemplate
		if err := scanTemplateRow(rows, &t); err != nil {
			return err
		}
		if !matches(&t) {
			continue
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, out)
}

// legacyFormatKnown reports whether the format is valid on at least one legacy platform.
func legacyFormatKnown(format string) bool {
	for _, p := range []string{"wechat_mp", "xhs", "toutiao"} {
		if platformfmt.Valid(p, format) {
			return true
		}
	}
	return false
}

// validateCreationTemplate 校验模板字段、平台与形态。
// allowLegacyEmptyPlatform 仅在更新 platform=” 的旧通用模板时为 true（D-232，规格 §4.5）。
func validateCreationTemplate(t *CreationTemplate, allowLegacyEmptyPlatform bool) error {
	t.Platform = strings.TrimSpace(t.Platform)
	t.ContentFormat = strings.TrimSpace(t.ContentFormat)
	t.Name = strings.TrimSpace(t.Name)
	if t.Name == "" || runeLen(t.Name) > 20 {
		return validation("模板名称需要 1 到 20 个字")
	}
	if len(t.Structure) < 1 || len(t.Structure) > 20 {
		return validation("模板结构需要 1 到 20 项")
	}
	if t.SectionMin < 0 || t.SectionMax < 0 || (t.SectionMax > 0 && t.SectionMin > t.SectionMax) {
		return validation("段落区间不正确")
	}
	if runeLen(t.PromptAddon) > 500 {
		return validation("提示词补充不能超过 500 字")
	}
	if runeLen(t.Tone) > 40 {
		return validation("语气说明不能超过 40 字")
	}
	normalizeTemplateTags(t)
	if len(t.Tags) > 8 {
		return validation("标签最多 8 个")
	}
	for _, tag := range t.Tags {
		if runeLen(tag) > 20 {
			return validation("单个标签不能超过 20 字")
		}
	}
	if t.Meta == nil {
		t.Meta = map[string]any{}
	}
	if t.Platform == "" {
		if !allowLegacyEmptyPlatform {
			return validationFields("请选择模板所属平台", map[string]string{"platform": "请选择模板所属平台"})
		}
		if !legacyFormatKnown(t.ContentFormat) {
			return validationFields("模板类型无效", map[string]string{"content_format": "请选择有效的作品形态"})
		}
		return nil
	}
	if !platformfmt.ValidPlatform(t.Platform) {
		return validationFields("请选择模板所属平台", map[string]string{"platform": "请选择模板所属平台"})
	}
	if !platformfmt.Valid(t.Platform, t.ContentFormat) {
		return validationFields("模板类型无效", map[string]string{"content_format": "请选择有效的作品形态"})
	}
	return nil
}

func (s *Server) createCreationTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in CreationTemplate
	if err := decode(r, &in); err != nil {
		return err
	}
	// D-232：创建必填 available 平台，且形态须为该平台 available 形态。
	if err := validateCreationTemplate(&in, false); err != nil {
		return err
	}
	raw, _ := json.Marshal(in.Structure)
	metaRaw, _ := json.Marshal(in.Meta)
	in.Revision = 1
	var id uuid.UUID
	if err := s.db.QueryRow(r.Context(), `INSERT INTO creation_template (workspace_id, platform, content_format, name, structure, prompt_addon, section_min, section_max, tone, tags, meta, revision)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1) RETURNING id`,
		ident(r.Context()).WorkspaceID, in.Platform, in.ContentFormat, in.Name, raw, strings.TrimSpace(in.PromptAddon), in.SectionMin, in.SectionMax, strings.TrimSpace(in.Tone), in.Tags, metaRaw).Scan(&id); err != nil {
		return err
	}
	s.saveTemplateVersion(r.Context(), id, ident(r.Context()).WorkspaceID, 1, in.snapshotJSON(), "创建模板")
	s.audit(r.Context(), "creation_template_create", "creation_template", id.String(), "ok", map[string]any{"platform": in.Platform, "format": in.ContentFormat})
	t, err := s.findCreationTemplate(r.Context(), id)
	if err != nil {
		return err
	}
	return ok(w, t)
}

func (s *Server) updateCreationTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	for _, t := range builtinCreationTemplates() {
		if templateStableID(t) == id {
			return validation("内置模板不可修改，可另存为")
		}
	}
	var in CreationTemplate
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	// D-232：PUT /creation-templates/{id} 支持绑定/更新平台；旧客户端不传 platform 时，
	// 仅当原模板 platform='' 且仍为 legacy 通用模板才允许保持空，否则 422 platform。
	var existingPlatform, existingFormat string
	var existingRevision int
	err = s.db.QueryRow(ctx, `SELECT platform, content_format, revision FROM creation_template
		WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND NOT builtin`, id, ident(ctx).WorkspaceID).Scan(&existingPlatform, &existingFormat, &existingRevision)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errNotFound
		}
		return err
	}
	in.Platform = strings.TrimSpace(in.Platform)
	if in.Platform == "" && strings.TrimSpace(existingPlatform) != "" {
		return validationFields("请选择模板所属平台", map[string]string{"platform": "请选择模板所属平台"})
	}
	if strings.TrimSpace(in.ContentFormat) == "" {
		in.ContentFormat = existingFormat
	}
	allowLegacy := strings.TrimSpace(in.Platform) == "" && strings.TrimSpace(existingPlatform) == ""
	if err := validateCreationTemplate(&in, allowLegacy); err != nil {
		return err
	}
	raw, _ := json.Marshal(in.Structure)
	metaRaw, _ := json.Marshal(in.Meta)
	newRevision := existingRevision + 1
	in.Revision = newRevision
	tag, err := s.db.Exec(ctx, `UPDATE creation_template SET name=$3, structure=$4, prompt_addon=$5, section_min=$6, section_max=$7, tone=$8, platform=$9, tags=$10, meta=$11, revision=$12, updated_at=now()
		WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND NOT builtin`,
		id, ident(ctx).WorkspaceID, in.Name, raw, strings.TrimSpace(in.PromptAddon), in.SectionMin, in.SectionMax, strings.TrimSpace(in.Tone), in.Platform, in.Tags, metaRaw, newRevision)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	s.saveTemplateVersion(ctx, id, ident(ctx).WorkspaceID, newRevision, in.snapshotJSON(), "更新模板")
	s.audit(ctx, "creation_template_update", "creation_template", id.String(), "ok", map[string]any{"platform": in.Platform})
	t, err := s.findCreationTemplate(ctx, id)
	if err != nil {
		return err
	}
	return ok(w, t)
}

func (s *Server) deleteCreationTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	for _, t := range builtinCreationTemplates() {
		if templateStableID(t) == id {
			return validation("内置模板不可删除")
		}
	}
	tag, err := s.db.Exec(r.Context(), `UPDATE creation_template SET deleted_at=now() WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND NOT builtin`,
		id, ident(r.Context()).WorkspaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	s.audit(r.Context(), "creation_template_delete", "creation_template", id.String(), "ok", nil)
	return ok(w, map[string]bool{"deleted": true})
}

// templatePrompt renders the AI injection for outline generation.
func templatePrompt(t *CreationTemplate) string {
	if t == nil {
		return ""
	}
	var b strings.Builder
	if s := t.structureText(); s != "" {
		fmt.Fprintf(&b, "\n结构模板「%s」：%s。大纲必须按这个结构展开。", t.Name, s)
	}
	if t.Tone != "" {
		fmt.Fprintf(&b, "\n语气要求：%s。", t.Tone)
	}
	if t.SectionMin > 0 && t.SectionMax > 0 {
		fmt.Fprintf(&b, "\n段落数建议 %d 到 %d 个。", t.SectionMin, t.SectionMax)
	}
	if t.PromptAddon != "" {
		fmt.Fprintf(&b, "\n补充要求：%s", t.PromptAddon)
	}
	fmt.Fprintf(&b, "\n分工：模板负责结构、语气与段落数；本篇的个别补充说明只影响表达，不改结构。")
	return b.String()
}

// templateSectionHint 是软提示：段落数超出模板区间时提示用户可增删，不阻断生成/保存。
func templateSectionHint(name string, min, max, count int) string {
	if min <= 0 || max <= 0 || (count >= min && count <= max) {
		return ""
	}
	if name == "" {
		name = "当前模板"
	}
	return fmt.Sprintf("模板「%s」建议 %d 到 %d 个段落，本次生成 %d 个；可直接采用，也可增删后再确认，不阻断。", name, min, max, count)
}
