package app

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/secure"
)

type desktopDeviceInfo struct {
	ID         uuid.UUID  `json:"id"`
	Name       string     `json:"name"`
	Platform   string     `json:"platform"`
	Version    string     `json:"version"`
	CreatedAt  time.Time  `json:"created_at"`
	LastSeenAt *time.Time `json:"last_seen_at"`
	RevokedAt  *time.Time `json:"revoked_at"`
}

type desktopPolicy struct {
	WorkspaceID           uuid.UUID `json:"workspace_id"`
	Enabled               bool      `json:"enabled"`
	AllowMemberEndpoints  bool      `json:"allow_member_endpoints"`
	AuthorizationRevision int64     `json:"authorization_revision"`
}

// platformCollectionPolicy 是工作区级平台采集策略（20 文档 §8.2）。它与 desktop_ai_policy
// 分开存储、分开递增授权版本：关闭平台采集不影响桌面 AI，反之亦然。
type platformCollectionPolicy struct {
	WorkspaceID            uuid.UUID `json:"workspace_id"`
	Enabled                bool      `json:"enabled"`
	AllowMemberConnections bool      `json:"allow_member_connections"`
	AuthorizationRevision  int64     `json:"authorization_revision"`
	DailyRunLimit          int       `json:"daily_run_limit"`
	DailyWorkLimit         int       `json:"daily_work_limit"`
}

const (
	platformDefaultDailyRunLimit  = 3
	platformDefaultDailyWorkLimit = 60
)

func (s *Server) desktopCapabilities(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "no-store")
	accountSyncPlatforms := s.platformSyncFeaturePlatforms(r.Context(), "account_sync")
	metricsRefreshPlatforms := s.platformSyncFeaturePlatforms(r.Context(), "metrics_refresh")
	platformEnabled, disabledReason, disabledHint := s.platformCollectionGlobalStatus(r.Context())
	// 独立的平台采集能力。旧服务器没有该字段时客户端按“不支持”处理，
	// 不尝试调用任何 `/desktop/platform/*` 端点（20 文档 §11.1）。
	platformCollection := map[string]any{
		"protocol_version":  desktopPlatformProtocolVersion,
		"protocol_versions": []int{desktopPlatformProtocolVersion, desktopPlatformProtocolV2},
		"enabled":           platformEnabled,
		"platforms":         []string{"wechat_mp", "xhs", "toutiao", "bilibili", "wechat_channels"},
		"purpose":           desktopPlatformRegisterPurpose,
		"operations":        platformOperations,
		"limits": map[string]int{
			"challenge_per_minute":   desktopPlatformChallengePerMin,
			"request_bytes":          desktopPlatformRequestBytes,
			"results_bytes":          desktopPlatformResultsBytes,
			"v1_results_bytes":       desktopPlatformV1ResultsBytes,
			"v2_content_bytes":       1 << 20,
			"v2_account_batch_bytes": 512 << 10,
			"v2_catalog_batch_bytes": 512 << 10,
			"v2_content_batch_bytes": 2 << 20,
		},
		"v2": map[string]any{
			"protocol_version":          desktopPlatformProtocolV2,
			"enabled":                   len(accountSyncPlatforms) > 0 || len(metricsRefreshPlatforms) > 0,
			"operations":                []string{"platform.account.sync.request", "platform.metrics.refresh.request", "platform.sync.operation.resume"},
			"task_kinds":                []string{"account_sync", "content", "collect"},
			"result_types":              []string{"account_snapshot", "work_catalog", "work_content", "metrics", "control"},
			"account_sync_platforms":    accountSyncPlatforms,
			"metrics_refresh_platforms": metricsRefreshPlatforms,
			// 能力必须由连接自己的核验快照决定；全局接口不能把未核验项预报为可用。
			"platform_capabilities": map[string]any{
				"xhs":             map[string]string{"profile": "unknown", "catalog": "unknown", "content": "unknown", "metrics": "unknown"},
				"wechat_mp":       map[string]string{"profile": "unknown", "catalog": "unknown", "content": "unknown", "metrics": "unknown"},
				"toutiao":         map[string]string{"profile": "unknown", "catalog": "unknown", "content": "unknown", "metrics": "unknown"},
				"bilibili":        map[string]string{"profile": "unknown", "catalog": "unknown", "content": "unknown", "metrics": "unknown"},
				"wechat_channels": map[string]string{"profile": "unknown", "catalog": "unknown", "content": "unknown", "metrics": "unknown"},
			},
			"limits": map[string]int{"account_batch_rows": 25, "content_batch_rows": 10, "metrics_batch_bytes": 512 << 10,
				"account_batch_bytes": 512 << 10, "catalog_batch_bytes": 512 << 10, "content_batch_bytes": 2 << 20, "run_rows": 100, "content_run_bytes": 8 << 20,
				"content_item_bytes": 1 << 20, "max_media_refs": 200, "max_topics": 100, "max_tags": 100, "max_url_bytes": 8 << 10, "max_json_depth": 16},
		},
		"account_sync_platforms":    accountSyncPlatforms,
		"metrics_refresh_platforms": metricsRefreshPlatforms,
	}
	// OPT-U06：仅在关闭时补充原因与可读提示；开启时省略这两个键，保持既有响应形状不变。
	if !platformEnabled {
		platformCollection["disabled_reason"] = disabledReason
		platformCollection["disabled_hint"] = disabledHint
	}
	return ok(w, map[string]any{
		"protocol_version":       desktopProtocolVersion,
		"minimum_client_version": "1.0.0",
		"platforms":              []string{"windows-x64"},
		"limits": map[string]int{
			"chunk_bytes":        desktopChunkBytes,
			"max_request_bytes":  desktopMaxModelRequest,
			"max_response_bytes": desktopMaxModelResponse,
		},
		"platform_collection": platformCollection,
	})
}

// OPT-E02（docs/43 §5）：桌面端轻量版本更新提示。这里只提供只读版本元数据，
// 不触发任何下载或安装动作；下载链接在服务端出口清洗，主进程打开前还会再校验一次。
const desktopReleaseNotesMaxRunes = 2000

// desktopSemver 是只用于版本比较的三段式语义版本（不含 build metadata）。
// 单独实现而不是复用 golang.org/x/mod/semver：后者要求完整 SemVer 语法且对
// 前导 v 与预发布比较的口径不同，客户端（TypeScript）需要与本接口逐位一致。
type desktopSemver struct {
	major, minor, patch int
	prerelease          []string
}

func (v desktopSemver) String() string {
	out := strconv.Itoa(v.major) + "." + strconv.Itoa(v.minor) + "." + strconv.Itoa(v.patch)
	if len(v.prerelease) > 0 {
		out += "-" + strings.Join(v.prerelease, ".")
	}
	return out
}

func isDesktopSemverIdent(raw string) bool {
	if raw == "" || len(raw) > 32 {
		return false
	}
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '-' {
			continue
		}
		return false
	}
	return true
}

func isDesktopSemverNumber(raw string) bool {
	if raw == "" || len(raw) > 9 {
		return false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return false
		}
	}
	return true
}

// parseDesktopSemver 接受可选前导 v/V、严格的 major.minor.patch 与可选 -prerelease；
// `+build` 元数据被忽略。无法解析时返回 ok=false，调用方必须按“未配置”降级。
func parseDesktopSemver(raw string) (desktopSemver, bool) {
	var v desktopSemver
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 128 {
		return v, false
	}
	if s[0] == 'v' || s[0] == 'V' {
		s = s[1:]
	}
	if s == "" || len(s) > 128 {
		return v, false
	}
	if i := strings.IndexByte(s, '+'); i >= 0 {
		build := s[i+1:]
		if build == "" {
			return v, false
		}
		for _, part := range strings.Split(build, ".") {
			if !isDesktopSemverIdent(part) {
				return v, false
			}
		}
		s = s[:i]
	}
	if i := strings.IndexByte(s, '-'); i >= 0 {
		pre := s[i+1:]
		if pre == "" {
			return v, false
		}
		for _, part := range strings.Split(pre, ".") {
			if !isDesktopSemverIdent(part) {
				return v, false
			}
		}
		v.prerelease = strings.Split(pre, ".")
		s = s[:i]
	}
	parts := strings.Split(s, ".")
	if len(parts) != 3 {
		return v, false
	}
	for i, part := range parts {
		if !isDesktopSemverNumber(part) {
			return v, false
		}
		n, err := strconv.Atoi(part)
		if err != nil {
			return v, false
		}
		switch i {
		case 0:
			v.major = n
		case 1:
			v.minor = n
		case 2:
			v.patch = n
		}
	}
	return v, true
}

// compareDesktopSemver 返回 -1 / 0 / 1。数字段按数值比较（0.10.0 > 0.2.0）；
// 同三段时正式版大于预发布版；双预发布逐段比较，纯数字段小于字母段。
func compareDesktopSemver(a, b desktopSemver) int {
	if a.major != b.major {
		if a.major < b.major {
			return -1
		}
		return 1
	}
	if a.minor != b.minor {
		if a.minor < b.minor {
			return -1
		}
		return 1
	}
	if a.patch != b.patch {
		if a.patch < b.patch {
			return -1
		}
		return 1
	}
	if len(a.prerelease) == 0 && len(b.prerelease) == 0 {
		return 0
	}
	if len(a.prerelease) == 0 {
		return 1
	}
	if len(b.prerelease) == 0 {
		return -1
	}
	for i := 0; i < len(a.prerelease) && i < len(b.prerelease); i++ {
		an, aErr := strconv.Atoi(a.prerelease[i])
		bn, bErr := strconv.Atoi(b.prerelease[i])
		aNum, bNum := aErr == nil, bErr == nil
		switch {
		case aNum && bNum:
			if an != bn {
				if an < bn {
					return -1
				}
				return 1
			}
		case aNum:
			return -1
		case bNum:
			return 1
		default:
			if c := strings.Compare(a.prerelease[i], b.prerelease[i]); c != 0 {
				if c < 0 {
					return -1
				}
				return 1
			}
		}
	}
	if len(a.prerelease) < len(b.prerelease) {
		return -1
	}
	if len(a.prerelease) > len(b.prerelease) {
		return 1
	}
	return 0
}

// desktopReservedHostNets 覆盖 IsGlobalUnicast 仍为 true 的保留/文档网段，
// 避免把「公网可解析但实际不可路由」的地址当成合法下载源。
var desktopReservedHostNets = func() []*net.IPNet {
	var out []*net.IPNet
	for _, cidr := range []string{
		"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24",
		"198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4",
		"2001:db8::/32",
	} {
		if _, network, err := net.ParseCIDR(cidr); err == nil {
			out = append(out, network)
		}
	}
	return out
}()

// desktopLocalHost 判断主机名是否指向本机、内网或保留地址。
func desktopLocalHost(host string) bool {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" {
		return true
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() ||
			ip.IsLinkLocalMulticast() || ip.IsMulticast() || !ip.IsGlobalUnicast() {
			return true
		}
		for _, network := range desktopReservedHostNets {
			if network.Contains(ip) {
				return true
			}
		}
		return false
	}
	// 单段主机名（如 https://releases）通常只在组织内网可解析；公开下载包不应使用。
	return !strings.Contains(host, ".")
}

// sanitizeDesktopDownloadURL 只放行合法 https、无凭据、非本机/内网/保留地址的链接；
// 其他一律返空串，让客户端明确显示“未配置下载链接”，而不是拿到一个可疑地址。
func sanitizeDesktopDownloadURL(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" || len(value) > 4096 {
		return ""
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
		return ""
	}
	if desktopLocalHost(parsed.Hostname()) {
		return ""
	}
	return value
}

// sanitizeDesktopSHA256 只接受 64 位十六进制（大小写均可，返回小写）；其他返空串。
func sanitizeDesktopSHA256(raw string) string {
	value := strings.ToLower(strings.TrimSpace(raw))
	if len(value) != 64 {
		return ""
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') {
			continue
		}
		return ""
	}
	return value
}

func truncateDesktopRunes(raw string, max int) string {
	if utf8.RuneCountInString(raw) <= max {
		return raw
	}
	return string([]rune(raw)[:max])
}

type desktopReleaseInfo struct {
	Configured      bool   `json:"configured"`
	LatestVersion   string `json:"latest_version"`
	CurrentVersion  string `json:"current_version"`
	UpdateAvailable bool   `json:"update_available"`
	ReleaseNotes    string `json:"release_notes"`
	DownloadURL     string `json:"download_url"`
	SHA256          string `json:"sha256"`
}

// desktopRelease 是桌面客户端唯一的版本元数据来源。未配置或配置非法时一律返回
// configured=false 与全空字段，客户端据此显示“服务端未配置更新源”。
func (s *Server) desktopRelease(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "no-store")
	rawCurrent := strings.TrimSpace(r.URL.Query().Get("current"))
	if len(rawCurrent) > 128 {
		rawCurrent = rawCurrent[:128]
	}
	if len(rawCurrent) > 0 && (rawCurrent[0] == 'v' || rawCurrent[0] == 'V') {
		rawCurrent = rawCurrent[1:]
	}
	currentVersion := rawCurrent
	current, currentOK := parseDesktopSemver(rawCurrent)
	if currentOK {
		currentVersion = current.String()
	}
	info := desktopReleaseInfo{CurrentVersion: currentVersion}
	latest, configured := parseDesktopSemver(s.cfg.DesktopLatestVersion)
	if !configured {
		return ok(w, info)
	}
	info.Configured = true
	info.LatestVersion = latest.String()
	info.ReleaseNotes = truncateDesktopRunes(s.cfg.DesktopReleaseNotes, desktopReleaseNotesMaxRunes)
	info.DownloadURL = sanitizeDesktopDownloadURL(s.cfg.DesktopDownloadURL)
	info.SHA256 = sanitizeDesktopSHA256(s.cfg.DesktopDownloadSHA256)
	// 未传 current 或 current 非法时不臆断有更新：客户端传的是自己的真实版本，
	// 缺失就只回元数据，由客户端自行比对。
	info.UpdateAvailable = currentOK && compareDesktopSemver(latest, current) > 0
	return ok(w, info)
}

// requireDesktopAccountSession validates only the user's online session. It is
// intentionally limited to listing/revoking the caller's own devices so these
// recovery actions still work after workspace membership is lost.
func (s *Server) requireDesktopAccountSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie(sessionCookie)
		if err != nil || cookie.Value == "" {
			writeError(w, r, errUnauthenticated)
			return
		}
		id, err := s.loadDesktopAccountIdentity(r.Context(), cookie.Value)
		if err != nil {
			writeError(w, r, err)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("X-CSRF-Token") != s.csrfToken(id.SessionID) {
			writeError(w, r, errCSRF)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxMember, id)))
	})
}

func (s *Server) loadDesktopAccountIdentity(ctx context.Context, token string) (*identity, error) {
	var id identity
	var expires time.Time
	var reauthUntil *time.Time
	var lastSeen time.Time
	var override bool
	var systemAdmin bool
	var disabledAt *time.Time
	var currentWorkspace uuid.UUID
	err := s.db.QueryRow(ctx, `SELECT s.id, s.expires_at, s.reauth_until, s.last_seen_at,
		coalesce(s.admin_override,false), u.id, u.username, coalesce(u.is_system_admin,false),
		u.disabled_at, coalesce(s.current_workspace_id, '00000000-0000-0000-0000-000000000000'::uuid)
		FROM session s JOIN app_user u ON u.id=s.user_id WHERE s.token_hash=$1`,
		secure.SHA256([]byte(token))).Scan(&id.SessionID, &expires, &reauthUntil, &lastSeen,
		&override, &id.UserID, &id.Username, &systemAdmin, &disabledAt, &currentWorkspace)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errUnauthenticated
	}
	if err != nil {
		return nil, err
	}
	if !expires.After(s.now()) || disabledAt != nil {
		return nil, errUnauthenticated
	}
	id.sessionExpiresAt = expires
	id.lastSeen = lastSeen
	id.ReauthOK = reauthUntil != nil && reauthUntil.After(s.now())
	id.SystemAdmin = systemAdmin || s.isPermanentAdminUsername(id.Username)
	// Account-scoped device recovery always targets the authenticated account,
	// even if this session currently represents an admin override.
	id.AdminOverride = override && id.SystemAdmin
	id.WorkspaceID = currentWorkspace
	return &id, nil
}

func (s *Server) desktopListDevices(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	rows, err := s.db.Query(r.Context(), `SELECT id, name, platform, version, created_at, last_seen_at, revoked_at
		FROM desktop_device WHERE user_id=$1 ORDER BY created_at DESC, id`, id.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()
	devices := []desktopDeviceInfo{}
	for rows.Next() {
		var d desktopDeviceInfo
		if err := rows.Scan(&d.ID, &d.Name, &d.Platform, &d.Version, &d.CreatedAt, &d.LastSeenAt, &d.RevokedAt); err != nil {
			return err
		}
		devices = append(devices, d)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	return ok(w, map[string]any{
		"devices":    devices,
		"csrf_token": s.csrfToken(id.SessionID),
		"reauth_ok":  id.ReauthOK,
	})
}

func (s *Server) desktopRevokeOwnDevice(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	deviceID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	var in struct {
		Password string `json:"password"`
	}
	if err := decodeOptional(r, &in); err != nil {
		return err
	}
	if !id.ReauthOK {
		if in.Password == "" {
			return errReauth
		}
		if err := s.checkPassword(r.Context(), id.UserID, in.Password); err != nil {
			s.audit(r.Context(), "desktop_device_revoke", "desktop_device", deviceID.String(), "failed", nil)
			return err
		}
		if _, err := s.db.Exec(r.Context(), `UPDATE session SET reauth_until=$2 WHERE id=$1`, id.SessionID, s.now().Add(reauthWindow)); err != nil {
			return err
		}
	}
	tag, err := s.db.Exec(r.Context(), `UPDATE desktop_device SET revoked_at=now()
		WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL`, deviceID, id.UserID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	if _, err := s.db.Exec(r.Context(), `UPDATE model_provider SET status='disabled', updated_at=now()
		WHERE execution_location='desktop' AND desktop_user_id=$1 AND desktop_device_id=$2`, id.UserID, deviceID); err != nil {
		return err
	}
	s.desktopRevokeDevice(id.UserID, deviceID)
	s.audit(r.Context(), "desktop_device_revoke", "desktop_device", deviceID.String(), "ok", nil)
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) desktopGetPolicy(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id.AdminOverride {
		return apiErr(403, "desktop_ai_forbidden", "系统管理员代访问工作区不能使用桌面 AI")
	}
	policy, err := s.desktopPolicy(r.Context(), id.WorkspaceID)
	if err != nil {
		return err
	}
	policy.WorkspaceID = id.WorkspaceID
	w.Header().Set("Cache-Control", "no-store")
	return ok(w, map[string]any{"global_enabled": s.desktopAIEnabled(r.Context()), "policy": policy})
}

func (s *Server) desktopPutPolicy(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id.AdminOverride {
		return apiErr(403, "desktop_ai_forbidden", "系统管理员代访问工作区不能修改桌面 AI 策略")
	}
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	if err := s.requireReauth(r.Context()); err != nil {
		return err
	}
	var in struct {
		Enabled              bool `json:"enabled"`
		AllowMemberEndpoints bool `json:"allow_member_endpoints"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.AllowMemberEndpoints && !in.Enabled {
		return validation("关闭桌面 AI 时不能单独允许成员端点")
	}
	ws := id.WorkspaceID
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		return err
	}
	defer tx.Rollback(r.Context())
	if _, err := tx.Exec(r.Context(), `INSERT INTO desktop_ai_policy (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING`, ws); err != nil {
		return err
	}
	var locked bool
	if err := tx.QueryRow(r.Context(), `SELECT true FROM desktop_ai_policy WHERE workspace_id=$1 FOR UPDATE`, ws).Scan(&locked); err != nil {
		return err
	}
	var revision int64
	if err := tx.QueryRow(r.Context(), `UPDATE desktop_ai_policy SET enabled=$2,
		allow_member_endpoints=$3, authorization_revision=authorization_revision+1,
		updated_by_user_id=$4, updated_at=now() WHERE workspace_id=$1 RETURNING authorization_revision`,
		ws, in.Enabled, in.AllowMemberEndpoints, id.UserID).Scan(&revision); err != nil {
		return err
	}
	if err := tx.Commit(r.Context()); err != nil {
		return err
	}
	s.desktopCancelWorkspace(ws)
	s.audit(r.Context(), "desktop_ai_policy_update", "desktop_ai_policy", ws.String(), "ok", map[string]any{
		"enabled": in.Enabled, "allow_member_endpoints": in.AllowMemberEndpoints,
		"authorization_revision": revision,
	})
	w.Header().Set("Cache-Control", "no-store")
	return ok(w, desktopPolicy{WorkspaceID: ws, Enabled: in.Enabled,
		AllowMemberEndpoints: in.AllowMemberEndpoints, AuthorizationRevision: revision})
}

func (s *Server) desktopPolicy(ctx context.Context, ws uuid.UUID) (desktopPolicy, error) {
	p := desktopPolicy{WorkspaceID: ws, AuthorizationRevision: 1}
	err := s.db.QueryRow(ctx, `SELECT enabled, allow_member_endpoints, authorization_revision
		FROM desktop_ai_policy WHERE workspace_id=$1`, ws).
		Scan(&p.Enabled, &p.AllowMemberEndpoints, &p.AuthorizationRevision)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, nil
	}
	return p, err
}

func (s *Server) platformCollectionPolicy(ctx context.Context, ws uuid.UUID) (platformCollectionPolicy, error) {
	p := platformCollectionPolicy{
		WorkspaceID: ws, AuthorizationRevision: 1,
		DailyRunLimit: platformDefaultDailyRunLimit, DailyWorkLimit: platformDefaultDailyWorkLimit,
	}
	err := s.db.QueryRow(ctx, `SELECT enabled, allow_member_connections, authorization_revision,
		daily_run_limit, daily_work_limit FROM platform_collection_policy WHERE workspace_id=$1`, ws).
		Scan(&p.Enabled, &p.AllowMemberConnections, &p.AuthorizationRevision, &p.DailyRunLimit, &p.DailyWorkLimit)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, nil
	}
	return p, err
}

// desktopRequirePlatformCollectionAccess 是平台采集的准入判断。全局开关来自进程配置，
// 工作区策略来自独立表；两者都必须开启，且角色须为 owner 或（owner 允许成员连接时的）editor。
func (s *Server) desktopRequirePlatformCollectionAccess(ctx context.Context, deviceID uuid.UUID) error {
	id := ident(ctx)
	if id == nil || id.AdminOverride {
		return apiErr(403, "forbidden", "当前身份不能使用平台数据采集")
	}
	// 进程配置与 DB 级 kill switch 叠加：任一关闭即停（§17.3）。
	if !s.platformCollectionGloballyEnabled(ctx) {
		return apiErr(403, "platform_collection_disabled", "服务端尚未启用平台数据采集")
	}
	policy, err := s.platformCollectionPolicy(ctx, id.WorkspaceID)
	if err != nil {
		return err
	}
	if !policy.Enabled {
		return apiErr(403, "platform_collection_disabled", "当前工作区尚未启用平台数据采集")
	}
	switch id.Role {
	case "owner":
	case "editor":
		if !policy.AllowMemberConnections {
			return apiErr(403, "forbidden", "工作区所有者未允许成员在本机连接平台账号")
		}
	default:
		return apiErr(403, "forbidden", "当前角色不能使用平台数据采集")
	}
	if deviceID != uuid.Nil {
		return s.desktopRequireOwnedDevice(ctx, deviceID)
	}
	return nil
}

func (s *Server) platformGetPolicy(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	policy, err := s.platformCollectionPolicy(r.Context(), id.WorkspaceID)
	if err != nil {
		return err
	}
	policy.WorkspaceID = id.WorkspaceID
	w.Header().Set("Cache-Control", "no-store")
	return ok(w, map[string]any{
		"global_enabled":            s.platformCollectionGloballyEnabled(r.Context()),
		"account_sync_platforms":    s.platformSyncFeaturePlatforms(r.Context(), "account_sync"),
		"metrics_refresh_platforms": s.platformSyncFeaturePlatforms(r.Context(), "metrics_refresh"),
		"gray":                      s.platformGrayStatus(r.Context()),
		"policy":                    policy,
	})
}

// platformPutPolicy 只接受固定键，并要求提交当前 authorization_revision 做版本比较：
// 策略曾被关闭再开启时，旧任务不能借旧版本继续（20 文档 §10.2）。
func (s *Server) platformPutPolicy(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if id.AdminOverride {
		return apiErr(403, "forbidden", "系统管理员代访问工作区不能修改平台采集策略")
	}
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	if err := s.requireReauth(r.Context()); err != nil {
		return err
	}
	var in struct {
		Enabled                bool  `json:"enabled"`
		AllowMemberConnections bool  `json:"allow_member_connections"`
		AuthorizationRevision  int64 `json:"authorization_revision"`
		DailyRunLimit          *int  `json:"daily_run_limit"`
		DailyWorkLimit         *int  `json:"daily_work_limit"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.AllowMemberConnections && !in.Enabled {
		return validation("关闭平台数据采集时不能单独允许成员连接")
	}
	runLimit, workLimit := platformDefaultDailyRunLimit, platformDefaultDailyWorkLimit
	if in.DailyRunLimit != nil {
		runLimit = *in.DailyRunLimit
	}
	if in.DailyWorkLimit != nil {
		workLimit = *in.DailyWorkLimit
	}
	if runLimit < 1 || runLimit > platformDefaultDailyRunLimit || workLimit < 1 || workLimit > platformDefaultDailyWorkLimit {
		return validation("每日预算只能下调：run 1～3 个、作品 1～60 篇")
	}
	ws := id.WorkspaceID
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		return err
	}
	defer tx.Rollback(r.Context())
	if _, err := tx.Exec(r.Context(), `INSERT INTO platform_collection_policy (workspace_id) VALUES ($1)
		ON CONFLICT DO NOTHING`, ws); err != nil {
		return err
	}
	var current int64
	if err := tx.QueryRow(r.Context(), `SELECT authorization_revision FROM platform_collection_policy
		WHERE workspace_id=$1 FOR UPDATE`, ws).Scan(&current); err != nil {
		return err
	}
	if in.AuthorizationRevision != current {
		return apiErr(409, "platform_authorization_changed", "采集策略已被修改，请刷新后重试")
	}
	var revision int64
	if err := tx.QueryRow(r.Context(), `UPDATE platform_collection_policy SET enabled=$2,
		allow_member_connections=$3, daily_run_limit=$4, daily_work_limit=$5,
		authorization_revision=authorization_revision+1, updated_by_user_id=$6, updated_at=now()
		WHERE workspace_id=$1 RETURNING authorization_revision`,
		ws, in.Enabled, in.AllowMemberConnections, runLimit, workLimit, id.UserID).Scan(&revision); err != nil {
		return err
	}
	if err := tx.Commit(r.Context()); err != nil {
		return err
	}
	s.audit(r.Context(), "platform_collection_policy_update", "platform_collection_policy", ws.String(), "ok", map[string]any{
		"enabled": in.Enabled, "allow_member_connections": in.AllowMemberConnections,
		"daily_run_limit": runLimit, "daily_work_limit": workLimit,
		"authorization_revision": revision,
	})
	w.Header().Set("Cache-Control", "no-store")
	return ok(w, platformCollectionPolicy{WorkspaceID: ws, Enabled: in.Enabled,
		AllowMemberConnections: in.AllowMemberConnections, AuthorizationRevision: revision,
		DailyRunLimit: runLimit, DailyWorkLimit: workLimit})
}
