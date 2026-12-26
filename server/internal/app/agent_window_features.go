// BW-41（docs/51 §4.41；规格 docs/50 §5.6/§6.1/§6.4/§6.5/§14.1）：
// AI 浏览器五项工作区开关（fail-closed）、只读/管理投影与切换端点。
//
// 五个 flag（全部默认关）：
//   - agent_window_browser_enabled   窗口层总闸
//   - agent_window_batch_approve     开关 A（显式清单批准 / 15 分钟会话信任）
//   - agent_window_external_publish  开关 B（浏览器窗口最终发布/提交/发送）
//   - agent_browser_mcp_gateway      对外 MCP 网关
//   - agent_window_cdp_expose        受控 CDP 暴露
//
// 读取规则（docs/50 §5.6/§14.1）：
//
//	agentFeatureEnabled = env allowlist 含 name AND DB 行 enabled=true；
//	env 未含 / DB 无行 / 查询超时 / DB 错 / 表不可用 → 一律 false（并返回 err 供调用方记录）。
//	不缓存跨请求结果；每个门控点实时读，关闭立即生效。
//
// 边界：本文件只实现 handler 与 helper，不注册路由（BW-52 统一接线）；不改桌面 proof 白名单。
package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	// 五个工作区智能体安全开关（与 shared/browser-window.ts WindowFeatureKey、00165 CHECK 完全一致）。
	WindowFeatureBrowserEnabled  = "agent_window_browser_enabled"
	WindowFeatureBatchApprove    = "agent_window_batch_approve"
	WindowFeatureExternalPublish = "agent_window_external_publish"
	WindowFeatureMcpGateway      = "agent_browser_mcp_gateway"
	WindowFeatureCdpExpose       = "agent_window_cdp_expose"

	// windowFeatureQueryTimeout 是开关读取的单请求超时；超时按关闭处理（fail-closed）。
	windowFeatureQueryTimeout = 2 * time.Second
)

var windowFeatureNames = []string{
	WindowFeatureBrowserEnabled,
	WindowFeatureBatchApprove,
	WindowFeatureExternalPublish,
	WindowFeatureMcpGateway,
	WindowFeatureCdpExpose,
}

var windowFeatureNameSet = func() map[string]bool {
	m := make(map[string]bool, len(windowFeatureNames))
	for _, name := range windowFeatureNames {
		m[name] = true
	}
	return m
}()

var (
	errWindowFeatureRoleForbidden = apiErr(403, "window_role_forbidden", "仅工作区所有者或管理员可切换智能体安全开关")
	errWindowFeatureUnknown       = apiErr(404, "window_feature_not_found", "未知的窗口能力开关")
	errWindowFeatureDisabled      = apiErr(403, "window_feature_disabled", "该窗口能力尚未开启")
	errWindowFeatureScheduledPub  = apiErr(403, "external_publish_scheduled_forbidden", "定时与后台任务不允许执行外部发布")
)

// WindowFeatureNames 返回五个开关名的副本（顺序与 shared WindowFeatureKey 一致）。
func WindowFeatureNames() []string {
	out := make([]string, len(windowFeatureNames))
	copy(out, windowFeatureNames)
	return out
}

// WindowFeatureValid 判定开关名是否在五开关白名单内；未知名字一律不接受。
func WindowFeatureValid(name string) bool { return windowFeatureNameSet[name] }

// ---- env allowlist（进程内按 raw 值缓存；env 未配置/关闭时为空） ----

type windowFeatureEnvCacheEntry struct {
	mu    sync.Mutex
	raw   string
	allow map[string]bool
	ready bool
}

var windowFeatureEnvCache windowFeatureEnvCacheEntry

// windowFeatureEnvAllowlist 解析 OPS_AGENT_WORKBENCH_FEATURES，只保留五个窗口开关名。
// 返回 allow 的副本与 envBlocked（五个开关一个都不在 env allowlist 内 = true）。
// 缓存按原始 env 字符串区分：生产环境进程内不变；单测 t.Setenv 修改后可重新解析。
func windowFeatureEnvAllowlist() (map[string]bool, bool) {
	raw := strings.TrimSpace(os.Getenv(agentWorkbenchFeatureEnv))
	windowFeatureEnvCache.mu.Lock()
	defer windowFeatureEnvCache.mu.Unlock()
	if windowFeatureEnvCache.ready && windowFeatureEnvCache.raw == raw {
		return copyWindowFeatureMap(windowFeatureEnvCache.allow), len(windowFeatureEnvCache.allow) == 0
	}
	allow := make(map[string]bool, len(windowFeatureNames))
	lower := strings.ToLower(raw)
	if raw != "" && lower != "0" && lower != "false" && lower != "off" {
		for _, part := range strings.Split(raw, ",") {
			name := strings.TrimSpace(part)
			if WindowFeatureValid(name) {
				allow[name] = true
			}
		}
	}
	windowFeatureEnvCache.raw = raw
	windowFeatureEnvCache.allow = allow
	windowFeatureEnvCache.ready = true
	return copyWindowFeatureMap(allow), len(allow) == 0
}

func copyWindowFeatureMap(in map[string]bool) map[string]bool {
	out := make(map[string]bool, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func emptyWindowFeatureMap() map[string]bool {
	out := make(map[string]bool, len(windowFeatureNames))
	for _, name := range windowFeatureNames {
		out[name] = false
	}
	return out
}

// ---- 开关读取（fail-closed） ----

// agentFeatureEnabled 读取单个窗口开关的最终生效值：env allowlist 含 name AND DB enabled=true。
// 任一条件不满足、无行、超时或 DB 错误都返回 false；错误同时返回给调用方记录。
// 缓存跨请求结果：每次调用实时查询，关闭立即生效。
func (s *Server) agentFeatureEnabled(ctx context.Context, workspaceID uuid.UUID, name string) (bool, error) {
	if !WindowFeatureValid(name) {
		return false, fmt.Errorf("unknown window feature: %s", name)
	}
	if s == nil || s.db == nil {
		return false, errors.New("window_feature_db_unavailable")
	}
	if workspaceID == uuid.Nil {
		return false, errors.New("window_feature_workspace_required")
	}
	allow, _ := windowFeatureEnvAllowlist()
	if !allow[name] {
		// env 未放行：直接 fail-closed，无需也不应读 DB。
		return false, nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	qctx, cancel := context.WithTimeout(ctx, windowFeatureQueryTimeout)
	defer cancel()
	var enabled bool
	err := s.db.QueryRow(qctx,
		`SELECT enabled FROM agent_window_feature WHERE workspace_id=$1 AND feature=$2`,
		workspaceID, name).Scan(&enabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return enabled, nil
}

// windowFeaturesForWorkspace 汇总五个开关的最终生效值（一次 DB 查询 + env allowlist）。
// 任何读取失败都让调用方拿到全 false + err（fail-closed 投影）。
func (s *Server) windowFeaturesForWorkspace(ctx context.Context, workspaceID uuid.UUID) (map[string]bool, map[string]bool, bool, error) {
	states := emptyWindowFeatureMap()
	envAllow, envBlocked := windowFeatureEnvAllowlist()
	if workspaceID == uuid.Nil {
		return states, envAllow, envBlocked, errors.New("window_feature_workspace_required")
	}
	if envBlocked {
		// 五个开关都不在 env 白名单内；全部关，不查库。
		return states, envAllow, envBlocked, nil
	}
	if s == nil || s.db == nil {
		return states, envAllow, envBlocked, errors.New("window_feature_db_unavailable")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	qctx, cancel := context.WithTimeout(ctx, windowFeatureQueryTimeout)
	defer cancel()
	rows, err := s.db.Query(qctx,
		`SELECT feature, enabled FROM agent_window_feature
		  WHERE workspace_id=$1 AND feature = ANY($2)`,
		workspaceID, windowFeatureNames)
	if err != nil {
		return states, envAllow, envBlocked, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			name    string
			enabled bool
		)
		if err := rows.Scan(&name, &enabled); err != nil {
			return emptyWindowFeatureMap(), envAllow, envBlocked, err
		}
		if envAllow[name] && enabled {
			states[name] = true
		}
	}
	if err := rows.Err(); err != nil {
		return emptyWindowFeatureMap(), envAllow, envBlocked, err
	}
	return states, envAllow, envBlocked, nil
}

// requireWindowFeature 是所有窗口能力开启路径的统一门控：读取失败或未开启一律 403
// window_feature_disabled（不泄露内部原因）。BW-43..49 的执行链必须经此 helper 读取开关。
func (s *Server) requireWindowFeature(ctx context.Context, workspaceID uuid.UUID, name string) error {
	on, err := s.agentFeatureEnabled(ctx, workspaceID, name)
	if err != nil || !on {
		return errWindowFeatureDisabled
	}
	return nil
}

// windowRunOriginScheduled 判定 run 来源是否属于定时/例行/无人值守后台（docs/50 §14.3）。
func windowRunOriginScheduled(origin string) bool {
	switch strings.ToLower(strings.TrimSpace(origin)) {
	case "routine", "scheduled", "background":
		return true
	default:
		return false
	}
}

// requireWindowExternalPublish 是外部发布能力的统一门控：
//   - 定时/例行/后台来源永远拒绝（即使开关 B 开启也不进入确认流）；
//   - 其余来源要求开关 B 生效，否则 403 window_feature_disabled（由闸门转人工交接/逐张确认）。
func (s *Server) requireWindowExternalPublish(ctx context.Context, workspaceID uuid.UUID, runOrigin string) error {
	if windowRunOriginScheduled(runOrigin) {
		return errWindowFeatureScheduledPub
	}
	return s.requireWindowFeature(ctx, workspaceID, WindowFeatureExternalPublish)
}

// ---- 成员 / 角色校验（§6.5；不依赖未跟踪的其它工单文件） ----

// windowGovernanceMember 校验登录态 + 工作区活跃成员；越权/非成员统一 404。
// 系统管理员以 admin_override 进入工作区且无成员行时，按 admin 角色放行只读/管理投影。
func (s *Server) windowGovernanceMember(ctx context.Context) (*identity, string, error) {
	id := ident(ctx)
	if id == nil || id.UserID == uuid.Nil || id.WorkspaceID == uuid.Nil {
		return nil, "", errUnauthenticated
	}
	var role string
	err := s.db.QueryRow(ctx,
		`SELECT role FROM workspace_member
		  WHERE workspace_id=$1 AND user_id=$2 AND status='active'`,
		id.WorkspaceID, id.UserID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		if id.AdminOverride && id.SystemAdmin {
			return id, "admin", nil
		}
		return nil, "", apiErr(404, "not_found", "内容不存在或已删除")
	}
	if err != nil {
		return nil, "", err
	}
	return id, role, nil
}

// windowGovernanceCanManage 判定是否 owner/admin（可切换开关、可看工作区全部审计与最近审计）。
func windowGovernanceCanManage(id *identity, role string) bool {
	if role == "owner" || role == "admin" {
		return true
	}
	return id != nil && id.AdminOverride && id.SystemAdmin
}

// ---- HTTP handlers（不注册路由；BW-52 统一接线） ----

type windowFeatureUpdateInput struct {
	Enabled     *bool `json:"enabled"`
	Confirm     bool  `json:"confirm"`
	Acknowledge bool  `json:"acknowledge"`
}

// handleAgentWindowFeaturesList GET /agent/window-features
// 所有活跃成员可读投影（features 为最终生效值，env_blocked/env_allowlist 暴露两层开关状态）；
// 仅 owner/admin 额外拿到 role/can_manage 与最近 20 条本工作区审计（recent_audits）。
// 读取失败按全关闭渲染（200，不 500，不泄露错误细节），审计读取失败返回空表。
func (s *Server) handleAgentWindowFeaturesList(w http.ResponseWriter, r *http.Request) error {
	id, role, err := s.windowGovernanceMember(r.Context())
	if err != nil {
		return err
	}
	states, envAllow, envBlocked, readErr := s.windowFeaturesForWorkspace(r.Context(), id.WorkspaceID)
	if readErr != nil {
		slog.WarnContext(r.Context(), "读取窗口能力开关失败，按全关闭处理",
			"workspace_id", id.WorkspaceID, "err", readErr)
		states = emptyWindowFeatureMap()
	}
	canManage := windowGovernanceCanManage(id, role)
	resp := map[string]any{
		"features":      states,
		"env_blocked":   envBlocked,
		"env_allowlist": envAllow,
		"role":          role,
		"can_manage":    canManage,
	}
	if canManage {
		audits, aerr := s.recentWindowAudits(r.Context(), id.WorkspaceID, 20)
		if aerr != nil {
			slog.WarnContext(r.Context(), "读取最近窗口审计失败，返回空列表",
				"workspace_id", id.WorkspaceID, "err", aerr)
			audits = []windowAuditEventDTO{}
		}
		resp["recent_audits"] = audits
	}
	return ok(w, resp)
}

// handleAgentWindowFeatureUpdate PUT /agent/window-features/{feature}
// 权限：仅 owner/admin；body 必须显式 confirm:true 与 acknowledge:true；未知 flag 404。
// 成功切换写 agent_window_audit(kind=feature_toggle, detail={feature,enabled,prev}) 并入同一事务；
// 关闭开关 A 时同步撤销本工作区未撤销的会话信任（关闭立即生效）。返回新状态与生效值。
func (s *Server) handleAgentWindowFeatureUpdate(w http.ResponseWriter, r *http.Request) error {
	id, role, err := s.windowGovernanceMember(r.Context())
	if err != nil {
		return err
	}
	if !windowGovernanceCanManage(id, role) {
		return errWindowFeatureRoleForbidden
	}
	feature := strings.TrimSpace(chi.URLParam(r, "feature"))
	if feature == "" {
		// 兼容测试直调 handler 时只设置 URL.Path 的场景。
		const prefix = "/agent/window-features/"
		p := strings.TrimSuffix(r.URL.Path, "/")
		if idx := strings.LastIndex(p, prefix); idx >= 0 {
			feature = strings.TrimSpace(p[idx+len(prefix):])
		}
	}
	if !WindowFeatureValid(feature) {
		return errWindowFeatureUnknown
	}
	var in windowFeatureUpdateInput
	if err := decode(r, &in); err != nil {
		return apiErr(400, "window_params_invalid", "开关请求体格式不正确")
	}
	if in.Enabled == nil || !in.Confirm || !in.Acknowledge {
		return apiErr(400, "window_params_invalid", "切换开关必须提交 enabled、confirm:true 与 acknowledge:true")
	}
	enabled := *in.Enabled

	tx, err := s.db.Begin(r.Context())
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(r.Context()) }()

	var prev bool
	err = tx.QueryRow(r.Context(),
		`SELECT enabled FROM agent_window_feature
		  WHERE workspace_id=$1 AND feature=$2 FOR UPDATE`,
		id.WorkspaceID, feature).Scan(&prev)
	if errors.Is(err, pgx.ErrNoRows) {
		prev = false
	} else if err != nil {
		return err
	}

	var updatedAt time.Time
	if err := tx.QueryRow(r.Context(), `
		INSERT INTO agent_window_feature (workspace_id, feature, enabled, updated_by, updated_at)
		VALUES ($1,$2,$3,$4,now())
		ON CONFLICT (workspace_id, feature)
		DO UPDATE SET enabled=EXCLUDED.enabled, updated_by=EXCLUDED.updated_by, updated_at=now()
		RETURNING updated_at`,
		id.WorkspaceID, feature, enabled, id.UserID).Scan(&updatedAt); err != nil {
		return err
	}

	// 开关 A 关闭立即生效：未撤销的会话信任一并撤销，避免重新开启时旧信任复活。
	if feature == WindowFeatureBatchApprove && !enabled {
		if _, err := tx.Exec(r.Context(), `
			UPDATE agent_window_trust
			   SET revoked_at=now()
			 WHERE workspace_id=$1 AND revoked_at IS NULL`, id.WorkspaceID); err != nil {
			return err
		}
	}

	userID := id.UserID
	if err := s.writeWindowAudit(r.Context(), tx, windowAuditEntry{
		WorkspaceID: id.WorkspaceID,
		UserID:      &userID,
		Kind:        "feature_toggle",
		Detail: map[string]any{
			"feature": feature,
			"enabled": enabled,
			"prev":    prev,
		},
	}); err != nil {
		return err
	}
	if err := tx.Commit(r.Context()); err != nil {
		return err
	}

	envAllow, envBlocked := windowFeatureEnvAllowlist()
	return ok(w, map[string]any{
		"feature":     feature,
		"enabled":     enabled,
		"effective":   enabled && envAllow[feature],
		"env_allowed": envAllow[feature],
		"env_blocked": envBlocked,
		"prev":        prev,
		"updated_at":  updatedAt,
		"can_manage":  true,
	})
}
