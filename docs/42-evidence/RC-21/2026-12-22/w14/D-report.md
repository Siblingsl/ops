# W14 并行 D：桌面 / 测试 / 安全 / 性能 / 冻结项逐项盘点报告

- 日期：2026-12-22｜方向：W14-D（桌面/测试债/守卫/安全/性能/冻结与取消项）
- 基线：`main`（工作树含他人或此前遗留未提交改动，见 §6；本轮未回退、未覆盖）
- 覆盖条目：E-03、E-04、E-08、E-09、E-10、E-11、E-12、E-14、E-15、E-16、E-17、E-19、F-01、F-02、F-04、F-05、C-08
- 依据文档：`docs/46` §3/§6、`docs/04`、`docs/05`、`docs/06`、`docs/08`、`docs/16`、`docs/28`、`docs/43`、`docs/42`、`docs/design/closure-blocker-list.md`、`desktop/forge.config.cjs`、`.github/workflows/ci.yml`
- 阅读方式：每项给出「现状 / 限制 / 所需用户输入 / 具体步骤 / 验收标准 / 预计耗时 / 可并行前置 / 关联阻塞」。红线、冻结、取消项只列解锁流程，本轮未实现。

## 0. 口径与豁免（W14 用户决策，必须遵守）

1. **A-03 / F-06 的 ≥8h 长跑与真实平台采集已由用户明确豁免验收**：本轮不列为未完成项，证据不得写成「已通过」。RC-21 既有 485.1m 记录与 3 处客观边界保持原样（`docs/42` RC-21 收口记录）。
2. 不触碰：真实账号 / 平台 / 凭证 / 真机 / 证书 / 正式环境 / RC 冻结 / 红线项；不擅自改 owner 决策；不伪造或放宽断言；不删除、跳过、放宽 HC-01～HC-31 与受保护测试。
3. 本轮未执行：全量桌面 E2E（5287 / 8287 / 8297）、`-shuffle=on` 两轮、生产 HTTPS 通道、真实模型旅程、真机/真账号走查。
4. 本轮未修改：`docs/08`、`docs/46`、`AGENTS.md`、`.gitignore`、受保护测试、W13 已提交 Linux 快照、平台/内容域文件及其他子代理域文件。

## 1. 本地复核结果（本轮实跑证据）

日志目录：`docs/42-evidence/RC-21/2026-12-22/w14/`

| 复核项 | 命令 / 入口 | 结果 | 日志 |
| --- | --- | --- | --- |
| G-02 结构守卫（F-02 要求归零） | `node scripts/g02-structure-guard.mjs` | **PASS**，exit 0；baseline `3e8be0c1a6f9`，routes 111→140，migrations 111→157，deltas 88，exceptions 2 | `w14_d_g02_guard.log` |
| HC 守卫套件（HC-01～31） | `go test ./internal/app -run 'TestHC' -count=1 -timeout 5m` | **PASS**，exit 0，`ok ops/internal/app 97.274s` | `w14_d_hc_suite.log` |
| E-19 app 定向测试 | `go test ./internal/app -run 'TestE19' -count=1 -timeout 5m` | **PASS**，exit 0，`ok ops/internal/app 10.695s`（含 G7 上下文包/预算截断/回退隔离/路由凭证/上游拒绝 5 条合同） | `w14_d_e19_app.log` |
| E-19 对抗边界（documentparse） | `go test ./internal/documentparse -run 'TestAdversarial' -count=1 -timeout 5m` | **PASS**，exit 0，`ok ops/internal/documentparse 108.778s`（13 例） | `w14_d_docparse_adv.log` |
| E2E 边界守卫 | `node --test tests/e2e-boundary.test.mjs`（renderer） | **PASS**，7/7，exit 0 | `w14_d_boundary_guard.log` |
| Renderer 全量单测 | `node --test tests/*.test.mjs` | **PASS**，511/511，fail 0，21.75s | `w14_d_renderer_unit.log` |
| Renderer 类型检查 | `pnpm typecheck`（renderer） | **PASS**，exit 0 | `w14_d_renderer_typecheck.log` |
| Desktop 类型检查 | `pnpm typecheck`（desktop） | **PASS**，exit 0 | `w14_d_desktop_typecheck.log` |
| BE-03 权限矩阵清单守卫 | `node scripts/check-route-permissions.mjs --check` | **FAIL（exit 1）**：清单 652 → 现取 677，新增 25、移除 0。详见 §3.1 | （命令直出，未另存日志） |
| Dependabot 告警 | `gh api repos/Siblingsl/ops/dependabot/alerts` | **open=0**；fixed=46（`docs/28` §8.7 记 47，差 1 本轮未追查，见 §3.10） | — |

**本轮未发现可在不触碰外部前置 / 共享文件 / 权限模型的前提下安全补齐的纯本地代码缺口**，因此未新增业务代码或受保护测试；仅产出只读分析脚本与复核日志（§6）。

## 2. 逐项结论

### E-03 — AddMenu 入口 / 角色切换 / CF-P2-DOC-DRV-01（阻塞：owner 决策 + 真实 Electron 复测）

- **现状**：`renderer/pages/Agent.tsx` 已有例行任务 `IconButton`（`routinesEnabled` 闸）；角色选择已存在（`selectedRoleID`，REF41 A6）。`AddMenu` 中 routine 项未在真实 Electron 浮层渲染；`CF-P2-DOC-DRV-01` 的 28 处「添加附件」点击点待 UI 演进收敛后判定；真实 Electron 浮层失效未复测。
- **限制**：产品动线落点未定（`docs/46` §7.1 #10）；不得新增「全部执行 / 批量确认」类按钮；不绕过逐张执行红线；不改动平台/内容域文件。
- **所需用户输入**：① AddMenu 呈现方案（入口位置、角色切换落点）；② 是否接受当前例行任务入口形态；③ 真实 Electron 复测环境（Windows 真机或桌面 E2E runner）。
- **具体步骤**：
  1. owner 拍板 §7.1 #10 动线方案；
  2. 按决策补 renderer 入口与角色切换（最小改动，不重构无关模块）；
  3. 真实 Electron 跑 `agent-documents` / `agent-routines` 相关 project；
  4. 28 处附件点击点在 UI 演进后重写 spec，证据归档 `docs/42-evidence/`。
- **验收标准**：真实 Electron 下浮层可弹出、例行/角色入口可见可用；附件点击点适配通过；证据路径回写 `docs/08`；不冒充已验证。
- **预计耗时**：决策 0.5–1d；实现 + 真机回归 1–2d（不含 E-04 flaky 定位）。
- **可并行前置**：无外部依赖；可与 E-04 测试债清理同批。
- **关联**：`CF-P2-DOC-DRV-01`、DEV-AI27-07、REF41。

### E-04 — 测试债 / flaky 复核（阻塞：全量 E2E 环境 + opt-in 凭证；纯本地部分本轮已复核）

- **现状**：
  - `agent-documents.spec.ts` 仍在 `desktop-renderer-shared-scenarios` project（`renderer/playwright.config.ts:146`）；23 例历史环境失配由 `CF-P2-DOC-DRV-01` 登记。
  - `agent-ot06-old-ui.spec.ts` 由专用 `renderer/playwright-ot06.config.ts` 覆盖（W9 记录 2/2 PASS），**未进 CI**；CI e2e job 只跑 `desktop-renderer` + `shared-scenarios`（`.github/workflows/ci.yml:261`）。
  - 历史 flaky 点位：`agent-p0-ot01-perf.spec.ts:8`（116ms > 100ms）、`qa26-b1-endform-desktop.spec.ts:44`（偶发 500）、`desktop-agent-account-model.spec.ts:4`（revision 竞态）。
  - env / feature opt-in skip 用例（本轮在代码中核到的闸口）：`g8-export-electron.spec.ts:84`（`OPS_QA26_NATIVE_SAVE_DIALOG`）、`g1-setup.spec.ts:10`（`OPS_QA26_G103_SETUP`）、`g1-public-preview-electron.spec.ts:35`（`OPS_QA26_G104`）、`tpl-library.spec.ts:12`（`OPS_E2E_TPL_LIBRARY`）、`platform-intents-real-electron.local.spec.ts:40`（`OPS_E2E_PLATFORM_URL/API`）、`plugins-settings.spec.ts:33`（`plugin_mcp` feature）、`cx19-formal-download-journey.spec.ts:49`（`OPS_CX_FORMAL_DOWNLOADS`）。`docs/08` 记「7 例 UIA opt-in skip」，与上述 env 闸口的精确映射待 UINT 在全量 E2E 注册后复核。
  - HC26 422 瞬态：W8 AG06 UUID 误判已修（`0ba71aaf`）；本轮 HC 一次全绿，根因未正式关闭（见 F-01）。
- **限制**：不删除/跳过/放宽断言；不重跑 W13 Linux 快照；不跑全量长 E2E；ot06-old-ui 处置须 UINT 决策，不在本轮擅自纳入 CI 或归档。
- **所需用户输入**：ot06-old-ui 处置口径（纳入 CI 专用 config 或归档 spec）；各 opt-in 用例的真实环境凭证 / 开关。
- **具体步骤**：
  1. UINT 决策 ot06 专用 config 是否进 CI（纳入则在 CI 增专用调用；归档则 spec 与证据一并归档，不动断言）；
  2. 串行复跑 3 个 flaky 点位各 ≥3 次，定位时序/竞态根因；
  3. 登记 7 例 opt-in skip 与环境变量映射，补「缺什么 / 如何提供」；
  4. HC26 在干净树重复跑 ≥3 次，定 422 瞬态根因；
  5. 证据归档 `docs/42-evidence/`，路径回写 `docs/08`。
- **验收标准**：flaky 点位连续 N 次通过或根因落档；skip 映射完整；HC 全绿；未放宽任何既有断言。
- **预计耗时**：纯本地登记 0.5–1d；flaky 根因另计（视复跑次数）。
- **可并行前置**：无。
- **关联**：`CF-P2-DOC-DRV-01`、`CF-AW-06`、`CF-AW-09`、HC-26。

### E-08 — CF-P2-CA-03 混布 / DPI / 外部环境；AW-08 读屏；旧二进制回退（阻塞：真机/双环境 + 授权）

- **现状**：代码侧权限 / 混布链路已有部分合同（`CF-P2-CA-02` 由 QA26 G2-05 覆盖）；真凭证、撤权现场、混布环境、读屏、旧二进制回退均未验。`CF-P2-CA-03` blocked 12（30/5/0）；`CF-AW-08` blocked 5（80/0/0）。
- **限制**：不使用真实账号/凭证；不碰正式环境；读屏与混布只在授权环境执行。
- **所需用户输入**：两台设备（或两个系统环境）、测试账号、撤权演练授权、读屏器（NVDA/JAWS）、上一版安装包与安装目录。
- **具体步骤**：
  1. 备 Windows 10 / 11 双环境或双机；
  2. 新旧两版客户端连同一库，核对数据/登录/设备连接不崩；
  3. 跑权限 403、撤权、混布用例；
  4. 物理 DPI 100/125/150/200% + 读屏走查；
  5. 旧二进制回退演练（升级 → 回退，核对 userData、作品、指标不丢）；
  6. 证据归档，路径回写 `docs/08`。
- **验收标准**：`CF-P2-CA-03` 五条现场通过；`AW-08` 读屏/缩放/旧版回退留证；混布下权限隔离与通知归属可复现。
- **预计耗时**：1–2d（含环境搭建）。
- **可并行前置**：E-09 / E-10 打包产物；真机环境。
- **关联**：`CF-P2-CA-03`、`CF-AW-08`、T-132-27、DT-04。

### E-09 — macOS 打包目标（阻塞：macOS 构建机 + owner 决策）

- **现状**：`desktop/forge.config.cjs` 仅 `MakerSquirrel`（Windows x64）；无 darwin target；无苹果证书配置。`docs/42` RC-16 历史口径：macOS 仅静态前置排查（`docs/42-evidence/RC-16/macos-static-audit.md`），未执行实际打包/签名/公证。
- **限制**：未授权不引入签名/公证；不在 Windows 本机产出 macOS 包；不改动现有 Windows 打包白名单。
- **所需用户输入**：macOS 构建机（macOS 14+，Xcode/命令行工具）；Apple Developer 账号与证书（若签名）；owner 是否需要 macOS 发布的拍板。
- **具体步骤**：
  1. owner 拍板 macOS 发布口径（RC-16 延后项）；
  2. `forge.config.cjs` 增 `MakerZIP` / `MakerDMG` 与 darwin target；
  3. 构建机 `pnpm install --frozen-lockfile` → `pnpm make`；
  4. 本机安装/启动/卸载走查；
  5. 证据归档。
- **验收标准**：macOS 安装包生成、可装可启动；未签名口径如实标注；Windows 产物回归不受影响。
- **预计耗时**：0.5d 配置 + 0.5–1d 构建机验证。
- **可并行前置**：无。
- **关联**：RC-16、T4-7、OPT-E02。

### E-10 — Windows 代码签名 / 分发合规（阻塞：证书 + 采购决策）

- **现状**：安装包为未签名试用版（`NotSigned`）；无签名证书配置；安装包发布者/产品名/URL 等元数据已部分就位（Squirrel name `OPSDesktop`）。
- **限制**：不购买/配置真实证书；不碰正式环境；签名前须 owner 决策与合规口径确认。
- **所需用户输入**：EV/OV 代码签名证书（含私钥离线保管方案）、发布主体信息、分发渠道要求（SmartScreen 声誉/白名单）。
- **具体步骤**：
  1. owner 拍板签名口径；
  2. 采购证书并离线保管（不入库、不进日志）；
  3. Forge 配置签名（Squirrel 安装包 + 安装包元数据）；
  4. 真机验证签名链、SmartScreen 提示、版本覆盖升级；
  5. 证据归档。
- **验收标准**：安装包签名有效、发布者信息正确、升级路径通过；未签名口径保留对照样本。
- **预计耗时**：证书采购周期另计；配置 + 验证约 1d。
- **可并行前置**：与 E-09 同批。
- **关联**：RC-16、T4-2/5/8、OPT-E02。

### E-11 — EXT-01/02/03 扩展权限收敛（阻塞：D-243 细节取值确认 + 真站环境）

- **现状**：`desktop/chrome-extension/manifest.json` MV3，`host_permissions: ["<all_urls>"]`，`optional_permissions: ["debugger"]`。D-243（2026-12-21 owner 批准推荐方案 1）解冻 E-14 真站 MFA 旅程；权限收敛分两步：先 `optional_host_permissions` 动态授权 + binding origins 白名单，`activeTab` 仅用于无注入动作；过渡期权限登记到期复核。**方案尚未实施**。
- **限制**：不擅改 D-243 已批边界；真站 MFA 人工接管，不绕验证码；不绕过 Native Host 配对、域名白名单、日志脱敏边界（EXT-01）。
- **所需用户输入**：EXT-01 评估结论确认（可选 host 权限 + origins 白名单；activeTab 边界）；过渡期权限到期复核口径；测试站点/账号。
- **具体步骤**：
  1. owner 确认 D-243 细节取值；
  2. manifest 改 optional host 权限 + origins 白名单；
  3. 扩展单测 + ≥1 真站冒烟（Native Host 配对短码一次性/过期、域名白名单、日志脱敏按 EXT-01 边界）；
  4. 过渡期权限登记到期复核；
  5. 证据归档。
- **验收标准**：真站旅程 MFA 人工接管通过；权限收敛生效；无越权日志；未把冻结项写成已验收。
- **预计耗时**：1–2d（不含评估往返）。
- **可并行前置**：E-14 真机旅程。
- **关联**：RC-07（D-243 后已批准、待实施）、`CF-P2-EXT-01/02/03`、EXT-01。

### E-12 — DT-04 UIA 主链路；CF-DESK-04/05；RC-22 战略冻结（阻塞：另立项 + 隐私边界结论）

- **现状**：`desktop/src/` 已有 `computer-authorizations.ts`、`computer-command-executor.ts`、`computer-worker-host.ts`、`ipc/computer.ts`、`ipc/computer-contract.ts`（T6/T8 隔离 worker 截图链路）。DT-04 UIA 主链路暴露未做；`CF-DESK-04` todo 10（20/0/0）、`CF-DESK-05` todo 0（上游未动，截图管道不存在）；RC-22「UIA/窗口截图真 GUI 电脑控制」战略冻结。
- **限制**：不擅解冻 RC-22；不绕过隐私边界；DT-04 不在 35/34 编号内，须另立项批准后开工。
- **所需用户输入**：owner 立项批准 DT-04；27/W17c 隐私边界结论；UIA/截图通道产品口径（先本地合同，不直出 RPA）。
- **具体步骤**：
  1. owner 立项与边界结论；
  2. DT-04 暴露 UIA 主链路（本地合同先行）；
  3. `CF-DESK-04` 主链路段验收；
  4. `CF-DESK-05` 截图管道；
  5. 真机回归。
- **验收标准**：DT-04 链路合同 + 真机走查通过；隐私边界留证；RC-22 状态按决策更新（不自行改冻结标记）。
- **预计耗时**：2–3d（立项后）。
- **可并行前置**：无。
- **关联**：`CF-DESK-04/05`、DT-04、RC-22、CF-DESK-08（IPC 段已定向验收）。

### E-14 — Chrome 扩展真站旅程 / MFA（阻塞：测试浏览器 + 站点账号 + MFA 通道）

- **现状**：W02 技术验证扩展 + Native Host 本机代码存在；扩展不随产品分发（`forge.config.cjs` ignore 含 `chrome-extension/`）；真站登录 / MFA 旅程未验。
- **限制**：不使用真实账号批量操作；MFA 人工接管；不碰正式平台写入；证据不载敏感凭证。
- **所需用户输入**：测试浏览器/站点账号、MFA 通道（短信/验证器/扫码）、Native Host 配对短码环境。
- **具体步骤**：
  1. 本机加载未打包扩展；
  2. 完成 Native Host 配对（短码一次性/过期核对）；
  3. 真站登录 → 必要 MFA 人工接管 → 受控动作 → 结果回读；
  4. 日志脱敏核对；
  5. 证据归档。
- **验收标准**：真站旅程走通；MFA 未绕过；无越权/敏感日志；配对短码过期行为可复现。
- **预计耗时**：0.5–1d（环境就绪后）。
- **可并行前置**：E-11 权限收敛。
- **关联**：RC-07、EXT-01、D-243。

### E-15 — RC-09 MCP 真实客户端/服务端/OAuth；D-186 边界（阻塞：解冻决策 + D-186 批准）

- **现状**：desktop 侧 `mcp-host.ts`、`mcp-oauth.ts`、`mcp.ts`、`mcp-call-executor.ts` 存在；server 仅注册 `GET /tools/mcp/connections`（`server/internal/app/agent.go:2193`）；动态 `mcp__*` 工具 `tools/call` 执行链路未通；`00092` 账本无 args/result 列；D-186 仍为提议、未批准；`CF-DESK-03` 未启动；`plugin_mcp` 默认禁开。
- **限制**：RC-09 战略冻结；不擅开 `plugin_mcp`；D-186 未批前不实施 P1–P5；不引入第三方工具市场类能力。
- **所需用户输入**：owner 批准是否解冻 RC-09；D-186 P1–P5 范围批准；真实 MCP 服务 / OAuth 客户端（或复用示例服务）；`CF-DESK-03` 立项。
- **具体步骤**：
  1. owner 拍板是否解冻 RC-09；
  2. 批准 D-186 P1–P5 范围；
  3. 补 POST connections 与 `tools/call` 链路、账本 args/result 列；
  4. OAuth 服务旅程真机验证；
  5. 守卫 / 审计补齐；
  6. 证据归档。
- **验收标准**：真实 MCP 工具调用 + OAuth 旅程通过；权限/审计留证；RC-09 状态按决策更新。
- **预计耗时**：3–5d（解冻后）。
- **可并行前置**：无。
- **关联**：RC-09、`CF-DESK-02/03`、D-186、`CF-SKAG-02`。

### E-16 — RC-10 飞书 ChatOps 真实 tenant token 外呼（阻塞：解冻决策 + 飞书应用凭证）

- **现状**：`server/internal/app/feishu_bot.go` 已有 webhook 卡片外呼与入站 webhook challenge/签名校验；`feishuReply` 注释明确：入站回复走 webhook 机器人，**真实 `tenant_access_token` API 回复未实现**；真实租户外呼未验。
- **限制**：RC-10 战略冻结；不接触真实租户凭证；不擅开机器人推送；webhook/secret 不回显明文。
- **所需用户输入**：owner 解冻决策；飞书自建应用凭证（app_id/secret）、群机器人 webhook、测试群。
- **具体步骤**：
  1. owner 拍板；
  2. 实现 `tenant_access_token` 获取与 API 回复（替换 webhook 单向卡）；
  3. 真机：绑定 → 指令 → 站内通知 / 飞书回卡；
  4. 签名 / 防重放核对；
  5. 证据归档。
- **验收标准**：真实租户旅程通过；token 不落日志；入站签名校验有效；绑定/解绑/通知归属正确。
- **预计耗时**：1–2d。
- **可并行前置**：无。
- **关联**：RC-10。

### E-17 — CL-05/07/04 退回 / 离线归档 / 报告依据（取消项，待 owner 复核）

- **现状**：无 review-return / offline-archive / report-basis 端点与 schema；产品形态未定。`RC-20`（协作增强使用证据与拍板）已取消。
- **限制**：已取消；不擅自按新设计实现；须 owner 决策后另立编号；不改动平台/内容域模型。
- **所需用户输入**：owner 确认 CL-05/07/04 取消状态；若重启，退回规则、离线归档形态、报告依据链路需求。
- **具体步骤**：
  1. owner 复核 CL-05/07/04 取消状态；
  2. 若重启，`docs/90` 登记新决策号 → `04/05/06` 补规格 → 另立编号实现；
  3. 本地合同先行，再谈真机。
- **验收标准**：决策落档；重启项有规格与编号；不实现未批准设计。
- **预计耗时**：决策 0.5d；重启另计。
- **可并行前置**：无。
- **关联**：RC-20、CL-04/05/07。

### E-19 — 阶段 C 未关闭（专章见 §4）

- **现状一句话**：本地 Go 契约 / 并发 / 权限 / mock 与对抗边界、资源矩阵探针、预算并发、provider cancel、G7 合同在本轮定向复跑全部 PASS；**真实 Electron 物理环境、跨设备物理竞态、完整发布矩阵 / 旧二进制回退、真实模型遵从旅程、图片 vision 旅程仍未关闭**。阶段 C 不得据此判定完成（`docs/16` L3、L1808、L1831）。

### F-01 — 真账号 / 真通道 / 模型遵从 / RC-16 残余 / RC-25 残余

- **现状逐条**：

| 编号 | 已补 / 已有证据 | 缺口（未关闭） |
| --- | --- | --- |
| `CF-PS-01` | 代码侧守卫与 `noteContent:'unknown'` 落地（`docs/21` §十七点六十六根因链） | TTL 三次实测未做：需真账号 + `OPS_DESKTOP_PLATFORM_ENABLED=1`；`21` 续进数字须非 null |
| `CF-PS-02` | 绑定链路代码就位 | 公众号绑定样本 ≥10 篇未做；`21` 登记覆盖数 |
| `CF-PS-03` | mock 401 串联测 PASS（`docs/34` §6） | 真实浏览器 `waitForStableURL` 401 拦截时序录屏未做 |
| `CF-SKAG-01` | 本机明文回环通道已验（chat/tools 全通） | 生产合格 HTTPS `agent_chat` 通道未验；`CF-SKAG-02` 真实列阻塞于 SKAG-01 |
| `CF-AW-07` | 链路全通 + R02/R03 迭代级样本 | 全绿需模型稳定遵从 §9.7（当前偶发不遵）；R02 还需真 Chrome 后台标签在线 |
| RC-16 残余 | Windows 未签名试用版口径收口（IME/Toast/安装升级卸载留证） | `agent_goal` 本体物理点击未完成；首次 HC26 422 瞬态根因未定位（W8 AG06 UUID 误判已修；本轮 HC 一次全绿，根因仍不记为已关闭） |
| RC-25 残余 | 总验收 5/5 PASS（2026-12-03） | `work_ids` 多作品批量录入按单篇口径；多作品批量录入缺口未补 |

- **限制**：真账号 / 真平台采集与 ≥8h 长跑已按用户决策豁免验收，**不列为未完成、不得写通过**；不碰真实凭证 / 正式环境。
- **所需用户输入**：测试账号与站点权限；生产 HTTPS 部署环境；稳定遵从模型配置；真 Chrome 在线会话；RC-16 真机复测窗口。
- **具体步骤**：
  1. `CF-PS-01`：开启 `OPS_DESKTOP_PLATFORM_ENABLED=1`（进程启动时读取，改后重启 API），真账号跑 3 次 TTL，核对 `21` 续进数字非 null；
  2. `CF-PS-02`：真公众号绑定并采集 ≥10 篇样本，`21` 登记覆盖数；
  3. `CF-PS-03`：真浏览器登录会话下跑 401 拦截旅程，录屏时序证据；
  4. `CF-SKAG-01`：部署环境提供生产 HTTPS `agent_chat` 路由后复验（本机回环口径按 27 §11.2.2 已登记 `08`）；
  5. `CF-AW-07`：模型侧换稳定遵从提示词的模型或调教后复跑；R02 保留真 Chrome 后台标签在线；
  6. RC-16 残余：真机完成 `agent_goal` 物理点击；HC26 干净树重复跑 ≥3 次定 422 瞬态根因；
  7. RC-25 残余：另立编号补多作品批量录入链路。
- **验收标准**：各阻塞项现场证据归档并回写 `docs/08`；mock / 本机回环证据不冒充真通道；不放宽断言。
- **预计耗时**：PS-01/02/03 各 0.5–1d（账号环境就绪后）；SKAG-01 0.5–1d；AW-07 1–2d；RC-16 残余 0.5–1d。
- **可并行前置**：无外部技术前置；账号/通道由 owner 提供。
- **关联**：`CF-PS-01/02/03`、`CF-SKAG-01/02`、`CF-AW-07`、RC-16、RC-25。

### F-02 — 测试债与守卫稳定（本地部分本轮已复核；长 E2E / 竞态未跑）

- **现状**：
  - 本地守卫：G-02 PASS；HC 套件 PASS；renderer 单测 511/511；边界守卫 7/7；双端 typecheck exit 0（§1）。
  - **BE-03 清单漂移（本轮新发现，详见 §3.1）**：`check-route-permissions.mjs --check` exit 1，清单 652 → 现取 677，新增 25、移除 0。CI e2e job 该步骤当前在 main 上会失败（`.github/workflows/ci.yml:257-259`）。
  - 未在本轮执行：全量桌面 E2E（5287/8287/8297）；`go test -shuffle=on` 两轮；desktop 单测复跑；`CF-AW-06` 4 条外部；`CF-AW-09` 残余 panic / 时序；HC26 422 瞬态根因。
  - 证据卫生：本轮未扫描既有证据目录；既有脱敏/PNG 扫描口径见 RC-25 标准 4。
- **限制**：不跑全量长 E2E；不重跑 W13 Linux 快照；不删除/跳过/放宽断言；不把 CI 未覆盖的本地用例写成 CI 已验。
- **所需用户输入**：BE-03 清单更新的评审归属（哪条 UINT 负责复核 25 条新路由守卫面）；长 E2E 窗口。
- **具体步骤**：
  1. 由对应 UINT 运行 `node scripts/check-route-permissions.mjs --write` 重新生成清单，逐条复核 25 条新路由的守卫 / 工作区过滤 / 审计标记（静态扫描有假阳/阴，须人工评审，不当作已证明隔离正确）；
  2. 复核后跑 `--check` 归零；
  3. 干净树跑 `go test ./internal/app -shuffle=on -count=1` 两轮；
  4. 复跑 desktop 单测与全量桌面 E2E，登记失败/竞态；
  5. 闭环 `CF-AW-06` 外部 4 条、`CF-AW-09` 残余 panic/时序；
  6. 证据归档。
- **验收标准**：BE-03 清单与源码一致且 `--check` exit 0；shuffle 两轮无随机失败；既有 HC 与断言不被放宽；证据路径回写 `docs/08`。
- **预计耗时**：清单复核 0.5–1d；shuffle + desktop 单测 0.5d；全量 E2E 另计（长窗口）。
- **可并行前置**：无。
- **关联**：G-02、BE-03、`CF-AW-06/09`、HC-26。

### F-04 — 迁移 / 数据兼容；00088 生产；备份加密 / 异地边界

- **现状**：
  - 00145–00157 演练 PASS（`docs/42-evidence/F-04/README.md`）：空库 Up version=157、旧库 00144→157 兼容、13/13 带数据 Down 拒绝、13/13 空表 Down 可退、二次 Up 幂等、约束抽查 15/15 拒绝。
  - **00088 正式环境保护验收未验**：守卫内容为 `account_profile.topic_stock_policy` 非空时 Down 直接 `RAISE EXCEPTION`，防降级静默丢弃用户事实；生产变更须 owner 单独授权窗口。
  - **备份加密 / 异地归档未内置**：`deploy/backup.sh` 全库逻辑备份 + 数据卷 tar.gz；备份文件 gzip 非加密；异地上传/归档不在应用层内置，属宿主运维边界（`docs/06:556` 对账注记）。
- **限制**：不擅动生产数据；不补内置加密 / 异地副本（须 owner 另立决策）；不执行会丢数据的迁移。
- **所需用户输入**：生产迁移授权窗口；管理员连接串（受控环境）；备份加密主密钥离线保管方案；异地容灾目标（rclone/scp 等）与异地恢复演练窗口。
- **具体步骤**：
  1. 授权窗口内做生产迁移前后只读核对（版本水位、配置行数、回滚守卫）；
  2. 00088 降级路径实测（若已有水位配置，先导出/保留配置再前滚修复）；
  3. 宿主侧追加加密归档与异地副本步骤；
  4. 异地恢复演练：临时 Compose 项目 + 独立卷恢复，校验 `/healthz` 与图片字节数 / SHA-256，目标 10 分钟内；
  5. 证据归档。
- **验收标准**：生产迁移/降级留证；备份加密与异地恢复路径实地通过；未内置项如实标注边界。
- **预计耗时**：生产窗口 0.5–1d；备份/异地方案与演练 1–2d（宿主侧）。
- **可并行前置**：无。
- **关联**：`docs/24` 00088 对账注记、`docs/06:556`、RC-17。

### F-05 — 依赖安全 / CI 闸门核对

- **现状**：
  - Dependabot：open=0；fixed=46（`docs/28` §8.7 记 47，差 1 本轮未追查，见 §3.1）。
  - `govulncheck` 本轮未重跑；W8 记录 0 告警（`docs/28` §8.6）。
  - pnpm audit：renderer 记录 No known vulnerabilities；desktop 1 high（`plist`，传递依赖，可选/非必需入口），**待 owner 决策**（升级/替换/豁免登记）。
  - CI 缺口（对照 `docs/28` §8.4 与 `ci.yml`）：① CI 无依赖 audit 闸；② server job 只跑 `go test -p 1 ./...`，无独立 `go vet` 步骤；③ desktop typecheck 已独立成步（`.github/workflows/ci.yml:111-112`）；④ G-02 守卫在 desktop job 从基线复算（`fetch-depth: 0`）。
- **限制**：不升级未决依赖；不擅改 owner 对 plist 的处置决策；不放宽断言；不为联调便利默认开放生产高风险开关。
- **所需用户输入**：plist 1 high 的处置口径；CI 审计闸门纳入范围（pnpm audit / govulncheck / go vet）。
- **具体步骤**：
  1. owner 拍板 plist 处置（升级到修复版本 / 替换传递依赖 / 登记豁免）；
  2. CI 增依赖 audit 闸（renderer/desktop `pnpm audit`；server `govulncheck`）；
  3. server job 增独立 `go vet ./...` 步骤；
  4. 重跑 Dependabot 核对 open/fixed 计数并同步 `docs/28`；
  5. 证据归档。
- **验收标准**：CI 闸门全绿；plist 处置落档；无未登记已知高危；不把记录口径当成本轮复验结果。
- **预计耗时**：闸门配置 0.5d；依赖升级/替换另计（视包链）。
- **可并行前置**：无。
- **关联**：`docs/28` §8.4/8.6/8.7、Dependabot、HC 守卫。

### C-08 — web/ 残留 / 双端一致性（RC-24 已取消）

- **现状**：`web/` 下仅剩空的 `dist` 目录（无 tracked 源码，`git ls-files web` 计数 0）；独立 web/ 已按 D-224 物理删除，只读存档标签 `archive/web-before-removal`；RC-24「Web/桌面双端一致性」已取消。
- **限制**：不恢复第二套浏览器前端；不把存档「恢复一半」混进工作树；不重引入 Web 端口（5179/8180/8191）。
- **所需用户输入**：无外部输入；如确认 `web/dist` 为残留空目录，可在对应 wave 清理。
- **具体步骤**：
  1. 核对 `web/dist` 非其他产物依赖（当前为空目录）；
  2. 清理残留空目录；
  3. 归档只读标签保持；后期若 renderer 同源演化 Web，另立跨构建验证项。
- **验收标准**：工作树无 web/ 残留产物；无第二套前端入口；边界守卫仍通过。
- **预计耗时**：0.1d。
- **可并行前置**：无。
- **关联**：D-224、RC-24、`docs/43`。

## 3. 本轮新发现的本地缺口（需 UINT / owner 处置，本轮未改）

### 3.1 BE-03 权限矩阵清单漂移（652 → 677）

- 命令：`node scripts/check-route-permissions.mjs --check`，exit 1。
- 差异：新增 25 条路由、移除 0。静态扫描可疑标记分布（**仅标记，不判定为权限缺陷**；BE-03 规格明确静态扫描有假阳/阴，隔离正确性须人工评审）：
  - `desktop/device-connectors/sync`（`handleDesktopDeviceConnectorSync`）：no_guard
  - `/agent/devices`、`/agent/device/capabilities`：no_guard、no_audit
  - 设备授权/交接簇：`/agent/conversations/{id}/device-grants`（POST/GET）、`/agent/conversations/{id}/device-target-requests`（GET）、`/agent/device-target-requests/{id}/dismiss`、`/agent/device-grants/{id}`（DELETE）、`/agent/device-grants/{id}/handoff`、`/tools/device/devices`、`/tools/device/target-requests`、`/tools/device/handoff`、`/tools/device/commands`：no_guard、no_ws、no_audit
  - `/agent/device-grants/pending`：guard=`desktopReadAndVerifyProof`，no_audit；`/agent/device-grants/{id}/device-ack`：guard=`desktopReadAndVerifyProof`，no_ws、no_audit
  - 设备命令簇：`/agent/device/commands`（POST）、`/agent/device/cards/{card_id}/cancel`、`/agent/device/commands/pending`、`/agent/device/commands/{id}/dispatch`、`/agent/device/commands/{id}/receipt`、`/agent/device/commands`（GET）、`/agent/device/snapshots/{id}`：no_guard（部分 no_ws/no_audit）
  - `/cx/privacy-scanner/health`：no_guard、no_ws
  - `/accounts/{accountId}/format-suggest`、`/accounts/{accountId}/profile-suggest`：guard=`requireEditor,accountFromPath`，no_ws、no_audit
- **处置建议**：由对应 UINT（C-02 多设备协作链路归属方）在评审会上逐条核对：守卫是否由注册组中间件提供（静态扫描不可见）、工作区过滤与审计是否到位；核对后 `--write` 重新生成清单，跑 `--check` 归零。本轮未覆写 `docs/acceptance/route-permissions.json`。
- 分析脚本：`w14_d_route_diff.mjs`（只读，对齐 `check-route-permissions.mjs` 扫描逻辑）。

### 3.2 Dependabot 计数差 1

- `docs/28` §8.7 记 fixed=47；本轮 GitHub API 直读 fixed=46、open=0。差 1 未追查（可能为状态重分类/auto_dismissed），本轮未改 `docs/28`。F-05 处置时一并复核。

## 4. E-19 阶段 C 逐条核对（对照 `docs/16` L3 / L1808 / L1831 与 `docs/08` W13-P0-3 记录）

### 4.1 关闭条件对照表

| 关闭条件（`docs/16` L1808 验证层次） | 已有证据（截至本轮） | 本轮复跑 | 结论 |
| --- | --- | --- | --- |
| ① Go 契约 / 并发 / 权限 / mock | UE-19-1 对抗 13 例；UE-19-2 资源矩阵探针（`E19_PROBE=1`）；UE-19-3 预算并发 / provider cancel；`-race` 诊断 DATA RACE=0；G7 上下文包 / 预算截断 / 回退隔离 / 路由凭证 / 上游拒绝 5 条合同 | `TestE19` PASS 10.695s；`TestAdversarial` PASS 108.778s（13 例）；HC PASS 97.274s | **本地口径已补**；真实环境层仍未关闭 |
| ② Web E2E 覆盖全部可用增量和原视觉 | 历史 W7–W10 本地 E2E 记录；本轮未全量复跑 | 未跑（长 E2E，约束排除） | **部分**；待全量 E2E 注册复核 |
| ③ 真实 Electron 浅深主题 / 缩放 / 拖放 / 保存 / 通知 / 退出 / 快捷键 / 本机模型掉线 | 仅历史局部真实 Electron mock / 自动化；物理 DPI / IME / 读屏未验 | 未跑 | **缺** |
| ④ 至少 1 个真实工具模型跑旅程 1/2/3 各 3 次（完整输出 / 通道 / 失败）；图片另用 vision 模型 | W11/W12 本机网关自检 / 用量落库 / 真实生图；W13 AW13 6/6 PASS；图片旅程未覆盖 | 未跑（真实模型通道） | **部分**；vision 图片旅程缺 |
| ⑤ 例行任务时钟注入 + 真实本地服务验证一次计划触发 | AW13 J6 5 项全过（真实本地计划触发 + 只读例行） | 未重跑 | **本地口径已补**；跨设备/真通道未验 |
| 跨设备物理竞态 | 无物理双设备实测 | 未跑 | **缺** |
| 完整发布矩阵 / 旧二进制回退 / 分阶段开关与新旧客户端混布 | T-AW29/31 部分本地合同；缺完整发布矩阵实跑与旧二进制回滚演练 | 未跑 | **缺** |

> 按 `docs/16` L1831：阶段 C **保持未关闭**；本地测试 / mock 记录不构成阶段 C 完成证据，不得在 `docs/08` / `docs/16` 标关闭。

### 4.2 需要真实 Electron 物理环境 / 跨设备竞态 / 发布矩阵 / 旧二进制回退的配合步骤与验收命令

**A. 真实 Electron 物理环境（对应条件 ③）**
- 所需机器：Windows 10/11 真机（建议 ≥1 台）；多 DPI（100/125/150/200%）；可选第二显示器混布；NVDA/JAWS 读屏器；中文输入法（微软拼音候选窗）。
- 前置：`cd server` 设 `OPS_DESKTOP_PLATFORM_ENABLED=1` 并重启 API；`cd renderer` `pnpm install`；`cd desktop` `pnpm install --frozen-lockfile`、`pnpm build:renderer`。
- 验收命令：
  ```powershell
  cd desktop
  pnpm test:e2e:renderer   # 全量桌面 Playwright；按需 --project=desktop-windows-electron
  # opt-in 用例按需注入环境变量，例如：
  # $env:OPS_QA26_NATIVE_SAVE_DIALOG='1'
  # $env:OPS_CX_FORMAL_DOWNLOADS='1'
  ```
- 验收标准：浅深主题、缩放、拖放、保存、通知、退出、快捷键、本机模型掉线各路径在真机可复现；物理 IME 候选窗 / 通知点击跳转留证；读屏走查无阻塞。证据入 `docs/42-evidence/MATRIX/`，路径回写 `docs/08`。

**B. 跨设备物理竞态（对应条件「跨设备物理竞态」）**
- 所需机器：两台设备（同账号、同工作区）；或两个系统环境并行连同一库。
- 前置：两端客户端版本明确（同版 / 新旧混布）；测试账号与作品可写。
- 步骤：双端并行执行同一业务对象（会话、作品、卡片），核对 fingerprint 冲突、不丢修改、通知仅本人可见；并发写时序与回读留证。
- 验收命令：两端分别 `pnpm test:e2e:renderer` 跑相关 project；人工走查并发旅程并录屏。
- 验收标准：并发写不丢、权限隔离与通知归属正确；竞态根因若有落档。

**C. 完整发布矩阵 / 旧二进制回退 / 混布（对应条件 ⑦）**
- 所需物料：上一版打包产物（安装包 / 解压目录）；当前版产物；新旧客户端各一份；同一测试库。
- 步骤：
  1. 旧版安装 → 登录 → 建作品 / 指标；
  2. 覆盖升级到当前版，核对 userData、作品、指标、设备连接不崩；
  3. 回退到旧二进制，核对数据可读、登录态不异常；
  4. 新旧客户端混布访问同一库，核对兼容；
  5. 分阶段开关（feature gate）在两版行为核对。
- 验收命令：`cd desktop; pnpm make` 出当前版；旧版产物从发布目录 / 归档取回；走查安装 → 升级 → 回退 → 混布。
- 验收标准：发布矩阵各格留证；旧二进制回退不丢数据、不崩；混布兼容；证据归档。

**D. 真实模型遵从旅程（对应条件 ④）**
- 所需：本机网关或真实 API 配置；旅程 1/2/3 场景；vision 模型配置（图片旅程单独走）。
- 步骤：每旅程各跑 3 次，保留完整输出 / 通道 / 失败；图片旅程用 vision 模型另跑。
- 验收命令：服务端隔离库自检 + 打包页内自检 / `agent_chat` 旅程（口径见 W11–W13 记录）；不拿 mock 路径证据冒充真实模型。
- 验收标准：旅程 1/2/3 各 3 次遵从 §9.7；图片 vision 旅程通过；失败样本留档。

## 5. 可写入 `docs/46` §7.3 / §11 的清单摘要（拟议；本轮未改 `docs/46`）

> 以下为待 UINT / owner 复核后登记的摘要文本，供 §7.3（解阻流程）与 §11（已完成功能与剩余项对照）引用。

### 5.1 本地已复核通过（W14-D，2026-12-22）

- G-02 结构守卫 PASS（routes 111→140，migrations 111→157，deltas 88，exceptions 2）。
- HC 守卫套件 PASS（`go test ./internal/app -run 'TestHC' -count=1`，97.274s）。
- E-19 app 定向测试 PASS（`TestE19`，10.695s）；documentparse 对抗边界 PASS（`TestAdversarial`，13 例，108.778s）。
- Renderer 单测 511/511；E2E 边界守卫 7/7；renderer / desktop typecheck 均 exit 0。
- Dependabot open=0。

### 5.2 剩余项（按阻塞类型）

| 类型 | 条目 | 阻塞要点 |
| --- | --- | --- |
| owner 决策 / 动线 | E-03 | AddMenu 入口与角色切换落点；DOC-DRV-01 浮层演进后复测 |
| 测试债 / 守卫 | E-04、F-02 | 全量 E2E 注册；flaky 点位复跑；opt-in skip 映射；BE-03 清单漂移 652→677 待评审归零；shuffle 两轮；HC26 422 根因 |
| 真机 / 双环境 / 混布 | E-08、E-19(B/C) | 权限 403/撤权/混布；DPI/读屏；跨设备竞态；旧二进制回退；发布矩阵 |
| 打包 / 签名 / 多端 | E-09、E-10、E-19(C) | macOS 构建机与目标；Windows 代码签名证书；发布矩阵与回退演练 |
| 扩展 / 真站 | E-11、E-14 | D-243 细节取值；权限收敛；真站 MFA 人工接管旅程 |
| 冻结能力（解冻须决策） | E-12、E-15、E-16 | DT-04 立项与隐私边界；RC-09 MCP/D-186 批准；RC-10 飞书 tenant token |
| 取消待复核 | E-17 | CL-05/07/04 退回/归档/依据；重启须新决策号 |
| 真账号 / 真通道 / 模型遵从 | F-01 | PS-01 TTL 三次；PS-02 ≥10 篇；PS-03 401 时序；SKAG-01 生产 HTTPS；AW-07 模型遵从；RC-16 残余；RC-25 work_ids |
| 数据 / 运维边界 | F-04 | 00088 生产授权窗口；备份加密与异地归档（宿主侧） |
| 依赖 / CI | F-05 | plist 1 high 处置；audit 闸；独立 go vet；Dependabot 计数复核 |
| 已取消 / 无残留 | C-08 | web/ 空目录残留清理；RC-24 不重启 |

### 5.3 明确不列为未完成（用户豁免验收）

- A-03 / F-06 ≥8h 长跑与真实平台采集：已豁免，不写通过、不回填空窗采样点；RC-21 既有 3 处客观边界保留。

## 6. 本轮本地改动文件清单

**未修改任何 tracked 源码 / 配置 / 受保护测试 / 既有文档。** 新增文件全部位于本证据目录：

| 文件 | 用途 |
| --- | --- |
| `D-report.md` | 本报告 |
| `w14_d_route_diff.mjs` | BE-03 清单漂移只读分析脚本（对齐 `check-route-permissions.mjs`） |
| `w14_d_g02_guard.log` | G-02 结构守卫复跑日志 |
| `w14_d_hc_suite.log` | HC 套件复跑日志 |
| `w14_d_e19_app.log` | E-19 app 定向测试日志 |
| `w14_d_docparse_adv.log` | documentparse 对抗边界测试日志 |
| `w14_d_boundary_guard.log` | E2E 边界守卫日志 |
| `w14_d_renderer_unit.log` | Renderer 全量单测日志 |
| `w14_d_renderer_typecheck.log` | Renderer 类型检查日志 |
| `w14_d_desktop_typecheck.log` | Desktop 类型检查日志 |

工作树中**既有未提交改动（本轮未触碰、未回退）**：`.gitignore`、`AGENTS.md`、`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go`；另有其他子代理 / 历史遗留的未跟踪产物（`server/test-results/`、`docs/42-evidence/RC-21/2026-12-22/soak-w13/`、`server/internal/app/w14_b_external_imports_test.go` 等），本轮未读取其内容、未改动、未纳入本报告结论。

## 7. 风险与未验证项

1. **BE-03 漂移可能导致 CI e2e job 在 main 失败**：清单 652 vs 源码 677，新增 25 条多为 C-02 设备授权/命令簇；静态扫描的 no_guard 标记需人工评审注册组中间件是否提供守卫，不能直接判定为缺陷，也不能直接覆写清单消除告警。
2. **HC26 422 瞬态根因未关闭**：W8 AG06 UUID 误判已修，本轮 HC 一次全绿；干净树重复跑 ≥3 次前，不记为根因定位完成。
3. **真通道证据缺口**：SKAG-01 生产 HTTPS、AW-07 模型遵从、PS-01/02/03 真账号旅程均未在本轮复验；本机回环 / mock 记录不得冒充真通道通过。
4. **E-19 阶段 C 保持未关闭**：本地 Go 测试 / mock 不构成阶段 C 完成证据；真实 Electron、跨设备竞态、发布矩阵、旧二进制回退、真实模型与 vision 旅程须补验后另行判定。
5. **未跑项**：全量桌面 E2E、`-shuffle=on` 两轮、desktop 单测复跑、生产迁移/备份异地演练、govulncheck/pnpm audit 本轮未重跑；相关结论沿用 `docs/28` 既有记录，已在各条目标注。
6. **依赖计数差 1**：Dependabot fixed 46 vs `docs/28` 记 47，未追查；F-05 处置时同步复核。
