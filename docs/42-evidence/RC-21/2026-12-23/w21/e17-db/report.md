# W21 E-17 数据库约束与存量审计（迁移 00159）报告

- 日期：2026-12-23（Asia/Shanghai）
- 仓库：`F:\code\project\OPS`（Windows / PowerShell 7 / Go 1.26.12 / Postgres 5440）
- 范围：W21 本地任务切片 E-17，承接 W20 E-17 权限守卫；只做本地，**未碰** A-02 / B-15 / B-05。
- 结论：已新增迁移 `00159_invite_role_check.sql`，把 `workspace_invite.role` 的 DB CHECK 收紧为 `editor/viewer`（NOT VALID，不回溯历史 owner 行）；`workspace_member.role` 保留 owner，合法所有者成员不受影响。定向 db / app 测试与编译均通过；G-02 结构增量已登记，唯一待办是 `D-254` 决策由 Organizer 统一回写 `docs/90`。

---

## 1. 既有约束核对（改动前）

迁移目录 `server/internal/db/migrations/`，最新编号 `00158_agent_batch_grant.sql`；无 `00159` 编号/命名冲突。

| 文件 | 表 | 约束名 | 原定义 |
| --- | --- | --- | --- |
| `00002_multi_tenant.sql` | `workspace_invite` | `workspace_invite_role_check` | `role IN ('owner','editor','viewer')` |
| `00002_multi_tenant.sql` | `workspace_member` | `workspace_member_role_check` | `role IN ('owner','editor','viewer')` |
| `00004_v2_collab.sql` | 两表 | 放宽 / 复核 | 仍含 `owner`（历史遗留） |

本地库 `ops` 实测约束定义（改动前，`pg_constraint`）：

- `workspace_invite_role_check`：`CHECK (role = ANY (ARRAY['owner'::text,'editor'::text,'viewer'::text]))`
- `workspace_member_role_check`：同上三枚举。

测试体系核对：

- `server/internal/db/f04_migration_drill_test.go`：F-04 / UF-04-1 演练矩阵（FreshUp / LegacyUpgrade / PerMigrationGuardMatrix 带数据 Down 拒绝 / 空表 Down 允许 / ReUp / Constraints 抽查）。
- `server/internal/db/migration_version_helper_test.go`：`latestMigrationVersion` 扫描迁移目录动态取最新版本，无硬编码最新号断言。
- `server/internal/app/device_connector_migration_test.go`：app 侧隔离库迁移演练参考；app 测试共用 `ops_test`（TestMain 删库重建并 `db.Migrate` 到最新）。
- `scripts/g02-structure-guard.mjs`：结构增量守卫；基线 `migrations=111→158`，清单在 `renderer/tests/fixtures/g02-structure-baseline.json`。

## 2. 本地存量只读审计（未写库）

只读查询 Postgres 5440；未对任何真实库执行 INSERT/UPDATE/DELETE/DDL。

### 2.1 主库 `ops`（开发库）

| 表 | role | status | 行数 |
| --- | --- | --- | --- |
| `workspace_invite` | editor | — | 9 |
| `workspace_invite` | viewer | — | 6 |
| `workspace_invite` | **owner** | — | **0** |
| `workspace_member` | owner | active | 99 |

- 活跃 owner 成员：**99**；历史 owner 邀请码：**0**。
- 该库 `workspace_member` 仅存在 owner/active 行，无 editor/viewer 成员行。

### 2.2 隔离验收库 `ops_w19_acceptance`

| 表 | role | status | 行数 |
| --- | --- | --- | --- |
| `workspace_invite` | editor | — | 1 |
| `workspace_invite` | **owner** | — | **0** |
| `workspace_member` | owner | active | 3 |
| `workspace_member` | editor | active | 1 |

- 活跃 owner 成员：**3**；历史 owner 邀请码：**0**。

### 2.3 其他库扫描（定性）

- 其余持久化库（`ops_e2e*`、`ops_ref41*`、`ops_rc21_f06`、`ops_r13_real`、`ops_w13_b15`、`ops_opt24`、`ops_qa26_*` 等）：`workspace_invite` 历史 owner 行 **0**。
- `ops_test`（app 测试共用库，每个 TestMain 删库重建）：存在 1 条 `role=owner` 邀请码 `W20OWNER1`（used_count=0、未撤销、过期 2026-12-24），为 W20 旧种子残留；非生产数据，下次 app 测试运行随 TestMain 重建清除。
- `opt34_restore_1791946579_23173`：租户表缺失（迁移前恢复快照）。
- 临时库 `ops_tt_*` / `ops_dc_*`：空或无表。

审计结论：两个重点库均**无**历史 owner 邀请码；存量合法 owner 成员需保留，迁移不得误伤。

## 3. 迁移设计与回滚

### 3.1 方案（expand-contract，NOT VALID）

文件：`server/internal/db/migrations/00159_invite_role_check.sql`

**Up**：

1. `ALTER TABLE workspace_invite DROP CONSTRAINT IF EXISTS workspace_invite_role_check;`
2. `ALTER TABLE workspace_invite ADD CONSTRAINT workspace_invite_role_check CHECK (role IN ('editor','viewer')) NOT VALID;`

**Down**：

1. `ALTER TABLE workspace_invite DROP CONSTRAINT IF EXISTS workspace_invite_role_check;`
2. `ALTER TABLE workspace_invite ADD CONSTRAINT workspace_invite_role_check CHECK (role IN ('owner','editor','viewer'));`（恢复 00159 之前的宽松枚举）

### 3.2 口径与语义

- **仅收紧邀请侧**：`workspace_invite.role` → `editor/viewer`；`workspace_member.role` 定义**完全未动**，owner 成员保留。
- **NOT VALID 不回溯历史行**：添加约束时不扫描既有行，避免升级因历史 owner 邀请行失败；PostgreSQL 对 NOT VALID CHECK 仍校验新写入/更新的行镜像（已在隔离探测库 `ops_e17_probe` 实测，用完即删）：
  - 新 INSERT `role=owner`：被 CHECK 拒绝；
  - editor/viewer 写入：放行；
  - 既有 owner 行在添加时不被回溯；对其 `VALIDATE CONSTRAINT` 会因旧行失败（本迁移**未**调用 VALIDATE）。
- **不删/不改任何存量数据**：历史 owner 邀请行原样保留；Down 只替换 CHECK，不删表、不删行。

### 3.3 残留风险（需后续处置）

- 历史 owner 邀请行一旦被任何 UPDATE 命中（行镜像仍为 owner），会被严格 CHECK 拒绝；服务端 `consumeInvite` 守卫已拒绝用此类码加入，双保险。
- 历史 owner 邀请行不在本迁移清理/回填；后续由 owner 处置（撤销/清理或回填 `viewer`）后，择机 `VALIDATE CONSTRAINT workspace_invite_role_check` 转有效。
- 本迁移不新增批量工具、不做外部写入。

## 4. 改动文件清单

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `server/internal/db/migrations/00159_invite_role_check.sql` | 新增 | 邀请角色 CHECK 收紧 editor/viewer（NOT VALID）；Down 恢复宽松枚举 |
| `server/internal/db/invite_role_check_migration_test.go` | 新增 | FreshUp / LegacyUpgrade（合法 owner 成员 + 历史 owner 邀请行保留）/ DB 级 owner 写入更新拒绝 / Down 带数据·空表 / ReUp 专项演练 |
| `server/internal/db/f04_migration_drill_test.go` | 修改 | 矩阵新增 00159 条目（`downDataSafe` 约束型迁移分支）；Constraints 抽查新增 invite owner 拒绝 + member owner 放行；注释范围更新 |
| `server/internal/app/w20_e17_role_guard_test.go` | 修改 | 适配 00159 DB 契约：旧用例靠直插 owner 邀请播种的路径已被 DB CHECK 拒绝，改为断言 DB 层拒绝 `role=owner` 写入；服务端 `consumeInvite` 守卫代码未动，旧行播种/升级保留由 db 专项测试覆盖 |
| `renderer/tests/fixtures/g02-structure-baseline.json` | 修改 | checkpoint.migrations 登记 `00159_invite_role_check.sql`；deltas 新增该迁移条目（决策 `D-254`，待 `docs/90` 回写） |

> 未改：`.gitignore`、`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go`、renderer 受保护未提交文件；未删/跳/放宽任何 HC 或既有测试；未提交/推送。

## 5. 测试结果

执行方式：目录锁串行（`$env:TEMP\ops-w21-app-test.lock`），独立 GOCACHE（`$env:TEMP\go-build-w21-db`）；编译校验 `go test -run '^$' ./internal/db`、`./internal/app` 均通过。日志：

- `docs/42-evidence/RC-21/2026-12-23/w21/e17-db/db-targeted.log`
- `docs/42-evidence/RC-21/2026-12-23/w21/e17-db/app-targeted.log`

### 5.1 db 定向（`go test -run 'TestInviteRoleCheck|TestF04' ./internal/db`）— PASS，`ok 146.060s`，EXIT=0

- `TestF04FreshUpDrill`：version=159 latest=159，二次 Up 幂等 PASS，24 张新表 `missing=[]`。
- `TestF04LegacyUpgradeDrill`：旧库升级到 159，accounts=2 / works=2 / metrics=2 / templates=1，旧数据保留。
- `TestF04PerMigrationGuardMatrix`：00145–00158 既有「带数据 Down 拒绝 / 空表 Down 允许 / ReUp」口径不变；`00159_invite_role_check` `UP=PASS DOWN_WITH_DATA=ALLOWED(data-safe) REUP=PASS`。
- `TestF04ConstraintsDrill`：check_total=16 rejected=16；成员 owner 写入放行。
- `TestInviteRoleCheckFreshUp`：邀请约束 `CHECK ((role = ANY (ARRAY['editor'::text,'viewer'::text]))) NOT VALID`；成员约束保留 owner；owner 邀请 INSERT / UPDATE 被拒，editor/viewer 放行。
- `TestInviteRoleCheckLegacyUpgradePreservesOwnerInvite`：停在 158 播种合法 owner 成员 + 历史 owner 邀请 + editor 邀请，升级到 159 后三行角色/归属保留；升级后新 owner 邀请写入仍被拒。
- `TestInviteRoleCheckDownAndReUp`：带数据 Down 成功（约束替换不丢数据）、空表 Down 成功、ReUp 恢复严格 NOT VALID；旧行保留。

### 5.2 app 定向（`go test -run 'TestW20E17|TestE17Invite|TestInviteAcceptedNotifiesOwner|TestHC14_TransferOwner|TestCreateWorkspaceAndSwitch' ./internal/app`）— PASS，`ok 11.913s`，EXIT=0

覆盖：HC14 转让所有者、创建/切换工作区、邀请接受通知 owner、E17 邀请分配角色/撤销/过期/次数上限/无效码、W20 补丁拒 owner、邀请拒 owner、DB 拒绝 owner 邀请写入、工具目录不含 owner，共 11 例 PASS。

### 5.3 G-02 现状

- 改动前基线：`G-02 PASS baseline=3e8be0c1a6f9 routes=111->140 migrations=111->158 deltas=90 exceptions=2`。
- 登记 00159 后运行 `node scripts/g02-structure-guard.mjs`：无 `UNREGISTERED_STRUCTURE`、无 `DELTA_STALE`；**唯一**输出：

  ```
  DECISION_NOT_FOUND: docs/90 不存在决策 D-254（migration:00159_invite_role_check.sql:added）
  G02_EXIT=1
  ```

- 该失败为预期：`D-254` 决策条目由 Organizer 统一写入 `docs/90`（本切片按冻结要求未改 `docs/46/90/08/04/06`）；决策落文档后重跑守卫应恢复 PASS。

## 6. 建议回写文本（供 Organizer / owner 落地，本切片未改共享文档）

### 6.1 `docs/90-决策与变更记录.md`（拟新增 `## D-254`）

```
## D-254 W21 E-17 邀请角色 DB 约束收紧（2026-12-23）

- 背景：承接 D-253 §1 E-17；W20 已闭环 API 创建/补丁/消费端与工具目录守卫，DB CHECK 仍允许 owner 为 00002/00004 历史遗留。
- 决策：迁移 00159 仅收紧 workspace_invite.role 为 editor/viewer（NOT VALID，不回溯历史 owner 行，新写入/更新受约束）；workspace_member.role 保留 owner，合法所有者成员不受影响；不删不改存量数据。
- 边界：历史 owner 邀请行不在本迁移清理/回填；后续由 owner 处置（撤销/清理或回填 viewer）后择机 VALIDATE CONSTRAINT；不新增批量工具、不做外部写入。
- 证据：docs/42-evidence/RC-21/2026-12-23/w21/e17-db/report.md
```

> 备注：清单 delta 当前回链 `D-254`；若改用 `## D-253` 顶格条目，需同步把 manifest 该条 decision 改为对应编号。

### 6.2 `docs/04` / `docs/06` 口径建议（未直接改）

- `workspace_invite.role` DB 枚举已收敛 `editor/viewer`；`workspace_member.role` 仍为 `owner/editor/viewer`。
- 邀请创建/补丁/消费端守卫口径与 W20 一致；前端成员角色下拉仍有 owner 选项（服务端拒绝，遗留项，建议后续移除）。

### 6.3 其他遗留

- `scripts/f04-migration-drill/README.md` 范围字符串仍写 `00145–00157`，可在后续文档切片更新为含 00159。

## 7. 未验证项 / 已知风险

- 未运行 `go test ./internal/db`、`./internal/app` 全包（db 全包进程被中途打断，未留半截日志）；仅完成定向子集 + 编译校验。app 全包历史上受本机资源/并发约束，建议后续在锁内单独复跑。
- 未验真实多人协作、真实外部平台；历史 owner 邀请行的生产存量未知（本地重点库为 0）。
- G-02 待 `D-254` 落 `docs/90` 后复跑确认 PASS；当前唯一失败为决策未登记，非结构/增量问题。
- 未提交、未推送；工作树中其他切片的未提交改动本切片未触碰。
