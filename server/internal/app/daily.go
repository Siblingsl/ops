package app

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"net/http"
	"strconv"
	"strings"
	"time"

	"ops/internal/platformfmt"
)

type DailyItem struct {
	topicSuggestion
	Basis   []DailyBasis `json:"basis"`
	Primary bool         `json:"primary"`
	Action  string       `json:"action,omitempty"`
	TopicID *uuid.UUID   `json:"topic_id,omitempty"`
	WorkID  *uuid.UUID   `json:"work_id,omitempty"`
}
type Daily struct {
	ID          uuid.UUID   `json:"id"`
	Date        string      `json:"date"`
	Version     int         `json:"version"`
	Items       []DailyItem `json:"items"`
	AICallID    uuid.UUID   `json:"ai_call_id"`
	GeneratedAt time.Time   `json:"generated_at"`
	Trigger     string      `json:"trigger"`
}

// D-232：平台 available 形态清单文本，供提示词列出可选形态（如「long_article 长图文｜…」）。
func availableFormatList(platform string) string {
	defs := platformfmt.Formats(platform, false)
	parts := make([]string, 0, len(defs))
	for _, f := range defs {
		parts = append(parts, f.Key+" "+f.Label)
	}
	return strings.Join(parts, "｜")
}

// D-232：形态回退链 preferred_formats[0] → content_format → 平台默认形态。
func accountPreferredFormat(a *Account) string {
	if a == nil {
		return ""
	}
	if len(a.PreferredFormats) > 0 {
		first := strings.TrimSpace(a.PreferredFormats[0])
		if first != "" && platformfmt.Valid(a.Platform, first) {
			return first
		}
	}
	if def := strings.TrimSpace(a.ContentFormat); def != "" && platformfmt.Valid(a.Platform, def) {
		return def
	}
	if def, ok := platformfmt.DefaultFormat(a.Platform); ok {
		return def
	}
	return ""
}

// D-232：账号画像摘要，供每日推荐/方案/起号提示词使用；无画像时明确标注「画像未完善」，不编造。
func (s *Server) accountProfileBrief(ctx context.Context, a *Account) string {
	p, err := s.loadProfile(ctx, a.ID)
	if err != nil || p == nil {
		return "画像未完善"
	}
	var lines []string
	if len(p.PositioningTags) > 0 {
		lines = append(lines, "定位标签："+strings.Join(p.PositioningTags, "、"))
	}
	if strings.TrimSpace(p.TargetAudience) != "" {
		lines = append(lines, "目标读者："+strings.TrimSpace(p.TargetAudience))
	}
	if strings.TrimSpace(p.PersonaTone) != "" {
		lines = append(lines, "人设与语气："+strings.TrimSpace(p.PersonaTone))
	}
	if strings.TrimSpace(p.StyleSummary) != "" {
		lines = append(lines, "风格摘要："+truncateRunes(strings.TrimSpace(p.StyleSummary), 300))
	}
	if strings.TrimSpace(p.DefaultTheme) != "" {
		lines = append(lines, "默认主题："+strings.TrimSpace(p.DefaultTheme))
	}
	if len(p.BannedWords) > 0 {
		lines = append(lines, "禁用词："+strings.Join(p.BannedWords, "、"))
	}
	if len(lines) == 0 {
		return "画像未完善"
	}
	return strings.Join(lines, "\n")
}

func dailyCounts(strategy *Strategy, today time.Time) (int, int) {
	primary := 1
	day := int(today.Weekday())
	if day == 0 {
		day = 7
	}
	for _, d := range strategy.Cadence.Days {
		if d == day {
			primary = 2
		}
	}
	alternate := 2
	for key, target := range map[string]*int{"primary_count": &primary, "alternate_count": &alternate} {
		if n, ok := strategy.DailySettings[key].(float64); ok && n > 0 {
			*target = max(1, min(5, int(n)))
		}
	}
	return primary, alternate
}
func (s *Server) dailyAI(ctx context.Context, a *Account, strategy *Strategy, count, primary int, avoid []string) ([]DailyItem, *aiResult, error) {
	candidates, e := s.dailyCandidates(ctx, a, strategy)
	if e != nil {
		return nil, nil, e
	}
	if len(candidates) == 0 {
		return nil, nil, stateInvalid("请先启用运营方案并补齐内容支柱")
	}
	known := map[string]DailyCandidate{}
	for _, c := range candidates {
		known[basisKey(c.DailyBasis)] = c
	}
	b := externalBlock("推荐依据", "candidates", candidates)
	sb, _ := json.Marshal(strategy.StrategyFields)
	var recent []string
	rows, e := s.db.Query(ctx, `SELECT title FROM work WHERE account_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 30`, a.ID)
	if e != nil {
		return nil, nil, e
	}
	for rows.Next() {
		var t string
		if rows.Scan(&t) == nil {
			recent = append(recent, t)
		}
	}
	rows.Close()
	var out struct {
		Items []DailyItem `json:"items"`
	}
	// D-232：提示词注入平台 available 形态清单与账号画像，不再把账号默认形态当作唯一类型。
	preferred := accountPreferredFormat(a)
	if preferred == "" {
		return nil, nil, validationFields("请选择作品形态", map[string]string{"content_format": "请选择作品形态"})
	}
	profile := s.accountProfileBrief(ctx, a)
	user := fmt.Sprintf(`推荐数量：%d
主推数量：%d
作品类型：%s
可用形态：%s
平台：%s
账号画像：
%s
日期：%s
方案：%s
规则候选：%s
近期标题（不要重复）：%s
放弃标题（换个角度）：%s
每条推荐的 format 必须是可用形态之一（平台内 key），默认优先上面的作品类型；内容必须适合所选形态的表达方式，并与账号的领域、受众、内容支柱相关。优先高权重；每条至少一个有效 basis，只能引用输入中的 type/id/name。不得编造用户经历、热点细节；输出 {items:[{title,angle,audience,hook,needed_materials:[],format,reason,basis:[{type,id,name}],primary}]}。`,
		count, primary, preferred, availableFormatList(a.Platform), platformfmt.PlatformLabel(a.Platform), profile,
		s.today().Format("2006-01-02"), sb, b, strings.Join(recent, "、"), strings.Join(avoid, "、"))
	validateCalls := 0
	ai, e := s.runAIJSON(ctx, aiTask{Type: "daily_recommend", Account: a, Tier: "quality", SkipStyle: true, User: user, Refs: map[string]any{"candidate_count": len(candidates)}}, &out, func() error {
		validateCalls++
		if len(out.Items) != count {
			return fmt.Errorf("推荐数量必须为 %d", count)
		}
		seen := map[string]bool{}
		for i := range out.Items {
			x := &out.Items[i]
			if x.Title == "" || x.Angle == "" || x.Reason == "" || len(x.Basis) == 0 || seen[normalizeHot(x.Title)] {
				return fmt.Errorf("推荐需要标题、角度、理由与真实依据，且不能重复")
			}
			seen[normalizeHot(x.Title)] = true
			for _, old := range append(recent, avoid...) {
				if normalizeHot(old) == normalizeHot(x.Title) {
					return fmt.Errorf("推荐与近期标题或放弃标题重复")
				}
			}
			for j, basis := range x.Basis {
				c, ok := known[basisKey(basis)]
				if !ok {
					return fmt.Errorf("推荐依据不在输入候选中")
				}
				x.Basis[j] = c.DailyBasis
			}
			// D-232：推荐形态不再锁定账号默认形态。空值回退偏好链（偏好首项→默认形态→平台默认）；
			// 非空必须是平台 available 形态：首次校验发现非法形态时丢弃整批并触发重试一次，
			// 重试后仍非法则降级为偏好首项/平台默认，不静默改写账号默认形态。
			x.Format = strings.TrimSpace(x.Format)
			if x.Format == "" {
				x.Format = preferred
			} else if !platformfmt.Valid(a.Platform, x.Format) {
				if validateCalls == 1 {
					return fmt.Errorf("推荐的作品形态不受平台支持，模型返回了 %s", x.Format)
				}
				x.Format = preferred
			}
			x.NeededMaterials = limitList(x.NeededMaterials, 10, 100)
			x.Primary = i < primary
			x.Action = ""
			x.TopicID = nil
			x.WorkID = nil
			x.HotItemID = nil
			x.SourceURL = ""
		}
		return nil
	})
	return out.Items, ai, e
}

const dailyCols = `id,to_char(date,'YYYY-MM-DD'),version,items,ai_call_id,generated_at,trigger`

func scanDaily(row interface{ Scan(...any) error }) (*Daily, error) {
	var d Daily
	var b []byte
	e := row.Scan(&d.ID, &d.Date, &d.Version, &b, &d.AICallID, &d.GeneratedAt, &d.Trigger)
	if e == nil {
		e = json.Unmarshal(b, &d.Items)
	}
	return &d, e
}
func (s *Server) latestDaily(ctx context.Context, a *Account, date string) (*Daily, error) {
	d, e := scanDaily(s.db.QueryRow(ctx, `SELECT `+dailyCols+` FROM daily_recommendation WHERE account_id=$1 AND date=$2::date ORDER BY version DESC LIMIT 1`, a.ID, date))
	if e == pgx.ErrNoRows {
		return nil, nil
	}
	if e != nil {
		return nil, e
	}
	rows, e := s.db.Query(ctx, `SELECT item_index,action,topic_id,work_id FROM daily_recommendation_action WHERE recommendation_id=$1 ORDER BY created_at`, d.ID)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	for rows.Next() {
		var idx int
		var action string
		var tid, wid *uuid.UUID
		if rows.Scan(&idx, &action, &tid, &wid) == nil && idx < len(d.Items) && action != "replaced" {
			d.Items[idx].Action = action
			d.Items[idx].TopicID = tid
			d.Items[idx].WorkID = wid
		}
	}
	return d, nil
}
func (s *Server) generateDaily(ctx context.Context, a *Account, trigger string, force bool) (*Daily, error) {
	day := s.today()
	strategy, e := s.activeStrategy(ctx, a.ID)
	if e != nil {
		return nil, e
	}
	if strategy == nil {
		return nil, stateInvalid("请先启用运营方案")
	}
	tx, e := s.db.Begin(ctx)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback(ctx)
	version, count, e := dailyGenerationState(ctx, tx, a.ID, day, force)
	if e != nil {
		return nil, e
	}
	if version > 0 && !force {
		if e = tx.Commit(ctx); e != nil {
			return nil, e
		}
		return s.latestDaily(ctx, a, day.Format("2006-01-02"))
	}
	if count >= 3 {
		return nil, stateInvalid("今日重新生成已达 3 次上限")
	}
	if e = tx.Commit(ctx); e != nil {
		return nil, e
	}
	p, n := dailyCounts(strategy, day)
	settings := s.effectiveDaily(ctx, strategy)
	if settings.PrimaryCount > 0 {
		p = settings.PrimaryCount
	}
	if settings.AlternateCount > 0 {
		n = settings.AlternateCount
	}
	items, ai, e := s.dailyAI(ctx, a, strategy, p+n, p, nil)
	if e != nil {
		return nil, e
	}
	b, _ := json.Marshal(items)
	tx, e = s.db.Begin(ctx)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback(ctx)
	currentVersion, count, e := dailyGenerationState(ctx, tx, a.ID, day, force)
	if e != nil {
		return nil, e
	}
	if currentVersion != version {
		if e = tx.Commit(ctx); e != nil {
			return nil, e
		}
		return s.latestDaily(ctx, a, day.Format("2006-01-02"))
	}
	if count >= 3 {
		return nil, stateInvalid("今日重新生成已达 3 次上限")
	}
	d, e := scanDaily(tx.QueryRow(ctx, `INSERT INTO daily_recommendation(account_id,date,version,items,ai_call_id,generated_at,trigger) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING `+dailyCols, a.ID, day, version+1, b, ai.CallID, s.now(), trigger))
	if e != nil {
		return nil, e
	}
	if force {
		_, e = tx.Exec(ctx, `INSERT INTO account_daily_claim(account_id,date,manual_count) VALUES($1,$2,1) ON CONFLICT(account_id,date) DO UPDATE SET manual_count=account_daily_claim.manual_count+1`, a.ID, day)
		if e != nil {
			return nil, e
		}
	}
	if e = tx.Commit(ctx); e != nil {
		return nil, e
	}
	return d, nil
}

func dailyGenerationState(ctx context.Context, tx pgx.Tx, accountID uuid.UUID, day time.Time, force bool) (int, int, error) {
	if _, e := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,423))`, accountID.String()+day.Format("2006-01-02")); e != nil {
		return 0, 0, e
	}
	var version, count int
	if e := tx.QueryRow(ctx, `SELECT coalesce(max(version),0) FROM daily_recommendation WHERE account_id=$1 AND date=$2`, accountID, day).Scan(&version); e != nil {
		return 0, 0, e
	}
	if force {
		e := tx.QueryRow(ctx, `SELECT manual_count FROM account_daily_claim WHERE account_id=$1 AND date=$2`, accountID, day).Scan(&count)
		if e != nil && e != pgx.ErrNoRows {
			return 0, 0, e
		}
	}
	return version, count, nil
}
func (s *Server) getDaily(w http.ResponseWriter, r *http.Request) error {
	a, e := s.accountFromPath(r)
	if e != nil {
		return e
	}
	date := r.URL.Query().Get("date")
	if date == "" {
		date = s.today().Format("2006-01-02")
	}
	if _, e = time.Parse("2006-01-02", date); e != nil {
		return validation("日期格式不正确")
	}
	d, e := s.latestDaily(r.Context(), a, date)
	if e != nil {
		return e
	}
	var job *uuid.UUID
	preparing := false
	if date == s.today().Format("2006-01-02") && r.URL.Query().Get("prepare") != "false" {
		s.opsOpened(r.Context(), a)
		job, preparing, e = s.prepareOps(r.Context(), a, "on_open")
		if e != nil {
			return e
		}
	}
	return ok(w, map[string]any{"date": date, "recommendation": d, "preparing": preparing, "job_id": job, "new_hot": s.newDailyHot(r.Context(), a, d)})
}
func (s *Server) regenerateDaily(w http.ResponseWriter, r *http.Request) error {
	a, e := s.accountFromPath(r)
	if e != nil {
		return e
	}
	var in struct{}
	if e = decodeOptional(r, &in); e != nil {
		return e
	}
	d, e := s.generateDaily(r.Context(), a, "manual", true)
	if e != nil {
		return e
	}
	return ok(w, d)
}
func (s *Server) dailyAction(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id, e := pathID(r, "id")
	if e != nil {
		return e
	}
	idx, e := strconv.Atoi(chi.URLParam(r, "idx"))
	if e != nil || idx < 0 {
		return validation("推荐序号不正确")
	}
	var aid uuid.UUID
	e = s.db.QueryRow(ctx, `SELECT d.account_id FROM daily_recommendation d JOIN platform_account a ON a.id=d.account_id WHERE d.id=$1 AND a.workspace_id=$2 AND a.status='active'`, id, ident(ctx).WorkspaceID).Scan(&aid)
	if e != nil {
		return e
	}
	a, e := s.account(ctx, aid)
	if e != nil {
		return e
	}
	var in struct {
		Title         string `json:"title"`
		Angle         string `json:"angle"`
		PlannedToday  bool   `json:"planned_today"`
		ContentFormat string `json:"content_format"`
	}
	if e = decodeOptional(r, &in); e != nil {
		return e
	}
	action := chi.URLParam(r, "action")
	if action != "adopt" && action != "start" && action != "replace" && action != "dismiss" {
		return errNotFound
	}
	tx, e := s.db.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(ctx)
	d, e := scanDaily(tx.QueryRow(ctx, `SELECT `+dailyCols+` FROM daily_recommendation WHERE id=$1 FOR UPDATE`, id))
	if e != nil {
		return e
	}
	if idx >= len(d.Items) {
		return validation("推荐序号不正确")
	}
	item := d.Items[idx]
	originalCall := d.AICallID
	var prior string
	var tid, wid *uuid.UUID
	e = tx.QueryRow(ctx, `SELECT action,topic_id,work_id FROM daily_recommendation_action WHERE recommendation_id=$1 AND item_index=$2 AND action<>'replaced' ORDER BY created_at DESC LIMIT 1`, id, idx).Scan(&prior, &tid, &wid)
	if e != nil && e != pgx.ErrNoRows {
		return e
	}
	if prior != "" && !(prior == "adopted" && action == "start") {
		return stateInvalid("这条推荐已经处理")
	}
	outcome := "accepted"
	storedAction := "adopted"
	if action == "replace" {
		if e = tx.Commit(ctx); e != nil {
			return e
		}
		snapshot, _ := json.Marshal(item)
		strategy, e := s.activeStrategy(ctx, a.ID)
		if e != nil {
			return e
		}
		if strategy == nil {
			return stateInvalid("运营方案已停用")
		}
		avoid := []string{}
		for _, x := range d.Items {
			avoid = append(avoid, x.Title)
		}
		replacement, ai, e := s.dailyAI(ctx, a, strategy, 1, 0, avoid)
		if e != nil {
			return e
		}
		tx, e = s.db.Begin(ctx)
		if e != nil {
			return e
		}
		defer tx.Rollback(ctx)
		d, e = scanDaily(tx.QueryRow(ctx, `SELECT `+dailyCols+` FROM daily_recommendation WHERE id=$1 FOR UPDATE`, id))
		if e != nil {
			return e
		}
		current, _ := json.Marshal(d.Items[idx])
		var processed bool
		if e = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM daily_recommendation_action WHERE recommendation_id=$1 AND item_index=$2 AND action<>'replaced')`, id, idx).Scan(&processed); e != nil {
			return e
		}
		if string(current) != string(snapshot) || processed {
			return stateInvalid("推荐在生成期间已被修改，请刷新后重试")
		}
		replacement[0].Primary = item.Primary
		d.Items[idx] = replacement[0]
		b, _ := json.Marshal(d.Items)
		_, e = tx.Exec(ctx, `UPDATE daily_recommendation SET items=$2,ai_call_id=$3 WHERE id=$1`, id, b, ai.CallID)
		if e != nil {
			return e
		}
		storedAction, outcome = "replaced", "regenerated"
	} else if action == "dismiss" {
		storedAction, outcome = "dismissed", "rejected"
	} else {
		if action == "start" && prior == "adopted" && tid != nil {
			if e = tx.QueryRow(ctx, `SELECT title,angle,format FROM topic WHERE id=$1`, tid).Scan(&item.Title, &item.Angle, &item.Format); e != nil {
				return e
			}
		}
		// D-232：采用按 §4.4 字段映射——Requested 只放请求形态，SourceFormat 只放推荐项形态（空则回退偏好链）；
		// 两者均非空且不同由 resolveCreationFormat 第 3 步返回 422（fields.content_format）。
		format, _, err := resolveCreationFormat(creationFormatInput{Account: a, Requested: in.ContentFormat, SourceFormat: item.Format})
		if err != nil {
			return err
		}
		item.Format = format
		if tid == nil {
			if in.Title != "" {
				item.Title = truncateRunes(in.Title, 100)
			}
			if in.Angle != "" {
				item.Angle = truncateRunes(in.Angle, 1000)
			}
			var planned any
			if in.PlannedToday {
				planned = s.today()
			}
			pillar := ""
			var hot *uuid.UUID
			for _, b := range item.Basis {
				if b.Type == "pillar" {
					pillar = b.Name
				}
				if b.Type == "hot" {
					u, e := uuid.Parse(b.ID)
					if e != nil {
						return validation("热点依据无效")
					}
					if e = s.usableHot(ctx, a, u, 1); e != nil {
						return e
					}
					var risk []string
					if e = tx.QueryRow(ctx, `SELECT risk FROM account_hot_match WHERE account_id=$1 AND hot_item_id=$2 AND status='new' ORDER BY date DESC LIMIT 1`, a.ID, u).Scan(&risk); e != nil || highRisk(risk) {
						return stateInvalid("热点依据已失效或风险过高")
					}
					hot = &u
				}
			}
			var topic uuid.UUID
			e = tx.QueryRow(ctx, `INSERT INTO topic(account_id,title,angle,source,status,audience,hook,needed_materials,format,planned_date,strategy_pillar,hot_item_id) VALUES($1,$2,$3,'daily','adopted',$4,$5,$6,$7,$8,$9,$10) RETURNING id`, a.ID, item.Title, item.Angle, item.Audience, item.Hook, item.NeededMaterials, item.Format, planned, pillar, hot).Scan(&topic)
			if e != nil {
				return e
			}
			tid = &topic
		}
		if action == "start" {
			storedAction = "started"
			stock, err := loadTopicStockRow(ctx, tx, *tid)
			if err != nil {
				return err
			}
			if stock.StockStatus == topicStockDropped {
				return validation("已放弃的选题需要先恢复为想法，再从它建作品")
			}
			// NW-E1：日推建作品也走 insertWorkTx——停用账号被拒、审计与负责人一致。
			// D-232：Requested 放已解析的合法形态，SourceFormat 留空，由 insertWorkTx 一次解析落库。
			work, e := s.insertWorkTx(ctx, tx, a, tid, item.Title, item.Format, "", "", "daily", nil)
			if e != nil {
				return e
			}
			if e = markTopicStockUsed(ctx, tx, *tid); e != nil {
				return e
			}
			wid = &work
			for _, basis := range item.Basis {
				if basis.Type == "material" {
					mid, err := uuid.Parse(basis.ID)
					if err != nil {
						return validation("素材依据无效")
					}
					_, err = tx.Exec(ctx, `INSERT INTO work_material(work_id,material_id) SELECT $1,id FROM material WHERE id=$2 AND workspace_id=$3 AND deleted_at IS NULL ON CONFLICT DO NOTHING`, work, mid, ident(ctx).WorkspaceID)
					if err != nil {
						return err
					}
				}
			}
			_, e = tx.Exec(ctx, `UPDATE work SET planned_date=(SELECT planned_date FROM topic WHERE id=$2) WHERE id=$1`, work, tid)
			if e != nil {
				return e
			}
		}
	}
	_, e = tx.Exec(ctx, `INSERT INTO daily_recommendation_action(recommendation_id,item_index,action,topic_id,work_id,user_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(recommendation_id,item_index,action) DO UPDATE SET created_at=excluded.created_at`, id, idx, storedAction, tid, wid, ident(ctx).UserID, s.now())
	if e != nil {
		return e
	}
	if e = tx.Commit(ctx); e != nil {
		return e
	}
	s.implicitFeedback(ctx, originalCall, outcome, &idx, nil)
	return ok(w, map[string]any{"topic_id": tid, "work_id": wid, "recommendation": d})
}
