# W11 / F-06 打包态复测 + 本机网关真实模型验收（2026-12-22）

> 网关性质：所有真实模型调用均指向**本机网关 `http://127.0.0.1:3425`**（OpenAI 兼容 Chat Completions Base `http://127.0.0.1:3425/v1`），**不冒充外部官方 API**。密钥只经进程环境变量注入，不写入代码、测试源码、日志或本证据目录（已扫描脱敏）。
>
> 边界：未触碰真实账号、真实平台写入、真机、正式环境、≥8h 长跑、owner 决策项与 RC 冻结/B-11 第二阶段；未 push。

## 1. 打包产物与 F-06 打包复测

| 项 | 结果 |
|---|---|
| 打包命令 | `cd desktop; $env:OPS_API_BASE=http://localhost:18066; pnpm package`（先清理 `desktop/out`、`desktop/.build`、`desktop/renderer`） |
| 打包结果 | exit 0（166.7s），日志 `server/test-results/w11-f06-package.log` |
| 打包产物 | `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe`，246,588,416 bytes，SHA-256 `dee73a7b7f4c0458a482b4617e198490347e1698f4b20819ee1c90e422437076`（见 `package-info.json`） |
| `verify-package` | exit 0（`node scripts/verify-package.cjs`；phonebeam 0.2.0 SHA 一致、LICENSE 随包；`verify-package.log`） |
| 隔离后端 | `ops_w11_f06` 隔离库 + `ops-w11.exe serve` `:18066`（mock `:8096`，`OPS_DEV=1`）；供应商 `89ca0b0c-8bec-4aeb-8c6d-196a03c8b9be` base_url `http://127.0.0.1:3425/v1`，models `gpt/auto`、`workbuddy-ai/deepseek-v4.1-flash`，7 条路由写入（`default`/`title`/`outline`/`section_draft`/`organize_notes`/`metric_screenshot`=`gpt/auto`；`agent_chat`=`workbuddy-ai/deepseek-v4.1-flash`；`g7-gateway-setup.log`） |

### 1.1 W10 `g02-auth-loading` 根因与修复

W10 打包时未设置 `OPS_API_BASE`，renderer 静态资源烘焙了默认生产 API 地址；主进程虽用 `OPS_DESKTOP_ALLOW_LOCAL_API=1`/`OPS_DESKTOP_DEV_URL` 切换了自身 API origin，页面仍请求生产 API，导致 `#root` 停在 `g02-auth-loading`（加载/认证探测无法打到隔离 API）。

处理：

1. 打包时显式设置 `OPS_API_BASE=http://localhost:18066`（不是 `127.0.0.1`：Secure Cookie 仅 `http://localhost` 可用）。重打包后页面请求真实隔离 API。
2. 跨 scheme `ops-desktop://business → http://localhost` 在 Electron 默认三方 Cookie 策略下不发送会话 Cookie（实测登录 POST 200、随后 `/accounts` 401）。测试 harness 仅对本次临时 `--user-data-dir` 启动传 `--disable-features=ThirdPartyCookieBlocking`，使真实登录表单提交后浏览器按正常 Cookie 语义携带会话；**未绕过认证、未注入伪造 Cookie、未改产品鉴权**。
3. 使用产品登录页真实输入账号密码登录，`/auth/me` 200 后进入 `/a/{accountId}/works`；`#root` 真实渲染“作品”页并读到账号列表（`server/test-results/w11-packaged-works.png`）。

> 结论：根因是“打包期 API 地址烘焙 + 跨 scheme 测试环境 Cookie 策略”，不是认证逻辑缺陷；修复为构建参数与测试 harness 参数，不改产品业务代码。

### 1.2 打包态基线（`packaged-baseline.json`）

脚本 `scripts/f06-packaged-baseline.mjs`：每轮全新临时 `--user-data-dir`、真实 UI 登录进入 `/a/{accountId}/works`；1 次预热 + 3 次测量。

| 指标 | 实测 |
|---|---|
| 样本 | requested=3 / warmup=1 / measured=3 / failed=0 |
| 首次可用首屏 first_screen_ms | min 3750.86 / P50 3758.56 / P95 3945.04 / max 3945.04 |
| launch_to_window_ms | min 563.56 / P50 605.43 / P95 636.73 |
| works_nav_ms | min 394.18 / P50 436.01 / P95 548.30 |
| FPS | avg 132.33（min 129.33 / max 135） |
| JS Heap | avg 13.73 MB（13.54–13.88） |
| 主进程 RSS | avg 125.52 MB（124.48–127.32；Electron `app.getAppMetrics()` Browser 进程） |
| 连续启动稳定性 | 3/3 测量 + 1 预热均成功、0 failed；每轮均有独立采样 `per_sample` |
| 关闭清理 | 关闭后残留进程总数 **0**；`residual_process_count` 每轮 0 |
| console/page errors | console_errors_total=3（登录前 401 探测等，不阻断）；page_errors_total=0 |

### 1.3 打包页内真实网关自检与 AI 对话

- 打包页内自检（`gpt/auto`）：HTTP 200，耗时 **15923.4ms**，`ok=false`（4/6：chat/json/stream/vision 通过；image 文生图失败“unsupported image model”；search skipped；tools 失败“0 个工具调用”）。**实测 `gpt/auto` 不支持工具调用与文生图**，但支持对话/JSON/流式/看图（看图识别红色通过）。
- 打包页内真实 `agent_chat`（`workbuddy-ai/deepseek-v4.1-flash`）：HTTP 200，`done_status=done`（`completed`），**TTFT 11251.2ms，总耗时 11870.6ms**，返回真实中文短句并询问是否写进作品。`agent_chat` 选用该模型是因为网关内它支持 tools/vision（自检 8497ms，chat/json/stream/tools/vision 通过，image 仍不支持）。
- 两者均为本机网关，**不是外部官方 API**；8h 长跑未执行，F-06 长跑仍保持未验证。

## 2. E-19 G7-09 / G7-10 真实模型证据

- **G7-10 模型配置/自检**：`g7-gateway-setup.log` + `packaged-baseline.json`。
  - `gpt/auto`：HTTP 200，19154ms，`ok=false`、`core_ok=false`、`chat_ok=true`；chat/json/stream/vision=true，tools=false，image=false，search skipped。
  - `workbuddy-ai/deepseek-v4.1-flash`：HTTP 200，8497ms，`ok=true`、`core_ok=true`、`chat_ok=true`；chat/json/stream/tools/vision=true，image=false，search skipped。
- **G7-09 用量统计落库**：`g7-usage-ai-call.json`（隔离 F06 库 `ai_call` 聚合，不含提示词/密钥）：真实调用 `agent_chat` 4 次（deepseek，prompt 17998 / completion 1305 tokens，状态 ok）、`outline` 9 次（gpt/auto，prompt 8685 / completion 8537）、`section_draft` 32 次（gpt/auto，prompt 50550 / completion 9248）、`organize_notes` 1 次（gpt/auto，prompt 853 / completion 417）；种子 mock `draft` 4000 次单列。说明：`agent_chat` 流式调用的 `latency_ms` 落库为 0 仅作记录，TTFT/总耗时以打包页内实测为准。
- 范围：证明模型配置/自检与真实调用用量可落库查询；不扩展为真实浏览器/真实账号操作质量验收。

## 3. 真实模型本地验收重跑

### 3.1 `TestSkillRealModelAcceptance`（skills_real_model）

- 入口：`cd server; go test ./internal/app -run '^TestSkillRealModelAcceptance$' -v -count=1 -timeout 45m`
- 环境：`OPS_SKILL_REAL_ACCEPTANCE=1`、`OPS_SKILL_REAL_PROVIDER_ID=1010ad9f-1026-4a64-a1ec-76b897a177f8`、`OPS_SKILL_REAL_MODEL=workbuddy-ai/deepseek-v4.1-flash`、`OPS_SKILL_REAL_ALLOW_HTTP=1`、`OPS_SKILL_REAL_OUTPUT=server/test-results/w11-skill-real`（凭据来自本机供应商配置，未落日志/证据）。
- **结果：36/36 用例通过**（6 场景 × task/agent × 3 repeat，逐项 `passed=true`）；**65 个上游 HTTP 请求全部 200**；测试总耗时 **281.098s**；退出码 0。
- 输出：`skills-real-model/real-model-results.json`（已检查无密钥/Authorization/Bearer/api_key 字样）与 `skills-real-model/go-test.log`。
- 局限：测试结果 JSON 未记录逐 token TTFT；仅记录请求状态/用例通过/总耗时，不编造 TTFT。

### 3.2 `TestCXEF05CommentReplyRealSampling`（评论拟稿真实抽样）

- 入口：`go test ./internal/app -run '^TestCXEF05CommentReplyRealSampling$' -v -count=1 -timeout 10m`
- 环境：`OPS_CXEF05_REAL_ACCEPTANCE=1` + `OPS_R_REAL_BASE_URL=http://127.0.0.1:3425/v1`、`OPS_R_REAL_API_KEY`（仅环境）、`OPS_R_REAL_MODEL=workbuddy-ai/deepseek-v4.1-flash`。
- **结果：pass=5 fail=0**（12.10s；5 条真实评论分类五枚举合法、reply 1..80 码点、无链接；单条回复耗时 1588–3668ms）。输出 `cxef05-real/cxef05-real-sampling.jsonl`、`cxef05-real/go-test.log`。

### 3.3 R 系列 `OPS_R_REAL_*`

- 离线合同 `TestRRealJourneyContract`：**4/4 子用例 PASS**（7.908s，`rreal-contract.log`），验证环境注入/密钥加密/证据与报告硬校验本身有效。
- 真实旅程 R01–R05：**未执行**。R 系列要求运行中 Chrome 已登录/扩展授权标签（`OPS_R_REAL_TAB_ORIGIN`/`OPS_R_REAL_TAB_HANDLE`），R02 还要求真实后台账号授权（`OPS_R_REAL_BACKDROP=1`）；本次不碰真实账号/真实平台，且无已授权标签绑定。`validateREvidence` 硬要求可回查浏览器证据，不伪造来源、不以 mock 代替，故如实保持外部阻塞。

### 3.4 AW13 六条工作台旅程真实模型（`OPS_R_REAL_*` 注入）

- 入口：`go test ./internal/app -run '^TestAW13Journey.*Real$' -v -count=1 -timeout 30m`
- 模型：`workbuddy-ai/deepseek-v4.1-flash`（本机网关，支持 tools）；结果：**2 PASS / 4 FAIL**（总 222.449s；`aw13-real/go-test.log`）：
  - J1 PlanClarifyExecute：FAIL（`ai_timeout/模型服务响应超时`，首轮/第二轮均失败，`has_output` 未过）
  - J2 SkillMaterialCardConfirm：FAIL（`ai_timeout`，`run_completed` 未过，cards=0）
  - J3 ScopedFollowupQueued：FAIL（run completed，但 `report_mentions_scope` 未过）
  - J4 ResumeAndStop：PASS（3/3，3 项检查全过）
  - J5 ForkKeepsAttachment：FAIL（源 run `awaiting_input`，`source_completed` 未过；fork run completed）
  - J6 RoutineReadOnly：PASS（3/3，5 项检查全过；期间一次“保存例行任务报告产物失败：疑似包含密钥或密码”告警，未影响测试通过，如实记录）。
- 结论：真实模型工具旅程并非全绿；AI 超时/输出检查失败需后续调优或换更快模型，不声称已通过。

### 3.5 B-15 写作规则注入真实模型复跑

- 入口：`scripts/w11-b15-real-regression.mjs` + 既有评分脚本 `scripts/regression-eval.mjs`，夹具为 `docs/42-evidence/RC-08/regression/fixtures/regression-cases.json`（10 篇固定样本，不换样本/不改阈值）。
- 隔离环境：F06 库中通过产品 API 新建专用隔离账号 `B15 公众号`/`B15 小红书`（因 F06 种子账号缺 `account_profile` 行，产品 API 建作品会 404；未改产品代码）；工作区路由 `outline`/`section_draft`/`organize_notes` 指向本机网关 `gpt/auto`。
- **生成：10/10 全部成功**，总 14,507 字；模型调用 9 次 outline + 32 次分段 draft + 1 次 organize_notes（xhs-06 快写路径）；流式首 token TTFT（33 个流式步骤）：**min 1939 / P50 2794 / P95 3955 / max 4639 ms**；SSE 总耗时：min 4740 / P50 6199 / P95 7417 / max 9773 ms。失败样本：无生成失败。
- **规则代理评分**（`scores/summary.json`，`source=generated`，模型标注 `本机网关 127.0.0.1:3425 / gpt/auto`）：基线归档 6/10 → 本次规则代理 **0/10**（`rule_pass_count=0`，`skeleton_count=2`，`median_rule_total=17`）。四类返工样本总分有提升（wc-04 14→16、wc-05 17→22、xhs-05 15→22、xhs-06 13→22），但均未达到规则代理 `structure>=4 && edit_ratio=5 && !skeleton`；其中 xhs-02/xhs-06 命中提纲式骨架，多篇存在 `【待核实】` 占位符导致代理编辑率不达标。
- 口径限制：① 规则脚本自身说明“只作信号提示，不替代人工/真实模型评审，不作为 ≥8/10 达标依据”；② 本次只跑 1 轮，未做 3 轮中位数与人工盲签；③ 生成输入仅夹具 viewpoint/topic（未喂入评分别名），与归档基线生成输入可能不完全同口径。**因此 B-15 本轮真实模型验收不通过/仍部分完成，不伪造 ≥8/10。**

### 3.6 “B-08”核对

任务来信将“B-08 去 AI 味/写作质量真实模型对比”列为待跑项；经核对 `docs/46 §6.2`：**B-08 实际是技能系统收口（冲突体检、A/B 记录、39 项断言、效果看板）**，并不是写作质量对比入口；未发现名为“B-08 去 AI 味/写作质量对比”的既有测试入口。本次：
- 技能系统的真实模型验收已由 §3.1 `TestSkillRealModelAcceptance` 36/36 覆盖（技能实际装入、上下文与任务/agent 行为）；
- 写作质量真实模型对比已由 §3.5 B-15 真实复跑 + 规则代理 + 失败样本记录覆盖（0/10 未达标，不冒充通过）；
- 未将 B-08 标记为“真实模型对比通过”。

## 4. 仍未验证 / 外部阻塞

- ≥8h 长跑、正式环境、真实账号/平台发布与真实凭证、真机、Mac 构建、代码签名、真人盲测、owner 决策项、B-11 第二阶段/RC 冻结项：未触碰、保持阻塞。
- R01–R05 真实浏览器旅程：需 Chrome 已登录/扩展授权标签（R02 需真实账号后台）方可执行，未执行。
- AW13 真实模型 4/6 旅程失败（ai_timeout、输出检查、awaiting_input），需后续修复/调优，不计通过。
- B-15 仅 1 轮，规则代理 0/10、2 骨架；未完成 3 轮中位数与人工盲评，保持部分完成。
- `gpt/auto` 不支持 tools/文生图；`agent_chat` 已改用支持 tools 的 `workbuddy-ai/deepseek-v4.1-flash`。两者均为本机网关，非外部官方 API。

## 5. 证据清单（本目录）

- `package-info.json`、`verify-package.log`
- `packaged-baseline.json`、`packaged-baseline-run.log`
- `g7-gateway-setup.log`、`g7-usage-ai-call.json`
- `skills-real-model/real-model-results.json`、`skills-real-model/go-test.log`
- `cxef05-real/cxef05-real-sampling.jsonl`、`cxef05-real/go-test.log`
- `rreal-contract.log`
- `aw13-real/go-test.log`
- `b15/run.log`、`b15/b15-run-results.json`、`b15/summary-w11.json`、`b15/eval.log`、`b15/generated/*.md`、`b15/scores/*.json`、`b15/scores/summary.json`
- 对外只引用本目录脱敏副本；原始临时日志在 `server/test-results/`（未提交）。