# RC-25 总验收证据包（2026-12-03，第 5 轮收官补跑）

**结论：5/5 PASS（`CLOSED`）**。第 5 轮只补跑此前被 25s/30s 超时阻断的「标准 3 手贴资讯生成热点选题」，并刷新标准 4 最终账单与全目录脱敏扫描；标准 1/2/4 沿用第 4 轮已通过结论与既定边界。标准 3 在安装版 `OPS Desktop 0.1.0` 上真实返回 **6 条**与少数派摘要直接相关的带上下文建议，未再触发超时；H-01 守住，选题池仍为 `[]`。本轮结束后更新 5 份收口台账，RC-25 正式闭环，活跃核心闭环 **13/13（0 项待推进）**。

## 执行环境

- 仓库根（本机）：HEAD `9f6c0c2cc52116825d577ebc1055478f05b399d7`；本轮业务/测试源码零改动，未 `git add` / `git commit` / `git push`。
- 生产 API：`https://ops-api.88813888.xyz`，`/healthz=ok`。
- 桌面端：`OPS Desktop 0.1.0`（安装目录 `app-0.1.0`）；安装资源 `resources/renderer/assets/index-pBmGKaL3.js` 已核对长请求超时分支 `o ? 9e4 : s instanceof FormData ? 12e4 : 3e4`（streaming=90,000ms、FormData=12,000ms、普通=30,000ms），`Topics-DtYkwiw-.js` 的 `/topics/hot-suggest` 与 `/topics/suggest` 均经 `ps` 调用，`ps` 由 `aK` 导入并映射到 `Wi(postLong)`；确认是含 `postLong/90000` 的新包，不是旧 30s 包。
- 本机 `127.0.0.1:3425` 网关在线；桌面 AI 路由 revision 13，`topic_hot_suggest` / `topic_suggest` 均为 `workbuddy-ai/deepseek-v4.1-flash`（界面显示 `此客户端 · magpie-fast`）。
- 工作区 `workspace-50ca42`；目标小红书账号尾号 `d7f1af`；`desktop_platform_auto_adopt=false`、`personal_memories=false`、`desktop_ai_enabled=true`、`maintenance_mode=false`、`platform_kill_switch=false`。
- 账号级热点：`enabled=false`、`disabled_reason=no_strategy`、`items=[]`、`preparing=false`；全局 `/hot-items` 有 35 条历史热点，但该账号无可用受控热点，`known` 实际为空。
- 公开口径差异（如实保留）：全局 `/admin/crawl` 为 `mode=allow`、`level=conservative`、`hot-sources.enabled=true`，并非全局 `off`；本轮“热点采集保持关闭降级态”只在**账号级/UI 降级层**成立，本轮没有修改该全局开关。

## 五条标准结果

| 标准 | 结果 | 关键证据与边界 |
|---|---|---|
| 1 双平台真实全链 + OPT-U05 | **PASS（按已拍板口径）** | 公众号全链、线上 OPT-U05（`101/4/2/0/0/0`）、editor/viewer 权限矩阵、390×844 带图公网预览沿用既有证据；小红书自动草稿两次 `draft_save_failed` 按平台前端变更降级，以 OPT-U03 人工接管真实保存成功（未点发布，`10-xhs-manual-draft-saved.png`）作为小红书侧过关证据。7 天复盘 `ada59989-84f1-4e82-8228-b895338169f1`、第一条记忆 `60ec5037-0a0b-477d-8245-eff692351a35`、第二篇标题调用 `cdb27556-14dc-4a79-b3f3-9b4cb492b9ec` 均为真实调用；第 5 轮热点成功使用同一记忆槽后 `use_count=5`。 |
| 2 个人 + 小团队协作与公网预览 | **PASS（沿用）** | 沿用 `data/team-permission-matrix.json`（editor/viewer 7 项；临时成员已清理）；带图公众号 390×844 公网预览 `200`、CSP/nosniff/no-referrer/no-store、`scrollWidth=390`、图片 `2560×1536`。 |
| 3 热点降级 → 手动粘贴参考 → 生成热点选题 | **PASS（第 5 轮补跑）** | 账号级热点关闭降级态下手贴 101 字少数派 2026-11-23 真实摘要，单次点击「生成热点选题」成功；`ai_call_id=f31f8f58-7f2d-4364-a4ab-34efcb7ca25d`，后端 `latency_ms=17,799`，`tokens=2,812`；返回 **6 条**带上下文建议，无超时、无错误横幅；H-01 回读 `GET /topics=[]`，未自动入库。 |
| 4 Token、费用与安全合规 | **PASS（刷新）** | 2026-12-03 基线 `calls=8 / prompt=0 / completion=0 / tokens=0`，生成后 `calls=9 / prompt=692 / completion=2120 / tokens=2812`，净增 1 次调用、2,812 tokens，`failed=0`、`cost=null`；agent-cost 保持 14 runs / 123,528 prompt / 13,184 completion、`cost_micros=null`；AI 状态 `tokens_today=2812`。全目录扫描见下。 |
| 5 证据归档与 13/13 台账收官 | **PASS** | 新增 `15-hot-suggest-success-round5.png`、`data/hot-suggest-round5-success.json`，刷新 `usage-final.json`、`agentcost-final.json`、`ai-status-final.json`、`scan-result.txt`、README 与 `prod-verification.json`；`docs/42`、`docs/35`、`docs/08`、`docs/43`、本地 `docs/archive/local/37 §8.3 T3-3` 已更新为 13/13 已闭环。 |

## 标准 3 第 5 轮真实补跑

- 入口：选题池「热点选题」抽屉（`hot=1`），抽屉显示「采集关闭时仍可使用」「每条建议都需要你单独点「入库」」；本轮未开启热点采集，未改后端配置，未人工截断。
- 粘贴摘要（101 字，与第 4 轮同一真实上下文）：`少数派 2026-11-23《怪手机们要回来了吗？》：华为 Pura X 带火阔屏，折叠屏变宽；实体全键盘、小方块 AI 设备和小手机重新出现，手机形态从长条直板走向多样化，但占比仍小、能否成势待观察。`
- 单次点击后 UI 先显示骨架加载，随后成功返回；无错误横幅，未触发 25s/30s 超时。点击到界面状态回读的 `elapsed_ms=51,155`，后端 `ai_call.latency_ms=17,799`；两者不是同一口径，不混写。
- 真实调用：`ai_call_id=f31f8f58-7f2d-4364-a4ab-34efcb7ca25d`，`at=2026-12-03T08:31:58.62765+08:00`，模型 `此客户端 · magpie-fast / workbuddy-ai/deepseek-v4.1-flash`，`tokens=2812`，`work_id=null`。
- Token 净增：`GET /api/v1/usage` 当日 `8→9` calls、`0→692` prompt、`0→2,120` completion、`0→2,812` tokens；`ai/status.tokens_today` 同步从 0 变为 2,812，`ready=true` 不变。
- 返回 6 条，均围绕粘贴摘要中的阔屏折叠、实体全键盘、小方块 AI 设备、小手机与形态选择：
  1. `手机又开始变宽了：阔屏折叠适合谁，不适合谁`
  2. `全键盘、小方块、小手机：这波「怪手机」图鉴`
  3. `直板机用了十年，我为什么开始怀念小手机`
  4. `手机形态越变越怪，但先别急着换`
  5. `如果手机变成一个小方块 AI 设备，你的一天会怎么过`
  6. `换手机前先问自己三个问题，形态党避坑`
- 页面显示「本次参考：定位档案、AI 记忆 1 条」，证明本次生成使用了既有账号定位/记忆上下文；6 条 `format` 均为 `image_note`。
- `hot_item_id` / `source_url`：服务端 `topicSuggestion` 对两字段使用 `omitempty`；界面建议对象未出现这两个键，账号级 `known` 为空，故按界面状态与服务端契约记为 `null` / 空字符串。**未单独抓取原始 HTTP body**，不伪称拿到了 raw body。
- H-01：生成后 `GET /api/v1/accounts/8619df4a-2f4c-4486-a58d-fe8f0fd7f1af/topics` 与复核均为 `[]`；未点击任何「入库/忽略」，选题池保持干净，未自动入库。
- 历史可追溯：第 4 轮两次旧失败 `NJUc4-001529`、`NJUc4-001638`（约 25.0s、`magpie-fast`）仍保留在 `14-hot-suggest-timeout-round4.png` 与 `data/hot-suggest-round4-failure.json`；首次误点产生的无上下文残留列表说明也保留，不用旧列表冒充第 5 轮成功。

## 标准 1 的真实链路

### 7 天复盘

- 真实作品《工位上的松弛感》：`3be88948-a7c1-45f6-9895-a384491a19ff`，`published_at=2026-11-24T12:33:00+08:00`，T1=86、T7=100、day8=101，`read_unit=unknown`、`share_unit=unknown`。
- 复盘报告：`ada59989-84f1-4e82-8228-b895338169f1`，`origin=manual`，`created_at=2026-12-02T21:16:52.386741+08:00`，`work_ids` 实际只有 1 篇；UI toast「本次参考：作品数据 10 篇」只是选择范围提示，**不得按 10 篇记账**。
- 模型：`此客户端 · magpie / opencode-zen-free/deepseek-v4.1-flash-free`；`ai_call_id=b86098ad-6d7d-4fc6-8e0c-c2b197ff39eb`；`prompt_version=cx-review-v2-1`；`analysis_version=2`。
- 复盘边界：T1/T7 原始计数 reads `86→100`、likes `2→4`、favorites `1→2`，comments/shares/follows 均为 0；`favorite_rate`、`follow_rate`、`interaction_rate` 全为 null；T3/T30 无正式指标，同账号基准样本 0，不能做效果优劣判断。本轮未出现 WSS `1011 channel ended` 或 `desktop_ai_offline`。

### 逐条记住与注入预览

- 只点击了第一条「记住」，未批量确认；`GET /memories` 从 `[]` 变为 1 条 active：`60ec5037-0a0b-477d-8245-eff692351a35`，`kind=wording`、`scope=all`、`source=review`，`evidence.review_report_id=ada59989...`。
- `GET /memories/injection-preview`：1 条 / `total_chars=73` / `dropped=[]`；第 5 轮热点成功再次使用该记忆槽后 `use_count=5`、`last_used_at=2026-12-03T08:31:58.629479+08:00`。
- 页面状态：报告第一条显示「已记住」，其余三条仍为「记住」；截图 `13-xhs-review-success-remembered.png`。

### 第二篇作品反哺

- 作品：`0a2656e8-1263-446e-847b-6541485e3932`《工位收纳：三个不花钱的小动作》，保持草稿态，未点发布。
- 真实 AI 调用：`POST /works/{id}/titles`，`ai_call_id=cdb27556-14dc-4a79-b3f3-9b4cb492b9ec`，模型 `此客户端 · magpie-fast / workbuddy-ai/deepseek-v4.1-flash`，5.8s / 1116 tokens。
- 「本次参考」展开后明确显示 **AI 记忆 1 条 / 76 字 / 预算 1200**，条目为 `confirmed_memory · 60ec5037...`；完整记录见 `data/xhs-second-work-refs-final.txt`。
- `account_memory.use_count`：记住后 0 → 第二篇标题生成后 1 → 第 4 轮热点重试后 4 → 第 5 轮热点成功 5；最终 `GET /memories` 与 `injection-preview` 均回读 1 条 active、`use_count=5`。

## 标准 4 数据与扫描

- 今日 usage（`data/usage-final.json`，2026-12-03）：calls 9、prompt 692、completion 2120、tokens 2812、failed 0、`cost=null`；相对本轮基线 8/0/0/0 净增 +1/+692/+2120/+2812。累计 `calls=251`、`prompt=179126`、`completion=59624`、`cost=null`。
- agent-cost（`data/agentcost-final.json`）：14 runs、123528 prompt、13184 completion、`cost_micros=null`、14 条 unpriced；本轮热点调用只产生 `ai_call`，未新增 agent run。
- AI 状态（`data/ai-status-final.json`）：`ready=true, vision_route=true, image_route=false, tokens_today=2812`。
- 扫描（`data/scan-result.txt`）：`TEXT_FILES=25 HITS=0`；全部现有 PNG（01–11、13–15，共 `14` 张；编号 12 不存在）均无 `tEXt/iTXt/zTXt` 元数据块；0 密钥/Cookie/Token 值/密码值/邮箱/手机号/公网 IPv4/本机绝对路径/原始昵称。

## 关键文件

| 文件 | 说明 |
|---|---|
| `10-xhs-manual-draft-saved.png` | OPT-U03 人工接管真实保存成功，未点发布（标准 1 小红书侧过关证据） |
| `13-xhs-review-success-remembered.png` | 复盘报告、第一条「已记住」与其余逐条「记住」按钮 |
| `14-hot-suggest-timeout-round4.png` | 第 4 轮手贴真实资讯摘要后「生成热点选题」超时与请求 ID（历史保留） |
| `15-hot-suggest-success-round5.png` | 第 5 轮手贴同一摘要后 6 条带上下文建议完整可见、无报错 |
| `data/hot-suggest-round5-success.json` | 第 5 轮真实调用、6 条建议、Token 净增、H-01 回读与边界说明 |
| `data/hot-suggest-round4-failure.json` | 第 4 轮两次热点超时、请求 ID、选题池为空与误点说明（历史保留，未改） |
| `data/usage-final.json` | 最终 usage（2026-12-03 当日 9 calls / 2,812 tokens / cost=null） |
| `data/agentcost-final.json` | 最终 agent-cost（14 runs / cost_micros=null） |
| `data/ai-status-final.json` | 最终 AI 状态（ready=true / tokens_today=2,812） |
| `data/xhs-reviews-final.json` | 最终 `GET reviews` 回读（报告 `ada59989...`，`work_ids=1`） |
| `data/xhs-memories-final.json` | 最终 `GET memories` 回读（1 条 active，`use_count=5`） |
| `data/xhs-injection-preview-final.json` | 最终注入预览（1 条 / 73 字 / 0 dropped） |
| `data/xhs-second-work-title-final.json` | 第二篇标题调用、记忆槽与未发布边界 |
| `data/scan-result.txt` | 文本与 PNG 元数据扫描结果 |

## 保留披露的客观边界

- 小红书自动草稿填充两次 `draft_save_failed` 作为平台变更降级项，由 OPT-U03 人工接管真实保存成功替代通过；自动填充本身未 PASS，未点发布。
- 复盘报告 `work_ids` 实际为 1 篇；UI toast「本次参考：作品数据 10 篇」只是选择范围提示，不得按 10 篇记账。
- T1/T7 `read_unit/share_unit=unknown`，`favorite_rate/follow_rate/interaction_rate` 全为 null；T3/T30 无正式指标，同账号基准样本 0；不据此做效果优劣判断。
- 全部调用为免费/本机桌面模型，`cost` / `cost_micros` 均为 null，未伪造金额。
- 第 4 轮两次超时与首次误点无上下文残留列表均保留可追溯；第 5 轮只用带 101 字粘贴上下文的真实返回判定通过。
- 账号级热点为 `enabled=false/no_strategy`，全局 `/admin/crawl` 仍为 `mode=allow/level=conservative`；本轮未改该开关，不能写成“全局采集关闭”。
- 日行口径：2026-12-03 基线回读的 2026-12-02 日行为 93 calls，第 4 轮 21:32 快照为 91；多出的 2 次发生在第 4 轮快照之后，未归因、未计入本轮 12-03 净增（本轮净增严格按 12-03 日行 8→9 计算），`usage-final.json` 保留生产原样回读。
- `hot_item_id/source_url` 为界面缺省 + 服务端 `omitempty` 的契约推定（nil/空），原始 HTTP body 未单独抓包。
- 小红书页面自动化与“人工发布”红线保持不变；本轮未点「发布」、未公众号群发、未开 `AUTO_ADOPT`、未批量执行、未开启热点自动采集。

## 方法与红线声明

- 所有业务数据来自生产 API 回读与真实桌面 UI 操作；未 mock、未伪造指标/账单/日志/psql 输出、未改生产数据库、未重启生产容器。
- 未点小红书「发布」，未公众号群发，未开启 `AUTO_ADOPT`，未添加/调用批量执行接口；热点建议未自动入库。
- 本轮业务/测试源码（`server/`、`renderer/`、`shared/`、`desktop/`）零改动；`.gitignore`、`debug.log`、`docs/44-*` 未触碰；未执行 `git add` / `git commit` / `git push`。
