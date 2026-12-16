import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { ConfigurationEditor, ConfigurationsPage } from './configurations.tsx'
import { fakeServer, holdReply } from './test-server.ts'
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
  game_type: 'memory_match',
  name: '水果翻牌',
  revision: 3,
  opening_dialogue: [
    { speaker: 'teacher', text: '你好' },
    { speaker: 'teacher', text: '開始囉' },
  ],
  ending_dialogue: [{ speaker: 'teacher', text: '再見' }],
  settings: {
    memory_seconds: 5,
    pair_material_ids: [1, 2, 3, 4],
    distractor_material_ids: [5, 6, 7, 8, 9],
  },
  ...extra,
})

// Pictures 1 to 4 are fruit and the rest are vegetables.
const tagOf = (id: number) => (id <= 4 ? 2 : 1)
const MATERIALS = {
  status: 200,
  body: {
    items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => ({
      id,
      name: `圖${id}`,
      tag_id: tagOf(id),
      created_by: 'Teacher001',
    })),
    total: 120,
    page: 1,
    page_size: 50,
  },
}
/** Opens the menu called `label` and takes `option` from its list. */
async function choose(label: string, option: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${label}：`) }))
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

const TAGS = {
  status: 200,
  body: {
    items: [
      { id: 1, name: '蔬菜類' },
      { id: 2, name: '水果類' },
    ],
  },
}
// What the editor asks about each picture of a saved memory match.
const PICTURES = Object.fromEntries(
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => [
    `GET /api/materials/${id}`,
    { status: 200, body: { id, name: `圖${id}`, tag_id: tagOf(id) } },
  ]),
)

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

const UNSAVED = '有還沒儲存的變更'

const sent = (calls: Call[], method: string) => calls.filter((call) => call.method === method)

function addLine(title: string, text: string) {
  const panel = screen.getByText(new RegExp(`^${title}（`)).closest('fieldset')!
  fireEvent.click(within(panel).getByRole('button', { name: '新增一句' }))
  fireEvent.change(screen.getByLabelText(`${title}第 1 句`), { target: { value: text } })
}

function addDialogue() {
  addLine('開場對話', '開始')
  addLine('結束對話', '做得好')
}

test('lists a student’s configurations, or says there are none', async () => {
  const { routes } = start('/students/1/configurations', {
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY),
  })
  expect(await screen.findByText('水果翻牌')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()
  expect(screen.getByText('水果翻牌').closest('li')).toHaveTextContent('記憶配對')

  routes['GET /api/students/1/configurations'] = listOf()
  routes['DELETE /api/configurations/7'] = { status: 204 }
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: '刪除' }))
  expect(await screen.findByText(/^還沒有配置。/)).toBeTruthy()
})

test('the list marks a configuration that still has no dialogue', async () => {
  start('/students/1/configurations', {
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY, {
      id: 8,
      game_type: 'decision_parkour',
      name: '舊跑酷',
      revision: 1,
      needs_dialogue: true,
    }),
  })
  const old = (await screen.findByText('舊跑酷')).closest('li')
  expect(old).toHaveTextContent('缺對話，補齊後才能加入遊戲流程')
  expect(screen.getByText('水果翻牌').closest('li')).not.toHaveTextContent('缺對話')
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
  expect((await panel.findByRole('alert')).textContent).toBe('連線失敗，請再試一次')
  routes['POST /api/configurations/7/copy'] = {
    status: 200,
    body: { results: [{ student_id: 2, ok: true }] },
  }
  fireEvent.click(send())

  expect((await panel.findByRole('status')).textContent).toBe('複製成功 1 位、失敗 0 位')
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
    'GET /api/materials?page=1&type=image&tag_id=2': MATERIALS,
    'GET /api/materials?page=1&type=image&exclude_tag_id=2': MATERIALS,
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY),
  })
  fireEvent.change(screen.getByLabelText('配置名稱'), {
    target: { value: '新配置' },
  })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('九張圖片都要選好才能儲存')
  // The error is about what was there; a change takes it away.
  fireEvent.change(screen.getByLabelText('配置名稱'), { target: { value: '新的配置' } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.change(screen.getByLabelText('配置名稱'), { target: { value: '新配置' } })

  for (const [label, first, count] of [
    ['正確', 1, 4],
    ['干擾', 5, 5],
  ] as const) {
    for (let index = 0; index < count; index++) {
      fireEvent.click(screen.getByRole('button', { name: `${label} ${index + 1}：尚未選擇` }))
      const dialog = await screen.findByRole('dialog')
      fireEvent.click(
        await within(dialog).findByRole('button', {
          name: `圖${first + index}`,
        }),
      )
    }
  }

  fireEvent.click(screen.getByRole('button', { name: '正確 1：素材 1' }))
  const dialog = await screen.findByRole('dialog')
  const used = await within(dialog).findByRole('button', {
    name: '圖2（已選用）',
  })
  expect((used as HTMLButtonElement).disabled).toBe(true)
  expect((within(dialog).getByRole('button', { name: '圖1' }) as HTMLButtonElement).disabled).toBe(
    false,
  )
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))

  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('開場對話至少要有一句')
  addLine('開場對話', '你好')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('結束對話至少要有一句')
  // A line left blank is said in words: its section may be closed, where the browser cannot
  // point at it.
  addLine('結束對話', '  ')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('結束對話有空白的句子，請填寫或刪除')
  fireEvent.change(screen.getByLabelText('結束對話第 1 句'), { target: { value: '再見' } })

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
    opening_dialogue: [{ speaker: 'teacher', text: '你好' }],
    ending_dialogue: [{ speaker: 'teacher', text: '再見' }],
    settings: {
      memory_seconds: 5,
      pair_material_ids: [1, 2, 3, 4],
      distractor_material_ids: [5, 6, 7, 8, 9],
    },
  })
  expect(posts[1].headers['Idempotency-Key']).not.toBe(posts[0].headers['Idempotency-Key'])
})

async function pickPicture(slot: string, picture: string) {
  fireEvent.click(screen.getByRole('button', { name: slot }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(await within(dialog).findByRole('button', { name: picture }))
}

test('the correct pictures are held to one tag, which the distractors may not have', async () => {
  const { calls } = start('/students/1/configurations/new', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=image': MATERIALS,
    'GET /api/materials?page=1&type=image&tag_id=2': MATERIALS,
    'GET /api/materials?page=1&type=image&exclude_tag_id=2': MATERIALS,
  })
  await pickPicture('正確 1：尚未選擇', '圖1')

  fireEvent.click(screen.getByRole('button', { name: '正確 2：尚未選擇' }))
  let dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByText('只顯示「水果類」')).toBeTruthy()
  expect(within(dialog).queryByRole('button', { name: /^依種類篩選/ })).toBeNull()
  expect(calls.at(-1)!.path).toBe('/api/materials?page=1&type=image&tag_id=2')
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))

  // The only correct picture can be swapped for one of any tag.
  fireEvent.click(screen.getByRole('button', { name: '正確 1：素材 1' }))
  dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByRole('button', { name: /^依種類篩選/ })).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))

  fireEvent.click(screen.getByRole('button', { name: '干擾 1：尚未選擇' }))
  dialog = await screen.findByRole('dialog')
  // The server leaves that tag's pictures out, and the tag is not offered as a filter.
  expect(await within(dialog).findByRole('button', { name: '圖1（已選用）' })).toBeTruthy()
  expect(calls.at(-1)!.path).toBe('/api/materials?page=1&type=image&exclude_tag_id=2')
  expect(within(dialog).queryByRole('option', { name: '水果類' })).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '圖5' }))
  expect(screen.getByRole('button', { name: '干擾 1：素材 5' })).toBeTruthy()
})

test('a distractor picked before correct pictures of its tag blocks saving', async () => {
  start('/students/1/configurations/new', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=image': MATERIALS,
    'GET /api/materials?page=1&type=image&tag_id=1': MATERIALS,
  })
  fireEvent.change(screen.getByLabelText('配置名稱'), { target: { value: '新配置' } })
  for (const [index, picture] of [1, 2, 3, 4, 5].entries())
    await pickPicture(`干擾 ${index + 1}：尚未選擇`, `圖${picture}`)
  for (const [index, picture] of [6, 7, 8, 9].entries())
    await pickPicture(`正確 ${index + 1}：尚未選擇`, `圖${picture}`)

  fireEvent.click(screen.getByRole('button', { name: '儲存' }))

  expect(screen.getByRole('alert').textContent).toBe('干擾圖片不能和正確圖片同一個種類')
})

test('a configuration of three and three must be completed by the new rules', async () => {
  const { calls } = start('/configurations/7', {
    'GET /api/configurations/7': {
      status: 200,
      body: configuration({
        settings: {
          memory_seconds: 5,
          pair_material_ids: [1, 2, 5],
          distractor_material_ids: [3, 6, 7],
        },
      }),
    },
    ...PICTURES,
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=image': MATERIALS,
    'GET /api/materials?page=1&type=image&tag_id=2': MATERIALS,
    'GET /api/materials?page=1&type=image&exclude_tag_id=2': MATERIALS,
    'PUT /api/configurations/7': { status: 200, body: configuration({ revision: 4 }) },
  })
  await screen.findByRole('button', { name: '正確 3：素材 5' })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('九張圖片都要選好才能儲存')

  // The correct pictures have two tags, so the picker holds to neither.
  fireEvent.click(screen.getByRole('button', { name: '正確 4：尚未選擇' }))
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByRole('button', { name: /^依種類篩選/ })).toBeTruthy()
  fireEvent.click(await within(dialog).findByRole('button', { name: '圖4' }))
  await pickPicture('干擾 4：尚未選擇', '圖8')
  await pickPicture('干擾 5：尚未選擇', '圖9')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('四張正確圖片必須是同一個種類')

  await pickPicture('正確 3：素材 5', '圖10')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('四張正確圖片必須是同一個種類')

  fireEvent.click(screen.getByRole('button', { name: '清除正確圖片' }))
  expect(screen.getAllByRole('button', { name: /^正確 \d：尚未選擇$/ })).toHaveLength(4)
  for (const [index, picture] of [1, 2, 4].entries())
    await pickPicture(`正確 ${index + 1}：尚未選擇`, `圖${picture}`)
  await pickPicture('干擾 1：素材 3', '圖5')
  await pickPicture('正確 4：尚未選擇', '圖3')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))

  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect((sent(calls, 'PUT')[0].body as { settings: object }).settings).toEqual({
    memory_seconds: 5,
    pair_material_ids: [1, 2, 4, 3],
    distractor_material_ids: [5, 6, 7, 8, 9],
  })
})

test('a configuration of four distractors has an empty fifth place, and each group clears alone', async () => {
  start('/configurations/7', {
    'GET /api/configurations/7': {
      status: 200,
      body: configuration({
        settings: {
          memory_seconds: 5,
          pair_material_ids: [1, 2, 3, 4],
          distractor_material_ids: [5, 6, 7, 8],
        },
      }),
    },
    ...PICTURES,
  })
  await screen.findByRole('button', { name: '干擾 4：素材 8' })
  expect(screen.getByRole('button', { name: '干擾 5：尚未選擇' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('九張圖片都要選好才能儲存')

  fireEvent.click(screen.getByRole('button', { name: '清除干擾圖片' }))

  expect(screen.getAllByRole('button', { name: /^干擾 \d：尚未選擇$/ })).toHaveLength(5)
  expect(screen.getAllByRole('button', { name: /^正確 \d：素材 \d$/ })).toHaveLength(4)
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
  fireEvent.click(screen.getByRole('button', { name: '正確 1：尚未選擇' }))
  expect(await screen.findByText('第 1 / 3 頁')).toBeTruthy()
  expect((screen.getByRole('button', { name: '上一頁' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '下一頁' }))
  expect(await screen.findByText('第 2 / 3 頁')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(await screen.findByText('第 1 / 3 頁')).toBeTruthy()

  await choose('依種類篩選', '水果類')
  fireEvent.change(screen.getByLabelText('搜尋名稱'), {
    target: { value: '蘋' },
  })
  fireEvent.click(screen.getByRole('button', { name: '搜尋' }))
  expect(await screen.findByText('沒有符合的圖片。請先到素材庫上傳。')).toBeTruthy()
  expect(calls.at(-1)!.path).toBe('/api/materials?page=1&type=image&tag_id=2&q=%E8%98%8B')
})

test('the picker ignores materials that arrive after a newer filter was chosen', async () => {
  start('/students/1/configurations/new', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=image': MATERIALS,
    'GET /api/materials?page=1&type=image&tag_id=2': {
      status: 200,
      body: { items: [], total: 0, page: 1, page_size: 50 },
    },
  })
  const letGo = holdReply('/api/materials?page=1&type=image')
  fireEvent.click(screen.getByRole('button', { name: '正確 1：尚未選擇' }))
  await choose('依種類篩選', '水果類')
  expect(await screen.findByText('沒有符合的圖片。請先到素材庫上傳。')).toBeTruthy()
  await act(letGo)

  expect(screen.getByText('沒有符合的圖片。請先到素材庫上傳。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '圖1' })).toBeNull()
})

test('the picker shows an error when materials cannot be loaded', async () => {
  start('/students/1/configurations/new', {})
  fireEvent.click(screen.getByRole('button', { name: '正確 1：尚未選擇' }))
  expect((await screen.findByRole('alert')).textContent).toBe('連線失敗，請再試一次')
})

test('each line says who speaks: a new line keeps the last speaker, and it moves with its line', async () => {
  const { calls } = start('/configurations/7', {
    'GET /api/configurations/7': { status: 200, body: configuration() },
    ...PICTURES,
    'PUT /api/configurations/7': { status: 200, body: configuration({ revision: 4 }) },
  })
  await screen.findByLabelText('配置名稱')
  const speakers = () =>
    screen
      .getAllByRole('group', { name: /開場對話第 \d+ 句誰說/ })
      .map((group) => within(group).getByRole('button', { pressed: true }).textContent)
  expect(speakers()).toEqual(['老師', '老師'])

  const second = screen.getByRole('group', { name: '開場對話第 2 句誰說' })
  expect(within(second).getAllByRole('button')).toHaveLength(3)
  fireEvent.click(within(second).getByRole('button', { name: '媽媽' }))
  const panel = screen.getByRole('group', { name: /^開場對話（/ })
  fireEvent.click(within(panel).getByRole('button', { name: '新增一句' }))
  expect(speakers()).toEqual(['老師', '媽媽', '媽媽'])
  fireEvent.change(screen.getByLabelText('開場對話第 3 句'), { target: { value: '好' } })
  fireEvent.click(within(panel).getAllByRole('button', { name: '上移' })[1])
  expect(speakers()).toEqual(['媽媽', '老師', '媽媽'])

  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(sent(calls, 'PUT')[0].body).toMatchObject({
    opening_dialogue: [
      { speaker: 'mother', text: '開始囉' },
      { speaker: 'teacher', text: '你好' },
      { speaker: 'mother', text: '好' },
    ],
    ending_dialogue: [{ speaker: 'teacher', text: '再見' }],
  })
})

test('a line a student said has no speaker picked, and one must be picked to save', async () => {
  const { calls } = start('/configurations/7', {
    'GET /api/configurations/7': {
      status: 200,
      body: configuration({ ending_dialogue: [{ speaker: 'student', text: '再見' }] }),
    },
    ...PICTURES,
    'PUT /api/configurations/7': { status: 200, body: configuration({ revision: 4 }) },
  })
  const line = await screen.findByRole('group', { name: '結束對話第 1 句誰說' })
  expect(within(line).queryByRole('button', { pressed: true })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('結束對話第 1 句還沒選誰說')
  expect(sent(calls, 'PUT')).toHaveLength(0)

  fireEvent.click(within(line).getByRole('button', { name: '爸爸' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(sent(calls, 'PUT')[0].body).toMatchObject({
    ending_dialogue: [{ speaker: 'father', text: '再見' }],
  })
})

test('edits an existing configuration: reorder and remove dialogue, then save', async () => {
  const { calls } = start('/configurations/7', {
    'GET /api/configurations/7': { status: 200, body: configuration() },
    ...PICTURES,
    'PUT /api/configurations/7': {
      status: 200,
      body: configuration({ revision: 4 }),
    },
  })
  expect(((await screen.findByLabelText('配置名稱')) as HTMLInputElement).value).toBe('水果翻牌')
  const texts = () =>
    screen
      .getAllByLabelText(/開場對話第 \d+ 句$/)
      .map((area) => (area as HTMLTextAreaElement).value)
  expect(texts()).toEqual(['你好', '開始囉'])

  const first = screen.getByLabelText('開場對話第 1 句')
  fireEvent.click(screen.getAllByRole('button', { name: '下移' })[0])
  expect(texts()).toEqual(['開始囉', '你好'])
  expect(screen.getByLabelText('開場對話第 2 句')).toBe(first)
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
    opening_dialogue: [{ speaker: 'teacher', text: '開始囉' }],
    ending_dialogue: [{ speaker: 'teacher', text: '再見' }],
    settings: {
      memory_seconds: 2.5,
      pair_material_ids: [1, 2, 3, 4],
      distractor_material_ids: [5, 6, 7, 8, 9],
    },
  })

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
    ...PICTURES,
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
    ...PICTURES,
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
  expect(screen.queryByText(UNSAVED)).toBeNull()
  expect(sent(calls, 'PUT')).toHaveLength(1)
})

test('a change that is not saved is said so, until it is saved or taken back', async () => {
  start('/configurations/7', {
    'GET /api/configurations/7': { status: 200, body: configuration() },
    ...PICTURES,
    'PUT /api/configurations/7': { status: 200, body: configuration({ revision: 4 }) },
  })
  const name = await screen.findByLabelText('配置名稱')
  expect(screen.queryByText(UNSAVED)).toBeNull()

  fireEvent.change(name, { target: { value: '改過的名稱' } })
  expect(screen.getByText(UNSAVED)).toBeTruthy()
  fireEvent.change(name, { target: { value: '水果翻牌' } })
  expect(screen.queryByText(UNSAVED)).toBeNull()

  fireEvent.change(name, { target: { value: '改過的名稱' } })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(screen.queryByText(UNSAVED)).toBeNull()

  // What was saved is no longer what the form holds: "saved" would be untrue.
  fireEvent.change(screen.getByLabelText('記憶時間（秒）'), { target: { value: '8' } })
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByText(UNSAVED)).toBeTruthy()
})

test('a link away from a new configuration with something filled in asks first', async () => {
  start('/students/1/configurations/new', {
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY),
  })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  fireEvent.click(screen.getByRole('link', { name: '← 配置列表' }))
  expect(await screen.findByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()
  expect(confirm).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('link', { name: '新增記憶配對配置' }))
  fireEvent.change(await screen.findByLabelText('配置名稱'), { target: { value: '新配置' } })
  fireEvent.click(screen.getByRole('link', { name: '← 配置列表' }))
  expect(confirm).toHaveBeenCalledWith('配置有還沒儲存的變更，確定要離開嗎？')
  expect(screen.getByLabelText('配置名稱')).toBeTruthy()

  confirm.mockReturnValue(true)
  fireEvent.click(screen.getByRole('link', { name: '← 配置列表' }))
  expect(await screen.findByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()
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

const MODELS = {
  status: 200,
  body: {
    items: [1, 2, 3, 4].map((id) => ({ id, name: `模型${id}`, created_by: 'Teacher001' })),
    total: 4,
    page: 1,
    page_size: 50,
  },
}
const question = (correct: number, ...distractors: number[]) => ({
  correct_material_id: correct,
  distractor_material_ids: distractors,
})
const PARKOUR_QUESTIONS = [
  question(1, 2, 3),
  question(2, 3, 4),
  question(3, 4, 1),
  question(4, 1, 2),
  question(1, 3, 4),
  question(2, 4, 1),
]
const parkour = (extra: object = {}) => ({
  id: 8,
  student_id: 1,
  game_type: 'decision_parkour',
  name: '水果跑酷',
  revision: 2,
  opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
  ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
  settings: {
    theme: '哪一個是水果？',
    speed: 2.5,
    questions: PARKOUR_QUESTIONS,
  },
  ...extra,
})

async function pickModel(slot: string, model: string) {
  fireEvent.click(screen.getByRole('button', { name: `${slot}：尚未選擇` }))
  const dialog = await screen.findByRole('dialog', { name: '選擇模型素材' })
  fireEvent.click(await within(dialog).findByRole('button', { name: model }))
}

test('the list offers both games and names the game of each configuration', async () => {
  start('/students/1/configurations', {
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(SUMMARY, {
      id: 8,
      game_type: 'decision_parkour',
      name: '水果跑酷',
      revision: 1,
    }),
  })
  expect((await screen.findByText('水果跑酷')).closest('li')).toHaveTextContent('決策跑酷')
  const card = screen.getByRole('link', { name: '新增決策跑酷配置' })
  expect(card.getAttribute('href')).toBe('/students/1/configurations/new?game=decision_parkour')
  expect(screen.getAllByRole('link', { name: /^新增.+配置$/ })).toHaveLength(5)
})

test('creates a DecisionParkour configuration from models, in the order set', async () => {
  const { routes, calls } = start('/students/1/configurations/new?game=decision_parkour', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=model': MODELS,
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(),
  })
  expect(screen.getByRole('heading', { name: '新增決策跑酷配置' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('配置名稱'), { target: { value: '水果跑酷' } })
  fireEvent.change(screen.getByLabelText(/主題/), { target: { value: '哪一個是水果？' } })
  fireEvent.change(screen.getByLabelText('前進速度'), { target: { value: '2.5' } })

  expect(screen.getAllByRole('listitem')).toHaveLength(6)
  expect(screen.queryByRole('button', { name: /刪除第/ })).toBeNull()
  expect(screen.queryByRole('button', { name: '新增一題' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('每一題的三個模型都要選好才能儲存')

  for (const [
    index,
    { correct_material_id, distractor_material_ids },
  ] of PARKOUR_QUESTIONS.entries()) {
    await pickModel(`第 ${index + 1} 題正確物件`, `模型${correct_material_id}`)
    await pickModel(`第 ${index + 1} 題干擾物件 1`, `模型${distractor_material_ids[0]}`)
    await pickModel(`第 ${index + 1} 題干擾物件 2`, `模型${distractor_material_ids[1]}`)
  }

  fireEvent.click(screen.getByRole('button', { name: '第 1 題正確物件：素材 1' }))
  const dialog = await screen.findByRole('dialog')
  expect(
    ((await within(dialog).findByRole('button', { name: '模型2（已選用）' })) as HTMLButtonElement)
      .disabled,
  ).toBe(true)
  expect(
    (within(dialog).getByRole('button', { name: '模型4' }) as HTMLButtonElement).disabled,
  ).toBe(false)
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))

  for (const from of [6, 5, 4, 3, 2])
    fireEvent.click(screen.getByRole('button', { name: `第 ${from} 題上移` }))

  addDialogue()
  routes['POST /api/students/1/configurations'] = { status: 201, body: parkour() }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(await screen.findByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()
  expect(sent(calls, 'POST')[0].body).toEqual({
    game_type: 'decision_parkour',
    name: '水果跑酷',
    opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
    ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
    settings: {
      theme: '哪一個是水果？',
      speed: 2.5,
      questions: [PARKOUR_QUESTIONS[5], ...PARKOUR_QUESTIONS.slice(0, 5)],
    },
  })
})

test('edits a DecisionParkour configuration: drag a question, then save', async () => {
  const { routes, calls } = start('/configurations/8', {
    'GET /api/configurations/8': { status: 200, body: parkour() },
  })
  expect(await screen.findByRole('heading', { name: '編輯決策跑酷配置' })).toBeTruthy()
  expect((screen.getByLabelText(/主題/) as HTMLInputElement).value).toBe('哪一個是水果？')
  expect((screen.getByLabelText('前進速度') as HTMLInputElement).value).toBe('2.5')

  const rows = screen.getAllByRole('listitem')
  fireEvent.dragStart(rows[2])
  fireEvent.dragOver(rows[0])
  fireEvent.drop(rows[0])

  routes['PUT /api/configurations/8'] = { status: 200, body: parkour({ revision: 3 }) }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(sent(calls, 'PUT')[0].body).toEqual({
    name: '水果跑酷',
    opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
    ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
    revision: 2,
    settings: {
      theme: '哪一個是水果？',
      speed: 2.5,
      questions: [
        PARKOUR_QUESTIONS[2],
        PARKOUR_QUESTIONS[0],
        PARKOUR_QUESTIONS[1],
        ...PARKOUR_QUESTIONS.slice(3),
      ],
    },
  })
})

test('a configuration saved without dialogue cannot be saved again until it has some', async () => {
  const { calls } = start('/configurations/8', {
    'GET /api/configurations/8': {
      status: 200,
      body: parkour({ opening_dialogue: [], ending_dialogue: [] }),
    },
  })
  await screen.findByRole('heading', { name: '編輯決策跑酷配置' })
  expect(screen.getAllByText('至少要有一句。')).toHaveLength(2)

  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('開場對話至少要有一句')
  expect(sent(calls, 'PUT')).toHaveLength(0)
})

const arena = (extra: object = {}) => ({
  id: 9,
  student_id: 1,
  game_type: 'sort_arena',
  name: '分類競技',
  revision: 1,
  opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
  ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
  settings: {
    categories: [
      { name: '水果', material_ids: [1, 2] },
      { name: '文具', material_ids: [3] },
      { name: '家具', material_ids: [4] },
      { name: '玩具', material_ids: [5] },
    ],
  },
  ...extra,
})

async function addModel(category: number, model: string) {
  fireEvent.click(screen.getByRole('button', { name: `在第 ${category} 個分類加入模型` }))
  const dialog = await screen.findByRole('dialog', { name: '選擇模型素材' })
  fireEvent.click(await within(dialog).findByRole('button', { name: model }))
}

test('creates a SortArena configuration: name the four goals and put models in them', async () => {
  const { routes, calls } = start('/students/1/configurations/new?game=sort_arena', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=model': SIX_MODELS,
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(),
  })
  expect(screen.getByRole('heading', { name: '新增分類競技場配置' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('配置名稱'), { target: { value: '分類競技' } })
  for (const [number, name] of [
    [1, '水果'],
    [2, '文具'],
    [3, '家具'],
    [4, '玩具'],
  ] as const)
    fireEvent.change(screen.getByLabelText(`第 ${number} 個分類的名稱`), {
      target: { value: name },
    })

  expect(screen.getByText('球門與分類（4 個球門，模型 0 / 12 個）')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '新增球門' })).toBeNull()
  expect(screen.queryByRole('button', { name: '刪除第 1 個分類' })).toBeNull()
  await addModel(1, '模型1')
  await addModel(2, '模型3')
  await addModel(3, '模型4')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('每個分類至少要有一個模型')

  fireEvent.click(screen.getByRole('button', { name: '在第 4 個分類加入模型' }))
  const dialog = await screen.findByRole('dialog')
  expect(
    ((await within(dialog).findByRole('button', { name: '模型1（已選用）' })) as HTMLButtonElement)
      .disabled,
  ).toBe(true)
  fireEvent.click(within(dialog).getByRole('button', { name: '模型5' }))
  await addModel(1, '模型2')

  fireEvent.click(screen.getByRole('button', { name: '從第 1 個分類移除素材 2' }))
  await addModel(1, '模型2')

  addDialogue()
  routes['POST /api/students/1/configurations'] = { status: 201, body: arena() }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(await screen.findByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()
  expect(sent(calls, 'POST')[0].body).toEqual({
    game_type: 'sort_arena',
    name: '分類競技',
    opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
    ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
    settings: arena().settings,
  })
})

test('no more than twelve models in the four goals', async () => {
  start('/configurations/9', {
    'GET /api/configurations/9': {
      status: 200,
      body: arena({
        settings: {
          categories: [
            { name: '水果', material_ids: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
            { name: '文具', material_ids: [10] },
            { name: '家具', material_ids: [11] },
            { name: '玩具', material_ids: [12] },
          ],
        },
      }),
    },
  })
  expect(await screen.findByRole('heading', { name: '編輯分類競技場配置' })).toBeTruthy()
  const addToFirst = () =>
    screen.getByRole('button', { name: '在第 1 個分類加入模型' }) as HTMLButtonElement
  expect(addToFirst().disabled).toBe(true)
  expect(screen.getByText('球門與分類（4 個球門，模型 12 / 12 個）')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '從第 1 個分類移除素材 9' }))
  expect(addToFirst().disabled).toBe(false)
})

test('edits a SortArena configuration and saves it', async () => {
  const { routes, calls } = start('/configurations/9', {
    'GET /api/configurations/9': { status: 200, body: arena() },
  })
  fireEvent.change(await screen.findByLabelText('第 2 個分類的名稱'), {
    target: { value: '上學用品' },
  })
  fireEvent.click(screen.getByRole('button', { name: '從第 1 個分類移除素材 2' }))

  routes['PUT /api/configurations/9'] = { status: 200, body: arena({ revision: 2 }) }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(sent(calls, 'PUT')[0].body).toEqual({
    name: '分類競技',
    opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
    ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
    revision: 1,
    settings: {
      categories: [
        { name: '水果', material_ids: [1] },
        { name: '上學用品', material_ids: [3] },
        { name: '家具', material_ids: [4] },
        { name: '玩具', material_ids: [5] },
      ],
    },
  })
})

const SIX_MODELS = {
  status: 200,
  body: {
    items: [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: `模型${id}`, created_by: 'Teacher001' })),
    total: 6,
    page: 1,
    page_size: 50,
  },
}
const vacuum = (extra: object = {}) => ({
  id: 10,
  student_id: 1,
  game_type: 'pair_vacuum',
  name: '配對吸塵',
  revision: 1,
  opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
  ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
  settings: { pair_material_ids: [1, 2, 3], distractor_material_ids: [4, 5, 6] },
  ...extra,
})

async function addTo(group: string, model: string) {
  fireEvent.click(screen.getByRole('button', { name: `加入${group}模型` }))
  const dialog = await screen.findByRole('dialog', { name: '選擇模型素材' })
  fireEvent.click(await within(dialog).findByRole('button', { name: model }))
}

test('creates a PairVacuum configuration from pair and distractor models', async () => {
  const { routes, calls } = start('/students/1/configurations/new?game=pair_vacuum', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=model': SIX_MODELS,
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(),
  })
  expect(screen.getByRole('heading', { name: '新增配對吸塵配置' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('配置名稱'), { target: { value: '配對吸塵' } })

  for (const id of [1, 2]) await addTo('配對', `模型${id}`)
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('配對至少要 3 組')
  await addTo('配對', '模型3')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('干擾物至少要 3 個')

  fireEvent.click(screen.getByRole('button', { name: '加入干擾模型' }))
  const dialog = await screen.findByRole('dialog')
  expect(
    ((await within(dialog).findByRole('button', { name: '模型1（已選用）' })) as HTMLButtonElement)
      .disabled,
  ).toBe(true)
  fireEvent.click(within(dialog).getByRole('button', { name: '模型4' }))
  for (const id of [5, 6]) await addTo('干擾', `模型${id}`)
  expect(screen.getByText(/遊戲中會有 9 個物件/)).toBeTruthy()

  addDialogue()
  routes['POST /api/students/1/configurations'] = { status: 201, body: vacuum() }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(await screen.findByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()
  expect(sent(calls, 'POST')[0].body).toEqual({
    game_type: 'pair_vacuum',
    name: '配對吸塵',
    opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
    ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
    settings: vacuum().settings,
  })
})

test('edits a PairVacuum configuration: no more than nine of each', async () => {
  const { routes, calls } = start('/configurations/10', {
    'GET /api/configurations/10': {
      status: 200,
      body: vacuum({
        settings: {
          pair_material_ids: [1, 2, 3, 4, 5, 6, 7, 8, 9],
          distractor_material_ids: [10, 11, 12, 13],
        },
      }),
    },
  })
  expect(await screen.findByRole('heading', { name: '編輯配對吸塵配置' })).toBeTruthy()
  expect((screen.getByRole('button', { name: '加入配對模型' }) as HTMLButtonElement).disabled).toBe(
    true,
  )
  expect(screen.getByText(/遊戲中會有 22 個物件/)).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '移除配對素材 9' }))
  fireEvent.click(screen.getByRole('button', { name: '移除干擾素材 13' }))

  routes['PUT /api/configurations/10'] = { status: 200, body: vacuum({ revision: 2 }) }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(sent(calls, 'PUT')[0].body).toEqual({
    name: '配對吸塵',
    opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
    ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
    revision: 1,
    settings: {
      pair_material_ids: [1, 2, 3, 4, 5, 6, 7, 8],
      distractor_material_ids: [10, 11, 12],
    },
  })
})

const market = (settings: object = {}) => ({
  id: 11,
  student_id: 1,
  game_type: 'market_shopping',
  name: '買水果',
  revision: 1,
  opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
  ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
  settings: {
    mode: 'order_list',
    slots: [
      { slot_id: 'shelf-1', material_id: 1 },
      { slot_id: 'fruit_stand-1', material_id: 2 },
    ],
    prices: [],
    order_list: [2, 1],
    conditions: [],
    ...settings,
  },
})

async function put(slot: string, model: string) {
  fireEvent.click(screen.getByRole('button', { name: `${slot}：空的` }))
  const dialog = await screen.findByRole('dialog', { name: '選擇模型素材' })
  fireEvent.click(await within(dialog).findByRole('button', { name: model }))
}

const save = () => fireEvent.click(screen.getByRole('button', { name: '儲存' }))
const alertText = () => screen.getByRole('alert').textContent

test('creates a MarketShopping configuration with a list and conditions', async () => {
  const { routes, calls } = start('/students/1/configurations/new?game=market_shopping', {
    'GET /api/tags': TAGS,
    'GET /api/materials?page=1&type=model': SIX_MODELS,
    'GET /api/materials?page=1&type=model&tag_id=2': SIX_MODELS,
    'GET /api/students': STUDENTS,
    'GET /api/students/1/configurations': listOf(),
  })
  expect(screen.getByRole('heading', { name: '新增超市購物配置' })).toBeTruthy()
  expect(screen.getAllByRole('button', { name: /：空的$/ })).toHaveLength(39)
  fireEvent.change(screen.getByLabelText('配置名稱'), { target: { value: '買水果' } })
  save()
  expect(alertText()).toBe('超市裡至少要放一個商品')

  await put('普通貨架第 1 格', '模型1')
  fireEvent.click(screen.getByRole('button', { name: '水果陳列台第 1 格：空的' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('只顯示「水果類」')).toBeTruthy()
  fireEvent.click(await within(dialog).findByRole('button', { name: '模型2' }))
  await waitFor(() => expect(calls.at(-1)!.path).toBe('/api/materials?page=1&type=model&tag_id=2'))
  await put('普通貨架第 2 格', '模型1')
  expect(screen.queryByText('庫存')).toBeNull()

  save()
  expect(alertText()).toBe('購物清單至少要有一項')
  fireEvent.click(screen.getByRole('button', { name: '把素材 2 加入購物清單' }))
  const add = screen.getByRole('button', { name: '把素材 1 加入購物清單' }) as HTMLButtonElement
  for (let item = 2; item <= 20; item++) fireEvent.click(add)
  expect(add.disabled).toBe(true)
  for (let item = 20; item >= 3; item--)
    fireEvent.click(screen.getByRole('button', { name: `從購物清單移除第 ${item} 項（素材 1）` }))

  fireEvent.click(screen.getByRole('button', { name: '清單加條件' }))
  expect(screen.getByText('先買完清單，再滿足條件')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('素材 1 的價格'), { target: { value: '35' } })
  fireEvent.change(screen.getByLabelText('素材 2 的價格'), { target: { value: '20' } })
  save()
  expect(alertText()).toBe('至少要有一個條件')

  fireEvent.click(screen.getByRole('button', { name: '新增條件' }))
  fireEvent.change(screen.getByLabelText('第 1 個條件的數值'), { target: { value: '200' } })
  fireEvent.click(screen.getByRole('button', { name: '新增條件' }))
  const who = screen.getByRole('group', { name: '第 2 個條件的對象' })
  expect(within(who).getByRole('button', { pressed: true }).textContent).toBe('購物車總額')
  fireEvent.click(within(who).getByRole('button', { name: '某個分類的總額' }))
  expect(within(who).getByRole('button', { pressed: true }).textContent).toBe('某個分類的總額')
  fireEvent.change(screen.getByLabelText('第 2 個條件的數值'), { target: { value: '40' } })
  save()
  expect(alertText()).toBe('第 2 個條件還沒選分類')
  await choose('第 2 個條件的分類', '水果類')
  expect(screen.getByRole('button', { name: '第 2 個條件的分類：水果類' })).toBeTruthy()
  const how = screen.getByRole('group', { name: '第 2 個條件的比較' })
  expect(
    within(how)
      .getAllByRole('button')
      .map((button) => button.textContent),
  ).toEqual(['=', '≥', '≤'])
  fireEvent.click(within(how).getByRole('button', { name: '至少' }))
  expect(within(how).getByRole('button', { pressed: true }).textContent).toBe('≥')
  expect(
    within(screen.getByRole('group', { name: '第 1 個條件的對象' }))
      .getAllByRole('button')
      .map((button) => button.textContent),
  ).toEqual(['某個分類的總額', '購物車總額'])

  addDialogue()
  routes['POST /api/students/1/configurations'] = { status: 201, body: market() }
  save()
  expect(await screen.findByRole('heading', { name: '小明 的遊戲配置' })).toBeTruthy()
  expect(sent(calls, 'POST')[0].body).toEqual({
    game_type: 'market_shopping',
    name: '買水果',
    opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
    ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
    settings: {
      mode: 'order_list_budget',
      slots: [
        { slot_id: 'shelf-1', material_id: 1 },
        { slot_id: 'shelf-2', material_id: 1 },
        { slot_id: 'fruit_stand-1', material_id: 2 },
      ],
      prices: [
        { material_id: 1, price: 35 },
        { material_id: 2, price: 20 },
      ],
      order_list: [2, 1],
      conditions: [
        { type: 'total_amount', operator: 'lte', value: 200, tag_id: null },
        { type: 'category_subtotal', operator: 'gte', value: 40, tag_id: 2 },
      ],
    },
  })
})

test('says so when the categories for a condition cannot be loaded', async () => {
  start('/configurations/11', {
    'GET /api/tags': { status: 500, body: { code: 'internal_error', message: '伺服器發生錯誤' } },
    'GET /api/configurations/11': { status: 200, body: market({ mode: 'budget' }) },
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('分類載入失敗，請重新整理頁面後再試')
})

test('edits a MarketShopping configuration: a product taken off display leaves the list', async () => {
  const { routes, calls } = start('/configurations/11', {
    'GET /api/tags': TAGS,
    'GET /api/configurations/11': { status: 200, body: market() },
  })
  expect(await screen.findByRole('heading', { name: '編輯超市購物配置' })).toBeTruthy()
  expect(
    within(screen.getByRole('group', { name: '遊戲模式' })).getByRole('button', { pressed: true })
      .textContent,
  ).toBe('照清單買')
  expect(screen.getByRole('group', { name: '遊戲模式' })).toHaveAccessibleDescription(
    '依序買完購物清單',
  )
  expect(screen.queryByText('商品價格（新臺幣）')).toBeNull()
  expect(screen.queryByRole('button', { name: '新增條件' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '清空普通貨架第 1 格（素材 1）' }))
  expect(screen.getAllByRole('button', { name: /^從購物清單移除第 \d+ 項/ })).toHaveLength(1)

  routes['PUT /api/configurations/11'] = {
    status: 422,
    body: { code: 'validation_error', message: '沒有任何一種買法能滿足全部條件，學生無法過關' },
  }
  save()
  expect((await screen.findByRole('alert')).textContent).toBe(
    '沒有任何一種買法能滿足全部條件，學生無法過關',
  )
  expect(sent(calls, 'PUT')[0].body).toEqual({
    name: '買水果',
    opening_dialogue: [{ speaker: 'teacher', text: '開始' }],
    ending_dialogue: [{ speaker: 'teacher', text: '做得好' }],
    revision: 1,
    settings: {
      mode: 'order_list',
      slots: [{ slot_id: 'fruit_stand-1', material_id: 2 }],
      prices: [],
      order_list: [2],
      conditions: [],
    },
  })
})
