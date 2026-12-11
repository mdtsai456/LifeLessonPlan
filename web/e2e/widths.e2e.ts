import { expect, test } from '@playwright/test'
import { deleteNamed } from './clean-up.ts'

// The widths every page is checked at: desktop, small laptop, tablet, phone.
const WIDTHS = [1440, 1024, 768, 390]

// A long name is what pushes a row or a card past the edge.
const name = `名字很長的測試學生${Date.now()}`

test.afterEach(({ page }) => deleteNamed(page, name))

test('no page is wider than the screen at any supported width', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('帳號').fill('Teacher001')
  await page.getByLabel('密碼').fill('Teacher001')
  await page.getByRole('button', { name: '登入' }).click()

  await page.getByLabel('新學生的顯示名稱').fill(name)
  await page.getByRole('button', { name: '新增學生' }).click()
  const row = page.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) })
  const configurations = await row.getByRole('link', { name: '遊戲配置' }).getAttribute('href')
  const flow = await row.getByRole('link', { name: '遊戲流程' }).getAttribute('href')

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    for (const path of [
      '/',
      '/materials',
      configurations!,
      `${configurations}/new`,
      `${configurations}/new?game=decision_parkour`,
      `${configurations}/new?game=sort_arena`,
      `${configurations}/new?game=pair_vacuum`,
      `${configurations}/new?game=market_shopping`,
      flow!,
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 2 })).toBeVisible()
      const overflow = await page.evaluate(
        'document.documentElement.scrollWidth - document.documentElement.clientWidth',
      )
      expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0)
    }
  }
})
