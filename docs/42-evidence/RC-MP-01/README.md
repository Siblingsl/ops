# RC-MP-01 · Reddit 海外情报引擎闭环验收证据（工单 A-07 / W3）

> 口径来源：`docs/44 §6.1 / §10`、`docs/46 §6.1 A-07`（UA-07-1 ~ UA-07-9）。
> 本目录只记录真实运行结果；未在本环境执行的环节一律标 **阻塞 / 未验证**，不以 mock 夹具冒充真实 Reddit 连通性。

## 1. 验收口径（RC-MP-01）

真实配置 ≥3 个英文 Subreddit（至少 1 条 RSS + 1 次桌面浏览摘取 + 若获批加 OAuth）→ 产出中文意译与三维评分（爆发 / 争议 / 信息差）→ 单条采纳为选题 → 用户填个人观点 → 起草成稿通过反洗稿检查（HC-24）。

## 2. 本地已实现（可离线完成部分）

- **迁移 00147**：`server/internal/db/migrations/00147_intelligence_reddit.sql`
  - `intelligence_source`（workspace 级、provider=reddit、tier/subreddit/sort_mode/间隔/阈值/失败计数，唯一 (workspace_id, subreddit, sort_mode)）。
  - `intelligence_signal`（source_id SET NULL、external_id、双语关键词、metrics/三维评分、信息差、风险标签、结构化 synthesis_json、ingest_tier、status、adopted_topic_id，唯一 (workspace_id, external_id)）。
  - Down 守卫：两表仍有数据时拒绝回滚。
- **`server/internal/reddit`**：OAuth 客户端接口与加密存储契约（预留即插即用，未建表、未真实出站）；RSS 采集复用既有 `crawl.Client`（无认证、`crawl.UserAgent`、robots/日限额，不读未认证 `.json` 强爬）；5 套雷达预设；双语归一化 + 英文高危词；爆发 / 争议 / 信息差三维评分与类型归类。
- **情报 API**（`server/internal/app/intelligence_*.go`）：presets / sources / signals / refresh / capture-url / desktop-capture / synthesize / adopt-topic / save-material / dismiss。
  - 全部单条对象；首字节 `[` 直接 422；拒绝重复 JSON key；工作区隔离 `WHERE workspace_id=ident(ctx).WorkspaceID`。
  - 来源 CRUD（create/patch/refresh）`requireOwner`；信号消费（capture/desktop/synthesize/adopt/save/dismiss）`requireEditor`。
  - contextpack 只注入结构化摘要与用户确认观点，不持久化原帖长文；桌面摘取评论上限 5 条、每条 ≤200 字，摘要 ≤500，标题 ≤300。
- **桌面**：`desktop/src/in-browse.ts` 新增 `InBrowseRedditSignalDraft` 与 `captureRedditSignal`（host 校验 reddit.com，页面只读抽取标题 / 社区 / 可见分数 / Top5 评论）。
- **渲染器**：`renderer/pages/intelligence/IntelligencePage.tsx` + `intelligence.css`（信号卡片、雷达来源面板、提炼 / 转选题 / 存素材 / 忽略、启用开关与手动刷新）；共享类型 `shared/intelligence.ts`。
- **技能**：`server/internal/skills/reddit_signal.go` — `builtin:reddit_signal_synthesis`、四类改编模板（long_article / short_video / image_note / oral_script）、反洗稿规则（16 字连续复述禁令、待核实标注、本土观察 + 个人观点、不注入长文、风险标签先复核）。

## 3. 本地验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `go test ./internal/reddit/... -count=1` | **PASS**（RSS URL 映射、externalID 抽取/拒绝非 reddit、条目丢弃、双语关键词、风险词、velocity/debate/gap/类型分类、争议/痛点归类） |
| `go test ./internal/db -run TestIntelligenceMigration -count=1` | **PASS**（Up/Down 守卫：有记录 Down 拒绝；空库可回退再前滚；interval<15、非法 provider/ subreddit 拒绝） |
| `go test ./internal/app -run TestIntelligence -count=1` | **PASS**（预设与来源校验、capture-url 校验与隔离、桌面摘取评论截断、提炼 / 转选题 / 重复转选题 409 / 存素材 / 忽略状态流转、数组请求 422） |
| `go test ./internal/app -run 'TestHC21\|TestHC22\|TestHC23\|TestHC24' -count=1` | **PASS**（采集身份 / 单对象动作 / 敏感信息与引用隔离回归） |
| `go test ./internal/skills/... -count=1` | **PASS** |
| `renderer pnpm typecheck` | **无 intelligence 相关报错**（整体 tsc 通过） |
| `renderer pnpm test:unit` | 448 通过 / 3 失败；3 项均为并行在途会话的共享守卫（G-02 manifest 回链、D-232 路由采集守卫、页面裸色 Token 守卫命中 `agent/ConversationShareExport.tsx`），非本工单产物，未改其代码。 |
| `desktop pnpm typecheck` | **PASS** |

## 4. 真实闭环状态：阻塞（BLOCKED）

RC-MP-01 要求的真实 Reddit 链路在本环境**未完成、未验证**，原因：

1. **RSS 出站当前被限流**：经本机代理（HTTP_PROXY=127.0.0.1:10808）探测 `www.reddit.com/r/technology/hot.rss`、`.rss`、`top/.rss?t=day` 均返回 **429 Too Many Requests**；`/r/AI/hot.rss` 返回 404。未获得可用真实条目，故 ≥3 Subreddit 的真实信号、中文意译与信息差标注**未在真实数据上跑通**。
2. **无 OAuth 凭证**：OAuth 连接器仅为接口与加密存储预留，未接入真实 Reddit 应用授权；Tier 1 闭环不具备验收条件。
3. **桌面真实页面摘取未演练**：`captureRedditSignal` 仅做类型与页面抽取逻辑准备，未在加载真实 Reddit 帖子页的窗口内执行；返回的可见分数 / Top 评论未在真实 DOM 上回读核对。
4. **采纳→成稿反洗稿 E2E 未跑**：转选题 / 存素材 / 忽略的后端单条流转已由本地夹具覆盖；但“作者填个人观点 → 起草成稿 → 过反洗稿检查”的端到端链路未在真实会话中验证。

> 未填写任何真实 Reddit 标题 / 评论 / 指标作为证据；本地夹具测试不代表真实平台连通性。待具备外网与凭证后，按第 1 节口径补跑并归档脱敏截图 / 回执。

## 5. 遗留接线请求（共享文件，本工单未改；交由 UINT-W3 落地）

1. **路由**：在 session 保护路由组内调用 `registerIntelligenceRoutes(r)`（清单见 `intelligence_sources.go`）。
2. **desktop 证明白名单**：为 Reddit 域名 / 页面摘取补登记项。
3. **技能注册**：把 `BuiltinRedditSignal` 追加进 `builtinSkills`；计数基线 13→14 同步改 `builtin.go checkBuiltinRegistry`（上限 13→14）、`skills/canon_test.go:232`、`app/skills_canon_test.go:214`、`app/skills_completeness_test.go:70`（断言仍校验精确数量与唯一性，不放宽）。
4. **Topics / 页面挂载**：接入 `IntelligencePage` 路由入口。
5. **共享类型导出**：`renderer/lib/types.ts` 增加 `export * from '../../shared/intelligence'`。
6. **IPC 接通**：桌面主进程接通 `captureRedditSignal`；内置浏览面板补「摘取本帖情报」按钮段。
7. **功能开关**：如需 flag，按既有 settings-registry 模式登记；本工单未自建开关。

## 6. 待确认口径

- 来源写接口角色：docs/44 §6.1 标注 Owner/Editor；当前实现取 `requireOwner`。若验收要求 Editor 也可管理来源，需回改 create/patch/refresh 权限。
