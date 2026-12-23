# W18 文档收尾简报（2026-12-23，纯本地尾项收口）

## 1. 任务与授权口径

- 仓库：`F:\code\project\OPS`；代码 HEAD=`c7978db2`（本地 main，**未 push**；文档提交后最终哈希由 Organizer 补登，本轮不臆造）；`docs/46` 为未跟踪文件，留工作树、未 stage。
- 承接 W17 D-250（O1–O15 owner 已批准）：W18 在批准口径内选择并完成**纯本地可做尾项**，不新增未批准的写入 / 批量 / 外发能力。本轮为**文档回写**，把 W17 的 docs-only / 部分交付口径更新为 W18 最终落地状态；未修改业务源码、默认开关、锁文件、迁移、测试、workflow；未执行 `git add` / `commit` / `push`。
- 状态口径（全程严格区分）：**owner 已批准 ≠ 本地已交付 ≠ 外部已验证**。本地代码实施项按证据报告写「本地交付 / 部分完成」；真实账号 / 平台 / 凭证 / 真机 / 证书 / 物理环境 / 生产通道 / 人工盲评 / 团队数据 / 真实模型等外部未验项仍阻塞，不写成通过；RC 冻结 / 明确不做 / 暂缓项（B-09、D-03、E 系列 RC 冻结、C-02/C-07/C-08/D-04、A-03/F-06 豁免）W18 不碰，豁免项不写通过。
- 工作树中受保护的既有未提交改动（`.gitignore`、`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go`、`debug.log`、`server/test-results/*`、`需求.txt` 等）均未回退、未覆盖、未 stage；本轮新增 / 修改仅限下列文档与本简报。

## 2. W18 代码切片与证据索引

| 切片 | 提交哈希 | 证据报告 | 本地交付类别 |
| --- | --- | --- | --- |
| W18-B11：只读授权真实业务链路 + 前端逐项入口 | `e416015b` | `docs/42-evidence/RC-21/2026-12-23/w18/b11/report.md` | 部分完成（真实只读链路 + 前端入口落地；其余只读子动作未接线，写入 / 批量 / 发布不开放） |
| W18-F02：共享会话 / 夹具泄漏顺序 flake 根治 | `6ce40c44` | `docs/42-evidence/RC-21/2026-12-23/w18/f02/report.md` | 部分完成（4 条根治；全量 shuffle 本机未跑完，待 CI/Linux） |
| W18-F05：CI 依赖审计门禁 + allowlist 测试 | `a00bae8a` | `docs/42-evidence/RC-21/2026-12-23/w18/f05/report.md` | 部分完成（门禁本地落地；首次 CI 待验，plist 遗留保留） |
| W18-B01：可见文字未扫描诚实口径锁定 | `db5f304b` | `docs/42-evidence/RC-21/2026-12-23/w18/b01/report.md` | 守卫落地（不接线 OCR/vision；7 类事项待 owner/产品批准，不写通过） |
| W18-E19：文档解析 wazero 编译产物缓存 | `f6c4efa3` | `docs/42-evidence/RC-21/2026-12-23/w18/e19/report.md` | 部分完成（非 race 46 PASS / 0 FAIL / 7 SKIP；`-race` 环境阻断，阶段 C 外部阻塞） |
| W18-TAILS：00158 迁移演练、旧权限矩阵脚本退役、空目录清理 | `12d1a3a3` | `docs/42-evidence/RC-21/2026-12-23/w18/tails/report.md` | 本地交付（00158 纳入矩阵；旧 be03 薄委托；空 `web/` 删除） |
| 归档 / Organizer 统一复核 | `c7978db2` | `docs/42-evidence/RC-21/2026-12-23/w18/organizer-verification.md` | 复核记录（未 push） |

## 3. 本轮修改文件与锚点

| 文件 | 锚点 / 章节 | 本轮改动 |
| --- | --- | --- |
| `docs/90-决策与变更记录.md` | `## D-251` L3940；`D-251.1` L3944；`.2` L3955；`.3` L3962；`.4` L3969；`.5` L3975；`.6` L3981；复核与索引 L3987 | 新增 D-251 登记 W18 执行与边界：B11 真实只读链路 + 前端入口；F02 四条 flake 根治；F05 CI audit 门禁本地落地；B01 诚实守卫不接线 OCR；E19 wazero 缓存、非 race 通过 / race 阻断；TAILS 00158 演练 + 旧脚本退役。**未改写 D-250 既有批准文本**；历史记录未改动。 |
| `docs/08-开发与测试计划.md` | 末尾 `### UINT-W18` L7315 | 完整收口记录：范围与边界、7 切片改动与提交哈希、逐条实跑验证（TestAgentGrant / HC 定向 / renderer 529+typecheck / 路由 677 / G-02 / 子集 shuffle 45/45 / audit gate 9 例 / privacy / documentparse / F04 00158）、未做与外部阻塞、docs/46 v2.4 索引。W17 及历史段未改动。 |
| `docs/28-依赖安全整改清单.md` | §8.4 缺口 2 L289/L310；§8.10 待办 2 L442/L452；新增 §8.11 L457 | §8.4 缺口 2（CI 无依赖审计门禁）标记 W18-F05 已本地落地、首次 CI 待验；§8.10 待办 2 更新为本地门禁已落地、以首次 CI 绿为最终验收；§8.11 登记门禁设计 / 本地实跑 / allowlist 台账 / 缺口风险；plist 3.1.1 遗留保留。 |
| `docs/46-未完成功能实施总规划与并行任务拆解-2026-12-21.md` | 标题 L1；v2.4 当前状态块 L4；版本行 L11；§1.1 基线 L31；§3 表头 L208 与 B-01/B-11/E-19/F-02/F-04/F-05/U00-04 行；§9 标题 L1397 与 W18 补充注 L1416；§10 标题 L1420 与 W18 行 L1437；§11.6 B1 L1546；§11.7 引言 L1553 与 B-01/E-19/F-02/F-04/F-05 行；附录 D v2.4 行 L1395 | 升 v2.4：基线 `main @ c7978db2`；§3/§11.7 相关行标注 D-251 落地口径与剩余边界；§10 增 W18 七切片索引；附录 D 增 v2.4 行；尾部 `**（文档完）**` 保留。未把未完成 / 阻塞项改为无条件通过；历史 v1.x/v2.3 快照块保留。 |
| `docs/04-需求与功能分级.md` | L920（FR-B11）；L917（FR-E19）；L918（FR-F04） | B11 边界列更新为真实只读链路 + 前端入口已落地、其余只读子动作未接线；E19 补 wazero 缓存修复与非 race 46 PASS / 0 FAIL / 7 SKIP、race 阻断；F04 标题与结论补 00158 纳入演练。未发明新决策。 |
| `docs/06-数据与技术架构.md` | B-11 契约 L238；B-01 coverage L1321；documentparse race 注 L1524 | B11 补真实查询链路 / 404 `grant_item_not_found` / 409 `grant_manifest_mismatch` 审计与前端入口口径；B01 补诚实守卫、OCR 仍待批准；E19 补 `sync.Once` 缓存、非 race 结果与 race / 阶段 C 阻塞。 |
| `docs/16-系统智能体设计.md` | L77（B-11 补注） | B11 守卫落地后口径更新：真实只读链路 + 前端入口已落地；其余只读子动作未接线；写入 / 批量 / 发布不开放。工具目录不新增批量执行工具。 |
| `docs/42-evidence/B-11/second-stage-owner-review-draft.md` | L3（状态段）；L5（口径句） | 状态补 W18 真实只读链路与前端入口落地；口径句改为「外部发布仍未做，真实业务旅程未验」；8 问 owner 结论保留。 |
| `docs/05-业务流程与交互.md`、`docs/35-未完成功能收口清单与完成度.md`、`docs/23-技能系统设计.md` | — | 扫描后与 W18 实际实现无直接冲突，本轮未改。 |

## 4. 切片落地分类与边界（权威来源：docs/90 D-251 复核索引 L3987）

| 切片 | 落地分类 | 关键边界 / 未验项 |
| --- | --- | --- |
| B-11（`e416015b`） | 部分完成（真实只读链路 + 前端入口落地） | apply 查本地库 `work JOIN platform_account` 只读摘要，不调外部 / 模型 / 发布；对象不存在 / 软删除 / 跨工作区 404 `grant_item_not_found` 落 failed 审计 `work_not_found`；创建回填 canonical SHA-256 `item_hash`，apply 重算比对，状态变化 409 `grant_manifest_mismatch` 落 failed；成功返回真实 result 摘要。守卫保留：flag `agent_batch_grant` 默认关、仅 readonly、TTL 15min、上限 20 项、token 仅哈希、单请求单项、无批量工具。前端逐项勾选无全选、逐项执行 / 重试 / 撤销、token 内存一次性展示。**未开放**：写入类、批量草稿入库、外部发布 / 外发、整份清单执行 / 批量确认 / 全选 / 全部执行；建议生成 / 汇总等其余只读子动作未接线。 |
| F-02（`6ce40c44`） | 部分完成（4 条 flake 根治） | 外部导入用例共享工作区夹具清理；`TestComputerCommandOwnership` 补 `other.restore(env)` 修会话泄漏（同时解决 AW11 / CX13 / W16V07）；BE01 记忆置 disabled 清理；`external_imports.go` 幂等回放补 `decodePreviewRecords` 从预览 jsonb 还原 Records。子集 shuffle `-count=5` 45/45；相关回归 / OPT03 / 针对性全过；OPT03 环境负载敏感未硬改，30s statement_timeout 契约不放宽。**未闭环**：全量 `-shuffle=on` 本机未干净跑完（13m12s 中止，11 条非目标失败，需 CI / Linux 干净基线复核）；`env_test.go` 净改动 0，harness 级 guest 自动还原未落地；幂等回放 Records 缺专属回归断言。 |
| F-05（`a00bae8a`） | 部分完成（CI audit 门禁本地落地） | `.github/workflows/ci.yml` 独立 `audit` job（ubuntu-latest 10m；setup-go / pnpm / node；renderer + desktop frozen install；govulncheck v1.11.0；renderer / desktop prod audit；desktop 全量 audit 仅允许 `--allow-ghsa GHSA-rwwr-mcmf-whxp`）；`scripts/ci-audit-gate.mjs`（prod high / critical 阻断；全量仅精确 allowlist；未登记 GHSA 禁豁免；stale allowlist 阻断；工具 / 解析失败封闭 exit 1；用法错 exit 2）；9 例单测全过。本地实跑：renderer prod 0 high / 0 critical；desktop prod 0；desktop 全量 high=1 为已登记 plist 3.1.1 GHSA-rwwr-mcmf-whxp `ALLOWED-KNOWN`。**缺口**：真实 GitHub Actions 尚未触发，首次 CI 绿为最终验收；plist 仍阻塞（Forge / packager 兼容，W17 已回退 5.2.2 / 6.0.1）；未改 package.json / go.mod / go.sum；G-02 未进 CI、独立 go vet 未处理。 |
| B-01（`db5f304b`） | 守卫落地（不接线 OCR） | 保留 `VisibleTextCoverage()==not_scanned`；仅新增 `privacy_test.go` `TestVisibleTextCoverageRemainsHonest` 守卫锁定诚实口径，未改业务源码 / 前后端。**仍需 owner / 产品批准 7 类事项**：外发模型 / 选模费用 / 失败 coverage / OCR 规则范围 / 审计脱敏 / ZIP / Office 内嵌图 / HTML data-URI 范围 / 先更新 docs 04/06/90；不得写通过。 |
| E-19（`f6c4efa3`） | 部分完成（非 race 通过；race 阻断） | 根因为 `runWASIContext` 每次解析重建 wazero runtime 重复 JIT 编译 6.2MB `parser.wasm`，非断言失败；`runner.go` `sync.Once` 缓存 runtime + 编译产物，每次解析仍独立模块实例并 Close 释放内存。完整 `documentparse` 非 race 全套 46 PASS / 0 FAIL / 7 env 门控 SKIP；32MiB 解析 7.27s / 峰值 186.7MiB 达 SLA。**仍阻塞**：`-race` 受本机 worker 256MiB 上限失败（基线同样失败，不记通过）；阶段 C 真机 / 外部发布 / 物理采集 / 真实并发 SLA 仍阻塞；Linux 仅交叉编译。 |
| TAILS（`12d1a3a3`） | 本地交付 | F-04 `f04_migration_drill_test.go` 补 00158：FreshUp version=158 tables_checked=24、LegacyUpgrade 无丢失、DownWithData=REJECTED（拒绝破坏性回滚）、DownEmpty / ReUp PASS；全矩阵 14 规格通过。`scripts/be03-permission-matrix.mjs` 改为退役薄委托层（转发权威 `check-route-permissions.mjs --check`，退出码透传，不再写旧格式产物）；删除 D-224 遗留空目录 `web/`（无跟踪文件）。未动旧 `docs/acceptance/be03-permission-matrix.json/.md`、未扩 GUARD_PATTERNS；E-04 无本地缺口；F-04 00088 生产窗口 / 备份仍外部。 |

## 5. 关键实跑结果（摘自证据报告与 Organizer 复核，未臆造）

- 定向 Go 8 类（TestAgentGrant / C10 / HC28 / F02 目标五条）：`ok ops/internal/app 14.033s` 退出 0。
- HC 全量：`go test ./internal/app -run '^TestHC'` `ok 70.025s`，HC-01～31 全过；B11 报告首轮 7 例 `csrf_invalid` 403 为瞬时污染，复跑未复现。
- privacy / imagemeta：定向 `ok`；documentparse 非race 全套 `ok 50.172s`（46 PASS / 0 FAIL / 7 SKIP）；F04 00158 `ok 10.223s`。
- 路由权限清单：`check-route-permissions.mjs --check` 677 条，未找到 = 0；G-02 `PASS routes=111->140 migrations=111->158 deltas=90 exceptions=2`。
- 门禁脚本单测：`ci-audit-gate.test.mjs` 9/9 PASS；本地 prod / 全量 audit 结果见 §4 F-05。
- renderer：`pnpm test:unit` 529/529 PASS；`pnpm typecheck` `tsc -b --noEmit` 无报错。
- `go vet`：仅既有 `documentparse/wasm_memory_windows.go:71 possible misuse of unsafe.Pointer`，非 W18 引入。

## 6. 未完成项 / 外部阻塞 / 待后续

- **真实外部资源与复验**（保持不写通过）：真实账号 / 平台 / 凭证 / 真机 / 证书 / 物理环境 / 生产通道 / 人工盲评 / 团队数据 / 真实模型；真 Chrome / MFA / 真站（E-14）；macOS 打包（E-09）。
- **F-05 剩余**：plist 3.1.1 仍 1 high，待上游 Forge / packager 升级携带兼容版本；真实 GitHub Actions 尚未触发，首次 CI 绿为最终验收；G-02 未进 CI、独立 go vet 未处理。
- **F-02 剩余**：全量 `-shuffle=on` 需 CI / Linux 干净基线复核；11 条非目标失败各自切片或干净基线定位；harness 级 guest 自动还原未落地；幂等回放 Records 缺专属回归断言。
- **E-19 剩余**：`-race` 全套件受本机 256MiB worker 上限阻断（基线同样失败，不记通过）；阶段 C 真机 / 外部发布 / 物理采集 / 真实并发 SLA 外部阻塞。
- **B-01 剩余**：OCR / vision 外发未接线，7 类事项待 owner / 产品批准并先登记 docs 04/06/90；未批保持缺口记录，不伪造扫描覆盖。
- **B-11 未做**：写入类 / 批量草稿入库 / 外部发布仍不开放；建议生成 / 汇总等其余只读子动作未接线；真实业务旅程未验。
- **RC 冻结 / 明确不做 / 暂缓**：B-09、D-03、E 系列 RC 冻结、C-02/C-07/C-08/D-04、A-03/F-06 豁免 W18 不碰；A-03/F-06 豁免不写通过。
- **文档提交后**：最终文档提交哈希由 Organizer 补登；本轮不臆造。`docs/46` 仍未跟踪留工作树。

## 7. 合规核对

- 未新增「全部执行」按钮 / 接口；写入只能逐张确认；HC-01～31 不删 / 不跳 / 不放宽；外部发布 / 写入永不无人值守批量自动执行；B-10 只读 + 提案红线不变；定时任务不借 B-11 授权模型绕过。
- 本轮未修改业务源码、锁文件、迁移、测试、workflow；未 `git add` / `commit` / `push`；受保护未提交文件原样保留。
