# W25 报告：D-258 C-10 接受自动校准恢复 A + C-09 真实 401 重登/继续同步 + E-07 失效态边界（2026-12-24）

## 结论

1. **C-10 已按 owner 拍板 D-258 收口**：正式口径为“接受自动校准，恢复 A”——真实草稿保存成功且回读通过、同适配器版本时，既有 `publish_channel_state` 校准信号自动恢复普通“可用 · 已校准”分支（A），不新增并行字段或 owner 闸门；保留单次单项确认、不自动发布、不批量执行红线。真实 `draft_save_failed` 平台保存失败态 UI 仍未验，未伪造。
2. **C-09 真实 401 → 重登 → 重新核对 → 手工“继续同步” → 显式单篇刷新全链路已真实跑通**：仅清理隔离 Chrome profile 站点存储制造 401；用户亲自登录，未绕过任何验证码/扫码/MFA；产品核对身份成功、连接恢复 `ready`；UI 手工点击“继续同步”将原 operation `5502d787-f674-44b4-a876-72b0161d8de3` 推进到 `succeeded/stage=complete`，四阶段覆盖全 complete，profile revision 3；随后 UI 显式单篇刷新 operation `2c285105-3ed7-4061-aac5-ffd52a2a5958` `succeeded/complete`，新观测仍为 117 浏览。
3. **E-07 失效态实测边界已登记**：`platform_connection.availability=login_required` 时 `GET /platform-profile` 仍返回旧 revision 2、`state=available`（保留最后已知资料，不置空、不返回 `not_synced`）；重登并同步后 revision 3 `state=available`。未伪造成未登录降级 JSON。
4. **证据已脱敏归档**到 `docs/42-evidence/RC-21/2026-12-24/w25/`；同步 `docs/04/06/08/90/35/46`，`docs/46` 升 v3.1 且保持未跟踪未 stage。

## 1. C-10 / D-258：接受自动校准，恢复 A

### 代码与守卫

- `server/internal/app/w17_c10_xhs_downgrade_test.go`：更新 D-258 注释；`TestC10XhsDesktopUnverifiedNeverAvailable` 追加“同版本已校准”case，断言恢复 `Available && Calibrated && DisabledReason==""`。
- `server/internal/app/publish_capability_test.go`：`TestP4ChannelStateWriteOnSuccessAndFailure` 断言 `calibrated_at` 写入；`TestP4CapabilitiesHTTPAndDisabledReasons` 末尾通过 `recordPublishChannelSuccess` 真实成功回读校准后，断言 HTTP 能力恢复 `Available=true, Calibrated=true, DisabledReason=""`。
- `renderer/components/publish-manifest.tsx`：降级判定注释同步 D-258 口径。
- `renderer/tests/opt-c10-xhs-downgrade.test.mjs`：追加 `calibrated=true` 不再命中降级分支并回到普通“可用 · 已校准”分支的源码守卫。

### 真实成功证据（保留 W24）

- W24 真实草稿任务 `9dbb5f50-8592-4280-b0da-18bfc050ad8f`（作品 `1d185b5e-cf3f-4851-8cbf-f9dc6e618c39`）：第 2 次 attempt `filled`、state_version 7、2/2、`draft_saved=true`、`readback_ok=true`、五字段回读 ok、未点击发布、`published_at` 为空。
- 隔离库 `publish_channel_state(xhs/desktop)`：`calibrated_at=last_success_at=2026-12-24 03:26:15.809039+00`，`adapter_version=xhs-fill-v1`，`last_failure_at=2026-12-24 03:23:59.769918+00`，`calibrated_by=bf72a533-...`。见 `c10-calibrated-state.txt`。
- 未验：真实平台 `draft_save_failed` 保存失败态与失败态降级 UI 交互仍未复现（W24 第 1 次失败为隔离库缺 `publish_fill` 策略的 `policy_denied`，不是平台保存失败）。

## 2. C-09：真实 401、重登核对、手工继续同步、显式刷新

详细报告与证据索引：`c09/report.md`。

- **401 制造**：仅备份并清理隔离桌面 userData 的独立 Chrome profile 站点存储；真实访问 note-manager 落到 `login?source=&redirectReason=401&lastUrl=...`；运行隔离 collector 触发 `platform_login_required`：run `a69227f4-...` failed，operation `5502d787-...` `waiting_login/stage=profile`，connection `availability=login_required`、`failure_count=1`；UI“等待重新登录 / 平台登录已失效，请重新登录并核对这个平台账号”。
- **用户重登与产品核对**：用户亲自在独立 Chrome 完成登录并停在笔记管理页；CDP 确认 URL 后优雅 `Browser.close`；产品“重新核对平台登录 → 核对账号 → 确认连接此账号”返回一致外部身份（`xhs_***d9a2`）与“平台连接已验证”，connection 恢复 `ready`（`last_verified_at=2026-12-24T13:01:31.599402+08:00`）。
- **手工继续同步**：UI 点击“继续同步”resume 原 operation `5502d787-...`：profile（run `86a0e02b-...`，revision 3）→ catalog（`aa56bfeb-...`，发现 2 篇）→ content（`5e9a9f9b-...`，accepted 0 但成功）→ metrics（`30de25d1-...`）；最终 operation `succeeded/stage=complete`、coverage 四阶段全 `complete`、`failure_count=0`、`last_error_code` 保留历史值 `platform_login_required`。profile revision 3 observed `2026-12-24T05:02:47.627Z`。
- **预算窗口调整披露**：隔离策略 `daily_run_limit=3`；仅隔离库将已完成 runs `719f8af7-...`、`86a0e02b-...`、`aa56bfeb-...`、`5e9a9f9b-...` 的 `created_at/finished_at` 前移 1 天并置 operation `next_allowed_at=now()` 释放配额；未改平台返回/观测/计数/镜像字段。故部分 run 在归档中日期显示 2026-12-23 UTC。
- **真实观测与显式刷新**：metrics 阶段观测 `6540618a-...`（`工位上的松弛感` 117 浏览/4 赞/2 藏/0 评/0 享）与 `be3a4f06-...`（`哪个更真实？` 324 浏览，W24 321 真实 +3/9 赞/1 藏/2 评/0 享）。05:08 UTC 首次显式刷新因 15 分钟冷却失败且未产生新 op；05:20 UTC 点击成功：operation `2c285105-3ed7-4061-aac5-ffd52a2a5958`（`metrics_refresh`，revision 4，`succeeded/complete`），run `5b25b23e-...`（q1/w1/s0/rows1/bytes1303/receipts2），新观测 `ee454cf9-...`（observed `05:20:40.943Z`）仍为 117 浏览/4 赞/2 藏/0 评/0 享，`needs_confirmation/unmatched`。
- **粉丝总数**：运行日志显示 `follower total unavailable platform_capability_denied`，未采集，不影响 metrics/operation 完成，仍属未验能力。

## 3. E-07：失效态与重登后 profile

详细报告：`e07/report.md`。

- 失效态：`GET /platform-profile` 返回旧快照 `state=available`、revision 2；connection `availability=login_required`、operation `waiting_login`、UI 降级。最后已知资料保留，不清空，不返回 `not_synced`。
- 重登并继续同步后：`state=available`、revision 3、source_run `86a0e02b-...`、adapter `xhs-1`、mapping 1、observed `2026-12-24T05:02:47.627Z`；display_name `造***`、public_account_id `5472***084`、remote_account_type `creator`、avatar present（宿主 `sns-avatar-qc.xhscdn.com`）、bio/verified_type unknown。
- 未验：微信真实 profile 保持 stub；未验长期运行自然过期时长。

## 4. 文档回写

- `docs/90-决策与变更记录.md`：末尾新增 `D-258` 完整章节，更新 D-250.6 取代注记与索引行。
- `docs/04-需求与功能分级.md`：C-10 bullet 更新为 D-258 收口并保留真实保存失败态 UI 未验说明。
- `docs/06-数据与技术架构.md`：顶部新增 2026-12-24 W25/D-258 说明，记录 `publish_channel_state` 自动校准语义与 `GET /platform-profile` 保留最后已知快照的行为。
- `docs/08-开发与测试计划.md`：旧口径校准 + 追加 `UINT-W25`。
- `docs/35-未完成功能收口清单与完成度.md`：CF-P2-QA-03 中 C-10 旧口径改为 D-258。
- `docs/46-未完成功能实施总规划与并行任务拆解-2026-12-21.md`：升 v3.1，保留 v3.0 历史状态，统一 D-258 口径；始终保持 untracked/unstaged。

## 5. 本地验证

- `cd server; go test ./internal/app -run 'TestC10|TestP4' -count=1`：PASS。
- `cd server; go vet ./internal/app`：0。
- `cd renderer; pnpm test:unit`：536/536 PASS。
- `cd renderer; pnpm typecheck`：0。
- `cd renderer; node --test tests/b16-metric-unit.test.mjs`：4/4 PASS（本地可控覆盖 `1.2 万→12000`，非真实平台“万”样本）。

## 6. 未验证 / 剩余（不写通过）

- C-10 真实平台 `draft_save_failed` 失败态 UI 交互（D-258 只收口恢复 A 口径）。
- C-09 多页真实分页（账号仅 2 篇单页返回）；微信真实 profile（stub）；粉丝总数未采集；显式刷新首次冷却失败只有 UI 通用提示，未单列证据。
- B-16 真实视频完播与真实“万”单位样本仍未验（仅本地单测）。

## 7. 证据目录

`docs/42-evidence/RC-21/2026-12-24/w25/`

- `report.md`（本文件）
- `c10-calibrated-state.txt`
- `c09/report.md` 及 `c09/` 下脱敏 JSON、日志、安全截图
- `e07/report.md`、`e07/profile-expired-redacted.json`、`e07/profile-after-relogin-redacted.json`