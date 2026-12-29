package app

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ops/internal/config"
	"ops/internal/crawl"
	"ops/internal/secure"
	"ops/internal/wechat"
)

const Version = "0.1.0-mvp"

type Server struct {
	cfg    *config.Config
	db     *pgxpool.Pool
	box    *secure.Box
	wx     *wechat.Client
	now    func() time.Time
	loc    *time.Location
	aiHTTP *http.Client

	firstTokenTimeout          time.Duration
	desktopFirstContentTimeout time.Duration
	aiQueueTimeout             time.Duration
	providerMu                 sync.Mutex
	providerCircuits           map[uuid.UUID]*providerCircuit

	jobMu      sync.Mutex
	jobCancels map[uuid.UUID]context.CancelFunc
	jobSems    map[uuid.UUID]chan struct{}
	cxAnalyses map[string]struct{}
	desktop    *desktopRuntime

	// 智能体运行的取消句柄（16 文档第 6.7 节第 4 项）。
	agentRunMu      sync.Mutex
	agentRunCancels map[uuid.UUID]context.CancelFunc

	notifySubs map[uuid.UUID][]chan struct{}

	presenceMu sync.Mutex
	presence   map[uuid.UUID]map[uuid.UUID]presenceEntry

	// I7 回传限流：每个 ingest token 60 次/分钟，进程内足够；多实例部署时由网关再限一次。
	conversionRateMu sync.Mutex
	conversionRate   map[uuid.UUID][]time.Time

	// E1 ChatOps 回复限流：每 bot + chat 10 条/分钟，进程内；多实例由网关再限一次。
	feishuRateMu sync.Mutex
	feishuRate   map[string][]time.Time

	// E-16/RC-10 W19：入站事件重放幂等（进程内 TTL，与限流同口径；多实例由网关再限一次）。
	feishuEventMu sync.Mutex
	feishuEvents  map[string]time.Time

	// lastPacks keeps the latest context per workspace/task in memory only, for saving prompt regression cases.
	lastPacks sync.Map
	// contextPacks：BE-05 账号依据片段短 TTL 缓存（与 lastPacks 分离）。
	contextPacks *contextPackCache
	crawlMu      sync.Mutex
	crawler      *crawl.Client

	// REF41 P8：生产 API runner 使用的执行器注册表（默认注册公众号 API）。
	publishExecutors *PublishExecutorRegistry

	// handler 缓存首次构建的根路由（16 文档第 2.3 节「身份」第 1 项）。
	handlerOnce sync.Once
	handler     http.Handler
}

func New(cfg *config.Config, pool *pgxpool.Pool) (*Server, error) {
	box, err := secure.NewBox(cfg.MasterKey)
	if err != nil {
		return nil, err
	}
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	if err := os.MkdirAll(filepath.Join(cfg.DataDir, "assets"), 0o755); err != nil {
		return nil, err
	}
	// DEV-SK1 / 23 文档第 5.1 节第 4 项：内置注册表启动自检，失败拒绝启动。
	if err := checkBuiltinRegistry(); err != nil {
		return nil, err
	}
	desktopFirstContentTimeout, err := desktopFirstContentTimeoutFromEnv()
	if err != nil {
		return nil, err
	}
	firstTokenTimeout, err := serverFirstTokenTimeoutFromEnv()
	if err != nil {
		return nil, err
	}
	s := &Server{
		cfg:    cfg,
		db:     pool,
		box:    box,
		wx:     wechat.New(cfg.WechatBase),
		now:    time.Now,
		loc:    loc,
		aiHTTP: &http.Client{Timeout: 5 * time.Minute},

		firstTokenTimeout:          firstTokenTimeout,
		desktopFirstContentTimeout: desktopFirstContentTimeout,
		aiQueueTimeout:             time.Minute,
		providerCircuits:           map[uuid.UUID]*providerCircuit{},
		jobCancels:                 map[uuid.UUID]context.CancelFunc{},
		jobSems:                    map[uuid.UUID]chan struct{}{},
		cxAnalyses:                 map[string]struct{}{},
		desktop:                    newDesktopRuntime(),
		agentRunCancels:            map[uuid.UUID]context.CancelFunc{},
		notifySubs:                 map[uuid.UUID][]chan struct{}{},
		presence:                   map[uuid.UUID]map[uuid.UUID]presenceEntry{},
		conversionRate:             map[uuid.UUID][]time.Time{},
		feishuRate:                 map[string][]time.Time{},
	}
	s.contextPacks = newContextPackCache(s.now)
	s.publishExecutors = DefaultPublishExecutorRegistry(s.wx)
	s.bindRuntimeGates()
	return s, nil
}

// healthz is the liveness/readiness probe (DEV-U105): 503 when the database is unreachable,
// so compose healthcheck and the upgrade script stop before cutting traffic to a broken instance.
func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), time.Second)
	defer cancel()
	if err := s.db.Ping(ctx); err != nil {
		slog.Warn("数据库健康检查失败", "error", err, "acquired_conns", s.db.Stat().AcquiredConns(), "idle_conns", s.db.Stat().IdleConns())
		http.Error(w, "数据库不可用", http.StatusServiceUnavailable)
		return
	}
	if _, err := w.Write([]byte("ok")); err != nil {
		// BE-02：探针写失败只影响本轮探活；Warn 可观测。
		slog.Warn("健康检查响应写入失败", "error_code", "healthz_write_failed", "err", err)
	}
}

// Router 首次构建路由后缓存到 s.handler（sync.Once），再次调用返回同一实例；
// 分发器调用 s.handler.ServeHTTP，不新建路由（16 文档第 2.3 节）。
func (s *Server) Router() http.Handler {
	s.handlerOnce.Do(func() {
		s.handler = s.buildRouter()
	})
	return s.handler
}

func (s *Server) buildRouter() http.Handler {
	r := chi.NewRouter()
	// 不要在这里加 middleware.RealIP：它会无条件把 r.RemoteAddr 改写成
	// X-Forwarded-For 的第一段，而 Nginx 的 `$proxy_add_x_forwarded_for` 是把客户端
	// 自带的伪造值保留在最前面、真实来源追加在最后。一旦改写发生，
	// clientIP() 读到的「对端地址」已经是攻击者可控的值，可信代理判断随之失效，
	// 审计日志与 session.ip 也会被污染。客户端地址统一由 clientIP() 解析。
	r.Use(middleware.RequestID)
	// D-153：跨源前端白名单必须在身份与业务中间件之前，预检才能直接应答。
	r.Use(s.cors)
	r.Use(requestReadDeadline(r))
	r.Use(stripNulQuery)
	r.Use(requestLog)
	r.Use(middleware.Recoverer)
	r.Use(middleware.Compress(5, "text/html", "text/css", "application/json", "application/javascript", "text/javascript", "image/svg+xml"))

	r.Get("/healthz", s.healthz)
	// OPT-W03：根路由直出扫码预览 HTML（必须在 SPA fallback 之前；禁止放进 /api/v1，见 HC-28）。
	r.Get("/preview/{token}", s.renderPublicPreviewPage)

	r.Route("/api/v1", func(r chi.Router) {
		r.Get("/healthz", s.healthz)
		r.Get("/desktop/capabilities", s.h(s.desktopCapabilities))
		// OPT-E02：只读版本元数据（不触发下载/安装），与 capabilities 同级、无需登录。
		r.Get("/desktop/release", s.h(s.desktopRelease))
		// The WebSocket upgrade authenticates only a short-lived, one-use ticket.
		r.Get("/desktop/channel", s.desktopChannel)
		r.Group(func(r chi.Router) {
			r.Use(s.requireDesktopAccountSession)
			r.Get("/desktop/devices", s.h(s.desktopListDevices))
			r.Delete("/desktop/devices/{id}", s.h(s.desktopRevokeOwnDevice))
			// 账户级回收：失去工作区后仍能收回本人设备上的平台连接（20 文档 §11.1，只减权）。
			r.Get("/desktop/platform/connections/mine", s.h(s.listMinePlatformConnections))
			r.Delete("/desktop/platform/connections/{id}", s.h(s.revokeMinePlatformConnection))
		})
		r.Get("/auth/status", s.h(s.authStatus))
		r.Post("/auth/setup", s.h(s.authSetup))
		r.Post("/auth/register", s.h(s.authRegister))
		r.Post("/auth/login", s.h(s.authLogin))
		r.Get("/public-previews/{token}", s.h(s.getPublicPreview))
		r.Get("/public-previews/{token}/assets/{assetId}", s.h(s.getPublicPreviewAsset))
		r.Post("/public/conversion/{code}", s.h(s.publicConversion))
		r.Post("/public/feishu/{bot_id}", s.h(s.postFeishuInbound))

		r.Group(func(r chi.Router) {
			r.Use(s.desktopRequestContext)
			r.Use(s.requireSession)
			r.Use(s.requireCSRF)
			r.Use(s.blockMaintenance)
			r.Use(s.blockViewerWrites)
			r.Use(preferFallback)

			r.Get("/auth/me", s.h(s.authMe))
			r.Post("/auth/logout", s.h(s.authLogout))
			r.Post("/auth/reauth", s.h(s.authReauth))
			r.Post("/auth/renew", s.h(s.authRenewSession))
			r.Put("/auth/password", s.h(s.authChangePassword))
			r.Get("/system/info", s.h(s.systemInfo))
			r.Get("/conversion-ingest-tokens", s.h(s.listConversionTokens))
			r.Post("/conversion-ingest-tokens", s.h(s.createConversionToken))
			r.Delete("/conversion-ingest-tokens/{id}", s.h(s.revokeConversionToken))

			s.registerDesktopRoutes(r)

			r.Get("/admin/users", s.h(s.adminListUsers))
			r.Patch("/admin/users/{id}", s.h(s.adminPatchUser))
			r.Post("/admin/users/{id}/reset-password", s.h(s.adminResetPassword))
			r.Post("/admin/users/{id}/revoke-sessions", s.h(s.adminRevokeSessions))
			r.Get("/admin/workspaces", s.h(s.adminListWorkspaces))
			r.Post("/admin/workspaces/{id}/enter", s.h(s.adminEnterWorkspace))
			r.Post("/admin/workspaces/exit", s.h(s.adminExitWorkspace))
			r.Get("/admin/audit-logs", s.h(s.adminAuditLogs))
			// 适配器版本熔断（20 文档 §12）：恢复必须发布更高 mapping_version 并重新实测。
			r.Get("/admin/platform/breakers", s.h(s.adminListPlatformBreakers))
			r.Post("/admin/platform/breakers/{id}/resolve", s.h(s.adminResolvePlatformBreaker))
			r.Get("/admin/usage", s.h(s.adminUsage))
			r.Get("/admin/system-settings", s.h(s.adminGetSystemSettings))
			r.Put("/admin/system-settings", s.h(s.adminPutSystemSettings))
			r.Get("/admin/crawl", s.h(s.adminGetCrawl))
			r.Put("/admin/crawl", s.h(s.adminPutCrawl))
			r.Put("/admin/crawl/sources/{key}", s.h(s.adminPutCrawlSource))
			r.Post("/admin/crawl/sources/{key}/test", s.h(s.adminTestCrawlSource))
			r.Get("/admin/crawl/runs", s.h(s.adminCrawlRuns))
			r.Get("/admin/crawl/health", s.h(s.adminCrawlHealth))
			r.Get("/hot-sources", s.h(s.getHotSources))
			r.Put("/hot-sources", s.h(s.putHotSources))
			r.Get("/hot-items", s.h(s.listHotItems))
			r.Get("/accounts/{accountId}/hot", s.h(s.getAccountHot))
			r.Post("/accounts/{accountId}/hot/refresh", s.h(s.v4Object(s.refreshAccountHot)))
			r.Post("/hot-matches/{id}/convert", s.h(s.v4Object(s.convertHotMatch)))
			r.Post("/hot-matches/{id}/dismiss", s.h(s.v4Object(s.dismissHotMatch)))

			r.Get("/workspaces", s.h(s.listWorkspaces))
			r.Post("/workspaces", s.h(s.createWorkspace))
			r.Post("/workspaces/join", s.h(s.joinWorkspace))
			r.Get("/workspaces/current/members", s.h(s.listMembers))
			r.Patch("/workspaces/current/members/{userId}", s.h(s.patchMember))
			r.Post("/workspaces/current/transfer", s.h(s.transferOwnership))
			r.Post("/workspaces/current/leave", s.h(s.leaveWorkspace))
			r.Get("/workspaces/current/invites", s.h(s.listInvites))
			r.Post("/workspaces/current/invites", s.h(s.createInvite))
			r.Post("/workspaces/current/invites/{id}/send-email", s.h(s.sendInviteEmail))
			r.Post("/workspaces/current/invites/{id}/revoke", s.h(s.revokeInvite))
			r.Patch("/workspaces/{id}", s.h(s.patchWorkspace))
			r.Post("/workspaces/{id}/switch", s.h(s.switchWorkspace))

			r.Get("/accounts", s.h(s.listAccounts))
			r.Post("/accounts", s.h(s.createAccount))
			r.Get("/accounts/{accountId}", s.h(s.getAccount))
			r.Patch("/accounts/{accountId}", s.h(s.updateAccount))
			r.Post("/accounts/{accountId}/disable", s.h(s.setAccountStatus("disabled")))
			r.Post("/accounts/{accountId}/enable", s.h(s.setAccountStatus("active")))
			r.Delete("/accounts/{accountId}", s.h(s.deleteAccount))
			r.Put("/accounts/{accountId}/wechat-credential", s.h(s.saveWechatCredential))
			r.Post("/accounts/{accountId}/wechat-credential/test", s.h(s.testWechatCredential))
			// RC-01 / D-221：草稿箱巡检与逐篇删除；list/count 只读，delete 仅 owner 且必须逐张确认。
			r.Get("/accounts/{accountId}/wechat/drafts", s.h(s.listWechatDrafts))
			r.Get("/accounts/{accountId}/wechat/drafts/count", s.h(s.countWechatDrafts))
			r.Delete("/accounts/{accountId}/wechat/drafts/{mediaId}", s.h(s.deleteWechatDraft))

			r.Get("/accounts/{accountId}/profile", s.h(s.getProfile))
			r.Put("/accounts/{accountId}/profile", s.h(s.putProfile))
			// D-232 §4.9：AI 形态建议与账号风格识别（只返回建议、不落业务库）。
			r.Post("/accounts/{accountId}/format-suggest", s.h(s.formatSuggest))
			r.Post("/accounts/{accountId}/profile-suggest", s.h(s.profileSuggest))
			r.Get("/accounts/{accountId}/profile-check", s.h(s.getAccountProfileCheck))
			r.Post("/accounts/{accountId}/profile-check", s.h(s.saveAccountProfileCheck))
			r.Get("/accounts/{accountId}/style-samples", s.h(s.listStyleSamples))
			r.Post("/accounts/{accountId}/style-samples", s.h(s.createStyleSample))
			r.Patch("/style-samples/{id}", s.h(s.updateStyleSample))
			r.Delete("/style-samples/{id}", s.h(s.deleteStyleSample))
			r.Post("/accounts/{accountId}/style-summary", s.h(s.styleSummary))
			r.Get("/accounts/{accountId}/characters", s.h(s.listCharacters))
			r.Post("/accounts/{accountId}/characters", s.h(s.createCharacter))
			r.Patch("/characters/{id}", s.h(s.updateCharacter))
			r.Delete("/characters/{id}", s.h(s.deleteCharacter))
			r.Post("/characters/{id}/ref", s.h(s.uploadCharacterRef))
			r.Delete("/characters/{id}/ref", s.h(s.deleteCharacterRef))
			r.Get("/materials", s.h(s.listMaterials))
			r.Get("/materials/{id}", s.h(s.getMaterial))
			r.Post("/materials", s.h(s.createMaterial))
			r.Patch("/materials/{id}", s.h(s.updateMaterial))
			r.Delete("/materials/{id}", s.h(s.deleteMaterial))
			r.Post("/accounts/{accountId}/metrics/import", s.h(s.importMetrics))
			r.Post("/accounts/{accountId}/metrics/sync-wechat", s.h(s.syncWechatMetrics))
			r.Get("/accounts/{accountId}/metrics/unmatched", s.h(s.listUnmatchedMetrics))
			r.Post("/metrics/unmatched/{id}/assign", s.h(s.assignUnmatchedMetric))
			r.Post("/metrics/unmatched/{id}/ignore", s.h(s.ignoreUnmatchedMetric))
			// 观测查看与逐条确认（20 文档 §11.2）：确认只作用于当前一条，不联动其他行。
			r.Get("/accounts/{accountId}/metrics/observations", s.h(s.listObservations))
			r.Post("/metrics/observations/{id}/confirm", s.h(s.confirmObservationHandler))
			r.Post("/accounts/{accountId}/metrics/screenshots", s.h(s.recognizeMetricScreenshots))
			r.Post("/metrics/screenshots/{id}/rows/{idx}/confirm", s.h(s.confirmMetricScreenshotRow))
			r.Get("/accounts/{accountId}/followers", s.h(s.listFollowers))
			r.Get("/accounts/{accountId}/followers/summary", s.h(s.followerSummary))
			r.Get("/accounts/{accountId}/followers/coverage", s.h(s.followerCoverage))
			r.Post("/accounts/{accountId}/followers", s.h(s.recordFollowers))
			r.Post("/accounts/{accountId}/followers/backfill", s.h(s.backfillFollowers))
			r.Post("/accounts/{accountId}/followers/import", s.h(s.importFollowers))
			r.Get("/accounts/{accountId}/conversions", s.h(s.listConversions))

			r.Get("/accounts/{accountId}/topics", s.h(s.listTopics))
			r.Post("/accounts/{accountId}/topics", s.h(s.createTopic))
			r.Post("/accounts/{accountId}/topics/suggest", s.h(s.suggestTopics))
			r.Post("/accounts/{accountId}/topics/hot-suggest", s.h(s.suggestHotTopics))
			r.Post("/topics/{id}/diagnose", s.h(s.diagnoseTopic))
			r.Get("/topics/{id}/diagnoses", s.h(s.listTopicDiagnoses))
			r.Get("/topics/{id}/score", s.h(s.getTopicScore))
			r.Post("/topics/{id}/score", s.h(s.scoreTopicSix))
			r.Post("/topics/score-batch", s.h(s.scoreTopicsSixBatch))
			r.Patch("/topics/{id}", s.h(s.updateTopic))
			r.Delete("/topics/{id}", s.h(s.deleteTopic))
			r.Post("/topics/{id}/works", s.h(s.startWorkFromTopic))
			r.Post("/topics/{id}/verify", s.h(s.verifyTopicStock))
			r.Get("/accounts/{accountId}/topic-stock", s.h(s.topicStock))

			r.Post("/accounts/{accountId}/wechat/link-check", s.h(s.wechatLinkCheck))
			r.Get("/accounts/{accountId}/works", s.h(s.listWorks))
			r.Post("/accounts/{accountId}/works", s.h(s.createWork))
			r.Post("/accounts/{accountId}/works/import", s.h(s.importPastedWork))
			r.Get("/works/{id}", s.h(s.getWork))
			r.Post("/works/{id}/render-check", s.h(s.renderCheck))
			s.registerCXRoutes(r)
			r.Post("/works/{id}/preview-link", s.h(s.createPreviewLink))
			r.Patch("/works/{id}", s.h(s.updateWork))
			r.Put("/works/{id}/post-push-todos", s.h(s.setPostPushTodos))
			r.Put("/works/{id}/title-favorites", s.h(s.setTitleFavorites))
			r.Delete("/works/{id}", s.h(s.deleteWork))
			r.Post("/works/{id}/read-through", s.h(s.readThrough))
			r.Post("/works/{id}/outline/generate", s.h(s.generateOutline))
			r.Put("/works/{id}/outline", s.h(s.saveOutline))
			r.Post("/works/{id}/storyboard/generate", s.h(s.generateStoryboard))
			r.Put("/works/{id}/storyboard", s.h(s.saveStoryboard))
			r.Patch("/panels/{id}", s.h(s.updatePanel))
			r.Post("/panels/{id}/text", s.h(s.generatePanelText))
			r.Post("/panels/{id}/generate-image", s.h(s.generatePanelImage))
			r.Put("/panels/{id}/bubbles", s.h(s.putPanelBubbles))
			r.Post("/works/{id}/generate-image", s.h(s.generateWorkImage))
			r.Post("/works/{id}/cards/{sectionId}/generate-image", s.h(s.generateCardImage))
			r.Post("/works/{id}/sections", s.h(s.createSection))
			r.Put("/works/{id}/sections/order", s.h(s.reorderSections))
			r.Patch("/sections/{id}", s.h(s.updateSection))
			r.Delete("/sections/{id}", s.h(s.deleteSection))
			r.Post("/sections/{id}/draft", s.h(s.draftSection))
			r.Post("/sections/{id}/edit", s.h(s.editSection))
			r.Post("/sections/{id}/rewrite", s.h(s.rewriteSection))
			r.Post("/sections/{id}/image-suggest", s.h(s.suggestImages))
			r.Post("/works/{id}/titles", s.h(s.generateTitles))
			r.Post("/works/{id}/summary", s.h(s.generateSummary))
			r.Post("/works/{id}/organize-notes", s.h(s.organizeNotes))
			r.Post("/works/{id}/organize-notes/apply", s.h(s.applyOrganizedNotes))
			r.Post("/works/{id}/xhs/pages", s.h(s.suggestXHSPages))
			r.Post("/works/{id}/wechat/sync-draft", s.h(s.syncDraftStatus))
			r.Get("/works/{id}/versions", s.h(s.listVersions))
			r.Post("/works/{id}/versions", s.h(s.createManualVersion))
			r.Get("/works/{id}/versions/{no}", s.h(s.getVersion))
			r.Post("/works/{id}/versions/{no}/restore", s.h(s.restoreVersion))
			r.Post("/works/{id}/derive", s.h(s.deriveWork))
			r.Post("/works/{id}/duplicate", s.h(s.duplicateWork))
			r.Post("/works/{id}/unlock", s.h(s.unlockWork))

			r.Post("/works/{id}/assets", s.h(s.uploadAsset))
			r.Patch("/assets/{id}", s.h(s.updateAsset))
			r.Post("/assets/{id}/alt-suggestion", s.h(s.suggestAssetAlt))
			r.Post("/assets/{id}/crop", s.h(s.cropAsset))
			r.Delete("/assets/{id}", s.h(s.deleteAsset))
			r.Get("/assets/{id}/file", s.h(s.assetFile))

			r.Post("/works/{id}/checks", s.h(s.startCheck))
			r.Get("/works/{id}/checks/latest", s.h(s.latestCheck))
			r.Patch("/check-items/{id}", s.h(s.resolveCheckItem))
			r.Post("/works/{id}/checks/complete", s.h(s.completeCheck))

			s.registerPublishRoutes(r)
			s.registerPlatformRoutes(r)
			r.Get("/works/{id}/metrics", s.h(s.listMetrics))
			r.Get("/works/{id}/metrics/windows", s.h(s.getCXReviewMetricWindows))
			// REF41 I5：同一账号/平台/形态最近 5 篇的同节点中位数，只读。
			r.Get("/works/{id}/peer-compare", s.h(s.peerCompare))
			r.Get("/works/{id}/conversion-links", s.h(s.listConversionLinks))
			r.Post("/works/{id}/conversion-links", s.h(s.createConversionLink))
			r.Put("/works/{id}/conversion-links/{linkId}", s.h(s.updateConversionLink))
			r.Post("/conversion-links/{id}/manual-event", s.h(s.createManualConversionEvent))
			r.Post("/works/{id}/metrics", s.h(s.createMetric))
			r.Patch("/metrics/{id}", s.h(s.updateMetric))
			r.Delete("/metrics/{id}", s.h(s.deleteMetric))
			r.Post("/accounts/{accountId}/reviews", s.h(s.createReview))
			r.Get("/accounts/{accountId}/reviews", s.h(s.listReviews))
			r.Patch("/review-reports/{id}/content", s.h(s.editCXReviewReport))
			r.Get("/accounts/{accountId}/metrics/compare", s.h(s.listCXReviewMetricCompare))
			r.Get("/accounts/{accountId}/experiments", s.h(s.listCXReviewExperiments))
			r.Post("/accounts/{accountId}/experiments", s.h(s.createCXReviewExperiment))
			r.Get("/experiments/{id}", s.h(s.getCXReviewExperiment))
			r.Post("/experiments/{id}/conclude", s.h(s.concludeCXReviewExperiment))
			r.Post("/experiments/{id}/abandon", s.h(s.abandonCXReviewExperiment))
			r.Post("/review-reports/{id}/suggestions/{index}/adopt", s.h(s.adoptSuggestion))
			r.Get("/accounts/{accountId}/dashboard", s.h(s.dashboard))

			r.Get("/model-providers", s.h(s.listProviders))
			r.Post("/model-providers", s.h(s.createProvider))
			r.Patch("/model-providers/{id}", s.h(s.updateProvider))
			r.Delete("/model-providers/{id}", s.h(s.deleteProvider))
			r.Post("/model-providers/{id}/test", s.h(s.testProvider))
			r.Post("/model-providers/{id}/selftest", s.h(s.selftestProvider))
			// 只读：拉取供应商 /models 列表，不写库（用户保存时才持久化）。
			r.Post("/model-providers/models", s.h(s.discoverProviderModels))
			r.Get("/model-routes", s.h(s.getRoutes))
			r.Get("/ai/status", s.h(s.aiStatus))
			r.Get("/ai/overview", s.h(s.aiOverview)) // AI-09：只读聚合，权限同 /ai/status（成员可读）
			r.Put("/model-routes", s.h(s.putRoutes))
			r.Get("/usage", s.h(s.usage))
			r.Get("/usage/agent-cost", s.h(s.agentCostUsage))
			r.Get("/settings", s.h(s.getSettings))
			r.Put("/settings", s.h(s.putSettings))
			r.Get("/sensitive-words", s.h(s.listWords))
			r.Post("/sensitive-words", s.h(s.createWord))
			r.Delete("/sensitive-words/{id}", s.h(s.deleteWord))
			r.Get("/audit-logs", s.h(s.auditLogs))
			r.Get("/trash", s.h(s.listTrash))
			r.Post("/trash/{type}/{id}/restore", s.h(s.restoreTrash))
			r.Delete("/trash/{type}/{id}", s.h(s.purgeTrash))
			r.Get("/prompt-templates", s.h(s.listPromptTemplates))
			r.Put("/prompt-templates/{taskType}", s.h(s.putPromptTemplate))
			r.Post("/exports", s.h(s.exportData))

			s.v3Routes(r)
			s.v4Routes(r)
			s.registerAgentRoutes(r)
			s.registerSkillsRoutes(r)
			s.registerFeishuRoutes(r)
			// UINT-W2 接线：B-08 技能 A/B 只读实验统计（GET /api/v1/skills/experiment/ab）。
			s.registerSkillExperimentRoutes(r)
			// UINT-W3 接线：C-04 平台注册表、D-01 视频资产/分镜、D-02 视频复盘、A-07 情报、B-05 去 AI 味、B-06 对话共享/导出。
			s.registerPlatformRegistryRoutes(r)
			s.registerVideoAssetRoutes(r)
			s.registerVideoReviewRoutes(r)
			s.registerIntelligenceRoutes(r)
			s.registerNaturalizeRoutes(r)
			s.registerConversationShareRoutes(r)
			// UINT-W4 接线：A-02 外部数据导入、B-10 受限例行任务、B-12 排版模板、B-14 多形态内容转换、C-05 视频号校验/生态绑定、C-06 B站校验、A-08 竞品分析。
			s.registerExternalDataRoutes(r)
			s.registerAgentRoutineRoutes(r)
			// UINT-W17（B-11 / D-250）：批量授权（首批只读；flag 默认关）。
			s.registerAgentGrantRoutes(r)
			s.registerLayoutTemplateRoutes(r)
			s.registerContentConversionRoutes(r)
			registerWechatChannelsRoutes(r, s)
			registerBilibiliRoutes(r, s)
			s.registerCompetitorRoutes(r)
			// UINT-W6 接线：D-05 视频形态跨平台派生（派生目标建议、beats↔口播稿预览、切片清单、同题复盘只读）。
			registerVideoDeriveRoutes(r, s)
			r.Get("/parser-events/diagnostics", s.h(s.parserDiagnostics))
			r.Post("/parser-recipes/{id}/verify", s.h(s.verifyParserRecipe))
			r.Post("/parser-recipes/{id}/activate", s.h(s.activateParserRecipe))
			r.Get("/job-runs", s.h(s.listJobRuns))
			r.Post("/job-runs/run-now", s.h(s.runJobNow))
			r.Put("/admin/crawl/platforms/{platform}", s.h(s.adminPutPlatform))
		})
	})

	if s.cfg.StaticDir != "" {
		r.Handle("/*", spaHandler(s.cfg.StaticDir))
	}
	return r
}

// v3Routes registers the D-046 endpoints (10 文档第 7 节).
func (s *Server) v3Routes(r chi.Router) {
	// 智能底座：反馈、检索、记忆、任务中心、通知、偏好
	r.Post("/ai-calls/{id}/feedback", s.h(s.postFeedback))
	r.Post("/accounts/{accountId}/retrieve", s.h(s.retrieve))
	r.Get("/accounts/{accountId}/memories", s.h(s.listMemories))
	r.Post("/accounts/{accountId}/memories", s.h(s.createMemory))
	r.Post("/accounts/{accountId}/memories/distill", s.h(s.startDistill))
	// REF41 A4：确认仍有效 / 停用 / 恢复 / 注入预览（硬闸在服务端）。
	r.Post("/accounts/{accountId}/memories/{memoryId}/verify", s.h(s.memoryVerifyHandler))
	r.Post("/accounts/{accountId}/memories/{memoryId}/disable", s.h(s.memoryDisableHandler))
	r.Post("/accounts/{accountId}/memories/{memoryId}/enable", s.h(s.memoryEnableHandler))
	r.Get("/accounts/{accountId}/memories/injection-preview", s.h(s.memoryInjectionPreviewHandler))
	r.Patch("/memories/{id}", s.h(s.patchMemory))
	r.Delete("/memories/{id}", s.h(s.deleteMemory))
	r.Get("/ai-jobs", s.h(s.listJobs))
	r.Get("/ai-jobs/{id}", s.h(s.getJob))
	r.Post("/ai-jobs/{id}/cancel", s.h(s.cancelJob))
	r.Get("/notifications", s.h(s.listNotifications))
	r.Get("/notifications/stream", s.h(s.streamNotifications))
	r.Post("/notifications/read-all", s.h(s.readAllNotifications))
	r.Post("/notifications/{id}/read", s.h(s.readNotification))
	r.Get("/me/preferences", s.h(s.getPrefs))
	r.Put("/me/preferences", s.h(s.putPrefs))
	r.Post("/ux-events", s.h(s.postUXEvents))
	r.Post("/client-errors", s.h(s.postClientError))

	// 冷启动与工作台
	r.Post("/accounts/{accountId}/profile/bootstrap", s.h(s.profileBootstrap))
	r.Get("/accounts/{accountId}/health", s.h(s.accountHealth))
	r.Get("/accounts/{accountId}/brief", s.h(s.getBrief))
	r.Get("/accounts/{accountId}/next-actions", s.h(s.getNextActions))
	r.Get("/accounts/{accountId}/rhythm", s.h(s.accountRhythm))
	r.Get("/calendar", s.h(s.calendar))
	r.Post("/demo", s.h(s.importDemo))
	r.Delete("/demo", s.h(s.clearDemo))

	// 选题与收件箱
	r.Post("/accounts/{accountId}/topics/score", s.h(s.scoreTopics))
	r.Get("/accounts/{accountId}/series", s.h(s.listSeries))
	r.Post("/accounts/{accountId}/series", s.h(s.createSeries))
	r.Patch("/series/{id}", s.h(s.updateSeries))
	r.Delete("/series/{id}", s.h(s.deleteSeries))
	r.Post("/series/{id}/suggest", s.h(s.suggestSeriesTopics))
	r.Get("/inbox", s.h(s.listInbox))
	r.Post("/inbox", s.h(s.createInbox))
	r.Post("/inbox/{id}/triage", s.h(s.triageInbox))
	r.Post("/inbox/{id}/convert", s.h(s.convertInbox))
	r.Delete("/inbox/{id}", s.h(s.deleteInbox))
	r.Post("/inbox/{id}/restore", s.h(s.restoreInbox))

	// 素材
	r.Post("/materials/extract", s.h(s.extractMaterials))
	r.Post("/materials/tag-suggest", s.h(s.materialTagSuggest))
	r.Get("/materials/duplicates", s.h(s.materialDuplicates))
	r.Post("/materials/merge", s.h(s.mergeMaterials))
	r.Get("/materials/{id}/usage", s.h(s.materialUsage))

	// 编辑器 v3
	r.Post("/sections/{id}/restore", s.h(s.restoreSection))
	r.Put("/sections/{id}/materials", s.h(s.setSectionMaterials))
	r.Post("/sections/{id}/hooks", s.h(s.suggestHooks))
	r.Post("/sections/{id}/continue", s.h(s.continueSection))
	r.Get("/sections/{id}/revisions", s.h(s.listSectionRevisions))
	r.Post("/sections/{id}/revisions/{rid}/restore", s.h(s.restoreSectionRevision))
	r.Get("/works/{id}/source-diff", s.h(s.sourceDiff))
	r.Get("/works/{id}/family", s.h(s.workFamily))
	r.Get("/works/{id}/series-context", s.h(s.workSeriesContext))
	r.Get("/outline-templates", s.h(s.listOutlineTemplates))
	r.Put("/outline-templates", s.h(s.putOutlineTemplates))
	// DEV-416 / D-140：创作模板是唯一的"模板"概念；outline-templates 仅保留兼容。
	r.Get("/creation-templates", s.h(s.listCreationTemplates))
	r.Post("/creation-templates", s.h(s.createCreationTemplate))
	r.Put("/creation-templates/{id}", s.h(s.updateCreationTemplate))
	r.Delete("/creation-templates/{id}", s.h(s.deleteCreationTemplate))
	// UINT-W2 接线：B-07 创作模板增强（impact/recommended/versions/copy）。
	s.registerCreationTemplateEnhanceRoutes(r)
	r.Post("/works/{id}/outline/review", s.h(s.reviewOutline))
	r.Get("/works/{id}/copilot", s.h(s.listCopilot))
	r.Post("/works/{id}/copilot", s.h(s.chatCopilot))
	r.Delete("/works/{id}/copilot", s.h(s.clearCopilot))
	r.Post("/works/{id}/lint", s.h(s.lintWork))
	r.Post("/works/{id}/polish-check", s.h(s.polishCheck))
	r.Post("/works/{id}/polish-ignore", s.h(s.ignorePolish))
	r.Post("/works/{id}/tag-suggest", s.h(s.workTagSuggest))
	r.Post("/works/{id}/layout-suggest", s.h(s.layoutSuggest))
	r.Post("/works/{id}/golden-sentences", s.h(s.saveGoldenSentence))

	// 检查 v2、审阅与发布衔接
	r.Post("/check-items/{id}/fix-suggest", s.h(s.fixSuggest))
	r.Post("/works/{id}/review/approve", s.h(s.approveReview))
	// CK-04：事实核查失败时可以只重试事实核查，不必重建整轮检查。
	r.Post("/works/{id}/checks/fact-retry", s.h(s.retryFactCheck))
	// CK-03 / CK-06：审阅退回与退出检查，让作品能回到「创作中」重新改。
	r.Post("/works/{id}/review/return", s.h(s.returnReview))
	r.Post("/works/{id}/check/exit", s.h(s.exitCheck))
	r.Get("/works/{id}/checks/report", s.h(s.checkReport))
	r.Post("/publish-link/parse", s.h(s.parsePublishLinkHandler))

	// 排版与图片
	r.Get("/accounts/{accountId}/custom-theme", s.h(s.getCustomTheme))
	r.Put("/accounts/{accountId}/custom-theme", s.h(s.putCustomTheme))
	r.Get("/accounts/{accountId}/visual-dna", s.h(s.getCXVisualDNA))
	r.Get("/accounts/{accountId}/visual-dna/versions", s.h(s.listCXVisualDNAVersions))
	r.Get("/accounts/{accountId}/visual-dna/versions/{version}", s.h(s.getCXVisualDNAVersion))
	r.Put("/accounts/{accountId}/visual-dna", s.h(s.putCXVisualDNA))
	r.Post("/accounts/{accountId}/visual-dna/rollback", s.h(s.rollbackCXVisualDNA))
	// DEV-CX12 / FR-CX-18 对标账号库与笔记拆解库
	r.Get("/accounts/{accountId}/benchmarks", s.h(s.listBenchmarks))
	r.Post("/accounts/{accountId}/benchmarks", s.h(s.createBenchmark))
	r.Get("/benchmarks/{benchmarkId}", s.h(s.getBenchmark))
	r.Patch("/benchmarks/{benchmarkId}", s.h(s.updateBenchmark))
	r.Get("/benchmarks/{benchmarkId}/notes", s.h(s.listBenchmarkNotes))
	r.Post("/benchmarks/{benchmarkId}/notes", s.h(s.createBenchmarkNote))
	r.Get("/benchmark-notes/{noteId}", s.h(s.getBenchmarkNote))
	// REF41 I2：竞对作品半自动拆解。AI 只写 decompose_draft；确认才写 structure；批量只创建草稿，不批量确认。
	r.Post("/benchmark/notes/{id}/decompose", s.h(s.decomposeBenchmarkNote))
	r.Post("/benchmark/notes/{id}/decompose/confirm", s.h(s.confirmBenchmarkDecompose))
	r.Post("/benchmark/notes/{id}/decompose/discard", s.h(s.discardBenchmarkDecompose))
	r.Post("/benchmark/decompose-batch", s.h(s.batchBenchmarkDecompose))
	// DEV-CX12 / FR-CX-14 结构拆解：临时参考正文只在本请求内存中处理，不落库。
	r.Post("/accounts/{accountId}/structure-extract", s.h(s.extractStructure))
	// DEV-CX12 / FR-CX-15 改写度检查：临时参考正文只在本请求内存中处理。
	r.Post("/works/{id}/rewrite-check", s.h(s.rewriteCheck))
	// DEV-CX13-E / FR-CX-22 评论处理台账。
	// 9.8 原文的 /comments/{id} 与既有作品批注 PATCH /comments/{id}（collab.go）同形冲突；
	// 按最小改动登记路径偏离：单条操作改用 /comment-inbox/{id}，列表/单条创建保留原文路径。
	r.Get("/accounts/{accountId}/comments", s.h(s.listCommentInbox))
	r.Post("/comments", s.h(s.createCommentInbox))
	r.Get("/comment-inbox/{commentId}", s.h(s.getCommentInbox))
	r.Patch("/comment-inbox/{commentId}", s.h(s.patchCommentInbox))
	r.Delete("/comment-inbox/{commentId}", s.h(s.deleteCommentInbox))
	r.Post("/comment-inbox/{commentId}/reply-suggest", s.h(s.draftCommentReply))
	r.Post("/comment-inbox/{commentId}/copy-reply", s.h(s.copyCommentReply))
	r.Post("/comment-inbox/{commentId}/confirm-sent", s.h(s.confirmSentComment))
	r.Get("/comment-inbox/{commentId}/topic-preview", s.h(s.commentTopicPreview))
	r.Post("/comment-inbox/{commentId}/convert-topic", s.h(s.convertCommentToTopic))
	// REF41 I3：问题簇与读者关注点。簇转选题一次只处理一个，不提供批量入口。
	r.Get("/accounts/{accountId}/comment-clusters", s.h(s.listCommentClusters))
	r.Post("/comment-clusters/{clusterId}/convert", s.h(s.convertCommentCluster))
	r.Post("/comment-clusters/{clusterId}/ignore", s.h(s.ignoreCommentCluster))
	r.Post("/comment-clusters/{clusterId}/reopen", s.h(s.reopenCommentCluster))
	r.Get("/accounts/{accountId}/reader-terms", s.h(s.listReaderTerms))
	// DEV-CX13-F / FR-CX-23 运营标准：effective 字面路由先于 {version} 变量路由。
	r.Get("/accounts/{accountId}/standards/effective", s.h(s.effectiveStandard))
	r.Get("/accounts/{accountId}/standards", s.h(s.listStandards))
	// DEV-CX12 / FR-CX-14：骨架引用选择列表（同账号未归档拆解笔记，只给受限摘要）。
	r.Get("/accounts/{accountId}/skeleton-notes", s.h(s.listSkeletonNotes))
	r.Post("/accounts/{accountId}/standards", s.h(s.createStandard))
	r.Get("/accounts/{accountId}/standards/{version}", s.h(s.getStandard))
	r.Post("/accounts/{accountId}/standards/{version}/archive", s.h(s.archiveStandard))
	r.Patch("/benchmark-notes/{noteId}", s.h(s.updateBenchmarkNote))
	r.Get("/assets/{id}/smart-crop", s.h(s.smartCrop))
	r.Get("/assets", s.h(s.listLibrary))
	r.Post("/works/{id}/assets/reuse", s.h(s.reuseAsset))

	// 复盘 v2
	r.Post("/review-reports/{id}/insights/{index}/remember", s.h(s.rememberInsight))
	r.Post("/review-reports/{id}/insights/{index}/ignore", s.h(s.ignoreInsight))
	r.Post("/accounts/{accountId}/reviews/attribution", s.h(s.attribution))
	r.Get("/accounts/{accountId}/data-preferences", s.h(s.listDataPreferences))
	r.Get("/accounts/{accountId}/top-works", s.h(s.topWorks))
	r.Post("/works/{id}/breakdown", s.h(s.breakdownWork))
	r.Get("/accounts/{accountId}/digests", s.h(s.listDigests))

	// 协作
	r.Get("/works/{id}/comments", s.h(s.listComments))
	r.Post("/works/{id}/comments", s.h(s.createComment))
	r.Patch("/comments/{id}", s.h(s.patchComment))
	r.Get("/works/{id}/presence", s.h(s.getPresence))
	r.Post("/works/{id}/presence", s.h(s.postPresence))
	r.Get("/works/{id}/activity", s.h(s.workActivity))

	// 全局效率
	r.Get("/search", s.h(s.globalSearch))
	r.Get("/stars", s.h(s.listStars))
	r.Post("/stars", s.h(s.addStar))
	r.Delete("/stars/{type}/{id}", s.h(s.removeStar))

	// AI 质量保障
	r.Get("/quality", s.h(s.qualityBoard))
	r.Get("/quality/calls", s.h(s.qualityCalls))
	r.Get("/prompt-eval/cases", s.h(s.listEvalCases))
	r.Post("/prompt-eval/cases", s.h(s.createEvalCase))
	r.Delete("/prompt-eval/cases/{id}", s.h(s.deleteEvalCase))
	r.Get("/prompt-eval/cases/{id}/runs", s.h(s.listEvalRuns))
	r.Post("/prompt-eval/runs", s.h(s.createEvalRun))
	r.Post("/prompt-eval/replay", s.h(s.runPromptEvalReplay))
	r.Patch("/prompt-eval/runs/{id}", s.h(s.patchEvalRun))
}

// v4Routes registers the D-047 account operations endpoints (11 文档第 8 节).
func (s *Server) v4Routes(r chi.Router) {
	r.Post("/hot-sources/search", s.h(s.v4Object(s.addSearchSource)))
	r.Get("/accounts/{accountId}/daily/stats", s.h(s.getDailyStats))
	r.Get("/accounts/{accountId}/hot/trends", s.h(s.getHotTrends))
	r.Get("/daily-settings", s.h(s.getDailySettings))
	r.Put("/daily-settings", s.h(s.v4Object(s.putDailySettings)))
	r.Get("/accounts/{accountId}/daily", s.h(s.getDaily))
	r.Post("/accounts/{accountId}/daily/regenerate", s.h(s.v4Object(s.regenerateDaily)))
	r.Post("/daily/{id}/items/{idx}/{action}", s.h(s.v4Object(s.dailyAction)))
	r.Get("/accounts/{accountId}/references", s.h(s.getReferences))
	r.Post("/accounts/{accountId}/references", s.h(s.v4Object(s.addReferences)))
	r.Post("/references/{id}/paste", s.h(s.v4Object(s.pasteReference)))
	r.Delete("/references/{id}", s.h(s.deleteReference))
	r.Get("/accounts/{accountId}/strategy", s.h(s.getStrategy))
	r.Post("/accounts/{accountId}/strategy/options", s.h(s.v4Object(s.strategyOptions)))
	r.Post("/accounts/{accountId}/strategy", s.h(s.v4Object(s.activateStrategy)))
	r.Post("/accounts/{accountId}/strategy/versions/{v}/restore", s.h(s.v4Object(s.restoreStrategy)))
	r.Post("/accounts/{accountId}/strategy/revise", s.h(s.v4Object(s.reviseStrategy)))
	r.Post("/accounts/{accountId}/account-analysis", s.h(s.createAccountAnalysis))
	r.Get("/accounts/{accountId}/account-analysis/basis", s.h(s.previewAccountAnalysisBasis))
	r.Get("/accounts/{accountId}/analyses", s.h(s.listAccountAnalyses))
	r.Get("/diagnoses/{id}", s.h(s.getDiagnosis))
	r.Get("/diagnoses", s.h(s.listTopicDiagnoses))
	r.Patch("/diagnoses/{id}/account-analysis", s.h(s.patchAccountAnalysisDiagnosis))
	r.Patch("/diagnoses/{id}/visual-plan", s.h(s.patchCXVisualPlanDiagnosis))
	r.Post("/works/{id}/diagnose-title", s.h(s.diagnoseTitle))
	r.Get("/works/{id}/diagnoses", s.h(s.listCXTitleDiagnoses))
	r.Post("/works/{id}/cards/suggest", s.h(s.suggestCXVisualPlan))
	r.Post("/works/{id}/cards/preview", s.h(s.previewCXCards))
	r.Get("/accounts/{accountId}/plan", s.h(s.getPlan))
	r.Post("/accounts/{accountId}/plan/suggest", s.h(s.v4Object(s.suggestPlan)))
	r.Post("/plan-slots/{id}/adopt", s.h(s.v4Object(s.adoptSlot)))
	r.Post("/plan-slots/{id}/regenerate", s.h(s.v4Object(s.regenerateSlot)))
	r.Post("/plan-slots/{id}/clear", s.h(s.v4Object(s.clearSlot)))
}

func spaHandler(dir string) http.Handler {
	fs := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		cleanPath := filepath.ToSlash(filepath.Clean(r.URL.Path))
		if strings.HasPrefix(cleanPath, "/preview/") {
			w.Header().Set("Referrer-Policy", "no-referrer")
		}
		p := filepath.Join(dir, cleanPath)
		if st, err := os.Stat(p); err != nil || st.IsDir() {
			if !strings.HasPrefix(cleanPath, "/assets/") {
				http.ServeFile(w, r, filepath.Join(dir, "index.html"))
				return
			}
		} else if strings.HasPrefix(cleanPath, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		fs.ServeHTTP(w, r)
	})
}

func (s *Server) audit(ctx context.Context, action, targetType, targetID, result string, detail map[string]any) {
	var actor *uuid.UUID
	var workspace *uuid.UUID
	if id := ident(ctx); id != nil {
		actor = &id.UserID
		if id.WorkspaceID != uuid.Nil {
			workspace = &id.WorkspaceID
		}
	}
	if detail == nil {
		detail = map[string]any{}
	}
	// 16 文档第 9.6 节：经分发器执行的业务写入在 detail 中追加来源标记。
	if p := agentPrincipalOf(ctx); p != nil {
		detail["via_agent"] = true
		if p.ActionID != uuid.Nil {
			detail["agent_action_id"] = p.ActionID.String()
		}
		if p.ConversationID != uuid.Nil {
			detail["agent_conversation_id"] = p.ConversationID.String()
		}
	}
	b, _ := json.Marshal(detail)
	if _, err := s.db.Exec(context.WithoutCancel(ctx),
		`INSERT INTO audit_log (actor_id, workspace_id, action, target_type, target_id, result, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
		actor, workspace, action, targetType, targetID, result, b); err != nil {
		slog.Error("写操作日志失败", "err", err)
	}
}

func (s *Server) auditTx(ctx context.Context, tx pgx.Tx, action, targetType, targetID, result string, detail map[string]any) error {
	var actor *uuid.UUID
	var workspace *uuid.UUID
	if id := ident(ctx); id != nil {
		if id.UserID != uuid.Nil {
			actor = &id.UserID
		}
		if id.WorkspaceID != uuid.Nil {
			workspace = &id.WorkspaceID
		}
	}
	if detail == nil {
		detail = map[string]any{}
	} else {
		copyDetail := make(map[string]any, len(detail)+3)
		for key, value := range detail {
			copyDetail[key] = value
		}
		detail = copyDetail
	}
	if actor == nil {
		detail["actor_type"] = "system"
	}
	if p := agentPrincipalOf(ctx); p != nil {
		detail["via_agent"] = true
		if p.ActionID != uuid.Nil {
			detail["agent_action_id"] = p.ActionID.String()
		}
		if p.ConversationID != uuid.Nil {
			detail["agent_conversation_id"] = p.ConversationID.String()
		}
	}
	b, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO audit_log (actor_id, workspace_id, action, target_type, target_id, result, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
		actor, workspace, action, targetType, targetID, result, b)
	return err
}

// today returns the start of the current day in China time.
func (s *Server) today() time.Time {
	n := s.now().In(s.loc)
	return time.Date(n.Year(), n.Month(), n.Day(), 0, 0, 0, 0, s.loc)
}

// ---------- 审计可见性（DEV-SK1 / 23 文档第 10.4 节） ----------

const (
	auditVisWorkspace = "workspace"
	auditVisPersonal  = "personal"
)

// auditVisForScope：个人技能事件整体私有，其余为工作区可见。
func auditVisForScope(scope string) string {
	if scope == "personal" {
		return auditVisPersonal
	}
	return auditVisWorkspace
}

func auditDetail(ctx context.Context, detail map[string]any) (actor *uuid.UUID, workspace *uuid.UUID, payload []byte) {
	if id := ident(ctx); id != nil {
		if id.UserID != uuid.Nil {
			actor = &id.UserID
		}
		if id.WorkspaceID != uuid.Nil {
			workspace = &id.WorkspaceID
		}
	}
	if detail == nil {
		detail = map[string]any{}
	} else {
		cp := make(map[string]any, len(detail)+3)
		for k, v := range detail {
			cp[k] = v
		}
		detail = cp
	}
	if actor == nil {
		detail["actor_type"] = "system"
	}
	if p := agentPrincipalOf(ctx); p != nil {
		detail["via_agent"] = true
		if p.ActionID != uuid.Nil {
			detail["agent_action_id"] = p.ActionID.String()
		}
		if p.ConversationID != uuid.Nil {
			detail["agent_conversation_id"] = p.ConversationID.String()
		}
	}
	b, _ := json.Marshal(detail)
	return actor, workspace, b
}

// auditVis 写入带可见性的操作日志；失败不阻断调用方（与 audit 一致），除非在事务内使用 auditTxVis。
func (s *Server) auditVis(ctx context.Context, action, targetType, targetID, result string, detail map[string]any, visibility string) {
	actor, workspace, payload := auditDetail(ctx, detail)
	if _, err := s.db.Exec(context.WithoutCancel(ctx),
		`INSERT INTO audit_log (actor_id, workspace_id, action, target_type, target_id, result, detail, visibility) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		actor, workspace, action, targetType, targetID, result, payload, visibility); err != nil {
		slog.Error("写操作日志失败", "err", err)
	}
}

// auditTxVis 在事务内写入带可见性的操作日志；日志失败应回滚业务写入（5.2 节）。
func (s *Server) auditTxVis(ctx context.Context, tx pgx.Tx, action, targetType, targetID, result string, detail map[string]any, visibility string) error {
	actor, workspace, payload := auditDetail(ctx, detail)
	_, err := tx.Exec(ctx,
		`INSERT INTO audit_log (actor_id, workspace_id, action, target_type, target_id, result, detail, visibility) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		actor, workspace, action, targetType, targetID, result, payload, visibility)
	return err
}
