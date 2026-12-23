# W21 本地尾项切片报告：E-15/E-16 连接错误重试夹具 + B-09 scheme 现状记录

- 日期：2026-12-23
- 范围：纯本地切片；不碰 A-02 / B-15 / B-05 与外部阻塞项；不提交、不推送。
- 输入：`docs/42-evidence/RC-21/2026-12-23/w20/tail/report.md` §4（E-15/E-16 网络 Do 错误重试分支未造夹具；B-09 scheme 白名单待决策）；W19 `b09/d03/e12/e15/e16` 报告；`server/internal/app/feishu_bot.go`、`desktop/src/mcp-host.ts`、`desktop/src/mcp-oauth.ts` 及其测试。
- 约束遵守：未改 `.gitignore`、`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go`、renderer 受保护未提交文件；未删/跳/放宽 HC 或既有测试；未写真实密钥；未新增外部写入/批量；未改 `shared/`、`docs/46/90/08/04/06`。

## 1. 改动文件（仅测试夹具，生产行为零改动）

| 文件 | 改动 | 行数 |
| --- | --- | --- |
| `server/internal/app/feishu_bot_test.go` | 新增 2 个 E-16 出站网络连接错误夹具 + 2 个注入用 RoundTripper；imports 补 `errors`、`io` | +61 |
| `desktop/test/mcp-host.test.cjs` | 新增 1 个 E-15 HTTP MCP 连接拒绝夹具 | +18 |
| `desktop/test/mcp-oauth.test.cjs` | 新增 1 个 E-15 OAuth 刷新端点连接拒绝夹具 | +30 |

合计 +109 行，全部为测试代码；`git diff --stat` 确认无生产文件改动。未发现明确 bug，故未做任何行为修复。

## 2. 新增测试场景与语义核对

### 2.1 E-16 飞书出站：网络 `Do` 连接错误重试（`feishu_bot.go:150-166` 既有循环）

既有循环对 429/5xx 与 `Do` 返回 error 同口径处理：最多 3 次、退避 200ms/400ms、耗尽上抛 `lastErr`。W19 夹具只覆盖 HTTP 状态码（429/5xx/200），未覆盖传输层 `Do` 错误。W21 用自定义 `http.RoundTripper` 注入 `dial: connection refused (local W21 fixture)`，全程不访问真实外网：

1. `TestE1SendCardNetworkErrorExhaustsAfter3Attempts`
   - 每回合均返回连接错误；断言：返回错误；`hits == 3`（最多 3 次，不无限重试）。
   - 实测耗时 0.60s（200ms + 400ms 退避），与既有 5xx 耗尽口径一致。
2. `TestE1SendCardNetworkErrorThenSuccess`
   - 首回合连接错误、第二回合 200；断言：成功；`hits == 2`（退避重试一次后恢复）。
   - 实测耗时 0.20s。

夹具通过临时替换 `feishuHTTPClient.Transport`、`defer` 还原原 Transport；app 包内无 `t.Parallel()`，不存在跨用例竞态。

### 2.2 E-15 MCP/OAuth：网络连接错误分支

源码核对结论：`desktop/src/mcp-host.ts` 的 `McpHttpConnection` **没有传输层重试循环**——`fetch` 抛错由 `post()` 直接上抛；`McpHostManager.startHttp` 捕获后 `stop()` 并移除连接。`desktop/src/mcp-oauth.ts` 的 `refreshOnce()` 对 token 请求抛错只清令牌、转 `needs_reauth`、返回 null；401 路径由 `post()` 单次刷新后重试一次，既有守卫（`refreshAttempts` 标志、刷新失败不再次请求 MCP）保持不变。W21 补充两个传输层错误夹具：

1. `mcp-host.test.cjs`：`MCP http: 连接被拒绝（端口关闭）单次失败，不挂起/不无限重试`
   - 本地起 mock HTTP 服务器后立即关闭，复用其端口；断言：reject 匹配 `mcp_http_status|fetch failed|ECONNREFUSED|connect ECONNREFUSED`；10s 内快速失败未挂起；`manager.get()` 为 `undefined`（失败连接已移除）。
2. `mcp-oauth.test.cjs`：`E15: 刷新端点连接拒绝（网络错误）→ needs_reauth，只试一次不循环`
   - 先用本地 fake OAuth 服务器完成授权落盘；随后把注入的 `fetchImpl` 切到抛 `fetch failed: ECONNREFUSED (local W21 fixture)`；断言：`accessToken()` 返回 null；状态 `needs_reauth`；`refreshAttempts == 1`（刷新网络错误只试一次，不循环重试）。

既有覆盖复核：发现端点不可达（`E15: 发现不可达`）、HTTP 401 刷新成功/失败、`invalid_grant`、无 refresh_token、回调 `access_denied`、缺 `client_id` 等分支仍由既有夹具覆盖，未重复造夹具。

### 2.3 B-09 External 链接 scheme 白名单：现状核对（不改生产逻辑）

- `server/internal/app/cx_office_structure.go:118-120`：`rels[].Type` 为 External 的关系在下游敏感处理中整体跳过（hyperlink 保护、relKey 归类豁免），**未对 `rels[].Target` 做 scheme 白名单校验**；`javascript:` / `file:` / `data:` 等 scheme 在 Office 导出 rels 层无拦截。
- 既有测试 `TestC3OfficeStructureExternalRelIsExempt`（`cx_office_structure_test.go:295-317`）只断言 External 豁免归类，未断言 scheme。
- 浏览器出站链接路径另有独立 scheme/origin 守卫：`desktop/src/in-browse.ts:93` 的 `isHttpUrl` 拒绝 `file:`/`javascript:`/自定义协议（夹具 `desktop/test/in-browse.test.cjs:271-279, 375-376`、`device-loopback-origin.test.cjs:39-40`）；`desktop/src/browser-bridge.ts:139-146` origin 归一化丢弃非 http(s)，`:940-944` navigate 白名单拦截。上述守卫均不覆盖 Office 文档 rels 层。
- **决策记录（待产品/安全拍板，W21 不擅改）**：Office 导出文档的 External rels Target 是否需要 http/https scheme 白名单（拒绝 `javascript:`、`file:`、`data:` 等非浏览 scheme）。在决策落地前，生产逻辑保持现状；如后续需要，改动点应在 `cx_office_structure.go` rels 解析处增加 scheme 校验并补对应夹具，不得在豁免分支里隐式放行。

## 3. 测试证据

### 3.1 后端 app 定向套件（目录锁串行 + 独立 GOCACHE + 测试库）

- 锁：`$env:TEMP\ops-w21-app-test.lock`；`GOCACHE=$env:TEMP\go-build-w21-tail`；`OPS_TEST_ADMIN_URL=postgres://ops:ops_dev_password@127.0.0.1:5440/postgres?sslmode=disable`；`NO_PROXY=127.0.0.1,localhost,::1`。
- 命令：`go test ./internal/app -run 'TestE1|TestE15|TestC3OfficeStructure|TestW19D03' -count=1 -vet=off -timeout 300m -v`
- 结果：**63 RUN / 63 PASS / 0 FAIL，EXIT=0**（`ok ops/internal/app 13.853s`）。
- 日志：`logs/go-targeted-w21.log`；退出码：`logs/go-targeted-w21.exit`（`EXIT=0`）。
- `gofmt -l internal/app/feishu_bot_test.go`：无输出（格式干净）。

### 3.2 桌面端 MCP 定向套件（node --test）

- 构建：`cd desktop; pnpm build`（`tsc --project tsconfig.json && node scripts/copy-worker-assets.cjs`），**EXIT=0**；日志 `logs/desktop-build-w21.log` / `.exit`。
- 命令：`node --test test/mcp-host.test.cjs test/mcp-oauth.test.cjs test/mcp-oauth-status-contract.test.cjs test/mcp-call-executor.test.cjs`
- 结果：**37 PASS / 0 FAIL / 0 cancelled / 0 skipped，EXIT=0**（duration 1985.8ms）。
- 日志：`logs/desktop-e15-mcp-w21.log`；退出码：`logs/desktop-e15-mcp-w21.exit`（`EXIT=0`）。

### 3.3 未执行的检查

- 全量 app 测试套件、renderer 单测与边界守卫、桌面 E2E 未在本切片内运行（沿用 W20 资源/范围口径）。
- 真实账号、真实微信、真实飞书、真实 MCP 服务、真实外网链路未验证；夹具均为本地注入。

## 4. 剩余项与维持记录

1. **B-09 scheme 白名单**：待产品/安全决策（见 §2.3），决策前不改生产逻辑。
2. **E-15 authorize 阶段 token 端点传输层错误**：与 `refreshOnce` 的 `tokenRequest` 抛错共用同一 catch 路径，未单独造夹具；同路径语义已被 §2.2 刷新夹具与既有 authorize 夹具覆盖。
3. 维持 W20 记录：E-19 第三阶段（真实会话续期回收与收集闸门）、E-12 补全工单、F-02 稳定性观察、F-05 plist/es-toolkit 观察；A-02 / B-15 / B-05 与外部阻塞项未触碰。
4. 本次未发现需要修复的明确缺陷；既有 HC-01～31 与既有测试零改动。

## 5. 建议回写文本（供后续工单/文档登记，本切片未写入 04/05/06/08/90）

- **E-15/E-16 本地夹具补全**：飞书出站网络连接错误（非 429/5xx）已补耗尽 3 次与首错后恢复两个本地 RoundTripper 夹具；MCP HTTP 连接拒绝与 OAuth 刷新端点连接拒绝已补本地夹具，断言单次失败、不挂起、不循环重试；语义与既有 5xx/429/401 守卫一致。定向测试：app 63/63 PASS，desktop MCP 37/37 PASS。
- **B-09 待决策**：Office 导出 rels 的 External Target 目前无 scheme 白名单，`javascript:`/`file:` 等非浏览 scheme 不被拦截；需产品/安全确认是否在 rels 解析处增加 http/https 白名单后再动工。
