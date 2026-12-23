# W16-B05 / B-07 本地真实模型验收报告

- 日期：2026-12-23（Asia/Shanghai）
- 仓库基线 HEAD：`f23f0b6d5d64067e84a7753dc61033836809cf45`（未提交、未推送；本次未改动受保护文档、路由权限、锁文件）
- 执行范围：仅 B-05（去 AI 味 / 自然化改写）与 B-07（创作模板增强）真实网关采样、链路核验与本地单元测试基线。
- 密钥口径：网关 key 仅从环境变量 `OPS_GATEWAY_KEY` 读取，未写入任何证据文件、日志或脚本常量；证据 JSON 只记录 provider id/name/base_url/models 与模型名。

## 1. 环境与网关

| 项 | 值 |
| --- | --- |
| OPS 后端（隔离 e2e 实例） | `http://127.0.0.1:18067/api/v1`，独立库 `ops_e2e`，mock 出站 `127.0.0.1:8191` |
| 本机网关 | `http://127.0.0.1:3425/v1`（本机本地网关进程，非外部官方 API） |
| 文本模型（default/title/outline/section_draft/organize_notes/metric_screenshot/naturalize_suggest） | `gpt/auto` |
| agent_chat 路由 | `workbuddy-ai/deepseek-v4.1-flash` |
| image_gen 路由 | `gpt/gpt-image-2.6`（路由已绑定；出图链路本批未复验，见 §6） |
| 隔离工作区 | `63bfd63d-30a0-48e6-9731-16c70b1b704e`；管理员 `skyeder`（密码来自环境变量） |
| 网关健康探测 | `GET /v1/models` → 200；`gpt/auto`、`workbuddy-ai/deepseek-v4.1-flash` 直连对话探针 → 200 |

> 说明：仓库内另有一个此前会话遗留的 `ops.exe serve`（监听 18068 / mock 8091，主 `ops` 库），本批未改动、未复用；本批后端为上面的隔离 e2e 实例。

## 2. B-05 去 AI 味 / 自然化改写（真实网关多批采样）

链路：建作品 → 写观点 → 确认大纲 → 写入套话段落 → `POST /works/{id}/naturalize/analyze`（纯规则只读）→ 取首条线索 `POST /works/{id}/naturalize/suggest`（真实模型，登记 `ai_call` 账本，不写作品/段落）。

共 3 批，全部 200，失败样本 0。账本（`ai_call`，provider=`W16 本机网关`）与 HTTP 时延对照：

| 批次 | 命中规则 | 线索数 | 建议条数 | suggest HTTP 时延 | 账本时延 ms | 输入/输出 tokens | ai_call_id |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | transition_overload（首先） | 7（连接词堆砌 3、模板化开头 1、三段式排比 1、空泛修饰 1、模板化结尾 1） | 2 | 7737 ms | 7674 | 733 / 181 | `7e9ed74f-a719-45c4-b86c-2df21d4e86c8` |
| 2 | transition_overload（值得注意的是） | 4（行业套话 1、模板化开头 1、连接词堆砌 1、三段式排比 1） | 2 | 5476 ms | 5379 | 734 / 140 | `723e6b22-ca8f-4115-9b3a-dedf22659820` |
| 3 | transition_overload（最后） | 5（模板化结尾 1、模板化开头 1、连接词堆砌 1、空泛修饰 2） | 2 | 3731 ms | 3700 | 727 / 125 | `183abcf9-288b-4bce-90a4-6b82d4a30ddb` |

### 2.1 建议一致性与样例

- 三批建议标签均为「自然简洁 / 自然简洁」口径，保留原意与事实、去掉程式化连接词，未新增数据、案例、引语或人物，符合 naturalize 任务约束；建议条数均落在契约 1–3 条区间。
- 批次 1 样例（首条建议）：
  - 原文片段：「首先，随着新媒体的发展，我们非常重视内容质量。这是态度，是观点，更是立场。其次，AI 工具确实提升了效率，综上所述，人工确认仍然必要。」
  - 改写：「随着新媒体的发展，我们越来越重视内容质量。这不仅是一种态度，也体现了我们的观点和立场。AI 工具确实提升了效率，但内容最终仍需要人工确认。」
  - 说明：去掉顺序连接词，让表达更连贯。
- 批次 2 样例：「在这个信息爆炸的时代，大家都在谈 AI 赋能写作。这套方法论不仅提升了产出效率，也降低了成本，还改变了团队的协作方式。」
- 批次 3 样例：「优质内容离不开扎实的素材。选题、结构和案例，是写作中值得下功夫的三个方面。希望这篇文章能对你有所帮助。」

### 2.2 时延与 TTFT 口径

- 产品 `naturalize/suggest` 为非流式聚合（`runAIJSON`），HTTP 层未暴露 TTFT；上表 HTTP/账本时延为整段调用耗时。
- 直连网关 `stream=true` 首 chunk 时延（TTFT，nonce 防缓存）见 `gateway-latency.json`：`gpt/auto` 首 chunk 2052 / 2859 / 3062 ms，整段 2735 / 3721 / 4075 ms；`workbuddy-ai/deepseek-v4.1-flash` 首 chunk 1952 ms，整段 2155 ms；4 个样本 `response_id` 互不重复（未命中缓存）。
- 失败样本：无。规则分析命中分布与段落归属见 `b05-sampling.json`。

### 2.3 观察（非产品缺陷）

- 批次 2、3 的建议未带 `note` 字段：`naturalizeSuggestion.Note` 为 `json:"note,omitempty"`，契约允许缺省。
- 批次 3 建议未顺带去除「希望这篇文章对你有帮助」模板化结尾：suggest 按所选 `transition_overload` 规则给建议，设计如此；模板化结尾线索由 `analyze` 单独返回，可再触发一次 suggest。

## 3. B-07 创作模板增强（真实网关链路实跑）

链路：模板列表 → 画像推荐（只读打分）→ 效果归因 → 建作品并绑定模板 → 真实模型大纲生成 → 复制模板 → 版本快照。

### 3.1 内置模板清单（`GET /creation-templates`，200）

| 名称 | 形态 | 内置 | 标签 |
| --- | --- | --- | --- |
| 观点文 | long_article | 是 | [] |
| 教程文 | long_article | 是 | [] |
| 单问深答 | qa_article | 是 | [] |
| 攻略笔记 | image_note | 是 | [] |
| 知识卡片 | card_post | 是 | [] |

### 3.2 按画像推荐（`GET /creation-templates/recommended?account_id=...`）

账号 `W16-B07 模板账号`（wechat_mp / long_article）。先在未设定位标签时跑一遍：5 个模板入榜，形态匹配项 score=4（理由：平台匹配、形态匹配），形态不匹配项 score=2（理由：平台匹配）。

随后通过 `PUT /accounts/{id}/profile` 写入定位标签 `["观点","职场"]`，并经产品接口新建工作区模板「W16 观点匹配模板」（wechat_mp / long_article，标签 `["观点"]`）。复核结果（`b07-recommended-tags.json`，200，共 7 条）：

| 模板 | 标签交集 | 平台匹配 | 形态匹配 | 分数 | 理由 |
| --- | --- | --- | --- | --- | --- |
| W16 观点匹配模板（手工） | 1 | 是 | 是 | 7 | 标签命中：观点；平台匹配；形态匹配 |
| 教程文（内置） | 0 | 是 | 是 | 4 | 平台匹配；形态匹配 |
| 观点文（内置） | 0 | 是 | 是 | 4 | 平台匹配；形态匹配 |
| 观点文 副本 | 0 | 是 | 是 | 4 | 平台匹配；形态匹配 |
| 单问深答 | 0 | 是 | 否 | 2 | 平台匹配 |
| 攻略笔记 | 0 | 是 | 否 | 2 | 平台匹配 |
| 知识卡片 | 0 | 是 | 否 | 2 | 平台匹配 |

标签命中模板排第一；平台/形态均不匹配的模板被分数 0 过滤（未出现）。

### 3.3 模板卡片大纲生成（真实模型）

- 绑定内置「观点文」建作品，写观点后 `POST /works/{id}/outline/generate` → 200。
- 账本：`outline`，provider `W16 本机网关`，model `gpt/auto`，输入 1151 / 输出 926 tokens，账本时延 10195 ms，HTTP 10287 ms，`ai_call_id` `5e23c31d-dbc3-4827-94c1-fe86a8dddf82`。
- 模型返回 6 个大纲项（在模板区间 3–6 内），标题与要点围绕「事实边界、风格一致、人工确认」展开，未出现占位符 / TODO。样例首项：
  - 标题：「AI 辅助写作的关键：事实边界、风格一致与人工确认」
  - 要点：AI 可参与资料整理、内容组织和文字表达，但需明确三条边界——事实不能凭空补充、表达不能偏离账号风格、最终内容必须人工确认。
- `refs` 记录 `creation_template=观点文`、`model=W16 本机网关 / gpt/auto`、任务类型 `outline`、画像与素材装配槽位；本次无选入素材，`cx_basis.coverage=partial`，省略项已登记「material」。
- 复制模板：`POST /creation-templates/{观点文}/copy` → 200，副本「观点文 副本」`d3437853-a2e8-40dd-9a9e-2667f7f5d0ce`，revision 1；`GET .../versions` → 200，1 条版本快照（revision 1，快照名「观点文 副本」）。
- 效果归因（`GET /creation-templates/impact?template_id=...`，200）：新模板作品数 0、检查项 0、通过率 0、有检查作品 0、有发布作品 0，可用指标为空——与空模板现状一致；归因计数与工作区隔离由既有单测覆盖（见 §4）。

## 4. 本地单元测试基线（隔离 `ops_test` 库）

未改动任何生产源码或测试；以下为改动前基线复跑结果，命令在 `F:\code\project\OPS\server` 下执行。

| 用例集 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| B-05 自然化 | `go test ./internal/app -run 'TestNaturalize(AnalyzeDoesNotWrite\|SuggestLedgerAndNoWrite\|Permission\|NoForbiddenWording)' -count=1 -timeout 180s` | 0 | `ok ops/internal/app 14.346s`（4 个用例全过） |
| B-07 模板增强 | `go test ./internal/app -run 'TestCreationTemplate(TagFilter\|CopyIndependent\|Impact\|Recommended\|WritePermission)' -count=1 -timeout 180s` | 0 | `ok ops/internal/app 11.918s`（5 个用例全过） |

原始日志：`b05-unit-tests.log`、`b07-unit-tests.log`。

> 环境备注：并发运行期间检测到其他会话遗留的 `db.test.exe`（`internal/db` 迁移演练）测试进程持有/竞争测试库；此时 B-07 用例偶发超时或退出码 `0xffffffff`，隔离单跑与本次复跑均通过。判定为环境并发干扰，非 B-07 逻辑缺陷；建议后续跑全量 `app` 包前先确认无残留 `db.test` 进程。

## 5. 修改文件清单

本次未修改 `server/`、`renderer/`、`shared/`、`desktop/`、`deploy/` 任何生产源码、契约或测试；未 `git add/commit/push`。

证据目录 `docs/42-evidence/RC-21/2026-12-23/w16/b05-b07/` 新增：

| 文件 | 用途 |
| --- | --- |
| `report.md` | 本报告 |
| `sample-w16-b05-b07.mjs` | B-05 三批采样 + B-07 模板/推荐/大纲/复制链路采样脚本 |
| `probe-and-recommend.mjs` | 画像标签推荐复核 + 带 nonce 的网关 TTFT 探针脚本 |
| `check-routes.mjs` | 复核并绑定 `image_gen` 路由的脚本（只读 + 路由配置） |
| `b05-sampling.json` | B-05 三批真实模型响应、线索分布、建议样例与账本引用 |
| `b07-sampling.json` | B-07 模板清单、推荐打分、大纲生成、复制与版本快照 |
| `b07-recommended-tags.json` | 带定位标签后的推荐复核结果（标签交集 / 分数 / 理由） |
| `gateway-latency.json` | 直连网关 TTFT / 整段时延、分片与字节数、response_id 去重记录 |
| `server.log` | 隔离 e2e 服务请求日志（无密钥） |
| `run-console.log`、`probe-console.log` | 采样脚本控制台摘要（仅计数与 id，无密钥） |

## 6. 仍未验证项与配合步骤

1. **image_gen 实际出图链路未复验**：`image_gen` 路由已绑定 `gpt/gpt-image-2.6`（DB 已落库：provider `8202122c-390e-42ce-a539-a59e200a846d`），但本机网关 `GET /v1/models` 清单**未列出**该图片模型；本批未调用出图接口。配合步骤：先在网关侧确认 `gpt/gpt-image-2.6` 可用（必要时补登模型清单），再走 OPS 出图接口复验；失败属上游/网关配置，不在 B-05/B-07 文本链路内。
2. **OPS 服务侧 agent_chat 完整对话旅程未覆盖**：路由已指向 `workbuddy-ai/deepseek-v4.1-flash`，网关直连对话探针 200；但未通过 OPS 智能体对话旅程触发 agent_chat 账本。如需覆盖，按 W13 AW13 旅程用例方式起一次真实对话并核对 `ai_call.task_type=agent_chat`。
3. **B-05 建议的人工主观质量评分未做**：本批只记录可用性、规则命中、建议一致性与时延，未做「是否像真人 / 是否过检测」类主观打分；产品文案底线（不得承诺规避检测）由单测 `TestNaturalizeNoForbiddenWording` 守卫。
4. **桌面 Electron 形态 E2E 未走**：本批为后端隔离实例上的真实模型 API 采样；桌面端打包、渲染进程动线与真实窗口交互未复验，需在 `desktop/` 桌面 E2E 环境另行执行。
5. **网关稳定性样本量有限**：文本各 3 批、直连 TTFT 各 3（deepseek 1）；时延受本机负载与上游排队影响，单次数值不作为性能承诺。

## 7. 结论

- B-05：3 批真实网关采样全部成功，0 失败；建议条数符合契约、口径一致、保留原意；时延与 TTFT 已记录（产品接口非流式，TTFT 取自直连探针）。
- B-07：模板清单、画像推荐（标签交集 + 平台/形态打分）、模板绑定大纲生成、模板复制与版本快照、效果归因链路均在真实网关下跑通；推荐排序与过滤行为符合预期。
- 未发现需要最小修复的产品代码缺陷；本次无源码/测试改动。遗留风险与未覆盖项见 §6。
