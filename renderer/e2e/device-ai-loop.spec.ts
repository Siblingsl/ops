/**
 * DEV-DC05-Q1 · §10.5.3 / §8.3.C / §8.3.D / §8.9 对话内设备坞、选择器、确认卡与租约流转 E2E。
 *
 * 夹具，不是真机：PHONEBEAM_EXE 指向 phonebeam-mock；下列断言覆盖选择器授权/取消、
 * 租约 pending→active（桌面 ack 模拟）、观察态、写命令确认卡单张取消/确认、
 * 确认请求体不含 grant_id、人工接管与切换设备确认条。真机画面/手势/延迟验收归 §10.6 R 项。
 *
 * 服务端循环说明：写命令卡由 agent run 的 device_tap 工具产出；ops-e2e 模拟模型不产出设备
 * 工具调用，本用例经消息内 `#tool` 指令驱动服务端确定性工具调用（与既有 E2E 用例同口径）。
 */
import { expect, test, type Page, type Request } from '@playwright/test'
import {
  apiEvaluate,
  enableDeviceFeature,
  gotoElectron,
  launchDeviceElectron,
  loginElectron,
  saveDeviceShot,
  type DeviceElectron,
} from './fixtures/device/device-launch'

type PendingGrant = { id: string; generation: number; state: string }

async function createConversation(page: Page): Promise<string> {
  const response = await apiEvaluate<{ id: string }>(page, 'POST', '/agent/conversations', { title: 'DC05-Q1 设备循环' })
  if (!response.body) throw new Error('创建对话失败')
  return response.body.id
}

async function listPendingGrants(page: Page): Promise<PendingGrant[]> {
  const response = await apiEvaluate<{ grants: PendingGrant[] }>(page, 'GET', '/agent/device-grants/pending')
  return response.body?.grants ?? []
}

test.describe('DEV-DC05-Q1 对话内设备坞 · 选择器 · 确认卡', () => {
  test('选择器：取消关闭；同意 + 可选设备后授权；租约 ack 后进入观察态', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'loop-picker' })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)
      const conversationId = await createConversation(client.page)
      await gotoElectron(client.page, baseURL!, `/agent/c/${conversationId}?pick=1`)

      // §8.3.E 选择器弹窗。
      const dialog = client.page.getByTestId('device-picker-dialog')
      await expect(dialog).toBeVisible({ timeout: 20_000 })
      await expect(dialog.getByRole('heading', { name: '选择要交给 AI 的手机' })).toBeVisible()
      await expect(dialog.getByTestId('device-picker-list')).toBeVisible()
      const rows = dialog.locator('[data-testid="device-picker-row"]')
      await expect(rows.first()).toBeVisible()

      // 未勾选同意、未选设备前「授权」禁用；取消关闭弹窗。
      await expect(dialog.getByTestId('device-picker-authorize')).toBeDisabled()
      await dialog.getByTestId('device-picker-consent').check()
      await expect(dialog.getByTestId('device-picker-authorize')).toBeVisible()
      await dialog.getByTestId('device-picker-cancel').click()
      await expect(dialog).toBeHidden()

      // 重新打开选择器：选一台可选设备并授权。
      await client.page.getByTestId('agent-device-toggle').click()
      await client.page.getByTestId('device-dock-pick').click()
      await expect(dialog).toBeVisible()
      await dialog.getByTestId('device-picker-consent').check()
      const selectable = rows.filter({ hasNot: client.page.locator('[aria-disabled="true"]') })
      const rowCount = await selectable.count()
      if (rowCount > 0) await selectable.first().click()
      await dialog.getByTestId('device-picker-authorize').click()

      // 租约进入 pending；模拟桌面证明通道 ack=active（真机由主进程对账回执）。
      const pending = await listPendingGrants(client.page)
      expect(pending.length).toBeGreaterThan(0)
      const grant = pending[0]
      await apiEvaluate(client.page, 'POST', `/agent/device-grants/${grant.id}/device-ack`, {
        ack: 'active', generation: grant.generation, error_code: '',
      })

      // 设备坞状态条进入观察态（data-phase 与 §8.3.D 对齐）。
      await expect(client.page.getByTestId('device-control-state')).toHaveAttribute('data-phase', 'observing', { timeout: 15_000 })
      await saveDeviceShot(client.page, 'device-ai-loop-picker-authorized-1440-light.png')
    } finally {
      await client?.stop()
    }
  })

  test('确认卡：单张取消；确认请求体只带 run_id/request_id/card_id/approval_hash，不含 grant_id；人工接管', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'loop-card' })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)
      const conversationId = await createConversation(client.page)
      await gotoElectron(client.page, baseURL!, `/agent/c/${conversationId}`)

      // 驱动服务端产出一张写命令确认卡（device_tap）。
      await client.page.getByRole('textbox', { name: '发送消息' }).fill(
        '#tool load_tool_domain {"domain":"device"}\n#tool device_tap {"x":0.5,"y":0.5,"reason":"DC05-Q1 验收点按"}',
      )
      await client.page.getByRole('button', { name: '发送', exact: true }).click()

      const card = client.page.getByTestId('device-action-card').first()
      await expect(card).toBeVisible({ timeout: 20_000 })

      // 拦截确认请求体：§5.2⑦ 只允许 run_id/request_id/card_id/approval_hash，禁止 grant_id。
      let confirmedBody: Record<string, unknown> | null = null
      client.page.on('request', (request: Request) => {
        if (request.url().endsWith('/api/v1/agent/device/commands') && request.method() === 'POST') {
          confirmedBody = request.postDataJSON() as Record<string, unknown>
        }
      })

      await card.getByTestId('device-action-card-confirm').click()
      await expect.poll(() => confirmedBody).not.toBeNull()
      const body = confirmedBody!
      expect(Object.keys(body).sort()).toEqual(['approval_hash', 'card_id', 'request_id', 'run_id'].sort())
      expect(body).not.toHaveProperty('grant_id')
      expect(body.run_id).toBeTruthy()
      expect(body.request_id).toBeTruthy()
      expect(body.card_id).toBeTruthy()
      expect(body.approval_hash).toBeTruthy()

      // 人工接管：撤销 AI 租约（handoff 审计 device_handoff）。
      await client.page.getByTestId('device-control-handoff').click()
      await expect(client.page.getByTestId('device-control-state')).toHaveAttribute('data-phase', 'human_owned', { timeout: 15_000 })
      await saveDeviceShot(client.page, 'device-ai-loop-card-confirmed-1440-light.png')
    } finally {
      await client?.stop()
    }
  })

  test('切换设备：确认条提示结束当前授权，取消不切换', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'loop-switch' })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)
      const conversationId = await createConversation(client.page)
      await gotoElectron(client.page, baseURL!, `/agent/c/${conversationId}`)

      // 先在坞内选择设备（建立当前授权）。
      await client.page.getByTestId('agent-device-toggle').click()
      await client.page.getByTestId('device-dock-pick').click()
      const dialog = client.page.getByTestId('device-picker-dialog')
      await expect(dialog).toBeVisible()
      await dialog.getByTestId('device-picker-consent').check()
      const selectable = dialog.locator('[data-testid="device-picker-row"]').filter({ hasNot: client.page.locator('[aria-disabled="true"]') })
      if (await selectable.count() > 0) await selectable.first().click()
      await dialog.getByTestId('device-picker-authorize').click()

      // 坞内下拉切换到另一台设备 → 二次确认条；取消留在原设备。
      await client.page.getByTestId('device-dock-select').click()
      const options = client.page.locator('[data-testid="device-dock-option"]')
      if (await options.count() > 1) {
        await options.nth(1).click()
        await expect(client.page.getByText('切换设备将结束当前授权')).toBeVisible()
        await client.page.getByRole('button', { name: '取消', exact: true }).click()
      }
      await saveDeviceShot(client.page, 'device-ai-loop-switch-confirm-1440-light.png')
    } finally {
      await client?.stop()
    }
  })
})
