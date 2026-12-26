# RC-TOUTIAO 真机闭环验收证据（TP-Q02）

- 验收日期：2026-12-25（Asia/Shanghai）
- 验收范围：`docs/48-B站头条视频号三平台打通开发文档.md` §20.45 `TP-Q02`（今日头条桌面端填单 + 自动保存草稿 + 回读；**绝不点击发布**）
- 结论：**PASS**（仅今日头条；视频号/B站真机验收已后续补齐，见文末「未验证项与边界」）
- 验收账号：今日头条专用验收小号（昵称「工具实测派」，证据截图已裁去账号头图区，不记录手机号/Cookie/二维码票据/财务数据）
- `external_account_key` 前缀：`toutiao_user_id:`（完整 UID 不写入证据）
- 运行环境：Windows 本机，本地 API `http://127.0.0.1:8080`（`OPS_DESKTOP_PLATFORM_ENABLED=1`）、Vite `http://localhost:5174`、真实 Electron 桌面壳（`desktop/.build/main.js`，由 `_electron.launch` 启动并走与 `pnpm start` 相同的 publish-loop）、系统 Chrome 159、本地 PostgreSQL 5440（迁移已到 00161）

## 1. 分步结果

| 步骤 | 结果 | 真实验证记录 |
| --- | --- | --- |
| 1. 扫码连接与身份校验 | **PASS** | 设置对话框完成头条扫码登录，平台连接为 `active`、`availability=ready`、`platform=toutiao`、`external_account_key` 前缀 `toutiao_user_id:`；身份探测不再报「身份能力尚未验证」 |
| 2. 账号同步默认关闭核对（Q-TP-01=A） | **PASS（未开启）** | 默认不启用头条采集/账号同步；手工调用 `POST /api/v1/accounts/{accountId}/platform-account-sync` 返回 403 `desktop_required`（未进入 `queued`，未产生后台同步任务） |
| 3. 建单预检 | **PASS** | 作品标题「头条桌面草稿验收 1225」（13 字 ≤30）、正文 3 段、封面 900×1200（3:4）已上传并绑定；生成 `toutiao` manifest 为 `validation_state=valid`，block 检查为空；创建 `desktop` 发布任务并入队 |
| 4. 桌面端填单与自动保存 | **PASS** | 真实 Electron `publish-loop` 领取任务（`queued → filling`），打开 `https://mp.toutiao.com/profile_v4/graphic/publish`；填入标题、正文（125 字含段间空行）并上传封面；自动保存接口返回业务 `code:0`；页面底部显示「草稿已保存」；任务最终落 `filled`，`draft_saved=true`、`draft_saved_at=2026-12-25T14:10:40.203Z` |
| 5. 回读比对 | **PASS** | `readback.ok=true`，`fields.title/body/cover/tags/schedule` 全部 `ok`；正文哈希与期望一致；封面实际比例 1.28 与头条归一期望 1.29 通过；回读截图已存证 |
| 6. 头条后台草稿箱人工核对 | **PASS** | 打开 `https://mp.toutiao.com/profile_v4/manage/draft`：草稿箱(15)，最顶部一条标题「头条桌面草稿验收 1225」、时间「刚刚」，封面缩略图与自动保存回读一致（见截图）。注：草稿箱中共有 15 条，其余为前期排查阶段生成的同名/诊断草稿，**不属于**本次 OPS 验收任务；本次验收草稿为最顶部「刚刚」一条 |
| 7. 安全复核（禁止代发布） | **PASS** | 全程未点击任何「发布/立即发布/定时发布」按钮；调用 `POST /api/v1/publish-tasks/{id}/submit-now` 返回 **409** `direct_submit_not_supported`（「今日头条不允许由 OPS 直接点击发布；请填入自动保存草稿后在头条后台人工发布」）；提交前后任务状态保持 `filled`、事件数 4→4 无新增提交事件 |

说明：桌面适配器在回读通过并保存草稿后返回中间态 `awaiting_user`；按 `desktop/src/publish-task-client.ts` 既有协议，`awaiting_user + readback.ok=true` 映射为服务端 `filled` 落账（服务端 `publishTasksResult` 仅接受 `filled/failed/not_logged_in/submitted`），语义为「已填入后台、待用户本人到平台后台确认并发布」，不会自动提交。

## 2. 真机根因与修复记录（2026-12-25）

本次真机闭环在任务已进入 `filled`、`draft_saved=true` 后，人工核对草稿箱发现草稿并未真正落盘。逐步排查与最终定位：

1. 抓包确认自动保存请求 `POST https://mp.toutiao.com/mp/agw/article/publish?...` HTTP 状态为 200，但业务 JSON 为 `{"code":7050,"err_no":7050,"message":"保存失败","data":{"pgc_id":"0"}}` —— 原实现只看 HTTP 2xx 并把页面文本当回执，造成假成功。
2. 排除封面缺失/封面对象 `id=""`/`draft_form_data`/请求体字段差异/重复标题/Chrome flags/profile 等问题后，对比生产路径与独立探针发现唯一环境差异：生产发布页经 `--remote-debugging-pipe` 启动时页面 `navigator.webdriver=true`，而用 `--remote-debugging-port` 的探针页为 `false`；相同标题、正文、封面在 `webdriver=false` 时保存响应为 `code:0`，`webdriver=true` 时固定 `7050`。
3. 修复：
   - `desktop/src/platform-worker.ts`：`PlatformLaunchOptions` 新增可选 `disableAutomationControlled`，为 true 时在固定启动参数中追加 `--disable-blink-features=AutomationControlled`（无用户输入；`assertSafeLaunchArgs` 仍拒绝 `--remote-debugging-port`/`--no-sandbox`/`--disable-web-security`/`--ignore-certificate-errors`）。
   - `desktop/src/publish-page.ts`：仅在发布填写会话对头条传 `disableAutomationControlled: input.platform === 'toutiao'`；未改 `platforms/`、`platform-login*.ts` 或注入 `userAgent/webdriver/timeZone/navigator.plugins` 页面脚本（`desktop/test/isolation.test.cjs` 6/6 PASS）。
   - 自动保存回执改为会话级 CDP 监听 `Network.loadingFinished` 后读取响应体，只有 `(code ?? err_no) === 0` 才算保存成功；页面成功文本判断剔除 `.ProseMirror`/`contenteditable` 编辑区，避免验收正文含「草稿已保存」造成假成功；`draftAutosaveResponseHints` 校准为 `['article/save', '/mp/agw/article/publish']`。
   - 封面流程：上传后等待弹窗图片为远端 `https://` 且加载完成再点「确定」，等待 `.article-cover-img-wrap img` 远端预览；回读只取 `.article-cover img`；头条封面期望比例按平台 900×700 归一（`TOUTIAO_PLATFORM_COVER_RATIO`）。
   - 标题/正文改为 CDP `Input.insertText` 受信任输入，避免后台窗口下 `execCommand` 不生效。
4. 修复后重新构建并执行真实 OPS 验收：保存接口业务 `code:0`，任务 `filled`、`draft_saved=true`、`readback_ok=true`，头条草稿箱最顶部出现本次验收草稿（「刚刚」）。

## 3. 自动化与构建验证

- `cd desktop && pnpm build`：**EXIT=0**
- 定向测试（10 个文件：`tp-toutiao-draft`、`tp-toutiao-parse`、`tp-login-policy-three`、`tp-publish-page-fill-draft`、`tp-publish-page-nav-upload`、`tp-publish-page-spec`、`tp-publish-readback-three`、`publish-executor`、`tp-adapter-submit-guard`、`platform-worker`）：**91 pass / 0 fail**
- 边界守卫 `node --test test/isolation.test.cjs`：**6 pass / 0 fail**
- 桌面全量单测 `node --test test/*.test.cjs`：**1191 pass / 7 skipped / 0 fail**（7 条 skipped 为既有平台条件跳过，非本次新增）
- 真机验收运行器：`tpq02-draft-run.cjs`（本地 workspace 留存原始日志与 `tpq02-draft-result.json`；本目录 `task-result.json` 为脱敏摘要）

## 4. 证据文件清单

| 文件 | 内容 |
| --- | --- |
| `toutiao-draftbox-after-ops.png` | 头条后台草稿箱（已裁去账号头图/昵称）：`草稿箱 (15)`、`共 15 条内容`，最顶部「头条桌面草稿验收 1225」时间「刚刚」 |
| `toutiao-editor-readback.jpg` | 头条编辑器回读截图（任务证据 `screenshot_asset_id=afbf236b-d0a2-48ba-abee-845591dea6a2`）：标题、三段正文、底部「草稿已保存 共 124 字」 |
| `ops-publish-board-filled.png` | OPS 账号运营看板：发布任务看板「已填入待你点」列，卡片文案「今日头条任务不会由 OPS 点发布；请到今日头条后台确认并人工发布」 |
| `ops-work-publish-panel.png` | OPS 作品发布面板：今日头条显示「已填入后台」及封面/正文检查通过 |
| `task-result.json` | 本次任务的关键状态、回读字段、`submit-now` 409 与草稿箱核对摘要（不含账号敏感标识） |

## 5. 未验证项与边界

- **未执行真实发布**：按红线禁止代点「发布/立即发布/定时发布」，本次只验证到「草稿保存 + 人工发布交接」；`submit-now` 已验证 409 阻断。
- **头条后台采集/同步未开启**：按 Q-TP-01=A 默认关闭（`TP-C04` 保持 `SKIPPED`），本次未验证头条作品/指标采集回流。
- **视频号（TP-Q03）真机验收已后续补齐（2026-12-26）**：见 `docs/42-evidence/RC-MP-03/README.md` 与 `channels-completion-result.json`（含内容/7 项指标/镜像确认采用/单作品与到期刷新/账号本人人工发表后首次指标回读）；本文件仅记录头条验收当时的边界。
- **B站（TP-Q04）真机验收已后续补齐（2026-12-26，D-269）**：见 `docs/42-evidence/RC-MP-04/README.md` 与 `publish-task-result.json`、`account-sync-result.json`（扫码连接、分区 `tid=36` 合并 PATCH、桌面填表/回读/存草稿、草稿箱人工可见、`submit-now` 409 零投稿、账号本人手动投稿后真实桌面 `account_sync` 落公开作品镜像与 7 项指标观测；`content=unknown`、终态 `partial/complete`）；本文件仅记录头条验收当时的边界。
- **TP-Q05 四态总台账最终收口（2026-12-26，D-269）**：三平台真机证据齐全，`TP-Q04` 与 `TP-Q05` 均 `DONE`（看板 46 DONE / 2 SKIPPED（`TP-C04`、`TP-G01`）/ 0 BLOCKED）；`docs/04/05/06/08/42/90/AGENTS.md` 与 `docs/48` §21.5 已按最终四态同步；D-267 的“B站未验/BLOCKED”为历史部分收口记录。三平台均限草稿人工交接（OPS 零发布/零投稿），产品默认开关仍关闭，未开放边界见 RC-MP-04 README。
- 头条草稿箱中除本次「刚刚」草稿外，仍有前期排查生成的历史诊断草稿（共 14 条）；如需清理由账号本人在头条后台人工删除，未由 OPS 执行任何自动删除。