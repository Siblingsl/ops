# F-04 迁移与数据兼容演练报告（UF-04-1 / UF-04-2 / UF-04-3）

- 工单：W6-F04 + W7（补入 D-05 迁移 00157）｜日期：2026-12-21｜环境：Windows 本机，PostgreSQL `localhost:5440`（dev 容器 `ops-dev-postgres-1`），Go 1.24.5（自动 toolchain go1.26.10），goose v3（嵌入 `server/internal/db/migrations`）
- 范围：迁移 **00145–00157**（13 个；00157_video_slice_list 属 D-05，已纳入矩阵与约束抽查）
- 证据日志：`docs/42-evidence/F-04/drill-output.log`（`[F04]` 结构化行）
- 复跑入口：`scripts/f04-migration-drill/run-drill.ps1`
- 演练库由测试基座按随机后缀隔离创建（`ops_tt_*`），测试结束自动 `DROP DATABASE ... WITH (FORCE)`；未触碰既有库。

## 1. 结论

| 项 | 结果 |
| --- | --- |
| 空库全量 Up 到最新版本 | PASS（version=157，耗时 4928 ms，22 张新表核对无缺失） |
| 旧库（00144）升级到 00157 旧数据兼容 | PASS（账号 2 / 作品 2 / 指标 2 / 模板 1，无丢失；新列回填默认值 / NULL） |
| 逐迁移「带数据 Down 拒绝」 | 13/13 PASS（RAISE EXCEPTION 守卫生效，版本未回退） |
| 逐迁移「空表 Down 允许 + schema 干净 + 再 Up 恢复」 | 13/13 PASS |
| 回填 / 幂等校验 | 二次 Up 幂等 PASS；CHECK / UNIQUE 抽查 15/15 被拒绝 |
| 迁移缺陷修复 | 未发现 00145–00157 守卫或回填缺陷；**00001–00144 未改动** |

## 2. 复跑命令与环境

```powershell
# 每条命令前刷新 PATH（机器级 PATH + 会话 PATH）
$env:PATH = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + $env:PATH
pwsh -File scripts/f04-migration-drill/run-drill.ps1
```

- 管理员连接串（脚本内默认，可用环境变量 `OPS_TEST_ADMIN_URL` 覆盖）：
  `postgres://ops:ops_dev_password@localhost:5440/ops?sslmode=disable`
- 脚本行为：设环境变量 → `go test ./internal/db -run 'TestF04' -v -count=1` → 落日志到本目录 → 汇总 `[F04] MATRIX / FRESH_UP / LEGACY_UPGRADE / IDEMPOTENCY / CONSTRAINTS` 行。
- 无第三方新增依赖；迁移执行逻辑在 `server/internal/db/f04_migration_drill_test.go`。

## 3. 空库全量 Up（UF-04-1）

日志行：

```
[F04] FRESH_UP version=157 latest=157 elapsed_ms=4928 tables_checked=22 missing=[]
[F04] IDEMPOTENCY second_up=PASS version=157
```

核对要点：最新版本号与嵌入迁移目录最高版本一致；22 张新表全部存在；二次执行 Up 不报错、不重复写版本（goose 版本水位幂等）。

00145–00157 引入的新表：

| 迁移 | 新表 |
| --- | --- |
| 00145 | `creation_template_version` |
| 00146 | `skill_exclusion_log` |
| 00147 | `intelligence_source`、`intelligence_signal` |
| 00148 | `work_media_asset`、`work_video_beat` |
| 00149 | `agent_conversation_share`、`agent_conversation_share_audit` |
| 00150 | 无新表（`metric_snapshot` 加 3 个可空列；替换 `work_metric_d7` 视图与修订触发器函数） |
| 00151 | `external_data_source`、`external_data_import`、`external_account_fact`、`external_work_fact` |
| 00152 | `competitor_account`、`competitor_watch`、`competitor_snapshot` |
| 00153 | `layout_template`、`layout_theme` |
| 00154 | `work_conversion` |
| 00155 | `agent_routine_task`、`agent_routine_task_run` |
| 00156 | `account_ecosystem_link` |
| 00157 | `work_video_slice`（D-05；同迁移含 `start_sec >= 0` / `end_sec > start_sec` CHECK 与 `(work_id, position)` 唯一） |

## 4. 旧库升级兼容（00144 → 00157）

日志行：

```
[F04] LEGACY_UPGRADE version=157 elapsed_ms=1418 accounts=2 works=2 metrics=2 templates=1
      legacy_template_defaults tags={} meta={} revision=1 legacy_video_cols_nonnull=0
```

校验结果：

- 旧表行计数：账号 2、作品 2、指标快照 2、创作模板 1，升级后均保留，无丢失。
- 旧口径创作模板（不传 00145 新增列）：`tags='{}'`、`meta='{}'`、`revision=1` 默认回填可读。
- 旧指标快照 00150 三列（`avg_view_duration_sec` / `completion_rate_bp` / `watch_time_sec`）回填 NULL，非空计数 0。
- 既有字段未被改写：`reads=120`、`likes=7`、`revision=1`、`source='manual'`、`day_offset=7` 与升级前一致。

## 5. 逐迁移结果矩阵

| 迁移 | 名称 | Up | 带数据 Down | 空表 Down | 再 Up 恢复 | 回填 / 约束备注 |
| --- | --- | --- | --- | --- | --- | --- |
| 00145 | creation_template_enhance | PASS | REJECTED（`cannot roll back 00145`） | PASS | PASS | 版本快照 / 增强字段守卫；旧模板默认值回填 |
| 00146 | skill_exclusion_log | PASS | REJECTED（`仍有数据`） | PASS | PASS | 空表可退；`(workspace_id, skill_id)` 等索引就位 |
| 00147 | intelligence_reddit | PASS | REJECTED（`仍有`） | PASS | PASS | CHECK：provider=reddit、tier/sort_mode/interval_min≥15；UNIQUE(ws,subreddit,sort_mode)、UNIQUE(ws,external_id) |
| 00148 | video_assets | PASS | REJECTED（`拒绝回滚`） | PASS | PASS | CHECK：role/storage_mode/beat_type/position≥1；UNIQUE(work_id,position) |
| 00149 | conversation_share | PASS | REJECTED（`仍有`） | PASS | PASS | CHECK：permission∈readonly/comment；UNIQUE(conversation_id,shared_with_user_id) |
| 00150 | video_metrics_review | PASS | REJECTED（`cannot roll back video metrics`） | PASS | PASS | 三列可空；CHECK：completion_rate_bp 0..10000、时长非负；视图为旧视图超集 |
| 00151 | external_data | PASS | REJECTED（`仍有`） | PASS | PASS | CHECK：provider/format/status 枚举；UNIQUE(ws,provider,external_key,captured_at) |
| 00152 | competitor_analytics | PASS | REJECTED（`仍有`） | PASS | PASS | CHECK：provider 枚举、interval_minutes≥15；UNIQUE(ws,provider,platform,external_key)、UNIQUE(ws,account,date) |
| 00153 | layout_template | PASS | REJECTED（`仍有`） | PASS | PASS | CHECK：platform∈wechat_mp/xiaohongshu |
| 00154 | work_conversion | PASS | REJECTED（`仍有`） | PASS | PASS | CHECK：status∈previewed/created/failed；nonce 部分唯一索引（空 nonce 不参与） |
| 00155 | agent_routine | PASS | REJECTED（`拒绝`） | PASS | PASS | CHECK：interval_minutes≥15、attempt 1..5；旧 `agent_routine*` 表未动 |
| 00156 | account_ecosystem_link | PASS | REJECTED（`still has rows`） | PASS | PASS | UNIQUE(ws,wechat_mp,channels)；CHECK：extension_link 1..512 |
| 00157 | video_slice_list | PASS | REJECTED（`拒绝回退`） | PASS | PASS | 新表 `work_video_slice`；CHECK：start_sec≥0、end_sec>start_sec；UNIQUE(work_id,position) |

约束抽查日志：

```
[F04] CONSTRAINTS check_total=15 rejected=15
```

抽查覆盖：147 provider/interval、148 beat position/type、149 permission、150 完播率越界、151 provider、153 platform、154 status、155 interval、157 slice end<=start / start<0、147/148/157 唯一重复键。各迁移全量约束由既有专项测试覆盖（`server/internal/db/*_migration_test.go`、`*_test.go`）。

## 6. N-1 代码 + N 库兼容静态分析

结论：**00145–00157 对旧表 / 旧列均为 expand-only（加列、加表、替换视图与触发器函数），未在 Up 路径破坏性改旧列；旧代码不读取本轮新表。**

依据：

1. Up 路径语句核对（`server/internal/db/migrations/00145–00157`）：
   - 00145：`ALTER TABLE creation_template ADD COLUMN tags/meta/revision`；新表 `creation_template_version`。
   - 00150：`ALTER TABLE metric_snapshot ADD COLUMN` 三个可空列；`CREATE OR REPLACE VIEW work_metric_d7`；`CREATE OR REPLACE FUNCTION metric_snapshot_bump_revision()`。
   - 00146/147/148/149/151/152/153/154/155/156/157：全部 `CREATE TABLE`（+ 索引 / 约束）；00157 新增 `work_video_slice` 并附数据守卫 Down（非空即 RAISE EXCEPTION）。
   - 未发现 Up 路径 `DROP COLUMN`、改旧列类型、重命名或删旧表。
2. Down 路径中的 `DROP COLUMN` / `DROP TABLE` 全部位于数据守卫 `DO $$ ... RAISE EXCEPTION` 之后；仅空库（或新列全 NULL）才执行回退。
3. 新表在 00144 及之前不存在，N-1 旧二进制无引用路径；服务端 Go 代码对新表的引用均属对应新功能包与 `internal/db` 测试（引用计数见下）。渲染进程 / Electron 主进程只经 API 读写，不直连 SQL。

| 新表 | Go 代码引用处数（server/internal，含测试） |
| --- | --- |
| creation_template_version | 14 |
| skill_exclusion_log | 14 |
| intelligence_source / intelligence_signal | 20 / 20 |
| work_media_asset / work_video_beat | 17 / 18 |
| agent_conversation_share | 28 |
| external_data_source / external_account_fact / external_work_fact | 17 / 20 / 15 |
| competitor_account / competitor_watch / competitor_snapshot | 47 / 14 / 15 |
| layout_template / layout_theme | 22 / 7 |
| work_conversion | 22 |
| agent_routine_task | 43 |
| account_ecosystem_link | 20 |
| work_video_slice（含迁移/测试） | 28 |

4. 00150 视图兼容性：新视图在旧视图列集之上追加 3 个视频留存列，旧读取路径不受影响；Down 先还原触发器函数再删列，并恢复旧视图口径。

## 7. 发现与修复

- 迁移 00145–00157 **未发现** Down 守卫缺失、回填错误或约束失效；本轮未修改任何 00001–00144 迁移。
- W7 补入 00157_video_slice_list 后重跑：FRESH_UP version=157 tables_checked=22、13/13 矩阵 PASS、CONSTRAINTS 15/15 拒绝；旧库 00144→00157 升级与幂等二次 Up 均 PASS。
- 演练脚本（非迁移代码）自身两处问题已在本次修复并重跑通过：
  1. 旧库升级夹具一度把 `work_id` 当作 `workspace_id` 外键插入，触发 23503；改为从 `platform_account` 取所属工作区 ID；
  2. `goose.UpTo` / `DownTo` 版本参数由 `int` 显式转 `int64`，消除编译错误。
- 未遗留临时演练库；本机既有 `ops_tt_*` / 其他 `ops_*` 库为历史或并行任务所有，未触碰。

## 8. UF-04-2：00088 正式环境保护验收 — **未验**

- **状态：未验。** 隔离库演练与守卫逻辑由既有测试覆盖；正式环境迁移执行与降级验收**尚未进行**，本报告不写成已完成。
- **原因：** 生产变更须由 owner 单独授权窗口；本轮不擅动生产数据（`docs/46` §6.6 F-04；`docs/24` 00088 对账注记：正式环境执行与验收归 UF-04-2）。
- 00088 守卫内容：`account_profile.topic_stock_policy` 非空（已有水位配置）时，Down 回滚直接 `RAISE EXCEPTION '选题库存已有水位配置，拒绝回滚丢弃'`，防止降级静默丢弃用户事实。
- **风险：**
  - 生产库若已有水位配置，直接降级会被守卫拦截（属保护行为，非故障）；需先导出/保留配置再前滚修复。
  - 生产迁移前后只读核对、降级路径实测未在本次执行；授权窗口内须补做版本水位、配置行数与回滚守卫核对。

## 9. UF-04-3：备份 / 恢复与加密异地边界对照

| 项 | 现状（核对 `deploy/backup.sh`、`deploy/restore.sh`、`deploy/restore.md`、`docs/06:556`） |
| --- | --- |
| 数据库备份 | 宿主机 cron 每日 `pg_dump -U ops -d ops --no-owner | gzip` 全库逻辑备份；全库 dump 自动覆盖本轮 22 张新表，**无需按表维护备份清单** |
| 应用数据卷 | `/data`（assets 图片与本机文件）单独 `tar.gz` 打包到宿主机备份目录 |
| 恢复演练 | `restore.sh` 在唯一临时 Compose 项目 + 独立卷恢复；`psql -v ON_ERROR_STOP=1`；校验 `/healthz` 与图片字节数 / SHA-256；RC-17 已验；目标耗时 10 分钟内 |
| 本地保留 | `KEEP_DAYS` 默认 14 天，到期清理 |
| **加密归档** | **不在应用层内置**；主密钥离线保存、不随备份上传；备份文件本身为 gzip 非加密 |
| **异地上传 / 异地归档** | **不在应用层内置**；需宿主按容灾目标追加 rclone/scp 等步骤并实地验证；未配置异地副本前，本地归档**不代表具备异地容灾** |

本轮未新增内置备份加密或异地副本实现；该边界属宿主运维职责，owner 若要求内置须另立决策（`docs/06:556` 对账注记）。

## 10. 未验证项与剩余风险

1. 正式环境迁移 / 降级未验（UF-04-2，待 owner 授权窗口）。
2. 备份加密、异地归档与异地恢复路径未验（宿主运维边界，未内置）。
3. 演练写入的是最小代表行；千级作品 / 指标量级下的升级耗时未在本工单压测（长跑基线见 F-06 / RC-21）。
4. 本机 dev 库口令为容器默认值；生产凭据不入库、不进日志、不进本报告。
5. 全量 `go test ./internal/db`（66 个 DB 测试）在本机受 Docker Postgres 速度限制超出全局超时：基线（不含本次 F04 用例）同样在 4 分钟全局超时中断，24 个用例 PASS、无断言失败、仅 `panic: test timed out`；与本次改动无关。相邻既有守卫测试（`TestCompetitorAnalyticsMigrationDownGuard`、`TestConversationShareMigrationDownGuard`）standalone 分别 19.79s / 19.11s 通过。F04 四个用例与本次 13 迁移矩阵（00145–00157，含 00157）均已通过。

## 附：产物清单

- `scripts/f04-migration-drill/run-drill.ps1` — 可复跑演练入口（环境 / 调用 / 日志 / 汇总）
- `server/internal/db/f04_migration_drill_test.go` — 演练执行逻辑（Fresh Up / Legacy Upgrade / 逐迁移守卫矩阵 / 约束抽查）
- `docs/42-evidence/F-04/drill-output.log` — 本次演练原始输出
