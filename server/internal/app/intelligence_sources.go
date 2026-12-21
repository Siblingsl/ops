package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"ops/internal/reddit"
)

// A-07 / UA-07-5：情报雷达来源配置与受控刷新。
// 来源 CRUD 要求 Owner；信号消费要求 Editor（见 docs/44 §6.1）。

// registerIntelligenceRoutes 登记情报引擎全部路由；由 UINT-W3 在 server.go 路由组内调用。
func (s *Server) registerIntelligenceRoutes(r chi.Router) {
	r.Get("/intelligence/presets", s.h(s.listIntelligencePresets))
	r.Get("/intelligence/sources", s.h(s.listIntelligenceSources))
	r.Post("/intelligence/sources", s.h(s.createIntelligenceSource))
	r.Patch("/intelligence/sources/{id}", s.h(s.patchIntelligenceSource))
	r.Post("/intelligence/sources/{id}/refresh", s.h(s.refreshIntelligenceSource))

	r.Get("/intelligence/signals", s.h(s.listIntelligenceSignals))
	r.Post("/intelligence/signals/capture-url", s.h(s.captureURLSignal))
	r.Post("/intelligence/signals/desktop-capture", s.h(s.desktopCaptureSignal))
	r.Post("/intelligence/signals/{id}/synthesize", s.h(s.synthesizeIntelligenceSignal))
	r.Post("/intelligence/signals/{id}/adopt-topic", s.h(s.adoptSignalTopic))
	r.Post("/intelligence/signals/{id}/save-material", s.h(s.saveSignalMaterial))
	r.Post("/intelligence/signals/{id}/dismiss", s.h(s.dismissSignal))
}

// listIntelligencePresets 返回 5 套只读 Subreddit 雷达包（零落库）。
func (s *Server) listIntelligencePresets(w http.ResponseWriter, r *http.Request) error {
	return ok(w, reddit.Presets())
}

type intelSourceInput struct {
	PresetKey   string          `json:"preset_key"`
	Tier        string          `json:"tier"`
	Subreddit   string          `json:"subreddit"`
	SortMode    string          `json:"sort_mode"`
	FlairFilters json.RawMessage `json:"flair_filters"`
	MinScore    *int            `json:"min_score"`
	MinComments *int            `json:"min_comments"`
	IntervalMin *int            `json:"interval_min"`
	Enabled     *bool           `json:"enabled"`
}

func (s *Server) validateIntelSource(in *intelSourceInput) (*reddit.RadarPreset, error) {
	preset := reddit.PresetByKey(in.PresetKey)
	if in.PresetKey != "" && preset == nil {
		return nil, validation("未知雷达包预设")
	}
	tier := in.Tier
	if tier == "" {
		tier = "rss"
	}
	if tier != "oauth" && tier != "rss" && tier != "search" {
		return nil, validation("tier 只能是 oauth / rss / search")
	}
	sub := in.Subreddit
	if preset != nil && strings.TrimSpace(sub) == "" {
		sub = strings.Join(preset.Subreddits, ",")
	}
	// 一个来源绑定一个 Subreddit；预设多 Subreddit 由前端勾选后逐源创建。
	first := strings.TrimSpace(strings.SplitN(sub, ",", 2)[0])
	sub, err := validateSubreddit(first)
	if err != nil {
		return nil, err
	}
	sortMode := in.SortMode
	if sortMode == "" && preset != nil {
		sortMode = preset.SortMode
	}
	if !intelSortModes[sortMode] {
		return nil, validation("sort_mode 取值不合法")
	}
	if in.MinScore != nil && *in.MinScore < 0 {
		return nil, validation("min_score 不能为负")
	}
	if in.MinComments != nil && *in.MinComments < 0 {
		return nil, validation("min_comments 不能为负")
	}
	interval := 15
	if in.IntervalMin != nil {
		interval = *in.IntervalMin
	}
	if interval < 15 {
		return nil, validation("轮询间隔不能短于 15 分钟")
	}
	return preset, nil
}

func (s *Server) listIntelligenceSources(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.db.Query(r.Context(), `SELECT `+intelSourceCols+` FROM intelligence_source
		WHERE workspace_id=$1 ORDER BY created_at DESC`, ident(r.Context()).WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []IntelligenceSource{}
	for rows.Next() {
		src, err := scanIntelSource(rows)
		if err != nil {
			return err
		}
		list = append(list, src)
	}
	return ok(w, list)
}

func (s *Server) createIntelligenceSource(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	var in intelSourceInput
	if err := decodeIntelligenceObject(r, &in); err != nil {
		return err
	}
	preset, err := s.validateIntelSource(&in)
	if err != nil {
		return err
	}
	sub, _ := validateSubreddit(in.Subreddit)
	if sub == "" && preset != nil {
		sub = preset.Subreddits[0]
	}
	sortMode := in.SortMode
	if sortMode == "" && preset != nil {
		sortMode = preset.SortMode
	}
	flair := in.FlairFilters
	if len(flair) == 0 && preset != nil {
		flair, _ = json.Marshal(preset.FlairFilters)
	}
	if len(flair) == 0 {
		flair = json.RawMessage(`{}`)
	}
	minScore := 0
	if in.MinScore != nil {
		minScore = *in.MinScore
	} else if preset != nil {
		minScore = preset.MinScore
	}
	minComments := 0
	if in.MinComments != nil {
		minComments = *in.MinComments
	} else if preset != nil {
		minComments = preset.MinComments
	}
	interval := 15
	if in.IntervalMin != nil {
		interval = *in.IntervalMin
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	var id uuid.UUID
	if err := s.db.QueryRow(r.Context(), `INSERT INTO intelligence_source
		(workspace_id, provider, tier, subreddit, sort_mode, flair_filters, min_score, min_comments, interval_min, enabled)
		VALUES ($1,'reddit',$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
		ident(r.Context()).WorkspaceID, in.TierOrDefault("rss"), sub, sortMode, flair, minScore, minComments, interval, enabled,
	).Scan(&id); err != nil {
		return err
	}
	src, err := s.scanIntelSourceByID(r.Context(), id)
	if err != nil {
		return err
	}
	return ok(w, src)
}

func (s *Server) patchIntelligenceSource(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	existing, err := s.scanIntelSourceByID(ctx, id)
	if err != nil {
		return err
	}
	var in intelSourceInput
	if err := decodeIntelligenceObject(r, &in); err != nil {
		return err
	}
	updated := existing
	if strings.TrimSpace(in.Subreddit) != "" {
		sub, err := validateSubreddit(in.Subreddit)
		if err != nil {
			return err
		}
		updated.Subreddit = sub
	}
	if in.SortMode != "" {
		if !intelSortModes[in.SortMode] {
			return validation("sort_mode 取值不合法")
		}
		updated.SortMode = in.SortMode
	}
	if in.FlairFilters != nil {
		updated.FlairFilters = in.FlairFilters
	}
	if in.MinScore != nil {
		if *in.MinScore < 0 {
			return validation("min_score 不能为负")
		}
		updated.MinScore = *in.MinScore
	}
	if in.MinComments != nil {
		if *in.MinComments < 0 {
			return validation("min_comments 不能为负")
		}
		updated.MinComments = *in.MinComments
	}
	if in.IntervalMin != nil {
		if *in.IntervalMin < 15 {
			return validation("轮询间隔不能短于 15 分钟")
		}
		updated.IntervalMin = *in.IntervalMin
	}
	if in.Enabled != nil {
		updated.Enabled = *in.Enabled
	}
	if _, err := s.db.Exec(ctx, `UPDATE intelligence_source SET
		subreddit=$2, sort_mode=$3, flair_filters=$4, min_score=$5, min_comments=$6,
		interval_min=$7, enabled=$8, updated_at=now() WHERE id=$1`,
		id, updated.Subreddit, updated.SortMode, updated.FlairFilters, updated.MinScore,
		updated.MinComments, updated.IntervalMin, updated.Enabled); err != nil {
		return err
	}
	return ok(w, updated)
}

// refreshIntelligenceSource 单源手动受控刷新（RSS 通道；不触发后台无人值守同步）。
func (s *Server) refreshIntelligenceSource(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	src, err := s.scanIntelSourceByID(ctx, id)
	if err != nil {
		return err
	}
	if src.Tier != "rss" {
		return stateInvalid("当前来源通道不支持手动 RSS 刷新")
	}
	lim := reddit.Limits(src.IntervalMin, 50, 200)
	inputs, err := reddit.FetchRSS(ctx, s.crawlClient(), src.Subreddit, src.SortMode, lim)
	if err != nil {
		_, _ = s.db.Exec(ctx, `UPDATE intelligence_source SET fail_count=fail_count+1, last_error=$2, updated_at=now() WHERE id=$1`,
			id, truncateIntel(err.Error(), 300))
		return apiErr(http.StatusBadGateway, "source_unavailable", "来源暂不可用："+err.Error())
	}
	saved, err := s.upsertRSSSignals(ctx, src, inputs)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(ctx, `UPDATE intelligence_source SET fail_count=0, last_ok_at=$2, last_error='', updated_at=now() WHERE id=$1`,
		id, s.now())
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"source": src, "fetched": len(inputs), "saved": saved})
}

// upsertRSSSignals 按 (workspace_id, external_id) 幂等写入 RSS 信号；返回新写入条数。
func (s *Server) upsertRSSSignals(ctx context.Context, src IntelligenceSource, inputs []reddit.SignalInput) (int, error) {
	saved := 0
	for _, in := range inputs {
		scores := reddit.ComputeScores(in, nil)
		keywords := reddit.BilingualKeywords(in.TitleOrig, in.Summary)
		metrics, _ := json.Marshal(map[string]any{
			"score": in.Score, "upvote_ratio": in.UpvoteRatio,
			"num_comments": in.NumComments, "age_hours": in.AgeHours, "precision": in.Precision,
		})
		riskFlags := scores.RiskFlags
		if riskFlags == nil {
			riskFlags = []string{}
		}
		keywordsArg := keywords
		if keywordsArg == nil {
			keywordsArg = []string{}
		}
		var existingID uuid.UUID
		err := s.db.QueryRow(ctx, `SELECT id FROM intelligence_signal WHERE workspace_id=$1 AND external_id=$2`,
			ident(ctx).WorkspaceID, in.ExternalID).Scan(&existingID)
		if err == nil {
			_, err = s.db.Exec(ctx, `UPDATE intelligence_signal SET last_seen_at=now(), metrics_json=$3,
				velocity_score=$4, debate_ratio=$5, cross_border_gap=$6, risk_flags=$7, keywords_bilingual=$8,
				signal_type=$9 WHERE id=$2`,
				existingID, in.ExternalID, metrics, scores.VelocityScore, scores.DebateRatio, scores.CrossBorderGap,
				riskFlags, keywordsArg, scores.SignalType)
			if err != nil {
				return saved, err
			}
			continue
		}
		_, err = s.db.Exec(ctx, `INSERT INTO intelligence_signal
			(workspace_id, source_id, provider, external_id, subreddit, canonical_url, title_orig,
				signal_type, keywords_bilingual, metrics_json, velocity_score, debate_ratio, cross_border_gap,
				risk_flags, ingest_tier, status)
			VALUES ($1,$2,'reddit',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'rss','new')`,
			ident(ctx).WorkspaceID, src.ID, in.ExternalID, in.Subreddit, in.CanonicalURL, in.TitleOrig,
			scores.SignalType, keywordsArg, metrics, scores.VelocityScore, scores.DebateRatio, scores.CrossBorderGap, riskFlags)
		if err != nil {
			return saved, err
		}
		saved++
	}
	return saved, nil
}

// 兼容：tier 缺省回落 rss。
func (in *intelSourceInput) TierOrDefault(def string) string {
	if strings.TrimSpace(in.Tier) == "" {
		return def
	}
	return in.Tier
}
