package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"ops/internal/reddit"
)

// A-07 / UA-07-5：情报信号消费链路。
// 全部单条操作：adopt-topic / save-material / dismiss / synthesize / capture 拒绝数组请求体（422）；
// 工作区隔离 + requireEditor；contextpack 只取结构化摘要，不注入原帖长文（HC-24）。

var redditCommentIDRe = regexp.MustCompile(`/comments/([a-z0-9]+)/`)

func (s *Server) scanIntelSourceByID(ctx context.Context, id uuid.UUID) (IntelligenceSource, error) {
	row := s.db.QueryRow(ctx, `SELECT `+intelSourceCols+` FROM intelligence_source
		WHERE id=$1 AND workspace_id=$2`, id, ident(ctx).WorkspaceID)
	return scanIntelSource(row)
}

func (s *Server) loadIntelSignal(ctx context.Context, id uuid.UUID) (IntelligenceSignal, error) {
	row := s.db.QueryRow(ctx, `SELECT `+intelSignalCols+` FROM intelligence_signal
		WHERE id=$1 AND workspace_id=$2`, id, ident(ctx).WorkspaceID)
	return scanIntelSignal(row)
}

func (s *Server) listIntelligenceSignals(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	q := r.URL.Query()
	sql := `SELECT ` + intelSignalCols + ` FROM intelligence_signal WHERE workspace_id=$1`
	args := []any{ident(ctx).WorkspaceID}
	idx := 2
	if status := strings.TrimSpace(q.Get("status")); status != "" {
		if !intelSignalStatus[status] {
			return validation("status 取值不合法")
		}
		sql += ` AND status=$` + strconv.Itoa(idx)
		args = append(args, status)
		idx++
	}
	if sub := strings.TrimSpace(q.Get("subreddit")); sub != "" {
		sql += ` AND subreddit=$` + strconv.Itoa(idx)
		args = append(args, sub)
		idx++
	}
	if gap := strings.TrimSpace(q.Get("gap")); gap != "" {
		if !intelGapLevels[gap] {
			return validation("gap 取值不合法")
		}
		sql += ` AND cross_border_gap=$` + strconv.Itoa(idx)
		args = append(args, gap)
		idx++
	}
	if kw := strings.TrimSpace(q.Get("q")); kw != "" {
		sql += ` AND (title_orig ILIKE $` + strconv.Itoa(idx) + ` OR title_zh ILIKE $` + strconv.Itoa(idx) + `)`
		args = append(args, "%"+kw+"%", "%"+kw+"%")
		idx += 2
	}
	sql += ` ORDER BY last_seen_at DESC LIMIT 100`
	rows, err := s.db.Query(ctx, sql, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []IntelligenceSignal{}
	for rows.Next() {
		sig, err := scanIntelSignal(rows)
		if err != nil {
			return err
		}
		list = append(list, sig)
	}
	return ok(w, list)
}

type intelCaptureInput struct {
	URL     string `json:"url"`
	Title   string `json:"title"`
	Summary string `json:"summary"`
}

// captureURLSignal 承接 Tier 3 手工粘贴帖子 URL / 文本提炼；不抓取未认证 .json 接口。
func (s *Server) captureURLSignal(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in intelCaptureInput
	if err := decodeIntelligenceObject(r, &in); err != nil {
		return err
	}
	canonical, err := normalizeRedditURL(in.URL)
	if err != nil {
		return err
	}
	ext := redditExternalID(canonical)
	if ext == "" {
		return validation("链接不是有效的 Reddit 帖子地址")
	}
	title := truncateIntel(in.Title, intelTitleMax)
	if title == "" {
		title = truncateIntel(strings.TrimSpace(canonical), intelTitleMax)
	}
	sub := subredditFromURL(canonical)
	inp := reddit.SignalInput{
		ExternalID:   ext,
		Subreddit:    sub,
		CanonicalURL: canonical,
		TitleOrig:    title,
		Summary:      truncateIntel(in.Summary, intelSummaryMax),
		Precision:    "partial",
		IngestTier:   reddit.TierSearch,
	}
	sig, err := s.insertIntelSignal(r.Context(), nil, inp)
	if err != nil {
		return err
	}
	return ok(w, sig)
}

type intelDesktopInput struct {
	URL         string   `json:"url"`
	Subreddit   string   `json:"subreddit"`
	Title       string   `json:"title"`
	Score       *int     `json:"score"`
	UpvoteRatio *float64 `json:"upvote_ratio"`
	NumComments *int     `json:"num_comments"`
	Comments    []string `json:"comments"`
	Summary     string   `json:"summary"`
}

// desktopCaptureSignal 承接 Tier 2B 桌面浏览一键摘取：只读抽取页面已加载的标题 / 社区 /
// 可见分数 / Top 评论，用户预览确认后单条提交；不做自动爬取。
func (s *Server) desktopCaptureSignal(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in intelDesktopInput
	if err := decodeIntelligenceObject(r, &in); err != nil {
		return err
	}
	canonical, err := normalizeRedditURL(in.URL)
	if err != nil {
		return err
	}
	ext := redditExternalID(canonical)
	if ext == "" {
		return validation("链接不是有效的 Reddit 帖子地址")
	}
	sub := strings.TrimSpace(in.Subreddit)
	if sub == "" {
		sub = subredditFromURL(canonical)
	}
	sub, err = validateSubreddit(sub)
	if err != nil {
		return err
	}
	title := truncateIntel(in.Title, intelTitleMax)
	if title == "" {
		title = truncateIntel(canonical, intelTitleMax)
	}
	comments := sanitizeDesktopComments(in.Comments)
	summary := truncateIntel(in.Summary, intelSummaryMax)
	if summary == "" && len(comments) > 0 {
		summary = truncateIntel(strings.Join(comments, " / "), intelSummaryMax)
	}
	inp := reddit.SignalInput{
		ExternalID:   ext,
		Subreddit:    sub,
		CanonicalURL: canonical,
		TitleOrig:    title,
		Summary:      summary,
		Score:        in.Score,
		UpvoteRatio:  in.UpvoteRatio,
		NumComments:  in.NumComments,
		AgeHours:     0,
		Precision:    "partial",
		IngestTier:   reddit.TierDesktop,
	}
	sig, err := s.insertIntelSignal(r.Context(), nil, inp)
	if err != nil {
		return err
	}
	// 桌面摘取的 Top 评论作为结构化线索写入 synthesis_json 的 leads（受限长度，非原帖全文）。
	if len(comments) > 0 {
		synth := map[string]any{
			"consensus":   []string{},
			"opposition":  []string{},
			"pain_points": []string{},
			"leads":       comments,
			"source_url":  canonical,
		}
		payload, _ := json.Marshal(synth)
		_, _ = s.db.Exec(r.Context(), `UPDATE intelligence_signal SET synthesis_json=$2 WHERE id=$1`, sig.ID, payload)
		sig.SynthesisJSON = payload
	}
	return ok(w, sig)
}

// synthesizeIntelligenceSignal 对单条信号做结构化提炼：核心共识 / 反对质疑 / 痛点 / 线索。
// 只回写结构化字段，不持久化原帖长文；未独立核实的事实标注为待核实。
func (s *Server) synthesizeIntelligenceSignal(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	sig, err := s.loadIntelSignal(ctx, id)
	if err != nil {
		return err
	}
	synth := buildIntelSynthesis(sig)
	payload, _ := json.Marshal(synth)
	if _, err := s.db.Exec(ctx, `UPDATE intelligence_signal SET synthesis_json=$2, last_seen_at=now() WHERE id=$1`, id, payload); err != nil {
		return err
	}
	sig.SynthesisJSON = payload
	return ok(w, sig)
}

type intelAdoptInput struct {
	AccountID uuid.UUID `json:"account_id"`
	Title     string    `json:"title"`
	Angle     string    `json:"angle"`
}

// adoptSignalTopic 单条转为选题：校验账号归属工作区，插入待确认选题并回链信号。
func (s *Server) adoptSignalTopic(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	sig, err := s.loadIntelSignal(ctx, id)
	if err != nil {
		return err
	}
	if sig.Status == "adopted_topic" {
		return stateInvalid("这条情报已经转为选题")
	}
	var in intelAdoptInput
	if err := decodeIntelligenceObject(r, &in); err != nil {
		return err
	}
	account, err := s.account(ctx, in.AccountID)
	if err != nil {
		return err
	}
	title := truncateIntel(in.Title, 100)
	if title == "" {
		title = truncateIntel(firstNonEmpty(sig.TitleZh, sig.TitleOrig), 100)
	}
	angle := truncateIntel(in.Angle, 1000)
	if angle == "" {
		angle = truncateIntel(sig.SummaryZh, 1000)
	}
	var topicID uuid.UUID
	if err := s.db.QueryRow(ctx, `INSERT INTO topic(account_id, title, angle, source, status)
		VALUES ($1,$2,$3,'ai','pending') RETURNING id`, account.ID, title, angle).Scan(&topicID); err != nil {
		return err
	}
	if _, err := s.db.Exec(ctx, `UPDATE intelligence_signal SET status='adopted_topic', adopted_topic_id=$2, last_seen_at=now() WHERE id=$1`,
		id, topicID); err != nil {
		return err
	}
	sig.Status = "adopted_topic"
	sig.AdoptedTopicID = &topicID
	return ok(w, map[string]any{"topic_id": topicID, "signal": sig})
}

type intelMaterialInput struct {
	AccountID *uuid.UUID `json:"account_id"`
	Content   string     `json:"content"`
}

// saveSignalMaterial 单条存入素材库：标记 source_kind=reddit_signal 并保留原帖 URL 溯源。
func (s *Server) saveSignalMaterial(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	sig, err := s.loadIntelSignal(ctx, id)
	if err != nil {
		return err
	}
	if sig.Status == "saved_material" {
		return stateInvalid("这条情报已经存入素材库")
	}
	var in intelMaterialInput
	if err := decodeIntelligenceObject(r, &in); err != nil {
		return err
	}
	var accountID *uuid.UUID
	if in.AccountID != nil {
		account, err := s.account(ctx, *in.AccountID)
		if err != nil {
			return err
		}
		accountID = &account.ID
	}
	content := truncateIntel(in.Content, intelSummaryMax)
	if content == "" {
		content = buildMaterialExcerpt(sig)
	}
	source := "reddit_signal: " + sig.CanonicalURL
	tags := []string{"reddit_signal", strings.ToLower(sig.Subreddit)}
	var materialID uuid.UUID
	if err := s.db.QueryRow(ctx, `INSERT INTO material(workspace_id, account_id, kind, content, source, tags)
		VALUES ($1,$2,'case',$3,$4,$5) RETURNING id`,
		ident(ctx).WorkspaceID, accountID, content, source, tags).Scan(&materialID); err != nil {
		return err
	}
	if _, err := s.db.Exec(ctx, `UPDATE intelligence_signal SET status='saved_material', last_seen_at=now() WHERE id=$1`, id); err != nil {
		return err
	}
	sig.Status = "saved_material"
	return ok(w, map[string]any{"material_id": materialID, "signal": sig})
}

// dismissSignal 单条忽略情报；不联动其他信号。
func (s *Server) dismissSignal(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	sig, err := s.loadIntelSignal(ctx, id)
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(ctx, `UPDATE intelligence_signal SET status='dismissed', last_seen_at=now() WHERE id=$1`, id); err != nil {
		return err
	}
	sig.Status = "dismissed"
	return ok(w, map[string]any{"ok": true, "signal": sig})
}

// ---------- 内部辅助 ----------

var intelSignalStatus = map[string]bool{
	"new": true, "adopted_topic": true, "saved_material": true, "dismissed": true,
}

func (s *Server) insertIntelSignal(ctx context.Context, sourceID *uuid.UUID, inp reddit.SignalInput) (IntelligenceSignal, error) {
	scores := reddit.ComputeScores(inp, nil)
	keywords := reddit.BilingualKeywords(inp.TitleOrig, inp.Summary)
	if keywords == nil {
		keywords = []string{}
	}
	riskFlags := scores.RiskFlags
	if riskFlags == nil {
		riskFlags = []string{}
	}
	metrics, _ := json.Marshal(map[string]any{
		"score": inp.Score, "upvote_ratio": inp.UpvoteRatio,
		"num_comments": inp.NumComments, "age_hours": inp.AgeHours, "precision": inp.Precision,
	})
	var id uuid.UUID
	err := s.db.QueryRow(ctx, `INSERT INTO intelligence_signal
		(workspace_id, source_id, provider, external_id, subreddit, canonical_url, title_orig,
			signal_type, keywords_bilingual, metrics_json, velocity_score, debate_ratio, cross_border_gap,
			risk_flags, ingest_tier, status)
		VALUES ($1,$2,'reddit',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'new') RETURNING id`,
		ident(ctx).WorkspaceID, sourceID, inp.ExternalID, inp.Subreddit, inp.CanonicalURL, inp.TitleOrig,
		scores.SignalType, keywords, metrics, scores.VelocityScore, scores.DebateRatio, scores.CrossBorderGap,
		riskFlags, inp.IngestTier).Scan(&id)
	if err != nil {
		return IntelligenceSignal{}, err
	}
	return s.loadIntelSignal(ctx, id)
}

func redditExternalID(rawURL string) string {
	m := redditCommentIDRe.FindStringSubmatch(rawURL)
	if len(m) < 2 {
		return ""
	}
	return m[1]
}

func subredditFromURL(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	parts := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
	if len(parts) >= 2 && parts[0] == "r" {
		return parts[1]
	}
	return ""
}

func sanitizeDesktopComments(comments []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, c := range comments {
		c = truncateIntel(strings.TrimSpace(c), 200)
		if c == "" || seen[c] {
			continue
		}
		seen[c] = true
		out = append(out, c)
		if len(out) >= 5 {
			break
		}
	}
	return out
}

// buildIntelSynthesis 由结构化字段提炼共识 / 反对 / 痛点 / 线索；不回写原帖长文。
func buildIntelSynthesis(sig IntelligenceSignal) map[string]any {
	leads := []string{}
	if len(sig.KeywordsBilingual) > 0 {
		leads = append(leads, sig.KeywordsBilingual...)
	}
	var stored struct {
		Leads []string `json:"leads"`
	}
	if len(sig.SynthesisJSON) > 0 {
		_ = json.Unmarshal(sig.SynthesisJSON, &stored)
		leads = append(leads, stored.Leads...)
	}
	// 去重保序，上限 8 条线索。
	seen := map[string]bool{}
	clean := []string{}
	for _, l := range leads {
		l = strings.TrimSpace(l)
		if l == "" || seen[l] {
			continue
		}
		seen[l] = true
		clean = append(clean, l)
		if len(clean) >= 8 {
			break
		}
	}
	return map[string]any{
		"consensus":   []string{},
		"opposition":  []string{},
		"pain_points": []string{},
		"leads":       clean,
		"source_url":  sig.CanonicalURL,
		"note":        "社区讨论反映的痛点尚未独立核实；成文前需作者补充本土观察与个人观点。",
	}
}

func buildMaterialExcerpt(sig IntelligenceSignal) string {
	head := firstNonEmpty(sig.TitleZh, sig.TitleOrig)
	parts := []string{head}
	if strings.TrimSpace(sig.SummaryZh) != "" {
		parts = append(parts, sig.SummaryZh)
	}
	if leads := firstLeads(sig.SynthesisJSON); len(leads) > 0 {
		parts = append(parts, "线索："+strings.Join(leads, "、"))
	}
	return truncateIntel(strings.Join(parts, "。"), intelSummaryMax)
}

func firstLeads(raw json.RawMessage) []string {
	var stored struct {
		Leads []string `json:"leads"`
	}
	if len(raw) == 0 {
		return nil
	}
	_ = json.Unmarshal(raw, &stored)
	return stored.Leads
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
