# W14 并行 C：内容 / Agent / 渲染 / 模板类未完成项逐项盘点报告

- 任务：W14 并行 C（`docs/46` B-01~B-09、B-12~B-16）
- 日期：2026-12-22（Asia/Shanghai）
- 盘点范围：B-01、B-02、B-03、B-04、B-05、B-06、B-07、B-08、B-09、B-10、B-12、B-13、B-14、B-15、B-16；B-11 仅出配合流程（不开工）；B-09 仅出流程（RC-14 冻结）。
- 读取基线：`docs/46` §3 状态表、§6.2 方向 B 卡片、§7.1/§7.2 决策与阻塞；`docs/04/05/06/08/16/18/23/24` 相关条目；当前 `server/`、`renderer/`、`shared/`、`tools/office-render/` 源码与既有测试。

## 0. 本轮边界与口径（W14 决策）

- 未触碰真实账号 / 平台 / 凭证 / 真机 / 正式环境 / RC 冻结项 / 红线项。
- 未伪造、未放宽断言、阈值或人工盲评结论；规则代理结果不等同人工盲评。
- A-03 / F-06 的 ≥8h 长跑与真实平台采集已由用户豁免，**本报告不写通过**，仅登记未验证。
- 未修改 `docs/08`、`docs/46`、`AGENTS.md`、`.gitignore`、受保护测试、W13 已提交证据；未执行 `git add/commit`。
- 本轮未触碰平台采集、桌面 E2E、安全依赖整改域；未跑长套件、未起长期后台服务。
- 判定分类：**已交付（本地）** / **本地可补（本轮已处理）** / **外部阻塞** / **owner 决策** / **红线冻结**。

## 1. 测试与基线执行记录

### 1.1 本轮定向测试结果

| 范围 | 命令 | 结果 |
|---|---|---|
| Go 纯包（隐私元数据 / 布局渲染） | `go test ./internal/domain/privacy/... ./internal/layout/...` | `ok`（隐私 imagemeta + 布局渲染夹具） |
| Go app 包（B-01~B-08、B-10、B-12~B-16 定向组） | `go test ./internal/app -run 'Test(CXVisualDNA\|ConversationShare\|AgentRoutine\|ValidateLongImage\|PrivacyHealth\|Naturalize\|ContentConversion\|LayoutTemplate\|CreationTemplate\|SkillAB\|ComboCategories\|SkillInstructionOverlap\|SuggestedExclude\|DEEP03Combo\|DEEP03SkillOutcome\|B16\|MetricManualEntry\|XhsShare\|AutoMetric)' -count=1 -timeout 5m` | `ok ops/internal/app 14.252s` |
| B-13 CLI（`cmd/ops`） | `go test ./cmd/ops -count=1` | `ok ops/cmd/ops 0.174s` |
| 渲染器 B 域单测 | `node --test tests/naturalize-panel.test.mjs tests/b14-content-conversion.test.mjs tests/b12-layout-templates.test.mjs tests/b16-metric-unit.test.mjs tests/template-library.test.mjs tests/review-unit-entry.test.mjs` | `1..37`，pass 37 / fail 0 |
| B-15 规则代理脚本单测 | `node --test scripts/regression-eval.test.mjs` | `1..7`，pass 7 / fail 0 |

### 1.2 本轮未执行（登记为未验证，不假通过）

- 桌面 E2E 全量与视觉基线复跑（`renderer/e2e/`）。
- 真实平台采集、真实账号 / 真机关联验收。
- A-03 ≥8h 长跑、F-06 ≥8h 长跑与断服恢复（用户豁免，保持阻塞/未验证）。
- 真实模型网关的扩样抽检（本轮仅复核 W13 已归档证据，未新造稿）。

### 1.3 本地改动文件结论

**本轮在 B 域未产生新的代码改动**：逐项核对后，先前波次（W3/W7/W9/W11/W13）已把内容/写作/Agent/模板渲染范围内可本地闭环的缺口补齐；本轮未发现仍可在不触红线、不依赖外部输入的前提下最小实现的真实缺口。未新增 `w14_c_` 前缀源码/测试文件。

> 说明：工作树中存在其他并行子代理的在途文件（如 `server/internal/app/w14_b_external_imports_test.go`、`w14_d_*` 日志、`A-report.md`），本轮未读取改写、未覆盖、未删除。

## 2. 逐项判定（B-01 ~ B-16）

判定依据列给出：源码路径、测试锚点、`docs/46` 卡片锚点。

### B-01 图片隐私元数据扫描（EXIF / 可见文字）

- **判定**：已交付（本地）；可见文字 OCR 与真实平台下载对比为外部阻塞。
- **本地依据**：
  - 规则/解析：`server/internal/domain/privacy/imagemeta/imagemeta.go`（EXIF/方位/相机/软件/位置等字段归一；隐私报告 `ScannerOK`、`PolicyReady`、`Errors`、`Warnings`、`ReportHash`）。
  - 报告字段：`server/internal/domain/privacy/privacy.go`（`ImageMetadata`、`VisibleText` 覆盖度；可见文字固定 `not_scanned`，未假装已扫描）。
  - 锚点：`docs/46` §6.2 B-01（UB-01-1~4）、`docs/24` 隐私扫描条目（可见文字未接 OCR 路由的口径声明）。
- **残留缺口 / 阻塞**：
  - 可见文字扫描依赖既有视觉/OCR 路由；当前仓库无独立 OCR/视觉文本提取服务（已检索 `server/` 无 `ocr/vision` 文本提取入口），不可本地单方接线。
  - 真实平台下载图与本地扫描结果对比未验（需真实账号/平台）。
- **本地可做**：无（不补造 OCR 依赖）。

### B-02 隐私健康模型与下载闸门

- **判定**：已交付（本地）；完整卡片组正式下载与真实预览对比外部阻塞。
- **本地依据**：
  - 健康模型：`server/internal/app/cx_privacy_health.go`（扫描器健康判定、可下载条件聚合）。
  - 下载闸门：`server/internal/app/cx_build_downloads.go`（`cxBuildDownloadGate`：built 态、未过期、manifest 哈希有效、扫描器健康、隐私未 block、警告项可确认；`cxFormalDownloadsEnabled()` + `cxPrivacyScannerHealthOK()` 双条件解除）。
  - 测试锚点：隐私健康/下载闸门相关定向组（本轮 1.1 已跑绿）。
  - 锚点：`docs/46` §6.2 B-02（UB-02-1~4）。
- **残留缺口 / 阻塞**：
  - 正式下载闸门默认关；打开闸门属 owner 验收动作。
  - 真实成品预览与下载对比未验（真实平台/桌面环境）。

### B-03 长图尺寸与分段校验

- **判定**：已交付（本地）；真实平台渲染比对外部阻塞。
- **本地依据**：
  - 校验：`server/internal/app/cx_artifact_validate.go`（`ValidateLongImageDimensions`、`ValidateLongImagePNG`、`ValidateLongImageReceiptSegments`；宽/高边界与分段回执校验）。
  - 测试：`cx_artifact_validate_test.go`（`TestValidateLongImageDimensionsBoundaries`、`TestValidateLongImagePNGHappyPathAndSegmentFailure`、`TestValidateLongImageReceiptSegments`）。
  - 锚点：`docs/46` §6.2 B-03。
- **残留缺口 / 阻塞**：真实平台长图渲染边界与分段效果比对未验。

### B-04 视觉 DNA（配色/字体/水印/Logo）

- **判定**：已交付（本地）；真实 DNA 渲染产物未验。
- **本地依据**：
  - 源码：`server/internal/app/cx_visual_dna.go`（DNA 参数、Logo/水印配置、CAS 版本回滚、只读历史、账号/工作区作用域、越权 token 拒绝）。
  - 测试：`cx_visual_dna_test.go`（5 个用例：CAS 回滚/只读、并发 CAS、隔离出 Agent 工具、不安全 token 与作用域拒绝、Logo 作用域与启用账号）。
  - 锚点：`docs/46` §6.2 B-04；W9 `cx08-visual-dna` E2E 历史证据。
- **残留缺口 / 阻塞**：DNA 合成到卡片/封面成品的真实渲染产物、`options.cards` 采纳映射未在真实平台/成品环境验。

### B-05 去 AI 腔自然化（规则 / 建议 / 台账）

- **判定**：已交付（本地）+ **owner 决策**（规则是否外置，见 §3.4）；真实模型改写质量未对比。
- **本地依据**：
  - 规则库（纯函数）：`server/internal/app/naturalize_rules.go`（7 条规则 + `repeated_pattern` 重复句式；`AnalyzeNaturalize`、`naturalizeSummary`、`naturalizeRuleLabel`）。
  - 服务端：`server/internal/app/naturalize.go`（`/works/{id}/naturalize/analyze`、`/naturalize/suggest`、建议入库、侧栏台账、快照路径；逐篇、不新增发布链路）。
  - 前端：`renderer/.../NaturalizePanel.tsx`；单测 `renderer/tests/naturalize-panel.test.mjs`（本轮 37/37 绿）。
  - 测试：`naturalize_test.go`（规则命中、建议结构、入库与台账定向断言）。
  - 真实网关抽检：`docs/42-evidence/RC-21/2026-12-22/p1-w13/p1-sampling.json`（B-05：analyze 200 / 6 findings，suggest 200 / 4022ms / 2 条建议，`ai_call_id=5307b1e4-…`）。
  - 锚点：`docs/46` §6.2 B-05、§7.1 #9（规则外置待 owner）。
- **残留缺口 / 阻塞**：真实模型改写与人工采纳对比未做；规则外置形态待 owner 拍板。

### B-06 对话共享 / 导出

- **判定**：已交付（本地）；真实被共享人现场与真实模型未验。
- **本地依据**：
  - 源码：`server/internal/app/conversation_share.go`、`conversation_export.go`（只读/可评论共享、Markdown/JSON 脱敏导出、撤销、权限矩阵、审计；viewer 只读边界）；PDF 由桌面 `webContents.printToPDF` 生成，服务端接口不产出 PDF。
  - 测试：`conversation_share_test.go`（`TestConversationShareFeatureFlagOff`、`TestConversationSharePermissionMatrix`、`TestConversationShareRecipientCanUnshareSelf`）。
  - 真实网关抽检：`p1-w13/p1-sampling.json`（B-06：editor 加入 owner 工作区、共享 readonly 200、Markdown/JSON 导出 200、撤销后导出 404；SSE 200 TTFT 92ms）。
  - 锚点：`docs/46` §6.2 B-06；`docs/16` D-238 共享/导出补注。
- **残留缺口 / 阻塞**：被共享人真实现场（多角色同屏）未验；PDF 导出桌面侧真实打开回执未验。

### B-07 创作模板库（版本/复制/标签/推荐/影响）

- **判定**：已交付（本地）；真实卡片数据与真实模型未验。
- **本地依据**：
  - 源码：`server/internal/app/creation_template_enhance.go`（标签/元信息/版本追溯、复制独立、影响看板、推荐打分、写权限）。
  - 测试：`creation_template_enhance_test.go`（标签过滤、复制独立、影响、推荐、写权限 5 用例）。
  - 前端：`renderer/tests/template-library.test.mjs`（推荐打分、副本命名截断等，本轮 37/37 绿）。
  - 真实网关抽检：`p1-w13/p1-sampling.json`（B-07：内置“观点文”模板 `fcd5657f-…`，作品带 `template_id`；outline 生成 200 / 7677ms / 5 条大纲）。
  - 锚点：`docs/46` §6.2 B-07；`docs/18` 创作模板设计。
- **残留缺口 / 阻塞**：模板→真实卡片成稿的数据链路与真实模型采纳未验。
- **文档偏差提示（不改文档）**：`docs/18` 顶部仍残留“双端 E2E 与真实卡片 E2E 未跑”旧表述；W9 `6af0c530`/`f5e7be92` E2E 与 W13 本机网关大纲抽检已部分覆盖，文档回写归 UINT/主窗口。

### B-08 技能效果看板（采用率 / 组合重叠 / 排除原因）

- **判定**：本地骨架已交付；**外部阻塞**（真实团队采用率对照数据不可得）。详见 §3.3。
- **本地依据**：
  - 归因旁路：`server/internal/app/skill_outcome.go`（`skill_outcome` 采样、adopted/published 打标、权重、历史汇总；`skill_exclusion_log` 排除原因记录）。
  - 组合重叠：`server/internal/app/skill_combo_overlap.go`（同层同技能历史对比、重叠/冲突提示）。
  - A/B 对照只读接口：`getSkillABExperiment`（`GET /skills/experiment/ab`，只读，无写入/批量切换入口）。
  - 测试：`skill_ab_experiment_test.go`、`skill_combo_overlap_test.go`、`skill_outcome` 定向组（本轮绿）。
  - 锚点：`docs/46` §6.2 B-08（UB-08-1~3）、§7.2；`docs/23` 技能系统 §13–14（T-SK-1..39 验收矩阵）；`docs/08` line 1384 39 项验收矩阵口径。
- **残留缺口 / 阻塞**：种子/测试数据不含真实用户采用与发布反馈；采用率对照无意义；39 项断言清单提取与逐项补测待主窗口确认后开工（见 §3.3）。

### B-09 Office 导出 / 真实打开 DOCX/PPTX（RC-14 冻结）

- **判定**：**红线冻结**；仅出配合流程，不开工。
- **本地依据**：`tools/office-render/`（`build-templates.mjs`、`render.mjs`、`zip.mjs`；固定模板、确定性 SHA256）保留；`shared/office-templates.json` 为模板源。
- **锚点**：`docs/46` §6.2 B-09、§4.1 RC-14、§9 红线冻结未解锁；`docs/04` FR-B11 同类冻结口径。
- **配合流程（不开工，待 owner 解冻 RC-14）**：
  1. owner 书面确认解冻 RC-14（登记 `docs/90` 决策号）后，由主窗口发迁移号/工单号。
  2. UB-09-1 桌面 `shell.openPath` 打开生成文件 + 打开回执/失败提示 + 权限校验；UB-09-2 `tools/office-render` 模板导出链路接通服务端构建产物（输出路径/命名/哈希/index 登记）；UB-09-3 桌面集成 E2E（真实文件存在→打开→回执；无 Office 环境明确提示）与文档同步。
  3. 验收：真实 Windows 机器装 Office/WPS 打开成功并留回执截图（脱敏）；无 Office 机器提示可读；`tools/office-render` 渲染测试通过。
  - **前置**：RC-14 解冻；真实 Windows + Office/WPS 环境。**预计耗时**：UB-09-1/2 各 M，UB-09-3 S；解冻后单波可并行。

### B-10 受限例行任务（阶段 1）

- **判定**：已交付（本地，阶段 1）；真实模型路径由 AW13 J6 承接。
- **本地依据**：
  - 源码：`server/internal/app/agent_routine_*.go`（调度时钟注入、只读工具白名单、预算/时长上限、失败重试、审计、权限隔离；写工具与外部写入硬拒绝并记 `tool_denied`）。
  - 测试：`agent_routine_guard_test.go`（flag 关、拒绝变更工具、权限隔离、预算守卫、重试上限、周期 tick 时钟注入 6 用例）。
  - 迁移：`00155_agent_routine.sql`；flag `agent_routines` 默认关。
  - 真实模型旅程：`docs/42-evidence/RC-21/2026-12-22/aw13-w13/stdout.log`（AW13 J6：真实本地计划触发 + 只读例行，6/6 PASS）。
  - 锚点：`docs/46` §6.2 B-10；`docs/16` D-237 阶段 1 补注；`docs/04` 红线条目。
- **残留缺口 / 阻塞**：阶段 2（B-11 全部执行/批量确认）未开工；真实模型在例行任务下的长稳行为仍需更多样本。

### B-11 第二阶段批量确认授权模型（红线 / owner 决策，仅流程）

- **判定**：**红线冻结 + owner 决策**；docs-only 草案，未开工。本轮不写迁移/接口/按钮/测试改写。
- **现状草案**：`docs/42-evidence/B-11/second-stage-owner-review-draft.md`（现状红线清单、拟议 `AGENTS.md` 修订文本、`agent_batch_grant` 模型草案、替代守卫清单、owner 复核 8 项）。
- **锚点**：`docs/46` §6.2 B-11（UB-11-1~5）、§7.1.2；`docs/16` D-237 两阶段；`docs/04` 约 line 678；`docs/05` UX-02。
- **配合流程（待 owner 书面批准后）**：
  1. owner 逐项勾选草案 §7 的 8 个决策点（红线修订文本、首批动作范围、TTL/上限、写入类是否放开、资源命名与禁词例外、既有 HC 是否改写、默认关 flag、工具目录不新增批量工具）。
  2. 批准后由主窗口发迁移号/决策号；先落 `docs/90` D-117 补注与新决策登记，再排 UINT 工单。
  3. 实现顺序：`agent_batch_grant` 表与审计表 → 创建/撤销/逐项 apply 接口（不接受数组批量、不接受“全部”入参）→ 替代守卫（无授权批量拒绝、过期/撤销/重放、跨工作区、扩批换清单、逐项审计、只读草稿边界、禁词扫描）→ 前端勾选清单→授权弹窗→逐项结果交互。
  4. 验收：草案 §6 E2E（勾选 3 项→授权→取消；撤销后拒绝；过期拒绝；部分失败逐项重试；清单变更后拒绝）；旧 HC-01~31 与 `TestDeviceHardForbidden` 保留，改写处须附替代断言并逐条签字。
  - **硬边界**：外部平台发布/外部写入永不无人值守；定时例行任务不得借 B-11 绕过；首批仅只读/草稿类。
  - **前置**：owner 书面批准；**预计耗时**：实现 M，替代守卫与 E2E 各 S~M；须先完成红线/守卫修订复核。

### B-12 卡片排版模板（CRUD / 渲染 / 导出 / 复制）

- **判定**：已交付（本地）；真实平台渲染对比未验。
- **本地依据**：
  - 源码：`server/internal/app/layout_template.go`（列表/创建/导入/详情/更新/删除/渲染/导出/复制/重命名；CRUD + `render` + `export` + `copy` 路由齐全）。
  - 渲染引擎：`server/internal/layout/`；测试 `server/internal/layout/render_test.go`（本轮纯包 `ok`）。
  - 前端：`renderer/tests/b12-layout-templates.test.mjs`（本轮 37/37 绿）。
  - 锚点：`docs/46` §6.2 B-12；W9 `c3f48405` E2E/渲染夹具。
- **残留缺口 / 阻塞**：模板在真实平台卡片上的渲染尺寸/配色/字体对比未验。

### B-13 验产物 CLI 与确定性导出

- **判定**：已交付（本地）；真实产物链路未验。
- **本地依据**：
  - CLI：`server/cmd/ops/verify.go`（产物校验、basis/targets、validator 版本；退出码 2/3/4/6；staging fsync + 原子 rename 导出；跨域跳转剥离授权头）。
  - 测试：`server/cmd/ops/cli_residual_test.go`（退出码矩阵、原子导出、重定向授权剥离定向断言；本轮 `go test ./cmd/ops` 绿）。
  - 锚点：`docs/46` §6.2 B-13。
- **残留缺口 / 阻塞**：CLI 对真实成品产物（Office/PDF/长图）的链路验收未验。

### B-14 正向多形态内容转换

- **判定**：正向已交付（本地）；**反向组合属 owner 决策**（§3.1）。
- **本地依据**：
  - 矩阵/规则：`server/internal/app/conversion_matrix.go`（`matrix-v1`/`prompt-v1`；10 allowed、3 delegated、4 planned 反向；保真校验 `assessConversionFidelity`：缺段/未溯源数字/待核实标注）。
  - 服务端：`server/internal/app/content_conversion.go`（preview → 用户确认 → 新作品；nonce 幂等、TTL 30min、输入哈希变更 409、viewer 不可写；来源正文截断 12000 rune 入 prompt，禁可见占位符）。
  - 前端：`renderer/tests/b14-content-conversion.test.mjs`（本轮 37/37 绿）。
  - 测试：`content_conversion_test.go`（含 `TestContentConversionPromptIncludesSourceContent`；正向全套本轮绿）。
  - 真实网关抽检：`p1-w13/p1-sampling.json`（B-14：`qa_article` 200 / 12563ms / 4 段 / `has_placeholder=false`；源文“42% 只是假设示例”被引用；script 形态 200 / 12832ms / 4 段）。
  - 锚点：`docs/46` §6.2 B-14、§7.1 #4；`docs/04` 多形态转换条目。
- **残留缺口 / 阻塞**：反向组合（问答体/简报/清单/笔记 → 长文）待 D-242 owner 拍板；真实模型 3 类源 × 3 目标的扩样抽检未做。

### B-15 写作质量回归（夹具 / 评测 / 四类返工修复）

- **判定**：本地规则代理已交付；**人工盲评外部阻塞**（§3.2）；真实模型 RC-08 复跑待网关与接线。
- **本地依据**：
  - Go 规则：`server/internal/app/writing_quality_rules.go`（要点覆盖/详略分配、标题承诺计数、快写骨架检测、H1 剥离、四段返工 addon）。
  - 评测脚本：`scripts/regression-eval.mjs`（五维：结构/去 AI 味/人设/事实克制/人工修改率代理；骨架判定；汇总中位数；`scoring_note` 明示不替代人工盲评）。
  - 夹具：`docs/42-evidence/RC-08/regression/fixtures/regression-cases.json`（10 篇：6 基线通过、4 返工失败）；说明 `docs/42-evidence/RC-08/regression/README.md`。
  - 测试：`writing_quality_rules_test.go`；`scripts/regression-eval.test.mjs`（本轮 7/7 绿）。
  - 真实网关三轮：`docs/42-evidence/RC-21/2026-12-22/b15-w13/round{1,2,3}/`（规则代理 10/10、骨架 0、中位 25；wc-02 跨轮中位 24，其余 25）。
  - 锚点：`docs/46` §6.2 B-15（UB-15-1~4）、§7.2。
- **残留缺口 / 阻塞**：人工盲评未做；规则代理“一句话带过”浅覆盖可能漏判，需人工抽检；真实模型 RC-08 成稿未在产品供应商配置持有凭据后复跑。

### B-16 指标录入单位与人工台账

- **判定**：已交付（本地）；真账号指标录入未验。
- **本地依据**：
  - 源码：`server/internal/app/metrics_import_unit.go`（单位归一、截图确认单位、计数单位读侧可比性；映射共享 schema）。
  - 测试：`metric_b16_unit_test.go`（4 用例：手工计数往返、导入行单位透传、截图确认单位、计数单位读侧可比）；`metric_share_unit_test.go`（映射共享 schema、times 单位投影/拒绝、外部 ID 保留）。
  - 前端：`renderer/tests/b16-metric-unit.test.mjs`（本轮 37/37 绿）。
  - 锚点：`docs/46` §6.2 B-16。
- **残留缺口 / 阻塞**：真实账号指标人工录入与截图台账在真实环境未验；指标诊断组件视觉层对比未验。

## 3. 专项清单

### 3.1 B-14 反向组合 owner 决策方案

**现状（`conversion_matrix.go`）**：首期正向 10 条 allowed；头条互转/视频派生 3 条 delegated；反向 4 条 planned（`qa_article→long_article`、`briefing→long_article`、`list_note→long_article`、`image_note→long_article`），`reason=pending_owner_decision`，不实现、不展示为可操作。

**需 owner 拍板的选项**：

| 选项 | 内容 | 影响面 | 取舍 |
|---|---|---|---|
| A. 维持正向，不补反向 | 反向 4 条保持 planned/禁用说明 | 矩阵、提示词、看板、测试均不动；无反向保真风险 | 产品上“长文↔短形态”只能单向；用户想从短稿回长文需手工 |
| B. 放开反向，纳入矩阵 | 反向 4 条转 allowed，复用同一 preview→确认→新作品链路与保真校验 | 需补反向 prompt 规则、矩阵/提示词版本号 +1、看板只读展示、Go 定向测试；反向易出现“短稿信息不足、扩写补事实”的保真风险，需更严的 `unverified` 标注 | 覆盖双向诉求；事实克制压力更大 |
| C. 双向分级放开 | 仅低风险反向（如 `briefing→long_article`）先 allowed，其余 planned；按使用反馈再扩 | 介于 A/B；需 owner 界定哪些组合低风险 | 渐进可控，但矩阵状态更复杂 |

**建议**：先 **A**（维持现状）作为本轮基线；若 owner 认可短稿回长文诉求，走 **C**——仅把 `briefing→long_article` 等信息密度可回溯的组合先行放开，`list_note/image_note/qa_article→long_article` 因细节易丢失继续 planned。

**需 owner 回答的问题**：
1. 是否需要反向转换？若需要，首批放开哪几条（逐条勾选）？
2. 反向扩写中“短稿未展开的细节”是否允许模型补案例/数据（建议：不允许，沿用 `conversionForbidCommon`）？
3. 反向产物的保真门槛是否比正向更严（如缺要点即 `needs_review` 强制人工）？
4. 矩阵/提示词版本号变更（`matrix-v1→v2`、`prompt-v1→v2`）是否在本波登记？

**前置**：D-242 决策号登记；不实现 planned 条目。**预计耗时**：选项 B 矩阵+prompt+测试 M；选项 C 按条数 S~M。

### 3.2 B-15 人工盲评配合流程

**目的**：以人工独立评分替代规则代理口径，对修复后成稿做达标判定；规则代理不得作为 ≥8/10 达标依据。

**样本**：固定 10 篇夹具（`regression-cases.json`），不换样本、不改阈值：
- 基线通过 6 篇：`wc-01`、`wc-02`、`wc-03`、`xhs-02`、`xhs-03`、`xhs-04`；
- 返工失败 4 篇：`wc-04`（四栏漏项）、`wc-05`（跨平台不对称+占位符）、`xhs-05`（详略失衡）、`xhs-06`（一级标题泄漏+骨架）。
- 每篇盲评材料：脱敏成稿正文 + 夹具必备要点/人设关键词；隐去模型标识与生成轮次。

**盲评人数建议**：≥3 名独立评审（互不讨论）；另设 1 名仲裁人处理分歧（单项分差 ≥2 时复核）。评审应与作者/模型提供方隔离，避免立场偏差。

**评分表（五维，每维 1–5，满分 25；另记人工修改率估计）**：

| 维度 | 考察点 |
|---|---|
| 结构合理性 | 段落完整、要点齐全、非提纲骨架、无 H1 泄漏 |
| 去 AI 味 | 无套话堆砌、句式不单调、否定短句不复读 |
| 人设一致 | 人设关键词自然出现、口吻贴合账号定位 |
| 事实数据克制 | 无未溯源数字/案例/引语；无可见占位符 |
| 人工修改率（估计） | 评审需改动的句子占比（%）；与规则代理 `edit_ratio` 对照 |

**验收阈值（沿用冻结口径，不放宽）**：
- ≥8/10 篇达标；人工修改率 ≤20%；0 篇提纲式骨架；
- 达标单篇建议：五维均 ≥3，且结构 ≥4、修改率 ≤20%；
- 规则代理 pass 仅作信号，不替代盲评结论。

**步骤**：
1. 启动隔离库与后端（见 AGENTS.md 本地开发段：PostgreSQL 5440；`go run ./cmd/ops serve`；renderer `pnpm dev`）。
2. 产品供应商配置持有真实网关密钥（密钥仅进程环境变量，不入库/不落日志/不写截图）；`WritingQualityAddons()` 四段 addon 已接入 outline/section_draft/titles/organize_notes 构造点（接线归 UINT-W3）。
3. 逐篇走写作链路生成成稿，落 `docs/42-evidence/RC-08/regression/output/` 对应 `generated/` 目录。
4. 评审按评分表独立打分 → 仲裁人复核分歧 → 汇总 `summary.json`（基线达标数、盲评达标数、骨架数、修改率分布）。
5. 同口径复跑 3 次取中位数，全部记录；不达标不得声称解决。

**预计耗时**：单篇 10–15 min；10 篇 × 3 人 ≈ 5–7.5h；仲裁与汇总约 1h。**前置**：真实网关可用、addon 落线、隔离库就绪。**可并行前置**：夹具脱敏稿整理、评分表模板、评审人排期。

### 3.3 B-08 采用率对照：数据字段 / 采集方式 / 种子不足原因

**已有落库字段**（迁移 `00104_skill_outcome.sql`、`00146_skill_exclusion_log.sql`）：

| 表 | 字段 | 语义 |
|---|---|---|
| `skill_outcome` | `workspace_id`、`skill_id`、`task_type`、`ai_call_id`、`work_id`、`adopted`、`published`、`metric_snapshot`(jsonb)、`created_at`/`updated_at` | 已装入并使用的公共技能；采用/发布聚合标记；不存个人技能正文 |
| `skill_exclusion_log` | `workspace_id`、`account_id`、`skill_id`、`task_type`、`bucket`、`exclusion_reason`、`ai_call_id`、`created_at` | 被候选集过滤掉的公共技能及原因；个人技能不记录 |

**采集方式（旁路，不阻断主链路）**：
- `recordSkillOutcomesFromSnap`：`ai_call` 成功后，对快照中 `Used=true` 的公共技能逐条采样；
- `markSkillOutcomesAdopted`：`ai_feedback` 为 accepted/edited 时旁路打 `adopted=true`；
- `markSkillOutcomesPublishedTx`：作品标记已发布时，关联 outcome 打 `published=true`（极简 metric_snapshot，不含正文）；
- `recordSkillExclusions`：从解析候选集提取被过滤项与原因入 `skill_exclusion_log`；
- 只读对照：`GET /skills/experiment/ab`（排除次数/原因/分桶 + 后续采用数/采用率），无写入、无批量切换入口。

**种子不足原因（为何本地算不出有意义对照）**：
1. 测试库/隔离库为合成与 mock 数据，无真实团队日常使用序列；
2. 缺少真实“被采纳→修改→发布”的闭环反馈回写；`adopted/published` 多为空标记；
3. 个人技能不进采样，公共技能样本量在种子期趋近于 0；
4. 无跨任务类型、跨周期的对照基数，采用率分母不可信。

**所需真实团队数据（owner/团队配合提供）**：
- 至少 2–4 周日常使用期，覆盖主要任务类型（大纲/成稿/标题/清单/简报等）；
- 每个公共技能有可统计的 uses 基数；反馈闭环：accepted/edited 采纳标记、作品 published 回写；
- 工作区/账号维度可聚合（仍按既有隐私边界，不采个人正文）。

**本地可做边界**：只读看板与旁路记录已交付；不在本地伪造采用率、不补造样本量。**39 项断言（T-SK-1..39）清单**：开工前由主窗口从 `docs/23` §13–14 提取 T-SK-1~39 清单并交主窗口确认，再逐项补测试；缺失项需补实现前先报主窗口。

### 3.4 B-05 规则外置 owner 选择

**现状**：规则内置在 `server/internal/app/naturalize_rules.go`（7 条规则 + 重复句式检测；纯函数、不读库/不调模型）。规则 ID/标签经 `naturalizeRuleLabel` 兜底。

**候选选项**：

| 选项 | 内容 | 影响 | 建议 |
|---|---|---|---|
| A. 保持内置 | 规则随代码版本发布；改规则走代码评审 | 最简单、可测试性最强；团队/账号不可自定义 | 短期推荐 |
| B. 外置 JSON 规则包 | 规则入 `shared/` 或工作区级配置；运行时加载；规则带版本与审计 | 需补加载/校验/回退/权限（谁可编辑）、规则版本台账、测试；外置规则误配风险 | 多团队复用后再做 |
| C. 分层：内置默认 + 可覆盖 | 内置基线规则不可删；工作区可追加/关闭个别规则 | 介于 A/B；需定义覆盖语义、优先级与审计 | 中期可选 |

**需 owner 回答**：
1. 是否需要团队/账号级自定义自然化规则（而非仅产品内置）？
2. 外置规则的编辑权限归属（owner / 工作区管理员）与审计要求？
3. 规则版本是否需要随作品快照留存（回溯某次建议命中哪版规则）？

**建议**：本轮维持 **A**；待 B-05 真实采纳数据积累后，若有自定义诉求再评估 B/C。规则外置不影响现有“逐段定位建议、作者逐条采用”的红线边界。

## 4. W13 已完成项 docs/46 状态表刷新文本复核

对照 `docs/08` UINT-W13（line 7194 起）与 `docs/46` §3 状态表，复核 B-05/B-07/B-10/B-14/B-15：

| 项 | docs/46 §3 现有表述要点 | W13 证据 | 复核结论 |
|---|---|---|---|
| B-05 | 规则库/侧栏面板/建议入库/台账/快照路径；不新增发布；模拟模型 1 篇未对比真实模型 | `p1-w13/p1-sampling.json`：analyze 200/6 findings，suggest 200/4022ms/2 条 | 表述与证据一致；可补注“W13 本机网关 suggest 200 抽检通过”，真实模型改写对比仍未做 |
| B-07 | 内置/用户模板/复制独立/版本追溯/标签推荐/影响看板；大纲 5 条；真实卡片数据与模型未验 | `p1-w13/p1-sampling.json`：观点文模板带 `template_id`，outline 200/7677ms/5 条 | 表述一致；“真实模型未验”措辞偏保守，W13 已有本机网关大纲抽检样本可在刷新文本中注明 |
| B-10 | 阶段 1：调度时钟/只读白名单/预算时长/重试/审计/权限隔离；真实模型路径 AW13 J6 承接 | `aw13-w13/stdout.log`：J6 真实本地计划触发 + 只读例行，6/6 PASS | 表述与证据一致，无需修订 |
| B-14 | 正向矩阵/规则/prompt/保留事实/历史/看板只读；本机网关 qa_article 200/12.563s/4 段无占位；反向待 D-242 | `p1-w13/p1-sampling.json`：qa_article 与 script 两形态 200、无占位符 | 表述与证据一致；反向组合决策见 §3.1 |
| B-15 | 5+5 夹具/五维评测/骨架禁用/四类返工 addon；规则代理 10/10、骨架 0、中位 25；人工盲评未做；真实模型 RC-08 未跑 | `b15-w13/round{1,2,3}/`：三轮规则代理 10/10、骨架 0、中位 25 | 表述与证据一致；须保留“规则代理不等同人工盲评”口径 |

**可采用的 §7.3 / §11 刷新摘要文本（供主窗口写入 docs/46，本轮不改文档）**：

> B-05 本地交付：规则库、侧栏面板、建议入库与本地台账已落地，不进入发布链路；W13 本机网关抽检 analyze/suggest 200（6 findings、2 条建议）；真实模型改写与人工采纳对比未验，规则外置形态待 owner。
> B-07 本地交付：模板版本追溯、复制独立、标签推荐与影响看板已落地；W13 本机网关观点文模板大纲 200（5 条）；模板→真实卡片成稿链路与真实模型未验。
> B-10 阶段 1 本地交付：受限例行任务的时钟注入、只读工具白名单、预算/时长上限、重试、审计与权限隔离已落地；真实模型路径由 AW13 J6（6/6 PASS）承接；阶段 2 属 B-11 待 owner 批准。
> B-14 正向本地交付：矩阵/规则/提示词/保留事实/转换历史/只读看板已落地；W13 本机网关 qa_article 与 script 形态 200、无可见占位符；反向组合待 D-242 owner 拍板。
> B-15 本地规则代理交付：10 篇夹具、五维评测、骨架禁用与四类返工 addon 已落地；W13 三轮规则代理 10/10、骨架 0、中位 25；人工盲评未做，规则代理不替代 ≥8/10 达标判定；真实模型 RC-08 复跑待网关凭据与接线。

## 5. 可写入 docs/46 §7.3 / §11 的清单摘要

- **本地已交付（本地闭环 + 定向测试绿，真实闭环未验）**：B-01 规则/解析与报告字段；B-02 健康模型与下载闸门；B-03 长图尺寸/分段校验；B-04 DNA/Logo/水印/CAS 回滚；B-05 自然化规则/面板/台账；B-06 共享/导出/权限矩阵；B-07 模板版本/复制/推荐/影响；B-10 阶段 1 受限例行；B-12 模板 CRUD/渲染/导出/复制；B-13 验产物 CLI 与确定性导出；B-14 正向转换；B-15 规则代理回归；B-16 指标单位与台账。
- **外部阻塞**：B-01 OCR/可见文字与真实下载对比；B-02 真实预览对比；B-03 真实平台比对；B-04 真实 DNA 渲染产物；B-05 真实模型改写对比；B-06 被共享人现场/真实模型；B-07 真实卡片数据/模型；B-08 真实团队采用率数据；B-12 真实平台渲染对比；B-13 真实产物链路；B-14 真实模型扩样；B-15 人工盲评与真实模型 RC-08；B-16 真账号指标录入。
- **owner 决策**：B-05 规则外置（§3.4）；B-14 反向组合（§3.1）；B-08 39 项断言清单确认与补测排期；B-11 第二阶段 8 项复核（草案 §7）。
- **红线冻结**：B-09（RC-14 解冻前不开工）；B-11（红线/守卫修订获批前不开工）。
- **豁免不写通过**：A-03 / F-06 ≥8h 长跑与断服恢复；真实平台采集相关验收。

## 6. 未验证项与风险声明

1. 本机网关 `127.0.0.1:3425` 为本机环境，非外部官方 API；经其抽检的结果不等同供应商正式模型验收。
2. B-15 规则代理分数（五维/中位 25）仅作信号提示，不替代人工盲评，不作为 ≥8/10 达标依据。
3. 本轮未跑桌面 E2E、未跑长套件、未起长期服务；相关视觉/交互/长稳结论保持未验证。
4. 种子/测试数据不含真实团队采用与发布反馈，B-08 采用率对照在本地无统计意义，未伪造。
5. 工作树中其他并行子代理的在途改动（`.gitignore`、`AGENTS.md`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go` 及未跟踪日志/脚本）本轮未触碰、未回退、未覆盖。
