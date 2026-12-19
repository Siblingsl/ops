# DEV-DC06-RT 真机验收汇总（docs/45 §10.6 R-1～R-12）

执行时间：2026-12-18（Windows 11，物理 Android OnePlus 6 + 物理 iPhone USB 附着）。
口径：`docs/45` §10.6 / §10.8 —— 只用真实 Electron 桌面端 + 真实 `phonebeam@0.1.2` 运行时 + 物理设备实测；**未使用 phonebeam-mock 夹具，未以模拟模型冒充真视觉模型**；serial/UDID 已截断脱敏。
轮次：第一轮真机验收暴露 D-1/D-2/D-3 三个缺陷（证据归档 `evidence-before-fix/`）；按 `DEV-DC06` 修复后复测（`evidence/`）。第二轮接入真实视觉模型网关后暴露并修复 D-4/D-5/D-6（`server/internal/ai`、`device_connector_grants.go`、`DeviceActionCard.tsx`、`desktop manager.ts`），真实模型下 R-6/R-7/R-8 开发态与打包态均 PASS，R-12 重建打包产物并复验（`evidence/model-r678/`、`packaged/evidence-r12/`）。第三～七轮见下文各节；**第七轮（2026-12-18 深夜–12-19）为 E-13 正式交付口径**。

- 开发态（Vite 5173 + 本地 Go API）明细：`dev/README.md`
- 打包态（`pnpm package` 产物 `OPS Desktop.exe`，`app.asar.unpacked` 启动）明细：`packaged/README.md`
- 修复前对照：`evidence-before-fix/`（只读归档，未覆盖）；`evidence/` 为第一轮修复后复测；`evidence/model-r678/`、`packaged/evidence-r12/` 为第二轮（D-4..D-6）结果。
- 证据脱敏校验：`sanitization-check.md`（全量扫描口径、38 文件 422 处等义替换、复扫 0 命中、媒体文件字节扫描 0 命中）。

## 第七轮（2026-12-18 深夜–2026-12-19；R-5 iOS `back` 根因与真机闭环 + 文本 ASCII-only 口径固化 + 证据脱敏清洗 + 新打包产物 R-5/R-12 复验 + R-6/R-7/R-8 新产物补验全通过；E-13 正式交付）

**新打包产物（2026-12-18 23:31:53）**：`$env:OPS_API_BASE='http://localhost:8080'; cd desktop; pnpm package`。`OPS Desktop.exe` 246,588,416 B SHA-256 `7CE8F1A91F1966D052DBF2E18FC2059C224AF45CA5AACBC2AB2D36AE1322896D`（Electron 壳，与第五轮同哈希）；`resources/app.asar` 2,651,187 B SHA-256 `7B0FDCB8EE81332F5833ABCE304633558D88257A53AE731908FFE5F8B1E5B63D`（同第五轮）；`app.asar.unpacked/.../phonebeam.exe` 哈希不变（`544F6EDB…A5D2`）。**本轮真实变更载荷**：`resources/renderer/assets/DeviceControlBar-DsiIh6LL.js`（已字节核验含新占位文案「Android/iOS 仅支持 ASCII 文本」、不含旧文案）与 server 端 `device_text` 工具描述（`ops-dev.exe` 已重新编译运行）。打包态指纹同时写入 `evidence/r5-ios-control/r5-ios-control-packaged.json` 的 `fingerprints`。

**R-5 iOS `back` 根因（O-8 关闭）**：phonebeam 的 iOS `back` 实现是左边缘 swipe（`src/ios.rs`：`swipe(0.004→0.6, y=0.5, 200ms)`）。第四轮把 back 发在 iOS 桌面（无导航栈）——照片 pager 会消费边缘手势，Safari 也不响应该 HID 边缘手势，所以设备侧没有可见变化。第七轮改为在「设置 → 电池」页（有导航栈的 UIScrollView 列表页）发 back，返回「设置」主列表：`mean_diff` 12.694（静止基线 0.004）。**OPS/phonebeam 无缺陷，不改产品代码**。

| # | 用例 | 最终结论 | 关键实测（打包态，新产物 23:31，`OPS_RT_TARGET=packaged`） | 证据 |
|---|---|---|---|---|
| R-5 | iOS 反控设备侧 oracle | **通过** | `dev/rt-r5-ios-control.cjs`：`open_settings` mean_diff 100.627（回设置主列表）→ `tap_battery` 12.668（进入「电池」页）→ `swipe_scroll` 12.513 → `back_to_settings` 12.694（电池页 → 设置主列表）→ `home` 100.669（回 iOS 桌面）→ `recents` 67.310（多任务切换器）；控制条 13 键（home/back/recents/power/volume_up/volume_down/text/keyboard/wake/paste/screenshot/fullscreen/keyframe），`rotate` 不显示；`rotate` 下发 `{ok:false, code:'device_action_not_supported', message:'这台手机不支持该操作（例如 iPhone 不支持程序化旋转）。'}`；`verdict.all_pass=true`。落盘截图为脱敏后版本（设置主列表账号名/头像与 Wi-Fi 名白底遮罩，`mean_diff` 用遮罩前像素计算）。文本：ASCII 落字 / 中文不落字沿用 `evidence/r45-ios/text-oracle/text-oracle.json`（`OPSRT` 地址栏落字；「中文测试」不落字）→ 上游限制，见下。 | `evidence/r5-ios-control/`（`r5-ios-control-packaged.json` + `r5c-01..06-before/after.png`） |
| R-12 | 打包态镜像 + 控制条（新产物复验） | **通过** | `packaged/rt-r12-mirror.cjs`：discovery 两机 `device/usb`；Android `live/streaming` 606×1280、14 键、home 焦点 Settings→Launcher oracle 通过；iOS `live/streaming` 1170×2532、13 键、rotate `device_action_not_supported`；截图 3 张（已脱敏，覆盖 `packaged/evidence-r12/r12-mirror/`）。 | `packaged/evidence-r12/r12-mirror/`（`r12-mirror.json` + 3 PNG） |

**文本中文能力评估与 ASCII-only 口径固化**：上游 `vendor/zenlink-apple/src/hid.rs` 的 `char_usage` 仅 US ASCII（对中文返回 `None`），CTS 仓全量无 UIPasteboard / 写设备剪贴板的通道 → iOS 与 Android 一致：连接器无法输入中文。最小固化（不改协议、**未加字符集强校验**——强校验会破坏既有「桥 ok、不落字」的放行测试，如实登记为未做项）：`renderer/pages/agent/DeviceTextInput.tsx` 占位 →「输入要发送到手机的文本（≤200 字）；Android/iOS 仅支持 ASCII 文本，中文请人工粘贴」；`renderer/tests/device-embed-methods.test.mjs` 断言同步；`server/internal/app/agent_tools_device.go` `device_text` 描述加 Android/iOS 中文不落字提示；`server/internal/app/device_connector_wiring_test.go` 断言同步。

**脱敏清洗**：`sanitization-check.md`——`docs/42-evidence/` 全量扫描：38 个文本文件 422 处等义替换（33 个 UDID 文件 + 5 个 RC-05 `xsec_token` 文件；口径：UDID → `0000…801E`、8 位 adb serial → `6d70…ef`、xsec_token → `YBbi…jgA`），343 个媒体文件字节扫描 0 命中未改；第七轮同时清除本 README 与 `docs/45` 的 4 处残片。探索脚本 `dev/rt-r5-ios-back-probe.cjs` 与 `evidence/r5-back-probe/` 已删除，不留敏感中间产物。

**回归（2026-12-18，全绿）**：`cd renderer; node --test tests/*.test.mjs` 399 pass（另有定向 13 pass）；`cd desktop; pnpm build; node --test test/*.test.cjs` 954 tests / 947 pass / 7 skip（既有 UIA 人工 opt-in）/ 0 fail；`cd server; go test ./internal/app -run 'TestDeviceConnectorWiring|TestDeviceHardForbidden' -count=1` ok；device E2E（`device-ai-loop / device-redline / device-settings / device-workspace`，`--project=desktop-windows-electron`）14 passed。

**R-6/R-7/R-8 在新产物（23:31）上的复验：通过（2026-12-19 补验，单次连续 R6→R7→R8 全 PASS）**：环境恢复后（Magpie `http://127.0.0.1:3425/v1/models` 200；iPhone 重新 USB 附着、Android 在线；Docker `ops-dev-postgres-1` :5440 与 `server/ops-dev.exe serve` :8080 按已知 env 拉起）执行 `dev/rt-r678-ai.cjs --target=packaged --evid=../packaged/evidence-r12-r7`（2026-12-19 15:44:29–15:47:05，`--target=packaged` 默认随包运行时路径，`fatal=null`，`checks.revoked_after_R6=1 / revoked_after_R7=1`，本轮全程无重试）：**R6 PASS**（真实模型 observe 读设置首页 → 单张 tap 确认卡「点按屏幕 (45%, 36%)」→ 确认 → 命令 `succeeded` → adb 焦点 `SettingsHomepageActivity→SubSettings` 且画面哈希 `5b33a062…` → `64bb04ac…` 变化 → 追问复述「WLAN 和互联网」设置页）；**R7 PASS**（iOS observe 桌面 → 单张 tap 确认卡「点按屏幕 (27%, 19%)」→ 确认 → 命令 `succeeded` → 画面哈希 `5ac58a2e…` → `aa65eabf…` 变化 → 追问描述由桌面小组件进入「天气」应用详情页）；**R8 PASS**（取消卡：UI「已取消」/ DB `rejected` / 命令 0；待确认期间 `device-handoff` 命中测试无遮罩、正常点击接管 → `phase=human_owned`、租约 `revoked`、卡片即时与刷新后均「已取消」/ DB `rejected` / 命令 0）。证据：`packaged/evidence-r12-r7/`（`rt-r678-packaged.json` + `env/account-selection.json`、`env/model-capabilities.json` + `r6-android-ai/` 4 PNG + `r7-ios-ai/` 3 PNG + `r8-handoff-model/` 3 PNG）。
- 真实模型与网关：环境恢复时 DB `model_capability` 中 `gpt/auto` 的 `tools_ok/vision_ok` 仍为 false（`rt-setup-model.cjs` 自检 `tools_ok=false`：当前上游后端不支持工具调用）；`rt-probe-models.cjs` 全量探测后改用 `workbuddy-ai/deepseek-v4.1-flash`（`rt-setup-model.cjs` 自检 `core_ok=true`、`tools_ok=true`、`vision_ok=true`、`image_ok=false`、`search` skipped；`PUT /model-routes` 将 `default`/`agent_chat` 指向 provider `1010ad9f…` / `workbuddy-ai/deepseek-v4.1-flash`），自检结果已更新 `evidence/env/model-selftest.json`；本轮各 run 的 `context.updated.actual_model` 均为该模型。
- 复验期间的上游波动与 harness 健壮性修正（如实登记，不改产品代码、不改判定口径）：WorkBuddy 免费账号偶发 403「restricted this account for unusual activity」被服务端映射为 `ai_key_invalid` 致 run 失败（Magpie 日志 `C:\Users\User\AppData\Local\magpie\logs\app.log`），以及 iPhone 冷启动首帧偶发超过 8s（首个 observe 超时、模型自行重试后成功）。为此 `dev/rt-r678-ai.cjs` 仅做两处 harness 层修正：① 新 run 因上游瞬时失败（`ai_key_invalid` 等）终结时，等待后重发同一条消息（`OPS_RT_MODEL_RETRY_MAX` 默认 12、`OPS_RT_MODEL_RETRY_GAP_MS` 默认 15000；证据 JSON 记录 `prompt_retry/followup_retry/cancel_prompt_retry/handoff_prompt_retry`，本轮 PASS 运行上述字段均为空）；② DB oracle 前置检查（缺 `OPS_DB_PASSWORD` 或 psql 不可达时直接失败，避免 DB oracle 静默为空造成失真）。另还有两次未采用的重跑：环境恢复前首轮完整重跑得 R6 PARTIAL / R7 FAIL / R8 PARTIAL（根因为 `ai_key_invalid`），以及一次漏传 `OPS_DB_PASSWORD` 使 DB oracle 落空；其目录均已清理，仅以本次 `packaged/evidence-r12-r7/` 为 PASS 证据。复验命令：`cd renderer; $env:OPS_RT_ADMIN_PASSWORD='<口令>'; $env:OPS_DB_PASSWORD='<口令>'; node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r678-ai.cjs --target=packaged --evid=../packaged/evidence-r12-r7`。

### R-1～R-12 最终矩阵（E-13 正式交付口径，2026-12-19）

| # | 用例 | 最终结论 | 关键证据（按轮次） |
|---|---|---|---|
| R-1 | 发现与状态 | 通过（带保留：拔线 20s 离线/未授权归 R-9，已由第三轮自动 + 第六轮人工确认闭环） | 第一轮 `evidence/r1-discovery/`；第三轮/第六轮 |
| R-2 | Android 投屏 | 通过 | O-5 关闭 + rotate 通过：`evidence/r235-o5-android/`（Chrome 持续滑动 decoded 30.5 / health 30.6 ≥25；rotate 后 606×1280→1280×606、adb 截屏 1080×2280→2280×1080） |
| R-3 | Android 反控 | 通过（带限制：文本仅 ASCII，已 UI/工具描述写明） | 第一轮 `dev/evidence/r3-android-control/`；第三轮 rotate/滚轮/右键返回设备侧 oracle 通过 `evidence/r235-o5-android/` |
| R-4 | iOS 投屏 | 通过 | 第四轮打包态双口径 fps 53.51–57.70（≥25）：`evidence/r45-ios/r45-ios-packaged.json` |
| R-5 | iOS 反控 | **通过**（带限制：文本仅 ASCII；back 等 6 项 oracle 见第七轮） | 第七轮 `evidence/r5-ios-control/r5-ios-control-packaged.json` + 12 PNG；文本 `evidence/r45-ios/text-oracle/text-oracle.json` |
| R-6 | AI 闭环 Android | 通过 | **第七轮新产物 `packaged/evidence-r12-r7/r6-android-ai/`（2026-12-19 补验 PASS，`workbuddy-ai/deepseek-v4.1-flash`）**；第五轮 `packaged/evidence-r12-r5/ai-default2/r6-android-ai/`；第二轮 `evidence/model-r678/r6-android-ai/`、`packaged/evidence-r12/r6-android-ai/` |
| R-7 | AI 闭环 iOS | 通过 | **第七轮新产物 `packaged/evidence-r12-r7/r7-ios-ai/`（2026-12-19 补验 PASS）**；第五轮 `packaged/evidence-r12-r5/ai-default2/r7-ios-ai/`；第二轮 `evidence/model-r678/r7-ios-ai/`、`packaged/evidence-r12/r7-ios-ai/` |
| R-8 | 人工接管/取消卡 | 通过 | **第七轮新产物 `packaged/evidence-r12-r7/r8-handoff-model/`（2026-12-19 补验 PASS）**；第五轮 `packaged/evidence-r12-r5/ai-default2/r8-handoff-model/`；第二轮 `evidence/model-r678/r8-handoff-model/`、`packaged/evidence-r12/r8-handoff-model/` |
| R-9 | 断线恢复 | 通过 | 自动：`evidence/r9-adb-reconnect/`、`evidence/r9-adb-reconnect-packaged/`；人工三项：用户人工实测确认（`r9-manual-checklist.md`，用户明确同意不归档截图/记录） |
| R-10 | 硬禁区 | 通过（带保留：真机会话级拒绝未端到端复验，沿用 Go/UI 守卫） | Go `TestDeviceHardForbidden` PASS；设备工作台 37 按钮批量/全部/一键命中 0；`dev/evidence/r10-redline/` |
| R-11 | 资源回收 | 通过（观察：0–5 分钟未即时释放，t10=0） | 开发态 `dev/evidence/r11-recycle/`；打包态 10 分钟浸泡 `packaged/evidence-r12/r11-10min-soak.json` |
| R-12 | 打包安装包真机 | 通过 | 第五轮 `packaged/evidence-r12-r5/`（`ai-default2/`、`r12-mirror-default/`）；第七轮新产物 `packaged/evidence-r12/r12-mirror/` + `evidence/r5-ios-control/` |

- **E-13 结论（2026-12-19）**：按 `docs/45` §0.3 DoD 五条逐项核对满足（真机发现/投屏/反控；真实视觉模型单张确认卡闭环；红线 409/403 守卫；真机验收证据与 mock 分开记录；`docs/04/05/06/08/16/90` 同步），**E-13 标记为正式交付（带已知限制）**：① 文本输入仅 ASCII（phonebeam 上游仅 US ASCII HID；Android/iOS 一致，已在 `DeviceTextInput` 占位与 `device_text` 描述写明；未加字符集强校验，属如实登记的未做项）；② 真机会话级硬禁区拒绝未端到端复验；③ 随包 phonebeam npm 包 0.1.2 / exe 自报 0.1.0 的版本串观察（O-1）仍在，功能已由 R-12 验证；④ 对外商业分发前仍需法务复核 GPL 聚合边界。**R-6～R-8 已在新打包产物（23:31）上以真实模型单次连续复验全 PASS（`packaged/evidence-r12-r7/`），原「待新产物复验」限制删除。** 同步位置：`docs/04 §13`、`docs/08 DEV-DC06-F1`、`docs/90 D-233`、`docs/45 §10.6.1` 第七轮 + v1.11/v1.12。

## 第六轮（2026-12-18 深夜；R-9 三项人工子项：用户人工实测确认通过）

用户本人在真机上手动完成 `r9-manual-checklist.md` 的 A/B/C 三项，于 2026-12-18 反馈「全部正常」；并**明确表示「不需要截图或记录，已经人工确认没问题了」**。据此 R-9 记为 **通过**，验收方式 = **用户人工实测确认**；无归档截图/命令输出是用户明确同意的记录方式（非缺口、不要求补交），本文不代填、不伪造任何机器产物（详见 `r9-manual-checklist.md` 的「执行记录」）。

| # | 用例 | 最终结论 | 实测现象（用户人工实测） | 证据 |
|---|---|---|---|---|
| R-9 人工 A | Android 物理拔线静置 20s 后重插解锁 | **通过（用户人工实测确认）** | 拔线静置 20 秒出现断连；重插并解锁后自动恢复实时画面 | `r9-manual-checklist.md`「执行记录」 |
| R-9 人工 B | Android 撤销 USB 调试授权 → 重新允许 | **通过（用户人工实测确认）** | 撤销后显示「未授权」、不无限重连；重新允许 USB 调试后恢复投屏 | 同上 |
| R-9 人工 C | iPhone 锁屏/解锁、取消信任 → 重新信任 | **通过（用户人工实测确认）** | 锁屏解锁恢复；取消信任后显示「未信任」、不自动重连且 Windows 不再识别设备；重新信任后恢复投屏 | 同上 |

- **R-9 总口径：通过**——自动部分（`adb reconnect` 断连自愈，开发态 `evidence/r9-adb-reconnect/` + 打包态 `evidence/r9-adb-reconnect-packaged/`）通过；三项人工子项由**用户人工实测确认通过**（无归档机器证据为用户明确同意）。
- **E-13 评估（如实）**：真机验收矩阵 R-1～R-12 至此全部有结论（通过；带限制的 R-5 见下）；剩余仅为**已知观察项/限制**而非未执行用例——① R-5 iOS `back` 桥返回 ok 但设备侧无 oracle（实测未回网格，iOS 无 adb 类手段）；② 文本输入仅 ASCII（phonebeam 上游限制，Android/iOS 一致，已在 `device_text` 描述与输入框占位写明）；③ 历史已提交证据（33 个文件）旧脱敏残留 UDID 片段（文档卫生项）。**本轮不改 E-13 标签**：`docs/04 §13`、`docs/08 DEV-DC06-F1` 行、`docs/90 D-233` 的 E-13 状态文案仍写「真机验收未闭环/部分完成」，且不在本轮授权修改范围内；若 owner 认可上述口径，只需同步这几处状态行即可按 §0.3 DoD 标 E-13 交付。
- 本轮无代码改动、无机器产物新增（仅更新清单执行记录、本 README 与 `docs/45` §10.6.1）；结束时 OPS 派生 `OPS Desktop.exe` / `phonebeam(.exe|-ops.exe)` 进程为 0（仅外部会话的 `pbwin.exe` 在跑，未触碰）。

## 第五轮（2026-12-18 深夜；O-7 根因定位 + D-11 修复重打包 + 打包态 R-6/R-7/R-8/R-12 全通过）

**O-7 根因更正（推翻第四轮「编码器竞争」推论）**：第四轮「随包 0.1.0 运行时启动即 `phonebeam exited (4294967295)`」**不是**编码器竞争、不是随包 0.1.0 exe 缺陷、也不是 USB 状态，而是另一并行会话（session `38460757442483458`）的清理守卫 `guard2.ps1`（PID 27300，21:14:26 启动、3h 循环）每 1.2s 按进程名 `Name='phonebeam.exe'` 击杀命令行不含 `CTS\phonebeam\target\release\phonebeam.exe` 的进程（脚本 SHA-256 `BF617DCC…6C3C4`，日志 `packaged/evidence-o7-isolation/guard.log.txt` 记录 5 次击杀 OPS 派生 `phonebeam.exe`）。对照：随包 exe 原名启动 159ms 退出；**同哈希复制改名 `phonebeam-ops.exe` 存活 streaming health 200**；CTS 0.1.2 exe 复制命名 `phonebeam.exe` 同样被杀；`PING.EXE` 改名 `phonebeam.exe` 亦被杀（按名击杀）。守卫于 22:07:19 复查时已不在（非本任务所杀）。详见 `packaged/evidence-o7-isolation/README.md`。

**D-11（顺带定位的产品缺陷）**：打包态「高级：覆盖运行时路径（`deviceConnector.exePath`）」对设备列表/会话启动不生效——`phonebeam-transport.ts` `resolveExePath()` 原为 `packagedExe() ?? resolveExe(overrideExe)`（打包态被随包路径短路），且 `ipc/device.ts` 的 `new PhoneBeamTransport()` 未传入任何选项（`settings.exePath` 从未接到 transport）。修复：`PhoneBeamTransportOptions.getOverrideExe`（每次实时读取）+ 导出纯函数 `pickExePath`（高级覆盖 → 打包态随包 exe → 适配器 resolveExe），`ipc/device.ts` 接 `() => settingsStore.getSettings().exePath || undefined`；`desktop/test/device-connector-transport.test.cjs` 新增 2 条单测，`pnpm build` + `node --test test/device-connector-{manager,session,transport}.test.cjs` **56 pass / 0 fail**。

新打包产物（含 D-7..D-11）：`$env:OPS_API_BASE='http://localhost:8080'; cd desktop; pnpm package` → `OPS Desktop.exe`（22:04:29，246,588,416 B，SHA-256 `7CE8F1A91F1966D052DBF2E18FC2059C224AF45CA5AACBC2AB2D36AE1322896D`），`resources/app.asar` 2,651,187 B SHA-256 `7B0FDCB8…B63D`（含 `pickExePath`/`getOverrideExe`），随包运行时 exe 哈希不变（`544F6EDB…A5D2`）。

| # | 用例 | 最终结论 | 关键实测 | 证据 |
|---|---|---|---|---|
| R-12 | 镜像 + 控制条（**默认随包运行时路径**，`exePath=''` 无任何覆盖） | **通过** | discovery 两机 `device/usb`；Android `live/streaming` health 200 **606×1280**、14 键、home 焦点 Settings→Launcher oracle 通过；iOS `live/streaming` health 200 **1170×2532**、13 键、rotate `device_action_not_supported`；截图 3 张（已脱敏）。 | `packaged/evidence-r12-r5/r12-mirror-default/` |
| R-12 | 镜像 + 控制条（高级覆盖同名哈希改名副本 `phonebeam-ops.exe`） | **通过** | 同上（Android 606×1280 14 键、iOS 1170×2532 13 键，home/back/rotate oracle 与默认路径一致） | `packaged/evidence-r12-r5/r12-mirror/` |
| R-6 | Android 真实模型 AI 闭环 | **通过（PASS）** | `evidence-r12-r5/ai-default2/r6-android-ai/`（默认路径）：真实网关模型 observe 读图（WLAN 和互联网页）→ 单张 tap 卡 → 确认 → `succeeded` → adb 焦点 `SettingsHomepageActivity→SubSettings` 且画面哈希变化 → 追问复述页面；另有覆盖路径同样 PASS（`evidence-r12-r5/ai/r6-android-ai/`） | `packaged/evidence-r12-r5/ai-default2/`、`packaged/evidence-r12-r5/ai/` |
| R-7 | iOS 真实模型 AI 闭环 | **通过（PASS）** | 默认路径：模型 observe → 点按「设置」图标单张卡 → 确认 → `succeeded` → 画面由负一屏小组件进入「屏幕使用时间」页 → 追问确认画面变化；覆盖路径同样 PASS。首跑 `ai/` 中 R7 因上一项 R6 活动租约未释放被 §4.4 409 拒绝（`grant=null`，harness 顺序问题，非产品缺陷；已加 `revokeAllActiveGrants` 修正） | `packaged/evidence-r12-r5/ai-default2/r7-ios-ai/`、`packaged/evidence-r12-r5/ai-r78/r7-ios-ai/` |
| R-8 | 人工接管/取消卡 | **通过（PASS）** | 默认路径：取消卡（UI 已取消/DB rejected/命令 0）；待确认期间人工接管正常点击不被遮挡、`human_owned`、租约 `revoked`、卡片即时取消、命令 0；覆盖路径同样 PASS | `packaged/evidence-r12-r5/ai-default2/r8-handoff-model/`、`packaged/evidence-r12-r5/ai-r78/r8-handoff-model/` |

- 本轮补跑口径：所有 R-6/R-7/R-8/R-12 打包态证据均来自 **22:04:29 D-11 新打包产物**；默认路径（不设 `RT_PHONEBEAM_EXE`、`exePath=''`，应用自动 spawn `app.asar.unpacked/.../phonebeam.exe`）在守卫消失后完整跑通 `R6→R7→R8`（`ai-default2`，`checks.revoked_after_R6=1 / revoked_after_R7=1`），证明随包 0.1.0 运行时本身可正常启动 streaming。覆盖路径用例（`ai`/`ai-r78`/`r12-mirror`）只在守卫仍存续的 21:52–22:2x 窗口内用于排除守卫干扰，不是交付口径依赖。
- 两次 harness 修正：`rt-r678-ai.cjs` 增加 `revokeAllActiveGrants()`（每项前后撤销活动租约，避免 R6→R7/R8 触发 §4.4 互斥 409）与 `RT_PHONEBEAM_EXE` 覆盖支持、清理范围扩到 `phonebeam-ops.exe`/`app.asar.unpacked`/本次临时 profile；`rt-common.cjs` `sanitizeText` 补 `8-16` 位 iOS UDID 模式（旧正则漏掉紧贴中文/字母的 UDID）；本轮新证据截图对 r7 的 UDID 区域按白底覆盖脱敏。`rt-r12-mirror.cjs` 加 `RT_EVID_OUT`/`RT_PHONEBEAM_EXE`/`runtime_override_exe` 记录。
- 仍未闭环（不冒充，截至第五轮）：R-9 人工子项（`r9-manual-checklist.md` A1–A3/B1–B2/C1–C4；第六轮更新：用户人工实测确认通过，2026-12-18 用户明确同意不归档截图/记录）；R-5 iOS `back` 无设备侧 oracle、文本 ASCII-only（第七轮更新：back 已闭环、文本限制已写明，见上）；历史已提交证据（33 个文件，第四轮及之前）仍含旧脱敏规则残留的 UDID 片段（旧规则半遮罩形态；第七轮已按统一口径清洗为 `0000…801E`，见 `sanitization-check.md`）。

## 第四轮（2026-12-18 夜间；新打包产物复验：iOS R-4/R-5/R-9 闭环，R-6/R-7/R-8 与 R-12 镜像受阻于运行时会话启动）

新打包产物（含 D-7/D-8/D-9/D-10 与 R-3 文本 ASCII 限制）：`OPS_API_BASE=http://localhost:8080` 后 `cd desktop; pnpm package`，产出 `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe`（19:56:25，246,588,416 B，SHA-256 `D1826D393E5EFD36406CDCDF88E63D9C9BDF278EF53B50F135774EA135BBDABE`）。**注意 exe 只是壳**：应用代码在 `resources/app.asar`（2,649,436 B，内含 D-7「EventEmitter 监听器只收到 emit 的 payload」与 D-10「失败同样消耗一次退避尝试」注释）与 `resources/renderer/assets/index-*.js`（内含 `http://localhost:8080`、不含 `ops-api.88813888.xyz`）；因此 exe 哈希与 19:47 版相同（同为 `D1826D39…BBDABE`），"含最新修复"应以 payload 指纹为准，不能只看 exe 哈希。打包态启动约定：`OPS_DESKTOP_ALLOW_LOCAL_API=1`、`OPS_DESKTOP_DEV_URL=http://localhost:8080`，页面 origin `ops-desktop://business`，接口与登录走 `http://localhost:8080`（用 127.0.0.1 会因 cookie 域不一致 401）。

| # | 用例 | 最终结论 | 关键实测 | 证据 |
|---|---|---|---|---|
| R-4 | iOS 投屏动态帧率 | **通过** | 11s 持续交替 swipe 期间双口径采样：health `frames` 增量 **53.51 / 57.70** fps、`__phoneBeam.decoded` **53.59 / 53.51** fps，均 ≥25（`health_ge25/decoded_ge25=true`）；对照开发态 41.83 / 53.84。O-5 的 <25 只出现在 Android 静态画面采样口径，iOS 动态场景不成立。 | `evidence/r45-ios/r45-ios-packaged.json` |
| R-5 | iOS 反控设备侧 oracle | **第四轮当时结论：部分通过**（home/swipe 有 oracle；back 无可靠 oracle；文本 ASCII-only）；**第七轮更新：通过**（back 在「设置 → 电池」页返回设置主列表 oracle 12.694，见第七轮节） | 打包态镜像帧前后 `mean_diff`：`swipe` 84.999（App 内滚动落地）、`home` 96.092（回 iOS 桌面，`r5-home-after.png` 目视为桌面组件+Dock）、`back` 0.621（照片详情页发出 back 后仍为全屏照片，独立脚本 `dev/rt-r5-ios-back.cjs` 复核仍未回网格）→ **back 记为「桥返回 ok、设备侧无 oracle」，不冒充通过**。文本：`dev/rt-r5-ios-text.cjs` 走 主页→Dock Safari→**底部地址栏**，ASCII `OPSRT` 落字（地址栏显示 `opsrt`、联想词出现 opsrt/opsrts），再发「中文测试」地址栏不变 → 中文不落字，与 Android 结论一致（phonebeam 上游仅 ASCII）。 | `evidence/r45-ios/`、`evidence/r45-ios/text-oracle/` |
| R-9 | 打包态断连自愈（adb reconnect） | **通过（3 次采样 2 次通过，1 次偶发二次断连已记录）** | run2：`["live","disconnected","live"]`；run3：`["live","disconnected","live","disconnected","live"]`（新端口 59995、`new_health_200_after:true`、`iframe_port_changed:true`、OPS 派生 phonebeam `1→1`、`auto_recovered_without_manual_click:true`）；run1 自愈后约 18.3s 二次断连，20s 取样点落在 disconnected 被判未通过（该次 JSON 已被后续 run 覆盖，数值仅记于本节）。结论：`adb reconnect` 会引发**两次** phonebeam 退出，`MAX_RESTARTS=2` + D-10 的"失败也消耗退避"恰好覆盖；样本仅 3 次，稳定性仍待更多采样。 | `evidence/r9-adb-reconnect-packaged/`（`r9-adb-reconnect.json`=run3、`r9-run2-pass.json`、`r9-run3.json`） |
| R-6/R-7/R-8 | 新产物真机 AI 闭环 | **未通过（本轮无新增通过证据，如实记录）** | run1：R6 FAIL（模型读图后自述"手机停在桌面、没有『WLAN 和互联网』"，未生成待确认卡）、R7 FAIL（点选 iOS 行后未建立 AI 授权，模型报 `device_grant_missing`，其"请用户选择设备"两次返回 422 `device_invalid_args`）、R8 PARTIAL（取消卡/接管卡均未生成）；run2：R6 FAIL（同样未建立授权）、R7 FAIL（授权建立，但会话报 `phonebeam exited (4294967295)`，模型自述 `device_runtime_unavailable`）、R8 PARTIAL。旧产物（`a676f9e5…`）的打包态 R-6/R-7/R-8 通过证据仍保留在 `packaged/evidence-r12/`，未被本轮覆盖。 | `packaged/evidence-r12-run2/rt-r678-packaged.json` |
| R-12 | 工作台镜像 + 控制条（新产物） | **未完成（运行时会话启动失败，非 app 代码路径）** | 21:00 后用新产物复跑 `packaged/rt-r12-mirror.cjs`，连续 4 次失败：`device_start_failed: phonebeam exited (4294967295)`；用 `RT_PHONEBEAM_EXE` 把「高级覆盖 exePath」指向可用运行时后 `start.ok` 但会话即刻 `ended/disconnected`、无帧。根因见 O-7。旧产物（`a676f9e5…`）的镜像/控制条通过证据保留在 `packaged/evidence-r12/r12-mirror/`。 | `packaged/evidence-r12-run2/r12-mirror-after-runtime-fail.json` |

**O-7 运行时阻塞定位（本轮新增观察，未修）**：随包运行时 `desktop/node_modules/phonebeam/npm/bin/phonebeam.exe`（自报 0.1.0，2,931,200 B，SHA-256 `544F6EDB2C34818E27B5E32547B8CA0920661BFB52319FBF6DD0B7A8B96FA5D2`，与 `resources/app.asar.unpacked` 内同名 exe 哈希一致）在 21:00 之后于本机对 Android **任何**参数都立即退出（应用实际参数为 `android --port 0 --serial <android-serial，脱敏 6d70…ef> --max-size 1280 --bit-rate 8000000 --fps 60`，退出码 4294967295、无 stdout/stderr；`RUST_LOG=debug` 只打出 `scrcpy: [server] INFO: Device ...` 后即退出），iOS 在 `event=ready` 后约 2s 退出；同一台设备、同一时刻用仓库内另一份运行时 `F:\code\project\CTS\phonebeam\target\release\phonebeam.exe`（3,567,616 B，0.1.2 系）以**完全相同**的参数可正常 `streaming`（health 200、756×1600、avc1）。adb logcat 同期反复出现 `OMX-VENC ... async_venc_message_thread interrupted to be exited`（编码器反复 init/deinit）。据此判定：本轮失败**不在打包产物代码路径**（同一产物在 20:0x–20:3x 的 R-4/R-5/R-9 均正常出帧），而在随包运行时二进制/编码器竞争（外部 CTS 常驻 18099 与 OPS 会话并存，且 0.1.0 exe 退出信息缺失，与 O-1「包 0.1.2 / exe 0.1.0」口径不一致）。待办：单机隔离（暂停外部 CTS）复跑、或把随包运行时升级到与 0.1.2 一致并重打包，再补 R-12 镜像/控制条与 R-6/R-7/R-8 的打包态证据；本轮不以旧产物证据或桥返回 ok 冒充新产物通过。

**R-9 人工子项清单**：三项需人工配合的子项已整理为一页版 `r9-manual-checklist.md`（A1–A3 Android 物理拔线 20s 重插、B1–B2 Android 撤销 USB 调试授权 `unauthorized`、C1–C4 iPhone 锁屏/取消信任 `unpaired`，含前置基线命令、预期现象、证据回填方式与 `## 执行记录` 待填区；明确不得用 `adb kill-server`、不得重启 App 掩盖失败后记通过）。本轮未执行，仍为未闭环项（第六轮更新：用户已人工实测并确认全部正常，验收方式=用户人工实测确认，用户明确同意不归档截图/记录）。

## 第三轮（2026-12-18 晚间；R-2/R-3/O-5 复验、R-9 自动断连、R-12 iOS 打包态补跑）

| # | 用例 | 最终结论 | 关键实测 | 证据 |
|---|---|---|---|---|
| R-2/R-3/O-5 | Android 投屏/反控/帧率口径 | **通过（带限制）** | O-5：静态 Settings 空闲 9.2 fps 属静态不发帧；Chrome 持续滑动 11s 平均 decoded **30.5**、health frames 增量 **30.6**（≥25，`active_ge25:true`）→ 旧证据 <25 是静态采样统计口径。R-3 rotate（Chrome 页面）：health `606×1280→1280×606`、adb 截屏 `1080×2280→2280×1080`，恢复后 `user_rotation=0,accelerometer_rotation=0`；`wheel_changed:true`、`right_back_home:true`。中文/Unicode 不落字（`text_oracle:"ascii_only"`，phonebeam 上游仅 ASCII）；按 docs/45 G8 最小修复：`device_text` 工具描述与 `DeviceTextInput` placeholder 明确 Android 仅支持 ASCII、中文人工粘贴。 | `evidence/r235-o5-android/`、`dev/rt-r235-o5.cjs` |
| R-9 | 断线恢复（自动部分） | **通过（自动 adb transport 断连；人工子项未执行）** | `adb reconnect`：`state_sequence=["live","disconnected","live"]`，`events_sequence_raw=["session-state:disconnected","session-state:live"]`；断线时设备坞「连接已断开」/占位「画面连接已断开，正在重连…」，恢复后新端口 iframe streaming、新 health 200、旧 health 已失效（`iframe_port_changed:true`、`auto_recovered_without_manual_click:true`）；OPS 派生 phonebeam `1→1` 无堆积、脚本退出后 0。 | `evidence/r9-adb-reconnect/`、`dev/rt-r9-reconnect.cjs` |
| R-12 | 打包态 iOS 投屏+控制条（iPhone 重新附着后补跑） | **通过** | 既有打包产物 `OPS Desktop.exe`（SHA-256 `a676f9e5…8afa2c`，含 D-1..D-6；本轮未重新打包）：discovery Android+iOS 均 `device/usb`；iOS 工作台 iframe `http://127.0.0.1:52118/?embed=1` `streaming/ready=true`、health 200 `1170×2532` `video/hevc`（4 次采样 decoded 53→107）；iOS 控制条 13 键，`rotate` 返回 `{ok:false, code:'device_action_not_supported'}`；Android 同步复验通过（14 键、streaming、health 200 `606×1280`、home/back ok）。 | `packaged/evidence-r12/r12-mirror/r12-mirror.json` 及同目录 android/ios/workspace PNG |

### 第三轮发现并修复的缺陷（R-9）

| 编号 | 缺陷 | 修复 | 回归 |
|---|---|---|---|
| D-7（high） | `manager.ts` `onEvent` 把 Node EventEmitter 监听器直接当 `(event,payload)` 用，实际只收到 payload，IPC 层把对象当 `kind`，渲染器 preload 全部丢弃 → 断线后 UI 状态条/占位不更新 | 按事件名分别包装 handler，显式 `cb('session-state', payload)`/`devices-changed`/`runtime-changed` | `desktop/test/device-connector-manager.test.cjs` onEvent 转发/取消订阅 |
| D-8（high） | `onEnded` 与 `child exit` 重复触发并发重启；同名 `sessionId` 重启覆盖 transport 句柄，旧回调误触发新会话并堆积 phonebeam | `handleExit` 断开态早退；`restartEntry` 先 `stopSession` 旧句柄再启动；transport 回调绑定本次 `SessionHandle`，`startSession` 先停旧同名句柄 | `device-connector-session.test.cjs` 重复退出/重启刷新；`device-connector-transport.test.cjs` 同名重启隔离 |
| D-9（high） | 自愈重启换端口后渲染器只更新 `sessionState`，iframe/health 仍持旧端口死链 | `use-device.ts` 收到 `live` 事件后 `refreshAfterRestart` 重新 `deviceStartSession` 更新三个 URL，设备缓存暂空时 600ms×8 重试 | `renderer/tests/device-workspace.test.mjs` 守卫 + 真机 R-9 |
| D-10（medium） | 重启尝试失败一次即永久 `ended/restart-failed`，未按下一档退避重试；`adb reconnect` 刚恢复时 phonebeam 首次拉起可能因设备未就绪失败 | 失败也消耗一次重启尝试，未达 `MAX_RESTARTS=2` 时按下一档退避继续重试，耗尽才置 `ended` | `device-connector-session.test.cjs` 首次失败第二次成功回 `live`；真机 R-9 |

- 第三轮回归：`desktop` `pnpm build` 后 `node --test test/device-connector-{manager,session,transport}.test.cjs` **54 pass / 0 fail**；`renderer` `device-workspace.test.mjs` + `device-embed-methods.test.mjs` **18 pass / 0 fail**；`server` `go test ./internal/app -run 'TestDeviceConnectorCatalogShape|TestDeviceConnector' -count=1` ok。
- 第三轮未闭环/剩余项：R-9 人工子项（Android 物理拔线 20s 并重插、Android 撤销 USB 调试授权 `unauthorized`、iPhone 锁屏/取消信任 `unpaired`）无执行证据；R-4 iOS fps 仍沿用第一轮 18.6<25（本轮未重测）；R-5 iOS 除 rotate 外的设备侧 oracle 仍无 adb 类手段；iOS 中文/滚轮/右键不适用；本轮打包 exe 未重建（最新 R-9/R-3 修复仅在开发态验证）。

## 第二轮总矩阵（2026-12-18 下午；真实模型 `auto/deepseek-v4.1-flash`）

| # | 用例 | 最终结论 | 关键实测 | 证据 |
|---|---|---|---|---|
| R-6 | AI 闭环 Android | **通过（开发态+打包态）** | 真模型 observe 读图 → 单张 tap 卡 → 用户正常确认 → 命令 succeeded → adb 焦点 SettingsHomepageActivity→SubSettings（WLAN 页）+ 截屏哈希变化 → 追问能描述当前页 | `evidence/model-r678/r6-android-ai/`、`packaged/evidence-r12/r6-android-ai/` |
| R-7 | AI 闭环 iOS | **通过（开发态+打包态）** | observe 读 App Library → 单张 tap 卡确认 → 打开「小红书」→ 追问能描述首页笔记流 | `evidence/model-r678/r7-ios-ai/`、`packaged/evidence-r12/r7-ios-ai/` |
| R-8 | 人工接管 + 卡片取消 | **通过（开发态+打包态）** | 取消卡：UI 已取消 / DB rejected / 命令 0；待确认时正常点击接管（不被遮罩）：`human_owned`、租约 `revoked`、卡片即时与刷新后均「已取消」/DB rejected/命令 0；O-4 复核关闭 | `evidence/model-r678/r8-handoff-model/`、`packaged/evidence-r12/r8-handoff-model/` |
| R-12 | 打包安装包真机 | **通过（主链路）** | 重建 exe（SHA-256 `a676f9e5…8afa2c`）含 D-1..D-6；打包态 R-6/R-7/R-8 实机 PASS；Android 工作台 iframe streaming/health 200/14 键控制条/home adb oracle 通过；iOS 工作台/控制条单独复验时 iPhone 脱离 USB 未再重跑（以打包态 R-7 实机闭环为准） | `packaged/evidence-r12/`、`packaged/evidence-r12/r12-mirror/r12-mirror.json` |
| R-2/3/4/5 | 投屏与反控 | **部分通过（遗留）** | 打包态 Android fps 0–3<25（O-5）；iOS 其余动作设备侧 oracle、中文输入/滚轮/右键返回未覆盖 | 见第一轮矩阵与 `r12-mirror/` |
| R-9 | 断线恢复 | **部分通过（待人工）** | 退出后派生 phonebeam=0；物理拔插、取消 USB 调试授权、iPhone 锁机/取消信任需人工单步配合 | `evidence/r9-reconnect/` |

## 第二轮修复缺陷

| 编号 | 修复点 | 复测 |
|---|---|---|
| D-4（blocking） | `server/internal/ai/client.go` `outboundMessages`：role=tool 文本消息后追加 user 多模态消息承载图片（原 `MarshalJSON` 丢弃 tool `Images`） | R-6/R-7 真模型读图并完成预期点按；`TestToolMessageImagesSerializedForModel` |
| D-5（high） | `revokeDeviceGrant` 取消绑定租约的待确认卡（rejected + action.updated）；`DeviceActionCard.resolveState` 映射 `rejected→cancelled` | R-8 关：刷新后仍「已取消」；`TestDeviceHandoffCancelsPendingCard` |
| D-6（high） | `desktop/src/device-connector/manager.ts` 每 8s 心跳重报缓存快照，保活服务端 20s 在线窗口（原只在变化时 sync → 20s 后建租约 409 `device_offline`） | 打包态连续 R-6/R-7/R-8 真机均能建租约；manager 单测 21 pass |

## 第一轮总矩阵（2026-12-18 上午；D-1/D-2/D-3 修复后）

| # | 用例 | 结论 | 关键实测 | 证据目录 |
|---|---|---|---|---|
| R-1 | 发现与状态 | **通过（带保留）** | 本地桥 Android ONEPLUS A6000（device）+ iPhone（device，D-3 归一化）在线；`/agent/devices` 4 行（2 行当期 desktop_online=true，2 行旧记录），Android+iOS 均在；拔线 20s 离线/未授权状态未验证（归 R-9） | `dev/evidence/r1-discovery/` |
| R-2 | Android 投屏 | **部分通过** | 会话 live，内嵌帧加载到 127.0.0.1 会话源（D-1 复测通过，不再 about:blank）；health streaming，606x1280，avc1，rotation 0；12s 74 帧，**平均估算 fps 4.8（末值 1）**<25；rotate 下发 ok 但分辨率/旋转未变 | `dev/evidence/r2-android-mirror/` |
| R-3 | Android 反控 | **部分通过** | 8 项输入桥 ok:true；adb 焦点/ResumedActivity 证实 home 从设置页回 launcher；tap/swipe 截图哈希前后变化；文本未在 uiautomator dump 命中（中文输入未验证）；滚轮/右键返回未覆盖 | `dev/evidence/r3-android-control/` |
| R-4 | iOS 投屏 | **部分通过** | 会话 live，帧加载；health streaming，1170x2532，HEVC hvc1，rotation 0；12s 242 帧，**平均估算 fps 18.6（末值 20.6）**<25 | `dev/evidence/r4-ios-mirror/` |
| R-5 | iOS 反控 | **部分通过** | rotate 按钮隐藏正确；**D-2 复测通过**：rotate 下发 `{ok:false, code:'device_action_not_supported'}`；home/back/swipe/text 桥 ok:true，设备侧落地未验证（iOS 无 adb oracle） | `dev/evidence/r5-ios-control/` |
| R-6 | AI 闭环 Android | **阻塞：无真实视觉模型凭据** | 仅模拟模型 mock-writer/mock-fast/mock-embed，`model_vision_ok=false`；未执行 observe→tap，未以 mock 冒充 | `dev/evidence/env/` |
| R-7 | AI 闭环 iOS | **阻塞：无真实视觉模型凭据** | 同 R-6 | `dev/evidence/env/` |
| R-8 | 人工接管 | **部分通过** | 选择器两行 enabled（D-3 复测通过）；提交后租约 active；人工接管经 force click（隐私遮罩拦截，O-4）撤销，租约终态 DB `revoked`；状态条相位 `no_vision`，**未到达 human_owned**；确认卡取消链路在无真模型下不可复现 | `dev/evidence/r8-handoff/` |
| R-9 | 断线恢复 | **部分通过（仅进程回收）** | 物理拔插断连/重插未执行（待人工配合）；本 harness 派生进程退出后计数 0；外部 CTS phonebeam 非本产物 | `dev/evidence/r9-reconnect/`、`dev/evidence/r11-recycle/` |
| R-10 | 硬禁区 | **通过（带保留）** | Go `TestDeviceHardForbidden` PASS（敏感文本/power 重复 403、iOS rotate/未知动作 422）；设备工作台 37 按钮批量/全部/一键命中 0；真机会话级拒绝未端到端复验 | `dev/evidence/r10-redline/` |
| R-11 | 资源回收 | **部分通过（开发态）** | 开发态关闭后/退出后本 harness 派生 phonebeam 计数 0；10 分钟空闲浸泡引用打包态：t0=2、t5=2、**t10=0**、退出后 0（O-4：0–5 分钟未即时释放） | `packaged/evidence/r12/r11-10min-soak.json` |
| R-12 | 打包安装包真机 | **部分通过（修复前产物；待重建复验）** | `pnpm package` 重建产物中两个 phonebeam 子进程 `ExecutablePath` 均在 `resources/app.asar.unpacked/...`（通过）；本地发现两机通过；投屏 D-1、rotate D-2、接管 D-3 阻塞均为修复前打包态复现，D-1/D-2/D-3 修复后仅在开发态复测通过，打包态待下次 `pnpm package` 后复验；真视觉模型缺失阻塞 | `packaged/README.md`、`packaged/evidence/` |

## 修复项复测结论（D-1 / D-2 / D-3）

| 编号 | 修复点 | 复测结论 | 证据 |
|---|---|---|---|
| D-1 | 帧导航守卫豁免回环 phonebeam embed/health/ws | **通过**：R-2/R-4 内嵌帧均加载到 127.0.0.1 会话源，health streaming，不再 about:blank、零请求 | `dev/evidence/r2-android-mirror/`、`dev/evidence/r4-ios-mirror/` |
| D-2 | iOS 不支持动作前置拒绝 `device_action_not_supported` | **通过**：R-5 rotate 下发返回 `{ok:false, code:'device_action_not_supported'}`，未调用输入发送器 | `dev/evidence/r5-ios-control/` |
| D-3 | phonebeam 状态归一化（usb→device） | **通过**：服务端 `/agent/devices` 返回 Android+iOS，选择器 enabled，可建立 active 租约 | `dev/evidence/r1-discovery/`、`dev/evidence/r8-handoff/` |

## 既有缺陷与观察（开发态与打包态，仅记录未热修）

| 编号 | 级别 | 位置 | 现象 | 建议 |
|---|---|---|---|---|
| O-1 | 观察 | phonebeam 包 vs exe | 包 0.1.2，exe 自报 0.1.0 | 核实版本串口径 |
| O-2 | 观察 | 反控落地 | Android R-3 | 桥 ok 但中文输入/滚轮/右键返回未目视；坐标映射未验证 | 投屏打通后逐项复核（含中文输入） |
| O-4 | 观察 | 浮层遮挡 | R-8 设备坞 | 隐私说明遮罩残留拦截 `device-handoff`，需 force click | 核对弹窗关闭/自动 dismiss 时机 |
| O-5 | 观察 | 投屏帧率/旋转 | R-2 Android | 平均 fps 4.8<25；rotate 方向未实测到变化 | 复核帧增量口径与设备旋转上报 |
| O-6 | 观察 | 外部共设备 | R-9/R-11 | 外部 CTS phonebeam 同时附着 Android+iOS（18099/18098） | 计数区分外部基线；禁止 kill 外部进程 |
| O-7 | 观察（本轮阻塞项） | 随包运行时 | R-12/R-6/R-7/R-8 | 21:00 后随包 `phonebeam.exe`（0.1.0，SHA-256 `544F6EDB…`）对 Android 任何参数立即退出（4294967295，无 stderr），iOS 在 ready 后约 2s 退出；同设备同参数下 CTS 0.1.2 运行时正常 streaming；logcat `OMX-VENC` 反复 init/deinit | 单机隔离（暂停外部 CTS）复跑；或统一运行时到 0.1.2 后重打包再补 R-12/R-6/R-7/R-8 打包态证据 |
| O-8 | 观察 | iOS back | R-5 | `back` 桥返回 ok，但照片详情页前后镜像 diff 0.621，设备侧未见导航变化（独立脚本复核仍为全屏照片） | 记为「无设备侧 oracle」；如需定论应在可滚动列表页做对照实验 |

## 未验证 / 风险清单

1. 投屏 fps（Android 4.8 / iOS 18.6）与旋转方向（R-2/R-4）未达 25 fps 标准；跨域帧内画面元素不可读。2. 反控设备侧落地与中文输入（R-3/R-5）未目视；滚轮/右键返回未覆盖。3. 真视觉模型 AI observe→tap（R-6/R-7）无凭据未执行。4. 人工接管 `human_owned` 状态条与确认卡取消链路（R-8）未到达。5. 物理拔插断连/重连（R-9）未执行。6. R-10 真机会话级硬禁区未端到端复验。7. 能力快照在线口径（本地桥 vs `connected_devices=0`）未对齐。8. 打包态 `app.asar.unpacked` 产物可执行性以打包态证据为准。

## 复现

- 开发态：前置启动 `server/ops-dbg.exe serve`（`OPS_DEV=1`、`OPS_AGENT_WORKBENCH_FEATURES=device_connector`、`OPS_DESKTOP_PLATFORM_ENABLED=1`、本地超管口令经 `OPS_SYSTEM_ADMIN_PASSWORD`/`OPS_RT_ADMIN_PASSWORD` 注入）与 Vite :5173；`cd renderer; $env:OPS_RT_ADMIN_PASSWORD='<口令>'; node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-electron.cjs`（R-3/R-8 可分别跑 `rt-r3.cjs`/`rt-r8.cjs`）。
- 打包态：`OPS_API_BASE=http://localhost:8080` 重建 `pnpm package`；启动时 `OPS_DESKTOP_ALLOW_LOCAL_API=1`、`OPS_DESKTOP_DEV_URL=http://localhost:8080`；脚本见 `packaged/rt-packaged.cjs`、`packaged/rt-soak.cjs`。
