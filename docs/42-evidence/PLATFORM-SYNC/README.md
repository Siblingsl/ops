# PLATFORM-SYNC 真机证据归档（C-09 / UC-09-4/6/7）

> 状态：**阻塞（外部：真实小红书 / 公众号账号与会话）**。本轮（W2，2026-12-21）未取得真实平台账号、
> 未在真实浏览器 / 真实桌面端完成登录→同步→镜像→指标刷新→waiting_login→重登闭环；
> 本目录**只有占位说明，不存放任何 mock / 夹具冒充的真机证据**。

## 1. 本轮已完成的可离线部分（不依赖真机）

- 服务端预算闸门回归：`server/internal/app/c09_platform_sync_test.go`
  - `TestC09MetricsRefreshDailyBudgetBlockedWaitingBudget`：日查询额度耗尽 → 429 `platform_budget_exhausted`，
    run `stop_reason=budget`，操作 `waiting_budget` / `pause_reason=budget` / `next_allowed_at` 非空，观测不入库。
  - `TestC09BatchBudgetRecoversAfterWindow`：首批回执 accepted=1 且观测落库一致；额度占满后第二批被拒；
    占用跨天后闸门重新放行，新 run 可领取、账本独立从 0 起计。
- 前端入口与文案契约：`renderer/tests/c09-platform-connection.test.mjs`（静态守卫，锁定门禁条件与原因文案）。

## 2. 阻塞清单与复验步骤（真机恢复后逐条执行）

下列用例必须在**真实 Electron 桌面端 + 真实平台登录态**下复验；mock 夹具只用于开发，不能作为验收证据。

### UC-09-4 账号同步真机闭环（CF-PS-03）
1. 准备真实小红书 / 公众号账号，在桌面端完成扫码 / 官方登录，连接状态 `active`、`availability=ready`。
2. 发起账号同步（增量），观察作品列表镜像落库；截图连接卡、同步进度、镜像列表。
3. 核对：发现数 / 详情完成数 / 观测数与服务端 `platform_sync_operation.counters` 一致；无批量执行入口。
4. 归档：连接卡截图、操作 JSON（脱敏账号昵称 / 手机号 / Cookie）、镜像条目摘要。

### UC-09-6 指标刷新真机闭环（CF-PS-04）
1. 对已有镜像作品发起「刷新作品指标」，确认指标观测按作品逐条写入，状态待人工确认。
2. 核对：回执 accepted 与落库观测条数一致；阈值 / 预算命中时进入 `waiting_budget` 并显示下次可继续时间。
3. 归档：指标刷新进度、观测列表、预算等待状态截图与 JSON。

### UC-09-7 会话失效与重登闭环（CF-PS-05；CF-P2-CXEF-04/07）
1. 使平台会话失效（退出平台登录 / 会话过期），确认操作进入 `waiting_login`，前端提示重新核对登录。
2. 经本机重登入口完成重新登录，确认连接状态恢复 `ready`、操作可继续，不再要求重复建连。
3. 核对：重登后连接状态、可用性、presence 在线标识刷新；失败回执只显示服务端原因，不残留忙碌态。
4. 归档：waiting_login 状态、重登入口、恢复后连接卡截图与操作 JSON。

## 3. 归档目录约定（证据补齐时使用）

```
PLATFORM-SYNC/
  README.md                 # 本说明
  evidence/
    uc09-account-sync/      # 连接卡 / 进度 / 镜像截图 + 操作 JSON
    uc09-metrics-refresh/   # 指标刷新进度 / 观测列表 / 预算等待
    uc09-relogin/           # waiting_login / 重登入口 / 恢复后状态
```

## 4. 脱敏规则（补齐证据前必须遵守）

- 账号昵称、公开账号号、手机号、设备 serial / UDID、Cookie / token、验证码一律截断或替换为占位（如 `昵称***`、`0000…801E`）。
- 截图中头像、昵称、私聊/评论内容打码；JSON 只保留状态、阶段、计数、错误码等验收字段。
- 证据文件名不含真实账号名；归档前按 `docs/42-evidence/DEV-DC06-RT/sanitization-check.md` 口径复扫 0 命中。

## 5. 未验证项与风险

- 真实平台反爬 / 风控 / 验证码（challenge_required）在真实账号下的表现未验证。
- 长会话、跨天预算窗口在真实采集节奏下的恢复行为未真机验证。
- 公众号作品详情读取在桌面执行器侧尚未落地（见 C-09 报告矩阵），真机指标/详情用例仅小红书口径先行。
