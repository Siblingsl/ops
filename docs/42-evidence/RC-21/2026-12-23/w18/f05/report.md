# W18-F05-CI：可本地完成的依赖审计门禁报告

- 日期：2026-12-23
- 工作目录：`F:\code\project\OPS`（HEAD `057d353e`，未执行 `git add/commit/push`）
- 任务：为 CI 补齐 Go `govulncheck` 与 `pnpm audit` 门禁；prod 依赖审计严格阻断 high/critical；desktop 全量审计仅对已显式登记的 dev/工具链遗留 advisory 做精确豁免；plist 上游兼容阻塞如实保留并说明。
- 边界：未改 `package.json` / 锁文件 / `go.mod` / `go.sum`；未改 `docs/28`、`docs/08`、`docs/90`（由 Organizer 回写）；未触碰 `AGENTS.md`、`.gitignore`、`shared/`、`server/` 业务代码、`renderer/`/`desktop/` 源码与既有在制改动。

## 1. 结论摘要

| 门禁 | 命令（CI 与本地同口径） | 本地实跑结果 | 退出码 |
| --- | --- | --- | --- |
| Go govulncheck（server） | `GOTOOLCHAIN=go1.26.12 govulncheck ./...` | `No vulnerabilities found.` | 0 |
| renderer 生产依赖审计 | `node scripts/ci-audit-gate.mjs --workspace renderer --prod` | info/low/moderate/high/critical 全 0（94 prod 依赖，0 advisory） | 0 |
| desktop 生产依赖审计 | `node scripts/ci-audit-gate.mjs --workspace desktop --prod` | 全 0（7 prod 依赖，0 advisory） | 0 |
| desktop 全量审计（allowlist） | `node scripts/ci-audit-gate.mjs --workspace desktop --allow-ghsa GHSA-rwwr-mcmf-whxp` | high=1：`plist 3.1.1`（GHSA-rwwr-mcmf-whxp），标记 `ALLOWED-KNOWN`，无新增阻断级漏洞 | 0 |
| desktop 全量审计（负例：不带 allowlist） | `node scripts/ci-audit-gate.mjs --workspace desktop` | high=1：plist 标记 `BLOCKING`，门禁失败 | 1 |
| stale allowlist（负例） | `node scripts/ci-audit-gate.mjs --workspace renderer --allow-ghsa GHSA-rwwr-mcmf-whxp` | 登记的 GHSA 本次未上报，标记 `STALE`，门禁失败 | 1 |
| 脚本单元测试 | `node --test scripts/ci-audit-gate.test.mjs` | 9 pass / 0 fail | 0 |

- 新增独立 `audit` job 接入 `.github/workflows/ci.yml`；现有 `server` / `desktop` / `desktop-e2e` / `e2e` job 的结构、缓存、路径与步骤未改动。
- plist 3.1.1 高危**仍在**：当前 `@electron/packager 20.3.0` 与 plist ≥5.0.1（5.2.2 / 6.0.1，纯 ESM、无 default 导出）ESM 默认导入不兼容，无法在不升级 Forge 大版本前提下本地消除；已在 allowlist 台账显式登记并标注阻塞原因（详见 §6）。
- **未真实触发 GitHub Actions**：CI job 仅完成 YAML 解析与本地命令等价验证；runner 网络/工具链实跑结果待首次 CI 运行确认（见 §7）。

## 2. 门禁设计（诚实、非假绿）

### 2.1 规则分层

| 层 | 范围 | 阻断阈值 | 豁免口径 |
| --- | --- | --- | --- |
| Go 审计 | `server/` 全部包 | govulncheck 上报任一可达漏洞即非零退出 | 无豁免 |
| renderer prod 审计 | renderer 生产依赖 | high / critical 阻断 | 不应用任何 allowlist |
| desktop prod 审计 | desktop 生产依赖 | high / critical 阻断 | 不应用任何 allowlist |
| desktop 全量审计 | desktop 全部依赖（含 dev/工具链） | high / critical 阻断 | 仅 `KNOWN_ALLOWLIST` 台账内、按 GHSA 精确匹配的已登记遗留项可豁免 |

### 2.2 脚本行为（`scripts/ci-audit-gate.mjs`）

- 调用 `pnpm audit --json --registry=https://registry.npmjs.org`（`--prod` 时追加 `--prod`），解析 `advisories`（对象或数组）与 `metadata.vulnerabilities` 计数。
- 每条 advisory 归一化：`ghsa`（`github_advisory_id`）、`module`、`severity`、`vulnerable`、`findings`（版本 + 路径）、`title`。
- 分类输出：
  - `BLOCKING`：非豁免且 severity ∈ {high, critical} → 失败；
  - `ALLOWED-KNOWN`：命中台账豁免 → 通过，但必须在日志打印遗留原因与文档引用；
  - `INFO（低于阻断阈值）`：info/low/moderate，不阻断；
  - `STALE`：台账登记的 GHSA 本次审计已不再上报（可能已修复）→ 失败，要求从 allowlist 移除，避免白名单长期漂移。
- 失败封闭原则：pnpm 不可用、stdout 为空、JSON 无法解析 → 退出码 1；用法/配置错误（缺 `--workspace`、未知参数、豁免未登记 GHSA）→ 退出码 2。**不吞错、不排除 advisory 来假装清零。**
- 退出码：`0` 通过；`1` 门禁失败（阻断级漏洞 / stale allowlist / 审计不可用）；`2` 用法或配置错误。

### 2.3 allowlist 台账（脚本内 `KNOWN_ALLOWLIST`）

CLI 传入的 `--allow-ghsa` 必须命中台账条目；未登记的 GHSA 直接拒绝豁免。当前唯一登记项：

| GHSA | 包 | 脆弱区间 | 登记日期 | 遗留原因 | 文档 |
| --- | --- | --- | --- | --- | --- |
| GHSA-rwwr-mcmf-whxp | `plist` | `<5.0.1` | 2026-12-23 | dev / Electron Forge 工具链传递依赖，不随应用分发；`@electron/packager 20.3.0` 与 plist ≥5.0.1（5.2.2/6.0.1，纯 ESM、无 default 导出）ESM 默认导入不兼容；待上游 `@electron-forge/cli` / `@electron/packager` 携带兼容 plist 版本后再 override | docs/28 §8.7.2、§8.10 |

> 生命周期：plist 随上游升级修复后，应从 `KNOWN_ALLOWLIST` 移除该条目；届时若漏删，`STALE` 校验会让门禁失败并提示移除。

## 3. 本地实跑证据

### 3.1 工具版本（本地实跑环境）

| 工具 | 本地版本 | CI 固定版本（audit job） |
| --- | --- | --- |
| pnpm | 10.33.2 | 10.14.0（`pnpm/action-setup@v4`） |
| Node | v22.23.2 | 22.22.1（`actions/setup-node@v4`） |
| Go | 基座 go1.24.5；`GOTOOLCHAIN=go1.26.12` 自动下载工具链（`server/go.mod` toolchain `go1.26.12`） | `actions/setup-go@v5`，`go-version-file: server/go.mod` |
| govulncheck scanner | v1.9.0；DB `https://vuln.go.dev`，updated 2026-12-16 21:59:06 UTC | `go install golang.org/x/vuln/cmd/govulncheck@v1.11.0`（docs/28 §8.6 已验证基线版本） |

### 3.2 审计原始 JSON 快照

| 文件 | 依赖总数 | 漏洞计数（info/low/moderate/high/critical） | advisory 数 |
| --- | --- | --- | --- |
| `f05-renderer-prod-audit.json` | 94 | 0 / 0 / 0 / 0 / 0 | 0 |
| `f05-desktop-prod-audit.json` | 7 | 0 / 0 / 0 / 0 / 0 | 0 |
| `f05-desktop-full-audit.json` | 151 | 0 / 0 / 0 / 1 / 0 | 1（plist 3.1.1，GHSA-rwwr-mcmf-whxp，路径 `.>@electron-forge/cli>@electron-forge/core>@electron/packager>plist`） |

### 3.3 门禁运行日志与退出码

| 日志文件 | 场景 | 退出码 | 关键输出 |
| --- | --- | --- | --- |
| `f05-renderer-prod-audit.log` | renderer prod 门禁 | 0 | 计数全 0；「通过（无 high / critical 漏洞）」 |
| `f05-desktop-prod-audit.log` | desktop prod 门禁 | 0 | 计数全 0；「通过（无 high / critical 漏洞）」 |
| `f05-desktop-full-allowlisted.log` | desktop 全量 + plist allowlist | 0 | high=1；`[ALLOWED-KNOWN] plist <5.0.1`，打印遗留原因与文档；「通过（1 条已知遗留豁免已显式登记，无新增阻断级漏洞）」 |
| `f05-desktop-full-noallow-NEG.log` | 负例：desktop 全量不带 allowlist | 1 | high=1；`[BLOCKING] plist <5.0.1`；「失败（存在阻断级漏洞或 stale allowlist）」 |
| `f05-stale-allowlist-NEG.log` | 负例：allowlist GHSA 本次未上报（renderer 全量） | 1 | `[STALE] GHSA GHSA-rwwr-mcmf-whxp 已不在本次审计上报中；请从 allowlist 移除` |
| `f05-govulncheck.log` | Go govulncheck | 0 | `No vulnerabilities found.`；附 `-version` 输出（Go go1.26.12 / Scanner v1.9.0 / DB 2026-12-16） |

### 3.4 脚本单元测试（`scripts/ci-audit-gate.test.mjs`）

`node --test` 结果：**9 tests / 9 pass / 0 fail**（duration ~0.35s）。覆盖：

1. `parseArgs`：默认值、`--prod`、`--allow-ghsa`、`--fail-on` 解析；未知参数抛错；
2. `normalizeAudit`：空审计与单条 advisory 字段归一化；
3. `decide`：空审计通过；
4. `decide`：已登记 plist 高危可豁免通过；
5. `decide`：新增未登记高危（lodash critical）必须阻断，不能被宽泛忽略；
6. `decide`：仅 moderate 属信息项、不阻断；
7. `decide`：allowlist 登记但本次未上报 → `STALE` 并失败；
8. `decide`：未在台账登记的 GHSA 禁止豁免并抛错；
9. 台账条目字段齐全校验（包、区间、日期、原因、文档）。

负例命令实跑：
- 不存在工作目录 → 退出码 2（`错误：工作目录不存在`）；
- 未知参数 `--bogus` → 退出码 2（`错误：未知参数`）。

## 4. CI workflow 接入

### 4.1 改动位置

`.github/workflows/ci.yml` 新增独立 `audit` job（置于 `server` 与 `desktop` 之间）；其余四个 job 未改。

### 4.2 audit job 步骤

1. `actions/checkout@v4`
2. `actions/setup-go@v5`：`go-version-file: server/go.mod`，`cache-dependency-path: server/go.sum`
3. `pnpm/action-setup@v4`：version `10.14.0`，`run_install: false`
4. `actions/setup-node@v4`：node `22.22.1`，`cache: pnpm`，cache-dependency-path 覆盖 `desktop/pnpm-lock.yaml` + `renderer/pnpm-lock.yaml`
5. Install renderer dependencies：`renderer` 目录 `pnpm install --frozen-lockfile`
6. Install desktop dependencies：`desktop` 目录 `pnpm install --frozen-lockfile`
7. Install govulncheck (pinned)：`server` 目录 `go install golang.org/x/vuln/cmd/govulncheck@v1.11.0`
8. Go govulncheck：`server` 目录 `govulncheck ./...`
9. Renderer production dependency audit：`node scripts/ci-audit-gate.mjs --workspace renderer --prod`
10. Desktop production dependency audit：`node scripts/ci-audit-gate.mjs --workspace desktop --prod`
11. Desktop full dependency audit (tracked dev-only advisory allowlist)：`node scripts/ci-audit-gate.mjs --workspace desktop --allow-ghsa GHSA-rwwr-mcmf-whxp`

- `runs-on: ubuntu-latest`，`timeout-minutes: 10`。
- 缓存键、锁文件路径与现有 desktop/e2e job 保持一致；未引入新的直接依赖；未改任何 `package.json` / 锁文件。

### 4.3 YAML 本地校验

- 工具：Anaconda Python 3.13 + PyYAML 6.0.2（`yaml.safe_load`，未安装大依赖）。
- 结果：`ci.yml`、`visual-baseline.yml`、`deploy.yml` 三个工作流全部解析通过；`ci.yml` jobs 顺序为 `server → audit → desktop → desktop-e2e → e2e`；audit job 11 个步骤名称与 `uses` 解析无误。

## 5. plist 上游兼容阻塞（如实保留）

- **现状**：desktop 全量审计残留 1 high —— `plist 3.1.1`，GHSA-rwwr-mcmf-whxp / CVE-2026-124078，二进制 plist 解析递归资源耗尽；脆弱区间 `<5.0.1`，修复 `>=5.0.1`（可用 5.2.2 / 6.0.1）。
- **路径**：`.>@electron-forge/cli 8.0.1>@electron-forge/core>@electron/packager 20.3.0>plist`（另经 `@electron/osx-sign 2.7.1`、`@electron/universal 3.0.6`）。
- **为何本地无法消除**（W17 F-05 实测，docs/28 §8.10）：plist 5.2.2 与 6.0.1 均为纯 ESM、仅命名导出、**无 default 导出**；现有 packager 依赖链静态 `import plist from 'plist'`，Node ESM 链接期即抛 `SyntaxError: The requested module 'plist' does not provide an export named 'default'`，模块图无法加载。**不存在可直接 override 且不破坏打包的 plist 修复版本。**
- **合规路径**：随依赖维护窗口升级 `@electron-forge/cli` / `@electron/packager` 上游，使其携带兼容 plist 版本后再 override（docs/28 §8.7.2 决策项 2）；下次 Dependabot 重扫核对告警状态。
- **分发面**：plist、es-toolkit 均为 dev/Forge 工具链依赖，不随应用分发（W17 打包产物核验：二者未进入 `app.asar`）。es-toolkit 已由 W17 override 到 1.53.2 清零，本轮 audit 复核不在剩余告警内。

## 6. 未验证项与风险

1. **未真实触发 GitHub Actions**：`audit` job 只完成本地等价命令与 YAML 解析验证；runner 上的安装、govulncheck DB 拉取、audit 网络可达性均待首次 CI 运行确认。
2. **CI 网络依赖**：`pnpm audit` 需访问 `registry.npmjs.org`；`govulncheck` 需访问 `vuln.go.dev`。现有 CI 安装步骤已依赖 npm registry，但 govulncheck DB 端点尚未在 CI 实测；若 runner 阻断该端点，对应步骤会**失败封闭**（不会静默放过）。
3. **pnpm 版本差异**：本地 10.33.2，CI 固定 10.14.0；audit JSON schema（`advisories` 对象 + `metadata.vulnerabilities`）已在本地探测。若 CI 版本输出 schema 不同，脚本按不可解析处理并退出 1，不产出假绿结果。
4. **govulncheck 版本差异**：本地 scanner v1.9.0（Go 1.26.12 stdlib）返回清零；CI 步骤固定 v1.11.0（docs/28 §8.6 基线）。本地清零不能替代 CI 实跑结论。
5. **本轮未跑** desktop 全量单测、桌面 E2E（`test:e2e`）与 Go 全量测试；server/Go 依赖本轮未改，Go 侧维持 W16/W17 清零记录。
6. **allowlist 漂移风险**：若未来新增 dev-only 遗留项被加入 `KNOWN_ALLOWLIST`，须同步写明包、区间、日期、原因、文档；`STALE` 校验只覆盖“已登记项消失”，不替代人工复核新增豁免的必要性。

## 7. 建议回写 docs/28 要点（供 Organizer 落档，本轮未改 docs/28/08/90）

- **§8.4 缺口 2「CI 无依赖审计门禁」**：已闭合——`ci.yml` 新增 `audit` job（govulncheck + renderer/desktop prod 阻断 + desktop 全量显式 allowlist）；G-02 结构守卫缺口（§8.4 缺口 1）与独立 `go vet`（缺口 3）本轮未处理。
- **新增 §8.11（建议标题：2026-12-23 W18-F05-CI：审计门禁落地与本地验证）**：
  - 门禁脚本 `scripts/ci-audit-gate.mjs` + 单测 `scripts/ci-audit-gate.test.mjs`；规则分层与退出码口径见本报告 §2；
  - 本地实跑结果：renderer prod 0、desktop prod 0、desktop 全量仅 plist GHSA-rwwr-mcmf-whxp（ALLOWED-KNOWN）；负例 no-allow / stale 均失败；govulncheck `No vulnerabilities found.`（EXIT=0）；
  - allowlist 台账：plist 条目登记原因、阻塞现状与上游升级路径（§5）；
  - 未验证：CI job 未真实触发；govulncheck DB 端点与 pnpm 版本差异待 runner 复核；
  - 证据目录：`docs/42-evidence/RC-21/2026-12-23/w18/f05/`（本报告 + 3 份原始 audit JSON + 5 份门禁日志 + govulncheck 日志）。
- **§8.10 待办 2「CI 审计闸门缺口仍待补」**：由本轮任务落地（以首次 CI 绿为准）；plist 遗留待办（§8.10 待办 1）不变。

## 8. 文件清单

### 本次新增 / 修改

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `.github/workflows/ci.yml` | 修改 | 新增独立 `audit` job（11 步）；现有 job 未改 |
| `scripts/ci-audit-gate.mjs` | 新增 | 审计门禁脚本（prod 阻断 / 全量 allowlist / stale 校验 / 失败封闭） |
| `scripts/ci-audit-gate.test.mjs` | 新增 | 门禁脚本单元测试（9 例） |
| `docs/42-evidence/RC-21/2026-12-23/w18/f05/` | 新增 | 本报告与证据日志 / JSON 快照 |

### 未触碰（按边界要求）

- `renderer/package.json`、`renderer/pnpm-lock.yaml`、`desktop/package.json`、`desktop/pnpm-lock.yaml`、`server/go.mod`、`server/go.sum`（本轮无依赖变更）；
- `docs/28-依赖安全整改清单.md`、`docs/08-开发与测试计划.md`、`docs/90-决策与变更记录.md`；
- `AGENTS.md`、`.gitignore`、`shared/`、`server/` 业务代码、`renderer/`/`desktop/` 源码；
- 仓库内既有在制 / 未提交改动（如 `scripts/be03-permission-matrix.mjs` 的退役改写、`server/internal/app/agent_run_test.go`、`e19_goal_*`、`debug.log`、`docs/46` 等）保持原样，未覆盖、未回退。

### 证据文件索引

| 文件 | 用途 |
| --- | --- |
| `f05-renderer-prod-audit.log` / `.json` | renderer prod 门禁实跑日志与原始 audit JSON（0 advisory） |
| `f05-desktop-prod-audit.log` / `.json` | desktop prod 门禁实跑日志与原始 audit JSON（0 advisory） |
| `f05-desktop-full-allowlisted.log` | desktop 全量 + plist allowlist（EXIT=0，1 条 ALLOWED-KNOWN） |
| `f05-desktop-full-audit.json` | desktop 全量原始 audit JSON（1 advisory：plist 3.1.1） |
| `f05-desktop-full-noallow-NEG.log` | 负例：全量不带 allowlist，plist BLOCKING（EXIT=1） |
| `f05-stale-allowlist-NEG.log` | 负例：allowlist GHSA 未上报，STALE 失败（EXIT=1） |
| `f05-govulncheck.log` | Go govulncheck 实跑输出与版本信息（EXIT=0） |
