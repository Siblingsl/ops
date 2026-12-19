# 证据等义脱敏校验说明（sanitization-check）

- 执行日期：2026-12-18
- 扫描范围：`docs/42-evidence/` 全部文件
- 任务性质：纯文件处理（文本等义脱敏替换 + 只读扫描校验）；未连接真机、未启动应用、未运行测试套件、未执行 `git add` / `git commit`。
- 口径来源：`docs/42-evidence/DEV-DC06-RT/dev/rt-common.cjs` 的 `maskShort` / `sanitizeText`（§10.8 脱敏口径）。

## 1. 脱敏规则口径

| 标识类型 | 原值形态 | 遮罩规则 | 替换示例 |
| --- | --- | --- | --- |
| iOS UDID（8-16 位十六进制长标识） | 完整 UDID、旧规则只遮前 8 位留下的半遮罩形态、尾部 16 位十六进制片段 | 前 4 位 + `…` + 后 4 位 | `0000…801E` |
| 8 位十六进制 adb serial | 8 位十六进制 Android 设备序列号 | 前 4 位 + `…` + 后 2 位 | `6d70…ef` |
| 长令牌（平台 `xsec_token`，44 字符 base64url） | 明文会话/安全令牌 | 按长标识口径：前 4 位 + `…` + 后 4 位 | `YBbi…jgA` |

除上述标识/令牌外，证据中的业务记录 ID（作品 ID、消息/会话/grant ID、DB 行 ID、noteId）、二进制 SHA-256 哈希、审批哈希、时间戳、状态与结论均属证据内容，**未做遮罩或改动**。

## 2. 清洗前命中基线（全量证据目录，含受保护 README）

| 类别 | 命中文件数 | 命中次数 | 备注 |
| --- | --- | --- | --- |
| iOS UDID 完整值（8-16 位十六进制） | 1 | 1 | 位于 `r7-ios-ai.json` |
| iOS UDID 旧规则遮罩残留（前 8 位被遮、尾部 16 位十六进制外露） | 34 | 410 | 含受保护 README 1 处 |
| iOS UDID 尾部 16 位十六进制片段 | 34 | 411 | 全部包含在上两项之内（完整值 1 + 旧遮罩 410） |
| Android adb serial（8 位十六进制） | 1 | 1 | 位于受保护 README，延后处理 |
| 平台 xsec_token 明文（44 字符 base64url） | 5 | 12 | 位于 `RC-05/` 5 个文件 |

文件盘点：文本类文件 389 个（其中 4 个空文件跳过、2 个 UTF-8 BOM 文件保留 BOM）；二进制/媒体文件 343 个（PNG 339、MP4 3、JPG 1）。

## 3. 清洗动作与修改文件清单

本次实际执行等义替换 **422 处**（UDID 旧遮罩 409 + UDID 完整值 1 + xsec_token 12），共修改 **38 个文件**。Android serial 残留仅存在于受保护 README，本次未改动（见第 6 节）。

### 3.1 UDID 脱敏文件（33 个）

| # | 绝对路径 | 替换次数（旧遮罩 / 完整值） |
| --- | --- | --- |
| 1 | `F:\code\project\OPS\docs\42-evidence\DEV-DC00\01-device-list.json` | 1 / 0 |
| 2 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06\01-device-list.json` | 1 / 0 |
| 3 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\dev\README.md` | 2 / 0 |
| 4 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\logs\diag-embed.log` | 1 / 0 |
| 5 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\logs\diag-r8.log` | 3 / 0 |
| 6 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\logs\rt-report-r1.json` | 3 / 0 |
| 7 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\logs\rt-report-r4.json` | 1 / 0 |
| 8 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\logs\rt-report-r5.json` | 1 / 0 |
| 9 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\model-r678\rt-r678-dev.json` | 1 / 0 |
| 10 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\model-r678\r6-android-ai\r6-android-ai.json` | 1 / 0 |
| 11 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\model-r678\r7-ios-ai\r7-ios-ai.json` | 4 / 1 |
| 12 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\model-r678\r8-handoff-model\r8-handoff-model.json` | 1 / 0 |
| 13 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r1-discovery\r1-device-discovery.json` | 3 / 0 |
| 14 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r4-ios-mirror\r4-ios-mirror.json` | 3 / 0 |
| 15 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r45-ios\r45-ios-packaged.json` | 5 / 0 |
| 16 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r45-ios\text-oracle\text-oracle.json` | 1 / 0 |
| 17 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r5-ios-control\r5-ios-control.json` | 2 / 0 |
| 18 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r8-handoff\r8-handoff.json` | 1 / 0 |
| 19 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r9-adb-reconnect\r9-adb-reconnect.json` | 60 / 0 |
| 20 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r9-adb-reconnect-packaged\r9-adb-reconnect.json` | 98 / 0 |
| 21 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r9-adb-reconnect-packaged\r9-run2-pass.json` | 96 / 0 |
| 22 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence\r9-adb-reconnect-packaged\r9-run3.json` | 98 / 0 |
| 23 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence-before-fix\logs\diag-embed.log` | 1 / 0 |
| 24 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence-before-fix\logs\rt-report-final.json` | 3 / 0 |
| 25 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence-before-fix\logs\rt-report-r1.json` | 1 / 0 |
| 26 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence-before-fix\logs\rt-report-r4.json` | 1 / 0 |
| 27 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence-before-fix\logs\rt-report-r5.json` | 1 / 0 |
| 28 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence-before-fix\r1-discovery\r1-device-discovery.json` | 1 / 0 |
| 29 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence-before-fix\r4-ios-mirror\r4-ios-mirror.json` | 2 / 0 |
| 30 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\evidence-before-fix\r5-ios-control\r5-ios-control.json` | 1 / 0 |
| 31 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\packaged\evidence-r12\r12-mirror\r12-mirror.json` | 4 / 0 |
| 32 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\packaged\evidence-r12-run2\r12-mirror-after-runtime-fail.json` | 3 / 0 |
| 33 | `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\packaged\evidence-r12-run2\rt-r678-packaged.json` | 4 / 0 |

### 3.2 xsec_token 脱敏文件（5 个）

| # | 绝对路径 | 替换次数 |
| --- | --- | --- |
| 1 | `F:\code\project\OPS\docs\42-evidence\RC-05\06-published.json` | 1 |
| 2 | `F:\code\project\OPS\docs\42-evidence\RC-05\08-task-submitted.json` | 1 |
| 3 | `F:\code\project\OPS\docs\42-evidence\RC-05\09-publish-state-submitted.json` | 3 |
| 4 | `F:\code\project\OPS\docs\42-evidence\RC-05\10-work-published.json` | 1 |
| 5 | `F:\code\project\OPS\docs\42-evidence\RC-05\11-final-state.json` | 6 |

## 4. 清洗后复扫命令与结果

### 4.1 复扫命令（PowerShell，只读）

```powershell
$root = 'F:\code\project\OPS\docs\42-evidence'
$textExt = @('.md','.json','.log','.txt','.jsonl','.cjs','.ps1','.csv','.html')
# $needles 为第 2 节基线列出的 5 类脱敏前残留原值（UDID 完整值 / UDID 半遮罩 /
# UDID 尾部片段 / Android serial / xsec_token 明文）；原值不写入本说明，按基线表对照取数。
Get-ChildItem -LiteralPath $root -Recurse -File |
  Where-Object { $textExt -contains $_.Extension } |
  ForEach-Object {
    $c = Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8
    if ($null -eq $c) { return }
    foreach ($n in $needles) {
      $cnt = ([regex]::Matches($c, [regex]::Escape($n))).Count
      if ($cnt -gt 0) { "{0}  {1} x{2}" -f $_.FullName, $n, $cnt }
    }
  }
```

### 4.2 复扫结果

| 类别 | 其余证据文件命中 | 受保护 README（延后） |
| --- | --- | --- |
| UDID 完整值 | 0 | 0 |
| UDID 旧遮罩 | 0 | 1 |
| UDID 尾部片段 | 0 | 1（包含于上一项） |
| Android adb serial（8 位十六进制） | 0 | 1 |
| xsec_token 明文 | 0 | 0 |

大小写不敏感的碎片兜底扫描（UDID 前后段十六进制片段、Android serial、令牌前缀）：除受保护 README 的 3 处延后残留外，其余文件中仅出现遮罩后的令牌前缀 `YBbi`（即 `YBbi…jgA` 的前 4 位），不属于明文残留。

### 4.3 结构与编码校验

- 本次改动的 34 个 JSON 文件全部通过 `ConvertFrom-Json` 解析，无结构损坏。
- 日志文件原有 CRLF 行尾保留；2 个 UTF-8 BOM 文件的 BOM 保留；4 个空文件未写入。
- `git diff --name-only` 列出 38 个被修改文件，与第 3 节清单一致；逐行 diff 复核仅目标标识/令牌值发生替换，noteId、时间戳、状态、结论、哈希等证据数值未变。

## 5. 二进制 / 图片 / 视频扫描结果

- 扫描对象：343 个非文本文件（PNG 339、MP4 3、JPG 1）。
- 扫描方式：按字节读取，ISO-8859-1 解码后检索第 2 节基线列出的全部敏感串（UDID 前后段片段、Android serial、令牌前缀）。
- 结果：**含敏感串的二进制/媒体文件数为 0**。
- 全部 PNG / JPG / MP4 文件未做任何字节写入，图片像素与视频内容未改动。

## 6. 受保护文件与延后项

- `F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\README.md` 按任务要求**未修改**，交由主流程后续统一改写。其中延后残留：UDID 旧遮罩 1 处、Android adb serial 1 处（尾部片段 1 处包含于前者）。
- 未跟踪文件 `需求.txt` 未读取、未修改。
- 工作树中既有的其他未跟踪产物（`dev/rt-r5-ios-back-probe.cjs`、`evidence/r5-back-probe/`）本次仅做只读扫描，未写入。
- **2026-12-19 主流程补记（第七轮收口）**：上述 README 两处延后残留已清除（UDID 残片 → `0000…801E`，adb serial → `<android-serial，脱敏 6d70…ef>`），`docs/45` 中同源残片（旧 UDID 片段 2 处、`--serial` 实值 1 处、设计示例中的真实 serial/UDID 前缀 3 处 → 占位符）同步清除；探索脚本 `dev/rt-r5-ios-back-probe.cjs` 与 `evidence/r5-back-probe/` 已删除。全仓文本复扫（不含 `需求.txt` 与 `.git`）对完整 UDID / 旧遮罩片段 / 8 位 serial 命中为 0。
- **2026-12-19 补验新增证据（R-6/R-7/R-8 新产物 PASS）扫描**：新增 `packaged/evidence-r12-r7/`（15 个文件：`rt-r678-packaged.json`、`env/*.json`、`r6-android-ai/`、`r7-ios-ai/`、`r8-handoff-model/` 的 JSON 与 PNG）与更新的 `evidence/env/model-selftest.json`，均为 `rt-common.cjs` 的 `writeEvid`/`sanitize` 自动脱敏落盘；按第 2 节基线复查（完整 UDID 前后段、旧遮罩片段、8 位 adb serial、管理口令、Bearer 令牌）文本命中 0，证据 JSON 中设备标识为 `0000…801E` / `ONEPLUS A6000` / `55fd3d64` 等脱敏形态，图片为设备截屏（不含凭据）。

## 7. 复核后保留、未遮罩的内容说明

- 业务 UUID / 记录 ID（作品、消息、会话、grant、DB 行、noteId 等）：属证据业务数据，保留原样。
- 二进制 SHA-256 哈希、审批哈希（`approval_hash` 等）：完整性证据，保留原样。
- 凭证占位符（`***redacted***`、`<口令>`、`<本地超管口令>`、环境变量引用、`x@example.invalid`、`viewer@example.com`）：非明文密钥，未改。
- 通用临时路径 `C:\Users\User\...`：为 Windows 默认通用配置目录名，非个人账号标识；本次未遮罩，留待主流程评估是否需要进一步脱敏。

## 8. 声明

本次工作仅做等义脱敏文本替换与只读扫描校验：**未改动任何证据数值、结论、时间戳与图片/视频内容，未伪造或补造证据，未跳过或放宽既有校验**。除第 3 节列出的 38 个文件与本说明文件外，未写入其他证据文件；未执行 `git add` / `git commit`。
