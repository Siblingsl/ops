package app

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"sort"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DEEP-03：技能效果归因旁路。只聚合公共技能 ID，不进 lastPacks，不存个人正文。

type skillOutcomeHistory struct {
	Uses      int                    `json:"uses"`
	Adopted   int                    `json:"adopted"`
	Published int                    `json:"published"`
	AdoptRate float64                `json:"adopt_rate"`
	ByTask    []skillOutcomeTaskStat `json:"by_task"`
}

type skillOutcomeTaskStat struct {
	TaskType  string  `json:"task_type"`
	Uses      int     `json:"uses"`
	Adopted   int     `json:"adopted"`
	Published int     `json:"published"`
	AdoptRate float64 `json:"adopt_rate"`
}

// recordSkillOutcomesFromSnap 在 ai_call 成功后旁路写入：仅 PublicItems 且 Used=true。
func (s *Server) recordSkillOutcomesFromSnap(ctx context.Context, callID uuid.UUID, workID *uuid.UUID, taskType string, snap *SkillSnapshot) {
	if snap == nil || callID == uuid.Nil {
		return
	}
	ws := snap.Input.WorkspaceID
	if ws == uuid.Nil {
		if id := ident(ctx); id != nil {
			ws = id.WorkspaceID
		}
	}
	if ws == uuid.Nil {
		return
	}
	for _, it := range snap.PublicItems {
		if !it.Used || it.ID == uuid.Nil || it.Scope == "personal" {
			continue
		}
		_, err := s.db.Exec(context.WithoutCancel(ctx), `
			INSERT INTO skill_outcome (workspace_id, skill_id, task_type, ai_call_id, work_id)
			VALUES ($1,$2,$3,$4,$5)
			ON CONFLICT (ai_call_id, skill_id) WHERE ai_call_id IS NOT NULL DO NOTHING`,
			ws, it.ID, taskType, callID, workID)
		if err != nil {
			slog.Warn("skill_outcome 采样失败", "err", err, "skill_id", it.ID, "ai_call_id", callID)
		}
	}
}

// markSkillOutcomesAdopted 在 ai_feedback 为 accepted/edited 时旁路打标。
func (s *Server) markSkillOutcomesAdopted(ctx context.Context, callID uuid.UUID) {
	if callID == uuid.Nil {
		return
	}
	_, err := s.db.Exec(context.WithoutCancel(ctx), `
		UPDATE skill_outcome SET adopted=true, updated_at=now()
		WHERE ai_call_id=$1 AND adopted=false`, callID)
	if err != nil {
		slog.Warn("skill_outcome 采用标记失败", "err", err, "ai_call_id", callID)
	}
}

// markSkillOutcomesPublishedTx 作品标记已发布时，把关联 ai_call 的 outcome 打 published。
// 只写聚合标记与极简 metric_snapshot（ID/状态），不含正文。
func (s *Server) markSkillOutcomesPublishedTx(ctx context.Context, tx pgx.Tx, workID uuid.UUID) error {
	snap, _ := json.Marshal(map[string]any{"work_id": workID, "status": "published"})
	_, err := tx.Exec(ctx, `
		UPDATE skill_outcome o SET published=true, metric_snapshot=$2, updated_at=now()
		FROM ai_call c
		WHERE o.ai_call_id=c.id AND c.work_id=$1 AND o.published=false`,
		workID, snap)
	return err
}

// skillOutcomeWeights 按工作区+任务类型汇总有效性权重；查询失败返回空表，不阻断解析。
// 权重：uses + 2*adopted + 3*published；仅用于同层同 priority 的次级排序。
func skillOutcomeWeights(ctx context.Context, q skillQuerier, workspaceID uuid.UUID, taskType string, ids []uuid.UUID) map[uuid.UUID]int64 {
	out := map[uuid.UUID]int64{}
	if workspaceID == uuid.Nil || len(ids) == 0 {
		return out
	}
	rows, err := q.Query(ctx, `
		SELECT skill_id,
			count(*)::bigint + 2*count(*) FILTER (WHERE adopted)::bigint + 3*count(*) FILTER (WHERE published)::bigint
		FROM skill_outcome
		WHERE workspace_id=$1 AND skill_id = ANY($2) AND ($3='' OR task_type=$3)
		GROUP BY skill_id`, workspaceID, ids, taskType)
	if err != nil {
		slog.Warn("skill_outcome 权重查询失败", "err", err)
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var w int64
		if err := rows.Scan(&id, &w); err != nil {
			slog.Warn("skill_outcome 权重扫描失败", "err", err)
			return out
		}
		out[id] = w
	}
	return out
}

func (s *Server) loadSkillOutcomeHistory(ctx context.Context, workspaceID, skillID uuid.UUID) (skillOutcomeHistory, error) {
	h := skillOutcomeHistory{ByTask: []skillOutcomeTaskStat{}}
	rows, err := s.db.Query(ctx, `
		SELECT task_type, count(*)::int, count(*) FILTER (WHERE adopted)::int, count(*) FILTER (WHERE published)::int
		FROM skill_outcome
		WHERE workspace_id=$1 AND skill_id=$2
		GROUP BY task_type
		ORDER BY task_type`, workspaceID, skillID)
	if err != nil {
		return h, err
	}
	defer rows.Close()
	for rows.Next() {
		var st skillOutcomeTaskStat
		if err := rows.Scan(&st.TaskType, &st.Uses, &st.Adopted, &st.Published); err != nil {
			return h, err
		}
		if st.Uses > 0 {
			st.AdoptRate = float64(st.Adopted) / float64(st.Uses)
		}
		h.Uses += st.Uses
		h.Adopted += st.Adopted
		h.Published += st.Published
		h.ByTask = append(h.ByTask, st)
	}
	if err := rows.Err(); err != nil {
		return h, err
	}
	if h.Uses > 0 {
		h.AdoptRate = float64(h.Adopted) / float64(h.Uses)
	}
	return h, nil
}

// ---------- B-08 / UB-08-2：候选集 A/B 排除原因旁路记录（只读建议，不自动切换） ----------

type skillExclusionRecord struct {
	WorkspaceID uuid.UUID
	AccountID   *uuid.UUID
	SkillID     uuid.UUID
	TaskType    string
	Bucket      string
	Reason      string
	AICallID    *uuid.UUID
}

// recordSkillExclusions 旁路记录被候选集过滤掉的公共技能及原因；个人技能不记录（隐私边界）。
// 写入失败只告警，不阻断解析与生成链路；不据此自动启用/停用或切换技能。
func (s *Server) recordSkillExclusions(ctx context.Context, recs []skillExclusionRecord) {
	for _, rec := range recs {
		if rec.WorkspaceID == uuid.Nil || rec.SkillID == uuid.Nil || rec.Reason == "" {
			continue
		}
		_, err := s.db.Exec(context.WithoutCancel(ctx), `
			INSERT INTO skill_exclusion_log (workspace_id, account_id, skill_id, task_type, bucket, exclusion_reason, ai_call_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7)`,
			rec.WorkspaceID, rec.AccountID, rec.SkillID, rec.TaskType, rec.Bucket, rec.Reason, rec.AICallID)
		if err != nil {
			slog.Warn("skill_exclusion_log 记录失败", "err", err, "skill_id", rec.SkillID)
		}
	}
}

// buildExclusionRecords 从解析候选集提取被过滤项；个人技能、通过过滤项不进入记录。
func buildExclusionRecords(in SkillResolveInput, items []SkillResolvedItem) []skillExclusionRecord {
	recs := []skillExclusionRecord{}
	if in.WorkspaceID == uuid.Nil {
		return recs
	}
	for _, it := range items {
		if it.Def == nil || it.Reason == "" {
			continue
		}
		if it.Def.Scope == "personal" {
			continue
		}
		var accountID *uuid.UUID
		if in.Account != nil {
			aid := in.Account.ID
			accountID = &aid
		}
		recs = append(recs, skillExclusionRecord{
			WorkspaceID: in.WorkspaceID,
			AccountID:   accountID,
			SkillID:     it.Def.ID,
			TaskType:    in.TaskType,
			Reason:      it.Reason,
		})
	}
	return recs
}

type skillABSkillStat struct {
	SkillID   uuid.UUID      `json:"skill_id"`
	Name      string         `json:"name"`
	Excluded  int            `json:"excluded"`
	Adopted   int            `json:"adopted"`
	AdoptRate float64        `json:"adopt_rate"`
	Reasons   map[string]int `json:"reasons"`
	ByBucket  map[string]int `json:"by_bucket"`
}

// getSkillABExperiment 只读返回当前工作区候选集排除原因与后续采用率对照；
// 不返回个人技能正文，不提供任何写入/批量切换入口。
func (s *Server) getSkillABExperiment(w http.ResponseWriter, r *http.Request) error {
	idv := ident(r.Context())
	if idv == nil || idv.WorkspaceID == uuid.Nil {
		return apiErr(401, "unauthorized", "会话无效")
	}
	wsID := idv.WorkspaceID

	type agg struct {
		excluded int
		reasons  map[string]int
		byBucket map[string]int
	}
	stats := map[uuid.UUID]*agg{}
	rows, err := s.db.Query(r.Context(), `
		SELECT skill_id, exclusion_reason, bucket, count(*)::int
		FROM skill_exclusion_log
		WHERE workspace_id=$1
		GROUP BY skill_id, exclusion_reason, bucket`, wsID)
	if err != nil {
		return err
	}
	defer rows.Close()
	names := map[uuid.UUID]string{}
	for rows.Next() {
		var skillID uuid.UUID
		var reason, bucket string
		var n int
		if err := rows.Scan(&skillID, &reason, &bucket, &n); err != nil {
			return err
		}
		st, ok := stats[skillID]
		if !ok {
			st = &agg{reasons: map[string]int{}, byBucket: map[string]int{}}
			stats[skillID] = st
		}
		st.excluded += n
		st.reasons[reason] += n
		st.byBucket[bucket] += n
	}
	if err := rows.Err(); err != nil {
		return err
	}

	adopted := map[uuid.UUID]int{}
	aRows, err := s.db.Query(r.Context(), `
		SELECT skill_id, count(*)::int
		FROM skill_outcome
		WHERE workspace_id=$1 AND adopted
		GROUP BY skill_id`, wsID)
	if err != nil {
		return err
	}
	defer aRows.Close()
	for aRows.Next() {
		var skillID uuid.UUID
		var n int
		if err := aRows.Scan(&skillID, &n); err != nil {
			return err
		}
		adopted[skillID] = n
	}
	if err := aRows.Err(); err != nil {
		return err
	}

	// 技能名来自公共定义；个人技能不进本表，名字缺失时留空。
	nameRows, err := s.db.Query(r.Context(), `SELECT id, name FROM skill WHERE workspace_id=$1`, wsID)
	if err != nil {
		return err
	}
	defer nameRows.Close()
	for nameRows.Next() {
		var id uuid.UUID
		var name string
		if err := nameRows.Scan(&id, &name); err != nil {
			return err
		}
		names[id] = name
	}

	out := []skillABSkillStat{}
	for skillID, st := range stats {
		ad := adopted[skillID]
		rate := 0.0
		if st.excluded > 0 {
			rate = float64(ad) / float64(st.excluded)
		}
		out = append(out, skillABSkillStat{
			SkillID:   skillID,
			Name:      names[skillID],
			Excluded:  st.excluded,
			Adopted:   ad,
			AdoptRate: rate,
			Reasons:   st.reasons,
			ByBucket:  st.byBucket,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Excluded != out[j].Excluded {
			return out[i].Excluded > out[j].Excluded
		}
		return out[i].SkillID.String() < out[j].SkillID.String()
	})
	return ok(w, map[string]any{"skills": out})
}

// registerSkillExperimentRoutes 供 UINT-W2 接线挂载；本工单不改 server.go / 路由登记表。
func (s *Server) registerSkillExperimentRoutes(r chi.Router) {
	r.Get("/skills/experiment/ab", s.h(s.getSkillABExperiment))
}
