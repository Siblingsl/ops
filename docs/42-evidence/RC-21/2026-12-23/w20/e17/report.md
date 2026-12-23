# W20 E-17 权限观察项核对与最小修复 — 本地报告

- 日期：2026-12-23（Asia/Shanghai）
- 任务：W20 切片 E-17，核对 W19 E-17 报告 §4 两项既有观察（`patchMember` 可直接置 owner；邀请码角色历史允许 owner），判定真实缺口 / 设计允许；属真实缺口则做最小修复并补回归测试。
- 范围裁决：只做本地；未碰 A-02 / B-15 / B-05；未改 `shared/`、`docs/04/06/08/90/46`、`.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`renderer/pages/agent/*`、`renderer/styles*`。
- 提交状态：**未 commit / 未 push**；改动与证据留在工作树，由 Organizer 复核提交。基线 HEAD `bedcf3a317f2ce1b3d87f9baa49da0909ac63681`。

## 1. 核对依据

| # | 观察项 | 设计 / 实现证据 | 判定 |
| --- | --- | --- | --- |
| 1 | `patchMember`（`server/internal/app/workspaces.go`）可把成员角色直接置为 `owner`；未走 `ensureNotLastOwner`，也不像 `transferOwnership` 那样把原所有者降级，可出现双活跃所有者并绕过既定转让流程 | ① D-036 权限矩阵把「转让 owner」列为独立能力；② D-039（docs/90:482）定义唯一所有者变更路径：`POST /workspaces/current/transfer` 事务内目标 → owner、当前 → editor，HC-14 守卫，写 `owner_transfer` 审计；③ docs/06:774–775 接口清单：PATCH member = 改角色 / 移出（不能移出或降级唯一 owner）；POST transfer = 转让所有者（自己变为 editor）；④ 前端 `renderer/pages/settings/Members.tsx` 成员行另有独立「转让」按钮走 transfer 端点；⑤ 既有测试无任何 API 路径以 PATCH member 置 owner（测试内 DB 直写 `role='owner'` 不经过该端点） | **真实纵深防御缺口**（非跨租户提权：可调用方本身已是当前 owner）。设计未授权角色补丁直接授予所有者 |
| 2 | 邀请码 `role` 历史上允许 `owner`（迁移 00002 建表 CHECK 含 owner；00004 放宽 CHECK 仍含 owner） | ① D-036 产品规则 §2：邀请码默认角色 editor；② D-038 §1：邀请可指定观察者；两份决策均未授权邀请 owner；③ 前端邀请下拉仅 editor / viewer（`Members.tsx:33,251-254`）；④ 后端 `createInvite` 校验与智能体工具枚举曾放行 owner，属 schema 遗留与实现缺口，非产品规则 | **真实纵深防御缺口**（同源：邀请置 owner 同样绕过转让流程、不降级原所有者） |

补充核对：
- `desktop/src` 无成员 / 邀请角色调用；无种子数据或后台任务创建 owner 角色邀请。
- 智能体工具目录 `workspace__set_member` 原枚举含 owner 且无二次确认，与 `workspace__transfer_owner`（toolX、`SecondConfirm`）口径不一致；`workspace__create_invite` 枚举同样含 owner。
- 既有 HC-01～HC-31 与 W19 E-17 回归未删除、未跳过、未放宽。

## 2. 最小修复（生产代码）

### 2.1 `server/internal/app/workspaces.go`

1. **`patchMember` 拒绝 `owner` 角色**：角色合法性校验后新增守卫，`role == "owner"` 返回 422 `validation_failed`「所有者变更请使用转让所有者」。所有者变更只能走 `transferOwnership`（原子翻转、二次确认、`owner_transfer` 审计）。editor / viewer 既有守卫（`ensureNotLastOwner`、viewer 降权事务与例行任务暂停）保持原样。
2. **`createInvite` 拒绝 `owner` 角色**：邀请角色仅接受 `editor` / `viewer`；其余返回 422 `validation_failed`「邀请角色无效」。空角色仍默认 editor。

### 2.2 `server/internal/app/agent_tools_workspace.go`

- `workspace__create_invite` 的 role 枚举由 `editor/owner/viewer` 收敛为 `editor/viewer`。
- `workspace__set_member` 的 role 枚举由 `owner/editor/viewer` 收敛为 `editor/viewer`；描述改为「修改成员的观察者或编辑者角色，或启用、停用成员。所有者变更请使用转让所有者；移出成员请使用单独的工具。」

### 2.3 新增回归测试 `server/internal/app/w20_e17_role_guard_test.go`

| 用例 | 覆盖点 |
| --- | --- |
| `TestW20E17PatchMemberRejectsOwnerRole` | owner 会话 PATCH 成员 role=owner → 422 `validation_failed`；拒绝后成员角色保持 editor；活跃所有者仍为 1（不产生双 owner） |
| `TestW20E17InviteRejectsOwnerRole` | POST 邀请 role=owner → 422 `validation_failed`；邀请列表中不出现 owner 角色 |
| `TestW20E17ToolCatalogOmitsOwnerRole` | 工具目录 `workspace__create_invite` / `workspace__set_member` 的 role 枚举不含 owner |

## 3. 验证证据

运行口径：目录锁串行（`%TEMP%\ops-w20-app-test.lock`）；独立 GOCACHE（`%TEMP%\go-build-w20-e17`）；`OPS_TEST_ADMIN_URL=postgres://ops:ops_dev_password@127.0.0.1:5440/postgres?sslmode=disable`；`go test ./internal/app/`。

| # | 命令 | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| 1 | `go vet ./internal/app/` | 0 | 无诊断 | （终端输出，未单独落盘） |
| 2 | `go test ./internal/app/ -run 'TestW20E17' -count=1 -v` | 0 | `ok ops/internal/app 7.521s`，3/3 新增用例 PASS | `w20-e17-w20-tests.log` |
| 3 | `go test ./internal/app/ -run 'TestE17\|TestHC14\|TestAG04\|TestHC28\|TestAW10RoutinePausesWhenCreatorIsDemotedToViewer' -count=1` | 0 | `ok ops/internal/app 13.226s` | `w20-e17-regression.log` |
| 4 | `go test ./internal/app/ -run 'TestHC28_AgentToolCatalog\|TestAG04CatalogShape\|TestHC14_TransferOwner\|TestE17' -count=1 -v` | 0 | 目录自检 / 目录形状 / HC-14 转让 / 9 例 W19 E-17 全部 PASS；`ok 21.952s` | `w20-e17-catalog-transfer.log` |
| 5 | `go test ./internal/app/ -run 'TestAW06\|TestAgentHC\|TestAgentAction\|TestHC31' -count=1 -v` | 0 | 智能体动作 / HC-31 子集全部 PASS；`ok 18.684s`（日志中 ERROR/WARN 为既有负例夹具预期行为） | `w20-e17-agent-regression.log` |

未跑 app 全量套件（按任务口径只跑与改动直接相关的定向子集；并发清库干扰风险见 W19 报告 §6）。

## 4. 剩余风险与兼容性

1. **DB 层 CHECK 未收紧**：`workspace_member.role` / `workspace_invite.role` 的 CHECK 仍允许 `owner`（00002 / 00004 历史约束）。本轮只在 API 与工具目录入口拒绝；既有历史 `owner` 邀请行若存在，`consumeInvite` 仍会按其角色加入。本地库未发现此类历史行；生产是否存在需部署前审计。收紧 CHECK 属迁移变更，须先排查既有数据再立迁移，本轮不做。
2. **前端成员角色下拉仍含「所有者」选项**：`Members.tsx` 成员行 Select 原有 owner 选项（与「转让」按钮并存）；后端收紧后选中该项会收到 422 提示。本轮未改前端（超出最小后端切片，且该文件不在受保护清单但也无既有未提交改动）。建议后续移除该冗余选项，所有权统一走「转让」。
3. **未覆盖链路**：真实多人协作、真实平台账号 / 凭证、SMTP 真实投递未验证（本地 mock）；桌面 Electron 主进程无此调用面，未复核 UI。
4. **错误口径**：拒绝 owner 补丁 / 邀请均复用既有 `validation` 422 通道，未新增错误码、未新增批量或外部写入接口。

## 5. 建议回写文档（交 Organizer 统一处理，本轮未改）

- `docs/04` FR-M1-06 / FR-M1-11：注明邀请角色仅 editor / viewer；成员角色补丁不可置 owner，所有者变更唯一路径为转让所有者。
- `docs/06`：接口清单 `PATCH /workspaces/current/members/{userId}` 补充「不可置 owner」；`POST /workspaces/current/invites` 角色取值注明 editor / viewer；如后续收紧 DB CHECK，同步表结构说明。
- `docs/90`：登记本次守卫收紧（建议决策号由主窗口发号），说明 owner 授予仅经 transfer 端点；历史 owner 邀请行排查与 CHECK 收紧列为后续迁移项。
- `docs/08`：补本次定向回归记录（3 例新增 + 既有协作 / 转让 / 目录子集 PASS）。
- 验收夹具 `docs/acceptance/be03-permission-matrix.json` / `route-permissions.json`：如矩阵后续细化角色取值，与本守卫口径对齐（本轮未改）。

## 6. 合规核对

- 未 commit / 未 push；工作树生产改动仅 `workspaces.go`、`agent_tools_workspace.go`，新增测试文件 1 个；
- 未修改 `shared/`、`docs/46`、受保护未提交文件与既有设计文档；
- 未删除 / 跳过 / 放宽 HC-01～HC-31 或任何既有测试；
- 未写真实密钥；未新增批量执行工具、批量确认接口或外部平台写入；
- 未删除既有协作 / 审计 / 草稿闭环成果代码。
## 7. Organizer 复核补强（2026-12-23）

- 复核发现剩余风险 1：存量历史 `role=owner` 邀请码在 `consumeInvite` 仍会按角色加入；已在 `workspaces.go` 的 `consumeInvite` 增加消费端守卫（非 editor/viewer 返回 422「邀请角色无效」），并新增 `TestW20E17LegacyOwnerInviteRejectsJoin`（直接播种 owner 邀请码 → 加入 422 且不产生成员），`TestW20E17*` 4/4 PASS。
- Organizer 复跑（`w20/organizer-verification/app-targeted.log`）：`go test ./internal/app` 定向 42 PASS / 0 FAIL（含 4 例 W20 E-17、9 例 W19 E-17、W19 尾项新增/既有、HC14、HC28），`go vet ./internal/app` 0、`go build ./...` 0；desktop 定向 node 33/33 PASS；G-02 PASS；路由权限清单 677 未找到 0。本报告 §2.3/§3 的“3 例”由本节 4 例口径取代；剩余风险 1 中 `consumeInvite` 已闭环，仅余 DB CHECK 收紧（需存量审计+迁移）。
