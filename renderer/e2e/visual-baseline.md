# DV2 页面视觉回归基线

DV2 复检通过的页面从 2026-12-08 起有永久截图基线。基线不是设计稿的运行时依赖：设计 HTML 在 `docs/design/desktop-v2/pages/`，被 `.gitignore` 排除，CI 拿不到；因此把已验收的**生产态**固化成快照。

## 改动顺序（强制）

任何 UI / CSS / 页面结构改动都按同一顺序：

1. **改前先跑基线**，确认起点全绿；红了先查清是既有漂移还是本次改动，不能带着红基线开工。
2. 改完再跑同一 spec；预期内的设计变更才允许更新快照，非预期漂移必须改代码。
3. **只有设计稿变化或已批准的产品变更**才更新快照；普通重构/修 bug 不更新，快照必须自己变绿。
4. 更新快照必须 Windows 与 Linux 两套一起提交，只提交一套会让另一平台失败。
5. `main` 已把 `server`、`desktop`、`desktop-e2e`、`e2e (1)`、`e2e (2)`、`e2e (3)` 设为 required checks；PR 合入必须全绿。仓库管理员直推会记录 bypass，但生产 `Deploy` 会等待完整 CI success，视觉基线红了不会上线。

## 覆盖范围

基础十页各锁一个已验收生产态；特殊态矩阵补同一页面在不同真实状态或多视口下的版式，避免只锁“最理想那一屏”。

| 页面 | 用例 | 视口 | 快照 |
| --- | --- | --- | --- |
| N01 离线断网 | `N01 离线断网页` | 1440×900 | `n01-offline-1440.png` |
| N02 扩展侧边对话 | `N02 扩展侧边对话` | 400×900 | `n02-sidepanel-400x900.png` |
| N02 扩展侧边对话·未配对 | `N02 扩展侧边对话·未配对` | 400×900 | `n02-sidepanel-unpaired-400x900.png` |
| N03 扩展配对弹窗 | `N03 扩展配对弹窗` | 284×600 | `n03-popup-284.png` |
| N03 扩展配对弹窗·未配对短码 | `N03 扩展配对弹窗·未配对短码` | 284×600 | `n03-popup-unpaired-284.png` |
| N04 浏览器桥诊断 | `N04 浏览器桥诊断` | 860×700 | `n04-diagnostics-860.png` |
| A01 登录默认态 | `A01 登录默认态` | 1440×900 | `a01-login-1440.png` |
| A01 注册默认态 | `A01 注册默认态` | 1440×900 | `a01-register-1440.png` |
| A01 首次初始化 | `A01 首次初始化 960` | 960×860 | `a01-setup-960.png` |
| G01 账号已停用 | `G01 账号已停用门禁` | 1440×900 | `g01-disabled-1440.png` |
| G01 账号不可用 | `G01 账号不可用门禁` | 1440×900 | `g01-unavailable-1440.png` |
| G02 认证异常 | `G02 全局异常态` | 1440×900 | `g02-auth-error-1440.png` |
| G02 主内容区异常边界 | `G02 页面异常边界` | 1440×900 | `g02-boundary-main-1440.png` |
| P02 工作台 | `P02 工作台` | 1440×900 / 1280×900 / 960×860 | `p02-dashboard-1440.png` / `p02-dashboard-1280.png` / `p02-dashboard-960.png` |
| P02C 零活跃账号 | `P02C 零活跃账号欢迎页` | 1440×900 | `p02c-cold-start-1440.png` |
| W00 作品流程 | `W00 作品流程骨架` | 1440×900 | `w00-overview-1440.png` |

CI 的 `e2e` 三个 shard 会分别执行本 spec 中的用例；Linux 快照是门禁，Windows 快照供本机复跑。Playwright 按平台自动选择 `-linux` / `-win32` 后缀。

## 本机复跑

```powershell
cd renderer
pnpm exec playwright test visual-baseline.spec.ts --project=desktop-renderer --reporter=line
```

需要 Postgres 5440（`docker compose -f deploy/docker-compose.dev.yml up -d`），并清空 `HTTP_PROXY` / `HTTPS_PROXY`、设置 `NO_PROXY=127.0.0.1,localhost,::1`。

## 更新基线

只有设计稿或已批准的产品变更导致视觉确实需要变化时才更新：

1. 先改代码并在真实桌面形态下人工核对设计稿。
2. Windows 用 `--update-snapshots` 生成 `-win32`；Linux 通过 `.github/workflows/visual-baseline.yml` 手动触发并勾选 `update=true`，下载 `visual-baseline-linux` artifact；默认 `update=false` 只做校验。
3. 两套快照一起提交；只提交一套会让另一平台 CI/本机失败。
4. 不要用 `--update-snapshots` 掩盖非预期漂移；先看 diff 再决定。

## 状态构造

- N01：本地静态服务加载 `desktop/public/settings/offline.html`，注入固定 `opsDesktopSettings.getInfo()`。
- N02/N03：`addInitScript` 注入固定 `chrome.storage.local`、`chrome.tabs.query`；未配对态额外给 `paired:false` 与将来的 `pairing_expires_at`。
- N04：注入固定 `window.opsBridgeDiag` 状态。
- A01 登录：未登录直接 `/login`。
- A01 注册：未登录直接 `/register`，断言标题“注册”（提交按钮才是“创建账号”）。
- A01 初始化：拦截 `/api/v1/auth/status` 返回 `{needs_setup:true}`，960 视口直接 `/setup`。
- G01 已停用：固定会话建账号 → `POST /accounts/{id}/disable` → 进入账号页。
- G01 不可用：固定会话建账号 → `DELETE /accounts/{id}?confirm=true` → 固定该账号 id 进入账号页，`selection.account` 为空触发 `unavailable` 门禁。
- G02 认证异常：固定会话后拦截 `/api/v1/auth/me` 返回 503，进入 `g02-auth-stage`。
- G02 主内容区异常：拦掉 `pages/Works` 的懒加载请求，从 `/a/{id}/works` 进入，让 `Outlet` 抛 `ChunkLoadError` 落到 `.g02-boundary-card[data-boundary-host="main"]`。
- P02/P02C/W00：固定用户名 + 固定账号名/作品标题，重复跑用登录或复用已有数据，避免工作区名带时间戳；P02 在 1440 截图后连续切 1280×900、960×860 补拍。

## 时间文案归一化

用例在截图前把“12 月 8 日，星期二”“5 分钟前”“今天 17:18”“第 N 版”替换成固定 token，只锁版式与色值，不锁时钟。新增页面若含相对时间，需要加入 `normalizeVolatile`，否则第二天必红。
