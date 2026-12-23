# W19 C-04 Phase 0 硬编码清退 / 通用化本地尾项 — RC-21 2026-12-23

- **任务**：D-252.6（`docs/90` §4038）：核查并推进 C-04 Phase 0 中可安全落地、符合既有规格与 expand-contract 的本地尾项；高风险架构变更只在本报告说明边界，不擅自扩大范围。
- **仓库根**：`F:\code\project\OPS`
- **执行环境**：Windows / PowerShell 7.6.4；Go 1.26.12；定向 Go 测试在 `server/`，渲染器守卫在 `renderer/`。
- **基线说明**：开工时工作树已存在其他并行任务 / 前序遗留的未提交改动（`.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go` 及本轮并行的 E15/E16/E17/A02/B09 等文件）；本轮**未读取、未修改、未回退**这些受保护文件。`docs/46`、`shared/`、`docs/04/06/08/90` 均未改动；未 commit / push；未新增外部写入或批量能力。

## 1. 结论汇总

C-04 Phase 0 的注册表（6 平台 23 形态）、Go/TS 一致性守卫、发布能力矩阵注册表派生、`/platforms/registry` 只读端点契约回归、RulePack 加载器在前序波次已落地且基线全绿。本轮仅收口一处 Phase 0 防回流守卫的覆盖缺口：**白名单扫描根原先未覆盖 `server/internal` 下的 crawl / externaldata / layout / mock / skills 五个二级包**，共 8 个既有生产源文件含平台 ID 引用但未登记；本轮将其纳入守卫并按三分类登记白名单（纯测试 / testdata 变更，无运行时代码改动）。

业务代码层面的平台特判迁移、指标 / 形态归因通用化、平台约束迁移（UC-04-3 / UC-04-4）仍按既有决策留待后续工单与外部核对，本轮未动，原因见 §4。

## 2. 本轮已改项（2 文件，+47 / -2）

### 2.1 `server/internal/platformfmt/hardcode_allowlist_test.go`

- `hardcodeScanRoots` 追加五个二级服务端包：`server/internal/crawl`、`server/internal/externaldata`、`server/internal/layout`、`server/internal/mock`、`server/internal/skills`。
- 同步更新文件头注释：compat 分类口径补充「采集夹具」，并注明桌面脚本 / 桌面 E2E 夹具属扫描范围之外。
- 守卫逻辑本身未变：生产源文件（`.go/.ts/.tsx`，排除 `*_test.go` / `*.test.*`）命中 `toutiao|wechat_mp|xhs` 必须已登记；白名单不得登记已不存在的文件；类别仅限 `registry/compat/deferred`；禁止重复条目。

### 2.2 `server/internal/platformfmt/testdata/hardcode-allowlist.json`

登记上述 8 个既有引用（白名单条目总数 178 → 186；命中文件数与登记数对账 1:1，无陈旧条目、无未登记文件）：

| 文件 | 分类 | 理由 |
| --- | --- | --- |
| `server/internal/crawl/client.go` | compat | 既有小红书采集 / 回读链路域名轮廓识别（`xhs_page`），随平台适配收口 |
| `server/internal/crawl/page.go` | compat | 既有采集页 `Source.Kind` 判断（`xhs_page` / `wechat_page`），随采集链路收口 |
| `server/internal/crawl/sources.go` | compat | 既有头条 RSS / 榜单来源 Key（`toutiao`），随采集链路收口 |
| `server/internal/externaldata/preset.go` | deferred | 仅注释提及平台取值（`xhs` / `wechat_mp`），无代码特判；外部报表解析模型待注册表通用化 |
| `server/internal/layout/schema.go` | deferred | B-12/D-235 排版模板 legacy 平台模型（含 `xiaohongshu` 旧 key），与注册表体系差异待收口 |
| `server/internal/mock/hot.go` | compat | 本地模拟热点路由 `/mock/hot/toutiao`（测试夹具） |
| `server/internal/skills/builtin.go` | deferred | 内置技能平台绑定（单平台 + 全 available 清单），平台取值经 `fields.go` 注册表校验；全 available 清单待注册表派生 |
| `server/internal/skills/reddit_signal.go` | deferred | `builtin:reddit_signal_synthesis` 全 available 平台清单，待注册表派生收口 |

## 3. 验证命令 / 退出码 / 日志

### 3.1 改动前基线（未产生代码改动，仅确认现状）

| 命令（工作目录） | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- |
| `go test ./internal/platformfmt/... -count=1 -v`（`server/`） | 0 | 8 PASS（含 `TestHardcodeAllowlistCoversAllProductionReferences`） | `c04-platformfmt-tests.log` |
| `go test ./internal/app -run 'TestRegistry|TestW16ACDPlatformRegistry|TestHC' -count=1 -v -timeout 300s`（`server/`） | 0 | 38 PASS / 0 FAIL / 0 SKIP | `c04-app-targeted-tests.log` |
| `node --test tests/hardcode-allowlist.test.mjs tests/platform-registry-parity.test.mjs`（`renderer/`） | 0 | 4 PASS / 0 FAIL | `c04-renderer-guard-tests.log` |
| `node scripts/g02-structure-guard.mjs`（仓库根） | 0 | `G-02 PASS routes=111->140 migrations=111->158 deltas=90 exceptions=2` | `g02-structure-guard.log` |
| 注册表一致性对账 | 0 | `go run ./cmd/ops registry export` 与黄金文件 `registry.golden.json` 逐字节一致；`shared/platform-registry.ts` 数据块与黄金 JSON 一致（6 平台 / 23 形态） | 临时产物 `server/test-results/w19-c04-golden-export.json`、`w19-c04-hits.txt` |

### 3.2 改动后复跑

| 命令（工作目录） | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- |
| `go test ./internal/platformfmt/... -count=1 -v`（`server/`） | 0 | 8 PASS（防回流守卫在扩展根后通过） | `c04-platformfmt-tests-after.log` |
| `go vet ./internal/platformfmt/... ./internal/skills/...`（`server/`） | 0 | 无告警 | （终端输出，未另存） |
| `go test ./internal/skills/... -count=1`（`server/`） | 0 | `ok ops/internal/skills 0.464s` | `c04-skills-tests.log` |
| `node --test tests/hardcode-allowlist.test.mjs tests/platform-registry-parity.test.mjs`（`renderer/`） | 0 | 4 PASS / 0 FAIL | `c04-renderer-guard-tests-after.log` |
| `go test ./internal/app -run 'TestRegistry|TestW16ACDPlatformRegistry|TestHC' -count=1 -timeout 300s`（`server/`） | 0 | `ok ops/internal/app 204.814s`，日志无 FAIL | `c04-app-targeted-tests-after.log` |
| `node scripts/g02-structure-guard.mjs`（仓库根） | 0 | `G-02 PASS routes=111->140 migrations=111->158 deltas=90 exceptions=2` | `g02-structure-guard-after.log` |
| 白名单对账（脚本扫描） | 0 | 命中 186 = 登记 186；陈旧条目 0；未登记 0 | 见 §2.2 对账结论 |

## 4. 未改项与原因（边界清单）

| 项 | 现状 | 未改原因 / 触发条件 |
| --- | --- | --- |
| UC-04-3 业务代码平台特判迁移（`server/internal/app`、`desktop/src`、`renderer` 约 150 个白名单 deferred/compat 文件，如 `checks.go`、`creation_format.go`、`metric_projection.go`、`cx_builds.go`、`creation_template.go` 等） | 注册表已承载平台 / 形态 / 通道 / 指标 schema；发布能力矩阵已由注册表派生 | 属 L 级通用化重构，跨服务端 / 桌面 / 前端；`docs/46 §11.7` 口径为需 owner 确认 Phase 0 清退 + 外部逐平台核对矩阵后另立工单。本轮不擅自改写已批准契约与既有闭环 |
| UC-04-4 平台约束迁移（各平台域表 `platform` CHECK、外部账号键正则、来源枚举；expand-contract，Down 有数据拒绝） | planned 平台（`wechat_channels` / `bilibili` / `youtube`）保持只读、只展示不可建作品 | 仅随 C-05/06/07 开放写入触发；迁移号由主窗口发号；当前不具备开工条件，未触碰迁移与表结构 |
| `shared/` 内平台枚举（`content-conversion.ts`、`cover-build.ts`、`layout-template.ts`） | 既有多平台 / 多形态规则与封面规格 | 本轮按约束不改 `shared/`；留待注册表通用化工单收口（生成物 `platform-registry.ts` 仍与黄金文件一致，未手抄漂移） |
| 技能「全 available 平台清单」派生（`builtin.go` `builtin:publish_flow`、`reddit_signal.go`） | 静态目录绑定；平台取值已由 `fields.go` 注册表 `ValidPlatform` / `Valid` 校验 | 派生化会改变内置目录加载与计数守卫口径，超出 Phase 0 安全尾项范围；登记为 deferred 待后续工单 |
| `desktop/scripts/*`、`desktop/test/*`、`desktop/.tmp/*` 中的平台 ID 引用（观察脚本、E2E 夹具、临时探针） | 工具 / 测试夹具范畴 | 沿用既有守卫口径：测试文件与开发工具不纳入生产特判防回流扫描；未登记进白名单 |
| 真实平台能力矩阵与注册表声明逐条核对 | 注册表 6 平台 23 形态、通道 / 指标 schema 本地自洽 | 依赖真实账号 / 外部环境，属外部阻塞；本轮未伪造核对结论 |
| UC-04-5 通用 `PlatformRulePack` 接口 / 加载器 | 前序已落地（`rulepack-loader.ts` 及其守卫） | 本轮未扩展内置平台私密规则，未新增 RulePack 平台绑定 |

## 5. 阻塞与未验证项（不隐去）

- **二级包定向测试受并发缓存争用未复跑通过**：`go test ./internal/crawl/... ./internal/externaldata/... ./internal/layout/... ./internal/mock/... -count=1` 退出码 1，失败表现为 Windows `link.exe: cannot open file …go-build/2c/…-d: The system cannot find the file specified`（多个并行 agent 共享默认 GOCACHE 导致的链接缓存缺失），**非本轮代码 / 编译错误**。本轮改动仅为守卫测试与 testdata JSON，未改上述包任何运行时代码；为避免进一步干扰共享缓存，未在全局缓存上重跑。建议在干净串行基线（独立 `GOCACHE` 或 CI）复跑该四包定向测试补证。日志：`c04-secondary-pkg-tests.log`。
- 未跑 Go 全量 `./...` 与桌面全量 E2E：与 C-04 直接相关的定向 Go 测试、双端守卫、g02 已绿；全量回归按波次口径在主窗口 / CI 复核。
- 外部真实平台闭环（RC-MP-03 / RC-MP-04 / 真实头条号等）维持既有阻塞结论，本轮未触及。

## 6. 红线合规确认

- 未新增「全部起草 / 全部确认 / 全部入库」类无清单按钮或接口；未新增批量执行工具；未开放任何外部平台写入。
- 未删除 / 跳过 / 放宽 HC-01～HC-31 与既有守卫；未删除 `shared/`、`docs/42-evidence/`、`wechat_drafts*.go` 等已登记成果。
- 未改动 `docs/46`、`docs/04/06/08/90`、`shared/`；未 commit / push；工作树改动仅限 §2 两个文件，证据与日志落在本目录。
