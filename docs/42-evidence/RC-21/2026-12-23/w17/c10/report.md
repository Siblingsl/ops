# W17-C10 小红书自动草稿回填：保守可见性降级（O6，代码/测试）

- 日期：2026-12-23
- 决策口径：owner 已批准 **C-10=B** 的保守可见性降级——在未完成真实账号复验前，隐藏小红书自动草稿入口/自动草稿按钮，不再让用户误以为可自动回填；保留一键复制 / 打开图片文件夹 / 明确降级原因 / 独立开关与既有 RulePack 能力。真实账号复验仍外部阻塞，本轮**不宣称自动回填通过**。
- 边界：未修改 `docs/46`、`docs/90` 等共享文档；未执行 `git add` / `commit` / `push`；未删除或跳过既有 HC-01~HC-31 及红线测试；未新增服务端自动发布、未扩大平台自动化面。

## 1. 入口隐藏条件与保留能力

### 1.1 隐藏条件（复用既有状态模型，不伪造“已验证”）

- 判定信号沿用服务端能力模型既有字段 `calibrated`（真实成功回读 `last_success_at` + 适配器版本匹配，见 `server/internal/app/publish_capability.go` `PublishChannelCalibrated`），未新增“已验证”伪造字段。
- 前端辅助判定 `xhsDesktopUnverified(platform, channel, calibrated)`：`platform === 'xhs' && channel === 'desktop' && !calibrated`。命中即视为“未复验”，隐藏自动填写执行入口。
- 发布区（`publish-manifest.tsx`）：
  - 未复验的 xhs `desktop` 通道不再渲染“不可用 / 可用”常规通道行，改渲染降级说明块（`data-testid="publish-capability-xhs-downgrade"`），标注“未复验 · 入口已隐藏”，并写明当前仅人工接管、RulePack 与执行器保留、复验通过后再开放。
  - 头部汇总通道文案（`channelText`）同步排除未复验的 xhs `desktop` 通道，避免头部仍把“桌面自动填写”列为可用入口。
- 看板（`publish-task-board.tsx`）：
  - xhs 失败 / 掉线行不提供“重试”（重跑自动回填）；既有 D-222 提交闸门（`row.state === 'filled' && row.mode === 'desktop' && row.platform !== 'xhs'`）原样保留。
  - 保留“改为手动 / 跳过”，人工接管兜底栏照常挂载。
- 人工接管包（`xhs-manual-fallback.tsx`）：在既有“不会代发”说明下追加降级说明（`data-testid="xhs-manual-fallback-downgrade"`），明示未复验、按人工接管处理、RulePack/执行器保留。

### 1.2 保留能力（未删除，后续复验可开启）

| 保留项 | 位置 | 说明 |
| --- | --- | --- |
| 复制标题 / 复制正文（含内联 #话题） | `xhs-manual-fallback.tsx` `xhs-fallback-copy-title` / `xhs-fallback-copy-body` | 人工接管复制能力原样保留。 |
| 打开有序图片文件夹（浏览器态降级为 zip 下载） | `xhs-manual-fallback.tsx` `xhs-fallback-open-images` | 图片导出/文件夹能力原样保留。 |
| 去登记已发布 | `xhs-manual-fallback.tsx` `xhs-fallback-register` | 逐张回填登记入口保留。 |
| 服务端能力通道声明与校准口径 | `server/internal/app/publish_capability.go` | 未改动；`calibrated`/`available`/`disabled_reason` 语义保留，复验后可直接开放入口。 |
| 既有独立开关 / 平台策略 | 服务端平台 feature flag、kill switch、桌面平台开关（`server/internal/app/admin.go`、`platform_feature_flags_test.go`） | 未触碰；既有开关模型保留。 |
| RulePack 与桌面执行器 | `desktop/.build/platforms/rules/xhs.default.json`、`desktop/src/publish-page.ts`、`desktop/test/rulepack-loader.test.cjs` 等 | 本轮未删除、未禁用；Go 守卫测试 `TestC10XhsRulePackRetained` 锁定注册表 `RulePackKey == "xhs"` 保留。 |
| xhs 人工通道（`manual`） | `publish_capability.go` 注册表声明 | 守卫测试断言未复验时人工通道仍 `Available=true`。 |

## 2. 实际改动清单

### 2.1 `renderer/components/publish-manifest.tsx`（修改）

- 新增 `xhsDesktopUnverified` 辅助判定（复用 `calibrated` 信号）。
- `CapabilityBlock`：未复验 xhs `desktop` 通道改渲染降级说明块；常规通道分支保留给其余平台/通道。
- 面板头部 `channelText`：过滤未复验 xhs `desktop` 通道后再汇总。

### 2.2 `renderer/components/publish-task-board.tsx`（修改）

- 重试按钮按 `row.platform !== 'xhs'` 条件渲染；xhs 失败/掉线行隐藏重跑重试。
- “改为手动 / 跳过”保留；既有提交闸门与兜底栏挂载条件未改。

### 2.3 `renderer/components/xhs-manual-fallback.tsx`（修改）

- 追加降级说明段落（`xhs-manual-fallback-downgrade`），说明未复验、人工接管、RulePack/执行器保留。

### 2.4 新增 / 更新测试

- 新增 `renderer/tests/opt-c10-xhs-downgrade.test.mjs`（3 个源码守卫用例）：
  1. 发布区未复验 xhs 桌面通道被降级隐藏、人工通道保留、汇总文案排除；
  2. 看板 xhs 重试隐藏、改为手动/跳过保留、无批量执行入口；
  3. 人工接管包复制/打开文件夹/降级原因保留，不代发红线文案保留。
- 更新 `renderer/tests/opt-u03-xhs-manual-fallback.test.mjs`：`row.platform !== 'xhs'` 守卫计数由 1 调整为 2（第二处为 C-10 重试隐藏守卫）；原 D-222 提交守卫断言原样保留，未删除/跳过该既有守卫。
- 更新 `renderer/e2e/p4-publish-capability-desktop.spec.ts`：三处旧 xhs 桌面“不可用行”断言改为降级块断言（`publish-capability-xhs-downgrade` + 理由“尚未通过真实账号复验”），与新 UI 契约对齐。
- 新增 `server/internal/app/w17_c10_xhs_downgrade_test.go`（2 个用例）：
  1. `TestC10XhsDesktopUnverifiedNeverAvailable`：离线未登录 / 在线已登录未成功填写 / 适配器版本变化三种信号下，未复验 xhs 桌面通道均 `Available=false`、`Calibrated=false` 且禁用原因非空；人工通道保持可用。
  2. `TestC10XhsRulePackRetained`：注册表 xhs `RulePackKey` 保留为 `xhs`，RulePack/执行器不随降级删除。

## 3. 验证记录（实跑命令 / 退出码 / 耗时）

工作目录：`F:\code\project\OPS`；Go 1.26.12 windows/amd64。

### 3.1 Renderer 定向单测

| 命令（`renderer/` 下） | 退出码 | 耗时 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| `node --test tests/opt-c10-xhs-downgrade.test.mjs tests/opt-u03-xhs-manual-fallback.test.mjs tests/publish-task-board-copy.test.mjs tests/opt-s04-toutiao-demotion.test.mjs` | 0 | 3.36s（测试合计） | 14 用例：14 通过 / 0 失败 / 0 跳过 | `w17/c10/targeted-unit-test.log` |

### 3.2 Renderer 全量单测

| 命令 | 退出码 | 耗时 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| `pnpm test:unit`（`node --test tests/*.test.mjs`） | 1 | 53.14s | 523 用例：522 通过 / 1 失败（见 §4.1，非本切片引入） | `w17/c10/unit-test-full.log` |

### 3.3 Renderer 类型检查

| 命令 | 退出码 | 耗时 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| `pnpm typecheck`（`tsc -b --noEmit`） | 0 | 72.33s | 通过，无类型错误 | `w17/c10/typecheck.log` |

### 3.4 Go 定向 / 回归测试

| 命令（`server/` 下） | 退出码 | 耗时 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| `go test ./internal/app/ -run 'TestC10Xhs' -count=1 -v` | 0 | 16.91s（测试运行 11.694s） | 2/2 PASS：`TestC10XhsDesktopUnverifiedNeverAvailable`、`TestC10XhsRulePackRetained` | `w17/c10/go-c10-test.log` |
| `go test ./internal/app/ -run 'TestP4Capability\|TestC10Xhs\|TestPublishChannel\|TestPublishHealth\|TestPublishTask\|TestPublishManifest' -count=1` | 0 | 32.35s（测试运行 15.135s） | `ok ops/internal/app`，能力/通道/健康/任务/清单回归通过 | `w17/c10/go-publish-regression.log` |

说明：
- 未跑 `pnpm build`（`tsc -b && vite build`）：`tsc -b --noEmit` 类型检查已通过；本轮无新增打包契约，构建产物非必需。
- 桌面 Electron E2E（`renderer/e2e/` 真实窗口）本轮未执行：需打包桌面产物与真实 Electron 运行时；仅对 `p4-publish-capability-desktop.spec.ts` 做了断言契约对齐。

## 4. 已知失败与归因

### 4.1 G-02 结构守卫失败（非本切片引入，未跳过/未放宽）

- 失败用例：`renderer/tests/g02-structure-guard.test.mjs:34` `checkpointMigrations` 期望 157，实际 158（`158 !== 157`）。
- 归因：工作树内其他并行切片的未提交服务端 WIP——`server/internal/db/migrations/00158_agent_batch_grant.sql`（agent 批量授权迁移）使迁移计数 +1；守卫测试内硬编码常量（157 / 88）尚未随该切片同步。
- 与 C-10 的关系：本切片不涉及 g02 追踪的路由、迁移、flag、Shell 导航任一类别；新增的 Go 测试文件与 renderer 守卫测试不属于 g02 快照分类。该失败不在本切片修复范围，需由迁移所属切片同步守卫常量；本轮未删除、跳过或放宽该测试。

### 4.2 并行切片工作树状态（只读核验，未触碰）

- 工作树存在其他 WIP 改动（`agent_grants.go`、`agent_workbench.go`、`server.go`、`desktop/*`、若干 e2e 与页面文件、`shared/types.ts` 等）。本切片只改动 §2 列出的 C-10 相关文件，未覆盖、回退或夹带无关改动。
- 首轮 Go 编译曾报 `agent_grants.go:445:31: cannot use nil as pgx.TxOptions value`，属上述并行切片未跟踪文件的中间态；随后该文件被其所属切片修正，本切片 Go 测试得以编译并通过。本切片未修改 `agent_grants.go`。

## 5. 未验 / 外部阻塞

- **真实账号复验（UC-10-1 / UC-10-2 / UC-10-3）仍外部阻塞**：未在真实小红书账号上复现 `draft_save_failed`、未验证 RulePack/选择器修正、未走“生成发布包→自动回填草稿→人工核对→不点发布”真实验收。本轮只落地 B 降级口径（隐藏入口 + 人工接管 + 降级原因），**不构成自动回填通过证据**。
- 桌面 Electron E2E 未在本轮执行（见 §3.3 说明）；`p4` 用例断言已对齐降级契约，待桌面产物可用时回归。
- 文档回写（UC-10-4：`docs/08`、`docs/42` RC-05/RC-25、`docs/43` OPT-U03/E01、`docs/04`）按边界不在本切片范围，需经 UINT-W2 流程另行处理；本轮未改共享 docs。
- 复验通过后的开放路径：服务端 `calibrated` 信号转真后，前端 `xhsDesktopUnverified` 自然不再命中，自动填写入口即恢复展示；RulePack/执行器与既有开关无需重建。
