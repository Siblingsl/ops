# W22 C-04「只做低风险清退」切片证据报告

- 任务切片：W22 C-04（RC-21 收口）
- 基线：`main @ 1a01673b`
- 执行口径（用户已明确选择）：**只做低风险清退**——仅清理可证明无行为 / 接口 / 迁移 / 默认开关影响的平台特判、死分支 / 兼容薄层，并补守卫 / 回归；不改接口契约、不做 expand-contract 迁移、不改默认开关。重型清退 / 迁移（UC-04-3 大规模业务平台特判、UC-04-4 约束 / 账号键迁移）继续等外部平台矩阵，不擅改。
- 执行约束：未 commit / push；未 stage；未触碰受保护未提交文件；未删 / 跳 / 改 HC 测试；未写真实密钥；未访问外网；未改动 `docs/04/05/06/08/90/46`。

## 1. 结论（先说结果）

**本切片低风险清理项：0 项。**

按「可证明行为等价、无接口 / 迁移 / 开关影响」的标准重新审计后，未发现可安全删除的生产代码、不可达分支或重复过期兼容薄层。扫描与逐处核对列出的候选全部为**保留**，理由与证据见 §3。

- 本切片**未改动任何业务代码、测试、配置默认值或迁移文件**；未新增 / 删除既有守卫断言。
- 现有防回流守卫（前后端硬编码白名单、注册表黄金一致性 / 计数 / 查询契约、结构守卫、路由权限）已覆盖本切片涉及的平台特判面；本切片无可补充的新增守卫点（理由见 §5）。
- 验证：定向 Go 测试（platformfmt / skills / crawl / app 平台子集）全 PASS；`go vet`、`go build ./...`、renderer `typecheck` 通过；路由权限 677 条核对通过。`g02` CLI 与其 4 条 renderer 单测失败，根因是**在途 B-11 / agent-grant 迁移尚未在 `docs/90` 登记决策 D-255**，属他波次在途基线条件，**非本切片引入**，且受保护文件不可改动，详见 §6。

## 2. 审计范围与方法

### 2.1 复核对象

- 服务端注册表：`server/internal/platformfmt/`（registry.go / matrix.go / testdata 黄金 JSON / 守卫测试）。
- 共享层：`shared/platform-registry.ts`（查询函数契约）。
- 前端守卫：`renderer/tests/hardcode-allowlist.test.mjs`、`renderer/tests/platform-registry-parity.test.mjs`。
- 服务端 / 桌面 / 前端平台特判与兼容薄层：`server/internal/app`、`server/internal/crawl`、`server/internal/externaldata`、`server/internal/layout`、`server/internal/mock`、`server/internal/skills`、`server/cmd/ops*`、`desktop/src`、`renderer/{components,layout,lib,pages}`。
- 白名单基线：`server/internal/platformfmt/testdata/hardcode-allowlist.json`，共 **186** 条（compat 70 / deferred 114 / registry 2）。

### 2.2 判定标准

候选必须同时满足：
1. 无生产调用方（或仅测试引用），且不被外部契约（HTTP 响应、注册表黄金 JSON、共享类型 / 查询函数、桥 IPC 类型）引用；
2. 删除 / 合并不改变平台可见行为、公开接口签名、默认开关取值、数据库结构或迁移语义；
3. 不属于 UC-04-3 / UC-04-4 待收口的业务平台特判或账号键迁移层。

凡涉及真实业务行为、外部平台适配、既有测试断言或内部契约面的，一律保留并列入重型剩余项。

### 2.3 扫描方法

- 用只读脚本（置于 agent 工作区，未入库）扫描服务端 Go 生产文件导出标识符，按全模块（含测试）词法引用计数，计数 ≤1 者列为候选；再逐处人工核对调用链与契约归属。
- 用只读脚本复核白名单登记条目与扫描命中的双向对账（登记 ⊆ 命中、命中 ⊆ 登记），核对无缺失文件、无未登记命中。
- 注册表侧由既有 `TestRegistryGolden` / `TestRegistryCounts` / `TestRegistryInvariants` / `TestRegistryAPICopies` / 注册表一致性守卫锁定。

## 3. 候选审计表（保留 / 清理理由与证据）

| # | 候选（位置） | 类型 | 调用链 / 测试证据 | 处置 | 保留理由 |
|---|---|---|---|---|---|
| A | `crawl.HotSource` 接口（`server/internal/crawl/sources.go:23-27`） | 孤儿声明性接口 | 全仓库词法引用仅定义处 1 次；无类型标注、无 `var _ HotSource = ...` 断言、无测试引用。其实现方 `Adapter` 结构体在 `app/crawl.go:191`、`app/references.go:312` 构造并调用 `Fetch` / `FetchPage`，**结构体与方法是活的**，仅接口类型未被引用。 | **保留（观察项）** | 属 internal 包声明性抽象，归 UC-04-3 源选择收口范围；删除会缩小内部包导出面，行为收益为零。按保守口径不为凑数删除；后续源选择迁移落地时再决定是否保留该抽象类型。 |
| B | `persistToutiaoDataPreferences` 旧入口兼容包装（`server/internal/app/dataprefs.go:292`） | 旧入参兼容薄层 | 生产调用方 0；仅 4 处测试引用：`toutiao_platform_test.go:349`、`toutiao_learning_acceptance_test.go:300 / 318 / 361`。方法内部委托通用实现 `persistPlatformDataPreferences`（`dataprefs.go:297`），无重复分桶逻辑。 | **保留** | 旧入口名兼容薄层，属 UC-04-3 待收口；删包装需同步改写既有测试断言，违反「不删除既有断言」。生产侧已走通用实现，旧名仅由兼容测试挂住。 |
| C | `platformfmt.MetricsBucket` 辅助函数（`server/internal/platformfmt/registry.go:390`） | 注册表 API 辅助 | 外部生产引用 0；仅 `registry_test.go:373` 调用。`FormatDef.MetricsBucket` 字段出现在注册表黄金 JSON 与共享类型契约内（字段是契约面）。 | **保留** | 注册表 API 契约面，由 `TestRegistryAPICopies` 锁定；删函数收窄内部 API，且无行为等价收益。 |
| D | `shared/platform-registry.ts` 的 `formatLabelOf` 查询函数 | 共享查询函数 | 无前端 / 桌面生产调用；仅 `platform-registry-parity.test.mjs` 与生成器 `gen-platform-registry.mjs` 镜像引用。生成器按模板重新产出该函数，属共享查询契约的一部分。 | **保留** | 共享层查询契约面；删函数会破坏生成器—共享层—守卫的一致性，收益为零。 |
| E | 白名单 4 个大小写未命中条目：`app/agent_projection.go`、`app/dataprefs.go`、`renderer/components/xhs-cards.tsx`、`renderer/lib/platform-bridge.ts` | 大小写敏感对账误报 | 守卫正则 `toutiao\|wechat_mp\|xhs` 大小写敏感；这 4 个文件以 camelCase 标识 / 桥方法名绑定平台：`projectToutiaoPack`、`persistToutiaoDataPreferences`、`XhsCardMaker`、`openXhsManualImageFolder` / `DesktopXhs*`。仍属平台特判登记范围，**非 stale 条目**。 | **保留** | 条目登记的是平台绑定关系，不是小写字面量；删除条目会使后续真实字面量漏登记。 |
| F | `ai.Message.MarshalJSON`（`server/internal/ai/client.go:53`） | 接口实现方法 | 扫描计数 1 为定义处；实际经 `encoding/json`  marshaling 接口分发调用，非死代码。 | **保留** | 接口方法，运行时经 json 编码器调用；删除会破坏消息序列化契约。 |
| G | 其余 180+ 白名单条目（发布包 / 预览 / 渠道 / 偏好 / 采集 / 登录 / 桌面临桥等业务平台特判） | deferred / compat 业务特判 | 均对应真实业务行为或外部平台适配，分布在 publish_* / preview_* / wechat_* / xhs_pack / crawl / hot / dataprefs / desktop 桥等文件。 | **保留，列入重型剩余项** | 涉及业务行为与外部平台矩阵，按用户口径不擅改；须等 UC-04-3 / UC-04-4 与外部平台矩阵到位后统一收口。 |

### 3.1 对账结果（防回流基线）

- 白名单登记条目：186；扫描命中文件：182；「登记但未命中」4 条，全部为 §3-E 的 camelCase 误报；「命中但未登记」0 条；登记文件缺失 0 条。
- 注册表：6 平台（3 available：wechat_mp / xhs / toutiao；3 planned：wechat_channels / bilibili / youtube），共 23 形态；黄金 JSON 与共享 TS 逐字段一致（一致性守卫 PASS）。

## 4. 改动文件清单

**代码 / 测试 / 配置 / 迁移改动：无。**

本切片未创建、删除或修改任何 `server/`、`renderer/`、`shared/`、`desktop/src/`、`deploy/` 下的源文件；未改动 `docs/04/05/06/08/90/46`；未 stage 任何文件。

证据产物仅落在本目录（日志 + 本报告）：

| 文件 | 内容 |
|---|---|
| `c04-platformfmt-baseline.log` | platformfmt 包定向测试 |
| `c04-skills-baseline.log` | skills 包定向测试 |
| `c04-crawl-baseline.log` | crawl 包定向测试 |
| `c04-app-targeted.log` | app 平台 / 账号 / 偏好 / 采集 / 发布能力定向子集 |
| `c04-go-vet.log` | 相关包 `go vet` |
| `c04-go-build.log` | `go build ./...` |
| `c04-renderer-guards-baseline.log` | 前端硬编码白名单 + 注册表一致性守卫单测 |
| `c04-renderer-unit.log` | renderer `test:unit` 全量 |
| `c04-renderer-typecheck.log` | renderer `typecheck` |
| `c04-g02.log` | 结构守卫 CLI |
| `c04-route-permissions.log` | 路由权限清单核对 |

## 5. 守卫 / 回归说明

- 现有守卫覆盖情况：
  - 前后端两侧硬编码白名单守卫（服务端 `TestHardcodeAllowlistCoversAllProductionReferences`；前端 `hardcode-allowlist.test.mjs`）：拦截未登记的平台字面量回流。
  - 注册表一致性 / 计数 / 查询契约守卫（`platformfmt` 测试 + `platform-registry-parity.test.mjs`）：锁定平台 / 形态 / 通道 / 家族与共享层逐字段一致。
  - `g02-structure-guard.mjs`：结构、路由、导航与未登记增量守卫。
  - `check-route-permissions.mjs`：路由清单与守卫 / 工作区 / 审计可疑项核对。
- 本切片**未新增**守卫或回归用例：现有面已覆盖本切片涉及的特判与契约；候选 A–D 属待收口兼容 / 抽象层，而非回流字面量，补充专用死代码守卫收益低且易误伤。若后续 UC-04-3 收口，可再评估是否为孤儿抽象 / 旧入口补编译期断言。

## 6. 验证命令、结果与退出码

> 独立构建缓存：`GOCACHE=%TEMP%\go-build-w22-c04`；app 定向测试按现有锁约定占用 `%TEMP%\ops-w22-c04-app-test.lock`，避免与并发 `ops_test` 冲突。

| # | 命令 | 结果 | 退出码 | 日志 |
|---|---|---|---|---|
| 1 | `go test ./internal/platformfmt/... -count=1 -v` | 8 PASS / 0 FAIL | 0 | `c04-platformfmt-baseline.log` |
| 2 | `go test ./internal/skills/... -count=1 -v` | 9 顶层用例全 PASS（含子用例）/ 0 FAIL | 0 | `c04-skills-baseline.log` |
| 3 | `go test ./internal/crawl/... -count=1 -v` | 15 PASS / 0 FAIL | 0 | `c04-crawl-baseline.log` |
| 4 | `go test ./internal/app/... -count=1 -run 'TestW16\|TestC10\|TestToutiaoFormat\|TestD232Publish\|TestP4\|TestCL06\|TestBE02\|TestA102\|TestAccountFormat\|TestProfileWrite' -v` | 100 PASS / 0 FAIL，`ok ops/internal/app 18.566s` | 0 | `c04-app-targeted.log` |
| 5 | `go vet ./internal/platformfmt/... ./internal/skills/... ./internal/crawl/... ./internal/externaldata/... ./internal/layout/... ./internal/mock/... ./internal/app/...` | 无告警 | 0 | `c04-go-vet.log` |
| 6 | `go build ./...` | 构建通过 | 0 | `c04-go-build.log` |
| 7 | `node --test tests/hardcode-allowlist.test.mjs tests/platform-registry-parity.test.mjs`（renderer） | 4 PASS / 0 FAIL | 0 | `c04-renderer-guards-baseline.log` |
| 8 | `pnpm test:unit`（renderer） | 535 用例：531 PASS / **4 FAIL** | 1 | `c04-renderer-unit.log` |
| 9 | `pnpm typecheck`（renderer） | 类型检查通过 | 0 | `c04-renderer-typecheck.log` |
| 10 | `node scripts/g02-structure-guard.mjs` | **失败**，见 §6.1 | 1 | `c04-g02.log` |
| 11 | `node scripts/check-route-permissions.mjs` | 677 条路由；no_guard=405 no_ws=333 no_audit=520 未找到=0 | 0 | `c04-route-permissions.log` |

### 6.1 已知失败（非本切片引入）

- **`g02` CLI 退出 1；renderer `test:unit` 4 条失败（用例 314 / 316 / 319 / 322，均 `g02-structure-guard.test.mjs`）**，根因同一：
  > `DECISION_NOT_FOUND: docs/90 不存在决策 D-255（migration:00160_agent_grant_summary_action.sql:added）`
- 背景：在途 B-11 / agent-grant 波次新增迁移 `server/internal/db/migrations/00160_agent_grant_summary_action.sql`（未跟踪文件）及其测试，但尚未在 `docs/90` 登记对应决策记录（当前最新为 D-254）。结构守卫要求工作树增量逐项回链 `docs/90`，故拦截。
- 归属：该决策登记属 B-11 在途波次的收尾步骤；`docs/90` 与相关受保护测试文件在本切片不可改动。本切片未触碰上述任何文件，**失败与 C-04 清退无关**。待 B-11 波次补登 D-255 后，`g02` 与这 4 条单测应恢复绿色。
- 路由清单核对：677 条路由与 `docs/acceptance/route-permissions.json` 一致，未找到 0；本切片未增删路由。

## 7. 重型剩余项与外部阻塞边界

### 7.1 继续等待外部平台矩阵（不得擅改）

- **UC-04-3 大规模业务平台特判**：发布包组装 / 打包 / 校验、公开预览、渠道 / 草稿、偏好分桶、采集解析、登录与桌面临桥等文件中的平台分支与旧封装（白名单 compat / deferred 主体）。
- **UC-04-4 约束 / 账号键迁移**：账号键、形态约束与历史数据兼容窗口相关的迁移层。
- 边界：上述收口涉及真实业务行为、外部平台适配与数据兼容，必须在外部平台矩阵到位、按项目流程确认后统一推进；本切片不做 expand-contract、不改接口契约、不改默认开关。

### 7.2 观察项（留待后续波次评估）

- §3-A `crawl.HotSource` 孤儿接口：源选择迁移落地时再定保留 / 删除。
- §3-B `persistToutiaoDataPreferences` 旧入口包装：待 UC-04-3 收口时连同兼容测试一并评估。
- §3-C / §3-D 注册表与共享层未被生产调用的辅助 / 查询函数：随注册表 API 面统一梳理。

## 8. 未验证项与已知风险

- **未跑全量 app 套件**：本切片仅跑平台 / 账号 / 偏好 / 采集 / 发布能力定向子集（100 PASS）；全量 `go test ./internal/app/...` 未在本切片执行，存在与在途 B-11 改动耦合的未覆盖项风险。
- **桌面 E2E 未跑**：`renderer/e2e/` 桌面 Playwright 用例未执行；本切片无前端 / 主进程改动，E2E 不在定向验证范围。
- **g02 / 4 条 renderer 单测保持红色**：依赖 B-11 波次补登 D-255；本切片无法解除该阻塞。
- **证据局限**：死代码扫描基于词法引用计数与人工核对；跨包动态分发、反射或注册表注册路径未逐一穷举，候选 A–D 已按保守口径保留。
