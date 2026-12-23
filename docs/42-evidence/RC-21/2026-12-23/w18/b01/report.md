# W18-B01 OCR 可见文字扫描：最保守评估与接线可行性结论

- 任务：W18-B01（隐私报告可见文字 OCR）。核查“B-01 OCR 接线是否属于可安全落地的产品任务；若涉及未批准产品选择，先按最保守方案评估并记录，不伪造通过”。
- 基线 HEAD：`057d353e`；执行环境：本机 Windows，PowerShell 7.6.4；未 `git add/commit/push`（由 Organizer 统一提交）。
- 范围红线：只动 privacy / cx_privacy 相关文件、测试与本证据目录；未改共享 `docs/04/06/08/46/90`、`shared/`、`renderer/`、`desktop/`、`deploy/`、锁文件；仓库内他人/并行切片遗留的未提交改动一律未触碰、未回退。
- 数据边界：本路未对真实用户图片做扫描；未外发任何图片；报告不含伪造的真实模型 OCR 效果结论。

## 0. 结论（先说判断）

**不接线（不接 OCR/vision 外发链路），保留 `VisibleTextCoverage()` = `not_scanned`。**

依据：当前**不存在已批准的产品决策或默认外发授权**。把用户图片送模型做 OCR 属于隐私相关的产品动作，涉及外发去向、选模/成本限额、隐私告知与同意、误报漏报口径、OCR 失败是否阻断保存/下载、审计与脱敏等一串尚未拍板的选择；`docs/46 §11.7` B-01 仍标注为“产品/owner 决策”，并明确“未批保持缺口记录，不伪造扫描覆盖”。工程上多模态调用形态虽可复用，但**接入点、任务类型、路由配置、环境开关、失败降级口径均缺位**，不能仅凭网关形态可行就落地为隐私扫描链路。

本路仅补了一个**诚实覆盖守卫测试**（锁定未扫描状态与旧键镜像，防止无扫描链路时对外宣称已检查），未改任何业务源码、未把 `visible_text` 翻成 `checked`、未新增 vision 外发调用。

## 1. 盘点结果

### 1.1 隐私报告 / coverage 契约

- 报告结构：`server/internal/domain/privacy/privacy.go` `Report.Coverage` 为 `map[string]string`（`:86-101`）。
- 覆盖键与取值（`:218-228`）：

| 键 | 取值 | 现状 |
| --- | --- | --- |
| `text` | `scanned` | 标题/摘要/段落文本走既有规则 |
| `html_dom_attributes_css` | `scanned` | HTML DOM 文本/属性/CSS 在扫描范围；data-URI 图片 base64 不按文本扫描（`:316-319`） |
| `image_metadata` | `checked` / `not_scanned` / `failed` | 仅 EXIF/XMP/IPTC/注释/PNG 文本块剥离与解析校验；像素内容不检查（`:177-197`） |
| `visible_text` | `checked` / `not_scanned` | **恒 `not_scanned`**，`VisibleTextCoverage()` 硬编码（`:103-107`） |
| `image_bytes_exif` | 镜像 `image_metadata` | 旧兼容键（`:111-118`） |
| `image_visible_text` | 镜像 `visible_text` | 旧兼容键（`:226`） |
| `zip_text_items` | `not_applicable` | ZIP/Office 内嵌图不在本扫描范围 |

- 失败口径：图片元数据解析失败按 `failed` 失败关闭（`canariesOK=false`，`:194-197`）；**可见文字目前没有失败态**，只有 `not_scanned`。
- 后端报告**没有**“图片无泄漏/leak-free”之类的自夸标志；诚实信号来自 coverage 的 `not_scanned` 状态。

### 1.2 图片上传 / CX 构建入口

| 入口 | 代码 | 现有隐私处理 | 可见文字 OCR |
| --- | --- | --- | --- |
| 作品素材上传 `uploadAsset` | `server/internal/app/assets.go:283-319` → `processImage`（`:232-281`） | JPEG 入库前 `imagemeta.Sanitize` 剥离元数据；清理失败返回校验错误（`:257-265`）；PNG/GIF 转码重编码 | **无** |
| CX 构建产物上传 `uploadCXBuildArtifact` | `server/internal/app/cx_build_artifacts.go:35-232` | PNG 产物入库前 `imagemeta.Sanitize`；失败 422 `image_metadata_failed` 阻断（`:102-111`）；原始上传哈希单独留痕（`:114-118`、`:224-230`） | **无** |
| CX 完成隐私扫描 | `cxScanBuildArtifacts` → `privacy.ScanBuildArtifacts` | 文本/HTML/CSV/文件名 + 图片元数据；图片像素与可见文字不进规则 | **无业务入口** |

### 1.3 既有 vision 客户端 / 模型配置核查

- 多模态调用形态**已存在**，可复用：
  - `server/internal/ai/client.go:62-66`：`Message.Images`（数据 URL）序列化为 OpenAI 多模态 `image_url` 内容段。
  - `server/internal/app/aicore.go:32-62`：`aiTask.Images` 注释“the route must point at a vision model”。
  - 路由按 `task_type` 从 DB `model_route` / `model_provider` 解析，供应商带 `vision_ok` 标志（`aicore.go:97-138`）。
- **唯一业务消费方是截图识别**：`server/internal/app/metric_screenshot.go:438`，`Images: images` 走 `metric_screenshot` 路由；这是数据截图识别，**不是隐私 OCR 入口**，其调用形态可作接线参照，但不构成 B-01 验收证据。
- 允许的模型任务类型枚举（`server/internal/app/agent_tools_settings.go:6-13`）含 `metric_screenshot`、`image_alt`，**没有隐私 OCR 专用任务类型**。
- **无隐私 OCR 环境开关**：全仓检索 `OPS_*VISION` / `OPS_*OCR` / `privacy_ocr` / `privacy_vision`，仅命中 mock 模型的 `OPS_MOCK_NO_VISION`（`server/internal/mock/llm.go:28,260`），与隐私扫描无关。
- 桌面端：未发现隐私/OCR 专用调用；设备观察截图链路不构成可见文字扫描入口（与 W16 B-01 核实一致）。

### 1.4 `visible_text` 字段与前端展示

- 前端 `renderer/pages/work/BuildPanel.tsx`：
  - `visibleTextLabel`（`:80-82`）：`checked` → “已扫描”，否则 “未扫描”；`imageMetaLabel`（`:72-78`）：`checked`/`failed`/默认“未检查”。
  - 报告展示行（`:412`）：“图片元数据：…；图内可见文字：…。未扫描项不代表文件无泄漏。”
- `shared/` 内**没有** `visible_text` / `image_metadata` 的强类型契约（前端按宽松 `Record<string,string>` 读取）。
- 前端当前口径与后端 `not_scanned` 一致，**无需改动**。

### 1.5 这是工程接线还是产品决策

**主要是产品决策，不是纯工程接线。** 可复用的只是多模态传输与路由解析这套工程骨架；以下选择都属产品/隐私口径，尚未拍板：

1. **外发去向与授权**：图片是否允许送模型——本机网关（`127.0.0.1:3425`）还是第三方云模型；是否需要用户明确知悉/同意；默认是否关闭。
2. **选模、成本与限额**：可用 vision 模型清单、单价/额度、超时、并发与失败降级策略。W16 探针仅 `auto/deepseek-v4.1-flash` 对合成样张完整识别；`glm-5.3-flash` 402、`GLM-5.4` 429（上游余额/限流），可选模型与成本未决。
3. **误报/漏报口径**：OCR 转出的文本再走既有隐私规则（邮箱/手机号/IP/本机路径/密钥令牌等）；OCR 文本本身是否入报告、是否遮蔽；模型漏识别（漏报）由谁负责、报告如何标注“未覆盖”。
4. **失败是否阻断**：OCR 失败 / 模型不可用时 coverage 标 `failed` 还是 `not_scanned`；是否阻断保存、下载、构建完成（当前 `image_metadata` 失败 422 阻断；`visible_text` 尚无失败态与阻断口径）。
5. **审计与脱敏**：OCR 调用是否登记 `ai_call` 账本；日志/错误信封不落图片明文与 OCR 明文；审计字段（参照素材上传的 `source_sha256`/`metadata_stripped`）。
6. **扫描范围**：ZIP/Office 内嵌图片是否纳入（当前明确不在范围）；内联 HTML data-URI 图片是否纳入。
7. **文档登记顺序**：按 `docs/46 §11.7` 口径，须先在 `docs/04/06/90` 登记需求、契约与隐私边界，再接线实现。

## 2. 保守决策与处置

### 2.1 决策

- **不接线**：未新增任何 vision 外发调用、未新增隐私 OCR 任务类型/路由/配置/环境开关；未把 `visible_text` 或 `image_visible_text` 翻成 `checked`。
- **保留诚实占位**：`VisibleTextCoverage()` 仍返回 `not_scanned`；报告继续如实声明可见文字未扫描，不宣称文件无泄漏。
- **不伪造通过**：本路未对真实用户图片扫描；W16 合成样张 OCR 识别成功只证明网关形态可行，**不视为隐私扫描链路已验收**。

### 2.2 补强的诚实守卫（唯一代码改动）

新增包级测试 `TestVisibleTextCoverageRemainsHonest`（`server/internal/domain/privacy/privacy_test.go`），锁定：

1. `VisibleTextCoverage()` == `not_scanned`（未扫描占位常量不被提前翻转）；
2. 生成报告中 `visible_text` 与旧键 `image_visible_text` 均 == `not_scanned`，无 OCR 链路不得对外宣称已扫描；
3. 旧键镜像关系：`image_visible_text` 跟随 `visible_text`；`image_bytes_exif` 跟随 `image_metadata`（干净 PNG 元数据 `checked`）。

> 守卫目的：防止后续改动在缺少真实扫描链路、缺少 owner 批准时，把可见文字覆盖口径误标为已检查（即“伪造扫描覆盖”）。该测试不调用模型、不发网络请求，属纯契约/诚实性守卫。

### 2.3 未做的事（边界声明）

- 未接网关 vision 到上传/预检入口；未实现 OCR 文本回扫规则；未改 coverage 取值枚举；未改前端展示；未动 `shared/`、`desktop/`、`deploy/`。
- 未评估“默认关 + 显式环境开关 + 仅本机/已配置网关 + 不落明文日志 + 失败保留 not_scanned + 不阻断主流程 + 明确审计”的最小 opt-in 适配器实现——在产品决策（外发去向、失败口径、审计边界）拍板前，该适配器缺少可落地的规格依据，本次不预备半成品链路。

## 3. 验证命令与结果

工作目录：`F:\code\project\OPS\server`。Go 工具链 `go1.26.12 windows/amd64`。

| # | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 1 | `go test ./internal/domain/privacy/... -count=1 -v` | 0 | `privacy` 7 PASS（含新增 `TestVisibleTextCoverageRemainsHonest`）、`imagemeta` 4 PASS；日志 `privacy-package.log` |
| 2 | `go build ./...` | 0 | 构建通过，无输出 |
| 3 | `go vet ./internal/domain/privacy/...` | 0 | 无告警 |
| 4 | `go test ./internal/app -run 'TestProcessImage\|TestPrivacy\|TestCXPrivacy\|TestCXBuildPrivacyAck\|TestCXBuildDownloadGate' -count=1` | 0 | `ok ops/internal/app 16.320s`；日志 `app-privacy-targeted.log` |

- 前端未改，未跑 renderer `typecheck` / `test:unit`（无前端改动）。
- 备注：测试期间 `internal/app` 包一度因并行 B-11 切片正在写入 `agent_grants.go` 出现瞬时“未用 import”构建失败；重跑即通过。该文件非本路改动，本路未触碰、未回退。
- 既有 HC 守卫（`hc_test.go` HC-01～HC-31）未删、未跳、未放宽；本路未运行全包 app 测试（包内其他慢测试受本机超时限制，沿用既有口径，定向子集已过）。

## 4. 精确缺口与不能写通过的原因

### 4.1 缺口清单（未接线项）

1. 隐私扫描侧无 OCR/vision 扫描器；`VisibleTextCoverage()` 恒 `not_scanned`。
2. 无隐私 OCR 任务类型、无 `model_route` 专用路由、无环境开关/默认关配置。
3. 无 OCR 文本回扫既有隐私规则的链路；无 OCR 失败态（`failed`）定义与阻断口径。
4. 无 OCR 调用审计/脱敏规格；`ai_call` 账本未登记隐私 OCR 调用类型。
5. 前端仅按 `checked`/非 `checked` 展示，未覆盖未来 `failed` 态文案（待产品口径后再补）。
6. ZIP/Office 内嵌图、HTML data-URI 图片是否纳入扫描未定义。

### 4.2 不能写“通过/已交付”的原因

- 缺**已批准的产品决策**：外发去向、选模成本、告知同意、误报漏报、失败阻断、审计边界均未拍板；`docs/46 §11.7` B-01 仍为“产品/owner 决策”。
- 缺**真实扫描证据**：未对真实用户图片做扫描；W16 合成样张 OCR 通过只证明网关形态可行，不构成隐私链路验收；两个 vision 模型 402/429 余额/限流未决。
- 按项目口径区分四种状态：本项**需求已设计（`not_scanned` 口径）、代码仅实现元数据剥离、验证通过的是定向守卫/元数据测试、任务未交付**。不得把“文档登记 / 代码存在 / 测试通过”记为“隐私 OCR 已验收”。

## 5. 需要的外部 / 产品决策项（owner 拍板后另开工单）

1. 是否允许图片外发模型做 OCR；本机网关 vs 第三方；默认关闭还是按需开启；隐私告知与同意文案。
2. 选模/供应商、单价与额度、超时/并发、失败降级策略。
3. OCR 失败/模型不可用的 coverage 取值（`failed` 或 `not_scanned`）；是否阻断保存/下载/构建完成。
4. OCR 文本回扫规则的范围、报告遮蔽与漏报标注口径。
5. 审计登记与脱敏要求（不落图片/文本明文日志；`ai_call` 账本与审计字段设计）。
6. 扫描范围：ZIP/Office 内嵌图、HTML data-URI 图片是否纳入。
7. 文档登记顺序：获批后先更新 `docs/04`（需求/验收条件）、`docs/06`（coverage 契约与取值语义）、`docs/90`（决策与隐私边界），再实现接线与实测。

## 6. 建议的文档更新口径（本路未改，由归口工单执行）

- **docs/46 §11.7 B-01 行**：维持“产品/owner 决策”；补接线前置条件清单（§5 的 1–6 项），注明未批前保持 `not_scanned`、不新增外发链路、不伪造扫描覆盖。
- **docs/90**：owner 批准后登记决策：图片外发边界、选模/成本、失败降级、审计与脱敏；未批不登记为已决策。
- **docs/04 / docs/06**：补 OCR 验收条件与 coverage 取值语义（`checked` / `not_scanned` / `failed` 各自含义与阻断关系）；明确 ZIP/Office 内嵌图范围。
- **docs/08**：待真实链路接通并有脱敏证据后，再回填 B-01 实施记录；本路不提前记通过。

## 7. 本次修改文件

| 文件 | 改动 |
| --- | --- |
| `server/internal/domain/privacy/privacy_test.go` | +42 行；新增 `TestVisibleTextCoverageRemainsHonest` 诚实覆盖守卫（锁定 `not_scanned` 与旧键镜像） |

证据目录：`docs/42-evidence/RC-21/2026-12-23/w18/b01/`
- `report.md`（本文件）
- `privacy-package.log`（privacy + imagemeta 包定向测试）
- `app-privacy-targeted.log`（app 图片处理与隐私门禁定向测试）

## 8. 未验证项与已知风险

1. 真实用户图片 OCR、真实模型链路、第三方外发合规：未执行，保持阻塞，不冒充通过。
2. OCR 失败阻断口径、`failed` 态与前端文案：待产品决策后实现并补测试。
3. 并行 B-11 切片工作树状态可能在本路复核期间变化；本路仅确认 `privacy_test.go` 改动不影响 `internal/app` 构建，未代其修复。
4. 全包 `internal/app` 测试本机超时限制未跑；结论以本路定向子集与既有 W16 记录为准。
