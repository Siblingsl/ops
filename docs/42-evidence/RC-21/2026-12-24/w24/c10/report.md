# W24-C-10 小红书自动草稿回填（真实测试账号）

- 验收日期：2026-12-24（Asia/Shanghai）
- 环境：隔离库 `ops_w19_acceptance`（Docker Postgres `ops-dev-postgres-1:5440`，迁移 160）、隔离工作区 `W19隔离验收工作区`（`82f265e3-7aac-40ef-921e-380ae6901420`）、隔离 API `http://127.0.0.1:18079` / 隔离桌面端（userData `%TEMP%\ops_w24_desktop_userdata`）。
- 账号：测试账号 `W24小红书验收账号`（`5dc0fe90-0524-417e-ac80-6950e780acd5`）；使用本机已有小红书 Chrome 登录态，未现场扫码，未记录/输出 cookie、token、密码明文。
- 脱敏口径：真实昵称 `造***`、公开账号 ID `5472***084`、`xhs_user_id:***`、24 位外部作品 ID `***`；头像 URL 仅保留宿主或"存在"。原始未脱敏截图不归档。

## 结论（先看）

1. **本次真实账号上未复现 `draft_save_failed`；实际拿到 1 次真实自动草稿保存成功。** 第 1 次尝试失败在隔离库缺少 `publish_fill` 浏览器任务策略（`policy_denied / policy_missing_or_expired`），不是小红书页面或草稿保存失败；通过真实产品 API 建策略后第 2 次尝试成功。
2. 第 2 次 attempt 结果：`filled`（`state_version=7`，`attempt=2/2`），`draft_saved=true`、`readback_ok=true`，五个回读字段全部 `ok`；**未点击小红书"发布"按钮**，只暂存草稿并回读。
3. **重要发现（需 owner 决定）**：真实填写成功后，既有校准机制自动把 `publish_channel_state(account=xhs, channel=desktop)` 标为 `calibrated`，导致按 D-250.6 应在"未复验前"显示的降级说明块在该账号的 `/works/{id}/pack` 页面消失。D-250.6 要求"复验稳定后是否恢复 A 须再由 owner 拍板"；当前实现等价于"一次真实成功即自动恢复 A（对该账号）"。本次未擅自改代码、未重置校准，提交 owner 明确口径。
4. D-250.6 降级态的 UI 元素（复制标题 / 复制正文（含内联 #话题）/ 打开有序图片文件夹 / 降级原因 / 改为手动 / 跳过 / 独立开关）在**第 1 次失败后的看板文本**中真实出现（见 `attempt1-policy-denied.log`）；但该失败是策略缺失而非平台 `draft_save_failed`，因此"小红书保存失败时的降级 UI"未在真实失败路径上复现。

## 执行过程（真实）

- 夹具（前序建好）：本地作品 `1d185b5e-cf3f-4851-8cbf-f9dc6e618c39`、asset `67b6989d-dbc2-4cd5-aafc-b7511e28e7f4`、manifest `5137e96a-427f-4dc3-89b7-ce33dc9fe2df`（rev2 valid）、publish task `9dbb5f50-8592-4280-b0da-18bfc050ad8f`。
- 通过 API 排队，隔离桌面端自动领取：
  - 11:23:04 `ready → queued`，11:23:53 `queued → filling`。
  - 11:24:05 第 1 次 attempt `failed`：`policy_denied / policy_missing_or_expired`。隔离库当时没有任何 `publish_fill` 策略（新库，不是平台页面失败）。
  - 通过真实产品 API `POST /api/v1/browser-task-policies` 新建策略 `f9e8b83d-444b-4810-8e46-12b34236e731`：account=测试账号、purpose=`publish_fill`、url_patterns=`https://creator.xiaohongshu.com/publish`、allowed_actions=`["fill"]`、TTL 240min。
  - `POST /publish-tasks/{id}/retry` 重排；11:25:55 再次 `filling`；11:26:11 进入 `filled`。
- 第 2 次 attempt evidence：
  - `adapter_version=xhs-fill-v1`，`draft_saved=true`，`draft_saved_at=2026-12-24T03:26:09.066Z`，`readback_ok=true`，`transport=desktop`。
  - 回读：title hash 一致、body len=58 且 hash 一致、tags actual/expected=1 且 first=`验收测试`、cover present 且比例为 0.75、schedule 均为空一致。
  - 回读截图 asset `7c6b6537-da6c-4252-80c8-e7594cad157e`（原始文件未归档），脱敏版见 `real-draft-readback-redacted.jpg`。截图里可见小红书页面上的"暂存离开 / 发布"按钮，executor 只保存草稿后回读，未点"发布"。
- 成功后看板：显示"已填入待你点 1"、"小红书 v7 2/2"、`打开`、`登记已发布`，无"重试"、无 OPS 代发按钮。

## D-250.6 降级口径核对

- 第 1 次失败后的看板文本（`attempt1-policy-denied.log` 的 `BOARD_TEXT`）出现：
  - 失败行仅 `改为手动` / `跳过` / `登记已发布`，无重试；
  - `复制标题` / `复制正文（含内联 #话题）` / `打开有序图片文件夹`；
  - 降级说明："小红书自动草稿回填尚未通过真实账号复验，当前按人工接管处理"（以及保留执行器、复验后再开放的说明）。
- 真实成功后：`publish_channel_state` 写入 `calibrated_at=last_success_at=2026-12-24 03:26:15.809039Z`、`calibrated_by=owner`（操作者用户）、`adapter_version=xhs-fill-v1`、`last_failure_at=03:23:59`（`policy_denied`）。见 `post-fill-calibration.txt`。
- 随后读取 `/works/{id}/pack`：`publish-capability-xhs-downgrade` 节点不存在（`DOWNGRADE_VISIBLE=false`），平台能力文案变为"API / 桌面自动填写 / 手动"，即原有"未复验 · 入口已隐藏"降级块在该账号自动消失。
- **判断**：代码既有行为是"一次真实成功即 calibrated 并打开自动入口"；是否满足 D-250.6 尚需 owner 明确。若坚持"复验稳定后由 owner 拍板再恢复 A"，建议二选一：① 增加 owner 审批闸门后才把降级块切回非降级；或 ② 在 owner 拍板前，验收账号保持/重置为未校准以继续展示降级块。本次未改动，避免擅自改变产品口径。

## 证据文件

- `task-and-events-redacted.json`：任务最终状态、evidence、事件链（脱敏；body/title hash 仅校验值，无正文昵称/ID）。
- `attempt1-policy-denied.log`：第 1 次失败（策略缺失）的看板/日志，含降级 UI 文案。
- `attempt2-filled.log`、`desktop-main-last.log`：第 2 次成功日志。
- `publish-board-filled.png`：成功后看板截图（仅显示测试账号标签 `W24小红书验收账号`，无真实昵称）。
- `real-draft-readback-redacted.jpg`：真实回读截图脱敏版（遮昵称/头像）。
- `post-fill-calibration.txt`：成功后校准状态 DB 记录。

## 未验 / 边界

- `draft_save_failed` 真实失败路径：**未验**（本次实际成功；唯一失败为隔离环境策略缺失 `policy_denied`）。
- 真实保存失败态下的降级 UI 与"复制/打开文件夹"交互：**未验**；仅在策略失败看板文本中观察到相关入口渲染。
- 真实"发布"未点击（按约束）；未绕过任何验证码/MFA。
- 本报告仅覆盖隔离库与测试账号；`publish_channel_state` 校准为测试账号行，不涉及真实生产数据。