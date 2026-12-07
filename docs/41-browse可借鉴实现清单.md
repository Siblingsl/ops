# 41 · browse 可借鉴实现清单（实现级对照）

> 分析对象：`anomalyco/browse`（GitHub，MIT，OpenCode 团队出品）。本文所有 browse 结论均来自本地 clone 的源码，复核基线 `27a2e0b531666af6d81c97d280fbb3de99c59f31`（2026-11-16 22:47 -0500）。路径均为仓库相对路径，函数名与常量名可直接检索复算。
> OPS 基线：HEAD `3e8be0c1a6f9c5eaaddcc7532dedf7ab935b89fa`（2026-11-16 08:11 +0800）。**该提交后工作树存在未提交改动**（`desktop/chrome-extension/background.js`、`desktop/src/browser-bridge.ts`、`desktop/src/browser-executor.ts`、`desktop/src/business-ui-preload.ts`、`desktop/src/in-browse.ts`、`desktop/src/ipc/inbrowse.ts`、`desktop/src/native-host/host.js`、两个 `desktop/test/*.cjs`、`docs/08`）。本文阅读的是这些文件的当前工作副本，不覆盖、不回退、不改动它们。
> 本文定位：**实现参考清单，不是需求文档、不是决策记录、不批准任何架构变更**。任何一项要落地，按 `AGENTS.md` 在 `04/05/06/08` 增补条目，涉及需求或架构决策的在 `90` 登记后再实施。设计已登记 ≠ 已实现 ≠ 已验收。
> 判定口径：`可借鉴`＝有明确实现、与 OPS 红线不冲突、改动可隔离；`条件借鉴`＝需先补契约或先降风险；`不借鉴`＝与 OPS 红线或产品形态冲突。
> 分析日期：2026-11-17。

**怎么读**：第 0 章给全量清单与优先级；第 1–12 章每章一个机制，固定四段——`browse 怎么做`（源码位置、常量、算法、数据结构）、`关键代码`（必要片段）、`OPS 落点`（具体文件与改动）、`验收与风险`；第 13 章是 OPS 现有桥与 browse 的逐维差异；第 14 章是落地顺序；第 15 章是证据索引。

---

## 0 结论

### 0.1 全量清单

| 编号 | 机制 | browse 实现位置 | 对 OPS 的价值 | 判定 |
|---|---|---|---|---|
| B-01 | 人工接管卡片（handoff） | `src/content/page-status.ts`、`src/background/handoff-notice.ts`、`src/background/page-scripts.ts` | 扫码登录、验证码、二次确认的"真人在场"信号，比轮询/截图判断可靠 | 可借鉴 |
| B-02 | 人类化输入轨迹 | `rust/crates/browse-page/src/human.rs`、`input.rs` | 降低平台风控识别率；当前 OPS 注入式 click/type 是合成事件 | 可借鉴 |
| B-03 | 风控页识别与分类 | `rust/crates/browse-page/src/challenge.rs` | 把"采集失败"细分为 等待/交人/停采，接现有适配器熔断 | 可借鉴 |
| B-04 | 隔离世界 + 零页面残留 | `rust/crates/browse-page/src/page.rs`、`scripts.rs`、`lib.rs` | 注入物不被页面看见、不触发可探测 CDP 域 | 可借鉴 |
| B-05 | 截图基线与像素比对 | `rust/crates/browse-capture/src/pixeldiff.rs`、`screenshot.rs`、`browse-page/src/state.rs` | 平台改版自动发现，替现有"采集失败才发现" | 可借鉴 |
| B-06 | 网络抓包与凭据脱敏 | `rust/crates/browse-capture/src/network/*`、`redaction.rs` | 校准 `xhs.ts`/`wechat-mp.ts` 字段口径；防止凭据进证据 | 可借鉴（仅开发期） |
| B-07 | 来源白名单 + 只读模式 | `rust/crates/browse-relay/src/guardrails.rs`、`origins.rs`、`browse-page/src/tools.rs` | 落实 README 里 W04/W05"站点范围收敛"；只读采集会话 | 可借鉴 |
| B-08 | CDP 硬禁区清单 | `rust/crates/browse-relay/src/guardrails.rs` | 对照补浏览器域硬禁区；OPS 电脑控制已有 UIA 版 `policy.js` | 可借鉴 |
| B-09 | 标签页生命周期 | `src/background/tab-cleanup.ts`、`tab-identity.ts`、`grouping.ts`、`debugger-hub.ts` | 采集会话闲置回收、稳定 tab 身份、调试器冲突恢复 | 条件借鉴 |
| B-10 | 配对与握手 | `rust/crates/browse-relay/src/pairing.rs`、`src/background/pairing.ts` | 短码做慢哈希、ECDH 包裹 token、失败清空 | 条件借鉴 |
| B-11 | execute 脚本沙箱 | `rust/crates/browse-script/src/engine.rs` | 若未来做"AI 自定义采集脚本"，有现成约束模型 | 条件借鉴 |
| B-12 | 扩展冲突驱逐 / 演示录制 / 标签组 | `page-status.ts#evictForeignFrames`、`browse-relay/src/demonstrate.rs`、`agent-relay/grouping.ts` | 调试器被其他扩展打断的处置；录制人工流程生成适配器步骤 | 条件借鉴 |

### 0.2 不建议照搬

| 项 | 原因 |
|---|---|
| `execute` / `eval` 任意 JS | 与 OPS 桥"不接受任意 JS 与 CDP 方法"的红线直接冲突（`desktop/chrome-extension/README.md` 已写明）；也与 D-117 逐张执行同源 |
| 默认自动更新（每小时检查） | 内嵌产品必须锁版本，自动更新等于把发布权交给上游；上游明确 "We don't take pull requests" |
| `<all_urls>` 全站权限 | OPS 正式版要做站点范围收敛，不扩大授权面 |
| 扩展设置页 / onboarding / 状态页 | 产品 UI 形态不同，照搬无收益 |

### 0.3 落地前必须确认的契约（所有新增动作共用）

OPS 桥的动作集是**封闭白名单**，由三处共同约束，任何 B-0x 要新增动作都需同时改：

| 位置 | 现状 | 改动要求 |
|---|---|---|
| `desktop/src/browser-bridge.ts` | `ALLOWED_ACTIONS` = `tabs_list / observe / observe_frames / navigate / click / type / extract / screenshot` | 新动作加入集合；信封 `type` 白名单同步 |
| `desktop/chrome-extension/background.js` | 扩展侧动作登记表（第二道校验） | 同步登记；未知动作拒绝并回 `browser_action_unsupported` |
| 服务端 `action_kind` | `browser-executor.ts` 按 `action_kind` 派发 | 新增 kind 需服务端命令表与 sweep 兜底同步 |
| 账本与证据 | 幂等 `request_id`、`deadline_at`、`unknown_outcome`、`observe/extract/screenshot` 证据上报 | 新动作必须定义：超时算不算 `unknown_outcome`、成功是否产生证据 |

**原则**：宁可新增"受限动作"（参数里带坐标/路径/受限脚本名），也不要开放"任意 CDP 方法"通道。B-02 与 B-04 的落地都受这条约束。

---

## 1 B-01 人工接管（handoff）

### 1.1 browse 怎么做

**状态机**：relay 给每个 tab 维护 `PageStatus`，状态为 `attached`（用户借出）/ `running`（agent 在跑）/ `waiting`（等真人）；`waiting` 时带 `handoffId` 与 `message`，`recording` 表示该 tab 正在被录屏。工具栏徽标对应 `ON` / `RUN` / `WAIT`。

**注入范围**：`src/background/page-scripts.ts` 只在 **agent 正在使用** 的 tab 里注入 `content.js`，不注入用户其他页面；注入时机是"第一次给该 tab 发状态"和"该 tab 每次导航"：

```ts
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== "loading" && change.status !== "complete") return
  if (DebuggerHub.attachedTabs().includes(tabId)) void inject(tabId)
})
```
注入用 `chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"], injectImmediately: true })`，只进 top frame；`chrome://`、商店页会拒绝，忽略即可。

**卡片渲染**（`src/content/page-status.ts`）：

- 卡片放在 **closed shadow root** 里，宿主元素 **不设 id**，用 `popover="manual"` 进入 top layer；`:host { all: initial; position: fixed; pointer-events: none; z-index: 2147483647 }`，仅卡片本体 `pointer-events: auto`。
- 页面脚本无法访问 closed root，也无法通过 DOM 查询伪造按钮。
- **只有 `event.isTrusted` 的点击才算完成**：

```ts
root.getElementById("continue")!.addEventListener("click", (event) => {
  if (!event.isTrusted) return
  const handoffId = current?.handoffId
  if (!handoffId || completing === handoffId) return
  completing = handoffId
  render()
  void chrome.runtime.sendMessage({ action: "handoff.complete", handoffId })
})
```
- **防移除/防遮挡**：`raise()` 会清掉页面给宿主加的属性（只保留 `popover`），重新 append 到 `document.documentElement`，并 `showPopover()`；`MutationObserver` 监听 `childList/subtree` 与 `attributeFilter: ["open"]`，页面删除或改样式就恢复；页面 `hidePopover()` 后 `queueMicrotask(raise)` 重开。
- **top layer 竞争**：捕获阶段监听 `toggle` 与 `fullscreenchange`；只有当新元素是 `:modal` 或矩形与卡片/胶囊相交时才 `retop()`（关闭再打开 popover 使其位于最上层）；重排限流 `RETOPS_PER_SECOND = 10`，防止页面反复弹层与卡片死循环。
- **展示来源**：卡片上渲染 `location.origin`（`file:` 显示完整 URL，`null` 显示 "This page"），让用户知道是哪个站点要操作——这是反钓鱼的关键细节。
- **录制冲突**：被录屏的 tab 不画卡片，改系统通知（`src/background/handoff-notice.ts`）：`chrome.notifications.create`，`requireInteraction: true`、`priority: 2`，点击通知聚焦该 tab。通知权限被拒或创建失败时 **回退为画卡片**——"视频里多一张卡片"好过"agent 干等到超时"。
- **relay 侧**：`handoff` 是一个会挂起的调用，直到扩展回 `handoff.complete` 或超时；handoff 期间该 tab 的组会被展开，方便用户在标签栏找到，完成后重新折叠。

### 1.2 关键代码

上面两段已给出 `isTrusted` 与注入时机。另两条值得抄的判定：

```ts
// 卡片被页面顶掉后再置顶，但有上限
function retop() {
  if (!host?.isConnected) return raise()
  const second = Math.floor(performance.now() / 1000)
  if (retops.second !== second) retops = { second, count: 0 }
  if (++retops.count > RETOPS_PER_SECOND) return
  try { if (host.matches(":popover-open")) host.hidePopover() } catch {}
  raise()
}
```

```ts
// 页面开了模态框：卡片让位；关掉后靠 toggle 事件回来
if (event.type === "toggle" && ((event as ToggleEvent).newState !== "open" || !covers(event.target as Node))) return
if (event.type === "fullscreenchange" && !document.fullscreenElement) return
```

### 1.3 OPS 落点

**目标**：把"扫码成功/验证码通过/二次确认完成"从"页面轮询推断"升级为"真人点击确认"。

| 步骤 | 文件 | 具体改动 |
|---|---|---|
| 1 | `desktop/chrome-extension/background.js` | 新增 `page-status.set/clear` 下发与 `handoff.complete` 接收；沿用现有信封（`type` 白名单加两类） |
| 2 | 新增 `desktop/chrome-extension/page-status.js`（或并入 `background.js` 的注入字符串） | 用 `chrome.scripting.executeScript` 注入 top frame；内容按 1.1 的 closed shadow root + `popover="manual"` + `isTrusted` |
| 3 | `desktop/src/browser-bridge.ts` | `ALLOWED_ACTIONS` 增加 `handoff_request`（下发）与本地事件 `handoff_complete`；`handoff_complete` 不走服务端命令，作为本地事件直接推进 `platform-login` 状态机；若要跨端，则新增 `action_kind` 并按 0.3 全链改 |
| 4 | `desktop/src/platform-login.ts` / `platform-login-flow.ts` | 现有扫码判定改为"收到 handoff_complete 才置登录成功"，并保留原有页面信号作为辅助（不得只靠卡片） |
| 5 | `desktop/src/platforms/*.ts` | 验证码/风控页出现时发 `handoff_request`，而不是重试 |

**必须遵守**：卡片只是"人已操作"的信号，不能当成"平台已登录"的证明；登录成功的最终判据仍要是平台页面的真实状态（与 `docs/20` 的登录闭环一致）。

### 1.4 验收与风险

| 验收项 | 做法 |
|---|---|
| 伪造点击无效 | 页面内 `document.querySelector('button').click()`、`dispatchEvent(new MouseEvent(...))` 均不能完成 handoff |
| 卡片抗移除 | 页面执行 `host.remove()`、`host.style.display='none'`、`body.innerHTML=''`，1 s 内卡片恢复 |
| 模态框竞争 | 页面 `dialog.showModal()` 后卡片不抢占；关闭后卡片回到最上层 |
| 来源正确 | 卡片显示的 origin 与实际站点一致；`file:` 与 `about:blank` 不显示误导性来源 |
| 录制不冲突 | 录屏 tab 只出通知；通知权限拒绝时回退卡片且不重复画 |

**风险**：Chrome 会把 top layer 元素在模态对话框期间标记为 inert，卡片此时点不动——browse 靠工具栏按钮兜底；OPS 没有工具栏按钮，必须在扩展 popup/sidepanel 提供等价入口，否则用户会卡住。

**实施记录（2026-11-17）**

- 已落地：`desktop/chrome-extension/page-status.js`（closed shadow root + `popover="manual"` + `isTrusted` + MutationObserver/retop 限流 10/s + origin 展示）；`background.js`（`page_status.set/clear`、`handoff_request` 动作、`handoff_complete` 上行、`agentTabs` 注入范围、loading/complete 重注入、录屏通知与失败回退）；`browser-bridge.ts`（`ALLOWED_ACTIONS` + `requestHandoff`/`setPageStatus`/`clearPageStatus`/`onHandoff` 本地事件、超时 `timedOut` 不记 `unknown_outcome`）；`native-host/host.js` 信封白名单；服务端 `browserCommandActions` 加 `handoff_request`。
- 验证：`node --test test/handoff.test.cjs` 6/6；`node --test test/handoff-card-dom.test.cjs` 2/2；`go test ./internal/app -run TestBrowserHandoffActionRegistered` ok。真实 Chrome 纵切本机缺 CfT，未执行。
- 未落地（E/架构）：B-01.6 原要求 `handoff_complete` 驱动 `platform-login`，但平台登录浏览器由 `platform-worker.ts#buildLaunchArgs` 以 `--disable-extensions` 启动，扩展卡片不可达；`docs/20` §5.1 又禁止登录页注入 DOM。
- **B-01.6 改道（D-191）**：经用户 2026-11-17 确认，采用 Electron 原生窗口提示，不加载扩展、不注入登录页 DOM。`platform-login.ts#probeLoginChallenge` 每 3 次轮询跑一次 B-03 固定探针；命中后由 `platform-login-handoff.ts` 显示 always-on-top 窗口，用户点击“我已完成”通过 `page-title-updated` 哨兵发出 `handoff_complete`；`waitForLogin` 继续轮询页面身份，点击本身不作为登录成功证明。`waitForWechatIdentity` 同步接入。窗口 HTML 对平台/来源/消息全部转义，页面无法伪造该点击。
- **B-01.6 验证**：`node --test test/platform-login-handoff.test.cjs` → 4/4；`pnpm build` EXIT=0。仍为 E：本机尚无真实账号完成一次“登录页出现风控 → 点击原生提示 → 页面身份确认”的端到端验证，台账保持 blocked。
- **B-01.6 真实重登尝试（2026-11-17 16:05:30–16:06:34）**：真实小红书“测试连接”重登成功，新 profile 写入账号归属与外部标识；全程无滑块、验证码、Cloudflare 或“环境异常”，原生窗口未出现。该次尝试未触发风控，B-01.6 仍 blocked；详见 `docs/08 §8.7`。
- **B-01.6 平台登录页探针复测（2026-11-20）**：Playwright Chromium 新上下文依次打开小红书创作中心、微信公众平台、头条号后台，均重定向到各自登录页（xhs `login?redirectReason=401`、mp.weixin 首页登录态、toutiao `auth/page/login`）；固定探针在三个真实平台登录页均返回 `vendor=none / kind=none / status=clear`，没有 Cloudflare/滑块/验证码，原生接管窗口未被触发。登录页截图可能含二维码登录凭据，未归档；本结论只说明当前网络与新会话下未触发风控，仍不能替代“真实账号登录页出现风控 → 原生提示 → 页面身份确认”的端到端证据，B-01.6 保持 blocked。

---

## 2 B-02 人类化输入轨迹

### 2.1 browse 怎么做

`rust/crates/browse-page/src/human.rs` 是纯函数模块，注释第一句就点明问题："A naive driver teleports the mouse: one mouseMoved straight to the exact center of the target, then a press and release a few milliseconds apart. Behavioral bot detection scores exactly that."

具体参数（全部可从源码复算）：

| 环节 | 规则 |
|---|---|
| 是否移动 | 距离 `< 2 px` 直接返回空轨迹 |
| 时长 | `(70 + 90 * log2(distance/40 + 1)) * U(0.85, 1.2)`，上限 `700 ms`（Fitts 定律） |
| 路径 | 三次贝塞尔；控制点 `c1` 在 20%–35%、`c2` 在 65%–80%，垂直方向加 `bow = ±U(0.04, 0.18) * distance`，`c2` 的 bow 取 0.6 倍 |
| 速度曲线 | minimum-jerk：`s(t) = t³(10 − 15t + 6t²)` |
| 采样 | 每步 `U(8, 17) ms`（约 60–120 Hz），最后一个点丢弃，由调用方的精确事件落点 |
| 手抖 | `tremor = (1 − s) * 0.9`，噪声为三个均匀分布之和减 1.5（近似正态） |
| 过冲 | 距离 `> 250 px` 且 `U(0,1) < 0.25` 时，终点外推 `U(4, 12) px`，再用 3–7 步按 minimum-jerk 回拉 |
| 落点偏移 | 每个目标只算一次 `Aim`，偏差 `dx = noise(2.2)`、`dy = noise(1.6) px`；同一目标 1 px 内复用，不抖动 |
| 首次移动起点 | 无历史指针时，目标附近 `±260 × ±180 px` 随机，而不是从 (0,0) 出发 |
| 按下前停留 | `U(45, 130) ms`，并减去已到达的时间；按住 `U(60, 140) ms` |
| 连续按键 | 间隔 `U(30, 110) ms`；距上次按键超过 1 s 则不额外等待 |
| 滚轮 | 距离 `< 40 px` 一帧完成；否则帧数 `= (140 + 0.45 * distance, cap 650) * U(0.85,1.15) / 16.7`，按 `easeOutCubic` 分摊，每帧 `U(15.5, 18) ms` |
| 引擎 | 仍是 CDP `Input.dispatchMouseEvent`（`mouseMoved` / `mousePressed` / `mouseReleased` / `mouseWheel`），不是 DOM `element.click()` |
| 开关 | 扩展设置页；`OPENCODE_BROWSER_HUMAN_INPUT=0` 可全速 |

### 2.2 关键代码

```rust
// 三次贝塞尔 + minimum-jerk + 抖动，最后一点交给调用方
while elapsed < duration {
    let step = random(8.0, 17.0);
    elapsed = (elapsed + step).min(duration);
    let s = minimum_jerk(elapsed / duration);
    let p = bezier(from, c1, c2, end, s);
    let tremor = (1.0 - s) * 0.9;
    points.push((Point { x: p.x + noise(tremor), y: p.y + noise(tremor) }, step));
}
```

```rust
// 应用：先移动（带轨迹），再按下/抬起
for (point, delay) in human::trajectory(from, target) {
    self.pace(delay, "Input.dispatchMouseEvent", json!({
        "type": "mouseMoved", "x": point.x, "y": point.y,
        "button": pressed, "buttons": buttons, "modifiers": self.modifiers
    })).await?;
}
```

### 2.3 OPS 落点

OPS 的点击目前由扩展 `background.js` 注入完成（`click` 动作），属于合成事件，页面侧可以观察到 `event.isTrusted === false`。两条可行路线：

| 路线 | 做法 | 代价 |
|---|---|---|
| A（推荐，改动小） | 扩展内用 `chrome.scripting.executeScript` 的 `world: "MAIN"` 发 `MouseEvent`，同时按 2.1 的轨迹**分多次**发 `mousemove`，最后 `mousedown/mouseup`；按下/抬起间隔与按键间隔照抄常量 | 仍是合成事件（`isTrusted=false`），只能改善"行为特征"，不能改善"事件真伪" |
| B（更彻底） | 走 `chrome.debugger` 的 `Input.dispatchMouseEvent`，按 2.1 轨迹发送；把动作定义成受限的 `click_at`（参数：`x,y,button,clickCount`），**不开放任意 CDP 方法** | 需要扩展持有 debugger 权限；与其他调试器冲突（见 B-09）；需按 0.3 改三处白名单 |

建议先做 A，把轨迹与节奏补上；B 作为独立任务评估，因为 OPS 桥的 `ALLOWED_ACTIONS` 与扩展登记表都要动。

**落点文件**：`desktop/chrome-extension/background.js`（动作实现）、`desktop/src/browser-bridge.ts`（若新增 `click_at` 则改白名单）、`desktop/test/browser-bridge.chrome.e2e.cjs`（扩展行为用例）。

### 2.4 验收与风险

| 验收项 | 做法 |
|---|---|
| 轨迹形状 | 单测（可照抄 browse 的 `human.rs` 测试）：轨迹点数 > 5、每步 8–18 ms、末点距目标 < 40 px、1 px 移动返回空 |
| 滚动总量 | `glide(dx,dy)` 各帧求和严格等于请求量（browse 有同款断言） |
| 平台侧 | 同一后台连续 20 次点击，对比"是否出现滑块/验证码"；记录动作总耗时增量 |
| 节奏 | 连续输入 10 个字符的总耗时落在设定区间；不得在 1 s 内完成 10 次按键 |

**风险**：人类化输入会显著拉长单次采集耗时（一条笔记从 3 s 变 10 s 量级），必须做成可关闭开关并按场景启用；不要默认全开。

**实施记录（B-02A，2026-11-17）**

- **路线选择**：不采用 §2.3 路线 A 原写的 `world:"MAIN"`。B-04 已把"扩展不请求 MAIN world"列为审计断言（`isolation.test.cjs` 会红），而 DOM 事件从 ISOLATED world 派发同样会被页面监听器收到，只是 `isTrusted` 仍为 false。因此人类化输入在现有 `chrome.scripting.executeScript` 的 **ISOLATED world** 内完成，既补轨迹/节奏，也不破隔离红线；路线 B（`chrome.debugger` + `Input.dispatchMouseEvent`，trusted 事件）留给 B-02B。
- **纯函数规格**：新增 `desktop/src/platforms/human-input.ts`，把 §2.1 的常量与公式写成可复算函数（`planTrajectory` / `planClick` / `planKeys` / `planWheel` / `AimCache` / `randomStart` / `minimumJerk`）。轨迹点数、8–17 ms 步长、700 ms 上限、minimum-jerk、贝塞尔控制点、±4–18% bow、手抖、>250 px 过冲回拉、±260×±180 起点、45–130 ms 按下前停留、60–140 ms 按住、30–110 ms 按键间隔、>40 px 分帧滚动都在单测中可复算。
    - **明确偏差**：§2.1 的 minimum-jerk 原文写作 `s=t³(10−15t+6t²)`（browse 源码注释亦如此），与标准 minimum-jerk `10t³−15t⁴+6t⁵` 不是同一多项式；本实现严格照抄清单的 `t³(10−15t+6t²)`，不擅自"修正"成标准式。
- **扩展执行**：`background.js#clickFn` 默认仍走旧 `el.click()`；开关开启时在目标附近随机起点生成轨迹，逐点 `mousemove`，精确落点后 `mousedown` → 60–140 ms → `mouseup` → `click`。`typeFn` 默认仍整段赋值；开启时逐字符 `keydown/keypress/input/keyup`，间隔 30–110 ms。新增 `scroll` 动作：页面中心合成 `wheel` 事件 + `scrollBy`，开启时按 easeOutCubic 分帧，各帧 delta 严格求和。所有页面函数仍由 `executeOn` 显式 `world:'ISOLATED'` 注入。
- **开关与白名单**：`BridgeOptions.humanInput`（默认 false）由 `OPS_BROWSER_HUMAN_INPUT=1` 打开，可经 `setAccessMode` 动态切换并随 `page_status op:'mode'` 下发扩展（`access_mode.human_input`，SW 重启恢复）。`scroll` 同步登记进桥 `ALLOWED_ACTIONS`/`READ_ONLY_ACTIONS`、扩展 `ACTIONS`、服务端 `browserCommandActions`；它只滚动不改数据，只读采集也可用。
- **B-02A.6 平台侧对比（2026-11-17，pass）**：同一真实小红书创作中心账号连续 20 次 raw 点击 7.15 s、无滑块/验证码；20 次带 8–18 ms 鼠标轨迹、45–130 ms 按下前停留、60–140 ms 按住 16.16 s、无滑块/验证码；耗时增量 +9.01 s（+126%）。点击由 CDP 鼠标事件驱动，不是扩展合成事件；`isTrusted` 事实不变，不把这组数据当成“事件可信”证明。

**实施记录（B-02B，2026-11-17）**

- **B-02B.1 可选权限**：`manifest.json` 只加 `optional_permissions: ["debugger"]`，**不放进安装即授予的 `permissions`**；`popup.js` 在用户点击"启用可信输入"时调用 `chrome.permissions.request({permissions:['debugger']})`，并显示"仅 Input 域 / 未授权"。SW 不能静默申请权限。
- **B-02B.2 固定 CDP 方法**：`background.js` 只用 `chrome.debugger.attach({tabId}, '1.3')` 与三类固定命令：`Input.dispatchMouseEvent`（mouseMoved/Pressed/Released/Wheel）与 `Input.insertText`。没有 `params.method` / `payload.method` 之类的任意方法入口；不调用 `Runtime.enable` / `Console.enable` / `Debugger.enable`。
- **B-02B.3 可信点击**：新增 `click_at` 动作，参数 `x,y,button,click_count`；坐标有界，轨迹按 B-02A 的时长/步长公式生成（每点 8–17 ms），末尾 `mousePressed` → 60–140 ms → `mouseReleased`。事件由浏览器 Input 域产生，`isTrusted=true`，与 B-02A 的合成事件是两条通道。
- **B-02B.4 可信输入与滚动**：新增 `type_at`（`Input.insertText`，≤500 字符）与 `scroll_at`（`Input.dispatchMouseEvent` mouseWheel，`delta_y` 有界）；调用前需先 `click_at` 聚焦，不替调用方猜焦点。
- **B-02B.5 开关、冲突与释放**：`access_mode.debugger_input` 默认 false，由 `OPS_BROWSER_DEBUGGER_INPUT=1` 下发；未授权回 `debugger_permission_missing`，未开启回 `debugger_disabled`。`sw.debuggerTabs` 只记录自己 attach 的 tab；报 "already attached" 但不在表里时回 `debugger_conflict`，**不 detach 抢占 DevTools/其他扩展**。tab 关闭与 revoke 时 `releaseDebugger`；`debugger_restorePlan`（B-09）只在 URL 一致时 detach+attach。
- **B-02B.6 三处白名单与隔离**：`click_at/type_at/scroll_at` 同步登记桥 `ALLOWED_ACTIONS`、扩展 `ACTIONS`、服务端 `browserCommandActions`；三者都不在 `READ_ONLY_ACTIONS`（只读会话拒绝）。仍不请求 MAIN world，不开启页面可感知调试域。
- **未验证**：本机没有 `desktop/.tmp/cft/chrome-win64/chrome.exe`，真实 Chrome e2e 未运行；"trusted 事件确实被页面接受"只在协议层保证，未在真实平台验证。可选权限的授权流程也未在真实浏览器点过，只有静态断言。

---

## 3 B-03 风控页识别与分类

### 3.1 browse 怎么做

`rust/crates/browse-page/src/challenge.rs` 把"看起来不像正常页面"分成三类，并给出处置建议：

| 类型 | 含义 | browse 的处置 |
|---|---|---|
| `non-interactive` | 浏览器/JS 自己会过的过渡页 | 等待，有上限（`OPENCODE_BROWSER_CHALLENGE_WAIT_MS`，默认 15 s） |
| `interactive` | 只有真人该答的挑战 | 上报并建议 `handoff`，**从不自己解** |
| `block` | 站点直接拒绝访问 | 停止，重试只会更糟 |

**探针结构**（一次性从页面取，避免多次往返）：

```ts
Probe { url, title, text, textLength, frameUrls, scriptSrcs, selectors, visibleSelectors }
```

**关键防误判**：通用文案只在**短页面**上算数——`text_length < 1500`（`fn short()`），避免一篇文章里出现 "unusual traffic" 就被判成验证码。

**选择器清单**（`PROBE_SELECTORS`，原样可抄）：

```
#challenge-form, #challenge-running, #challenge-stage, #cf-challenge-running,
.cf-turnstile, #cf-error-details,
#sec-if-cpt-container, #sec-cpt-if, #sec-text-if,
#ddv1-captcha-container,
#px-captcha, #px-captcha-wrapper, [id^='px-captcha'],
#main-iframe[src*='_Incapsula_Resource'],
#captcha-container awswaf-captcha, awswaf-captcha, #challenge-container,
.g-recaptcha, iframe[src*='/recaptcha/'][title*='challenge'], .h-captcha
```

**厂商分支**（每条都有具体信号，不是"看起来像"）：

| 厂商 | 判定信号 | 分类 |
|---|---|---|
| Cloudflare | 标题匹配 `just a moment` / `attention required! \| cloudflare` / `checking your browser`；或 `#challenge-form` 等元素；或 iframe `challenges.cloudflare.com` + 短页面 | 有 `.cf-turnstile` 可见或 "verify you are human" 文案 → interactive；否则 non-interactive |
| Cloudflare block | 正文 "sorry, you have been blocked" + `#cf-error-details` 或 "cloudflare" | block |
| PerimeterX / HUMAN | `#px-captcha` 或正文 "press & hold" | interactive |
| DataDome | iframe 含 `captcha-delivery.com`；`/interstitial/` 路径为 non-interactive | interactive / non-interactive |
| Akamai | `#sec-if-cpt-container` 等；标题 `Access Denied` + "reference #" | interactive / block |
| Imperva | iframe 或 script 含 `_Incapsula_Resource`；正文 `incapsula incident id` 且短页面 | interactive / block |
| AWS WAF | `awswaf-captcha` 元素；script 含 `.awswaf.com/` 且短页面 | interactive / non-interactive |
| hCaptcha / reCAPTCHA | iframe `hcaptcha.com/captcha/` 或 `google.com/recaptcha/.../anchor` + 短页面墙文案 | interactive |

输出带 `vendor`、`kind`、`signal`（截断 160 字符）、`waitedMs`、`recommendation`，直接可进日志与 UI。

### 3.2 关键代码

```rust
// 短页面才认通用文案
fn short(probe: &Probe) -> bool { probe.text_length < 1_500 }

// 返回结构化结论，而不是布尔
pub struct Outcome {
    pub vendor: &'static str, pub kind: &'static str, pub signal: String,
    pub status: &'static str, pub url: String, pub waited_ms: u64,
    pub recommendation: &'static str,
}
```

### 3.3 OPS 落点

现状：`desktop/src/platforms/wechat-mp.ts`、`xhs.ts` 在页面结构不匹配时抛错，`docs/21 §四` 的"适配器版本级熔断"按失败计数处理，但**没有区分"被风控"与"页面改版"**，两者都会触发同一种熔断，导致该等的时候停、该停的时候等。

落地方案：

1. 新增 `desktop/src/platforms/challenge-detect.ts`，实现 `classify(probe)`（纯函数、无网络、可单测），直接照抄 3.1 的选择器与分支。
2. 在 `platforms/wechat-mp.ts` / `xhs.ts` 的 `collect` 入口处先跑探针；`non-interactive` → 等待重试（带上限），`interactive` → 触发 B-01 的 handoff，`block` → 直接标记 `platform_blocked` 并停止该账号本轮采集。
3. 熔断状态机（`docs/21 §四`）增加 `challenge` 维度：`challenge_interactive` 不计入"版本级熔断"失败数，避免"被风控"被当成"适配器坏了"。
4. 探针字段从现有 `observe` 结果补齐：`frameUrls`（iframe）、`scriptSrcs`（script src）、`visibleSelectors`（可见性用 `getBoundingClientRect` + `offsetParent` 判定）。

### 3.4 验收与风险

| 验收项 | 做法 |
|---|---|
| 8 类 fixture | 用静态 HTML 构造 Cloudflare 过渡页、Turnstile、PerimeterX、DataDome、Akamai、Imperva、hCaptcha、reCAPTCHA，断言 `vendor/kind` |
| 长文误判 | 一篇 3000 字文章正文含 "unusual traffic" 与 "captcha"，必须返回 `None` |
| 不自动解题 | 代码中不存在提交验证码、点击 Turnstile 复选框、调用打码服务的路径 |
| 熔断隔离 | 连续 5 次 interactive 不把适配器标成 `schema_changed` |

**风险**：厂商选择器会变；这份清单只能当"基线"，必须以平台实际页面为准定期校准。分类错误的方向要偏向"交人"而不是"自动绕过"。

**实施记录（B-03，2026-11-17）**：

- 新增 `desktop/src/platforms/challenge-detect.ts`：`PROBE_SELECTORS`（3.1 原样 20 条）、`CHALLENGE_PROBE_SCRIPT`（固定只读探针：`querySelectorAll` + `getBoundingClientRect` + `offsetParent`，不写 DOM/不发请求/不挂全局）、`buildChallengeProbe`、`classifyChallenge`（纯函数）、`challengeErrorCode`、`waitForChallengeClear`、`ensureNoChallenge`、`ChallengeStopError`。
- 接入：`xhs.ts#collectPostedNotes` 与 `wechat-mp.ts#collectPublishedArticles` 入口先 `ensureNoChallenge(source)`；`platform-login.ts#createPageResponseSource` 提供 `probeChallenge`（CDP `Runtime.evaluate` 固定脚本）。
- 处置：`non-interactive` 有上限等待（默认 15s、轮询 3s，可用 `waitMs/pollMs` 覆盖）；`interactive` 调用宿主注入的 `requestHandoff`（未注入则按未通过处理），**不自动点击/解题**；`block` 直接抛 `platform_blocked` 停采。平台采集链路把 interactive 收敛为 `platform_challenge_required`（`docs/20 §5.2` 的 challenge_required），不会自动重试或绕过。
- 服务端：`platform_blocked` 进入固定错误目录；`classifyRunFailure` 把它归为 `runFailureBlocked`（连接级 `state=paused` + `availability=restricted`），`platform_challenge_required` 仍只更新连接可用性；**两者都不会调用 `openAdapterBreaker`**，只有 `platform_schema_changed` 进入版本级熔断。
- 验证：`cd desktop; pnpm build; node --test test/challenge-detect.test.cjs` → 13/13 通过（8 类 fixture、长文误判、信号截断、错误码、等待/交人/停采、waitedMs 上限）；`cd server; go test ./internal/app -run "TestBrowserChallengeFailureScopeNeverTripsAdapterBreaker|TestPlatformStopReason" -count=1` → `ok ops/internal/app 220.486s`（exit 0）。
- 未完成：B-03.7（真实平台风控页复现）为 E，需真实账号触发一次 Cloudflare/验证码页并核验三分类；本次尝试未获得真实风控页，保持 blocked（见下条）。
- **B-03.7 真实重登尝试（2026-11-17 16:05–16:09）**：小红书（16:05:30–16:06:34）与公众号（16:08:47–16:09:19）各完成一次真实“测试连接”重登，均成功写入账号归属，但全程无风控页（无滑块/验证码/Cloudflare/“环境异常”），未获得真实样本；B-03.7 保持 blocked。取证记录器默认关闭，仅 `OPS_PLATFORM_LOGIN_EVIDENCE=1` 时写脱敏分类结果，本次未生成文件。
- **B-03.7 真实厂商页探针（2026-11-20）**：用同一 `CHALLENGE_PROBE_SCRIPT`/`buildChallengeProbe`/`classifyChallenge` 在 Playwright Chromium 打开真实页面：`https://accounts.hcaptcha.com/demo` → `hcaptcha / interactive / handoff`（`hcaptcha: captcha frame + short page wall text`）；`https://www.google.com/recaptcha/api2/demo` → `recaptcha / interactive / handoff`（`recaptcha: anchor frame + short page wall text`）；`https://nopecha.com/demo/cloudflare` 实际落到 `Just a moment...` → `cloudflare / non-interactive / wait`（`cloudflare transition page`）；`https://challenges.cloudflare.com/` 与三个平台登录页 → `none / clear`。截图归档 `browse-real-hcaptcha-demo.png`（18,824 B）、`browse-real-recaptcha-demo.png`（18,745 B）、`browse-real-cf-challenge.png`（27,390 B，nopecha 的 Cloudflare 过渡页）。这证明分类器在真实厂商页面上对 Cloudflare 过渡、hCaptcha、reCAPTCHA 的 vendor/kind/status 识别正确，但没有获得“真实平台账号触发的 Cloudflare/验证码风控页”，platform-triggered 场景仍缺；B-03.7 保持 blocked，不把厂商演示页冒充平台风控。

---

## 4 B-04 隔离世界与零页面残留

### 4.1 browse 怎么做

四个互相配合的点：

**1) 每个 frame 一个独立世界，名字页面不可见**

```rust
// page.rs
fn world_name() -> String {
    // Unique per process; only visible to CDP clients, never to the page.
    let nanos = std::time::SystemTime::now()...as_nanos();
    format!("__b{:x}", (nanos as u64) ^ (std::process::id() as u64).rotate_left(17))
}

// 建世界
"Page.createIsolatedWorld",
json!({ "frameId": frame, "worldName": self.world_name, "grantUniveralAccess": true })
```
`worldName` 带进程随机数，页面无法通过名字探测；helpers 用 `Runtime.evaluate` 配 `contextId` 与 `objectGroup` 注入，不返回 by value。

**2) 从不开可被页面感知的 CDP 域**

`browse-page/src/lib.rs` 头注释写明："No `Runtime.enable`, no page-visible globals, bindings or sourceURLs."；测试里直接断言：

```rust
assert!(!methods.iter().any(|m| m == "Runtime.enable" || m == "Console.enable"), "{methods:?}");
```

原因：`Runtime.enable` 会让页面侧的 console/异常钩子与执行上下文簿记发生变化，可被检测脚本观察到；只读模式下允许 `Runtime.evaluate` / `Runtime.callFunctionOn`，但不 `enable` 该域。

**3) 注入物零残留**

- helpers 不挂 `window` 全局，不写 `sourceURL`（测试断言 `!source.contains("sourceURL")`）。
- 页面侧脚本（`page-status`）只在 handoff 等待时才向 DOM 添加元素，其余时间不挂任何节点。

**4) 裁掉 Playwright InjectedScript 的两个可观测点**

`scripts.rs` 内嵌了 Playwright 的 `InjectedScript`（来自 patchright-core，Apache-2.0 许可），但初始化时把两个监听函数置空：

```rust
__BrowseInjected.prototype._setupGlobalListenersRemovalDetection = function () {};
__BrowseInjected.prototype._setupHitTargetInterceptors = function () {};
// 选项：isUtilityWorld: true, sdkLanguage: "javascript", stableRafCount: 1
```
注释说明：Playwright 默认会在 window 上装一个"documentElement 被替换"的 custom event 监听和捕获阶段 hit-target 拦截器，前者页面能观察到派发的事件，后者会改事件路径；browse 改成**输入前自己检查 hit target**，把这两个可见痕迹去掉。

### 4.2 OPS 落点

OPS 现状：扩展用 content script / 注入脚本，本身就在扩展的 isolated world，**这点已经优于页面主世界注入**；差距在"注入物是否会留下痕迹"：

| 项 | OPS 现状 | 建议 |
|---|---|---|
| 注入世界 | 扩展 isolated world | 保持；不要为了取页面变量改 `world: "MAIN"` |
| DOM 残留 | 登录/采集过程可能插入遮罩、提示、上传 input | 所有临时节点用 `closed shadow root` 承载，任务结束 `remove()`；宿主元素不设 id、不加可识别 class |
| 全局变量 | 若注入脚本挂 `window.__ops*` | 改为闭包内变量 + `objectGroup` 释放 |
| CDP 域 | OPS 桥不接受 CDP 方法 | 保持；若 B-02 走 debugger，只允许 `Input.dispatchMouseEvent` 与 `Page.captureScreenshot`，禁止 `Runtime.enable` / `Console.enable` |
| 指纹 | — | 不要伪造 UA/时区；browse 明确只做"难被发现"不做"伪装"；OPS 也一样，改指纹会带来新的不一致风险 |

### 4.3 验收与风险

| 验收项 | 做法 |
|---|---|
| 无全局残留 | 注入前后对比 `Object.getOwnPropertyNames(window)`，差集为空（可照抄 browse 测试的 `window.baseline` 做法） |
| 无 DOM 残留 | 任务结束后 `document.querySelectorAll('[data-ops]')` 为 0；卡片按 B-01 的 closed root 规则 |
| 不开域 | 抓扩展发出的 debugger 方法清单，断言不含 `Runtime.enable`、`Console.enable`、`Debugger.enable` |
| 世界隔离 | 页面脚本无法读取 helpers 对象；`window.__b*` 不存在 |

**风险**：`Page.createIsolatedWorld` + `grantUniveralAccess` 自带过度授权语义（Chrome 的既有拼写），OPS 若不用 CDP 就不涉及；只是在写"不要照搬"的边界说明时要提一句。

**实施记录（B-04，2026-11-17）**

- 注入世界：`desktop/chrome-extension/background.js` 的 `executeOn`/`executeOnFrame`/`actionObserveFrames`/`injectPageStatus` 四处 `chrome.scripting.executeScript` 全部显式 `world: 'ISOLATED'`（原来是默认省略）；未出现 `world: 'MAIN'`/用户脚本世界。页面主世界无法读取 `window.__opsRefMap`/`__opsDocRev` 等引用表与修订号。
- 零 DOM 残留：登记动作 `observe/click/type/extract/screenshot` 的函数不创建节点、不写样式（审计断言 `background.js` 无 `createElement/appendChild/innerHTML/.style=`）；唯一页面节点是 B-01 卡片，宿主无 id、closed shadow root，`page_status.clear` 时 `host.remove()` 并断开两个 `MutationObserver`，`teardown()` 同时移除 `toggle/fullscreenchange` 监听。
- CDP 域：桌面 `src/` 与扩展全量审计无 `Runtime.enable`/`Console.enable`/`Debugger.enable`；平台登录只保留 `Runtime.evaluate` 读取页面状态与挑战探针，不 enable 任何页面可感知域（既有 `Page.enable` 仅用于登录生命周期，不属清单点名的三域）。
- 指纹：扩展与 `platforms/`、`platform-login*.ts` 无 `userAgent`/`webdriver`/`timeZone`/`navigator.plugins` 等改写；不伪造 UA/时区，只做“难被发现”不做“伪装”。
- 审计守卫：新增 `desktop/test/isolation.test.cjs` 六条断言，任何未来改动若把 `world` 改回 MAIN、在动作里写 DOM、或 enable 可感知域，会直接变红。

---

## 5 B-05 截图基线与像素比对

### 5.1 browse 怎么做

**解码与限制**（`pixeldiff.rs`）：

| 常量 | 值 | 作用 |
|---|---|---|
| `MAX_IMAGE_BYTES` | 32 MiB | 超过直接报错 |
| `MAX_IMAGE_PIXELS` | 16 MP | 防解压炸弹 |
| 支持格式 | PNG（RGBA/RGB/灰度/灰度+alpha） | 索引色不支持，明确报错 |
| 缩放 | **从不缩放** | 尺寸不一致直接报错并给出两边尺寸 |

**像素判定**（与 `pixelmatch(..., { includeAA: true })` 兼容）：

```rust
// YIQ 加权平方距离，最大 35215
0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q

// threshold 是"每像素颜色容差"，不是"允许变化的面积"
let max_delta = 35_215.0 * threshold * threshold;
```

- 默认 `threshold = 0.1`。
- 输出 `matches`、`changedPixels`、`totalPixels`、`changedRatio`、`width`、`height`。
- diff 图：变化像素纯红 `[255,0,0,255]`，未变化像素按 10% alpha 淡灰，便于人眼审阅。

**基线的生命周期**：

- `screenshot_diff` 的基线是一个 **PNG 文件路径**（限定在 file roots 内），必须在相同 `scale`（`css` / `device`）与相同区域参数下拍；`currentPath` 可把本次截图存成"下一张基线"，实现滚动更新；`diffPath` 把 diff 图存盘而不回传。
- DOM 快照的基线在 `state.rs`：`Baseline { tab, document（主文档 frame generation）, signature, entries }`。**跨文档导航作废**，同文档 URL 变化（`pushState`、hash）保留；`find` 快照不覆盖基线（`refs.baseline` 只由非 find 快照更新）。

### 5.2 关键代码

```rust
for offset in (0..before.data.len()).step_by(4) {
    let same = before.data[offset..offset + 4] == after.data[offset..offset + 4];
    if !same && color_delta(&before.data, &after.data, offset) > max_delta {
        changed += 1;
        output[offset..offset + 4].copy_from_slice(&[255, 0, 0, 255]);
    } else {
        let value = blend(rgb2y(r, g, b), 0.1 * a / 255.0).round() as u8;
        output[offset..offset + 4].copy_from_slice(&[value, value, value, 255]);
    }
}
```

### 5.3 OPS 落点

目标：把"平台改版"从"采集失败后人工发现"变成"每日巡检自动发现"，接到 `docs/21 §四` 的适配器版本级熔断。

| 步骤 | 文件 | 改动 |
|---|---|---|
| 1 | 新增 `desktop/src/platforms/baseline-diff.ts` | 纯函数：PNG 解码 + YIQ 比对 + 阈值判定；不依赖第三方（可照 5.1 实现，或直接引 `pngjs`——`desktop` 已依赖 7.0.0） |
| 2 | `desktop/src/platforms/wechat-mp.ts` / `xhs.ts` | 每日首次采集前，对 2–3 个关键区域截图（图文列表、数据面板、发布入口），与基线比对 |
| 3 | `desktop/src/platform-profile.ts`（profile 目录） | 基线按 `account + platform + region` 存 PNG；`changedRatio > 0.02`（待实测标定）时记 `schema_suspect` |
| 4 | `docs/21 §四` 熔断 | `schema_suspect` 达 N 次转 `schema_changed`，暂停自动采集并提示"平台可能改版，需要核对字段" |

**必须固定的三件事**（否则误报会淹没信号）：viewport 尺寸、滚动位置、加载完成条件（等 `load` + 关键元素出现，不按固定 sleep）。

**建议屏蔽动态区域**：时间戳、未读红点、随机推荐位，用 `clip` 排除或对区域做掩码后再比。

### 5.4 验收与风险

| 验收项 | 做法 |
|---|---|
| 同图零差异 | 同一张 PNG 比对 `changedPixels === 0` |
| 单像素差异 | 4×4 图改 2 个像素，`changedPixels === 2`；阈值调 0 后变 3（browse 同款用例） |
| 尺寸不一致 | 直接报错，不缩放 |
| 真实误报率 | 连续 7 天同一页面无改动，误报 ≤ 1 次；有改动时 `changedRatio` 能被人工确认 |
| 基线滚动 | `currentPath` 更新后，下次比对新基线 |

**风险**：像素比对对字体渲染、缩放比例、系统主题敏感；跨机器（不同 DPI）不可共用基线。基线必须按设备存，不能跨账号共用。

**实施记录（B-05，2026-11-17）**：

- 新增 `desktop/src/platforms/baseline-diff.ts`：`readPngHeader`/`assertPngLimits`（32 MiB、16 MP、索引色拒绝）、`decodePng`（从不缩放）、`comparePng`（YIQ 平方距离，`max_delta=35215*threshold^2`，默认 0.1；掩码跳过动态区）、`buildDiffPng`（变化纯红、未变化 10% alpha 淡灰）、`BaselineMonitor`（按区域存 PNG + `meta.json`；`changedRatio>0.02` 记 `schema_suspect`，连续 3 次才 `schema_changed_suggested`；稳定后滚动更新基线并清零；尺寸/scale 变化走 `rebaseRegion`，不硬比）、`schemaSuspectStopReason`。
- 新增 `desktop/src/platforms/baseline-capture.ts`：`BASELINE_REGIONS` 三个固定归一化区域（header/main/side），`maybeCapturePlatformBaseline` 每个 profile 每天首次采集前跑一次（`daily.json` 日戳；`OPS_PLATFORM_BASELINE_GUARD=0` 可关；捕获失败安静跳过），header 右上角 18%×60% 掩码屏蔽时间/未读红点。
- 接入：`main.ts` 的 v1 采集（身份核对后、`collect*` 前）与 v2 采集（身份核对后）各调用一次；巡检结果只落本地，`schema_suspect` 不触发暂停或熔断。
- 验证：`cd desktop; pnpm build; node --test test/baseline-diff.test.cjs` → 9/9 通过（同图零差异、4×4 改 2 明显 + 1 细微像素（阈值 0 变 3）、尺寸不一致报错、索引色/32 MiB/16 MP、diff 图、掩码、基线计数与 rebase、每日一次与捕获失败跳过）。
- 未完成：B-05.6（连续 7 天真实误报率观察）为 E，需真实账号连续 7 天同一页面采样；本次未执行，保持 blocked。

---

## 6 B-06 网络抓包与凭据脱敏

### 6.1 browse 怎么做

**采集预算**（`browse-capture/src/network/model.rs`、`mod.rs`）：

| 常量 | 值 |
|---|---|
| `MAX_ENTRIES` | 1000 条 |
| `MAX_BODY_BYTES` | 每 body 1 MB |
| `MAX_TOTAL_BODY_BYTES` | 总计 25 MB |
| 默认最长采集 | 30 分钟（`DEFAULT_MAX_DURATION_MS`） |
| 并发 finalizer | 4 |
| 超限行为 | 明确标注原因：`TOO_LARGE` / `BUDGET_USED` / `UNAVAILABLE` / `UNSUPPORTED_ENCODING` / `UNREDACTABLE` |

**脱敏三层**（`redaction.rs`）：

1. **名字匹配**：正则 `SECRET_NAME` 覆盖 `auth|authorization|cookie|credential|csrf|xsrf|token|secret|session|password|passwd|pwd|passcode|otp|code|api/access/refresh key|signature|sig`；命中的 header/query/JSON 字段值一律替换。
2. **一次性字段**：`ONE_TIME_FIELD` 覆盖 `password|passwd|passcode|passphrase|pwd|otp|totp|mfa/2fa/verification code|pin`，这类值**任意长度都替换**（不受最小长度限制）。
3. **值记忆**：被洗掉的值进 `known` 集合；同一值在别处（普通字段名、正文、URL path、日志）再次出现也会被替换。普通值需 `≥ 8` 字符才做子串替换（`MINIMUM_KNOWN_SUBSTRING_LENGTH`），避免 "abc" 这种短串误伤全文。

**URL 处理**：先拆 fragment → query → path；path 按 `/` 分段，`looks_like_token_segment()` 判定像 token 的段（长、随机、base64url 特征）才替换；query 按名字匹配；替换用哨兵 `__browse_redacted__` 防止 URL 编码把标记破坏，最后还原成 `[redacted]`。

**Body 处理**：JSON 递归洗；`application/x-www-form-urlencoded` 按表单洗；`multipart/form-data` 解析 boundary/name/filename 后洗；**解析不了就整个 body 丢弃**，并标 `UNREDACTABLE`——宁可少给数据，不给可能带凭据的原文。

**已知局限（browse 自己写在 README）**：普通名字下的值可能漏；`eval` 结果、console、页面文本与截图原样返回，不脱敏。

### 6.2 OPS 落点

**定位**：只作为**开发/运营期校准工具**，不进产品运行时。

| 用途 | 做法 |
|---|---|
| 字段口径核验 | 在测试账号上开一次抓包，导出笔记列表/数据面板接口，核对 `xhs.ts` / `wechat-mp.ts` 解析的字段与真实响应是否一致（字段名、类型、空值语义） |
| 改版定位 | 采集失败时抓一次，判断是接口变更还是页面结构变更，减少盲改 |
| 证据安全 | 若未来把抓包内容进 `browser-executor` 的 `reportEvidence`，必须先过 6.1 的三层脱敏；`snippet` 只存 300 字符（OPS 现状已是 300） |

**不能做**：把抓包能力开放给任意用户会话，或以抓包替代平台授权读取；`docs/07` 的合规边界不变。

### 6.3 验收与风险

| 验收项 | 做法 |
|---|---|
| token 不泄漏 | 构造响应含 `token` / `authorization` / `cookie` / `password`，输出中全部为 `[redacted]` |
| 短串不误伤 | 值为 `abc` 时正文中的 "abc" 不被替换（<8 且非一次性字段） |
| 一次性字段 | `otp=123456` 必须替换，即使只有 6 位 |
| multipart | 带文件上传的请求，`filename` 保留、`name` 匹配 secret 的 part 值替换 |
| 无法解析 | 返回 `UNREDACTABLE` 且 body 为空，不回传原文 |

**风险**：脱敏是"尽力而为"，不是数据边界；抓包文件本身要按敏感数据处理，落盘路径不能进仓库（`.gitignore` 已有 `.playwright-results`/`output` 分树规则，需另设目录）。

**实施记录（B-06，2026-11-17）**

- **定位不变：只做开发期工具，不进产品运行时。** 本包实现的是可独立测试的预算/脱敏库，没有把抓包能力接进 `browser-executor`、扩展或平台采集；`docs/07` 的合规边界不变。
- **B-06.1 采集预算**：`desktop/src/platforms/network-redaction.ts#NetworkCaptureBudget` 固定 `MAX_ENTRIES=1000`、单 body `1 MiB`、总 body `25 MiB`、默认 `30 分钟`、finalizer 并发 `4`；超限返回 `TOO_LARGE` / `BUDGET_USED`，显式 `stop()` 可记 `UNAVAILABLE` / `UNSUPPORTED_ENCODING` / `UNREDACTABLE`，不静默截断。
- **B-06.2 名字匹配**：`SECRET_NAME` 覆盖 auth/authorization/cookie/credential/csrf/xsrf/token/secret/session/password/passwd/pwd/passcode/otp/code/api/access/refresh key/signature/sig；真实抓包发现身份接口带明文 `phone` 后，补入 phone/mobile/email 等 PII 字段，命中的 header/query/JSON 字段值一律替换。
- **B-06.3 一次性字段**：`ONE_TIME_FIELD` 覆盖 password/passphrase/otp/totp/mfa/2fa/verification code/pin，**任意长度都替换**（`otp=123456` 也洗）。
- **B-06.4 值记忆**：被洗掉的值进 `known`；普通值需 ≥8 字符才做子串替换，`abc` 不会误伤正文。同一值在普通字段、JSON 正文、URL path 再次出现都会被替换。
- **B-06.5 真实抓包核对（2026-11-17，pass）**：用真实账号在登录态 Chrome 中走查，抓取 136 条请求（xhs 99 / wechat_mp 37，bodyBytes 650,050）。核对结论：
  - **小红书列表**：`POST /api/galaxy/v2/creator/note/user/posted` 的 `data.notes[]` 字段名、类型与 `xhs.ts#parsePostedNotesPage` 一致；`view_count/likes/collected_count/comments_count/shared_count` 均存在，`0` 保留为 0，`xsec_token` 已脱敏；`data.page=-1` 表示无更多页，`tags` 结构可用。未改 xhs 适配器。
  - **公众号发表记录**：`POST /cgi-bin/appmsgpublish` 的 `publish_page` 与 `publish_list[].publish_info` 都是嵌套 JSON 字符串；真实 `appmsg_info[]` 只带 `appmsgid/itemidx` 等标识，**标题、链接、删除态在 `publish_info.appmsgex[]`**；`publish_type=1` 时 `appmsg_info=[]`，旧解析会把已发表文章全部计入 `invalidRows`。
  - **公众号指标**：本账号 `appmsgex[]` 的 `read_num/like_num/old_like_num/share_num/comment_num` 缺失或为 `null`，不能推断成 0；解析保持 `null`（未知），不伪造 0。
  - **适配器修复**：`wechat-mp.ts#parsePublishPage` 改为按 `appmsgid+itemidx` 合并 `appmsg_info` 与 `appmsgex`，`appmsg_info` 为空时回退 `appmsgex`，并把 `link` 归一化为 `content_url`；原有 `appmsg_info` 带标题/指标的 fixture 继续兼容。新增真实结构回归测试，`platform-wechat-mp.test.cjs` 16/16。
  - **身份接口**：xhs `/api/galaxy/user/info`、公众号 `/cgi-bin/switchacct` 结构可读；xhs 返回的 `phone` 为明文，说明旧 `SECRET_NAME` 只覆盖凭据不覆盖 PII，已补 phone/mobile/email 并在 `network-redaction.test.cjs` 增加 PII 用例（11/11）。
  - **数据处理**：原始 `network.json` 仅用于本地核对，含 PII，未进仓库；核对完成后已删除（`ops-observe-*` 下 3 份 `network.json`）。报告与台账不写入手机号。
- **B-06.6 URL 与 body**：URL 先丢 fragment；query 按名字洗；path 按 `/` 分段，只有长度 ≥20 且具备 base64url 特征（≥32 或同时含数字/大小写）的段才替换；内部哨兵最后还原为 `[redacted]`。Body 的 JSON 递归洗、form 按表单洗、multipart 保留 filename 只洗 secret part；解析不了置空并标 `UNREDACTABLE`。`desktop/test/network-redaction.test.cjs` 10 用例覆盖以上全部。

**边界**：脱敏是尽力而为，不是数据边界；`eval`/console/页面文本/截图不在本模块范围内（browse 自己也原样返回）。抓包文件若未来落盘，必须放仓库外敏感目录，不能进 `.gitignore` 之外的仓库路径。

---

## 7 B-07 来源白名单与只读模式

### 7.1 browse 怎么做

**两道限制，作用在不同层**：

| 限制 | 作用对象 | 实现 |
|---|---|---|
| `allowedOrigins` | 导航、顶层文档、agent 打开的 tab/popup | `navigate` 前 `relay.navigation_refusal(&options, ...)`；工具描述里明说"Navigations outside the tab's domain allowlist are refused" |
| `readOnly` | **CDP 方法级**，不是页面级 | `guardrails::guard(method, params, read_only, page_urls)`：只读时只允许 `READ_ONLY_ALLOWED` 列表 + 各域 `.enable/.disable` 订阅 |

`READ_ONLY_ALLOWED` 的关键项（原文摘）：

```
Browser.getVersion, Target.attachToTarget/detachFromTarget/getTargetInfo/getTargets/setAutoAttach,
Page.getFrameTree/getLayoutMetrics/getNavigationHistory/getResourceTree/captureScreenshot/
     addScriptToEvaluateOnNewDocument/createIsolatedWorld/setLifecycleEventsEnabled,
Runtime.callFunctionOn/evaluate/getProperties/releaseObject/releaseObjectGroup/runIfWaitingForDebugger,
Accessibility.*, DOM.describeNode/getAttributes/getBoxModel/getContentQuads/getDocument/
     getFrameOwner/getNodeForLocation/querySelector/querySelectorAll/resolveNode,
Network.getAllCookies/getCookies/Storage.getCookies,
Emulation.setEmulatedMedia/setFocusEmulationEnabled, Network.setCacheDisabled
```

**安全边界要如实标注**：`readOnly` 仍允许 `Runtime.evaluate` / `callFunctionOn`，也就是说只读 tab 上仍能读页面一切、以页面身份发请求、改页面（README 原话："`eval` and `webmcp` still run JavaScript in the page... guardrails, not a data boundary"）。这是**有意设计**：只读是"别乱跑"，不是"数据隔离"。

**cookie / storage 的作用域**：以 `TabCdp::page_urls()` 为准——本 tab + 它的 opener + 它的 popup + 同 group 的 relay tab。`scope_result` 会把 `Network.getCookies` 的结果按这些 host 过滤；`Network.setCookie` 只能写这些 host。

**relay 入口的三道校验**（`origins.rs`）：

1. `Host` 头必须是 `localhost` / `127.0.0.1` / `::1` / 本机 host，端口必须等于实际端口；
2. `Sec-Fetch-Site` 只接受 `none` / `same-origin` / 空，跨站请求拒绝；
3. WebSocket `Origin` 必须是已知扩展 ID（unpacked 固定 ID + 商店 ID + `OPENCODE_BROWSER_EXTENSION_ORIGINS`），且只接受 `chrome-extension://` 形式、ID 字符集为 `a-p`。

### 7.2 OPS 落点

`desktop/chrome-extension/README.md` 已把"正式版按站点范围收敛（W04/W05）"列为待办；这一条就是具体实现模型。

| 改动 | 文件 | 说明 |
|---|---|---|
| 每 tab 的 origin 集合 | `desktop/src/browser-bridge.ts` | 派发 `navigate` 前校验目标 origin 是否在会话允许集合；集合来自 `platforms/*.ts` 的域名常量与用户授权 |
| 只读模式 | 同上 + 扩展 | 采集会话只允许 `observe` / `observe_frames` / `extract` / `screenshot` / `tabs_list`；`click` / `type` / `navigate` 一律 `browser_action_unsupported` |
| 写模式 | 同上 | 发布/登录会话才允许写动作；写动作仍受 D-117 逐张执行约束 |
| 请求级 | 注意 | 与 browse 一样，origin 白名单**不过滤页面自身发出的 fetch/XHR/图片/iframe**；OPS 若需要，只能在扩展层用 `webRequest` 另行处理，不要把它说成"数据不出域" |

### 7.3 验收与风险

| 验收项 | 做法 |
|---|---|
| 越权导航 | 只允许 `mp.weixin.qq.com` 的会话去 `https://example.com`，返回拒绝且不打开 tab |
| 只读拒绝 | 只读会话发 `click`，返回 `browser_action_unsupported`，扩展侧也拒绝（双端都要测） |
| cookie 作用域 | 只读会话读 cookie，结果只含允许 host |
| 伪造 Origin | 用非扩展 Origin 连本地桥端口，握手被拒 |

**风险**：origin 白名单是"防乱跑"，不是"防泄漏"；OPS 的越权风险仍要靠服务端鉴权与工作区隔离（`AGENTS.md` 已列），不能拿这个替代。

**实施记录（B-07，2026-11-17）**

- 桥侧：`browser-bridge.ts` 新增 `BridgeOptions.readOnly/allowedOrigins`、`setAccessMode()`、`accessMode()`。`dispatch` 在登记动作检查后先做两道：只读会话拒绝 `navigate/click/type/handoff_request`（稳定码 `browser_read_only`）；`navigate` 的目标 origin 必须精确命中白名单（`browser_origin_not_allowed`），拒绝发生在账本记录与 `command` 信封之前，不会打开 tab。`activate_tab` 只切前台、不改页面，保留在只读集。
- 扩展第二道：`background.js` 收到 `page_status` 的 `op:'mode'` 后持久化 `access_mode`（`read_only/allowed_origins`），SW 重启从 `chrome.storage.local` 恢复；`handleCommand` 对只读会话的写动作回 `read_only`；`actionNavigate` 在 `chrome.tabs.update` 之前校验 `parsed.origin`，越权回 `origin_not_allowed`。桥在配对后（仅配置非默认时）与 `setAccessMode` 时下发 mode 信封。
- 配置：产品入口 `createBridge()` 读 `OPS_BROWSER_READ_ONLY=1` 与 `OPS_BROWSER_ALLOWED_ORIGINS`（逗号分隔，裸 host 按 https 归一化）；默认关闭，保持旧行为。
- 边界：桥没有 cookie/storage 动作（比 browse 的 `READ_ONLY_ALLOWED` 更窄），因此“cookie 只含允许 host”在 OPS 不适用也不新增；OPS 用 Native Messaging 固定信封，不是 browse 的本地 WebSocket relay，`Origin` 三道校验不直接适用，桥仍只监听 `127.0.0.1` 且只接受宿主单连接。
- 明确不宣称：origin 白名单只防乱跑，不是防泄漏；不过滤页面自身发出的 fetch/XHR/图片/iframe，数据边界仍靠服务端鉴权与工作区隔离。

---

## 8 B-08 CDP 硬禁区清单

### 8.1 browse 怎么做

`guardrails.rs` 里 `ALWAYS_BLOCKED` 是硬编码、无环境变量可解的黑名单：

| 方法 | 拒绝理由（原文意译） |
|---|---|
| `Network.clearBrowserCookies` | 会把用户所有站点登出 |
| `Network.clearBrowserCache` | 清空整个浏览器缓存 |
| `Storage.clearCookies` | 同上，登出所有站点 |
| `Network.deleteCookies` | 删用户 cookie，可能登出 |
| `Storage.clearDataForOrigin` | 抹掉站点的 cookie 与存储 |
| `Storage.clearDataForStorageKey` | 同上 |
| `Browser.close` | 关闭用户浏览器 |
| `Browser.grantPermissions` | 授予站点用户从未批准的权限 |
| `Browser.setPermission` | 未经批准改站点权限 |
| `Browser.resetPermissions` | 重置用户站点权限 |

另有三类额外限制：

- `WebAuthn.*` 整域禁止（不许驱动 WebAuthn，不许加虚拟认证器）；
- `Page.bringToFront` 默认禁止（会把用户窗口抢到前台），除非 `OPENCODE_BROWSER_ALLOW_FOREGROUND=1`；
- 受限 scheme：`file / chrome / chrome-extension / chrome-untrusted / chrome-search / devtools / view-source / edge / brave / opera / vivaldi / filesystem` 不能打开；`about:` 只允许 `blank` 与 `srcdoc`；`Network.loadNetworkResource` 只允许本 tab 页面 host（否则等于带用户凭据绕过同源策略）。

**关闭页面也走"释放"而非"删除"**：`Target.closeTarget` / `Page.close` 对借出的 tab 只做 `close_or_release`，不真正关闭用户页面。

### 8.2 OPS 落点

OPS 的浏览器桥不接受 CDP，所以这套清单**不直接适用**；但 `desktop/src/computer-worker/policy.js` 已有 UIA 版硬禁区，两者可以对齐成一份"本机能力硬禁区总表"：

| 域 | OPS 现状 | 建议 |
|---|---|---|
| 浏览器 | 桥只允许 8 个动作 | 在 `browser-bridge.ts` 增加"永不允许"注释块，列出禁用能力（清 cookie、清缓存、关浏览器、改权限、WebAuthn、file/chrome 页面），防未来新增动作时误开 |
| 电脑控制 | `computer-worker/policy.js` 有 `isHardForbidden` | 保持；把 8.1 的浏览器清单并进同一份文档或同一张表，避免两套口径 |
| 本地文件 | browse 用 `OPENCODE_BROWSER_FILE_ROOTS` 限制读写根 | OPS 若做文件类动作，沿用"显式根目录白名单"而不是任意路径 |

### 8.3 验收与风险

这条主要是**防回归**：新增任何动作时，PR 必须回答三个问题——会不会清用户状态、会不会改用户权限、会不会打开浏览器内部页面。三者有任一为"会"，拒绝该动作。

**实施记录（B-08，2026-11-17）**

- **B-08.1 浏览器硬禁区**：`browser-bridge.ts` 新增 `HARD_FORBIDDEN_BROWSER_CAPABILITIES`（11 项：清 cookie/缓存、删 cookie、清站点存储、关浏览器、授予/改/重置权限、WebAuthn、抢前台、带凭据读任意资源），并注明"任何一项不得进入 `ALLOWED_ACTIONS`，也不得在扩展 `ACTIONS` / 服务端 `browserCommandActions` 登记"。桥仍只接受固定动作集、不接收 CDP；`navigate` 只允许 http(s)，`tabs_list` 过滤非 http(s) 内部页，动作前再次校验 `tab_not_http`。
- **B-08.2 本机能力硬禁区总表**：浏览器清单与 `desktop/src/computer-worker/policy.js#HARD_FORBIDDEN`（winlogon/csrss/lsass/credential/vault/uac 等）合并记录，保持两套口径一致；UIA 词表不因本次改动放宽。
- **B-08.3 本地文件边界**：OPS 当前没有任意路径文件读写动作；未来若做，沿用 browse 的 `OPENCODE_BROWSER_FILE_ROOTS` 思路——显式根目录白名单，而不是接受任意路径。
- **B-08.4 三问闸门**：新增动作前必须回答"会不会清用户状态、会不会改用户权限、会不会打开浏览器内部页面"，任一为"会"即拒绝；该三问同时写进本节与 `docs/08`。
- **B-08.5 审计锚点**：`desktop/test/hard-boundaries.test.cjs` 断言硬禁区清单与三个登记表互斥、URL 仅 http(s)、UIA 词表保留、当前无文件动作、文档三问存在。

**边界**：桥不接收 CDP，所以 browse 的 `guardrails.rs#ALWAYS_BLOCKED` 不能逐条"实现"成代码拦截；本包做的是**清单、注释与防回归测试**，不是新增一套 CDP 运行时守卫。`Page.bringToFront` 在 OPS 的等价物是 `activate_tab`，只允许本机用户"查看操作"触发，服务端 Agent 动作白名单不含它。

---

## 9 B-09 标签页生命周期

### 9.1 browse 怎么做

**只跟踪 agent 自己开的 tab**（`tab-cleanup.ts`）：`track()` 只对 relay 的 `tabs.create` 调用；用户借出的 tab 永不自动关。

**"被碰过"的定义**：agent 给该 tab 发过命令，或用户切到该 tab（`touch()`）。默认闲置 **10 分钟** 关闭（设置页 10/30/60/never，常量 `DEFAULT_IDLE_MINUTES`）。

**清理时的保护条件**（任一命中就跳过）：

- 是当前焦点窗口的活动 tab；
- `tab.pinned`；
- 正在出声（`tab.audible`）；
- `guards` 注册的检查为真——handoff 等待中、录制中；
- 调用方显式命名的 tab（如 `work-mail`，`TabIdentity.chosen()`）——这种 tab 只由 agent 或用户主动关。

**关 tab 的顺序**（这段是真正容易踩坑的地方）：

1. 如果是"最后一个窗口的最后一个 tab"，先开一个替代 tab（或普通窗口）：Windows/Linux 上关最后一个 tab 会退出整个浏览器；macOS 不需要。
2. 如果 tab 在 agent 的 group 里，先 `chrome.tabs.ungroup`，再 `chrome.tabs.remove`；因为 Chrome 在"关闭最后一个 tab 的窗口"时会保留已保存的 group，而 ungroup 到空一定会删组。
3. 失败时回滚 `chrome.tabs.group({ tabIds, groupId })`。
4. 关闭串行执行（`serialQueue`），并加超时：`CLOSE_TIMEOUT_MS = RESTORE_QUERY_MS * 5`，查询类 2 s。超时按失败处理，不阻塞后续关闭。

**持久化与浏览器重启**：

- `chrome.storage.local` 存 `{ tabId: { touched } }`；"是否同一浏览器会话"用 `chrome.storage.session` marker 判断。
- 浏览器重启后 tab id 全变：`onStartup` 清空列表。
- 扩展重载/更新时 tab id 不变：只信任"仍在自有 group 里"的 tab（restore 时 `tabs.query` + `tabGroups.query` 双重校验，任一超时按"没有"处理）。

**稳定 tab id**（`tab-identity.ts`）：`browseId`（不透明 id）、`browseAgent`（"1" 表示 agent 开的）、`browseChosen`（调用方命名的 id）按 tab id 存在 `chrome.storage.local`。所有读写串行，读取超时视为"未知"而不是"没有"，写入前 generation 校验，避免旧任务覆盖新状态。

**调试器附着**（`debugger-hub.ts`）：

- Chrome 每个扩展每个 tab 只允许一个 `chrome.debugger` 附着；附着用 `chrome.debugger.attach({ tabId }, "1.3")`。
- 报 "already attached" 时用 `Target.getTargetInfo` 探测是不是自己（DevTools 或其他扩展也会占用）；不是自己就明确提示用户关掉 DevTools。
- Service Worker 重启后附着仍在但内存丢失：`restore()` 读存储的 `{tabId,url}`，先 detach 再 attach（清掉旧 worker 留下的半截状态：未应答的 dialog、暂停的子 target），且只在 URL 一致时重附，避免 tab id 被别的页面复用。
- 持久化写入串行，避免旧列表后写覆盖新列表。

**标签组**（`grouping.ts`）：每个 agent session 一个组（组 id 存在 storage，SW 重启不分组），或"每个窗口一个共享组"标题 `Agents · N`，默认折叠；handoff 时展开，完成后折叠。

### 9.2 OPS 落点

OPS 现状不是"agent 开 tab"，而是 `platform-profile.ts` 按连接命名空间建持久 profile，`platform-worker.ts` 跑采集，`:platforms/*` 适配。可借鉴的是**回收与身份**，不是分组 UI：

| 改动 | 文件 | 说明 |
|---|---|---|
| 采集窗口闲置回收 | `desktop/src/platform-worker.ts` | 采集任务结束后，窗口闲置 N 分钟自动关闭；登录会话窗口与"等待扫码"窗口注册 guard，永不自动关 |
| 稳定会话身份 | `desktop/src/platform-profile.ts` | 连接名空间已有目录级身份；补齐"运行期 tab/window 身份"映射，避免 profile 目录与窗口错配（`docs/21 §十五 缺陷三` 就是这类问题） |
| 关闭顺序 | `platform-worker.ts` | 若采集窗口是最后一个窗口，先开替代窗口再关，避免退出 Electron 主进程或浏览器 |
| 清理与撤销 | `docs/21 §六/§九` | 已有"撤销连接清理 profile"与"无主 profile 扫描"；把窗口关闭失败也纳入清理报告，避免"目录删了但窗口还挂着" |
| 调试器冲突 | 若 B-02 走 debugger | 采集期间若检测到 DevTools 或其他扩展占用，明确失败并提示，不要静默重试 |

### 9.3 验收与风险

| 验收项 | 做法 |
|---|---|
| 借出会话不关 | 用户手动打开的采集窗口，闲置 10 分钟不被关 |
| guard 生效 | 扫码等待中的窗口，闲置 60 分钟不被关 |
| 最后窗口 | 只有一个采集窗口时关闭，主进程/浏览器不退出，且有替代窗口 |
| 重载恢复 | 扩展重载后，采集中的 tab 仍能被识别（身份不丢） |
| 冲突提示 | 人为用 DevTools 打开同一 tab，采集返回明确错误码，不无限重试 |

**风险**：OPS 的采集窗口生命周期与服务端 `sessionTtlObserved`、`login_required` 状态强耦合；自动回收窗口可能让"会话仍有效但窗口没了"被误判为登录失效，必须区分"窗口关闭"与"session 过期"。

**实施记录（B-09，2026-11-17）**

- **OPS 现状先对齐**：OPS 不是"agent 开 tab"。采集/登录由 `platform-worker.ts#buildLaunchArgs` 以独立 profile 启动 Chrome/Edge，带 `--disable-extensions` 与 `--remote-debugging-pipe`；`main.ts` 在每次采集/登录的 `finally` 里 `cdp.close()`，任务结束即关闭浏览器，**当前没有"闲置窗口"可回收**，也没有标签组。因此本包不把 browse 的 `tab-cleanup.ts` 直接搬进运行时，而是把回收/身份/冲突策略固化成可审计的策略库，供未来复用采集窗口时接入。
- **B-09.1 闲置回收**：新增 `desktop/src/platforms/tab-lifecycle.ts#TabLifecycle`，默认闲置 10 分钟；`shouldClose` 只在 idle 达标时返回 `close:true`。当前运行时的等价行为是"任务结束立即关闭"，比闲置回收更激进，不会留下窗口。
- **B-09.2 保护条件与 guard**：`shouldClose` 依次跳过 `not_agent_tab` / `chosen_tab` / `active_tab` / `pinned` / `audible` / `guarded` / `not_idle`；`addGuard/removeGuard` 支持 `handoff_waiting`、`login_waiting`、`recording` 等理由。OPS 登录等待由 `activeLogin` 单实例控制，不会自动关；策略库把"扫码等待/录制 guard"显式化，未来接入时直接复用。
- **B-09.3 稳定身份**：`TabIdentityStore` 存 `browseId/browseAgent/chosen/generation`；同代允许覆盖、旧代写入拒绝；读取超时返回 `unknown` 而不是 `absent`；`onStartup`/`clearOnStartup` 清空，扩展重载用 `trustIfInGroup` 双重校验。OPS 现有的 profile 目录身份（`platform-profile.ts#verifyProfileMeta`）保持不变。
- **B-09.4 关闭顺序**：`planClose` 输出 `open_replacement → ungroup → remove → regroup_on_failure`（最后窗口才开替代页，组内才 ungroup），`serial:true`，`timeoutMs = RESTORE_QUERY_MS * 5 = 10000`；调用方超时按失败处理并继续队列。OPS 采集浏览器是独立进程，关闭它是预期行为，不会退出 Electron 主进程。
- **B-09.5 清理与撤销**：沿用 `platform-profile.ts#removeConnectionNamespace` / `#orphanConnections` 与 `main.ts#clearOrphanProfiles` 的既有清理报告；策略层 `planClose` 对不存在的 tab 返回 null，单条失败不阻塞后续。
- **B-09.6 调试器冲突**：`classifyDebuggerAttachFailure` 只在确认"already attached 是自己"时 `reattach`，否则返回 `debugger_conflict` 且 `retryable:false`，提示用户关 DevTools；`debuggerRestorePlan` 仅在 URL 一致时 `detach → attach`，避免 tab id 复用误附。OPS 当前用 `--remote-debugging-pipe` 且只 attach 自己启动的浏览器，不接 `chrome.debugger`；该策略留给 B-02B。
- **B-09.7 标签组**：`groupPlan` 按 session 复用/新建组，handoff 时展开、完成折叠；OPS 当前没有标签组 UI，不强行引入。
- **边界**：这是策略库 + 审计锚点，不是"已经接管采集窗口生命周期"；`tab-lifecycle.ts` 不被 `main.ts`/`platform-worker.ts` 引用，运行时行为不变。若未来复用采集窗口，必须先在 `docs/90` 登记生命周期变更，再接 `TabLifecycle`。

---

## 10 B-10 配对与握手

### 10.1 browse 怎么做

**短码**（`pairing.rs`）：

| 项 | 值 |
|---|---|
| 字母表 | Crockford base32（`0123456789ABCDEFGHJKMNPQRSTVWXYZ`） |
| 长度 | 8 位，展示为 `ABCD-EFGH` |
| 规范化 | 去空白与 `-`，转大写，`I/L → 1`，`O → 0` |
| TTL | 10 分钟；打包给未安装扩展的场景 60 分钟 |
| 存储 | **只存 PBKDF2-SHA256(code, "{context}\|code", 100000) 的 hex**，不存明文 |
| 并发 | 最多 5 个 pending code，超出丢最旧 |
| 失败 | 连错 5 次（`MAX_PAIRING_FAILURES`）清空所有 pending code |
| 一次性 | 用掉即删（`consume_pairing_code`） |
| 写并发 | 两文件共用一个进程级 `Mutex`，避免"读-改-写"丢条目 |

**交换**（`ecdh_exchange`）：P-256 临时密钥，公钥为 65 字节未压缩点（`0x04 || X || Y`），base64url 传输；`shared = ECDH(secret, peer)` 取 32 字节原始共享密钥。

**会话密钥与 token**：

```rust
// session key = HMAC(codeKey, context|session|endpoint|extNonce|relayNonce|extKey|relayKey || ecdhSecret)
pub fn pairing_session_key(material: &str, secret: &[u8], transcript: &Transcript) -> [u8; 32]

// token 是 32 随机字节的 base64url（43 字符），用会话密钥 XOR 掩码包裹传输
pub fn wrap_token(session_key: &[u8], token: &str) -> String
```

**每次连接的互证**：`HMAC(token, "context|role|endpoint|peerNonce|ownNonce")`，角色区分 relay/extension，nonce 每连接新生成。token 存于浏览器侧，relay 侧按 profile key 存 `{token, paired_at, last_seen, id, name}`。

### 10.2 与 OPS 现有桥的差异

| 维度 | OPS 现状（`browser-bridge.ts` / `host.js` / `chrome-extension/README.md`） | browse | 结论 |
|---|---|---|---|
| 短码作用 | **只供人工核对，不是认证凭据**（README 明写） | 短码是认证凭据，PBKDF2 慢哈希存储 | 不照搬；OPS 的设计更稳（短码泄漏不等于可配对） |
| 会话密钥 | HMAC-SHA256 + v2 用 HKDF-SHA256 按 salt 派生 | ECDH P-256 + HMAC 派生 | 可选借鉴 ECDH，但收益有限 |
| 防重放 | `seq` 单调 + `deadline_at` + `request_id` | nonce 互证 | OPS 已覆盖 |
| token 传输 | —（OPS 用配对绑定实例） | XOR 掩码包裹 | 若未来需要下发 token，可借鉴 |
| 失败处理 | 未见失败计数 | 5 次清空所有 pending | 可借鉴（低成本） |
| 写并发 | 未见 | 单 Mutex 串行 | 可借鉴（低成本） |

### 10.3 OPS 落点

只建议两条低成本改动，不动现有认证模型：

1. `desktop/src/browser-bridge.ts` + `desktop/src/native-host/host.js`：配对短码失败计数，连续 N 次（建议 5）作废所有 pending 配对并记日志，防止在线爆破。
2. 配对文件读写加串行队列（OPS 已有 `serialQueue` 同款工具可复用），避免并发配对丢条目。

### 10.4 验收与风险

| 验收项 | 做法 |
|---|---|
| 连错作废 | 连续 5 次错误短码后，原正确短码也失效，必须重新生成 |
| 并发配对 | 两个扩展同时配对，两条记录都在，不丢 |
| 不回退安全 | 短码仍不作为认证凭据，拿到短码无法单独完成配对 |

**风险**：改动落在 OPS 桥的核心认证路径，且该文件当前有未提交改动；实施前必须先确认那些改动的归属与状态（`AGENTS.md` 要求不覆盖他人在途工作）。

**实施记录（B-10，2026-11-17）**

- **先确认边界**：OPS 的短码只供人工核对，不是认证凭据。`browser-bridge.ts#confirmPairing()` 没有 `code` 参数；配对成立靠"宿主实例 ID + 扩展实例 ID + 用户在诊断窗点击确认 + 5 分钟有效"，拿到短码无法单独完成配对。因此 browse 的"短码 PBKDF2 慢哈希 / XOR token 包装 / ECDH"在 OPS **不适用也不引入**。
- **B-10.1 失败计数**：新增 `desktop/src/platforms/pairing-guard.ts#PairingAttemptGuard`，`MAX_PAIRING_FAILURES=5`；连续 5 次失败作废全部 pending 并锁定，只有显式 `reset()` 才解锁；成功清零。**当前未接入运行时**——OPS 没有"输入短码"入口，强行给 `confirmPairing` 加失败计数只会让本地进程用无效调用锁死配对 UI，反而降低可用性。该模块是"未来若新增短码/口令入口"的强制前置件。
- **B-10.2 过期剔除**：`pendingCount(now)` 过滤过期 pending，作废计数只统计仍有效的 pending。
- **B-10.3 写并发**：新增 `SerialQueue`，读-改-写严格串行，任务异常不阻塞后续（测试用 5 个并发任务验证 state=5 且顺序稳定）。OPS 现有 `host.js#writeState` 是 `writeFileSync(tmp)+rename` 原子写，桥的配对状态在内存单线程事件循环内；本模块不替换既有写路径，只作为未来落盘队列的工具。
- **B-10.4 不回退安全**：`confirmPairing` 签名保持无 `code` 参数；桥源码不出现 `ecdh`/`wrap_token`/`PBKDF2`；扩展 README 的"短码只供人工核对，不是认证凭据"保持不变。
- **B-10.5 测试与文档**：`desktop/test/pairing-guard.test.cjs` 覆盖连错作废、成功清零、显式解锁、过期剔除、串行不丢条目、短码非凭据。

**边界**：本包不改变现有认证模型，也不宣称"已给 OPS 配对加了在线爆破防护"——OPS 当前没有可爆破的短码入口；防护工具存在，但未接管运行时。

---

## 11 B-11 脚本沙箱（execute）

### 11.1 browse 怎么做

`browse-script/src/engine.rs` 的约束模型：

| 项 | 值 / 做法 |
|---|---|
| 执行隔离 | 每次 execute 一个独立线程（`stack_size = 8 MB`），独立 QuickJS `Runtime` |
| 内存 | `runtime.set_memory_limit(64 MB)` |
| 栈 | `set_max_stack_size(1 MB)` |
| CPU 切片 | `CPU_SLICE = 2 s`，超时由 `set_interrupt_handler` 中断 |
| 取消 | `cancel: Arc<AtomicBool>`，中断处理里优先判取消 |
| 阻塞调用 | 同步等待浏览器时**重置切片**（等待时间不算 CPU 时间） |
| 死锁检测 | `pending` 集合为空但未 `finish` → 终止并给出可读原因："等待一个永远不会有结果的 promise" |
| 与浏览器交互 | 只能通过 host 函数：`host.async(op, json) → id`、`host.cancel(id)`、`host.sync(op, json)`、`host.log()`、`host.finish(json)` |
| 引擎内能力 | 无 Node、无网络、无文件（除显式 file roots） |
| 结果上限 | eval 结果超过 100k 字符截断 |
| 保存状态 | 取消时仍尝试 `saveState()`（`saving` 标志下只受 CPU 切片约束） |

### 11.2 OPS 落点

**结论：不引入。** OPS 桥的红线是"不接受任意 JS、CDP 方法或远程下发的执行逻辑"（`desktop/chrome-extension/README.md` 原文），execute 模型与这条直接冲突。

只有在未来要做"用户自定义采集脚本"时，才把它的**约束清单**当设计参考：独立进程/线程、内存上限、CPU 切片、同步等待不计时、无网络无文件、结果截断、可取消且能保存中间状态。

### 11.3 风险

即便做了沙箱，`execute` 仍是"以内核身份执行用户代码"；QuickJS 沙箱在 browse 文档里也明确写"沙箱不是边界（not a boundary）"。OPS 不应把它当成权限隔离手段。

**实施记录（B-11，2026-11-17）**

- **结论不变：不引入 execute。** OPS 桥只执行登记动作，不接受任意 JS、CDP 方法或远程下发的执行逻辑（`desktop/chrome-extension/README.md` 原文）。QuickJS 的独立线程/64 MB/2 s 切片/取消/结果截断再完善，也改变不了"以内核身份执行用户代码"的事实，不能作为权限隔离手段。
- **B-11.1 动作面守卫**：桥 `ALLOWED_ACTIONS`、扩展 `ACTIONS`、服务端 `browserCommandActions` 均无 `execute` / `eval` / `run_script` / `execute_arbitrary_js`；`background.js` 无 `eval(` / `new Function`。
- **B-11.2 未来若做**：只把 §11.1 的约束清单当设计参考（独立进程/线程、内存上限、CPU 切片、同步等待不计时、无网络无文件、结果截断、可取消且能保存中间状态），且必须先在 `docs/90` 登记新的安全边界；不得用"沙箱"包装成权限隔离。
- **B-11.3 审计测试**：`desktop/test/script-sandbox-gate.test.cjs` 断言三处动作表与源码无 execute；文档结论存在。

---

## 12 B-12 扩展冲突驱逐、演示录制与标签组

### 12.1 扩展冲突驱逐（`page-status.ts#evictForeignFrames`）

**为什么需要**：其他扩展注入的 `<iframe>` 会让 Chrome 拒绝 `chrome.debugger` 命令，或直接把调试器 detach。browse 在 agent `running` 时主动移除这些 frame。

**识别规则**（原样）：

```ts
tag.startsWith("com-1password-") ||
element.hasAttribute("data-onepassword-extension") ||
element.hasAttribute("data-lastpass-root") ||
element.id.startsWith("bitwarden-")
// 或 iframe/frame/object/embed 的 src/data 以 chrome-extension:// 开头且不是自己
```

递归进入 open shadow root（1Password 的 UI 在 closed shadow root，直接删宿主元素）。

**时机**：只在 `running` 时删；`attached`（用户借出）与 `waiting`（等用户）时保留——因为登录时用户正需要密码管理器。

**OPS 落点**：如果 B-02 走 `chrome.debugger`，这条是**必需**的，否则采集会被密码管理器/其他扩展随机打断；如果保持 content script 注入，则不需要。落点文件：`desktop/chrome-extension/background.js`（动作执行前清理）+ `desktop/test/browser-bridge.chrome.e2e.cjs`（构造一个假扩展 iframe 验证）。

### 12.2 演示录制（`browse-relay/src/demonstrate.rs`）

用户点"演示一遍"，browse 在其操作期间录制**步骤语义**而非原始事件：

- 监听装在**isolated world**，页面看不到全局与被改写的函数；
- 点击：从 `composedPath` 找最近的可操作元素（`button / a[href] / summary / [role=button|link|tab|menuitem]`）；
- 生成 `selector` 的优先序：`id` → `[data-testid]` / `[data-test]` / `[name]` / `[aria-label]`（且必须 `querySelectorAll` 唯一）→ 逐级 `parent > tag:nth-of-type(n)`；
- 同时记录 `role` 与 `name`（`aria-label` → `aria-labelledby` 文本 → `textContent` 截 120 字符）；
- 输入：生成 `fill`，`type=password` 的值置空并标 `redacted: true`；
- 每步通过一个 pending `evaluate` 立即回传，避免导航把未返回的步骤丢掉；
- 另有录屏（CDP screencast → mkv）用于人工核对。

**OPS 落点（高价值、低风险）**：做成"适配器录制器"——运营在公众号后台/小红书创作中心手动走一遍"打开列表 → 翻页 → 取标题/阅读数"，录制器输出步骤 JSON（selector + role + name + 脱敏后的输入），开发据此生成 `platforms/xhs.ts` 的步骤常量。它只用于**开发期生成代码**，运行时不执行录制产物，因此不触碰"任意 JS"红线。

### 12.3 标签组（`grouping.ts`）

会话级组与窗口级共享组两种模式，组 id 存 storage（SW 重启后同会话继续用同一组），标题 `Agents · N` 随 tab 数更新，默认折叠，handoff 时展开。OPS 多租户下每个工作区/账号一个组也可用，但优先级低（用户对浏览器标签栏控制欲强，分组可能被视为打扰）。

**实施记录（B-12，2026-11-17）**

- **B-12.1 外部扩展 frame 驱逐**：新增 `desktop/src/platforms/demo-recorder.ts#isForeignFrame / evictForeignFrames / shouldEvictForeignFrames`，逐条覆盖 1Password（标签前缀 `com-1password-` + `data-onepassword-extension`）、LastPass（`data-lastpass-root`）、Bitwarden（`bitwarden-` id 前缀）、非自己的 `chrome-extension://` iframe/frame/object/embed；递归 open shadow root，closed shadow root 靠宿主特征删除；只在 `running` 驱逐，`attached/waiting/recording` 保留密码管理器。**当前未接入扩展运行时**：OPS 走 content script 注入，不依赖 `chrome.debugger`，因此没有"外部 frame 让调试器命令失败"的问题；若 B-02B 改走 debugger，必须先在动作前接入本函数。
- **B-12.2 selector 生成**：`buildSelector` 按 id → 唯一 `data-testid` / `data-test` / `name` / `aria-label` → 逐级 `tag:nth-of-type(n)`；重复属性不唯一时退回路径，避免录出"匹配到多个元素"的坏 selector。
- **B-12.3 步骤语义与脱敏**：`recordClick` 从 composedPath 找最近的可操作元素（`button/a[href]/summary/role=button|link|tab|menuitem`），同时记 role 与 name（aria-label → aria-labelledby 文本 → textContent 截 120）；真实页面菜单多为 span/div，找不到可操作祖先时回退到最近的有文本元素，空白元素不记录；`recordInput` 生成 `fill`，`type=password` 的值置空并标 `redacted:true`。步骤 URL 只保留 origin+pathname，公众号 `token` query 不落盘。
- **B-12.4 立即回传**：`DemoRecorder` 每步入内存队列，调用方 `drain()` 立即取走，避免页面导航丢掉未返回步骤。录制监听若接入扩展，必须放 ISOLATED world（页面看不到全局），且录制产物只供开发期生成适配器常量，运行时不执行。
- **B-12.5 标签组**：复用 B-09 的 `groupPlan`（session 复用/新建、handoff 展开、完成折叠）；当前不引入分组 UI。
- **B-12.6 真实页面录制（2026-11-17）**：在用户可见的原生 Chrome 窗口（`desktop/scripts/open-recorder-chrome.cmd`，真实登录态）用 OS 级点击走查，采集到 4 个真实步骤：小红书 `笔记管理`、`数据看板`、`内容分析`，公众号 `数据分析`；selector/role/name 均来自真实 DOM，URL 已裁成 origin+pathname。点击由 `cu.click` 在可见桌面发出，不是扩展合成事件，也不是 CDP 自动点击；`isTrusted` 语义未改变。录像同时验证 `nearestActionable` 的 span/div 回退，`demo-recorder.test.cjs` 8/8。
- **B-12.7 测试与文档**：`desktop/test/demo-recorder.test.cjs` 覆盖识别、状态门、shadow root 驱逐、selector 优先序、role/name、path 最近可操作元素、password 脱敏、队列 drain。

**边界**：驱逐与录制都是策略/算法库，未接入扩展运行时；OPS 的 content script 路线不触发 debugger 冲突。演示录制只用于开发期，不进产品运行时，也不触碰"任意 JS"红线。

---

## 13 与 OPS 现有桥的逐维差异

| 维度 | OPS 现状 | browse | 结论 |
|---|---|---|---|
| 形态 | 自研 MV3 扩展 + Native Messaging host + Electron 桥 | Rust relay + 扩展 + MCP server | OPS 更轻，依赖更少 |
| 动作面 | 8 个登记动作，封闭白名单 | 20+ 工具，含 `execute` / `eval` | OPS 更窄更安全 |
| 认证 | 短码人工核对 + HMAC + HKDF v2 + seq 防重放 | PBKDF2 短码 + ECDH + token + nonce 互证 | 各有所长，不必替换 |
| 幂等 | 命令账本 + `unknown_outcome` + 证据上报 | 无对应（面向交互，不面向队列） | OPS 更适合产品化 |
| 服务端调度 | 有 claim/租约/回执/证据 | 无 | OPS 不可被替代 |
| 浏览器能力 | 注入式 observe/click/type/extract | CDP 级输入/截图/网络/录屏 | browse 更深，但用不上全部 |
| 安全边界 | 不接收任意 JS/CDP | `execute` 沙箱 + `eval` | OPS 更严格 |
| 分发 | 扩展在仓库内，按 `chrome-extension/README.md` 的 W02 口径以开发者模式加载，不随产品分发 | 商店扩展 + 二进制自动更新 | OPS 可控性更好 |
| 上游治理 | 自有 | 不接受 PR，自动更新 | OPS 不受制于人 |

**一句话**：browse 是"给个人把真实浏览器借给 agent"的成熟工具；OPS 需要的是"多租户、可审计、逐张执行的本机采集与发布桥"。前者不能替换后者，但前者在**单机交互细节**上比 OPS 走得远，值得按本文逐项吸收。

---

## 14 落地顺序

### 14.1 P0（先做，风险低、收益直接）

| 顺序 | 项 | 理由 | 依赖 |
|---|---|---|---|
| 1 | B-03 风控页识别 | 纯函数、可离线单测；直接改善"该等/该停/该交人"的判断 | 无 |
| 2 | B-05 截图基线比对 | 纯函数 + 定时任务；把改版发现从被动变主动 | `pngjs` 已在 desktop 依赖 |
| 3 | B-01 人工接管卡片 | 解决扫码/验证码的"真人已操作"信号 | 需扩展新增注入与本地事件 |

### 14.2 P1（需要改桥契约或跨端）

| 顺序 | 项 | 理由 | 依赖 |
|---|---|---|---|
| 4 | B-07 来源白名单 + 只读 | 落实 W04/W05；采集与发布分权 | 0.3 的三处白名单 |
| 5 | B-02 人类化输入（路线 A） | 降低风控触发；不改 CDP | 扩展动作实现 |
| 6 | B-08 硬禁区清单 | 防未来新增动作误开危险能力 | 文档 + 代码注释即可 |

### 14.3 P2（条件成熟再做）

| 项 | 触发条件 |
|---|---|
| B-09 标签页生命周期 | 采集窗口管理成为主要痛点时 |
| B-10 配对失败计数 | 有真实爆破风险或安全评审要求时 |
| B-12 演示录制 | 适配器维护成本高于录制器开发成本时 |
| B-02 路线 B（debugger 输入） | 路线 A 仍被识别，且能接受调试器冲突处理成本 |

### 14.4 不做

B-11（execute 沙箱）、自动更新、`<all_urls>`、扩展设置页照搬。

---

## 15 证据索引

| 主题 | browse 源码路径 |
|---|---|
| handoff 卡片 | `src/content/page-status.ts`、`src/background/handoff-notice.ts`、`src/background/page-scripts.ts` |
| 人类化输入 | `rust/crates/browse-page/src/human.rs`、`rust/crates/browse-page/src/input.rs` |
| 风控识别 | `rust/crates/browse-page/src/challenge.rs`、`rust/crates/browse-page/src/aftermath.rs` |
| 隔离世界 | `rust/crates/browse-page/src/page.rs`、`scripts.rs`、`lib.rs`、`eval.rs` |
| 像素比对 | `rust/crates/browse-capture/src/pixeldiff.rs`、`screenshot.rs`、`rust/crates/browse-page/src/state.rs` |
| 网络抓包与脱敏 | `rust/crates/browse-capture/src/network/mod.rs`、`network/model.rs`、`redaction.rs` |
| 来源/只读/硬禁区 | `rust/crates/browse-relay/src/guardrails.rs`、`origins.rs`、`rust/crates/browse-page/src/tools.rs` |
| 标签页生命周期 | `src/background/tab-cleanup.ts`、`tab-identity.ts`、`grouping.ts`、`debugger-hub.ts` |
| 配对与握手 | `rust/crates/browse-relay/src/pairing.rs`、`handshake.rs`、`src/background/pairing.ts` |
| 脚本沙箱 | `rust/crates/browse-script/src/engine.rs`、`prelude.js` |
| 演示录制 | `rust/crates/browse-relay/src/demonstrate.rs` |
| 架构总述 | 仓库 `README.md`；`rust/PLAN.md` |

**复核方式**：`git clone --depth 1 https://github.com/anomalyco/browse`，在 `browse/` 下按上表路径打开文件；常量与函数名均可直接文本检索。本文所有数值均来自该基线源码，未做推测。

**配套执行**：`docs/41-browse借鉴开发执行提示词.md`（12 个功能包、81 个固定子项的 100% 完成度协议）。本文是实现规格，该提示词只定义执行顺序、完成度算法与证据要求，不替代本文。
