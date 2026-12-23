# W20 C-04 Phase 0 安全清退 / 通用化本地尾项 — RC-21 2026-12-23

- **任务**：D-252.6 延续（W19 报告 `docs/42-evidence/RC-21/2026-12-23/w19/c04/report.md`）：逐项评估当前 allowlist 中 deferred/compat 文件与 Phase 0 白名单，只落地**行为等价、无接口/数据破坏、无需 owner 新决策**的局部清退/通用化；高风险/跨端/迁移/默认值变更明确登记为剩余项与边界。
- **仓库根**：`F:\code\project\OPS`
- **执行环境**：Windows / PowerShell 7.6.4；Go 1.24.5；定向 Go 测试在 `server/`，渲染器守卫在 `renderer/`；独立 `GOCACHE=$env:TEMP\go-build-w20-c04`，app 测试经目录锁 `$env:TEMP\ops-w20-app-test.lock` 串行。
- **基线说明**：开工时工作树已存在其他并行任务 / 前序遗留的未提交改动（`.gitignore`、`renderer/pages/agent/*`、`renderer/styles*`、`server/internal/app/agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`agent_tools_workspace.go`、`workspaces.go`、若干 `*_test.go`、`desktop/test/*` 等）；本轮**未读取、未修改、未回退**这些受保护文件。`docs/46`、`shared/`、`docs/04/05/06/08/90` 均未改动；未 commit / push；未新增外部写入或批量能力。

## 1. 结论汇总

- 本轮**未实施业务代码改动**。对 186 条白名单（compat 70 / deferred 114 / registry 2；server 94 / desktop 33 / renderer 59）逐项复核后，未发现满足「行为等价 + 无契约/默认值/数据破坏 + 无需 owner 新决策」门槛的可清退点。
- 已识别的候选派生点（能力矩阵、采集平台范围、外部键前缀、技能全 available 清单、模板 legacy 三平台、指标投影规则、发布校验规格等）要么语义上是「legacy 三平台 / 既有实验态」而非「注册表全部 available」，派生会在未来平台开放时改变继承口径；要么跨服务端/桌面/前端、触及账号或发布链路契约，按 W19 口径与 `docs/46 §11.7` 属后续工单范围，本轮不擅改。
- 收口了 W19 §5 遗留的证据缺口：二级包（crawl / externaldata / layout / mock）定向测试在独立 GOCACHE + 目录锁下干净复跑通过（67 PASS / 0 FAIL），排除了 W19 记录的并行缓存争用导致的链接失败。
- 注册表基线保持不变：6 平台 / 23 形态；`go run ./cmd/ops registry export` 与黄金文件 `registry.golden.json` 逐字节一致；`shared/platform-registry.ts` 数据块与黄金 JSON 一致（双端 parity 守卫 PASS）。

## 2. 本轮已改项

**无业务代码改动、无测试文件改动、无白名单条目增删。**

仅新增本目录证据日志与临时对账产物（`server/test-results/w20-c04-golden-export.json`，与黄金文件一致）。

### 2.1 复核范围与方法

1. 通读 W19 报告、`docs/44` Phase 0（Q-MP-01/08、附录 A 文件清单）、`docs/46` C-04 行与 §11.7、`server/internal/platformfmt/registry.go`、`registry_test.go`、`hardcode-allowlist_test.go`、`testdata/hardcode-allowlist.json`、`testdata/registry.golden.json`、`shared/platform-registry.ts` 及双端守卫用例。
2. 二级包逐文件核对：`crawl/client.go`、`crawl/page.go`、`crawl/sources.go`、`externaldata/preset.go`、`layout/schema.go`、`mock/hot.go`、`skills/builtin.go`、`skills/reddit_signal.go`、`skills/fields.go`。
3. 代表 app 文件抽样核对：`publish_capability.go`、`publish_platform_spec.go`、`creation_format.go`、`creation_template.go`、`metric_projection.go`、`platform_account_sync.go`、`platform_connection.go`、`platform_metrics_refresh.go`、`platform_binding.go`、`checks.go`、`conversion.go`、`conversion_matrix.go`、`admin.go`、`desktop_auth.go`、`publish_state.go`、`writing_derive.go`。
4. 全仓 Go 生产源码（排除 `*_test.go`）扫描平台 ID（`toutiao|wechat_mp|xhs`），确认扫描根之外**无未登记引用**；`shared/` 内既有多平台规则按约束不在本轮改动范围（见 §4）。

### 2.2 白名单对账（守卫强制，非手工结论）

- 条目总数 186；分类：registry 2 / compat 70 / deferred 114。
- 扫描命中 = 登记 1:1；陈旧条目（登记但文件已不存在）0；未登记生产引用 0。由 `TestHardcodeAllowlistCoversAllProductionReferences` 与渲染器 `hardcode-allowlist.test.mjs` 双向守卫保证。

## 3. 验证命令 / 退出码 / 日志

独立 `GOCACHE=$env:TEMP\go-build-w20-c04`；app 测试目录锁串行；`OPS_TEST_ADMIN_URL=postgres://ops:ops_dev_password@127.0.0.1:5440/postgres?sslmode=disable`。

| 命令（工作目录） | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- |
| `go test ./internal/platformfmt/... -count=1 -v`（`server/`） | 0 | 8 PASS / 0 FAIL（含黄金文件一致性、注册表不变量、派生目标、副本守卫） | `c04-platformfmt-baseline.log` |
| `go test ./internal/skills/... -count=1 -v`（`server/`） | 0 | PASS（内置注册表 / 规范向量 / 字段校验 / 差异字段 9 例） | `c04-skills-baseline.log` |
| `node --test tests/hardcode-allowlist.test.mjs tests/platform-registry-parity.test.mjs`（`renderer/`） | 0 | 4 PASS / 0 FAIL（防回流守卫 + 双端注册表 parity） | `c04-renderer-guards-baseline.log` |
| `node scripts/g02-structure-guard.mjs`（仓库根） | 0 | `G-02 PASS routes=111->140 migrations=111->158 deltas=90 exceptions=2` | `g02-structure-guard-baseline.log` |
| `go test ./internal/app -run 'TestRegistry|TestW16ACDPlatformRegistry|TestHC' -count=1 -timeout 300s -v`（`server/`） | 0 | 38 PASS / 0 FAIL / 0 SKIP（含 `/platforms/registry` 只读契约回归、HC-01～31 子集） | `c04-app-targeted-baseline.log` |
| `go test ./internal/crawl/... ./internal/externaldata/... ./internal/layout/... ./internal/mock/... -count=1 -v`（`server/`） | 0 | 67 PASS / 0 FAIL（crawl 15、externaldata 27、layout 4、mock 21） | `c04-secondary-pkg-tests.log` |
| `go vet ./internal/platformfmt/... ./internal/skills/...`（`server/`） | 0 | 无告警 | （终端输出，未另存） |
| 注册表对账：`go run ./cmd/ops registry export` 与黄金文件逐字节比对 | 0 | `GOLDEN_MATCH=yes`；临时产物 `server/test-results/w20-c04-golden-export.json` | （终端输出） |

## 4. 未改项与原因（边界清单）

| 项 | 现状 / 位置 | 未改原因 / 触发条件（含 expand-contract、回滚边界） |
| --- | --- | --- |
| UC-04-3 业务代码平台特判迁移（`server/internal/app` 84 个 compat/deferred 文件，如 `checks.go`、`creation_format.go`、`metric_projection.go`、`cx_builds.go`、`creation_template.go`、`writing_derive.go`、`conversion_matrix.go`、`platform_binding.go`、`platform_metrics_refresh.go`、`publish_state.go` 等） | 注册表已承载平台/形态/通道/指标 schema；发布能力矩阵已由注册表派生（`publish_capability.go`）；形态族归因已多处走 `platformfmt.Family` | 属 L 级通用化重构，跨服务端/桌面/前端；`docs/46 §11.7` 口径为需 owner 确认 Phase 0 清退 + 外部逐平台核对矩阵后另立工单。本轮不擅自改写已批准契约与既有闭环。回滚边界：本轮无改动，无需回滚；后续工单须按 expand-contract 先加注册表字段/查询、再切调用方、保留旧路径只读。 |
| UC-04-4 平台约束迁移（各平台域表 `platform` CHECK、外部账号键正则、来源枚举） | planned 平台（`wechat_channels` / `bilibili` / `youtube`）保持只读、只展示不可建作品 | 仅随 C-05/06/07 开放写入触发；迁移号由主窗口发号；Down 在有新平台数据时拒绝删除。当前不具备开工条件，未触碰迁移与表结构。 |
| 技能「全 available 平台清单」派生（`builtin.go` `builtin:publish_flow`、`reddit_signal.go`） | 静态目录绑定；平台取值经 `fields.go` `ValidPlatform`/`Valid` 启动校验 | 派生化会改变内置目录加载与计数守卫口径：未来新 available 平台将自动继承这些技能，是否继承需 owner 评审；超出 Phase 0 安全尾项范围。登记为 deferred，待后续工单。 |
| 采集 / 同步平台范围派生（`desktop_auth.go` `platforms: ["wechat_mp","xhs"]`、`admin.go` 平台开关矩阵、`platform_account_sync.go`） | 现有采集范围即注册表 `Capabilities.Collect=true` 的两平台；toutiao 采集能力为 false | 该列表是桌面能力协商与 admin 开关矩阵的响应键，改派生会触及账号/桌面契约；且语义是「已验收可采集」而非「注册表 available」。留待 UC-04-3 工单随外部矩阵核对一并收口。 |
| 外部键前缀 / 外部 ID 列映射派生（`platform_connection.go` `platformExternalKeyKinds`、`platform_metrics_refresh.go` 外部 ID 列） | 注册表 `ExternalKeyPrefix` 为前缀；DB 列名（`xhs_note_id` / `wechat_msgid`）未落注册表 | 派生需要新增注册表字段并改 DB 查询路径，属接口/数据语义变更；本轮不做。 |
| 发布校验规格迁移（`publish_platform_spec.go` 标题/正文/标签/外链/联系方式/二维码规则） | 平台特有校验规则；注册表 `MediaDef` 仅承载媒体规格，不含文案/联系规则 | 规则语义与既有验收绑定，直接搬家风险高；待注册表 schema 扩展后按形态收口。 |
| 指标映射注册表化（`metric_projection.go` `metricMappings` / `accountMetricMappings`） | 平台适配器原始字段 → 标准投影列、单位、精度、投影目标；注册表 `MetricsSchema` 为标准漏斗字段 | 映射含适配器原始字段名与投影规则，与观测校验/投影链路强耦合；迁移属 UC-04-3 重型项，留后续工单。 |
| 采集夹具与历史兼容（`crawl/client.go`、`crawl/page.go`、`crawl/sources.go`、`mock/hot.go`） | 既有小红书/公众号域名轮廓识别、头条 RSS/榜单来源 Key、本地模拟热点路由 | compat 分类：随平台适配收口；不影响注册表基线。 |
| `shared/` 内平台规则（`content-conversion.ts`、`cover-build.ts`、`layout-template.ts`、`types.ts`） | 既有多平台/多形态规则与封面规格；生成物 `platform-registry.ts` 仍与黄金文件一致，未手抄漂移 | 本轮按约束不改 `shared/`；留待注册表通用化工单收口。若后续改 `shared/`，必须保持金文件/双端 parity 并在报告说明。 |
| `desktop/src/*` 33 条白名单（适配器、规则包加载、登录策略、发布循环、IPC 等） | 桌面端平台适配与 RulePack 链路 | 跨端 L 级清退，本轮优先仅服务端；不碰桌面主进程逻辑。 |
| 真实平台能力矩阵与注册表声明逐条核对 | 注册表 6 平台 23 形态、通道/指标 schema 本地自洽 | 依赖真实账号 / 外部环境，属外部阻塞；本轮未伪造核对结论。 |
| UC-04-5 通用 `PlatformRulePack` 接口 / 加载器 | 前序已落地（`rulepack-loader.ts` 及其守卫） | 本轮未扩展内置平台私密规则，未新增 RulePack 平台绑定。 |

## 5. 阻塞与未验证项（不隐去）

- 未跑 Go 全量 `./...` 与桌面全量 E2E：与 C-04 直接相关的定向 Go 测试、双端守卫、g02 已绿；全量回归按波次口径在主窗口 / CI 复核。
- 二级包定向测试本轮在独立 GOCACHE + 目录锁下干净通过（见 §3）；W19 记录的 Windows `link.exe` 缓存缺失未复现。
- 外部真实平台闭环（RC-MP-03 / RC-MP-04 / 真实头条号等）维持既有阻塞结论，本轮未触及。
- 技能内置目录、`shared/` 规则、桌面适配器的注册表派生均未实施；不代表其已具备落地条件。

## 6. 红线合规确认

- 未新增「全部起草 / 全部确认 / 全部入库」类无清单按钮或接口；未新增批量执行工具；未开放任何外部平台写入。
- 未删除 / 跳过 / 放宽 HC-01～HC-31 与既有守卫；未删除 `shared/`、`docs/42-evidence/`、`wechat_drafts*.go` 等已登记成果。
- 未改动 `docs/46`、`docs/04/05/06/08/90`、`shared/`；未 commit / push；工作树改动仅限本目录证据与临时对账产物。
- 未在代码、日志、测试数据中写入真实密钥。

## 7. 建议文档回写文本（由 Organizer 处理，本轮未改）

> 以下为拟登记口径，供 Organizer 复核后回写；本轮不直接编辑共享文档。

### 7.1 `docs/90`（决策记录，建议追加一条 D-252.7 或并入 D-252.6 尾注）

```
D-252.7（W20 C-04 Phase 0 安全尾项复核，2026-12-23）：
对 186 条硬编码白名单（registry 2 / compat 70 / deferred 114）逐项复核，
未发现满足「行为等价、无契约/默认值/数据破坏、无需 owner 新决策」门槛的可清退点；
UC-04-3 业务平台特判、UC-04-4 约束迁移、技能全 available 清单派生、采集/同步范围派生、
外部键前缀与指标映射注册表化、发布校验规格迁移均维持 deferred，留后续工单。
W19 二级包缓存争用证据缺口已在独立 GOCACHE + 目录锁下干净复跑通过（67 PASS / 0 FAIL）。
注册表基线不变：6 平台 23 形态，金文件与 shared/platform-registry.ts 逐字节一致。
本轮无业务代码改动、未 commit/push、未新增外部写入或批量能力。
```

### 7.2 `docs/46` §3 总览表 C-04 行（建议在 W19 标记后追加 W20 句）

```
**W20（D-252.7）**：186 条白名单逐项复核，无安全可落地清退点；UC-04-3/4 及上述派生项维持 deferred；
二级包 crawl/externaldata/layout/mock 定向测试干净复跑 67 PASS / 0 FAIL；platformfmt 8 + skills + renderer 4 + g02 + app 定向 38 PASS 全绿；
注册表 6/23 金文件与双端 parity 一致；本轮无代码改动、未提交未推送。
```

### 7.3 `docs/08` UINT-W20（建议登记）

```
UINT-W20（C-04 复核）：完成 allowlist 186 条逐项复核与二级包定向测试补证；
未改动业务代码/接口/迁移/默认值；剩余项沿用 UC-04-3/4 口径，待 owner 确认 + 外部矩阵核对后另立工单。
```

### 7.4 `docs/04 / docs/05 / docs/06`（本轮无契约变化，建议仅补状态注记）

```
C-04 Phase 0 注册表 / 能力矩阵 / 规则包 / 指标 schema 基线维持不变；
业务平台特判与约束迁移尚未落地（UC-04-3/4 deferred），规格文本不做接口字段级回写。
```
