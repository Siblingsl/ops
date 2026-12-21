import { test, expect } from '@playwright/test'
import { registerAccount } from './support'

// B-10 / UB-10：受限例行任务桌面形态守卫（骨架）。
// 路由挂载（Agent.tsx 页签/面板）与 agent_routines flag 判断由 UINT-W4 接线；
// 本 spec 先锁定红线：flag 未开放时接口 409/404，界面不出现批量执行入口。

test('受限任务接口未开放时返回 409，面板无批量操作按钮', async ({ page }) => {
  await registerAccount(page)
  const response = await page.request.get('/api/v1/agent/restricted-routines')
  expect([409, 404]).toContain(response.status())
  // 迁移后的红线守卫：旧 /api/v1/agent/routines 由既有 routines 功能提供，默认开启时仍可用。
  const legacy = await page.request.get('/api/v1/agent/routines')
  expect(legacy.status()).toBe(200)

  await page.goto('/agent')
  await expect(page.getByRole('button', { name: /全部执行|一键执行|批量确认|批量执行/ })).toHaveCount(0)
})
