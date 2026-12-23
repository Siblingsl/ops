# W19 A-02：XLSX 解析依赖安全评审 + `ParseXLSX` 解析链路与导入测试

- 任务编号：W19 A-02（docs/46 A-02，外部数据导入模块；`server/internal/externaldata/`）
- 决策依据：docs/90 D-252.2（owner 批准：先做依赖安全评审并登记批准记录，评审通过后才允许改 `go.mod/go.sum`；引入 XLSX 解析库并实现 `ParseXLSX`）
- 执行环境：Windows（ASUS），Go 1.26.12（`GOTOOLCHAIN=go1.26.12`），本地 PostgreSQL 5440；测试使用独立 `GOCACHE`（agent 工作区下 `gocache`），未清理全局共享缓存
- 日期：2026-12-23
- 状态：**代码本地实现 + 定向测试通过；三家真实脱敏样表外部未验（如实登记）**

---

## 1. 改动文件清单

| 文件 | 变更 | 说明 |
| --- | --- | --- |
| `server/internal/externaldata/parse.go` | 修改 | 抽出 CSV/XLSX 共用的 `buildResult` / `processRow`；实现 `ParseXLSX`（读盘 → 打开工作簿 → 首表 → 表头 → 逐行归一）；新增 `ErrMalformedXLSX`（`malformed_xlsx`）、`headerBlank`；解析边界 `defer/recover` 收口库内部 panic |
| `server/internal/externaldata/w19_a02_xlsx_test.go` | 新增 | XLSX 夹具（测试内用 excelize 写入 → 读回）+ 契约 / 错误分支用例 |
| `server/internal/externaldata/parse_test.go` | 修改 | 旧 `TestParseXLSXUnavailable`（`xlsx_unavailable`）替换为损坏包 `malformed_xlsx` 与空输入用例 |
| `server/internal/app/external_imports_test.go` | 修改 | 新增 XLSX 预览 → 提交落库 → 重复提交幂等端到端最小链路；损坏包 422 分支；测试内 XLSX 夹具 helper |
| `server/internal/app/w14_b_external_imports_test.go` | 修改（仅注释） | 用例名称引用由旧 XLSX 不可用用例改为新 XLSX 用例；无生产逻辑改动 |
| `server/go.mod` | 修改 | 直接依赖 `github.com/xuri/excelize/v2 v2.11.1`；5 个间接依赖（见 §2.4） |
| `server/go.sum` | 修改 | 上述模块 `h1:` / `/go.mod` 校验和，共 +12 行（仅新增，无删除、无版本降级） |

未改动：`shared/`、`docs/`（除本证据目录）、`desktop/`、`renderer/`、`deploy/`；未 commit / push；未触碰 `.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`需求.txt`、`debug.log`、`server/test-results/*`、`docs/46`。

---

## 2. 依赖选型安全评审记录

> 顺序：先完成评审并记录结论，**评审通过后**才改 `go.mod/go.sum`。评审口径：候选库 / 版本 / 许可证 / 维护状态 / 已知漏洞 / 纯解析（无宏、无网络、无代码执行）/ 锁文件与回滚口径。

### 2.1 候选对比

| 候选 | 版本 / 发布时间 | 许可证 | 维护状态 | 结论 |
| --- | --- | --- | --- | --- |
| `github.com/xuri/excelize/v2` | v2.11.1（proxy `@latest`，2026-11-02） | BSD 3-Clause（LICENSE 已核：`Copyright (c) 2016-2026 The excelize Authors`） | 活跃维护，近期仍有发版；纯 Go | **通过（附条件，见 §2.5）** |
| `github.com/tealeg/xlsx` | v1.0.5（proxy `@latest`，2019-10-01） | BSD 3-Clause | 近 7 年未发版，`go 1.12` 模块口径，无安全补丁响应；XLSX 特性支持有限 | **拒绝**（维护停滞，不满足持续安全跟进要求） |
| 标准库手写（`archive/zip` + `encoding/xml`） | — | 项目自有代码 | 零新依赖，但需自行实现共享字符串表 / 内联字符串 / 日期类型 / 工作表选择，自有解析面更大 | 备选；本轮按 D-252.2 批准口径选用成熟库，未采用 |

### 2.2 引入模块与版本（`go.mod` / `go.sum`）

直接依赖：

- `github.com/xuri/excelize/v2 v2.11.1`（`go.mod h1:NQLBThVu4BB7tYM8wJIBj2dZsptXbDW4WyrFlL8YLZQ=`）

间接依赖（仅解析链路所需，已 `go mod tidy` 收敛）：

| 模块 | 版本 | 用途 |
| --- | --- | --- |
| `github.com/richardlehane/mscfb` | v1.0.9 | OLE 复合文件读取（VBA 工程存储透传，不执行） |
| `github.com/richardlehane/msoleps` | v1.0.6 | 文档属性集读取 |
| `github.com/tiendc/go-deepcopy` | v1.7.2 | 结构深拷贝 |
| `github.com/xuri/efp` | v0.0.3-0.20260924042702-217b81952dec | xuri 内部格式辅助 |
| `github.com/xuri/nfp` | v0.0.2-0.20250530014748-2ddeb826f9a9 | xuri 内部格式辅助 |

既有 `golang.org/x/crypto v0.62.0`、`x/net v0.65.0`、`x/image v0.46.0`、`x/text v0.45.0` 均高于 excelize 要求的最低版本，**未发生降级**；excelize 测试专用依赖（testify / spew / difflib / check.v1 / kr/pretty）未进入本模块 `go.mod`。

### 2.3 纯解析、无宏、无网络、无代码执行（源码核验）

对 excelize v2.11.1 非测试源码（`*_test.go` 除外）逐项核验：

- 无 `os/exec`、无 `syscall`、无 `crypto/tls` 导入；
- `net/http` 仅用于 `http.DetectContentType`（本地字节嗅探，不发起请求）；`net/url` 仅用于 `url.QueryEscape`（公式参数转义，不联网）；
- 解析路径不计算公式、不执行 VBA / 宏；VBA 工程（`vbaProject.bin`）仅作为不透明 OLE 块在往返保留，读取阶段不运行；
- 5 个间接模块非测试源码同样 grep 核验：无 `net/http` / `os/exec` / `syscall` / `crypto/tls` 导入。

本项目实际只使用只读 API：`OpenReader` → `GetSheetList` → `GetRows` → `Close`；不调用图表、图形（shapes）、透视表、切片器、样式、绘图等接口。

### 2.4 已知漏洞评估

**官方 Go 漏洞库（govulncheck，库快照 2026-12-16）**：

- `govulncheck ./internal/externaldata/...`：**No vulnerabilities found**（退出码 0，9.38s）
- `govulncheck ./internal/app/...`：**No vulnerabilities found**（退出码 0，10.49s）
- 日志：`govulncheck-externaldata.log`、`govulncheck-app.log`

**第三方公告库摘录**（GitLab Advisory DB / Corgea / Cloudflare Radar / o3.security / R4IM；未在官方 Go 漏洞库该快照中检索到对应 GO- 条目，按第三方口径如实登记）：

| 公告（摘录） | 影响点 | 本项目可达性 |
| --- | --- | --- |
| CVE-2026-104819 / GHSA-48hm-4h8j-58fg（负共享字符串索引 panic） | 共享字符串解析 | v2.11.1 已修复 |
| CVE-2026-107211（GetPivotTables 非法字段索引 panic） | 透视表 | **不可达**：未调用 GetPivotTables |
| CVE-2026-107212（超大行号 CPU 放大） | 行号处理 | 已由本项目 5000 行上限 + 20MB 上限叠加约束 |
| CVE-2026-107213（GetSlicers panic） | 切片器 | **不可达**：未调用 GetSlicers |
| CVE-2026-107214（损坏工作簿解密 panic） | 加密工作簿 | 打开路径；本项目不支持加密导入，异常收口为 `malformed_xlsx` |
| CVE-2026-107221（行单元格列序越界 panic，行迭代路径） | `GetRows` 行迭代 | **潜在可达**；由解析边界 `defer/recover` 收口为 `malformed_xlsx`，panic 不透传 HTTP 层 |
| CVE-2026-107224（Zip64 负压缩大小 panic，打开路径） | `OpenReader` | **潜在可达**；同上由 recover 收口 + 20MB 读盘上限约束 |
| CVE-2026-107225 / GO-2026-6674（GetStyle 负 fillId/borderId/fontId panic） | 样式 | **不可达**：未调用 GetStyle |
| CVE-2026-156551（GetShapes 空指针解引用，2.11.1） | 图形 | **不可达**：未调用 GetShapes |

> 说明：以上第三方 CVE / GHSA 编号来自公告站摘录，未经官方漏洞库快照逐条复核；若后续官方库收录，需在该库可达路径上重新跑 `govulncheck` 并按 §2.5 条件复核。

### 2.5 评审结论与准入条件

**评审通过（有条件批准）**：允许在 `server/go.mod` / `server/go.sum` 引入 `github.com/xuri/excelize/v2 v2.11.1` 及其间接依赖。

准入条件（已在本轮实现中落实）：

1. 仅使用只读解析 API（`OpenReader` / `GetSheetList` / `GetRows` / `Close`）；不引入写工作簿、图表、图形、透视表、切片器、样式等调用；
2. 解析边界 `defer/recover`：库内部 panic 一律映射为稳定错误码 `malformed_xlsx`，不向 HTTP 层透传；
3. 保留既有 20MB 读盘上限（`countingReader`）与 5000 行上限（`MaxRows`）；
4. 解析器不发起任何网络请求、不执行宏 / 公式 / 外部链接；
5. 合并前在可达路径上跑 `govulncheck`；官方库出现新的可达告警时阻断并复核。

**回滚口径**：服务端唯一锁文件为 `go.mod` / `go.sum`（无 package-lock / pnpm 等其他锁）。回滚 = 移除 excelize 直接依赖与上述 5 个间接模块及其 `go.sum` 条目，并将 `ParseXLSX` 回退为上一版本不可用桩；`shared/`、前端、桌面端无该依赖的调用面，无需联动回退。

---

## 3. 实现说明

### 3.1 解析链路（`ParseXLSX`）

1. `countingReader` 限制 20MB；`io.ReadAll` 读入内存；空输入 → `empty_input`；
2. `excelize.OpenReader` 打开；失败 → `malformed_xlsx`；`defer f.Close()`；
3. `GetSheetList()` 取首个工作表；空表清单 → `malformed_xlsx`；
4. `GetRows(sheet[0])` 取行；读失败 → `malformed_xlsx`；零行 → `empty_input`；
5. 表头去空白；整列空白 → `empty_input`；数据行 > 5000 → `too_many_rows`；
6. 交给与 CSV 共用的 `buildResult`：字段映射（预设别名自动匹配）→ 账号 / 作品类型判定 → 逐行归一（标识 / 昵称 / 标题 / 平台 / 采集时间 / 发布时间）→ 缺标识 / 重复标识行记 `Errors` 不入库；未映射列进入指标，数字串归一数值，单位后缀（如 `1.2万`）保留原文；
7. 结果 `Format = "xlsx"`。

### 3.2 错误码

| 错误码 | 触发 |
| --- | --- |
| `malformed_xlsx` | 非 OOXML / 损坏包 / 打开或读表失败 / 解析边界 recover 到 panic |
| `empty_input` | 空字节 / 零行 / 表头整列空白 |
| `too_many_rows` | 数据行 > 5000 |
| `file_too_large` | 读盘 > 20MB（沿用既有 `countingReader`） |

### 3.3 导入端到端链路（应用层，未改动生产 handler）

复用既有 `previewExternalImport` / `commitExternalImport` 链路：XLSX multipart 上传 → preview 解析出 `Records` / `Mapping` / `Format=xlsx` → commit 落库 `external_account_fact` → 同 `file_sha256` 重复提交幂等返回，不新增事实行。

---

## 4. 测试与构建证据

> 定向运行；GOCACHE 独立于共享默认缓存。日志与退出码文件位于本目录。

| # | 命令 | 结果 | 退出码 | 耗时 | 日志 |
| --- | --- | --- | --- | --- | --- |
| 1 | `go build ./...` | 全量构建通过 | 0 | 81.05s（冷缓存） | `build.log` / `build.exit` |
| 2 | `go vet ./internal/externaldata/...` | 无告警 | 0 | 22.09s | `vet-externaldata.log` / `vet-externaldata.exit` |
| 3 | `go test ./internal/externaldata/... -count=1 -v` | 27 用例全 PASS | 0 | 13.82s（测试本体 0.189s） | `externaldata-tests.log` / `externaldata-tests.exit` |
| 4 | `go test ./internal/app/ -run 'TestExternalImport' -count=1 -v` | 7 用例全 PASS | 0 | 70.70s（测试本体 39.40s） | `app-externalimport-tests.log` / `app-externalimport-tests.exit` |
| 5 | `govulncheck ./internal/externaldata/...` | 无可达漏洞 | 0 | 9.38s | `govulncheck-externaldata.log` |
| 6 | `govulncheck ./internal/app/...` | 无可达漏洞 | 0 | 10.49s | `govulncheck-app.log` |

### 4.1 externaldata 包用例（27 PASS）

既有回归：`TestParseQianGuaAccountCSV`、`TestParseChanMaMaWorkCSV`、`TestParseHuiTunRowErrorsAndDedup`、`TestParseLinkText`、`TestParseTooManyRows`、`TestCountingReaderTooLarge`、`TestParseEmptyInput`、`TestNormalizeMetric`、`TestFormatFromName`、`TestDisabledProvidersReject`、`TestUnknownProvider`、`TestMockProviderSuccess`、`TestMockPartialFailure`、`TestHTTPClientStatusCodes`、`TestRateLimiterInterval`、`TestCircuitBreaker`、`TestCredentialStoreEncrypted`、`TestParseReadErrorMapsToMalformedCode`。

本轮 XLSX 用例：

| 用例 | 覆盖分支 |
| --- | --- |
| `TestParseXLSXCorruptPackage` | 非 OOXML 损坏包 → `malformed_xlsx` |
| `TestParseXLSXEmptyInput` | 空字节 → `empty_input` |
| `TestParseXLSXQianGuaAccount` | 账号映射；采集时间解析；千分位 `12,000` → 数值 12000；预设别名映射 `external_key=昵称` |
| `TestParseXLSXChanMaMaWork` | 作品映射；标题 / 链接 / 发布时间；单位后缀 `1.2万` 保留原文 |
| `TestParseXLSXRowErrorsAndDedup` | 缺标识行 + 重复标识行逐行报错，Records 仅保留首条 |
| `TestParseXLSXDirtyDateRowRejected` | 非法日期串 → 字段错误，脏行剔除，合法行保留 |
| `TestParseXLSXMissingColumn` | 无标识可映射列 → 每行缺标识错误，Records 为空 |
| `TestParseXLSXTooManyRows` | 数据行 > 5000 → `too_many_rows` |
| `TestParseXLSXBlankHeaders` | 表头整列空白 → `empty_input` |

### 4.2 应用层用例（7 PASS）

既有回归：`TestExternalImportPreviewCommitIdempotent`、`TestExternalImportViewerForbidden`、`TestExternalImportWorkspaceIsolation`、`TestExternalImportLinkText`、`TestExternalImportInvalidProvider`。

本轮新增：

| 用例 | 覆盖链路 |
| --- | --- |
| `TestExternalImportXLSXPreviewCommit` | XLSX preview（2 条账号记录、`Format=xlsx`、映射 `external_key=昵称`）→ commit 落库 2 条 `external_account_fact` → 重复提交幂等、不新增事实行；用例内注册清理 |
| `TestExternalImportXLSXCorrupt` | 损坏 XLSX 上传 → 422 `malformed_xlsx` |

### 4.3 环境备注

- 本地并行多个 agent 同时编译，共享默认 `GOCACHE` 一度出现 link 缓存文件缺失导致的假失败（`package ... is not in std` / `go-build/07/...-d: The system cannot find the path specified`）；切换到独立 `GOCACHE` 后全量构建与测试均通过。**未执行 `go clean -cache`**，未清理全局缓存。
- 应用层用例连接本地 PostgreSQL 5440（`TestMain` 既有 seed / 清理机制）。

---

## 5. 未验 / 阻塞 / 外部依赖

1. **三家真实脱敏样表未验（外部阻塞，不视为通过）**：千瓜 / 蝉妈妈 / 灰豚真实导出的 XLSX 报表样表本轮未提供；测试夹具均为测试内用 excelize 生成的合成工作簿，仅验证解析契约与错误分支，**不能等同于真实平台导出列布局 / 日期格式 / 数值口径已对齐**。待真实脱敏样表到位后需补样表回归。
2. **加密 / 受保护工作簿、公式单元格、图表 / 图形 / 透视表内容**：本链路不解析、不展示；遇到即按 `malformed_xlsx` 或忽略处理。
3. **官方 Go 漏洞库后续快照**：本轮以 2026-12-16 快照为准；第三方公告库摘录的潜在可达 panic（107221 / 107224）已由 recover 收口，但仍需在后续官方库收录时复跑 `govulncheck` 复核。
4. **未跑全量 app 测试套件**：按定向口径只跑了 `TestExternalImport*` 与既有导入回归；其余并行 WIP 模块的全量套件不在本轮范围。

---

## 6. 红线与边界自查

- 未写入任何真实密钥 / 访问令牌 / 用户私有数据；测试数据均为合成示例；
- 未新增外部平台写入 / 外部发布 / 批量执行工具或接口；XLSX 仅为本地解析 → 待确认事实入库，沿用既有逐张确认 / 幂等 commit 闸门；
- 未删除或跳过 HC-01～HC-31 守卫；本轮未改动 HC 测试文件；
- 未改动 `shared/`、既有导入生产 handler 与鉴权 / 工作区隔离逻辑；
- 未 commit / push；所有改动与证据留在工作树，由 Organizer 统一复核提交。

---

## 7. 文档差异（按任务约束未回写，留待后续 UINT）

以下既有文档仍记载旧口径「XLSX 返回 `xlsx_unavailable`，不新增依赖」，与 D-252.2 批准后本轮实现不一致；按任务约束本轮**未修改 shared / docs**，登记如下待后续同步：

- `docs/04-需求与功能分级.md` L885（FR-A02）
- `docs/05-业务流程与交互.md` L941
- `docs/06-数据与技术架构.md` L1485
- `docs/08-开发与测试计划.md` L7060（A-02 记录行）
- `docs/46-未完成功能实施总规划与并行任务拆解-2026-12-21.md` L1297（受保护，未改）

另：W19 e16 证据报告中记录的 `parse.go` WIP 阻断（`ErrXLSXUnavailable` / `Result.Kind` 未定义）已由本轮实现消除。

---

## 8. Organizer 复核补记（2026-12-23）

- 在 `ParseXLSX` 的 `excelize.OpenReader` 上补充 ZIP 解压限额：`UnzipSizeLimit=256MiB`、`UnzipXMLSizeLimit=64MiB`，避免 20MB 压缩输入解压为超大 XML 的压缩炸弹风险；超限返回 `malformed_xlsx`（随 `26950453` 提交）。
- `go.mod/go.sum` 变更命中 `TestWASISourceMatchesGeneratedArtifact` 源哈希校验；已运行 `server/scripts/build-agent-document-parser.ps1` 重建 `server/internal/documentparse/parser.wasm` 与 `parser-source.sha256`（`bcae9232`），复跑 `go test ./internal/documentparse -count=1` 56.533s PASS。
- 真实三家脱敏样表仍缺，外部未验结论不变。
- 报告前文“未 commit”为切片交付时状态；最终提交哈希见 `docs/90` D-252 W19 结果表。
