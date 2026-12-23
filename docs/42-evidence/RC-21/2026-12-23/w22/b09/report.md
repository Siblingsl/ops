# W22 B-09 切片报告：Office 导出 OOXML rels 的 External Target scheme 严格白名单

- 日期：2026-12-23
- 基线：`main @ 1a01673b`
- 范围：`server/internal/app/cx_office_structure.go` 的 External 关系分支增加严格 scheme 白名单校验；补 Go 回归测试。
- 约束遵守：未 commit / push；未改 `docs/04/05/06/08/90/46`；未触碰受保护未提交文件（`.gitignore`、`renderer/pages/agent/*`、`renderer/styles.css`、`renderer/styles/desktop-creative.css`、`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go`、`server/test-results/*`）；未 stage；未删/跳/改 HC 测试；未写真实密钥；测试仅本地内存 OOXML，不写真实文件、不联网。

## 1. 改动文件

| 文件 | 改动 | 规模 |
| --- | --- | --- |
| `server/internal/app/cx_office_structure.go` | External 分支接入新校验 `cxOfficeCheckExternalTarget`；新增 scheme 白名单/host/地址/非法字符校验；包内关系路径闭合与穿越逻辑零改动；文件头注释同步 | +41 / -1 |
| `server/internal/app/cx_office_structure_test.go` | 新增 3 个回归测试：白名单通过、非法 scheme/形态拒绝、控制字符与分隔符拒绝；imports 补 `errors`、`net/http` | +78 |

`git diff --stat`：2 files changed, 119 insertions(+), 1 deletion(-)。未新增生产路由、工具、批量动作或外部写入。

## 2. 方案与校验规则

### 2.1 现状改动点

`cxOfficeCheckRels` 中，`TargetMode=External` 的关系原先直接 `continue`，跳过包内闭合校验且未限制 scheme。本次在豁免前插入 `cxOfficeCheckExternalTarget(rel.Target, relsName)`；非 External（包内）关系仍走原有解析：根相对/相对路径拼接、`cxOfficePartNameSafe` 绝对路径/反斜杠/`.`/`..` 拒绝、部件命中校验，逻辑与断言保持不变。

### 2.2 严格白名单规则（`cxOfficeCheckExternalTarget`）

1. **空目标拒绝**：`strings.TrimSpace(target) == ""` 直接拒绝。
2. **非法字符拒绝**：逐个 rune 检查，控制字符（`<= 0x1F`）、空格（`0x20`）、DEL（`0x7F`）、反斜杠 `\` 一律拒绝。
3. **解析**：`net/url.Parse`；解析失败拒绝。
4. **scheme 大小写不敏感**，统一 `strings.ToLower` 后仅允许：
   - `http` / `https`：必须含非空 host（`u.Hostname() == ""` 拒绝）；**拒绝 userinfo**（`u.User != nil` 拒绝，覆盖 `https://user:pass@host`、`https://host@evil` 等形态）。
   - `mailto`：地址部分（`?` 之前）非空，拒绝仅 scheme（`mailto:`）与无地址仅 hfields（`mailto:?subject=x`）。
   - 其余 scheme 全部拒绝：`javascript:`、`file:`、`data:`、`ftp:`，以及无 scheme 的相对路径（`notes.html`）、协议相对引用（`//host/path`）等。
5. **错误口径**：所有拒绝路径统一 `422 artifact_invalid`；错误文案只回显关系部件名（`relsName`），不回显 Target 本身，避免泄漏敏感内容。
6. **不放宽既有断言**：未改动 AIGC 自定义属性、core description、DOCX 页脚声明等其他校验；本校验不替代真实 Office/WPS 打开兼容验证。

### 2.3 测试覆盖（本地内存 OOXML，不联网）

通过用例（`TestW22B09ExternalSchemeAllowed`）：

- `https://example.com/notes`
- `http://example.com`
- `HTTPS://EXAMPLE.COM/path`（scheme 大小写不敏感）
- `MailTo:ops@example.com`（scheme 大小写不敏感）
- `mailto:ops@example.com?subject=Hi`

拒绝用例（`TestW22B09ExternalSchemeRejected`，断言 422 + `artifact_invalid`）：

- `javascript:alert(1)`
- `file:///etc/passwd`
- `data:text/plain,hello`
- `ftp://example.com/file`
- `notes.html`（相对路径，无 scheme）
- `//example.com/path`（协议相对引用）
- `""`（空 Target）
- `https://`（缺 host）
- `http:///example.com`（缺 host）
- `mailto:`（缺地址）
- `mailto:?subject=x`（缺地址，仅 hfields）
- `https://user:pass@example.com`（userinfo）
- `http:example.com`（无 host 的 opaque 形态）

控制字符/分隔符用例（`TestW22B09ExternalRejectsControlAndSeparatorChars`，直接调用校验函数，断言 422 + `artifact_invalid`）：`\x00`、`\n`、`\r`、反斜杠。

既有 `TestC3OfficeStructureExternalRelIsExempt`（合法 `https://` 链接豁免包内闭合）保留并继续通过；其余既有包结构/穿越/占位符/重复 Id/悬空目标等用例零改动、继续通过。

## 3. 测试证据

### 3.1 gofmt

- 命令：`gofmt -l server/internal/app/cx_office_structure.go server/internal/app/cx_office_structure_test.go`
- 结果：无输出（两个文件格式干净）。

### 3.2 定向 Go 测试（目录锁串行 + 独立 GOCACHE）

- 锁：`$env:TEMP\ops-w22-app-test.lock`（排他文件锁，避免与共享 `ops_test` 并发）。
- 独立缓存：`GOCACHE=$env:TEMP\ops-w22-b09-gocache`。
- 命令：
  - `go test ./internal/app -run 'TestC3OfficeStructure|TestW22B09' -count=1`
  - `go test ./internal/app -v -run 'TestC3OfficeStructure|TestW22B09' -count=1`
- 结果：**全部 PASS，EXIT=0**（非 verbose `ok ops/internal/app 9.140s`；verbose 15 个顶层用例（12 个既有 `TestC3OfficeStructure*` + 3 个新增 `TestW22B09*`）与 13 个拒绝子用例全部 `--- PASS`，`ok ops/internal/app 9.084s`）。
- 日志：
  - `logs/go-test-w22-b09.log` / `logs/go-test-w22-b09.exit`（EXIT=0）
  - `logs/go-test-w22-b09-verbose.log` / `logs/go-test-w22-b09-verbose.exit`（EXIT=0）

### 3.3 go vet

- 命令：`go vet ./internal/app`
- 结果：**EXIT=0**，无诊断输出。
- 日志：`logs/go-vet-w22-b09.log` / `logs/go-vet-w22-b09.exit`（EXIT=0）。

### 3.4 go build

- 命令：`go build ./...`
- 结果：**EXIT=0**，无诊断输出。
- 日志：`logs/go-build-w22-b09.log` / `logs/go-build-w22-b09.exit`（EXIT=0）。

## 4. 边界与未验证项

1. 本切片只覆盖 Office 导出 OOXML 包内 rels 的 External Target；浏览器内出站链接、桌面 MCP/OAuth、分享链接等路径的 scheme 守卫不在本次范围。
2. 校验为本地静态结构校验，不发起任何网络请求；真实 Office/WPS 打开兼容、外部链接可达性未验证。
3. 未运行全量 `./internal/app` 套件、renderer 单测/边界守卫与桌面 E2E（沿用 W21 资源/范围口径）；本切片未改前端、桌面主进程、共享契约或数据表。
4. 邮件地址仅做非空与非法字符/分隔符检查，不做邮箱格式 RFC 严格校验；多收件人逗号分隔形态不拦截。

## 5. 环境阻塞与处理说明（需 Organizer 知悉）

工作树中存在另一并行 W22 B-11 切片的**未跟踪**文件，会导致 app 包测试环境准备失败 / 测试编译失败，与本 B-09 改动无关：

1. `server/internal/db/migrations/00160_agent_grant_summary_action.sql`：两个 `DO $$ ... $$` 块未按仓库 goose 约定包裹 `-- +goose StatementBegin/StatementEnd`，goose 按分号切分后报 `unterminated dollar-quoted string`，全新库迁移失败。
2. `server/internal/app/agent_grant_summary_test.go`：`strings.Contains(apply.body, ...)` 类型不匹配（`apply.body` 为 `[]byte`），app 测试包编译失败。

处理方式：执行上述 B-09 测试 / vet / build 期间，将这两个文件**临时移出**对应目录（备份于本机 `%TEMP%\ops-w22-b09-relocate\`），命令结束后**原样恢复**；恢复前后 SHA256 比对一致（`RESTORED_MIGS=True`、`RESTORED_TEST=True`）。本切片未修改这两个文件的任何内容，也未代为修复；建议由 B-11 工单补齐 goose 标记与 `string(apply.body)` 类型转换后再跑全量 app 套件。

## 6. 未回写声明

按任务要求，本切片未更新 `docs/04/05/06/08/90/46`；实施状态与验收口径由 Organizer 统一回写。
