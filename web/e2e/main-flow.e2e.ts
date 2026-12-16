import { expect, test } from '@playwright/test'
import { deleteNamed } from './clean-up.ts'
import { png } from './png.ts'

const UNITY = {
  'X-Unity-Key': process.env.UNITY_API_KEY ?? '',
  'X-Probe': '02750963',
}

// Every student and picture this test makes is named after it, so that it can remove them.
const name = `測試學生${Date.now()}`

test.afterEach(({ page }) => deleteNamed(page, name))

test('a teacher prepares a student, and Unity reads the result', async ({ page, request }) => {
  await page.goto('/')
  await page.getByLabel('帳號').fill('Teacher001')
  await page.getByLabel('密碼').fill('Teacher001')
  await page.getByRole('button', { name: '登入' }).click()

  // Student
  await page.getByLabel('新學生的顯示名稱').fill(name)
  await page.getByRole('button', { name: '新增學生' }).click()
  const row = page.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) })
  const code = await row.locator('code').innerText()

  // Five images into one tag and four into another, into the tag that is open: no form asks
  // which. The picker lists the newest first, so the four are the correct pictures.
  await page.getByRole('link', { name: '素材庫', exact: true }).click()
  for (const [tag, from, to] of [
    ['水果類', 0, 5],
    ['蔬菜類', 5, 9],
  ] as const) {
    await page
      .getByRole('navigation', { name: '素材種類' })
      .getByRole('link', { name: tag, exact: true })
      .click()
    for (let n = from; n < to; n++) {
      await page.getByRole('link', { name: '上傳圖片' }).click()
      await page.locator('input[type=file]').setInputFiles({
        name: `color${n}.png`,
        mimeType: 'image/png',
        buffer: png(n * 30, 255 - n * 30, 128),
      })
      await page.getByLabel('素材名稱').fill(`${name}圖${n}`)
      await page.getByRole('button', { name: '上傳到這個種類' }).click()
      await expect(page.getByRole('button', { name: new RegExp(`${name}圖${n}`) })).toBeVisible()
    }
  }

  // MemoryMatch configuration
  await page.getByRole('link', { name: '學生' }).click()
  await row.getByRole('link', { name: '遊戲配置' }).click()
  await page.getByRole('link', { name: '新增記憶配對配置' }).click()
  await page.getByLabel('配置名稱').fill('主流程配置')
  // The picker holds the correct pictures to one tag and keeps it from the distractors.
  for (const [label, count] of [
    ['正確', 4],
    ['干擾', 5],
  ] as const)
    for (let n = 1; n <= count; n++) {
      await page.getByRole('button', { name: `${label} ${n}：尚未選擇` }).click()
      const picker = page.getByRole('dialog')
      await picker.getByLabel('搜尋名稱').fill(name)
      await picker.getByRole('button', { name: '搜尋' }).click()
      await picker.locator('button.pick:not([disabled])').first().click()
    }
  for (const [title, line] of [
    ['開場對話', '我們來玩翻牌'],
    ['結束對話', '做得好'],
  ]) {
    const panel = page.locator('fieldset', { hasText: title })
    await panel.getByRole('button', { name: '新增一句' }).click()
    await page.getByLabel(`${title}第 1 句`, { exact: true }).fill(line)
  }
  await page
    .getByRole('group', { name: '開場對話第 1 句誰說' })
    .getByRole('button', { name: '爸爸' })
    .click()
  await page.getByRole('button', { name: '儲存' }).click()
  await expect(page.getByText('主流程配置')).toBeVisible()

  // Game flow: start → game → a choice between the game again and stopping
  await page.getByRole('link', { name: '← 學生列表' }).click()
  await row.getByRole('link', { name: '遊戲流程' }).click()
  const side = page.getByRole('region', { name: '挑選配置' })
  await side.getByLabel(/主流程配置/).check()
  await side.getByRole('button', { name: '加入流程' }).click()
  await side.getByRole('button', { name: /創造分支/ }).click()
  await side.getByLabel(/主流程配置/).check()
  await side.getByText('題目與文字').click()
  await side.getByLabel('加一個讓學生結束的選項').check()
  await side.getByRole('button', { name: '加入流程' }).click()
  await page.getByRole('button', { name: '儲存流程' }).click()
  await expect(page.getByRole('status')).toHaveText('已儲存')

  // Unity
  const flowResponse = await request.get(`/api/unity/students/${code}/game-flow`, {
    headers: UNITY,
  })
  expect(flowResponse.status()).toBe(200)
  expect(await flowResponse.text()).not.toContain(name)
  const flow = await flowResponse.json()
  expect(flow.nodes.map((node: { type: string }) => node.type).sort()).toEqual([
    'choice',
    'end',
    'end',
    'game',
    'game',
    'start',
  ])
  expect(flow.edges).toHaveLength(5)
  const choice = flow.nodes.find((node: { type: string }) => node.type === 'choice')
  expect(choice.prompt).toBe('今天想玩哪個遊戲？')
  expect(choice.options.map((option: { label: string }) => option.label)).toEqual([
    '主流程配置',
    '結束',
  ])
  for (const option of choice.options)
    expect(
      flow.edges.filter((edge: { option_id?: string }) => edge.option_id === option.id),
    ).toHaveLength(1)
  expect(flow.configurations).toHaveLength(1)
  const { configuration_id, revision } = flow.configurations[0]

  const configurationResponse = await request.get(
    `/api/unity/students/${code}/game-configurations/${configuration_id}`,
    { headers: UNITY },
  )
  expect(configurationResponse.status()).toBe(200)
  const configuration = await configurationResponse.json()
  expect(configuration.revision).toBe(revision)
  expect(configuration.game_type).toBe('memory_match')
  expect(configuration.opening_dialogue).toEqual([{ speaker: 'father', text: '我們來玩翻牌' }])
  expect(configuration.ending_dialogue).toEqual([{ speaker: 'teacher', text: '做得好' }])
  expect(configuration.materials).toHaveLength(9)
  for (const material of configuration.materials) {
    expect(material.url).toBeTruthy()
    expect(material.size_bytes).toBeGreaterThan(0)
  }

  // Paste a class list, then give the whole set to those students
  await page.getByRole('link', { name: '← 學生列表' }).click()
  await page.getByText('貼上名單').click()
  await page.getByLabel('名單，一行一個顯示名稱').fill(`${name}甲\n${name}乙`)
  await page.getByRole('button', { name: '建立 2 位學生' }).click()
  const classmate = page.getByRole('listitem').filter({ hasText: `${name}乙` })
  const classmateCode = await classmate.locator('code').innerText()
  await row.getByRole('link', { name: '遊戲流程' }).click()
  await page.getByRole('button', { name: '更多' }).click()
  await page.getByRole('button', { name: '整套複製給其他學生' }).click()
  const panel = page.getByRole('region', { name: /複製給/ })
  await panel.getByLabel(`${name}甲`).check()
  await panel.getByLabel(`${name}乙`).check()
  await panel.getByRole('button', { name: '複製給 2 位學生' }).click()
  await expect(panel.getByRole('status')).toHaveText('複製成功 2 位、失敗 0 位')

  const copied = await (
    await request.get(`/api/unity/students/${classmateCode}/game-flow`, { headers: UNITY })
  ).json()
  expect(copied.edges).toEqual(flow.edges)
  expect(copied.configurations).toHaveLength(1)
  expect(copied.configurations[0].configuration_id).not.toBe(configuration_id)

  const refused = await request.get(`/api/unity/students/${code}/game-flow`)
  expect(refused.status()).toBe(401)
})
