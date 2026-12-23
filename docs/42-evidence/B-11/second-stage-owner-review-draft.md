# B-11 第二阶段（批量确认授权模型）红线 / 守卫修订草案 — 供 owner 审阅

- 状态：**已批准（D-250，2026-12-23 owner 一次性确认 O15）并已在 W17 落地最小只读实现（`7ab55e75`；见 `docs/90` D-250.15）**。8 问结论见 §7 表；红线文本与授权模型边界已按 D-250.15 落 `AGENTS.md`、`docs/04/05/06/16/23/46` 回链。W17 交付：迁移 `00158_agent_batch_grant.sql`、三条 grant 路由、`agent_batch_grant` 默认关（合计 30 项 / 13 开 / 17 关）、替代守卫 `agent_grants_guard_test.go` 11 例；旧 HC-01～31 保留零改动。**W18（`e416015b`）**：真实只读业务链路已接线（本地库 `work JOIN platform_account` 只读摘要；404 `grant_item_not_found` / 409 `grant_manifest_mismatch` 落 failed 审计）与前端逐项入口落地（逐项勾选无全选、逐项执行/重试/撤销、token 内存一次性展示）；建议生成/汇总等其余只读子动作未接线；写入类 / 批量草稿入库 / 外部发布不开放。
- 依据：`docs/46 §4 U00-04`（D-237 分两阶段）与 `docs/46 §6.2 B-11`（UB-11-1～UB-11-5）。
- 当前仍生效的红线：D-117（逐张执行）、D-237 第一阶段（定时任务不得执行外部写入）、`AGENTS.md` 红线、HC-01～HC-31 与 `TestDeviceHardForbidden` 等守卫。**本地已交付 ≠ 外部已验证**：B-11 最小只读后端与替代守卫已随 W17 落地；W18 真实只读业务查询链路与前端入口已落地；外部发布仍未做，真实业务旅程未验。

---

## 1. 现状红线与守卫（审阅基线）

| 位置 | 现行约束 |
| --- | --- |
| `AGENTS.md` 红线 | 不添加「全部起草」「全部确认」「全部入库」按钮或接口；智能体不添加「全部执行」或批量执行卡片按钮或接口，写入只能由用户逐张执行（D-117）。定时任务不得执行外部写入（D-237 第一阶段）。 |
| `docs/04 §8.2`（约 line 678） | 智能体「全部执行」、自动执行写入、后台常驻归入不做项，D-237 两阶段口径。 |
| `docs/05 UX-02`（约 line 34 / 516） | 人工确认点看得见、绕不过；不提供「跳过」「全部确认」「全部执行」。 |
| `docs/06`（约 line 237） | 定时 / 例行任务只读 + 待确认卡片 / 草稿；阶段 2 须先修订红线与 HC 守卫并新增替代守卫。 |
| `docs/16`（约 line 77 / 1585） | 不做后台常驻；D-237 阶段 1 有限增量；`/agent/routines` 独立资源，保留 HC-05 禁用路由名与单作品推送断言。 |
| D-237（`docs/90`） | 阶段 2 目标模型：「用户显式勾选清单 + 一次性授权（可撤销）+ 逐项审计」；保留并新增替代守卫；先只读 / 草稿类批量，写入类分批放开，**外部发布永不允许无人值守**。 |

现行守卫测试（均在 `server/internal/app/`，**不得删除、跳过或放宽**）：

- `hc_test.go`：`TestHC01_SuggestTopicsDoesNotWritePool`、`TestHC04_PushAndPackRequireConfirmedChecks`、`TestHC05_PushIsSingleWorkOnly`、`TestHC06_NoPublishOrMassSendAPIs`、`TestHC16_PlannedDateNeverPublishes`、`TestHC22V4SingleObjectActions`、`TestHC18_FixSuggestIsPerItem`。
- `agent_hc_test.go`：`TestHC26_WriteToolsProposeCardsOnly`（写工具只出 pending 卡片）、`TestHC27_ExecuteGuardsAndRoutes`（执行接口只接受单卡、`/agent/actions` 仅两条路由、并发 / 门槛 / 二次确认 409）、`TestHC29_Provenance`、`TestHC30_Secrets`。
- `agent_hc31_test.go` / `agent_computer_commands_action_test.go`：`TestHC31ViewerToolDefinitionsAreReadOnly`、`TestHC31OwnerCannotAccessMemberAgentRecords`、`TestHC31ComputerViewerToolDefinitionsAreReadOnly`。
- `agent_catalog_test.go`：`TestHC28_AgentToolCatalog`、`TestHC28_NoPublishBatchOrBlacklistedPaths`、`TestHC28_RouteClassificationComplete`。
- B-10 阶段 1 已落地：`agent_routine_guard_test.go`（含 `TestAgentRoutineNoExternalWrite`）、`agent_routine_tools.go` 白名单只读、写工具与外部写入硬拒绝并审计 `tool_denied`；迁移 `00155_agent_routine.sql`；flag `agent_routines` 默认关。

---

## 2. 拟议红线文本修订（逐条待 owner 勾选同意）

> 目标：把「没有任何批量」改为「**没有隐式批量；只有绑定用户显式勾选清单的一次性授权批量，且仅限非外部写入动作**」。以下为拟写入 `AGENTS.md` 与 D-117 补注的建议文本，**尚未落盘**。

**拟议 AGENTS.md 红线条款（替换原第一条的后半句）：**

> - 不添加「全部起草」「全部确认」「全部入库」之类不带清单的按钮或接口；不提供「全选当前列表并执行」语义。智能体默认仍只能对单张确认卡逐张执行（D-117）。
> - **例外（D-237 第二阶段，仅在本条经 owner 批准并由 `docs/90` 登记后生效）**：仅当用户**显式勾选有限项清单**（不得包含「全部」语义），并完成**一次性授权**（绑定工作区、授权人、动作类型、清单内容哈希、有效期，可撤销、一次性消费）后，服务端才可对**该清单内的非外部写入动作**（只读 / 草稿类）逐项执行；每项独立校验、独立审计、独立重试，不得扩批。**写入类须 owner 二次批准后分批放开；任何外部平台发布 / 外部写入永不允许无人值守或批量自动执行；定时任务仍不得执行外部写入（D-237 第一阶段保留）。**

**拟议同步修订（同批，由后续 UINT 统一落盘）：**

1. `docs/04 §8.2`：不做项中的「全部执行」改注为「隐式全部执行 / 无授权批量」；引用 D-237 阶段 2 授权模型及边界。
2. `docs/05 UX-02` 与交互条款：允许「勾选清单 → 授权确认弹窗 → 逐项结果」；继续禁止「全部确认」「跳过」「全选执行」按钮与文案。
3. `docs/06`：登记 `agent_batch_grant` 相关表、接口契约、审计字段与错误码。
4. `docs/16`：智能体工具目录仍不新增批量执行工具；批量授权由用户侧清单与授权接口承载，不暴露给模型自主调用。
5. `docs/23`：内置技能不因 B-11 获得批量执行工具。
6. `docs/90`：D-117 补注 + 新决策号（待发号）登记修订。

**明确不改变的边界：**

- 外部平台发布、外部消息发送、外部写入永不允许无人值守，也不允许一次授权后无人复核地连续执行。
- 定时 / 例行任务（B-10）仍只能只读 + 待确认卡片 / 草稿，不能借 B-11 授权模型绕过。
- 不新增「全部执行」「一键执行」「全部确认」类按钮或接口名；新路径不得出现 `batch`/`bulk`/`all`/`publish-all`/`submit-all`/`schedule`/`cron` 等 HC-01/04/05/22/28 禁词（需在替代守卫中重新明确允许的命名，例如资源名 `agent/grants` 与 `agent/grants/{id}/items/{itemId}/apply`，由 owner 确认）。
- 不改变新功能 flag 默认关的口径；B-11 必须位于默认关的独立 flag（如 `agent_batch_grant`，待发号登记）之后。

---

## 3. 拟议授权模型（UB-11-1，草案）

**表 `agent_batch_grant`（迁移号待批准后由主窗口发号，不预占）：**

| 列 | 语义 |
| --- | --- |
| `id` | 授权 ID |
| `workspace_id` / `user_id` | 绑定工作区与授权人（跨工作区 / 跨用户一律拒绝） |
| `action_type` | 动作类型白名单（首批仅只读 / 草稿类；写入类须另批） |
| `item_ids uuid[]` / `item_hashes text[]` | 用户勾选的有限项清单及每项状态版本摘要（决定 `manifest_hash`） |
| `manifest_hash` | `SHA-256(workspace_id \| user_id \| action_type \| 排序后的 item_id:item_hash ...)`；清单增删或对象状态变化即失效 |
| `token_hash` | 一次性 token 只存哈希（不落明文、不写日志） |
| `max_items` | 单次授权项数上限（建议值待 owner 定，如 ≤20） |
| `expires_at` | 短 TTL（建议 ≤15 分钟，待 owner 定） |
| `consumed_at` / `revoked_at` | 一次性消费与撤销时间；过期 / 已撤销 / 已消费一律拒绝 |
| `created_by` / `created_at` | 审计 |

**逐项审计表 `agent_batch_grant_item_audit`（或复用既有审计）：** `grant_id`、`workspace_id`、`user_id`、`item_id`、`item_hash`、`action_type`、`status`（succeeded / failed / skipped / denied）、`error_code`、`result_digest`、`attempt`、`created_at`。每项一条，不合并、不省略失败项。

**硬约束：** 不存「全部对象」表达；不允许 `item_ids` 为空或覆盖工作区全量；token 不可从日志 / UI 历史 / 审计中回显明文；授权创建、撤销、消费、逐项结果全部写审计。

---

## 4. 拟议服务端语义（UB-11-2，草案）

- 创建授权：`POST /api/v1/agent/grants`（用户显式勾选的 items；服务端重检权限 / 工作区 / 对象状态并计算 manifest_hash；返回授权信息与一次性 token——仅本次响应展示）。
- 撤销：`POST /api/v1/agent/grants/{id}/revoke`（授权人本人或 owner；撤销后任何未执行项拒绝）。
- 逐项执行：`POST /api/v1/agent/grants/{id}/items/{itemId}/apply`（或等价资源命名，避开禁词；不接受数组批量、不接受「全部」入参）：校验 token、未过期、未撤销、未消费、item 在清单内、item_hash 未变、权限重检通过 → 执行这一项并写审计；**不做「一个请求执行整份清单」的接口**，前端逐项串行调用、逐项展示。
- 重试：仅对同一授权内 `failed` 项、在 TTL 内、清单未变时可单项重试；重试不扩批、不续期。
- 失败隔离：任一项失败不影响其余项；返回明确中文原因与稳定错误码。
- 只读 / 草稿类优先；写入类（状态迁移、外部接口调用）在 UB-11-5 获 owner 二次批准前**不开放**。
- 智能体工具目录：不新增批量执行工具；模型不可自主创建 / 撤销授权；授权只由用户界面发起。

建议错误码（待确认）：`grant_expired`、`grant_revoked`、`grant_consumed`、`grant_manifest_mismatch`、`grant_item_not_in_list`、`grant_cross_workspace`、`grant_action_not_allowed`。

---

## 5. 拟议替代守卫（UB-11-3，仅在红线修订获批并实现时新增；旧 HC 不删不跳）

| 拟新增守卫 | 断言 |
| --- | --- |
| 无授权批量拒绝 | 不存在不要授权即可执行多对象的接口；任何批量语义路径 404/405；空清单或「全部」入参被拒 |
| 过期 / 撤销 / 重放 | 过期、已撤销、已消费 grant 的 apply 一律 409/403，不产生业务写入 |
| 跨工作区 / 跨用户 | 他人 / 他工作区 grant 一律 404/403 |
| 扩批 / 换清单 | 清单增删或 item_hash 变化后 manifest_hash 不匹配即拒；清单外 item 拒绝 |
| 逐项审计 | 每项成功 / 失败 / 拒绝均有独立审计行，失败项可重试且 attempt 递增 |
| 只读 / 草稿边界 | 写入类与外部发布动作在首批白名单外一律 `grant_action_not_allowed`；无外部写入 |
| 禁词与路由扫描 | 新路由与按钮文案不含「全部执行 / 一键执行 / 全选」；资源名经 owner 确认的禁词例外清单 |
| 历史守卫保留 | HC-01～HC-31 与 `TestDeviceHardForbidden` 全部保留；对确需调整的既有 HC（例如 HC-27 的「只接受单个卡片」或 HC-28 路径词扫描）单独提交**修改说明 + 替代断言**，需 owner 逐条签字；旧文件不删除 |

---

## 6. 前端拟议交互（UB-11-4，草案）

- 列表页：用户手动逐项勾选（**无「全选 / 全选当前页」按钮**）→ 点击「为已勾选的 N 项申请授权」。
- 授权弹窗：明示范围（项数、动作类型、每项标题）、有效期倒计时、一次性说明、撤销入口说明；须用户再次确认（非默认聚焦确认）。
- 执行页：按项展示「待执行 / 执行中 / 成功 / 失败 + 原因」，失败项可单项重试；展示「撤销未执行项」。
- 禁止文案：全部执行、一键执行、全部确认、全选执行、批量执行全部。
- E2E：勾选 3 项 → 授权 → 取消不执行；授权 → 撤销后拒绝；过期拒绝；部分失败逐项重试；清单变更后拒绝。

---

## 7. Owner 复核清单（请逐项确认；未确认前均按「未批准」处理）

| # | 决策点 | 可选建议 | owner 结论（D-250.15，2026-12-23） |
| --- | --- | --- | --- |
| 1 | 是否批准第二阶段红线修订文本（第 2 节） | 同意 / 修改后同意 / 不同意（维持现状） | **同意**：按草案 §2 文本落 `AGENTS.md` 与 D-117 补注（例外模型见 §2 拟议条款） |
| 2 | 首批允许批量的动作范围 | 仅只读（查询 / 汇总 / 建议生成）；是否含「草稿类」（如批量生成草稿建议仍逐张入库） | **仅只读动作**（查询 / 汇总 / 建议生成）；**不含**批量草稿入库 / 写入 |
| 3 | 授权 TTL 与单次上限 | 建议 TTL ≤15 分钟、单次 ≤20 项（可调） | **TTL 15 分钟、单次上限 20 项** |
| 4 | 写入类是否放开（UB-11-5） | 建议暂不放开；如放开须二次批准且仍不含外部发布 / 外部写入 | **写入类暂不放开**；如放开须 owner 二次批准，且仍不含外部发布 / 外部写入 |
| 5 | 新资源命名与 HC 禁词例外 | 建议 `agent/grants` + `agent/grants/{id}/items/{itemId}/apply`（不含禁词）；由主窗口发迁移号与决策号 | **同意**：`agent/grants` + `agent/grants/{id}/items/{itemId}/apply`；迁移号 / 决策号由主窗口发号，本轮不预占 |
| 6 | 既有 HC 测试是否需要改写（如 HC-27 / HC-28 与新授权模型冲突处） | 旧文件保留 + 替代守卫 + 单独修改说明，需逐条签字 | **同意**：旧 HC 文件保留 + 新增替代守卫 + 既有 HC 逐条改写说明签字；不删、不跳、不放宽 HC-01～HC-31 |
| 7 | 是否新增默认关 flag | 建议 `agent_batch_grant` 默认关（待主窗口发号登记） | **同意**：新增 `agent_batch_grant` flag，**默认关** |
| 8 | 是否同意「智能体工具目录不新增任何批量执行工具」 | 建议同意 | **同意**：工具目录不新增任何批量执行工具；授权只由用户侧清单与授权接口发起，模型不可自主创建 / 撤销授权 |

> 结论：本草案**已获 owner 批准（D-250，2026-12-23）**。批准 ≠ 已实施：替代守卫、HC 逐条改写说明与签字、`agent_batch_grant`（默认关）落地前，B-11 维持「未开工」，不写迁移、接口、按钮、测试改写；外部发布 / 外部写入永不无人值守或批量自动执行。