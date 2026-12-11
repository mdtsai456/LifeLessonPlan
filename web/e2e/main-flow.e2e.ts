import { expect, test } from '@playwright/test'
import { deflateSync } from 'node:zlib'
import { deleteNamed } from './clean-up.ts'

/** A one-colour PNG, built by hand so the test needs no image files. */
function png(red: number, green: number, blue: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (data: Buffer) =>
    (data.reduce((c, byte) => table[(c ^ byte) & 0xff] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([length, body, sum])
  }
  const size = 16
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 2, 0, 0, 0], 8) // 8-bit RGB
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.alloc(size * 3, Buffer.from([red, green, blue])),
  ])
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array<Buffer>(size).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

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

  // Six images
  await page.getByRole('link', { name: '素材庫' }).click()
  for (let n = 0; n < 6; n++) {
    const form = page.locator('form').filter({ hasText: '上傳圖片' })
    await form.locator('input[type=file]').setInputFiles({
      name: `color${n}.png`,
      mimeType: 'image/png',
      buffer: png(n * 40, 255 - n * 40, 128),
    })
    await form.getByRole('combobox').selectOption({ label: '水果類' })
    await form.getByRole('textbox').fill(`${name}圖${n}`)
    await page.getByRole('button', { name: '上傳' }).click()
    await expect(page.getByText(`${name}圖${n}`)).toBeVisible()
  }

  // MemoryMatch configuration
  await page.getByRole('link', { name: '學生' }).click()
  await row.getByRole('link', { name: '遊戲配置' }).click()
  await page.getByRole('link', { name: '新增記憶配對配置' }).click()
  await page.getByLabel('配置名稱').fill('主流程配置')
  for (const label of ['配對', '干擾'])
    for (let n = 1; n <= 3; n++) {
      await page.getByRole('button', { name: `${label} ${n}：尚未選擇` }).click()
      const picker = page.getByRole('dialog')
      await picker.getByLabel('搜尋名稱').fill(name)
      await picker.getByRole('button', { name: '搜尋' }).click()
      await picker.locator('button.pick:not([disabled])').first().click()
    }
  await page.getByRole('button', { name: '儲存' }).click()
  await expect(page.getByText('主流程配置')).toBeVisible()

  // Game flow: start → game → end
  await page.getByRole('link', { name: '← 學生列表' }).click()
  await row.getByRole('link', { name: '遊戲流程' }).click()
  await page.getByRole('button', { name: '新增遊戲節點' }).click()
  await page.getByLabel('配置').selectOption({ label: '主流程配置' })
  await page.getByRole('button', { name: '新增結束節點' }).click()
  const nodes = page.locator('.react-flow__node')
  await nodes.nth(0).locator('.react-flow__handle.source').click()
  await nodes.nth(1).locator('.react-flow__handle.target').click()
  await nodes.nth(1).locator('.react-flow__handle.source').click()
  await nodes.nth(2).locator('.react-flow__handle.target').click()
  await page.getByRole('button', { name: '儲存' }).click()
  await expect(page.getByRole('status')).toHaveText('已儲存')

  // Unity
  const flowResponse = await request.get(`/api/unity/students/${code}/game-flow`, {
    headers: UNITY,
  })
  expect(flowResponse.status()).toBe(200)
  expect(await flowResponse.text()).not.toContain(name)
  const flow = await flowResponse.json()
  expect(flow.nodes.map((node: { type: string }) => node.type)).toEqual(['start', 'game', 'end'])
  expect(flow.edges).toHaveLength(2)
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
  expect(configuration.materials).toHaveLength(6)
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
  await page.getByRole('button', { name: '整套複製給其他學生' }).click()
  const panel = page.getByRole('region')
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
