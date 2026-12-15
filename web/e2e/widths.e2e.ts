import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { deleteNamed } from './clean-up.ts'
import { png } from './png.ts'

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

// The material library promises one width more, and has places of its own to look at.
test('the material library fits down to the narrowest phone', async ({ page }) => {
  await signIn(page)
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible()

  for (const width of [...WIDTHS, 1280, 320]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, heading] of [
      ['/materials', '全部素材'],
      ['/materials?tag=2&tab=tasks', '水果類'],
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
      exact: true,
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

// What stretches the library: many tags, long names, and counts of two digits. They are made
// up in the browser, so the server's own tags and tasks are left alone.
test('the material library holds long names, many tags and large counts', async ({ page }) => {
  const long = '名字很長很長的種類'.repeat(5)
  await page.route(/\/api\/tags$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            items: Array.from({ length: 30 }, (_, n) => ({
              id: n + 1,
              name: n % 3 ? `種類 ${n + 1}` : `${long}${n}`,
              is_system: n < 4,
              created_by: n < 4 ? null : 'Teacher001',
              material_count: 0,
            })),
          },
        })
      : route.fallback(),
  )
  await page.route(/\/api\/generations\/\d+\/image/, (route) =>
    route.fulfill({ contentType: 'image/png', body: png(220, 60, 60) }),
  )
  await page.route(/\/api\/generations$/, (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 12 }, (_, n) => ({
          id: n + 1,
          tag_id: 1,
          prompt: '描述很長很長的生成任務'.repeat(15),
          source_material_id: null,
          output: 'image',
          has_image: true,
          status: n % 2 ? 'failed' : 'ready',
          error: n % 2 ? '失敗的原因也可能很長'.repeat(8) : '',
          size_bytes: 123456789,
          triangles: 1234567,
          created_at: new Date(2026, 0, 1, 0, n).toISOString(),
        })),
      },
    }),
  )
  await signIn(page)
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible()

  for (const width of [...WIDTHS, 1280, 320]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, heading] of [
      ['/materials', '全部素材'],
      ['/materials?tag=1&tab=tasks', `${long}0`],
      ['/materials?tab=tasks', '全部素材'],
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 2, name: heading })).toBeVisible()
      if (path !== '/materials')
        await expect(
          page.getByRole('region', { name: '生成任務' }).getByRole('listitem'),
        ).toHaveCount(12)
      expect(await overflowOf(page), `${path} at ${width}px`).toBeLessThanOrEqual(0)
    }
    if (width <= 768) {
      await page.getByRole('button', { name: /選擇種類/ }).click()
      expect(await overflowOf(page), `tags open at ${width}px`).toBeLessThanOrEqual(0)
    }
  }
})
