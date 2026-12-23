# W19 D-03（RC-13 解冻）TTS / 实时语音 · 本地/mock 可验证部分 — 证据报告

- 日期：2026-12-23（Asia/Shanghai）
- 任务：docs/46 §3 D-03「双模式语音（听写 + 实时语音）」W19 切片；RC-13 解冻范围内**只做本地/mock 可验证部分**
- 仓库：`F:\code\project\OPS`；改动全部留工作树，**未 commit / 未 push**，由 Organizer 复核提交
- 执行环境：Windows 本地；PostgreSQL 开发库 `127.0.0.1:5440`；Go 工具链按 `server/go.mod`（go1.26.12）

## 1. 范围与边界

### 1.1 本切片实施并本地/mock 验证的部分

复用既有 AI provider 抽象（`resolveRoute` / `aiClientForRoute` / `ai.Transcribe` / `ai.Speech` / `ai.Transcribe` 既有封装）与既有 `ai_call` 账本、既有 `checkLimit` 日预算闸门，补齐语音链路的本地可验守卫：

1. **单会话回合上限**（防滥用）：同一 `agent_voice_session` 回合数达到上限后拒绝新回合，429 `voice_turn_limit`；同 `request_id` 幂等重放不重复计数。
2. **日预算闸门接入语音上游调用**：ASR 转写、TTS 合成、realtime 凭据签发前先走既有 `checkLimit`；额度不足直接拦截 `ai_quota_exceeded`，**不触达上游**（不凭本机停止播音声称零计费，27 §11.4.3）。
3. **ASR / TTS / realtime 分别记账进既有 `ai_call` 账本**：成功 `ok`、失败 `failed`；ASR 用量按转写字符数代理、TTS 按合成文本字符数代理、realtime 行记录上报音频时长与供应商；失败也留档，供预算核对与降级审计。**未新增数据表、未新增路由、未新增 feature flag。**
4. **实时会话 30 分钟硬时长上限**（27 §11.4.3）：凭据签发与 WS 代理两处均校验会话年龄，超龄 409 `voice_session_expired`。
5. 定向回归：既有 W16 双模式语音服务端用例全部复跑通过（见 §4）。

### 1.2 明确不做 / 阻塞项（真实供应商外部未验，不伪造通过）

- **真实供应商 Key 未配置**：未在代码、日志、测试数据中写任何真实密钥；`asr`/`tts`/`realtime` 真实上游连通性、音频质量、实时双向握手与流式播放均**未验证**。
- **线上语音验收阻塞**：真实 ASR 转写准确度、TTS 音色/音频流、realtime 上游 WebSocket 会话、真机麦克风采集、桌面端真实播音/打断链路，需具备真实供应商 Key 与真机环境后另行验收。
- **未改动**：渲染器 `VoiceBar.tsx` / `RealtimeVoiceBar.tsx`、桌面桥 `voice-realtime.ts` / `ipc/voice.ts`（既有 W16 实现与桌面桥单测保持原样，本切片未扩展前端契约测试）。
- 未新增外部写入；未触碰定时任务/批量执行语义；未改 `shared/`、`docs/46`、受保护未提交文件（`.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`需求.txt`、`debug.log` 等）。

## 2. 规格与代码基线

读取核对的来源：

- `docs/46-未完成功能实施总规划与并行任务拆解-2026-12-21.md` §3 D-03（UD-03-1～6）、§2 并行总则、§1 基线口径
- `docs/04-需求与功能分级.md`（语音相关条目核对）、`docs/06-数据与技术架构.md`（`agent_voice_session` / `agent_voice_turn` 表与语音路由）、`docs/08-开发与测试计划.md`（DEV-AI27-16 第一～六批 V01～V08 记录）、`docs/42-真实闭环验收总台账.md`（RC-13 / voice 条目）、`docs/90-决策与变更记录.md`（D-190 / D-221 语音能力定位与 B/C 档默认关口径）
- 归档设计：`docs/archive/27-AI对话增强分析与Codex桌面端对标设计.md` §11.4（语音输入 / TTS / realtime、§11.4.3 额度与隐私、§11.4.5 错误码）
- 既有实现：`server/internal/app/agent_voice.go`（会话/回合/ASR/TTS/realtime 凭据与 WS 代理）、`server/internal/ai/transcribe.go`、`server/internal/ai/speech.go`、`server/internal/app/aicore.go`（`resolveRoute` / `checkLimit` / `tokensToday` / `ai_call` 账本）
- 既有测试：`server/internal/app/agent_voice_test.go`、`agent_voice_realtime_test.go`；桌面桥测试 `desktop/test/voice-realtime.test.cjs`

基线结论：W16 已落地接口契约、角色/越权守卫、音频不落盘、同 request_id 幂等、上游失败保留 error 回合、WS 双向透传与令牌鉴权；本切片在此之上补齐**预算/限额守卫与账本入账**这一本地缺口。

## 3. 改动清单

### 3.1 修改：`server/internal/app/agent_voice.go`（+82 / -4，未提交）

- 新增包级可测常量：`voiceMaxTurnsPerSession = 100`、`voiceRealtimeMaxAge = 30 * time.Minute`（包级变量，测试可下调；默认值对应 27 §11.4.3 口径）。
- `createVoiceTurn`：
  - 幂等重放之后、回合落库之前，查询本会话回合数，达到上限返回 429 `voice_turn_limit`。
  - ASR 音频上游调用前接入 `s.checkLimit(ctx)`；上游成功/失败分别记录 `ai_call` 行（task_type `asr`，用量=转写字符数，refs 含音频字节数/文件名/时长）。
  - `commit_realtime` 回合记录 `ai_call` 行（task_type `realtime`，refs 含上报 `audio_ms` 与供应商）。
- `synthesizeVoiceTurn`：TTS 上游调用前接入 `s.checkLimit(ctx)`；合成成功/失败记录 `ai_call` 行（task_type `tts`，用量=文本字符数，refs 含音色/音频字节数）。
- `createVoiceRealtimeToken`：查询带出 `created_at`；超 30 分钟返回 409 `voice_session_expired`；签发前接入 `s.checkLimit(ctx)`。
- `realtimeVoiceProxy`：查询带出 `created_at`；同样超龄拒绝 `voice_session_expired`（令牌有效但会话超龄）。
- 新增 `recordVoiceCall` 辅助函数：复用既有 `ai_call` 表写入语音调用账本，空身份直接返回，错误码截断复用既有 `truncate`。

### 3.2 新增：`server/internal/app/agent_voice_guards_test.go`（未提交）

7 个本地/mock 定向用例（`TestW19D03*`）：

| 用例 | 覆盖点 |
|---|---|
| `TestW19D03VoiceTurnLimit` | 单会话回合达上限 429 `voice_turn_limit`；重放不重复计数 |
| `TestW19D03VoiceQuotaGateASR` | 日预算超额时 ASR 被闸门拦截 `ai_quota_exceeded`，且**未触达上游**（mock 上游计数断言） |
| `TestW19D03VoiceQuotaGateTTS` | 日预算超额时 TTS 被闸门拦截 `ai_quota_exceeded`，未触达上游 |
| `TestW19D03VoiceQuotaGateRealtimeToken` | 日预算超额时不签发 realtime 凭据 `ai_quota_exceeded` |
| `TestW19D03VoiceLedgerRecordsASRAndTTS` | ASR/TTS 成功入账 `ai_call`（字符数与状态断言）；`commit_realtime` 记 realtime 行（供应商/时长断言） |
| `TestW19D03VoiceLedgerRecordsTTSFailure` | TTS 上游失败也落 `failed` 账本行，错误码 `voice_provider_unavailable` |
| `TestW19D03RealtimeSessionAgeGuard` | 会话超龄（DB 回填 1 小时前）凭据签发与 WS 代理均拒绝 `voice_session_expired` |

测试种子路由复用既有 `seedVoiceRoute` 模式；密钥占位值为测试假值，非真实凭据；上游均为 `httptest` 本地 mock，不产生外部费用。

## 4. 实跑命令与结果

### 4.1 定向服务端测试（新用例 + 既有 W16 语音回归）

```powershell
$env:GOCACHE = '<agent 工作区>\gocache'   # 独立缓存（见 §5 环境说明）
$env:NO_PROXY = '127.0.0.1,localhost,::1'
cd F:\code\project\OPS\server
go test ./internal/app/ -run 'TestW19D03|TestW16' -count=1 -timeout 300m -v
```

- 退出码：**0（PASS）**；日志：`w19/d03/w19-d03-targeted-tests.log`；退出记录：`w19/d03/w19-d03-targeted-tests.exit`
- 结果摘要（日志内逐条）：
  - 新增 7 个 `TestW19D03*` 全部 **PASS**（1.15s / 0.19s / 0.16s / 0.16s / 0.20s / 0.12s / 0.11s）
  - 既有 W16 语音用例全部 **PASS**：`TestW16FeatureGatesAndSessionLifecycle`、`TestW16V01DictationTranscribeEdit`、`TestW16V02RealtimeCommitAndDedup`、`TestW16V05ASRTranscribesWithConfiguredRoute`、`TestW16V05ASRFailureKeepsErrorTurn`、`TestW16V05ASRMissingRouteRejects`、`TestW16V07TTSSynthesizesTurn`、`TestW16V07TTSFailureKeepsLedger`、`TestW16V07TTSMissingRouteRejects`、`TestW16V08RealtimeTokenContract`、`TestW16V08RealtimeTokenIssuedWithRoute`、`TestW16V08RealtimeProxyRelays`、`TestW16V08RealtimeProxyRejectsBadToken`
  - 包结论：`ok ops/internal/app 14.673s`

### 4.2 静态检查

```powershell
go vet ./internal/app/
```

- 退出码：**0**（无输出）；日志：`w19/d03/w19-d03-vet.log`（0 字节，clean）；退出记录：`w19/d03/w19-d03-vet.exit`

### 4.3 未执行 / 未覆盖

- 未跑 `./internal/app/` 全包（并行切片占用与本机资源限制；本切片定向回归 + vet 通过）。全包结果需 Organizer 在合并窗口统一复跑。
- 未跑渲染器单测 / 桌面 E2E：本切片未改前端与桌面主进程；既有桌面桥单测 `desktop/test/voice-realtime.test.cjs` 未在本切片复跑。
- 未跑真实供应商 ASR/TTS/realtime 冒烟（缺 Key，属外部阻塞）。

## 5. 环境与过程说明

- 并行编译期间共享默认 `GOCACHE` 出现 facts/链接文件缺失的假失败（`undefined: cxOfficeRelBaseDir`、`could not import internal/byteorder` 等，均为缓存损坏症状，非源码缺陷）。按协调要求**未再清理全局缓存**，后续编译/测试均使用 agent 工作区下独立 `GOCACHE`（`C:\Users\User\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38461288675740418\agents\s_000Q2U7fanj\gocache`）。
- 基线复核：开工前 `git status` 确认既有未提交改动（`.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go` 等）原样保留；本切片仅新增 `agent_voice_guards_test.go` 并修改 `agent_voice.go`，未夹带无关改动。
- 本切片**未涉及**新路由、数据库迁移、feature flag、外部平台写入；`agent_voice_session` / `agent_voice_turn` 表结构未改。

## 6. 待解阻与后续（不代拍板）

1. **真实供应商验收（阻塞）**：需 owner/运维提供 `asr`/`tts`/`realtime` 真实供应商 Key 并录入既有模型供应商配置（加密存储），再做线上转写、合成、realtime 双向链路冒烟与真机麦克风/播音验收。
2. **语音用量计费口径**：本切片按字符/音频时长代理入账 `ai_call`；正式计费（按音频分钟/供应商定价）需在模型配置或账本口径补充后由后续切片实现，本切片未改计费规则。
3. **前端/桌面契约补测**：渲染器语音栏与桌面桥的本地单测覆盖为 W16 既有水平，后续可补源码守卫与桥接契约用例；realtime 真实事件流仍以供应商联调为准。
4. 文档回写（`docs/04/06/08/42/90`）由各波接线/回写工单统一处理，本切片不直接改共享文档。

## 7. 证据文件

- `w19/d03/report.md`（本文件）
- `w19/d03/w19-d03-targeted-tests.log` / `w19-d03-targeted-tests.exit`
- `w19/d03/w19-d03-vet.log` / `w19-d03-vet.exit`
