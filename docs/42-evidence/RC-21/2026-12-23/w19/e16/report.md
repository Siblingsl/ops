# W19-E16（RC-10 解冻）飞书 ChatOps 本地 / mock 可验证部分 证据报告

- 日期：2026-12-23
- 任务：W19 E-16（RC-10 解冻，决策依据 `docs/90` D-252.3.5）；原规格见 `docs/46` §E-16、`docs/08` REF41 E1、`docs/42` RC-10、D-212。
- 范围口径：落地本地 / mock 可验证部分——事件 / 卡片 / 命令处理、签名 / 权限 / 失败处理、幂等 / 重试边界与测试；缺 tenant token 或真实租户时保留外部阻塞，**不伪造真实飞书收发验收**；不写真实密钥；不发起真实飞书写入。
- 仓库：`F:\code\project\OPS`；执行环境：Windows 本地；Postgres `5440`；`NO_PROXY=127.0.0.1,localhost,::1`。
- 边界声明：**未新增路由、未新增数据库迁移、未改 `shared/`、未改共享文档（04/06/08/42/46/90）、未执行 `git add / commit / push`**；工作树中他人 / 前序遗留的未提交改动保持原样，未覆盖、未回退。

## 1. 基线核对

### 1.1 规格与现状

- `docs/46` §E-16：飞书 ChatOps 真实 tenant 外呼（RC-10 冻结）；目标为群机器人通知与审批卡片（只推送，不代执行写入）；UE-16-1 真实 tenant 接入与验收属外部阻塞。
- D-252.3.5：解除 RC-10 冻结，落地本地 / mock 可验证部分（事件 / 卡片 / 命令处理、签名 / 权限 / 失败处理与测试）；缺 tenant token / 真实租户时保留外部阻塞。
- 既有实现（`server/internal/app/feishu_bot.go`、迁移 `00133_feishu_bot.sql`）：
  - 出站：事件白名单（`publish_login_required / publish_drift / review_peer / job_failed / conversion`），interactive 卡，失败重试 2 次指数退避后写审计；dedupe 复用站内 `notification.dedupe_key`。
  - 入站：`POST /public/feishu/{bot_id}` 不鉴权组；`url_verification` challenge 原样应答；`X-Lark-Signature = HMAC-SHA256(secret, timestamp+nonce+body)`；5 分钟时间窗；未绑定 chat 静默 200；指令白名单 `/问 /选题 /状态 /复盘` 四条只读；每 bot+chat 10 条/分钟限流并审计；webhook/secret 密文存储、不回显明文。
  - 既有缺口（本次在本地 / mock 面内补齐，见 §2）：入站事件重放幂等边界；出站 4xx 永久失败误重试；卡片按钮回调（`card.action.trigger`）的签名后边界与白名单；tenant token 通道阻塞标记与审计口径。

### 1.2 工作树既有未提交改动（本次未触碰）

- `server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go`、`.gitignore`（前序遗留）。
- `server/internal/externaldata/parse.go`、`parse_test.go`、`w19_a02_xlsx_test.go`，以及 `server/go.mod`、`server/go.sum`（另一波次 A-02 XLSX 适配 WIP，引入 `xuri/excelize/v2 v2.11.1`，当前解析层编译未完成）。
- `server/internal/app/agent_voice.go`（另一波次 D-03/TTS WIP，当前引用未落地的 `recordVoiceCall`）。
- 上述文件均非本次修改对象；其编译错误见 §3.2 与阻塞日志，不在本项内修复。

## 2. 实现改动（本地 / mock 面内）

### 2.1 修改文件

| 文件 | 改动 |
| --- | --- |
| `server/internal/app/server.go` | `Server` 结构新增 `feishuEventMu sync.Mutex`、`feishuEvents map[string]time.Time`（入站事件重放幂等，进程内 TTL，与既有限流同口径；多实例由网关再限一次）。 |
| `server/internal/app/feishu_bot.go` | 入站信封抽取为包级 `feishuInboundEnvelope`（补 `header.event_id`、`event.action` 字段）；签名 / 时间窗校验后接入重放幂等；新增卡片回调分支与动作白名单；出站重试按状态码分类；新增 tenant token 阻塞边界标记与回复审计口径。 |
| `server/internal/app/feishu_bot_test.go` | 新增 6 个定向用例与 `e1BindChat` 辅助函数（见 §3.1）。 |

### 2.2 行为口径

1. **入站重放幂等**：`feishuEventSeen(eventID)` 对非空 `event_id` 在 10 分钟 TTL 内去重；重复投递只应答 200，不重复处理、不重复回复、不重复写审计。空 `event_id` 不参与去重（保持旧版 / 无 ID 投递既有行为）。
2. **出站重试边界**：`feishuSendCard` 响应 2xx 成功；**4xx（429 除外）判定永久失败，立即返回不重试**（签名 / 参数 / 机器人无效，重试无意义）；429、5xx 与网络错误按指数退避重试（最多 3 次，200ms / 400ms）。
3. **卡片按钮回调边界**：`card.action.trigger` 事件先过签名与时间窗校验，再做绑定 chat 校验；动作键白名单仅 `open_ops`（空值同口径，仅确认跳转）；其余动作（`publish` / `confirm` / `execute` 等写入 / 发布 / 确认类）一律**拒绝并审计** `feishu_chatops_action_refused`，ChatOps 侧不代执行任何写入。允许动作审计 `feishu_chatops_action`。
4. **权限 / 白名单**：管理面机器人 CRUD 与绑定仍要求 owner（既有契约不变）；入站仅认 active 机器人与 active 绑定；指令白名单四条只读，写指令（`/发布 /确认 /执行全部 /采纳 /推送`）不匹配（既有断言保留）。
5. **失败处理**：非 JSON 心跳静默 200；请求体上限 1 MiB（既有）；签名错误 / 时间窗超限 401；未绑定 chat 静默 200 避免探测；出站失败写 `audit_log`，不阻塞站内通知。
6. **tenant token 阻塞边界**：`feishuTenantTokenAvailable()` 固定 `false`；代码路径不读取任何 app_id / app_secret 环境变量，不构造真实飞书 API 写入。`feishuReply` 审计追加 `channel=webhook_audit_only`、`tenant_token=blocked` 标记，表明当前回复仅落审计 + 出站卡摘要，真实租户 API 回复属外部阻塞。

### 2.3 未做事项（红线 / 阻塞）

- 未实现 `tenant_access_token` 获取、未接 im API 回复、未接入真实应用凭证；未在真实群聊到达卡片。
- 未新增任何写入 / 发布 / 确认类指令或卡片回调动作；未放开批量语义。
- 未改 `renderer/`（既有 `/settings/feishu` 入口按 RC-10 历史口径隐藏，本项不动 UI）。
- 未触碰 `docs/46` 与受保护未提交文件；未 commit / push。

## 3. 验证证据

### 3.1 实跑命令与结果

| # | 命令（工作目录 `server/`） | 退出码 | 结果 |
| --- | --- | --- | --- |
| 1 | `go build ./internal/app/` | 0 | 首次构建通过（此时并发 WIP 文件尚处可编译状态）。 |
| 2 | `go test ./internal/app -run 'TestE1' -count=1 -v` | 0 | `ok ops/internal/app 18.047s`；13 个 E1/E16 用例全部 PASS、0 FAIL（前缀同时匹配到 10 个 E19 用例，亦全部 PASS）。日志：`e16-targeted-go-test.log`。 |
| 3 | `gofmt -l internal/app/feishu_bot.go internal/app/feishu_bot_test.go internal/app/server.go` | 0 | 无输出（三文件格式合规）。 |
| 4 | `go vet ./internal/app/` | 1 | 阻断于另一波次 WIP `internal/externaldata/parse.go`（未使用导入、`ErrXLSXUnavailable` / `Result.Kind` 未定义）；非本项代码。日志：`e16-vet-build.log`。 |
| 5 | `go build ./...` | 1 | 同上 `externaldata` 包编译失败；非本项代码。日志：`e16-vet-build.log`。 |
| 6 | 复测 `go test ./internal/app -run 'TestE1' -count=1` | 1 | 阻断于另一波次 WIP `internal/app/agent_voice.go`（`recordVoiceCall` 未定义）；非本项代码。日志：`e16-retest-blocked-by-other-wip.log`。 |

### 3.2 本次新增 / 覆盖的定向用例（`feishu_bot_test.go`）

| 用例 | 覆盖边界 | 结果（15:28 运行） |
| --- | --- | --- |
| `TestE1InboundReplaySameEventIDDedupes` | 同一 `event_id` 重复投递只回复 / 审计 1 次（重放幂等）。 | PASS |
| `TestE1SendCardPermanent4xxNotRetried` | 出站 400 永久失败只打 1 次，不重试。 | PASS |
| `TestE1SendCardRetry5xxThenSuccess` | 500 退避重试，第二次 200 成功；命中 2 次。 | PASS |
| `TestE1SendCardRetry429ThenSuccess` | 429 允许重试，第三次 200 成功；命中 3 次。 | PASS |
| `TestE1CardActionCallbackWhitelistAndRefusal` | 卡片回调 `publish` 动作拒绝并记 `feishu_chatops_action_refused`；`open_ops` 白名单确认记 `feishu_chatops_action`；无写入执行。 | PASS |
| `TestE1TenantTokenBoundaryBlocked` | `feishuTenantTokenAvailable()==false`；回复审计 `channel=webhook_audit_only`、`tenant_token=blocked`。 | PASS |

既有 E1 用例在同一次运行中回归通过：`TestE1SchemaConstraints`、`TestE1OutboundEventFilterAndDedupe`、`TestE1InboundSignatureChallengeAndWindow`、`TestE1CommandWhitelistAndNoSecrets`、`TestE1NotifySendsOncePerDedupeKey`、`TestE1ChatOpsReplyRateLimitTenPerMinute`、`TestE1ChatOpsRateLimitAuditsWithoutSilentDrop`。

### 3.3 证据文件清单（本目录）

- `e16-targeted-go-test.log`：定向 Go 测试完整输出（EXIT=0，`ok 18.047s`）。
- `e16-vet-build.log`：`go vet` / `go build` 输出（阻断于并发 WIP，见 §3.1 #4/#5）。
- `e16-retest-blocked-by-other-wip.log`：复测输出（阻断于并发 WIP `agent_voice.go`，见 §3.1 #6）。

## 4. 未验项与外部阻塞（如实登记，不写通过）

1. **真实租户收发（UE-16-1，外部阻塞）**：缺自建应用 `app_id / app_secret`、`tenant_access_token` 获取与刷新、im API 回复通道、测试群；真实群卡片到达、真实回调事件头（`X-Lark-Signature / Timestamp / Nonce`）与字段形状均未联调。本地 / mock 结果不代表真实租户验收。
2. **生产流量压测**：签名校验、重放去重、10 条/分钟限流、4xx/5xx/429 重试在真实流量与多实例下的行为未压测；进程内重放去重与限流在多实例部署时需网关再限一次（与既有限流口径一致）。
3. **卡片回调本地契约**：`event.action.value` / `chat_id` 字段为防御式解析的本地契约；真实飞书卡片回调报文字段以租户联调为准。
4. **并发 WIP 编译阻断**：`externaldata`（A-02）、`agent_voice.go`（D-03）当前未编译通过，导致本项二次复测与 `go vet / go build ./...` 无法跑绿；本项代码的编译与测试证据以 §3.1 #1/#2 为准。待上述波次落地可编译状态后，建议复跑 `go test ./internal/app -run 'TestE1' -count=1` 复核。

## 5. 复核提示（交 Organizer）

- 本次改动仅 3 个文件：`server/internal/app/server.go`、`server/internal/app/feishu_bot.go`、`server/internal/app/feishu_bot_test.go`；无路由 / 迁移 / 配置 / 前端改动。
- 未 stage、未 commit、未 push；共享文档与 `docs/46` 未改。
- 真实租户验收仍须 owner 提供应用凭证与测试群后另立联调工单；本项不代拍板、不越红线。
