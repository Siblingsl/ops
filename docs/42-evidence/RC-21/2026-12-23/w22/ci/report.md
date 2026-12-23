# W22 CI 记录（W21 Run 51315445137）

- Run：`51315445137`
- headSha：`1a01673bff15873bdc6a3bbacc9d93ac31e4a56a`
- 结论：failure（7 个 job 中 6 success，e2e(1) failure）

| job | 结果 |
| --- | --- |
| audit | success |
| desktop | success |
| desktop-e2e | success |
| server | success |
| e2e(1) | failure |
| e2e(2) | success |
| e2e(3) | success |

## e2e(1) 失败详情

- 失败用例：`[desktop-renderer] › e2e/agent-p1-ix04-selection.spec.ts:9:1 › DEV-AI-39 IX-04 划选引用追问闭环`
- 失败断言：`expect(locator('.desktop-agent-selection-bar')).toBeVisible()` 10s 超时，element(s) not found。
- 日志摘要：`1 failed / 6 skipped / 119 passed (9.8m)`。
- 根因：测试用元素 `boundingBox()` 固定 `+12/+60/+10px` 拖拽；字体/行高/滚动差异下起点落入非文本区域，浏览器选区折叠为空，`handleSelection` 不显示浮条（非产品逻辑缺陷）。
- 修复：`renderer/e2e/agent-p1-ix04-selection.spec.ts` 先 `scrollIntoViewIfNeeded()`，再通过 DOM `Range`（前 8 个字符）取真实文本矩形计算起止点进行鼠标拖拽；原有浮条/引用筹码/payload 断言全部保留，未改产品代码、未放宽断言。
- 本地复验：`pnpm exec playwright test e2e/agent-p1-ix04-selection.spec.ts --project=desktop-renderer` → 1 passed (2.0m)，见 `w22/organizer-verification/e2e-ix04.log`。

W22 最终 CI 将随本地提交 push 后触发并持续跟踪；结果以最终 Run 为准。