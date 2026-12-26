package app

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// 映射注册表与字段级投影（20 文档 §6.5、§8.4、§9.1、§9.4）。
//
// 首版注册表是代码常量，不新增数据库表；按 platform + adapter_version + mapping_version 冻结
// 允许的 scope、标准键、字段路径、单位与是否允许投影正式快照。客户端不能自定义路径，
// 也不能把未知键映射成 reads。

const (
	metricUnitUsers   = "users"
	metricUnitTimes   = "times"
	metricUnitCount   = "count"
	metricUnitUnknown = "unknown"

	metricQualityApproved   = "approved"
	metricQualityHeld       = "held"
	metricQualitySuperseded = "superseded"

	// 正式计数字段按列区分上限（§9.2）：int 列不得超过 2147483647，impressions 为 bigint。
	metricIntColumnMax    = math.MaxInt32
	metricBigintColumnMax = int64(1e12)
)

// metricFieldRule 描述一个标准键在某个平台/映射版本下的投影规则。
type metricFieldRule struct {
	Key string
	// Unit 是该键在平台上的口径；unknown 的字段只存观测，不投影正式 reads/shares。
	Unit string
	// Precision 为 exact 时才能自动采用；rounded/estimated 只能展示。
	Precision string
	// ProjectsTo 为空表示只存观测，不写 metric_snapshot。
	ProjectsTo string
}

type metricMapping struct {
	Platform       string
	AdapterVersion string
	MappingVersion int
	Scope          string
	Fields         map[string]metricFieldRule
}

// metricMappings 是首版只读注册表。新增平台字段必须新增 mapping_version 并保留旧版本只读。
var metricMappings = []metricMapping{
	{
		Platform: "xhs", AdapterVersion: "xhs-1", MappingVersion: 1, Scope: observationScopeWork,
		Fields: map[string]metricFieldRule{
			// view_times 单位未确认（§17.1.1）：只存观测，不投影 reads。
			"view_times":     {Key: "view_times", Unit: metricUnitUnknown, Precision: "exact"},
			"like_count":     {Key: "like_count", Unit: metricUnitCount, Precision: "exact", ProjectsTo: "likes"},
			"favorite_count": {Key: "favorite_count", Unit: metricUnitCount, Precision: "exact", ProjectsTo: "favorites"},
			"comment_count":  {Key: "comment_count", Unit: metricUnitCount, Precision: "exact", ProjectsTo: "comments"},
			// share_times 语义是"分享次数"，登记为 times（数据库 share_unit 只接受
			// users/times/unknown，迁移 00050）。适配器必须同样上报 times——
			// validateObservationMapping 要求观测单位与登记一致，上报 count 会被 422 拒绝。
			"share_times": {Key: "share_times", Unit: metricUnitTimes, Precision: "exact", ProjectsTo: "shares"},
			"impressions": {Key: "impressions", Unit: metricUnitTimes, Precision: "exact", ProjectsTo: "impressions"},
		},
	},
	{
		Platform: "wechat_mp", AdapterVersion: "wechat-mp-1", MappingVersion: 1, Scope: observationScopeWork,
		Fields: map[string]metricFieldRule{
			// read_num/share_num 单位未确认（§17.1.1）：只存观测。
			"read_times":    {Key: "read_times", Unit: metricUnitUnknown, Precision: "exact"},
			"read_users":    {Key: "read_users", Unit: metricUnitUsers, Precision: "exact", ProjectsTo: "reads"},
			"like_count":    {Key: "like_count", Unit: metricUnitCount, Precision: "exact", ProjectsTo: "likes"},
			"comment_count": {Key: "comment_count", Unit: metricUnitCount, Precision: "exact", ProjectsTo: "comments"},
			"wow_count":     {Key: "wow_count", Unit: metricUnitCount, Precision: "exact", ProjectsTo: "wows"},
			"share_users":   {Key: "share_users", Unit: metricUnitUsers, Precision: "exact", ProjectsTo: "shares"},
			"share_times":   {Key: "share_times", Unit: metricUnitTimes, Precision: "exact", ProjectsTo: "shares"},
			"impressions":   {Key: "impressions", Unit: metricUnitTimes, Precision: "exact", ProjectsTo: "impressions"},
		},
	},
	{
		// 视频号首期只同步镜像与完整观测（docs/48 §6.7，owner 2026-12-26 补充口径）：
		// post_list 字段已真机校准，登记字段供服务端校验与观测确认采用；
		// 尚未建立本地作品绑定列，所以 ProjectsTo 全空，不写 metric_snapshot。
		Platform: "wechat_channels", AdapterVersion: "channels-1", MappingVersion: 1, Scope: observationScopeWork,
		Fields: map[string]metricFieldRule{
			"view_times":        {Key: "view_times", Unit: metricUnitTimes, Precision: "exact"},
			"like_count":        {Key: "like_count", Unit: metricUnitCount, Precision: "exact"},
			"comment_count":     {Key: "comment_count", Unit: metricUnitCount, Precision: "exact"},
			"share_times":       {Key: "share_times", Unit: metricUnitTimes, Precision: "exact"},
			"favorite_count":    {Key: "favorite_count", Unit: metricUnitCount, Precision: "exact"},
			"finish_rate":       {Key: "finish_rate", Unit: metricUnitUnknown, Precision: "rounded"},
			"avg_play_time_sec": {Key: "avg_play_time_sec", Unit: metricUnitUnknown, Precision: "rounded"},
		},
	},
}

// accountMetricMappings 是账号观测（scope=account）的字段注册表（docs/20 §8.2/§9.3）。
// 账号观测不写 metric_snapshot（无作品节点），投影目标是 account_metric_daily：
//   - followers_total（当前总数）→ cumulate（保留 as_of_at，不冒充全天最终值）；
//   - new_follow_users / cancel_follow_users（单日范围）→ new_follow / cancel_follow；
//   - net_follow_users（平台只给净增时）→ net_follow，不反推 new/cancel。
// 单位未逐平台确认前统一 users（人数口径），仅 exact 精度可投影。
var accountMetricMappings = []metricMapping{
	{
		Platform: "xhs", AdapterVersion: "xhs-1", MappingVersion: 1, Scope: observationScopeAccount,
		Fields: map[string]metricFieldRule{
			"followers_total":    {Key: "followers_total", Unit: metricUnitUsers, Precision: "exact"},
			"new_follow_users":   {Key: "new_follow_users", Unit: metricUnitUsers, Precision: "exact"},
			"cancel_follow_users": {Key: "cancel_follow_users", Unit: metricUnitUsers, Precision: "exact"},
			"net_follow_users":   {Key: "net_follow_users", Unit: metricUnitUsers, Precision: "exact"},
		},
	},
	{
		Platform: "wechat_mp", AdapterVersion: "wechat-mp-1", MappingVersion: 1, Scope: observationScopeAccount,
		Fields: map[string]metricFieldRule{
			"followers_total":    {Key: "followers_total", Unit: metricUnitUsers, Precision: "exact"},
			"new_follow_users":   {Key: "new_follow_users", Unit: metricUnitUsers, Precision: "exact"},
			"cancel_follow_users": {Key: "cancel_follow_users", Unit: metricUnitUsers, Precision: "exact"},
			"net_follow_users":   {Key: "net_follow_users", Unit: metricUnitUsers, Precision: "exact"},
		},
	},
}

// validateAccountObservationMapping 校验账号观测字段是否登记（与作品映射同规则）。
func validateAccountObservationMapping(platform, adapterVersion string, mappingVersion int, in platformObservationInput) error {
	mapping, ok := lookupAccountMetricMapping(platform, adapterVersion, mappingVersion)
	if !ok {
		return apiErr(422, "platform_mapping_unsupported", "账号观测映射版本不在支持范围内，请升级客户端")
	}
	keys := make([]string, 0, len(in.Values))
	for k := range in.Values {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, key := range keys {
		if _, exists := mapping.Fields[key]; !exists {
			return validation("账号观测包含未登记的字段 " + key)
		}
	}
	return nil
}

func lookupAccountMetricMapping(platform, adapterVersion string, mappingVersion int) (metricMapping, bool) {
	for _, m := range accountMetricMappings {
		if m.Platform == platform && m.AdapterVersion == adapterVersion && m.MappingVersion == mappingVersion {
			return m, true
		}
	}
	return metricMapping{}, false
}

// validMetricPrecision 限定 precision 的合法取值（§9.1）。
//
// 只有 `exact` 会写进正式指标；其余三种都只留在观测里供展示：
//   - rounded：平台显示 `1.2万` 这类取整值，原始精确值不可得；
//   - estimated：平台或适配器估算值；
//   - unknown：无法判断精度。
//
// 注意：这里只校验"取值合法"，不要求等于映射登记值——映射登记的是
// "正常情况下该字段的精度"，而 `rounded` 是平台在特定数值下的显示行为，
// 两者并不冲突。
func validMetricPrecision(value string) bool {
	switch value {
	case "exact", "rounded", "estimated", "unknown":
		return true
	default:
		return false
	}
}

func lookupMetricMapping(platform, adapterVersion string, mappingVersion int) (metricMapping, bool) {
	for _, m := range metricMappings {
		if m.Platform == platform && m.AdapterVersion == adapterVersion && m.MappingVersion == mappingVersion {
			return m, true
		}
	}
	return metricMapping{}, false
}

// validateObservationMapping 校验观测字段是否属于该映射版本（§6.5）：
// 标准键、单位、精度与字段路径都必须登记；未知键整条拒绝，不降级成 manual。
func validateObservationMapping(platform, adapterVersion string, mappingVersion int, in platformObservationInput) error {
	mapping, ok := lookupMetricMapping(platform, adapterVersion, mappingVersion)
	if !ok {
		return apiErr(422, "platform_mapping_unsupported", "适配器或映射版本不在支持范围内，请升级客户端")
	}
	if in.Scope != mapping.Scope {
		return validation("观测范围与映射版本登记的不一致")
	}
	keys := make([]string, 0, len(in.Values))
	for k := range in.Values {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, key := range keys {
		rule, exists := mapping.Fields[key]
		if !exists {
			return validation("观测包含未登记的字段")
		}
		if path, ok := in.FieldPaths[key]; !ok || strings.TrimSpace(path) == "" {
			return validation("观测字段缺少来源路径")
		}
		raw := in.Values[key]
		var probe struct {
			Unit      string `json:"unit"`
			Precision string `json:"precision"`
			Value     *int64 `json:"value"`
		}
		if err := json.Unmarshal(raw, &probe); err != nil {
			return validation("观测字段格式不正确")
		}
		if probe.Unit != "" && probe.Unit != rule.Unit && probe.Unit != metricUnitUnknown {
			return validation("观测字段单位与映射登记不一致")
		}
		// 精度只校验"是不是已知取值"，不要求与映射登记一致（§9.1）：
		// "1.2 万"这类取整值应作为 `rounded` 保留在观测里供展示，只是不写正式指标。
		// 早期这里直接 422 拒绝整条，导致平台一旦显示取整值，**整条观测（含其它正常字段）
		// 全部丢失**，连展示都做不到——用户看到的是"采集成功但一条数据都没有"。
		// 投影侧的 `probe.Precision != "exact"` 判断会跳过 rounded，不会写进统计。
		if probe.Precision != "" && !validMetricPrecision(probe.Precision) {
			return validation("观测字段精度取值不合法")
		}
		_ = rule
	}
	return nil
}

// metricProjection 是一次字段级投影的结果：整节点快照，未观测字段写 NULL 并标 missing（§9.4）。
type metricProjection struct {
	WorkID     uuid.UUID
	Source     string
	DayOffset  *int
	CapturedAt time.Time
	ObservedAt time.Time
	AsOfAt     *time.Time
	// ExternalID 是平台侧作品编号，写入正式指标是为了让每条快照都能追溯到
	// "这个数字是从平台哪一篇读来的"——少了它，正式指标无法按编号与平台核对
	// （2026-10-22 实测：确认 10 条后 external_id 全为空）。
	ExternalID  *string
	Reads       *int
	ReadUnit    string
	Likes       *int
	Wows        *int
	Favorites   *int
	Comments    *int
	Shares      *int
	ShareUnit   string
	Impressions *int64
	Meta        map[string]any
	Missing     []string
}

// projectObservation 把一条已校验观测映射成正式快照。
// 只有 exact 且登记了目标列的字段才投影；单位未知的字段只留在观测里。
func projectObservation(platform, adapterVersion string, mappingVersion int, obs platformObservationInput) (metricProjection, error) {
	mapping, ok := lookupMetricMapping(platform, adapterVersion, mappingVersion)
	if !ok {
		return metricProjection{}, apiErr(422, "platform_mapping_unsupported", "适配器或映射版本不在支持范围内")
	}
	if obs.ExternalID == nil {
		return metricProjection{}, validation("作品观测缺少外部编号")
	}
	proj := metricProjection{
		Source: obs.Source, CapturedAt: obs.ObservedAt, ObservedAt: obs.ObservedAt, AsOfAt: obs.AsOfAt,
		// 平台编号必须一路带到正式指标：否则快照无法按编号与平台核对。
		ExternalID: obs.ExternalID,
		ReadUnit:   metricUnitUnknown, ShareUnit: metricUnitUnknown,
		Meta: map[string]any{
			"adapter_version": adapterVersion,
			"mapping_version": mappingVersion,
			"fields":          map[string]any{},
		},
	}
	fieldsMeta := proj.Meta["fields"].(map[string]any)
	// 整节点替换：先把所有登记字段标为 missing，观测里出现的再覆盖。
	for key, rule := range mapping.Fields {
		fieldsMeta[key] = map[string]any{"state": "missing"}
		_ = rule
	}
	keys := make([]string, 0, len(obs.Values))
	for k := range obs.Values {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, key := range keys {
		rule, exists := mapping.Fields[key]
		if !exists {
			return metricProjection{}, validation("观测包含未登记的字段")
		}
		var probe struct {
			Value     *int64 `json:"value"`
			Precision string `json:"precision"`
			Unit      string `json:"unit"`
		}
		if err := json.Unmarshal(obs.Values[key], &probe); err != nil || probe.Value == nil {
			return metricProjection{}, validation("观测字段值无法解析")
		}
		value := *probe.Value
		if value < 0 || value > int64(1e12) {
			return metricProjection{}, apiErr(422, "platform_value_out_of_range", "观测数值超出允许范围")
		}
		fieldsMeta[key] = map[string]any{
			"state": "observed", "unit": rule.Unit, "precision": probe.Precision,
			"path": obs.FieldPaths[key],
		}
		// 只采用 exact 且登记了目标列的字段；rounded 只能展示。
		if probe.Precision != "exact" || rule.ProjectsTo == "" {
			continue
		}
		// 观测**自报单位为 unknown** 时一律不投影（§8.4、§9.1）。
		// 映射表里的 Unit 只是"若确实是这个单位就投到哪"，不能反过来当成
		// "适配器没确认单位也照投"——那会把口径未知的数字写进正式指标。
		// 实例：公众号适配器把 share_times 标为 unknown，早期实现仍按 times 投影成 shares。
		if probe.Unit == metricUnitUnknown {
			continue
		}
		if err := assignProjectedField(&proj, rule, value, obs.FieldPaths[key]); err != nil {
			return metricProjection{}, err
		}
	}
	for key, state := range fieldsMeta {
		if s, ok := state.(map[string]any); ok && s["state"] == "missing" {
			proj.Missing = append(proj.Missing, key)
		}
	}
	sort.Strings(proj.Missing)
	proj.Meta["missing_fields"] = proj.Missing
	return proj, nil
}

// assignProjectedField 按目标列校验上限后写入；超出列范围不投影，保留观测（§9.2）。
func assignProjectedField(proj *metricProjection, rule metricFieldRule, value int64, path string) error {
	switch rule.ProjectsTo {
	case "reads":
		v, err := intColumn(value, path)
		if err != nil {
			return err
		}
		proj.Reads = &v
		proj.ReadUnit = rule.Unit
	case "likes":
		v, err := intColumn(value, path)
		if err != nil {
			return err
		}
		proj.Likes = &v
	case "favorites":
		v, err := intColumn(value, path)
		if err != nil {
			return err
		}
		proj.Favorites = &v
	case "comments":
		v, err := intColumn(value, path)
		if err != nil {
			return err
		}
		proj.Comments = &v
	case "shares":
		v, err := intColumn(value, path)
		if err != nil {
			return err
		}
		proj.Shares = &v
		proj.ShareUnit = rule.Unit
	case "wows":
		v, err := intColumn(value, path)
		if err != nil {
			return err
		}
		proj.Wows = &v
	case "impressions":
		if value > metricBigintColumnMax {
			return apiErr(422, "platform_value_out_of_range", "展现数值超出允许范围")
		}
		proj.Impressions = &value
	}
	return nil
}

func intColumn(value int64, _ string) (int, error) {
	if value > metricIntColumnMax {
		return 0, apiErr(422, "platform_value_out_of_range", "数值超出目标列范围，未投影正式指标")
	}
	return int(value), nil
}

// replaceAutoMetric 是自动来源唯一的写入点：整节点替换，未观测字段写 NULL，
// 不沿用 coalesce 合并，避免把昨天的收藏量与今天的阅读量拼成一条“今天完整数据”（§9.4）。
//
// day_offset 的匹配口径必须与触发器 `metric_snapshot_fill_offset`（迁移 00024）
// 完全一致：触发器在 INSERT（day_offset 为 NULL 时）和**所有 UPDATE** 上都会用
// `metric_day_offset(captured_at, published_at)` 重算。若这里改用调用方传入的
// proj.DayOffset 去匹配，两侧一旦不一致（如 as_of_at 早于发布日导致 Go 侧为 nil），
// 就匹配不到已存在的行而改走 INSERT，撞 metric_snapshot_node 唯一索引。
// 因此这里按同一口径从库里现算，作为唯一真相。
func replaceAutoMetric(ctx context.Context, tx pgx.Tx, proj metricProjection) (Metric, error) {
	meta, err := json.Marshal(proj.Meta)
	if err != nil {
		return Metric{}, err
	}
	var nodeOffset *int
	if err := tx.QueryRow(ctx, `SELECT metric_day_offset($2::timestamptz, w.published_at)
		FROM work w WHERE w.id=$1`, proj.WorkID, proj.CapturedAt).Scan(&nodeOffset); err != nil {
		return Metric{}, err
	}
	var existingID uuid.UUID
	err = tx.QueryRow(ctx, `SELECT id FROM metric_snapshot
		WHERE work_id=$1 AND source=$2 AND day_offset IS NOT DISTINCT FROM $3
		FOR UPDATE`, proj.WorkID, proj.Source, nodeOffset).Scan(&existingID)
	switch {
	case err == nil:
		var m Metric
		m, err = scanMetric(tx.QueryRow(ctx, `UPDATE metric_snapshot SET
			captured_at=$2, reads=$3, read_unit=$4, likes=$5, wows=$6, favorites=$7, comments=$8,
			shares=$9, share_unit=$10, impressions=$11, observed_at=$12, as_of_at=$13,
			external_id=$14,
			metric_meta=$15, quality_state='approved'
			WHERE id=$1 RETURNING `+metricCols,
			existingID, proj.CapturedAt, proj.Reads, proj.ReadUnit, proj.Likes, proj.Wows, proj.Favorites,
			proj.Comments, proj.Shares, proj.ShareUnit, proj.Impressions, proj.ObservedAt, proj.AsOfAt,
			proj.ExternalID, meta))
		if err == nil {
			err = invalidateRegisteredPublishMetric(ctx, tx, m.ID, publishActorID(ctx), false)
		}
		return m, err
	case errors.Is(err, pgx.ErrNoRows):
		var m Metric
		// day_offset 必须用与触发器相同的口径写入（nodeOffset），不能传 proj.DayOffset：
		// 触发器对 INSERT 只在 day_offset 为 NULL 时才重算，若这里传 NULL 而触发器
		// 又因 published_at 缺失算不出值，就会留下 NULL 行，之后每次确认都匹配不到。
		m, err = scanMetric(tx.QueryRow(ctx, `INSERT INTO metric_snapshot
			(work_id, captured_at, source, day_offset, reads, read_unit, likes, wows, favorites, comments,
			 shares, share_unit, impressions, observed_at, as_of_at, external_id, metric_meta, quality_state)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'approved')
			RETURNING `+metricCols,
			proj.WorkID, proj.CapturedAt, proj.Source, nodeOffset, proj.Reads, proj.ReadUnit, proj.Likes,
			proj.Wows, proj.Favorites, proj.Comments, proj.Shares, proj.ShareUnit, proj.Impressions,
			proj.ObservedAt, proj.AsOfAt, proj.ExternalID, meta))
		return m, err
	default:
		return Metric{}, err
	}
}

// metricNodeD7Public 按 D7 语义批量读取多个作品的表现（§8.4 迁移用）。
//
// 与 metricNodePublic 的区别：保留 `work_metric_d7` 的**兜底**规则——没有 `day_offset<=7`
// 数据时会取 `>7` 的记录，而 `metric_node_public(work, 7)` 不会。这样迁移前后读数一致。
// 一次查询覆盖多个作品，避免逐个调用造成的 N+1。
func (s *Server) metricNodeD7Public(ctx context.Context, workIDs []uuid.UUID) ([]Metric, error) {
	if len(workIDs) == 0 {
		return []Metric{}, nil
	}
	rows, err := s.db.Query(ctx, `SELECT
		  metric_id, work_id, captured_at, reads, impressions, likes, wows, favorites, comments, shares,
		  follows_gained, ''::text, source, day_offset, null::text, 0,
		  coalesce(read_unit,'unknown'), coalesce(share_unit,'unknown'), coalesce(quality_state,'approved'),
		  observation_id, observed_at, as_of_at,
		  coalesce(metric_meta,'{}'::jsonb) || jsonb_build_object('missing_fields', to_jsonb(missing_fields)),
		  null::int, null::int, null::bigint
		FROM metric_node_d7_public_all($1)
		ORDER BY work_id, metric_source_rank(source)`, workIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Metric{}
	for rows.Next() {
		m, err := scanMetric(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// metricKey 是"作品 + 指标"的稳定键，供批量结果建索引。
func metricKey(workID uuid.UUID, metricID uuid.UUID) string {
	return workID.String() + ":" + metricID.String()
}

// metricNodePublic 读取统一入口，供节点视图与绩效样本使用（§8.4）。
// 它调用数据库函数 metric_node_public()，与 SQL 侧共用同一套“排除 held/superseded、
// 只认 approved、按来源排序”的规则，避免两处实现口径漂移。
func (s *Server) metricNodePublic(ctx context.Context, workID uuid.UUID, node *int) ([]Metric, error) {
	var nodeArg any
	if node != nil {
		nodeArg = *node
	}
	// 函数返回的是投影后的列，按 metricCols 的顺序取同名字段。
	rows, err := s.db.Query(ctx, `SELECT
		  metric_id, $1::uuid, captured_at, reads, impressions, likes, wows, favorites, comments, shares,
		  follows_gained, ''::text, source, day_offset, null::text, 0,
		  coalesce(read_unit,'unknown'), coalesce(share_unit,'unknown'), coalesce(quality_state,'approved'),
		  observation_id, observed_at, as_of_at,
		  coalesce(metric_meta,'{}'::jsonb) || jsonb_build_object('missing_fields', to_jsonb(missing_fields)),
		  null::int, null::int, null::bigint
		FROM metric_node_public($1, $2)
		ORDER BY metric_source_rank(source)`, workID, nodeArg)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Metric{}
	for rows.Next() {
		m, err := scanMetric(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// metricTodayWorkRow 是今日运营“今日数据”块的只读存储层结果。
// 该块需要按作品取当天 approved 的最新一条，而不是按来源拆成多条；
// 查询留在指标投影层，避免消费端绕过 §8.4 的 metric_node_public 边界。
type metricTodayWorkRow struct {
	WorkID     uuid.UUID
	Title      string
	CapturedAt time.Time
	Reads      *int
	Likes      *int
	Comments   *int
	Favorites  *int
}

// metricTodayWorkRows 返回指定账号当天有 approved 指标的作品去重数与最新快照。
// 调用方负责展示；这里只做存储/投影层读取，不写入。
func (s *Server) metricTodayWorkRows(ctx context.Context, workspaceID, accountID uuid.UUID, start, end time.Time) (int, []metricTodayWorkRow, error) {
	var count int
	if err := s.db.QueryRow(ctx, `SELECT count(DISTINCT m.work_id)
		FROM metric_snapshot m JOIN work w ON w.id=m.work_id
		JOIN platform_account a ON a.id=w.account_id
		WHERE a.workspace_id=$1 AND w.account_id=$2 AND w.deleted_at IS NULL
		  AND m.quality_state='approved' AND m.captured_at>=$3 AND m.captured_at<$4`,
		workspaceID, accountID, start, end).Scan(&count); err != nil {
		return 0, nil, err
	}
	rows, err := s.db.Query(ctx, `
		WITH latest AS (
			SELECT DISTINCT ON (m.work_id) m.work_id,m.captured_at,m.reads,m.likes,m.comments,m.favorites
			FROM metric_snapshot m JOIN work w ON w.id=m.work_id
			JOIN platform_account a ON a.id=w.account_id
			WHERE a.workspace_id=$1 AND w.account_id=$2 AND w.deleted_at IS NULL
			  AND m.quality_state='approved' AND m.captured_at>=$3 AND m.captured_at<$4
			ORDER BY m.work_id,m.captured_at DESC,m.id DESC
		)
		SELECT l.work_id,w.title,l.captured_at,l.reads,l.likes,l.comments,l.favorites
		FROM latest l JOIN work w ON w.id=l.work_id
		ORDER BY l.captured_at DESC,l.work_id LIMIT 3`, workspaceID, accountID, start, end)
	if err != nil {
		return 0, nil, err
	}
	defer rows.Close()
	out := []metricTodayWorkRow{}
	for rows.Next() {
		var row metricTodayWorkRow
		if err := rows.Scan(&row.WorkID, &row.Title, &row.CapturedAt, &row.Reads, &row.Likes, &row.Comments, &row.Favorites); err != nil {
			return 0, nil, err
		}
		out = append(out, row)
	}
	return count, out, rows.Err()
}

// cxAccountFormalMetrics uses the approved public metric projection and only
// links a mirror through a confirmed local binding. It returns a single
// retained snapshot per selected mirror, not a comparison window or ranking.
func cxAccountFormalMetrics(ctx context.Context, q cxBasisQueryer, workspaceID, accountID uuid.UUID, mirrors []cxAccountWorkInput) ([]cxAccountMetricInput, error) {
	out := []cxAccountMetricInput{}
	if len(mirrors) == 0 {
		return out, nil
	}
	var platform string
	if err := q.QueryRow(ctx, `SELECT platform FROM platform_account WHERE id=$1 AND workspace_id=$2`, accountID, workspaceID).Scan(&platform); err != nil {
		return nil, err
	}
	column := platformExternalIDColumn(platform)
	if column == "" {
		return out, nil
	}
	ids := make([]uuid.UUID, 0, len(mirrors))
	for _, mirror := range mirrors {
		ids = append(ids, mirror.ID)
	}
	query := `SELECT DISTINCT ON (mirror.id) mirror.id,w.id,w.publish_revision,w.metric_binding_revision,
		p.metric_id,raw.revision,p.source,p.captured_at,p.as_of_at,p.reads,p.read_unit,p.likes,p.favorites,p.comments,p.shares,p.share_unit,p.follows_gained,p.impressions
		FROM platform_work_mirror mirror
		JOIN work w ON w.account_id=mirror.account_id AND w.` + column + `=mirror.external_id
		  AND w.deleted_at IS NULL AND w.status='published' AND w.published_at IS NOT NULL
		  AND w.platform_binding_source IN ('user_link','user_confirm','official_exact')
		JOIN LATERAL metric_node_public(w.id,NULL) p ON TRUE
		JOIN metric_snapshot raw ON raw.id=p.metric_id AND raw.work_id=w.id
		WHERE mirror.workspace_id=$1 AND mirror.account_id=$2 AND mirror.id=ANY($3::uuid[])
		  AND p.captured_at<=now() AND (p.as_of_at IS NULL OR p.as_of_at<=now())
		ORDER BY mirror.id,p.captured_at DESC,metric_source_rank(p.source),p.metric_id`
	rows, err := q.Query(ctx, query, workspaceID, accountID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var m cxAccountMetricInput
		if err := rows.Scan(&m.MirrorID, &m.WorkID, &m.PublishRevision, &m.BindingRevision, &m.MetricID, &m.Revision, &m.Source, &m.CapturedAt, &m.AsOfAt, &m.Reads, &m.ReadUnit, &m.Likes, &m.Favorites, &m.Comments, &m.Shares, &m.ShareUnit, &m.FollowsGained, &m.Impressions); err != nil {
			return nil, err
		}
		m.QualityState = "approved" // metric_node_public only returns approved records.
		out = append(out, m)
	}
	return out, rows.Err()
}

// confirmObservation 是 POST /metrics/observations/{id}/confirm 的核心：
// 逐条确认当前观测，重新校验归属与版本后投影，不联动其他行（§9.3、§11.2）。
func (s *Server) confirmObservation(ctx context.Context, observationID uuid.UUID) (Metric, error) {
	id := ident(ctx)
	err := s.withTx(ctx, func(tx pgx.Tx) error {
		return s.confirmObservationTx(ctx, tx, observationID, id.WorkspaceID)
	})
	if err != nil {
		return Metric{}, err
	}
	// 账号观测不写作品快照：确认结果落在 account_metric_daily，这里返回零值 Metric
	// 而不是把"无快照"当成错误（P0-5 投影分支）。
	// 视频号等镜像优先平台也不写 metric_snapshot：确认采用落在观测本身（quality_state=valid），
	// 因此同样返回零值 Metric，不把“无快照”当错误。
	var scope, platform string
	if err := s.db.QueryRow(ctx, `SELECT o.scope, a.platform FROM platform_metric_observation o
		JOIN platform_account a ON a.id=o.account_id WHERE o.id=$1`,
		observationID).Scan(&scope, &platform); err != nil {
		return Metric{}, err
	}
	if scope == observationScopeAccount || platformExternalIDColumn(platform) == "" {
		return Metric{}, nil
	}
	var m Metric
	if err := s.db.QueryRow(ctx, `SELECT `+metricCols+` FROM metric_snapshot WHERE observation_id=$1`,
		observationID).Scan(metricDest(&m)...); err != nil {
		return Metric{}, err
	}
	m.CTR, m.CTRUnavailable = metricCTR(&m)
	return m, nil
}

// confirmObservationTx 是"确认一条观测并投影为正式指标"的核心，**在调用方的事务内执行**。
//
// 抽出来的原因：`auto_adopt` 开启时，入站路径要在**自己的批次事务里**完成同样的投影。
// 若让入站直接调 `confirmObservation`，那会开启嵌套事务；更要紧的是校验逻辑会分叉——
// 手动确认能过、自动投影放过，正是这类功能最危险的口径漂移。
//
// 两侧共用这一份，校验（质量状态、绑定、单位、精度、修订、superseded 替代）完全一致。
func (s *Server) confirmObservationTx(ctx context.Context, tx pgx.Tx, observationID, workspaceID uuid.UUID) error {
	var obs platformObservationInput
	var platform, adapterVersion string
	var mappingVersion int
	var qualityState, matchState string
	var runID *uuid.UUID
	{
		var externalID *string
		var valuesRaw, pathsRaw []byte
		var batchSeq, rowNo *int
		var asOf, windowStart, windowEnd *time.Time
		if err := tx.QueryRow(ctx, `SELECT o.run_id, o.batch_seq, o.row_no, o.workspace_id, o.account_id,
			  o.external_account_key, o.external_id, o.platform_work_id, o.scope, o.source, o.observed_at, o.as_of_at,
			  o.window_start, o.window_end, o.temporal_kind, o.values, o.field_paths, o.adapter_version,
			  o.mapping_version, o.quality_state, o.match_state, a.platform
			FROM platform_metric_observation o
			JOIN platform_account a ON a.id=o.account_id
			WHERE o.id=$1 AND a.workspace_id=$2
			FOR UPDATE OF o`, observationID, workspaceID).Scan(
			&runID, &batchSeq, &rowNo, &obs.WorkspaceID, &obs.AccountID, &obs.ExternalAccountKey,
			&externalID, &obs.PlatformWorkID, &obs.Scope, &obs.Source, &obs.ObservedAt, &asOf, &windowStart, &windowEnd,
			&obs.TemporalKind, &valuesRaw, &pathsRaw, &obs.AdapterVersion, &obs.MappingVersion,
			&qualityState, &matchState, &platform); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return errNotFound
			}
			return err
		}
		_ = runID
		_ = batchSeq
		_ = rowNo
		// P0-5：账号观测投影需要 window 起止（单日区间判定）；作品路径不用它们。
		if obs.Scope == observationScopeAccount {
			obs.WindowStart = windowStart
			obs.WindowEnd = windowEnd
		}
		obs.ExternalID = externalID
		obs.AsOfAt = asOf
		adapterVersion = obs.AdapterVersion
		mappingVersion = obs.MappingVersion
		if err := json.Unmarshal(valuesRaw, &obs.Values); err != nil {
			return err
		}
		if err := json.Unmarshal(pathsRaw, &obs.FieldPaths); err != nil {
			return err
		}
		if qualityState == observationQualityRejected {
			return apiErr(409, "platform_result_conflict", "该观测已被拒绝，不能确认")
		}
		// 已被更新观测替代的旧观测不能再确认：确认它等于把过时读数写回正式指标。
		if qualityState == observationQualitySuperseded {
			return apiErr(409, "platform_result_conflict", "该观测已被更新的观测替代，不能确认")
		}
		// 账号观测（scope=account）：不参与作品绑定，投影目标是 account_metric_daily
		// （docs/20 §9.3）；确认后不写 metric_snapshot、不产生 day_offset。
		if obs.Scope == observationScopeAccount {
			if err := validateAccountObservationMapping(platform, adapterVersion, mappingVersion, obs); err != nil {
				return err
			}
			if err := projectAccountMetricDaily(ctx, tx, obs, platform, observationID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE platform_metric_observation
				SET quality_state=$2, match_state='not_applicable' WHERE id=$1`,
				observationID, observationQualityValid); err != nil {
				return err
			}
			if err := s.auditTx(ctx, tx, "metric_observation_confirm", "platform_metric_observation",
				observationID.String(), "ok", map[string]any{
					"scope": "account", "source": obs.Source, "projected_to": "account_metric_daily",
					"adapter_version": adapterVersion, "mapping_version": mappingVersion,
				}); err != nil {
				return err
			}
			return nil
		}
		if matchState != observationMatchBound {
			// 镜像优先平台（无本地作品绑定列：视频号/头条/B 站）在首期不写 metric_snapshot，
			// 允许确认采用到 platform_work_mirror 的观测本身：仍要求观测已匹配到该账号的镜像作品，
			// 并通过注册表字段校验；只把 quality_state 标 valid（不再显示为待确认）。
			column := platformExternalIDColumn(platform)
			if column == "" && obs.Scope == observationScopeWork {
				if obs.PlatformWorkID == nil {
					return apiErr(409, "platform_result_conflict", "该观测尚未匹配到平台镜像作品")
				}
				if matchState != observationMatchUnmatched {
					return apiErr(409, "platform_result_conflict", "该观测匹配状态不支持确认采用")
				}
				if err := validateObservationMapping(platform, adapterVersion, mappingVersion, obs); err != nil {
					return err
				}
				proj, err := projectObservation(platform, adapterVersion, mappingVersion, obs)
				if err != nil {
					return err
				}
				if proj.Reads != nil || proj.Likes != nil || proj.Favorites != nil || proj.Comments != nil ||
					proj.Shares != nil || proj.Wows != nil || proj.Impressions != nil {
					return apiErr(422, "platform_mapping_unsupported", "该平台观测映射尚未开放正式指标投影")
				}
				if _, err := tx.Exec(ctx, `UPDATE platform_metric_observation
					SET quality_state=$2 WHERE id=$1`, observationID, observationQualityValid); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE platform_metric_observation
					SET quality_state=$4
					WHERE account_id=$1 AND platform_work_id=$2 AND coalesce(external_id,'')=$3
					  AND id<>$5 AND quality_state=$6`,
					obs.AccountID, *obs.PlatformWorkID, derefString(obs.ExternalID),
					observationQualitySuperseded, observationID, observationQualityNeedsConfirm); err != nil {
					return err
				}
				return s.auditTx(ctx, tx, "metric_observation_confirm", "platform_metric_observation",
					observationID.String(), "ok", map[string]any{
						"scope": "work", "source": obs.Source, "projected_to": "platform_work_mirror",
						"platform_work_id": *obs.PlatformWorkID, "adapter_version": adapterVersion,
						"mapping_version": mappingVersion, "missing_fields": proj.Missing,
					})
			}
			return apiErr(409, "platform_result_conflict", "该观测尚未匹配到已绑定作品")
		}
		if err := validateObservationMapping(platform, adapterVersion, mappingVersion, obs); err != nil {
			return err
		}
		proj, err := projectObservation(platform, adapterVersion, mappingVersion, obs)
		if err != nil {
			return err
		}
		// 归属：外部编号必须已绑定到该账号下的一篇未删除作品。
		column := "wechat_msgid"
		if platform == "xhs" {
			column = "xhs_note_id"
		}
		var workID uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM work WHERE account_id=$1 AND deleted_at IS NULL
			AND `+column+`=$2`, obs.AccountID, *obs.ExternalID).Scan(&workID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return apiErr(409, "platform_result_conflict", "观测对应的作品尚未精确绑定")
			}
			return err
		}
		proj.WorkID = workID
		if obs.AsOfAt != nil {
			day, err := metricDayOffset(tx, ctx, workID, *obs.AsOfAt)
			if err != nil {
				return err
			}
			proj.DayOffset = day
		}
		m, err := replaceAutoMetric(ctx, tx, proj)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE platform_metric_observation
			SET quality_state=$2, match_state='bound' WHERE id=$1`, observationID, observationQualityValid); err != nil {
			return err
		}
		// 同作品同节点的其它「待确认」观测被本次确认淘汰，标 superseded（§8.3、§4.3）。
		// 不标的话：同一节点会同时存在多条 valid，用户无法分辨哪条被采用，
		// 再确认旧的就会把过时读数写回正式指标。
		//
		// "同节点"必须按 day_offset（发布后天数）判定，不能用 as_of_at——后者只是
		// 采集时刻，每次采集都不同（实测三条观测的 as_of_at 各不相同，按它匹配一条都命中不了）。
		// 观测表没有 day_offset 列，因此按同一口径现算：as_of_at 相对作品发布日的天数。
		// 只动 `needs_confirmation` 的，不碰已确认的历史观测。
		if proj.DayOffset != nil {
			if _, err := tx.Exec(ctx, `UPDATE platform_metric_observation o
				SET quality_state=$4
				FROM work w
				WHERE w.id=$7 AND w.published_at IS NOT NULL
				  AND o.account_id=$1 AND o.scope='work' AND coalesce(o.external_id,'')=$2
				  AND o.id <> $5 AND o.quality_state=$6
				  AND o.as_of_at IS NOT NULL
				  AND (o.as_of_at AT TIME ZONE 'Asia/Shanghai')::date
				      - (w.published_at AT TIME ZONE 'Asia/Shanghai')::date = $3`,
				obs.AccountID, derefString(obs.ExternalID), *proj.DayOffset, observationQualitySuperseded,
				observationID, observationQualityNeedsConfirm, workID); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE metric_snapshot SET observation_id=$2 WHERE id=$1`,
			m.ID, observationID); err != nil {
			return err
		}
		if err := invalidateRegisteredPublishMetric(ctx, tx, m.ID, publishActorID(ctx), false); err != nil {
			return err
		}
		if err := s.auditTx(ctx, tx, "metric_observation_confirm", "platform_metric_observation",
			observationID.String(), "ok", map[string]any{
				"work_id": workID, "source": proj.Source, "missing_fields": proj.Missing,
				"adapter_version": adapterVersion, "mapping_version": mappingVersion,
			}); err != nil {
			return err
		}
	}
	return nil
}

// projectAccountMetricDaily 把一条账号观测投影进 account_metric_daily（docs/20 §9.3）。
// 规则：
//   - followers_total → cumulate：temporal_kind=cumulative/current_total（当前总数），
//     保留 as_of_at，不冒充全天最终值；interval 必须是单日（同一天起止）才接受。
//   - new_follow_users / cancel_follow_users → new_follow / cancel_follow：只接受
//     temporal_kind=interval 且 window 起止落在同一自然日（Asia/Shanghai）。
//   - net_follow_users → net_follow：同样单日；平台只给净增时用，不反推 new/cancel。
//   - 写入行 source 按观测来源映射（xhs_browser/wechat_browser），observation_id /
//     as_of_at 落列；冲突按 (account_id, date, source) 覆盖（同源新读数为准）。
func projectAccountMetricDaily(ctx context.Context, tx pgx.Tx, obs platformObservationInput, platform string, observationID uuid.UUID) error {
	loc := time.FixedZone("CST", 8*3600)
	source := "manual"
	if obs.Source == "xhs_browser" || obs.Source == "wechat_browser" {
		source = obs.Source
	}
	parseValue := func(key string) (*int64, bool, error) {
		raw, exists := obs.Values[key]
		if !exists {
			return nil, false, nil
		}
		var probe struct {
			Value     *int64 `json:"value"`
			Precision string `json:"precision"`
			Unit      string `json:"unit"`
		}
		if err := json.Unmarshal(raw, &probe); err != nil || probe.Value == nil {
			return nil, false, validation("账号观测字段 " + key + " 无法解析")
		}
		if probe.Precision != "exact" || probe.Unit == metricUnitUnknown {
			// 单位/精度不达标：只存观测（已在观测表），不投影。
			return nil, false, nil
		}
		// net_follow_users 允许负数（掉粉）；其余键必须非负。
		lower := int64(0)
		if key == "net_follow_users" {
			lower = int64(-1e9)
		}
		if *probe.Value < lower || *probe.Value > int64(1e12) {
			return nil, false, apiErr(422, "platform_value_out_of_range", "账号观测数值超出允许范围")
		}
		return probe.Value, true, nil
	}
	dayOf := func(t time.Time) time.Time {
		loc2 := t.In(loc)
		return time.Date(loc2.Year(), loc2.Month(), loc2.Day(), 0, 0, 0, 0, loc)
	}
	// cumulate：当前总数。cumulative/current_total 用 as_of_at 当日；interval 须单日。
	var cumulate *int64
	if v, ok, err := parseValue("followers_total"); err != nil {
		return err
	} else if ok {
		cumulate = v
	}
	// 单日日期解析：cumulative 用 as_of；interval 用 window 起止（同日才有效）。
	var day time.Time
	switch obs.TemporalKind {
	case observationTemporalCumulative, observationTemporalCurrentTotal:
		if obs.AsOfAt == nil {
			return validation("账号累计观测缺少统计截止时点")
		}
		day = dayOf(*obs.AsOfAt)
	case observationTemporalInterval:
		if obs.WindowStart == nil || obs.WindowEnd == nil {
			return validation("账号区间观测缺少起止时间")
		}
		startDay, endDay := dayOf(*obs.WindowStart), dayOf(*obs.WindowEnd)
		if !startDay.Equal(endDay) {
			// 跨日区间不能投影成某一天的粉丝变化（§8.2：近 7 日净增不拆成 7 条）。
			return nil
		}
		day = startDay
	default:
		return validation("账号观测时间语义不受支持")
	}
	var newFollow, cancelFollow, netFollow *int64
	for key, target := range map[string]**int64{
		"new_follow_users":    &newFollow,
		"cancel_follow_users": &cancelFollow,
		"net_follow_users":    &netFollow,
	} {
		v, ok, err := parseValue(key)
		if err != nil {
			return err
		}
		if ok && obs.TemporalKind == observationTemporalInterval {
			*target = v
		}
		// 当前总数语义下的 new/cancel/net 不投影（读取时刻的计数不是当日净变化）。
	}
	if cumulate == nil && newFollow == nil && cancelFollow == nil && netFollow == nil {
		// 没有可投影字段（全部 unknown/rounded 或非单日）：只存观测即可。
		return nil
	}
	var asOf any
	if obs.AsOfAt != nil {
		asOf = *obs.AsOfAt
	}
	if _, err := tx.Exec(ctx, `INSERT INTO account_metric_daily
		(account_id, date, source, new_follow, cancel_follow, cumulate, net_follow, observation_id, as_of_at, metric_meta)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
		ON CONFLICT (account_id, date, source) DO UPDATE SET
		new_follow=coalesce(EXCLUDED.new_follow, account_metric_daily.new_follow),
		cancel_follow=coalesce(EXCLUDED.cancel_follow, account_metric_daily.cancel_follow),
		cumulate=coalesce(EXCLUDED.cumulate, account_metric_daily.cumulate),
		net_follow=coalesce(EXCLUDED.net_follow, account_metric_daily.net_follow),
		observation_id=EXCLUDED.observation_id, as_of_at=EXCLUDED.as_of_at,
		metric_meta=EXCLUDED.metric_meta, updated_at=now()`,
		obs.AccountID, day, source, derefInt64(newFollow), derefInt64(cancelFollow), derefInt64(cumulate),
		derefInt64(netFollow), observationID, asOf,
		mustJSON(map[string]any{"adapter_version": obs.AdapterVersion, "mapping_version": obs.MappingVersion})); err != nil {
		return err
	}
	return nil
}

func derefInt64(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

// metricDayOffset 用发布日与统计截止时点算真实日数；发布日未知时返回 nil（不编造节点）。
//
// 口径必须与数据库触发器 `metric_snapshot_fill_offset`（迁移 00024）**完全一致**：
// 触发器用 `metric_day_offset(NEW.captured_at, published_at)` 重算 day_offset。
// 两侧不一致时会出现"Go 传 NULL、触发器落 0"，随后 replaceAutoMetric 按
// `day_offset IS NOT DISTINCT FROM NULL` 匹配不到已存在的 0 行，改走 INSERT
// 撞 metric_snapshot_node 唯一索引——2026-10-22 实测：同节点二次确认 500。
//
// 因此 as_of_at 早于发布日（offset<0）时按 0 处理，与触发器对 captured_at 的
// 取整行为对齐，而不是返回 nil 制造一个"匹配不上的节点"。
func metricDayOffset(tx pgx.Tx, ctx context.Context, workID uuid.UUID, asOf time.Time) (*int, error) {
	var publishedAt *time.Time
	if err := tx.QueryRow(ctx, `SELECT published_at FROM work WHERE id=$1`, workID).Scan(&publishedAt); err != nil {
		return nil, err
	}
	if publishedAt == nil {
		return nil, nil
	}
	loc := time.FixedZone("CST", 8*3600)
	start := publishedAt.In(loc)
	day := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, loc)
	end := asOf.In(loc)
	cut := time.Date(end.Year(), end.Month(), end.Day(), 0, 0, 0, 0, loc)
	offset := int(cut.Sub(day).Hours()/24 + 0.5)
	if offset < 0 {
		offset = 0
	}
	return &offset, nil
}

// confirmObservationHandler 是 POST /metrics/observations/{id}/confirm 的 HTTP 入口。
func (s *Server) confirmObservationHandler(w http.ResponseWriter, r *http.Request) error {
	observationID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	m, err := s.confirmObservation(r.Context(), observationID)
	if err != nil {
		return err
	}
	return ok(w, m)
}

// observationsView 返回某账号的最小观测列表（GET /accounts/{accountId}/metrics/observations）。
func (s *Server) listObservations(w http.ResponseWriter, r *http.Request) error {
	accountID, err := pathID(r, "accountId")
	if err != nil {
		return err
	}
	if err := s.requireAccountInWorkspace(r.Context(), accountID); err != nil {
		return err
	}
	// 每个作品只列最新一条（`DISTINCT ON`），否则按时间倒序的前几条会被
	// 同一批作品的重复采集占满——用户看不到"哪些作品还没确认"。
	//
	// 实测：7 篇作品、每篇采 8 次共 56 条观测。按 observed_at 倒序取 8 条时，
	// 第二天再采一轮就会全部是同一批的第二次采集，列表看起来"没有新东西"，
	// 而其它作品的待确认观测被挤出了视野。
	//
	// 外层再按「待确认优先 + 时间倒序」排列，把唯一需要用户动手的状态顶到前面。
	// `DISTINCT ON` 要求内层 ORDER BY 以去重键开头，所以排序放在外层做。
	rows, err := s.db.Query(r.Context(), `SELECT id, external_id, scope, source, observed_at,
		  as_of_at, quality_state, match_state, adapter_version, mapping_version, values, field_paths
		FROM (
			SELECT DISTINCT ON (coalesce(o.external_id, ''))
			  o.id, o.external_id, o.scope, o.source, o.observed_at,
			  o.as_of_at, o.quality_state, o.match_state, o.adapter_version, o.mapping_version,
			  o.values, o.field_paths
			FROM platform_metric_observation o
			WHERE o.account_id=$1
			ORDER BY coalesce(o.external_id, ''), o.observed_at DESC, o.id DESC
		) latest
		ORDER BY CASE WHEN quality_state='needs_confirmation' THEN 0 ELSE 1 END,
		         observed_at DESC, id
		LIMIT 200`, accountID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var id uuid.UUID
		var externalID *string
		var scope, source, qualityState, matchState, adapterVersion string
		var observedAt time.Time
		var asOfAt *time.Time
		var mappingVersion int
		var values, paths []byte
		if err := rows.Scan(&id, &externalID, &scope, &source, &observedAt, &asOfAt, &qualityState,
			&matchState, &adapterVersion, &mappingVersion, &values, &paths); err != nil {
			return err
		}
		list = append(list, map[string]any{
			"id": id, "external_id": externalID, "scope": scope, "source": source,
			"observed_at": observedAt, "as_of_at": asOfAt, "quality_state": qualityState,
			"match_state": matchState, "adapter_version": adapterVersion, "mapping_version": mappingVersion,
			"values": json.RawMessage(values), "field_paths": json.RawMessage(paths),
		})
	}
	return ok(w, map[string]any{"observations": list})
}
