# f04-migration-drill（F-04 / UF-04-1 迁移演练模板）

## 用途

对迁移批次 00145–00157（含 D-05 的 00157_video_slice_list）做可复跑的数据兼容演练：空库全量 Up、旧库升级、逐迁移带数据 Down 拒绝 / 空表 Down 允许 / 再 Up 恢复、CHECK / UNIQUE 约束抽查与二次 Up 幂等校验。后续波次新增迁移时，按 `server/internal/db/f04_migration_drill_test.go` 的 `f04Spec` 结构追加夹具即可。

## 运行

```powershell
$env:PATH = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + $env:PATH
pwsh -File scripts/f04-migration-drill/run-drill.ps1
```

- 管理员库连接串可用环境变量 `OPS_TEST_ADMIN_URL` 覆盖；默认指向本机 dev PostgreSQL `localhost:5440`。
- 演练库按随机后缀隔离创建（`ops_tt_*`），测试结束自动 `DROP DATABASE ... WITH (FORCE)`；不操作既有库。
- 证据日志：`docs/42-evidence/F-04/drill-output.log`；报告：`docs/42-evidence/F-04/README.md`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `run-drill.ps1` | 环境变量、调用 `go test ./internal/db -run 'TestF04' -v -count=1`、落日志并汇总矩阵 |
| `../../server/internal/db/f04_migration_drill_test.go` | 演练执行逻辑（Go + goose，无第三方新增依赖） |

## 演练口径（对应 `docs/46` §6.6 F-04）

1. **空库全量 Up**：记录版本号与耗时；核对新表清单；二次 Up 验证幂等。
2. **旧库升级**：停在批次首版（00144）的库写入代表性旧表行，升级到最新版本，校验旧行不丢失、新列回填默认值 / NULL、既有字段未改写。
3. **逐迁移 Down 守卫**：插入最小代表行 → Down 必须 `RAISE EXCEPTION` 拒绝且版本不回退；清空后 Down 允许、新表消失、schema 干净；再 Up 可恢复。
4. **约束 / 回填**：CHECK 枚举与区间、UNIQUE（含部分唯一索引）重复键被拒绝；新增列对旧行回填默认值。
5. **N-1 兼容静态核对**：Up 路径对旧表 / 旧列 expand-only，无 DROP / 改类型 / 重命名；旧代码不读取新表。

未覆盖：正式环境迁移 / 降级验收（UF-04-2，待 owner 授权窗口）；备份加密与异地归档（UF-04-3，宿主运维边界，未内置）。
