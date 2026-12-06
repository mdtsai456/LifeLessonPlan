import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { ConfigurationEditor, ConfigurationsPage } from './configurations.tsx'
import { fakeServer } from './test-server.ts'
import type { Call } from './test-server.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const STUDENTS = {
  status: 200,
  body: {
    items: [
      { id: 1, code: '001', display_name: '小明' },
      { id: 2, code: '002', display_name: '小華' },
    ],
  },
}
const SUMMARY = {
  id: 7,
  game_type: 'memory_match',
  name: '水果翻牌',
  revision: 1,
}
const listOf = (...items: object[]) => ({ status: 200, body: { items } })

const configuration = (extra: object = {}) => ({
  id: 7,
  student_id: 1,
  name: '水果翻牌',
  revision: 3,
  opening_dialogue: ['你好', '開始囉'],
  ending_dialogue: [],
  settings: {
    memory_seconds: 5,
    pair_material_ids: [1, 2, 3],
    distractor_material_ids: [4, 5, 6],
  },
  ...extra,
})

const MATERIALS = {
  status: 200,
  body: {
    items: [1, 2, 3, 4, 5, 6, 7].map((id) => ({
      id,
      name: `圖${id}`,
      created_by: 'Teacher001',
    })),
    total: 120,
    page: 1,
    page_size: 50,
  },
}
const TAGS = { status: 200, body: { items: [{ id: 2, name: '水果類' }] } }

function start(path: string, routes: Parameters<typeof fakeServer>[0]) {
  const calls = fakeServer(routes)
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/students/:studentId/configurations" element={<ConfigurationsPage />} />
        <Route path="/students/:studentId/configurations/new" element={<ConfigurationEditor />} />
        <Route path="/configurations/:configurationId" element={<ConfigurationEditor />} />
      </Routes>
    </MemoryRouter>,
  )
  return { routes, calls }
}

const sent = (calls: Call[], method: string) => calls.filter((call) => call.method === method)

test('lists a student’s configurations, or says there are none', async () => {
  const { routes } = start('/students/1/configurations', {
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY),
  })
  expect(await screen.findByText('水果翻牌')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()
  expect(screen.getByText('MemoryMatch 記憶翻牌')).toBeTruthy()

  routes['GET /api/students/1/configurations'] = listOf()
  routes['DELETE /api/configurations/7'] = { status: 204 }
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: '刪除' }))
  expect(await screen.findByText('還沒有配置。')).toBeTruthy()
})

test('does not delete when the teacher cancels, and shows why a delete failed', async () => {
  const { routes, calls } = start('/students/1/configurations', {
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY),
  })
  await screen.findByText('水果翻牌')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  fireEvent.click(screen.getByRole('button', { name: '刪除' }))
  expect(sent(calls, 'DELETE')).toHaveLength(0)

  confirm.mockReturnValue(true)
  routes['DELETE /api/configurations/7'] = {
    status: 409,
    body: { code: 'configuration_in_use', message: '這份配置正被遊戲流程使用' },
  }
  fireEvent.click(screen.getByRole('button', { name: '刪除' }))
  expect((await screen.findByRole('alert')).textContent).toBe('這份配置正被遊戲流程使用')
})

test('copies to the ticked students and reloads the list on closing', async () => {
  const { routes, calls } = start('/students/1/configurations', {
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY),
  })
  await screen.findByText('水果翻牌')
  fireEvent.click(screen.getByRole('button', { name: '複製' }))
  const panel = within(screen.getByRole('region', { name: '把「水果翻牌」複製給' }))
  const send = () => panel.getByRole('button', { name: /^複製給/ }) as HTMLButtonElement
  expect(send().disabled).toBe(true)

  fireEvent.click(panel.getByLabelText('全選'))
  fireEvent.click(panel.getByLabelText(/小明/))
  fireEvent.click(send())
  // The network fails first: the retry must carry the same key.
  expect((await panel.findByRole('alert')).textContent).toBe('連線失敗，請再試一次')
  routes['POST /api/configurations/7/copy'] = {
    status: 200,
    body: { results: [{ student_id: 2, ok: true }] },
  }
  fireEvent.click(send())

  expect((await panel.findByRole('status')).textContent).toBe('成功 1 位、失敗 0 位')
  const posts = sent(calls, 'POST')
  expect(posts.map((call) => call.body)).toEqual([
    { target_student_ids: [2] },
    { target_student_ids: [2] },
  ])
  expect(posts[1].headers['Idempotency-Key']).toBe(posts[0].headers['Idempotency-Key'])

  const loads = sent(calls, 'GET').length
  fireEvent.click(panel.getByRole('button', { name: '關閉' }))
  expect(screen.queryByRole('region')).toBeNull()
  await waitFor(() => expect(sent(calls, 'GET').length).toBeGreaterThan(loads))
})

test('a refused copy shows the server message', async () => {
  start('/students/1/configurations', {
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY),
    'POST /api/configurations/7/copy': {
      status: 404,
      body: { code: 'not_found', message: '找不到這份配置' },
    },
  })
  await screen.findByText('水果翻牌')
  fireEvent.click(screen.getByRole('button', { name: '複製' }))
  fireEvent.click(screen.getByLabelText(/小華/))
  fireEvent.click(screen.getByRole('button', { name: '複製給 1 位學生' }))
  expect((await screen.findByRole('alert')).textContent).toBe('找不到這份配置')
})

test('shows an error when the list cannot be loaded', async () => {
  start('/students/1/configurations', {})
  expect((await screen.findByRole('alert')).textContent).toBe('連線失敗，請再試一次')
})

test('creates a configuration from picked materials and dialogue', async () => {
  const { routes, calls } = start('/students/1/configurations/new', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=image': MATERIALS,
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY),
  })
  fireEvent.change(screen.getByLabelText('配置名稱'), {
    target: { value: '新配置' },
  })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('六張圖片都要選好才能儲存')

  for (const [label, first] of [
    ['配對', 1],
    ['干擾', 4],
  ] as const) {
    for (let index = 0; index < 3; index++) {
      fireEvent.click(screen.getByRole('button', { name: `${label} ${index + 1}：尚未選擇` }))
      const dialog = await screen.findByRole('dialog')
      fireEvent.click(
        await within(dialog).findByRole('button', {
          name: `圖${first + index}`,
        }),
      )
    }
  }

  fireEvent.click(screen.getByRole('button', { name: '配對 1：素材 1' }))
  const dialog = await screen.findByRole('dialog')
  const used = await within(dialog).findByRole('button', {
    name: '圖2（已選用）',
  })
  expect((used as HTMLButtonElement).disabled).toBe(true)
  expect((within(dialog).getByRole('button', { name: '圖1' }) as HTMLButtonElement).disabled).toBe(
    false,
  )
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))

  const openingPanel = screen.getByText(/開場對話/).closest('details')!
  fireEvent.click(within(openingPanel).getByRole('button', { name: '新增一句' }))
  fireEvent.change(screen.getByLabelText('開場對話第 1 句'), {
    target: { value: '你好' },
  })

  routes['POST /api/students/1/configurations'] = {
    status: 422,
    body: { code: 'validation_error', message: '素材 3 無法使用' },
  }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect((await screen.findByRole('alert')).textContent).toBe('素材 3 無法使用')

  routes['POST /api/students/1/configurations'] = {
    status: 201,
    body: configuration(),
  }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(await screen.findByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()

  const posts = sent(calls, 'POST')
  expect(posts[1].body).toEqual({
    game_type: 'memory_match',
    name: '新配置',
    opening_dialogue: ['你好'],
    ending_dialogue: [],
    settings: {
      memory_seconds: 5,
      pair_material_ids: [1, 2, 3],
      distractor_material_ids: [4, 5, 6],
    },
  })
  expect(posts[1].headers['Idempotency-Key']).not.toBe(posts[0].headers['Idempotency-Key'])
})

test('the picker filters by tag, searches and pages', async () => {
  const { calls } = start('/students/1/configurations/new', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=image': MATERIALS,
    'GET /api/materials?page=2&type=image': MATERIALS,
    'GET /api/materials?page=1&type=image&tag_id=2': MATERIALS,
    'GET /api/materials?page=1&type=image&tag_id=2&q=%E8%98%8B': {
      status: 200,
      body: { items: [], total: 0, page: 1, page_size: 50 },
    },
  })
  fireEvent.click(screen.getByRole('button', { name: '配對 1：尚未選擇' }))
  expect(await screen.findByText('第 1 / 3 頁')).toBeTruthy()
  expect((screen.getByRole('button', { name: '上一頁' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '下一頁' }))
  expect(await screen.findByText('第 2 / 3 頁')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(await screen.findByText('第 1 / 3 頁')).toBeTruthy()

  fireEvent.change(await screen.findByLabelText('依 Tag 篩選'), {
    target: { value: '2' },
  })
  fireEvent.change(screen.getByLabelText('搜尋名稱'), {
    target: { value: '蘋' },
  })
  fireEvent.click(screen.getByRole('button', { name: '搜尋' }))
  expect(await screen.findByText('沒有符合的圖片。請先到素材庫上傳。')).toBeTruthy()
  expect(calls.at(-1)!.path).toBe('/api/materials?page=1&type=image&tag_id=2&q=%E8%98%8B')
})

test('the picker shows an error when materials cannot be loaded', async () => {
  start('/students/1/configurations/new', {})
  fireEvent.click(screen.getByRole('button', { name: '配對 1：尚未選擇' }))
  expect((await screen.findByRole('alert')).textContent).toBe('連線失敗，請再試一次')
})

test('edits an existing configuration: reorder and remove dialogue, then save', async () => {
  const { calls } = start('/configurations/7', {
    'GET /api/configurations/7': { status: 200, body: configuration() },
    'PUT /api/configurations/7': {
      status: 200,
      body: configuration({ revision: 4 }),
    },
  })
  expect(((await screen.findByLabelText('配置名稱')) as HTMLInputElement).value).toBe('水果翻牌')
  const texts = () =>
    screen.getAllByLabelText(/開場對話第/).map((area) => (area as HTMLTextAreaElement).value)
  expect(texts()).toEqual(['你好', '開始囉'])

  fireEvent.click(screen.getAllByRole('button', { name: '下移' })[0])
  expect(texts()).toEqual(['開始囉', '你好'])
  fireEvent.click(screen.getAllByRole('button', { name: '上移' })[1])
  expect(texts()).toEqual(['你好', '開始囉'])
  fireEvent.click(screen.getAllByRole('button', { name: '刪除' })[0])
  expect(texts()).toEqual(['開始囉'])

  fireEvent.change(screen.getByLabelText('記憶時間（秒）'), {
    target: { value: '2.5' },
  })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(sent(calls, 'PUT')[0].body).toEqual({
    name: '水果翻牌',
    revision: 3,
    opening_dialogue: ['開始囉'],
    ending_dialogue: [],
    settings: {
      memory_seconds: 2.5,
      pair_material_ids: [1, 2, 3],
      distractor_material_ids: [4, 5, 6],
    },
  })

  // The next save carries the revision the server just returned.
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await waitFor(() => expect(sent(calls, 'PUT')).toHaveLength(2))
  expect((sent(calls, 'PUT')[1].body as { revision: number }).revision).toBe(4)
})

const CONFLICT = {
  status: 409,
  body: { code: 'revision_conflict', message: '這份配置已被修改' },
}

test('on a revision conflict the teacher can overwrite with their version', async () => {
  const { routes, calls } = start('/configurations/7', {
    'GET /api/configurations/7': { status: 200, body: configuration() },
    'PUT /api/configurations/7': CONFLICT,
  })
  fireEvent.change(await screen.findByLabelText('配置名稱'), {
    target: { value: '我的版本' },
  })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alertdialog')

  routes['GET /api/configurations/7'] = {
    status: 200,
    body: configuration({ revision: 9, name: '別人的版本' }),
  }
  routes['PUT /api/configurations/7'] = {
    status: 200,
    body: configuration({ revision: 10 }),
  }
  fireEvent.click(screen.getByRole('button', { name: '以我的版本覆蓋' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(sent(calls, 'PUT')[1].body).toMatchObject({
    name: '我的版本',
    revision: 9,
  })
})

test('on a revision conflict the teacher can discard and load the latest', async () => {
  const { routes, calls } = start('/configurations/7', {
    'GET /api/configurations/7': { status: 200, body: configuration() },
    'PUT /api/configurations/7': CONFLICT,
  })
  fireEvent.change(await screen.findByLabelText('配置名稱'), {
    target: { value: '我的版本' },
  })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('alertdialog')

  routes['GET /api/configurations/7'] = {
    status: 200,
    body: configuration({ revision: 9, name: '別人的版本' }),
  }
  fireEvent.click(screen.getByRole('button', { name: '放棄並載入最新版' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect((screen.getByLabelText('配置名稱') as HTMLInputElement).value).toBe('別人的版本')
  expect(sent(calls, 'PUT')).toHaveLength(1)
})

test('shows an error when the configuration cannot be loaded', async () => {
  start('/configurations/7', {
    'GET /api/configurations/7': {
      status: 404,
      body: { code: 'configuration_not_found', message: '找不到這份配置' },
    },
  })
  expect((await screen.findByRole('alert')).textContent).toBe('找不到這份配置')
})
