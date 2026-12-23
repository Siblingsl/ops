# W16 余项盘点报告（B / E / F 组，部分完成项）

- 基线 HEAD：`f23f0b6d`｜盘点日期：2026-12-23｜执行环境：Windows（本机 ASUS），PowerShell 7.6.4
- 盘点范围：docs/46 §3 中标注「部分完成 / 仅本地 / 阻塞」的 B-02、B-03、B-04、B-06、B-12、B-13、B-16、E-04、E-07、E-13R、E-18、E-19、F-02、F-04、F-05
- 口径：区分「需求已设计 / 代码已实现 / 验证已通过 / 任务已交付」；未跑通的用例不记通过，不伪造外部账号、真实平台、真实模型、人工盲评结果。
- 本地验证环境：Docker Desktop 引擎本机启动后，`docker compose -f deploy/docker-compose.dev.yml up -d`（PostgreSQL `localhost:5440`，容器 `ops-dev-postgres-1`），供 Go / DB 测试使用；未触碰任何生产数据。
- 边界：本路只做只读复核、既有测试/脚本复跑与证据归档；**未修改**源码、测试、脚本、`docs/08`、`docs/46`、`docs/90`、`route-permissions.json`、锁文件，未执行 `git add/commit/push`。F-02 的 C3/OPT03/全量系列归 W16-F02 路，本路未编辑其范围文件。

## 0. 结论总览

| 工单 | 本地缺口判定 | 本轮本地验证 | 仍受限 / 阻塞 |
| --- | --- | --- | --- |
| B-02 下载门禁 | 无未补本地缺口 | Go 门禁/告警/健康用例 exit 0 | 真实平台下载链路、真实渲染产物对比、正式环境扫描器健康核验 |
| B-03 长图/HTML 交付 | 无未补本地缺口 | Go 边界/open journey 用例 exit 0 | 真实长图导出耗时与渲染对齐、HTML 产物真实浏览器对比 |
| B-04 视觉 DNA | 无未补本地缺口 | Go DNA/水印/清单用例 exit 0 | DNA 真实生成产物视觉一致性人工比对（人工盲评类，未冒充） |
| B-06 对话共享/导出 | 无未补本地缺口 | Go + renderer 用例 exit 0 | 真实多用户共享、跨工作区权限、真实导出链路 |
| B-12 组件化模板编辑器 | 无未补本地缺口 | Go layout + app + renderer 用例 exit 0 | 真实模板多端渲染对比、跨账号复用 |
| B-13 CX 整项收口 | 无未补本地缺口 | `go test ./cmd/ops/...` exit 0 | 真实平台 CLI 导出/备份/核验环境 |
| B-16 复盘指标单位 | 无未补本地缺口 | Go + renderer 用例 exit 0 | 真实账号指标补录、真实平台指标口径核对 |
| E-04 测试债复核 | 无本地代码缺口（归口复核沿用 W15-C） | renderer 边界守卫 7 pass exit 0 | 残留用例归 E-12 / E-03；B-15 人工盲评未做；CI audit 闸门归 F-05 |
| E-07 S05 profile 采集 | 无未补本地缺口 | desktop 构建 exit 0；桌面测试 57 pass exit 0 | 真实小红书主页快照采集；微信侧仍为 stub，未伪造 |
| E-13R 设备连接器限制收口 | 本地守卫/审计清单在位；合规与真机矩阵外部 | charset 3 pass、commands 9 pass exit 0 | 真机 UIA 写入/观察矩阵；GPL 定性法务书面意见；版本差上游观察项 |
| E-18 CA 矩阵 | 纯外部验收项，本地只读核验已登记 | 无新增本地命令 | owner 真实账号、隔离工作区、受保护存储可用桌面环境 |
| E-19 文档解析边界 | 预算/并发用例本地通过；完整解析套件本机资源不足未跑通 | budget exit 0；对抗边界 11 顶层用例（15 子项）PASS，CSV 空包用例本机超时 | 大 DOCX 延迟/内存基线、CSV 空包用例本机未完成、真实大文件边界 |
| F-02 测试债守卫（非重叠只读） | 无本地缺口；F02 范围以 W16-F02 路为准 | 边界守卫 7 pass exit 0 | 旧矩阵脚本属 BE-03；`web/` 空残留目录待 D-224 清理收口 |
| F-04 迁移演练 | 本地演练脚本/用例在位并复跑通过 | `go test ./internal/db -run TestF04` exit 0 | 00088 正式环境迁移/降级（owner 窗口）；备份加密/异地归档；大量级耗时压测 |
| F-05 依赖安全（不改锁文件） | 无本地可直接消除项；desktop 审计新登记 1 条 high | renderer audit 0 exit 0；desktop audit 2 high exit 1；govulncheck 0 exit 0 | plist 跨 major 与 es-toolkit 升级须 owner 决策；CI audit 闸门未补 |

---

## 1. B 组

### 1.1 B-02 下载门禁

**本地缺口判定**：无未补本地缺口。服务端门禁、隐私告警、扫描器健康接口与测试均在位。

**已核对源码 / 测试**：
- `F:\code\project\OPS\server\internal\app\cx_build_downloads.go`（下载门禁、输出选择、清单与失败稳定码）
- `F:\code\project\OPS\server\internal\app\cx_privacy_health.go`（扫描器健康模型/判定）
- 路由注册：`F:\code\project\OPS\server\internal\app\routes_register.go`（`GET /api/v1/cx/privacy-scanner/health`）
- 测试：`cx_build_downloads_test.go`、`cx_privacy_health_test.go`（门禁绑定/正式开关/健康失败/告警映射）

**实跑命令与退出码**（工作目录 `F:\code\project\OPS\server`）：

```powershell
go test ./internal/app -run 'TestCXBuildDownloadGate|TestCXBuildOutputSelection|TestCXBuildManifestDownload|TestCXBuildPrivacyAck|TestCXBuildDownloadGateFormal|TestCXBuildDownloadGateHealth|TestPrivacyHealth|TestCXPrivacy' -count=1
# 退出码 0；ok  ops/internal/app  14.226s
```

**证据文件**：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b02-gate.log`

**仍受限原因**：真实平台草稿/已发布/法律状态下载链路、真实渲染产物与设计稿对比、正式部署环境扫描器健康可达性，需真实账号 / 平台 / 部署环境（对应 UE-02-1/2/3）；本轮未以 mock 或夹具冒充真实闭环。

**§11 可执行细化步骤**：
1. owner 提供隔离测试账号与平台登录态；
2. 走通草稿 → 已发布 → 法律状态三类下载，留存请求/响应/产物脱敏记录；
3. 真实浏览器对比长图与卡片产物与设计稿的对齐度；
4. 在正式部署环境核对扫描器健康接口可达性与降级提示；
5. 上述证据归档 `run.md` + 脱敏截图 + 响应，回写 docs/08（由归口工单执行）。

### 1.2 B-03 长图 / HTML 交付

**本地缺口判定**：无未补本地缺口。边界尺寸、open journey 与接线测试在位。

**已核对源码 / 测试**：
- `F:\code\project\OPS\server\internal\app\cx_artifact_validate.go`
- 测试：`cx_artifact_validate_test.go`（779/780/781、59999/60000/60001 边界与 PNG 分段/回执）、`cx_artifact_journey_open_test.go`（UB-03 open journey）、`cx_b03_b04_wiring_test.go`（B-03/B-04 接线）

**实跑命令与退出码**（工作目录 `F:\code\project\OPS\server`）：

```powershell
go test ./internal/app -run 'TestValidateLongImage|TestUB03FormalJourney|TestB03LongImage|TestB04Cards|TestCXVisualDNA|TestCXVisualDNACardCompose|TestCXBuildArtifactZipManifest' -count=1
# 退出码 0；ok  ops/internal/app  22.397s
```

**证据文件**：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b03-b04.log`

**仍受限原因**：60000px 级真实长图导出耗时/资源、HTML 产物在真实浏览器的排版对比（UE-03-1/2），本机未做真实平台导出。

**§11 可执行细化步骤**：
1. 真实账号导出长图，记录尺寸、耗时、内存/磁盘占用；
2. 浏览器逐段对齐比对文字、图片、版式与设计稿；
3. HTML 产物在真实浏览器校验交互与样式；
4. 异常素材（超长文/缺图）降级路径留痕；证据归档后回写 docs/08。

### 1.3 B-04 视觉 DNA

**本地缺口判定**：无未补本地缺口。DNA 合成、水印、打包清单测试在位。

**已核对源码 / 测试**：
- `F:\code\project\OPS\server\internal\app\cx_visual_dna.go`、`cx_watermark.go`、`cx_zip_manifest.go`
- 测试：`cx_visual_dna_test.go`、`cx_watermark_test.go`、`cx_zip_manifest_test.go`（同 1.2 命令复跑）

**实跑命令与退出码**：见 1.2 命令，退出码 0；日志 `b03-b04.log`。

**证据文件**：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b03-b04.log`

**仍受限原因**：DNA 真实生成产物的色调/版式一致性属人工比对（UE-04-2，人工盲评类），本轮未做、不冒充；真实品牌样例与多组产物比对未在本机执行。

**§11 可执行细化步骤**：
1. owner 提供品牌样例与基准产物；
2. 生成 ≥2 组 DNA 产物，人工比对色调、字体、版式一致性；
3. 核验水印随包、清单条目与产物哈希一致；
4. 比对结论与样例归档；偏差项回写设计/实现工单。

### 1.4 B-06 对话共享 / 导出

**本地缺口判定**：无未补本地缺口。共享、撤销、导出与前端权限渲染测试在位。

**已核对源码 / 测试**：
- `F:\code\project\OPS\server\internal\app\conversation_share.go`、`conversation_export.go`
- 测试：`conversation_share_test.go`、`conversation_export_test.go`；renderer `F:\code\project\OPS\renderer\tests\conversation-share.test.mjs`

**实跑命令与退出码**：

```powershell
# 工作目录 F:\code\project\OPS\server
go test ./internal/app -run 'TestConversationShare|TestConversationExport' -count=1
# 退出码 0；ok  ops/internal/app  16.441s

# 工作目录 F:\code\project\OPS\renderer
node --test tests/conversation-share.test.mjs tests/b12-layout-templates.test.mjs
# 退出码 0；# pass 14
```

**证据文件**：
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b06.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b06-b12-renderer.log`

**仍受限原因**：真实多用户共享场景、跨工作区/跨成员权限边界、真实导出链路与端到端留存（UE-06-1/2/3），需真实账号与测试成员。

**§11 可执行细化步骤**：
1. 隔离工作区准备成员 A / B；
2. A 发起共享，B 核验只读/评论权限与可见范围；
3. 撤销操作逐条执行并核验对方失效；
4. 真实导出会话留存脱敏记录；越权尝试用例留痕；归档后回写 docs/08。

### 1.5 B-12 组件化模板编辑器

**本地缺口判定**：无未补本地缺口。schema/渲染、模板 CRUD 与前端画布测试在位。

**已核对源码 / 测试**：
- `F:\code\project\OPS\server\internal\layout\render.go`、`schema.go`、`render_test.go`
- `F:\code\project\OPS\server\internal\app\layout_template.go`、`layout_template_test.go`
- renderer `F:\code\project\OPS\renderer\tests\b12-layout-templates.test.mjs`

**实跑命令与退出码**：

```powershell
# 工作目录 F:\code\project\OPS\server
go test ./internal/layout/... -count=1
# 退出码 0；ok  ops/internal/layout  0.054s
go test ./internal/app -run 'TestLayoutTemplate' -count=1
# 退出码 0；ok  ops/internal/app  25.672s

# 工作目录 F:\code\project\OPS\renderer（同 1.4 命令）
node --test tests/conversation-share.test.mjs tests/b12-layout-templates.test.mjs
# 退出码 0；# pass 14
```

**证据文件**：
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b12-layout.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b12-app.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b06-b12-renderer.log`

**仍受限原因**：真实模板在多端/多版式的渲染对比、跨成员模板复用与权限核验（UE-12-1/2），需真实账号。

**§11 可执行细化步骤**：
1. 真实账号创建/编辑模板，核对区块、主题 Token、预览；
2. 渲染到不同版式比对一致性；
3. 跨成员复用与可见权限核验；
4. 导出/分享产物留痕；归档后回写 docs/08。

### 1.6 B-13 CX 整项收口

**本地缺口判定**：无未补本地缺口。CLI 残项与命令守卫测试在位。

**已核对源码 / 测试**：
- `F:\code\project\OPS\server\cmd\ops\verify.go`
- 测试：`F:\code\project\OPS\server\cmd\ops\cli_residual_test.go`、`verify_test.go`

**实跑命令与退出码**（工作目录 `F:\code\project\OPS\server`）：

```powershell
go test ./cmd/ops/... -count=1
# 退出码 0；ok  ops/cmd/ops  0.210s
```

**证据文件**：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b13-cli.log`

**仍受限原因**：真实平台 CLI 导出 / 备份 / 核验链路与核验环境（UE-13-1/2）未在本机跑通；设备连接器真机矩阵另见 E-13R。

**§11 可执行细化步骤**：
1. owner 提供本机核验环境与 CLI 运行前提；
2. 导出、备份、校验逐条跑通，记录命令与退出码；
3. 与设计契约逐项对账，缺口回写对应工单；
4. 证据归档后回写 docs/08。

### 1.7 B-16 复盘指标单位

**本地缺口判定**：无未补本地缺口。单位归一化、编码、投影与前端单位入口测试在位。

**已核对源码 / 测试**：
- `F:\code\project\OPS\server\internal\app\metric_b16_unit_test.go`、`metric_share_unit_test.go`、`metric_unit_encoding_test.go`、`metric_unit_projection_test.go`
- renderer `F:\code\project\OPS\renderer\tests\b16-metric-unit.test.mjs`

**实跑命令与退出码**：

```powershell
# 工作目录 F:\code\project\OPS\server
go test ./internal/app -run 'TestB16|TestMetricUnit|TestShareUnit|TestMetricUnitEncoding|TestMetricUnitProjection' -count=1
# 退出码 0；ok  ops/internal/app  59.986s

# 工作目录 F:\code\project\OPS\renderer
node --test tests/b16-metric-unit.test.mjs
# 退出码 0；# pass 4
```

**证据文件**：
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b16-go.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\b16-renderer.log`

**仍受限原因**：真实账号指标手工补录、真实平台指标快照字段与展示口径核对（UE-16-1/2），需真实账号与平台数据。

**§11 可执行细化步骤**：
1. 真实账号手工录入浏览/点赞/完播等指标，核对单位与倍数换算；
2. 平台快照字段与界面展示口径对账；
3. 未知/兼容单位读取路径抽样核验；
4. 记录脱敏证据并归档，回写 docs/08。

---

## 2. E 组

### 2.1 E-04 测试债复核

**本地缺口判定**：无本地代码缺口。归口复核结论沿用 W15-C（`docs/42-evidence/RC-21/2026-12-22/w15/C-report.md`）；本轮只读确认引用规格仍在位，未重复全量单测。

**已核对**：
- 桌面 E2E 规格目录 `F:\code\project\OPS\renderer\e2e\`（207 个 `.spec.ts`，含 `agent-routines.spec.ts`、`b06-conversation-share.spec.ts`、`b12-layout-templates.spec.ts`、`b13-desktop-privacy-warn-receipt.spec.ts`、`b16-metric-unit.spec.ts`、`cx19-formal-download-journey.spec.ts`、`cx08-visual-dna.spec.ts` 等）。
- 边界守卫：`F:\code\project\OPS\renderer\tests\e2e-boundary.test.mjs`。

**实跑命令与退出码**（工作目录 `F:\code\project\OPS\renderer`）：

```powershell
node --test tests/e2e-boundary.test.mjs
# 退出码 0；# pass 7 / fail 0
```

**证据文件**：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\f02-boundary.log`

**仍受限原因 / 归属**：
- 残留 `TestRoutine` 相关用例 → 归 **E-12**；
- 1 条评论簇服务测试 → 归 **E-03**；
- 7 条 UIA opt-in 跳过映射 → 归 **E-12**；
- 3 条离线 **B-15 人工盲评**未做（不冒充、不记通过）；
- CI 无 `pnpm audit` / `govulncheck` 闸门 → 归 **F-05** 建议项；
- 全量 renderer 单测结果以 W16-F02 路与 CI 记录为准，本路不重复登记。

**§11 可执行细化步骤**：
1. E-12 解封后按规格逐条补自动化用例并复跑；
2. E-03 解封后补评论簇服务测试；
3. B-15 人工盲评由 owner 组织样例与评审人，记录盲评结论；
4. F-05 决策后在 CI 补只读 audit 步骤；
5. 各归属工单解封后回写 docs/08。

### 2.2 E-07 S05 profile 采集

**本地缺口判定**：无未补本地缺口。小红书主页 profile 快照链路与桌面测试在位；微信侧仍为 stub，未伪造。

**已核对源码 / 测试**：
- `F:\code\project\OPS\desktop\src\main\platform-collect.ts`（`runXhsProfileStage`、`buildXhsProfileSnapshot`、profile 阶段快照与降级）
- `F:\code\project\OPS\desktop\src\main\platforms\xhs.ts`（`parseXhsProfile`）
- 桌面测试：`F:\code\project\OPS\desktop\test\platform-collect.test.cjs`、`platform-xhs.test.cjs`、`platform-profile.test.cjs`、`platform-profile-meta.test.cjs`、`platform-capability.test.cjs`

**实跑命令与退出码**：

```powershell
# 工作目录 F:\code\project\OPS\desktop
pnpm build
# 退出码 0（tsc --project tsconfig.json + copy-worker-assets）

node --test test/platform-xhs.test.cjs test/platform-collect.test.cjs test/platform-profile.test.cjs test/platform-profile-meta.test.cjs test/platform-capability.test.cjs
# 退出码 0；# pass 57 / fail 0
```

**证据文件**：
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\e07-desktop-build.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\e07-desktop-test.log`

**仍受限原因**：真实小红书账号主页字段/可用性读取（UE-07-2）需真实登录态；微信 profile 未实现，链路保留 stub 与未知状态，未产出假快照。

**§11 可执行细化步骤**：
1. owner 提供真实小红书登录态与隔离工作区；
2. 采集主页 profile 快照，核对字段、状态回显与失败原因；
3. 断网 / 未登录 / 解析失败降级路径留痕；
4. 证据脱敏归档，回写 docs/08。

### 2.3 E-13R 设备连接器限制收口

**本地缺口判定**：本地输入校验、命令/预算/撤销/快照守卫与第三方许可清单在位；真机矩阵与 GPL 定性为外部项。

**已核对源码 / 测试 / 文档**：
- `F:\code\project\OPS\server\internal\app\device_connector_commands.go`（ASCII 校验与命令守卫）
- 测试：`device_connector_text_charset_test.go`、`device_connector_commands_test.go`、`device_connector_wiring_test.go`
- 许可清单：`F:\code\project\OPS\desktop\THIRD-PARTY-NOTICES.md`（登记 phonebeam npm 0.1.2 / 原生 exe 0.1.0 版本差、GPL-3.0-only 隔离事实、分发前检查清单；标注「待法务复核，不构成法律意见」）

**实跑命令与退出码**（工作目录 `F:\code\project\OPS\server`）：

```powershell
go test ./internal/app -run 'TestDeviceTextCharset' -count=1 -v
# 退出码 0；3 PASS（ASCII 通过 / 非 ASCII 拒绝 / 空文本拒绝）

go test ./internal/app -run 'TestDeviceHardForbidden|TestDeviceWriteRequiresCard|TestDeviceBudget|TestDeviceCardCancel|TestDeviceHandoff|TestDeviceSnapshot|TestDeviceReceipt|TestDeviceObserve|TestDeviceObserveImageReachesModel' -count=1 -v -timeout 120s
# 退出码 0；9 PASS
```

**证据文件**：
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\e13r-charset.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\e13r-commands.log`

**仍受限原因**：
- 真机（Android/iOS）UIA 观察 / 写入 / 撤销 / 预算 / 快照矩阵（UE-13-2）需物理设备环境；
- GPL 聚合 vs 衍生作品定性、随包分发义务范围须法务或开源合规顾问书面意见（UE-13-4）；
- npm 0.1.2 与 exe 0.1.0 版本差为上游观察项，未擅自改锁文件或上游版本。

**§11 可执行细化步骤**：
1. owner 提供真机与桌面连接环境；
2. 逐机跑观察 / 写入 / 撤销 / 预算 / 快照 / 失败不重试矩阵，留痕；
3. 法务出具书面 GPL 意见，结论回写 docs/45 §17 与 docs/90；
4. phonebeam 上游版本对齐随下一次依赖维护窗口评估；
5. 证据归档后回写 docs/08。

### 2.4 E-18 CA 矩阵

**本地缺口判定**：纯外部验收项。本地只读核验与占位说明已登记，未写入任何真实凭证 / Cookie / Token / 截图。

**已核对**：
- `F:\code\project\OPS\docs\42-evidence\CA-02\README.md`（前置前提、验收步骤、期望结果、未验证边界、归档要求）
- 守卫逻辑引用：`F:\code\project\OPS\docs\42-evidence\CA-01-2026-12-21.md`

**实跑命令与退出码**：本轮无新增本地命令；本地只读核对不替代真凭证现场。

**证据文件**：`F:\code\project\OPS\docs\42-evidence\CA-02\README.md`

**仍受限原因**：需 owner 授权的隔离测试工作区与测试成员、受保护存储（Electron safeStorage / Windows DPAPI）可用的桌面环境、可用真实平台账号登录态，以及真实登录 → 连接 → 读取全链路（UE-18-2）。

**§11 可执行细化步骤**：
1. owner 授权隔离工作区与测试成员（不删真实数据、不连生产外业务）；
2. 确认桌面环境受保护存储可用；
3. 真实凭证保存 → 检测连接 → 读取观测数据逐步留痕（脱敏）；
4. 核验服务端不落明文、接口只回显掩码、日志无 AppSecret/Cookie/Token/open_id/手机号/昵称；
5. 按目录规范归档 `run.md`、脱敏截图、脱敏响应 / 数据库行、命令与退出码。

### 2.5 E-19 文档解析边界

**本地缺口判定**：预算 / 并发 / 耗尽门禁用例本地通过；对抗边界子集 11 顶层用例（15 子项）PASS；完整解析套件（含大 DOCX 延迟与内存基线）在本机受 WASM 编译/资源限制未跑通，记为环境与资源矩阵未完成，不记通过。

**已核对源码 / 测试**：
- `F:\code\project\OPS\server\internal\documentparse\`（runner.go、WASI 解析器）
- 对抗边界：`adversarial_boundary_test.go`（条目数 / 路径穿越 / 非 ZIP / 空包 / 纯目录 / 重复部件 / 内嵌 bin / DTD 实体变体 / 裸 DOCTYPE / 未知实体不展开 / PDF 损坏 / CSV 空包 / 超大载荷）
- 预算并发：`e19_goal_budget_concurrency_test.go`、`collect_budget_test.go`、`platform_budget_test.go`

**实跑命令与退出码**：

```powershell
# 工作目录 F:\code\project\OPS\server
go test ./internal/app -run 'TestE19GoalBudget|TestCollect|TestPlatformBudget' -count=1 -timeout 180s
# 退出码 0；ok  ops/internal/app  33.446s

# 对抗边界子集（非 CSV 空包 / 非超大载荷）
go test ./internal/documentparse/ -run 'TestAdversarialDOCXRejectsTooManyEntries|TestAdversarialDOCXRejectsPathTraversalEntry|TestAdversarialDOCXRejectsNonZipBytes|TestAdversarialDOCXRejectsEmptyArchive|TestAdversarialDOCXRejectsDirectoryOnlyEntries|TestAdversarialDOCXRejectsDuplicatePartName|TestAdversarialDOCXRejectsEmbeddedBinEntry|TestAdversarialXMLPartsRejectDTDEntityVariants|TestAdversarialBareDoctypeExternalSystemIsInert|TestAdversarialMainDocumentDoesNotExpandUnknownEntities|TestAdversarialPDFRejectsCorruptBytes' -count=1 -timeout 90s -v
# 11 个顶层用例 PASS（含 15 个子项，共 26 条 PASS 记录）；TestAdversarialCSVRejectsEmpty 在 wazero 编译阶段 90s 熔断（panic: test timed out），退出码 1；TestAdversarialParseRejectsOversizedPayloadWithoutFilesystemAccess 未纳入本次子集

# 完整解析套件（复跑历史现象）
go test ./internal/documentparse/... -count=1 -timeout 180s
# 180s 熔断：TestParseDOCXMatchesOPCAttributesByExpandedName 在 wazero 模块编译阶段超时，退出码 1（FAIL 为超时 panic，非断言失败）
```

**证据文件**：
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\e19-budget.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\e19-adversarial.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\e19-parse.log`

**仍受限原因**：
1. 本机 WASM（wazero v1.9.0）编译阶段耗时过高，完整解析套件与大 DOCX 延迟/内存基线未跑通——属资源矩阵 UE-19-2，需环境达标后补测；
2. `TestAdversarialCSVRejectsEmpty` 在本机未完成验证，**不记通过**；
3. 真实大文件（DOCX/PDF/CSV）解析边界未在真实样本上抽样核验；
4. 说明：`e19_goal_budget_concurrency_test.go` 等存在并行路未提交改动，本路未修改；预算用例复跑结果以当前工作树为准。

**§11 可执行细化步骤**：
1. 在内存 / CPU 达标环境重跑 `go test ./internal/documentparse/... -count=1`，记录大文件解析延迟、内存峰值与超时用例；
2. 复核 wazero 编译超时是否工具链版本 / 机器资源相关；
3. 补 CSV 空包、超大载荷两条边界用例在达标环境的通过记录；
4. 真实文档样本边界抽样核验并留痕；
5. 结论回写 docs/08 与 E-19 条目。

---

## 3. F 组

### 3.1 F-02 测试债守卫（非重叠只读确认 / 建议）

**本地缺口判定**：无本地缺口。C3 / OPT03 / 全量系列归 W16-F02 路，本路未编辑其代码与测试；以下仅为非重叠只读确认与建议。

**只读确认项**：
- 旧矩阵脚本：`F:\code\project\OPS\scripts\be03-permission-matrix.mjs`（属 BE-03 范围，本路未复跑/未修改）。
- `web/` 残留：`F:\code\project\OPS\web\dist\` 为空目录（D-224 删除 `web/` 后的历史产物，未被 git 跟踪；边界守卫不引用 `web/` 路径与 Web 端口 5179/8180/8191）。
- E-04 归口复核结论沿用 W15-C，未重复全量 renderer 单测。

**实跑命令与退出码**（工作目录 `F:\code\project\OPS\renderer`）：

```powershell
node --test tests/e2e-boundary.test.mjs
# 退出码 0；# pass 7 / fail 0
```

**证据文件**：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\f02-boundary.log`

**建议（不改文件）**：
1. `web/` 空残留目录可在 D-224 清理收口时删除；
2. F02 路补齐全量测试后再在 docs/08 登记结果；
3. 历史 manifest（`web/`、`desktop/renderer-src/`）上的 Dependabot 记录为历史快照，下次重扫核对。

**仍受限原因**：F02 范围测试的当前通过状态以 W16-F02 路为准；本路不越权复跑或修改其用例。

### 3.2 F-04 迁移与数据兼容演练

**本地缺口判定**：本地演练脚本与用例在位，本轮复跑通过；正式环境迁移/降级与备份加密/异地归档为外部/运维边界。

**已核对源码 / 脚本 / 历史证据**：
- 演练脚本：`F:\code\project\OPS\scripts\f04-migration-drill\run-drill.ps1`
- 执行逻辑：`F:\code\project\OPS\server\internal\db\f04_migration_drill_test.go`（`TestF04FreshUpDrill`、`TestF04LegacyUpgradeDrill`、`TestF04PerMigrationGuardMatrix`、`TestF04ConstraintsDrill`）
- 历史证据：`F:\code\project\OPS\docs\42-evidence\F-04\README.md`、`drill-output.log`
- 嵌入迁移目录：`F:\code\project\OPS\server\internal\db\migrations\`（00001–00157，本轮复核 00145–00157）

**实跑命令与退出码**（工作目录 `F:\code\project\OPS\server`）：

```powershell
go test ./internal/db -run 'TestF04' -count=1 -timeout 180s
# 退出码 0；ok  ops/internal/db  175.094s
```

**证据文件**：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\f04-drill.log`

**复跑覆盖**（与历史 README §1/§5 一致）：空库全量 Up 到 157；旧库 00144 → 00157 升级旧数据保留；逐迁移「带数据 Down 拒绝 / 空表 Down 允许 / 再 Up 恢复」；二次 Up 幂等；CHECK / UNIQUE 抽查被拒绝。

**仍受限原因**：
1. **UF-04-2**：00088 正式环境迁移与降级验收须 owner 单独授权窗口，本轮未碰生产数据；
2. **UF-04-3**：备份加密、异地归档与异地恢复路径不在应用层内置，属宿主运维职责；
3. 千级作品 / 指标量级下的升级耗时未在本轮压测（长跑基线归 F-06 / RC-21）。

**§11 可执行细化步骤**：
1. 授权窗口前只读核对生产库版本水位、水位配置行数与回滚守卫；
2. 窗口内执行前滚迁移，必要时先导出/保留配置再前滚修复；实测降级守卫并留痕；
3. 备份加密与异地副本由宿主方案（rclone/scp 等）落地并实地验证异地恢复；
4. 大量级升级耗时补压测基线；
5. 结论回写 docs/08 与 F-04 条目。

### 3.3 F-05 依赖安全与 CI（不改锁文件）

**本地缺口判定**：无可在不授权、不改锁文件前提下直接消除的项；desktop 审计本轮新登记 1 条 high（es-toolkit），与既有 plist high 一并列 owner 决策。Go 侧本轮复扫清零。

**实跑命令与退出码**（只读，未改 `go.mod`/`go.sum`/`package.json`/`pnpm-lock.yaml`/workflow）：

```powershell
# 工作目录 F:\code\project\OPS\renderer
pnpm audit --registry=https://registry.npmjs.org
# 退出码 0；No known vulnerabilities found

# 工作目录 F:\code\project\OPS\desktop
pnpm audit --registry=https://registry.npmjs.org
# 退出码 1；2 vulnerabilities found（2 high）

# 工作目录 F:\code\project\OPS\server；GOTOOLCHAIN=go1.26.12；govulncheck@v1.11.0
$env:GOTOOLCHAIN='go1.26.12'
<w7-gobin>/govulncheck.exe ./...
# 退出码 0；No vulnerabilities found.
```

**证据文件**：
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\f05-renderer-audit.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\f05-desktop-audit.log`
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\f05-govulncheck.log`

**desktop 审计明细（2 high）**：

| # | 包 / 实例 | 等级 | Advisory | 路径 | 修复版本 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `plist` 3.1.1 | high | GHSA-rwwr-mcmf-whxp（二进制 plist 解析递归资源耗尽） | `.>@electron-forge/cli>@electron-forge/core>@electron/packager>plist` | `>=5.0.1`（3.x 无安全 patch；可用 5.2.2 / 6.0.1） | 既有登记，待 owner 决策；未擅改 override / 锁文件 |
| 2 | `es-toolkit` 1.52.0 | high | GHSA-mc5p-3gj7-h877（`compat`/`template` 将攻击者可控选项编译为可执行源码，三处注入点）；脆弱区间 `>=1.26.0 <1.53.1` | `.>@electron-forge/cli>@electron-forge/core>@electron-forge/multi-logger>ink>es-toolkit` | `>=1.53.1` | **本轮新登记**；dev/构建期 Forge 工具链接触面；未升级 |

**CI 核对**：`.github/workflows/`（`ci.yml`、`visual-baseline.yml`、`deploy.yml`）内无 `pnpm audit` / `govulncheck` 步骤；仓库无 `.github/dependabot.yml`（告警由仓库设置侧驱动）。本轮未改 workflow。

**仍受限原因**：
- plist 跨 major override（≥5.0.1）与 es-toolkit ≥1.53.1 处置须 owner 决策；授权前不落地；
- es-toolkit 为本地 registry 审计新检出，是否进入 Dependabot open 列表需下次重扫核对；
- CI 审计闸门缺口未补；
- 历史 manifest（`web/`、`desktop/renderer-src/`）告警为历史快照，不代表重扫结果。

**§11 可执行细化步骤**：
1. owner 二选一授权：① 授权 desktop `pnpm.overrides` 固定 `plist ≥5.0.1`、`es-toolkit ≥1.53.1`，并补 macOS / Windows 打包冒烟（`electron-forge package/make` 链路）后再合入；② 等待 `@electron-forge/cli` / `@electron/packager` 上游携带修复版本，随依赖维护窗口处理；
2. 决策落地后复跑两端 `pnpm audit` 与 `govulncheck`，登记关闭依据；
3. 在 CI 补只读 audit 步骤（PR 级先跑、失败先登记不强制阻塞），Go 侧待 runner 工具链匹配后补 `govulncheck`；
4. 下次 Dependabot 重扫核对三条历史 manifest 告警与 es-toolkit open 状态；
5. 结论回写 docs/28 与 docs/08（由 F-05 归口工单执行）。

---

## 4. 本轮修改 / 未修改声明

**本轮新增（仅本路证据目录）**：
- `F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\rem-bef\` 下 21 个日志文件 + 本 `report.md`。

**未修改（按约束）**：
- 源码、测试、脚本、部署配置；`docs/08`、`docs/46`、`docs/90`、`docs/28`；`route-permissions.json`；`go.mod`/`go.sum`/`package.json`/`pnpm-lock.yaml`；未执行 `git add/commit/push`。
- 并行路未提交改动（`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`content_conversion_test.go`、`conversion_matrix.go`、`cx_office_export_test.go`、`.gitignore`、`AGENTS.md` 等）未覆盖、未回退。

## 5. 未验证项与已知风险

1. 真实平台 / 真实账号 / 真实模型 / 人工盲评：本轮均未执行，相关条目保持阻塞，不冒充通过。
2. E-19 完整解析套件在本机 WASM 编译阶段超时（资源/环境限制），达标环境复跑前不记通过。
3. E-13R 真机矩阵与 GPL 法务意见未完成；plist / es-toolkit 升级未授权。
4. E-18 真凭证验收未执行；证据目录无任何敏感信息。
5. F-04 生产环境迁移 / 降级、备份加密与异地归档未验证。
6. 桌面 E2E 全量用例本轮未跑；前端/桌面单测结论以 CI 与对应路证据为准。
