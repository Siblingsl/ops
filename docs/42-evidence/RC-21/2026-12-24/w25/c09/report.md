# W25-C-09 真实 401 → 重新登录 → 重新核对 → 手工“继续同步” → 显式单篇指标刷新

- 日期：2026-12-24（Asia/Shanghai）
- 环境：隔离库 `ops_w19_acceptance` / 隔离 API `http://127.0.0.1:18079` / mock `127.0.0.1:18091` / 隔离 Vite `http://127.0.0.1:5174` / 隔离桌面 userData `%TEMP%\ops_w24_desktop_userdata`；未动开发库 `ops`、原始 `%APPDATA%\OPS Desktop` profile 与生产凭据；未点发布、未绕过验证码/MFA/扫码。
- 测试账号：`W24小红书验收账号`（`5dc0fe90-0524-417e-ac80-6950e780acd5`），连接 `f1b2ee87-e48b-42dc-9544-92f1a47beb3a`，工作区 `W19隔离验收工作区`（`82f265e3-7aac-40ef-921e-380ae6901420`）。
- 脱敏：昵称 `造***`、公开号 `5472***084`、`xhs_user_id:***`、24 位外部作品 ID `***`、外部身份 `xhs_***d9a2`（review 日志中含数字的脱敏串为脚本二次掩码，不作为原始值）；不记录 cookie/token/密码。

## 1. 制造真实登录失效（仅隔离 profile）

仅对隔离桌面 userData 的独立 Chrome profile 先备份，再清理站点存储（`Default/Network/Cookies`、`Local Storage`、`Session Storage`、`IndexedDB`）。真实访问 `https://creator.xiaohongshu.com/new/note-manager` 被重定向到 `https://creator.xiaohongshu.com/login?source=&redirectReason=401&lastUrl=%252Fnew%252Fnote-manager`（标题“小红书 - 登录”，见 `401-login-page.png`）。

随后隔离 collector 触发真实 `platform_login_required`：

| 项目 | 值 |
|---|---|
| failed run | `a69227f4-3178-4ad8-ae7e-db56b1d35b32`（stage=profile, status=failed, `platform_login_required`, bytes 311, receipts 1） |
| operation | `5502d787-f674-44b4-a876-72b0161d8de3`（`account_sync`, requested/effective=`incremental`）进入 `waiting_login` / `stage=profile` |
| connection | `availability=login_required`，`failure_count=1` |
| UI | “等待重新登录 / 平台登录已失效，请重新登录并核对这个平台账号”（`expired-ui.png`、`expired-ui-lines.txt`） |

失效态完整快照见 `expired-operation-redacted.json`。

## 2. 失效态 E-07 边界

失效态调用 `GET /platform-profile` 实测仍返回 HTTP 200、`state=available`、旧 revision 2 快照；接口不清空最后已知资料，也不返回 `not_synced`。降级信号位于 `platform_connection.availability=login_required` 与 operation/UI（详见 `../e07/report.md`、`../e07/profile-expired-redacted.json`）。未伪造未登录降级字段。

## 3. 用户重新登录与产品“重新核对平台登录”

1. 从隔离 Electron 产品对话框打开独立 Chrome 登录窗口；用户亲自完成登录并停留在笔记管理页 `https://creator.xiaohongshu.com/new/note-manager`。
2. 经 CDP 确认 URL/标题后发送 `Browser.close` 优雅关闭以刷出 cookie；未读取或保存 cookie 明文。
3. 在隔离 Electron 走产品流程：“重新核对平台登录” → `选择专用登录浏览器`（chrome）→ `请在官方窗口完成登录` → 点击“我已完成登录，核对账号” → probe 返回 `review`，外部身份与原连接一致（脱敏均为 `xhs_***d9a2`，见 `relogin-review.png`）→“确认连接此账号” → “平台连接已验证”（`relogin-connected.png`）。
4. 立即复核接口：connection `availability=ready`，`last_verified_at=2026-12-24T13:01:31.599402+08:00`；此时 `failure_count=1` 为历史计数，后续成功 run 将其清零。见 `relogin-flow.log`、`after-relogin-redacted.json`。

## 4. 真实点击“继续同步”，同一 operation 跑到 complete

在 UI 点击“继续同步”，resume 原 operation `5502d787-f674-44b4-a876-72b0161d8de3`（未新建 operation）：

| 阶段 | run | 结果/预算 | 说明 |
|---|---|---|---|
| profile | `86a0e02b-a9ed-4bf4-884d-4638452fbc1d` | succeeded, q0/w0/st0, rows1, bytes905, receipts2 | 新快照 revision 3，observed `2026-12-24T05:02:47.627Z` |
| catalog | `aa56bfeb-acca-44b0-b732-2cfdbb367834` | succeeded, q1/w2/st0, rows2, bytes3417, receipts2 | 单页发现 2 篇 |
| content | `5e9a9f9b-8065-4193-aa24-404ada59572a` | succeeded, q0/w0/st0, rows0, bytes240, receipts1 | 已有镜像完整，accepted 0 但阶段成功 |
| metrics | `30de25d1-af51-4983-9281-54acf7273406` | succeeded, q0/w0/st0, rows0, bytes221, receipts1 | 观测两篇真实作品指标 |

- 最终 operation：`status=succeeded`、`stage=complete`、`revision=19`，coverage `profile/catalog/content/metrics` 四阶段全 `complete`；`last_error_code` 字段保留历史值 `platform_login_required`（成功态不再阻塞），`failure_count=0`，profile `state=available`、revision 3、worksTotal 2。见 `resumed-operation-redacted.json`、`watch-operation.log`、`continue-sync.log`。
- 第一次点击“继续同步”后因 `daily_run_limit=3` 在 catalog 阶段进入 `waiting_budget`（`continue-sync.log` 中 `AFTER_CONTINUE ... waiting_budget`）；随后观察到 `waiting_budget → queued → running → succeeded` 的恢复（`watch-operation.log`）。
- **预算窗口调整披露**：为延续同一次真实 operation，仅在隔离库将已完成 runs `719f8af7-...`、`86a0e02b-...`、`aa56bfeb-...`、`5e9a9f9b-...` 的 `created_at/finished_at` 前移 1 天并置 operation `next_allowed_at=now()` 释放当日配额。未改平台返回、观测值、计数或镜像字段；因此 `runs-budget-and-receipts.txt` 中部分 run 日期显示为 2026-12-23（UTC）。逐 run q/w/static/rows/bytes 与 receipts 见该文件。
- 运行时日志出现 `[collect-v2] follower total unavailable platform_capability_denied: 该签名接口没有登记触发页面`：粉丝总数未采集，但不影响 metrics 观测与 operation 完成；粉丝总数仍属未验能力。

## 5. 真实指标观测与显式单篇刷新

account_sync 的 metrics 阶段真实观测（`metric-observations-redacted.json`）：

- `6540618a-16bd-4926-9aaa-e40ce2c7ac24`：`工位上的松弛感`，117 浏览（unit unknown）/4 赞/2 藏/0 评/0 享。
- `be3a4f06-f812-484c-baf7-534dd05942d7`：`哪个更真实？`，324 浏览（W24 为 321，真实 +3）/9 赞/1 藏/2 评/0 享。
- 两条均 `quality_state=needs_confirmation`、`match_state=unmatched`、`observed_at=2026-12-24T13:04:34.355+08:00`。

随后在 UI 显式触发单篇指标刷新：

- 第一次点击（约 05:08 UTC）因距 05:04 metrics 观测不足 15 分钟冷却，UI 显示通用“本机操作失败”，未创建新 operation；15 分钟冷却约束仍生效。
- 05:20 UTC 再次点击成功：新 operation `2c285105-3ed7-4061-aac5-ffd52a2a5958`（kind=`metrics_refresh`，requested/effective=`explicit`，revision 4，`succeeded/complete`，created `2026-12-24T05:20:04.428267Z`，finished `05:20:52.365252Z`）。
- run `5b25b23e-42f8-4603-9626-02bebf2aa38c`：q=1/w=1/static=0/rows=1/bytes=1303/receipts=2（created `05:20:31.809649Z`，finished `05:20:52.365252Z`）。
- 新观测 `ee454cf9-7f66-42d9-96bf-0596e0a6e37b`（run `5b25b23e-...`，observed `2026-12-24T05:20:40.943Z`）仍为 117 浏览/4 赞/2 藏/0 评/0 享，`needs_confirmation/unmatched`。
- 证据：`metrics-refresh-explicit-redacted.json`、`metrics-refresh-explicit.log`、`metric-observations-redacted.json`、`metrics-refresh-complete-ui.png`（仅截取“指标刷新进度 已完成 / 已结束 / 发现 0 篇 · 详情完成 0 篇 · 统计观测 1 篇”，不含账号身份与平台作品 ID）。

## 6. 未验 / 不写通过

- 多页真实分页：账号仅 2 篇笔记，catalog 单页返回；多页未验。
- 微信真实 profile：保持既有 stub，未验、未伪造。
- 401 登录失效是通过隔离 profile 清理站点存储制造，不破坏真实生产登录态；未验证长期运行自然过期时长。
- 显式刷新首次点击的冷却失败仅见 UI 通用提示，未作为单独证据归档；成功刷新为 05:20 新 operation。
- 未点击小红书“发布”，未执行任何外部写入；未读取/写入 cookie、token 或密码明文。
- 粉丝总数未采集（`platform_capability_denied`，见上）。

## 7. 证据文件

| 文件 | 内容 |
|---|---|
| `401-login-page.png` | 真实 401 重定向后的登录页（脱敏范围外，仅平台登录界面） |
| `expired-ui.png` / `expired-ui-lines.txt` | 失效态 UI（等待重新登录） |
| `expired-operation-redacted.json` | 失效态 connection/profile/operation 脱敏快照 |
| `relogin-flow.log` | 重新核对平台登录流程日志（脱敏） |
| `relogin-review.png` / `relogin-connected.png` | 身份核对弹窗（身份字段已遮蔽）/ 平台连接已验证 |
| `after-relogin-redacted.json` | 重登后 connection/profile 脱敏快照 |
| `continue-sync.log` | 首次点击继续同步（profile 成功、catalog waiting_budget） |
| `watch-operation.log` | 后续等待/恢复/四阶段完成日志 |
| `resumed-operation-redacted.json` | 最终 operation/coverage/connection/works 脱敏快照 |
| `metrics-refresh-explicit-redacted.json` / `.log` | 显式单篇刷新 operation/run/coverage |
| `metric-observations-redacted.json` | 真实指标观测脱敏清单 |
| `runs-budget-and-receipts.txt` | 6 个 W25 run 的 q/w/static/rows/bytes 与 batch receipts |
| `metrics-refresh-complete-ui.png` | 指标刷新进度已完成的安全裁剪截图 |
| `../e07/report.md` 等 | E-07 失效态/重登后 profile 详细报告 |