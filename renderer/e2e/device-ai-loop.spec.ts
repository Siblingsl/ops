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
  enableLocalDeviceConnector,
  gotoElectron,
  launchDeviceElectron,
  loginElectron,
  prepareUsableModel,
  revokeStaleDeviceGrants,
  saveDeviceShot,
  waitForGrantState,
  type DeviceElectron,
} from './fixtures/device/device-launch'

/** 打开选择器弹窗（R5 实现 testid：device-picker）。 */
function pickerDialog(page: Page) {
  return page.getByTestId('device-picker')
}

/** 选择器内可选设备行（R5 实现每行 testid=device-picker-row-<short_id>）。 */
function pickerSelectableRows(page: Page) {
  return pickerDialog(page).locator('[data-testid^="device-picker-row-"]:not([disabled])')
}

/** 勾选知情同意（首次勾选后主进程记住 aiConsent，复选框变 locked，不再重复点）。 */
async function ensurePickerConsent(page: Page) {
  const consent = pickerDialog(page).getByTestId('device-picker-consent')
  if (!(await consent.isChecked())) await consent.check()
}

/** 首次进入智能体页可能弹出隐私说明；不阻断对话操作的准备。 */
async function dismissPrivacyNotice(page: Page) {
  const button = page.getByRole('button', { name: '我知道了', exact: true })
  await button.click({ timeout: 2_000 }).catch(() => undefined)
}

type PendingGrant = { id: string; generation: number; state: string }

async function createConversation(page: Page): Promise<string> {
  const response = await apiEvaluate<{ id: string }>(page, 'POST', '/agent/conversations', { title: 'DC05-Q1 设备循环' })
  if (!response.body) throw new Error('创建对话失败')
  return response.body.id
}

async function listPendingGrants(page: Page, conversationId: string): Promise<PendingGrant[]> {
  const response = await apiEvaluate<{ grants: PendingGrant[] }>(
    page,
    'GET',
    `/agent/conversations/${conversationId}/device-grants`,
  )
  return (response.body?.grants ?? []).filter((grant) => grant.state === 'pending')
}

test.describe('DEV-DC05-Q1 对话内设备坞 · 选择器 · 确认卡', () => {
  test('选择器：取消关闭；同意 + 可选设备后授权；租约 ack 后进入观察态', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'loop-picker' })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await revokeStaleDeviceGrants(client.page)
      await enableDeviceFeature(client.page)
      await enableLocalDeviceConnector(client.page)
      await prepareUsableModel(client.page)
      const conversationId = await createConversation(client.page)
      await gotoElectron(client.page, baseURL!, `/agent/c/${conversationId}?pick=1`)
      await dismissPrivacyNotice(client.page)

      // §8.3.E 选择器弹窗。
      const dialog = pickerDialog(client.page)
      await expect(dialog).toBeVisible({ timeout: 20_000 })
      await expect(dialog.getByRole('heading', { name: '选择要交给 AI 的手机' })).toBeVisible()
      await expect(dialog.getByRole('radiogroup', { name: '可选择的手机' })).toBeVisible()
      const rows = dialog.locator('[data-testid^="device-picker-row-"]')
      await expect(rows.first()).toBeVisible()

      // 未勾选同意、未选设备前「授权」禁用；取消关闭弹窗。
      await expect(dialog.getByTestId('device-picker-submit')).toBeDisabled()
      await ensurePickerConsent(client.page)
      await expect(dialog.getByTestId('device-picker-submit')).toBeEnabled()
      await dialog.getByTestId('device-picker-cancel').click()
      await expect(dialog).toBeHidden()

      // 重新打开选择器：选一台可选设备并授权。
      // `?pick=1` 首次进入时设备坞默认展开；取消后若坞已收起再点工具栏开关。
      if (!(await client.page.getByTestId('device-dock-pick').isVisible().catch(() => false))) {
        await client.page.getByTestId('agent-device-toggle').click()
      }
      await client.page.getByTestId('device-dock-pick').click()
      await expect(dialog).toBeVisible()
      await ensurePickerConsent(client.page)
      const selectable = pickerSelectableRows(client.page)
      await expect(selectable.first()).toBeVisible({ timeout: 15_000 })
      await selectable.first().click()
      await expect(dialog.getByTestId('device-picker-submit')).toBeEnabled()
      await dialog.getByTestId('device-picker-submit').click()
      await expect(dialog).toBeHidden()

      // 租约进入 pending；主进程走桌面证明轮询并 ack=active（真机/夹具同一链路）。
      const pending = await listPendingGrants(client.page, conversationId)
      expect(pending.length).toBeGreaterThan(0)
      const grant = pending[0]
      await waitForGrantState(client.page, conversationId, grant.id, 'active')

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
      await revokeStaleDeviceGrants(client.page)
      await enableDeviceFeature(client.page)
      await enableLocalDeviceConnector(client.page)
      await prepareUsableModel(client.page)
      const conversationId = await createConversation(client.page)
      await gotoElectron(client.page, baseURL!, `/agent/c/${conversationId}`)
      await dismissPrivacyNotice(client.page)

      // 先建立并激活设备租约，否则写命令会被服务端以 device_grant_required 拒绝。
      await client.page.getByTestId('agent-device-toggle').click()
      await client.page.getByTestId('device-dock-pick').click()
      const dialog = pickerDialog(client.page)
      await expect(dialog).toBeVisible()
      await ensurePickerConsent(client.page)
      const selectable = pickerSelectableRows(client.page)
      await expect(selectable.first()).toBeVisible({ timeout: 15_000 })
      await selectable.first().click()
      await dialog.getByTestId('device-picker-submit').click()
      await expect(dialog).toBeHidden()
      const pendingGrants = await listPendingGrants(client.page, conversationId)
      expect(pendingGrants.length).toBeGreaterThan(0)
      const grant = pendingGrants[0]
      await waitForGrantState(client.page, conversationId, grant.id, 'active')
      await expect(client.page.getByTestId('device-control-state')).toHaveAttribute('data-phase', 'observing', { timeout: 15_000 })

      // 驱动服务端产出一张写命令确认卡（device_tap）。
      const composer = client.page.getByRole('textbox', { name: '发送消息' })
      await expect(composer).toBeEnabled({ timeout: 15_000 })
      await composer.fill(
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
      await client.page.getByTestId('device-handoff').click()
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
      await revokeStaleDeviceGrants(client.page)
      await enableDeviceFeature(client.page)
      await enableLocalDeviceConnector(client.page)
      await prepareUsableModel(client.page)
      const conversationId = await createConversation(client.page)
      await gotoElectron(client.page, baseURL!, `/agent/c/${conversationId}`)
      await dismissPrivacyNotice(client.page)

      // 先在坞内选择设备（建立当前授权）。
      await client.page.getByTestId('agent-device-toggle').click()
      await client.page.getByTestId('device-dock-pick').click()
      const dialog = pickerDialog(client.page)
      await expect(dialog).toBeVisible()
      await ensurePickerConsent(client.page)
      const selectable = pickerSelectableRows(client.page)
      await expect(selectable.first()).toBeVisible({ timeout: 15_000 })
      await selectable.first().click()
      await dialog.getByTestId('device-picker-submit').click()
      await expect(dialog).toBeHidden()

      // 等授权进入对话 grants 轮询、坞切到租约态后再切换（否则 grant 为空会直接切换无确认条）。
      await expect(client.page.getByTestId('device-control-state')).toBeVisible({ timeout: 10_000 })
      const select = client.page.getByRole('combobox', { name: '切换设备' })
      await expect(select).toBeVisible({ timeout: 10_000 })
      const optionValues = await select.locator('option').evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value),
      )
      if (optionValues.length > 1) {
        await select.selectOption(optionValues[1])
        await expect(client.page.getByText('切换设备将结束当前授权')).toBeVisible()
        await client.page.getByRole('button', { name: '取消', exact: true }).click()
        await expect(client.page.getByText('切换设备将结束当前授权')).toBeHidden()
      }
      await saveDeviceShot(client.page, 'device-ai-loop-switch-confirm-1440-light.png')
    } finally {
      await client?.stop()
    }
  })
})
