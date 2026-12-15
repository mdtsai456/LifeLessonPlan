import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { png } from './png.ts'

type Task = {
  id: number
  tag_id: number
  prompt: string
  source_material_id: number | null
  output: 'model' | 'image'
  has_image: boolean
  status: 'running' | 'review' | 'ready' | 'failed'
  error: string
  size_bytes: number
  triangles: number
  created_at: string
}

/**
 * Answers everything under `/api/generations` in the browser, from a list kept here. The
 * server is never asked, so nothing is generated and nothing is paid for. The rest of the
 * library talks to the real server.
 */
async function fakeGenerations(page: Page) {
  const tasks: Task[] = []
  const started: unknown[] = []
  await page.route(/\/api\/generations(\/|$|\?)/, async (route) => {
    const request = route.request()
    const [, id, action] = /generations(?:\/(\d+))?(?:\/(\w+))?/.exec(request.url())!
    const at = tasks.findIndex((task) => task.id === Number(id))
    if (!id && request.method() === 'GET') return route.fulfill({ json: { items: tasks } })
    if (!id) {
      const body = request.postDataJSON()
      started.push(body)
      const task: Task = {
        id: 100 + started.length,
        tag_id: body.tag_id,
        prompt: body.prompt,
        source_material_id: body.source_material_id,
        output: body.output,
        has_image: false,
        status: 'running',
        error: '',
        size_bytes: 0,
        triangles: 0,
        created_at: new Date(Date.now() + started.length).toISOString(),
      }
      tasks.push(task)
      return route.fulfill({ status: 201, json: task })
    }
    if (action === 'image')
      return route.fulfill({ contentType: 'image/png', body: png(220, 60, 60) })
    // Confirming and removing take the task off the list; nothing else is answered.
    const ends = action === 'confirm' || (!action && request.method() === 'DELETE')
    if (at < 0 || !ends) return route.fulfill({ status: 404 })
    const [task] = tasks.splice(at, 1)
    if (action === 'confirm')
      return route.fulfill({
        status: 201,
        json: { id: 0, name: request.postDataJSON().name, tag_id: task.tag_id },
      })
    return route.fulfill({ status: 204 })
  })
  return { tasks, started }
}

const tags = (page: Page) => page.getByRole('navigation', { name: '素材種類' })
const tabs = (page: Page) => page.getByRole('navigation', { name: '素材庫功能' })
const list = (page: Page) => page.getByRole('region', { name: '生成任務' })

test('a teacher starts generations one after another and deals with what comes of them', async ({
  page,
}) => {
  const { tasks, started } = await fakeGenerations(page)
  await page.goto('/')
  await page.getByLabel('帳號').fill('Teacher001')
  await page.getByLabel('密碼').fill('Teacher001')
  await page.getByRole('button', { name: '登入' }).click()
  await page.getByRole('link', { name: '素材庫', exact: true }).click()
  await tags(page).getByRole('link', { name: '水果類', exact: true }).click()

  // Three in a row, each leaving the teacher on the form
  await tabs(page).getByRole('link', { name: '生成圖片' }).click()
  const prompt = page.getByLabel('描述要生成的圖片')
  for (const words of ['紅蘋果', '香蕉', '西瓜']) {
    await prompt.fill(words)
    await page.getByRole('button', { name: '開始生成' }).click()
    await expect(prompt).toHaveValue('')
    await expect(prompt).toBeFocused()
  }
  expect(started).toHaveLength(3)
  await expect(page).toHaveURL(/tab=image/)

  // Counted beside the tag and on the tab, and nowhere else
  await expect(tags(page).getByRole('link', { name: '水果類的生成任務，3 筆生成中' })).toBeVisible()
  await expect(tabs(page).getByRole('link', { name: /^生成任務/ })).toContainText('3')
  await tags(page).getByRole('link', { name: '蔬菜類', exact: true }).click()
  await tabs(page)
    .getByRole('link', { name: /^生成任務/ })
    .click()
  await expect(list(page).getByText('目前沒有生成任務')).toBeVisible()
  await page.getByRole('link', { name: '素材庫', exact: true }).click()
  await tabs(page)
    .getByRole('link', { name: /^生成任務/ })
    .click()
  await expect(list(page).getByRole('listitem')).toHaveCount(3)
  await expect(list(page).getByText('加入「水果類」')).toHaveCount(3)

  // One is done and one has failed; the page finds out by asking again
  Object.assign(tasks[0], { status: 'ready', has_image: true })
  Object.assign(tasks[1], { status: 'failed', error: '生成服務忙碌' })
  await expect(tags(page).getByRole('link', { name: '水果類的生成任務，2 筆待處理' })).toBeVisible({
    timeout: 15_000,
  })
  await tags(page).getByRole('link', { name: '水果類的生成任務，2 筆待處理' }).click()
  await expect(list(page).getByRole('listitem').last()).toContainText('西瓜')

  // The finished one goes into the library, and the teacher stays here
  await list(page).getByLabel('「紅蘋果」加入素材庫的名稱').fill('大紅蘋果')
  await list(page).getByRole('button', { name: '確認加入素材庫' }).click()
  await expect(page.getByText('已將「大紅蘋果」加入素材庫')).toBeVisible()
  await expect(list(page).getByRole('listitem')).toHaveCount(2)
  await expect(page).toHaveURL(/tab=tasks/)

  // The failed one is taken back to the form, and nothing is sent for it
  await list(page).getByRole('button', { name: '再試一次' }).click()
  await expect(page).toHaveURL(/tab=image/)
  await expect(page.getByLabel('描述要生成的圖片')).toHaveValue('香蕉')
  expect(started).toHaveLength(3)
})
