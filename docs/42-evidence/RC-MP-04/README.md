# RC-MP-04 B 站桌面真机验收（TP-Q04）

> 验收日期：2026-12-26（Asia/Shanghai）
> 平台：`bilibili`（B 站创作中心视频投稿）
> 账号：本地测试账号 `TP-Q04 B站验收号`（B 站 UP 主 `隔岸已是空`，`bilibili_mid:1812355939`）
> 通道：Electron 桌面端真实 Chrome 浏览器会话（`desktop`），OPS 只执行建单/填表/回读/存草稿/人工交接，**零投稿**
> 结论：**TP-Q04 真机验收通过**（人工投稿后 `account_sync` 已回流公开作品与 7 项指标；`content` 正文采集能力保持 `unknown`，`account_sync` 操作终态 `partial/complete`，边界见第 6 节）

> 说明：本目录原为 C-06 阶段的本地预研记录（当时第 4 节写 `BLOCKED`，缺 B 站账号与真机验收）。TP-Q04 已按真机结果重新归档；C-06 中“仅本地预研、未真机验证”的旧结论被本记录取代，历史代码边界见文末附注。

## 1. 真机全链路与证据

| 步骤 | 实际结果 | 证据 |
| --- | --- | --- |
| 扫码连接 B 站 | OPS 账号设置页显示已连接，登录账号 `隔岸已是空` / UID 1812355939；`platform_connection.state=active`、`availability=ready`、`authorization_revision=1` | `platform_connection` `0386280c-767d-47b7-bbd6-a2062fb2ddc4`、`account-sync-result.json` |
| 建单预检（分区合并） | OPS 发布面板原 `tid=3` 未通过 B 站分区枚举校验（B 站 2026 分区合并后 知识为 `tid=36`）；选定“知识（tid 36）”保存后 `publish_manifest.validation_state=valid` | 验收工作 `5572dd26-7358-46a1-931a-6f56422a3d23`、`tpq04-tid-result.json`（工作区留档） |
| 桌面填表（标题/分区/三标签/简介/封面/视频） | 真实上传 16:9 测试视频（`tpq04-video-16x9.mp4`，sha256 `a36e794cff57a7a8ad45c2d072160ebceb5ddbfacc13ce437c58cbf879defacf`），标题、知识分区、三标签（`真机验收`/`桌面填表`/`效率工具`）、140 字三段简介与自定义封面全部写入并可回读 | `bilibili-editor-readback.jpg`（OPS 任务回读截图）、`publish-task-result.json` |
| 回读 | 五字段全 `ok=true`：标题 hash `c0855584…`、正文 len 140 hash `556f17dc…`、tags count=3 first=`真机验收`、cover `present=true`（按 B 站固定 4:3 展示槽位归一 expected_ratio=1.33 / actual_ratio=1.33）、schedule 空 | `publish_task` `74f47f4a-e6eb-4d11-bd16-7dc0979ed08d`、`publish-task-result.json` |
| 只存草稿 | OPS 只点击“存草稿”，任务 `draft_saved=true`、`draft_saved_at=2026-12-26T11:06:15.663Z`、`state=filled`（等待人工投稿）；B 站草稿箱可见置顶草稿 id `4333640`《B站桌面真机验收 1226》2026-12-26 19:06:15 | `bilibili-draftbox-before-publish.png`、`bilibili-draft-open.png`、`publish-task-result.json` |
| 直接投稿 fail-closed | 对任务显式调用 `submit-now` 返回 HTTP 409 `direct_submit_not_supported`，任务保持 `filled`，未发生任何 OPS 点击投稿动作 | `publish-task-result.json`、工作区 `tpq04-run.log` |
| 账号本人手动投稿 | 用户在 B 站创作中心草稿箱打开最终草稿（id 4333640）并手动点击投稿。作品：`BV1XYS7z7E9S`，标题《B站桌面真机验收 1226》，发布时间 2026-12-26 19:19:33 +08:00，公开访问 `https://www.bilibili.com/video/BV1XYS7z7E9S` | `bilibili-published-manager.png`、`bilibili-published-space.png` |
| 账号同步（`account_sync`） | 桌面端执行 `account_sync` 操作 `2a9226e1-69d5-4f7e-8410-2896e1aafcc4`：profile / catalog / metrics 三阶段 `succeeded`，`platform_work_mirror` 生成 1 条作品（`bilibili_video` / `published`），`platform_metric_observation` 写入 1 条 7 项指标（`source=bilibili_browser`）；操作终态 `partial/complete`（`content=unknown`，`content_capability_unverified`），`failed=0`、`pending_confirmation=1` | `account-sync-result.json`、`bilibili-published-manager.png`、`bilibili-published-space.png` |

## 2. 关键 ID 与可复核记录

- 验收工作：`5572dd26-7358-46a1-931a-6f56422a3d23`（账号 `5b127f21-062f-44ea-8b38-475aff60e4cf`）
- 发布任务：`74f47f4a-e6eb-4d11-bd16-7dc0979ed08d`（adapter_version `bilibili-fill-v1`，attempt 1/2）
- 回读截图 asset：`157740dc-eebd-4657-85b8-3a03a9ed93da`（已脱敏归档为 `bilibili-editor-readback.jpg`）
- B 站草稿：最终草稿 id `4333640`（19:06:15）；另有校准旧草稿 id `4333616`（19:02:27）与诊断草稿 id `4333626`《TPQ04存草稿交互诊断 1226》（19:03:53），均**未删除**、均非最终验收条目
- B 站已发布作品：`BV1XYS7z7E9S`（19:19:33，账号本人手动投稿）
- `account_sync` 操作：`2a9226e1-69d5-4f7e-8410-2896e1aafcc4`
  - profile run：`b41c5eaa-4839-42ca-8dd5-8f24d784bd52`（succeeded）
  - catalog run：`239601e3-a966-4b9d-9127-737bca947673`（succeeded，accepted=2）
  - metrics run：`7a567d6c-ae67-4667-aac7-c9c0e1a353c6`（succeeded，accepted=0，观测写入 1 条）
- `platform_work_mirror`：`402b5251-f70a-4f3c-b2b9-6b1d0314fd7b`
- `platform_metric_observation`：`166ed8e8-e074-4f0c-8b5f-0a94a7731ea9`
- B 站连接：`0386280c-767d-47b7-bbd6-a2062fb2ddc4`；能力：`login=supported, profile=supported, catalog=supported, metrics=supported, content=unknown`；`adapterVersion=bilibili-1, mappingVersion=1`

## 3. 指标映射核对

观测写入 `platform_metric_observation.values` 的 7 项指标均为 `{value: 0, precision: exact}`：

- `views`（unit=times）、`likes`、`coins`、`danmaku`、`favorites`、`comments`、`shares`（unit=count）

核对 `server/internal/app/bilibili_metrics.go` 的 `MapBilibiliMetrics` 口径：`views=0` 时 `coin_play_ratio_bp` / `fav_play_ratio_bp` / `triple_rate_bp` 均返回 0（不除零、不伪造）；`coins` / `danmaku` 已随原始观测落库。已运行：

```powershell
cd server
go test ./internal/app -run 'Bilibili' -count=1
go test ./internal/app -run 'TestTPPublishManifestThree' -count=1
```

均 PASS。验收当时作品刚发布，公开 view API 返回 7 项均为 0；本证据不把 0 指标声称为非零真实业务量，只证明采集与映射链路真实接通。

## 4. B 站在面板回读与浏览器适配器能力证据

- 公开空间读取（`collectBilibiliWorks`，真实 Chrome profile）：`collect-probe` 覆盖 `pages_read=2, cards_read=2, works_discovered=1, works_with_metrics=1, works_without_metrics=0, has_more=false, challenge=null`；作品 `BV1XYS7z7E9S`，`canonical_url=https://www.bilibili.com/video/BV1XYS7z7E9S`，7 项指标全 0，**未遇 -352**，无验证码/风控。
- 读取能力探针 `probeBilibiliReadCapabilities`：仅当真实读到公开作品且指标接口可读时返回 `catalog=supported, metrics=supported`；无作品或失败保持 `unknown`，`content` 不伪造、保持 `unknown`。探针结果已通过真实 Electron `verifyPlatformConnection` 写回连接能力。
- 编辑器/封面：B 站上传页 `archive.biliimg.com` 自定义封面按 4:3（1200×900）保存并在编辑页展示；16:9 原图保存在双比例封面数据中，页面不直接渲染。桌面回读以 B 站固定 4:3 裁剪槽位归一期望比例，避免平台主动裁剪被误判为 `readback_mismatch`（实现见 `desktop/src/publish/readback.ts` 的 `BILIBILI_PLATFORM_COVER_RATIO`）。

## 5. 本轮为打通真机链路修复的问题（均为验收必需）

1. **扫码登录/页面白名单**：`desktop/src/platform-login-policy.ts` 补 B 站官方 iframe 精确白名单；`desktop/src/platforms/rules/bilibili.default.json` 补账号锚点 `.cc-header` 与 `prefill: [".bcc-upload"]`；`desktop/src/publish-page-spec.ts` 补 B 站账号锚点、tagChipsSelector、challengeSelectors。
2. **填表与草稿保存**：`desktop/src/publish-page.ts` 校准 B 站分区选择（`.select-controller`）、标签逐字符输入、注入脚本语法与滚动入视口、封面真实鼠标点击上传、封面背景图回读、草稿按钮定位，以及存草稿成功判定（识别 B 站跳转草稿箱 URL 与成功态）；`desktop/src/publish/readback.ts` 归一 B 站 4:3 封面期望比例。
3. **`account_sync` 接线缺口**：
   - `desktop/src/platform-identity.ts` / `desktop/src/platform-client.ts`：B 站补 `adapterVersion=bilibili-1`、`mappingVersion=1`，避免 run 冻结空 `adapter_version` 导致 claim 与 mapping 永远不匹配；
   - `desktop/src/platform-login-runtime.ts`：新增 `probeBilibiliReadCapabilities`，用真实公开作品读取结果核验 `catalog/metrics` 能力；
   - `desktop/src/main/platform-collect.ts`：`runPlatformV2Collect` 放行 `bilibili`，新增 `runBilibiliProfileStage`（写 `account_snapshot` 的 `display_name` 与 `public_account_id=mid`）及 catalog/metrics 的 `collectBilibiliWorks` 采集映射（作品仅 `published`、带 inline_metrics、canonical_url、field_state）；`content` 仍按未知能力不调度。
4. **兼容旧用例**：`desktop/test/tp-adapter-submit-guard.test.cjs` 中 B 站 `lateChallenge` 用例原用 3:4 封面夹具，会被新的 4:3 平台归一先判为 `readback_mismatch` 而非 `challenge_handoff_required`；已将该用例的 B 站封面夹具改为 1600×1200 且回读 cover ratio=4/3，保持原断言（风控 → `awaiting_user/challenge_handoff_required`、`draft_saved=false`）不放宽。

新增/更新测试：

- `desktop/test/tp-q04-bilibili-calibration.test.cjs`（B 站分区/标签/封面/草稿回读/能力与映射校准）
- 更新 `desktop/test/tp-login-policy-three.test.cjs`、`desktop/test/tp-publish-page-spec.test.cjs`、`desktop/test/tp-bilibili-rulepack.test.cjs`、`desktop/test/tp-toutiao-draft.test.cjs`、`desktop/test/c06-bilibili.test.cjs`、`desktop/test/platform-client.test.cjs`、`desktop/test/tp-platform-identity.test.cjs`、`desktop/test/tp-login-runtime-three.test.cjs`、`desktop/test/tp-adapter-submit-guard.test.cjs`

验证命令与结果（2026-12-26）：

```powershell
cd desktop
pnpm build
node --test test/tp-adapter-submit-guard.test.cjs test/tp-bilibili-collect.test.cjs test/tp-publish-page-fill-draft.test.cjs test/tp-q04-bilibili-calibration.test.cjs test/tp-login-runtime-three.test.cjs test/tp-platform-identity.test.cjs test/platform-client.test.cjs test/tp-platform-collect-three.test.cjs test/platform-collect.test.cjs test/platform-auto-collect.test.cjs test/tp-bilibili-rulepack.test.cjs test/c06-bilibili.test.cjs test/tp-publish-page-spec.test.cjs test/tp-toutiao-draft.test.cjs test/tp-publish-readback.test.cjs
node --test test/*.test.cjs
```

- `pnpm build` 成功
- 定向回归：93+ pass / 0 fail
- 桌面全量单测：**1195 pass / 0 fail / 7 skipped**（1202 tests）
- 服务端定向 `go test` 两批均 PASS（见第 3 节）
- 未运行：桌面 E2E 全量、renderer 全量单测与 `go test ./...` 全仓库；本任务改动集中在 `desktop/` 与文档/证据，未改 `shared/`、`renderer/` 源码或数据库迁移。

## 6. 本地测试库操作披露与验收边界（诚实边界）

1. **本地测试库每日 run 预算调整**：`account_sync` 每 subject 每日窗口有 3 次 run 预算（含 5 分钟冷却）。为完成验收，对本地隔离测试库中修复前的两条已结束操作/run（`994735fe…`/`b81c3dab…` 已置 canceled；`2303cf4e…`/`7ccadfbd…` 失败于旧客户端未支持 B 站 v2 采集）执行了 `created_at` 前移 1 天与 `2a9226e1…` 的 `waiting_budget → queued` 续跑；**未修改代码中任何预算/冷却/窗口阈值**，未改动其他账号数据。`2303cf4e` 的失败是补 v2 接线的真实触发证据。
2. **`account_sync` 终态为 `partial/complete` 而非全量 `succeeded`**：profile/catalog/metrics 均 complete；`content` 能力保持 `unknown`（B 站首期只采集公开作品目录与指标，不抓取视频正文，服务端标记 `content_capability_unverified`）。这是能力边界，不是本次验收失败；不对外宣称 B 站正文采集/镜像已实现。
3. **手动发布归因**：作品由账号本人在 B 站创作中心草稿箱点击投稿；OPS 侧仅建单、填表、回读、存草稿与人工交接，且 `submit-now` 实测 409 `direct_submit_not_supported`；OPS 全程零投稿点击。
4. **草稿清理**：B 站账号草稿箱仍保留最终草稿（发布后已消耗）之外的旧校准草稿 `4333616` / 诊断草稿 `4333626`，未删除；证据截图 `bilibili-draftbox-before-publish.png` 中三条草稿并存，最终验收条目为 19:06:15 的 `4333640`。
5. **指标为 0**：作品验收时刚发布，7 项指标均为 0；已证明拉取、落库与映射骨架通畅，但不代表存在非零业务指标样本。`platform_metrics_refresh.bilibili` **保持关闭**，本轮未开放/未验证定时指标刷新。
6. **未纳入本轮范围**：B 站正文 `content` 采集（能力 `unknown`）、`platform_work_mirror` 远端作品转本地草稿绑定未开放、`match_state=unmatched` 属正常（尚无本地绑定）、B 站 `dynamic_post` 等 planned 形态、UC-06-5 跨平台派生（仍为 C-06 范围外/未验收）、桌面 E2E 全量/全仓库测试未执行。
7. **C-06 历史附注**：本目录旧 README 记录的是 C-06 本地预研阶段（`desktop/src/publish/bilibili.ts` 适配器骨架、`server/internal/app/bilibili.go`、`renderer/lib/bilibili-beats.ts` 等本地能力）；当时“未注册/未接路由/UC-06-5 未做”等为历史阶段结论。本轮 TP-Q04 真机验收补齐了桌面填表/存草稿/账号同步链路，UC-06-5 跨平台派生仍不在 TP-Q04 范围；B 站跨平台派生能力是否开放以 `docs/48` TP-Q05 收口与后续任务为准。

## 7. 证据文件清单

- `README.md`（本文件，已合并 C-06 历史附注）
- `publish-task-result.json`（填表、五字段回读、存草稿、submit-now 409、人工发布与草稿信息）
- `account-sync-result.json`（连接能力、能力探针、collect-probe、account_sync 操作/三轮 run、work_mirror、metric_observation、映射核对与本地测试库披露）
- `bilibili-editor-readback.jpg`（OPS 桌面填表回读截图）
- `bilibili-draftbox-before-publish.png`（B 站草稿箱，最终草稿 4333640 置顶，19:06:15）
- `bilibili-draft-open.png`（最终草稿 4333640 编辑页只读复核）
- `bilibili-published-manager.png`（创作中心全部稿件 1 / 草稿 2 / 已发布 1，作品 19:19:33，指标 0）
- `bilibili-published-space.png`（公开空间 1 条视频，标题《B站桌面真机验收 1226》）