# W19 CI 核查与修复证据（2026-12-23）

## 1. 触发基线

- 推送基线：`575c785e`（W18 文档回写，已 push 到 `origin/main`）。
- GitHub Actions Run：`51274586258`（overall `failure`）。
- 作业结果（`gh run view 51274586258 --json status,conclusion,jobs`）：
  - `audit`：success
  - `desktop`：success
  - `desktop-e2e`：success
  - `e2e (1)`：success
  - `e2e (3)`：success
  - `server`：failure
  - `e2e (2)`：failure

## 2. 失败 1：server / `TestW16ACDIntelligenceSourceOwnerOnlyBoundary`

- 日志位置：`server-job-logs.txt`（job 158387260854，完整日志）。
- 失败现象：
  - `--- FAIL: TestW16ACDIntelligenceSourceOwnerOnlyBoundary (0.00s)`
  - `w16_acd_intelligence_role_test.go:23: owner create: 500 {"error":{"code":"internal","message":"服务器内部错误，请稍后重试"}}`
- 根因：测试库 `ops_test` 由同一测试二进制内所有用例共享；用例固定使用 `subreddit=LocalLLaMA, sort_mode=rising`，与同包 `TestIntelligencePresetsAndSourceValidation` 先行创建的同一 `(workspace_id, subreddit, sort_mode)` 记录撞迁移 00147 的唯一约束 `UNIQUE (workspace_id, subreddit, sort_mode)`，`createIntelligenceSource` 插入失败返回 500。单独运行该用例不撞数据，故本地单测未见。
- 复现与修复验证：
  - 修复前按顺序运行 `TestIntelligence...|TestW16ACDIntelligenceSourceOwnerOnlyBoundary` 的复现思路与唯一约束/预设测试数据核对（CI 失败日志为直接证据）。
  - 修复：用例改用唯一 `subreddit = "W16ACD_" + uuid.NewString()[:8]`，保留原有 owner 创建 200 / editor 403 等全部断言，不放宽、不跳过。
  - 本地实跑：`go test ./internal/app -run '^(TestIntelligence|TestW16ACDIntelligenceSourceOwnerOnlyBoundary)' -count=1 -v` → 5 个用例 PASS（`EXIT=0`，7.902s）。
- 修复提交：`3133796e`（`server/internal/app/w16_acd_intelligence_role_test.go`）。

## 3. 失败 2：e2e (2) / 5 个 Linux visual baseline

- 日志位置：`e2e-2-job-logs.txt`（job 158387261200，完整日志）。
- 失败用例（5 个）：
  1. N02 扩展侧边对话（`n02-sidepanel-400x900`）
  2. N02 扩展侧边对话·未配对（`n02-sidepanel-unpaired-400x900`）
  3. N03 扩展配对弹窗（`n03-popup-284`）
  4. N03 扩展配对弹窗·未配对短码（`n03-popup-unpaired-284`）
  5. N04 浏览器桥诊断（`n04-diagnostics-860`）
- 根因：
  - CI 实际截图 `n02-sidepanel-400x900-actual.png` 的 SHA-256 与 W13 更新前旧快照（`a6822285^`）相同、与 W13 在本地 Linux 容器生成的新快照不同；说明 W13 本地容器字体/渲染与 GitHub `ubuntu-latest` runner 不一致，W13 提交的 5 张 Linux 快照在 CI 下不匹配。
  - 截图/差异证据保留在 `e2e2-visual-evidence/`（15 张 actual/expected/diff）。
- 修复：
  - 触发官方 workflow `Visual Baseline Snapshots`（`gh workflow run visual-baseline.yml -f update=true --ref main`），Run `51277697562` 在 GitHub runner 重新生成全部 18 张 Linux 快照，结论 success；artifact `visual-baseline-linux` 保存至 `visual-linux-official/`。
  - 与当前仓库快照逐张比对：18 张中恰有上述 5 张不同，其余 13 张一致；将 5 张官方 runner 快照替换入 `renderer/e2e/visual-baseline.spec.ts-snapshots/`，未放宽任何断言、未修改视觉基线用例逻辑。
- 修复提交：`3133796e`（5 张 Linux 快照）。

## 4. 远程 “2 vulnerabilities（1 critical / 1 high）” 核查

- `gh api repos/Siblingsl/ops/dependabot/alerts?state=open` → `[]`（当前 open = 0）。
- 历史告警：
  - #54 `vite` critical `GHSA-p4f5-76q4-ffq7`（renderer lock）：`state=fixed`，`fixed_at=2026-12-23T07:19:36Z`
  - #55 `es-toolkit` high `GHSA-mc5p-3gj7-h877`（desktop lock）：`state=fixed`，`fixed_at=2026-12-23T07:19:36Z`
  - #53 `plist` high `GHSA-rwwr-mcmf-whxp`：`auto_dismissed`（本地 desktop 全量 audit 仍按 `KNOWN_ALLOWLIST` 精确豁免）
- 结论：远程提示的 1 critical + 1 high 对应此前 W17/W18 已修复的 `vite` / `es-toolkit`，本次推送后 GitHub 已标记为 fixed；与本次 `audit` job 结果无关。基线 Run `51274586258` 的 `audit` job 为 **success**（未放宽未登记漏洞阻断原则）。`docs/28` 按此实况更新。

## 5. 本轮修复后复验

- 本地：
  - ACD 顺序回归定向 PASS（见 §2）。
  - 视觉快照差异核对：官方 runner 18 张 vs 当前仓库 18 张，仅 5 张不同并已替换（见 §3）。
  - 组织者串行全量验证见 `../organizer-verification.md`；renderer 单测/类型检查/G-02/路由守卫通过。
- 远程复验（修复提交及 W19 全部提交已推送 `575c785e..38ee6736`；未 force push）：
  - GitHub Actions CI Run **`51287261113`**（`headSha=38ee6736`）→ **overall success**。
  - 7 个 job 全绿：`server` success、`audit` success、`desktop` success、`desktop-e2e` success、`e2e (1)` success、`e2e (2)` success、`e2e (3)` success。
  - 说明：上一轮失败的两个 job（server 的 ACD 唯一约束失败、e2e (2) 的 5 张 Linux 视觉快照失败）在本轮 GitHub runner 上均验证通过。
  - 同 push 的 `Dependency Graph` Run `51287265705` success；`Deploy` Run `51287261186` 在收口时仍 in_progress（部署流水线不属于 build/test/audit，未记为 CI 失败或通过）。

## 6. docs-only 提交后的 CI 复验与 B-06 共享并发修复

- `9f7dbdce`（W19 CI 复验文档补登）触发 CI Run `51289896618`：`audit` / `desktop` / `desktop-e2e` / `server` / `e2e (1)` / `e2e (2)` 均 success，仅 `e2e (3)` failure（1 failed / 60 passed，5.1m）。
- 失败现场（`docs-run-e2e3-fail.log`）：`renderer/e2e/b06-conversation-share.spec.ts:75` 创建共享返回 500，服务端日志 `ERROR 请求处理失败 ... route=/api/v1/agent/conversations/{id}/shares err="ERROR: could not serialize access due to concurrent update (SQLSTATE 40001)"`。
- 根因：`server/internal/app/conversation_share.go` 的创建与撤销事务均显式使用 `pgx.RepeatableRead`，但逻辑只是单条 `INSERT ... ON CONFLICT DO UPDATE` 或条件 `UPDATE ... WHERE revoked_at IS NULL` 加审计，无快照读需求；用户双击/请求重试导致同键并发 upsert 时，后到事务等待先到事务提交后触发序列化失败，将本可幂等的创建变成 500。
- 修复：两处事务改为语句级 `pgx.ReadCommitted`（不改变 upsert / 条件撤销的幂等语义）；新增 `TestConversationShareConcurrentUpsertAndRevoke`（6 并发创建全部 200；6 并发撤销 1 个 200、5 个 409「共享已撤销」），与既有 `TestConversation(Share|Export)` 一并复跑 PASS（日志 `../organizer-verification/b06-share-recheck.log`）。
- 该次本地定向复验仅覆盖共享/导出 handler 与真实 Postgres 并发；完整 e2e (3) 与其余 CI job 由修复提交后的 GitHub Actions 复验确认。