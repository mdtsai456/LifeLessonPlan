import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuthProvider } from './auth.tsx'
import { LibraryPage } from './library.tsx'
import { fakeServer, holdReply } from './test-server.ts'

beforeEach(() => {
  // jsdom has no layout, so it has nothing to scroll.
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// The real viewer needs WebGL, which the test environment does not have.
vi.mock('@google/model-viewer', () => ({}))

const TAGS = [
  { id: 1, name: '蔬菜類', is_system: true, created_by: null, material_count: 0 },
  { id: 2, name: '水果類', is_system: true, created_by: null, material_count: 2 },
  { id: 5, name: '文具', is_system: false, created_by: 'Teacher001', material_count: 0 },
]

const material = (id: number, name: string, extra: object = {}) => ({
  id,
  tag_id: 2,
  type: 'image',
  name,
  is_private: false,
  created_by: 'Teacher001',
  size_bytes: 204800,
  ...extra,
})

const pageOf = (items: object[], total = items.length, page = 1) => ({
  status: 200,
  body: { items, total, page, page_size: 50 },
})
const tagsOf = (...items: object[]) => ({ status: 200, body: { items } })
const REFUSED = (code: string, message: string) => ({ status: 409, body: { code, message } })

const generation = (id: number, tag_id: number, status: string) => ({
  id,
  tag_id,
  prompt: '紅蘋果',
  source_material_id: null,
  output: 'image',
  has_image: false,
  status,
  error: '',
  size_bytes: 0,
  triangles: 0,
  created_at: '2026-12-15T00:00:00Z',
})

function Address() {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <footer>
      <output>{location.pathname + location.search}</output>
      <button type="button" onClick={() => navigate(-1)}>
        上一頁
      </button>
    </footer>
  )
}

function start(
  at: string,
  generations: object[] = [],
  instead: Parameters<typeof fakeServer>[0] = {},
) {
  const routes: Parameters<typeof fakeServer>[0] = {
    'GET /api/auth/me': { status: 200, body: { username: 'Teacher001' } },
    'GET /api/tags': { status: 200, body: { items: TAGS } },
    'GET /api/generations': { status: 200, body: { items: generations } },
    'GET /api/materials?page=1': pageOf([]),
    'GET /api/materials?page=1&tag_id=1': pageOf([]),
    'GET /api/materials?page=1&tag_id=2': pageOf([]),
    'GET /api/materials?page=1&tag_id=5': pageOf([]),
    ...instead,
  }
  const calls = fakeServer(routes)
  render(
    <MemoryRouter initialEntries={['/', at]}>
      <AuthProvider>
        <Routes>
          <Route path="/materials-next" element={<LibraryPage />} />
          <Route path="*" element={<p>別的頁面</p>} />
        </Routes>
        <Address />
      </AuthProvider>
    </MemoryRouter>,
  )
  return { routes, calls }
}

// The page shows its notices in a status of its own, so the address is looked for in the footer.
const address = () => within(screen.getByRole('contentinfo')).getByRole('status').textContent
const page = () => within(screen.getByRole('main'))
const tabs = () =>
  within(screen.getByRole('navigation', { name: '素材庫功能' }))
    .getAllByRole('link')
    .map((link) => link.textContent)
const tagList = () => screen.getByRole('navigation', { name: '素材種類' })

test('every material has two tabs, and the tags are listed in the order the server gives', async () => {
  start('/materials-next')

  expect(await screen.findByRole('heading', { level: 2, name: '全部素材' })).toBeInTheDocument()
  expect(tabs()).toEqual(['瀏覽素材', '生成任務'])
  expect(
    within(tagList())
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual(['蔬菜類', '水果類', '文具'])
  expect(screen.getByRole('link', { name: '素材庫' })).toHaveAttribute('aria-current', 'page')
  expect(within(tagList()).queryByRole('link', { current: 'page' })).toBeNull()

  // Its tasks are one tab away from where the link leads, so they are not that page.
  fireEvent.click(screen.getByRole('link', { name: '生成任務' }))
  expect(screen.getByRole('link', { name: '素材庫' })).toHaveAttribute('aria-current', 'true')
})

test('a tag has five tabs and is marked in the sidebar', async () => {
  start('/materials-next?tag=2&tab=upload')

  expect(await screen.findByRole('heading', { level: 2, name: '水果類' })).toBeInTheDocument()
  expect(tabs()).toEqual(['瀏覽素材', '上傳圖片', '生成圖片', '生成模型', '生成任務'])
  expect(within(tagList()).getByRole('link', { current: 'page' })).toHaveTextContent('水果類')
  expect(screen.getByRole('link', { name: '素材庫' })).not.toHaveAttribute('aria-current')
  expect(screen.getByRole('link', { name: '上傳圖片' })).toHaveAttribute('aria-current', 'page')
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual(
    expect.arrayContaining([
      within(tagList()).getByRole('link', { name: '水果類' }),
      screen.getByRole('link', { name: '上傳圖片' }),
    ]),
  )
})

test('choosing a tag and a tab moves the address, and going back returns to each', async () => {
  start('/materials-next')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })

  fireEvent.click(within(tagList()).getByRole('link', { name: '文具' }))
  expect(address()).toBe('/materials-next?tag=5')
  fireEvent.click(screen.getByRole('link', { name: '生成模型' }))
  expect(address()).toBe('/materials-next?tag=5&tab=model')
  expect(screen.getByRole('heading', { level: 2, name: '文具' })).toBeInTheDocument()

  // Another tag opens on its materials, whichever tab was open.
  fireEvent.click(within(tagList()).getByRole('link', { name: '水果類' }))
  expect(address()).toBe('/materials-next?tag=2')

  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/materials-next?tag=5&tab=model')
  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/materials-next?tag=5')
  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/materials-next')
  expect(screen.getByRole('heading', { level: 2, name: '全部素材' })).toBeInTheDocument()
})

test('an address that names nothing real is put right without a message or a new history entry', async () => {
  start('/materials-next?tag=99&tab=upload')

  expect(await screen.findByRole('heading', { level: 2, name: '全部素材' })).toBeInTheDocument()
  await waitFor(() => expect(address()).toBe('/materials-next'))
  expect(screen.queryByRole('alert')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/')
})

test('an address written another way is rewritten the one way', async () => {
  start('/materials-next?tab=tasks&x=1&tag=2')

  expect(await screen.findByRole('heading', { level: 2, name: '水果類' })).toBeInTheDocument()
  await waitFor(() => expect(address()).toBe('/materials-next?tag=2&tab=tasks'))
})

test('the sidebar shows what waits in each tag, and the tab counts every task in view', async () => {
  start('/materials-next?tag=2', [
    generation(1, 2, 'ready'),
    generation(2, 2, 'failed'),
    generation(3, 2, 'running'),
    generation(4, 5, 'running'),
  ])

  const fruit = await screen.findByRole('link', { name: '水果類的生成任務，2 筆待處理' })
  expect(fruit).toHaveTextContent('2')
  expect(fruit).toHaveAttribute('href', '/materials-next?tag=2&tab=tasks')
  const stationery = screen.getByRole('link', { name: '文具的生成任務，1 筆生成中' })
  expect(stationery).toHaveTextContent('')
  expect(screen.getByRole('link', { name: '全部素材的生成任務，2 筆待處理' })).toHaveAttribute(
    'href',
    '/materials-next?tab=tasks',
  )
  expect(screen.queryByRole('link', { name: /蔬菜類的生成任務/ })).toBeNull()
  expect(tabs()).toContain('生成任務3')

  fireEvent.click(stationery)
  expect(address()).toBe('/materials-next?tag=5&tab=tasks')
  expect(tabs()).toContain('生成任務1')

  fireEvent.click(screen.getByRole('link', { name: '素材庫' }))
  expect(tabs()).toEqual(['瀏覽素材', '生成任務4'])
})

test('with no tasks there is no badge and no number', async () => {
  start('/materials-next?tag=2')

  await screen.findByRole('heading', { level: 2, name: '水果類' })
  expect(screen.queryByRole('link', { name: /的生成任務/ })).toBeNull()
  expect(tabs()).toContain('生成任務')
})

test('tasks are asked for again every five seconds, only while one is running', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { routes, calls } = start('/materials-next', [generation(1, 2, 'running')])
  const asked = () => calls.filter((call) => call.path === '/api/generations').length
  await screen.findByRole('link', { name: '水果類的生成任務，1 筆生成中' })
  expect(asked()).toBe(1)

  routes['GET /api/generations'] = { status: 200, body: { items: [generation(1, 2, 'ready')] } }
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(
    await screen.findByRole('link', { name: '水果類的生成任務，1 筆待處理' }),
  ).toBeInTheDocument()
  expect(asked()).toBe(2)

  await act(() => vi.advanceTimersByTimeAsync(15000))
  expect(asked()).toBe(2)
})

test('tasks that would not load are asked for again, and what was shown stays meanwhile', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { routes } = start('/materials-next', [generation(1, 2, 'running')])
  await screen.findByRole('link', { name: '水果類的生成任務，1 筆生成中' })

  routes['GET /api/generations'] = {
    status: 500,
    body: { code: 'internal', message: '任務讀不到' },
  }
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(await screen.findByRole('alert')).toHaveTextContent('任務讀不到')
  expect(screen.getByRole('link', { name: '水果類的生成任務，1 筆生成中' })).toBeInTheDocument()

  routes['GET /api/generations'] = { status: 200, body: { items: [] } }
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('link', { name: /的生成任務/ })).toBeNull()
})

test('leaving the library stops the asking', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { calls } = start('/materials-next', [generation(1, 2, 'running')])
  await screen.findByRole('link', { name: '水果類的生成任務，1 筆生成中' })

  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  await screen.findByText('別的頁面')
  await act(() => vi.advanceTimersByTimeAsync(15000))
  expect(calls.filter((call) => call.path === '/api/generations')).toHaveLength(1)
})

test('when the tags cannot be loaded, the error is shown in place of the library', async () => {
  start('/materials-next?tag=2', [], {
    'GET /api/tags': { status: 500, body: { code: 'internal', message: '伺服器發生錯誤' } },
  })

  expect(await screen.findByRole('alert')).toHaveTextContent('伺服器發生錯誤')
  expect(screen.queryByRole('navigation', { name: '素材種類' })).toBeNull()
  expect(address()).toBe('/materials-next?tag=2')
})

test('when the tasks cannot be loaded the tags still work, and the page says so', async () => {
  start('/materials-next?tag=2', [], {
    'GET /api/generations': { status: 500, body: { code: 'internal', message: '任務讀不到' } },
  })

  expect(await screen.findByRole('alert')).toHaveTextContent('任務讀不到')
  expect(screen.getByRole('heading', { level: 2, name: '水果類' })).toBeInTheDocument()
  expect(tabs()).toContain('生成任務')
})

test('on a narrow screen the tags fold away, and choosing one folds them again', async () => {
  start('/materials-next?tag=2')
  await screen.findByRole('heading', { level: 2, name: '水果類' })

  const toggle = screen.getByRole('button', { name: /選擇種類/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(toggle).toHaveTextContent('水果類')

  fireEvent.click(toggle)
  expect(screen.getByRole('button', { name: /收合種類/ })).toHaveAttribute('aria-expanded', 'true')

  fireEvent.click(within(tagList()).getByRole('link', { name: '文具' }))
  expect(screen.getByRole('button', { name: /選擇種類/ })).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByRole('button', { name: /選擇種類/ })).toHaveTextContent('文具')
  expect(screen.getByRole('button', { name: /選擇種類/ })).toHaveFocus()
})

test('folded, the tags still show what waits in the one that is open', async () => {
  start('/materials-next?tag=2', [generation(1, 2, 'ready'), generation(2, 5, 'ready')])
  await screen.findByRole('link', { name: '水果類的生成任務，1 筆待處理' })

  expect(screen.getByRole('button', { name: /選擇種類/ })).toHaveTextContent('選擇種類水果類1')
})

// ---- Tags in the sidebar

const OTHERS = {
  id: 7,
  name: '別人的',
  is_system: false,
  created_by: 'Teacher002',
  material_count: 0,
}
const sent = (calls: { method: string; path: string }[]) =>
  calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`)

test('only the tags a teacher made have a button for more', async () => {
  start('/materials-next', [], { 'GET /api/tags': tagsOf(...TAGS, OTHERS) })
  await screen.findByRole('heading', { level: 2, name: '全部素材' })

  expect(
    within(tagList())
      .getAllByRole('button', { name: /的更多操作$/ })
      .map((button) => button.getAttribute('aria-label')),
  ).toEqual(['文具的更多操作'])
})

test('a new tag is added in the sidebar, and the page goes to it', async () => {
  const { routes, calls } = start('/materials-next?tag=2')
  await screen.findByRole('heading', { level: 2, name: '水果類' })

  fireEvent.click(screen.getByRole('button', { name: '新增種類' }))
  const name = screen.getByRole('textbox', { name: '種類名稱' })
  expect(name).toHaveFocus()
  fireEvent.change(name, { target: { value: '  玩具 ' } })
  const added = {
    id: 9,
    name: '玩具',
    is_system: false,
    created_by: 'Teacher001',
    material_count: 0,
  }
  routes['POST /api/tags'] = { status: 201, body: added }
  routes['GET /api/tags'] = tagsOf(...TAGS, added)
  routes['GET /api/materials?page=1&tag_id=9'] = pageOf([])
  fireEvent.click(screen.getByRole('button', { name: '新增' }))

  expect(await screen.findByRole('heading', { level: 2, name: '玩具' })).toBeInTheDocument()
  expect(address()).toBe('/materials-next?tag=9')
  const post = calls.find((call) => call.method === 'POST')!
  expect(post.body).toEqual({ name: '玩具' })
  expect(post.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
  expect(page().getByRole('status')).toHaveTextContent('已新增種類「玩具」')
  expect(screen.queryByRole('textbox', { name: '種類名稱' })).toBeNull()
  expect(within(tagList()).getByRole('link', { current: 'page' })).toHaveTextContent('玩具')
})

test('a name that is empty or too long is turned down beside the tags without being sent', async () => {
  const { calls } = start('/materials-next')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })
  fireEvent.click(screen.getByRole('button', { name: '新增種類' }))

  for (const value of ['   ', '字'.repeat(51)]) {
    fireEvent.change(screen.getByRole('textbox', { name: '種類名稱' }), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: '新增' }))
    expect(within(tagList()).getByRole('alert')).toHaveTextContent('請填寫 1 至 50 個字的名稱。')
  }
  expect(sent(calls)).toEqual([])

  // Closing it takes the message with it: it was about what was typed there.
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  fireEvent.click(screen.getByRole('button', { name: '新增種類' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('textbox', { name: '種類名稱' })).toHaveValue('')
})

test('a name that is taken is refused beside the tags, and what was typed stays', async () => {
  const { routes } = start('/materials-next')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })
  fireEvent.click(screen.getByRole('button', { name: '新增種類' }))
  fireEvent.change(screen.getByRole('textbox', { name: '種類名稱' }), {
    target: { value: '文具' },
  })
  routes['POST /api/tags'] = REFUSED('tag_name_taken', '已經有名為「文具」的種類')
  fireEvent.click(screen.getByRole('button', { name: '新增' }))

  expect(await within(tagList()).findByRole('alert')).toHaveTextContent('已經有名為「文具」的種類')
  expect(page().queryByRole('alert')).toBeNull()
  expect(screen.getByRole('textbox', { name: '種類名稱' })).toHaveValue('文具')
  expect(address()).toBe('/materials-next')
})

test('a tag is renamed in the sidebar', async () => {
  const { routes, calls } = start('/materials-next?tag=5')
  await screen.findByRole('heading', { level: 2, name: '文具' })

  const more = screen.getByRole('button', { name: '文具的更多操作' })
  fireEvent.click(more)
  expect(more).toHaveAttribute('aria-expanded', 'true')
  fireEvent.click(screen.getByRole('button', { name: '重新命名' }))
  expect(screen.getByRole('textbox', { name: '種類名稱' })).toHaveValue('文具')
  expect(screen.getByText('所有老師都會看到新名稱。')).toBeInTheDocument()

  // Saving the name it already has asks the server for nothing.
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(sent(calls)).toEqual([])
  expect(screen.queryByRole('textbox', { name: '種類名稱' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '重新命名' }))
  fireEvent.change(screen.getByRole('textbox', { name: '種類名稱' }), {
    target: { value: ' 文具類 ' },
  })
  routes['PATCH /api/tags/5'] = { status: 200, body: { ...TAGS[2], name: '文具類' } }
  routes['GET /api/tags'] = tagsOf(TAGS[0], TAGS[1], { ...TAGS[2], name: '文具類' })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))

  expect(await screen.findByRole('heading', { level: 2, name: '文具類' })).toBeInTheDocument()
  expect(calls.find((call) => call.method === 'PATCH')!.body).toEqual({ name: '文具類' })
  expect(page().getByRole('status')).toHaveTextContent('已將「文具」改名為「文具類」')
  expect(address()).toBe('/materials-next?tag=5')
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '文具類的更多操作' })).toHaveFocus(),
  )
})

test('Escape closes what is open in the sidebar and gives the keyboard back', async () => {
  start('/materials-next')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })

  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '重新命名' }))
  fireEvent.keyDown(screen.getByRole('textbox', { name: '種類名稱' }), { key: 'Escape' })
  expect(screen.queryByRole('textbox', { name: '種類名稱' })).toBeNull()
  expect(screen.getByRole('button', { name: '文具的更多操作' })).toHaveFocus()

  fireEvent.click(screen.getByRole('button', { name: '新增種類' }))
  fireEvent.keyDown(screen.getByRole('textbox', { name: '種類名稱' }), { key: 'Escape' })
  expect(screen.getByRole('button', { name: '新增種類' })).toHaveFocus()
})

test('an empty tag is deleted after a confirmation in the sidebar, and its page is left', async () => {
  const { routes, calls } = start('/materials-next?tag=5&tab=upload')
  await screen.findByRole('heading', { level: 2, name: '文具' })

  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '刪除種類' }))
  expect(screen.getByText('確定刪除「文具」嗎？')).toBeInTheDocument()
  expect(sent(calls)).toEqual([])

  routes['DELETE /api/tags/5'] = { status: 204 }
  routes['GET /api/tags'] = tagsOf(TAGS[0], TAGS[1])
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

  expect(await screen.findByRole('heading', { level: 2, name: '全部素材' })).toBeInTheDocument()
  expect(sent(calls)).toEqual(['DELETE /api/tags/5'])
  await waitFor(() => expect(address()).toBe('/materials-next'))
  expect(page().getByRole('status')).toHaveTextContent('已刪除種類「文具」')
  // The tag took its button with it, so the keyboard goes to the one that is always there.
  await waitFor(() => expect(screen.getByRole('button', { name: '新增種類' })).toHaveFocus())
})

test('a tag that still holds something says why it cannot be deleted, and asks nothing', async () => {
  const full = { ...TAGS[2], id: 6, name: '玩具', material_count: 3 }
  const { calls } = start('/materials-next', [generation(1, 5, 'running')], {
    'GET /api/tags': tagsOf(...TAGS, full),
  })
  await screen.findByRole('heading', { level: 2, name: '全部素材' })

  fireEvent.click(screen.getByRole('button', { name: '玩具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '刪除種類' }))
  expect(screen.getByText('種類內還有 3 個素材，無法刪除。')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '確認刪除' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))

  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '刪除種類' }))
  expect(await screen.findByText('還有生成任務，請先完成或取消。')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '確認刪除' })).toBeNull()
  expect(sent(calls)).toEqual([])
})

test('when the server will not delete a tag after all, its reason is shown where it was asked', async () => {
  const { routes } = start('/materials-next')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })
  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '刪除種類' }))
  routes['DELETE /api/tags/5'] = REFUSED('tag_not_empty', '這個種類底下還有 1 個素材，不能刪除')
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

  expect(await within(tagList()).findByRole('alert')).toHaveTextContent(
    '這個種類底下還有 1 個素材，不能刪除',
  )
  expect(screen.getByText('確定刪除「文具」嗎？')).toBeInTheDocument()
})

// ---- Browsing

const APPLE = material(1, '紅蘋果')
const MILK = material(2, '盒裝鮮乳', { type: 'model', created_by: 'Teacher002', tag_id: 1 })
const CARROT = material(3, '胡蘿蔔', { is_private: true, tag_id: 1 })
const card = (name: RegExp) => page().getByRole('button', { name })
const details = (name: string) => screen.getByRole('region', { name: `${name}的素材詳情` })

test('every material shows its tag on the card, and a tag does not repeat its own', async () => {
  start('/materials-next', [], { 'GET /api/materials?page=1': pageOf([APPLE, MILK, CARROT]) })

  expect(await screen.findByText('共 3 個素材')).toBeInTheDocument()
  expect(card(/紅蘋果/)).toHaveTextContent('圖片紅蘋果水果類 · 我建立的')
  expect(card(/盒裝鮮乳/)).toHaveTextContent('3D 模型盒裝鮮乳蔬菜類 · Teacher002')
  expect(card(/胡蘿蔔/)).toHaveTextContent('圖片僅自己胡蘿蔔蔬菜類 · 我建立的')
  expect(card(/紅蘋果/).querySelector('img')).toHaveAttribute('src', '/api/materials/1/thumbnail')
  expect(screen.getByRole('searchbox', { name: '搜尋素材名稱' })).toBeInTheDocument()
})

test('inside a tag the card leaves the tag out', async () => {
  start('/materials-next?tag=2', [], {
    'GET /api/materials?page=1&tag_id=2': pageOf([APPLE]),
  })

  await screen.findByText('共 1 個素材')
  expect(card(/紅蘋果/)).toHaveTextContent('圖片紅蘋果我建立的')
  expect(screen.getByRole('searchbox', { name: '搜尋此種類的素材' })).toBeInTheDocument()
})

test('searching waits for the typing to stop, and the filters ask the server', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { routes, calls } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE, MILK]),
  })
  const asked = () =>
    calls.filter((call) => call.path.startsWith('/api/materials')).map((call) => call.path)
  await screen.findByText('共 2 個素材')

  routes['GET /api/materials?page=1&q=%E8%98%8B'] = pageOf([APPLE])
  const search = screen.getByRole('searchbox', { name: '搜尋素材名稱' })
  fireEvent.change(search, { target: { value: '蘋' } })
  await act(() => vi.advanceTimersByTimeAsync(250))
  expect(asked()).toEqual(['/api/materials?page=1'])
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(await screen.findByText('共 1 個素材')).toBeInTheDocument()

  routes['GET /api/materials?page=1&type=model&q=%E8%98%8B'] = pageOf([])
  fireEvent.click(screen.getByRole('button', { name: '3D 模型' }))
  expect(screen.getByRole('button', { name: '3D 模型' })).toHaveAttribute('aria-pressed', 'true')
  expect(await screen.findByText('沒有符合的素材')).toBeInTheDocument()

  routes['GET /api/materials?page=1&type=model&q=%E8%98%8B&mine=true'] = pageOf([])
  fireEvent.click(screen.getByRole('checkbox', { name: '只看我建立的' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(asked().at(-1)).toBe('/api/materials?page=1&type=model&q=%E8%98%8B&mine=true')

  fireEvent.click(screen.getByRole('button', { name: '清除篩選' }))
  expect(await screen.findByText('共 2 個素材')).toBeInTheDocument()
  expect(search).toHaveValue('')
  expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('checkbox', { name: '只看我建立的' })).not.toBeChecked()
})

test('a tag with nothing in it points to uploading, and every material just says so', async () => {
  start('/materials-next?tag=2')
  expect(await screen.findByText('這個種類還沒有素材')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '上傳第一張圖片' })).toHaveAttribute(
    'href',
    '/materials-next?tag=2&tab=upload',
  )

  fireEvent.click(screen.getByRole('link', { name: '素材庫' }))
  expect(await screen.findByText('還沒有素材')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '上傳第一張圖片' })).toBeNull()
})

test('the materials come a page at a time', async () => {
  const { routes } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE], 120),
  })
  await screen.findByText('共 120 個素材')
  expect(screen.getByText('第 1 / 3 頁')).toBeInTheDocument()
  expect(page().getByRole('button', { name: '上一頁' })).toBeDisabled()

  routes['GET /api/materials?page=2'] = pageOf([MILK], 120, 2)
  fireEvent.click(page().getByRole('button', { name: '下一頁' }))
  expect(await screen.findByText('第 2 / 3 頁')).toBeInTheDocument()
  expect(card(/盒裝鮮乳/)).toBeInTheDocument()
  expect(page().getByRole('button', { name: '上一頁' })).toBeEnabled()
})

test('when the last page empties, the page before it is shown', async () => {
  const { routes } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE], 51),
  })
  await screen.findByText('第 1 / 2 頁')
  routes['GET /api/materials?page=2'] = pageOf([CARROT], 51, 2)
  fireEvent.click(page().getByRole('button', { name: '下一頁' }))
  await screen.findByText('第 2 / 2 頁')

  fireEvent.click(card(/胡蘿蔔/))
  fireEvent.click(within(details('胡蘿蔔')).getByRole('button', { name: '刪除' }))
  routes['DELETE /api/materials/3'] = { status: 204 }
  routes['GET /api/materials?page=2'] = pageOf([], 50, 2)
  routes['GET /api/materials?page=1'] = pageOf([APPLE], 50)
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

  expect(await screen.findByText('第 1 / 1 頁')).toBeInTheDocument()
  expect(card(/紅蘋果/)).toBeInTheDocument()
})

test('a material opens under its card, one at a time, and closes again', async () => {
  start('/materials-next', [], { 'GET /api/materials?page=1': pageOf([APPLE, MILK]) })
  await screen.findByText('共 2 個素材')

  fireEvent.click(card(/紅蘋果/))
  expect(card(/紅蘋果/)).toHaveAttribute('aria-expanded', 'true')
  expect(within(details('紅蘋果')).getByRole('img', { name: '紅蘋果' })).toHaveAttribute(
    'src',
    '/api/materials/1/file',
  )
  // It follows its card in the list, which is what puts it under that card's row.
  expect(card(/紅蘋果/).closest('li')!.nextElementSibling).toContainElement(details('紅蘋果'))

  fireEvent.click(card(/盒裝鮮乳/))
  expect(screen.getAllByRole('region')).toHaveLength(1)
  expect(details('盒裝鮮乳').querySelector('model-viewer')).toHaveAttribute(
    'src',
    '/api/materials/2/file',
  )

  fireEvent.click(card(/盒裝鮮乳/))
  expect(screen.queryByRole('region')).toBeNull()

  fireEvent.click(card(/紅蘋果/))
  fireEvent.keyDown(details('紅蘋果'), { key: 'Escape' })
  expect(screen.queryByRole('region')).toBeNull()
  expect(card(/紅蘋果/)).toHaveFocus()
})

test('changing what is listed closes the material that was open', async () => {
  const { routes } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/紅蘋果/))

  routes['GET /api/materials?page=1&type=image'] = pageOf([APPLE])
  fireEvent.click(screen.getByRole('button', { name: '圖片' }))
  expect(screen.queryByRole('region')).toBeNull()
})

test('a picture can be looked at larger, and leads to generating from it', async () => {
  start('/materials-next', [], { 'GET /api/materials?page=1': pageOf([APPLE]) })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/紅蘋果/))
  const open = within(details('紅蘋果'))
  const zoom = () => open.getByRole('img', { name: '紅蘋果' }).parentElement

  expect(open.getByRole('button', { name: '縮小圖片' })).toBeDisabled()
  fireEvent.click(open.getByRole('button', { name: '放大圖片' }))
  fireEvent.click(open.getByRole('button', { name: '放大圖片' }))
  expect(open.getByRole('button', { name: '放大圖片' })).toBeDisabled()
  expect(zoom()).toHaveAttribute('data-zoom', '2')
  fireEvent.click(open.getByRole('button', { name: '縮小圖片' }))
  expect(zoom()).toHaveAttribute('data-zoom', '1')

  // From every material, what is generated goes into the picture's own tag.
  expect(open.getByRole('link', { name: '用這張圖生成圖片' })).toHaveAttribute(
    'href',
    '/materials-next?tag=2&tab=image',
  )
  expect(open.getByRole('link', { name: '用這張圖生成模型' })).toHaveAttribute(
    'href',
    '/materials-next?tag=2&tab=model',
  )
  expect(open.getByText('200 KB')).toBeInTheDocument()
})

test('a model has nothing to generate from, and what belongs to someone else cannot be changed', async () => {
  start('/materials-next', [], { 'GET /api/materials?page=1': pageOf([MILK]) })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/盒裝鮮乳/))
  const open = within(details('盒裝鮮乳'))

  expect(open.queryByRole('link')).toBeNull()
  expect(open.queryByRole('button')).toBeNull()
  expect(open.getByText('只有建立者可以修改或刪除這個素材')).toBeInTheDocument()
  expect(open.getByText('Teacher002')).toBeInTheDocument()
})

test('the creator renames a material where it is open', async () => {
  const { routes, calls } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/紅蘋果/))

  fireEvent.click(within(details('紅蘋果')).getByRole('button', { name: '重新命名' }))
  const name = screen.getByRole('textbox', { name: '素材名稱' })
  expect(name).toHaveValue('紅蘋果')
  fireEvent.change(name, { target: { value: ' 青蘋果 ' } })
  routes['PATCH /api/materials/1'] = { status: 200, body: { ...APPLE, name: '青蘋果' } }
  routes['GET /api/materials?page=1'] = pageOf([{ ...APPLE, name: '青蘋果' }])
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))

  expect(await screen.findByRole('region', { name: '青蘋果的素材詳情' })).toBeInTheDocument()
  expect(calls.find((call) => call.method === 'PATCH')!.body).toEqual({ name: '青蘋果' })
  expect(page().getByRole('status')).toHaveTextContent('已將「紅蘋果」改名為「青蘋果」')
  expect(screen.queryByRole('textbox', { name: '素材名稱' })).toBeNull()
})

test('a private material is shared only after the page has said it cannot be undone', async () => {
  const { routes, calls } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([CARROT]),
  })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/胡蘿蔔/))

  fireEvent.click(within(details('胡蘿蔔')).getByRole('button', { name: '改為共用' }))
  expect(
    screen.getByText('改為共用後，所有老師都能使用這個素材，之後無法再改回私人。'),
  ).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(sent(calls)).toEqual([])

  fireEvent.click(within(details('胡蘿蔔')).getByRole('button', { name: '改為共用' }))
  routes['PATCH /api/materials/3'] = { status: 200, body: { ...CARROT, is_private: false } }
  routes['GET /api/materials?page=1'] = pageOf([{ ...CARROT, is_private: false }])
  fireEvent.click(screen.getByRole('button', { name: '確認共用' }))

  expect(await screen.findByText('「胡蘿蔔」已改為共用')).toBeInTheDocument()
  expect(calls.find((call) => call.method === 'PATCH')!.body).toEqual({ is_private: false })
  expect(await within(details('胡蘿蔔')).findByText('所有老師共用')).toBeInTheDocument()
  expect(within(details('胡蘿蔔')).queryByRole('button', { name: '改為共用' })).toBeNull()
})

test('a material is deleted after a confirmation, and the tags are counted again', async () => {
  const { routes, calls } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE, CARROT]),
  })
  await screen.findByText('共 2 個素材')
  fireEvent.click(card(/紅蘋果/))

  fireEvent.click(within(details('紅蘋果')).getByRole('button', { name: '刪除' }))
  expect(screen.getByText('確定刪除「紅蘋果」嗎？刪除後無法復原。')).toBeInTheDocument()
  expect(sent(calls)).toEqual([])
  routes['DELETE /api/materials/1'] = { status: 204 }
  routes['GET /api/materials?page=1'] = pageOf([CARROT])
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

  expect(await screen.findByText('已刪除「紅蘋果」')).toBeInTheDocument()
  expect(await screen.findByText('共 1 個素材')).toBeInTheDocument()
  expect(screen.queryByRole('region')).toBeNull()
  expect(calls.filter((call) => call.path === '/api/tags')).toHaveLength(2)
})

test('when a material cannot be deleted the reason is shown over the page, and it stays open', async () => {
  const { routes } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/紅蘋果/))
  fireEvent.click(within(details('紅蘋果')).getByRole('button', { name: '刪除' }))
  routes['DELETE /api/materials/1'] = REFUSED(
    'material_in_use',
    '還有 2 份配置使用這個素材，不能刪除',
  )
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

  expect(await page().findByRole('alert')).toHaveTextContent('還有 2 份配置使用這個素材，不能刪除')
  expect(within(tagList()).queryByRole('alert')).toBeNull()
  expect(screen.getByRole('button', { name: '確認刪除' })).toBeEnabled()
})

test('an answer that arrives after the teacher has moved on is not shown', async () => {
  const { routes } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE, MILK]),
  })
  await screen.findByText('共 2 個素材')

  routes['GET /api/materials?page=1&type=image'] = pageOf([APPLE])
  routes['GET /api/materials?page=1&type=model'] = pageOf([MILK])
  const release = holdReply('/api/materials?page=1&type=image')
  fireEvent.click(screen.getByRole('button', { name: '圖片' }))
  fireEvent.click(screen.getByRole('button', { name: '3D 模型' }))
  expect(await screen.findByText('共 1 個素材')).toBeInTheDocument()
  await act(release)

  expect(card(/盒裝鮮乳/)).toBeInTheDocument()
  expect(page().queryByRole('button', { name: /紅蘋果/ })).toBeNull()
})

test('when the materials cannot be read the page says so', async () => {
  start('/materials-next', [], {
    'GET /api/materials?page=1': {
      status: 500,
      body: { code: 'internal', message: '系統發生錯誤' },
    },
  })

  expect(await page().findByRole('alert')).toHaveTextContent('系統發生錯誤')
  expect(screen.queryByText('載入中…')).toBeNull()
})

test('the library asks with nothing native: no select, no dialog, no browser prompt', async () => {
  const confirm = vi.spyOn(window, 'confirm')
  const prompt = vi.spyOn(window, 'prompt')
  const { routes } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/紅蘋果/))
  fireEvent.click(within(details('紅蘋果')).getByRole('button', { name: '刪除' }))
  routes['DELETE /api/materials/1'] = { status: 204 }
  routes['GET /api/materials?page=1'] = pageOf([])
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))
  await screen.findByText('已刪除「紅蘋果」')
  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '刪除種類' }))

  expect(document.querySelector('select, dialog, [role="dialog"], [aria-modal]')).toBeNull()
  expect(confirm).not.toHaveBeenCalled()
  expect(prompt).not.toHaveBeenCalled()
})

// ---- What the review of this page found

test('pressing the previous page twice before the first answer never asks for a page before the first', async () => {
  const { routes, calls } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE], 120),
  })
  await screen.findByText('第 1 / 3 頁')
  routes['GET /api/materials?page=2'] = pageOf([MILK], 120, 2)
  fireEvent.click(page().getByRole('button', { name: '下一頁' }))
  await screen.findByText('第 2 / 3 頁')

  const release = holdReply('/api/materials?page=1')
  fireEvent.click(page().getByRole('button', { name: '上一頁' }))
  fireEvent.click(page().getByRole('button', { name: '上一頁' }))
  await act(release)

  expect(await screen.findByText('第 1 / 3 頁')).toBeInTheDocument()
  expect(calls.map((call) => call.path).filter((path) => path.includes('page=0'))).toEqual([])
  expect(page().queryByRole('alert')).toBeNull()
})

test('typing again restarts the wait, so only what was last typed is searched for', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { routes, calls } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE, MILK]),
  })
  await screen.findByText('共 2 個素材')
  fireEvent.click(card(/紅蘋果/))

  routes['GET /api/materials?page=1&q=%E8%98%8B%E6%9E%9C'] = pageOf([APPLE])
  const search = screen.getByRole('searchbox', { name: '搜尋素材名稱' })
  fireEvent.change(search, { target: { value: '蘋' } })
  await act(() => vi.advanceTimersByTimeAsync(200))
  fireEvent.change(search, { target: { value: '蘋果' } })
  await act(() => vi.advanceTimersByTimeAsync(200))
  expect(calls.filter((call) => call.path.includes('q='))).toEqual([])
  await act(() => vi.advanceTimersByTimeAsync(150))

  expect(await screen.findByText('共 1 個素材')).toBeInTheDocument()
  expect(calls.filter((call) => call.path.includes('q=')).map((call) => call.path)).toEqual([
    '/api/materials?page=1&q=%E8%98%8B%E6%9E%9C',
  ])
  // Searching lists other cards, so what was open closed.
  expect(screen.queryByRole('region')).toBeNull()
})

test('the keyboard stays in the details through each step, and Escape leaves one step at a time', async () => {
  start('/materials-next', [], { 'GET /api/materials?page=1': pageOf([CARROT]) })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/胡蘿蔔/))
  const open = within(details('胡蘿蔔'))

  fireEvent.click(open.getByRole('button', { name: '刪除' }))
  expect(details('胡蘿蔔')).toHaveFocus()
  fireEvent.keyDown(details('胡蘿蔔'), { key: 'Escape' })
  expect(screen.queryByText('確定刪除「胡蘿蔔」嗎？刪除後無法復原。')).toBeNull()
  expect(details('胡蘿蔔')).toHaveFocus()

  fireEvent.click(open.getByRole('button', { name: '重新命名' }))
  const name = screen.getByRole('textbox', { name: '素材名稱' })
  expect(name).toHaveFocus()
  fireEvent.change(name, { target: { value: '白蘿蔔' } })
  fireEvent.keyDown(name, { key: 'Escape' })
  expect(screen.queryByRole('textbox', { name: '素材名稱' })).toBeNull()
  expect(details('胡蘿蔔')).toHaveFocus()

  fireEvent.keyDown(details('胡蘿蔔'), { key: 'Escape' })
  expect(screen.queryByRole('region')).toBeNull()
  expect(card(/胡蘿蔔/)).toHaveFocus()
})

test('after a material is deleted the keyboard goes to the search box', async () => {
  const { routes } = start('/materials-next', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await screen.findByText('共 1 個素材')
  fireEvent.click(card(/紅蘋果/))
  fireEvent.click(within(details('紅蘋果')).getByRole('button', { name: '刪除' }))
  routes['DELETE /api/materials/1'] = { status: 204 }
  routes['GET /api/materials?page=1'] = pageOf([])
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

  await screen.findByText('已刪除「紅蘋果」')
  await waitFor(() => expect(screen.getByRole('searchbox', { name: '搜尋素材名稱' })).toHaveFocus())
})

test('the confirmation for deleting a tag takes the keyboard, so Escape closes it', async () => {
  start('/materials-next')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })
  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '刪除種類' }))

  const cancel = screen.getByRole('button', { name: '取消' })
  expect(cancel).toHaveFocus()
  fireEvent.keyDown(cancel, { key: 'Escape' })
  expect(screen.queryByText('確定刪除「文具」嗎？')).toBeNull()
  expect(screen.getByRole('button', { name: '文具的更多操作' })).toHaveFocus()
})

test('a rename that is still on its way cannot be closed, so its refusal is seen', async () => {
  const { routes } = start('/materials-next')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })
  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '重新命名' }))
  const name = screen.getByRole('textbox', { name: '種類名稱' })
  fireEvent.change(name, { target: { value: '水果類' } })
  routes['PATCH /api/tags/5'] = REFUSED('tag_name_taken', '已經有名為「水果類」的種類')
  const release = holdReply('/api/tags/5')
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))

  fireEvent.keyDown(name, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  await act(release)

  expect(await within(tagList()).findByRole('alert')).toHaveTextContent(
    '已經有名為「水果類」的種類',
  )
  expect(screen.getByRole('textbox', { name: '種類名稱' })).toHaveValue('水果類')
})

test('when the tags cannot be read again after a change, the change is still reported', async () => {
  const { routes } = start('/materials-next')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })
  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '重新命名' }))
  fireEvent.change(screen.getByRole('textbox', { name: '種類名稱' }), {
    target: { value: '文具類' },
  })
  routes['PATCH /api/tags/5'] = { status: 200, body: { ...TAGS[2], name: '文具類' } }
  routes['GET /api/tags'] = { status: 500, body: { code: 'internal', message: '系統發生錯誤' } }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))

  expect(await page().findByRole('status')).toHaveTextContent('已將「文具」改名為「文具類」')
  expect(screen.queryByRole('alert')).toBeNull()
})
