# renderer/e2e/fixtures/device — phonebeam-mock E2E 辅助

> **夹具，不是真机；不得用于真机验收。** 本目录只服务于 DEV-DC05-Q1 E2E（docs/45 §10.5）对 phonebeam-mock 夹具的接入；不引用业务代码，不替代真机验收（§10.6 R-1～R-12）。

## 背景

Q0 夹具本体在 `desktop/test/fixtures/phonebeam-mock/`（CLI + 本地 HTTP/WS + `/embed.js` 夹具元素 + 可 require 运行时）。本目录提供 E2E 侧的薄辅助：定位夹具可执行文件、组装钩子环境变量、读取夹具输入日志与 health 状态供断言。

## 文件

| 文件 | 导出 |
|---|---|
| `phonebeam-fixture.ts` | `phonebeamMockExe()`、`fixtureEnv(hooks)`、`fixtureLogUrl(baseUrl)`、`readFixtureInputLog(baseUrl)`、`readFixtureHealth(baseUrl)`，及 `FixtureInput` / `FixtureHealth` / `FixtureHooks` 类型 |

## 接入方式（供 Q1 spec 使用）

```ts
import {
  phonebeamMockExe,
  fixtureEnv,
  readFixtureInputLog,
  readFixtureHealth,
} from '../fixtures/device/phonebeam-fixture'

// 启动 Electron / 主进程时，PHONEBEAM_EXE 指向夹具；钩子经环境变量注入
const env = {
  ...process.env,
  ...fixtureEnv({ fps: 30 }), // 不传钩子则默认 30fps、正常启动
}
// 传给 _electron.launch 的 env 或主进程环境；主进程按 resolveExe 顺序读取 PHONEBEAM_EXE

// 会话起来后，从 ready 行 / embed URL 读取夹具状态与输入日志
const health = await readFixtureHealth(embedUrl)
const log = await readFixtureInputLog(embedUrl)
// log.inputs: [{ type: 'tap'|'key'|'text'|..., ..., at }]
```

## 钩子对照（与夹具 README 一致）

| 辅助参数 | 环境变量 | 行为 |
|---|---|---|
| `reject` | `PB_MOCK_REJECT` | 退出码 2 + stderr |
| `readyDelayMs` | `PB_MOCK_READY_DELAY_MS` | 延迟 ready |
| `embed404` | `PB_MOCK_EMBED_404` | `/embed.js` 404 |
| `wsDrop` | `PB_MOCK_WS_DROP` | `/ws` 短时间断开 |
| `fps` | `PB_MOCK_FPS` | 假帧率（默认 30） |
| `deviceMode` | `PB_MOCK_DEVICE_MODE` | `default\|none\|android-offline\|ios-unpaired` |
| `androidState` / `iosState` | `PB_MOCK_ANDROID_STATE` / `PB_MOCK_IOS_STATE` | 覆盖列表 state |

## 边界

- 路径定位：Playwright runner 的 `process.cwd()` 为仓库根 `renderer/`，仓库根按 `resolve(process.cwd(), '..')` 推导。
- 本目录不启动子进程、不做 WS 直连；需要直连 WS 断言时使用夹具 `mock-ws.cjs`（`desktop/test/fixtures/phonebeam-mock/`）。
- 不得在夹具日志、截图或测试数据中写入真实密钥、完整 UDID / serial。
