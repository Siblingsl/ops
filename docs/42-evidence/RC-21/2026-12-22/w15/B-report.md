# W15-B：F-05 Dependabot fixed 47/46 差 1 根因复核与文档修正报告

- 日期：2026-12-22（Asia/Shanghai）｜方向：W15-B（F-05 依赖安全计数复核）
- 基线：`main` HEAD `953628a6`；工作树既有未提交改动（`.gitignore`、`AGENTS.md`、两处 `server/internal/app/*_test.go`、`server/test-results/` 等）本轮未读取其内容、未回退、未覆盖。
- 依据文档：`docs/28-依赖安全整改清单.md` §7.1/§7.4/§8.1/§8.4/§8.6/§8.7；`docs/42-evidence/RC-21/2026-12-22/w14/D-report.md` §1、§3.2、F-05 节。
- 边界：未执行 `git add/commit/push/checkout/stash/reset`；未改 `desktop/package.json` / 锁文件 / plist；未触真实账号、平台、凭证、证书、正式环境；未改 `docs/08`、`docs/46`、`docs/acceptance/route-permissions.json`、受保护测试、`.gitignore`、`AGENTS.md`、`需求.txt`、`debug.log`。

## 1. 根因结论

**差 1 不是重复计数、不是分页漏项、也不是未关闭的 open 告警。** 12-21 快照计入的告警 **#48**（glob moderate，实例 `glob 7.2.3`，修复 ≥14.0.6，登记见 `docs/28` §7.1）其 advisory 已被 GitHub 撤回：`GET /repos/Siblingsl/ops/dependabot/alerts/48` 返回 **HTTP 410**（`Alert number 48 has been withdrawn`），不再计入 `state=fixed`。

2026-12-22 远端实况（gh 2.102.0，账号 Siblingsl，repo scope；默认分支 `main`；只读）：

| state | 计数 |
| --- | --- |
| open | 0 |
| fixed | 46 |
| dismissed | 0 |
| auto_dismissed | 0 |
| 无过滤合计 | 46 |

fixed 46 按包分组：tar 23、markdown-it 4、react-router 4、cross-spawn 3、minimatch 3、electron 2、glob 2、vite 2、ws 2、chi 1；ecosystem `go`=1 / `npm`=45；manifest 分布：`desktop/package.json` 2、`desktop/pnpm-lock.yaml` 33、`desktop/renderer-src/pnpm-lock.yaml` 5、`server/go.mod` 1、`web/pnpm-lock.yaml` 5（后两个为 D-224 前历史 manifest 上的历史告警记录）。

## 2. 两个数字的来源、时间与口径核查

### 2.1 数字 47 的来源

| 出处 | 时间/口径 | 记录内容 |
| --- | --- | --- |
| `docs/28` §7.4（P6 关闭判定） | 2026-12-08 快照 | `state=open`=0；`state=fixed` 累计 47 条（含 11-09 的 7 条与本次 28 条） |
| `docs/28` §8.1（F-05 基线复核） | 2026-12-21 快照 | `state=open`=0、`state=fixed`=47、`state=auto_dismissed`=0；分组 tar x23、markdown-it x4、react-router x4、cross-spawn x3、glob x3、minimatch x3、electron x2、vite x2、ws x2、chi x1 |
| `docs/28` §8.6（W7 复核块） | 2026-12-21 快照引用 | `state=fixed`=47；本地 audit 三条与 Dependabot open 对照表中亦记 `fixed=47` |

### 2.2 数字 46 的来源

| 出处 | 时间/口径 | 记录内容 |
| --- | --- | --- |
| `docs/28` §8.7.2（W8 复核） | 2026-12-22 远端只读复核 | `state=open`=0、`state=fixed`=46；原文把差额推测为「registry 新 advisory 可能尚未同步/告警中」（本轮已证伪，见 §1） |
| `w14/D-report.md` §1、§3.2、F-05 节 | 2026-12-22 复核 | open=0、fixed=46；差 1 当时未追查，留待 F-05 处置 |
| 本轮 API 直读 | 2026-12-22 17:33–17:34（CST） | open=0、fixed=46、dismissed=0、auto_dismissed=0、合计 46（证据 §4） |

### 2.3 口径逐项排查

1. **重复告警计数**：同一 GHSA 落在两个 manifest（`web/pnpm-lock.yaml` 与 `desktop/renderer-src/pnpm-lock.yaml`，如 react-router 4 条、markdown-it 4 条）属历史双端记录，当前 46 条保留两份实例，未被并计；47 快照分组同样按实例计数。**未发现把一条告警重复计两次的情况。**
2. **API 分页**：端点分页走 Link cursor（不支持 `page` 参数；`page=1` 会返回 HTTP 400）。`per_page=100` 单页返回 46 条（46 ≤ 100），无 `rel="next"`，不存在分页截断漏项。
3. **状态口径**：open / fixed / dismissed / auto_dismissed 四态分别查询；dismissed=0、auto_dismissed=0。不存在「fixed 里混入 dismissed」或「open 被算进 fixed」。
4. **仓库 / 分支**：仓库 `Siblingsl/ops`，默认分支 `main`（`gh api repos/Siblingsl/ops --jq .default_branch`）；未跨仓库统计。
5. **撤回告警编号缺口探测**：fixed 集合编号 1–51 内缺 #3、#4、#7、#14、#48，逐个直读均返回 HTTP 410 withdrawn。#3/#4/#7/#14 在 12-21 的 47 快照分组中已不存在（§8.1 分组不含 @tiptap/core 等），即早于本次 47→46 读数已退出 fixed，**不构成差额**；唯一在 12-21 计入、12-22 退出 fixed 的 P6 批次告警为 **#48**。
6. **不可得信息**：410 响应不返回 advisory 明细（GHSA/CVE），本轮未臆造 #48 的 GHSA 编号；#48 的包/实例/修复版本以 §7.1 登记为准（glob moderate，7.2.3 → ≥14.0.6）。撤回的精确时间戳 API 未给出，只能定位在 12-21（47）与 12-22（46）两次读数之间。

## 3. 文档修改（`docs/28`，最小改动）

文件绝对路径：`F:\code\project\OPS\docs\28-依赖安全整改清单.md`

改动统计：1 file changed，**38 insertions(+), 3 deletions(-)**（`git diff --stat`）。未新增/删除依赖、未改锁文件与 workflow。

| # | 位置 | 修改内容 |
| --- | --- | --- |
| 1 | §8.1 结论段后 | 追加「口径复核」引注：47 为 12-21 快照；12-22 实况 open=0/fixed=46/dismissed=0/auto_dismissed=0；差额为 #48 advisory 撤回（HTTP 410）；47 非重复计数、单页无分页漏项；指向 §8.8 |
| 2 | §8.6 W7 复核命令注释 | `# 47` 补注「12-21 快照；12-22 复核 fixed=46，见 §8.8」 |
| 3 | §8.6 对照表第 1 行 Dependabot 列 | `0（open=0 / fixed=47）` 补注 12-21 快照口径与 12-22 复核 46（见 §8.8） |
| 4 | §8.7.2 远端复核条 | 删去「registry 新 advisory 可能尚未同步/告警中」的推测；改为已证根因：#48 advisory 撤回（HTTP 410）退出 fixed，非 registry 同步延迟；指向 §8.8 |
| 5 | 文末新增 §8.8 | W15-B 复核记录：根因结论、命令与口径、证据文件清单、本地 audit/govulncheck 复跑结果、剩余 owner 项与历史 manifest 注记 |

历史变更记录（§6 2026-12-21 行）与 §7.4 的 47 快照属当时事实登记，未回写改写；口径差异由 §8.1 引注与 §8.8 统一说明。

## 4. 证据文件（`docs/42-evidence/RC-21/2026-12-22/w15/`）

绝对路径前缀：`F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-22\w15\`

| 文件 | 用途 |
| --- | --- |
| `w15_b_dependabot_check.ps1` | 只读复核脚本：四态计数、fixed 按包/ecosystem 分组、编号缺口 410 探测；不读取/不打印 token |
| `check-run.log` | 脚本本次实跑输出（open=0 / fixed=46 / dismissed=0 / auto_dismissed=0；分组与 410 明细） |
| `dependabot-fixed.tsv` | 46 条 fixed 告警明细（编号/ecosystem/包/manifest/等级/fixed_at/GHSA） |
| `dependabot-fixed-raw.json` | 46 条 fixed 告警原始 JSON 数组 |
| `withdrawn-alerts.log` | #3/#4/#7/#14/#48 的 HTTP 410 响应原文 |
| `renderer-audit.log` | renderer `pnpm audit` 复跑日志 |
| `desktop-audit.log` | desktop `pnpm audit` 复跑日志 |
| `govulncheck.log` | govulncheck 复跑日志 |

### 4.1 关键命令与输出（2026-12-22 17:32–17:34 CST）

```text
gh api "repos/Siblingsl/ops/dependabot/alerts?state=open&per_page=100"      --jq 'length'  # 0
gh api "repos/Siblingsl/ops/dependabot/alerts?state=fixed&per_page=100"     --jq 'length'  # 46
gh api "repos/Siblingsl/ops/dependabot/alerts?state=dismissed&per_page=100" --jq 'length'  # 0
gh api "repos/Siblingsl/ops/dependabot/alerts?state=auto_dismissed&per_page=100" --jq 'length' # 0
gh api "repos/Siblingsl/ops/dependabot/alerts?per_page=100" --jq 'length'                  # 46

gh api "repos/Siblingsl/ops/dependabot/alerts/48"
# HTTP 410: {"message":"Alert number 48 has been withdrawn", ... "status":"410"}
```

## 5. 本地安全检查复跑结果（只读；未改任何依赖/锁文件/workflow）

| 检查 | 命令（工作目录） | 结果 | 日志 |
| --- | --- | --- | --- |
| renderer registry 审计 | `pnpm audit --registry=https://registry.npmjs.org`（`renderer/`） | **`No known vulnerabilities found`**，exit 0；与 §8.7.2 vite 6.4.6 / semver 6.3.2 两条修复记录一致 | `renderer-audit.log` |
| desktop registry 审计 | `pnpm audit --registry=https://registry.npmjs.org`（`desktop/`） | **1 high**：`plist 3.1.1`，GHSA-rwwr-mcmf-whxp，路径 `.>@electron-forge/cli>@electron-forge/core>@electron/packager>plist`，修复 ≥5.0.1；exit 1 | `desktop-audit.log` |
| Go 模块漏洞扫描 | `GOTOOLCHAIN=go1.26.12 govulncheck ./...`（`server/`；govulncheck@v1.11.0，DB updated 2026-12-16 21:59:06 UTC） | **`No vulnerabilities found.`**，exit 0；与 §8.7.1 清零记录一致 | `govulncheck.log` |

口径注记：
- desktop 这条 plist 即 §8.7.2 登记的新增高危；`3.x` 分支无安全 patch，只能跨 major override（≥5.0.1，可用 5.2.2 / 6.0.1）或等 Forge/packager 上游携带修复版本。**处置属 owner 决策，本轮未擅改 `desktop/package.json` override、未重生锁文件。**
- 本机 vuln DB 停留在 2026-12-16，未取到更新库；govulncheck 结论以该 DB 为准。
- W8 §8.7.3 记录的全量 `go test`、renderer/desktop 单测与 typecheck、G-02 本轮未重复执行（不在 F-05 计数复核范围）；相关结论沿用 W8/W14 既有记录。

## 6. 剩余项（owner 决策，本轮未动）

1. **desktop `plist` 1 high**：跨 major override 到 ≥5.0.1 并补 macOS/Windows 打包冒烟，或等 `@electron-forge/cli` / `@electron/packager` 上游升级携带修复版本；未授权前不落地。
2. **CI 审计闸门缺口**（§8.4）：无 `pnpm audit` / `govulncheck` 步骤；server job 缺独立 `go vet`/`go build ./...`。本轮未改 `.github/workflows`。
3. **历史 manifest 告警**：`web/`、`desktop/renderer-src/` 上的 Dependabot 记录是 D-224 删除 `web/` 前的历史快照，不代表当前重扫结果；下次 Dependabot 重扫时核对。
4. **#48 明细不可考**：advisory 已撤回，API 不返回 GHSA/CVE；如需归档完整 CVE 编号，须查 GitHub Security Advisories 历史或本地 P6 当时抓取记录（本轮未在入库证据中找到 #48 的 GHSA 登记）。

## 7. 未验证项与边界声明

- 未跑全量桌面 E2E（5287 / 8287 / 8297）、未跑 `-shuffle=on` 两轮、未复核桌面单测；本轮结论仅限 Dependabot 计数口径与本地 audit/govulncheck 三项。
- 未使用真实账号/真实平台/真实模型/正式环境；未读取或写入任何 token；日志不含敏感凭证。
- 工作树既有未提交改动（含 `.gitignore`、`AGENTS.md`、两处测试文件、`server/test-results/` 历史产物）本轮未触碰、未回退；复核期间另观察到 `server/internal/app/device_connector_*.go`、`agent_tools_device.go` 等并行域改动，非本任务产出，同样未读未改。本报告不替代 `docs/08` 任务状态回写。
