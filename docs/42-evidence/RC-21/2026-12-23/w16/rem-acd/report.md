# W16 余项盘点（A/C/D 组）报告 — RC-21 2026-12-23

- **任务**：对 `docs/46 §3` 部分完成项 A-02、A-05、A-06、A-07、A-08、C-01、C-03、C-04、C-05、C-06、C-09、C-10、D-01、D-02、D-05 逐项检查「不依赖外部/owner 的最后本地缺口」，可本地补的补测试/校验/脚本/记录，确属真实账号/凭证/平台/owner 决策的归阻塞并给出 §11 细化配合步骤。
- **基线 HEAD**：`f23f0b6d`（盘点前 `git status` 仅含他人/前序遗留未提交改动，本轮未覆盖、未回退）。
- **执行环境**：Windows / PowerShell 7.6.4；Go 测试在 `server/`；本机 dev PostgreSQL 经 `docker compose -f deploy/docker-compose.dev.yml up -d` 起于 `127.0.0.1:5440`。
- **约束遵守**：未改 `docs/08`、`docs/46`、`docs/90`、`route-permissions.json`、受保护未提交文件与锁文件；未 `git add/commit/push`；未伪造外部账号/平台/真实模型/人工结果；A-03/F-06 豁免项未写通过。
- **本轮新增测试文件**（仅所盘点模块测试集）：
  - `F:\code\project\OPS\server\internal\externaldata\w16_acd_parse_test.go`（A-02）
  - `F:\code\project\OPS\server\internal\app\w16_acd_intelligence_role_test.go`（A-07）
  - `F:\code\project\OPS\server\internal\app\w16_acd_platform_registry_test.go`（C-04）

## 1. 结论汇总

| 项 | 本地缺口判定 | 本轮本地验证 | 归阻塞依据（§11） |
|---|---|---|---|
| A-02 | 补 1 条解析错误映射回归；其余 XLSX 依赖/样表为外部 | externaldata 19 PASS、app 9 PASS、vet 0 | X2 |
| A-05 | 本地票据/矩阵/去重/单条幂等/校验已齐，无新本地缺口 | app 8 PASS | X19 |
| A-06 | Provider 框架/限速/熔断/凭证加密/mock 合同已齐，无新本地缺口 | externaldata 18 PASS | X3 |
| A-07 | 补 1 条来源写角色边界回归；RSS/OAuth/桌面摘取为外部 | reddit 7、app 4+1 PASS | X4 + O7 |
| A-08 | 夹具闭环 CRUD/对比/趋势/空态/CSV 注入已齐，无新本地缺口 | app 3 PASS | X3 |
| C-01 | 本地 60 项离线守卫已齐；走向与真实头条号为 owner/外部 | app 51 PASS | O1 |
| C-03 | 公开预览页本地守卫已齐；移动端/深链走向为 owner/外部 | app 4 PASS、renderer 10 PASS | O2 |
| C-04 | 补 1 条 `/platforms/registry` 端点契约回归；清退/通用化/迁移为后续 | platformfmt 8、app 1、renderer 4 PASS；g02 0 | 后续本地 + 外部矩阵核对 |
| C-05 | RulePack/适配器/回读夹具/注册接线本地已齐；真账号 RC-MP-03 阻塞 | desktop 7 PASS | X5 + O8 |
| C-06 | RulePack/适配器/验证码暂停/草稿失败如实返回本地已齐；真账号 RC-MP-04 阻塞 | desktop 10 PASS | X6 + O8 |
| C-09 | 预算/入口/幂等/暂停续跑/快照内联合约本地已齐；真账号同步阻塞 | app 30 PASS | X7 |
| C-10 | RulePack/执行器守卫/人工接管包本地已齐；真账号回填复验阻塞 | desktop 26 PASS | X8 + O6/S5 |
| D-01 | 资产/分镜 CRUD/校验/隔离/权限/预检查地已齐；真实素材探测阻塞 | app 8、desktop 11 PASS | X10 |
| D-02 | 分桶聚合/空态/导入映射本地已齐；真实指标快照阻塞 | app 2、renderer 10（含 video-review）PASS；E2E 2 条历史证据 | X10 |
| D-05 | 派生目标/beats↔脚本/切片候选/跨平台派生/复盘本地已齐；真实素材派生阻塞 | app 11、renderer d05 PASS | X10 |

> 说明：`renderer-unit-targeted.log` 两批合计 67 条（57 + 10）全部 PASS；`c04-renderer-guard-tests.log` 4 PASS；桌面 `pnpm build` exit 0；`go vet ./internal/externaldata/... ./internal/app` exit 0；`g02-structure-guard.mjs` exit 0。

## 2. 逐项明细

### A-02 外部表格导入（千瓜/蝉妈妈/灰豚）— 部分阻塞，本地补 1 条回归

- **本地缺口判定**：既有夹具已覆盖账号/作品解析、缺失标识、重复去重、XLSX 不可用、链接文本、超大文件/空输入、图片/截图入口拒绝（multipart + JSON）。盘点发现解析错误分支（`ErrMalformedCSV`，`parse.go:102-112`）此前无直接回归，本轮补 1 条只读映射回归。
- **本轮修改**：`server/internal/externaldata/w16_acd_parse_test.go`
  - `TestParseReadErrorMapsToMalformedCode`：合成读取层错误必须收口为 `malformed_csv`（422），不降级为空输入或静默通过。
  - 备注：LazyQuotes 下未闭合引号会被宽松容忍，无法稳定构造真实 `ErrQuote` 触发；故用读取层错误锁定错误码映射分支，不伪造真实脏数据解析。
- **实跑命令与退出码**：
  - `cd server; go test ./internal/externaldata/... -count=1 -v -timeout 120s` → **exit 0**（19 PASS，含新增 1 条；证据 `a02-malformed-tests.log`）
  - `cd server; go test ./internal/app -run 'TestExternalImport|TestExternalProvider|TestW14B' -count=1 -v` → **exit 0**（9 PASS；证据 `a02-app-tests.log`）
  - `go vet ./internal/externaldata/... ./internal/app` → **exit 0**（`go-vet.log`）
- **仍受限/阻塞原因**：
  1. XLSX 解析依赖尚未经安全评审/批准（owner 决策）；
  2. 千瓜/蝉妈妈/灰豚三家脱敏真实样表未在本地验过导入、单位/字段映射与错误分支。
- **§11 细化步骤（X2）**：
  - **所需输入**：owner 批准 XLSX 依赖或替代解析方案；三家脱敏导出样表/样例。
  - **入口/命令**：`server/internal/externaldata/parse.go`（`ParseXLSX`）、`server/internal/app/external_imports.go`；复跑 `go test ./internal/externaldata/... -count=1`、`go test ./internal/app -run TestExternalImport -count=1`。
  - **验收**：XLSX 解析/导入测试通过且依赖获批；三家脱敏样表导入结果核对一致；缺列/脏数据错误清晰可读。
  - **耗时**：决策 0.3h；实现 1–2d。
  - **依赖**：U00-03 合规结论；可与 X3/X4 并行。

### A-05 评论授权读取 v2（评论收件箱）— 阻塞，本地无新缺口

- **本地缺口判定**：票据签发/验票（伪造/重放/过期/工作区绑定）、阶段矩阵、评论事实去重 ID 稳定且按作用域、单条摄入幂等、缺字段拒绝、批量/未知字段拒绝、HTTP 端点均有直接测试；本地链路已闭环，未发现可再补的纯本地校验缺口。
- **实跑命令与退出码**：`cd server; go test ./internal/app -run 'TestPlatformComment|TestPlatformSyncComment|TestP04Comment' -count=1 -v -timeout 300s` → **exit 0**（8 PASS；`a05-comment-tests.log`）。renderer 侧 `a05-comment-auth-guide.test.mjs` 含在 67 条本地单测内 PASS。
- **仍受限/阻塞原因**：真实账号授权/撤权现场、评论收件箱只读边界未在隔离环境用真实会话验证；本地 mock/夹具不能替代真实授权闭环。
- **§11 细化步骤（X19，共享账号/隔离环境）**：
  - **所需输入**：对应真实账号、真实授权/撤权现场、隔离工作区与测试成员。
  - **入口/命令**：`server/internal/app/platform_comment_facts.go`、`platform_comment_ticket.go`；复跑上述 `go test` 定向集。
  - **验收**：真实授权/撤权/只读边界证据归档 `RC-MP-01/`；无真实证据不写完成；不采集无关评论隐私。
  - **耗时**：每项约 0.5–2d（外部响应另计）。
  - **依赖**：X12 隔离工作区/测试成员；与 X4–X13 共享账号环境分批并行。

### A-06 外部 Provider 框架 — 阻塞，本地无新缺口

- **本地缺口判定**：Provider 接口、禁用/未知提供者拒绝、mock 成功/部分失败、HTTP 状态码、限速器间隔、熔断器、凭证加密存储均有直接单测；app 侧默认关闭开关测试在 A-02 集中运行中通过。框架层本地已齐。
- **实跑命令与退出码**：`cd server; go test ./internal/externaldata/... -count=1 -v -timeout 120s` → **exit 0**（18 PASS；`a06-externaldata-tests.log`）。
- **仍受限/阻塞原因**：三家官方 API 未授权/无书面合同与合规边界；真实凭证、真实样本与失败分支未验。
- **§11 细化步骤（X3）**：
  - **所需输入**：三家官方 API 授权/书面合同/合规边界；行业数据源可用凭证。
  - **入口/命令**：`server/internal/externaldata/provider*.go`；隔离环境配置凭证（仅进程环境，不入库/日志）后跑单平台样本与失败分支。
  - **验收**：真实 API 授权调用成功、限速/预算/错误证据齐；未授权时 `provider_not_authorized` 行为回归通过；不绕过平台条款。
  - **耗时**：外部等待不定；联调 1–3d。
  - **依赖**：A-02 映射；可与 X1/X2/X4 并行。

### A-07 Reddit 海外情报引擎 — 部分阻塞，本地补 1 条角色边界回归

- **本地缺口判定**：RSS 拉取、双语归一化、高危词、三维评分、信号 CRUD/摘取/采纳/忽略/合成、单条与数组闸门、工作区隔离已有测试。盘点发现「来源写接口角色边界」（create/patch/refresh 均 `requireOwner`，`intelligence_sources.go:80/116/178`）此前无显式 editor 拒绝回归，本轮补 1 条。
- **本轮修改**：`server/internal/app/w16_acd_intelligence_role_test.go`
  - `TestW16ACDIntelligenceSourceOwnerOnlyBoundary`：owner 可创建；editor 创建/patch/refresh 均 403；owner patch 正向对照。锁定当前 `requireOwner` 契约，**不改动权限实现**；待 O7 拍板后再按结论调整。
- **实跑命令与退出码**：
  - `cd server; go test ./internal/reddit/... -count=1 -v` → **exit 0**（7 PASS；`a07-reddit-tests.log`）
  - `cd server; go test ./internal/app -run TestIntelligence -count=1 -v -timeout 180s` → **exit 0**（4 PASS；`a07-intelligence-tests.log`）
  - `cd server; go test ./internal/app -run TestW16ACDIntelligenceSourceOwnerOnlyBoundary -count=1 -v -timeout 150s` → **exit 0**（1 PASS；`a07-role-tests.log`）
- **仍受限/阻塞原因**：真实外网/RSS 稳定来源、429 退避、桌面真实摘取、OAuth 凭证未验；来源写接口角色（Owner-only vs Owner+Editor）待 owner 拍板（O7）。
- **§11 细化步骤（X4 + O7）**：
  - **所需输入**：可用外网/RSS 稳定来源；OAuth 凭证（可选）；owner 选定来源写角色。
  - **步骤/命令**：先完成 O7 选择 → 隔离环境验证 RSS/429 退避/桌面摘取 → 有凭证时跑 OAuth 与脱敏证据；无凭证保持外部阻塞，不伪造。复跑 `go test ./internal/reddit/...` 与 `go test ./internal/app -run 'TestIntelligence|TestW16ACD'`。
  - **验收**：真实来源抓取/退避/桌面摘取证据通过（或有凭证 OAuth）；来源角色权限与选定一致；429 不得当成功。
  - **耗时**：外部准备 0.5–1d；联调 1–2d。
  - **依赖**：O7 可与外部准备并行。

### A-08 行业竞品大数据分析 — 阻塞，本地无新缺口

- **本地缺口判定**：2 竞品账号 × 30 天夹具闭环（CRUD 权限/隔离、快照排名/对比/趋势/选题机会、空态、CSV 注入转义）已有直接测试；本地「仅导入数据验证」口径已落地。
- **实跑命令与退出码**：`cd server; go test ./internal/app -run TestCompetitor -count=1 -v -timeout 300s` → **exit 0**（3 PASS；`a08-competitor-tests.log`）。renderer `a08-competitor-analytics.test.mjs` 含在 67 条本地单测内 PASS。
- **仍受限/阻塞原因**：真实第三方竞品账号/作品/行业榜单数据未接入；数据只来自已导入/已授权来源，未授权抓取不做。
- **§11 细化步骤（X3）**：
  - **所需输入**：行业数据源凭证或已授权/已导入来源；真实竞品账号与作品样本。
  - **入口/命令**：`server/internal/app/competitor_*.go`；复跑 `go test ./internal/app -run TestCompetitor -count=1`。
  - **验收**：真实竞品账号/作品数据核对一致；无第三方数据时界面标注「仅导入数据验证」；选题机会为只读建议卡片，不直接入库。
  - **耗时**：0.5–2d。
  - **依赖**：A-02/A-06 授权来源；与 X3 并行。

### C-01 今日头条补齐 — 阻塞（owner 走向 + 真实账号），本地无新缺口

- **本地缺口判定**：头条后台/派生/收益相关本地离线守卫（长文/微头条预览、采集片段、规则选择器、指标导入非 CSV 拒绝、派生目标等）已由 51 条 Go 定向测试覆盖；未发现纯本地可再补的校验缺口。
- **实跑命令与退出码**：`cd server; go test ./internal/app -run 'TestToutiao|TestMetricsImportRejectsNonCSV' -count=1 -v -timeout 300s` → **exit 0**（51 PASS；`c01-toutiao-tests.log`）。
- **仍受限/阻塞原因**：
  1. 走向冲突待 owner 拍板（A 只读 / B API+双向派生 / C 暂缓；U00-07）；
  2. 真实头条号登录会话、后台读取与指标回收未验；60 条复合验收需逐条对账关闭。
- **§11 细化步骤（O1）**：
  - **所需输入**：owner 书面选择 A/B/C；选 B 时确认同步修订 `docs/04` FR-M10-11 与 `docs/44` Q-MP。
  - **步骤/入口**：A → 关闭 60 条既有验收并回写 docs/04/08；B → 先更新 docs/04/90 与契约，再单列 UINT 工单实现 API/派生并补契约测试；C → 登记暂缓不改代码。
  - **验收**：决策入 docs/90；A 时 60 条对账与证据索引齐全；B 时新增接口/派生测试与文档一致；不触碰真实头条号写入红线。
  - **耗时**：决策 0.5h；实现 A 0.5d / B 3–5d / C 0.2d。
  - **依赖**：可与 O2–O15 并行；B 依赖 A-07 来源角色与 C-01 现状核验。

### C-03 移动端小红书 SDK / 分享与深链 — 阻塞（owner 走向 + 真机），本地无新缺口

- **本地缺口判定**：现状核验以源码为准：`mobile/` 已删除，仓库现存公开只读预览页 `/preview/{token}`（HTML + JSON 契约）。4 条公开预览本地守卫（页面安全渲染、过期/伪造 410/404、JSON 契约不变、头条兼容视图）已直接测试通过；renderer 公开预览 URL 守卫 10 条 PASS。
- **实跑命令与退出码**：
  - `cd server; go test ./internal/app -run TestPublicPreview -count=1 -v -timeout 120s`（4 条逐条运行，见下）→ 各 **exit 0**：`c03-preview-one.log`、`c03-preview-expired.log`、`c03-preview-json.log`、`c03-preview-toutiao.log`
  - renderer `node --test tests/public-preview-url.test.mjs tests/opt-u06-platform-disabled-hint.test.mjs` → **exit 0**（10 PASS；`renderer-unit-targeted.log`）
- **仍受限/阻塞原因**：A 轻量壳 / B 公开页 Web Share+回跳 / C 放弃回写的走向待 owner（O2）；真机分享到达、深链回跳、失败提示需真机 + 小红书 App 外部验证；官方 SDK 待平台资质。
- **§11 细化步骤（O2）**：
  - **所需输入**：owner 选 A/B/C；A 须确认修订 D-224/D-244。
  - **步骤/入口**：A → 先修订决策与规格（D-224/D-244、docs/04/05/06）再立 XL 工单；B → 公开只读预览页加 Web Share/复制链接与回跳并补 E2E；C → 回写退役口径/清理残留深链按钮。
  - **验收**：决策入 docs/90；B 公开页复制链接/回跳 E2E 通过且不恢复第二前端/`web/`；A 未修订前不开工。
  - **耗时**：决策 0.5h；B 1–2d / C 0.2d / A 1–2 周+外部资质。
  - **依赖**：A 依赖真机/平台 SDK 资质；可与 O1/O3–O15 并行。

### C-04 声明式平台底座 Phase 0 — 部分本地收口，补 1 条端点契约回归

- **本地缺口判定**：`internal/platformfmt` 注册表（6 平台 23 形态）包级测试、Go/TS 一致性守卫、硬编码白名单已有覆盖；盘点发现 `GET /api/v1/platforms/registry` 端点缺少直接 HTTP 契约回归（viewer 可读、planned 保留可见、hidden 不返回、planned 通道全 `Supported=false/DefaultOn=false`、每平台带标准指标 schema），本轮补 1 条。
- **本轮修改**：`server/internal/app/w16_acd_platform_registry_test.go`
  - `TestW16ACDPlatformRegistryEndpointContract`：只读，不触发写入。
- **实跑命令与退出码**：
  - `cd server; go test ./internal/platformfmt/... -count=1 -v` → **exit 0**（8 PASS；`c04-platformfmt-tests.log`）
  - `cd server; go test ./internal/app -run TestW16ACDPlatformRegistryEndpointContract -count=1 -v -timeout 150s` → **exit 0**（1 PASS；`c04-registry-endpoint-test.log`）
  - renderer `node --test tests/hardcode-allowlist.test.mjs tests/platform-registry-parity.test.mjs` → **exit 0**（4 PASS；`c04-renderer-guard-tests.log`）
  - `node scripts/g02-structure-guard.mjs` → **exit 0**（`G-02 PASS ... routes=111->140 migrations=111->157 deltas=88 exceptions=2`；`g02-structure-guard.log`）
- **仍受限/后续本地项**：UC-04-1 硬编码盘点与白名单落地、UC-04-3 发布能力/指标/形态归因通用化、UC-04-4 平台约束迁移（expand-contract，仅随 C-05/06/07 开放写入时做，迁移号主窗口发号）、真实平台能力矩阵与注册表声明的逐条核对，属后续本地工单 + 外部核对。
- **§11 细化步骤**：
  - **所需输入**：owner 是否启动 Phase 0 清退的确认；新平台开放时的迁移发号与回滚口径。
  - **命令**：`go test ./internal/platformfmt/... ./internal/app -run 'TestRegistry|TestW16ACD|TestHC' -count=1`；`node scripts/g02-structure-guard.mjs`；双端 typecheck。
  - **验收**：硬编码白名单测试通过且新代码无新增；注册表 API 返回完整；旧三平台 HC 与全量回归全绿；双端 typecheck 通过。
  - **耗时**：按子任务 S–L；UC-04-4 仅随新平台开放启动。
  - **依赖**：C-05/06/07 开放决策；D-01 资产底座。

### C-05 微信视频号接入 — 阻塞（真账号 RC-MP-03），本地无新缺口

- **本地缺口判定**：`channels.default.json` RulePack schema 校验与冻结、选择器/文案不变量、非官方域/草稿文案含发布词拒绝、适配器三层拒绝（`direct_submit_not_supported`）、草稿回读夹具、受控采集骨架解析、注册表接线均有直接单测；本地已齐。
- **实跑命令与退出码**：`cd desktop; node --test test/c05-wechat-channels.test.cjs` → **exit 0**（7/7 PASS；`c05-channels-tests.log`）。
- **仍受限/阻塞原因**：真实视频号账号 + 扫码登录 + 绑定关系未验；写入开放须 O8 先拍板；planned 状态只展示、不可建作品。
- **§11 细化步骤（X5 + O8）**：
  - **所需输入**：真实视频号测试账号、扫码登录与公众号绑定关系；写入开放的 O8 决策。
  - **入口/命令**：`desktop/src/platforms/rules/channels.default.json`、`desktop/src/publish/channels.ts`、`desktop/src/publish/registry.ts`；隔离环境验证登录/绑定/只存草稿规则。
  - **验收**：真实账号登录/绑定/草稿规则证据齐全且未绕过确认；未开放前不写发布；证据按 `RC-MP-03/` 模板归档。
  - **耗时**：外部 0.5–1d；联调/验收 2–3d。
  - **依赖**：可与 X6/X7/X9 并行；写入开放依赖 O8 与 D-01。

### C-06 Bilibili 接入 — 阻塞（真账号 RC-MP-04），本地无新缺口

- **本地缺口判定**：`bilibili.default.json` RulePack schema 校验/冻结、非白名单官方域拒绝、草稿文案含「发布」拒绝（D-222 红线）、验证码未声明暂停拒绝、回读字段夹具（分区/自制转载/标签/封面/动态文案）、适配器 submit 直接拒绝、验证码暂停交人工（fill/readback）、回读通过只存草稿、保存草稿失败如实返回 `draft_save_failed` 均有直接单测；本地已齐。
- **实跑命令与退出码**：`cd desktop; node --test test/c06-bilibili.test.cjs` → **exit 0**（10/10 PASS；`c06-bilibili-tests.log`）。renderer `c06-bilibili-beats.test.mjs` 含在 67 条本地单测内 PASS。
- **仍受限/阻塞原因**：真实 B 站创作者账号未验；发布器接线/O8 选择未定；planned 状态只展示不可写。
- **§11 细化步骤（X6 + O8）**：
  - **所需输入**：真实 B 站创作者账号；是否允许发布器接线的 O8 选择。
  - **入口/命令**：`desktop/src/platforms/rules/bilibili.default.json`、`desktop/src/publish/bilibili.ts`；隔离环境跑只存草稿/校验契约（不实际发布）。
  - **验收**：真实账号契约证据通过；未获批准不启用写入/批量；错误/过期分支有证据；按 `RC-MP-04/` 归档。
  - **耗时**：外部 0.5–1d；联调/验收 2–3d。
  - **依赖**：可与 X5/X7 并行；依赖 C-04/D-01。

### C-09 平台账号同步 / 指标刷新实机收尾 — 阻塞（真账号闭环），本地无新缺口

- **本地缺口判定**：路径绑定、目录能力目录校验、幂等与活动操作复用、过期 V2 运行同阶段重试、遗留孤儿重试、无目标不排队、需桌面在线且暴露进度、暂停/续跑/取消/revision、V2 快照/目录内联指标/部分完成、预算阻塞等待、同步条目分页/状态/作用域、流水线恢复用当前阶段尝试、检查点重置过期尝试、目录回执到镜像回读、能力状态映射、指标刷新显式冻结/合并本地作品与镜像/作用域外拒绝/目标作用域校验/到期与近期记录日节点等本地合约均有直接测试。
- **实跑命令与退出码**：`cd server; go test ./internal/app -run 'TestC09|TestPlatformAccountSync|TestPlatformMetricsRefresh|TestPlatformSync|TestBE02CancelPlatformSync' -count=1 -v -timeout 300s` → **exit 0**（30 PASS；`c09-sync-tests.log`）。renderer `c09-platform-connection.test.mjs` 含在 67 条本地单测内 PASS。
- **仍受限/阻塞原因**：真实账号「登录→稳定身份核对→账号同步→作品镜像→指标刷新→partial/继续→操作历史」全链路、长会话 401 重登恢复、多页/时区/逐请求预算真实链路未验；CF-PS-03/04/05 真实浏览器证据需真实会话。
- **§11 细化步骤（X7）**：
  - **所需输入**：真实小红书/公众号等账号 + 隔离工作区 + 允许采集的账号授权。
  - **入口/命令**：`server/internal/app/platform_account_sync.go`、`platform_sync_budget*.go`；隔离环境导入测试工作区 → 登录真实账号 → 跑同步/指标刷新/长会话失效重登/多页/时区样本。
  - **验收**：真账号闭环全链路证据、失效重登/多页/时区/预算均通过；不采集无关隐私；脱敏证据归档 `PLATFORM-SYNC/`。
  - **耗时**：外部 0.5–1d；联调 2–3d。
  - **依赖**：X12 隔离工作区/测试成员与真实账号；可与 X8/X9 并行。

### C-10 小红书自动草稿回填修复 / 降级结论 — 阻塞（真账号复验），本地无新缺口

- **本地缺口判定**：XHS RulePack 加载/校验、执行器草稿守卫、人工接管包（OPT-U03）与 OPT-E01 规则包本地已 PASS；本地不伪造自动回填成功。
- **实跑命令与退出码**：`cd desktop; node --test test/rulepack-loader.test.cjs test/publish-executor.test.cjs` → **exit 0**（26/26 PASS；`c10-xhs-guard-tests.log`）。renderer `opt-u03-xhs-manual-fallback.test.mjs` 含在 67 条本地单测内 PASS。
- **仍受限/阻塞原因**：真实账号 `draft_save_failed` 复现与降级路径未验；降级方向（A 人工接管 / B 有限重试+续签）待 O6 拍板。
- **§11 细化步骤（X8 + O6 / S5）**：
  - **所需输入**：真实小红书测试账号 + 复现环境（允许失败留证）；owner 选 A/B。
  - **入口/命令**：复现失败路径并保存日志/截图（脱敏，不记 Cookie/正文外隐私）→ 按 O6 选择实现降级/重试 → 同账号复验。
  - **验收**：真实账号复现与降级验收证据通过；未通过前不写自动回填通过；不跳过逐张确认红线。
  - **耗时**：复现 0.5–1d；实现+复验 1–2d。
  - **依赖**：与 O6 同步准备；依赖真实账号。

### D-01 视频资产底座 — 阻塞（真实素材探测），本地无新缺口

- **本地缺口判定**：媒体资产 CRUD 与校验、预检忽略客户端自报通过、工作区隔离、viewer 禁止、通用基线通过、beats 保存/列表/校验、生成需先有核心观点（HC-02）、SRT 反推章节、beats viewer 禁止均有直接测试；桌面本机视频模块（元数据/哈希/降级/IPC）单测已齐。
- **实跑命令与退出码**：
  - `cd server; go test ./internal/app -run 'TestMediaAsset|TestBeats' -count=1 -v -timeout 300s` → **exit 0**（8 PASS；`d01-video-assets-tests.log`）
  - `cd desktop; node --test test/local-video.test.cjs test/media-local-video-ipc.test.cjs` → **exit 0**（11/11 PASS；`d01-desktop-local-video-tests.log`）
  - renderer `video-assets.test.mjs` 含在 67 条本地单测内 PASS。
- **仍受限/阻塞原因**：真实视频素材的 `ffprobe`/`<video>` 双轨探测、双封面安全区、关键帧抽取未在真实文件上验；大视频留本机路径索引的真实链路待素材到位。
- **§11 细化步骤（X10）**：
  - **所需输入**：真实脱敏视频素材、真实视频账号与样本数据。
  - **入口/命令**：`desktop/src/media/local-video.ts`、`server/internal/app/video_assets.go`、`video_beats.go`；隔离环境跑 D-01 导入/探测/双封面。
  - **验收**：真实素材/规格/安全区核对通过；探测不到时 `<video>` 降级并明确提示；安全区/隐私/错误分支证据齐。
  - **耗时**：素材准备 0.5–1d；联调 1–3d。
  - **依赖**：可与 X11/X12 并行；D-05 模型可用本机网关但非外部平台。

### D-02 视频数据复盘 — 阻塞（真实指标快照），本地无新缺口

- **本地缺口判定**：复盘分桶聚合、空桶聚合、视频族/非视频族分桶、完播/平均观看/互动/样本展示与失败重试的本地 UI 口径已有 Go 聚合测试 + renderer 单测 + E2E spec（2 条）；迁移/视图/映射本地已落地。
- **实跑命令与退出码**：
  - `cd server; go test ./internal/app -run TestVideoReview -count=1 -v -timeout 300s` → **exit 0**（2 PASS；`d02-video-review-tests.log`）
  - renderer `node --test tests/video-review.test.mjs` → 含在 67 条本地单测内 PASS（`renderer-unit-targeted.log`）
  - E2E：`renderer/e2e/d02-video-review.spec.ts` 2 条（读取失败可重试/非视频族空态；按账号过滤视频族分桶展示完播率/平均观看/互动/样本），历史 W10 证据 `server/test-results/w10-e2e-fixes-rerun.log`（24 passed，含本 spec 2 条）；本轮未重跑整组 Playwright（需 dev server 栈）。
- **仍受限/阻塞原因**：完播率/平均观看时长/观看总时长字段的真实平台快照与口径核对未验；真实平台数据待 C-05/06/07 上线后补。
- **§11 细化步骤（X10）**：
  - **所需输入**：真实平台指标快照（完播/观看时长/总时长）。
  - **入口/命令**：`server/internal/app/video_review.go`、`review.go`；复跑 `go test ./internal/app -run TestVideoReview -count=1` 与 renderer 单测/E2E。
  - **验收**：完播字段与真实样本核对一致；空态/重试/样本展示通过；真实平台数据按 C-05/06/07 账号补齐后归档。
  - **耗时**：0.5–1d。
  - **依赖**：D-01；C-05/06/07 真实账号。

### D-05 视频形态跨平台派生 — 阻塞（真实素材派生），本地无新缺口

- **本地缺口判定**：beats↔口播稿互转（含段落回落）、切片候选、跨平台派生目标、派生目标处理器、脚本预览、切片保存/列表/删除、选题复盘处理器均有直接测试；本地派生矩阵与单篇触发/原作品不变口径已锁。
- **实跑命令与退出码**：`cd server; go test ./internal/app -run TestVideo -count=1 -v -timeout 300s` → **exit 0**（11 PASS；`d05-video-derive-tests.log`）。renderer `d05-video-derive.test.mjs` 含在 67 条本地单测内 PASS。
- **仍受限/阻塞原因**：真实素材/模型/平台派生样本未验；D-04 转码架构未拍板前切片不接转码裁剪。
- **§11 细化步骤（X10）**：
  - **所需输入**：真实素材、可用模型网关（本机网关非外部官方 API）、平台派生样本；不做真实发布。
  - **入口/命令**：`server/internal/app/video_derive.go`、`video_slice.go`；复跑 `go test ./internal/app -run TestVideo -count=1` 与 renderer `node --test tests/d05-video-derive.test.mjs`。
  - **验收**：每类目标产新作品、原作品不变、单篇触发；切片清单校验通过；跨平台复盘聚合测试通过。
  - **耗时**：1–3d。
  - **依赖**：D-01、C-04；D-04 转码未拍板不开工。

## 3. 实跑命令与退出码汇总

| 命令（工作目录） | 退出码 | 证据文件 |
|---|---|---|
| `go test ./internal/externaldata/... -count=1 -v -timeout 120s`（server） | 0 | `a02-malformed-tests.log`（19 PASS） |
| `go test ./internal/app -run 'TestExternalImport\|TestExternalProvider\|TestW14B' -count=1 -v`（server） | 0 | `a02-app-tests.log`（9 PASS） |
| `go test ./internal/app -run 'TestPlatformComment\|TestPlatformSyncComment\|TestP04Comment' -count=1 -v`（server） | 0 | `a05-comment-tests.log`（8 PASS） |
| `go test ./internal/externaldata/... -count=1 -v`（server，A-06 定向） | 0 | `a06-externaldata-tests.log`（18 PASS） |
| `go test ./internal/reddit/... -count=1 -v`（server） | 0 | `a07-reddit-tests.log`（7 PASS） |
| `go test ./internal/app -run TestIntelligence -count=1 -v`（server） | 0 | `a07-intelligence-tests.log`（4 PASS） |
| `go test ./internal/app -run TestW16ACDIntelligenceSourceOwnerOnlyBoundary -count=1 -v`（server） | 0 | `a07-role-tests.log`（1 PASS） |
| `go test ./internal/app -run TestCompetitor -count=1 -v`（server） | 0 | `a08-competitor-tests.log`（3 PASS） |
| `go test ./internal/app -run 'TestToutiao\|TestMetricsImportRejectsNonCSV' -count=1 -v`（server） | 0 | `c01-toutiao-tests.log`（51 PASS） |
| `go test ./internal/app -run TestPublicPreview -count=1 -v`（4 条逐条，server） | 0 | `c03-preview-one/expired/json/toutiao.log`（各 1 PASS） |
| `go test ./internal/platformfmt/... -count=1 -v`（server） | 0 | `c04-platformfmt-tests.log`（8 PASS） |
| `go test ./internal/app -run TestW16ACDPlatformRegistryEndpointContract -count=1 -v`（server） | 0 | `c04-registry-endpoint-test.log`（1 PASS） |
| `node --test test/c05-wechat-channels.test.cjs`（desktop） | 0 | `c05-channels-tests.log`（7 PASS） |
| `node --test test/c06-bilibili.test.cjs`（desktop） | 0 | `c06-bilibili-tests.log`（10 PASS） |
| `go test ./internal/app -run 'TestC09\|TestPlatformAccountSync\|TestPlatformMetricsRefresh\|TestPlatformSync\|TestBE02CancelPlatformSync' -count=1 -v`（server） | 0 | `c09-sync-tests.log`（30 PASS） |
| `node --test test/rulepack-loader.test.cjs test/publish-executor.test.cjs`（desktop） | 0 | `c10-xhs-guard-tests.log`（26 PASS） |
| `go test ./internal/app -run 'TestMediaAsset\|TestBeats' -count=1 -v`（server） | 0 | `d01-video-assets-tests.log`（8 PASS） |
| `node --test test/local-video.test.cjs test/media-local-video-ipc.test.cjs`（desktop） | 0 | `d01-desktop-local-video-tests.log`（11 PASS） |
| `go test ./internal/app -run TestVideoReview -count=1 -v`（server） | 0 | `d02-video-review-tests.log`（2 PASS） |
| `go test ./internal/app -run TestVideo -count=1 -v`（server） | 0 | `d05-video-derive-tests.log`（11 PASS） |
| `node --test tests/hardcode-allowlist.test.mjs tests/platform-registry-parity.test.mjs`（renderer） | 0 | `c04-renderer-guard-tests.log`（4 PASS） |
| renderer 定向单测两批（57 + 10） | 0 | `renderer-unit-targeted.log`（67 PASS） |
| `pnpm build`（desktop） | 0 | `desktop-build.log` |
| `go vet ./internal/externaldata/... ./internal/app`（server） | 0 | `go-vet.log` |
| `node scripts/g02-structure-guard.mjs`（repo 根） | 0 | `g02-structure-guard.log` |

## 4. 环境与遗留说明

- **dev DB**：盘点前 5440 无监听；经 `docker compose -f deploy/docker-compose.dev.yml up -d` 起 `ops-dev-postgres-1`（`127.0.0.1:5440`）后测试方可运行。
- **advisory lock 遗留观察**：期间发现前序/后台 `app.test` 残留进程持有 `pg_advisory_lock(20261019,1)`，导致后续 `go test` 在 `TestMain` 阻塞（无 `=== RUN`、至超时被 kill）。清理残留 `app.test`/`go` 进程、确认 `ops_test` 会话归零后复跑通过；该现象为本地进程残留，非产品代码缺陷。本轮未改动调度/锁实现。
- **未重跑项**：整组 Playwright 桌面 E2E（需 dev server 栈与 Electron 窗口）未在本轮重跑；D-02 的 2 条 E2E 沿用 W10 历史证据（24 passed）。HC-01–HC-31 红线测试未在本轮整组复跑（定向 Go 集均 exit 0）。
- **未提交**：本轮新增 3 个测试文件与本证据目录均未 `git add/commit/push`，由 Organizer 统一提交。
