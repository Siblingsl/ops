# DEV-DC06 · R-9 人工验收清单一页版（最后执行）

> 自动部分（`adb reconnect` 断连自愈）已于 2026-12-18 真机通过，见 `evidence/r9-adb-reconnect/`（开发态）与
> `evidence/r9-adb-reconnect-packaged/`（打包态）。本清单只列 **adb/脚本无法驱动** 的三项：物理拔插、撤销 USB 调试授权、iOS 信任态。
> 全程禁止 `adb kill-server`（会打断外部 CTS 的 18098/18099 phonebeam）；只清理命令行含 `OPS\desktop\node_modules\phonebeam`
> 或 `app.asar.unpacked` 的进程。

## 0. 前置（每次开始前）

```powershell
# 1) 服务与前端在跑（打包态验收则只需 API）
Get-NetTCPConnection -LocalPort 5440,8080,5173 -State Listen | Select-Object LocalPort,OwningProcess
# 2) 基线进程（OPS 派生 vs 外部 CTS 分开记）
Get-CimInstance Win32_Process -Filter "Name='phonebeam.exe'" |
  Select-Object ProcessId,CommandLine | Format-List
# 3) 设备基线
& "F:\environment\ToolEnvironment\adb\platform-tools-latest-windows\platform-tools\adb.exe" devices -l
```

记录：OPS 派生 phonebeam 数量 `n0`、`adb devices` 中 Android 的 state、DB `agent_device.online/state`。

## 1. Android 物理拔线 20s 后重插

| 步 | 人工动作 | 预期 UI | 预期进程/DB | 回填证据 |
|---|---|---|---|---|
| A1 | 设备工作台打开 Android 投屏，确认画面在动、状态条「实时」 | 画面出帧，控制条可用 | OPS 派生 phonebeam = `n0` | 截图 `A1-live.png` |
| A2 | **直接拔出 USB 线**，静置 20s（不点任何按钮） | 设备坞占位「连接已断开，正在重连…」或「连接已断开」；控制条禁用 | `adb devices` 无该 serial；OPS 派生进程退出或断流；服务端下次 sync 后 `agent_device.online=false`、state=offline（行保留） | 截图 `A2-unplug-20s.png`；`adb devices` 输出落 `A2-adb.txt` |
| A3 | **重插 USB 并解锁手机**（如有「允许 USB 调试」弹窗，点允许） | 自愈成功则 1–3s 内回「实时」且画面恢复；未自愈则点坞内「重连画面」 | 进程回到 `n0`，无堆积；`online=true`、state=device | 截图 `A3-replug.png`；`A3-adb.txt`；`Get-CimInstance` 输出 `A3-procs.txt` |

- **通过判据**：A2 出现明确断连提示；A3 无需重启 App 即可恢复画面；OPS 派生 phonebeam 不堆积（`n0 → n0`）。
- 若 A3 停在「连接已断开」且点「重连画面」也无效 → 记失败并保留 `desktop` 主进程日志（`%TEMP%` 下 ops profile 目录）。

## 2. Android 撤销 USB 调试授权（unauthorized）

| 步 | 人工动作 | 预期 UI | 预期进程/DB | 回填证据 |
|---|---|---|---|---|
| B1 | 手机「设置 → 系统 → 开发者选项 → **撤销 USB 调试授权**」，再拔插一次线 | 设备坞/设备页状态变「未授权」，画面断开，控制条禁用；**不自动重连**（不无限重试） | `adb devices` state=`unauthorized`；sync 后 `agent_device.online=false`、state=unauthorized；AI 侧新命令回执 `device_unauthorized` | 截图 `B1-unauthorized.png`；`B1-adb.txt` |
| B2 | 手机上「允许 USB 调试」弹窗点**允许**，必要时拔插一次 | 状态恢复 device；手动重连后画面恢复 | `online=true`、state=device；进程不堆积 | 截图 `B2-reauthorized.png`；`B2-adb.txt` |

- **通过判据**：B1 如实显示未授权且不进入无限重连；B2 授权后能恢复。
- 注意：B1 会清掉本机授权，请在做完 R-6/R-7/R-8 之后再执行，避免打断别的用例。

## 3. iPhone 锁屏 / 取消信任（unpaired）

| 步 | 人工动作 | 预期 UI | 预期进程/DB | 回填证据 |
|---|---|---|---|---|
| C1 | iOS 投屏中按**电源键锁屏**（保持 USB 连接） | 画面停在锁屏/或黑屏但会话仍在；控制条仍可点（锁屏态输入无效果属正常） | `adb` 不适用；health 仍 200 或 frames 停增 | 截图 `C1-locked.png` |
| C2 | 解锁手机 | 画面恢复实时 | frames 继续增长 | 截图 `C2-unlocked.png` |
| C3 | 「设置 → 通用 → VPN 与设备管理 → **取消信任此电脑**」（或拔线后重插时在弹窗选「不信任」） | 设备坞/设备页显示「未信任」，画面/WS 断开，控制条禁用；**不自动重连** | Windows PnP 无 Apple 设备；sync 后 `online=false`、state=unpaired | 截图 `C3-untrusted.png`；`Get-PnpDevice -PresentOnly | ? FriendlyName -match 'Apple'` 输出 `C3-pnp.txt` |
| C4 | 手机上「信任此电脑」→ 输入锁屏密码 → 同意 | 状态恢复 device；手动「重连画面」后恢复实时 | `online=true`；OPS 派生 phonebeam 不堆积 | 截图 `C4-trusted.png` |

- **通过判据**：C1/C2 锁屏解锁可恢复；C3 如实进入未信任态且不自动重连；C4 重新信任后可恢复。
- iPhone 没有 adb，设备侧 oracle 只能用镜像帧前后对比（见 R-5 脚本 `dev/rt-r45-ios.cjs` 的 canvas 取帧做法）。

## 4. 回填方式（执行完把证据放这里）

1. 截图与文本按上表命名，放到 `docs/42-evidence/DEV-DC06-RT/evidence/r9-manual/`。
2. 在本文件末尾追加一节 `## 执行记录（YYYY-MM-DD HH:mm）`，逐项写：结果（通过/失败）、耗时、UI 文案原文、`adb devices` 行、进程计数 `n0→n1`。
3. 同步更新 `docs/42-evidence/DEV-DC06-RT/README.md` 的 R-9 行与 `docs/45` §10.6.1 的 R-9 结论；只有 A/B/C 三组全部有证据才可把 R-9 标为完全通过。（**2026-12-18 用户明确确认**：不需要截图或记录，已人工确认没问题 → 验收方式=用户人工实测确认，无归档机器证据是用户明确同意，不视为缺口；见下「执行记录」。）
4. 若任一项失败，保留截图 + `Get-CimInstance Win32_Process` 输出 + 主进程日志，**不要**通过重启 App 掩盖现象后记通过。

## 执行记录

### 2026-12-18（验收方式=用户人工实测确认；用户明确同意不归档截图/命令记录）

- **验收方式**：A/B/C 三项由用户本人在真机上手动执行并确认「全部正常」（2026-12-18 会话反馈）；用户随后**明确表示「不需要截图或记录，已经人工确认没问题了」**——因此本项以**用户人工实测确认**作为验收依据，无归档截图 / adb 输出 / 进程计数 / UI 文案原文是用户明确同意的记录方式，**不是待补缺口**；本文不代填、不伪造任何截图或命令输出（`evidence/r9-manual/` 目录不存在，也不会要求补交）。
- **结论**：A/B/C 三组 **通过（用户人工实测确认）** → R-9 记 **通过**。

| 组 | 对应步骤 | 用户实测反馈现象 | 判定 |
|---|---|---|---|
| A Android 物理拔线 | A1–A3 | 拔线静置 20 秒出现断连；重插并解锁后自动恢复实时画面 | **通过**（用户人工实测确认） |
| B Android 撤销 USB 调试授权 | B1–B2 | 撤销后显示「未授权」、不无限重连；重新允许 USB 调试后恢复投屏 | **通过**（用户人工实测确认） |
| C iPhone 锁屏 / 取消信任 | C1–C4 | 锁屏后解锁恢复；取消信任后显示「未信任」、不自动重连且 Windows 不再识别设备；重新信任后恢复投屏 | **通过**（用户人工实测确认） |

- 记录口径：以上为用户人工实测结论的如实登记（验收方式=用户人工实测确认；用户明确同意不归档机器证据）；机器侧自动部分证据沿用第三轮（开发态）与第四轮（打包态）的 `evidence/r9-adb-reconnect/`、`evidence/r9-adb-reconnect-packaged/`。