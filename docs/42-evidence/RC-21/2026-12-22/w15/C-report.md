# W15-C 报告：E-04 测试债归口更新 + W14 四路报告 / L1–L5 本地可继续项扫描

- 任务编号：W15-C
- 基线：`main` HEAD `953628a6`（2026-12-22，本机 Windows）
- 输入：`docs/46-未完成功能实施总规划与并行任务拆解-2026-12-21.md` v2.0 §11.4 L1–L5；`docs/42-evidence/RC-21/2026-12-22/w14/{A,B,C,D}-report.md`；`docs/08-开发与测试计划.md` E-04 测试债登记表与 W1–W14 记录
- 边界：BE-03 由 W15-A、F-05 由 W15-B 承接，本报告不重复；未修改 `docs/08`、`docs/46`、`docs/28`、`docs/acceptance/route-permissions.json`、`desktop` plist、`.gitignore`、`AGENTS.md`、`需求.txt`、`debug.log`；未 `git add/commit/push`。
- 工作树既有未提交改动（`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`.gitignore`、`AGENTS.md`）按红线原样保留，未覆盖、未回退。

## 1. E-04 测试债归口核对结论

### 1.1 登记表条目逐项核对（`docs/08` L6923–6930）

| # | 登记条目（原口径） | 当前证据（HEAD 953628a6 核对） | 判定 | 建议归口去向 |
|---|---|---|---|---|
| 1 | CF-AW-06 → E-03：真实模型 / 物理环境 / 旧二进制回退未跑 | AW13 6/6 PASS（`aw13-w13/stdout.log`）仅为部分真实模型证据；`docs/08` W13-P0-3 明确 E-19 阶段 C 未关闭；A-report §4.2 列 6 项外部前置（真实工具模型旅程、跨设备物理竞态、完整发布矩阵 / 旧二进制回退、物理 DPI/IME/读屏、真实 Electron 物理环境、图片另用 vision 模型完整旅程） | **仍跟踪，未解决** | E-03（外部真实模型 / 物理环境 / 发布矩阵）+ E-19 阶段 C；E-04 不再重复挂测试债 |
| 2 | CF-AW-09 → E-03/E-12：完整桌面 E2E 矩阵未补 | W10 三项目分批实跑：desktop-renderer 267 条（257/9/1）、shared-scenarios 83 条（79/2/2）、windows-electron 125 条（117/3/5）；W14-D 未跑全量桌面 E2E | **仍跟踪** | E-12（本地全量回归）+ E-03（真实桌面物理环境） |
| 3 | CF-P2-QA-05 已复核无重复缺口；真实浏览器 500/超时/CORS 错误态未跑 | 既有 `renderer/tests/ops-strategy-history.test.mjs` 等存在；真实浏览器错误态归属 R01–R05 真实旅程，外部前置未解除 | **静态清单部分已闭环；错误态未验** | R01–R05 / E-03 外部项；E-04 无需再挂测试债 |
| 4 | 全量 Go 定向回归 → E-12：干净树全量 `go test ./...` 串行复跑 + HC-01～31 全量 | W8 全量 `go test ./...` EXIT=0、全部 package `ok`（`docs/08` L7130；当时树含既有未提交改动）；W14-D `TestHC` PASS 97.274s、`TestE19` PASS 10.695s；剩余：干净树串行复跑并留长套件记录 | **部分闭环；仍挂长回归** | E-12（干净树全量 Go / HC 复跑） |
| 5 | renderer 单测：W1 收口 407，随 WIP 复跑 | W14-D `pnpm --dir renderer test:unit` 511/511 PASS；本轮 C 定向复跑 video-review + b16-metric-unit 9/9 PASS、E2E 边界守卫 7/7 PASS（见 §5） | **当前证据已闭环** | E-04 可降级为"随改动复跑"，不单独挂测试债；稳定性观察随 WIP |
| 6 | 桌面全量 E2E → E-12：未一次性全量串行跑 | W10 分批；W14 未跑全量；`-shuffle=on` 两轮未跑（D-report §3.2 F-02） | **仍跟踪** | F-02 / E-12（全量桌面 E2E + shuffle 两轮） |
| 7 | 真实平台 / 真实模型 → E-03：不与本地回归混报 | W11/W12/W13 本机网关（`127.0.0.1:3425`）证据均标注"本机网关、非外部官方 API"；真实账号 / 平台 / 凭证 / 成员现场仍阻塞 | **仍跟踪** | E-03（外部） |
| 8 | Flaky 与共享测试数据 → E-12 | W6/W7/W8 已修一批（launch 竞态、iOS 源占位、G-01 代理、R26 超时放大等）；剩余偶发点见 §1.2；HC26 422 瞬时根因未正式关闭；共享 fixture 形态字段待 D-232 数据迁移后回填 | **仍跟踪** | E-12（flaky 复跑 / 根因闭环）；共享 fixture 迁移另归 D-232 后续工单 |

### 1.2 `docs/46` §1026 E-04 范围内其余条目核对

| 条目 | 现状核对（本机源码 / 配置） | 判定 | 建议归口 |
|---|---|---|---|
| agent-documents 23 例环境失配（DOC-DRV-01） | spec 仍在主配置清单（`renderer/playwright.config.ts:146`）；根因为 AddMenu 浮层失效待 UI 演进收敛后判定；`docs/design/closure-blocker-list.md` §5 已登记（`CF-P2-DOC-DRV-01`） | **仍跟踪** | F-02 / E-04，待 E-03 UI 演进判定；28 处"添加附件"适配属演进后测试重写 |
| agent-ot06-old-ui.spec.ts 不在主配置 project | 专用 `renderer/playwright-ot06.config.ts` 存在（Test-Path = True）；W9 记录专用配置实跑 2 passed（`w9-e2e-ot06-rerun4.log`）；CI `ci.yml` e2e job 只跑 `desktop-renderer` + `desktop-renderer-shared-scenarios`（L261），专用配置未进 CI；去留 / CI 收口决策未定 | **部分闭环；决策待办** | E-04 / F-02：UINT 裁决"保留专用配置 + CI 收口"或删除；裁决前不在主配置白名单 |
| 7 例 UIA opt-in skip 闸口映射 | 逐条核对源码：① `g8-export-electron.spec.ts:84` `OPS_QA26_NATIVE_SAVE_DIALOG !== '1'`（另含 win32 平台闸）；② `g1-setup.spec.ts:9/10` `OPS_E2E_PROD === '1'` + `OPS_QA26_G103_SETUP !== '1'`；③ `g1-public-preview-electron.spec.ts:34/35` `OPS_E2E_PROD === '1'` + `OPS_QA26_G104 !== '1'`；④ `tpl-library.spec.ts:12` `OPS_E2E_TPL_LIBRARY !== '1'`；⑤ `platform-intents-real-electron.local.spec.ts:40` `OPS_E2E_PLATFORM_URL`（真实平台 URL）；⑥ `plugins-settings.spec.ts:33` plugin_mcp 运行时闸门（超管 DB 种子由 ops-e2e env 完成）；⑦ `cx19-formal-download-journey.spec.ts:49` `OPS_CX_FORMAL_DOWNLOADS=1` + 扫描器健康双门禁 | **映射已可落地，尚未登记进 E-04 表** | E-04 补记映射；用例启用前置分别归 B-12/B-07、UC-09-1、A-07、CX19、B-02 对应 UINT |
| agent-routines.spec.ts:818 409 | eddff81f 修复；W1 F-00 记录通过（`f00-agent-routines-818.log`）；W7 B-10 回归 PASS（`docs/08` L6942） | **已闭环**（证据在 docs/08 W1 行） | E-04 可销项 |
| Linux W00 快照 5 张 | W13 F-02 Linux Playwright 容器 16/16，5 张 Linux 快照更新并干净容器复验通过（提交 `a6822285`，`p2-w13/f02-linux-visual-verify.log`） | **已闭环** | E-04 / F-02 可销项 |
| HC26 422 瞬时根因 | W8 修 AG06 UUID 误判（`0ba71aaf`）；W14-D HC 套件一次全绿；根因未正式关闭，需干净树 ≥3 次复跑确认；不写"已关闭" | **部分闭环** | E-12 长回归 |

### 1.3 编号消歧（避免合并时误挂）

- `docs/08` L238 `EX-E-04`（DEV-V311 "待核实"逐个处理）与 L4512 "E-04 派发注释对齐 running" 是历史任务编号，**与本测试债 E-04 工单不是同一对象**，归口更新时不要并表。
- 剩余偶发 flaky 点位（本机核对 spec 均存在）：`agent-p0-ot01-perf.spec.ts:8`（OT-01 性能阈值）、`qa26-b1-endform-desktop.spec.ts:44`（G2-11 桌面 admin 门禁）、`desktop-agent-account-model.spec.ts:4`（模型供应商自检）；W10 隔离复跑记录另列 `agent-events.spec.ts:186`、`agent-documents.spec.ts:503`（单并发通过，判并发偶发）。

## 2. 建议 `docs/08` 补记文本（草案，供 Organizer 统一合并，本轮未直接改 docs/08）

> 以下为建议登记口径，措辞与编号以合并时为准；不代表已获准修改需求或架构。

```text
### E-04 测试债归口复核（2026-12-22，W15-C，基线 953628a6）

- **已闭环销项**：agent-routines.spec.ts:818 409（eddff81f 修复，W1 F-00 与 W7 B-10 回归证据在档）；Linux W00 5 张快照（W13 F-02 Linux 容器 16/16 复验通过）。
- **降级为随改动复跑**：renderer 单测当前 511/511 PASS（W14-D），不再单独挂测试债；稳定性随后续 WIP 复跑。
- **仍归 E-12**：干净树全量 `go test ./...` 串行复跑与 HC-01～31 全量长回归（W8 全量 go test 与 W14-D HC 一次全绿为部分证据）；桌面全量 E2E 一次性串行跑与 `-shuffle=on` 两轮；剩余 flaky 点位（agent-p0-ot01-perf:8、qa26-b1-endform:44、desktop-agent-account-model:4、agent-events:186、agent-documents:503）隔离复跑与根因闭环；HC26 422 瞬时根因需干净树 ≥3 次复跑确认后方可关闭。
- **仍归 E-03**：CF-AW-06 真实模型 / 物理环境 / 旧二进制回退；CF-AW-09 真实桌面物理环境；真实平台 / 真实账号 / 凭证 / 成员现场；R01–R05 真实浏览器旅程。本机网关证据不等同外部官方 API 验收。
- **仍归 F-02 / E-04**：agent-documents 23 例环境失配（DOC-DRV-01）待 UI 演进收敛后判定；agent-ot06-old-ui.spec.ts 专用配置去留与 CI 收口待 UINT 裁决。
- **opt-in skip 闸口映射补记**：g8-export-electron:84 `OPS_QA26_NATIVE_SAVE_DIALOG`；g1-setup:9/10 `OPS_E2E_PROD` + `OPS_QA26_G103_SETUP`；g1-public-preview:34/35 `OPS_E2E_PROD` + `OPS_QA26_G104`；tpl-library:12 `OPS_E2E_TPL_LIBRARY`；platform-intents-real-electron:40 `OPS_E2E_PLATFORM_URL`；plugins-settings:33 plugin_mcp 运行时闸门；cx19-formal-download-journey:49 `OPS_CX_FORMAL_DOWNLOADS=1` + 扫描器健康。用例启用前置归对应 UINT，不在 E-04 挂债。
- **共享 fixture 形态字段**：待 D-232 数据迁移后回填，另归后续工单，不计入 E-04。
```

## 3. L1–L5 与 W14 A/B/C/D 本地缺口扫描（去重后）

### 3.1 已分配、本轮不重复

| 项 | 承接 | 证据锚点 |
|---|---|---|
| BE-03 路由权限清单漂移 652→677（25 新增 / 0 移除，`--check` exit 1） | W15-A | D-report §3.1；`docs/46` §11.4 L1；脚本 `w14/w14_d_route_diff.mjs`；`docs/acceptance/route-permissions.json` 未覆写 |
| F-05 依赖安全整改（docs/28 fixed=47 vs API fixed=46 差 1；desktop/renderer audit 汇总） | W15-B | D-report §3.2；`docs/46` §11.4 L2；w15 目录既有 `dependabot-fixed.tsv` / `*-audit.log` |

### 3.2 扫描出的其他条目（逐项判定本地可独立性）

| # | 条目 | 证据锚点 | 本地可独立完成？ | 建议优先级 | 归口 / 前置 |
|---|---|---|---|---|---|
| 1 | `web/dist/` 空残留目录清理（`web/` 已按 D-224 物理删除，`git ls-files web` = 0，磁盘仅剩空 `web/dist/`；`.gitignore` 未显式忽略；边界守卫不检查磁盘空目录） | D-report §3.3 C-08；本机 `Test-Path web` = True、目录为空 | **静态清理本地可做**，但属文件系统删除且本轮写集限定为独立新文件，保守未执行 | P3 | 归 UINT 清理波；删除前复核无任何脚本 / 配置引用 `web/dist` 路径 |
| 2 | B-08 39 项 T-SK 断言清单提取与现状勾验（静态清单部分可本地先产；补测须主窗口确认规则去留） | B-report §4.5；C-report §3.3；`docs/46` §6.2 B-08 | 仅静态清单可本地做；断言补测被主窗口确认闸门阻塞 | P2 | UINT 技能系统收口；E-04 不重复挂债 |
| 3 | UC-09-1 平台 × 能力矩阵只读清单（16 平台 × 分类 / 形态 / 授权 / 接入状态） | B-report §4.5、§5.1 | 只读梳理可本地做；回写共享 docs 归 UINT | P3 | UINT 文档回写；不在本轮写集 |
| 4 | docs/18 / 06 / 04 / 35 / 22 状态滞后回写（B-07 模板字段、CX19 状态、UC-09-1 清单、B-15 口径等） | B-report §5.4；C-report §3.2；A-report §2.1；`docs/46` §11.4 L5 | 本地可做但属 L5 共享 docs 回写，Organizer 统一合并 | P2 | L5 文档回写；本轮不改 docs |
| 5 | A-07 无独立真实模型入口（`synthesizeIntelligenceSignal` 仅 `buildIntelSynthesis(sig)` 确定性规则，无 `runAI/aiTask` 独立入口） | B-report §4.1；C-report §1.4；`docs/08` W13-P1 §4 | 否：新增真实模型入口属功能设计与 owner 决策 | — | E-03 / owner 决策 |
| 6 | B-15 人工盲评；B-08 真实团队采用率对照；R01–R05 真实浏览器旅程；E-19 阶段 C 物理环境 / 发布矩阵；AW13 失败旅程（J1/J2/J3/J5）后续复跑 | A-report §4；C-report §3.3；D-report §3.3；`docs/08` W13/W14 未验证项 | 否：外部真实数据 / 真机 / 浏览器 / 团队使用前置 | — | 保持阻塞，不伪造 |
| 7 | F-02 UIA opt-in 收敛、AddMenu 浮层失效判定、全量 shuffle 两轮 | `docs/46` §11.4 L3；D-report §3.2；C-report §3.3 | 否：待 E-03 UI 演进决策 + 全量 E2E 环境 | — | E-03 决策 / F-02 长回归 |
| 8 | CI 无依赖 audit 闸；server job 无独立 `go vet` 步骤 | D-report §3.2 F-05 | 否：属 F-05 写集，本轮不重复 | — | W15-B |
| 9 | agent-documents 23 例测试重写 | `docs/design/closure-blocker-list.md` §5；`docs/46` §1026 | 否：待 UI 演进收敛后判定，非本地先行项 | — | F-02 / E-04 |
| 10 | D-02 视频复盘前端单测 | B-report §2 D-02 行记"暂无 `video-review.test.mjs`" | **经核对不构成缺口**：`renderer/tests/video-review.test.mjs` 已存在并通过（§5）；E2E `d02-video-review.spec.ts` 亦在；B-report 该句为陈旧表述 | — | 无需动作 |

## 4. 本轮代码 / 测试改动判定

**未做任何代码或测试改动。** 理由：

1. 四路 W14 报告与本机源码核对后，未发现"明确且与 W15-A / W15-B 写集互不重叠"的纯本地生产代码缺口；已登记的本地可做项要么归属 L5 文档回写（Organizer 合并），要么被 owner 决策 / 外部前置 / 主窗口确认闸门阻塞。
2. 候选独立测试补充（如 shared 纯函数边界用例）缺乏报告或源码标注的明确缺口证据，属推测性补测，按"没有足够把握不擅改"原则不新增；本轮未使用 `w15_c_` 前缀新测试文件。
3. `web/dist/` 空目录清理为文件系统删除，不在"独立新文件"写集内，仅列建议（§3.2 #1）。
4. 未触碰共享契约、数据迁移、功能开关、受保护测试与受保护 docs。

## 5. 实跑记录（本机定向复跑）

| 命令（cwd `renderer/`） | 结果 | 耗时 | 说明 |
|---|---|---|---|
| `node --test tests/e2e-boundary.test.mjs` | **7/7 PASS**，0 failed | 475.1 ms | E2E 边界守卫：禁 web/ 引用 / 禁废弃端口 / 禁越出仓库根 / 禁写 output 根层 / 产物子树 |
| `node --test tests/video-review.test.mjs tests/b16-metric-unit.test.mjs` | **9/9 PASS**，0 failed | 218.2 ms | D-02 视频复盘纯函数 5 例 + B-16 指标单位可访问名 4 例 |

未执行并说明原因：

- 全量 renderer 单测：沿用 W14-D `511/511` 证据（`w14/d-report.md` §1），本轮未重跑长套件。
- 全量 Go / HC 套件：本机 5440 PostgreSQL 未监听（`Get-NetTCPConnection -LocalPort 5440` 无 LISTEN），`server/internal/app` 测试依赖 DB 夹具；本轮不起服务、不重跑 Go 长套件，沿用 W8 / W14-D 既有证据。
- 全量桌面 E2E、shuffle 两轮：耗时过长且属 E-12 / F-02 长回归，本轮不跑。
- 真实模型 / 真实平台 / 真机 / 正式环境：外部前置，保持阻塞。

## 6. 未验证项与已知风险

- E-04 登记中"干净树全量 Go 串行复跑"尚未在干净工作树下执行；当前 Go 绿证均在含既有未提交改动的树上取得，不能据此写"干净树回归通过"。
- HC26 422 仅一次全绿，根因未闭环；§2 草案口径未将其标记关闭。
- `agent-ot06-old-ui.spec.ts` 专用配置未进 CI，CI 与本机覆盖范围不一致；去留待 UINT 裁决。
- §3.2 #1 空目录清理未执行，`web/dist` 磁盘残留仍在；删除前应复核无路径引用。
- 本机网关（`127.0.0.1:3425`）所有证据不代表外部官方 API 验收。

## 7. 产物

- 本报告：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-22\w15\C-report.md`
- 代码 / 测试文件改动：无
- Git：未 add / commit / push
