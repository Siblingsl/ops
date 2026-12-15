package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/platformfmt"
	"ops/internal/secure"
	"ops/internal/wechat"
)

type Account struct {
	ID               uuid.UUID   `json:"id"`
	Platform         string      `json:"platform"`
	Name             string      `json:"name"`
	ContentFormat    string      `json:"content_format"`
	PreferredFormats []string    `json:"preferred_formats"`
	TypeNote         string      `json:"type_note"`
	Status           string      `json:"status"`
	DailyPushLimit   int         `json:"daily_push_limit"`
	CreatedAt        time.Time   `json:"created_at"`
	IsDemo           bool        `json:"is_demo"`
	Credential       *CredState  `json:"credential,omitempty"`
	DatacubeState    string      `json:"datacube_state,omitempty"` // 公众号数据接口：ok | no_permission | unknown
	WechatAuto       *WechatAuto `json:"metrics_wechat_auto,omitempty"`
}

// WechatAuto is the daily read-only datacube sync switch of a WeChat account (DEV-DR06).
type WechatAuto struct {
	Enabled bool       `json:"enabled"`
	Fails   int        `json:"fails"`
	LastAt  *time.Time `json:"last_at,omitempty"`
	Note    string     `json:"note,omitempty"`
}

type CredState struct {
	State       string     `json:"state"` // not_configured | ok | error | unchecked
	AppID       string     `json:"app_id,omitempty"`
	SecretMask  string     `json:"secret_mask,omitempty"`
	LastCheckAt *time.Time `json:"last_check_at,omitempty"`
	LastResult  string     `json:"last_result,omitempty"`
}

// formatMatrix / validFormat：权威清单在 platformfmt（D-176 Phase1，与 skills 共用）。
func validFormat(platform, format string) bool { return platformfmt.Valid(platform, format) }

// D-232：content_format 可为 NULL（OPS_ACCOUNT_FORMAT_ALLOW_NULL=1），统一 COALESCE 为字符串扫描；
// preferred_formats 始终以数组返回（空数组序列化为 []，绝不返回 null）。
const accountCols = `a.id, a.platform, a.name, COALESCE(a.content_format,''), a.type_note, a.status, a.daily_push_limit, a.created_at, a.is_demo,
	c.app_id, c.app_secret_enc, c.last_check_at, c.last_check_ok, c.last_check_result, a.datacube_state,
	a.metrics_wechat_auto, a.metrics_wechat_fails, a.metrics_wechat_last_at, a.metrics_wechat_note, a.preferred_formats`

func (s *Server) scanAccount(row pgx.Row) (*Account, error) {
	var a Account
	var appID *string
	var secretEnc []byte
	var checkAt *time.Time
	var checkOK *bool
	var checkResult *string
	var auto WechatAuto
	if err := row.Scan(&a.ID, &a.Platform, &a.Name, &a.ContentFormat, &a.TypeNote, &a.Status, &a.DailyPushLimit, &a.CreatedAt, &a.IsDemo,
		&appID, &secretEnc, &checkAt, &checkOK, &checkResult, &a.DatacubeState,
		&auto.Enabled, &auto.Fails, &auto.LastAt, &auto.Note, &a.PreferredFormats); err != nil {
		return nil, err
	}
	if a.PreferredFormats == nil {
		a.PreferredFormats = []string{}
	}
	if a.Platform != "wechat_mp" {
		a.DatacubeState = ""
	}
	if a.Platform == "wechat_mp" {
		a.WechatAuto = &auto
		cs := &CredState{State: "not_configured"}
		if appID != nil {
			cs.AppID = *appID
			if plain, err := s.box.Decrypt(secretEnc); err == nil {
				cs.SecretMask = secure.Mask(plain)
			}
			cs.LastCheckAt = checkAt
			if checkResult != nil {
				cs.LastResult = *checkResult
			}
			switch {
			case checkOK == nil:
				cs.State = "unchecked"
			case *checkOK:
				cs.State = "ok"
			default:
				cs.State = "error"
			}
		}
		a.Credential = cs
	}
	return &a, nil
}

// account loads an account in the caller's workspace or returns not_found (06 文档第 4.3 节).
func (s *Server) account(ctx context.Context, id uuid.UUID) (*Account, error) {
	return s.scanAccount(s.db.QueryRow(ctx, `SELECT `+accountCols+` FROM platform_account a
		LEFT JOIN wechat_credential c ON c.account_id = a.id WHERE a.id=$1 AND a.workspace_id=$2`, id, ident(ctx).WorkspaceID))
}

func (s *Server) accountFromPath(r *http.Request) (*Account, error) {
	id, err := pathID(r, "accountId")
	if err != nil {
		return nil, err
	}
	return s.account(r.Context(), id)
}

func (s *Server) listAccounts(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.db.Query(r.Context(), `SELECT `+accountCols+` FROM platform_account a
		LEFT JOIN wechat_credential c ON c.account_id = a.id WHERE a.workspace_id=$1 ORDER BY a.created_at`, ident(r.Context()).WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []*Account{}
	for rows.Next() {
		a, err := s.scanAccount(rows)
		if err != nil {
			return err
		}
		list = append(list, a)
	}
	return ok(w, list)
}

// accountNullableString 区分请求字段「未传 / 显式 null / 显式字符串」三种状态（D-232）。
// PATCH content_format 依赖该区分：未传=不改，null=清空（仅 OPS_ACCOUNT_FORMAT_ALLOW_NULL=1 允许），
// "" 与 null 同口径。非字符串值不直接让整个 JSON 解码失败，交由字段校验返回精确 422。
type accountNullableString struct {
	Set     bool
	Null    bool
	Invalid bool
	Value   string
}

func (n *accountNullableString) UnmarshalJSON(b []byte) error {
	n.Set = true
	if string(b) == "null" {
		n.Null = true
		return nil
	}
	if err := json.Unmarshal(b, &n.Value); err != nil {
		n.Invalid = true
	}
	return nil
}

// accountFormatAllowNull 读取兼容回滚开关：仅显式 content_format: null 落库 NULL 受其控制。
func accountFormatAllowNull() bool {
	return strings.TrimSpace(os.Getenv("OPS_ACCOUNT_FORMAT_ALLOW_NULL")) == "1"
}

// decodeAccountPayload 保留通用 decode 的重复键检查，并对 preferred_formats 非数组/非字符串元素
// 返回字段级 422（D-232 §4.3）。
func decodeAccountPayload(r *http.Request, v any) error {
	var raw json.RawMessage
	if err := decode(r, &raw); err != nil {
		return err
	}
	if err := json.Unmarshal(raw, v); err != nil {
		var probe struct {
			PreferredFormats json.RawMessage `json:"preferred_formats"`
		}
		if json.Unmarshal(raw, &probe) == nil && len(probe.PreferredFormats) > 0 && string(probe.PreferredFormats) != "null" {
			var list []string
			if json.Unmarshal(probe.PreferredFormats, &list) != nil {
				return validationFields("请完善账号信息", map[string]string{"preferred_formats": "该平台不支持所选常用形态"})
			}
		}
		return requestFormatError(r.Context(), err)
	}
	return nil
}

// normalizePreferredFormats 按 D-232 §4.3 校验常用形态偏好：长度 ≤8、每项为该平台 available 形态、
// 自动去重并保留首次出现顺序。返回值始终为非 nil 切片。
func normalizePreferredFormats(platform string, raw []string) ([]string, bool) {
	if len(raw) > 8 {
		return nil, false
	}
	out := make([]string, 0, len(raw))
	seen := map[string]bool{}
	for _, v := range raw {
		v = strings.TrimSpace(v)
		if !validFormat(platform, v) {
			return nil, false
		}
		if seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out, true
}

func (s *Server) createAccount(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	var in struct {
		Platform         accountNullableString `json:"platform"`
		Name             string                `json:"name"`
		ContentFormat    accountNullableString `json:"content_format"`
		PreferredFormats *[]string             `json:"preferred_formats"`
		TypeNote         string                `json:"type_note"`
		DailyPushLimit   *int                  `json:"daily_push_limit"`
	}
	if err := decodeAccountPayload(r, &in); err != nil {
		return err
	}
	// D-232 §4.3 校验顺序：platform → name → preferred_formats → content_format → type_note。
	platform := ""
	if in.Platform.Set && !in.Platform.Null && !in.Platform.Invalid {
		platform = strings.TrimSpace(in.Platform.Value)
	}
	if platform == "" || !platformfmt.ValidPlatform(platform) {
		return validationFields("请完善账号信息", map[string]string{"platform": "请选择有效的平台"})
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return validationFields("请完善账号信息", map[string]string{"name": "请填写账号名称"})
	}
	if runeLen(in.Name) > 60 {
		return validationFields("请完善账号信息", map[string]string{"name": "账号名称不能超过 60 个字"})
	}
	preferred := []string{}
	if in.PreferredFormats != nil {
		var ok bool
		preferred, ok = normalizePreferredFormats(platform, *in.PreferredFormats)
		if !ok {
			return validationFields("请完善账号信息", map[string]string{"preferred_formats": "该平台不支持所选常用形态"})
		}
	}
	contentFormat := ""
	if in.ContentFormat.Invalid {
		return validationFields("请完善账号信息", map[string]string{"content_format": "该平台不支持这种内容形态"})
	}
	if in.ContentFormat.Set && !in.ContentFormat.Null {
		contentFormat = strings.TrimSpace(in.ContentFormat.Value)
	}
	if contentFormat != "" {
		if !validFormat(platform, contentFormat) {
			return validationFields("请完善账号信息", map[string]string{"content_format": "该平台不支持这种内容形态"})
		}
	} else if len(preferred) > 0 {
		contentFormat = preferred[0]
	} else if def, ok := platformfmt.DefaultFormat(platform); ok {
		contentFormat = def
	}
	// Q-21（docs/41）：创建时即可设置每日推送上限，复用 PATCH 侧 1..20 校验；
	// 未传时落 DB 默认值，行为不变。
	dailyPushLimit := 0
	if in.DailyPushLimit != nil {
		if *in.DailyPushLimit < 1 || *in.DailyPushLimit > 20 {
			return validation("每日推送上限需在 1 到 20 之间，不能关闭")
		}
		dailyPushLimit = *in.DailyPushLimit
	}
	in.TypeNote = truncateRunes(strings.TrimSpace(in.TypeNote), 200)
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// VALUES 子句不能引用目标表列，未传时走不带该列的 INSERT 落 DB 默认值。
	insertSQL := `INSERT INTO platform_account (workspace_id, platform, name, content_format, type_note, preferred_formats) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`
	args := []any{ident(ctx).WorkspaceID, platform, in.Name, contentFormat, in.TypeNote, preferred}
	if dailyPushLimit > 0 {
		insertSQL = `INSERT INTO platform_account (workspace_id, platform, name, content_format, type_note, preferred_formats, daily_push_limit) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`
		args = append(args, dailyPushLimit)
	}
	var id uuid.UUID
	if err := tx.QueryRow(ctx, insertSQL, args...).Scan(&id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO account_profile (account_id) VALUES ($1)`, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, "account_create", "platform_account", id.String(), "ok", map[string]any{
		"platform": platform, "name": in.Name, "content_format": contentFormat, "preferred_formats": preferred,
	})
	a, err := s.account(ctx, id)
	if err != nil {
		return err
	}
	return ok(w, a)
}

func (s *Server) getAccount(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	return ok(w, a)
}

func (s *Server) updateAccount(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	var in struct {
		Name              *string               `json:"name"`
		Platform          accountNullableString `json:"platform"` // D-232：platform 不可修改，传了忽略
		ContentFormat     accountNullableString `json:"content_format"`
		PreferredFormats  *[]string             `json:"preferred_formats"`
		TypeNote          *string               `json:"type_note"`
		DailyPushLimit    *int                  `json:"daily_push_limit"`
		WechatAuto        *bool                 `json:"metrics_wechat_auto"`
		ConfirmTypeChange bool                  `json:"confirm_type_change"` // 旧客户端兼容字段，接受并忽略
	}
	if err := decodeAccountPayload(r, &in); err != nil {
		return err
	}
	if in.WechatAuto != nil {
		if a.Platform != "wechat_mp" {
			return validation("只有公众号账号有数据接口每日同步")
		}
		if _, err := s.db.Exec(r.Context(), `UPDATE platform_account SET metrics_wechat_auto=$2, metrics_wechat_fails=0, metrics_wechat_note='' WHERE id=$1`,
			a.ID, *in.WechatAuto); err != nil {
			return err
		}
	}
	name := a.Name
	if in.Name != nil {
		name = strings.TrimSpace(*in.Name)
		if name == "" {
			return validation("请填写账号名称")
		}
		if runeLen(name) > 60 {
			return validation("账号名称不能超过 60 个字")
		}
	}
	// D-232：preferred_formats 全量替换（空数组=清空；null 按未传处理）。
	preferred := a.PreferredFormats
	if preferred == nil {
		preferred = []string{}
	}
	if in.PreferredFormats != nil {
		p, ok := normalizePreferredFormats(a.Platform, *in.PreferredFormats)
		if !ok {
			return validationFields("请完善账号信息", map[string]string{"preferred_formats": "该平台不支持所选常用形态"})
		}
		preferred = p
	}
	// D-232 §4.3 默认形态与偏好一致性规则：
	// - 只改偏好不改写现有非空默认形态；清空偏好也不影响默认形态。
	// - 显式 content_format 不必在偏好中，也不自动加入偏好。
	// - 现有默认形态为空（ALLOW_NULL 遗留 NULL）且未显式传 content_format 时，按 preferred[0] → DefaultFormat 回填。
	// - ALLOW_NULL=1 下显式 null 直接落 NULL、不回退偏好；否则 422「默认形态不能为空」。
	// - 修改默认形态不再需要 confirm_type_change，不返回 type_change。
	contentFormatNull := false
	contentFormat := a.ContentFormat
	if in.ContentFormat.Set {
		if in.ContentFormat.Invalid {
			return validationFields("请完善账号信息", map[string]string{"content_format": "该平台不支持这种内容形态"})
		}
		if in.ContentFormat.Null || strings.TrimSpace(in.ContentFormat.Value) == "" {
			if !accountFormatAllowNull() {
				return validationFields("请完善账号信息", map[string]string{"content_format": "默认形态不能为空"})
			}
			contentFormatNull = true
			contentFormat = ""
		} else {
			target := strings.TrimSpace(in.ContentFormat.Value)
			if !validFormat(a.Platform, target) {
				return validationFields("请完善账号信息", map[string]string{"content_format": "该平台不支持这种内容形态"})
			}
			contentFormat = target
		}
	} else if contentFormat == "" {
		if len(preferred) > 0 {
			contentFormat = preferred[0]
		} else if def, ok := platformfmt.DefaultFormat(a.Platform); ok {
			contentFormat = def
		}
	}
	typeNote := a.TypeNote
	if in.TypeNote != nil {
		typeNote = truncateRunes(strings.TrimSpace(*in.TypeNote), 200)
	}
	dailyPushLimit := a.DailyPushLimit
	if in.DailyPushLimit != nil {
		if *in.DailyPushLimit < 1 || *in.DailyPushLimit > 20 {
			return validation("每日推送上限需在 1 到 20 之间，不能关闭")
		}
		dailyPushLimit = *in.DailyPushLimit
	}
	var contentFormatArg any = contentFormat
	if contentFormatNull {
		contentFormatArg = nil
	}
	if _, err := s.db.Exec(r.Context(), `UPDATE platform_account SET name=$2, content_format=$3, type_note=$4, daily_push_limit=$5, preferred_formats=$6, updated_at=now() WHERE id=$1`,
		a.ID, name, contentFormatArg, typeNote, dailyPushLimit, preferred); err != nil {
		return err
	}
	s.audit(r.Context(), "account_update", "platform_account", a.ID.String(), "ok", map[string]any{
		"content_format": contentFormat, "preferred_formats": preferred,
	})
	a, err = s.account(r.Context(), a.ID)
	if err != nil {
		return err
	}
	return ok(w, a)
}

func (s *Server) setAccountStatus(status string) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := s.requireOwner(r.Context()); err != nil {
			return err
		}
		a, err := s.accountFromPath(r)
		if err != nil {
			return err
		}
		tx, err := s.db.Begin(r.Context())
		if err != nil {
			return err
		}
		defer tx.Rollback(r.Context())
		if _, err := tx.Exec(r.Context(), `UPDATE platform_account SET status=$2, updated_at=now() WHERE id=$1`, a.ID, status); err != nil {
			return err
		}
		type pausedRoutine struct {
			id, workspaceID, userID uuid.UUID
			revision                int64
		}
		var paused []pausedRoutine
		if status == "disabled" {
			rows, err := tx.Query(r.Context(), `UPDATE agent_routine SET status='paused',next_due_at=NULL,
				revision=revision+1,error_code='account_disabled',updated_at=now()
				WHERE account_id=$1 AND status='enabled' RETURNING id,workspace_id,user_id,revision`, a.ID)
			if err != nil {
				return err
			}
			for rows.Next() {
				var item pausedRoutine
				if err := rows.Scan(&item.id, &item.workspaceID, &item.userID, &item.revision); err != nil {
					rows.Close()
					return err
				}
				paused = append(paused, item)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
			for _, item := range paused {
				if err := s.agentRoutineEventTx(r.Context(), tx, item.id, "paused", map[string]any{
					"reason": "account_disabled", "revision": item.revision,
				}); err != nil {
					return err
				}
			}
		}
		if err := tx.Commit(r.Context()); err != nil {
			return err
		}
		s.audit(r.Context(), "account_"+status, "platform_account", a.ID.String(), "ok", nil)
		for _, item := range paused {
			s.notify(r.Context(), item.workspaceID, item.userID, "agent_routine", "例行任务已暂停",
				"绑定账号已停用；重新启用账号后，请手动重新启用此任务。",
				"/agent?panel=task&item="+item.id.String(),
				"agent_routine:blocked:"+item.id.String()+":"+strconv.FormatInt(item.revision, 10))
		}
		return ok(w, map[string]any{"ok": true})
	}
}

// deleteAccount permanently removes a platform account and its owned content (D-037).
func (s *Server) deleteAccount(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	if r.URL.Query().Get("confirm") != "true" {
		return apiErr(409, "confirm_required", "删除后该账号下的作品、选题、档案、凭证等将一并清除且无法恢复，请确认。")
	}
	ctx := r.Context()
	if err := s.hardDeleteAccount(ctx, a.ID); err != nil {
		return err
	}
	s.audit(ctx, "account_delete", "platform_account", a.ID.String(), "ok", map[string]any{"name": a.Name, "platform": a.Platform})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) hardDeleteAccount(ctx context.Context, accountID uuid.UUID) error {
	a := struct{ ID uuid.UUID }{accountID}
	var workIDs []uuid.UUID
	err := s.withTx(ctx, func(tx pgx.Tx) error {
		rows, qerr := tx.Query(ctx, `SELECT id FROM work WHERE account_id=$1`, a.ID)
		if qerr != nil {
			return qerr
		}
		workIDs, qerr = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if qerr != nil {
			return qerr
		}
		steps := []struct {
			sql  string
			args []any
		}{
			{`DELETE FROM daily_recommendation WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM account_ops_activity WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM account_daily_claim WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE reference_item r SET account_id=(SELECT ar.account_id FROM account_reference ar WHERE ar.reference_id=r.id AND ar.account_id<>$1 LIMIT 1) WHERE r.account_id=$1 AND EXISTS(SELECT 1 FROM account_reference ar WHERE ar.reference_id=r.id AND ar.account_id<>$1)`, []any{a.ID}},
			{`DELETE FROM reference_item WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM push_record WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE topic SET review_report_id=NULL WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM review_report WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE work SET source_work_id=NULL WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE work SET topic_id=NULL, cover_asset_id=NULL WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE character_card SET ref_asset_id=NULL WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM work WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM topic WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM style_sample WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM character_card WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE material SET account_id=NULL WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE asset SET account_id=NULL WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE ai_call SET account_id=NULL WHERE account_id=$1`, []any{a.ID}},
			{`UPDATE ai_job SET account_id=NULL WHERE account_id=$1`, []any{a.ID}},
			// CF-P2-CXEF-04 顺带修复既有缺陷：00080/00082/00084/00077/00073/00079 引入的
			// platform_account 子表未纳入级联清单，删除持其数据的账号 23503。
			// 只删归属该账号的行；复合外键（diagnosis/experiment）不带 ON DELETE，须先删。
			{`DELETE FROM ops_standard WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM comment_inbox WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM benchmark_note WHERE (target_id,workspace_id) IN (SELECT id,workspace_id FROM benchmark_target WHERE account_id=$1)`, []any{a.ID}},
			{`DELETE FROM benchmark_target WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM content_diagnosis WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM review_experiment WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM account_visual_dna WHERE account_id=$1`, []any{a.ID}},
			{`DELETE FROM platform_account WHERE id=$1`, []any{a.ID}},
		}
		for _, step := range steps {
			if _, err := tx.Exec(ctx, step.sql, step.args...); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, wid := range workIDs {
		_ = os.RemoveAll(filepath.Join(s.cfg.DataDir, "assets", wid.String()))
	}
	return nil
}

func (s *Server) saveWechatCredential(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	// 17 §10.6.5：连接域操作禁止超管代访问（与 platform_connection 同一边界）；
	// 代访问不替被访问工作区建立或改写平台凭证。
	if id := ident(r.Context()); id.AdminOverride {
		return apiErr(403, "forbidden", "系统管理员代访问工作区不能修改公众号凭证")
	}
	if err := s.requireReauth(r.Context()); err != nil {
		return err
	}
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	if a.Platform != "wechat_mp" {
		return validation("只有公众号需要配置凭证")
	}
	var in struct {
		AppID     string `json:"app_id"`
		AppSecret string `json:"app_secret"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.AppID, in.AppSecret = strings.TrimSpace(in.AppID), strings.TrimSpace(in.AppSecret)
	if in.AppID == "" || in.AppSecret == "" {
		return validation("请填写 AppID 和 AppSecret")
	}
	enc, err := s.box.Encrypt(in.AppSecret)
	if err != nil {
		return err
	}
	ctx := r.Context()
	if _, err := s.db.Exec(ctx, `INSERT INTO wechat_credential (account_id, app_id, app_secret_enc, key_version)
		VALUES ($1,$2,$3,$4) ON CONFLICT (account_id) DO UPDATE SET app_id=$2, app_secret_enc=$3, key_version=$4,
		last_check_at=NULL, last_check_ok=NULL, last_check_result='', updated_at=now()`, a.ID, in.AppID, enc, s.box.Version); err != nil {
		return err
	}
	if _, err := s.db.Exec(ctx, `DELETE FROM wechat_token WHERE account_id=$1`, a.ID); err != nil {
		return err
	}
	s.audit(ctx, "credential_update", "platform_account", a.ID.String(), "ok", map[string]any{"app_id": in.AppID})
	a, err = s.account(ctx, a.ID)
	if err != nil {
		return err
	}
	return ok(w, a)
}

// wechatLinkCheck probes the publish chain up to material upload (DEV-U102, 12 文档):
// access_token 获取 → add_material 上传一张测试图。不写草稿、不发表、不产生 push_record。
func (s *Server) wechatLinkCheck(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	// 17 §10.6.5：连接域操作禁止超管代访问（本接口会以工作区凭证调用微信 API）。
	if id := ident(r.Context()); id.AdminOverride {
		return apiErr(403, "forbidden", "系统管理员代访问工作区不能执行发布链路预检")
	}
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	if a.Platform != "wechat_mp" {
		return validation("只有公众号需要做发布链路预检")
	}
	ctx := r.Context()
	var appID string
	var enc []byte
	if err := s.db.QueryRow(ctx, `SELECT app_id, app_secret_enc FROM wechat_credential WHERE account_id=$1`, a.ID).Scan(&appID, &enc); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return validation("请先填写 AppID 和 AppSecret")
		}
		return err
	}
	start := s.now()
	fail := func(perr error) error {
		msg := perr.Error()
		var we *wechat.Error
		if errors.As(perr, &we) {
			msg = we.Readable()
			if we.Code == 40164 {
				msg += "（需要添加的 IP：" + s.egressHint() + "）"
			}
		}
		return ok(w, map[string]any{"ok": false, "message": msg, "latency_ms": s.now().Sub(start).Milliseconds()})
	}
	secret, err := s.box.Decrypt(enc)
	if err != nil {
		return fail(err)
	}
	tok, err := s.wx.GetToken(ctx, appID, secret)
	if err != nil {
		return fail(err)
	}
	mediaID, _, err := s.wx.AddImageMaterial(ctx, tok.AccessToken, "link-check.png", selfCheckPNG())
	if err != nil {
		return fail(err)
	}
	s.audit(ctx, "wechat_link_check", "platform_account", a.ID.String(), "ok", nil)
	return ok(w, map[string]any{"ok": true, "media_id": mediaID, "latency_ms": s.now().Sub(start).Milliseconds(),
		"message": "链路正常：已获取 access_token 并上传测试素材。没有写入草稿；这张自检图可在公众号后台素材库删除。"})
}

// selfCheckPNG renders a tiny PNG for the link check upload.
func selfCheckPNG() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			img.Set(x, y, color.RGBA{70, 130, 180, 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func (s *Server) egressHint() string {
	if s.cfg.PublicIP != "" {
		return s.cfg.PublicIP + "（以服务器实际网络为准：若配置了 HTTP(S)_PROXY 则为代理出口 IP，否则为服务器 IP）"
	}
	if s.cfg.Dev {
		return "本地开发（使用模拟微信服务器，无需白名单）"
	}
	return "未配置（请设置 OPS_PUBLIC_IP；以服务器实际网络为准，若配置了 HTTP(S)_PROXY 则为代理出口 IP）"
}

func (s *Server) testWechatCredential(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	// 17 §10.6.5：连接域操作禁止超管代访问（本接口会以工作区凭证调用微信 API）。
	if id := ident(r.Context()); id.AdminOverride {
		return apiErr(403, "forbidden", "系统管理员代访问工作区不能检测公众号凭证")
	}
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	var appID string
	var enc []byte
	if err := s.db.QueryRow(ctx, `SELECT app_id, app_secret_enc FROM wechat_credential WHERE account_id=$1`, a.ID).Scan(&appID, &enc); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return validation("请先填写 AppID 和 AppSecret")
		}
		return err
	}
	secret, err := s.box.Decrypt(enc)
	if err != nil {
		return err
	}
	tok, err := s.wx.GetToken(ctx, appID, secret)
	result, okFlag := "连接正常，已成功获取 access_token", true
	if err != nil {
		okFlag = false
		var we *wechat.Error
		if errors.As(err, &we) {
			result = we.Readable()
			if we.Code == 40164 {
				result += "（需要添加的 IP：" + s.egressHint() + "）"
			}
		} else {
			result = err.Error()
		}
	} else {
		enc, err := s.box.Encrypt(tok.AccessToken)
		if err != nil {
			return err
		}
		if _, err := s.db.Exec(ctx, `INSERT INTO wechat_token (account_id, access_token_enc, key_version, expires_at) VALUES ($1,$2,$3,$4)
			ON CONFLICT (account_id) DO UPDATE SET access_token_enc=$2, key_version=$3, expires_at=$4`,
			a.ID, enc, s.box.Version, s.now().Add(time.Duration(tok.ExpiresIn)*time.Second)); err != nil {
			return err
		}
	}
	if _, err := s.db.Exec(ctx, `UPDATE wechat_credential SET last_check_at=now(), last_check_ok=$2, last_check_result=$3 WHERE account_id=$1`,
		a.ID, okFlag, result); err != nil {
		return err
	}
	out := map[string]any{"ok": okFlag, "message": result}
	if okFlag {
		out["datacube_state"] = s.probeDatacube(ctx, a.ID, tok.AccessToken)
	}
	return ok(w, out)
}

// accessToken returns a cached token, refreshing it under a row lock (F-011, 06 文档第 5.3 节).
func (s *Server) accessToken(ctx context.Context, accountID uuid.UUID, force bool) (string, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	var appID string
	var secretEnc []byte
	if err := tx.QueryRow(ctx, `SELECT app_id, app_secret_enc FROM wechat_credential WHERE account_id=$1 FOR UPDATE`, accountID).
		Scan(&appID, &secretEnc); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", apiErr(409, "wechat_error", "公众号凭证未配置，请到平台账号页填写 AppID 和 AppSecret")
		}
		return "", err
	}
	if !force {
		var enc []byte
		var exp time.Time
		err := tx.QueryRow(ctx, `SELECT access_token_enc, expires_at FROM wechat_token WHERE account_id=$1`, accountID).Scan(&enc, &exp)
		if err == nil && exp.After(s.now().Add(10*time.Minute)) {
			return s.box.Decrypt(enc)
		}
	}
	secret, err := s.box.Decrypt(secretEnc)
	if err != nil {
		return "", err
	}
	tok, err := s.wx.GetToken(ctx, appID, secret)
	if err != nil {
		return "", err
	}
	enc, err := s.box.Encrypt(tok.AccessToken)
	if err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO wechat_token (account_id, access_token_enc, key_version, expires_at) VALUES ($1,$2,$3,$4)
		ON CONFLICT (account_id) DO UPDATE SET access_token_enc=$2, key_version=$3, expires_at=$4`,
		accountID, enc, s.box.Version, s.now().Add(time.Duration(tok.ExpiresIn)*time.Second)); err != nil {
		return "", err
	}
	return tok.AccessToken, tx.Commit(ctx)
}

func (s *Server) systemInfo(w http.ResponseWriter, r *http.Request) error {
	var size int64
	_ = filepath.Walk(s.cfg.DataDir, func(_ string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			size += info.Size()
		}
		return nil
	})
	backend := "https://mp.weixin.qq.com/"
	if s.cfg.Dev {
		backend = "http://" + s.cfg.MockListen + "/mock/drafts"
	}
	return ok(w, map[string]any{
		"egress_ip":      s.egressHint(),
		"version":        Version,
		"dev":            s.cfg.Dev,
		"data_bytes":     size,
		"wechat_backend": backend,
	})
}
