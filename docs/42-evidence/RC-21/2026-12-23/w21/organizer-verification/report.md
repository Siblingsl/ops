# W21 Organizer 复验报告（2026-12-23）

## 结论

W21 本地可完成项已完成：E-17 前端 owner 入口移除、迁移 00159 邀请角色 CHECK 与存量审计、E-15/E-16 连接错误夹具、W20 CI 两处真实失败修复；全部本地定向验证通过；未触碰外部/人工阻塞项与受保护文件；未 push。

## 验证结果

| 检查 | 命令/范围 | 结果 | 日志 |
| --- | --- | --- | --- |
| G-02 结构守卫 | node scripts/g02-structure-guard.mjs | PASS，migrations 111→159，deltas 91 | g02.log |
| 路由权限清单 | node scripts/check-route-permissions.mjs | PASS，677 条，未找到 0 | route-permissions.log |
| renderer 单测 | pnpm test:unit | 534/534 PASS | renderer-unit.log |
| renderer 类型检查 | pnpm typecheck | EXIT=0 | renderer-typecheck.log |
| Go 构建 | go build ./... | EXIT=0 | go-build.log |
| Go vet | go vet ./internal/app ./internal/db | EXIT=0 | go-vet.log |
| app 定向 | E17/W20E17/HC14/HC28/E1，目录锁串行 | PASS 7.586s（含 W20 存量 owner 邀请 API 422） | go-app-e17.log |
| DB 迁移定向 | InviteRoleCheck 3 例 + F04 FreshUp/LegacyUpgrade/Matrix/Constraints | PASS 95.811s；00159 UP=PASS/DOWN_WITH_DATA=ALLOWED(data-safe)/REUP=PASS | go-db-migration.log |
| 定向 E2E | desktop-renderer s04t07-admin-user-patch-guard.spec.ts | 1 passed（修复超管登录旧会话 race） | e2e-s04t07.log |

## CI 现场（W20 Run 51307328075，head 1a45e8c9）

- audit / server / e2e(1) / e2e(3) / desktop-e2e：success。
- desktop：失败。根因 `node --test` 并行加载 electron，多子进程并发下载/解压到同一 dist，报 os error 183；已在 `.github/workflows/ci.yml` desktop job 测试前加 `pnpm exec install-electron` 串行预热。日志 `../ci/desktop-fail.log`。
- e2e(2)：失败。`s04t07-admin-user-patch-guard.spec.ts` 先注册普通账号再登录超管，旧 helper 仅断言 `/auth/me` 200 命中旧会话，导致 /settings/admin 被普通账号重定向；已改为等待登录 POST 成功并轮询 /auth/me 返回 username=skyeder；本地定向复跑 PASS。日志 `../ci/e2e2-fail.log`、`../ci/e2e2-error-context.md`。
- 新提交 push 后 CI 结果以最终 Run 为准。

## 边界

- 未删/跳 HC-01～31，未放宽断言，未写真实密钥，未 force push，未 stage 受保护未提交文件；docs/46 保持未跟踪未 stage。
- 真实 Office/WPS、真实 Key、物理 UIA、真实 IdP/生产 MCP、真实租户 token/群卡片、真实多人协作及 A-02/B-15/B-05 仍外部未验。