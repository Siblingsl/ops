# W25-E-07 真实 profile：失效态保留最后已知快照 + 重登后 available（revision 3）

- 日期：2026-12-24（Asia/Shanghai）
- 环境：隔离库 `ops_w19_acceptance` / 隔离工作区 `W19隔离验收工作区` / 测试账号 `W24小红书验收账号`（`5dc0fe90-0524-417e-ac80-6950e780acd5`）/ 隔离桌面 userData 与隔离 Chrome profile；未动开发库 `ops`/真实生产凭据。
- 脱敏：`display_name=造***`、`public_account_id=5472***084`、`external_account_key=xhs_user_id:***`、头像 URL 仅保留宿主 `sns-avatar-qc.xhscdn.com`，不写 cookie/token/密码。

## 1. 失效态（真实 401 后）

在隔离 Chrome profile 清理站点存储后，真实访问 `https://creator.xiaohongshu.com/login?...redirectReason=401&lastUrl=...note-manager`，随后启动隔离桌面端/`account_sync` 触发真实 `platform_login_required`。此时调用 `GET /api/v1/accounts/{account}/platform-profile`（见 `profile-expired-redacted.json`）：

| 观测项 | 实际结果 |
|---|---|
| `platform_connection.availability` | `login_required`（`failure_count=1`） |
| `account_sync` operation | `waiting_login` / `stage=profile` |
| `GET /platform-profile` | HTTP 200，`state=available`，`snapshot.revision=2`（保留上一条最后已知资料：`造***` / `5472***084` / `creator`；bio、verified `unknown`） |
| 降级信号位置 | 连接可用性与同步 operation/UI；接口不清空旧快照、不返回 `not_synced` |

**结论/边界**：现有 `getPlatformAccountSnapshot` 只读 `platform_account_snapshot` 最后成功快照，与实时登录态解耦；本次真实验证到的是“失效时旧资料保留，不作为新采集成功、也不覆盖为空”。未把 `state=available` 解释为当前已登录，也未伪造未登录降级 JSON 字段。

## 2. 用户重登并核对后（available / revision 3）

用户在独立 Chrome 亲自完成测试账号登录（未代替验证码/MFA/扫码）后，经产品“重新核对平台登录 → 我已完成登录，核对账号 → 确认连接此账号”完成身份核对（`review` 外部身份与原连接一致，脱敏 `xhs_***d9a2`；结果“平台连接已验证”），connection 恢复 `ready`；再经 UI“继续同步”完成 profile 阶段采集。`GET /platform-profile` 与隔离库 `platform_account_snapshot`（见 `profile-after-relogin-redacted.json`）：

| 字段 | 值 |
|---|---|
| `state` | `available` |
| `revision` | `3` |
| `source_run` | `86a0e02b-a9ed-4bf4-884d-4638452fbc1d`（隔离库预算窗口调整后时间显示为 2026-12-23 UTC） |
| `display_name` / `public_account_id` | `造***` / `5472***084` |
| `remote_account_type` | `creator` |
| `avatar_ref` | `present`（宿主 `sns-avatar-qc.xhscdn.com`） |
| `field_states` | `display_name/public_account_id/avatar_ref/remote_account_type=present`；`bio/verified_type=unknown` |
| `observed_at` | `2026-12-24T05:02:47.627Z`（adapter `xhs-1`，mapping 1） |

## 3. 证据文件

- `profile-expired-redacted.json`：失效态 `GET /platform-profile` + connection 观测。
- `profile-after-relogin-redacted.json`：重登并继续同步后的 profile 与 connection 观测。

## 4. 未验 / 不写通过

- 微信真实 profile 未验，保持既有 stub；未伪造。
- 真实登录失效的 401 是隔离环境通过清除隔离 profile 站点存储制造的；未破坏 `%APPDATA%\OPS Desktop` 原始 profile 或真实生产凭据。
- 失效态接口不清空旧快照是现有契约；若产品未来要求接口显式 `stale/login_required` 状态，应另立需求/变更，不在本次验收擅自改契约。