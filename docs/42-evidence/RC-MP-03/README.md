# RC-MP-03 视频号真机验收（TP-Q03，2026-12-26）

> 本目录只记录真实运行结果；未在本环境执行或无法验证的环节一律如实标注为边界 / 未验证，不以 mock 夹具冒充真实视频号连通性。

## 结论

**TP-Q03 视频号真机验收通过，后续业务链路补齐项已通过真机验证。** 真实 Electron 桌面端驱动本机 Chrome（视频号助手中已登录 profile）在视频号助手创作页完成：

- 上传 9:16 验收视频（`720×1280`）；
- 填入短标题（`视频号桌面真机验收 1225`，10 字）与视频描述（3 段，137 字）；
- 打开「编辑封面」弹窗，上传自选 3:4 竖版封面（`1080×1440` 青绿色封面），等待解码后点「确认」，顶部提示「封面已更新」；
- 点击「保存草稿」，任务进入 `filled`，`draft_saved=true`，回读 `readback_ok=true`（标题/正文/封面/定时/标签全部 ok）。

**绝不点击「发表」**：任务只保存草稿；验证 `POST /publish-tasks/{id}/submit-now` 返回 `409 direct_submit_not_supported`，任务保持 `filled`，真实视频号账号未执行发表。

同时验证了视频号 ↔ 公众号生态绑定/解绑/重绑（测试后保留绑定），以及视频号 `account_sync` 真实作品与指标回流（`platform_work_mirror` / `platform_metric_observation` 真实落库）。

在首轮验收基础上，已补齐并真机跑通：视频号 `content` 能力探针与正文采集、7 项完整指标映射、镜像优先平台「确认采用」观测、单作品 `metrics_refresh`（界面「刷新此篇指标」）、到期/近期待刷新 `metrics_refresh`（界面「刷新作品指标」）。首轮 `account_sync` 的 `partial` 记录保留为历史；新一轮 `account_sync` 已 `succeeded`（profile/catalog/content/metrics 全部 `complete`，`content_received=1`、`metrics_observed=1`），两次 `metrics_refresh` 均真机 `succeeded` 且产生并被确认采用新观测。

**人工发表后首次指标回读已补齐（2026-12-26 17:24–17:31）**：TP-Q03 草稿由账号本人在视频号助手手动点击「发表」（`published_at=2026-12-26T09:24:53Z`），OPS 侧从未点击发表；随后真实桌面 `account_sync` 操作 `b5f98029-d458-4500-a33c-5e81106f07f8` `succeeded/complete`，发现并建立新作品镜像 `5d9fec94-f0de-4616-ba93-adecf737cb8d`（`content_state=complete`、完整 3 段正文），首次观测 `0f4d9996-61c0-4362-9b89-bbb1f8416a06` 读到 7 项指标并确认采用为 `valid`/`unmatched`（`projected_to=platform_work_mirror`、`metric_snapshot` 0 行）。详见 `channels-completion-result.json`、下文「后续补齐真机结果」与「人工发表后首次指标回读」。

## 证据文件

- `channels-editor-readback.png`：编辑器真机回读截图（脱敏；9:16 视频、3:4 自选封面「封面已更新」、视频描述、短标题）。
- `channels-draftbox-after.png`：视频号助手草稿箱截图（脱敏；本次 15:17 草稿显示青绿色 3:4 自选封面与验收描述）。
- `channels-published-list.png`：视频号助手「已发布视频」列表（脱敏；验收账号已有 1 条已发布视频，用于证明未多发表本次测试视频）。
- `publish-task-result.json`：发布任务脱敏结果摘要（状态 `filled`、回读字段、截图资产 ID）。
- `account-sync-result.json`：首轮 `account_sync` 最终操作、三阶段 run、作品镜像与指标观测脱敏摘要（历史 `partial` 记录）。
- `channels-completion-result.json`：后续补齐的真机结果摘要（连接能力、新一轮 `account_sync`、完整指标映射、三次确认采用、单作品/到期指标刷新、账号本人人工发表后的首次指标回读与本地测试库时间窗口调整披露）。

## 验收项与结果

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| 桌面端真实登录 / 连接就绪 | 通过：`platform_connection` `state=active`、`availability=ready`；补齐后真机探针上报 `login/profile/catalog/content/metrics=supported`、`adapterVersion=channels-1`、`mappingVersion=1`、`browserVersion=Chrome/159.0.8154.113`，连接能力已在 DB 核验（首轮 `content=unknown` 已更新） | `channels-completion-result.json`、真实探针 / 核验日志 |
| 9:16 视频上传 + 转码完成 | 通过：上传 `720×1280` mp4，等待转码完成判定后再继续填表 | 发布任务 `66299fdb-b711-4936-a5f8-3e644fa82187` 真机运行日志 |
| 短标题 / 正文填写 | 通过：短标题 10 字、视频描述 137 字（3 段），回读哈希与期望一致 | `publish-task-result.json` |
| 3:4 封面选择 | 通过：上传 `1080×1440` 自选封面，解码等待 + 比例校验；平台弹窗「封面已更新」，回读 `present=true`、`actual_ratio=0.76`（期望 `0.75`） | `channels-editor-readback.png`、`publish-task-result.json` |
| 保存草稿（人工交接） | 通过：`state=filled`、`draft_saved=true`、`draft_saved_at=2026-12-26T07:17:48.446Z`、`readback_ok=true`、`manual_handoff_reason=null`；草稿箱出现本次青绿 3:4 封面草稿 | `channels-draftbox-after.png`、`publish-task-result.json` |
| 禁止直发断言 | 通过：`submit-now` 返回 `409 direct_submit_not_supported`；任务保持 `filled`；未点击「发表」，已发布列表未新增本次视频 | `publish-task-result.json`、`channels-published-list.png` |
| 生态绑定（视频号 ↔ 公众号） | 通过：绑定/解绑/重绑均成功并验证；最终保留绑定 `1ca26be6-3aae-49fa-950e-eb1f3024bbd0` | 生态同步脚本日志 |
| `account_sync` 作品与指标回流 | 通过：首轮为 `partial`（历史，见 `account-sync-result.json`）；补齐后新一轮 `account_sync` 为 `succeeded`，profile/catalog/content/metrics 全部 `complete`，镜像正文 `complete`、观测 7 项完整落库 | `channels-completion-result.json` |
| 人工发表后首次指标回读 | 通过：账号本人手动发表 TP-Q03 草稿后，真实桌面 `account_sync`（`b5f98029...`）`succeeded/complete`，发现新作品镜像 `5d9fec94...`、`content_state=complete`，首次观测 `0f4d9996...` 读到 7 项指标并经桌面登录态确认采用（`valid`/`unmatched`、`projected_to=platform_work_mirror`、`metric_snapshot` 0 行） | `channels-completion-result.json`、`workspace/tpq03-account-sync.log` |

## `account_sync` 真实回流明细

真实桌面 intent 发起操作 `cca2674c-d4bc-4bd3-b391-e0e03cead320`（`kind=account_sync`，`started_at=2026-12-26T16:01:40+08:00`，`finished_at=16:03:14+08:00`）：

- 三阶段 run 均 `succeeded`：`profile`、`catalog`、`metrics`（各 1 次，共 3 次，符合每日 3 次预算上限）。
- `platform_work_mirror`：1 行，`remote_content_type=wechat_channels_video`、`remote_status=published`、`title=本来想喂它们，结果被它吓到#海边#海鸥#冬天`、`canonical_url=null`（不编造列表页假链接）、`initial_metrics_state=complete`、`content_state=not_requested`。
- `platform_metric_observation`：1 行，`source=wechat_channels_browser`、`scope=work`、`values={like_count:0, comment_count:0}`（0 赞存 0；未观测的播放/转发/收藏等缺失指标不写 0，保持缺失），`match_state=unmatched`、`quality_state=needs_confirmation`。
- 操作最终 `status=partial`、`stage=complete`、`pause_reason=null`、`last_error_code=null`；coverage：`profile=complete`、`catalog=complete(total_count=1, partition=published)`、`metrics=complete`、`content=unknown(reason=content_capability_unverified)`；counters：`discovered=1, created=1, changed=1, metrics_observed=1, pending_confirmation=1, failed=0`。

## 后续补齐真机结果（2026-12-26 当日）

1. **能力探针与连接更新**：真实 Electron + Chrome 探针确认 `content=supported`，并把能力上报到连接 `1297b340-9778-40ce-9c27-faf5393041ca`；DB 核验 `availability=ready`、`authorization_revision=1`、`capabilities.content=supported`。
2. **新一轮 `account_sync`**：操作 `7a0ab81b-fcaf-436c-8371-3ed18adca5db` `status=succeeded`、`stage=complete`；四阶段 run 均 `succeeded`；coverage：`profile=complete`、`catalog=complete(total_count=1, partition=published)`、`content=complete(capability_state=supported)`、`metrics=complete`；counters：`discovered=1, changed=1, unchanged=1, content_received=1, metrics_observed=1, pending_confirmation=1, failed=0`。
   - 镜像 `85e8aa99-b544-43f1-82e3-d778e5d2eb65`：`content_state=complete`、`body_text` 非空（22 字，完整视频描述）、`field_coverage.title/body_text=present`；平台 `post_list` 未提供的 summary/tags/topics/cover_ref/media_refs/body_structure 保持 `unknown`，不补造。
   - 指标观测 `3c27f752-9341-4a18-bacc-0cf74227e573`：真实读到 7 项字段——`view_times=473(times,exact)`、`like_count=0(count,exact)`、`comment_count=0(count,exact)`、`share_times=0(times,exact)`、`favorite_count=1(count,exact)`、`finish_rate=23(rounded，由 fullPlayRate 0..1 小数换算百分数)`、`avg_play_time_sec=6(rounded)`；`match_state=unmatched`、`quality_state=needs_confirmation`。
3. **镜像优先「确认采用」**：通过真实桌面登录态调用确认接口，把 `3c27f752...`、`6e13da46...`、`9e477262...` 三条观测逐一确认采用。结果为 `quality_state=valid`、`match_state=unmatched`；审计 `projected_to=platform_work_mirror`；旧 `needs_confirmation` 观测 `e318bbbe-36c2-46cf-9623-da13a47aea2e` 被置为 `superseded`；`metric_snapshot` 写入 0 行（视频号首期不写正式快照、不建立本地作品绑定）。
4. **单作品 `metrics_refresh`（explicit）**：真实 Electron 桌面端作品详情弹窗点击「刷新此篇指标」，服务端创建操作 `04c55596-786b-4150-83a6-ef4a8c3ceb03`（`requested_mode=explicit`、`effective_mode=explicit`、`target_scope=explicit`、`target_count=1`、`platform_work_id=85e8aa99-...`）；桌面端在线领单并真机执行 run `148b4e81-21d3-4e8c-81a8-1a1e7d206273`（`stage=metrics`、`status=succeeded`、`coverage.metrics=complete`）；产生新观测 `6e13da46-b1fd-4c42-a513-4250203ebbf2`，7 项值与平台列表一致；操作最终 `succeeded/complete`、`metrics_observed=1`、`pending_confirmation=1`。随后确认采用该观测成功。
5. **到期/近期待刷新 `metrics_refresh`（due_and_recent）**：真实 Electron 桌面端账号设置页点击「刷新作品指标」，创建操作 `b492e3e1-3cc1-4eac-966a-419cb5d8e2ac`（`requested_mode=due_and_recent`、`effective_mode=due_and_recent`、`target_scope=due_and_recent`、`target_count=1`）；桌面端领单执行 run `ebf2d326-b0d4-4fd7-bfb0-cd26f254040a`（`stage=metrics`、`status=succeeded`、`coverage.metrics=complete`）；产生新观测 `9e477262-07e3-4763-b940-7a4fc05bb00d`（7 项值一致）；操作最终 `succeeded/complete`、`metrics_observed=1`、`pending_confirmation=1`。随后确认采用该观测成功。
6. **本地测试库时间窗口调整披露**：为在本地隔离测试库复核每日 3 次 run 预算，把已结束的历史 `account_sync` run 与新一轮已结束的 profile/catalog/content run 的 `created_at` 前移 1 天释放配额，并按现有调度续跑 `waiting_budget` 操作；为模拟 6 小时到期窗口，把当时 3 条视频号观测的 `created_at` 前移 7 小时使 `due_and_recent` 真实命中 1 篇。**仅调整本地测试库时间戳，不修改代码中的每日 3 次预算、15 分钟手动冷却、6 小时到期窗口**；代码中 `platform_metrics_refresh.wechat_channels.enabled` 默认仍为 `false`，仅本地测试库打开验收。

## 人工发表后首次指标回读（2026-12-26 17:24–17:31）

1. **人工发表**：账号本人在视频号助手草稿箱找到 2026-12-26 15:17、青绿色 3:4 封面的 TP-Q03 验收草稿并手动点击「发表」；`published_at=2026-12-26T09:24:53Z`（北京时间 17:24:53）。OPS 侧全程未点击「发表」按钮，原只存草稿/人工交接红线不变。
2. **真实桌面 `account_sync`**：通过真实 Electron 桌面端 intent 发起操作 `b5f98029-d458-4500-a33c-5e81106f07f8`（`requested_mode=incremental`、`effective_mode=incremental`），最终 `status=succeeded`、`stage=complete`；四阶段 run 均 `succeeded`：`profile` `596c759b-9bc6-4fb3-8603-ceeed32c7bd9`、`catalog` `150008ab-4df4-4652-86d4-2a554590e677`、`content` `01ba9274-36da-4c66-ac28-7e266e79d4a5`、`metrics` `3af96c03-fc27-4d36-a1dd-6528ff2ab2cc`。coverage：`profile=complete`、`catalog=complete(total_count=2, partition=published)`、`content=complete(capability_state=supported)`、`metrics=complete`；counters：`discovered=2, created=1, changed=2, content_received=1, metrics_observed=2, pending_confirmation=2, failed=0`。
3. **新作品镜像与正文**：`platform_work_mirror` 新增 `5d9fec94-f0de-4616-ba93-adecf737cb8d`（外部编号后缀 `DA`，`remote_content_type=wechat_channels_video`、`remote_status=published`、`title=视频描述`、`content_state=complete`、`initial_metrics_state=complete`）；`body_text` 完整包含 3 段验收描述与 `#视频号 #真机验收`，`field_coverage.title/body_text=present`，平台未提供字段保持 `unknown`。
4. **首次指标回读与确认采用**：catalog 阶段内联产生观测 `0f4d9996-61c0-4362-9b89-bbb1f8416a06`（指向新镜像 `5d9fec94...`），真实读到 7 项：`view_times=5(times,exact)`、`like_count=0(count,exact)`、`comment_count=0(count,exact)`、`share_times=0(times,exact)`、`favorite_count=0(count,exact)`、`finish_rate=0(unknown,rounded)`、`avg_play_time_sec=2(unknown,rounded)`；初始 `quality_state=needs_confirmation`、`match_state=unmatched`。经真实桌面登录态确认采用后为 `quality_state=valid`、`match_state=unmatched`；审计 `367ea0a0-05fc-4f5f-ba36-1497735227ad` 记录 `projected_to=platform_work_mirror`；`metric_snapshot` 0 行。同一轮对既有作品（后缀 `Fg2oBw`）的新观测 `8a6491c2-6e6f-4d6a-abdc-6d018d8b0f98`（`view_times=475`）也确认采用为 `valid`，审计 `92707962-de52-419b-a623-b785ddfd3ddf`、`projected_to=platform_work_mirror`、`metric_snapshot` 0 行。
5. **本地测试库时间戳披露**：本轮同样仅在本地隔离测试库把已结束 run 的 `created_at` 前移 1 天释放每日 3 次 run 配额，并按现有调度续跑 `waiting_budget` 操作完成 metrics 阶段；未修改代码中的预算、冷却或到期阈值。

## 真机校准与修复摘要

- 视频号助手微前端把真实编辑器 DOM 放在同源 iframe（`/micro/content/post/create` 等）；此前直接在该 iframe 的 isolated world 执行会读到空文档，已改为通过主 frame 的 `Runtime.evaluate` 进入同源 iframe 主世界（`contentWindow.eval`）执行，且**不开启任何页面可感知的 CDP 域**（遵守 `isolation.test.cjs` B-04.4）。
- 视频号发布页同源 iframe 入口、隐藏文件 input 锚点、视频转码完成判定、封面弹窗 2.5s 解码等待与比例校验、保存草稿滚动与回读全部按真机行为校准。
- 服务端 `checks.go` 增加 `wechat_channels` 格式检查（短标题 6–16 字、视频描述非空 ≤1000 字、成片视频 / 3:4 竖版封面 / 16:9 横版封面登记且规格预检通过）；`platform_account_sync.go` 为 `toutiao/bilibili/wechat_channels` 补通用能力键映射（`catalog/content/metrics`）。
- 桌面登录身份能力为视频号补充真实的 `adapterVersion=channels-1`、`mappingVersion=1` 与目录/指标可读性实测探针（`catalog/metrics=supported`）；v2 claim 内置适配器版本表补充 `wechat_channels`，修复此前 `mapping_version` 不匹配导致 `account_sync` run 永远领不到的问题。
- 视频号 `account_sync` v2 支持 `wechat_channels`：identity（`wechat_channels_finder:` 外部键）/ profile（`account_snapshot`）/ catalog（`wechat_channels_video|image`，仅 `published`，canonical URL 仅允许 `channels.weixin.qq.com` 或 `weixin.qq.com` 且排除列表页，否则 null）/ content（`post_list` 完整 `objectDesc.description` → `body_text`）/ metrics（`wechat_channels_browser`）阶段与失败映射；真机 `post_list` 实测已发布列表项返回数字 `status=1`，已映射为 `published`。
- 视频号指标字段按真机 `post_list` 校准：`readCount→view_times`、`forwardCount→share_times`、`favCount→favorite_count`、`fullPlayRate(0..1)→finish_rate(百分数，rounded)`、`avgPlayTimeSec→avg_play_time_sec(rounded)`；移除 `favCount` 冒充 `likes` 的回退，缺失字段不写 0。
- 视频号能力探针新增 `content` 判定：仅当真实读到 `work.body_text` 非空才置 `supported`，未观测保持 `unknown`；v2 采集链路补 `content` 阶段（逐篇冻结 `targets.mirrors`，有发布正文→complete，空描述→unsupported `empty_body`，未找到作品→failed `read_failed`）。
- 服务端 `metric_projection.go` 注册 `wechat_channels` 作品范围 7 字段映射（全部 `ProjectsTo` 为空、不写 `metric_snapshot`）；镜像优先平台确认采用时要求 `platform_work_id` 非空、`match_state='unmatched'`，经映射校验后置 `quality_state=valid`、同 mirror/external 旧 `needs_confirmation` 观测标 `superseded`，审计记录 `projected_to="platform_work_mirror"`。
- 服务端 `platform_metrics_refresh.go` / `platform_sync_operations.go` 允许无本地作品绑定列的镜像优先平台以 `platform_work_ids` 定位镜像作品；传本地 `work_ids` 仍返回 403 `platform_metrics_refresh_disabled`；到期/近期目标统计按镜像作品 30 天内已发布、6 小时冷却口径。
- 渲染器 `pages/platform-works.tsx` 移除视频号/B站指标刷新首期硬禁用，改由 `metrics_refresh_platforms` 策略开关决定（绑定/转本地草稿仍保持禁用）；测试同步更新。

## 诚实边界与未覆盖项

1. **平台仅单 3:4 封面入口**：视频号创作页只有「个人主页和分享卡片(3:4)」一个封面入口，无独立 16:9 横版封面上传控件；发布 manifest 的双封面校验通过，但平台只上传 3:4 `cover_portrait`（分享卡片预览复用），不能宣称分别上传了 16:9 封面。
2. **首轮 `account_sync` `partial` 已被补齐**：首轮记录中 `content=unknown` 是历史状态；补齐后连接 `content` 能力已更新为 `supported`，新一轮 `account_sync` 为 `succeeded`，四阶段覆盖全部 `complete`（旧记录保留在 `account-sync-result.json` 以保持验收可追溯）。
3. **`content` / 指标采集已补齐但仍有字段边界**：`content` 已能从 `post_list` 读取完整视频描述并写入镜像 `body_text`；summary/tags/topics/cover_ref/media_refs/body_structure 等接口未提供字段保持 `unknown`，不补造。指标已覆盖 7 项真实字段，缺失字段仍不写 0。
4. **`metrics_refresh` 已真机验证**：单作品 explicit 与到期/近期 due_and_recent 两条路径均通过真实桌面 UI 触发、桌面在线跑通并产生新观测；镜像优先口径下确认采用只置观测 `quality_state=valid`、不写 `metric_snapshot`，视频号首期仍未建立本地作品绑定列。
5. **人工发表后首次指标回读已补齐**：TP-Q03 草稿已由账号本人于 2026-12-26 17:24:53（北京时间）在视频号助手手动发表；真实桌面 `account_sync`（`b5f98029...`）随后发现新作品镜像 `5d9fec94...` 并完成首次 7 项指标回读与确认采用。OPS 仍从未点击「发表」，不代发红线保持不变。
6. **执行时间与清理**：首轮验收前曾有一次被取消的 `account_sync` 旧操作（因 adapter 版本缺失未领到 run，已清理该次测试 run）；补齐轮与人工发表回读轮为在本地隔离测试库复核每日 3 次预算、6 小时到期窗口，对已结束 run / 已有观测的 `created_at` 做了向前偏移（详见 `channels-completion-result.json` 的 `local_test_db_time_window_adjustments`），未修改生产代码阈值；`platform_metrics_refresh.wechat_channels.enabled` 代码默认仍为 `false`，仅本地测试库打开验收。
7. **frame-context 重构后的最终代码复核**：发布任务 `66299fdb...` 的成功记录产生于原 iframe 主世界实现（曾开启运行时域，违反 B-04.4）；随后按隔离红线重构为 `contentWindow.eval` 包装方案，并已用真机视频号编辑器重新验证同源 iframe 表达式求值、隐藏 file input 标记、DOM 对象句柄返回与 `DOM.setFileInputFiles` 设置文件（诊断验证未点击保存/发表），同时通过桌面全量单测 1192 项（7 skip、0 fail）。未重新生成第二条草稿以避免额外污染账号草稿箱。

## 验证命令与结果

- 服务端定向测试：`cd server && go test ./internal/app -run 'TestWechatChannelsMetricMappingAndMirrorConfirm|TestWechatChannelsMetricsRefreshTargetsMirrorOnly|TestPlatformSyncCapabilityStateMapsPerPlatformKey|TestMetricPrecision|TestMetricObservationPending|TestMetricProjection|TestMetricUnitProjection|TestMetricShareUnit|TestTPChecksVideoChannels' -count=1` → PASS（8.5s）。
- 服务端编译：`cd server && go build ./...` → 通过。
- 桌面全量单测：`cd desktop && node --test test/*.test.cjs` → 1192 pass / 7 skip / 0 fail（共 1199）。
- 渲染器全量单测：`cd renderer && pnpm test:unit` → 570 pass / 0 fail。
- 真机证据：`workspace/tpq03-run.log`（最终发布任务）、`workspace/tpq03-account-sync.log` / `workspace/tpq03-probe-caps.log` / `workspace/tpq03-verify-caps.log`（账号同步、真实登录能力探针与核验，最新一轮人工发表后账号同步日志在同文件，操作 `b5f98029...`）、`workspace/tpq03-eco-sync.log`（生态绑定）；补齐轮真机脚本 `workspace/tpq03-metrics-refresh-ui.cjs`（作品详情页 explicit 刷新）、`workspace/tpq03-wait-metrics-refresh.cjs`（单作品刷新执行等待）、`workspace/tpq03-metrics-refresh-due.cjs`（账号设置页 due_and_recent 刷新）、`workspace/tpq03-confirm-observation.cjs`（观测确认采用）、`workspace/tpq03-account-sync.cjs`（真实桌面账号同步）、`workspace/tpq03-watch-op.cjs`（等待续跑操作完成），结构化结果见 `channels-completion-result.json`。