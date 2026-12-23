# W16 B-14 / B-15 / B-01 本地可做部分核验报告

- 任务：W16-B14 正向多形态内容转换抽样；W16-B15 写作质量规则代理回归与人工盲评材料；W16-B01 图像 EXIF / 可见文字 OCR 入口与 vision 可行性核实。
- 基线 HEAD：`f23f0b6d`；本次未 `git add/commit/push`（由 Organizer 统一提交）。
- 时间：2026-12-23（Asia/Shanghai）；执行环境：本机 Windows，隔离本地库与本机网关。
- 范围红线：只改 B-14/B-15/B-01 范围内代码/测试与本证据目录；未改 `docs/08`、`docs/46`、`docs/90`、`route-permissions.json`、锁文件与受保护未提交文件；仓库内他人遗留的未提交改动一律未触碰。
- 数据边界：模型调用走本机网关 `127.0.0.1:3425`（非外部官方 API）；密钥只从环境/既有加密配置读取，日志与样本不落密钥；本报告不含任何伪造的真实模型效果结论或人工盲评结论。

## 0. 本地环境与启动

| 组件 | 地址 / 路径 | 说明 |
| --- | --- | --- |
| 隔离 PostgreSQL 实例 | `127.0.0.1:15440`，库 `ops`，角色 `ops` | 复用既有数据目录 `F:\database\pgdata-ops-5440`（5440 端口本机绑定被拒，改起 15440）；仅本地测试数据 |
| OPS 后端 | `http://127.0.0.1:18068` | `go run` 等价构建产物 `server/bin/ops.exe`，隔离库，`OPS_AGENT_WORKBENCH_FEATURES=content_conversion` |
| 本机模型网关 | `http://127.0.0.1:3425/v1` | 既有供应商记录；`default`/`agent_chat` 路由 → `auto/deepseek-v4.1-flash` |
| 证据目录 | `docs/42-evidence/RC-21/2026-12-23/w16/b14-b15-b01/` | 本报告与全部日志、样例、盲评材料 |

> 启动脚本：`logs/start-server.ps1`（端口 18068、隔离库 DSN、本地开发口令仅在进程环境内，不落库不写日志）。

## 1. 命令与退出码

| # | 命令（仓库根目录） | 退出码 | 结果 |
| --- | --- | --- | --- |
| 1 | `go build -o .\bin\ops.exe .\cmd\ops`（`server/`） | 0 | 构建通过 |
| 2 | `go test ./internal/app/ -run "TestContentConversionFidelityChecks" -count=1 -timeout 120s -v` | 0 | PASS（含新增占位标注回归用例） |
| 3 | `go test ./internal/app/ -run "TestContentConversion" -count=1 -timeout 300s -v` | 0 | 13 个转换测试全部 PASS（日志 `b14/go-test-conversion-full.log`） |
| 4 | `node docs/42-evidence/RC-21/2026-12-23/w16/b14-b15-b01/b14/sample-b14.mjs` | 0 | 17 条矩阵边：10 正向 200，7 条拒绝（422） |
| 5 | `node docs/42-evidence/RC-21/2026-12-23/w16/b14-b15-b01/b15/run-b15.mjs` | 0 | 3 轮规则代理复算 + 8 个边界样本，结果落 `b15/rule-proxy-rounds.json` |
| 6 | `node docs/42-evidence/RC-21/2026-12-23/w16/b14-b15-b01/b15/package-blind-review.mjs` | 0 | 盲评材料打包（10 篇匿名稿 + 映射表 + 评分表 + 流程） |
| 7 | `node docs/42-evidence/RC-21/2026-12-23/w16/b14-b15-b01/b01/probe-vision-ocr.mjs` | 0 | 3 个 vision 模型网关 OCR 可行性核验，结果落 `b01/vision-ocr-probe.json` |
| 8 | psql `\copy` 导出 `ai_call` 转换调用快照 | 0 | 10 条 `content_conversion` 调用，全部 `ok`，见 `b14/ai-call-conversion.csv` |

> 说明：`go test` 全包 `internal/app` 在本机 240s 包级超时内无法跑完（包内其他慢测试）；转换相关 13 个用例单独/分组运行均通过，未删除、未跳过、未放宽任何测试。

## 2. B-14 正向多形态内容转换（真实本机网关抽样）

### 2.1 覆盖口径

- 矩阵来源：`server/internal/app/conversion_matrix.go`（`matrix-v1` / `prompt-v1`）。
- 正向 10 条 `allowed` 边全部走真实产品链路：`预览(preview)` → `确认(create)` → 生成新作品，逐篇执行，无批量、无定时、无发布链路。
- 源作品 2 篇：长图文（`long_article`）1 篇、口播脚本（`script`）1 篇；样例要点围绕“事实边界 / 风格一致 / 人工确认”。
- 每条边记录：预览/创建 HTTP 状态、耗时（ms）、目标段落数、是否需复核、待核实项、是否出现占位标注、目标标题与样例文件。

### 2.2 正向抽样结果（10/10 创建成功）

| 来源 | 目标平台 / 形态 | 预览 | 创建 | 创建耗时 ms | 段落 | 需复核 | 占位标注 | 样例 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| long_article | wechat_mp / qa_article | 200 | 200 | 12566 | 5 | 否 | 否 | `samples/b14/long_article__wechat_mp__qa_article.md` |
| long_article | wechat_mp / briefing | 200 | 200 | 12572 | 5 | 否 | 否 | `samples/b14/long_article__wechat_mp__briefing.md` |
| long_article | wechat_mp / card_post | 200 | 200 | 6103 | 5 | 否 | **是** | `samples/b14/long_article__wechat_mp__card_post.md` |
| long_article | wechat_mp / script | 200 | 200 | 8428 | 5 | 否 | 否 | `samples/b14/long_article__wechat_mp__script.md` |
| long_article | xhs / list_note | 200 | 200 | 6006 | 5 | **是** | 否 | `samples/b14/long_article__xhs__list_note.md` |
| long_article | xhs / card_post | 200 | 200 | 6191 | 5 | 否 | 否 | `samples/b14/long_article__xhs__card_post.md` |
| long_article | xhs / script | 200 | 200 | 7912 | 5 | 否 | 否 | `samples/b14/long_article__xhs__script.md` |
| script | wechat_mp / long_article | 200 | 200 | 8334 | 5 | 否 | **是** | `samples/b14/script__wechat_mp__long_article.md` |
| script | xhs / image_note | 200 | 200 | 8924 | 5 | 否 | 否 | `samples/b14/script__xhs__image_note.md` |
| script | xhs / list_note | 200 | 200 | 6471 | 5 | 否 | 否 | `samples/b14/script__xhs__list_note.md` |

- 耗时（采样计时）：最小 6006 ms，最大 12572 ms，中位 8123 ms；库内 `ai_call.latency_ms` 区间 5975–12504 ms，10 条全部 `status=ok`，模型 `auto/deepseek-v4.1-flash`，网关 `127.0.0.1:3425`（`b14/ai-call-conversion.csv`）。
- 结构化保真：10 条均生成 ≥1 段；`unverified` 数字类待核实项均为空；1 条（xhs/list_note）被保真校验标记 `needs_review`。

### 2.3 拒绝组合（7 条，均 422）

| 来源 | 目标 | 类别 | 状态 | 服务端口径 |
| --- | --- | --- | --- | --- |
| long_article | toutiao / long_article | delegated | 422 | `delegated: C-01 头条文章互转既有实现` |
| long_article | toutiao / micro_post | delegated | 422 | `delegated: C-01 头条文章↔微头条既有实现` |
| script | wechat_channels / long_video | delegated | 422 | `delegated: D-05 视频派生既有实现` |
| qa_article | wechat_mp / long_article | planned | 422 | 矩阵未命中（见下注） |
| briefing | wechat_mp / long_article | planned | 422 | 矩阵未命中（见下注） |
| list_note | xhs / long_article | planned | 422 | 矩阵未命中（见下注） |
| image_note | xhs / long_article | planned | 422 | 矩阵未命中（见下注） |

> 注：planned 四条的反向源形态（qa_article / briefing / list_note / image_note）在本机隔离库没有对应源作品，抽样以长图文源作品占位调用，因此规则查表未命中，返回“该组合不在当前转换矩阵内”；命中 planned 规则时的代码口径为“该组合待 owner 勾选：pending_owner_decision”（`conversionRuleFor`）。反向与更多组合**明确待 owner 拍板**，本批未实现、未扩样。

### 2.4 发现的产品缺陷与最小修复

**缺陷 D-B14-1：内联占位标注未进入复核标记。**
- 现象：2 条正向产物在正文内写出 `【待核实：…来源未提供】` 内联占位块（`card_post`、`script→long_article`），但保真校验 `assessConversionFidelity` 只查空段与来源外数字，未识别占位标注，两条均被标为 `needs_review=false`。
- 口径：转换 prompt 要求待核实信息进入 `retained_facts`/待核实清单，不得在正文写 `【待补充】/TODO/TBD` 类占位块。
- 最小修复（`server/internal/app/conversion_matrix.go`）：
  - 新增 `conversionPlaceholderRe`（`【待补充`、`【待核实`、`TODO`、`TBD`）与标注常量；
  - 保真校验逐段扫描正文，命中即写入 `Unverified`，`NeedsReview=true`，不阻断创建、交人工复核。
- 回归测试（`server/internal/app/content_conversion_test.go`）：`TestContentConversionFidelityChecks` 新增“内联占位标注必须进入待核实”用例；修复后 13 个转换测试全部 PASS。
- 边界：修复作用于后续转换的复核判定；本批生成的 10 条样例为修复前产物，保留原样作为缺陷样本，未回改业务数据。

### 2.5 B-14 仍受限项

- 反向组合（问答体/简报/清单/图文笔记 → 长图文等）与矩阵外更多组合：待 owner D-242 拍板，未实现、未抽样。
- delegated 三条走既有 C-01 / D-05 实现，本批未重复验证其既有链路。
- 未做多轮重复生成的稳定性对比（避免重复模型调用与新增业务数据）；单轮 10 条的成功/失败/时延/缺陷已如上留痕。

## 3. B-15 写作质量回归（规则代理）与人工盲评材料

### 3.1 规则代理多轮稳定性

- 脚本：`b15/run-b15.mjs`，复用既有规则代理 `scripts/regression-eval.mjs`（纯函数，不调模型、不发 HTTP）。
- 夹具：`docs/42-evidence/RC-08/regression/fixtures/regression-cases.json`（10 例，含冻结人工基线）；生成稿快照为 2026-12-22 W13 第一轮固定稿件。
- 3 轮复算结果：

| 集合 | 轮次 | 规则代理通过 | 备注 |
| --- | --- | --- | --- |
| 归档基线（人工冻结口径） | 1 / 2 / 3 | 3 / 10 每轮 | 规则代理与冻结人工基线（6/10 通过）不一致 |
| W13 生成稿 | 1 / 2 / 3 | 10 / 10 每轮 | 规则代理确定性复算，跨轮总分差 `max-min=0` |

- 稳定性结论：规则代理为确定性纯函数，3 轮分数完全一致（最大方差 0）；但代理通过口径与人工冻结基线存在系统性偏差，**规则分数只作信号提示，不替代人工评审，不作为 ≥8/10 达标依据**。

### 3.2 失败 / 边界样本分析（8 例）

| 样本 | 总分 | 通过 | 规则代理命中情况 |
| --- | --- | --- | --- |
| empty 空正文 | 18 | 否 | 骨架=true、要点未覆盖 |
| placeholder 占位块密集 | 16 | 否 | 占位命中 1、要点未覆盖、骨架=true |
| ai_flavor AI 套话密集 | 17 | 否 | 套话词命中 8、要点未覆盖 |
| skeleton 提纲式骨架 | 16 | 否 | 骨架=true、三要点全未覆盖 |
| missing_points 要点全缺 | 18 | 否 | 三要点全未覆盖 |
| shallow 要点命中但一句话带过 | 23 | 否 | 要点标 shallow、骨架=true（见代理局限） |
| h1_leak 一级标题泄漏 | 17 | 否 | 骨架=true、要点未覆盖 |
| clean_control 结构完整对照稿 | 17 | 否 | **代理误判**：骨架=true、要点判未覆盖（见下） |

代理局限（需后续工单评估，本批未改规则口径）：
1. 骨架检测对“短段落、单句成段、篇幅 <400 字”的结构化短文存在误报，clean_control 被误判为提纲式骨架。
2. 要点覆盖要求正文复述要点词；仅在小标题出现要点时计为未覆盖。
3. `shallow`（要点过浅）进入检查结果，但未计入通过闸门。
4. 代理对归档基线与生成稿的通过判定都偏宽/偏松，与冻结人工基线不一致项须人工复核，不得反推代理更准。

### 3.3 人工盲评一键材料（不含人工结论）

打包脚本：`b15/package-blind-review.mjs`；材料目录 `b15/blind-review/`：

| 文件 | 内容 |
| --- | --- |
| `docs/blind-01.md … blind-10.md` | 10 篇匿名固定夹具快照；已剥离“平台 / 作品 ID / 模型 / 来源”元信息行，正文未改写 |
| `mapping.csv` | 盲号 ↔ 来源 key ↔ 快照路径 ↔ 冻结基线总分/通过；**组织者后台保管，不随评审包分发** |
| `scoring-sheet.md` | 五维评分表（结构合理性 / 去 AI 味 / 人设一致 / 事实数据克制 / 人工修改率，1–5 分）与通过口径 |
| `runbook.md` | 评审员 ≥3、匿名分发、随机顺序、回收登记、中位数统计、与冻结基线比对的完整步骤 |

- 流程要点（详见 `runbook.md`）：分发前打乱稿件顺序并记录；评审员不接触映射表与规则代理分数；回收后再还原盲号；每维度取中位数；通过口径与冻结基线一致；代理分数仅作对照列。
- **明确声明：本批材料不含任何人工盲评结论**；未预填、未代填，未以规则代理分数充当人工结果。真实评审须在材料分发、回收、统计后产出。

### 3.4 B-15 仍受限项

- 本批未通过真实模型写作链路重新生成稿件；生成稿复用 W13 第一轮冻结快照。
- 人工盲评尚未执行；≥8/10 达标判定不能依据本批规则代理结果作出。
- 规则代理口径缺陷（§3.2）的修复属产品规则决策，需 owner 复核后另开工单。

## 4. B-01 图像 EXIF / 可见文字 OCR 入口核实与 vision 可行性

### 4.1 入口核实清单

| 能力 | 既有代码入口 | 接线状态 | 证据 |
| --- | --- | --- | --- |
| EXIF / XMP / IPTC / 注释 / PNG 文本块剥离 | `server/internal/domain/privacy/imagemeta.Sanitize`（JPEG/PNG/WebP，不重编码像素，失败关闭） | 已接线：上传图片 `assets.go:260`；CX 构建产物 `cx_build_artifacts.go:106`；覆盖键 `image_metadata` / `image_bytes_exif` | `imagemeta.go`、`privacy.go:109-118` |
| 图像可见文字 OCR | **无业务入口** | `privacy.VisibleTextCoverage()` 恒返回 `not_scanned`；覆盖键 `visible_text` / `image_visible_text` 均映射到它；无 OCR 调用、无 vision 扫描器 | `privacy.go:103-107, 222, 226` |
| 可复用的 vision 调用形态 | AI 客户端支持多模态 `image_url` 内容段；既有 `metric_screenshot` 路由把上传截图作为数据 URL 经 `Images` 传入模型 | 已存在但服务于数据截图识别，**不是隐私 OCR 入口** | `ai/client.go`（Images → image_url）、`metric_screenshot.go:438`（`Images: images`） |
| 桌面端 OCR | 未发现隐私/ OCR 专用调用；桌面侧图像输入见于设备观察/截图链路，不构成可见文字扫描入口 | — | `desktop/src` 检索 `ocr/vision/image_url` 无隐私扫描落点 |

### 4.2 网关 vision 本地实跑（可行性核验）

- 夹具：`b01/test-image.png`（本地生成，白底三行可见文字：“B-01 可见文字核验 / 事实边界 · 风格一致 · 人工确认 / 样本编号 2026-1223”）。
- 直连本机网关 `/v1/chat/completions`，多模态消息体（text + image_url 数据 URL）；脚本 `b01/probe-vision-ocr.mjs`，原始结果 `b01/vision-ocr-probe.json`。

| 模型 | 状态 | 耗时 ms | 识别结果 |
| --- | --- | --- | --- |
| `auto/deepseek-v4.1-flash`（text+image） | 200 | 1447 | 5/5 期望字符串全部命中；转录：`B-01 可见文字核验 / 事实边界 · 风格一致 · 人工确认 / 样本编号 2026-1223` |
| `auto/glm-5.3-flash`（text+image+video+pdf） | 402 | 2087 | 上游 `Insufficient points`（余额不足），未返回文本 |
| `zcode/GLM-5.4`（text+image+video+pdf） | 429 | 419 | 上游 `余额不足/限流 (1005)`，未返回文本 |

- 可行性结论：本机网关存在可做图片可见文字识别的模型，`auto/deepseek-v4.1-flash` 对合成样张 OCR 完整；vision 调用形态（数据 URL → image_url）与既有 AI 客户端一致，具备复用条件。
- 限制：402/429 为上游账号余额/限流问题，非代码缺陷；可用 vision 模型的选择、成本与限额须 owner 拍板。

### 4.3 缺口与配合流程（待后续工单）

1. 在隐私扫描 artifact 扫描点接入 vision 模型：复用既有供应商路由与 `Images` 传参形态，对图片可见文字做 OCR，OCR 文本再走既有隐私规则（邮箱 / 手机号 / IP / 本机路径 / 密钥令牌等）。
2. `VisibleTextCoverage()` 仅在真实扫描完成后返回 `checked`；扫描失败 / 模型不可用时如实标 `failed` / `not_scanned`，不得宣称图片无泄漏。
3. 选模、限额、失败降级与成本口径由 owner 拍板；当前仅 `deepseek-v4.1-flash` 一条链路在本机可用。
4. 既有 `metric_screenshot` vision 入口本批未走产品端复测（缺截图夹具与对应账号）；其调用形态可作为隐私 OCR 接线的参照，不视为 B-01 验收证据。

### 4.4 B-01 仍受限项

- 隐私侧可见文字 OCR **未接线**，`not_scanned` 占位未改；本批只完成入口核实与网关可行性验证。
- 未对真实用户图片做扫描；合成样张 OCR 通过不等于隐私扫描链路可用。
- 其余两个 vision 模型受上游余额/限流阻断，未取得识别结果。

## 5. 本次修改文件

代码 / 测试（ tracked，新增 18 行、删除 0 行）：

| 文件 | 改动 |
| --- | --- |
| `server/internal/app/conversion_matrix.go` | 新增占位标注正则 `conversionPlaceholderRe` 与标注常量；`assessConversionFidelity` 逐段识别内联占位块并计入 `Unverified`/`NeedsReview` |
| `server/internal/app/content_conversion_test.go` | 保真校验新增“内联占位标注必须进入待核实”回归用例 |

证据与脚本（本证据目录，未入库业务代码）：

- `b14/sample-b14.mjs`、`b14/b14-sampling.json`、`b14/b14-run.log`、`b14/ai-call-conversion.csv`、`b14/go-test-*.log`、`samples/b14/*.md`（10 份目标样例）
- `b15/run-b15.mjs`、`b15/rule-proxy-rounds.json`、`b15/b15-run.log`、`b15/package-blind-review.mjs`、`b15/blind-package.log`、`b15/blind-review/`（10 篇匿名稿 + 映射表 + 评分表 + 流程）
- `b01/probe-vision-ocr.mjs`、`b01/test-image.png`、`b01/vision-ocr-probe.json`、`b01/vision-probe.log`
- `logs/start-server.ps1`、`logs/server.err.log`（本地隔离栈日志，已检索无密钥/令牌泄漏）

> 未修改：`docs/04/05/06/08/46/90`、`route-permissions.json`、共享 `shared/`、`desktop/src` 业务逻辑、锁文件；仓库内既有的他人未提交改动未覆盖、未回退。

## 6. 缺陷与发现汇总

| 编号 | 描述 | 处置 |
| --- | --- | --- |
| D-B14-1 | 转换产物内联 `【待核实】` 占位块未触发复核标记 | 已最小修复（保真校验识别占位并置 `NeedsReview`），补回归用例，13 个转换测试 PASS |
| D-B15-1 | 规则代理对短文骨架误报、小标题要点不计覆盖、`shallow` 未入闸门；与冻结人工基线偏宽 | 记录为代理局限，未改规则口径；需 owner 复核后另开工单 |
| D-B01-1 | 隐私可见文字 OCR 无入口，`not_scanned` 为占位 | 缺口如实登记；vision 可行性已实测，接线流程见 §4.3 |
| 环境项 | 网关 `glm-5.3-flash` 402、`GLM-5.4` 429（上游余额/限流） | 如实记录；可选模型须 owner 拍板 |

## 7. §11 协作流程（待 owner / 配合项）

对应 `docs/46` §11 协作口径：

1. **待 owner 拍板**
   - B-14 反向与矩阵外组合是否放开、按何种顺序扩样（D-242）。
   - B-15 规则代理口径是否修订（骨架误报、要点覆盖、shallow 闸门）；人工盲评的评审员安排与达标口径确认。
   - B-01 隐私 OCR 选模、限额、失败降级与成本口径；vision 扫描是否纳入 CX 构建校验。
2. **需配合**
   - 真实模型写作链路复测环境（隔离库 + 网关可用余额）；B-15 新稿件生成后再跑规则代理并组织盲评。
   - B-01 接线所需图片夹具（含真实图片可见文字样本）与隐私规则回归样本。
3. **本批不越界事项**
   - 未新增“全部起草/确认/入库”等批量入口；未让定时任务做外部写入；未把规则代理或网关探针结果写成人工/真实模型验收结论。

## 8. 证据索引

- 报告：`docs/42-evidence/RC-21/2026-12-23/w16/b14-b15-b01/report.md`（本文件）
- B-14：`b14/b14-sampling.json`（17 条边逐项状态/耗时/缺陷）、`b14/ai-call-conversion.csv`（10 条网关调用快照）、`samples/b14/`（目标产物样例）
- B-15：`b15/rule-proxy-rounds.json`（3 轮稳定性 + 8 边界样本）、`b15/blind-review/`（盲评材料包）
- B-01：`b01/vision-ocr-probe.json`（vision 模型 OCR 实测记录）、`b01/test-image.png`（测试夹具）
