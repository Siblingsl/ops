package app

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"github.com/google/uuid"

	"ops/internal/platformfmt"
)

// Slot budgets in characters for context assembler v2 (10 文档第 3.1 节)。
// D-232 §4.9 七段上下文预算：平台能力 500、画像 900、风格样本 1500、历史表现 600、当前作品 500（无作品时适用场景 ≤600）；其余按现有。
var slotBudgets = map[string]int{
	"platform": 500, "profile": 900, "memory": 1200, "task_instruction": 1500, "style": 1500,
	"history": 2000, "work": 3000, "user_instruction": 300,
	"strategy": 1200, "data_prefs": 500, "performance": 600, "work_brief": 500,
}

var slotLabels = map[string]string{
	"rules": "系统规则", "platform": "平台与形态", "profile": "定位档案", "memory": "AI 记忆", "task_instruction": "工作区提示词",
	"style": "风格参考", "references": "对标方法", "materials": "素材", "history": "历史作品写法", "work": "作品内容", "user_instruction": "临时指令",
	"strategy": "运营方案", "performance": "本号高表现样本", "work_brief": "当前作品",
}

type SlotItem struct {
	ID          string     `json:"id,omitempty"`
	Label       string     `json:"label"`
	Chars       int        `json:"chars"`
	Used        bool       `json:"used"`
	Revision    int64      `json:"revision,omitempty"`
	ContentHash string     `json:"content_hash,omitempty"`
	Reason      string     `json:"reason,omitempty"`
	SourceKind  string     `json:"source_kind,omitempty"`
	AsOfAt      *time.Time `json:"as_of_at,omitempty"`
	State       string     `json:"state,omitempty"`
	Purpose     string     `json:"purpose,omitempty"`
}

type Slot struct {
	Name      string     `json:"name"`
	Label     string     `json:"label"`
	Chars     int        `json:"chars"`
	Budget    int        `json:"budget"`
	Truncated bool       `json:"truncated"`
	Items     []SlotItem `json:"items"`
}

// ContextPack is the assembled prompt plus a per-slot record of what went in (UX-10).
type ContextPack struct {
	System      string
	User        string
	Slots       []Slot
	MemoryIDs   []uuid.UUID
	DataPrefIDs []uuid.UUID
	Legacy      map[string]any
	Instruction string
	// UserRest is the user message without the editable task-instruction block (prompt regression snapshots).
	UserRest    string
	Images      []string
	Temperature *float64
}

func (p *ContextPack) add(sl Slot) {
	sl.Label = slotLabels[sl.Name]
	if sl.Budget == 0 {
		sl.Budget = slotBudgets[sl.Name]
	}
	if sl.Items == nil {
		sl.Items = []SlotItem{}
	}
	p.Slots = append(p.Slots, sl)
}

// refs is what ai_call.context_refs stores and what the client renders: ids and sizes, never full text.
func (p *ContextPack) refs() map[string]any {
	out := map[string]any{}
	for k, v := range p.Legacy {
		out[k] = v
	}
	out["slots"] = p.Slots
	out["memories"] = len(p.MemoryIDs)
	if len(p.DataPrefIDs) > 0 {
		out["data_pref_ids"] = p.DataPrefIDs
	}
	if p.Instruction != "" {
		out["user_instruction"] = p.Instruction
	}
	return out
}

// profileText 生成 §4.9 第 2 段「账号画像」的档案文本。
// D-232：生成类任务带 WorkID 时以作品级形态为准（work.content_format + work.format_family）；
// 无当前作品时走 preferred_formats[0] → content_format → DefaultFormat 回退链，不直接读账号默认形态。
// 画像全空时明确输出「画像未完善」，不编造。
func (s *Server) profileText(ctx context.Context, a *Account, p *Profile, workID *uuid.UUID) string {
	var b strings.Builder
	format := accountPreferredFormat(a)
	family := ""
	typeLabel := "默认形态"
	if workID != nil {
		var wf, ff string
		if err := s.db.QueryRow(ctx, `SELECT coalesce(content_format,''), coalesce(format_family,'') FROM work WHERE id=$1 AND deleted_at IS NULL`, *workID).Scan(&wf, &ff); err == nil && wf != "" {
			format, family = wf, ff
			typeLabel = "本作品类型"
		}
	}
	if family == "" {
		if f, ok := platformfmt.Family(a.Platform, format); ok {
			family = f
		}
	}
	fmt.Fprintf(&b, "平台：%s；%s：%s；账号名：%s\n", platformfmt.PlatformLabel(a.Platform), typeLabel, platformfmt.FormatLabel(a.Platform, format), a.Name)
	if family != "" {
		fmt.Fprintf(&b, "形态族：%s\n", family)
	}
	// D-048 第 9 节：类型补充说明只影响提示词与定位文案，不扩展能力。
	if strings.TrimSpace(a.TypeNote) != "" {
		fmt.Fprintf(&b, "类型补充说明（只影响表达方式，不改创作流程）：%s\n", strings.TrimSpace(a.TypeNote))
	}
	profileEmpty := len(p.PositioningTags) == 0 && strings.TrimSpace(p.TargetAudience) == "" &&
		strings.TrimSpace(p.PersonaTone) == "" && len(p.BannedWords) == 0 && strings.TrimSpace(p.StyleSummary) == ""
	if profileEmpty {
		b.WriteString("画像未完善\n")
		return b.String()
	}
	if len(p.PositioningTags) > 0 {
		fmt.Fprintf(&b, "定位标签：%s\n", strings.Join(p.PositioningTags, "、"))
	}
	// D-232 §4.9：画像预算 900 裁剪时「保标签与人设」，人设/语气排在长文本受众之前。
	if p.PersonaTone != "" {
		fmt.Fprintf(&b, "人设与语气：%s\n", p.PersonaTone)
	}
	if p.TargetAudience != "" {
		fmt.Fprintf(&b, "目标读者：%s\n", p.TargetAudience)
	}
	if len(p.BannedWords) > 0 {
		fmt.Fprintf(&b, "禁用词（不得出现）：%s\n", strings.Join(p.BannedWords, "、"))
	}
	if strings.TrimSpace(p.StyleSummary) != "" {
		fmt.Fprintf(&b, "风格摘要：%s\n", strings.TrimSpace(p.StyleSummary))
	}
	return b.String()
}

// fitBudget 按字符预算裁剪文本并返回是否发生截断（D-232 §4.9）。
func fitBudget(text string, budget int) (string, bool) {
	if budget <= 0 || runeLen(text) <= budget {
		return text, false
	}
	return truncateRunes(text, budget), true
}

// platformCapabilityText 生成 §4.9 第 1 段「平台与形态」：
// 平台 Label + available 形态列表（key 名称）+ 当前作品形态与 Def.AIBrief 结构约定（有当前作品时）。
func platformCapabilityText(platform, workFormat string, hasWork bool) string {
	var b strings.Builder
	b.WriteString("## 平台与形态\n")
	fmt.Fprintf(&b, "当前平台：%s（%s）\n", platformfmt.PlatformLabel(platform), platform)
	parts := make([]string, 0, 8)
	for _, f := range platformfmt.Formats(platform, false) {
		parts = append(parts, f.Key+" "+f.Label)
	}
	if len(parts) > 0 {
		fmt.Fprintf(&b, "可用形态：%s\n", strings.Join(parts, "｜"))
	}
	if hasWork && workFormat != "" {
		fmt.Fprintf(&b, "当前作品形态：%s %s\n", workFormat, platformfmt.FormatLabel(platform, workFormat))
		if brief := platformfmt.AIBrief(platform, workFormat); brief != "" {
			fmt.Fprintf(&b, "结构约定：%s\n", brief)
		}
	}
	return b.String()
}

// firstSentence 取一段说明的首句（按中文句号/分号/叹号/问号切分），用于无作品时的形态适用场景。
func firstSentence(s string) string {
	runes := []rune(strings.TrimSpace(s))
	for i, r := range runes {
		if r == '。' || r == '；' || r == '！' || r == '？' {
			return string(runes[:i+1])
		}
	}
	return string(runes)
}

// platformFormatScenarios 生成 §4.9 第 5 段在「无当前作品」时的替代内容：
// 平台可用形态 + 各形态一句话适用场景（每形态 Label + AIBrief 首句），总长由调用处按 600 预算裁剪。
func platformFormatScenarios(platform string) string {
	var b strings.Builder
	b.WriteString("## 平台可用形态与适用场景\n")
	for _, f := range platformfmt.Formats(platform, false) {
		fmt.Fprintf(&b, "- %s（%s）：%s\n", f.Label, f.Key, firstSentence(f.AIBrief))
	}
	return b.String()
}

// buildContext fills the slots in priority order, trimming the trimmable ones to budget.
func (s *Server) buildContext(ctx context.Context, t aiTask) (*ContextPack, error) {
	started := s.now()
	var prefetchMs float64
	cacheHit := false
	p := &ContextPack{Legacy: map[string]any{}, Images: t.Images}
	includeCXBasis := t.CXBasisEnabled && cxExistingWritingTasks[t.Type]
	var sys, usr strings.Builder

	rules := systemRules
	if t.ExtraRules != "" {
		rules += "\n" + t.ExtraRules
	}
	sys.WriteString(rules)
	p.add(Slot{Name: "rules", Chars: runeLen(rules)})

	if t.Account != nil && !t.Bare {
		// D-232 §4.9：有当前作品时用 work.content_format + work.format_family（并取模板 prompt_addon）；
		// 无当前作品时走 preferred_formats[0] → content_format → DefaultFormat 回退链。
		targetFormat := accountPreferredFormat(t.Account)
		hasWork := false
		var targetFamily, templateAddon string
		if t.WorkID != nil {
			var wf, ff string
			err := s.db.QueryRow(ctx, `SELECT coalesce(w.content_format,''), coalesce(w.format_family,''),
				coalesce((SELECT ct.prompt_addon FROM creation_template ct WHERE ct.id=w.template_id),'')
				FROM work w WHERE w.id=$1 AND w.deleted_at IS NULL`, *t.WorkID).Scan(&wf, &ff, &templateAddon)
			if err == nil && wf != "" {
				targetFormat, targetFamily, hasWork = wf, ff, true
			}
		}
		if targetFamily == "" {
			if f, ok := platformfmt.Family(t.Account.Platform, targetFormat); ok {
				targetFamily = f
			}
		}
		// BE-05（docs/33 §3.5 / BE-05；≡DEV-P04）：互相独立的读并行化（errgroup）+ 短 TTL 片段缓存。
		// 依赖图：targetFormat 仅由 t.Account/t.WorkID 派生（无 DB 依赖）；loadProfile /
		// activeStrategy / activeMemories / loadDataPreferences / loadTopPerformance 互不依赖、
		// 均为纯读；styleSlot 依赖 prof.StyleSummary → 仍在 profile 之后串行。
		// 组装（WriteString/p.add）保持原槽序逐字节不变；任何读失败与串行版一样整体报错。
		// 个人技能不进缓存（技能槽仍只读 skillSnapshotFromCtx）。
		var (
			prof        *Profile
			strategy    *Strategy
			mems        []Memory
			prefs       []DataPreference
			samples     []perfTopSample
			prefTasksOn = dataPrefTasks[t.Type]
			perfTasksOn = perfTasks[t.Type]
		)
		scope := t.MemoryScope
		if scope == "" {
			scope = taskMemoryScope(t.Type)
		}
		factsOnly := t.Type == "fact_flag"
		cacheKey := ""
		cacheOK := false
		prefetchStart := s.now()
		if id := ident(ctx); id != nil && id.WorkspaceID != uuid.Nil {
			cacheKey = contextPackBasisKey(id.WorkspaceID, t.Account.ID, targetFormat, scope, factsOnly, prefTasksOn, perfTasksOn, t.WorkID)
			if basis, hit := s.contextPacks.get(cacheKey); hit {
				prof, strategy, mems, prefs, samples = basis.Prof, basis.Strategy, basis.Mems, basis.Prefs, basis.Samples
				cacheOK = true
				cacheHit = true
			}
		}
		if !cacheOK {
			g, gctx := errgroup.WithContext(ctx)
			g.Go(func() error {
				var err error
				prof, err = s.loadProfile(gctx, t.Account.ID)
				return err
			})
			g.Go(func() error {
				var err error
				strategy, err = s.activeStrategy(gctx, t.Account.ID)
				return err
			})
			g.Go(func() error {
				var err error
				mems, err = s.activeMemories(gctx, t.Account.ID, scope, factsOnly)
				return err
			})
			if prefTasksOn {
				g.Go(func() error {
					var err error
					// D-232：按当前作品形态（无作品时为偏好回退形态）加载数据偏好，不再按平台类型特判。
					prefs, err = s.loadDataPreferences(gctx, t.Account.ID, targetFormat)
					return err
				})
			}
			if perfTasksOn {
				g.Go(func() error {
					var err error
					samples, err = s.loadTopPerformance(gctx, t.Account.ID, t.WorkID, perfTopLimit, targetFormat)
					return err
				})
			}
			if err := g.Wait(); err != nil {
				return nil, err
			}
			if cacheKey != "" {
				s.contextPacks.put(cacheKey, contextPackBasis{Prof: prof, Strategy: strategy, Mems: mems, Prefs: prefs, Samples: samples})
			}
		}
		prefetchMs = float64(s.now().Sub(prefetchStart)) / float64(time.Millisecond)
		// D-232 §4.9 第 1 段：平台与形态能力（预算 500），排在账号画像之前。
		platformText, platformCut := fitBudget(platformCapabilityText(t.Account.Platform, targetFormat, hasWork), slotBudgets["platform"])
		sys.WriteString("\n\n" + platformText)
		p.add(Slot{Name: "platform", Chars: runeLen(platformText), Truncated: platformCut,
			Items: []SlotItem{{Label: "平台与形态", Chars: runeLen(platformText), Used: true}}})
		pt := s.profileText(ctx, t.Account, prof, t.WorkID)
		pt, profileCut := fitBudget(pt, slotBudgets["profile"])
		sys.WriteString("\n## 账号定位档案\n" + pt)
		profileItem := SlotItem{ID: t.Account.ID.String(), Label: "定位与表达档案", Chars: runeLen(pt), Used: true}
		if includeCXBasis {
			profileHash, err := cxJSONHash(struct {
				Tags     []string `json:"tags"`
				Audience string   `json:"audience"`
				Tone     string   `json:"tone"`
				Banned   []string `json:"banned"`
				Style    string   `json:"style"`
			}{prof.PositioningTags, prof.TargetAudience, prof.PersonaTone, prof.BannedWords, prof.StyleSummary})
			if err != nil {
				return nil, err
			}
			profileItem.ContentHash = profileHash
			profileItem.SourceKind, profileItem.AsOfAt, profileItem.State, profileItem.Purpose = "profile", &prof.UpdatedAt, "unconfirmed", "创作定位"
		}
		p.add(Slot{Name: "profile", Chars: runeLen(pt), Truncated: profileCut, Items: []SlotItem{profileItem}})
		p.Legacy["profile"] = true
		// OPT-A03：旧作风格紧跟账号定位，先定“谁在写、像谁”，再给运营方案等辅助信息。
		if !t.SkipStyle && (!t.StyleSummaryOnly || strings.TrimSpace(prof.StyleSummary) != "") {
			text, sl, n, err := s.styleSlot(ctx, t.Account.ID, prof.StyleSummary)
			if err != nil {
				return nil, err
			}
			if text != "" {
				sys.WriteString("\n## 风格参考\n" + text)
			}
			p.add(sl)
			p.Legacy["style_samples"] = n
			p.Legacy["style_summary"] = prof.StyleSummary != ""
		}
		// BE-05：strategy/mems/prefs/samples 已在上方 errgroup 并行预取（数据依赖图见彼处注释）。
		if strategy != nil {
			brief := strategyBrief(strategy) + "差异化：" + strategy.Differentiation + "\n人设：" + strategy.Persona + "\n屏蔽词：" + strings.Join(strategy.BlockedWords, "、")
			text := truncateRunes(brief, slotBudgets["strategy"])
			sys.WriteString("\n\n## 当前运营方案\n" + text)
			strategyItem := SlotItem{ID: strategy.ID.String(), Label: fmt.Sprintf("运营方案第 %d 版", strategy.Version), Chars: runeLen(text), Used: true}
			if includeCXBasis {
				strategyItem.Revision = int64(strategy.Version)
				strategyItem.SourceKind, strategyItem.AsOfAt, strategyItem.State, strategyItem.Purpose = "strategy", &strategy.CreatedAt, "unconfirmed", "运营方案"
			}
			p.add(Slot{Name: "strategy", Chars: runeLen(text), Truncated: runeLen(brief) > runeLen(text), Items: []SlotItem{strategyItem}})
		}

		if len(mems) > 0 {
			sl := Slot{Name: "memory", Budget: slotBudgets["memory"]}
			var mb strings.Builder
			for _, m := range mems {
				line := "- " + m.Text + "\n"
				used := sl.Chars+runeLen(line) <= sl.Budget
				if used {
					mb.WriteString(line)
					sl.Chars += runeLen(line)
					p.MemoryIDs = append(p.MemoryIDs, m.ID)
				} else {
					sl.Truncated = true
				}
				item := SlotItem{ID: m.ID.String(), Label: truncate(m.Text, 40), Chars: runeLen(m.Text), Used: used}
				if includeCXBasis {
					item.SourceKind, item.AsOfAt, item.State, item.Purpose = "confirmed_memory", &m.UpdatedAt, "unconfirmed", "作者确认的写作记忆"
				}
				sl.Items = append(sl.Items, item)
			}
			if mb.Len() > 0 {
				sys.WriteString("\n## 作者确认过的写作偏好（必须遵守）\n" + mb.String())
			}
			p.add(sl)
		}

		// DEV-SK2 / 23 文档第 7.1 节：技能槽（3600 字含包装），逻辑顺序
		// 规则→账号档案→运营方案→已确认记忆→技能→读者偏好→表现样本→风格。
		// 正文完整装入不截断；无实际使用时不输出空标题（提示词逐字节不变）。
		if snap := skillSnapshotFromCtx(ctx); snap != nil && snap.Assembled && snap.SlotText != "" {
			sys.WriteString("\n\n" + snap.SlotText)
			sl := Slot{Name: "skills", Budget: skillSlotBudget, Chars: snap.SlotChars}
			for _, it := range snap.Items {
				if it.Scope == "personal" {
					// 个人技能在共享 Slot 记录里只显示匿名状态，不携带可定位元数据（10.3 节）。
					sl.Items = append(sl.Items, SlotItem{Label: "个人技能", Chars: it.Chars, Used: it.Used, Reason: reasonOrEmpty(it.Reason)})
					continue
				}
				sl.Items = append(sl.Items, SlotItem{ID: it.ID.String(), Label: it.Name, Chars: it.Chars,
					Used: it.Used, Revision: it.Revision, ContentHash: it.ContentHash, Reason: reasonOrEmpty(it.Reason)})
			}
			p.add(sl)
			p.Legacy["skills_personal_used"] = snap.PersonalUsed
		}

		// DEV-A103：读者数据偏好（来自本账号数据归因的规则结论）只注入指定任务。
		if dataPrefTasks[t.Type] {
			if len(prefs) > 0 {
				sl := Slot{Name: "data_prefs", Budget: slotBudgets["data_prefs"]}
				var pb strings.Builder
				for _, pref := range prefs {
					line := "- " + pref.Conclusion
					if pref.Basis != "" {
						line += "（依据：" + pref.Basis + "）"
					}
					line += "\n"
					used := sl.Chars+runeLen(line) <= sl.Budget
					if used {
						pb.WriteString(line)
						sl.Chars += runeLen(line)
						p.DataPrefIDs = append(p.DataPrefIDs, pref.ID)
					} else {
						sl.Truncated = true
					}
					sl.Items = append(sl.Items, SlotItem{ID: pref.ID.String(), Label: truncate(pref.Conclusion, 40), Chars: runeLen(line), Used: used})
				}
				if pb.Len() > 0 {
					sys.WriteString("\n## 读者数据偏好（来自本账号已录入数据的归因，供参考，不作为事实依据）\n" + pb.String())
				}
				p.add(sl)
			}
		}

		// 高表现样本：只给「决定怎么写」的任务；样本不足 perfTopLimit 篇时不注入，
		// 避免拿一两条数据把模型带偏。统计型结论另走 data_prefs。
		if perfTasks[t.Type] {
			if len(samples) >= perfTopLimit {
				// D-232 §4.9 第 4 段「历史表现」预算 600。
				text, perfCut := fitBudget(performanceText(samples), slotBudgets["performance"])
				sys.WriteString("\n## 本号表现较好的作品（只参考标题和开头的写法，不要复用其中的事实或原句）\n" + text)
				items := make([]SlotItem, 0, len(samples))
				for _, sample := range samples {
					items = append(items, SlotItem{ID: sample.WorkID.String(), Label: "《" + sample.Title + "》", Chars: runeLen(sample.Opening), Used: true})
				}
				p.add(Slot{Name: "performance", Budget: slotBudgets["performance"], Chars: runeLen(text), Truncated: perfCut, Items: items})
			}
		}
		// D-232 §4.9 第 5 段：当前作品（Def.AIBrief 结构约定 + 模板 prompt_addon，预算 600）；
		// 无当前作品时替换为「平台可用形态 + 各形态一句话适用场景」（总长 ≤600）。
		var workBrief string
		if hasWork {
			var wb strings.Builder
			wb.WriteString("## 当前作品\n")
			fmt.Fprintf(&wb, "当前作品形态：%s（%s）\n", platformfmt.FormatLabel(t.Account.Platform, targetFormat), targetFormat)
			if targetFamily != "" {
				wb.WriteString("形态族：" + targetFamily + "\n")
			}
			if brief := platformfmt.AIBrief(t.Account.Platform, targetFormat); brief != "" {
				wb.WriteString("结构约定：" + brief + "\n")
			}
			if strings.TrimSpace(templateAddon) != "" {
				wb.WriteString("模板补充要求：" + strings.TrimSpace(templateAddon) + "\n")
			}
			workBrief = wb.String()
		} else {
			workBrief = platformFormatScenarios(t.Account.Platform)
		}
		// 当前作品预算 500；无当前作品时替换为适用场景，预算 600（§4.9 表 + 说明行）。
		workBriefBudget := slotBudgets["work_brief"]
		if !hasWork {
			workBriefBudget = 600
		}
		workBrief, workBriefCut := fitBudget(workBrief, workBriefBudget)
		sys.WriteString("\n" + workBrief)
		p.add(Slot{Name: "work_brief", Budget: workBriefBudget, Chars: runeLen(workBrief), Truncated: workBriefCut,
			Items: []SlotItem{{Label: "当前作品", Chars: runeLen(workBrief), Used: true}}})
	}

	if t.Account != nil && (strings.HasPrefix(t.Type, "section_") || t.Type == "outline") {
		text, items := s.referenceMethods(ctx, t.Account.ID)
		if text != "" {
			usr.WriteString("## 参考结构（只借鉴方法，不复用事实或原句）\n" + text)
			p.add(Slot{Name: "references", Budget: 1200, Chars: runeLen(text), Items: items})
		}
	}

	// OPT-A03：先给旧作风格，再给本次勾选素材，最后给作品核心观点与大纲。
	if t.History != "" && t.Account != nil && s.userPrefs(ctx).UseHistory {
		hits, err := s.retrieveHistory(ctx, t.Account, t.History, t.WorkID, 2)
		if err == nil && len(hits) > 0 {
			sl := Slot{Name: "history", Budget: slotBudgets["history"]}
			var hb strings.Builder
			for _, h := range hits {
				block := fmt.Sprintf("《%s》%s：\n%s\n\n", h.Title, h.Heading, h.Excerpt)
				used := sl.Chars+runeLen(block) <= sl.Budget
				if used {
					hb.WriteString(block)
					sl.Chars += runeLen(block)
				} else {
					sl.Truncated = true
				}
				item := SlotItem{ID: h.ID, Label: "《" + h.Title + "》" + h.Heading, Chars: runeLen(h.Excerpt), Used: used}
				if includeCXBasis {
					item.Revision = h.Revision
					item.SourceKind, item.AsOfAt, item.State, item.Purpose = "work_section", &h.UpdatedAt, "unconfirmed", "历史段落写法参考"
				}
				sl.Items = append(sl.Items, item)
			}
			if hb.Len() > 0 {
				usr.WriteString("## 本账号以前写过的相似段落（只参考结构和语气，不复用其中的事实）\n" + hb.String())
			}
			p.add(sl)
		}
	}

	if len(t.Materials) > 0 {
		var accountID *uuid.UUID
		if t.Account != nil {
			accountID = &t.Account.ID
		}
		text, sl, names, err := s.materialsSlot(ctx, accountID, t.Materials, includeCXBasis)
		if err != nil {
			return nil, err
		}
		if text != "" {
			usr.WriteString(text + "\n")
		}
		p.add(sl)
		p.Legacy["materials"] = names
	}

	if t.Work != "" || t.Neighbors != "" {
		budget := slotBudgets["work"]
		main, neigh := t.Work, t.Neighbors
		sl := Slot{Name: "work", Budget: budget}
		if runeLen(main)+runeLen(neigh) > budget {
			sl.Truncated = neigh != ""
			// truncate appends "…", so leave one rune for it.
			room := budget - runeLen(main) - 1
			if room <= 0 {
				neigh = ""
			} else {
				neigh = truncate(neigh, room)
			}
		}
		sl.Chars = runeLen(main) + runeLen(neigh)
		if main != "" {
			sl.Items = append(sl.Items, SlotItem{Label: "观点与大纲", Chars: runeLen(main), Used: true})
		}
		if t.Neighbors != "" {
			sl.Items = append(sl.Items, SlotItem{Label: "相邻段落", Chars: runeLen(neigh), Used: neigh != ""})
		}
		usr.WriteString(main)
		if neigh != "" {
			usr.WriteString("\n" + neigh)
		}
		usr.WriteString("\n")
		p.add(sl)
	}

	// OPT-A03：任务规则放在素材与作品核心之后，避免长模板先占住模型注意力；
	// UserRest 从这里开始，仍只包含可编辑指令与用户原话。
	restStart := 0
	var taskInstruction string
	var taskInstructionVersion int
	if t.TaskPrompt != nil {
		taskInstruction, taskInstructionVersion = t.TaskPrompt.Content, t.TaskPrompt.Version
	} else {
		taskInstruction, taskInstructionVersion = s.loadTaskInstruction(ctx, t.Type)
	}
	if instr, ver := taskInstruction, taskInstructionVersion; instr != "" {
		used := []rune(instr)
		sl := Slot{Name: "task_instruction", Chars: len(used)}
		usr.WriteString(instructionBlock(instr))
		restStart = usr.Len()
		sl.Items = []SlotItem{{ID: t.Type, Label: fmt.Sprintf("%s v%d", t.Type, ver), Chars: len(used), Used: true}}
		p.add(sl)
		p.Legacy["prompt_template"] = t.Type
		p.Legacy["prompt_template_version"] = ver
	}

	if instr := strings.TrimSpace(t.Instruction); instr != "" {
		budget := slotBudgets["user_instruction"]
		sl := Slot{Name: "user_instruction", Chars: runeLen(instr)}
		if runeLen(instr) > budget {
			instr = truncate(instr, budget-1)
			sl.Truncated = true
		}
		usr.WriteString("## 作者本次的补充要求\n作者补充要求：" + instr + "\n\n")
		sl.Items = []SlotItem{{Label: truncate(instr, 40), Chars: runeLen(instr), Used: true}}
		p.add(sl)
		p.Instruction = instr
	}

	usr.WriteString(t.User)
	usr.WriteString("\n\n任务：" + t.Type)
	p.System, p.User = sys.String(), usr.String()
	p.UserRest = p.User[restStart:]
	p.Temperature = s.taskTemperature(ctx, t.Type, t.JSON)
	s.logContextPackAssemble(ctx, t, started, prefetchMs, cacheHit)
	return p, nil
}

// logContextPackAssemble 是 DEEP-05 / BE-05 项 3：组装耗时结构化 Info（无正文、无密钥）。
// cache_hits/misses/size 取自累计计数器，供定向测与 4.3 度量口径对照。
func (s *Server) logContextPackAssemble(ctx context.Context, t aiTask, started time.Time, prefetchMs float64, cacheHit bool) {
	hits, misses, size := 0, 0, 0
	if s != nil && s.contextPacks != nil {
		hits, misses, size = s.contextPacks.stats()
	}
	workspaceID, accountID := "", ""
	if id := ident(ctx); id != nil && id.WorkspaceID != uuid.Nil {
		workspaceID = id.WorkspaceID.String()
	}
	if t.Account != nil {
		accountID = t.Account.ID.String()
	}
	slog.InfoContext(ctx, "context pack assemble",
		"task_type", t.Type,
		"workspace_id", workspaceID,
		"account_id", accountID,
		"duration_ms", float64(s.now().Sub(started))/float64(time.Millisecond),
		"prefetch_ms", prefetchMs,
		"cache_hit", cacheHit,
		"cache_hits", hits,
		"cache_misses", misses,
		"cache_size", size,
		"bare", t.Bare,
	)
}

// skillSnapshotFromCtx 读取本次动作的技能快照（若存在）。
func skillSnapshotFromCtx(ctx context.Context) *SkillSnapshot {
	h, _ := ctx.Value(skillSnapshotCtxKey{}).(*skillSnapshotHolder)
	if h == nil {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.snap
}

func reasonOrEmpty(r *string) string {
	if r == nil {
		return ""
	}
	return *r
}

func instructionBlock(instr string) string {
	if strings.TrimSpace(instr) == "" {
		return ""
	}
	return "## 任务指令\n" + strings.TrimSpace(instr) + "\n\n"
}

func (s *Server) styleSlot(ctx context.Context, accountID uuid.UUID, summary string) (string, Slot, int, error) {
	sl := Slot{Name: "style", Budget: slotBudgets["style"]}
	if strings.TrimSpace(summary) != "" {
		text := "风格摘要：\n" + truncate(summary, sl.Budget)
		sl.Chars = runeLen(text)
		sl.Items = []SlotItem{{Label: "风格摘要", Chars: runeLen(summary), Used: true}}
		return text, sl, 0, nil
	}
	rows, err := s.db.Query(ctx, `SELECT id, title, content_md FROM style_sample WHERE account_id=$1 AND deleted_at IS NULL
		ORDER BY created_at DESC LIMIT 10`, accountID)
	if err != nil {
		return "", sl, 0, err
	}
	defer rows.Close()
	var b strings.Builder
	n := 0
	for rows.Next() {
		var id uuid.UUID
		var title, content string
		if err := rows.Scan(&id, &title, &content); err != nil {
			return "", sl, 0, err
		}
		excerpt := truncateRunes(content, 800)
		used := sl.Chars+runeLen(excerpt) <= sl.Budget
		if used {
			fmt.Fprintf(&b, "《%s》片段：\n%s\n\n", title, excerpt)
			sl.Chars += runeLen(excerpt)
			n++
		} else {
			sl.Truncated = true
		}
		sl.Items = append(sl.Items, SlotItem{ID: id.String(), Label: "《" + title + "》", Chars: runeLen(content), Used: used})
	}
	if n == 0 {
		return "", sl, 0, rows.Err()
	}
	return "风格样本（只模仿语气、句式和结构，不复用其中的事实）：\n" + b.String(), sl, n, rows.Err()
}

var materialKindNames = map[string]string{"experience": "经历", "opinion": "观点", "case": "案例", "data": "数据"}

// materialsSlot preserves every selected material in the caller's order.
func (s *Server) materialsSlot(ctx context.Context, accountID *uuid.UUID, ids []uuid.UUID, includeCXBasis bool) (string, Slot, []string, error) {
	sl := Slot{Name: "materials"}
	rows, err := s.db.Query(ctx, `SELECT id, kind, content, source, updated_at FROM material WHERE id = ANY($1) AND workspace_id=$2 AND deleted_at IS NULL
		AND (account_id IS NULL OR account_id=$3)`, ids, ident(ctx).WorkspaceID, accountID)
	if err != nil {
		return "", sl, nil, err
	}
	type mat struct {
		kind, content, source string
		updatedAt             time.Time
	}
	found := map[uuid.UUID]mat{}
	for rows.Next() {
		var id uuid.UUID
		var m mat
		if err := rows.Scan(&id, &m.kind, &m.content, &m.source, &m.updatedAt); err != nil {
			rows.Close()
			return "", sl, nil, err
		}
		found[id] = m
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return "", sl, nil, err
	}
	var b strings.Builder
	names := []string{}
	seen := map[uuid.UUID]bool{}
	for _, id := range ids {
		m, ok := found[id]
		if !ok || seen[id] {
			continue
		}
		seen[id] = true
		line := externalBlock("素材", id.String(), map[string]string{"kind": materialKindNames[m.kind], "content": m.content, "source": m.source})
		b.WriteString(line)
		sl.Chars += runeLen(line)
		names = append(names, truncate(m.content, 16))
		item := SlotItem{ID: id.String(), Label: truncate(m.content, 40), Chars: runeLen(m.content), Used: true}
		if includeCXBasis {
			item.SourceKind, item.AsOfAt, item.State, item.Purpose = "material", &m.updatedAt, "unconfirmed", "创作素材"
		}
		sl.Items = append(sl.Items, item)
	}
	if b.Len() == 0 {
		return "", sl, names, nil
	}
	return "## 作者提供的素材（唯一的事实来源）\n" + b.String(), sl, names, nil
}
