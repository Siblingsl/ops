package app

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/ai"
	"ops/internal/platformfmt"
)

// ---------- EX-A-01 智能建档（SSE，草稿不落库） ----------

type BootstrapDraft struct {
	PositioningTags    []string          `json:"positioning_tags"`
	TargetAudience     string            `json:"target_audience"`
	PersonaTone        string            `json:"persona_tone"`
	BannedWordsSuggest []string          `json:"banned_words_suggest"`
	StyleSummary       string            `json:"style_summary"`
	Evidence           map[string]string `json:"evidence"`
}

func (s *Server) profileBootstrap(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	var in struct {
		Samples []struct {
			Title   string `json:"title"`
			Content string `json:"content"`
		} `json:"samples"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	var b strings.Builder
	n, total := 0, 0
	for _, x := range in.Samples {
		c := strings.TrimSpace(x.Content)
		if c == "" {
			continue
		}
		c = truncate(c, 1500)
		if total+runeLen(c) > 8000 {
			c = truncate(c, 8000-total)
		}
		if c == "" {
			break
		}
		n++
		total += runeLen(c)
		fmt.Fprintf(&b, "### 样本 %d：%s\n%s\n\n", n, strings.TrimSpace(x.Title), c)
		if n >= 10 {
			break
		}
	}
	if n == 0 {
		return validation("请至少粘贴一篇过往作品")
	}
	user := fmt.Sprintf(`## 账号
平台：%s；账号当前类型：%s（仅作参考，样本内容优先）

## 过往作品样本
%s
## 任务说明
只依据以上样本推断这个账号的定位档案。无法判断的字段留空，并在 evidence 中说明原因；不得编造作者身份、经历或头衔。

## 输出格式
只输出 JSON：{"positioning_tags":["标签"],"target_audience":"目标读者","persona_tone":"人设与语气","banned_words_suggest":["建议禁用词"],"style_summary":"风格摘要","evidence":{"字段名":"依据"}}`,
		platformfmt.PlatformLabel(a.Platform), platformfmt.FormatLabel(a.Platform, accountPreferredFormat(a)), b.String())
	t := aiTask{Type: "profile_bootstrap", User: user, JSON: true, Refs: map[string]any{"samples": n}}
	return s.streamAIEphemeral(w, r, t,
		func(text string, _ *aiResult) (any, error) {
			var d BootstrapDraft
			if json.Unmarshal([]byte(ai.ExtractJSON(text)), &d) != nil || validBootstrap(&d) != nil {
				// 06 文档第 5.8 节：JSON 任务校验失败重试一次（重试不再流式输出）。
				d = BootstrapDraft{}
				if _, err := s.runAIJSON(r.Context(), t, &d, func() error { return validBootstrap(&d) }); err != nil {
					return nil, err
				}
			}
			return d, nil
		})
}

// validBootstrap normalises the draft and rejects one with no usable field.
func validBootstrap(d *BootstrapDraft) error {
	d.PositioningTags = cleanList(d.PositioningTags)
	if len(d.PositioningTags) > 8 {
		d.PositioningTags = d.PositioningTags[:8]
	}
	d.BannedWordsSuggest = cleanList(d.BannedWordsSuggest)
	d.TargetAudience = strings.TrimSpace(d.TargetAudience)
	d.PersonaTone = strings.TrimSpace(d.PersonaTone)
	d.StyleSummary = strings.TrimSpace(d.StyleSummary)
	if d.Evidence == nil {
		d.Evidence = map[string]string{}
	}
	if len(d.PositioningTags) == 0 && d.TargetAudience == "" && d.PersonaTone == "" && d.StyleSummary == "" {
		return fmt.Errorf("建档结果没有任何可用字段")
	}
	return nil
}

// ---------- EX-D-01 素材提炼（候选不落库） ----------

type MaterialCandidate struct {
	Kind       string   `json:"kind"`
	Content    string   `json:"content"`
	SourceHint string   `json:"source_hint"`
	Tags       []string `json:"tags"`
}

var digitRun = regexp.MustCompile(`\d+(?:[.,]\d+)*%?`)

// keepFaithfulNumbers drops data candidates whose numbers do not appear verbatim in the source text.
func keepFaithfulNumbers(items []MaterialCandidate, source string) []MaterialCandidate {
	norm := strings.ReplaceAll(source, ",", "")
	out := make([]MaterialCandidate, 0, len(items))
	for _, it := range items {
		it.Content = strings.TrimSpace(it.Content)
		if it.Content == "" || !materialKinds[it.Kind] {
			continue
		}
		faithful := true
		for _, num := range digitRun.FindAllString(it.Content, -1) {
			if !strings.Contains(source, num) && !strings.Contains(norm, strings.ReplaceAll(num, ",", "")) {
				faithful = false
				break
			}
		}
		if !faithful {
			if it.Kind == "data" {
				continue
			}
		}
		it.Tags = cleanList(it.Tags)
		if len(it.Tags) > 5 {
			it.Tags = it.Tags[:5]
		}
		out = append(out, it)
	}
	return out
}

// ---------- EX-D-02 类型与标签建议（规则 + 轻量 AI） ----------

func guessMaterialKind(text string) string {
	switch {
	case digitRun.MatchString(text) && (strings.ContainsAny(text, "%％") || containsAny(text, "数据", "统计", "调查", "报告", "万", "亿", "同比", "占比")):
		return "data"
	case containsAny(text, "我当时", "那年", "我曾", "我在", "我们公司", "亲身", "经历"):
		return "experience"
	case containsAny(text, "案例", "比如", "例如", "公司", "品牌", "某某"):
		return "case"
	default:
		return "opinion"
	}
}

func containsAny(s string, subs ...string) bool {
	for _, x := range subs {
		if strings.Contains(s, x) {
			return true
		}
	}
	return false
}

func (s *Server) workspaceMaterialTags(ctx context.Context, limit int) ([]string, error) {
	rows, err := s.db.Query(ctx, `SELECT t, count(*) FROM material, unnest(tags) t WHERE workspace_id=$1 AND deleted_at IS NULL
		GROUP BY t ORDER BY count(*) DESC LIMIT $2`, ident(ctx).WorkspaceID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var t string
		var n int
		if rows.Scan(&t, &n) == nil {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *Server) materialTagSuggest(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Content string `json:"content"`
		AI      *bool  `json:"ai"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	text := strings.TrimSpace(in.Content)
	if text == "" {
		return validation("请先填写素材内容")
	}
	existing, err := s.workspaceMaterialTags(ctx, 200)
	if err != nil {
		return err
	}
	kind := guessMaterialKind(text)
	tags := []string{}
	for _, t := range existing {
		if strings.Contains(text, t) && len(tags) < 5 {
			tags = append(tags, t)
		}
	}
	resp := map[string]any{"kind": kind, "tags": tags, "source": "rule"}
	if in.AI != nil && !*in.AI {
		return ok(w, resp)
	}
	known := existing
	if len(known) > 60 {
		known = known[:60]
	}
	user := `## 素材
` + externalBlock("素材", "tag", truncate(text, 1500)) + `

## 已有标签（优先复用）
` + strings.Join(known, "、") + `

## 任务说明
判断素材类型（experience 经历 / opinion 观点 / case 案例 / data 数据），并给出不超过 5 个标签，优先复用已有标签。

## 输出格式
只输出 JSON：{"kind":"类型","tags":["标签"]}`
	var out struct {
		Kind string   `json:"kind"`
		Tags []string `json:"tags"`
	}
	res, err := s.runAIJSON(ctx, aiTask{Type: "material_tag", User: user, Tier: "economy"}, &out, nil)
	if err != nil {
		slog.Debug("素材标签 AI 建议失败，返回规则结果", "err", err)
		return ok(w, resp)
	}
	if materialKinds[out.Kind] {
		resp["kind"] = out.Kind
	}
	merged := cleanList(append(tags, out.Tags...))
	if len(merged) > 5 {
		merged = merged[:5]
	}
	resp["tags"], resp["source"], resp["ai_call_id"] = merged, "ai", res.CallID
	return ok(w, resp)
}

// ---------- EX-D-05 相似素材合并（逐组） ----------

func (s *Server) materialDuplicates(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	accountID, err := uuid.Parse(r.URL.Query().Get("account_id"))
	if err != nil {
		return validation("缺少 account_id")
	}
	if _, err := s.account(ctx, accountID); err != nil {
		return err
	}
	rows, err := s.db.Query(ctx, `SELECT a.id, b.id, similarity(a.content, b.content) FROM material a JOIN material b
		ON a.id < b.id AND a.workspace_id=b.workspace_id AND b.deleted_at IS NULL AND (b.account_id=$2 OR b.account_id IS NULL)
		WHERE a.workspace_id=$1 AND a.deleted_at IS NULL AND (a.account_id=$2 OR a.account_id IS NULL)
		AND a.content % b.content AND similarity(a.content, b.content) >= 0.7 LIMIT 200`, ident(ctx).WorkspaceID, accountID)
	if err != nil {
		return err
	}
	parent := map[uuid.UUID]uuid.UUID{}
	var find func(uuid.UUID) uuid.UUID
	find = func(x uuid.UUID) uuid.UUID {
		if p, ok := parent[x]; ok && p != x {
			r := find(p)
			parent[x] = r
			return r
		}
		parent[x] = x
		return x
	}
	for rows.Next() {
		var a, b uuid.UUID
		var sim float64
		if rows.Scan(&a, &b, &sim) == nil {
			ra, rb := find(a), find(b)
			if ra != rb {
				parent[rb] = ra
			}
		}
	}
	rows.Close()
	groups := map[uuid.UUID][]uuid.UUID{}
	for id := range parent {
		root := find(id)
		groups[root] = append(groups[root], id)
	}
	out := [][]Material{}
	for _, ids := range groups {
		if len(ids) < 2 {
			continue
		}
		mrows, err := s.db.Query(ctx, `SELECT `+materialCols+` FROM material m WHERE m.id = ANY($1) ORDER BY m.created_at`, ids, s.today())
		if err != nil {
			return err
		}
		var g []Material
		for mrows.Next() {
			if m, err := scanMaterial(mrows); err == nil {
				g = append(g, m)
			}
		}
		mrows.Close()
		out = append(out, g)
	}
	sort.Slice(out, func(i, j int) bool { return out[i][0].CreatedAt.After(out[j][0].CreatedAt) })
	return ok(w, out)
}

func (s *Server) mergeMaterials(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		KeepID  uuid.UUID   `json:"keep_id"`
		DropIDs []uuid.UUID `json:"drop_ids"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	if len(in.DropIDs) == 0 || len(in.DropIDs) > 10 {
		return validation("请选择要合并的一组素材")
	}
	if err := s.ownedMaterial(ctx, in.KeepID); err != nil {
		return err
	}
	for _, id := range in.DropIDs {
		if id == in.KeepID {
			return validation("保留的素材不能同时被合并")
		}
		if err := s.ownedMaterial(ctx, id); err != nil {
			return err
		}
	}
	err := s.withTx(ctx, func(q pgx.Tx) error {
		workRows, err := q.Query(ctx, `SELECT w.id FROM work w
			WHERE w.deleted_at IS NULL AND (
				EXISTS (SELECT 1 FROM work_material wm WHERE wm.work_id=w.id AND wm.material_id=ANY($1))
				OR EXISTS (SELECT 1 FROM work_section ws WHERE ws.work_id=w.id AND ws.deleted_at IS NULL AND ws.material_ids && $1)
			) ORDER BY w.id FOR UPDATE`, in.DropIDs)
		if err != nil {
			return err
		}
		for workRows.Next() {
			var workID uuid.UUID
			if err := workRows.Scan(&workID); err != nil {
				workRows.Close()
				return err
			}
		}
		if err := workRows.Err(); err != nil {
			workRows.Close()
			return err
		}
		workRows.Close()
		materialIDs := append([]uuid.UUID{in.KeepID}, in.DropIDs...)
		materialRows, err := q.Query(ctx, `SELECT id FROM material WHERE id=ANY($1) AND workspace_id=$2 AND deleted_at IS NULL ORDER BY id FOR UPDATE`, materialIDs, ident(ctx).WorkspaceID)
		if err != nil {
			return err
		}
		lockedMaterials := map[uuid.UUID]bool{}
		for materialRows.Next() {
			var materialID uuid.UUID
			if err := materialRows.Scan(&materialID); err != nil {
				materialRows.Close()
				return err
			}
			lockedMaterials[materialID] = true
		}
		if err := materialRows.Err(); err != nil {
			materialRows.Close()
			return err
		}
		materialRows.Close()
		wantedMaterials := map[uuid.UUID]bool{in.KeepID: true}
		for _, id := range in.DropIDs {
			wantedMaterials[id] = true
		}
		if len(lockedMaterials) != len(wantedMaterials) {
			return stateInvalid("素材已删除或无法访问，请刷新后重试")
		}
		if _, err := q.Exec(ctx, `INSERT INTO work_material (work_id, material_id) SELECT work_id, $1 FROM work_material WHERE material_id = ANY($2)
			ON CONFLICT DO NOTHING`, in.KeepID, in.DropIDs); err != nil {
			return err
		}
		if _, err := q.Exec(ctx, `DELETE FROM work_material WHERE material_id = ANY($1)`, in.DropIDs); err != nil {
			return err
		}
		if _, err := q.Exec(ctx, `UPDATE work_section SET material_ids = array_append(array(SELECT x FROM unnest(material_ids) x WHERE x <> ALL($2)), $1)
			WHERE material_ids && $2`, in.KeepID, in.DropIDs); err != nil {
			return err
		}
		_, err = q.Exec(ctx, `UPDATE material SET deleted_at=now() WHERE id = ANY($1)`, in.DropIDs)
		return err
	})
	if err != nil {
		return err
	}
	s.audit(ctx, "material_merge", "material", in.KeepID.String(), "ok", map[string]any{"dropped": len(in.DropIDs)})
	return ok(w, map[string]any{"ok": true})
}

// ---------- EX-C-03 灵感收件箱（逐条转换） ----------

type InboxItem struct {
	ID         uuid.UUID       `json:"id"`
	AccountID  *uuid.UUID      `json:"account_id"`
	Content    string          `json:"content"`
	Source     string          `json:"source"`
	Suggestion json.RawMessage `json:"suggestion"`
	Status     string          `json:"status"`
	CreatedAt  time.Time       `json:"created_at"`
}

const inboxCols = `id, account_id, content, source, suggestion, status, created_at`

func scanInbox(row pgx.Row) (InboxItem, error) {
	var x InboxItem
	var sug []byte
	err := row.Scan(&x.ID, &x.AccountID, &x.Content, &x.Source, &sug, &x.Status, &x.CreatedAt)
	if len(sug) > 0 {
		x.Suggestion = sug
	}
	return x, err
}

func (s *Server) listInbox(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	status := r.URL.Query().Get("status")
	if status == "" {
		status = "new"
	}
	cursor, err := parseListCursor(r)
	if err != nil {
		return err
	}
	workspaceID := ident(ctx).WorkspaceID
	var total int
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM inbox_item WHERE workspace_id=$1 AND status=$2`, workspaceID, status).Scan(&total); err != nil {
		return err
	}
	args := []any{workspaceID, status}
	sql := `SELECT ` + inboxCols + ` FROM inbox_item WHERE workspace_id=$1 AND status=$2`
	if cursor != nil {
		args = append(args, cursor.CreatedAt, cursor.ID)
		sql += fmt.Sprintf(` AND (created_at,id) < ($%d,$%d)`, len(args)-1, len(args))
	}
	args = append(args, listPageSize+1)
	rows, err := s.db.Query(ctx, sql+fmt.Sprintf(` ORDER BY created_at DESC,id DESC LIMIT $%d`, len(args)), args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []InboxItem{}
	for rows.Next() {
		x, err := scanInbox(rows)
		if err != nil {
			return err
		}
		list = append(list, x)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	hasMore := len(list) > listPageSize
	if hasMore {
		list = list[:listPageSize]
	}
	var nextCursor *string
	if hasMore {
		last := list[len(list)-1]
		v := encodeListCursor(last.CreatedAt, last.ID)
		nextCursor = &v
	}
	return ok(w, map[string]any{"items": list, "total": total, "next_cursor": nextCursor})
}

func (s *Server) createInbox(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		AccountID *uuid.UUID `json:"account_id"`
		Content   string     `json:"content"`
		Source    string     `json:"source"`
		ReadPage  bool       `json:"read_page"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	in.Content = strings.TrimSpace(in.Content)
	if in.Content == "" {
		return validation("请写下灵感内容")
	}
	if runeLen(in.Content) > 2000 {
		return validation("灵感最多 2000 字")
	}
	switch in.Source {
	case "quick", "share", "palette", "mobile":
	default:
		in.Source = "quick"
	}
	if in.AccountID != nil {
		if _, err := s.account(ctx, *in.AccountID); err != nil {
			return err
		}
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if in.ReadPage {
		if in.AccountID == nil || len(referenceLinks(in.Content)) == 0 {
			return validation("读取页面需要选择账号并填写小红书或公众号单篇链接")
		}
		if _, err = s.queueReferences(ctx, tx, *in.AccountID, referenceLinks(in.Content)); err != nil {
			return err
		}
	}
	x, err := scanInbox(tx.QueryRow(ctx, `INSERT INTO inbox_item (workspace_id, account_id, content, source, created_by) VALUES ($1,$2,$3,$4,$5)
		RETURNING `+inboxCols, ident(ctx).WorkspaceID, in.AccountID, in.Content, in.Source, ident(ctx).UserID))
	if err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, x)
}

func (s *Server) ownedInbox(ctx context.Context, id uuid.UUID) (*InboxItem, error) {
	x, err := scanInbox(s.db.QueryRow(ctx, `SELECT `+inboxCols+` FROM inbox_item WHERE id=$1 AND workspace_id=$2`, id, ident(ctx).WorkspaceID))
	if err != nil {
		return nil, errNotFound
	}
	return &x, nil
}

func (s *Server) deleteInbox(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	if _, err := s.ownedInbox(ctx, id); err != nil {
		return err
	}
	if _, err := s.db.Exec(ctx, `UPDATE inbox_item SET status='dismissed', updated_at=now() WHERE id=$1`, id); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// restoreInbox puts a dismissed inbox item back so "丢掉" can be undone (TP-01).
func (s *Server) restoreInbox(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	if _, err := s.ownedInbox(ctx, id); err != nil {
		return err
	}
	if _, err := s.db.Exec(ctx, `UPDATE inbox_item SET status='new', updated_at=now() WHERE id=$1`, id); err != nil {
		return err
	}
	s.audit(ctx, "inbox_restore", "inbox_item", id.String(), "ok", nil)
	return ok(w, map[string]any{"ok": true})
}

type inboxSuggestion struct {
	As       string   `json:"as"`
	Title    string   `json:"title"`
	Angle    string   `json:"angle"`
	Audience string   `json:"audience"`
	Kind     string   `json:"kind"`
	Tags     []string `json:"tags"`
	Reason   string   `json:"reason"`
}

func (s *Server) triageInboxItem(ctx context.Context, x *InboxItem) (*inboxSuggestion, error) {
	var a *Account
	if x.AccountID != nil {
		a, _ = s.account(ctx, *x.AccountID)
	}
	user := `## 灵感
` + externalBlock("收件箱", x.ID.String(), x.Content) + `

## 任务说明
判断这条灵感更适合作为"选题"（topic）还是"素材"（material）。只建议归类，不改写原意。
选题需补全 title（不超过 30 字）、angle、audience；素材需给出 kind（experience/opinion/case/data）和不超过 5 个 tags。

## 输出格式
只输出 JSON：{"as":"topic|material","title":"","angle":"","audience":"","kind":"","tags":[],"reason":"一句话理由"}`
	var out inboxSuggestion
	_, err := s.runAIJSON(ctx, aiTask{Type: "inbox_triage", Account: a, User: user, SkipStyle: true, Tier: "economy"}, &out, func() error {
		if out.As != "topic" && out.As != "material" {
			return fmt.Errorf("归类无效")
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if out.As == "material" && !materialKinds[out.Kind] {
		out.Kind = guessMaterialKind(x.Content)
	}
	b, _ := json.Marshal(out) // C-class：结构化 suggestion 字面字段
	// BE-02：归类建议落库是本路径的持久化承诺；写失败必须可观测并上抛。
	if _, err := s.db.Exec(ctx, `UPDATE inbox_item SET suggestion=$2, updated_at=now() WHERE id=$1`, x.ID, b); err != nil {
		s.observeFailure(ctx, slog.LevelError, "收件箱归类建议落库失败", observeFields{
			Action: "inbox_triage_suggestion", TargetType: "inbox_item", TargetID: x.ID.String(),
			ErrorCode: "inbox_triage_suggestion_failed", Route: "/inbox/{id}/triage",
			Extras: map[string]any{"err": err.Error()},
		})
		return nil, err
	}
	return &out, nil
}

func (s *Server) triageInbox(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	x, err := s.ownedInbox(ctx, id)
	if err != nil {
		return err
	}
	sug, err := s.triageInboxItem(ctx, x)
	if err != nil {
		return err
	}
	return ok(w, sug)
}

// convertInbox turns exactly one inbox item into a topic or a material.
func (s *Server) convertInbox(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	x, err := s.ownedInbox(ctx, id)
	if err != nil {
		return err
	}
	if x.Status != "new" {
		return stateInvalid("这条灵感已经处理过了")
	}
	var in struct {
		To        string     `json:"to"`
		AccountID *uuid.UUID `json:"account_id"`
		Title     string     `json:"title"`
		Angle     string     `json:"angle"`
		Audience  string     `json:"audience"`
		Kind      string     `json:"kind"`
		Content   string     `json:"content"`
		Tags      []string   `json:"tags"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	accountID := in.AccountID
	if accountID == nil {
		accountID = x.AccountID
	}
	var newID uuid.UUID
	switch in.To {
	case "topic":
		if accountID == nil {
			return validation("请选择要放入哪个账号的选题池")
		}
		a, err := s.account(ctx, *accountID)
		if err != nil {
			return err
		}
		title := strings.TrimSpace(nz(in.Title, x.Content))
		err = s.withTx(ctx, func(q pgx.Tx) error {
			if err := q.QueryRow(ctx, `INSERT INTO topic (account_id, title, angle, audience, source) VALUES ($1,$2,$3,$4,'inbox') RETURNING id`,
				a.ID, truncateRunes(title, 64), strings.TrimSpace(in.Angle), strings.TrimSpace(in.Audience)).Scan(&newID); err != nil {
				return err
			}
			_, err := q.Exec(ctx, `UPDATE inbox_item SET status='converted', updated_at=now() WHERE id=$1`, id)
			return err
		})
		if err != nil {
			return err
		}
	case "material":
		mi := materialInput{AccountID: accountID, Kind: in.Kind, Content: nz(in.Content, x.Content), Tags: in.Tags, Source: "灵感收件箱"}
		if mi.Kind == "" {
			mi.Kind = guessMaterialKind(mi.Content)
		}
		if err := s.validMaterial(ctx, &mi); err != nil {
			return err
		}
		err = s.withTx(ctx, func(q pgx.Tx) error {
			if err := q.QueryRow(ctx, `INSERT INTO material (workspace_id, account_id, kind, content, source, tags) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
				ident(ctx).WorkspaceID, mi.AccountID, mi.Kind, mi.Content, mi.Source, cleanList(mi.Tags)).Scan(&newID); err != nil {
				return err
			}
			_, err := q.Exec(ctx, `UPDATE inbox_item SET status='converted', updated_at=now() WHERE id=$1`, id)
			return err
		})
		if err != nil {
			return err
		}
	default:
		return validation("只能转为选题或素材")
	}
	return ok(w, map[string]any{"id": newID, "to": in.To})
}

// inboxTriageDaily fills suggestions for new items once a day; it never converts anything.
func (s *Server) inboxTriageDaily(ctx context.Context) {
	s.inboxTriageDailyForDay(ctx, s.today())
}

func (s *Server) inboxTriageDailyForDay(ctx context.Context, day time.Time) {
	day = time.Date(day.In(s.loc).Year(), day.In(s.loc).Month(), day.In(s.loc).Day(), 0, 0, 0, 0, s.loc)
	rows, err := s.db.Query(ctx, `SELECT workspace_id, id FROM inbox_item WHERE status='new' AND suggestion IS NULL AND created_at < $1 ORDER BY created_at LIMIT 100`, day.AddDate(0, 0, 1))
	if err != nil {
		return
	}
	type pair struct{ ws, id uuid.UUID }
	var list []pair
	for rows.Next() {
		var p pair
		if rows.Scan(&p.ws, &p.id) == nil {
			list = append(list, p)
		}
	}
	rows.Close()
	for _, p := range list {
		if !s.markOnce(ctx, "inbox:"+p.id.String()+":"+day.Format("2006-01-02")) {
			continue
		}
		jctx := context.WithValue(ctx, ctxMember, &identity{WorkspaceID: p.ws})
		x, err := s.ownedInbox(jctx, p.id)
		if err != nil {
			continue
		}
		if _, err := s.triageInboxItem(jctx, x); err != nil {
			slog.Debug("收件箱整理失败", "err", err)
		}
	}
}

// ---------- EX-F-02 话题标签推荐 ----------

func (s *Server) workTagSuggest(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	type tagSug struct {
		Text   string `json:"text"`
		Reason string `json:"reason"`
		Source string `json:"source"`
	}
	history := []tagSug{}
	// avg(reads) 不按单位过滤——`read_unit` 的列默认值就是 `'unknown'`，
	// 过滤掉会让老账号的话题均值全部变成 0（实测 `TestToutiao...` 因此失败）。
	// 单位保护在投影层完成，这里只需保证不把 NULL 当 0 展示：
	// coalesce 落成 0 仅用于**排序**，`reads > 0` 时才在文案里体现。
	rows, err := s.db.Query(ctx, `SELECT t, count(*), coalesce(avg(mx.reads), 0)::int
		FROM work w, unnest(w.topics) t
		LEFT JOIN LATERAL (SELECT reads FROM metric_node_d7_public(w.id)) mx ON true
		WHERE w.account_id=$1 AND w.deleted_at IS NULL AND w.id <> $2
		  AND ($3<>'toutiao' OR w.content_format=$4)
		GROUP BY t ORDER BY 3 DESC, 2 DESC LIMIT 10`, m.Account.ID, m.ID, m.Account.Platform, m.ContentFormat)
	if err != nil {
		return err
	}
	for rows.Next() {
		var t string
		var n, reads int
		if rows.Scan(&t, &n, &reads) == nil {
			reason := fmt.Sprintf("本账号用过 %d 次", n)
			if reads > 0 {
				reason += fmt.Sprintf("，相关作品平均阅读 %d", reads)
			}
			history = append(history, tagSug{Text: t, Reason: reason, Source: "history"})
		}
	}
	rows.Close()
	body, _ := s.workPlainText(ctx, m.ID)
	resp := map[string]any{"history": history, "ai": []tagSug{}}
	if strings.TrimSpace(body) == "" && m.Title == "" {
		return ok(w, resp)
	}
	user := "## 作品\n标题：" + m.Title + "\n" + truncate(body, 3000) + fmt.Sprintf(`

## 任务说明
根据正文建议不超过 10 个%s话题标签（以 # 开头），每个给一句理由。不要声称任何热度或流量数据。

## 输出格式
只输出 JSON：{"tags":[{"text":"#话题","reason":"理由"}]}`, platformfmt.PlatformLabel(m.Account.Platform))
	var out struct {
		Tags []tagSug `json:"tags"`
	}
	res, err := s.runAIJSON(ctx, aiTask{Type: "tag_suggest", Account: m.Account, WorkID: &m.ID, User: user, SkipStyle: true, Tier: "economy"}, &out, nil)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	aiTags := []tagSug{}
	for _, t := range out.Tags {
		t.Text = strings.TrimSpace(t.Text)
		if t.Text == "" || seen[t.Text] {
			continue
		}
		if !strings.HasPrefix(t.Text, "#") {
			t.Text = "#" + t.Text
		}
		seen[t.Text] = true
		t.Source = "ai"
		aiTags = append(aiTags, t)
		if len(aiTags) >= 10 {
			break
		}
	}
	resp["ai"], resp["ai_call_id"] = aiTags, res.CallID
	return ok(w, resp)
}

func (s *Server) workPlainText(ctx context.Context, workID uuid.UUID) (string, error) {
	rows, err := s.db.Query(ctx, `SELECT heading, content_md FROM work_section WHERE work_id=$1 AND deleted_at IS NULL ORDER BY position`, workID)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var b strings.Builder
	for rows.Next() {
		var h, c string
		if rows.Scan(&h, &c) == nil {
			if h != "" {
				b.WriteString(h + "\n")
			}
			b.WriteString(c + "\n\n")
		}
	}
	return b.String(), nil
}
