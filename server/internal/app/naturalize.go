package app

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// B-05 / D-234：自然化改写（去 AI 腔）接口。
// 边界：analyze 只跑规则、不改库；suggest 调模型产 1–3 条改写建议并登记 AI 调用账本，
// 不写作品、不写段落；采用由前端调既有段落保存接口逐段确认后写回。
// 不做整篇自动覆盖，不做任何对抗性操作；可见文案与指标不承诺通过平台判定。

// registerNaturalizeRoutes 登记自然化改写路由。
// 接线说明：由 UINT-W3 在 server.go 鉴权路由组内调用一次
// s.registerNaturalizeRoutes(r)；本工单不直接修改共享路由表。
func (s *Server) registerNaturalizeRoutes(r chi.Router) {
	r.Post("/works/{id}/naturalize/analyze", s.h(s.naturalizeAnalyze))
	r.Post("/works/{id}/naturalize/suggest", s.h(s.naturalizeSuggest))
}

// naturalizeAnalyze 按段落返回规则命中的线索；纯读，不落库。
func (s *Server) naturalizeAnalyze(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	secs, err := s.loadSections(ctx, nil, m.ID)
	if err != nil {
		return err
	}
	ns := make([]NaturalizeSection, 0, len(secs))
	for _, sec := range secs {
		ns = append(ns, NaturalizeSection{ID: sec.ID, Heading: sec.Heading, ContentMD: sec.ContentMD})
	}
	findings := AnalyzeNaturalize(ns)
	return ok(w, map[string]any{"findings": findings, "summary": naturalizeSummary(findings)})
}

type naturalizeSuggestion struct {
	Label string `json:"label"`
	Text  string `json:"text"`
	Note  string `json:"note,omitempty"`
}

// naturalizeSuggest 对指定段落就命中线索生成 1–3 条自然化改写建议；
// 登记 ai_call 账本，但不写作品、不写段落。
func (s *Server) naturalizeSuggest(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	var in struct {
		SectionID uuid.UUID `json:"section_id"`
		RuleID    string    `json:"rule_id"`
		Excerpt   string    `json:"excerpt"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.SectionID == uuid.Nil {
		return validation("缺少段落标识")
	}
	sec, secMeta, err := s.sectionMeta(ctx, in.SectionID)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if secMeta.ID != m.ID {
		return errNotFound
	}
	if strings.TrimSpace(sec.ContentMD) == "" {
		return validation("这一段还没有内容")
	}

	ruleLabel := naturalizeRuleLabel(in.RuleID)
	excerpt := strings.TrimSpace(in.Excerpt)
	if len([]rune(excerpt)) > 60 {
		excerpt = string([]rune(excerpt)[:60]) + "…"
	}
	user := fmt.Sprintf(`## 上下文
本段小标题：%s
本段全文：
%s

## 问题线索
规则：%s
命中片段：「%s」

## 任务说明
把这一段改得更自然、更像作者本人的口吻：
- 保留原意与事实，不新增数据、案例、引语或人物；
- 沿用本账号已有的表达习惯与风格样本，不模仿可识别的他人作品；
- 只调整有问题的地方，不要整篇重写；
- 给出 1–3 条候选，每条只给替换后的整段文字，不加额外说明。

## 输出格式
只输出 JSON：{"suggestions":[{"label":"候选角度","text":"替换后的整段文字","note":"可选一句改动说明"}]}`,
		sec.Heading, truncate(sec.ContentMD, 1500), ruleLabel, excerpt)

	t := aiTask{
		Type:      "naturalize_suggest",
		Account:   m.Account,
		WorkID:    &m.ID,
		Tier:      "economy",
		User:      user,
		Refs:      map[string]any{"section_id": sec.ID, "rule_id": in.RuleID},
		SkipStyle: false, // 保留账号风格样本对齐（D-234：可与风格样本对齐）
	}
	var out struct {
		Suggestions []naturalizeSuggestion `json:"suggestions"`
	}
	res, err := s.runAIJSON(ctx, t, &out, func() error {
		if len(out.Suggestions) < 1 || len(out.Suggestions) > 3 {
			return fmt.Errorf("建议数量须为 1–3 条")
		}
		for i := range out.Suggestions {
			if strings.TrimSpace(out.Suggestions[i].Text) == "" {
				return fmt.Errorf("建议文字为空")
			}
		}
		return nil
	})
	if err != nil {
		return err
	}

	suggestions := make([]naturalizeSuggestion, 0, len(out.Suggestions))
	for _, sg := range out.Suggestions {
		text := strings.TrimSpace(sg.Text)
		if text == "" || text == sec.ContentMD {
			continue // 与原文一致的候选无意义，丢弃
		}
		if runeLen(text) > 2000 {
			text = string([]rune(text)[:2000])
		}
		suggestions = append(suggestions, naturalizeSuggestion{
			Label: nz(strings.TrimSpace(sg.Label), "自然化候选"),
			Text:  text,
			Note:  strings.TrimSpace(sg.Note),
		})
	}
	if len(suggestions) == 0 {
		return apiErr(502, "ai_output_invalid", "模型没有给出可用的改写候选，请再试一次。")
	}
	return ok(w, map[string]any{
		"suggestions": suggestions,
		"ai_call_id":  res.CallID,
		"refs":        res.Refs,
	})
}
