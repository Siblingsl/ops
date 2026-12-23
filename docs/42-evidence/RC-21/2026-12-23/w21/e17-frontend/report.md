# W21 E-17 前端 owner 角色入口清理与守卫 — 本地报告

- 日期：2026-12-23（Asia/Shanghai）
- 任务：W21 切片 E-17，清理前端成员编辑 / 邀请角色入口中的 owner 直设可选项，保留转让入口与 owner 只读展示，并补前端守卫测试。
- 范围裁决：只做本地；未碰 A-02 / B-15 / B-05 与外部阻塞项；未改 `shared/`、`docs/04/06/08/09/46`、`.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`renderer/pages/agent/*`、`renderer/styles.css`、`renderer/styles/desktop-creative.css`。
- 提交状态：**未 commit / 未 push**；改动与证据留在工作树，由 Organizer 复核提交。

## 1. 背景与核对依据

W20 后端已收紧：`patchMember` 拒绝 `role=owner`、邀请仅 editor/viewer、存量 owner 邀请码消费拒绝、智能体工具枚举不含 owner。W20 报告 §4 剩余项 2 指出：前端 `renderer/pages/settings/Members.tsx` 成员行角色下拉仍含 `<option value="owner">所有者</option>`，选中会 422；邀请弹窗本身已是 editor/viewer。

本轮核对：

| # | 核对点 | 证据 | 判定 |
| --- | --- | --- | --- |
| 1 | 成员编辑下拉是否提供 owner 可选项 | `Members.tsx` 成员行 Select（非自身成员分支）原含 owner 选项；本次移除 | 已修复 |
| 2 | 邀请角色下拉是否提供 owner 可选项 | 邀请 Select（`inviteRole` 状态）仅 editor/viewer；状态类型 `'editor' \| 'viewer'`，提交载荷不含 owner | 原本即合规，守卫锁定 |
| 3 | 转让入口是否保留 | `/workspaces/current/transfer` POST 调用、「转让」按钮与转让确认弹窗保留 | 保留 |
| 4 | owner 只读展示是否保留 | `ROLE_LABEL` 仍含 `owner: '所有者'`；成员 badge / 邀请码 badge 仍按 `ROLE_LABEL[m.role]` 渲染；owner 头像底色区分保留 | 保留 |
| 5 | 其他组件是否存在 owner 直设 / 直邀入口 | 全量扫描 `pages/`、`layout/`、`components/`、`lib/`（排除受保护目录与产物目录），除成员/邀请流程外未发现 `<option value="owner">`；`DataTools.tsx` 中 `role: 'owner'` 仅为目录展示文案，非角色直设入口；`Admin.tsx` 的下拉为调度范围选择，无工作区 owner 选项 | 无需额外修正 |

类型契约：`WorkspaceRole = 'owner' | 'editor' | 'viewer'` 定义在 `shared/types.ts:926`，本轮不改 `shared/`；类型仍需保留 owner 以支撑只读展示。

## 2. 改动文件

| 文件 | 改动 |
| --- | --- |
| `renderer/pages/settings/Members.tsx` | 成员编辑 Select 移除 `<option value="owner">所有者</option>`；onChange 角色类型由 `WorkspaceRole` 收窄为 `'editor' \| 'viewer'`，并加注释说明所有者只能经转让流程变更；转让按钮、转让确认弹窗、owner 角色 badge 展示与头像底色区分均保留 |
| `renderer/tests/w21-e17-member-role-guards.test.mjs` | 新增守卫测试（5 例）：成员下拉不含 owner 选项；邀请下拉不含 owner 选项且状态类型收窄；转让入口保留；owner 只读展示保留；全源码扫描不存在其他 owner 直设下拉选项 |

未改动：`shared/`、后端 Go 代码、e2e 规格、受保护未提交文件。

## 3. 验证证据

运行口径：仓库根 `F:\code\project\OPS`，渲染器目录 `renderer/`（测试 `process.cwd()` 为 `renderer/`）。

| # | 命令 | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| 1 | `node --test tests/w21-e17-member-role-guards.test.mjs`（定向） | 0 | 5/5 PASS，0 FAIL | `logs/w21-e17-test-unit.log`（同文件全量日志含本节定向 5 例） |
| 2 | `pnpm typecheck`（`tsc -b --noEmit`） | 0 | 无类型错误 | `logs/w21-e17-typecheck.log` |
| 3 | `pnpm test:unit`（`node --test tests/*.test.mjs` 全量） | 0 | **534 tests / 534 pass / 0 fail**；E-17 新增 5 例（编号 530–534）全部 PASS | `logs/w21-e17-test-unit.log` |

未跑 Go 测试（本轮无后端改动；如后续跑 `ops_test` 须按目录锁串行：`$lock="$env:TEMP\ops-w21-app-test.lock"`，`while(Test-Path $lock){Start-Sleep 5}`，`New-Item -ItemType Directory $lock`，`try { ... } finally { Remove-Item $lock -Recurse -Force }`）。

## 4. 剩余项与风险

1. **DB 层 CHECK 未收紧**（沿用 W20 剩余风险 1）：`workspace_member.role` / `workspace_invite.role` 的 CHECK 仍允许 `owner`。本轮只在前端入口对齐；后端 API / 工具目录 / 邀请消费守卫已在 W20 闭环。收紧 CHECK 属迁移变更，须先排查存量数据再立迁移，本轮不做。
2. **既有历史 owner 邀请行**：W20 已在 `consumeInvite` 加消费端守卫（非 editor/viewer 返回 422）；本地库未发现此类历史行，生产是否存在需部署前审计。
3. **未覆盖链路**：真实多人协作、真实平台账号 / 凭证、SMTP 真实投递未验证（本地 mock）；桌面 Electron 主进程无此调用面，未复核真实窗口 UI。e2e `agent-routines.spec.ts` 成员下拉只选择 viewer/editor，与本次口径一致，未发现断言旧 owner 选项的用例。
4. **类型收窄边界**：成员 Select 的 `value={m.role}` 理论上可为 owner（仅自身分支才渲染 badge 分支；单 owner 工作区非自身成员不可能是 owner），未额外加兜底；后端 422 通道仍是最后防线。

## 5. 建议回写文档（交 Organizer 统一处理，本轮未改）

- `docs/04` FR-M1-06 / FR-M1-11：注明邀请角色仅 editor / viewer；成员角色补丁不可置 owner，所有者变更唯一路径为转让所有者。
- `docs/06`：接口清单 `PATCH /workspaces/current/members/{userId}` 补充「不可置 owner」；`POST /workspaces/current/invites` 角色取值注明 editor / viewer；如后续收紧 DB CHECK，同步表结构说明。
- `docs/90`：登记本次前端守卫收紧（建议决策号由主窗口发号），说明 owner 授予仅经 transfer 端点；历史 owner 邀请行排查与 CHECK 收紧列为后续迁移项。
- `docs/08`：补本次定向回归记录（前端守卫 5 例 + 全量 534/534 PASS）。
- `docs/46`：W21 实施规划中 E-17 前端条目可标记为本地切片完成；后端守卫以 W20 记录为准。

## 6. 合规核对

- 未 commit / 未 push；工作树生产改动仅 `renderer/pages/settings/Members.tsx`，新增测试文件 1 个；
- 未修改 `shared/`、`docs/46`、受保护未提交文件与既有设计文档；
- 未删除 / 跳过 / 放宽 HC-01～HC-31 或任何既有测试；
- 未写真实密钥；未新增批量执行工具、批量确认接口或外部平台写入；
- 未删除既有协作 / 审计 / 草稿闭环成果代码。
