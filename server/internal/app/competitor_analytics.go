package app

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// A-08 / UA-08-4：竞品快照刷新、榜单、对比、趋势、选题机会与 CSV 导出。
// 红线：数据只来自已导入/已授权来源（external_account_fact / external_work_fact）；
// 选题机会仅为只读规则建议，生成待确认选题卡片/建议文本，不直接入库、不批量执行；
// 本工单不做定时调度，快照由手动刷新接口单次触发。

// competitorMetricAliases 标准指标键到原始报表列名的别名映射（大小写不敏感）。
var competitorMetricAliases = map[string][]string{
	"fans":     {"粉丝数", "粉丝", "粉丝量", "follower", "followers"},
	"likes":    {"点赞数", "点赞", "获赞", "like", "likes"},
	"collects": {"收藏数", "收藏", "collect", "collects"},
	"comments": {"评论数", "评论", "comment", "comments"},
	"plays":    {"播放量", "播放", "阅读量", "阅读", "view", "views"},
	"shares":   {"转发数", "分享", "转发", "share", "shares"},
}

// canonicalMetricKey 把原始指标列名映射为标准键；未命中时保留原键。
func canonicalMetricKey(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return raw
	}
	for std, aliases := range competitorMetricAliases {
		for _, a := range aliases {
			if strings.ToLower(a) == trimmed {
				return std
			}
		}
	}
	return raw
}

// canonicalizeCompetitorMetrics 归一化事实指标：标准键写入标准名，数值保留。
func canonicalizeCompetitorMetrics(raw map[string]any) map[string]any {
	out := make(map[string]any, len(raw))
	for k, v := range raw {
		out[canonicalMetricKey(k)] = v
	}
	return out
}

// metricNumber 从指标表中取数值；非数值返回 nil。
func metricNumber(metrics map[string]any, key string) *float64 {
	if len(metrics) == 0 {
		return nil
	}
	v, ok := metrics[key]
	if !ok {
		return nil
	}
	switch n := v.(type) {
	case float64:
		return &n
	case int:
		f := float64(n)
		return &f
	case int32:
		f := float64(n)
		return &f
	case json.Number:
		if f, err := n.Float64(); err == nil {
			return &f
		}
	case string:
		if f, err := parseFloatFlex(n); err == nil {
			return &f
		}
	}
	return nil
}

// parseFlex 兼容千分位/中文逗号的数值解析。
func parseFloatFlex(s string) (float64, error) {
	compact := strings.ReplaceAll(strings.ReplaceAll(s, ",", ""), "，", "")
	return strconv.ParseFloat(compact, 64)
}

// competitorSnapshotDTO 是每日快照投影。
type competitorSnapshotDTO struct {
	ID                 uuid.UUID      `json:"id"`
	CompetitorAccountID uuid.UUID    `json:"competitor_account_id"`
	SnapshotDate       string         `json:"snapshot_date"`
	Platform           string         `json:"platform"`
	Metrics            map[string]any `json:"metrics"`
	WorkCount          int            `json:"work_count"`
	SourceFactCount    int            `json:"source_fact_count"`
	CreatedAt          time.Time      `json:"created_at"`
}

// refreshCompetitorSnapshot 单账号单次手动刷新：按导入事实聚合当日快照。
// 不做定时调度；重复刷新同日快照走 upsert 覆盖。
func (s *Server) refreshCompetitorSnapshot(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.requireEditor(ctx); err != nil {
		return err
	}
	var in struct {
		AccountID   string `json:"account_id"`
		SnapshotDate string `json:"snapshot_date"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	accountID, err := uuid.Parse(strings.TrimSpace(in.AccountID))
	if err != nil || accountID == uuid.Nil {
		return validation("竞品账号 ID 无效")
	}
	account, err := s.competitorAccountFor(ctx, accountID)
	if err != nil {
		return err
	}

	snapshotDate := s.now().In(s.loc)
	if strings.TrimSpace(in.SnapshotDate) != "" {
		parsed, err := time.Parse("2006-01-02", strings.TrimSpace(in.SnapshotDate))
		if err != nil {
			return validation("快照日期格式应为 YYYY-MM-DD")
		}
		snapshotDate = parsed
	}
	dateText := snapshotDate.Format("2006-01-02")

	id := ident(ctx)
	// 最新一条账号事实指标；账号事实数与作品事实数分别统计。
	var accountMetrics map[string]any
	var accountFactCount, workFactCount int
	err = s.db.QueryRow(ctx,
		`SELECT metrics FROM external_account_fact
		  WHERE workspace_id=$1 AND provider=$2 AND external_key=$3
		    AND (platform='' OR platform=$4)
		  ORDER BY captured_at DESC LIMIT 1`,
		id.WorkspaceID, account.Provider, account.ExternalKey, account.Platform,
	).Scan(&accountMetrics)
	if err != nil && err != pgx.ErrNoRows {
		return err
	}
	if err := s.db.QueryRow(ctx,
		`SELECT count(*) FROM external_account_fact
		  WHERE workspace_id=$1 AND provider=$2 AND external_key=$3
		    AND (platform='' OR platform=$4)`,
		id.WorkspaceID, account.Provider, account.ExternalKey, account.Platform,
	).Scan(&accountFactCount); err != nil {
		return err
	}
	if err := s.db.QueryRow(ctx,
		`SELECT count(*) FROM external_work_fact
		  WHERE workspace_id=$1 AND provider=$2 AND external_key=$3
		    AND (platform='' OR platform=$4)`,
		id.WorkspaceID, account.Provider, account.ExternalKey, account.Platform,
	).Scan(&workFactCount); err != nil {
		return err
	}
	if accountMetrics == nil {
		accountMetrics = map[string]any{}
	}
	metrics := canonicalizeCompetitorMetrics(accountMetrics)
	sourceFactCount := accountFactCount + workFactCount

	metricsJSON, _ := json.Marshal(metrics)
	var dto competitorSnapshotDTO
	err = s.db.QueryRow(ctx,
		`INSERT INTO competitor_snapshot
		   (workspace_id, competitor_account_id, snapshot_date, platform, metrics, work_count, source_fact_count, created_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,now())
		 ON CONFLICT (workspace_id, competitor_account_id, snapshot_date) DO UPDATE
		   SET platform=EXCLUDED.platform, metrics=EXCLUDED.metrics,
		       work_count=EXCLUDED.work_count, source_fact_count=EXCLUDED.source_fact_count,
		       created_at=now()
		 RETURNING id, competitor_account_id, snapshot_date::text, platform, metrics, work_count, source_fact_count, created_at`,
		id.WorkspaceID, accountID, dateText, account.Platform, metricsJSON, workFactCount, sourceFactCount,
	).Scan(&dto.ID, &dto.CompetitorAccountID, &dto.SnapshotDate, &dto.Platform, &dto.Metrics, &dto.WorkCount, &dto.SourceFactCount, &dto.CreatedAt)
	if err != nil {
		return err
	}
	s.audit(ctx, "competitor_snapshot_refresh", "competitor_account", accountID.String(), "ok",
		map[string]any{"work_count": workFactCount, "source_fact_count": sourceFactCount})
	return ok(w, dto)
}

// snapshotRow 是榜单/对比共用的快照投影。
type snapshotRow struct {
	AccountID      uuid.UUID
	Name           string
	Provider       string
	Platform       string
	ExternalKey    string
	Note           string
	SnapshotDate   string
	Metrics        map[string]any
	WorkCount      int
	SourceFactCount int
}

// latestSnapshots 取窗口内每个账号最新一条快照，可按平台过滤。
func (s *Server) latestSnapshots(ctx context.Context, platform string, from, to time.Time, accountIDs []uuid.UUID) ([]snapshotRow, error) {
	id := ident(ctx)
	args := []any{id.WorkspaceID}
	where := "WHERE c.workspace_id=$1"
	idx := 2
	if platform != "" {
		where += " AND (c.platform='' OR c.platform=$2)"
		args = append(args, platform)
		idx++
	}
	if !from.IsZero() {
		where += " AND snap.snapshot_date >= $" + strconv.Itoa(idx)
		args = append(args, from.Format("2006-01-02"))
		idx++
	}
	if !to.IsZero() {
		where += " AND snap.snapshot_date <= $" + strconv.Itoa(idx)
		args = append(args, to.Format("2006-01-02"))
		idx++
	}
	if len(accountIDs) > 0 {
		where += " AND c.id = ANY($" + strconv.Itoa(idx) + ")"
		args = append(args, accountIDs)
		idx++
	}
	q := `SELECT DISTINCT ON (c.id)
	        c.id, c.name, c.provider, c.platform, c.external_key, c.note,
	        snap.snapshot_date::text, snap.metrics, snap.work_count, snap.source_fact_count
	      FROM competitor_account c
	      JOIN competitor_snapshot snap ON snap.competitor_account_id=c.id
	      ` + where + `
	      ORDER BY c.id, snap.snapshot_date DESC`
	rows, err := s.db.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []snapshotRow{}
	for rows.Next() {
		var row snapshotRow
		if err := rows.Scan(&row.AccountID, &row.Name, &row.Provider, &row.Platform, &row.ExternalKey,
			&row.Note, &row.SnapshotDate, &row.Metrics, &row.WorkCount, &row.SourceFactCount); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, nil
}

// competitorRankingEntry 榜单条目。
type competitorRankingEntry struct {
	competitorAccountDTO
	SnapshotDate    string         `json:"snapshot_date"`
	Metrics         map[string]any `json:"metrics"`
	WorkCount       int            `json:"work_count"`
	SourceFactCount int            `json:"source_fact_count"`
	Rank            int            `json:"rank"`
	MetricValue     *float64       `json:"metric_value"`
}

// competitorRanking 按指标对窗口内有快照的账号排序（榜单）。
func (s *Server) competitorRanking(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	platform := queryText(r, "platform")
	metric := strings.TrimSpace(r.URL.Query().Get("metric"))
	if metric == "" {
		metric = "fans"
	}
	from, to, err := rangoDateRange(r)
	if err != nil {
		return err
	}
	rows, err := s.latestSnapshots(ctx, platform, from, to, nil)
	if err != nil {
		return err
	}
	entries := make([]competitorRankingEntry, 0, len(rows))
	for _, row := range rows {
		entry := competitorRankingEntry{
			competitorAccountDTO: competitorAccountDTO{
				ID: row.AccountID, Name: row.Name, Provider: row.Provider, Platform: row.Platform,
				ExternalKey: row.ExternalKey, Note: row.Note,
			},
			SnapshotDate: row.SnapshotDate, Metrics: row.Metrics,
			WorkCount: row.WorkCount, SourceFactCount: row.SourceFactCount,
			MetricValue: metricNumber(row.Metrics, metric),
		}
		entries = append(entries, entry)
	}
	sort.Slice(entries, func(a, b int) bool {
		av, bv := float64(0), float64(0)
		if entries[a].MetricValue != nil {
			av = *entries[a].MetricValue
		}
		if entries[b].MetricValue != nil {
			bv = *entries[b].MetricValue
		}
		if av != bv {
			return av > bv
		}
		return entries[a].Name < entries[b].Name
	})
	for i := range entries {
		entries[i].Rank = i + 1
	}
	return ok(w, entries)
}

// competitorCompareEntry 对比条目。
type competitorCompareEntry struct {
	competitorAccountDTO
	LatestSnapshotDate string    `json:"latest_snapshot_date"`
	MetricValue         *float64 `json:"metric_value"`
	MetricAverage      *float64 `json:"metric_average"`
	SnapshotCount       int       `json:"snapshot_count"`
	WorkCount           int       `json:"work_count"`
	SourceFactCount     int       `json:"source_fact_count"`
}

// competitorCompare 多账号指标对比：取窗口内最新快照与窗口均值。
func (s *Server) competitorCompare(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	platform := queryText(r, "platform")
	metric := strings.TrimSpace(r.URL.Query().Get("metric"))
	if metric == "" {
		metric = "fans"
	}
	from, to, err := rangoDateRange(r)
	if err != nil {
		return err
	}
	rawIDs := strings.TrimSpace(r.URL.Query().Get("account_ids"))
	if rawIDs == "" {
		return validation("account_ids 不能为空")
	}
	accountIDs := []uuid.UUID{}
	for _, part := range strings.Split(rawIDs, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		id, err := uuid.Parse(part)
		if err != nil || id == uuid.Nil {
			return validation("account_ids 包含无效账号 ID")
		}
		accountIDs = append(accountIDs, id)
	}
	if len(accountIDs) == 0 {
		return validation("account_ids 不能为空")
	}
	latest, err := s.latestSnapshots(ctx, platform, from, to, accountIDs)
	if err != nil {
		return err
	}
	// 窗口内全部快照用于均值计算。
	id := ident(ctx)
	rows, err := s.db.Query(ctx,
		`SELECT snap.competitor_account_id, snap.snapshot_date::text, snap.metrics
		   FROM competitor_snapshot snap
		  WHERE snap.workspace_id=$1 AND snap.competitor_account_id = ANY($2)
		    AND ($3::date IS NULL OR snap.snapshot_date >= $3)
		    AND ($4::date IS NULL OR snap.snapshot_date <= $4)
		  ORDER BY snap.snapshot_date`,
		id.WorkspaceID, accountIDs, dateOrNil(from), dateOrNil(to))
	if err != nil {
		return err
	}
	defer rows.Close()
	type agg struct {
		sum   float64
		count int
	}
	aggByAccount := map[uuid.UUID]*agg{}
	for rows.Next() {
		var accountID uuid.UUID
		var snapshotDate string
		var metrics map[string]any
		if err := rows.Scan(&accountID, &snapshotDate, &metrics); err != nil {
			return err
		}
		a := aggByAccount[accountID]
		if a == nil {
			a = &agg{}
			aggByAccount[accountID] = a
		}
		if v := metricNumber(metrics, metric); v != nil {
			a.sum += *v
			a.count++
		} else {
			a.count++
		}
	}

	entries := make([]competitorCompareEntry, 0, len(latest))
	for _, row := range latest {
		entry := competitorCompareEntry{
			competitorAccountDTO: competitorAccountDTO{
				ID: row.AccountID, Name: row.Name, Provider: row.Provider, Platform: row.Platform,
				ExternalKey: row.ExternalKey, Note: row.Note,
			},
			LatestSnapshotDate: row.SnapshotDate,
			MetricValue:        metricNumber(row.Metrics, metric),
			WorkCount:          row.WorkCount,
			SourceFactCount:    row.SourceFactCount,
		}
		if a := aggByAccount[row.AccountID]; a != nil {
			entry.SnapshotCount = a.count
			if a.count > 0 {
				avg := a.sum / float64(a.count)
				entry.MetricAverage = &avg
			}
		}
		entries = append(entries, entry)
	}
	return ok(w, entries)
}

// competitorTrendPoint 趋势单点。
type competitorTrendPoint struct {
	Date  string   `json:"date"`
	Value *float64 `json:"value"`
}

// competitorTrendDTO 趋势序列。
type competitorTrendDTO struct {
	AccountID uuid.UUID            `json:"account_id"`
	Metric    string               `json:"metric"`
	Points    []competitorTrendPoint `json:"points"`
}

// competitorTrends 单账号最近 N 天指标趋势。
func (s *Server) competitorTrends(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	accountID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	account, err := s.competitorAccountFor(ctx, accountID)
	if err != nil {
		return err
	}
	metric := strings.TrimSpace(r.URL.Query().Get("metric"))
	if metric == "" {
		metric = "fans"
	}
	days := queryInt(r, "days", 30)
	if days < 1 {
		days = 30
	}
	if days > 90 {
		days = 90
	}
	since := s.now().In(s.loc).AddDate(0, 0, -days+1)
	id := ident(ctx)
	rows, err := s.db.Query(ctx,
		`SELECT snapshot_date::text, metrics FROM competitor_snapshot
		  WHERE workspace_id=$1 AND competitor_account_id=$2 AND snapshot_date >= $3
		  ORDER BY snapshot_date`,
		id.WorkspaceID, accountID, since.Format("2006-01-02"))
	if err != nil {
		return err
	}
	defer rows.Close()
	points := []competitorTrendPoint{}
	for rows.Next() {
		var dateText string
		var metrics map[string]any
		if err := rows.Scan(&dateText, &metrics); err != nil {
			return err
		}
		points = append(points, competitorTrendPoint{Date: dateText, Value: metricNumber(metrics, metric)})
	}
	return ok(w, competitorTrendDTO{AccountID: account.ID, Metric: metric, Points: points})
}

// competitorOpportunity 规则式选题机会（只读建议，不写入选题库）。
type competitorOpportunity struct {
	Kind          string   `json:"kind"` // benchmark | top_work | sparse_data
	Title         string   `json:"title"`
	Rationale     string   `json:"rationale"`
	SuggestedCard string   `json:"suggested_card"`
	SourceRefs    []string `json:"source_refs"`
}

// competitorOpportunities 基于已导入事实生成只读选题建议；不直接入库、不批量执行。
func (s *Server) competitorOpportunities(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	platform := queryText(r, "platform")
	from, to, err := rangoDateRange(r)
	if err != nil {
		return err
	}
	rows, err := s.latestSnapshots(ctx, platform, from, to, nil)
	if err != nil {
		return err
	}
	id := ident(ctx)
	opportunities := []competitorOpportunity{}

	for _, row := range rows {
		fans := metricNumber(row.Metrics, "fans")
		likes := metricNumber(row.Metrics, "likes")
		collects := metricNumber(row.Metrics, "collects")
		comments := metricNumber(row.Metrics, "comments")
		engagement := 0.0
		if fans != nil && *fans > 0 {
			eng := 0.0
			for _, v := range []*float64{likes, collects, comments} {
				if v != nil {
					eng += *v
				}
			}
			engagement = eng / *fans
		}
		refs := []string{row.ExternalKey}

		if row.SourceFactCount < 3 {
			opportunities = append(opportunities, competitorOpportunity{
				Kind:          "sparse_data",
				Title:         "对标账号样本较少，结论需谨慎",
				Rationale:     "当前导入事实不足 3 条，互动率与内容规律可能失真；建议先补充自行导出的报表。",
				SuggestedCard: "待补充导入数据后再围绕「" + row.Name + "」提炼选题方向。",
				SourceRefs:    refs,
			})
			continue
		}

		if engagement >= 0.05 {
			opportunities = append(opportunities, competitorOpportunity{
				Kind:  "benchmark",
				Title: "对标账号 " + row.Name + " 近期互动率较高",
				Rationale: "按已导入快照估算互动率约 " + formatPercent(engagement) +
					"（点赞+收藏+评论 / 粉丝），可参考其选题方向与表达结构。",
				SuggestedCard: "参考「" + row.Name + "」近期高互动内容，拟定 1 个相近角度的待确认选题。",
				SourceRefs:    refs,
			})
		}

		// 作品事实中互动靠前的作品作为选题参照。
		topTitle, topRef, err := s.topCompetitorWork(ctx, id.WorkspaceID, row)
		if err != nil {
			return err
		}
		if topTitle != "" {
			opportunities = append(opportunities, competitorOpportunity{
				Kind:          "top_work",
				Title:         "作品《" + topTitle + "》互动靠前",
				Rationale:     "该作品在已导入事实中指标居前，可围绕相近角度做选题；仅为建议，待确认后再入库。",
				SuggestedCard: "参照《" + topTitle + "》的切入点，拟 1 条待确认选题（不直接发布）。",
				SourceRefs:    append(refs, topRef),
			})
		}
	}
	return ok(w, opportunities)
}

// topCompetitorWork 取该账号已导入作品事实中指标数值最高的一条标题与标识。
func (s *Server) topCompetitorWork(ctx context.Context, workspaceID uuid.UUID, row snapshotRow) (string, string, error) {
	rows, err := s.db.Query(ctx,
		`SELECT title, external_key, metrics FROM external_work_fact
		  WHERE workspace_id=$1 AND provider=$2 AND external_key=$3
		    AND (platform='' OR platform=$4)`,
		workspaceID, row.Provider, row.ExternalKey, row.Platform)
	if err != nil {
		return "", "", err
	}
	defer rows.Close()
	bestTitle, bestKey := "", ""
	bestValue := -1.0
	for rows.Next() {
		var title, key string
		var metrics map[string]any
		if err := rows.Scan(&title, &key, &metrics); err != nil {
			return "", "", err
		}
		value := 0.0
		for _, k := range []string{"likes", "collects", "comments", "plays", "shares"} {
			if v := metricNumber(metrics, k); v != nil {
				value += *v
			}
		}
		if value > bestValue {
			bestValue, bestTitle, bestKey = value, title, key
		}
	}
	if bestTitle == "" {
		return "", "", nil
	}
	return bestTitle, bestKey, nil
}

// competitorExportCSV 导出榜单 CSV（复用 r4.go 导出风格；公式注入逐格转义）。
func (s *Server) competitorExportCSV(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	platform := queryText(r, "platform")
	metric := strings.TrimSpace(r.URL.Query().Get("metric"))
	if metric == "" {
		metric = "fans"
	}
	from, to, err := rangoDateRange(r)
	if err != nil {
		return err
	}
	rows, err := s.latestSnapshots(ctx, platform, from, to, nil)
	if err != nil {
		return err
	}
	type ranked struct {
		row   snapshotRow
		value *float64
	}
	list := make([]ranked, 0, len(rows))
	for _, row := range rows {
		list = append(list, ranked{row: row, value: metricNumber(row.Metrics, metric)})
	}
	sort.Slice(list, func(a, b int) bool {
		av, bv := float64(0), float64(0)
		if list[a].value != nil {
			av = *list[a].value
		}
		if list[b].value != nil {
			bv = *list[b].value
		}
		if av != bv {
			return av > bv
		}
		return list[a].row.Name < list[b].row.Name
	})

	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="competitor-analysis.csv"`)
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"排名", "账号名称", "来源", "平台", "标识", "快照日期", "指标", "指标数值", "作品数", "事实数"})
	for i, item := range list {
		row := item.row
		value := ""
		if item.value != nil {
			value = formatNumber(*item.value)
		}
		cells := []string{
			strconv.Itoa(i + 1), row.Name, row.Provider, row.Platform, row.ExternalKey,
			row.SnapshotDate, metric, value, strconv.Itoa(row.WorkCount), strconv.Itoa(row.SourceFactCount),
		}
		for j := range cells {
			cells[j] = agentCSVSafeCell(cells[j])
		}
		_ = cw.Write(cells)
	}
	cw.Flush()
	return nil
}

// rangoDateRange 解析 from/to 日期；缺省为窗口内不限制。
func rangoDateRange(r *http.Request) (time.Time, time.Time, error) {
	from, err := queryCompetitorDate(r, "from")
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	to, err := queryCompetitorDate(r, "to")
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	return from, to, nil
}

func queryCompetitorDate(r *http.Request, name string) (time.Time, error) {
	raw := strings.TrimSpace(r.URL.Query().Get(name))
	if raw == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse("2006-01-02", raw)
	if err != nil {
		return time.Time{}, validation("日期格式应为 YYYY-MM-DD")
	}
	return t, nil
}

func dateOrNil(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t.Format("2006-01-02")
}

// formatPercent 把比率格式化为两位小数字符串。
func formatPercent(v float64) string {
	return strconv.FormatFloat(v*100, 'f', 2, 64) + "%"
}

// formatNumber 紧凑格式化数值。
func formatNumber(v float64) string {
	return strconv.FormatFloat(v, 'f', 2, 64)
}
