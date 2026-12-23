# W23 B-11：跨版本存量未消费授权行 `item_hash` 兼容评估

## 1. 任务与基线

- **切片目标**：评估 W22 在 `server/internal/app/agent_grants.go` 的 `agentGrantWorkHash` 中追加 `SectionCount` / `BodyChars` 后，旧版本创建、尚未消费的 grant 行在升级后 apply 的兼容行为；优先 fail-closed（明确错误码 / 提示重新发起授权）或安全过期 / 重签策略；不得放宽或绕过 canonical hash 校验，不得破坏审计完整性。
- **基线**：`main @ 2cd82fbb`（W22 最终提交，CI Run 51324775409 全绿）。
- **约束执行**：仅新增 B-11 测试文件；未改迁移、接口契约 / 路由 / 默认开关、前端、`shared/`、`desktop/src`、`deploy/`；未 stage / commit / push；未触碰受保护文件清单；未删 / 跳 HC-01~31；未写真实密钥。

## 2. 公式对比与影响面

### 2.1 旧公式（W17/W18，W22 之前，commit `e416015b`）

```
raw = workspace_id | work_id | title | content_format | format_family |
      status | revision | updated_at(RFC3339Nano,UTC) | account_name
```

### 2.2 新公式（W22 起，当前 `agentGrantWorkHash`）

在旧字段之后追加两段本地库聚合统计：

```
raw = …旧字段… | section_count | body_chars
```

- `section_count`：`work_section` 按 `work_id` 计数；
- `body_chars`：`char_length(content_md)` 求和（SQL 字符口径）。

### 2.3 调用点（生产代码仅两处）

| 位置 | 作用 |
| --- | --- |
| `postAgentGrantCreate`（回填） | 按本工作区真实对象状态重算 canonical 哈希并落库 |
| `postAgentGrantApply`（复核） | 本地只读查询当前摘要，重算 canonical 哈希与库内 `item_hashes[idx]` 比对 |

无其他生产代码计算该哈希；定时任务 / 智能体工具目录未引入任何批量执行工具。

## 3. 行为结论

### 3.1 现状即 fail-closed（无需改生产代码）

apply 校验顺序（`postAgentGrantApply` → `agentGuardGrantState`）：

1. 状态守卫：已撤销 / 已消费 / 已过期 / 动作类型不在只读白名单 → 对应 409 错误码；
2. 清单内校验：`item_id` 必须属于授权清单，否则 `grant_item_not_in_list`；
3. 请求哈希校验：`item_hash` 非空且与库内哈希一致，否则 `grant_manifest_mismatch`；
4. token 校验：一次性 token 仅存哈希，不匹配 / 伪造 → `grant_token_invalid`；
5. 本地只读复核：对象不存在 / 已删除 / 跨工作区 → 404 并落 `work_not_found` 审计；
6. **canonical 复核**：新公式重算哈希 ≠ 库内哈希 → 409 `grant_manifest_mismatch`，落 `grant_manifest_mismatch` 失败审计，不产生 succeeded 记录，不消费授权，不触达任何外部写入 / 发布链路。

**旧版本存量行的实际表现**：库内 `item_hash` 为旧公式值；升级后第 6 步按新公式复核，新旧 raw 结构不同（新公式尾部多 `|section_count|body_chars`），SHA-256 不存在可行碰撞，判定**确定性 mismatch**。请求侧即便回传旧公式哈希，也只能通过第 3 步（与库内一致），仍在第 6 步被拒。

### 3.2 为何不做双公式兼容 / 回填 / 重签

- **双公式接受会放宽 canonical 绑定**：若旧字段不变而段落数 / 正文字符数发生变化的对象可凭旧公式哈希放行，W22 新增的两段统计就失去绑定意义，违反"不得放宽 / 绕过 canonical hash 校验"。
- **无版本标记、无法安全区分行**：`agent_batch_grant` 表无 schema 版本列；迁移不在本切片范围。运行时无法判断一条 mismatch 行是"旧公式存量行"还是"授权后内容已变的现行行"，两类都必须拒绝。
- **重签不可重建旧状态**：旧版本签发时看到的摘要字段（段落 / 字符统计）未在库内留存，升级后无法离线复算旧公式基线；任何"按现状重新签名再放行"都等于跳过复核。
- **TTL 自然兜底**：授权有效期固定 15 分钟（`agentGrantTTL`），升级前签发的存量行在升级后 15 分钟内自然过期；跨版本残留窗口被 TTL 限定在分钟级。

### 3.3 处置决定

- **生产代码零改动**：`server/internal/app/agent_grants.go` 本次 diff 为空（已 `git diff` 复核）。
- **fail-closed 行为由回归测试锁定**（见 §5），防止后续改动误开兼容旁路。
- **错误口径**：沿用 409 `grant_manifest_mismatch`（提示"清单内容已变化，授权失效"）；用户需在面板重新勾选、发起新的一次性授权。无独立"重新发起授权"入口（见 §6 前端观察）。

### 3.4 审计完整性

- 失败审计记录的 `item_hash` 为授权行内既有哈希（旧公式值），不被重写为新公式值；本切片回归测试显式锁定该口径。
- token 明文不落库、不落审计、不回显（既有守卫，未改动）。
- 失败项不重置已成功项、不整体消费授权；逐项审计、失败隔离、`attempt ≤ 5` 口径全部沿用。

## 4. 改动文件

| 文件 | 变更 |
| --- | --- |
| `server/internal/app/agent_grant_hash_compat_test.go` | **新增**：跨版本 hash 兼容 fail-closed 回归测试 2 例（含测试内复刻的旧公式 `legacyGrantWorkHashV1`，与生产代码解耦） |
| `server/internal/app/agent_grants.go` | **未修改**（`git diff` 为空） |
| `docs/42-evidence/RC-21/2026-12-23/w23/b11-hash/` | 本报告 + 验证日志 + 复跑脚本（`logs/`） |

未改动：DB 迁移、路由 / 接口契约、`agent_batch_grant` 默认开关、前端源码、`shared/`、`desktop/src`、部署配置；未执行任何 stage / commit / push。

## 5. 分层验证记录

环境：本地 Windows；PostgreSQL `127.0.0.1:5440`；`OPS_TEST_ADMIN_URL=postgres://ops:ops_dev_password@127.0.0.1:5440/postgres?sslmode=disable`；独立 `GOCACHE=%TEMP%\ops-w23-gocache`；目录锁 `%TEMP%\ops-w22-app-test.lock`（串行，finally 释放）；`NO_PROXY=127.0.0.1,localhost,::1`。

| # | 命令 | 退出码 | 结论 | 日志 |
| --- | --- | --- | --- | --- |
| 1 | `go build ./...`（server/） | 0 | 全量编译通过，无告警 | `logs/go-build-w23-b11-hash.log`（0 字节 = 干净） |
| 2 | `go vet ./internal/app` | 0 | 通过，无告警 | `logs/go-vet-w23-b11-hash.log`（0 字节 = 干净） |
| 3 | `go test ./internal/app -run 'TestAgentGrant\|TestHC28' -count=1 -v` | 0 | **27 例 PASS**：23 例 `TestAgentGrant*` + 4 例 `TestHC28*`；`--- FAIL:` 计数 0；`ok ops/internal/app 8.616s` | `logs/go-test-w23-b11-hash.log` |

### 5.1 新增回归用例

**`TestAgentGrantLegacyStoredHashRejectedOnApply`**（跨版本存量行主场景）

1. 播种两段正文作品（段落数 / 字符数非零，避免零值混淆新旧公式）；
2. 经 API 创建 readonly 授权，读取当前本地库摘要，分别计算新公式哈希与旧公式哈希，断言二者不同；
3. 将库内 `item_hashes` 替换为旧公式值，模拟旧版本升级前创建、尚未消费的存量行；
4. apply 携带 token + 旧公式哈希 → 断言 409 `grant_manifest_mismatch`；
5. 审计断言：failed 记录 1 条（`error_code=grant_manifest_mismatch`），succeeded 记录 0 条；审计 `item_hash` 等于授权行既有旧公式哈希（未被重写）；授权未标记 `consumed_at`；
6. 正向对照：对同一未改动作品重新签发授权，apply 返回 200 —— 证明拒绝是公式驱动，不是查询链路失效。

**`TestAgentGrantHashCanonicalBindsSectionAndBody`**（新公式确定性锁定）

- 同一摘要重复计算哈希稳定一致；
- 段落数、正文字符数任一变化 → 规范哈希失效；
- 旧公式（不含两段统计）对同一摘要的值不等于新 canonical 哈希；零值摘要下新旧公式哈希仍可区分；
- 锁定"旧公式值不得满足新 canonical 校验（不得双公式放行）"。

## 6. 前端观察（仅报告，未改）

- 客户端**不计算** `item_hash`：创建时由服务端回填，apply 时仅回显视图内既有值；跨版本公式差异完全在服务端，前端无 hash 口径兼容缺陷。
- mismatch 后面板展示服务端错误信息，并提供"重试此项"；在授权行被拒绝期间，重试仍会失败，需关闭面板重新勾选发起授权。当前无独立"重新发起授权"入口——属可选 UI 改进，不构成安全 / 权限缺陷；按任务约束未改动前端。
- 响应新增字段（`action_type` / `summary_text` / `section_count` / `body_chars`）均为 `omitempty`，旧 readonly 客户端响应结构保持兼容（既有 W22 测试覆盖，本切片未回退）。

## 7. 未验项、剩余风险与后续建议

### 7.1 本切片未重跑（不计为通过）

- HC-01~27 / 29~31 全套：本切片未触碰 HC 源码；定向命令按任务指定仅含 `TestHC28`。W22 全套 HC 已绿（`app-hc-test.log`），本次无相关改动。
- `internal/db` 迁移演练（FreshUp / LegacyUpgrade / Down 矩阵）：与 hash 公式无耦合，未在本切片重跑。
- 真实多人协作、多工作区并发、桌面 Electron 真实窗口 E2E、真实外部平台采集 / 发布链路：沿用 W22 口径，未验证。

### 7.2 后续建议（需 owner 决策，不在本切片开工）

- 若未来希望为存量旧授权提供平滑过渡，可选路径：① 维持现状，旧行在 TTL 内强制失效（fail-closed，当前行为）；② 引入带版本号的重签机制，在用户显式重新授权后换发新公式哈希。**两者都不得在 canonical 复核上接受旧公式**；任何兼容旁路须先完成红线 / 守卫修订与 owner 复核。
- 若后续修改哈希公式，应同步评估存量行策略，并在 `docs/90` 登记变更理由、影响与取舍。

## 8. 红线核验对照

| 红线要求 | 本切片状态 |
| --- | --- |
| 不得放宽 / 绕过 canonical hash 校验 | 未放宽；测试锁定旧公式不可放行 |
| 不得破坏审计完整性 | 未破坏；失败审计记录行内既有哈希，token 明文不落审计 |
| 不改迁移 / 接口契约 / 路由 / 默认开关 | 未改 |
| 不改前端（发现缺陷先报告） | 未改；仅记录 §6 观察 |
| 不删 / 跳 HC-01~31 | 未触碰 HC 源码与测试 |
| 不写真实密钥 | 未写；测试库连接串为本地开发占位 |
| 不 stage / commit / push | 未执行 |
| 不碰受保护未提交文件 | 未触碰（`.gitignore`、`renderer/pages/agent/*`、`renderer/styles*.css`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`debug.log`、`server/test-results/*`、`需求.txt` 均保持原样） |
