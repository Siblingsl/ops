# W17-D243（O12 / EXT-01 保守边界）本地权限/守卫/测试报告 — RC-21 2026-12-23

- **任务**：D-243 = A EXT-01 保守边界落地：Native Host 配对短码一次性 + 5 分钟短有效期；binding origins 白名单；日志不落 token/敏感值并脱敏；先实现本地权限/守卫/测试，真 Chrome/MFA/真站仍归外部。
- **基线 HEAD**：`9679c2d5`。盘点前工作树已含他人/前序遗留未提交改动（renderer、server、shared、docs、`desktop/package.json`/锁文件等），本轮未覆盖、未回退、未夹带。
- **执行环境**：Windows / PowerShell 7.6.4；桌面测试在 `desktop/`，`node --test` + `tsc`（CommonJS 编译到 `.build/`）。
- **约束遵守**：未改 `docs/46`、`docs/90` 等共享文档；未 `git add/commit/push`；未新增真实平台写入、未绕权限；未删除/放宽既有 HC 与守卫测试；未触碰 W17-F05 正在改的 `desktop/package.json`/锁文件，未触碰 W17-E03/C10/C03 的 renderer 文件。
- **范围**：仅 `desktop/src/browser-bridge.ts`、`desktop/src/native-host/register.cjs`、对应新增测试与本证据目录。`desktop/src/native-host/host.js`、`desktop/src/ipc/browser.ts`、`desktop/chrome-extension/background.js`、`manifest.json` 经复核无需协议改动（见 §5）。

## 1. 结论汇总

| 守卫项 | 本地结论 | 验证 |
|---|---|---|
| 短码一次性消费 | 确认成功后标记 `consumedAt`，同一记录不可再次确认；state 守卫之外加第二道 | 新增 3 条配对守卫用例 PASS |
| 5 分钟 TTL | 过期配对拒绝确认并清空待确认记录；TTL 常量沿用既有 `PAIRING_TTL_MS = 5*60*1000` | 新增 TTL 用例 PASS |
| binding origins 白名单 | navigate 白名单只放行已授权 origin；host manifest `allowed_origins` 只含本扩展合法 `chrome-extension://<32 位 a-p>/`；控制端口只放行回环来源 | 新增 origin/注册守卫用例 PASS；既有 B-07 白名单回归 PASS |
| 日志/错误/诊断脱敏 | 错误载荷进日志前递归脱敏（密钥字段 + 长 base64/hex → `[redacted]`）；短码明文不进日志/事件；普通文案保留 | 新增脱敏用例 PASS（含短码/会话密钥/盐/令牌/nonce/长串不落日志断言） |
| 既有协议兼容 | 配对/账本/HMAC/访问模式/快照白名单形状未变；既有桥接、host、扩展、handoff、可信输入回归通过 | 定向回归 55/55 PASS；全量桌面套件 1020 pass / 2 隔离复跑通过的负载抖动 / 7 skipped |

## 2. 实现与守卫要点

### 2.1 配对短码一次性消费 + 5 分钟 TTL（`desktop/src/browser-bridge.ts`）

- 配对记录由 `{ id, code, expires_at }` 扩为 `{ id, code, expires_at, consumedAt }`；`consumedAt` 仅内部守卫字段，不进入 `pairingSnapshot()`/快照白名单（渲染器仍只取 `code/expires_at/expired`，形状不变）。
- `confirmPairing()` 守卫顺序：
  1. 非 `pairing` 态 → `not pairing`；
  2. `consumedAt != null` → `pairing_already_used`（一次性消费第二道，不依赖 state 分支）；
  3. `Date.now() > expires_at` → 清空配对记录、回 `unpaired`、`pairing expired`；
  4. 通过后生成会话密钥/HKDF salt，回 `pairing_confirm`，并在成功路径写入 `consumedAt = Date.now()`。
- TTL 仍为 5 分钟（既有常量，未改长）；撤销（`revoke`）清空 `pairing`，与既有语义一致。
- 复核结论：桥侧无在线短码录入/爆破入口（`confirmPairing()` 不接收短码参数，既有 B-10.4 已锁定"短码不作为认证凭据"）；本轮不引入 ECDH/token 掩码。

### 2.2 binding origins 白名单（`browser-bridge.ts` + `register.cjs`）

- **站点来源白名单（navigate）**：`normalizeBindingOrigin()`（归一化 http(s) origin，裸 host 按 https，非 http(s) 丢弃）+ `isAllowedBindingOrigin()` 统一判定；`navigate` 动作在白名单非空时前置拒绝未授权 origin，错误码沿用既有 `browser_origin_not_allowed`。空白名单保持旧行为（不擅自收紧）。
- **扩展来源白名单（Native Host manifest）**：`register.cjs` 新增 `isValidExtensionId()`（32 个 `a-p` 字母）、`extensionOrigin()`、`allowedOriginsForExtension()`、`isAllowedHostOrigin()`；`allowed_origins` 只写本扩展一个 `chrome-extension://<id>/`，非法 ID 直接抛错，不把任意 web origin / 其它扩展写进注册文件。`main()` 仅在直接执行时运行（`require.main === module`），便于纯函数守卫测试。
- **控制端口回环守卫**：`isControlOriginAllowed()` 放行无 Origin（本机 curl / IPC 转发）与回环 `http://127.0.0.1`/`http://localhost`；浏览器发起且带非回环 Origin 的请求 403 `origin not allowed`。控制端口仍只 bind `127.0.0.1`（既有）。诊断窗走 IPC，不直连控制 HTTP 端口（`diagnostics.html` 无 fetch/XHR），守卫不破坏既有诊断动线。

### 2.3 日志/错误/诊断脱敏（`browser-bridge.ts`）

- 新增 `redactBridgeLogValue()`：递归处理对象/数组，字段名命中敏感名单（`session_key`/`hkdf_salt`/`secret`/`token`/`password`/`passcode`/`otp`/`api_key`/`signature`/`hmac`/`nonce`/`cookie`/`credential`/`csrf`/`xsrf`/`auth` 等）→ `[redacted]`；长 base64（≥40 字符）/长 hex（≥32 位）串值 → `[redacted]`；普通文案原样保留；递归深度封顶 6 层。
- `error` 信封载荷进日志前经上述脱敏，不再整包 `JSON.stringify(payload)` 落日志。
- 配对启动事件不再拼接短码明文（短码只留在受守卫的 `pairingSnapshot()` 供人工核对）；事件/日志不含 `session_key`、`hkdf_salt`、nonce、令牌值。
- 复核 `host.js`/`background.js`：host 日志只记 pid/端口/版本/拒绝原因，不落会话密钥；`background.js` 的 `last_commands` 只记 `request_id/action/ok/took`，`last_error` 记类型/错误信息/原因码，不回显命令载荷；会话密钥在扩展本地存储与 host-state 文件中的既有持久化语义未改动（属本机状态，非日志通道）。

## 3. 修改文件清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `desktop/src/browser-bridge.ts` | 修改 | 一次性消费/TTL 守卫、origin 白名单纯函数、控制端口回环守卫、日志脱敏；新增导出 `normalizeBindingOrigin`/`isChromeExtensionOrigin`/`isAllowedBindingOrigin`/`isControlOriginAllowed`/`redactBridgeLogValue` |
| `desktop/src/native-host/register.cjs` | 修改 | 扩展 ID 形态校验、`allowed_origins` 仅本扩展 chrome-extension 来源；`main()` 守卫 + 纯函数导出 |
| `desktop/test/bridge-pairing-guard.test.cjs` | 新增 | 配对一次性消费、TTL、撤销、日志脱敏、origin 归一化/识别/白名单、控制端口来源、navigate 拒绝回归（10 例） |
| `desktop/test/native-host-register.test.cjs` | 新增 | 注册 ID 形态校验、来源生成与 web/其它扩展来源拒绝（4 例） |
| `docs/42-evidence/RC-21/2026-12-23/w17/d243/report.md` | 新增 | 本证据报告 |

未改动：`host.js`、`ipc/browser.ts`、`chrome-extension/background.js`、`manifest.json`、`business-ui-preload.ts`、`pairing-guard.ts`、server/ renderer/ shared/ 任何共享文档。

## 4. 测试命令 / 退出码 / 耗时 / 证据

工作目录均为 `desktop/`；Windows PowerShell。

| 命令 | 退出码 | 结果 | 证据文件（`w17/d243/`） |
|---|---|---|---|
| `npx tsc --project tsconfig.json`（typecheck + 编译 `.build/`） | 0 | 无类型错误；ELAPSED 11.78s | `d243-typecheck-build.log` |
| `node --test test/bridge-pairing-guard.test.cjs test/native-host-register.test.cjs` | 0 | 14/14 PASS，0 skipped；ELAPSED 0.51s | `d243-new-guard-tests.log` |
| `node --test test/browser-bridge.test.cjs test/native-host.test.cjs test/pairing-guard.test.cjs test/browser-background.test.cjs test/bridge-diag-ipc.test.cjs test/allowlist.test.cjs test/ipc-browser-split.test.cjs test/handoff.test.cjs test/debugger-input.test.cjs` | 0 | 55/55 PASS；ELAPSED 6.07s | `d243-regression-tests.log` |
| `node --test test/*.test.cjs`（全量桌面套件） | 1（见下注） | 1029 tests：1020 pass / 2 fail / 7 skipped；ELAPSED 83.01s | `d243-desktop-full-suite.log` |

**全量套件 2 条失败的归属复核**（均与 D-243 区域无关，隔离复跑通过，判定为全量负载下的时序抖动，非本轮引入）：

1. `DEV-DC06 R-9：首次重启失败按下一档退避继续重试，第二次成功仍回 live` — `desktop/test/device-connector-session.test.cjs:225`（device connector 会话重启退避）；隔离单跑 `device-connector-session.test.cjs` **18/18 PASS**。
2. `Q-22：扩展 hello 早于桥连接时缓冲补发，桥先收宿主 hello 再收实例 ID` — `desktop/test/native-host.test.cjs:43`；隔离单跑 `native-host.test.cjs` **1/1 PASS**，且在本轮 55 条定向回归中再次 PASS。

> 注：全量套件退出码为 1 仅由上述 2 条隔离可复跑通过的抖动导致；D-243 改动直接相关的桥/host/扩展/配对/白名单/脱敏用例在定向回归中全绿。7 skipped 为既有套件内既有用例，本轮未新增跳过。

## 5. 协议边界与未改动项

- 协议信封（`v/type/seq/nonce/payload_hash/hmac`）、HMAC 签名材料、HKDF 派生、账本幂等与单向状态、访问模式下发、快照字段白名单**逐字节保留**；本轮只在既有入口加守卫与导出纯函数，未改消息结构、未新增批量/全部执行入口。
- 未触碰定时任务外部写入红线；未在桥侧开放任何真实平台写入；所有外部动作仍走既有逐张确认闸门。
- 服务端浏览器命令/grant 来源绑定（`server/internal/app/agent_browser_commands.go` 等）本轮仅复核未改；其真实账号/真站绑定归外部验收。
- 扩展 `manifest.json` 声明与 `background.js` 路由本轮未改；MV3 未声明 `externally_connectable`，web 页面不能直连扩展；扩展侧第二道只读/来源校验（`actionNavigate` 等）沿用既有实现。

## 6. 仍阻塞 / 未在本轮验证的外部项

1. **真 Chrome 加载未打包扩展**：Native Messaging 注册、host 启动、扩展↔host↔桥三段真实握手未在真浏览器加载环境验证（本轮为回环 socket + 纯函数守卫）。
2. **真站登录 / MFA / 真实账号绑定**：扫码/短信 MFA、真实账号授权与 binding 来源核对未验；本地 mock/夹具不能替代真实授权闭环。
3. **真实平台采集 / 写入闭环**：不做真实发布；真实后台读取、指标回收、草稿回填仍待对应真实账号环境验收（RC-MP 系列）。
4. **控制端口 Origin 守卫的浏览器实况**：仅纯函数 + 回环单元覆盖，未在真实浏览器跨源 fetch / DNS rebinding 场景下实测。
5. **服务端 grant origin 端到端**：未在真实工作区/账号下复核服务端绑定来源与桥侧白名单的逐端一致。
6. **整组桌面 E2E（Playwright Electron）**：本轮未重跑（需 dev server 栈与 Electron 窗口）；相关既有 E2E 沿用历史证据。

## 7. 遗留说明

- `.build/` 为 tsc 生成目录，不提交；本轮未改 `desktop/package.json`/`pnpm-lock.yaml`（W17-F05 并行项）。
- 工作树中 `debug.log`、`desktop/.f05-probe.mjs` 及其余 server/renderer/shared/docs 改动为他人/前序遗留，本轮未读改其内容、未纳入交付。
- 未执行 `git add/commit/push`；新增测试与证据目录由 Organizer 统一提交。
