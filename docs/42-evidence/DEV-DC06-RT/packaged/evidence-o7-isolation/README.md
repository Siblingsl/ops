# O-7 隔离复验与根因定位（2026-12-18 夜，第五轮）

## 1. 结论（先看这里）

- **O-7「随包 `phonebeam.exe` 启动即退出 `phonebeam exited (4294967295)`」的根因不是编码器竞争、不是随包 0.1.0 可执行体缺陷、也不是 USB 状态**：是**另一个并行会话（session `38460757442483458`）的清理守卫 `guard2.ps1`（PID 27300，21:14:26 启动、3 小时循环）每 1.2s 按进程名 `Name='phonebeam.exe'` 击杀命令行不含 `CTS\phonebeam\target\release\phonebeam.exe` 的进程**。任何名为 `phonebeam.exe` 的进程（含随包 0.1.0、CTS 0.1.2 副本、甚至改名的 `PING.EXE`）都会在 ~0.3–1.5s 内被 `Stop-Process -Force` 杀掉（退出码 -1 → `4294967295`）。更早（20:33:40 起约 70 分钟）还有同会话的 `guard-sidecar.ps1` 按 `ExecutablePath ≠ CTS 原路径` 击杀。
- 本轮同时定位并修复一个**产品侧真实缺陷 D-11**：打包态「高级：覆盖运行时路径（`deviceConnector.exePath`）」对设备列表/会话启动**不生效**——`phonebeam-transport.ts` 的 `resolveExePath()` 原为 `packagedExe() ?? this.runtime.resolveExe(this.overrideExe)`（打包态 `packagedExe()` 永远非空，直接短路覆盖），且 `ipc/device.ts` 里 `new PhoneBeamTransport()` 未传入任何选项（`settings.exePath` 从未接到 transport，只有 `runtimeStatus` 自检读它）。这解释了 21:52 用 `RT_PHONEBEAM_EXE` 写入覆盖后 `r12-mirror` 仍报 `phonebeam exited (4294967295)`（应用仍 spawn 随包 `app.asar.unpacked` 的 `phonebeam.exe`）。
- 修复 D-11 并重打包后（22:04:29 产物，exe SHA-256 `7CE8F1A91F1966D052DBF2E18FC2059C224AF45CA5AACBC2AB2D36AE1322896D`，`app.asar` 2,651,187 B 含 `pickExePath`/`getOverrideExe`）：守卫已不在（21:57:30 仍在，22:07:19 复查已消失，非本任务所杀），**默认路径（不设任何覆盖 exePath，走随包 `app.asar.unpacked` 运行时）**的打包态 R-12 镜像/控制条一次通过（Android `live/streaming` health 200 606×1280 14 键 + home 焦点 oracle 通过；iOS `live/streaming` health 200 1170×2532 13 键 + rotate `device_action_not_supported`），且同一条默认路径把真实模型 R-6→R-7→R-8 连续整段跑通（`ai-default2`，三例全 PASS）；覆盖路径（同哈希改名副本 `phonebeam-ops.exe`）在守卫存续窗口内亦全通过，作为隔离补充证据。

## 2. 守卫证据

- 进程快照（21:57:30）：PID 27300 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\guard2.ps1`，启动 21:14:26；22:07:19 复查已不在，`guard.log` 无 `guard stop` 行（非本任务终止）。
- 脚本指纹：`guard2.ps1` 1,188 B，SHA-256 `BF617DCC8A726094E765191AC4964F4B5C718F84B90BA54B88ED78010306C3C4`（位于另一会话 agent 目录 `...\.sessions\38460757442483458\agents\o_000zTrKqBEG\e2e\guard2.ps1`，只读，未修改、未终止）。
- 脚本核心逻辑：
  ```powershell
  Get-CimInstance Win32_Process -Filter "Name='phonebeam.exe'" |
    Where-Object { $_.CommandLine -and ($_.CommandLine -notlike '*CTS\phonebeam\target\release\phonebeam.exe*') } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  ```
- 守卫日志 `guard.log.txt`（原文件 `C:\Users\User\AppData\Local\Temp\pb-logs\guard.log` 只读拷贝）：`guard start 21:14:27`，随后 5 次击杀均指向 OPS 派生的 `phonebeam.exe`（21:38:09 PID 27488、21:38:34 12540、21:38:58 23260、21:41:43 27784 为 `OPS Desktop-win32-x64\resources\app.asar.unpacked\...\phonebeam.exe`；21:45:18 7812 为开发态 `desktop\node_modules\phonebeam\npm\bin\phonebeam.exe`）。

## 3. 对照实验（21:39–21:57，同一 spawn 方式 + health 探测）

| # | 实验 | 结果 |
|---|---|---|
| 1 | 随包 `phonebeam.exe`（0.1.0，2,931,200 B，SHA-256 `544F6EDB…A5D2`）原名启动 `android --port 0 --serial 6d70…ef --max-size 1280 --bit-rate 8000000 --fps 60` | 约 159ms 退出，exit `4294967295`，无 stdout（未及打出 ready 即被杀） |
| 2 | 同一文件**同哈希复制改名** `phonebeam-ops.exe` 后以完全相同参数启动 | 存活 streaming：ready ~872ms，health 200 |
| 3 | CTS 0.1.2 release exe 复制到其他目录并命名 `phonebeam.exe` 启动 | 约 326ms 退出（同样被击杀）→ 排除 0.1.0 二进制自身缺陷 |
| 4 | 把 `C:\Windows\System32\PING.EXE` 复制命名 `phonebeam.exe` 运行 | 3s 内被杀死（`pb-notnamed.exe` 存活）→ 证明**按进程名**击杀，与设备/USB/编码器无关 |
| 5 | CTS release 原路径 exe 启动 | 存活（命令行命中白名单） |

同哈希改名副本（保留）：`C:\Users\User\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\ops-rt-runtime\phonebeam-ops.exe`（SHA-256 `544F6EDB2C34818E27B5E32547B8CA0920661BFB52319FBF6DD0B7A8B96FA5D2`，与随包 exe 字节一致）。

## 4. D-11 定位、修复与回归

- 取证：`../evidence-r12-iso/r12-mirror/r12-mirror.json`（21:52 运行）：`settings.settings.exePath` 已回显 `…\phonebeam-ops.exe`、`runtime_override_exe` 已记录，android 仍 `device_start_failed: phonebeam exited (4294967295)` → 覆盖值被写入但未用于 spawn。
- 代码：`desktop/src/device-connector/phonebeam-transport.ts` `resolveExePath()` = `packagedExe() ?? this.runtime.resolveExe(this.overrideExe)`（违反 docs/45 §7.2「高级覆盖 `exePath` 排最前」）；`desktop/src/ipc/device.ts` `createDeviceConnectorRuntime()` 中 `new PhoneBeamTransport()` 未传 options。
- 修复：`PhoneBeamTransportOptions` 新增 `getOverrideExe?: () => string | undefined`（每次调用实时读取，优先于构造期 `overrideExe`）；新增导出纯函数 `pickExePath({ overrideExe, packaged, resolveExe })`（覆盖 → 打包态随包 exe → 适配器 `resolveExe()`）；`resolveExePath()` 改走 `pickExePath`；`ipc/device.ts` 创建 transport 时传 `getOverrideExe: () => settingsStore.getSettings().exePath || undefined`。
- 单测：`desktop/test/device-connector-transport.test.cjs` 新增 2 条（`D-11 pickExePath` 优先级、`D-11 getOverrideExe` 实时读取）；`desktop` `pnpm build` + `node --test test/device-connector-{manager,session,transport}.test.cjs` **56 pass / 0 fail**（原 54 + 2）。
- 重打包：`$env:OPS_API_BASE='http://localhost:8080'; cd desktop; pnpm package` → 22:04:29，`desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe` 246,588,416 B SHA-256 `7CE8F1A91F1966D052DBF2E18FC2059C224AF45CA5AACBC2AB2D36AE1322896D`；`resources/app.asar` 2,651,187 B SHA-256 `7B0FDCB8EE81332F5833ABCE304633558D88257A53AE731908FFE5F8B1E5B63D`（含 `pickExePath` / `getOverrideExe`）；`app.asar.unpacked/.../phonebeam.exe` 哈希不变（`544F6EDB…A5D2`）。

## 5. 复验结果（均用修复后的新打包产物）

| 用例 | 运行时路径 | 结果 | 证据 |
|---|---|---|---|
| R-12 镜像/控制条 | **默认随包**（无覆盖，`exePath=''`） | **通过** Android+iOS：discovery 两机 `device/usb`；Android `live/streaming` health 200 606×1280、14 键、home 焦点 Settings→Launcher；iOS `live/streaming` health 200 1170×2532、13 键、rotate `device_action_not_supported` | `../evidence-r12-r5/r12-mirror-default/` |
| R-12 镜像/控制条 | 高级覆盖（同哈希改名副本 `phonebeam-ops.exe`） | **通过**（Android+iOS 同上） | `../evidence-r12-r5/r12-mirror/` |
| R-6 Android AI 闭环 | **默认随包**（22:2x 守卫消失后整段 R6→R7→R8 连续跑） | **PASS**：真实模型 observe 读图 → 单张 tap 卡 → 确认 → `succeeded` → adb 焦点 `SettingsHomepageActivity→SubSettings`、截屏哈希变化 → 追问复述「WLAN 和互联网」页 | `../evidence-r12-r5/ai-default2/r6-android-ai/`、`../evidence-r12-r5/ai-default2/rt-r678-packaged.json`；覆盖路径补充 `../evidence-r12-r5/ai/r6-android-ai/` |
| R-7 iOS AI 闭环 | **默认随包**（同上） | **PASS**：真实模型 observe → 单张 tap 卡 → 确认 → `succeeded` → 画面由负一屏小组件进入「屏幕使用时间」页 → 追问确认画面变化 | `../evidence-r12-r5/ai-default2/r7-ios-ai/`；覆盖路径补充 `../evidence-r12-r5/ai-r78/r7-ios-ai/` |
| R-8 人工接管/取消卡 | **默认随包**（同上） | **PASS**：取消卡（UI 已取消/DB rejected/命令 0）；待确认时人工接管正常点击不被遮挡、`human_owned`、租约 `revoked`、卡片即时取消、命令 0 | `../evidence-r12-r5/ai-default2/r8-handoff-model/`；覆盖路径补充 `../evidence-r12-r5/ai-r78/r8-handoff-model/` |

**脚本侧两处 harness 修正（非产品缺陷）**：
1. `rt-r678-ai.cjs`：连续跑 R6→R7→R8 时，上一项的活动租约不撤销，下一项在设备选择器提交会因服务端 §4.4「同一用户仅一个活动 act 租约 / 同一设备仅一个活动租约」被 409 `device_foreground_busy` 拒绝（表现为 `grant=null`）。新增 `revokeAllActiveGrants(page)`，在 `prepare()` 与每项（R6、R7）结束后撤销活动租约后再跑下一项。首跑（`../evidence-r12-r5/ai`）R7/R8 即因此失败，修正后重跑（`../evidence-r12-r5/ai-r78`）R7/R8 PASS。
2. `rt-r678-ai.cjs` / `rt-r12-mirror.cjs`：新增 `RT_PHONEBEAM_EXE` 走「高级覆盖 exePath」、`RT_EVID_OUT` 指定输出子目录，并把清理范围扩到 `phonebeam-ops.exe`/`ops-rt-runtime` 命令行（仅清 OPS 派生进程，不动外部 CTS）。