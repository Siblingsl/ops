# W20 本地任务切片：W19 遗留尾项复核与可安全补齐（tail）

- 日期：2026-12-23（UTC+8，Asia/Shanghai）
- 仓库：`F:\code\project\OPS`（Windows / PowerShell 7，Go 后端 + Electron 桌面）
- 基线：W19 代码已提交于 HEAD `bedcf3a3`；本轮**只做本地**，不碰 A-02 / B-15 / B-05，不重开 F-05 plist 上游阻塞、E-19 物理/资源限制、真实 CI 已绿结论。
- 本轮性质：**复核 + 纯测试/守卫补齐**。未改任何生产逻辑、未改 `shared/`、未改 `docs/46/90/04/08`、未提交/推送。
- 证据日志：`docs/42-evidence/RC-21/2026-12-23/w20/tail/logs/`

## 0. 执行环境与命令口径

- Go 测试共用 `ops_test`，目录锁串行：`$lock="$env:TEMP\ops-w20-app-test.lock"`，存在则 `Start-Sleep 5` 轮询，结束 `Remove-Item $lock -Recurse -Force`。
- 独立 GOCACHE：`$env:GOCACHE="$env:TEMP\go-build-w20-tail"`。
- 测试库：`OPS_TEST_ADMIN_URL=postgres://ops:ops_dev_password@127.0.0.1:5440/postgres?sslmode=disable`；`NO_PROXY=127.0.0.1,localhost,::1`。
- 桌面测试：`node --test test/*.test.cjs`（先 `pnpm build` 生成 `.build/`，E-15 host 测试依赖 `.build/mcp-host.js`）；Go 与桌面测试不同时跑，避免抢 `ops_test`。
- 受保护未提交文件（`.gitignore`、`renderer/pages/agent/*`、`renderer/styles*`、`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go` 等）原样未动；工作树中既有他人改动未覆盖、未回退。

## 1. 改动文件清单（本轮新增，全部为测试文件）

| 文件 | 新增测试 | 说明 |
| --- | --- | --- |
| `server/internal/app/cx_office_structure_test.go` | 3 个 | B-09 结构校验边界补齐 |
| `server/internal/app/agent_voice_guards_test.go` | 2 个 | D-03 账本/上限重放边界补齐 |
| `server/internal/app/feishu_bot_test.go` | 3 个 | E-16 重放/白名单/未绑定边界补齐 |
| `desktop/test/computer-worker-windows.test.cjs` | 1 个 | E-12 非 Error 诊断降级补齐 |
| `desktop/test/mcp-host.test.cjs` | 1 个 | E-15 未就绪连接调用拒绝补齐 |

`git diff --stat` 复核：本轮上述 5 个文件共 +224 行，全部为 `+` 测试代码，无生产文件改动；其余工作树改动均为本轮之前遗留，未触碰。

---

## 2. 逐项复核

### 2.1 B-09 Office 结构校验 / 畸形 OOXML（`cx_office_structure.go`）

**已有覆盖（W19 落地，复核确认）**：最小合法包通过；缺 `[Content_Types].xml`；XML 畸形；关系目标悬空；重复 rel Id；关系穿越；未解析占位符；External 关系豁免；本机 render.mjs 真实产物通过。

**复核发现的可验证缺口**：
1. 非 ZIP / 损坏压缩包字节直接进入 `cxValidateOfficeStructure`（`zip.NewReader` 失败 → 422 artifact_invalid）此前无直接单测。
2. 非 External 关系 `Target=""`（空目标）分支（`Target 为空`）此前未断言。
3. 关系目标为绝对路径 `/etc/passwd`、反斜杠 `word\document.xml` 的安全分支此前未用例锁定。

**本轮改动（纯测试）**：
- `TestC3OfficeStructureRejectsNonZipBytes`：非 ZIP 字节被拒绝，错误含「压缩包」。
- `TestC3OfficeStructureRejectsEmptyRelTarget`：空 Target 被拒绝，错误含「Target 为空」。
- `TestC3OfficeStructureRejectsAbsoluteAndBackslashRelTarget`：绝对路径、反斜杠两种目标均被拒绝（子测试）。

**未改原因 / 登记观察**：
- External 关系在解析前被 `continue` 豁免，不做部件名安全与部件存在性检查（出站链接设计如此）。是否需要对 External Target 加 URL scheme 白名单（防 `javascript:`/`file:` 等）属产品/owner 决策，**本轮未擅改**，仅登记。
- 重复 ZIP 条目、超大部件等由上游 ZIP 安全层负责，不在本结构校验层重复断言。

**测试结果**：随 §3 Go 定向套件 PASS（含 3 个新例），`EXIT=0`。

### 2.2 D-03 语音预算 / 上限 / 并发边界（`agent_voice.go`）

**已有覆盖（W19 落地，复核确认）**：回合上限（默认 2、超限 429 `voice_turn_limit`）；ASR/TTS/实时三路配额闸（429 `voice_quota_exhausted`）；账本 ASR+TTS 成功、TTS 失败落 `failed`；实时会话 30 分钟硬时长闸（令牌与 WS 代理两处）；同 `request_id` 幂等重放不重复计数。

**复核发现的可验证缺口**：
1. ASR 上游失败落 `failed` / `voice_provider_unavailable` 账本行的分支，此前只有 TTS 失败被断言；W16 ASR 失败用例只校验错误回合，未查 `ai_call` 账本行。
2. 达到回合上限后，同 `request_id` 重放仍应幂等返回既有回合（重放在计数之前短路返回），此前未在「已到上限」场景下断言，存在被上限闸门误拒的回归风险窗口。

**本轮改动（纯测试）**：
- `TestW19D03VoiceLedgerRecordsASRFailure`：ASR 401 → 502，断言 `ai_call` 存在 `task_type=asr`、`status=failed`、`error=voice_provider_unavailable` 行。
- `TestW19D03VoiceTurnLimitReplayStillServes`：把 `voiceMaxTurnsPerSession` 临时置 1；新回合超限 429 后，同 `request_id` 重放返回 200、`replayed=true`、回合 ID 与首回合一致。

**未改原因 / 登记观察**：
- 实时 WS 代理路径复用令牌快照，配额闸只在令牌签发处；WS 侧不重复 `checkLimit`，为设计口径。Realtime 提交失败账本行未单独夹具（沿用既有 W16/W19 覆盖）。
- 并发/预算并发 claim 由 E-19 受保护并发测试文件承接，本轮未改动该文件。

**测试结果**：随 §3 Go 定向套件 PASS（含 2 个新例），`EXIT=0`。

### 2.3 E-12 桌面窗口枚举降级 / 服务端代访问（`desktop/src/computer-worker/native.js`；`agent_computer_override_test.go`）

**已有覆盖（W19 落地，复核确认）**：runner 调用报错 → `enum_failed`、空清单；stdout 非 JSON → `enum_parse_failed`；单对象包数组、缺 Id/标题过滤；进程名截 64、标题截 120、pid 数值化；硬禁区标记；空白 stdout 解析为空清单；默认 runner 接缝、枚举脚本内部生成；服务端 AdminOverride 对创建租约 / 列表 / device-ack 三路由 403 `agent_disabled`（`TestW17ComputerGuardAdminOverrideDenied`）。

**复核发现的可验证缺口**：
1. runner 回调传入非 Error 对象（无 `.message`，如普通对象/字符串）时，诊断回退固定串 `enumeration failed` 的分支此前只传 `new Error(...)`，未覆盖回退路径。

**本轮改动（纯测试）**：
- `枚举失败：非 Error 对象诊断回退固定串，windows 为空`：runner 回调 `{ code: 'EPERM' }`，断言 `ok=false`、错误匹配 `^enum_failed: enumeration failed$`、`windows=[]`。

**未改原因 / 登记观察**：
- 服务端代访问覆盖 3 条 computer 路由；其余 computer 路由经 `agentAccess` 首道权限闸门，AdminOverride → 403 `agent_disabled` 的分层事实已在 W19 报告登记，本轮未扩路由。
- 服务端代访问用例名实为 `TestW17ComputerGuardAdminOverrideDenied`（W17 落账、W19 复核），本轮复跑 PASS。

**测试结果**：桌面 `computer-worker-windows.test.cjs` 8/8 PASS，`EXIT=0`；服务端 `TestW17ComputerGuardAdminOverrideDenied` PASS（`ok 8.615s`），`EXIT=0`。

### 2.4 E-15 MCP 错误分支 / 超时（`desktop/src/mcp-host.ts`；`agent_plugin_mcp_e15_test.go`）

**已有覆盖（W19 落地，复核确认）**：
- 服务端：`mcp://` 前缀拒绝；未知工具 404；schema 缺必填/额外字段/类型错误拒绝并落 `failed`；畸形/超大 body 400；Viewer 403。
- 桌面 stdio：initialize + 分页目录 + tools/call + stderr 脱敏；旧协议版本兼容；初始化后崩溃 → error 态 + 未决调用拒绝 + 进程回收；spawn 失败 / 非法环境变量名拒绝；slow 工具超时拒绝且不重放；stop 后无孤儿进程。
- 桌面 HTTP：initialize + 目录 + tools/call + session id；非 200 拒绝。
- OAuth：发现不可达、缺 client_id、回调 access_denied、token 响应缺 access_token、无 refresh_token、401 单次刷新后重试成功且只刷一次、401 刷新失败原样上抛不无限重试。

**复核发现的可验证缺口**：
1. 未就绪（未 start、`proc=null`）连接直接 `callTool` 的「连接不可用」守卫分支此前未单独夹具；崩溃用例只覆盖已 start 后崩。

**本轮改动（纯测试）**：
- `MCP stdio: 未就绪连接调用直接拒绝（连接不可用），不 spawn 子进程`：构造未 start 的 `McpStdioConnection`，`callTool` 拒绝且错误匹配「连接不可用」，不产生子进程。

**未改原因 / 登记观察**：
- 网络 `Do` 错误（区别于 HTTP 5xx/429 状态码）的重试分支未单独夹具；5xx、429、4xx、超时、崩溃、spawn 失败已覆盖。是否补连接错误重试用例属后续增强，本轮未造脆弱夹具。

**测试结果**：桌面 `mcp-host.test.cjs` + `mcp-oauth.test.cjs` 合计 25/25 PASS（含 1 个新例），`EXIT=0`；desktop `pnpm build` `EXIT=0`；服务端 E15 五例随 §3 套件 PASS。

### 2.5 E-16 飞书重放 / 白名单 / 退避（`feishu_bot.go`）

**已有覆盖（W19 落地，复核确认）**：同 `event_id` 重放去重（第二次不回写审计）；卡片动作白名单（`open_ops`/`publish_drift` 等）与拒绝（`publish`/`delete`）；4xx 永久失败不重试；5xx 重试后成功；429 退避重试后成功；签名挑战 / 时间窗 / 重放；租户令牌通道本地阻塞；命令白名单与密钥不外泄；限流 10/分且不静默丢审计。

**复核发现的可验证缺口**：
1. 空 `event_id` 不参与去重（旧版/无 ID 投递保持既有行为）的边界此前只测了非空 ID 去重，未锁定「空 ID 两次投递均处理」的口径。
2. 卡片动作 `value` 缺 `action` 时回退读 `key` 字段的分支，白名单/拒绝口径与 `action` 一致，此前未覆盖。
3. 卡片回调命中**未绑定** chat 时静默 200、不写动作审计、不回复的分支此前未覆盖。

**本轮改动（纯测试）**：
- `TestE1InboundEmptyEventIDNotDeduped`：空 `event_id` 两次投递 `/状态`，断言回复审计 = 2（不去重）。
- `TestE1CardActionKeyFallbackWhitelistAndRefusal`：`{"key":"publish"}` → 拒绝 1、放行 0；`{"key":"open_ops"}` → 放行 1；口径与 `action` 字段一致。
- `TestE1CardActionUnboundChatSilent`：未绑定 chat 卡片回调 200，动作/拒绝/回复审计均为 0。

**未改原因 / 登记观察**：
- 网络连接失败（非 HTTP 状态码）重试分支未单独夹具；4xx/5xx/429 退避已覆盖。
- 飞书外部写入/发布路径保持既有闸门与红线，本轮未新增任何外部写入或批量动作。

**测试结果**：随 §3 Go 定向套件 PASS（含 3 个新例），`EXIT=0`。

### 2.6 E-17 权限观察（另一切片负责，本轮未改）

- 未修改 E-17 任何代码或测试；工作树中未跟踪的 `server/internal/app/w20_e17_role_guard_test.go` 属另一切片，未读取改动、未纳入本轮结论。
- 本轮 Go 套件顺带复跑了既有 E17 邀请/角色/最后 owner 守卫等用例，均 PASS（仅作为回归旁证，验收归属另一切片）。

### 2.7 F-02 测试债 / 稳定性（只查本地可收口项）

- 复核口径：W18 已落共享会话 / 夹具泄漏 4 条根治（`6ce40c44`）；W16 已定位 C3 两条 503 为测试夹具缺口并补 `t.Setenv` 回归。
- **本轮结论**：未发现新增纯本地代码/测试缺口。本机全量 `internal/app` shuffle 与长机套件仍受资源 / Linux 干净基线限制（docs/46 F-02 行既有阻塞），本轮不重跑全量、不据此改结论；F-02 剩余项仍归 CI/Linux 基线与环境偶发治理。

### 2.8 F-05 依赖安全（只查本地可收口项）

- 复核口径：CI 独立 audit job + 门禁脚本已就位（W18 `a00bae8a`），W19 organizer 复核 audit 门禁已绿；`plist 3.1.1` high 与 `es-toolkit` 升级仍待 owner / 上游决策。
- **本轮结论**：未重开 plist 上游阻塞，未改依赖版本；本地 audit 门禁脚本未发现新的可安全收口代码缺口。剩余项保持 owner 决策口径。

### 2.9 E-19 文档解析（只查本地可收口项）

- 复核口径：`internal/documentparse/adversarial_boundary_test.go` 已覆盖非 ZIP、空归档、纯目录、重复部件、二进制部件、DTD 变体、损坏 PDF、空 CSV、超大件；wazero 编译产物缓存已落（W18 `f6c4efa3`）。
- **本轮结论**：未发现新增纯本地解析安全缺口。race 环境阻断、完整解析套件资源受限、跨设备物理竞态/真实 Electron 物理环境等仍为既有阻塞，未改受保护的 `e19_goal_budget_concurrency_test.go`。

---

## 3. 测试与命令证据

| # | 命令（目录锁 / 独立 GOCACHE / 测试库见 §0） | 结果 | 日志 |
| --- | --- | --- | --- |
| 1 | `go test ./internal/app -run 'TestC3OfficeStructure\|TestW19D03\|TestE15\|TestE1' -count=1 -vet=off -timeout 300m -v` | **PASS**，`ok ops/internal/app 15.256s`，新例 8 个（B-09×3、D-03×2、E-16×3）全部 PASS，既有例回归 PASS；`EXIT=0` | `logs/go-targeted-w20.log` / `.exit` |
| 2 | 同上（改动前基线） | **PASS**，`ok ops/internal/app 16.365s`；`EXIT=0` | `logs/baseline-go-targeted.log` / `.exit` |
| 3 | `node --test test/computer-worker-windows.test.cjs`（desktop） | **8/8 PASS，0 FAIL**，268.5ms；`EXIT=0` | `logs/desktop-w12-windows.log` / `.exit` |
| 4 | `pnpm build`（desktop tsc + copy-worker-assets） | **EXIT=0** | `logs/desktop-build.log` / `.exit` |
| 5 | `node --test test/mcp-host.test.cjs test/mcp-oauth.test.cjs`（desktop） | **25/25 PASS，0 FAIL**，2127.4ms；`EXIT=0` | `logs/desktop-e15-mcp.log` / `.exit` |
| 6 | `go test ./internal/app -run 'TestW17ComputerGuardAdminOverrideDenied' -count=1 -vet=off -v` | **PASS**，`ok 8.615s`；`EXIT=0` | `logs/go-e12-override2.log` / `.exit` |
| 7 | `gofmt -l` 三个新增 Go 测试文件 | 无输出（格式干净）；`GOFMT_EXIT=0` | — |

补充说明：
- 一次定向正则误用 `TestW19E12|TestW19E16` 导致「no tests to run」（`logs/go-e12-override.log`），已用正确用例名复跑（#6），不计为有效覆盖。
- HC-01~31 与既有测试未删、未跳、未放宽；本轮未运行全量 app 套件（资源约束），定向套件编译期已覆盖 app 包全部测试文件语法/类型。

## 4. 剩余未完成项与风险

1. **未跑全量 `internal/app` shuffle 与桌面全量套件**：受本机资源 / 超时约束（沿用 F-02、E-19 既有口径）；本轮仅定向回归，不能替代全量绿。
2. **E-15 网络连接错误重试、E-16 网络连接失败重试**：区别于 HTTP 5xx/429 的 `Do` 错误分支未造夹具，登记为后续增强候选。
3. **B-09 External Target URL scheme 白名单**：是否约束出站链接 scheme 属产品/owner 决策，本轮未改。
4. **F-05 plist/es-toolkit 升级**：仍待 owner 与上游；**F-02 全量稳定性**：仍待 CI/Linux 干净基线；**E-19 阶段 C**：race 环境、完整解析套件、跨设备物理环境仍阻塞。
5. 真实账号 / 凭证 / 真机 / 证书 / 正式通道 / 真实平台 / 人工盲评 / 团队数据 / 真实模型均未验证，本轮结论仅限本地定向测试与静态复核。

## 5. 建议回写文本（供 organizer 回写 docs/46/08；本轮未自行改共享文档）

> W20（2026-12-23）本地尾项复核：B-09/D-03/E-12/E-15/E-16 定向复核完成，纯测试补齐 10 例（B-09 非 ZIP/空 Target/绝对路径与反斜杠 3 例；D-03 ASR 失败账本行、上限后幂等重放 2 例；E-12 非 Error 诊断回退 1 例；E-15 未就绪连接拒绝 1 例；E-16 空 event_id 不去重、卡片 key 回退白名单、未绑定卡片静默 3 例）。Go 定向套件 `ok 15.256s`、桌面 E-12 8/8、E-15 25/25、服务端代访问拒绝 PASS，均 `EXIT=0`；未改生产逻辑、未动受保护文件。登记观察：B-09 External 链接 scheme 白名单待 owner 决策；E-15/E-16 网络连接错误重试分支待后续夹具；F-02 全量稳定性、F-05 plist/es-toolkit、E-19 阶段 C 阻塞项维持既有口径不变。
