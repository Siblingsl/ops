package app

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

// DEEP-03 第二刀：同账号已启用公共技能的只读语义重叠提示；不改绑定、不改 resolve 入选基数。
// B-08 / UB-08-1：按 docs/23 §16.6 冲突类别扩展组合体检——
// 同任务冲突、指令矛盾、平台/形态不匹配、预算超限；结果仍为只读建议，不进入 resolveSkillSet 排除。

const skillComboOverlapThreshold = 0.45

// 冲突类别（docs/23 §16.6）。
const (
	comboCategoryOverlap        = "instruction_overlap"       // 指令正文高重叠（既有 Jaccard）
	comboCategorySameTask       = "same_task_conflict"        // 同任务冲突
	comboCategoryContradiction  = "instruction_contradiction" // 指令矛盾
	comboCategoryPlatformFormat = "platform_format_mismatch"  // 平台/形态不匹配
	comboCategoryBudget         = "budget_exceeded"           // 预算超限
)

type skillOutcomeBrief struct {
	Uses      int     `json:"uses"`
	Adopted   int     `json:"adopted"`
	AdoptRate float64 `json:"adopt_rate"`
}

type skillComboWarning struct {
	AccountID               uuid.UUID         `json:"account_id"`
	AccountName             string            `json:"account_name,omitempty"`
	OtherSkillID            uuid.UUID         `json:"other_skill_id"`
	OtherName               string            `json:"other_name"`
	Category                string            `json:"category"`
	Score                   float64           `json:"score"`
	Reason                  string            `json:"reason"`
	OutcomeSelf             skillOutcomeBrief `json:"outcome_self"`
	OutcomeOther            skillOutcomeBrief `json:"outcome_other"`
	SuggestedExcludeSkillID uuid.UUID         `json:"suggested_exclude_skill_id"`
}

// skillInstructionOverlapScore：规范化 token Jaccard，仅用指令正文；确定性、无 IO。
func skillInstructionOverlapScore(a, b string) float64 {
	return jaccard(terms(a), terms(b))
}

// suggestedExcludeSkillID：较弱者 = 更低 adopt_rate；平手看更少 uses；再平手按 UUID 字典序较大者。
func suggestedExcludeSkillID(selfID, otherID uuid.UUID, selfOut, otherOut skillOutcomeBrief) uuid.UUID {
	if selfOut.AdoptRate < otherOut.AdoptRate {
		return selfID
	}
	if otherOut.AdoptRate < selfOut.AdoptRate {
		return otherID
	}
	if selfOut.Uses < otherOut.Uses {
		return selfID
	}
	if otherOut.Uses < selfOut.Uses {
		return otherID
	}
	if selfID.String() > otherID.String() {
		return selfID
	}
	return otherID
}

func skillOutcomeToBrief(h skillOutcomeHistory) skillOutcomeBrief {
	return skillOutcomeBrief{Uses: h.Uses, Adopted: h.Adopted, AdoptRate: h.AdoptRate}
}

type skillComboPeer struct {
	ID             uuid.UUID
	Name           string
	Instructions   string
	Platforms      []string
	ContentFormats []string
	TaskTypes      []string
}

// 指令极性启发式：约束/禁止标记 vs 允许/建议标记；差值为正偏约束，为负偏允许。
// 仅用于只读矛盾提示，不进入解析与写入；确定性、无 IO。
var comboForbidMarkers = []string{"禁止", "不得", "不准", "严禁", "不要", "别用", "must not", "never", "do not"}
var comboPermitMarkers = []string{"可以", "允许", "建议", "不妨", "可参考", "may", "can", "feel free"}

func instructionPolarity(s string) int {
	lower := strings.ToLower(s)
	score := 0
	for _, m := range comboForbidMarkers {
		if strings.Contains(lower, m) {
			score--
		}
	}
	for _, m := range comboPermitMarkers {
		if strings.Contains(lower, m) {
			score++
		}
	}
	return score
}

func sharedTaskTypes(a, b []string) []string {
	seen := map[string]bool{}
	for _, t := range a {
		seen[t] = true
	}
	var out []string
	for _, t := range b {
		if seen[t] {
			out = append(out, t)
			seen[t] = false
		}
	}
	sort.Strings(out)
	return out
}

func disjointEnum(a, b []string) bool {
	if len(a) == 0 || len(b) == 0 {
		return false
	}
	seen := map[string]bool{}
	for _, x := range a {
		seen[x] = true
	}
	for _, x := range b {
		if seen[x] {
			return false
		}
	}
	return true
}

// evaluateComboCategories 纯函数：返回 self 与 peer 之间命中的冲突类别（有序、去重、确定性）。
// score 为指令 token Jaccard；类别判定不读取指令正文以外的隐私字段，响应也不回传正文。
func evaluateComboCategories(self, peer skillComboPeer, score float64) []string {
	cats := []string{}
	overlap := score >= skillComboOverlapThreshold
	if overlap {
		cats = append(cats, comboCategoryOverlap)
	}
	shared := sharedTaskTypes(self.TaskTypes, peer.TaskTypes)
	if overlap && len(shared) > 0 {
		cats = append(cats, comboCategorySameTask)
	}
	// 指令矛盾：同一任务上极性方向相反（一条偏约束/禁止，另一条偏允许/建议）。
	if len(shared) > 0 {
		ps, pp := instructionPolarity(self.Instructions), instructionPolarity(peer.Instructions)
		if ps*pp < 0 && absInt(ps) >= 1 && absInt(pp) >= 1 {
			cats = append(cats, comboCategoryContradiction)
		}
	}
	if disjointEnum(self.Platforms, peer.Platforms) || disjointEnum(self.ContentFormats, peer.ContentFormats) {
		cats = append(cats, comboCategoryPlatformFormat)
	}
	if utf8.RuneCountInString(self.Instructions)+utf8.RuneCountInString(peer.Instructions) > skillSlotBudget {
		cats = append(cats, comboCategoryBudget)
	}
	return cats
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

// comboCategoryReason 生成可读体检结论；只引用类别与计数，不回传指令正文。
func comboCategoryReason(category string, self, peer skillComboPeer, score float64, shared []string) string {
	switch category {
	case comboCategoryOverlap:
		return fmt.Sprintf("指令正文 token 重叠 %.0f%%，可能方法冲突", score*100)
	case comboCategorySameTask:
		task := strings.Join(shared, "、")
		return fmt.Sprintf("两条技能同时适用于任务「%s」，指令高度重叠，存在同任务冲突", task)
	case comboCategoryContradiction:
		return "两条技能对同一任务的要求方向相反（一条约束/禁止，另一条允许/建议），可能指令矛盾"
	case comboCategoryPlatformFormat:
		return "两条技能面向的平台或作品形态互不相交，装配到同一账号时可能命中不同目标"
	case comboCategoryBudget:
		total := utf8.RuneCountInString(self.Instructions) + utf8.RuneCountInString(peer.Instructions)
		return fmt.Sprintf("两条技能指令合计 %d 字，超出单槽预算 %d 字，装配时可能被预算截断", total, skillSlotBudget)
	}
	return "组合体检提示"
}

// loadSkillComboWarnings 扫描当前技能在公共分区绑定的账号上，与其他已启用公共技能的指令重叠/冲突。
// 个人技能不参与（既不作主体提示，也不作 peer）；响应不含任何指令正文。
func (s *Server) loadSkillComboWarnings(ctx context.Context, workspaceID uuid.UUID, d *skillDef, bindings []skillImpactBinding) ([]skillComboWarning, error) {
	out := []skillComboWarning{}
	if d == nil || d.Scope == "personal" || d.Fields.Instructions == "" {
		return out, nil
	}
	accounts := map[uuid.UUID]string{}
	for _, b := range bindings {
		if b.AudienceUID != nil {
			continue // 个人分区绑定不参与组合体检
		}
		if _, ok := accounts[b.AccountID]; ok {
			continue
		}
		var name string
		_ = s.db.QueryRow(ctx, `SELECT name FROM platform_account WHERE id=$1`, b.AccountID).Scan(&name)
		accounts[b.AccountID] = name
	}
	if len(accounts) == 0 {
		return out, nil
	}
	selfHist, err := s.loadSkillOutcomeHistory(ctx, workspaceID, d.ID)
	if err != nil {
		return nil, err
	}
	selfBrief := skillOutcomeToBrief(selfHist)
	selfPeer := skillComboPeer{
		ID: d.ID, Name: d.Fields.Name, Instructions: d.Fields.Instructions,
		Platforms: d.Fields.Platforms, ContentFormats: d.Fields.ContentFormats, TaskTypes: d.Fields.TaskTypes,
	}
	selfTokens := terms(d.Fields.Instructions)

	accIDs := make([]uuid.UUID, 0, len(accounts))
	for id := range accounts {
		accIDs = append(accIDs, id)
	}
	sort.Slice(accIDs, func(i, j int) bool { return accIDs[i].String() < accIDs[j].String() })

	for _, accID := range accIDs {
		peers, err := s.loadPublicEnabledSkillPeers(ctx, accID, d.ID)
		if err != nil {
			return nil, err
		}
		combinedChars := utf8.RuneCountInString(d.Fields.Instructions)
		for _, peer := range peers {
			score := jaccard(selfTokens, terms(peer.Instructions))
			otherHist, err := s.loadSkillOutcomeHistory(ctx, workspaceID, peer.ID)
			if err != nil {
				return nil, err
			}
			otherBrief := skillOutcomeToBrief(otherHist)
			score = math.Round(score*10000) / 10000
			shared := sharedTaskTypes(selfPeer.TaskTypes, peer.TaskTypes)
			for _, category := range evaluateComboCategories(selfPeer, peer, score) {
				out = append(out, skillComboWarning{
					AccountID:               accID,
					AccountName:             accounts[accID],
					OtherSkillID:            peer.ID,
					OtherName:               peer.Name,
					Category:                category,
					Score:                   score,
					Reason:                  comboCategoryReason(category, selfPeer, peer, score, shared),
					OutcomeSelf:             selfBrief,
					OutcomeOther:            otherBrief,
					SuggestedExcludeSkillID: suggestedExcludeSkillID(d.ID, peer.ID, selfBrief, otherBrief),
				})
			}
			combinedChars += utf8.RuneCountInString(peer.Instructions)
		}
		// 账号级预算超限：主体 + 全部已启用公共 peer 合计超出单槽预算。
		if combinedChars > skillSlotBudget {
			out = append(out, skillComboWarning{
				AccountID:               accID,
				AccountName:             accounts[accID],
				OtherSkillID:            uuid.Nil,
				OtherName:               "",
				Category:                comboCategoryBudget,
				Score:                   0,
				Reason:                  fmt.Sprintf("该账号已启用技能指令合计 %d 字，超出单槽预算 %d 字，装配时可能被预算截断", combinedChars, skillSlotBudget),
				OutcomeSelf:             selfBrief,
				OutcomeOther:            skillOutcomeBrief{},
				SuggestedExcludeSkillID: uuid.Nil,
			})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].AccountID != out[j].AccountID {
			return out[i].AccountID.String() < out[j].AccountID.String()
		}
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		return out[i].OtherSkillID.String() < out[j].OtherSkillID.String()
	})
	return out, nil
}

// loadPublicEnabledSkillPeers：同账号公共分区已启用、且非个人定义的技能（不含主体）。
func (s *Server) loadPublicEnabledSkillPeers(ctx context.Context, accountID, selfID uuid.UUID) ([]skillComboPeer, error) {
	rows, err := s.db.Query(ctx, `
		SELECT s.id, s.name, s.instructions, s.platforms, s.content_formats, s.task_types
		FROM skill_binding b
		JOIN skill s ON s.id = b.skill_id
		WHERE b.account_id=$1
		  AND b.audience_user_id IS NULL
		  AND b.skill_id IS NOT NULL
		  AND b.skill_id <> $2
		  AND s.user_id IS NULL
		  AND s.status = 'active'
		ORDER BY s.id`, accountID, selfID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var peers []skillComboPeer
	for rows.Next() {
		var p skillComboPeer
		if err := rows.Scan(&p.ID, &p.Name, &p.Instructions, &p.Platforms, &p.ContentFormats, &p.TaskTypes); err != nil {
			return nil, err
		}
		peers = append(peers, p)
	}
	return peers, rows.Err()
}
