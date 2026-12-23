# W18-TAILS 剩余纯本地尾项收口报告

- 任务：W18-TAILS（剩余纯本地可完成尾项；不改共享文档、不 `git add/commit/push`）。
- 基线 HEAD：`057d353e`；执行环境：本机 Windows，PowerShell 7.6.4，Go 1.24.5，Node（仓库现成版本）；Postgres 本地 5440 在线。
- 范围红线：只动 `server/internal/db/f04_migration_drill_test.go`（F-04 演练测试）、`scripts/be03-permission-matrix.mjs`（旧矩阵脚本退役委托）、清理空残留目录，并写本证据目录；未改 `docs/46/08/90`、`shared/`、`renderer/`、`desktop/`、`deploy/`、锁文件、`.github/workflows`、`scripts/ci-audit-gate.mjs`、`internal/app` 测试、documentparse、B11 业务代码。工作树内他人/并行切片遗留的未提交改动一律未触碰、未回退、未夹带。

## 0. 结论（先说判断）

| 候选尾项 | 处置 | 结果 |
| --- | --- | --- |
| F-04 演练补 00158 迁移覆盖 | 已补：新表清单、注释范围、GuardMatrix setup/cleanup/downErr/tables | 定向 + 全矩阵 + 约束抽查全部 PASS，exit 0 |
| 旧 `scripts/be03-permission-matrix.mjs` | 改为退役委托层（保留历史命令入口，转发权威 `check-route-permissions.mjs`，退出码透传） | 两种调用方式 exit 0；权威清单 677 条未漂移 |
| `web/dist` 空残留目录 | 已删除（未跟踪、无任何文件；D-224 物理删除遗留） | `git ls-files web` 为空，无跟踪文件被删 |
| 设备 helper 纳入 `GUARD_PATTERNS` | 未改：扫描名单工具增强，W15 已登记另立任务；改动会改变已入库 677 条基线语义，需重写清单 + 人工复核 | 登记为后续工单，不在本轮越权 |
| E-04 文档/测试债 | 复核：W15/W16 已确认无本地代码缺口，残留归 E-12/E-03/F-02；本轮无本地代码缺口可补 | 不动作 |
| F-05 CI 审计闸门缺口 | 属 F05 并行切片（workflows 受保护），本轮不碰 | 不动作 |

未发现其他「不依赖账号/凭证/真机/证书/生产/外部平台/人工盲评、且非 RC 冻结/明确不做/暂缓」的纯本地代码缺口。

## 1. F-04 迁移演练补 00158

### 1.1 背景

W17 新增迁移 `server/internal/db/migrations/00158_agent_batch_grant.sql`（B-11 / D-237 第二阶段，D-250.15）：

- 新表 `agent_batch_grant`（一次性授权：动作类型 `readonly`、`item_ids`/`item_hashes` 1–20 且长度一致、`max_items` 1–20、`ttl_minutes` 1–15、过期/撤销/消费状态等）；
- 新表 `agent_batch_grant_item_audit`（逐项审计：status `succeeded/failed/skipped/denied`、attempt 1–5、错误码/结果摘要长度受限）；
- Down 守卫：两表任一存在数据即 `RAISE EXCEPTION '批量授权台账或逐项审计仍存在，拒绝破坏性回滚；请保留数据并前滚修复'`；空表才 DROP 索引与表。

既有 `server/internal/db/f04_migration_drill_test.go` 只覆盖 00145–00157，00158 未纳入演练。

### 1.2 改动（仅测试文件）

文件：`server/internal/db/f04_migration_drill_test.go`

1. 头注范围由 `00145–00157` 更新为 `00145–00158`，并标注 00158 归属（D-237 第二阶段）。
2. `f04NewTables` 追加 `"agent_batch_grant"`、`"agent_batch_grant_item_audit"`（空库 Up 结构核对清单，共 24 张新表）。
3. `TestF04PerMigrationGuardMatrix` 追加 version 158 规格：
   - `setup`：造合法 workspace + app_user，插入一条 `readonly` 授权（`item_ids`/`item_hashes` 各 1 项、`manifest_hash`/`token_hash` 非空、`max_items=5`、`ttl_minutes=10`、`expires_at` 10 分钟后），再插一条逐项审计（status `succeeded`、attempt 1）；
   - `cleanup`：先删 `agent_batch_grant_item_audit` 再删 `agent_batch_grant`；
   - `downErr`：`"拒绝破坏性回滚"`（匹配 Down 实际异常文案子串）；
   - `tables`：`["agent_batch_grant_item_audit", "agent_batch_grant"]`（空表 Down 后必须消失）。

未改已提交迁移语义；演练过程中未发现 00158 迁移本身存在约束/结构缺陷（Up/带数据 Down 拒绝/空表 Down/再 Up 全链路通过，见 1.3）。

### 1.3 测试证据

数据库：本地 Postgres 5440（`newToutiaoMigrationTestDB` 隔离建库，结束自动 DROP）。

**定向命令（Fresh Up / Legacy Upgrade / 00158 矩阵）**：

```
cd server; go test ./internal/db -run 'TestF04FreshUpDrill|TestF04LegacyUpgradeDrill|TestF04PerMigrationGuardMatrix/00158' -count=1 -v
```

- 退出码：**0**；总耗时 38,749 ms（Fresh 12.62s / Legacy 12.32s / 00158 矩阵 10.52s）。
- `TestF04FreshUpDrill`：`FRESH_UP version=158 latest=158 elapsed_ms=8126 tables_checked=24 missing=[]`；二次 Up 幂等 PASS（version=158）。
- `TestF04LegacyUpgradeDrill`：`LEGACY_UPGRADE version=158 elapsed_ms=1792 accounts=2 works=2 metrics=2 templates=1`；旧模板新列回填 `tags={} meta={} revision=1`，旧视频列保持 NULL。
- `TestF04PerMigrationGuardMatrix/00158_agent_batch_grant`：
  `MATRIX 00158_agent_batch_grant UP=PASS DOWN_WITH_DATA=REJECTED(拒绝破坏性回滚) DOWN_EMPTY=PASS REUP=PASS`。

**全量 GuardMatrix（确认未回归其他 13 个迁移规格）**：

```
go test ./internal/db -run 'TestF04PerMigrationGuardMatrix' -count=1
```

- 退出码：**0**；耗时 118,041 ms（`ok ops/internal/db`）。

**约束抽查**：

```
go test ./internal/db -run 'TestF04ConstraintsDrill' -count=1
```

- 退出码：**0**；耗时 17,689 ms（`ok ops/internal/db`）。

补充：`go vet ./internal/db` 无告警；00158 未新增约束抽查用例（其 CHECK 约束由迁移自身既有专项覆盖口径，本轮不扩大范围）。

## 2. 旧 `be03-permission-matrix.mjs` 处置

### 2.1 关系核查

- 旧脚本 `scripts/be03-permission-matrix.mjs`：BE-03 旧版静态清单生成器，只解析 `server.go` 路由注册 + handler 体文本标记，输出 `docs/acceptance/be03-permission-matrix.json/.md`；其提交清单长期漂移，`PERMISSION_MARKERS` 不含新 helper 守卫。
- 权威检查器 `scripts/check-route-permissions.mjs`：从 `routes_register.go`/`agent.go`/`server.go`/`checks.go` 抽路由，扫描守卫/工作区过滤/审计，输出 `docs/acceptance/route-permissions.json`；CI e2e job 实际调用（`.github/workflows/ci.yml:259`，`node scripts/check-route-permissions.mjs --check`）。
- 引用核查：`be03-permission-matrix.mjs` 未被任何 workflow、`package.json` 脚本或测试引用；仅 `docs/08`、`docs/46`、`docs/acceptance/be03-permission-matrix.*` 历史产物中有文字/产物引用。

### 2.2 处置方式（最保守：保留入口 + 显式废弃 + 委托权威检查）

按「宁可保留文件加废弃头/委托，不破坏历史命令」处理，未删除/改名脚本：

- 文件头注改为退役声明：旧生成器已退役，不要再用它重生成旧格式清单；权威检查器为 `check-route-permissions.mjs`；旧产物 `docs/acceptance/be03-permission-matrix.json/.md` 为历史残留，不再维护、不覆盖。
- 脚本主体改为薄委托层：`spawnSync(process.execPath, [checker, '--check'], { stdio: 'inherit' })`，退出码透传。
- 旧脚本只有 `--check` / 无参两种模式；退役后**不再自动写任何旧格式文件**，无论是否带 `--check` 一律走只读 `--check` 核对，避免误用写出过期清单。

### 2.3 测试证据

**权威检查器直跑**：

```
node scripts/check-route-permissions.mjs --check
```

- 退出码：**0**；输出 `BE-03 清单核对通过：677 条路由，可疑项 no_guard=405 no_ws=333 no_audit=520 未找到=0`。

**退役委托层（带 `--check`）**：

```
node scripts/be03-permission-matrix.mjs --check
```

- 退出码：**0**；先打印退役提示，再透传权威检查器结果（677 条，未找到=0）。

**退役委托层（无参，兼容旧命令）**：

```
node scripts/be03-permission-matrix.mjs
```

- 退出码：**0**；同上，未写任何旧格式产物。

### 2.4 遗留（未越权处理）

- `docs/acceptance/be03-permission-matrix.json` / `.md` 为旧版滞后产物，本轮保留未删、未覆盖；是否删除或归档属后续 sanctioned 工单，避免本轮擅改共享验收产物。
- 设备域 helper（`deviceGuard`/`deviceCommandGuard`/`requireDeviceFeature`/`deviceConnectorProofDevice` 等）未纳入 `check-route-permissions.mjs` 的 `GUARD_PATTERNS`，清单中对应 20 条仍带 `no_guard_detected` 等静态标记（文本未命中假阴，不等于越权，W15 已逐条人工复核）。是否扩名单属工具增强项，需配套重写清单与人工复核，本轮不改。

## 3. docs/46 v2.3 纯本地尾项扫描

### 3.1 已处理

- **`web/dist` 空残留目录**：`docs/46` §F-02 将「清理 `web/` 空残留」列为后续小工单。D-224 已物理删除原独立 `web/`（只读存档标签 `archive/web-before-removal`），工作树仅剩一个空的 `web/dist` 目录（未跟踪、无任何文件/子项，`git ls-files web` 为空）。本轮删除空 `web/dist` 与空 `web` 目录；未删除/移动任何跟踪文件，`git status` 无 `D`/deleted 条目。
  - 说明：`.tmp/`、`data/`、`server/data/` 等空目录为运行时临时/数据目录且已被 `.gitignore` 覆盖，不在本轮清理范围；`Reference_Projects/` 为参考工程，不属本仓库产物。

### 3.2 复核后确认无本地代码缺口

- **E-04 测试债**：W15 归口复核销项 2 例、renderer 降级随改动复跑，7 例 opt-in skip 映射补记；W16 复核「无本地代码缺口，边界守卫 7/7 PASS」，残留归 E-12/E-03/F-02/B-15 人工盲评/F-05。本轮未发现可补的本地测试/文档缺口。
- **F-02 测试债**：C3 夹具缺口、OPT03 计时敏感、5 条共享 env flake、db/app 包级超时均属本地长回归/环境根因排查，需 Linux CI 干净基线或根因分析，非本轮可收口的纯本地小项；禁止删跳/放宽测试的约束保持不变。
- **E-19 完整解析套件**：本机 wazero 编译超时/资源受限，属环境/资源项，达标环境复跑后回写 docs/08，本轮不记通过。
- **B-11 真实只读链路/前端入口**：最小只读后端 + 替代守卫已交付；真实业务链路接线与前端入口不在本轮，写入类/批量草稿入库/外部发布保持不开放。

### 3.3 明确不动作的阻塞/冻结项

- B1 owner 决策（10 项功能选择、`plist`/`es-toolkit` 方案、B-11 8 问、W14 补充 8 项）；B2 外部账号/平台/凭证/真机/证书/物理环境/生产通道；B3 人工盲评/团队真实数据；R01–R05 红线/冻结项；C-09/E-18/E-13R 等真机与法务项。以上均未代拍板、未伪造通过。
- F-05 CI 审计闸门（`pnpm audit`/`govulncheck` 独立闸门）属 F05 并行切片，workflows 受保护，本轮不碰。

## 4. 改动文件清单

| 文件 | 动作 | 说明 |
| --- | --- | --- |
| `server/internal/db/f04_migration_drill_test.go` | 修改 | 00158 纳入 F-04 演练：新表清单 + 注释范围 + GuardMatrix 规格 |
| `scripts/be03-permission-matrix.mjs` | 修改 | 退役委托层，转发 `check-route-permissions.mjs --check`，退出码透传 |
| `web/`（空目录残留） | 删除 | D-224 遗留空目录；未跟踪、无文件、无跟踪删除记录 |
| `docs/42-evidence/RC-21/2026-12-23/w18/tails/report.md` | 新增 | 本证据报告 |

未执行：`git add`、`git commit`、`git push`；未改共享 `docs/46/08/90`；未触碰受保护文件与并行切片工作树改动。

## 5. 未完成项与剩余风险

1. 00158 迁移的 CHECK/UNIQUE 约束专项抽查未在本轮新增（沿用既有迁移专项口径）；如需把 `agent_batch_grant` 约束纳入 `TestF04ConstraintsDrill` 抽查集，可另立小项。
2. 旧 `be03-permission-matrix.json/.md` 滞后产物待后续工单删除/归档；`GUARD_PATTERNS` 设备 helper 扩名单待工具增强工单。
3. 本轮未跑全量 `go test ./...`（db/app 包级超时与 5 flake 属既有未闭环项，见 `docs/46` F-02）；仅跑与改动直接相关的 db 定向测试 + 全 GuardMatrix + 约束抽查。
4. F-04 生产窗口/备份外部依赖（00088 口径）本轮未动；00158 的生产前滚实测降级守卫属 owner 窗口项。
