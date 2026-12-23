# W17 文档收尾简报（2026-12-23，最终收口）

## 1. 任务与授权口径

- 仓库：`F:\code\project\OPS`；代码 HEAD=`7ab55e75`（本地 main，**未 push**；文档提交后最终哈希由 Organizer 补登）；`docs/46` 为未跟踪文件，留工作树。
- 用户明确授权：「等我拍板的我全部确认，你开始闭环」。`docs/46 §7.1`、`§7.3`、`§11.2` 的 **O1–O15 决策包全部视为 owner 已批准**，逐项采用推荐 / 最保守默认；本轮未再次提问。
- W17 六个代码切片已由 Organizer 提交到本地 main（未 push）；本轮为**文档收尾**，把上一轮 docs-only 登记口径更新为最终落地状态。**未修改业务源码、默认开关、锁文件、迁移、测试、workflow**；未执行 `git add` / `commit` / `push`。
- 状态口径（全程严格区分）：**owner 已批准 ≠ 本地已交付 ≠ 外部已验证**。纯文档关闭项写关闭；代码实施项按证据报告写「本地交付 / 部分完成」；真实账号 / 平台 / 凭证 / 真机 / 证书 / 物理环境 / 生产通道 / 人工盲评 / 真 Chrome·MFA / macOS 打包等外部未验项仍阻塞，不写成通过。
- 工作树中受保护的既有未提交改动（`.gitignore`、`AGENTS.md`、server/renderer/desktop 代码与测试、`debug.log`、`server/test-results/*`、`需求.txt` 等）均未回退、未覆盖、未 stage；本轮新增 / 修改仅限下列文档与本简报。

## 2. W17 代码切片与证据索引

| 切片 | 提交哈希 | 证据报告 | 本地交付类别 |
| --- | --- | --- | --- |
| E-03（AddMenu 例行任务 + 账户菜单角色切换） | `79c3e1dc` | `docs/42-evidence/RC-21/2026-12-23/w17/e03/report.md` | 已交付（本地） |
| C-03（移动壳 / 分享退役，保留公开只读预览） | `cdd13191` | `docs/42-evidence/RC-21/2026-12-23/w17/c03/report.md` | 已交付（本地） |
| C-10（小红书未复验渠道可见性降级） | `51ff3fbc` | `docs/42-evidence/RC-21/2026-12-23/w17/c10/report.md` | 部分完成（本地实施，真账号外部阻塞） |
| F-05（desktop 依赖 override / audit 整改） | `effb7f5d` | `docs/42-evidence/RC-21/2026-12-23/w17/f05/report.md` | 部分完成（es-toolkit 清零；plist 回退仍 1 high） |
| D-243 / EXT-01（Chrome 扩展保守安全边界） | `e0ae2296` | `docs/42-evidence/RC-21/2026-12-23/w17/d243/report.md` | 部分完成（本地安全边界交付，真 Chrome/MFA/真站外部阻塞） |
| B-11（批量确认授权模型最小只读后端 + 守卫） | `7ab55e75` | `docs/42-evidence/RC-21/2026-12-23/w17/b11/report.md` | 部分完成（最小只读后端 + 守卫落地；真实只读链路未接线、无前端入口） |

## 3. 本轮修改文件与锚点

| 文件 | 锚点 / 章节 | 本轮改动 |
| --- | --- | --- |
| `docs/90-决策与变更记录.md` | `## D-250` L3787；`D-250.1` L3793 … `D-250.15` L3881；「落地状态总览」L3907；「代码切片与证据索引」L3927 | 头部状态由 docs-only 登记改为「owner 已批准并 W17 本地实施 / 部分交付」；各子项补落地状态与边界；`.13` 计数 30 项 / 13 开 / 17 关；`.14` 补 es-toolkit 清零、plist 回退与 audit 结果；`.15` 补 Q6 逐条改写清单与 Organizer 复跑结果；末尾追加总览表与 6 切片索引表。历史记录未改动。 |
| `docs/28-依赖安全整改清单.md` | §8.10（F-05） | 改写为最终结果：es-toolkit 1.53.2 override 清零；plist 5.2.2 / 6.0.1 纯 ESM 无 default 导出、破坏 electron-forge/packager 打包链路，按预案整体回退维持 3.1.1；desktop audit 1 high（plist）、renderer 0；测试与 Windows 打包冒烟结果；剩余风险与后续 Forge/packager 升级路径；CI audit 闸门未补。 |
| `docs/46-未完成功能实施总规划与并行任务拆解-2026-12-21.md` | 标题 / 头部状态 / §1.1 基线；§3 总览表（L211/215/217/218/239/247/254/262/273/282）；§7.1.1 L1250；§7.1.2 L1264；§7.3 L1313；§9 W17 补注 L1411；§10 W17 行 L1431；§11.2 O1–O15 L1455–1469；§11.6 L1539；§11.7 L1570/1575/1586；附录 D v2.3 | 升 v2.3 最终收口：头部状态改为 W17 本地实施 / 交付（未 push）；基线 `main @ 7ab55e75`；§3 与 §7.1/§7.3/§11.2 各项标注已批准且已落地 / 剩余；§10 增 W17 行（6 哈希 + 7 份报告）；§11.6 清空待 owner 决策；尾部 `**（文档完）**` 保留。 |
| `docs/08-开发与测试计划.md` | 末尾 `UINT-W17` 收口段 | 扩充为完整记录：范围与边界、6 切片改动与提交哈希、逐条实跑验证结果（targeted / HC / vet / 权限清单 / G-02 / renderer / desktop audit / guard）、未做与外部阻塞、docs/46 v2.3 索引。W16 历史段未改动。 |
| `docs/04-需求与功能分级.md` | L899（D-243）、L901（O13 计数）、L903（C-10 落地）、L906（E-03 落地）、L920（FR-B11 边界列） | W17 相关条目口径更新为最终状态；B-11 边界列保持只读 / 提案红线。 |
| `docs/05-业务流程与交互.md` | UX-02 / C-03 退役公开只读预览 / B-11 交互边界（L34、L38、L495、L516、L671、L754、L759、L917） | C-03 退役口径与 B-11 交互边界标注落地状态；保留外部阻塞表述。 |
| `docs/06-数据与技术架构.md` | B-11 契约草案 L238；§23.2 计数 L1475 / L1477 | B-11 授权模型契约落地状态（迁移 / 三路由 / flag 默认关 / 审计 / 边界）；特性计数 30 项 / 13 开 / 17 关。 |
| `docs/16-系统智能体设计.md` | L77（B-11 补注）、L1585（例行任务口径） | B-11 守卫落地、HC 零改动、链路未接线；工具目录不新增批量执行工具。 |
| `docs/23-技能系统设计.md` | L364（定时调度条目） | 技能目录不获批量能力；W17 替代守卫已随 B-11 落地，旧 HC 保留零改动。 |
| `docs/35-未完成功能收口清单与完成度.md` | L93（MOBILE-02）、L124（QA-03）、L133（MOBILE-03）、L140（EXT-02） | C-03 / C-10 / D-243 相关条目标注本地交付或部分完成（外部阻塞保留）。 |
| `docs/44-多平台视频生态与Reddit情报引擎实施方案.md` | L462 / L463 / L612 | 复核口径一致：A-07 requireOwner 维持、C-05/C-06 延后 planned、C-01/O1 关闭口径；本轮无新增改动（上一轮 D-250 标注保留）。 |
| `AGENTS.md` | L98（D-117 / B-11 例外条款）、L99（D-237 第一阶段 + D-250.15 括号） | B-11 括号更新为落地口径：最小只读后端 + 替代守卫 11 例（`7ab55e75`）、HC 零改动、链路未接线、写入 / 批量 / 发布不开放；既有未提交修改保留。 |
| `docs/42-evidence/B-11/second-stage-owner-review-draft.md` | L3（状态段）、L5（口径句） | 头部状态改为「已批准并已在 W17 落地最小只读实现（`7ab55e75`）」；口径句改为「本地已交付 ≠ 外部已验证」；8 问 owner 结论保留。 |
| `docs/design/workbench-feature-tiering.md` | L6（W17 更正注） | 设计稿（在 .gitignore 内，untracked）：补 W17 后 30 项 / 13 开 / 17 关、`agent_batch_grant` 默认关；既有 13 开 / 16 关默认未翻转；§4 的 26 项分组表为历史快照不改。 |

## 4. O1–O15 落地分类与锚点（权威来源：docs/90 D-250 总览表 L3907）

| O | 决策 | 落地分类 | 关键边界 / 未验项 |
| --- | --- | --- | --- |
| O1 | C-01 选 A：关闭 60 条既有验收，回写 docs/04/08/90；不扩头条后台读取 / 收益 / 转换 | 文档关闭 | 不新增头条后台读取、收益、转换能力 |
| O2 | C-03 选 C：放弃移动壳，保留公开只读 `/preview/{token}`，退役口径并清理残留深链按钮 / 入口；Web Share 仅可选不默认做 | 已交付（本地，`cdd13191`） | 真机 / 小红书 App 深链外部阻塞；残留 `Shell.tsx` 窄屏布局与 inbox 历史文案归 F-03 / U00-11 文案清理 |
| O3 | C-02 维持不做，不重启微信第三方代授权 | 明确不做 | 重启须新决策 |
| O4 | D-239 选 A 本机桌面渲染首期；D-04 明确暂缓不做；C-07 暂缓（无 Google 资质） | 暂缓（owner 已批） | 重启须新决策 |
| O5 | C-08 维持单一 `renderer/` 前端，不立项 Web 端 | 文档关闭 | — |
| O6 | C-10 选 B：可见性降级（未真实账号复验前隐藏自动草稿入口，保留复制 / 打开文件夹 / 原因 / 独立开关与 RulePack 能力） | 部分完成（本地 `51ff3fbc`，真账号复验外部） | 复验后是否恢复 A 须再拍板；自动回填未写通过 |
| O7 | A-07 选 A：保持 requireOwner 最小权限 | 已交付（本地） | — |
| O8 | C-05 / C-06 延后平台写入开放，保持 planned 只展示 | 部分完成（口径延后） | 无真账号；写入仍不开放 |
| O9 | B-14 选 A：仅保留已批正向矩阵（W16 正向 10 边通过），不开放反向 / 矩阵外 | 文档关闭 | 反向 / 更多组合不立项 |
| O10 | B-05 选 A：保持内置规则表不外置 | 文档关闭 | — |
| O11 | E-03 选 A：AddMenu 渲染「例行任务」+ 账户菜单角色切换；修复 CF-P2-DOC-DRV-01 浮层并补 E2E / 真实 Electron 复核；保持 B-10 只读 / 提案红线 | 已交付（本地，`79c3e1dc`） | viewer 视觉预览、跨会话角色持久化、全量 E2E 未验 |
| O12 | D-243 选 A：EXT-01 保守边界（配对短码一次性 + 5 分钟 TTL、binding origins 白名单、日志不落 token / 敏感值并脱敏） | 部分完成（本地 `e0ae2296`，真 Chrome / MFA / 真站外部） | 真 Chrome / MFA / 真实站点旅程外部阻塞 |
| O13 | D-241 选 A：保持 29 项开关默认（13 开 / 16 关）不改默认；W17 后合计 30 项 / 13 开 / 17 关 | 文档关闭（默认未翻转） | 新增 `agent_batch_grant` 默认关 |
| O14 | F-05 选 A：override `es-toolkit` ≥1.53.1；plist 5.2.2（优先 5.2.2）实测破坏打包已回退 | 部分完成（`effb7f5d`） | es-toolkit 1.53.2 清零；plist 维持 3.1.1 仍 1 high；待上游 Forge / packager 升级；CI audit 闸门未补；macOS E-09 外部阻塞 |
| O15 | B-11 按草案 §2 与 8 问全部确认；红线修订 + 授权模型边界 | 部分完成（本地 `7ab55e75`） | 真实只读业务链路未接线、无前端入口；写入类 / 批量草稿入库 / 外部发布不开放 |

## 5. 关键实跑结果（摘自六份证据报告，未臆造）

- **E-03（`79c3e1dc`）**：renderer typecheck 0、unit 523/523、build 0；`e2e-account-role-menu` 1 passed；`e2e-add-menu-electron` 真实 Electron 1 passed。CF-P2-DOC-DRV-01 真实 Electron 未复现浮层不弹出，静态补齐滚动 / 缩放 / 禁用收起；AddMenu 仅 `routines=true` 渲染；角色切换仅 `agent_roles` 开启且角色非空、viewer 禁用、会话内存态。
- **C-03（`cdd13191`）**：删除 `renderer/pages/Share.tsx` 与 `/share` 路由；清理 Pack 页 `ops-xhs://` 深链按钮；保留 `/preview/{token}`。定向 7/7、P2 用例更新、typecheck 0、build 0、Go 公开预览测试 PASS。
- **C-10（`51ff3fbc`）**：`publish-manifest.tsx` 用既有 `calibrated` 信号；未复验渠道降级说明块 + 隐藏可用 / 禁用入口；`publish-task-board.tsx` 失败 / 掉线隐藏重试、保留手动 / 跳过；`xhs-manual-fallback.tsx` 增降级说明；复制 / 打开文件夹 / 独立开关 / RulePack / 执行器保留。renderer 定向 14/14、全量 523/523、typecheck 0、Go C10 2/2 + 回归 PASS。
- **F-05（`effb7f5d`）**：最终仅 `desktop/package.json` + lockfile 应用 es-toolkit override 1.53.2；plist 5.2.2 override 实测破坏 electron-forge/packager（纯 ESM 无 default 导出，`SyntaxError`），按预案回退，plist 维持 3.1.1。desktop audit 2 high → **1 high（plist 仍在）**，renderer audit 0；typecheck 0、build 0；桌面单测 1021 pass / 1 环境 flake（隔离复跑 PASS）/ 7 skip；`pnpm package` Windows 冒烟 exit 0（产物 `desktop/out/OPS Desktop-win32-x64/`；plist / es-toolkit 为 dev / Forge 工具链依赖未进包）。
- **D-243（`e0ae2296`）**：`browser-bridge.ts` 配对记录 `consumedAt` 一次性消费 + 5min TTL 过期拒绝；控制端口 Origin 仅回环 / 无 Origin；站点 origin 白名单；`register.cjs` 扩展 ID 32 位校验 + `allowed_origins` 仅本扩展；日志 / 错误信封脱敏（敏感字段 / base64 / hex `[redacted]`，短码明文不落日志）。新守卫 14/14（10+4）、定向回归 55/55、typecheck 0、桌面全量 1020/1029 pass（2 既有负载 flake 隔离通过）。
- **B-11（`7ab55e75`）**：迁移 `00158_agent_batch_grant.sql`（`agent_batch_grant` + `agent_batch_grant_item_audit`，Down 带数据拒绝）；三条路由 `POST /api/v1/agent/grants`、`POST /api/v1/agent/grants/{id}/revoke`、`POST /api/v1/agent/grants/{id}/items/{itemId}/apply`；flag `agent_batch_grant` 默认关（特性总数 29→30，13 开 / 17 关）；首批仅 readonly 白名单，TTL 15min、上限 20、清单 hash、token 只存哈希、一次性 / 逐项审计 / 失败隔离；不提供整份清单执行 / 数组参数 / 写入类 / 外部发布。旧 HC-01～31 文件未删未跳未放宽；`agent_catalog_test.go` HC28 仅新增 3 条 grant 路由；新增替代守卫 `agent_grants_guard_test.go` 11 例。Organizer 复跑：grant/C10/HC28 targeted 8.988s PASS、HC 定向 65.549s PASS、`go vet` 0、权限清单 677 条 PASS、G-02 PASS（routes 111→140，migrations 111→158，deltas=90）、renderer 523/523 + typecheck 0。

## 6. 未完成项 / 外部阻塞 / 待后续

- **真实外部资源与复验**（保持不写通过）：真实账号 / 平台 / 凭证 / 真机 / 证书 / 物理环境 / 生产通道 / 人工盲评；真 Chrome / MFA / 真站（E-14）；macOS 打包（E-09）；C-10 真账号复验后是否恢复 A 须再拍板。
- **B-11 未做**：写入类 / 批量草稿入库 / 外部发布仍不开放；apply 仅落只读摘要与审计，尚未接真实只读业务查询链路；无前端入口。
- **F-05 剩余**：plist 3.1.1 仍 1 high，待上游 Forge / packager 升级；CI audit 闸门未补。
- **D-04 / C-07**：暂缓，重启须新决策；**C-02**：维持不做，重启须新决策。
- **文档提交后**：最终文档提交哈希由 Organizer 补登；本轮不臆造。`docs/46` 仍未跟踪留工作树。
- **Q6 逐条改写清单**：旧 HC-01～31 保留零改动；仅 `agent_catalog_test.go` HC28 路由分类新增 3 条 grant 路由；替代守卫 `agent_grants_guard_test.go` 11 例（基础结构 5 + 派生防绕过 6）；原 HC 文件零改动。

## 7. 合规核对

- 未新增「全部执行」按钮 / 接口；写入只能逐张确认；HC-01～31 不删 / 不跳 / 不放宽；外部发布 / 写入永不无人值守批量自动执行；B-10 只读 + 提案红线不变；定时任务不借 B-11 授权模型绕过。
- 本轮未修改业务源码、锁文件、迁移、测试、workflow；未 `git add` / `commit` / `push`。
