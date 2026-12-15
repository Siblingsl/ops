package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"ops/internal/platformfmt"
)

type Topic struct {
	ID              uuid.UUID  `json:"id"`
	AccountID       uuid.UUID  `json:"account_id"`
	Title           string     `json:"title"`
	Angle           string     `json:"angle"`
	Source          string     `json:"source"`
	Status          string     `json:"status"`
	WorkID          *uuid.UUID `json:"work_id"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
	Audience        string     `json:"audience"`
	Hook            string     `json:"hook"`
	NeededMaterials []string   `json:"needed_materials"`
	Format          string     `json:"format"`
	PlannedDate     *string    `json:"planned_date"`
	SeriesID        *uuid.UUID `json:"series_id"`
	ScoreFit        *int       `json:"score_fit"`
	ScoreReason     string     `json:"score_reason"`
	ScoreMaterial   int        `json:"score_material"`
	ScoreNovelty    int        `json:"score_novelty"`
	Pinned          bool       `json:"pinned"`
	StrategyPillar  *string    `json:"strategy_pillar"`
	HotItemID       *uuid.UUID `json:"hot_item_id"`
	// FR-CX-19：库存维度与核验事实。verified_at=NULL 的 idea 即 Q-CX-06 的
	// 「存量 unknown」——逐题核验后才进新排期。
	StockStatus string     `json:"stock_status"`
	VerifiedAt  *time.Time `json:"verified_at"`
	UsedAt      *time.Time `json:"used_at"`
	VerifyNote  string     `json:"verify_note"`
	StockReason string     `json:"stock_reason"`
	pinnedAt    *time.Time
}

const topicCols = `t.id, t.account_id, t.title, t.angle, t.source, t.status,
	(SELECT id FROM work WHERE topic_id=t.id AND deleted_at IS NULL ORDER BY created_at LIMIT 1), t.created_at,
	t.audience, t.hook, t.needed_materials, t.format, to_char(t.planned_date,'YYYY-MM-DD'), t.series_id, t.score_fit, t.score_reason, t.pinned_at IS NOT NULL,
	t.strategy_pillar, t.hot_item_id, t.pinned_at, t.updated_at,
	t.stock_status, t.verified_at, t.used_at, t.verify_note, t.stock_reason`

func scanTopic(row interface{ Scan(...any) error }) (Topic, error) {
	var t Topic
	err := row.Scan(&t.ID, &t.AccountID, &t.Title, &t.Angle, &t.Source, &t.Status, &t.WorkID, &t.CreatedAt,
		&t.Audience, &t.Hook, &t.NeededMaterials, &t.Format, &t.PlannedDate, &t.SeriesID, &t.ScoreFit, &t.ScoreReason, &t.Pinned,
		&t.StrategyPillar, &t.HotItemID, &t.pinnedAt, &t.UpdatedAt,
		&t.StockStatus, &t.VerifiedAt, &t.UsedAt, &t.VerifyNote, &t.StockReason)
	if t.NeededMaterials == nil {
		t.NeededMaterials = []string{}
	}
	return t, err
}

// D-232：选题形态按平台注册表校验——空允许（表示按偏好回退），非空必须是该平台 available 形态。
func validateTopicFormat(a *Account, f *topicFields) error {
	if f.Format == nil {
		return nil
	}
	v := strings.TrimSpace(*f.Format)
	*f.Format = v
	if v != "" && !platformfmt.Valid(a.Platform, v) {
		return validationFields("请选择有效的作品形态", map[string]string{"format": "该平台不支持这种内容形态"})
	}
	return nil
}

func (s *Server) listTopics(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	paged := r.URL.Query().Has("limit") || r.URL.Query().Has("cursor") || r.URL.Query().Get("scores") == "1"
	if !paged {
		rows, err := s.db.Query(ctx, `SELECT `+topicCols+` FROM topic t WHERE t.account_id=$1 AND t.deleted_at IS NULL
			ORDER BY t.pinned_at DESC NULLS LAST, t.created_at DESC, t.id DESC`, a.ID)
		if err != nil {
			return err
		}
		list, err := scanTopics(rows)
		if err != nil {
			return err
		}
		if r.URL.Query().Get("sort") == "score" {
			s.ruleTopicScores(ctx, a, list)
			sortTopicsByScore(list)
		}
		return ok(w, list)
	}
	limit := listPageSize
	if raw := r.URL.Query().Get("limit"); raw != "" {
		limit, err = strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > 100 {
			return validation("每页选题数量须在 1 到 100 之间")
		}
	}
	counts, err := s.topicStatusCounts(ctx, a.ID)
	if err != nil {
		return err
	}
	scoreSort := r.URL.Query().Get("sort") == "score"
	cursor, err := parseTopicCursor(r.URL.Query().Get("cursor"), scoreSort)
	if err != nil {
		return validation("选题分页游标无效")
	}
	var list []Topic
	var nextCursor *string
	if scoreSort {
		rows, err := s.db.Query(ctx, `SELECT `+topicCols+` FROM topic t WHERE t.account_id=$1 AND t.deleted_at IS NULL
			ORDER BY t.pinned_at DESC NULLS LAST, t.created_at DESC, t.id DESC`, a.ID)
		if err != nil {
			return err
		}
		list, err = scanTopics(rows)
		if err != nil {
			return err
		}
		s.ruleTopicScores(ctx, a, list)
		sortTopicsByScore(list)
		start := cursor.Offset
		if start > len(list) {
			start = len(list)
		}
		end := min(start+limit, len(list))
		all := list
		list = all[start:end]
		if end < len(all) {
			encoded := encodeTopicCursor(topicCursor{Sort: "score", Offset: end})
			nextCursor = &encoded
		}
	} else {
		query := `SELECT ` + topicCols + ` FROM topic t WHERE t.account_id=$1 AND t.deleted_at IS NULL`
		args := []any{a.ID}
		// TP-04：桌面端搜索原本只过滤已加载的一页，服务端支持 q 后才能真正搜全库。
		if kw := strings.TrimSpace(r.URL.Query().Get("q")); kw != "" {
			args = append(args, "%"+truncateRunes(kw, 100)+"%")
			query += ` AND (t.title ILIKE $2 OR t.angle ILIKE $2 OR coalesce(t.audience,'') ILIKE $2 OR coalesce(t.hook,'') ILIKE $2)`
		}
		if r.URL.Query().Get("cursor") != "" {
			args = append(args, cursor.PinnedAt, cursor.CreatedAt, cursor.ID)
			query += ` AND CASE WHEN $2::timestamptz IS NULL
				THEN t.pinned_at IS NULL AND (t.created_at,t.id)<($3::timestamptz,$4::uuid)
				ELSE t.pinned_at IS NULL OR t.pinned_at<$2::timestamptz OR
					(t.pinned_at=$2::timestamptz AND (t.created_at,t.id)<($3::timestamptz,$4::uuid)) END`
		}
		args = append(args, limit+1)
		rows, err := s.db.Query(ctx, query+fmt.Sprintf(` ORDER BY t.pinned_at DESC NULLS LAST, t.created_at DESC, t.id DESC LIMIT $%d`, len(args)), args...)
		if err != nil {
			return err
		}
		list, err = scanTopics(rows)
		if err != nil {
			return err
		}
		if len(list) > limit {
			last := list[limit-1]
			list = list[:limit]
			encoded := encodeTopicCursor(topicCursor{Sort: "created", PinnedAt: last.pinnedAt, CreatedAt: last.CreatedAt, ID: last.ID})
			nextCursor = &encoded
		}
		if r.URL.Query().Get("scores") == "1" {
			s.ruleTopicScores(ctx, a, list)
		}
	}
	return ok(w, map[string]any{"items": list, "status_counts": counts, "next_cursor": nextCursor})
}

type topicStatusCounts struct {
	Pending int `json:"pending"`
	Adopted int `json:"adopted"`
	Dropped int `json:"dropped"`
}

func (s *Server) topicStatusCounts(ctx context.Context, accountID uuid.UUID) (topicStatusCounts, error) {
	var counts topicStatusCounts
	err := s.db.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status='pending'), count(*) FILTER (WHERE status='adopted'), count(*) FILTER (WHERE status='dropped')
		FROM topic WHERE account_id=$1 AND deleted_at IS NULL`, accountID).Scan(&counts.Pending, &counts.Adopted, &counts.Dropped)
	return counts, err
}

type topicCursor struct {
	Sort      string     `json:"s,omitempty"`
	Offset    int        `json:"o,omitempty"`
	PinnedAt  *time.Time `json:"p,omitempty"`
	CreatedAt time.Time  `json:"c,omitempty"`
	ID        uuid.UUID  `json:"i,omitempty"`
}

func parseTopicCursor(raw string, scoreSort bool) (*topicCursor, error) {
	if raw == "" {
		return &topicCursor{Sort: map[bool]string{true: "score", false: "created"}[scoreSort]}, nil
	}
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return nil, err
	}
	var cursor topicCursor
	if err := json.Unmarshal(b, &cursor); err != nil {
		return nil, err
	}
	if scoreSort {
		if cursor.Sort != "score" || cursor.Offset < 0 {
			return nil, fmt.Errorf("invalid score cursor")
		}
	} else if cursor.Sort != "created" || cursor.ID == uuid.Nil || cursor.CreatedAt.IsZero() {
		return nil, fmt.Errorf("invalid topic cursor")
	}
	return &cursor, nil
}

func encodeTopicCursor(cursor topicCursor) string {
	b, _ := json.Marshal(cursor)
	return base64.RawURLEncoding.EncodeToString(b)
}

func scanTopics(rows interface {
	Next() bool
	Scan(...any) error
	Err() error
	Close()
}) ([]Topic, error) {
	defer rows.Close()
	list := []Topic{}
	for rows.Next() {
		t, err := scanTopic(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, t)
	}
	return list, rows.Err()
}

// ruleTopicScores fills 素材充足度 and 新颖度 for pending topics (EX-C-02); 契合度 comes from topic_score.
func (s *Server) ruleTopicScores(ctx context.Context, a *Account, list []Topic) {
	var titles []string
	rows, err := s.db.Query(ctx, `SELECT title FROM work WHERE account_id=$1 AND deleted_at IS NULL AND title<>'' ORDER BY created_at DESC LIMIT 300`, a.ID)
	if err == nil {
		for rows.Next() {
			var t string
			if rows.Scan(&t) == nil {
				titles = append(titles, t)
			}
		}
		rows.Close()
	}
	var pending []int
	var queries []string
	for i := range list {
		if list[i].Status != "pending" {
			continue
		}
		pending = append(pending, i)
		queries = append(queries, strings.Join([]string{list[i].Title, list[i].Angle, strings.Join(list[i].NeededMaterials, " ")}, " "))
		maxSim := 0.0
		qt := terms(list[i].Title)
		for _, t := range titles {
			if sim := jaccard(qt, terms(t)); sim > maxSim {
				maxSim = sim
			}
		}
		list[i].ScoreNovelty = int((1 - maxSim) * 100)
	}
	if len(pending) == 0 {
		return
	}
	combinedQuery := strings.Join(queries, " ")
	rows, err = s.db.Query(ctx, `WITH scope AS (
			SELECT * FROM material WHERE workspace_id=$1 AND deleted_at IS NULL AND (account_id IS NULL OR account_id=$2)
		), ids AS (
			(SELECT id FROM scope ORDER BY created_at DESC LIMIT 3000)
			UNION
			(SELECT id FROM scope WHERE search_tsv @@ plainto_tsquery('simple', $3) OR content ILIKE ANY($4) ORDER BY created_at DESC LIMIT 2000)
		)
		SELECT m.id, m.account_id, m.content, m.source, m.tags,
			EXISTS (
				SELECT 1 FROM work_section s JOIN work w ON w.id=s.work_id
				WHERE w.account_id=$2 AND w.deleted_at IS NULL AND s.updated_at > now() - interval '30 days' AND m.id=ANY(s.material_ids)
				UNION
				SELECT 1 FROM work_material wm JOIN work w ON w.id=wm.work_id
				WHERE w.account_id=$2 AND w.deleted_at IS NULL AND w.updated_at > now() - interval '30 days' AND wm.material_id=m.id
			) AS recent
		FROM scope m JOIN ids USING (id)`, ident(ctx).WorkspaceID, a.ID, combinedQuery, likePatterns(terms(combinedQuery)))
	if err != nil {
		return
	}
	type materialCandidate struct {
		matCandidate
		recent bool
	}
	var cands []materialCandidate
	for rows.Next() {
		var c materialCandidate
		if err := rows.Scan(&c.id, &c.account, &c.content, &c.source, &c.tags, &c.recent); err != nil {
			rows.Close()
			return
		}
		c.terms = terms(c.content + " " + c.source + " " + strings.Join(c.tags, " "))
		cands = append(cands, c)
	}
	rows.Close()
	if rows.Err() != nil {
		return
	}
	for _, topicIndex := range pending {
		query := strings.Join([]string{list[topicIndex].Title, list[topicIndex].Angle, strings.Join(list[topicIndex].NeededMaterials, " ")}, " ")
		q := terms(query)
		docs := make([]*scoredDoc, len(cands))
		for i := range cands {
			docs[i] = &scoredDoc{terms: cands[i].terms}
		}
		idfCoverage(q, docs)
		lowerQ := strings.ToLower(query)
		scores := make([]float64, 0, len(cands))
		for i, c := range cands {
			tagScore := 0.0
			for _, tag := range c.tags {
				if tag != "" && strings.Contains(lowerQ, strings.ToLower(tag)) {
					tagScore = 1
					break
				}
			}
			textScore := 0.85 * docs[i].text
			if textScore == 0 && tagScore == 0 {
				continue
			}
			score := 0.6*textScore + 0.2*tagScore
			if c.account != nil && *c.account == a.ID {
				score += 0.1
			}
			if c.recent {
				score += 0.1
			}
			scores = append(scores, score)
		}
		sort.Sort(sort.Reverse(sort.Float64Slice(scores)))
		var sum float64
		for i := 0; i < min(10, len(scores)); i++ {
			sum += scores[i]
		}
		list[topicIndex].ScoreMaterial = min(100, int(sum*40))
	}
}

func jaccard(a, b map[string]bool) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	inter := 0
	for t := range a {
		if b[t] {
			inter++
		}
	}
	return float64(inter) / float64(len(a)+len(b)-inter)
}

// similarTitles returns earlier topics or works of the account whose titles look alike (FR-M3-04 提示，不阻止).
func (s *Server) similarTitles(r *http.Request, accountID uuid.UUID, title string) ([]string, error) {
	rows, err := s.db.Query(r.Context(), `SELECT title FROM (
		SELECT title FROM topic WHERE account_id=$1 AND deleted_at IS NULL
		UNION SELECT title FROM work WHERE account_id=$1 AND deleted_at IS NULL AND title<>'') x
		WHERE similarity(title, $2) > 0.35 ORDER BY similarity(title, $2) DESC LIMIT 3`, accountID, title)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, nil
}

type topicFields struct {
	Audience        *string  `json:"audience"`
	Hook            *string  `json:"hook"`
	NeededMaterials []string `json:"needed_materials"`
	Format          *string  `json:"format"`
	PlannedDate     *string  `json:"planned_date"`
	SeriesID        *string  `json:"series_id"`
	ScoreFit        *int     `json:"score_fit"`
	Pinned          *bool    `json:"pinned"`
	StrategyPillar  *string  `json:"strategy_pillar"`
}

func (f *topicFields) validate() error {
	if f.PlannedDate != nil && *f.PlannedDate != "" {
		if _, err := time.Parse("2006-01-02", *f.PlannedDate); err != nil {
			return validation("计划发布日格式不正确")
		}
	}
	if f.ScoreFit != nil && (*f.ScoreFit < 0 || *f.ScoreFit > 100) {
		return validation("契合度在 0 到 100 之间")
	}
	return nil
}

type topicFieldQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func (s *Server) applyTopicFields(ctx context.Context, id, accountID uuid.UUID, f topicFields) error {
	return applyTopicFieldsWith(ctx, s.db, id, accountID, f)
}

func applyTopicFieldsWith(ctx context.Context, q topicFieldQuerier, id, accountID uuid.UUID, f topicFields) error {
	var planned any = nil
	setPlanned := f.PlannedDate != nil
	if setPlanned && *f.PlannedDate != "" {
		planned = *f.PlannedDate
	}
	var needed []string
	if f.NeededMaterials != nil {
		needed = cleanList(f.NeededMaterials)
		if needed == nil {
			needed = []string{}
		}
	}
	var series any = nil
	setSeries := f.SeriesID != nil
	if setSeries && *f.SeriesID != "" {
		sid, err := uuid.Parse(*f.SeriesID)
		if err != nil {
			return validation("系列不存在")
		}
		var x uuid.UUID
		if err := q.QueryRow(ctx, `SELECT id FROM topic_series WHERE id=$1 AND account_id=$2`, sid, accountID).Scan(&x); err != nil {
			return validation("系列不存在")
		}
		series = sid
	}
	trim := func(p *string, n int) *string {
		if p == nil {
			return nil
		}
		v := truncateRunes(strings.TrimSpace(*p), n)
		return &v
	}
	_, err := q.Exec(ctx, `UPDATE topic SET audience=coalesce($2,audience), hook=coalesce($3,hook), needed_materials=coalesce($4,needed_materials),
		format=coalesce($5,format), planned_date=CASE WHEN $6 THEN $7::date ELSE planned_date END,
		series_id=CASE WHEN $8 THEN $9::uuid ELSE series_id END,
		score_fit=coalesce($10,score_fit), score_reason=CASE WHEN $10::int IS NULL THEN score_reason ELSE '手动调整' END,
		pinned_at=CASE WHEN $11::bool IS NULL THEN pinned_at WHEN $11::bool THEN coalesce(pinned_at, now()) END,
		strategy_pillar=coalesce(nullif($12,''),strategy_pillar), updated_at=now() WHERE id=$1`,
		id, trim(f.Audience, 100), trim(f.Hook, 200), needed, f.Format, setPlanned, planned, setSeries, series, f.ScoreFit, f.Pinned,
		trim(f.StrategyPillar, 40))
	return err
}

// createTopic is the only way a topic enters the pool: one item per request (H-01).
func (s *Server) createTopic(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	var in struct {
		Title       string     `json:"title"`
		Angle       string     `json:"angle"`
		Source      string     `json:"source"`
		AICallID    *uuid.UUID `json:"ai_call_id"`
		ChoiceIndex *int       `json:"choice_index"`
		HotItemID   *uuid.UUID `json:"hot_item_id"`
		topicFields
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return validation("请填写选题标题")
	}
	if err := in.topicFields.validate(); err != nil {
		return err
	}
	if err := validateTopicFormat(a, &in.topicFields); err != nil {
		return err
	}
	switch in.Source {
	case "ai", "review", "hot", "plan", "daily":
	default:
		in.Source = "manual"
	}
	similar, err := s.similarTitles(r, a.ID, in.Title)
	if err != nil {
		return err
	}
	ctx := r.Context()
	if in.HotItemID != nil {
		if in.Source != "hot" {
			return validation("热点关联仅用于热点选题")
		}
		if err := s.usableHot(ctx, a, *in.HotItemID, 1); err != nil {
			return err
		}
	}
	var id uuid.UUID
	if err := s.db.QueryRow(ctx, `INSERT INTO topic (account_id, title, angle, source,hot_item_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
		a.ID, in.Title, strings.TrimSpace(in.Angle), in.Source, in.HotItemID).Scan(&id); err != nil {
		return err
	}
	if err := s.applyTopicFields(ctx, id, a.ID, in.topicFields); err != nil {
		return err
	}
	if in.AICallID != nil {
		s.implicitFeedback(ctx, *in.AICallID, "accepted", in.ChoiceIndex, nil, in.Title+"｜"+strings.TrimSpace(in.Angle))
	}
	t, err := scanTopic(s.db.QueryRow(ctx, `SELECT `+topicCols+` FROM topic t WHERE t.id=$1`, id))
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"topic": t, "similar": similar})
}

// topicSuggestOutput builds the JSON contract for the requested topic shape.
func topicSuggestOutput(format string, hot bool) string {
	if hot {
		return fmt.Sprintf(`只输出 JSON：{"topics":[{"title":"选题标题","angle":"切入角度","reason":"推荐理由","timeliness":"时效提示","audience":"目标读者","hook":"钩子","needed_materials":[],"format":"%s","hot_item_id":null,"source_url":""}]}`, format)
	}
	return fmt.Sprintf(`只输出 JSON：{"topics":[{"title":"选题标题","angle":"一句话切入角度","reason":"推荐理由","audience":"目标读者","hook":"开头抓人的点","needed_materials":["需要的素材"],"format":"%s"}]}`, format)
}

func normalizeTopicFormat(platform, got, want string) string {
	got = strings.TrimSpace(got)
	if got == "" || got == want || got == platformfmt.FormatLabel(platform, want) {
		return want
	}
	if (want == "image_post" || want == "image_note") && (got == "图文" || got == "小红书图文") {
		return want
	}
	return got
}

type topicSuggestion struct {
	HotItemID       *uuid.UUID `json:"hot_item_id,omitempty"`
	SourceURL       string     `json:"source_url,omitempty"`
	Title           string     `json:"title"`
	Angle           string     `json:"angle"`
	Reason          string     `json:"reason"`
	Timeliness      string     `json:"timeliness,omitempty"`
	Audience        string     `json:"audience"`
	Hook            string     `json:"hook"`
	NeededMaterials []string   `json:"needed_materials"`
	Format          string     `json:"format"`
}

// hotTopicSuggestion is the wire shape for hot suggestions; HotItemID stays raw so
// pasted-only suggestions can carry "", null, or a non-UUID marker without causing
// an avoidable parse retry. The validated response still uses topicSuggestion.
type hotTopicSuggestion struct {
	HotItemID       json.RawMessage `json:"hot_item_id"`
	SourceURL       string          `json:"source_url,omitempty"`
	Title           string          `json:"title"`
	Angle           string          `json:"angle"`
	Reason          string          `json:"reason"`
	Timeliness      string          `json:"timeliness,omitempty"`
	Audience        string          `json:"audience"`
	Hook            string          `json:"hook"`
	NeededMaterials []string        `json:"needed_materials"`
	Format          string          `json:"format"`
}

func normalizeSuggestions(list []topicSuggestion, platform, format string) {
	for i := range list {
		list[i].Format = normalizeTopicFormat(platform, list[i].Format, format)
		if list[i].NeededMaterials == nil {
			list[i].NeededMaterials = []string{}
		}
	}
}

func resolveHotItemID(raw json.RawMessage, known map[uuid.UUID]HotItem) (*uuid.UUID, error) {
	text := strings.TrimSpace(string(raw))
	if text == "" || text == "null" {
		return nil, nil
	}
	var idText string
	if err := json.Unmarshal(raw, &idText); err != nil {
		return nil, fmt.Errorf("热点 id 必须是字符串、null 或空字符串")
	}
	idText = strings.TrimSpace(idText)
	if idText == "" {
		return nil, nil
	}
	id, err := uuid.Parse(idText)
	if err != nil {
		if len(known) == 0 {
			return nil, nil
		}
		return nil, fmt.Errorf("热点 id 格式不正确：%s", truncateRunes(idText, 80))
	}
	if _, ok := known[id]; !ok {
		return nil, fmt.Errorf("引用了不存在或高风险的热点 id")
	}
	return &id, nil
}

func normalizeHotTopicSuggestion(item hotTopicSuggestion, known map[uuid.UUID]HotItem, platform, format string) (topicSuggestion, error) {
	item.Format = normalizeTopicFormat(platform, item.Format, format)
	if !platformfmt.Valid(platform, item.Format) {
		return topicSuggestion{}, fmt.Errorf("选题的预计形态必须是该平台支持的形态，模型返回了 %s", item.Format)
	}
	id, err := resolveHotItemID(item.HotItemID, known)
	if err != nil {
		return topicSuggestion{}, err
	}
	sourceURL := ""
	if id != nil {
		sourceURL = known[*id].URL
	}
	return topicSuggestion{
		HotItemID: id, SourceURL: sourceURL, Title: item.Title, Angle: item.Angle,
		Reason: item.Reason, Timeliness: item.Timeliness, Audience: item.Audience,
		Hook: item.Hook, NeededMaterials: item.NeededMaterials, Format: item.Format,
	}, nil
}

func (s *Server) recentTitles(ctx context.Context, accountID uuid.UUID) []string {
	rows, err := s.db.Query(ctx, `SELECT title FROM (SELECT title, created_at FROM topic WHERE account_id=$1 AND deleted_at IS NULL
		UNION ALL SELECT title, created_at FROM work WHERE account_id=$1 AND deleted_at IS NULL AND title<>'') x ORDER BY created_at DESC LIMIT 20`, accountID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var recent []string
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err == nil {
			recent = append(recent, t)
		}
	}
	return recent
}

// suggestTopics only returns suggestions; nothing is written to the pool (H-01, HC-01).
func (s *Server) suggestTopics(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	var in struct {
		Direction     string `json:"direction"`
		ContentFormat string `json:"content_format"`
	}
	_ = decodeOptional(r, &in)
	format, _, err := resolveCreationFormat(creationFormatInput{Account: a, Requested: in.ContentFormat})
	if err != nil {
		return err
	}
	promptAccount := *a
	promptAccount.ContentFormat = format
	user := fmt.Sprintf(`## 选题需求
方向关键词：%s
本次作品形态：%s（默认推荐；可用形态：%s）
最近的选题和作品标题（避免重复）：
%s

## 任务说明
为这个账号提出不少于 6 个选题建议。每个选题给出标题、切入角度、推荐理由、目标读者、钩子、需要的素材和预计形态。选题要贴合账号定位和目标读者，与最近的选题不重复；不要追逐无法核实的热点。

## 输出格式
%s`, strings.TrimSpace(in.Direction), platformfmt.FormatLabel(a.Platform, format), availableFormatList(a.Platform), "- "+strings.Join(s.recentTitles(r.Context(), a.ID), "\n- "), topicSuggestOutput(format, false))
	samples, err := s.feedbackSamples(r.Context(), a.ID, "topic_suggest")
	if err != nil {
		return err
	}
	user += feedbackSampleBlock("topic_suggest", samples)
	var out struct {
		Topics []topicSuggestion `json:"topics"`
	}
	res, err := s.runAIJSON(r.Context(), aiTask{Type: "topic_suggest", Account: &promptAccount, User: user, SkipStyle: true}, &out, func() error {
		if len(out.Topics) < 5 {
			return fmt.Errorf("选题少于 5 条")
		}
		for i := range out.Topics {
			got := out.Topics[i].Format
			normalized := normalizeTopicFormat(a.Platform, got, format)
			if !platformfmt.Valid(a.Platform, normalized) {
				return fmt.Errorf("选题的预计形态必须是该平台支持的形态，模型返回了 %s", got)
			}
			out.Topics[i].Format = normalized
		}
		return nil
	})
	if err != nil {
		return err
	}
	normalizeSuggestions(out.Topics, a.Platform, format)
	return ok(w, map[string]any{"suggestions": out.Topics, "refs": res.Refs, "ai_call_id": res.CallID})
}

// suggestHotTopics returns timely topic ideas from compliant sources only (FR-M3-05 / D-016).
// Does not scrape platform hotlists; optional user-pasted public excerpts may ground suggestions.
// Nothing is written to the pool (H-01).
func (s *Server) suggestHotTopics(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	var in struct {
		Direction     string `json:"direction"`
		Context       string `json:"context"` // 用户粘贴的公开资讯摘要，可选
		ContentFormat string `json:"content_format"`
	}
	if err := decodeOptional(r, &in); err != nil {
		return err
	}
	format, _, err := resolveCreationFormat(creationFormatInput{Account: a, Requested: in.ContentFormat})
	if err != nil {
		return err
	}
	promptAccount := *a
	promptAccount.ContentFormat = format
	ctxText := strings.TrimSpace(in.Context)
	ctxText = truncateRunes(ctxText, 4000)
	if ctxText != "" {
		ctxText = externalBlock("资讯摘要", "pasted", cleanExternalText(ctxText))
	}
	known := map[uuid.UUID]HotItem{}
	strategy, strategyErr := s.activeStrategy(r.Context(), a.ID)
	if strategyErr != nil {
		return strategyErr
	}
	if s.loadCrawl(r.Context()).Limits.Enabled && strategy != nil && strategy.HotEnabled != nil && *strategy.HotEnabled {
		matches, e := s.hotMatches(r.Context(), a, s.today().Format("2006-01-02"))
		if e != nil {
			return e
		}
		input := []HotItem{}
		for _, m := range matches {
			if !highRisk(m.Risk) && m.Relevance >= 60 {
				input = append(input, m.HotItem)
				known[m.HotItem.ID] = m.HotItem
			}
			if len(input) >= 10 {
				break
			}
		}
		if len(input) > 0 {
			ctxText += "\n## 以下真实热点（已匹配，带 id 和链接）\n" + externalBlock("热点", "matched", input)
		}
	}
	if ctxText == "" {
		ctxText = "（用户未粘贴资讯摘要；仅基于账号定位与公开常识给出时效性选题角度，不要编造具体新闻链接或未核实的事件细节。）"
	}
	user := fmt.Sprintf(`## 热点选题需求（合规来源）
方向关键词：%s
本次作品形态：%s（默认推荐；可用形态：%s）
用户粘贴的公开资讯摘要（可为空）：
%s

最近的选题和作品标题（避免重复）：
%s

## 任务说明
结合账号定位，提出 5～6 个「有时效感」的选题建议，每项字段简明扼要。合规约束：
1. 只能使用输入中的真实热点或用户粘贴摘要，不得编造热点。引用真实热点必须给出输入 hot_item_id 和 source_url。
2. 若用户粘贴了资讯摘要，优先据此提炼角度；未粘贴时用公开常识与季节性话题，并在理由中说明「待用户核实时效」。
3. 不要编造具体报道链接、媒体名下的假新闻或无法核实的数据。
4. 每个选题给出标题、切入角度、推荐理由，以及可选的时效提示（如「本周热点」「常青但当下有讨论」）。

## 输出格式
%s`,
		strings.TrimSpace(in.Direction), platformfmt.FormatLabel(a.Platform, format), availableFormatList(a.Platform), ctxText, "- "+strings.Join(s.recentTitles(r.Context(), a.ID), "\n- "), topicSuggestOutput(format, true))
	var out struct {
		Topics []hotTopicSuggestion `json:"topics"`
	}
	var suggestions []topicSuggestion
	res, err := s.runAIJSON(r.Context(), aiTask{Type: "topic_hot_suggest", Account: &promptAccount, User: user, SkipStyle: true, Refs: map[string]any{"hot_items": known}}, &out, func() error {
		if len(out.Topics) < 5 {
			return fmt.Errorf("热点选题少于 5 条")
		}
		suggestions = make([]topicSuggestion, 0, len(out.Topics))
		for _, item := range out.Topics {
			suggestion, err := normalizeHotTopicSuggestion(item, known, a.Platform, format)
			if err != nil {
				return err
			}
			suggestions = append(suggestions, suggestion)
		}
		return nil
	})
	if err != nil {
		return err
	}
	normalizeSuggestions(suggestions, a.Platform, format)
	return ok(w, map[string]any{"suggestions": suggestions, "refs": res.Refs, "ai_call_id": res.CallID})
}

func (s *Server) updateTopic(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	accountID, err := s.ownedAccountRow(ctx, "topic", id)
	if err != nil {
		return err
	}
	var in struct {
		Title  *string `json:"title"`
		Angle  *string `json:"angle"`
		Status *string `json:"status"`
		// FR-CX-19：库存转换（reason 对应 stock_reason）。verified 由专用核验端点、
		// used 由「从选题建作品」事务触发，都不经由 PATCH。
		StockTransition *string    `json:"stock_transition"`
		StockReason     *string    `json:"reason"`
		BasisUpdatedAt  *time.Time `json:"basis_updated_at"`
		topicFields
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Status != nil && *in.Status != "pending" && *in.Status != "adopted" && *in.Status != "dropped" {
		return validation("状态只能是待定、已采用或已放弃")
	}
	if in.StockTransition != nil && in.Status != nil {
		return validation("库存转换与状态直改是两条路径，不能在同一次请求里混用")
	}
	if err := in.topicFields.validate(); err != nil {
		return err
	}
	a, err := s.account(ctx, accountID)
	if err != nil {
		return err
	}
	if err := validateTopicFormat(a, &in.topicFields); err != nil {
		return err
	}
	reason := ""
	if in.StockReason != nil {
		reason = *in.StockReason
	}
	planned := ""
	if in.topicFields.PlannedDate != nil {
		planned = *in.topicFields.PlannedDate
	}
	if in.StockTransition != nil {
		transition := *in.StockTransition
		if transition != topicStockIdea && transition != topicStockVerified && transition != topicStockReady && transition != topicStockDropped {
			return validation("库存转换目标无效")
		}
	}
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		current, err := loadTopicStockRow(ctx, tx, id)
		if err != nil {
			return err
		}
		if in.StockTransition != nil {
			if err := checkTopicStockBasis(current, in.BasisUpdatedAt); err != nil {
				return err
			}
			if err := applyTopicStockTransition(ctx, tx, id, current, *in.StockTransition, reason, planned); err != nil {
				return err
			}
		} else if in.Status != nil && current.Status != *in.Status {
			if current.Status == "adopted" {
				return validation("已采用的选题不能退回待定或放弃")
			}
			switch *in.Status {
			case "adopted":
				if current.StockStatus == topicStockDropped {
					return validation("已放弃的选题需要先恢复为想法，再决定是否采用")
				}
				if current.StockStatus != topicStockUsed {
					if err := markTopicStockUsed(ctx, tx, id); err != nil {
						return err
					}
				}
				if err := syncTopicStatusStock(ctx, tx, id, "adopted"); err != nil {
					return err
				}
			case "dropped":
				if current.StockStatus == topicStockUsed {
					return validation("已采用的选题是既成事实，不能直接标记为放弃")
				}
				if current.StockStatus != topicStockDropped {
					if err := applyTopicStockTransition(ctx, tx, id, current, topicStockDropped, reason, ""); err != nil {
						return err
					}
				}
			case "pending":
				if current.StockStatus == topicStockUsed {
					return validation("已采用的选题不能退回待定；采用是既成事实")
				}
				if current.StockStatus == topicStockDropped {
					return validation("已放弃的选题请用库存恢复动作显式恢复为想法")
				}
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE topic SET title=coalesce($2,title), angle=coalesce($3,angle), updated_at=now() WHERE id=$1`, id, in.Title, in.Angle); err != nil {
			return err
		}
		return applyTopicFieldsWith(ctx, tx, id, accountID, in.topicFields)
	})
	if err != nil {
		return err
	}
	if in.StockTransition != nil {
		s.audit(ctx, "cx_topic_stock_transition", "topic", id.String(), "ok", map[string]any{"target": *in.StockTransition})
	}
	t, err := scanTopic(s.db.QueryRow(ctx, `SELECT `+topicCols+` FROM topic t WHERE t.id=$1`, id))
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true, "topic": t})
}

func (s *Server) deleteTopic(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	if _, err := s.ownedAccountRow(r.Context(), "topic", id); err != nil {
		return err
	}
	if _, err := s.db.Exec(r.Context(), `UPDATE topic SET deleted_at=now() WHERE id=$1`, id); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// startWorkFromTopic creates the work; the angle is only a placeholder hint (H-02: the viewpoint is written by the author),
// and materials matching "需要的素材" are preselected (EX-C-01).
func (s *Server) startWorkFromTopic(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	accountID, err := s.ownedAccountRow(ctx, "topic", id)
	if err != nil {
		return err
	}
	a, err := s.account(ctx, accountID)
	if err != nil {
		return err
	}
	var in struct {
		ContentFormat string `json:"content_format"`
	}
	if err := decodeOptional(r, &in); err != nil {
		return err
	}
	var title, angle string
	var needed []string
	var planned *string
	var stockStatus string
	// NW-A7：采纳选题与建作品同一事务；已建过则直接返回那一篇，不再重复创建。
	var workID uuid.UUID
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		var tformat string
		if err := tx.QueryRow(ctx, `SELECT title, angle, needed_materials, to_char(planned_date,'YYYY-MM-DD'), stock_status, coalesce(format,'')
			FROM topic WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, id).Scan(&title, &angle, &needed, &planned, &stockStatus, &tformat); err != nil {
			return err
		}
		var existing *uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM work WHERE topic_id=$1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, id).Scan(&existing); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if existing != nil {
			workID = *existing
			return nil
		}
		// FR-CX-19：已放弃的选题不能直接采用（used 是事实终态，恢复是显式动作）；
		// 过渡期里未核验的存量 idea 仍可直接采用（Q-CX-06：旧采用路径保持原行为）。
		if stockStatus == topicStockDropped {
			return validation("已放弃的选题需要先恢复为想法，再从它建作品")
		}
		// D-232：只在 insertWorkTx 内按 §4.4 解析一次；Requested 只放请求形态，SourceFormat 只放选题形态。
		id2, err := s.insertWorkTx(ctx, tx, a, &id, title, in.ContentFormat, tformat, "", "topic", nil)
		if err != nil {
			return err
		}
		if err := markTopicStockUsed(ctx, tx, id); err != nil {
			return err
		}
		if err := syncTopicStatusStock(ctx, tx, id, "adopted"); err != nil {
			return err
		}
		if planned != nil {
			if _, err := tx.Exec(ctx, `UPDATE work SET planned_date=$2::date WHERE id=$1`, id2, *planned); err != nil {
				return err
			}
		}
		workID = id2
		return nil
	})
	if err != nil {
		return err
	}
	preselected := []uuid.UUID{}
	seen := map[string]bool{}
	for _, q := range append(needed, title+" "+angle) {
		if strings.TrimSpace(q) == "" {
			continue
		}
		hits, _, err := s.retrieveMaterials(ctx, a, q, nil, 3)
		if err != nil {
			continue
		}
		for _, h := range hits {
			if h.Score < 0.35 || seen[h.ID] || len(preselected) >= 8 {
				continue
			}
			seen[h.ID] = true
			if u, err := uuid.Parse(h.ID); err == nil {
				preselected = append(preselected, u)
			}
		}
	}
	s.linkAdoptedWorkMaterials(ctx, workID, preselected)
	return s.writeWork(w, r, workID)
}

// linkAdoptedWorkMaterials：采用选题后的素材预挂 best-effort；单条失败 Warn（BE-02）。
func (s *Server) linkAdoptedWorkMaterials(ctx context.Context, workID uuid.UUID, materialIDs []uuid.UUID) {
	for _, mid := range materialIDs {
		if _, err := s.db.Exec(ctx, `INSERT INTO work_material (work_id, material_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, workID, mid); err != nil {
			s.observeFailure(ctx, slog.LevelWarn, "选题采用素材预挂失败", observeFields{
				ErrorCode: "topic_adopt_material_link_failed", Route: "/topics/{id}/adopt",
				Extras: map[string]any{"work_id": workID.String(), "material_id": mid.String(), "err": err.Error()},
			})
		}
	}
}

// scoreTopics runs topic_score for up to 20 unscored pending topics in the task center (EX-C-02). It never changes status.
func (s *Server) scoreTopics(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	rows, err := s.db.Query(ctx, `SELECT id, title, angle FROM topic WHERE account_id=$1 AND deleted_at IS NULL AND status='pending'
		AND (scored_at IS NULL OR scored_at < updated_at) ORDER BY created_at DESC LIMIT 20`, a.ID)
	if err != nil {
		return err
	}
	type tp struct {
		id           uuid.UUID
		title, angle string
	}
	var list []tp
	for rows.Next() {
		var x tp
		if rows.Scan(&x.id, &x.title, &x.angle) == nil {
			list = append(list, x)
		}
	}
	rows.Close()
	if len(list) == 0 {
		return ok(w, map[string]any{"job_id": nil, "count": 0})
	}
	jobID, err := s.startBackgroundJob(ctx, jobSpec{TaskType: "topic_score", Label: fmt.Sprintf("选题评分（%d 个）", len(list)), Link: "/a/" + a.ID.String() + "/topics", AccountID: &a.ID},
		func(jctx context.Context) (any, error) {
			var b strings.Builder
			valid := map[string]bool{}
			for _, x := range list {
				fmt.Fprintf(&b, "- [选题 id=%s] %s（角度：%s）\n", x.id, x.title, nz(x.angle, "未填"))
				valid[x.id.String()] = true
			}
			user := `## 待评分的选题
` + b.String() + `
## 任务说明
只评估每个选题与账号定位档案的契合度（0–100），并给出一句理由。不评估其他方面。

## 输出格式
只输出 JSON：{"scores":[{"topic_id":"id","fit":80,"reason":"理由"}]}`
			var out struct {
				Scores []struct {
					TopicID string `json:"topic_id"`
					Fit     int    `json:"fit"`
					Reason  string `json:"reason"`
				} `json:"scores"`
			}
			res, err := s.runAIJSON(jctx, aiTask{Type: "topic_score", Account: a, User: user, SkipStyle: true, Tier: "economy"}, &out, func() error {
				if len(out.Scores) == 0 {
					return fmt.Errorf("没有评分")
				}
				return nil
			})
			if err != nil {
				return nil, err
			}
			n := 0
			for _, sc := range out.Scores {
				if !valid[sc.TopicID] {
					continue
				}
				fit := max(0, min(100, sc.Fit))
				if _, err := s.db.Exec(jctx, `UPDATE topic SET score_fit=$2, score_reason=$3, scored_at=now() WHERE id=$1`, sc.TopicID, fit, truncate(sc.Reason, 200)); err == nil {
					n++
				}
			}
			return map[string]any{"scored": n, "ai_call_id": res.CallID}, nil
		})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"job_id": jobID, "count": len(list)})
}

// sortTopicsByScore is used by clients that ask for the combined ranking (契合 0.5 + 素材 0.3 + 新颖 0.2).
func sortTopicsByScore(list []Topic) {
	score := func(t Topic) float64 {
		fit := 50.0
		if t.ScoreFit != nil {
			fit = float64(*t.ScoreFit)
		}
		return 0.5*fit + 0.3*float64(t.ScoreMaterial) + 0.2*float64(t.ScoreNovelty)
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].Pinned != list[j].Pinned {
			return list[i].Pinned
		}
		return score(list[i]) > score(list[j])
	})
}
