# W19 B-09（RC-14 解冻）Office 导出 / 真实打开 DOCX/PPTX：本地可验证部分评估与落地

- 任务：W19 B-09（RC-14 解冻，D-252.3.1）。按 `docs/04/06/08/42/46` 原规格评估缺口，落地本机可验证部分（导出产物、OOXML/包结构校验、错误分支、回归/契约测试）；真实 Microsoft Office / WPS 人工打开或外部环境不可得时如实记为外部阻塞，不伪造打开验收。
- 基线 HEAD：`bb5235ac`（W19 起点；执行环境本机 Windows，PowerShell 7.6.4，Go 1.26.12，Node v22.23.2；PostgreSQL 开发库 `localhost:5440` 在线）。
- 约束遵守：未 `git add/commit/push`；未改 `shared/`、`docs/04/06/08/90`、`docs/46`、`deploy/`、`renderer/`、`desktop/`；未触碰工作树内他人/并行切片遗留的未提交改动（`.gitignore`、`agent_run_test.go`、`agent_voice.go`、`feishu_bot.go`、`externaldata/`、`go.mod/go.sum` 等均非本路改动，未回退、未夹带）。
- 数据边界：全部产物为本地合成夹具，未读取、未上传任何用户个人文档；报告不含真实 Office/WPS 打开结论。

## 0. 结论（先说判断）

1. **导出链路（UB-09-2）本地已落地并复核**：服务端独立 Node 渲染器 `tools/office-render/render.mjs` 生成 DOCX/PPTX，落库 `work_build_artifact`（文件名 `{slug}-{revision}.{kind}`、字节数、SHA-256、存储路径、manifest `office_hash`），既有 AIGC 合规复核、ZIP 安全检查与失败分支回归保留。
2. **本轮新增 OOXML 包结构校验（本地可验证缺口）**：既有校验只覆盖 ZIP 安全（穿越/重复条目/解压炸弹）与 AIGC 文本标记；本路补齐 `[Content_Types].xml` 存在性、XML/rels 良构性、关系 Id 唯一、关系目标包内闭合（External 豁免）、占位符残留检测。9 条契约/回归用例全绿，真实渲染产物（pptx+docx）通过新校验。
3. **真实打开链路（UB-09-1）与桌面集成 E2E（UB-09-3）记为外部阻塞**：本机未安装 Microsoft Office / WPS / LibreOffice，`.docx/.pptx` 无系统文件关联、无 COM ProgID；`shell.openPath` 打开成功回执与“无 Office 环境可读提示”无法在本机验证。按边界未新增桌面 IPC 通道、未改前端入口（详见 §5）。
4. **未伪造**：OOXML 解析/结构通过不等于真实 Office 排版兼容；本报告不声称 Word/PowerPoint/WPS 已成功打开产物。

## 1. 原规格与现状盘点

### 1.1 规格条目（docs/46 §B-09；D-252.3.1）

| 子任务 | 规格要点 | 现状 |
| --- | --- | --- |
| UB-09-1 打开链路与回执（M） | 桌面 `shell.openPath` 打开生成文件 + 打开回执/失败提示 + 权限校验 | **未实现**：桌面仅 `shell.openExternal` 打开外链；无本地产物打开 IPC、无打开回执登记 |
| UB-09-2 模板导出接通服务端构建产物（M） | 输出路径/命名/哈希/index 登记 | **已实现**：`renderCXBuildOffice` → 临时目录渲染 → `cxInsertOfficeArtifact` 落库；文件名/哈希/字节/索引齐全；manifest `office_hash` 覆盖单/双产物 |
| UB-09-3 桌面集成 E2E 与文档（S） | 真实文件存在→打开→回执；无 Office 环境明确提示 | **未实现/外部阻塞**：现有 E2E 仅校验收敛后核心目标与历史产物回读；真实打开回执无法本机验证 |

### 1.2 既有实现位置（复核后确认）

- 渲染器：`tools/office-render/render.mjs`（stdin JSON → 固定模板占位替换；ZIP 全 store、固定 DOS 时间保证确定性；输出前校验 AIGC 属性、core description、DOCX 页脚、无残留占位符）；`zip.mjs`（最小 ZIP 读写）；`build-templates.mjs`（模板发布入口，读 `shared/office-templates.json`）。
- 服务端：`server/internal/app/cx_office_render.go`（渲染进程调用、30s 超时、临时目录清理、封面资产读取与校验、幂等/冲突/限额、失败落库）；`cx_build_artifacts.go`（`cxInspectBuildArtifact` 统一入口：扩展名/PK 头 → ZIP 安全 → AIGC 复核 → 本轮新增结构校验）；`cx_office_export_test.go` / `cx_office_failure_test.go`（确定性、manifest、篡改拒绝、封面缺失、失败分支、坏模板拒绝）。
- 前端：`renderer/lib/office-export.ts` 仅版本常量与类型；`renderer/pages/work/BuildPanel.tsx` 触发 `/builds/{id}/office-render` 并下载产物；OPT-S03 收敛后 PPTX/DOCX 勾选框不在界面展示，历史记录仍可回读。
- 既有校验口径（保留未放宽）：缺 AIGC 属性 / DOCX 无页脚 → 422 `office_aigc_missing`，不留半成品 artifact；同名异内容 → 409 `artifact_conflict`；complete 阶段摘要不一致 → 422 `artifact_hash_mismatch`；Node/渲染器缺失 → 503 `office_renderer_unavailable`。

### 1.3 本机打开工具链核查（2026-12-23）

| 检查项 | 结果 |
| --- | --- |
| `C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE` / `POWERPNT.EXE` | 不存在（False） |
| `C:\Program Files (x86)\Microsoft Office\root\Office16\WINWORD.EXE` | 不存在（False） |
| `C:\Program Files\LibreOffice\program\soffice.exe` | 不存在（False） |
| WPS `wps.exe` / `wpp.exe`（Program Files 与 x86） | 不存在（False） |
| `.docx` / `.pptx` HKCU UserChoice / HKLM 默认 ProgID | 均无关联 |
| COM ProgID `Word.Application` / `PowerPoint.Application` / `KWPS.Application` / `WPP.Application` | 均未注册（False） |
| Node 运行时 | v22.23.2（渲染器 CLI 可执行） |

结论：本机没有任何可承接 DOCX/PPTX 的桌面应用；真实打开验证属于外部环境阻塞，与 `docs/08` 2026-11-20 起登记的既有结论一致，本轮未发生环境变化。

## 2. 本轮改动

### 2.1 新增 `server/internal/app/cx_office_structure.go`（5,742 字节）

`cxValidateOfficeStructure(kind, data)` 在既有 ZIP 安全与 AIGC 复核之后追加 OOXML 包结构校验：

1. 解包并要求 `[Content_Types].xml` 存在；
2. 所有 `.xml` / `.rels` 部件逐节点解码，必须良构（非 UTF-8 / 标签未闭合 / 非法字符即拒）；
3. 关系部件：`Id` 非空且本文件内唯一；`TargetMode=External` 豁免包内闭合；相对 Target 按 OPC 基准目录（`_rels/.rels` 相对包根；`word/_rels/document.xml.rels` 相对 `word/`）解析，拒绝绝对路径、反斜杠与 `.` / `..` 路径段，目标部件必须存在于包内；
4. 扫描 XML/rels 文本，残留 `{{TITLE}}/{{SUBTITLE}}/{{BODY}}/{{REVISION}}` 即拒。

失败统一 422 `artifact_invalid`（与既有 AIGC/ZIP 错误口径一致）；不改动既有合规标记判定，不替代真实 Office 兼容验证。

### 2.2 接线 `server/internal/app/cx_build_artifacts.go`（+3 行）

Office 分支在 `cxValidateOfficeArtifact` 之后调用 `cxValidateOfficeStructure`；上传链路与服务端渲染链路共用同一 `cxInspectBuildArtifact` 入口，两条路径都覆盖。

### 2.3 测试夹具更新 `server/internal/app/cx_office_export_test.go`（+21 / -4）

`c3BuildOfficeArtifact` 由“裸 ZIP + 两个 docProps”补齐为最小合法 OPC 包：`[Content_Types].xml`、`_rels/.rels`、主文档/演示部件、对应空关系部件；DOCX 保留 `word/footer1.xml` 与页脚关系。夹具仍固定条目顺序与内容，维持“同输入同字节”的确定性口径。

### 2.4 新增 `server/internal/app/cx_office_structure_test.go`（9,047 字节）

9 条用例（合成夹具直调校验函数，不依赖真实 Office）：

| 用例 | 断言 |
| --- | --- |
| `TestC3OfficeStructureValidMinimalPackage` | docx/pptx 合法最小包通过 |
| `TestC3OfficeStructureRejectsMissingContentTypes` | 缺 `[Content_Types].xml` 拒绝 |
| `TestC3OfficeStructureRejectsMalformedXML` | XML 不良构拒绝 |
| `TestC3OfficeStructureRejectsDanglingRelTarget` | 关系目标部件缺失拒绝 |
| `TestC3OfficeStructureRejectsDuplicateRelId` | 关系 Id 重复拒绝 |
| `TestC3OfficeStructureRejectsRelTraversal` | 关系目标路径穿越拒绝 |
| `TestC3OfficeStructureRejectsUnresolvedPlaceholder` | 残留模板占位符拒绝 |
| `TestC3OfficeStructureExternalRelIsExempt` | External 关系豁免包内闭合 |
| `TestC3OfficeStructureRealRendererOutputPasses` | 本机真实 `render.mjs` 渲染 pptx+docx，产物通过新结构校验 |

## 3. 实跑命令与退出码

工作目录：`F:\code\project\OPS`；服务端包 `server/internal/app`。

| # | 命令 | 结果 | 日志 |
| --- | --- | --- | --- |
| 1 | `go test ./internal/app -run 'TestC3' -count=1`（改动前基线） | **EXIT=0**，`ok ops/internal/app 156.672s`（既有 C3 用例基线全绿） | `logs/baseline-c3-office.log` |
| 2 | `go test ./internal/app -run 'TestC3OfficeStructure' -count=1 -v` | **EXIT=0**，9/9 PASS（含真实渲染产物校验），`ok 66.436s` | `logs/structure-unit.log` |
| 3 | `go test ./internal/app -run 'TestC3' -count=1 -vet=off`（夹具改动后回归） | **EXIT=0**，`ok ops/internal/app 38.852s`（既有 C3 用例未被夹具更新破坏） | `logs/c3-regression.log` |
| 4 | 渲染器 CLI 探针（合成 JSON 经 stdin） | 缺 `--out` → **exit=2**；`target:"xls"` → **exit=1**（`target 必须是 pptx 或 docx`） | `logs/renderer-cli-probe.log` |

环境备注：第 2 次回归首次编译时命中本机共享 GOCACHE 中被并行 agent/清理机制淘汰的 vet 事实文件（`could not import strings/...` 一类，非本路代码问题）；按协调要求**未清理全局缓存**，改以 `-vet=off` 复跑通过。标准库/包编译事实在缓存缺失时由 Go 工具链按需重建，未删除任何仓库文件。

### 3.1 本机合成导出产物（证据样本，非用户文档）

`tools/office-render/render.mjs` 直接渲染，未走数据库：

| 文件 | 字节 | SHA-256 | ZIP 条目数 |
| --- | --- | --- | --- |
| `samples/sample.docx` | 37,531 | `328066b3c2ce974082b2d71950f7ab128c8239a2f3fa8307dd34acea5d5cdde6` | 19 |
| `samples/sample.pptx` | 49,601 | `ee7ca6f393f71c5319c9bba0b8793857367214676acc0cb48b37a98d91b23c7c` | 25 |

两份样本已通过第 2 条用例同口径的结构校验；样本仅用于本地链路与结构证据，不代表真实 Office 打开兼容。

## 4. 已本地验证项（逐项对应规格）

- **导出产物**：Node 渲染器可由 stdin JSON 生成 DOCX/PPTX；产物为可解包 OPC 包，含 AIGC=true 自定义属性、core description“由 OPS 生成”、DOCX 页脚“AI 生成内容”；同输入同字节（确定性），不同修订号哈希不同（既有 `TestC3NodeRendererDeterministicAndAIGC` / `TestC3NodeRendererRevisionChangesHash` 保留通过）。
- **结构/OOXML 校验**：新增 8 类负向夹具（缺 Content_Types、不良构 XML、悬空关系、重复 Id、路径穿越、占位符残留、外部关系豁免、合法最小包）全部按预期拒绝/放行；真实渲染产物通过校验。
- **错误分支（既有 + 本轮）**：渲染器非零退出、超时、空产物、非法 ZIP、Node 缺失、渲染器目录缺失、封面资产缺失/不可读/哈希不一致、同名异内容、complete 摘要篡改、坏模板缺 core description——既有测试覆盖并在回归中保持绿色；CLI 探针补记 exit=2 / exit=1 两条命令行口径。
- **索引/哈希登记**：`work_build_artifact` 记录 kind/name/storage_path/mime/bytes/sha256；manifest `office_hash` 覆盖单产物与 pptx+docx 双产物（既有 `TestC3CompleteWritesOfficeManifest` / `TestC3CompleteWritesDualOfficeManifestHash`）。

## 5. 未验证 / 外部阻塞（如实保留，不冒充通过）

1. **真实 Microsoft Office / WPS 人工打开**：本机无 Office/WPS/LibreOffice，无文件关联、无 COM 注册；`shell.openPath` 成功回执、打开后排版/分页/字体兼容、回执截图（脱敏）均**未验证**，属外部环境阻塞。OOXML 结构解析通过不能替代真实 Word/PowerPoint/WPS 打开验收。
2. **UB-09-1 桌面打开 IPC 与回执链路**：当前未落地。涉及新增桌面 IPC 通道、preload 桥、主进程路径守卫与打开回执登记；其成功分支必须在装有 Office/WPS 的机器上验收，本机只能验证失败分支文案。按“高风险/新路由先报边界不擅改”的要求，本路未新增通道与前端入口；待 owner 明确是否在无 Office 环境先落地“打开失败可读提示 + 回执占位”骨架，或待真实 Office 环境到位后再接线。
3. **UB-09-3 桌面集成 E2E**：真实文件存在→打开→回执的旅程用例未编写；无 Office 环境下的明确提示 UI 未实现。现有 E2E（`c3-office-export.spec.ts` / `c3-office-export-electron.spec.ts`）仅覆盖收敛后核心目标与历史产物回读，不构成打开验收。
4. **Docker 镜像内渲染链路**：本轮未重建/部署镜像；`docs/08` 既往记录的容器内 node 可用性与确定性哈希证据不在本轮复核范围。
5. **真实模板排版兼容**：固定模板在真实 Office 中的分页、图片缩放、字体替换未验；封面主图嵌入关系结构由既有测试覆盖，视觉效果未验。

## 6. 边界与未触碰清单

- 未改：`shared/`（含 `office-templates.json`）、`docs/04/06/08/46/90`、`deploy/`、`renderer/`、`desktop/src/`、数据库迁移、环境默认开关、HC-01～31 测试。
- 未执行：真实平台发布、外部写入、批量操作；未读写用户个人文档；样本全部为本地合成。
- 工作树内既有未提交改动（并行切片）一律未触碰、未回退、未夹带进本路改动。
- 本路改动文件：
  - 新增 `server/internal/app/cx_office_structure.go`
  - 新增 `server/internal/app/cx_office_structure_test.go`
  - 修改 `server/internal/app/cx_build_artifacts.go`（+3 行接线）
  - 修改 `server/internal/app/cx_office_export_test.go`（夹具补齐，+21/-4）
  - 证据目录 `docs/42-evidence/RC-21/2026-12-23/w19/b09/`（本报告、日志、合成样本）

## 7. 证据文件清单

- `report.md`：本报告。
- `logs/baseline-c3-office.log`：改动前 `TestC3` 基线（EXIT=0，156.672s）。
- `logs/structure-unit.log`：新增结构校验 9 用例 `-v` 输出（EXIT=0，66.436s）。
- `logs/c3-regression.log`：夹具改动后 `TestC3` 回归（EXIT=0，38.852s，`-vet=off`，原因见 §3 备注）。
- `logs/renderer-cli-probe.log`：渲染器 CLI 缺参/非法 target 退出码探针。
- `samples/sample.docx`、`samples/sample.pptx`：本地合成导出样本（哈希与条目数见 §3.1）。
