package app

// B-07 / UB-07-2/3：创作模板增强——版本快照、复制、效果归因与按画像推荐。
// 本文件只导出 handler 与注册函数；路由在 server.go 的鉴权组内由 UINT-W2 接线，
// 测试通过本地 router 直挂验证（见 creation_template_enhance_test.go）。

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// snapshotJSON 生成一条版本快照内容；保存时与当前 revision 一起落 creation_template_version。
func (t CreationTemplate) snapshotJSON() map[string]any {
	return map[string]any{
		"platform":       t.Platform,
		"content_format": t.ContentFormat,
		"name":           t.Name,
		"structure":      t.Structure,
		"prompt_addon":   t.PromptAddon,
		"section_min":    t.SectionMin,
		"section_max":    t.SectionMax,
		"tone":           t.Tone,
		"tags":           t.Tags,
		"meta":           t.Meta,
		"revision":       t.Revision,
	}
}

// saveTemplateVersion 写入一条模板版本快照；(template_id, revision) 唯一，重复时不覆盖。
func (s *Server) saveTemplateVersion(ctx context.Context, templateID, workspaceID uuid.UUID, revision int, snapshot map[string]any, note string) {
	raw, _ := json.Marshal(snapshot)
	_, _ = s.db.Exec(ctx, `INSERT INTO creation_template_version
		(template_id, workspace_id, revision, snapshot, note) VALUES ($1,$2,$3,$4,$5)
		ON CONFLICT (template_id, revision) DO NOTHING`,
		templateID, workspaceID, revision, raw, note)
}

func truncateTemplateName(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

// copyCreationTemplate 复制模板：独立新 ID，复制结构/标签/元数据/提示词/区间/语气；
// 不复制任何运行时数据（作品 template_id、章节、版本等各自保留，新模板 revision 从 1 起）。
func (s *Server) copyCreationTemplate(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	src, err := s.findCreationTemplate(r.Context(), id)
	if err != nil {
		return err
	}
	in := CreationTemplate{
		Platform:      src.Platform,
		ContentFormat: src.ContentFormat,
		Name:          truncateTemplateName(src.Name+" 副本", 20),
		Structure:     append([]TemplateStep{}, src.Structure...),
		PromptAddon:   src.PromptAddon,
		SectionMin:    src.SectionMin,
		SectionMax:    src.SectionMax,
		Tone:          src.Tone,
		Tags:          append([]string{}, src.Tags...),
		Meta:          copyTemplateMeta(src.Meta),
	}
	// 内置/legacy 通用模板可另存为；平台校验按创建口径（空平台仅 legacy 形态允许）。
	if err := validateCreationTemplate(&in, src.Platform == ""); err != nil {
		return err
	}
	raw, _ := json.Marshal(in.Structure)
	metaRaw, _ := json.Marshal(in.Meta)
	in.Revision = 1
	var newID uuid.UUID
	if err := s.db.QueryRow(r.Context(), `INSERT INTO creation_template
		(workspace_id, platform, content_format, name, structure, prompt_addon, section_min, section_max, tone, tags, meta, revision)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1) RETURNING id`,
		ident(r.Context()).WorkspaceID, in.Platform, in.ContentFormat, in.Name, raw, in.PromptAddon, in.SectionMin, in.SectionMax, in.Tone, in.Tags, metaRaw).Scan(&newID); err != nil {
		return err
	}
	s.saveTemplateVersion(r.Context(), newID, ident(r.Context()).WorkspaceID, 1, in.snapshotJSON(), "复制模板")
	s.audit(r.Context(), "creation_template_copy", "creation_template", newID.String(), "ok", map[string]any{"source_template_id": id.String()})
	t, err := s.findCreationTemplate(r.Context(), newID)
	if err != nil {
		return err
	}
	return ok(w, t)
}

func copyTemplateMeta(in map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range in {
		out[k] = v
	}
	return out
}

// creationTemplateImpact 按模板聚合作品数、检查通过率与复盘指标可用项（只读）。
type creationTemplateImpact struct {
	TemplateID       uuid.UUID `json:"template_id"`
	WorkCount        int       `json:"work_count"`
	CheckItems       int       `json:"check_items"`
	CheckPassed      int       `json:"check_passed"`
	CheckPassRate    float64   `json:"check_pass_rate"`
	WorksWithCheck   int       `json:"works_with_check"`
	WorksWithPublish int       `json:"works_with_publish"`
	AvailableMetrics []string  `json:"available_metrics"`
}

func (s *Server) creationTemplateImpact(w http.ResponseWriter, r *http.Request) error {
	id, err := uuid.Parse(strings.TrimSpace(r.URL.Query().Get("template_id")))
	if err != nil {
		return validation("template_id 无效")
	}
	ctx := r.Context()
	workspaceID := ident(ctx).WorkspaceID
	out := creationTemplateImpact{TemplateID: id, AvailableMetrics: []string{}}

	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM work w
		JOIN platform_account a ON a.id = w.account_id
		WHERE w.template_id=$1 AND a.workspace_id=$2 AND w.deleted_at IS NULL`, id, workspaceID).Scan(&out.WorkCount); err != nil {
		return err
	}
	var checkItems, checkPassed, worksWithCheck int
	if err := s.db.QueryRow(ctx, `SELECT count(ci.id), count(*) FILTER (WHERE ci.passed), count(DISTINCT cr.work_id)
		FROM work w
		JOIN platform_account a ON a.id = w.account_id
		JOIN check_run cr ON cr.work_id = w.id
		JOIN check_item ci ON ci.check_run_id = cr.id
		WHERE w.template_id=$1 AND a.workspace_id=$2 AND w.deleted_at IS NULL`, id, workspaceID).
		Scan(&checkItems, &checkPassed, &worksWithCheck); err != nil {
		return err
	}
	out.CheckItems = checkItems
	out.CheckPassed = checkPassed
	out.WorksWithCheck = worksWithCheck
	if checkItems > 0 {
		out.CheckPassRate = float64(checkPassed) / float64(checkItems)
		out.AvailableMetrics = append(out.AvailableMetrics, "check_pass_rate")
	}
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM work w
		JOIN platform_account a ON a.id = w.account_id
		WHERE w.template_id=$1 AND a.workspace_id=$2 AND w.deleted_at IS NULL AND w.published_at IS NOT NULL`, id, workspaceID).Scan(&out.WorksWithPublish); err != nil {
		return err
	}
	if out.WorksWithPublish > 0 {
		out.AvailableMetrics = append(out.AvailableMetrics, "publish_count")
	}
	return ok(w, out)
}

// recommendedTemplate 是按账号画像打分后的只读建议项。
type recommendedTemplate struct {
	Template        CreationTemplate `json:"template"`
	Score           int              `json:"score"`
	TagOverlap      int              `json:"tag_overlap"`
	MatchesPlatform bool             `json:"matches_platform"`
	MatchesFormat   bool             `json:"matches_format"`
	Reasons         []string         `json:"reasons"`
}

// creationTemplateRecommended 用账号定位标签 ∩ 模板标签 + 平台/形态匹配打分，返回只读建议。
func (s *Server) creationTemplateRecommended(w http.ResponseWriter, r *http.Request) error {
	accountID, err := uuid.Parse(strings.TrimSpace(r.URL.Query().Get("account_id")))
	if err != nil {
		return validation("account_id 无效")
	}
	ctx := r.Context()
	account, err := s.account(ctx, accountID)
	if err != nil {
		return err
	}
	var accountTags []string
	_ = s.db.QueryRow(ctx, `SELECT coalesce(positioning_tags,'{}') FROM account_profile WHERE account_id=$1`, accountID).Scan(&accountTags)
	if accountTags == nil {
		accountTags = []string{}
	}
	accountTagSet := map[string]bool{}
	for _, tag := range accountTags {
		accountTagSet[strings.ToLower(strings.TrimSpace(tag))] = true
	}

	candidates := []CreationTemplate{}
	for _, t := range builtinCreationTemplates() {
		t.ID = templateStableID(t)
		candidates = append(candidates, t)
	}
	rows, err := s.db.Query(ctx, `SELECT id, platform, content_format, name, builtin, structure, prompt_addon, section_min, section_max, tone, tags, meta, revision, to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSOF')
		FROM creation_template WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY created_at`, ident(ctx).WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var t CreationTemplate
		if err := scanTemplateRow(rows, &t); err != nil {
			return err
		}
		candidates = append(candidates, t)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	reasonsFor := func(t CreationTemplate, overlap int, platformMatch, formatMatch bool) []string {
		reasons := []string{}
		if overlap > 0 {
			hits := []string{}
			for _, tag := range t.Tags {
				if accountTagSet[strings.ToLower(strings.TrimSpace(tag))] {
					hits = append(hits, tag)
				}
			}
			reasons = append(reasons, "标签命中："+strings.Join(hits, "、"))
		}
		if platformMatch {
			reasons = append(reasons, "平台匹配")
		}
		if formatMatch {
			reasons = append(reasons, "形态匹配")
		}
		return reasons
	}

	out := []recommendedTemplate{}
	for _, t := range candidates {
		overlap := 0
		for _, tag := range t.Tags {
			if accountTagSet[strings.ToLower(strings.TrimSpace(tag))] {
				overlap++
			}
		}
		platformMatch := t.Platform == "" || t.Platform == account.Platform
		formatMatch := t.ContentFormat == account.ContentFormat
		score := overlap*3 + boolScore(platformMatch)*2 + boolScore(formatMatch)*2
		if score <= 0 {
			continue
		}
		out = append(out, recommendedTemplate{
			Template:        t,
			Score:           score,
			TagOverlap:      overlap,
			MatchesPlatform: platformMatch,
			MatchesFormat:   formatMatch,
			Reasons:         reasonsFor(t, overlap, platformMatch, formatMatch),
		})
	}
	// 打分降序；同分按模板名稳定排序。
	slices.SortFunc(out, func(a, b recommendedTemplate) int {
		if a.Score != b.Score {
			return b.Score - a.Score
		}
		return strings.Compare(a.Template.Name, b.Template.Name)
	})
	return ok(w, out)
}

func boolScore(v bool) int {
	if v {
		return 1
	}
	return 0
}

// templateVersionView 是一条模板历史版本快照（只读）。
type templateVersionView struct {
	ID        uuid.UUID      `json:"id"`
	Revision  int            `json:"revision"`
	Snapshot  map[string]any `json:"snapshot"`
	Note      string         `json:"note"`
	CreatedAt string         `json:"created_at"`
}

// listTemplateVersions 读取某工作区模板的历史版本快照列表（只读，viewer 可读）。
func (s *Server) listTemplateVersions(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	rows, err := s.db.Query(ctx, `SELECT id, revision, snapshot, note, to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SSOF')
		FROM creation_template_version WHERE template_id=$1 AND workspace_id=$2 ORDER BY revision DESC`, id, ident(ctx).WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []templateVersionView{}
	for rows.Next() {
		var v templateVersionView
		var raw []byte
		if err := rows.Scan(&v.ID, &v.Revision, &raw, &v.Note, &v.CreatedAt); err != nil {
			return err
		}
		_ = json.Unmarshal(raw, &v.Snapshot)
		if v.Snapshot == nil {
			v.Snapshot = map[string]any{}
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, out)
}

// registerCreationTemplateEnhanceRoutes 在鉴权组内挂载 B-07 新增路由；由 UINT-W2 在 server.go 接线。
func (s *Server) registerCreationTemplateEnhanceRoutes(r chi.Router) {
	r.Get("/creation-templates/impact", s.h(s.creationTemplateImpact))
	r.Get("/creation-templates/recommended", s.h(s.creationTemplateRecommended))
	r.Get("/creation-templates/{id}/versions", s.h(s.listTemplateVersions))
	r.Post("/creation-templates/{id}/copy", s.h(s.copyCreationTemplate))
}
