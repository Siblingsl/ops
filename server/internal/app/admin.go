package app

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/secure"
)

func (s *Server) permanentAdminUsername() string {
	if s.cfg == nil || strings.TrimSpace(s.cfg.SystemAdminUser) == "" {
		return "skyeder"
	}
	return strings.TrimSpace(s.cfg.SystemAdminUser)
}

func (s *Server) isPermanentAdminUsername(username string) bool {
	return strings.EqualFold(strings.TrimSpace(username), s.permanentAdminUsername())
}

// EnsurePermanentAdmin creates or updates the fixed super-admin account (D-044).
// The password only ever comes from OPS_SYSTEM_ADMIN_PASSWORD; without it an existing
// admin keeps its current password and no new admin is created.
func (s *Server) EnsurePermanentAdmin(ctx context.Context) error {
	username := s.permanentAdminUsername()
	password := ""
	if s.cfg != nil {
		password = s.cfg.SystemAdminPassword
	}
	var id uuid.UUID
	err := s.db.QueryRow(ctx, `SELECT id FROM app_user WHERE lower(username)=lower($1)`, username).Scan(&id)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if password == "" {
		if errors.Is(err, pgx.ErrNoRows) {
			slog.Warn("未设置 OPS_SYSTEM_ADMIN_PASSWORD，跳过创建永久超级管理员", "username", username)
			return nil
		}
		_, err := s.db.Exec(ctx, `UPDATE app_user SET is_system_admin=true, disabled_at=NULL, updated_at=now() WHERE id=$1`, id)
		return err
	}
	if err := validPassword(password); err != nil {
		return fmt.Errorf("永久超管密码不符合规则：%w", err)
	}
	hash, herr := secure.HashPassword(password)
	if herr != nil {
		return herr
	}

	if errors.Is(err, pgx.ErrNoRows) {
		tx, err := s.db.Begin(ctx)
		if err != nil {
			return err
		}
		defer tx.Rollback(ctx)
		if err := tx.QueryRow(ctx,
			`INSERT INTO app_user (username, password_hash, is_system_admin) VALUES ($1,$2,true) RETURNING id`,
			username, hash).Scan(&id); err != nil {
			return err
		}
		wsName := fmt.Sprintf("%s 的工作区", username)
		var wsID uuid.UUID
		if err := tx.QueryRow(ctx,
			`INSERT INTO workspace (name, created_by_user_id) VALUES ($1,$2) RETURNING id`,
			wsName, id).Scan(&wsID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO workspace_member (workspace_id, user_id, role, status) VALUES ($1,$2,'owner','active')`,
			wsID, id); err != nil {
			return err
		}
		for _, sw := range baseSensitiveWords {
			if _, err := tx.Exec(ctx,
				`INSERT INTO sensitive_word (workspace_id, word, category, source) VALUES ($1,$2,$3,'base') ON CONFLICT DO NOTHING`,
				wsID, sw.word, sw.category); err != nil {
				return err
			}
		}
		if err := tx.Commit(ctx); err != nil {
			return err
		}
		// A6/A7：永久管理员建区同样补齐内置角色/模板，不依赖 dev 模式。
		s.seedWorkspaceBuiltins(ctx, wsID)
		if s.cfg != nil && s.cfg.Dev {
			_ = s.seedDevModelFor(ctx, wsID)
		}
		slog.Info("已创建永久超级管理员账号", "username", username)
		return nil
	}
	if _, err := s.db.Exec(ctx, `
		UPDATE app_user SET password_hash=$2, is_system_admin=true, disabled_at=NULL,
		  failed_logins=0, locked_until=NULL, updated_at=now()
		WHERE id=$1`, id, hash); err != nil {
		return err
	}
	return nil
}

func (s *Server) systemBool(ctx context.Context, key string, def bool) (bool, error) {
	var raw json.RawMessage
	err := s.db.QueryRow(ctx, `SELECT value FROM system_setting WHERE key=$1`, key).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return def, nil
	}
	if err != nil {
		// Table may not exist yet during early migrate edge cases.
		if strings.Contains(err.Error(), "system_setting") {
			return def, nil
		}
		return def, err
	}
	var v bool
	if err := json.Unmarshal(raw, &v); err != nil {
		return def, nil
	}
	return v, nil
}

func (s *Server) putSystemBool(ctx context.Context, key string, v bool) error {
	b, _ := json.Marshal(v)
	_, err := s.db.Exec(ctx, `
		INSERT INTO system_setting (key, value, updated_at) VALUES ($1,$2::jsonb,now())
		ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, key, b)
	return err
}

func (s *Server) adminListUsers(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	// 大数据量下不能对每个用户做两条相关子查询；先按 user_id 聚合再 LEFT JOIN。
	// 新注册用户排在最前，系统管理页默认展示最近用户，避免被历史测试/生产数据淹没。
	rows, err := s.db.Query(r.Context(), `
		SELECT u.id, u.username, u.is_system_admin, u.disabled_at, u.last_login_at, u.created_at, u.updated_at,
		       COALESCE(wm.active_workspaces, 0),
		       COALESCE(s.active_sessions, 0)
		FROM app_user u
		LEFT JOIN (
			SELECT user_id, count(*) AS active_workspaces
			FROM workspace_member
			WHERE status='active'
			GROUP BY user_id
		) wm ON wm.user_id=u.id
		LEFT JOIN (
			SELECT user_id, count(*) AS active_sessions
			FROM session
			WHERE expires_at > now()
			GROUP BY user_id
		) s ON s.user_id=u.id
		ORDER BY u.created_at DESC`)
	if err != nil {
		return err
	}
	defer rows.Close()
	type row struct {
		ID            uuid.UUID  `json:"id"`
		Username      string     `json:"username"`
		IsSystemAdmin bool       `json:"is_system_admin"`
		DisabledAt    *time.Time `json:"disabled_at"`
		LastLoginAt   *time.Time `json:"last_login_at"`
		CreatedAt     time.Time  `json:"created_at"`
		UpdatedAt     time.Time  `json:"updated_at"`
		Workspaces    int        `json:"workspace_count"`
		Sessions      int        `json:"session_count"`
	}
	list := []row{}
	for rows.Next() {
		var x row
		if err := rows.Scan(&x.ID, &x.Username, &x.IsSystemAdmin, &x.DisabledAt, &x.LastLoginAt, &x.CreatedAt, &x.UpdatedAt, &x.Workspaces, &x.Sessions); err != nil {
			return err
		}
		list = append(list, x)
	}
	return ok(w, list)
}

func (s *Server) adminPatchUser(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	// DV2-94：成员权限变更属于敏感操作，先要求近期密码再验证（复用 /auth/reauth）。
	if err := s.requireReauth(r.Context()); err != nil {
		return err
	}
	targetID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	var in struct {
		Disabled      *bool `json:"disabled"`
		IsSystemAdmin *bool `json:"is_system_admin"`
		// UpdatedAt 是管理员列表里该成员的版本标记；提供时做乐观锁，
		// 冲突返回 409。不提供时沿用旧调用方的直接覆盖语义（兼容）。
		UpdatedAt *time.Time `json:"updated_at"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Disabled == nil && in.IsSystemAdmin == nil {
		return validation("请指定要修改的字段")
	}
	var (
		username string
		paused   []agentRoutinePause
		stopRuns []uuid.UUID
	)
	err = s.withTx(r.Context(), func(tx pgx.Tx) error {
		var (
			isAdmin   bool
			disabled  *time.Time
			updatedAt time.Time
		)
		err := tx.QueryRow(r.Context(), `SELECT username, is_system_admin, disabled_at, updated_at FROM app_user WHERE id=$1 FOR UPDATE`, targetID).
			Scan(&username, &isAdmin, &disabled, &updatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		if in.UpdatedAt != nil && !in.UpdatedAt.Equal(updatedAt) {
			return apiErr(409, "version_conflict", "该成员状态已被他人修改，请刷新后重试")
		}
		if in.IsSystemAdmin != nil {
			if !*in.IsSystemAdmin && s.isPermanentAdminUsername(username) {
				return validation(fmt.Sprintf("账号 %s 是永久超级管理员，不能撤销", s.permanentAdminUsername()))
			}
			if !*in.IsSystemAdmin && isAdmin {
				var n int
				if err := tx.QueryRow(r.Context(), `SELECT count(*) FROM app_user WHERE is_system_admin AND id<>$1`, targetID).Scan(&n); err != nil {
					return err
				}
				if n == 0 {
					return validation("至少保留一名系统超级管理员")
				}
			}
			if _, err := tx.Exec(r.Context(), `UPDATE app_user SET is_system_admin=$2, updated_at=now() WHERE id=$1`,
				targetID, *in.IsSystemAdmin); err != nil {
				return err
			}
		}
		if in.Disabled != nil {
			if *in.Disabled {
				if s.isPermanentAdminUsername(username) {
					return validation(fmt.Sprintf("账号 %s 是永久超级管理员，不能禁用", s.permanentAdminUsername()))
				}
				if targetID == ident(r.Context()).UserID {
					return validation("不能禁用当前登录的超级管理员账号")
				}
				if _, err := tx.Exec(r.Context(), `UPDATE app_user SET disabled_at=now(), updated_at=now() WHERE id=$1`, targetID); err != nil {
					return err
				}
				if _, err := tx.Exec(r.Context(), `DELETE FROM session WHERE user_id=$1`, targetID); err != nil {
					return err
				}
				var err error
				paused, stopRuns, err = s.pauseAgentRoutinesForUserTx(r.Context(), tx, targetID)
				return err
			}
			if _, err := tx.Exec(r.Context(), `UPDATE app_user SET disabled_at=NULL, updated_at=now() WHERE id=$1`, targetID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, runID := range stopRuns {
		s.agentCancelRun(runID)
	}
	if in.Disabled != nil && *in.Disabled {
		s.notifyAgentRoutineUserPauses(r.Context(), paused, "system_user_disabled")
	}
	s.audit(r.Context(), "admin_user_update", "user", targetID.String(), "ok", map[string]any{
		"username": username, "disabled": in.Disabled, "is_system_admin": in.IsSystemAdmin, "updated_at": in.UpdatedAt,
	})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) adminResetPassword(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	targetID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	var in struct {
		Password string `json:"password"`
	}
	_ = decode(r, &in)
	pass := strings.TrimSpace(in.Password)
	if pass == "" {
		b := make([]byte, 12)
		if _, err := rand.Read(b); err != nil {
			return err
		}
		pass = hex.EncodeToString(b) // 24 hex chars
	}
	if err := validPassword(pass); err != nil {
		return err
	}
	var username string
	err = s.db.QueryRow(r.Context(), `SELECT username FROM app_user WHERE id=$1`, targetID).Scan(&username)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if _, err := ResetPassword(r.Context(), s, username, pass); err != nil {
		return err
	}
	s.audit(r.Context(), "admin_password_reset", "user", targetID.String(), "ok", map[string]any{"username": username})
	return ok(w, map[string]any{"ok": true, "username": username, "temporary_password": pass})
}

func (s *Server) adminRevokeSessions(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	targetID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	tag, err := s.db.Exec(r.Context(), `DELETE FROM session WHERE user_id=$1`, targetID)
	if err != nil {
		return err
	}
	s.audit(r.Context(), "admin_revoke_sessions", "user", targetID.String(), "ok", map[string]any{"deleted": tag.RowsAffected()})
	return ok(w, map[string]any{"ok": true, "deleted": tag.RowsAffected()})
}

func (s *Server) adminListWorkspaces(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	// 与用户列表同口径：先聚合再 JOIN，避免工作区数量增长后每行两条相关子查询。
	// 最近创建的工作区排在最前，页面默认先展示最近一批。
	rows, err := s.db.Query(r.Context(), `
		SELECT w.id, w.name, w.created_at, u.username,
		       COALESCE(wm.active_members, 0),
		       COALESCE(a.platform_accounts, 0)
		FROM workspace w
		LEFT JOIN app_user u ON u.id = w.created_by_user_id
		LEFT JOIN (
			SELECT workspace_id, count(*) AS active_members
			FROM workspace_member
			WHERE status='active'
			GROUP BY workspace_id
		) wm ON wm.workspace_id=w.id
		LEFT JOIN (
			SELECT workspace_id, count(*) AS platform_accounts
			FROM platform_account
			GROUP BY workspace_id
		) a ON a.workspace_id=w.id
		ORDER BY w.created_at DESC`)
	if err != nil {
		return err
	}
	defer rows.Close()
	type row struct {
		ID           uuid.UUID `json:"id"`
		Name         string    `json:"name"`
		CreatedAt    time.Time `json:"created_at"`
		CreatedBy    *string   `json:"created_by"`
		MemberCount  int       `json:"member_count"`
		AccountCount int       `json:"account_count"`
	}
	list := []row{}
	for rows.Next() {
		var x row
		if err := rows.Scan(&x.ID, &x.Name, &x.CreatedAt, &x.CreatedBy, &x.MemberCount, &x.AccountCount); err != nil {
			return err
		}
		list = append(list, x)
	}
	return ok(w, list)
}

func (s *Server) adminEnterWorkspace(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	wsID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	var name string
	err = s.db.QueryRow(r.Context(), `SELECT name FROM workspace WHERE id=$1`, wsID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	id := ident(r.Context())
	if _, err := s.db.Exec(r.Context(),
		`UPDATE session SET current_workspace_id=$2, admin_override=true WHERE id=$1`,
		id.SessionID, wsID); err != nil {
		return err
	}
	s.audit(r.Context(), "admin_workspace_enter", "workspace", wsID.String(), "ok", map[string]any{"name": name})
	return ok(w, map[string]any{"ok": true, "workspace_id": wsID, "name": name, "admin_override": true})
}

func (s *Server) adminExitWorkspace(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	id := ident(r.Context())
	wsID, err := s.pickWorkspace(r.Context(), id.UserID)
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(r.Context(),
		`UPDATE session SET current_workspace_id=$2, admin_override=false WHERE id=$1`,
		id.SessionID, wsID); err != nil {
		return err
	}
	s.audit(r.Context(), "admin_workspace_exit", "workspace", wsID.String(), "ok", nil)
	return ok(w, map[string]any{"ok": true, "workspace_id": wsID, "admin_override": false})
}

func (s *Server) adminAuditLogs(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	return s.auditLogs(w, r)
}

func (s *Server) adminUsage(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	q := r.URL.Query()
	to := s.today().AddDate(0, 0, 1)
	from := to.AddDate(0, 0, -30)
	if v, err := time.ParseInLocation("2006-01-02", q.Get("from"), s.loc); err == nil {
		from = v
	}
	if v, err := time.ParseInLocation("2006-01-02", q.Get("to"), s.loc); err == nil {
		to = v.AddDate(0, 0, 1)
	}
	groups := map[string]string{
		"day":       `to_char(c.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`,
		"task":      `c.task_type`,
		"model":     `c.provider || ' / ' || c.model`,
		"workspace": `coalesce(w.name, '（无工作区）')`,
		"account":   `coalesce(a.name, '（无账号）')`,
	}
	g := q.Get("group_by")
	expr, okG := groups[g]
	if !okG {
		g, expr = "day", groups["day"]
	}
	rows, err := s.db.Query(r.Context(), `SELECT `+expr+` AS k, count(*), coalesce(sum(c.prompt_tokens),0), coalesce(sum(c.completion_tokens),0),
		count(*) FILTER (WHERE c.status<>'ok')
		FROM ai_call c
		LEFT JOIN platform_account a ON a.id=c.account_id
		LEFT JOIN workspace w ON w.id=a.workspace_id
		WHERE c.created_at >= $1 AND c.created_at < $2 GROUP BY k ORDER BY k`, from, to)
	if err != nil {
		return err
	}
	defer rows.Close()
	type Row struct {
		Key              string `json:"key"`
		Calls            int    `json:"calls"`
		PromptTokens     int    `json:"prompt_tokens"`
		CompletionTokens int    `json:"completion_tokens"`
		Failed           int    `json:"failed"`
	}
	list := []Row{}
	total := Row{Key: "合计"}
	for rows.Next() {
		var x Row
		if err := rows.Scan(&x.Key, &x.Calls, &x.PromptTokens, &x.CompletionTokens, &x.Failed); err != nil {
			return err
		}
		total.Calls += x.Calls
		total.PromptTokens += x.PromptTokens
		total.CompletionTokens += x.CompletionTokens
		total.Failed += x.Failed
		list = append(list, x)
	}
	return ok(w, map[string]any{
		"group_by": g,
		"from":     from.Format("2006-01-02"),
		"to":       to.AddDate(0, 0, -1).Format("2006-01-02"),
		"rows":     list,
		"total":    total,
	})
}

func (s *Server) adminGetSystemSettings(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	ctx := r.Context()
	reg, err := s.systemBool(ctx, "registration_open", true)
	if err != nil {
		return err
	}
	maint, err := s.systemBool(ctx, "maintenance_mode", false)
	if err != nil {
		return err
	}
	killed, err := s.systemBool(ctx, platformKillSwitchKey, false)
	if err != nil {
		return err
	}
	features, err := s.adminPlatformFeatureFlags(ctx)
	if err != nil {
		return err
	}
	desktopAI, err := s.systemBool(ctx, desktopAIEnabledKey, false)
	if err != nil {
		return err
	}
	autoAdopt, err := s.systemBool(ctx, desktopPlatformAutoAdoptKey, false)
	if err != nil {
		return err
	}
	agentFeatures := s.agentWorkbenchFeatures(ctx)
	return ok(w, map[string]any{
		"registration_open": reg, "maintenance_mode": maint,
		"platform_kill_switch":                    killed,
		"platform_features":                       features,
		"desktop_ai_enabled":                      desktopAI,
		"desktop_ai_env_blocked":                  envExplicitFalse("OPS_DESKTOP_AI_ENABLED"),
		"desktop_platform_auto_adopt":             autoAdopt,
		"desktop_platform_auto_adopt_env_blocked": envExplicitFalse("OPS_DESKTOP_PLATFORM_AUTO_ADOPT"),
		"platform_process_env_blocked":            envExplicitFalse("OPS_DESKTOP_PLATFORM_ENABLED"),
		"agent_features":                          agentFeatures,
		"agent_features_env_blocked":              agentEnvEmergencyOff(),
	})
}

// platformFeatureKey 是每平台同步能力开关的 system_setting 键，与
// platformSyncFeaturePlatforms 的读取键一致：服务端未开启的平台在
// 准入与调度两处都会按“尚未通过验收并启用”拒绝。
func platformFeatureKey(feature, platform string) string {
	return "platform_" + feature + "." + platform + ".enabled"
}

func (s *Server) adminPlatformFeatureFlags(ctx context.Context) (map[string]map[string]bool, error) {
	flags := map[string]map[string]bool{}
	for _, feature := range []string{"account_sync", "metrics_refresh"} {
		perPlatform := map[string]bool{}
		for _, platform := range []string{"xhs", "wechat_mp"} {
			enabled, err := s.systemBool(ctx, platformFeatureKey(feature, platform), false)
			if err != nil {
				return nil, err
			}
			perPlatform[platform] = enabled
		}
		flags[feature] = perPlatform
	}
	return flags, nil
}

func (s *Server) adminPutSystemSettings(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	var in struct {
		RegistrationOpen         *bool `json:"registration_open"`
		MaintenanceMode          *bool `json:"maintenance_mode"`
		PlatformKillSwitch       *bool `json:"platform_kill_switch"`
		DesktopAIEnabled         *bool `json:"desktop_ai_enabled"`
		DesktopPlatformAutoAdopt *bool `json:"desktop_platform_auto_adopt"`
		PlatformFeature          *struct {
			Feature  string `json:"feature"`
			Platform string `json:"platform"`
			Enabled  bool   `json:"enabled"`
		} `json:"platform_feature"`
		AgentFeature *struct {
			Name    string `json:"name"`
			Enabled bool   `json:"enabled"`
		} `json:"agent_feature"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.RegistrationOpen == nil && in.MaintenanceMode == nil && in.PlatformKillSwitch == nil && in.PlatformFeature == nil &&
		in.DesktopAIEnabled == nil && in.DesktopPlatformAutoAdopt == nil && in.AgentFeature == nil {
		return validation("请指定要修改的开关")
	}
	if in.PlatformFeature != nil {
		// 每平台同步能力开关（20 文档 §21.15）：一次只改一个 feature×platform，
		// 避免出现“一键全开”这类批量入口。开关不代替真实账号验收。
		feature, platform := in.PlatformFeature.Feature, in.PlatformFeature.Platform
		if feature != "account_sync" && feature != "metrics_refresh" {
			return validation("平台能力只能是 account_sync 或 metrics_refresh")
		}
		if platform != "xhs" && platform != "wechat_mp" {
			return validation("平台只能是 xhs 或 wechat_mp")
		}
		if err := s.putSystemBool(r.Context(), platformFeatureKey(feature, platform), in.PlatformFeature.Enabled); err != nil {
			return err
		}
		s.audit(r.Context(), "platform_feature_switch", "system_setting", platformFeatureKey(feature, platform), "ok",
			map[string]any{"feature": feature, "platform": platform, "enabled": in.PlatformFeature.Enabled})
	}
	if in.AgentFeature != nil {
		name := strings.TrimSpace(in.AgentFeature.Name)
		known := false
		for _, n := range agentWorkbenchFeatureNames {
			if n == name {
				known = true
				break
			}
		}
		if !known {
			return validation("未知的智能体工作台特性")
		}
		if err := s.putSystemBool(r.Context(), agentFeatureKey(name), in.AgentFeature.Enabled); err != nil {
			return err
		}
		s.audit(r.Context(), "agent_feature_switch", "system_setting", agentFeatureKey(name), "ok",
			map[string]any{"feature": name, "enabled": in.AgentFeature.Enabled})
	}
	if in.PlatformKillSwitch != nil {
		// 平台采集总开关（§17.3）：关闭后立即停止领取与提交，不需要重启进程。
		if err := s.putSystemBool(r.Context(), platformKillSwitchKey, *in.PlatformKillSwitch); err != nil {
			return err
		}
		s.audit(r.Context(), "platform_kill_switch", "system_setting", platformKillSwitchKey, "ok",
			map[string]any{"kill_switch": *in.PlatformKillSwitch})
	}
	if in.DesktopAIEnabled != nil {
		if err := s.putSystemBool(r.Context(), desktopAIEnabledKey, *in.DesktopAIEnabled); err != nil {
			return err
		}
		s.audit(r.Context(), "desktop_ai_switch", "system_setting", desktopAIEnabledKey, "ok",
			map[string]any{"enabled": *in.DesktopAIEnabled})
	}
	if in.DesktopPlatformAutoAdopt != nil {
		if err := s.putSystemBool(r.Context(), desktopPlatformAutoAdoptKey, *in.DesktopPlatformAutoAdopt); err != nil {
			return err
		}
		s.audit(r.Context(), "desktop_platform_auto_adopt_switch", "system_setting", desktopPlatformAutoAdoptKey, "ok",
			map[string]any{"enabled": *in.DesktopPlatformAutoAdopt})
	}
	if in.RegistrationOpen != nil {
		if err := s.putSystemBool(r.Context(), "registration_open", *in.RegistrationOpen); err != nil {
			return err
		}
	}
	if in.MaintenanceMode != nil {
		if err := s.putSystemBool(r.Context(), "maintenance_mode", *in.MaintenanceMode); err != nil {
			return err
		}
	}
	s.audit(r.Context(), "admin_system_settings", "system", "", "ok", map[string]any{
		"registration_open": in.RegistrationOpen, "maintenance_mode": in.MaintenanceMode,
		"platform_feature": in.PlatformFeature, "agent_feature": in.AgentFeature,
		"desktop_ai_enabled": in.DesktopAIEnabled, "desktop_platform_auto_adopt": in.DesktopPlatformAutoAdopt,
	})
	return s.adminGetSystemSettings(w, r)
}

// SetSystemAdmin is used by CLI grant-admin / revoke-admin.
func SetSystemAdmin(ctx context.Context, s *Server, username string, admin bool) (string, error) {
	username = strings.TrimSpace(username)
	if username == "" {
		return "", errors.New("请指定用户名")
	}
	var id uuid.UUID
	err := s.db.QueryRow(ctx, `SELECT id FROM app_user WHERE username=$1`, username).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", fmt.Errorf("用户 %s 不存在", username)
	}
	if err != nil {
		return "", err
	}
	if !admin {
		if s.isPermanentAdminUsername(username) {
			return "", fmt.Errorf("账号 %s 是永久超级管理员，不能撤销", s.permanentAdminUsername())
		}
		var n int
		if err := s.db.QueryRow(ctx, `SELECT count(*) FROM app_user WHERE is_system_admin AND id<>$1`, id).Scan(&n); err != nil {
			return "", err
		}
		if n == 0 {
			return "", errors.New("至少保留一名系统超级管理员")
		}
	}
	if _, err := s.db.Exec(ctx, `UPDATE app_user SET is_system_admin=$2, updated_at=now() WHERE id=$1`, id, admin); err != nil {
		return "", err
	}
	return username, nil
}

// adminListPlatformBreakers 列出适配器版本熔断记录（超管诊断用）。
// query `open=1` 只看当前未恢复的记录。
func (s *Server) adminListPlatformBreakers(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	list, err := s.listAdapterBreakers(r.Context(), r.URL.Query().Get("open") == "1")
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	return ok(w, map[string]any{"breakers": list})
}

// adminResolvePlatformBreaker 恢复一次熔断（§12）。必须带更高的 mapping_version，
// 且会写审计；恢复后不自动重开被停掉的自动采集。
func (s *Server) adminResolvePlatformBreaker(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSystemAdmin(r.Context()); err != nil {
		return err
	}
	id, err := pathID(r, "id")
	if err != nil {
		return err
	}
	var in struct {
		MappingVersion int    `json:"mapping_version"`
		Note           string `json:"note"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.MappingVersion <= 0 {
		return validation("必须给出已发布的新 mapping_version")
	}
	out, err := s.resolveAdapterBreaker(r.Context(), id, in.MappingVersion, in.Note)
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	return ok(w, out)
}
