import { test, expect, type Page } from '@playwright/test'
import { api, registerAccount } from './support'

async function desktopMode(page: Page) {
  await page.addInitScript(() => {
    const agent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${agent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
}

async function openCalendar(page: Page, accountId: string, origin: string) {
  await page.goto(`${origin}/a/${accountId}/calendar`)
  await expect(page.getByTestId('desktop-calendar-layout')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-presentation', 'ops-creative-desktop')
}

function watchPlannedPatches(page: Page) {
  const patches: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'PATCH') return
    const path = new URL(request.url()).pathname
    if (/^\/api\/v1\/(works|topics)\/[^/]+$/.test(path)) patches.push(path)
  })
  return patches
}

test('P05 viewer 点击日格、排期 CTA 与拖放都不会打开弹窗或 PATCH', async ({ page, browser }) => {
  const account = await registerAccount(page)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: 'P05 只读排期作品' })
  const invite = await api(page, 'POST', '/workspaces/current/invites', { role: 'viewer', max_uses: 1 })
  const origin = new URL(page.url()).origin
  const context = await browser.newContext({ baseURL: origin })
  try {
    const joined = await context.request.post('/api/v1/auth/register', {
      data: { username: `p05-viewer-${Date.now()}`, password: 'local-e2e-password-123', invite_code: invite.code },
    })
    expect(joined.ok(), '通过邀请码注册 viewer').toBeTruthy()
    const viewer = await context.newPage()
    await desktopMode(viewer)
    const patches = watchPlannedPatches(viewer)
    await openCalendar(viewer, account.id, origin)

    const cta = viewer.getByRole('button', { name: '选择日期排期' })
    await expect(cta).toBeDisabled()

    const day = viewer.getByTestId('desktop-calendar-month-grid').locator('[data-date]').first()
    await day.click()
    await expect(viewer.getByText('只读成员不能修改计划发布日')).toBeVisible()
    await expect(viewer.getByRole('dialog')).toHaveCount(0)

    await cta.dispatchEvent('click')
    await expect(viewer.getByRole('dialog')).toHaveCount(0)

    const payload = JSON.stringify({ kind: 'work', id: work.id })
    await day.evaluate((element, raw) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.setData('text/ops-plan', raw)
      element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    }, payload)
    await expect(day).not.toHaveClass(/drag-over/)
    await expect(viewer.getByRole('dialog')).toHaveCount(0)
    expect(patches, 'viewer 不得发出计划发布日 PATCH').toEqual([])
  } finally {
    await context.close()
  }
})

test('P05 损坏的 text/ops-plan 拖放只被忽略，不产生 pageerror', async ({ page }) => {
  const account = await registerAccount(page)
  await desktopMode(page)
  const origin = new URL(page.url()).origin
  await openCalendar(page, account.id, origin)

  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const patches = watchPlannedPatches(page)
  const day = page.getByTestId('desktop-calendar-month-grid').locator('[data-date]').first()
  await day.evaluate((element, raw) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/ops-plan', raw)
    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
  }, '{"kind":"work","id":')
  await expect(day).not.toHaveClass(/drag-over/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(patches).toEqual([])
  expect(pageErrors).toEqual([])
})

test('P05 1440 下三态事件保留各自背景、文字与左边框，不被 accent 覆盖', async ({ page }) => {
  const account = await registerAccount(page)
  await desktopMode(page)
  const origin = new URL(page.url()).origin
  await openCalendar(page, account.id, origin)

  const styles = await page.evaluate(() => {
    const grid = document.querySelector('[data-testid="desktop-calendar-month-grid"]')
    const cell = grid?.querySelector('[data-date] .calendar-events')
    if (!cell) throw new Error('找不到日历事件容器')
    const probe = document.createElement('div')
    cell.appendChild(probe)
    const result: Record<string, { background: string; color: string; borderLeft: string }> = {}
    for (const phase of ['writing', 'ready', 'published']) {
      const link = document.createElement('a')
      link.className = `calendar-event ${phase}`
      link.textContent = phase
      probe.appendChild(link)
      const computed = getComputedStyle(link)
      result[phase] = {
        background: computed.backgroundColor,
        color: computed.color,
        borderLeft: computed.borderLeftColor,
      }
      link.remove()
    }
    probe.remove()
    return result
  })

  expect(styles.writing.background).not.toBe(styles.ready.background)
  expect(styles.ready.background).not.toBe(styles.published.background)
  expect(styles.writing.background).not.toBe(styles.published.background)
  expect(styles.writing.color).not.toBe(styles.ready.color)
  expect(styles.ready.color).not.toBe(styles.published.color)
  expect(styles.writing.borderLeft).not.toBe(styles.ready.borderLeft)
  expect(styles.ready.borderLeft).not.toBe(styles.published.borderLeft)

  const baseRule = await page.evaluate(() => {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList
      try {
        rules = sheet.cssRules
      } catch {
        continue
      }
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule && rule.selectorText === '.desktop-calendar-month-grid a') {
          return {
            background: rule.style.getPropertyValue('background'),
            backgroundColor: rule.style.getPropertyValue('background-color'),
            color: rule.style.getPropertyValue('color'),
            cssText: rule.cssText,
          }
        }
      }
    }
    return null
  })
  expect(baseRule, '缺少桌面日历事件基础样式').not.toBeNull()
  expect(baseRule!.background).toBe('')
  expect(baseRule!.backgroundColor).toBe('')
  expect(baseRule!.color).toBe('')
  expect(baseRule!.cssText).not.toContain('--ops-accent')
})
