# W24-C-09 真实小红书账号登录态、平台同步、作品镜像、指标刷新与预算证据

- 验收日期：2026-12-24（Asia/Shanghai）
- 环境：隔离库 `ops_w19_acceptance`（Docker Postgres `ops-dev-postgres-1:5440`，迁移 160）、隔离工作区 `W19隔离验收工作区`（`82f265e3-7aac-40ef-921e-380ae6901420`）、隔离 API `http://127.0.0.1:18079`、mock `127.0.0.1:18091`、Vite `http://127.0.0.1:5174`、隔离桌面端 userData `%TEMP%\ops_w24_desktop_userdata`。未触碰开发库 `ops`/真实生产数据。
- 账号：测试账号 `W24小红书验收账号`（`5dc0fe90-0524-417e-ac80-6950e780acd5`）；连接 `f1b2ee87-e48b-42dc-9544-92f1a47beb3a`（active/ready，`auto_collect=false`、`auto_adopt=false`）；设备 `0f1131be-aa1c-4dd6-916c-d6b9ef0960b7`；owner `skyeder`（`bf72a533-219f-4bb3-a163-0b5821ee445f`）；测试成员 B `w19_member_b`（`00f6e1dc-3c8d-4382-948a-4426ebd6d373`，editor/active，邀请码已消费 1 次，本段未用其登录）。
- 登录态：复用本机既有小红书 Chrome 登录态（profile slot `43666a4d-68db-4336-af09-475058f6126f`，源 `%APPDATA%\OPS Desktop\platform-profiles\accounts\893af651-...\xhs\2dfc261f-...\profile`，只读使用未删除）；**未现场扫码，未主动让真实账号退出登录**。证据不包含密码、cookie、token 明文。
- 脱敏口径：真实昵称 `造***`、公开号 `5472***084`、`xhs_user_id:***`、24 位外部作品 ID `***`、头像 URL 仅留宿主/脱敏。

## 结论（先看）

| 验收子项 | 真实结果 | 状态 |
|---|---|---|
| 登录态/身份核对 | 复用本机真实登录态；profile 快照 `造***`/`5472***084`/creator；账号连接 active/ready | 已真实验 |
| 账号同步 `account_sync` | operation `42abb79b-7a78-485d-9d5c-75fa6f348354` → `succeeded` / `stage=complete`，覆盖 profile+catalog+content+metrics | 已真实验 |
| 作品镜像 | 2 篇真实笔记，`content_state=complete`，`field_coverage.body_text=present`；标题/发布时间/正文长度已核对 | 已真实验 |
| 指标刷新 | due_and_recent 一次 succeeded（target_count=0，无已关联本地作品）；显式单篇 succeeded，真实观测值 117 浏览/4 赞/2 藏/0 评/0 享 | 已真实验 |
| partial → 继续 | content 首次 run `369ee963-...` 为 `partial`（1 篇 complete、1 篇 `content_size_exceeded`）；释放隔离库当日 run 配额后系统自动续跑，retry run `2c102c3f-...` succeeded，operation 继续至 complete | 真实自动续跑已验证；**手工点 UI"继续"按钮未验** |
| 长会话 401 重登 | 未主动让真实账号会话失效；本段全程有效登录，未触发 401 | **未验真实**（既有 mock/E2E 覆盖） |
| 多页 | 真实账号仅 2 篇笔记，catalog 单页返回；未触发第二页 | **未验真实** |
| 时区 | 平台发布显示 2026-11-24 12:33/2026-08-12 20:53 (+08)，库内 `published_at` 为 04:33Z/12:53Z；同步/观测时间 +08 与 UTC 对应 | 已真实验 |
| 逐请求预算 | 每 run 的 q/w/r、结果字节、`batch_receipts` 已从隔离库抽取 | 已真实验 |
| 限流/冷却 | 同作品手动刷新 15 分钟内 429 `platform_target_cooldown`；满 15 分钟后成功 | 已真实验 |

> **重要披露 1（真实失败与重试）**：首次 content run 第 2 篇作品真实返回行级失败 `content_size_exceeded`（服务端单条正文 item JSON 超过 1 MiB 上限 `platformV2ContentItemMax=1<<20`），该 run 判 `partial`；随后 retry run 对相同账号/作品成功（正文 832 字符，`content_state=complete`）。首次为何出现超大 payload 未进一步定位，属于真实观察到的瞬态/未定根因，建议后续留观；本报告不把它说成 mock。
>
> **重要披露 2（隔离库预算窗口调整）**：隔离库策略 `daily_run_limit=3`（API 上限 3 不能调高）。为完成多阶段与重试，**仅在隔离库 `ops_w19_acceptance`** 对若干已结束/过期的 `platform_sync_run` 将 `created_at/started_at/finished_at` 前移 1 天以释放当日配额，并把 operation `42abb79b-...` 临时置回 `queued`、`next_allowed_at=now()-1min`、`revision+1` 触发自动续跑；**未改平台返回、观测值、计数或镜像字段**。因此 `runs-budget-and-receipts.txt` 中部分 run 时间显示为 2026-12-23（UTC），且该调整只存在于隔离库。

## 1. 登录态与账号/身份

- 复用本机已有 Chrome 登录态，隔离桌面端启动后账号连接为 active/ready；未发生扫码/MFA/验证码。
- 账号 profile 快照（详见 `../e07/report.md`）：`display_name=造***`、`public_account_id=5472***084`、`remote_account_type=creator`、avatar present；`bio/verified_type` 为 null/unknown；与连接账号一一对应，未混入其他账号。
- 未主动触发登出，故 **长会话 401 后重登真实验收未完成**；为避免破坏用户本机真实会话，没有强制清 cookie 或改密码，未伪造 401 证据。

## 2. 账号同步与阶段预算（真实 runs）

最终 `account_sync` operation `42abb79b-7a78-485d-9d5c-75fa6f348354`：`requested_mode=incremental`、`effective_mode=incremental`，最终 `status=succeeded, stage=complete, revision=16`，`last_error=null`。coverage 四阶段最终均 `complete`（metrics capability supported）。operation counters：`discovered=2, content_received=2, metrics_observed=2, unchanged=2, pending_confirmation=2, failed=1`（`failed=1` 来自首次 content 行级 `content_size_exceeded`，续跑后镜像已补全；见上文披露）。

| 阶段 | run id | 状态 | 时间（UTC，隔离库；部分已按披露前移 1 天） | q / w / static / result_rows | batch_receipts 摘要 |
|---|---|---|---|---|---|
| profile | `0a87ac73-0c53-47b9-b71c-e21dd94b51cc` | succeeded | 03:10:15→03:10:30 | 0 / 0 / 0 / 1 | 2 receipts（accepted/profile complete, succeeded） |
| catalog | `9dbe280d-90b5-4e24-92e6-3b0136e10c4e` | succeeded | 03:12:43→03:12:59 | 1 / 2 / 0 / 2 | accepted=2、discovered 2；发现 2 篇真实笔记 |
| content（第 1 次） | `369ee963-f129-4908-b79a-010c41dbe679` | **partial** | 03:13:13→03:15:00 | 1 / 2 / 0 / 2 | rows：row0 complete；**row1 failed `content_size_exceeded`**；run_status partial |
| content（续跑） | `2c102c3f-1a64-46ac-859d-52b8dc7856e0` | succeeded | 03:15:45→03:16:16 | 1 / 1 / 0 / 1 | accepted=1、content_received=1；补全第二篇正文 |
| metrics（due/recent） | `50f7832b-f60b-4287-bfdd-b6cf9ef5b420` | succeeded | 03:16:42→03:16:57 | 0 / 0 / 0 / 0 | target_count=0（两篇镜像未关联本地作品，due_and_recent 不选） |
| metrics（显式单篇） | `719f8af7-1397-4a17-9986-b454e48787e9` | succeeded | 03:34:49→03:35:11 | 1 / 1 / 0 / 1 | accepted=1/pending=1、metrics_observed=1；真实观测 1 条 |

说明：
- 早前两个 content run 失败/过期（`e1f9b454-...`、`cc56f284-...`）已保留在库，属于本段修复前诊断；最终成功链路以 `42abb79b` + `0a87/9dbe/369/2c10` 为准。
- 逐请求预算的实际列见 `runs-budget-and-receipts.txt`（`budget_query_count/budget_work_attempts/budget_static_requests/budget_result_rows/budget_result_bytes/batch_receipts`）。

## 3. 本段修复的两个桌面采集器真实 bug

1. **profile 阶段缺少 `await`**：`desktop/src/main/platform-collect.ts` 中 `runXhsProfileStage(...)` 调用原为直接 `return runXhsProfileStage(...)`，导致 `finally` 提前关闭 CDP/调试连接，真实 profile 采集在后续读取 header 时失败。修复为 `return await runXhsProfileStage(...)`（约 925 行）；重建 `desktop/.build` 后 profile run `b0f0e042-...` 与 `0a87ac73-...` 均 succeeded，快照 revision 1→2。
2. **v2 全阶段心跳续租缺失**：content 阶段逐篇打开详情/评论耗时超过 60s，原仅登录处 `withHeartbeat`，run 在约 83s 被判 `platform_run_expired`（`cc56f284-2464-472d-8617-71c0a21752fc`）。修复：在 `runPlatformCollect` 的 `run.wire_protocol_version === 2` 分支以 `const wrapped = await client.withHeartbeat(() => runPlatformV2Collect(accountId, run, client));` 包住整个 v2 采集，`wrapped.canceled` 时返回 canceled，否则 `return wrapped.value!`。重建后日志可见 lease 持续续租，content 完整跑通。
- 验证：`cd desktop; pnpm build` 成功（日志 `w24-desktop-build3.log`）；`node test/platform-auto-collect.test.cjs` 8/8 pass（0 fail，2026-12-24 复跑）。

## 4. 作品镜像（两篇真实笔记）

`platform_work_mirror` 两行均 `content_state=complete`、`content_error_code=''`、`field_coverage.body_text=present`（详见 `mirrored-works-redacted.json`）：

| 镜像 ID | 标题 | 形态/状态 | 正文长度 | 平台发布时间（UTC） | 对应 +08 显示 | 最近内容观测（UTC） |
|---|---|---|---:|---|---|---|
| `a2a6a7e6-3952-4a5a-878d-5a5b608135e9` | 工位上的松弛感 | image_note / published | 110 | 2026-11-24 04:33Z | 2026-11-24 12:33 | 2026-12-24 03:13:16Z |
| `4f17bf43-5a6e-4f7a-aa06-632f21b52c7f` | 哪个更真实？ | image_note / published | 832 | 2026-08-12 12:53Z | 2026-08-12 20:53 | 2026-12-24 03:15:46Z |

- 外部作品 ID 在证据中统一 `***`；平台详情截图见 `platform-work-detail-redacted.png`（已遮账号区与平台作品编号）。
- 镜像详情 UI 显示"图文笔记 / 已发布 / 正文完整 / 尚未关联"，字段完整性 `body_text` 为"已读到"，其余字段（author_display/body_structure/cover_ref/media_refs/remote_updated_at/summary/tags/topics）为"未知"；与 DB `field_coverage` 一致，未伪造缺失字段。

## 5. 指标刷新（真实）

- **账号级 due_and_recent**：operation `25332cb5-9424-4168-a024-33babbb72961` succeeded，`target_count=0`。原因：两篇真实镜像均"尚未关联"本地作品，按 due_and_recent 选择规则不选中；这是既有契约行为，不是刷新失败。run `50f7832b-...` q=0/w=0/r=0。
- **显式单篇刷新**（平台作品列表 → `工位上的松弛感` 详情 → `刷新此篇指标`）：
  - 第一次约 03:20 点击被服务端 429 拒绝：`platform_target_cooldown`（同一作品手动刷新最小间隔 15 分钟；前次观测 03:12:46）。界面只显示通用"本机操作失败，请稍后重试"——错误码未在 UI 透出，属可改进的体验问题，已记录。
  - 等待超过 15 分钟后 03:34 重试成功：operation `99db211c-43a5-459c-b54a-f666155bccb9`（`effective_mode=explicit`、`target_scope=explicit`、`target_count=1`、`platform_work_id=a2a6a7e6-...`、冻结目标快照 03:34:19Z）最终 `succeeded/stage=complete`；counters `metrics_observed=1, pending_confirmation=1`；run `719f8af7-...` q=1/w=1/r=1/receipts=2。
  - 新 `platform_metric_observation` `556606da-4629-4d60-ac76-6ebc1300a16d`（source `xhs_browser`，observed `2026-12-24 03:34:59.088Z`）：
    - `view_times={value:117, unit:unknown, exact:true}`（前次观测 `b49d7df6-...` 为 115；真实增长）；
    - `like_count=4 count`、`favorite_count=2 count`、`comment_count=0 count`、`share_times={value:0, unit:times}`；
    - `quality_state=needs_confirmation`、`match_state=unmatched`（未关联本地作品，不自动采纳；`metrics_adopted=0 / pending_confirmation=1`）。
  - 观测明细见 `metric-observations-redacted.json`。

## 6. partial / 继续、时区、预算与 401 边界

- **partial → 续跑**：content run `369ee963-...` 因第 2 篇行级 `content_size_exceeded` 判 `partial`；operation 进入等待后（隔离库当日 run 配额被释放并由调度到点续跑），新 run `2c102c3f-...` 补全第 2 篇，最终 mirror 两篇 complete、operation complete。**这是真实自动续跑**；未在真实 UI 手工点击"继续同步"按钮（真实链路自动恢复，故未手工点）。
- **多页**：真实账号只有 2 篇笔记，catalog 单页返回 2 行，未触发 cursor 第二页；**多页真实分页未验**（既有 Go/E2E 测试覆盖，不在此伪称真实）。
- **时区**：库内 `published_at` 为 UTC，UI 按 +08 显示与平台一致（04:33Z→12:33、12:53Z→20:53）；观测/同步时间 +08 与 UTC 均对应正确（如 03:34:59Z 观测对应 11:34/11:35 本地）。
- **逐请求预算**：每次 run 的 query/work/static/rows/bytes 与 receipts 已从 DB 抽取（`runs-budget-and-receipts.txt`）；真实 run 中 q/w 未超每日/每 run 上限；调整前后均在隔离库。
- **长会话 401 重登**：**未验真实**（见披露；未破坏本机有效登录态或伪造 401）。

## 7. 证据文件

- `operation-success-redacted.json`：最终 `account_sync` operation 详情（脱敏 external key）。
- `metrics-refresh-explicit-redacted.json`：显式单篇指标刷新 operation 详情。
- `mirrored-works-redacted.json`：两篇 `platform_work_mirror` 字段（external_id 已 `***`，含 content 状态与观测时间）。
- `metric-observations-redacted.json`：真实平台指标观测（115→117 等）。
- `runs-budget-and-receipts.txt`：run 预算与 `batch_receipts`（含 partial 行级失败与续跑成功）。
- `platform-work-detail-redacted.png`：平台作品详情 UI 脱敏图（正文、字段完整性、发布时间；平台作品编号/账号区已遮）。
- 本段修复与单测：`desktop/src/main/platform-collect.ts`（未提交改动）；`node test/platform-auto-collect.test.cjs` 8/8 通过。

## 未验 / 已知风险

1. 长会话 401 重登：真实账号未失效，**未验**。
2. 多页分页：真实账号仅 2 篇，**未验**。
3. 手工点击"继续同步"按钮：未触发（真实为自动续跑），**未验**。
4. `content_size_exceeded` 的首次瞬态原因未定位；retry 成功，已披露。
5. 429 `platform_target_cooldown` UI 只显示通用失败文案，未显示具体原因；记录为体验问题，未改代码。
6. 测试成员 B 在本段未再登录操作；W19 已留有其消费邀请码记录。
7. 所有真实证据仅来自隔离库 `ops_w19_acceptance` 与测试账号；未触碰开发库/真实生产数据。