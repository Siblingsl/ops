// BW-41（docs/51 §4.41；规格 docs/50 §5.6/§6.1/§6.5/§13.8/§17）：
// AI 浏览器窗口治理审计：统一写审计 helper、脱敏/截断、分页筛选查询、
// 180 天保留清理 helper。
//
// 边界：
//   - 本文件只提供 handler 与 helper，不注册路由（BW-52 统一接线）、不改 server.go。
//   - 审计 detail 写入与读取两端都过脱敏（防历史/外部直接写库夹带凭据或页面正文）。
//   - GET /agent/window-audit：owner/admin 可看本工作区全部；普通成员仅本人可见范围（user_id=me）。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	windowAuditRetentionDays = 180
	windowAuditDefaultLimit  = 50
	windowAuditMaxLimit      = 200
	windowAuditDetailStrMax  = 200
	windowAuditDetailKeysMax = 32
	windowAuditDetailArrMax  = 20
	windowAuditDetailDepth   = 3
)

// windowAuditKinds 是 agent_window_audit.kind 的完整枚举（docs/50 §5.6 CHECK 原文，20 项）。
var windowAuditKinds = []string{
	"feature_toggle", "manifest_create", "manifest_consume", "manifest_revoke", "manifest_reject",
	"trust_grant", "trust_revoke", "batch_approve", "publish_execute", "publish_unknown",
	"credential_autofill", "totp_fill", "takeover", "handback", "clear_data",
	"mcp_session_open", "mcp_tool_call", "mcp_session_close", "cdp_expose_on", "cdp_expose_off",
}

var windowAuditKindSet = func() map[string]bool {
	m := make(map[string]bool, len(windowAuditKinds))
	for _, kind := range windowAuditKinds {
		m[kind] = true
	}
	return m
}()

func windowAuditKindValid(kind string) bool { return windowAuditKindSet[kind] }

// windowAuditEntry 是一次审计写入的输入。Detail 会先过脱敏与长度截断再落库。
type windowAuditEntry struct {
	WorkspaceID uuid.UUID
	UserID      *uuid.UUID
	WindowID    *uuid.UUID
	ActionID    *uuid.UUID
	ManifestID  *uuid.UUID
	Kind        string
	Detail      map[string]any
}

// windowAuditEventDTO 与 shared/browser-window.ts WindowAuditEvent 对齐。
type windowAuditEventDTO struct {
	ID          int64           `json:"id"`
	WorkspaceID uuid.UUID       `json:"workspace_id"`
	UserID      *uuid.UUID      `json:"user_id,omitempty"`
	WindowID    *uuid.UUID      `json:"window_id,omitempty"`
	ActionID    *uuid.UUID      `json:"action_id,omitempty"`
	ManifestID  *uuid.UUID      `json:"manifest_id,omitempty"`
	Kind        string          `json:"kind"`
	Detail      json.RawMessage `json:"detail"`
	CreatedAt   time.Time       `json:"created_at"`
}

// ---- 统一写审计 helper ----

// writeWindowAudit 落一条审计：校验 kind/workspace、脱敏 detail、截断字符串。
// tx 为 nil 时直接走 s.db；非 nil 时与调用方业务写入同一事务。
func (s *Server) writeWindowAudit(ctx context.Context, tx pgx.Tx, e windowAuditEntry) error {
	_, err := s.writeWindowAuditRow(ctx, tx, e, false)
	return err
}

// writeWindowAuditIdempotent 与 writeWindowAudit 相同，但遇到唯一索引冲突
// （MCP event_id 幂等索引）时静默跳过并返回 written=false。
func (s *Server) writeWindowAuditIdempotent(ctx context.Context, tx pgx.Tx, e windowAuditEntry) (bool, error) {
	return s.writeWindowAuditRow(ctx, tx, e, true)
}

func (s *Server) writeWindowAuditRow(ctx context.Context, tx pgx.Tx, e windowAuditEntry, idempotent bool) (bool, error) {
	if s == nil || s.db == nil {
		return false, errors.New("window_audit_db_unavailable")
	}
	if e.WorkspaceID == uuid.Nil {
		return false, errors.New("window_audit_workspace_required")
	}
	if !windowAuditKindValid(e.Kind) {
		return false, fmt.Errorf("window_audit_unknown_kind:%s", e.Kind)
	}
	detail, err := sanitizeWindowAuditDetail(e.Detail)
	if err != nil {
		return false, err
	}
	detailJSON, err := json.Marshal(detail)
	if err != nil {
		return false, err
	}
	var (
		userID     any
		windowID   any
		actionID   any
		manifestID any
	)
	if e.UserID != nil && *e.UserID != uuid.Nil {
		userID = *e.UserID
	}
	if e.WindowID != nil && *e.WindowID != uuid.Nil {
		windowID = *e.WindowID
	}
	if e.ActionID != nil && *e.ActionID != uuid.Nil {
		actionID = *e.ActionID
	}
	if e.ManifestID != nil && *e.ManifestID != uuid.Nil {
		manifestID = *e.ManifestID
	}

	const baseSQL = `INSERT INTO agent_window_audit
		(workspace_id, user_id, window_id, action_id, manifest_id, kind, detail)
		VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`
	if !idempotent {
		q := baseSQL
		var execErr error
		if tx != nil {
			_, execErr = tx.Exec(ctx, q, e.WorkspaceID, userID, windowID, actionID, manifestID, e.Kind, string(detailJSON))
		} else {
			_, execErr = s.db.Exec(ctx, q, e.WorkspaceID, userID, windowID, actionID, manifestID, e.Kind, string(detailJSON))
		}
		return execErr == nil, execErr
	}

	q := baseSQL + ` ON CONFLICT DO NOTHING RETURNING id`
	var id int64
	var scanErr error
	if tx != nil {
		scanErr = tx.QueryRow(ctx, q, e.WorkspaceID, userID, windowID, actionID, manifestID, e.Kind, string(detailJSON)).Scan(&id)
	} else {
		scanErr = s.db.QueryRow(ctx, q, e.WorkspaceID, userID, windowID, actionID, manifestID, e.Kind, string(detailJSON)).Scan(&id)
	}
	if errors.Is(scanErr, pgx.ErrNoRows) {
		return false, nil
	}
	if scanErr != nil {
		return false, scanErr
	}
	return true, nil
}

// ---- detail 脱敏与截断 ----

var (
	windowAuditBearerRe = regexp.MustCompile(`(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+`)
	windowAuditTokenRe  = regexp.MustCompile(`\b(?:omcp|sk)-[A-Za-z0-9_-]{6,}`)
	windowAuditJWTRe    = regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}`)
)

// windowAuditSensitiveKey 判定 key 是否属于绝不允许进入审计的敏感字段。
// token_prefix 是 §13.8 明列的安全投影（仅前缀），单独放行。
func windowAuditSensitiveKey(key string) bool {
	normalized := strings.ToLower(strings.TrimSpace(key))
	normalized = strings.NewReplacer("_", "", "-", "", ".", "").Replace(normalized)
	if normalized == "tokenprefix" || normalized == "argdigest" || normalized == "eventid" {
		return false
	}
	for _, bad := range []string{
		"password", "passwd", "passcode", "secret", "token", "cookie", "authorization",
		"credential", "totp", "otp", "captcha", "vault", "apikey", "privatekey",
		"pagetext", "pagebody", "body", "content", "draft", "html", "screenshot",
	} {
		if strings.Contains(normalized, bad) {
			return true
		}
	}
	return false
}

func sanitizeWindowAuditString(s string) string {
	s = windowAuditBearerRe.ReplaceAllString(s, "Bearer [REDACTED]")
	s = windowAuditTokenRe.ReplaceAllString(s, "[REDACTED_TOKEN]")
	s = windowAuditJWTRe.ReplaceAllString(s, "[REDACTED_JWT]")
	return windowAuditTruncate(s, windowAuditDetailStrMax)
}

func windowAuditTruncate(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	r := []rune(s)
	return string(r[:maxRunes])
}

func sanitizeWindowAuditDetail(in map[string]any) (map[string]any, error) {
	if len(in) == 0 {
		return map[string]any{}, nil
	}
	out, err := sanitizeWindowAuditMap(in, 0)
	if err != nil {
		return nil, err
	}
	return out, nil
}

func sanitizeWindowAuditMap(in map[string]any, depth int) (map[string]any, error) {
	out := make(map[string]any, len(in))
	if depth >= windowAuditDetailDepth {
		return out, nil
	}
	keys := make([]string, 0, len(in))
	for k := range in {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if len(out) >= windowAuditDetailKeysMax {
			break
		}
		key := strings.TrimSpace(k)
		if key == "" || len(key) > 64 || windowAuditSensitiveKey(key) {
			continue
		}
		v, keep := sanitizeWindowAuditValue(in[k], depth+1)
		if keep {
			out[key] = v
		}
	}
	return out, nil
}

func sanitizeWindowAuditValue(v any, depth int) (any, bool) {
	switch x := v.(type) {
	case nil:
		return nil, true
	case bool:
		return x, true
	case string:
		return sanitizeWindowAuditString(x), true
	case json.Number:
		return x, true
	case float64, float32, int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64:
		return x, true
	case map[string]any:
		if depth >= windowAuditDetailDepth {
			return nil, false
		}
		m, err := sanitizeWindowAuditMap(x, depth)
		if err != nil {
			return nil, false
		}
		return m, true
	case []any:
		if depth >= windowAuditDetailDepth {
			return nil, false
		}
		n := len(x)
		if n > windowAuditDetailArrMax {
			n = windowAuditDetailArrMax
		}
		arr := make([]any, 0, n)
		for i := 0; i < n; i++ {
			if item, keep := sanitizeWindowAuditValue(x[i], depth+1); keep {
				arr = append(arr, item)
			}
		}
		return arr, true
	case []string:
		if depth >= windowAuditDetailDepth {
			return nil, false
		}
		n := len(x)
		if n > windowAuditDetailArrMax {
			n = windowAuditDetailArrMax
		}
		arr := make([]any, 0, n)
		for i := 0; i < n; i++ {
			arr = append(arr, sanitizeWindowAuditString(x[i]))
		}
		return arr, true
	default:
		// 非 JSON 原生类型一律不进入审计明细，避免意外把结构体/字节串写进 detail。
		return nil, false
	}
}

// projectWindowAuditDetail 在读出时再次脱敏（防直接写库或历史脏数据绕过写入 helper）。
func projectWindowAuditDetail(raw []byte) json.RawMessage {
	if len(raw) == 0 {
		return json.RawMessage(`{}`)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return json.RawMessage(`{}`)
	}
	clean, err := sanitizeWindowAuditDetail(m)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	b, err := json.Marshal(clean)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	return json.RawMessage(b)
}

// ---- 查询 / 分页 / 保留清理 ----

type windowAuditFilter struct {
	WorkspaceID uuid.UUID
	UserID      *uuid.UUID
	WindowID    *uuid.UUID
	Kind        string
	From        *time.Time
	To          *time.Time
	Cursor      *int64
	Limit       int
}

// listWindowAudits 按 id DESC 倒序分页；返回的 cursor 为下一页游标（无更多时不返回）。
func (s *Server) listWindowAudits(ctx context.Context, f windowAuditFilter) ([]windowAuditEventDTO, string, error) {
	if f.WorkspaceID == uuid.Nil {
		return nil, "", errors.New("window_audit_workspace_required")
	}
	limit := f.Limit
	if limit <= 0 {
		limit = windowAuditDefaultLimit
	}
	if limit > windowAuditMaxLimit {
		limit = windowAuditMaxLimit
	}

	where := []string{"workspace_id = $1"}
	args := []any{f.WorkspaceID}
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if f.UserID != nil && *f.UserID != uuid.Nil {
		where = append(where, "user_id = "+addArg(*f.UserID))
	}
	if f.WindowID != nil && *f.WindowID != uuid.Nil {
		where = append(where, "window_id = "+addArg(*f.WindowID))
	}
	if f.Kind != "" {
		if !windowAuditKindValid(f.Kind) {
			return nil, "", fmt.Errorf("window_audit_unknown_kind:%s", f.Kind)
		}
		where = append(where, "kind = "+addArg(f.Kind))
	}
	if f.From != nil {
		where = append(where, "created_at >= "+addArg(*f.From))
	}
	if f.To != nil {
		where = append(where, "created_at <= "+addArg(*f.To))
	}
	if f.Cursor != nil && *f.Cursor > 0 {
		where = append(where, "id < "+addArg(*f.Cursor))
	}
	args = append(args, limit+1)
	q := fmt.Sprintf(`SELECT id, workspace_id, user_id, window_id, action_id, manifest_id, kind, detail, created_at
		FROM agent_window_audit
		WHERE %s
		ORDER BY id DESC
		LIMIT $%d`, strings.Join(where, " AND "), len(args))

	rows, err := s.db.Query(ctx, q, args...)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()

	items := make([]windowAuditEventDTO, 0, limit)
	for rows.Next() {
		var (
			item windowAuditEventDTO
			raw  []byte
		)
		if err := rows.Scan(
			&item.ID, &item.WorkspaceID, &item.UserID, &item.WindowID, &item.ActionID, &item.ManifestID,
			&item.Kind, &raw, &item.CreatedAt); err != nil {
			return nil, "", err
		}
		item.Detail = projectWindowAuditDetail(raw)
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	nextCursor := ""
	if len(items) > limit {
		nextCursor = strconv.FormatInt(items[limit-1].ID, 10)
		items = items[:limit]
	}
	return items, nextCursor, nil
}

func (s *Server) recentWindowAudits(ctx context.Context, workspaceID uuid.UUID, limit int) ([]windowAuditEventDTO, error) {
	if limit <= 0 {
		limit = 20
	}
	items, _, err := s.listWindowAudits(ctx, windowAuditFilter{
		WorkspaceID: workspaceID,
		Limit:       limit,
	})
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []windowAuditEventDTO{}
	}
	return items, nil
}

// cleanupWindowAudit 删除超过 180 天保留期的审计记录（docs/50 §17）。
func (s *Server) cleanupWindowAudit(ctx context.Context, now time.Time) (int64, error) {
	if now.IsZero() {
		now = s.now()
	}
	cutoff := now.Add(-time.Duration(windowAuditRetentionDays) * 24 * time.Hour)
	tag, err := s.db.Exec(ctx, `DELETE FROM agent_window_audit WHERE created_at < $1`, cutoff)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// ---- HTTP handler（GET /agent/window-audit；路由由 BW-52 注册） ----

func parseWindowAuditTime(raw string, loc *time.Location, endOfDay bool) (*time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		u := t.UTC()
		return &u, nil
	}
	if loc == nil {
		loc = time.UTC
	}
	t, err := time.ParseInLocation("2006-01-02", raw, loc)
	if err != nil {
		return nil, err
	}
	if endOfDay {
		t = t.Add(24*time.Hour - time.Nanosecond)
	}
	u := t.UTC()
	return &u, nil
}

// handleAgentWindowAuditList GET /agent/window-audit?window_id=&kind=&from=&to=&cursor=&limit=
// 权限：工作区活跃成员；owner/admin 可查本工作区全部，普通成员强制只看本人（user_id=me）。
func (s *Server) handleAgentWindowAuditList(w http.ResponseWriter, r *http.Request) error {
	id, role, err := s.windowGovernanceMember(r.Context())
	if err != nil {
		return err
	}
	canManage := windowGovernanceCanManage(id, role)
	filter := windowAuditFilter{
		WorkspaceID: id.WorkspaceID,
		Kind:        strings.TrimSpace(r.URL.Query().Get("kind")),
	}
	if !canManage {
		userID := id.UserID
		filter.UserID = &userID
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("window_id")); raw != "" {
		wid, err := uuid.Parse(raw)
		if err != nil || wid == uuid.Nil {
			return apiErr(400, "window_params_invalid", "window_id 必须是合法 UUID")
		}
		filter.WindowID = &wid
	}
	if filter.Kind != "" && !windowAuditKindValid(filter.Kind) {
		return apiErr(400, "window_params_invalid", "未知的审计事件类型")
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("from")); raw != "" {
		t, err := parseWindowAuditTime(raw, s.loc, false)
		if err != nil {
			return apiErr(400, "window_params_invalid", "from 时间格式不正确")
		}
		filter.From = t
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("to")); raw != "" {
		t, err := parseWindowAuditTime(raw, s.loc, true)
		if err != nil {
			return apiErr(400, "window_params_invalid", "to 时间格式不正确")
		}
		filter.To = t
	}
	if filter.From != nil && filter.To != nil && filter.From.After(*filter.To) {
		return apiErr(400, "window_params_invalid", "开始时间不能晚于结束时间")
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("cursor")); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n <= 0 {
			return apiErr(400, "window_params_invalid", "cursor 参数不正确")
		}
		filter.Cursor = &n
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n <= 0 {
			return apiErr(400, "window_params_invalid", "limit 参数不正确")
		}
		if n > windowAuditMaxLimit {
			n = windowAuditMaxLimit
		}
		filter.Limit = n
	}

	items, nextCursor, err := s.listWindowAudits(r.Context(), filter)
	if err != nil {
		return err
	}
	if items == nil {
		items = []windowAuditEventDTO{}
	}
	resp := map[string]any{"items": items}
	if nextCursor != "" {
		resp["cursor"] = nextCursor
	}
	return ok(w, resp)
}
