# W14 并行 B · 平台 / 采集类未完成项逐项盘点报告（RC-21）

- 工单：`docs/46 §6` A-02、A-04、A-05、A-06、A-07、A-08、C-01~C-10、D-01、D-02、D-05、E-07、E-13R、E-18
- 盘点日期：2026-12-22（CST, Asia/Shanghai）；执行人：W14-B 子智能体
- 口径：只读核验当前源码 / 迁移 / 测试 / 既有证据目录；本地可补项已最小实现并跑定向测试；未触碰真实账号、平台、凭证、真机、正式环境与 RC 冻结项；未伪造通过、未放宽断言。
- A-03 豁免：≥8h 长跑与真实平台采集已由用户明确豁免验收（见 `docs/42-evidence/RC-21/2026-12-22/w14/soak-exemption.json` 及 A-report），本报告不将其列为未完成，也不写成“已验证通过”。

## 1. 本次本地改动与测试基线

### 1.1 改动文件（仅新增，未改受保护文件）

| 文件 | 类型 | 说明 |
|---|---|---|
| `server/internal/app/w14_b_external_imports_test.go` | 新增测试（`w14_b_` 前缀） | A-02 本地缺口补齐：锁定图片（截图）入口在本导入批次流程内稳定返回 `422 image_import_unavailable` 的拒绝契约；multipart 与 JSON 两条入口各一用例。纯本地、无外部依赖，不改生产代码。 |

> 未改动：`docs/08`、`docs/46`、`AGENTS.md`、`.gitignore`、受保护测试、W13 已提交证据、其他子代理域；工作树中他人遗留的未提交改动（`.gitignore`、`AGENTS.md`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go` 等）未触碰。

### 1.2 定向测试结果（本轮实跑，非长套件）

| 范围 | 命令 | 结果 |
|---|---|---|
| Go 非应用包 | `go test ./internal/externaldata ./internal/reddit ./internal/platformfmt ./internal/skills -count=1` | **PASS**（externaldata 0.086s / reddit 0.076s / platformfmt 0.627s / skills 0.088s） |
| Go 应用包（本域定向） | `go test ./internal/app -count=1 -run 'Test(ExternalImport\|ExternalProvider\|Competitor\|Intelligence\|Video\|MediaAsset\|Precheck\|Bilibili\|PlatformComment\|PlatformSyncComment\|C09\|PlatformAccountSync\|PlatformMetricsRefresh\|PlatformSnapshot\|CreateDraftFromPlatformMirror\|PlatformSyncOperation\|PlatformCommentTicket\|PlatformCommentStageMatrix\|P04Comment\|W14B)'` | **PASS**（17.633s） |
| 新增 W14-B 用例 | `go test ./internal/app -count=1 -run TestW14BExternalImport -v` | **2/2 PASS**（7.924s） |
| 渲染器单测 | `node --test tests/*.test.mjs`（renderer/） | **511 通过 / 0 失败**（34.38s） |
| 桌面单测（本域定向） | `node --test test/c05-wechat-channels.test.cjs test/c06-bilibili.test.cjs test/xhs-rulepack.test.cjs test/rulepack-loader.test.cjs test/platform-collect.test.cjs test/platform-xhs.test.cjs test/platform-wechat-collect.test.cjs test/platform-wechat-mp.test.cjs test/platform-v2-catalog-scope.test.cjs test/local-video.test.cjs test/media-local-video-ipc.test.cjs test/device-connector-manager.test.cjs test/device-connector-runner.test.cjs` | **165 通过 / 0 失败**（1.43s；`.build/` 已 `pnpm build` 刷新） |

> 未跑：全量 E2E、>5 分钟长套件、真实平台链路；临时测试进程均在进程内退出，未留常驻服务（8080/8091/5173 未监听；5440 为既有 dev PostgreSQL，3425 为既有网关，均非本轮启动）。

## 2. 逐项判定总表

判定口径：`已交付(本地)` = 本地代码 + 本地测试闭环，残余仅外部验收；`本地可补(已补)` = 本轮补齐；`外部阻塞` = 缺真实账号 / 资质 / 凭证 / 真机 / 外网；`owner 决策` = 走向或口径待拍板；`红线冻结` = 战略冻结 / planned 不开放写入 / 决策未修订前不得开工。

| 编号 | 项 | 判定 | 本地已交付要点（锚点） | 残余阻塞 / 决策 |
|---|---|---|---|---|
| A-02 | 千瓜 / 蝉妈妈 / 灰豚导入适配层 | **本地可补(已补)**；主体 `已交付(本地)` | 迁移 `00151_external_data.sql`；`server/internal/externaldata/`（parse/preset/provider/credentials/facts/http/ratelimit）；`external_imports.go` 预览/落库；前端 `pages/settings/DataSources.tsx`；`a02-data-sources.test.mjs`；本轮补 image 拒绝守卫 2 用例 | XLSX 解析依赖未批准（`xlsx_unavailable`，外部阻塞）；三家真实导出样例与合规样表未验（外部） |
| A-04 | 公众号认证号 datacube 数据回收 | **红线冻结** + **外部阻塞** | 无 `wechat_datacube.go` 新实现；现存仅个人未认证号 `no_permission` 降级路径与人工录入 | RC-02 未闭环-待认证号（`docs/42-evidence/RC-02/验收报告.md`）；需认证号 + datacube 权限 + IP 白名单；冻结下不开发 flag/适配器 |
| A-05 | 评论授权读取 v2 | **已交付(本地)**；残余 **外部阻塞** | 服务端票据校验 / 阶段矩阵 / 单条限制 / 跨工作区隔离（`platform_comment_facts.go:117`）；测试 `platform_comment_ticket_test.go`（Validator / 阶段矩阵 / 重放·伪造）、`platform_comment_facts_test.go`；前端授权文案与五态回显 `a05-comment-auth-guide.test.mjs` | 真实账号评论回归（RC-04 扩展）未跑；真实评论 DOM / 授权态外部阻塞 |
| A-06 | 三家自动采集 / 官方 API | **已交付(本地)**；残余 **外部阻塞** | Provider 框架：凭证加密、限速、熔断、探测、mock 合同测试（`provider.go`/`provider_ratelimit.go`/`provider_credentials.go`/`provider_facts.go`/`provider_http.go`/`provider_test.go`）；真实三家 disabled，返回 `provider_not_authorized`/`provider_disabled` | 三家均无官方开放 API 或书面授权（`docs/42-evidence/A-06/README.md` 合规结论）；授权/凭据/合规边界待外部 |
| A-07 | Reddit 情报引擎 | **已交付(本地)**；残余 **外部阻塞** + **owner 决策** | 迁移 `00147_intelligence_reddit.sql`；`server/internal/reddit/`（RSS 归一化 / 三维评分 / 风险词 / 预设，OAuth 预留）；情报 API 10 路由 `intelligence_sources.go`；桌面摘取 `in-browse.ts`；前端 `pages/intelligence/IntelligencePage.tsx`；内置技能 `reddit_signal.go`（注册于 `builtin.go:159`） | 真实 RSS 429 / 无 OAuth 凭证 / 真实页面摘取未演练 / 采纳→成稿 E2E 未跑（`RC-MP-01/README.md`）；来源写接口角色 Owner/Editor 口径待 owner 确认（§7.1 #8） |
| A-08 | 竞品大数据分析 | **已交付(本地)**；残余 **外部阻塞** | 迁移 `00152_competitor_analytics.sql`（account/watch/snapshot/ranking/compare/trends/opportunities）；`competitor_accounts.go`/`competitor_watches.go`/`competitor_analytics.go`；前端 Competitor 三面板；`a08-competitor-analytics.test.mjs`；权限隔离与导入闭环测试 | 真实第三方数据源未验；未授权抓取不做；真实对标数据待 A-02/A-06 合规通道 |
| C-01 | 头条补齐 | **owner 决策**（UC-01-1/2）；UC-01-3 对账待 UINT 回写 | 既有两形态（long_article/micro_post）发布包与手动回填；`platformfmt/registry.go:658` 文章 `DeriveTargets`；`registry.go:663` 微头条无反向派生目标 | 走向 A（只读补齐）/ B（API + 双向派生）未拍板（§7.1 #1）；60 条复合验收对账（`docs/04 §12`、`docs/19 §15.3`）由 UINT 回写共享文档 |
| C-02 | 微信第三方平台 | **红线冻结** + **owner 复评** | 无 `wechat_thirdparty*` 文件；D-002 MVP 不接入，D-036/D-237 等多次登记“仍不做”（`docs/90`） | 多租户阶段是否重启第三方代授权需 owner 复评；代授权/计费/SSO 未修订决策前不开发 |
| C-03 | 移动端 SDK / 分享深链 | **owner 决策**（A/B/C）；残余 **外部阻塞** | UC-03-0 现状只读核验完成（`docs/42-evidence/MOBILE-SHARE-AUDIT/README.md`）：`mobile/` 已删、无 PWA/SW/Web Share Target；现役仅公开只读预览 `/preview/{token}` + 桌面 `navigator.share`（含复制/下载降级） | 走向 A 复活轻量壳 / B 公开页 Web Share + 回跳 / C 放弃回写文档 待 owner 拍板；官方 SDK 资质与真机验收外部阻塞 |
| C-04 | 声明式平台底座 Phase 0 | **已交付(本地)**；UC-04-4 随新平台开放触发 | 注册表描述符 + `GET /platforms/registry`（`platform_registry.go`，接线 `server.go:451`）；硬编码白名单守卫 `platformfmt/hardcode_allowlist_test.go`；RulePack 加载器 `rulepack-loader.test.cjs`；能力/指标/形态归因入描述符 | 平台约束迁移（CHECK/外部账号键/来源枚举）随 C-05/06/07 开放写入时 expand-contract；触发条件属 owner 决策；残余通用化随新平台迭代 |
| C-05 | 视频号接入 | **已交付(本地骨架)**；残余 **外部阻塞**；planned **红线冻结** | RulePack `channels.default.json`；发布器 `publish/channels.ts`（只存草稿，`direct_submit_not_supported`）；服务端校验 `wechat_channels.go`（短标题 6–16、雷区、双封面 3:4/16:9）；生态绑定 `00156_account_ecosystem_link.sql` + `ecosystem_link.go`；内置技能 `wechat_channels_hook`；骨架采集 `platforms/channels.ts` | 真实视频号账号 / 扫码 / 公众号↔视频号绑定 / 扩展链接 / 真机回读未验（`RC-MP-03/README.md`）；`platform_account` CHECK 未放开，planned 不开放写入 |
| C-06 | Bilibili 接入 | **已交付(本地骨架)**；残余 **外部阻塞**；planned **红线冻结** | RulePack `bilibili.default.json`；发布器 `publish/bilibili.ts`；四形态校验 `bilibili.go`；指标口径 `bilibili_metrics.go`（coins/danmaku/coin_play/fav_play/triple_rate）；节拍面板 `bilibili-beats`；`c06-bilibili-beats.test.mjs`、`c06-bilibili.test.cjs` | 真实 B站账号 / 填表草稿回读 / 人工投稿指标回读未验（`RC-MP-04/README.md`）；平台 CHECK 未放开；跨平台派生依赖 D-05（本地已交付，见下） |
| C-07 | YouTube 接入 | **红线冻结** + **owner 决策**；残余 **外部阻塞** | 无 `internal/youtube`；注册表中 planned 形态预留 | D-239 架构三选一未拍板；无 Google 账号 / 开发者资质；未拍板前不建适配层 |
| C-08 | Web 端同源演化 | **owner 决策**（可选，默认不做） | `web/` 已按 D-224 物理删除；RC-24 取消；无第二套前端 | 是否另立 Web 端须 owner 单独拍板；默认不恢复，不重启存档半实现 |
| C-09 | 平台账号同步 / 指标刷新实机收尾 | **已交付(本地链路)**；残余 **外部阻塞** | 同步/快照/镜像/草稿溯源/幂等/互斥/partial 续跑 `platform_account_sync.go`；预算闸门回归 `c09_platform_sync_test.go`（waiting_budget / 窗口恢复）；前端门禁与原因文案 `c09-platform-connection.test.mjs` | 真账号同步闭环 / 指标刷新闭环 / 会话失效重登 / 长会话跨天 / 401 时序 / 多页采集 / 时区抽样未真机验（`PLATFORM-SYNC/README.md`）；UC-09-1 平台×能力矩阵本地只读清单可先产（见 §5） |
| C-10 | 小红书自动草稿回填 / 降级 | **已交付(本地 RulePack)**；残余 **外部阻塞** + **owner 决策** | RulePack `xhs.default.json`；加载/校验夹具 `xhs-rulepack.test.cjs`；执行器选择器 / 等待条件最小修正 | 真账号复现取证与真实验收或降级拍板未完成（外部）；降级走 A 人工接管 / B 重试与令牌续签 待 owner（§7.1 #7） |
| D-01 | 视频资产底座 | **已交付(本地)**；残余 **外部阻塞** | 迁移 `00148_video_assets.sql`（work_media_asset/work_video_beat）；资产 API + 预检 `video_assets.go`/`video_assets_routes.go`；beats API；桌面 `media/local-video.ts`（探测/哈希/关键帧降级）；面板 `VideoAssetsPanel.tsx`/`BeatsEditor.tsx`；`video-assets.test.mjs`、`local-video.test.cjs` | 真实大视频探测 / 双封面安全区真机效果 / 真平台渲染未验；转码链路受 D-04 架构未拍板约束 |
| D-02 | 视频数据复盘 | **已交付(本地)**；残余 **外部阻塞** | 迁移 `00150_video_metrics_review.sql`（avg_view_duration_sec/completion_rate_bp/watch_time_sec + 视图/触发器）；导入映射；复盘分桶 `video_review.go`（账号 + 形态 + family）；前端漏斗/时长/互动 + 暂无 `video-review.test.mjs` | 真实平台数据待 C-05/06/07 上线；真实完播/观看时长口径待真机样本核对 |
| D-05 | 视频形态跨平台派生 | **已交付(本地)**；残余 **外部阻塞** | 派生目标 `derive-targets`；beats↔口播稿互转预览；切片清单 `slice-lists`（preview/save/list/delete）；同题复盘 `topic-review`；`video_derive.go`（路由 `server.go:466`）；`d05-video-derive.test.mjs`；前端 `VideoDerivePanel.tsx` | 真实素材 / 转码（D-04 架构未拍板）/ 真跨平台作品未验；planned 平台派生只展示不可建作品 |
| E-07 | S05 小红书 profile 采集 | **已交付(本地)**；残余 **外部阻塞** | profile 阶段 `runXhsProfileStage`（`platform-collect.ts:925`）；`parseXhsProfile` 字段映射 / unknown 夹具单测 `platform-xhs.test.cjs`；desktop-capture 路由 | 真账号复验 profile unknown→succeeded/partial 未跑；真实主页 DOM 回读外部阻塞 |
| E-13R | 设备连接器已知限制收口 | **已交付(本地校验/清单)**；残余 **外部阻塞** + **owner/法务** | UE-13-1 ASCII 强校验 `device_connector_commands.go:1056` + 非 ASCII 422 测试 `device_connector_commands_test.go:180`；UE-13-4 GPL 清单/边界/检查表 `desktop/THIRD-PARTY-NOTICES.md`；版本串观察项 §1.1 | UE-13-2 真机硬禁区 E2E 外部阻塞；UE-13-3 版本 0.1.2 npm vs 0.1.0 exe 自报未升级统一（上游工单）；UE-13-4 GPL 定性待法务复核 |
| E-18 | 客户端验收矩阵 CA-01/02/03 收尾 | **已交付(本地矩阵核验)**；残余 **外部阻塞** | CA-01 27 项矩阵核验 `CA-01-2026-12-21.md`（6 主要路径 / 20 部分覆盖 / 1 阻塞 T-132-27）；凭证保存/不落凭证/撤权守卫源码核验与自动化守卫测试 | 真凭证验收 / 撤权现场 / 隔离工作区与测试成员 / 本机受保护存储环境外部阻塞（`CA-02/README.md`）；状态汇总回写待 UINT |

## 3. 本地可补项说明（本轮已落地）

### 3.1 A-02 图片入口拒绝契约守卫（`w14_b_external_imports_test.go`）

- 缺口：既有 XLSX 不可用有 API 级用例（`TestExternalImportXLSXUnavailable`），但图片（截图）入口 `image_import_unavailable` 仅在 `external_imports.go` 有分支返回，缺 API 级锁定测试。
- 实现：不新增生产逻辑；新增两个用例，分别走 multipart 文件名（`shot.png`）与 JSON 显式 `format=image`，断言 `422` + `image_import_unavailable`。
- 验收：两条用例 PASS（见 §1.2）；`gofmt -l` 无输出，`go vet ./internal/app` 干净。
- 边界：截图核对沿用既有手动核对流程（`metric_screenshot.go` 路径），本入口不另起 OCR 链路；未把图片承诺为可解析格式。

### 3.2 未再制造的改动

- 未发现其他“文档允许、纯本地、无真实外部依赖”的生产代码缺口；既有本地链路均已有单测/夹具覆盖。下列事项不属本地可补：真实平台连通、真机回读、真实凭证、转码/真实素材、未拍板的走向决策。

## 4. 外部阻塞 / owner 决策 / 红线冻结项解阻流程

> 每项含：限制、所需用户配合输入、具体操作步骤（命令 / 环境变量 / 页面路径）、验收标准、预计耗时、可并行前置。命令路径以仓库根 `F:\code\project\OPS` 为准；环境变量默认安全，`OPS_DESKTOP_PLATFORM_AUTO_ADOPT` 验收通过前保持关闭。

### 4.1 A-04 公众号认证号 datacube（红线冻结 + 外部阻塞）

- **限制**：RC-02 暂停推进，保持“未闭环-待认证号”；冻结前不开发新 flag、适配器或自动采集；不读未认证 `.json`/私域接口；不写真实账号数据。
- **所需配合输入**：① 企业/组织主体已微信认证的公众号；② AppID/AppSecret（后台加密配置或环境变量注入，不落文档/日志/git）；③ 微信开发者平台 API IP 白名单加入真实出站 IP；④ 确认是否允许在 RC-21 后重开本工单。
- **操作步骤**：
  1. 启动 dev 依赖：`docker compose -f deploy/docker-compose.dev.yml up -d`（PostgreSQL 5440）。
  2. 后端（显式开启平台相关开关按 `docs/21` 十七点四十四第 1 节；datacube 走既有认证号分支）：`cd server; $env:OPS_DEV='1'; go run ./cmd/ops serve`。
  3. 注入凭证后 `POST /api/v1/accounts/{id}/wechat-credential/test`，确认 `datacube_state=ok`。
  4. 连续 7 天（允许按日补跑）由 RunJobs 同步，核对 `account_metric_daily` ≥7 天 `source='wechat_api'` 真实行。
- **验收标准**：三端点真实返回非 48001；粉丝总数/新增/取关与后台同日同口径；UI 不再显示 `no_permission`；证据脱敏归档（`docs/42-evidence/RC-02/` 续补）。
- **预计耗时**：认证号与权限到位后 M（7 天观察窗口，含按日补跑）。
- **可并行前置**：无（凭证/权限为硬前置）。

### 4.2 A-06 三家自动采集（外部阻塞 + 合规口径已定）

- **限制**：未取得官方 API 凭据或书面授权前不实现自动抓取；不绕过登录/验证码/反爬；第一优先仍是用户自行导出报表导入（A-02）。
- **所需配合输入**：① 千瓜/蝉妈妈/灰豚任一官方开放平台或商务合同授权；② 书面数据范围、调用方式、配额与保留期限；③ 授权结论登记到 `docs/90` 并与 U00-03/D-236 对齐。
- **操作步骤（授权后接线）**：沿用 `secure.Box`（AES-256-GCM）登记凭据；按官方 OpenAPI 补适配器端点映射、请求/响应 schema、错误码对照与 mock 合同测试（成功/429/401/部分失败/熔断/限速间隔）；`external_provider_sync` flag 经特性表登记后再开 DB 闸门；结果按 A-02 `external_account_fact`/`external_work_fact` 落库，逐张确认 + 幂等。
- **验收标准**：mock 合同测试 PASS；超配额降级回手动导入；无明文落库/日志；合规范围书面留痕。
- **预计耗时**：授权到位后 S–M/家。
- **可并行前置**：A-02 导入链路与 Provider 框架已就位，可先评审适配器 schema。

### 4.3 A-07 Reddit 情报引擎（外部阻塞 + owner 决策）

- **限制**：不做未认证 `.json` 强爬；OAuth 仅预留；上下文只注入结构化摘要与用户确认观点，不持久化原帖长文。
- **所需配合输入**：① 可用外网/代理（RSS 不再 429）；② 若走 Tier 1，Reddit 应用 OAuth 凭证；③ owner 确认来源写接口角色（Owner 或 Editor 可建源/改源/刷新）。
- **操作步骤**：配置 ≥3 个英文 Subreddit（≥1 RSS + ≥1 桌面浏览摘取）；跑通 RSS 归一化→三维评分→中文意译→单条采纳选题→填个人观点→起草成稿过反洗稿（HC-24）；桌面摘取在真实帖子页回读可见分数/Top5 评论。
- **验收标准**：真实信号非空且与 Subreddit 相关；采纳→成稿 E2E 闭环；权限矩阵与来源角色口径符合拍板结论；证据脱敏归档 `RC-MP-01/`。
- **预计耗时**：外网/凭证到位后 M。
- **可并行前置**：本地 API、前端、技能与单测已就位；角色口径可先由 owner 拍板。

### 4.4 A-08 竞品大数据分析（外部阻塞）

- **限制**：未授权不抓取平台私域；快照/对标基于导入或已授权数据源。
- **所需配合输入**：合规数据源（A-02/A-06 授权通道或用户导出）；对标账号清单。
- **操作步骤**：录入竞品账号→订阅观测→快照采集→排行/对比/趋势/机会点；CSV 导出；前端三面板核对。
- **验收标准**：工作区隔离；观测/快照可追溯来源；趋势与机会点与样本数据一致；无未授权抓取。
- **预计耗时**：数据源到位后 S–M。
- **可并行前置**：本地 CRUD/分析/前端与权限测试已就位。

### 4.5 C-01 头条补齐（owner 决策 + 对账回写）

- **限制**：走向未拍板前不新增 API 读取或派生链路；既有发布包/手动回填不动。
- **所需配合输入（owner 拍板）**：
  - **A 只读补齐**：仅后台阅读/收益/发布状态只读核对；
  - **B API + 双向派生**：开通头条 API 或授权，打通文章↔微头条双向派生；
  - **C 暂缓**：维持现状，不排期。
- **操作步骤**：拍板后按对应口径建 UINT 工单；UC-01-3 60 条对账由 UINT 对照 `docs/04 §12` 与 `docs/19 §15.3` 逐条勾验并回写 `docs/08`。
- **验收标准**：所选走向的 FR-TT 条目逐条关闭；60 条清单与代码/测试/证据一一对应；不把未验项写成通过。
- **预计耗时**：A 为 M；B 为 L（含 API 与派生）；C 无开发。
- **可并行前置**：60 条清单提取与现状勾验可在本地先出矩阵（交 UINT 回写）。

### 4.6 C-02 微信第三方平台（红线冻结 + owner 复评）

- **限制**：代授权/计费/SSO 未修订 D-002/D-036 决策前不开发；不写第三方账号体系。
- **所需配合输入**：owner 复评是否在多租户阶段重启 FR-M1-07 第三方代授权；若重启，需产品范围（授权矩阵、账号绑定、计费边界）与合规结论。
- **操作步骤**：复评结论登记 `docs/90`；新决策生效后另立 XL 工单，再做授权链路与隔离模型。
- **验收标准**：决策与文档一致；无越权访问；不绕过多租户隔离。
- **预计耗时**：复评 S；重启后 L。
- **可并行前置**：无。

### 4.7 C-03 移动端 SDK / 分享深链（owner 决策 + 外部阻塞）

- **限制**：不恢复第二套前端；不注册未实现的 `ops-xhs://` scheme；公开预览保持只读 24h。
- **所需配合输入（owner 拍板走向）**：
  - **A** 复活轻量移动壳（与 D-224/D-244 冲突，须先修订决策，另立 XL）；
  - **B** 公开页 Web Share（降级复制链接）+ 可选登录回跳；清理残留深链按钮；
  - **C** 放弃并回写文档，保留公开预览，残留按钮随口径清理/标注退役。
- **操作步骤**：拍板后落地对应改动；官方 SDK（UC-03-2）以开放平台资质（CF-P2-MOBILE-01）为前置；真机分享/深链验收在具备手机环境后补跑。
- **验收标准**：所选走向与 D-224/D-244 一致；Web Share 不可用时有复制降级；无未注册 scheme；证据归档。
- **预计耗时**：B 为 S–M；A 为 L 且需决策修订；C 为 S（文档回写）。
- **可并行前置**：现状核验已完成（MOBILE-SHARE-AUDIT）；B 的预览页 Web Share 可作为 C 下可选小项先行评审。

### 4.8 C-04 平台底座残余（随新平台开放触发）

- **限制**：planned 形态只展示不可建作品；不把 planned 改 available；约束迁移只在开放写入时 expand-contract。
- **所需配合输入**：owner 决定先开放哪几个平台（C-05/06/07）；对应写通道与账号约束放开范围。
- **操作步骤**：开放前补平台 CHECK/外部账号键/来源枚举的 expand-contract 迁移（Down 有数据时拒绝）；描述符补齐发布能力/指标桶/RulePack 键；白名单守卫随新硬编码更新。
- **验收标准**：注册表与 DB 约束一致；planned 守卫不被绕过；迁移可回退（空库）。
- **预计耗时**：每平台 S–M。
- **可并行前置**：注册表 API、白名单守卫、RulePack 加载器已就位。

### 4.9 C-05 视频号 / 4.10 C-06 Bilibili（外部阻塞 + planned 冻结）

- **限制**：桌面只存草稿，投稿由人工在创作中心完成；不做验证码绕过/自动打码/批量投稿；planned 不开放写入。
- **所需配合输入**：真实创作者账号（扫码登录态）；公众号↔视频号绑定关系（C-05）；分区/标签/封面等真实页面样本；真机桌面环境。
- **操作步骤**：
  1. 后端：`cd server; $env:OPS_DEV='1'; go run ./cmd/ops serve`；按需 `$env:OPS_DESKTOP_PLATFORM_ENABLED='1'`（进程启动时读取，改后重启）；`OPS_DESKTOP_PLATFORM_AUTO_ADOPT` 保持关闭。
  2. 桌面：`cd desktop; pnpm install --frozen-lockfile; pnpm build:renderer; pnpm start`。
  3. 真实账号登录→连接核对→填表→回读落草稿箱→人工发表→指标回读（播放/完播/转发/红心；投币/弹幕/收藏比/三连/完播）。
  4. 核对回执 accepted 与落库观测一致；预算命中进 `waiting_budget` 并显示下次可继续时间。
- **验收标准**：草稿落箱回读一致；指标字段映射在真实 DOM 复核；失败返回可读原因，不残留忙碌态；证据脱敏归档 `RC-MP-03/`、`RC-MP-04/`。
- **预计耗时**：账号到位后 M/平台。
- **可并行前置**：规则包、服务端校验、指标口径、beats 面板与本地单测已就位；生态绑定 API（C-05）已就位。

### 4.11 C-07 YouTube（红线冻结 + owner 决策 + 外部阻塞）

- **限制**：D-239 架构三选一未拍板前不建适配层；不抓私域/不逆向。
- **所需配合输入**：架构方向（官方 API / 桌面采集 / 其他）；Google 账号与开发者资质；内容范围与合规结论。
- **操作步骤**：拍板后另立工单；按方向补 RulePack/校验/指标/采集骨架。
- **验收标准**：与 C-05/06 同口径的本地骨架 + 本地测试；真实闭环待账号与资质。
- **预计耗时**：决策后 L。
- **可并行前置**：无。

### 4.12 C-08 Web 端（owner 决策，默认不做）

- **限制**：`web/` 已删，不恢复存档半实现；不引入第二套浏览器前端。
- **所需配合输入**：owner 是否立项独立 Web 端；若立项，需与 D-224 单一前端决策修订配套。
- **验收标准**：决策文档与代码一致；无并行双前端漂移。
- **预计耗时**：立项后 L。
- **可并行前置**：无。

### 4.13 C-09 同步/指标刷新实机收尾（外部阻塞）

- **限制**：观测不自动转正式指标；无批量执行入口；逐张确认；不绕过程序化预算闸门。
- **所需配合输入**：真实小红书/公众号账号与会话；真机桌面；跨天观察窗口；失效会话与重登条件。
- **操作步骤**：
  1. 按 §4.9 起后端/桌面，开启 `OPS_DESKTOP_PLATFORM_ENABLED`，自动采用保持关闭。
  2. 账号同步（增量）→ 作品镜像落库；指标刷新逐条写入观测；会话失效进入 `waiting_login`，本机重登后恢复。
  3. 长会话跨天核对预算窗口恢复；多页采集与时区抽样抽查。
- **验收标准**：发现/详情/观测计数与 `platform_sync_operation.counters` 一致；401/风控有可读原因；重登不要求重复建连；证据脱敏归档 `PLATFORM-SYNC/`。
- **预计耗时**：账号到位后 M。
- **可并行前置**：本地链路、预算回归、前端门禁文案已就位；UC-09-1 平台×能力矩阵可先出本地只读清单（§5）。

### 4.14 C-10 小红书草稿回填 / 降级（外部阻塞 + owner 决策）

- **限制**：不绕过登录/验证码；降级不得承诺自动发布。
- **所需配合输入**：真实账号复现环境；owner 拍板降级方向：**A** 人工接管（OPT-U03 口径）；**B** 有限重试 + 令牌续签。
- **操作步骤**：复现 `draft_save_failed` 原始回执/页面 DOM；按拍板方向修执行器选择器/等待条件；真机验证草稿落箱或人工接管路径。
- **验收标准**：失败原因可读；降级路径与拍板口径一致；证据归档（RC-25 续补）。
- **预计耗时**：复现后 S–M。
- **可并行前置**：RulePack 与夹具校验已就位。

### 4.15 D-01 / 4.16 D-02 / 4.17 D-05 视频域残余（外部阻塞 + 架构前置）

- **限制**：planned 平台派生只展示不可建作品；候选 beats/切片不落库，用户确认后才走既有 PUT 保存；转码不绕过 D-04 架构决策。
- **所需配合输入**：真实视频素材（大文件探测/关键帧/双封面安全区）；真实平台数据（D-02）；D-04 转码架构拍板；跨平台目标作品（依赖 C-05/06/07）。
- **操作步骤**：真机探测媒体→资产/beats 落库→派生建议→互转预览→切片清单→同题复盘；指标按真实样本核对完播/观看时长/互动。
- **验收标准**：资产哈希/去重一致；预览与落库一致；无数据时显示“暂无”；派生不越 planned 限制。
- **预计耗时**：素材/架构到位后 M/域。
- **可并行前置**：迁移、API、互转/切片/复盘逻辑与本地测试已就位。

### 4.18 E-07 小红书 profile 复验（外部阻塞）

- **限制**：profile 阶段只读；不采集未绑定作品。
- **所需配合输入**：真实小红书账号主页；真机桌面浏览页。
- **操作步骤**：连接核对→进入主页→profile 阶段回读昵称/粉丝/简介；unknown 字段保持 null，不伪造。
- **验收标准**：状态 `succeeded`/`partial` 与真实字段一致；夹具映射与真实 DOM 复核；证据归档。
- **预计耗时**：账号到位后 S。
- **可并行前置**：本地实现与夹具单测已就位。

### 4.19 E-13R 设备连接器收口（外部阻塞 + 法务/上游）

- **限制**：真机硬禁区不得自动化绕过；不连接未授权设备。
- **所需配合输入**：真机 E2E 环境（UE-13-2）；法务对 GPL 定性的复核结论；上游 phonebeam 版本串升级或锁定说明（UE-13-3）。
- **操作步骤**：真机走连接/握手/受控命令；核对 ASCII 校验拒绝非 ASCII；GPL 清单逐项复核；版本串与 npm/二进制核对。
- **验收标准**：真机禁区无自动化越权；清单/边界与法务结论一致；版本差异有登记口径。
- **预计耗时**：真机 S；法务/上游视外部排期。
- **可并行前置**：ASCII 校验与清单已就位。

### 4.20 E-18 真凭证 / 撤权现场（外部阻塞）

- **限制**：不在真实生产账号外业务上操作；不写入明文凭证；证据脱敏复扫 0 命中。
- **所需配合输入**：隔离测试工作区 + 测试成员；本机受保护存储可用环境（safeStorage/DPAPI）；真实平台账号登录态；服务端默认安全开关（自动采用关闭）。
- **操作步骤**：隔离工作区登录→填凭证→检测连接→读取一次观测；核验本机加密落盘、服务端只存哈希/加密列、响应只回掩码；撤权后核验凭证清除/连接失效。
- **验收标准**：磁盘/日志/响应无明文；撤权后不可再读；证据按 `CA-02/README.md` 归档。
- **预计耗时**：环境到位后 M。
- **可并行前置**：CA-01 矩阵核验与守卫测试已就位。

## 5. 供 Organizer 写入 docs/46 §7.3 / §11 的清单摘要

### 5.1 分类汇总（22 项）

| 分类（主判定） | 数量 | 编号 |
|---|---|---|
| 已交付(本地)，残余外部验收 | 15 | A-05、A-06、A-07、A-08、C-04、C-05、C-06、C-09、C-10、D-01、D-02、D-05、E-07、E-13R、E-18 |
| 本地可补(已补) | 1 | A-02（本轮补 image 拒绝守卫 2 用例） |
| owner 决策（走向/口径待拍板，主判定） | 3 | C-01、C-03、C-08（A-07 来源角色、C-10 降级方向为附带 owner 子项） |
| 红线冻结 / 决策未修订前不开工 | 3 | A-04、C-02、C-07（C-05/C-06 planned 写入约束、C-08 不恢复第二前端为附带冻结口径） |

> 计数口径：按“主判定”归类；同一项可同时带残余外部阻塞、owner 子项或 planned 冻结约束，精确归属以 §2 总表为准。外部阻塞项均已在本地就位链路/框架/夹具，仅缺真实账号、资质、凭证、真机或外网。

### 5.2 待 owner 拍板清单（§7.3 候选）

| # | 编号 | 决策点 | 选项 | 关联红线/前置 |
|---|---|---|---|---|
| 1 | C-01 | 头条补齐走向 | A 只读 / B API+双向派生 / C 暂缓 | 60 条对账随 UINT 回写 |
| 2 | C-03 | 移动端分享/深链走向 | A 轻量壳 / B 公开页 Web Share+回跳 / C 放弃回写 | A 须修订 D-224/D-244；SDK 待资质 |
| 3 | C-02 | 是否重启微信第三方代授权 | 重启 / 维持不做 | 须修订 D-002/D-036 决策 |
| 4 | C-07 | YouTube 架构方向 | 官方 API / 桌面采集 / 暂缓 | D-239 三选一 + Google 资质 |
| 5 | C-08 | 是否立项 Web 端 | 立项 / 维持单前端 | 不恢复 `web/` 存档半实现 |
| 6 | C-10 | 小红书草稿降级方向 | A 人工接管 / B 有限重试+续签 | 真账号复现前置 |
| 7 | A-07 | 情报来源写接口角色 | Owner / Editor | 与权限矩阵一致 |
| 8 | C-05/06 | 先开放哪个平台写入 | 视频号 / B站 / 延后 | planned 约束 expand-contract |

### 5.3 待外部配合清单（§11 候选）

| 编号 | 外部前置 | 配合方 | 验收证据目录 |
|---|---|---|---|
| A-04 | 认证公众号 + datacube 权限 + IP 白名单 | owner / 微信平台 | `RC-02/` |
| A-06 | 三家官方 API 授权 / 书面合同 + 合规边界 | owner / 三方商务 | `A-06/` |
| A-07 | 可用外网 +（可选）OAuth 凭证；角色口径 | owner | `RC-MP-01/` |
| A-08 | 合规竞品数据源 | owner | 待建 |
| C-05 | 真实视频号账号 + 扫码 + 绑定关系 | owner | `RC-MP-03/` |
| C-06 | 真实 B站创作者账号 | owner | `RC-MP-04/` |
| C-09 | 真账号闭环 + 长会话/失效重登/多页/时区样本 | owner | `PLATFORM-SYNC/` |
| C-10 | 真账号复现环境 | owner | `RC-25/` 续补 |
| D-01/02/05 | 真实素材/真实平台数据/D-04 转码架构 | owner / 架构决策 | 待建 |
| E-07 | 真实小红书主页 | owner | 待建 |
| E-13R | 真机环境 + 法务复核 + 上游版本串 | owner / 法务 / 上游 | `THIRD-PARTY-NOTICES.md` |
| E-18 | 隔离工作区 + 测试成员 + 受保护存储环境 | owner | `CA-02/` |

### 5.4 待 UINT 回写共享文档清单（本工单未改）

- `docs/04`：C-01 60 条验收对账、C-03 FR-M10-08 退役口径、C-10 降级口径。
- `docs/08`：本域各项本地交付/外部阻塞状态与证据索引。
- `docs/35`：平台/采集用例 blocked/退役状态同步。
- `docs/06`：C-04 注册表能力/约束迁移、D-02 视频复盘字段。
- `docs/90`：C-02 第三方平台复评、A-06 授权合规边界、C-07 架构方向决策。

## 6. 未验证项与风险

- 未跑真实平台链路、真机 E2E、>5 分钟长套件；本地夹具/单测不代表真实平台连通性。
- 桌面 `.build/` 为本轮 `pnpm build` 刷新；未做打包安装版实测（F-06 口径）。
- A-03 长跑/真实采集按用户豁免不计入未完成，本报告未将其表述为已验证通过。
- 工作树存在他人遗留未提交改动；本轮未读取其内容、未并入本次改动清单。
- 证据目录中 RC-MP-04 早期备注“D-05 未开工”为历史时点结论；当前代码 D-05 本地链路已交付（§2 D-05 锚点为准）。
