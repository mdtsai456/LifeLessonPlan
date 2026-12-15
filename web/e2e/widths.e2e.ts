import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { deleteNamed } from './clean-up.ts'

// The widths every page is checked at: desktop, small laptop, tablet, phone.
const WIDTHS = [1440, 1024, 768, 390]

// A long name is what pushes a row or a card past the edge.
const name = `名字很長的測試學生${Date.now()}`

test.afterEach(({ page }) => deleteNamed(page, name))

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('帳號').fill('Teacher001')
  await page.getByLabel('密碼').fill('Teacher001')
  await page.getByRole('button', { name: '登入' }).click()
}

const overflowOf = (page: Page) =>
  page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')

test('no page is wider than the screen at any supported width', async ({ page }) => {
  await signIn(page)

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
      expect(await overflowOf(page), `${path} at ${width}px`).toBeLessThanOrEqual(0)
    }
  }
})

// The new material library is not linked from anywhere yet, and promises one width more.
test('the material library fits down to the narrowest phone', async ({ page }) => {
  await signIn(page)
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible()

  for (const width of [...WIDTHS, 320]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, heading] of [
      ['/materials-next', '全部素材'],
      ['/materials-next?tag=2&tab=tasks', '水果類'],
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 2, name: heading })).toBeVisible()
      const tabs = page.getByRole('navigation', { name: '素材庫功能' })
      await expect(tabs.getByRole('link', { name: /^生成任務/ })).toBeInViewport()
      expect(await overflowOf(page), `${path} at ${width}px`).toBeLessThanOrEqual(0)
    }
    // Wide, the tags are always there; narrow, they wait behind a button.
    const tag = page.getByRole('navigation', { name: '素材種類' }).getByRole('link', {
      name: '蔬菜類',
    })
    if (width > 768) await expect(tag).toBeVisible()
    else {
      await expect(tag).toBeHidden()
      await page.getByRole('button', { name: /選擇種類/ }).click()
      await expect(tag).toBeVisible()
      expect(await overflowOf(page), `tags open at ${width}px`).toBeLessThanOrEqual(0)
    }
  }
})
