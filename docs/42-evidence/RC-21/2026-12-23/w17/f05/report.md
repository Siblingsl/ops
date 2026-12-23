# W17-F05（O14）desktop 依赖安全 override 验证报告

- 日期：2026-12-23
- 工作目录：`F:\code\project\OPS`
- 任务：对 desktop 两条 high（`plist`、`es-toolkit`）按 owner 批准 O14=A 做 pnpm override 验证；破坏打包的子项不得硬凑，记录并回退。
- 边界：未改共享 `docs/28`、未改 CI/workflow、未碰 `renderer/` 锁文件、未执行 `git add/commit/push`；并行任务 W17-D243 的在制文件保持原样未动。

## 1. 结论摘要

| 子项 | 基线版本 | 处置 | 最终版本 | audit 结果 | 打包/测试 |
| --- | --- | --- | --- | --- | --- |
| `es-toolkit` | 1.52.0 | **保留 override**（≥1.53.1 兼容稳定版） | **1.53.2** | 已消除（不在剩余告警内） | Forge 链加载正常；全量套件隔离复跑通过 |
| `plist` | 3.1.1 | **override 实测破坏打包链路，已回退** | **3.1.1（基线恢复）** | **仍 1 high**（GHSA-rwwr-mcmf-whxp，<5.0.1） | 回退后 `electron-forge package` EXIT=0 |

- 最终 desktop audit：**1 high（plist 3.1.1）**，退出码 1；`es-toolkit` 高危已清零。
- renderer audit：**0 high**，退出码 0（`f05-renderer-audit.log`）。
- 回退原因：plist 5.2.2（以及 6.0.1）为纯 ESM、仅命名导出、**无 default 导出**，而现有 `@electron/packager 20.3.0` 依赖链（`@electron/universal`/`@electron/osx-sign`）静态 `import plist from 'plist'`，Node ESM 链接期即抛 `SyntaxError: The requested module 'plist' does not provide an export named 'default'`，模块图无法加载。**不存在可直接 override 且不破坏打包的 plist 修复版本**；合规路径为升级 Forge/packager 上游携带兼容 plist（docs/28 §8.7.2 决策项 2）。

## 2. 基线（W16 复核，2026-12-23 只读）

工具链：pnpm 10.14.0 / Node v22.23.2 / Electron 44.9.1 / @electron-forge/cli 8.0.1。

| # | 包 / 实例 | 等级 | Advisory | 脆弱区间 / 修复版本 | 路径 |
| --- | --- | --- | --- | --- | --- |
| 1 | `plist` 3.1.1 | high | GHSA-rwwr-mcmf-whxp（二进制 plist 解析递归资源耗尽） | `<5.0.1`；修复 `>=5.0.1`（可用 5.2.2 / 6.0.1） | `.>@electron-forge/cli>@electron-forge/core>@electron/packager>plist`（另经 osx-sign / universal） |
| 2 | `es-toolkit` 1.52.0 | high | GHSA-mc5p-3gj7-h877（`compat`/`template` 将攻击者可控选项编译为可执行源码，三处注入点） | `>=1.26.0 <1.53.1`；修复 `>=1.53.1` | `.>@electron-forge/cli>@electron-forge/core>@electron-forge/multi-logger>ink>es-toolkit` |

- 基线 desktop audit：**2 high**，退出码 1，耗时 2.14s（`f05-desktop-audit-before.log`）。
- 基线 renderer audit：0 high；Go 侧 govulncheck 0（W16 记录，本轮未改 server）。

## 3. 最终采用的 override 内容

`desktop/package.json` `pnpm.overrides` 相对基线唯一新增：

```json
"es-toolkit": "1.53.2"
```

- 选版依据：advisory 修复阈值 `>=1.53.1`；1.53.2 为阈值之上、当前已发布的稳定补丁版（dual-format，import/require 双导出），未跨 major；1.54.0 为更新 minor，按保守口径未取。
- `plist` override 经实测破坏打包后已整体回退，package.json / 锁文件恢复到基线 plist 3.1.1（无残留 plist override 行）。

## 4. 处置过程与回退证据

### 4.1 先加两条 override 并重生锁文件

- `pnpm install --lockfile-only --registry=https://registry.npmjs.org`（EXIT=0，5.10s，`f05-lockfile-install.log`）
- `pnpm install --registry=https://registry.npmjs.org` 同步 node_modules（EXIT=0，1m35.4s，`f05-full-install.log`）
- 锁文件解析变化（相对 HEAD）：plist 3.1.1→5.2.2（packager/osx-sign/universal 三处引用）、es-toolkit 1.52.0→1.53.2、base64-js 1.5.1 随 plist 3.x 传递依赖移除；无其他无关依赖变动。

### 4.2 中间态 audit（两条 override 在位）

- `pnpm audit --registry=https://registry.npmjs.org` → **No known vulnerabilities found**，EXIT=0，1.87s（`f05-desktop-audit-after.log`）。
- 注意：该态 audit 虽清零，但 plist 5.2.2 已破坏打包链路（见 4.3），本态不代表可交付状态。

### 4.3 plist 5.2.2 打包链路破坏实测（探针，已删除）

探针动作：动态 import `plist` / `@electron/packager` / `ink`，核对解析版本、`parse`/`build` 可用性与模块图加载。

```
RESOLVED plist = 5.2.2
RESOLVED es-toolkit = 1.53.2
plist named exports: build,buildBinary,parse,parseBinary,parseOpenStep
default import typeof plist = undefined
file:///.../@electron/universal/dist/index.js:7
import plist from 'plist';
       ^^^^^
SyntaxError: The requested module 'plist' does not provide an export named 'default'
    at ModuleJob._instantiate ...
Node.js v22.23.2
EXIT=1 ELAPSED=00:00:07.2547021
```

- 根因：plist 5.2.2 纯 ESM（`type: module`），`dist/index.js` 仅命名导出（`parse`/`parseOpenStep`/`parseBinary`/`build`/`buildBinary`），**无 default**；Forge 链 `@electron/universal`（经 packager 传递）静态默认导入，ESM 链接期直接失败。
- 额外核对 plist 6.0.1（npm tarball 解包 `dist/index.js`）：同为纯 ESM 命名导出、无 default。即 **≥5.0.1 的两个可用 major 均与现有 `@electron/packager 20.3.0` 不兼容**。
- 完整记录：`f05-plist-522-breakage.log`。

### 4.4 回退 plist 子项

- `pnpm install --lockfile-only`（EXIT=0，6.13s，`f05-lockfile-rollback.log`）→ plist 回到 3.1.1，base64-js 恢复；锁文件相对 HEAD 仅剩 es-toolkit 1.52.0→1.53.2。
- `pnpm install` 同步 node_modules（EXIT=0，5.83s，`f05-full-install-rollback.log`）：node_modules 实际版本 plist 3.1.1 / es-toolkit 1.53.2。
- 回退后 Forge 链加载探针 EXIT=0（18.05s，`f05-forge-load-smoke.log`）：`plist.parse/build` 可用，`@electron/packager`、`ink` 模块图加载正常。

## 5. 验证记录（最终态）

### 5.1 audit

| 范围 | 命令 | 结果 | 退出码 | 耗时 | 日志 |
| --- | --- | --- | --- | --- | --- |
| desktop | `pnpm audit --registry=https://registry.npmjs.org` | **1 high**：plist 3.1.1（GHSA-rwwr-mcmf-whxp，<5.0.1）；es-toolkit 已不在列 | 1 | 2.70s | `f05-desktop-audit-final.log` |
| renderer | 同上 | **No known vulnerabilities found** | 0 | 6.93s | `f05-renderer-audit.log` |

### 5.2 类型检查 / 构建（desktop）

| 命令 | 结果 | 退出码 | 耗时 | 日志 |
| --- | --- | --- | --- | --- |
| `pnpm typecheck`（`tsc --noEmit --project tsconfig.json`） | 通过，无诊断 | 0 | 10.62s | `f05-desktop-typecheck-final.log` |
| `pnpm build`（`tsc --project tsconfig.json && node scripts/copy-worker-assets.cjs`） | 通过；worker/bridge/规则包资产复制完成 | 0 | 10.61s | `f05-desktop-build-final.log` |

> 过程备注：本轮期间并行 W17-D243 在制 `desktop/src/browser-bridge.ts`，曾出现一处 TS2339（`allowlist.map` 联合类型）导致中间态 typecheck/build 退出码 2；该错误与本次依赖 override 无关（browser-bridge.ts 不引用 plist/es-toolkit），后续并行任务已修复，最终态退出码 0。中间失败记录留存：`f05-desktop-typecheck.log`、`f05-desktop-build.log`。

### 5.3 桌面单元测试

- 命令：`node --test test/*.test.cjs`（工作目录 `desktop`；`pnpm test` 同口径，先 `pnpm build`）
- 结果：**1029 例 / pass 1021 / fail 1 / skipped 7**，退出码 1，耗时 81.85s（`f05-desktop-test-final.log`）。
- 唯一失败用例：`test/computer-worker-scope.test.cjs:135`「P2-5 真实采样：windowIdentity 与选窗器同公式」，断言 `target_handle` 与主进程同公式不一致（并发套件负载下两次 Win32 枚举间 hwnd 变化）。
- 隔离复跑：`node --test --test-name-pattern="windowIdentity 与选窗器同公式" test/computer-worker-scope.test.cjs` → **1 pass / 0 fail**，退出码 0，3.02s（`f05-scope-flake-rerun.log`）。判定为真实桌面窗口采样的环境 flake，非本次 override 回归；该用例采样真实窗口，与 plist/es-toolkit 无代码关联。

### 5.4 Windows 打包冒烟

- 命令：`pnpm package`（= `pnpm build:renderer && pnpm build && electron-forge package --arch=x64`）
- 首次执行：EXIT=0，3m36.40s；二次执行（日志留存）：**EXIT=0，2m09.86s**（`f05-package-smoke.log`）。
- 产物路径：`desktop/out/OPS Desktop-win32-x64/`
  - 启动器：`OPS Desktop.exe`（88,416 bytes）
  - 应用包：`resources/app.asar`（**269 条目**）；`resources/app.asar.unpacked/`（phonebeam 原生 exe 解包在位）
  - extraResource：`resources/renderer/`（渲染构建产物，不进 asar 本体）
- asar 内容核验：**plist、es-toolkit 均未进入打包产物**（二者为 dev/Forge 工具链依赖，本就不随应用分发）。
- 打包链路（`@electron/packager` → `@electron/universal`/`osx-sign`，`ink` → `es-toolkit`）在最终态加载与打包均通过。

## 6. 锁文件 diff 摘要（最终态，相对 HEAD）

`desktop/package.json`：

```diff
       "tar": "8.1.5",
-      "glob": "14.0.6"
+      "glob": "14.0.6",
+      "es-toolkit": "1.53.2"
```

`desktop/pnpm-lock.yaml`（唯一保留变动）：

- overrides 段：新增 `es-toolkit: 1.53.2`
- packages 解析：`es-toolkit@1.52.0`（integrity `sha512-XTNEJQh1...`）→ `es-toolkit@1.53.2`（integrity `sha512-iUqZ+NlwH4jUgR...`）
- snapshots：`es-toolkit@1.52.0: {}` → `es-toolkit@1.53.2: {}`；ink importer 依赖 `es-toolkit: 1.52.0` → `1.53.2`
- plist 3.1.1 及其传递依赖 base64-js 1.5.1 均与 HEAD 一致，无变动；无其他无关依赖解析改动。

## 7. 修改文件清单

本次任务实际写入：

- `desktop/package.json`（+ `es-toolkit` 1.53.2 override）
- `desktop/pnpm-lock.yaml`（es-toolkit 1.52.0 → 1.53.2）
- `docs/42-evidence/RC-21/2026-12-23/w17/f05/`（本报告 + 15 份日志，见 §8 索引）

未触碰（按边界要求）：

- `renderer/pnpm-lock.yaml`、`renderer/` 源码与测试（renderer audit 仅只读复跑）
- `docs/28-依赖安全整改清单.md`（结果由 W17-DOCS 回写）
- `.github/workflows/`、CI 审计闸门配置
- `server/`、`shared/`、`tools/`、`desktop/chrome-extension/`
- 并行 W17-D243 在制文件：`desktop/src/browser-bridge.ts`、`desktop/src/native-host/register.cjs`、`desktop/test/bridge-pairing-guard.test.cjs`、`desktop/test/native-host-register.test.cjs`（均非本路改动，保持原样）

未执行任何 `git add` / `git commit` / `git push`。

## 8. 证据文件索引

| 文件 | 用途 |
| --- | --- |
| `f05-desktop-audit-before.log` | 基线 desktop audit（2 high，EXIT=1） |
| `f05-desktop-audit-after.log` | 中间态 audit（两条 override 在位，0 high，EXIT=0；打包已破坏，仅留存复核） |
| `f05-desktop-audit-final.log` | 最终态 desktop audit（1 high = plist 3.1.1，EXIT=1） |
| `f05-renderer-audit.log` | renderer 只读 audit（0 high，EXIT=0） |
| `f05-lockfile-install.log` | 中间态 lockfile-only 重生记录与解析变化 |
| `f05-full-install.log` | 中间态完整安装同步 node_modules |
| `f05-lockfile-rollback.log` | 回退 plist 后锁文件重生记录 |
| `f05-full-install-rollback.log` | 回退后完整安装，node_modules 版本复核 |
| `f05-plist-522-breakage.log` | plist 5.2.2/6.0.1 与 packager 默认导入不兼容的实测证据与根因 |
| `f05-forge-load-smoke.log` | 回退后 Forge 链（packager/ink）加载探针，EXIT=0 |
| `f05-desktop-typecheck.log` | 中间态 typecheck（EXIT=2，D-243 WIP 类型错误，已被 final 取代） |
| `f05-desktop-typecheck-final.log` | 最终态 typecheck，EXIT=0 |
| `f05-desktop-build.log` | 中间态 build（EXIT=2，同上，已被 final 取代） |
| `f05-desktop-build-final.log` | 最终态 build，EXIT=0 |
| `f05-desktop-test-final.log` | 桌面全量单元测试（1029 / 1021 pass / 1 fail / 7 skip） |
| `f05-scope-flake-rerun.log` | 唯一失败用例隔离复跑通过记录（flake 判定） |
| `f05-package-smoke.log` | Windows 打包冒烟 `pnpm package` 完整日志（EXIT=0，2m09.86s） |

## 9. 剩余风险与待办

1. **plist 3.1.1 高危仍在**：当前 `@electron/packager 20.3.0` 与 plist ≥5.0.1（5.2.2/6.0.1）ESM 默认导入不兼容，无法在不升级 Forge 大版本的前提下本地消除。待办：随依赖维护窗口升级 `@electron-forge/cli` / `@electron/packager` 上游，使其携带兼容 plist 版本后再 override（对应 docs/28 §8.7.2 决策项 2）；下次 Dependabot 重扫核对告警状态。
2. **CI 审计闸门缺口**（docs/28 §8.4）：本轮未改 workflow，pnpm audit / govulncheck 独立闸门仍待补。
3. **测试 flake**：`computer-worker-scope.test.cjs` 真实窗口身份采样子例在并发套件下偶发 hwnd 不一致，隔离复跑通过；建议后续观察是否需要在采样断言内重试或放宽并发，不归入本次依赖修复。
4. 本轮未跑 Go 侧 govulncheck 与桌面 E2E（`test:e2e`）；server/Go 依赖本轮未改，基线维持 W16 清零记录。
