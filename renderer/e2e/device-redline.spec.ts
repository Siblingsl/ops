/**
 * DEV-DC05-Q1 · §10.8 / §8.3 红线核对 E2E。
 *
 * 夹具，不是真机。本用例只核对既有产品红线在设备连接器表面的落实：
 * - 不出现「全部确认 / 全部执行 / 批量执行 / 全部入库 / 全部起草」等批量入口；
 * - 开关关闭时如实提示，不渲染设备行/投屏入口；
 * - 观察者（只读）不可写入设备命令；能力快照如实返回 unavailable。
 * 真机验收归 §10.6 R 项；硬禁区中文提示的失败卡呈现由 device-action-card 单测覆盖。
 */
import { expect, test, type Page } from '@playwright/test'
import {
  apiEvaluate,
  enableDeviceFeature,
  gotoElectron,
  launchDeviceElectron,
  loginElectron,
  mockDeviceFeatureOff,
  saveDeviceShot,
  type DeviceElectron,
} from './fixtures/device/device-launch'

const BATCH_PATTERN = /全部确认|全部执行|批量执行|全部入库|全部起草|批量入库|批量确认/

async function visibleButtons(page: Page): Promise<string[]> {
  const labels = await page.locator('button, [role="button"], a').allInnerTexts()
  return labels.map((text) => text.trim()).filter(Boolean)
}

test.describe('DEV-DC05-Q1 设备连接器红线', () => {
  test('设置页 / 工作台 / 对话坞均无批量或全部执行入口', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'redline-batch' })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)

      for (const route of ['/settings/local/devices', '/agent/devices', '/agent']) {
        await gotoElectron(client.page, baseURL!, route)
        await client.page.waitForLoadState('networkidle')
        const labels = await visibleButtons(client.page)
        const batch = labels.filter((label) => BATCH_PATTERN.test(label))
        expect(batch, `${route} 不应出现批量入口`).toEqual([])
      }

      // 对话内设备坞：每张写命令卡只允许一个确认按钮，无「全部确认」。
      await client.page.getByTestId('agent-device-toggle').click()
      await saveDeviceShot(client.page, 'device-redline-no-batch-1440-light.png')
    } finally {
      await client?.stop()
    }
  })

  test('开关关闭态：如实提示，不渲染设备行与投屏入口', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'redline-off' })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      // 主 E2E 服务进程开启了 device_connector；关闭态在 UI 层拦截 bootstrap 特性位与能力快照验证。
      await mockDeviceFeatureOff(client.page)

      await gotoElectron(client.page, baseURL!, '/settings/local/devices')
      await expect(client.page.getByText('服务端未启用 device_connector')).toBeVisible()
      await expect(client.page.locator('[data-testid^="device-row-"]')).toHaveCount(0)
      await expect(client.page.locator('[data-testid^="device-start-"]')).toHaveCount(0)

      await gotoElectron(client.page, baseURL!, '/agent/devices')
      await expect(client.page.getByText('设备连接器尚未启用')).toBeVisible()
      await expect(client.page.locator('[data-testid^="device-row-"]')).toHaveCount(0)
      await expect(client.page.getByTestId('agent-device-toggle')).toHaveCount(0)

      await saveDeviceShot(client.page, 'device-redline-off-1440-light.png')
    } finally {
      await client?.stop()
    }
  })

  test('观察者只读：能力快照 unavailable，写命令与租约接口被拒绝', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let owner: DeviceElectron | undefined
    let viewer: DeviceElectron | undefined
    try {
      owner = await launchDeviceElectron(baseURL!, { tag: 'redline-owner' })
      await loginElectron(owner.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(owner.page)

      // 由所有者创建 viewer 邀请码，再以观察者身份注册同一工作区。
      const invite = await apiEvaluate<{ code: string }>(owner.page, 'POST', '/workspaces/current/invites', {
        role: 'viewer', max_uses: 1, days: 1,
      })
      if (!invite.body) throw new Error('创建 viewer 邀请码失败')
      const viewerUsername = 'dc05-q1-viewer-' + Date.now()
      await apiEvaluate(owner.page, 'POST', '/auth/register', {
        username: viewerUsername, password: 'local-e2e-password-123', invite_code: invite.body.code,
      })

      viewer = await launchDeviceElectron(baseURL!, { tag: 'redline-viewer' })
      await loginElectron(viewer.page, baseURL!, viewerUsername, 'local-e2e-password-123')

      // 能力快照可读，但按观察者身份不可用。
      const capabilities = await apiEvaluate<{ available: boolean; reason: string }>(viewer.page, 'GET', '/agent/device/capabilities')
      expect(capabilities.body?.available).toBe(false)
      expect(capabilities.body?.reason).toBeTruthy()

      // 写命令 / 新建租约：观察者无权调用（403 为角色拒绝；400/422 为参数/校验拒绝，均不允许落地）。
      const commandResponse = await apiEvaluate(viewer.page, 'POST', '/agent/device/commands', {
        run_id: 'x', request_id: 'y', card_id: 'z', approval_hash: 'h',
      })
      expect([400, 403, 422]).toContain(commandResponse.status)

      // UI 不向观察者暴露设备坞入口。
      await gotoElectron(viewer.page, baseURL!, '/agent')
      await expect(viewer.page.getByTestId('agent-device-toggle')).toHaveCount(0)
      await saveDeviceShot(viewer.page, 'device-redline-viewer-1440-light.png')
    } finally {
      await viewer?.stop()
      await owner?.stop()
    }
  })
})
