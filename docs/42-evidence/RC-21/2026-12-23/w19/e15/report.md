# W19 E-15（RC-09 解冻，D-252.3.4）MCP 真实客户端/服务端与 OAuth 本地/mock 可验证实现 证据报告

- 日期：2026-12-23
- 任务：W19-E15；规格依据 `docs/46` §E-15、`docs/04/06/08/42/90` 原条目、契约 `docs/design/mcp-tools-call-contract.md`、决策 D-186 / D-252.3.4。
- 范围口径：只做**本地可验证部分**——MCP 协议握手、工具发现/调用契约、OAuth 流程状态与拒绝分支、安全边界/错误处理及测试；本地 `httptest`/mock 可验证。**不**写真实密钥、**不**依赖真实生产服务；真实第三方 OAuth / 生产 MCP 服务外部未验，如实阻塞。
- 仓库：`F:\code\project\OPS`；执行环境：Windows 本地；Postgres `5440`；独立 `GOCACHE`（见 §5 备注）。
- 边界遵守：未改 `shared/`、未改 `docs/46` 与任何共享设计文档；未 `git add / commit / push`；未触碰他人在途未提交文件；未新增路由 / 迁移 / 特性开关。

## 1. 现状评估（规格 → 既有实现）

前期波次（W14–W17）已落地服务端与桌面两条链路，本切片先复核其与 E-15 三条验收的对应关系，再补齐此前未被定向测试覆盖的拒绝分支。

### 1.1 服务端（既有实现，本次复核）

| 规格点 | 既有实现（文件） | 既有测试 |
| --- | --- | --- |
| 连接生命周期 / 目录注册 | `server/internal/app/agent_plugin_mcp.go`（create / enable / disable / delete / list） | `TestW14PluginFeatureGatesAndLifecycle` |
| 工具发现契约（动态目录、基础 schema 子集、不支持形状跳过） | `server/internal/app/agent_mcp_dynamic_tools.go`（`mcpInputSchemaParams`、`ai27MCPDynamicTools`） | `TestW1403P08SchemaParamsAndCatalogChanges` |
| 调用契约（run 内 `tools/call`、服务端按目录反查绑定，不接受模型自报连接/工具名） | `agent_plugin_mcp.go`（`runPluginMCPCall`、`resolveMCPDynamicTool`） | `TestW1403P05RunMCPCallRouteAndCatalog` |
| 账本脱敏 / 幂等 / 回执异结果 409 | `agent_plugin_mcp.go`（`redactMCPJSON`、`mcpInputHash`、`mcpSchemaHash`） | `TestW1403P06LedgerRedactionAndIdempotency` |
| 等待四态（成功 / 失败 / 取消 499 / 超时 unknown_outcome）与不重放 | `agent_plugin_mcp.go`（`waitForMCPCall`、`sweepAgentPluginCalls`） | `TestW1403P07WaitFourPaths` |
| 三步协议 pending / claim / receipt（CAS 领取、并发抢先不执行） | `agent_plugin_call_run.go`（`pendingPluginCalls`、`claimPluginCall`、`receiptPluginCall`） | `TestP03DesktopPendingAndClaim`、`TestW1403P05RunMCPCallRouteAndCatalog` |
| 能力中心只读投影（来源/权限/最近调用；不泄露命令/地址/环境变量/入参/结果） | `agent_plugin_mcp.go` 能力投影段 | `TestTL05ExternalToolsCapabilityProjection`、`TestTL05ExternalToolsDefaultOff` |
| E2 内置只读 MCP Server（token 按工作区签发、scope 校验、跨租户 404、审计只记元数据、限流） | `server/internal/app/mcp_server.go` | `TestE2TokenLifecycleAndScopes`、`TestE2TenantIsolationAndReadOnly`、`TestE2AuditLogMetadataOnly` |

### 1.2 桌面（既有实现，本次复核）

| 规格点 | 既有实现（文件） | 既有测试 |
| --- | --- | --- |
| stdio 传输：独立参数数组 spawn、不拼 shell、最小环境、stderr 限量脱敏、只回收自有进程 | `desktop/src/mcp-host.ts`（`McpStdioConnection`） | `mcp-host.test.cjs` 6 例（握手 / 分页目录 / 工具调用 / 崩溃回收 / spawn 失败 / 超时不重放 / 无孤儿） |
| Streamable HTTP 传输：JSON-RPC 单请求、session id、非 200 拒绝 | `mcp-host.ts`（`McpHttpConnection`） | `mcp-host.test.cjs` 2 例 |
| OAuth 2.1：Authorization Code + PKCE(S256)、state/issuer/exp 校验、回环随机端口、加密落盘、刷新一次、撤销 | `desktop/src/mcp-oauth.ts`（`McpOAuthClient`） | `mcp-oauth.test.cjs` 9 例（发现解析 / 成功落盘 / state 不符 / issuer 不符 / 过期刷新 / 刷新失败 / 撤销 / 加密不可用 / PKCE 形状） |
| 桌面消费循环（三步协议：claim→执行→receipt） | `desktop/src/mcp-call-executor.ts` | `mcp-call-executor.test.cjs` 6 例 |
| 令牌零泄漏：statusView 不返回明文、preload 白名单 | `mcp-oauth.ts`、`desktop/src/ipc/mcp.ts`、preload | `mcp-oauth-status-contract.test.cjs` 4 例 |

### 1.3 本次识别并补齐的缺口

既有覆盖集中在「成功主链路 + 主要拒绝分支」。以下端点自身的守卫分支此前没有定向用例，本次在不改动业务代码的前提下补齐测试（Go 侧经真实根路由 + 真实账本，桌面侧本地伪造 OAuth/MCP 服务）：

1. `tool_name` 非 `mcp__` 前缀 → 422 `validation_failed`，不落账本行。
2. 工具不在当前已启用目录 → 404 `not_found`，不落账本行。
3. 入参违反冻结 `input_schema`（缺必填 / 额外字段 / 类型错误）→ 422 `mcp_schema_invalid`；账本直接终态 `failed`、`error_code=mcp_schema_invalid`，不进入 `dispatched`、不出待回执。
4. 非法 JSON / 超限请求体（>128 KiB）→ 400 `bad_request`。
5. viewer 角色 → 403 `plugin_policy_denied`，不进入目录反查、不落账本行。
6. OAuth 拒绝分支：发现不可达、缺 `client_id`、回调 `error=access_denied`、token 响应缺 `access_token`、无 `refresh_token` 刷新落空。
7. HTTP MCP 401 单次刷新重试契约：刷新成功 → 重试一次拿到结果；刷新失败 → 401 原样上抛、不无限重试。

## 2. 本次改动文件

### 新增

| 文件 | 说明 |
| --- | --- |
| `server/internal/app/agent_plugin_mcp_e15_test.go` | E-15 服务端守卫/错误分支定向测试（5 个测试函数，schema 用例含 3 个子用例）。直接以 handler 注入会话身份与 run 主体（与 `dispatchAgentTool` 内层请求同形），经真实根路由 + 真实 `agent_plugin_call` 账本断言；不 mock 业务。 |

### 修改

| 文件 | 说明 |
| --- | --- |
| `desktop/test/mcp-oauth.test.cjs` | 扩展本地伪造 OAuth 服务器可选开关（`noAccessToken` / `noRefresh`）；追加 7 例 E-15 OAuth 拒绝分支与 HTTP 401 重试契约测试。未改动 `desktop/src/` 业务源码。 |

### 未触碰

- `server/internal/app/` 业务源码、`desktop/src/` 业务源码、`shared/`、迁移目录、路由登记、`agent_workbench.go` 开关；
- 他人在途未提交文件（`.gitignore`、`feishu_bot*.go`、`computer-worker/native.js`、`server.go`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`externaldata/parse.go` 等）保持原样；
- 未新增路由、未新增迁移、未新增特性开关、未新增批量工具；未执行任何 `git add / commit / push`。

## 3. 真实协议实现 vs 本地 mock 边界（避免把 mock 当真实验收）

### 3.1 属于真实协议 / 真实链路实现

- **出站 MCP 客户端（桌面）**：`McpStdioConnection` / `McpHttpConnection` 收发真实 JSON-RPC 帧（`initialize` / `notifications/initialized` / `tools/list` 分页 / `tools/call`），双时代协议版本声明（`2025-06-18`、`2025-11-25` 兼容）；stdio 走真实子进程、HTTP 走真实 `fetch` + `Mcp-Session-Id`。
- **服务端调用契约**：run 内工具目录按工作区/用户实时查询；`tool_name` 由服务端按冻结目录反查绑定，模型不可自报连接/工具名；账本 `args_json`/`result_json` 先脱敏再落库，`input_hash`/`result_hash` 语义不变；request_id 幂等；回执异结果 409。
- **OAuth 客户端**：Authorization Code + PKCE(S256)，`state` 随机绑定、`issuer` 与服务器 origin 一致性校验、`exp` 校验；401 只刷新一次；撤销清理本地令牌；令牌经注入的加密仓落盘（生产为 Electron safeStorage），`statusView` 永不返回明文。
- **E2 内置只读 MCP Server**：token 按工作区签发（明文只在创建响应出现一次，库存 sha256 哈希），五工具逐一 scope 校验，跨租户/越权 404 语义，审计只记元数据，限流 100 次/分钟/token。

### 3.2 仅本地 mock / 测试替身（不可作为真实第三方验收）

- 测试中的伪造 OAuth 服务器（发现文档 / token / revoke 端点）：不是真实第三方 IdP，不验证真实浏览器同意页、真实密钥交换、真实刷新/撤销往返。
- 测试中的伪造 MCP stdio/HTTP 服务器：不是生产 MCP 服务，不代表对未知服务的 `initialize` 协商、目录分页边界、SSE 流式、OAuth 保护 HTTP MCP 的兼容性已通过。
- 开发夹具内的模拟模型 / 模拟微信服务，仅为本切片本地链路服务。

### 3.3 外部未验 / 阻塞项（如实登记）

1. **真实第三方 OAuth 往返未验**：未对接任何生产 IdP；真实授权码换 token、真实刷新/撤销、真实 `audience`/`exp` 校验均未在生产凭据下验证。
2. **真实生产 MCP 服务兼容性未验**：未连接真实第三方 MCP Server；未知服务的握手协商、`tools/list` 大目录分页、SSE 流式响应、错误码形状未做互操作验收。
3. **桌面真实 Electron E2E 未跑**：本切片仅跑 node 单测；未在真实 Electron 窗口 + 生产凭据下走完整发布/采集动线。
4. **`agent_plugin_call` 账本 24h 保留清理**：现状无对应清理任务（契约 D-186 P2 为开放决策点）。本次未擅自新增定时清理；如需落地，应先按决策流程确认保留口径与清理批次，再接线 sweep。
5. **SSE 流式 MCP 响应**：HTTP 连接首版仅同步 JSON 响应模式；流式多消息为后续按需扩展项。

## 4. 守卫与错误码覆盖（本次定向）

| # | 场景 | 测试函数 / 用例 | 结果 |
| --- | --- | --- | --- |
| 1 | 非 `mcp__` 前缀 → 422 `validation_failed`，不落账 | `TestE15RunCallRejectsNonMcpPrefix` | PASS |
| 2 | 目录外工具 → 404 `not_found`，不落账 | `TestE15RunCallUnknownTool404` | PASS |
| 3 | 缺必填 / 额外字段 / 类型错误 → 422 `mcp_schema_invalid`，账本 `failed`、不出待回执 | `TestE15SchemaInvalidRejectedAndLedgerFailed`（3 子用例） | PASS |
| 4 | 非法 JSON / 超限请求体 → 400 `bad_request` | `TestE15MalformedAndOversizedBody400` | PASS |
| 5 | viewer 角色 → 403 `plugin_policy_denied`，不落账 | `TestE15ViewerRejected403` | PASS |
| 6 | 发现不可达 → `needs_reauth` | `E15: 发现不可达` | PASS |
| 7 | 缺 `client_id` → `needs_reauth` / `client_id_required` | `E15: 缺 client_id` | PASS |
| 8 | 回调 `access_denied` → `needs_reauth`，不发 token 请求 | `E15: 回调 error=access_denied` | PASS |
| 9 | token 响应缺 `access_token` → `needs_reauth` | `E15: token 响应缺 access_token` | PASS |
| 10 | 无 `refresh_token` → 刷新落空、`needs_reauth` | `E15: 无 refresh_token` | PASS |
| 11 | HTTP 401 刷新成功 → 重试一次成功，刷新恰好一次 | `E15: HTTP 401 单次刷新后重试成功` | PASS |
| 12 | HTTP 401 刷新失败 → 401 上抛，不无限重试 | `E15: HTTP 401 且刷新失败` | PASS |

## 5. 验证记录（命令 / 退出码 / 日志）

执行目录：`server/` 与 `desktop/`；独立 `GOCACHE=<agent 工作区>/gocache`（见 §5 备注）。

| 验证项 | 命令 | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| 既有 MCP/插件/E2 服务端基线 | `go test ./internal/app/ -run 'TestW14\|TestA3Validate\|TestW1403\|TestP03Desktop\|TestE2' -count=1` | 0 | `ok ops/internal/app` 30.180s，无 FAIL | `baseline-mcp-go.log` |
| E-15 服务端守卫分支（本次新增） | `go test ./internal/app/ -run 'TestE15' -count=1 -v` | 0 | 5 测试函数全 PASS（schema 3 子用例），`ok` 23.727s | `e15-go.log` |
| 既有 MCP/插件/E2 服务端回归 | `go test ./internal/app/ -run 'TestW14\|TestA3Validate\|TestW1403\|TestP03Desktop\|TestE2' -count=1` | 0 | `ok ops/internal/app` 27.638s，无 FAIL | `regression-mcp-go.log` |
| 能力中心外部工具只读投影回归 | `go test ./internal/app/ -run 'TestTL05' -count=1` | 0 | `ok ops/internal/app` 16.663s | `tl05-projection.log` |
| 既有桌面 MCP 基线（host / executor / oauth / status） | `node --test test/mcp-call-executor.test.cjs test/mcp-host.test.cjs test/mcp-oauth.test.cjs test/mcp-oauth-status-contract.test.cjs` | 0 | 27/27 PASS，0 fail | `baseline-mcp-desktop.log` |
| E-15 桌面 OAuth 拒绝分支 + 401 重试（本次新增） | `node --test test/mcp-oauth.test.cjs` | 0 | 16/16 PASS（9 既有 + 7 新增），0 fail | `e15-desktop-oauth.log` |
| 既有桌面 MCP 回归（executor / host / status） | `node --test test/mcp-call-executor.test.cjs test/mcp-host.test.cjs test/mcp-oauth-status-contract.test.cjs` | 0 | 18/18 PASS，0 fail | `regression-mcp-desktop.log` |
| 格式 / 静态检查 | `gofmt -l internal/app/agent_plugin_mcp_e15_test.go`；`go vet ./internal/app/` | 0 | 无格式输出；vet 无本切片告警 | （会话输出） |

备注：

- 并行工单在途期间，`server/internal/app` 包曾两次被他人未完成改动临时打断编译（`recordVoiceCall` 未定义、`cxOfficeRelBaseDir` 未定义）；相关改动落地后编译恢复。本切片**未**清理全局 `GOCACHE`，使用独立缓存目录隔离；未删除、跳过或放宽任何既有测试。
- 桌面 `.build/` 由 `pnpm build`（`tsc --project tsconfig.json`）重新生成后再跑单测；本次未改动 `desktop/src/` TypeScript 源码。

## 6. 未做项（不在本切片交付）

1. 未对接真实第三方 OAuth Provider；未在生产凭据下验证授权 / 刷新 / 撤销往返。
2. 未连接真实生产 MCP Server 做互操作验收；未知服务握手、大目录分页、SSE 流式未覆盖。
3. 未跑真实 Electron 窗口 Playwright E2E；未在生产环境打开 `plugin_mcp` 开关。
4. 未新增 `agent_plugin_call` 24h 保留清理任务；未改账本结构与状态机。
5. 未实现 MCP 工具的写入 / 发布 / 外部提交动作；外部平台发布永不允许无人值守或批量自动执行（沿用 D-117 / D-237 / D-250.15 红线）。
6. 未改任何共享设计文档（`docs/04/05/06/08/16/23/28/46/90`、`AGENTS.md`）；如需把验收口径落设计文档，由对应 DOCS 工单同步。
7. 未执行 `git add / commit / push`；工作树中他人或在途改动保持原样，未覆盖、未回退。

## 7. 已知风险与待复核

- **账本保留期未落地**：`agent_plugin_call` 的 `args_json`/`result_json` 快照目前随调用长期留存；24h 保留清理需后续按决策流程确认口径后接线 sweep，避免敏感快照长期驻库。
- **HTTP MCP 仅同步 JSON**：SSE 流式响应路径未实现；对接真实流式 MCP 服务前需补齐流式多消息解析与会话续接。
- **OAuth 动态注册（RFC 7591）未接线**：当前依赖手工 `client_id`；`registrationEndpoint` 仅在发现文档中解析，未实现自动注册流程。
- **并行工作树影响**：本切片测试在共享开发库 `ops_test` 上运行；并行工单的会话/角色变更可能造成长套件顺序下的瞬时污染（既有 HC 套件已记录同类现象）。定向隔离运行结果见 §5 日志；最终合入前建议在干净基线复跑一次服务端与桌面单测。
- **真实环境互操作待验**：本报告 §3.3 列出的外部阻塞项，在拿到真实 IdP / 生产 MCP 服务凭据前不得标记为已验收。
