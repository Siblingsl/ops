# W26 报告：W25 本地尾项收口——C-09 冷却提示 + E-07 stale 展示 + C-10 文案对齐 + B-16 单位边界（2026-12-24）

## 结论

1. **C-09 显式指标刷新 15 分钟冷却（429 `platform_target_cooldown`）已从“通用失败”改为明确冷却提示**：桌面端 `desktopApiErrorFromPayload` 仅对 `userSafe` 的 `platform_target_cooldown` 解析服务端安全文案与 `error.detail.next_allowed_at`（规范为 UTC ISO），经 `PlatformIPCError` → 主进程业务意图回执 → preload 白名单校验后透传到 renderer；renderer 展示“同一作品至少间隔 15 分钟”与约剩余分钟/本地时间，并在 `platform-works.tsx` 按 mirrorID 记录冷却截止时间，仅禁用该作品的逐项刷新按钮并展示 `data-testid="mirror-metrics-cooldown"`，其他作品保持可用；无批量刷新入口。未改写平台冷却规则，未放宽 429 断言。
2. **E-07 失效态展示补齐**：`GET /platform-profile` 仍保留最后已知快照（`state=available`），但连接 `availability !== 'ready'` 时 UI 在快照顶部显式标注 `data-testid="platform-profile-stale-note"`：“当前连接为“{availability.text}”，以下为上次成功核对的最后已知资料，不代表当前登录态。” 不伪造资料、不清空快照。
3. **C-10 文案对齐 D-258 自动校准恢复 A**：`publish-manifest.tsx` 降级 badge 改为“未校准 · 入口已隐藏”，说明与 `xhs-manual-fallback.tsx` 同步为“尚未完成真实草稿保存回读校准（或适配器版本已变化）……真实草稿保存成功并回读通过后将自动校准并恢复自动回填”；不改变 D-258 行为与单次单项确认/不自动发布红线。
4. **B-16 单位换算本地测试边界补齐**：抽取纯逻辑 `renderer/lib/metric-unit.ts`（页面 re-export/import 复用）；`parseMagnitudeToken('10万+')` 归一为万/100000；`normalizeCountValue` 对空白/仅 `+`/仅单位/负数/非法数字/`%`/`unit=unknown`/超出安全整数返回明确错误或空值；单测改为真实行为导入而非源码正则。
5. **本地验证全部通过**：Go 定向测试 + `go vet ./internal/app`、renderer unit 540/540 + typecheck、desktop test 1041 pass/7 skip/0 fail、G-02 结构守卫、route permissions `--check`。证据见本目录日志。仍不将真实平台未验项写成通过。

## 1. 范围与边界

- 未新增外部资源；未做 A-02/B-15/B-05 及外部阻塞项；未重复打扰测试账号；未点“发布”；未绕过验证码/MFA/扫码；未写密钥/cookie/token 明文。
- 未动开发库 `ops`；未触碰受保护未提交文件与既有 renderer 未提交改动（`.gitignore`、`renderer/pages/agent/*`、`renderer/styles*`、`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go`、`debug.log`、`server/test-results/*`、`需求.txt`）。
- `docs/46` 仅更新工作树，保持未跟踪未 stage。

## 2. C-09 冷却提示与逐项冷却态

### 服务端契约（未改冷却规则）

- 既有 `server/internal/app/platform_metrics_refresh.go` 仍在冷却内返回 429 `platform_target_cooldown`、message “同一作品的手动指标刷新至少间隔 15 分钟”、detail `next_allowed_at`。
- `server/internal/app/platform_v2_metrics_refresh_test.go` 仅增强合同断言：429 / `platform_target_cooldown` / message 含“15 分钟” / `next_allowed_at` 非空且可解析为 RFC3339；不放宽既有断言。

### 桌面安全透传

- `desktop/src/api-error.ts`（新）：`DesktopAPIError` 带 `status/code/userSafe/nextAllowedAt?`；`desktopApiErrorFromPayload` 只接受 `^[a-z][a-z0-9_]{0,63}$` 错误码、message 裁剪至 300 字；仅 `platform_target_cooldown` 时从 `error.detail.next_allowed_at` 解析合法时间并规范为 UTC ISO，非法时间不进入 IPC。
- `desktop/src/client/config.ts`：请求错误改为抛 `DesktopAPIError`；`apiErrorMessage` 委托同一安全解析。
- `desktop/src/platform-ipc.ts`：`PlatformIPCError` 增加可选 `nextAllowedAt`；`toIPCError` 仅对 `userSafe===true && code==='platform_target_cooldown'` 保留服务端安全 message（裁 200）与规范化 `nextAllowedAt`；其他 coded error 仍用通用文案。
- `desktop/src/ui-intents.ts` 与 `desktop/src/main/business-intents.ts`：指标刷新失败回执透传 `errorCode/nextAllowedAt`。
- `desktop/src/business-ui-preload.ts`：`parsePlatformIntentResult` 校验 `errorCode`（`^(platform_|ipc_)[a-z_]+$`）与 `nextAllowedAt`（字符串 1–40 且 `Date.parse` 有效，规范 ISO），非法则整条丢弃；`renderer/lib/desktop-presentation.d.ts` 同步类型。
- `desktop/test/platform-ipc.test.cjs` 与 `desktop/test/business-ui-preload.test.cjs` 增补冷却透传、非法字段丢弃、非冷却错误收敛测试。

### Renderer 展示与按钮态

- `renderer/lib/platform-cooldown.ts`（新）：`PLATFORM_COOLDOWN_CODE`、`PLATFORM_COOLDOWN_FALLBACK`、`isPlatformTargetCooldown`、`cooldownDeadline`、`formatPlatformCooldown`、`platformCooldownMessage`；有合法 deadline 时显示“该作品指标刷新冷却中（同一作品至少间隔 15 分钟），约 N 分钟后可再次刷新（HH:MM）”，已过期显示冷却已结束，无可用时间时回退到 15 分钟口径。
- `renderer/lib/desktop-platform-intent.ts`：新增 `DesktopPlatformIntentError`，失败抛出时携带 `code/nextAllowedAt`。
- `renderer/components/platform-connection.tsx`：显式刷新 catch 命中 `isPlatformTargetCooldown` 时使用 `platformCooldownMessage(error)`，否则维持一般错误提示。
- `renderer/pages/platform-works.tsx`：`metricCooldowns` 按 `mirrorID` 记录截止时间；`refreshSingleWorkMetrics` 失败命中冷却时记录并抛出明确冷却文案；`MirrorDetail` 以 15s tick 计算 `cooldownActive`，按钮加 `data-cooldown`/title 且 disabled 包含 `cooldownActive`，显示 `data-testid="mirror-metrics-cooldown"`；其他 mirror 无该条目保持可用；无批量刷新入口。
- `renderer/tests/w26-cooldown.test.mjs`（新）：固定时间纯函数行为断言 + 路由/文案/控件/安全透传源码守卫。

## 3. E-07 stale 展示

- `renderer/components/platform-connection.tsx` 在 `snapshotQuery.data?.snapshot` 分支顶部、`connection.availability !== 'ready'` 时渲染 `<p role="status" data-testid="platform-profile-stale-note">`，文案：“当前连接为“{availability.text}”，以下为上次成功核对的最后已知资料，不代表当前登录态。”
- 空快照不渲染假资料；既有 W25 失效态语义（保留旧快照、`state=available`、降级信号在 connection/operation）不变。

## 4. C-10 文案对齐 D-258

- `renderer/components/publish-manifest.tsx`：降级 badge 改为“未校准 · 入口已隐藏”，说明明确“尚未完成真实草稿保存回读校准（或适配器版本已变化）……真实草稿保存成功并回读通过后将自动校准并恢复自动回填”。
- `renderer/components/xhs-manual-fallback.tsx`：同步为“当前未校准……本次按人工接管处理……自动校准并恢复自动回填”。
- `renderer/tests/opt-c10-xhs-downgrade.test.mjs` 与 `renderer/e2e/p4-publish-capability-desktop.spec.ts` 断言同步为新文案，并加入旧文案不存在断言；不改 D-258 行为与红线。

## 5. B-16 单位换算纯逻辑与边界

- `renderer/lib/metric-unit.ts`（新）：承接 `MagnitudeUnit/MAGNITUDE_OPTIONS/MAGNITUDE_MULTIPLIER/parseMagnitudeToken/normalizeCountValue/previewCountValue/magnitudeToDBUnit`；`renderer/pages/review-screenshots.tsx` 改为 import/re-export，页面行为不变。
- `parseMagnitudeToken` 先去逗号/空白/尾部 `+`，修复 `10万+` 被识别为 count；`normalizeCountValue` 保留原始非空检查、去尾部 `+`、空值返回空而非 `Number('')` 当 0；`%`/unit percent 返回比率错误；非法数字/负数/仅单位/未知单位/超安全整数给明确错误。
- `renderer/tests/b16-metric-unit.test.mjs` 与 `renderer/tests/review-unit-entry.test.mjs` 改读 `lib/metric-unit.ts` 并真实导入验证行为（本地边界，非真实平台“万”样本/视频完播）。

## 6. 本地验证结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `cd server; go test ./internal/app -run 'TestPlatformMetricsRefresh\|TestC09MetricsRefresh\|TestPlatformAccountSync\|TestW17C10\|TestC10Xhs\|TestD232PublishCapability\|TestMetricUnit\|TestMetricManualEntry\|TestP8AdapterVersionChangeInvalidatesCalibration\|TestHC' -count=1` | PASS（92.314s） | `go-targeted.log` |
| `cd server; go vet ./internal/app` | 0 | `go-vet.log` |
| `cd renderer; pnpm test:unit` | 540/540 PASS | `renderer-unit.log` |
| `cd renderer; pnpm typecheck` | 0 | `renderer-typecheck.log` |
| `cd desktop; pnpm test` | 1041 pass / 7 skip / 0 fail（1048） | `desktop-test.log` |
| `node scripts/g02-structure-guard.mjs` | PASS `routes=111->140 migrations=111->160 deltas=92 exceptions=2` | `g02-structure-guard.log` |
| `node scripts/check-route-permissions.mjs --check` | PASS（677 路由，未找到 0） | `route-permissions.log` |

## 7. 未验证 / 剩余（不写通过）

- 真实小红书/微信平台失败态未新增实测：C-10 真实 `draft_save_failed` 保存失败态 UI、C-09 多页真实分页、粉丝总数 `platform_capability_denied`、E-07 微信真实 profile、B-16 真实视频完播与真实“万”样本；本轮不伪造。
- 本轮冷却提示由固定时间纯函数单测、桌面 IPC/preload 测试与源码守卫验证，未重新触发真实账号 429（测试账号不被重复打扰）。
- 未执行桌面 E2E 实跑（E2E 断言文案已同步；CI 7 job 以最终提交运行结果为准）。

## 8. 证据目录

`docs/42-evidence/RC-21/2026-12-24/w26/`

- `report.md`（本文件）
- `go-targeted.log`、`go-vet.log`
- `renderer-unit.log`、`renderer-typecheck.log`
- `desktop-test.log`
- `g02-structure-guard.log`、`route-permissions.log`