import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuthProvider } from './auth.tsx'
import { LibraryPage } from './library.tsx'
import { fakeServer, fakeUploads, holdReply } from './test-server.ts'
import type { Call } from './test-server.ts'

beforeEach(() => {
  // jsdom has no layout, so it has nothing to scroll.
  Element.prototype.scrollIntoView = vi.fn()
  // Nor does it make addresses for files.
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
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

// Every address the page has been at, for a test that has to wait out a detour.
let visited: string[] = []

function Address() {
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    visited.push(location.pathname + location.search)
  }, [location])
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
  visited = []
  render(
    <MemoryRouter initialEntries={['/', at]}>
      <AuthProvider>
        <Routes>
          <Route path="/materials" element={<LibraryPage />} />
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
  start('/materials')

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
  start('/materials?tag=2&tab=upload')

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
  start('/materials')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })

  fireEvent.click(within(tagList()).getByRole('link', { name: '文具' }))
  expect(address()).toBe('/materials?tag=5')
  fireEvent.click(screen.getByRole('link', { name: '生成模型' }))
  expect(address()).toBe('/materials?tag=5&tab=model')
  expect(screen.getByRole('heading', { level: 2, name: '文具' })).toBeInTheDocument()

  // Another tag opens on its materials, whichever tab was open.
  fireEvent.click(within(tagList()).getByRole('link', { name: '水果類' }))
  expect(address()).toBe('/materials?tag=2')

  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/materials?tag=5&tab=model')
  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/materials?tag=5')
  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/materials')
  expect(screen.getByRole('heading', { level: 2, name: '全部素材' })).toBeInTheDocument()
})

test('an address that names nothing real is put right without a message or a new history entry', async () => {
  start('/materials?tag=99&tab=upload')

  expect(await screen.findByRole('heading', { level: 2, name: '全部素材' })).toBeInTheDocument()
  await waitFor(() => expect(address()).toBe('/materials'))
  expect(screen.queryByRole('alert')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/')
})

test('an address written another way is rewritten the one way', async () => {
  start('/materials?tab=tasks&x=1&tag=2')

  expect(await screen.findByRole('heading', { level: 2, name: '水果類' })).toBeInTheDocument()
  await waitFor(() => expect(address()).toBe('/materials?tag=2&tab=tasks'))
})

test('the sidebar shows what waits in each tag, and the tab counts every task in view', async () => {
  start('/materials?tag=2', [
    generation(1, 2, 'ready'),
    generation(2, 2, 'failed'),
    generation(3, 2, 'running'),
    generation(4, 5, 'running'),
  ])

  const fruit = await screen.findByRole('link', { name: '水果類的生成任務，2 筆待處理' })
  expect(fruit).toHaveTextContent('2')
  expect(fruit).toHaveAttribute('href', '/materials?tag=2&tab=tasks')
  const stationery = screen.getByRole('link', { name: '文具的生成任務，1 筆生成中' })
  expect(stationery).toHaveTextContent('')
  expect(screen.getByRole('link', { name: '全部素材的生成任務，2 筆待處理' })).toHaveAttribute(
    'href',
    '/materials?tab=tasks',
  )
  expect(screen.queryByRole('link', { name: /蔬菜類的生成任務/ })).toBeNull()
  expect(tabs()).toContain('生成任務3')

  fireEvent.click(stationery)
  expect(address()).toBe('/materials?tag=5&tab=tasks')
  expect(tabs()).toContain('生成任務1')

  fireEvent.click(screen.getByRole('link', { name: '素材庫' }))
  expect(tabs()).toEqual(['瀏覽素材', '生成任務4'])
})

test('with no tasks there is no badge and no number', async () => {
  start('/materials?tag=2')

  await screen.findByRole('heading', { level: 2, name: '水果類' })
  expect(screen.queryByRole('link', { name: /的生成任務/ })).toBeNull()
  expect(tabs()).toContain('生成任務')
})

test('tasks are asked for again every five seconds, only while one is running', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { routes, calls } = start('/materials', [generation(1, 2, 'running')])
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
  const { routes } = start('/materials', [generation(1, 2, 'running')])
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
  const { calls } = start('/materials', [generation(1, 2, 'running')])
  await screen.findByRole('link', { name: '水果類的生成任務，1 筆生成中' })

  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  await screen.findByText('別的頁面')
  await act(() => vi.advanceTimersByTimeAsync(15000))
  expect(calls.filter((call) => call.path === '/api/generations')).toHaveLength(1)
})

test('when the tags cannot be loaded, the error is shown in place of the library', async () => {
  start('/materials?tag=2', [], {
    'GET /api/tags': { status: 500, body: { code: 'internal', message: '伺服器發生錯誤' } },
  })

  expect(await screen.findByRole('alert')).toHaveTextContent('伺服器發生錯誤')
  expect(screen.queryByRole('navigation', { name: '素材種類' })).toBeNull()
  expect(address()).toBe('/materials?tag=2')
})

test('when the tasks cannot be loaded the tags still work, and the page says so', async () => {
  start('/materials?tag=2', [], {
    'GET /api/generations': { status: 500, body: { code: 'internal', message: '任務讀不到' } },
  })

  expect(await screen.findByRole('alert')).toHaveTextContent('任務讀不到')
  expect(screen.getByRole('heading', { level: 2, name: '水果類' })).toBeInTheDocument()
  expect(tabs()).toContain('生成任務')
})

test('on a narrow screen the tags fold away, and choosing one folds them again', async () => {
  start('/materials?tag=2')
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
  start('/materials?tag=2', [generation(1, 2, 'ready'), generation(2, 5, 'ready')])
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
  start('/materials', [], { 'GET /api/tags': tagsOf(...TAGS, OTHERS) })
  await screen.findByRole('heading', { level: 2, name: '全部素材' })

  expect(
    within(tagList())
      .getAllByRole('button', { name: /的更多操作$/ })
      .map((button) => button.getAttribute('aria-label')),
  ).toEqual(['文具的更多操作'])
})

test('a new tag is added in the sidebar, and the page goes to it', async () => {
  const { routes, calls } = start('/materials?tag=2')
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
  expect(address()).toBe('/materials?tag=9')
  const post = calls.find((call) => call.method === 'POST')!
  expect(post.body).toEqual({ name: '玩具' })
  expect(post.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
  expect(page().getByRole('status')).toHaveTextContent('已新增種類「玩具」')
  expect(screen.queryByRole('textbox', { name: '種類名稱' })).toBeNull()
  expect(within(tagList()).getByRole('link', { current: 'page' })).toHaveTextContent('玩具')
})

test('a notice kept where the page could not go leaves on the next move', async () => {
  const { routes } = start('/materials')
  await screen.findByRole('heading', { level: 2, name: '全部素材' })
  fireEvent.click(screen.getByRole('button', { name: '新增種類' }))
  fireEvent.change(screen.getByRole('textbox', { name: '種類名稱' }), { target: { value: '玩具' } })
  routes['POST /api/tags'] = {
    status: 201,
    body: { id: 9, name: '玩具', is_system: false, created_by: 'Teacher001', material_count: 0 },
  }
  // The tags cannot be read again, so the page has not heard of the new one and stays.
  routes['GET /api/tags'] = { status: 500, body: {} }
  fireEvent.click(screen.getByRole('button', { name: '新增' }))

  expect(await page().findByRole('status')).toHaveTextContent('已新增種類「玩具」')
  // It went to the new tag's address and was brought back, and only then is it settled.
  await waitFor(() => expect(visited.slice(-2)).toEqual(['/materials?tag=9', '/materials']))
  expect(page().getByRole('status')).toBeInTheDocument()

  fireEvent.click(within(tagList()).getByRole('link', { name: '文具' }))
  await waitFor(() => expect(page().queryByRole('status')).toBeNull())
})

test('a name that is empty or too long is turned down beside the tags without being sent', async () => {
  const { calls } = start('/materials')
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
  const { routes } = start('/materials')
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
  expect(address()).toBe('/materials')
})

test('a tag is renamed in the sidebar', async () => {
  const { routes, calls } = start('/materials?tag=5')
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
  expect(address()).toBe('/materials?tag=5')
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '文具類的更多操作' })).toHaveFocus(),
  )
})

test('Escape closes what is open in the sidebar and gives the keyboard back', async () => {
  start('/materials')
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
  const { routes, calls } = start('/materials?tag=5&tab=upload')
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
  await waitFor(() => expect(address()).toBe('/materials'))
  expect(page().getByRole('status')).toHaveTextContent('已刪除種類「文具」')
  // The tag took its button with it, so the keyboard goes to the one that is always there.
  await waitFor(() => expect(screen.getByRole('button', { name: '新增種類' })).toHaveFocus())
})

test('a tag that still holds something says why it cannot be deleted, and asks nothing', async () => {
  const full = { ...TAGS[2], id: 6, name: '玩具', material_count: 3 }
  const { calls } = start('/materials', [generation(1, 5, 'running')], {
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
  const { routes } = start('/materials')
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
/** Waits until the page lists this many materials. */
const shows = (count: number) =>
  waitFor(() => expect(document.querySelectorAll('.materials > li > button')).toHaveLength(count))
const details = (name: string) => screen.getByRole('region', { name: `${name}的素材詳情` })

test('every material shows its tag on the card, and a tag does not repeat its own', async () => {
  start('/materials', [], { 'GET /api/materials?page=1': pageOf([APPLE, MILK, CARROT]) })

  await shows(3)
  expect(card(/紅蘋果/)).toHaveTextContent(/^紅蘋果水果類$/)
  expect(card(/盒裝鮮乳/)).toHaveTextContent('3D 模型盒裝鮮乳蔬菜類 · Teacher002')
  expect(card(/胡蘿蔔/)).toHaveTextContent(/^僅自己胡蘿蔔蔬菜類$/)
  expect(card(/紅蘋果/).querySelector('img')).toHaveAttribute('src', '/api/materials/1/thumbnail')
  expect(screen.getByRole('searchbox', { name: '搜尋素材名稱' })).toBeInTheDocument()
})

test('inside a tag the card leaves the tag out', async () => {
  start('/materials?tag=2', [], {
    'GET /api/materials?page=1&tag_id=2': pageOf([APPLE]),
  })

  await shows(1)
  expect(card(/紅蘋果/)).toHaveTextContent(/^紅蘋果$/)
  expect(screen.getByRole('searchbox', { name: '搜尋此種類的素材' })).toBeInTheDocument()
})

test('searching waits for the typing to stop, and the filters ask the server', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { routes, calls } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE, MILK]),
  })
  const asked = () =>
    calls.filter((call) => call.path.startsWith('/api/materials')).map((call) => call.path)
  await shows(2)

  routes['GET /api/materials?page=1&q=%E8%98%8B'] = pageOf([APPLE])
  const search = screen.getByRole('searchbox', { name: '搜尋素材名稱' })
  fireEvent.change(search, { target: { value: '蘋' } })
  await act(() => vi.advanceTimersByTimeAsync(250))
  expect(asked()).toEqual(['/api/materials?page=1'])
  await act(() => vi.advanceTimersByTimeAsync(100))
  await shows(1)

  routes['GET /api/materials?page=1&type=model&q=%E8%98%8B'] = pageOf([])
  fireEvent.click(screen.getByRole('button', { name: '3D 模型' }))
  expect(screen.getByRole('button', { name: '3D 模型' })).toHaveAttribute('aria-pressed', 'true')
  expect(await screen.findByText('沒有符合的素材')).toBeInTheDocument()

  routes['GET /api/materials?page=1&type=model&q=%E8%98%8B&mine=true'] = pageOf([])
  fireEvent.click(screen.getByRole('checkbox', { name: '只看我建立的' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(asked().at(-1)).toBe('/api/materials?page=1&type=model&q=%E8%98%8B&mine=true')

  fireEvent.click(screen.getByRole('button', { name: '清除篩選' }))
  await shows(2)
  expect(search).toHaveValue('')
  expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('checkbox', { name: '只看我建立的' })).not.toBeChecked()
})

test('a tag with nothing in it points to uploading, and every material just says so', async () => {
  start('/materials?tag=2')
  expect(await screen.findByText('這個種類還沒有素材')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '上傳第一張圖片' })).toHaveAttribute(
    'href',
    '/materials?tag=2&tab=upload',
  )

  fireEvent.click(screen.getByRole('link', { name: '素材庫' }))
  expect(await screen.findByText('還沒有素材')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '上傳第一張圖片' })).toBeNull()
})

test('the materials come a page at a time', async () => {
  const { routes } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE], 120),
  })
  expect(await screen.findByText('第 1 / 3 頁')).toBeInTheDocument()
  expect(page().getByRole('button', { name: '上一頁' })).toBeDisabled()

  routes['GET /api/materials?page=2'] = pageOf([MILK], 120, 2)
  fireEvent.click(page().getByRole('button', { name: '下一頁' }))
  expect(await screen.findByText('第 2 / 3 頁')).toBeInTheDocument()
  expect(card(/盒裝鮮乳/)).toBeInTheDocument()
  expect(page().getByRole('button', { name: '上一頁' })).toBeEnabled()
})

test('when the last page empties, the page before it is shown', async () => {
  const { routes } = start('/materials', [], {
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

  expect(await page().findByRole('button', { name: /紅蘋果/ })).toBeInTheDocument()
  expect(screen.queryByText(/^第 \d+ \/ \d+ 頁$/)).toBeNull()
})

test('a material opens under its card, one at a time, and closes again', async () => {
  start('/materials', [], { 'GET /api/materials?page=1': pageOf([APPLE, MILK]) })
  await shows(2)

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
  const { routes } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await shows(1)
  fireEvent.click(card(/紅蘋果/))

  routes['GET /api/materials?page=1&type=image'] = pageOf([APPLE])
  fireEvent.click(screen.getByRole('button', { name: '圖片' }))
  expect(screen.queryByRole('region')).toBeNull()
})

test('a picture can be looked at larger, and leads to generating from it', async () => {
  start('/materials', [], { 'GET /api/materials?page=1': pageOf([APPLE]) })
  await shows(1)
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
    '/materials?tag=2&tab=image',
  )
  expect(open.getByRole('link', { name: '用這張圖生成模型' })).toHaveAttribute(
    'href',
    '/materials?tag=2&tab=model',
  )
  expect(open.getByText('200 KB')).toBeInTheDocument()
})

test('a model has nothing to generate from, and what belongs to someone else cannot be changed', async () => {
  start('/materials', [], { 'GET /api/materials?page=1': pageOf([MILK]) })
  await shows(1)
  fireEvent.click(card(/盒裝鮮乳/))
  const open = within(details('盒裝鮮乳'))

  expect(open.queryByRole('link')).toBeNull()
  expect(open.queryByRole('button')).toBeNull()
  expect(open.getByText('只有建立者可以修改或刪除這個素材')).toBeInTheDocument()
  expect(open.getByText('Teacher002')).toBeInTheDocument()
})

test('the creator renames a material where it is open', async () => {
  const { routes, calls } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await shows(1)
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
  const { routes, calls } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([CARROT]),
  })
  await shows(1)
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
  const { routes, calls } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE, CARROT]),
  })
  await shows(2)
  fireEvent.click(card(/紅蘋果/))

  fireEvent.click(within(details('紅蘋果')).getByRole('button', { name: '刪除' }))
  expect(screen.getByText('確定刪除「紅蘋果」嗎？刪除後無法復原。')).toBeInTheDocument()
  expect(sent(calls)).toEqual([])
  routes['DELETE /api/materials/1'] = { status: 204 }
  routes['GET /api/materials?page=1'] = pageOf([CARROT])
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

  expect(await screen.findByText('已刪除「紅蘋果」')).toBeInTheDocument()
  await shows(1)
  expect(screen.queryByRole('region')).toBeNull()
  expect(calls.filter((call) => call.path === '/api/tags')).toHaveLength(2)
})

test('when a material cannot be deleted the reason is shown over the page, and it stays open', async () => {
  const { routes } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await shows(1)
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
  const { routes } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE, MILK]),
  })
  await shows(2)

  routes['GET /api/materials?page=1&type=image'] = pageOf([APPLE])
  routes['GET /api/materials?page=1&type=model'] = pageOf([MILK])
  const release = holdReply('/api/materials?page=1&type=image')
  fireEvent.click(screen.getByRole('button', { name: '圖片' }))
  fireEvent.click(screen.getByRole('button', { name: '3D 模型' }))
  await shows(1)
  await act(release)

  expect(card(/盒裝鮮乳/)).toBeInTheDocument()
  expect(page().queryByRole('button', { name: /紅蘋果/ })).toBeNull()
})

test('when the materials cannot be read the page says so', async () => {
  start('/materials', [], {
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
  const { routes } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await shows(1)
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
  const { routes, calls } = start('/materials', [], {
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
  const { routes, calls } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE, MILK]),
  })
  await shows(2)
  fireEvent.click(card(/紅蘋果/))

  routes['GET /api/materials?page=1&q=%E8%98%8B%E6%9E%9C'] = pageOf([APPLE])
  const search = screen.getByRole('searchbox', { name: '搜尋素材名稱' })
  fireEvent.change(search, { target: { value: '蘋' } })
  await act(() => vi.advanceTimersByTimeAsync(200))
  fireEvent.change(search, { target: { value: '蘋果' } })
  await act(() => vi.advanceTimersByTimeAsync(200))
  expect(calls.filter((call) => call.path.includes('q='))).toEqual([])
  await act(() => vi.advanceTimersByTimeAsync(150))

  await shows(1)
  expect(calls.filter((call) => call.path.includes('q=')).map((call) => call.path)).toEqual([
    '/api/materials?page=1&q=%E8%98%8B%E6%9E%9C',
  ])
  // Searching lists other cards, so what was open closed.
  expect(screen.queryByRole('region')).toBeNull()
})

test('the keyboard stays in the details through each step, and Escape leaves one step at a time', async () => {
  start('/materials', [], { 'GET /api/materials?page=1': pageOf([CARROT]) })
  await shows(1)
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
  const { routes } = start('/materials', [], {
    'GET /api/materials?page=1': pageOf([APPLE]),
  })
  await shows(1)
  fireEvent.click(card(/紅蘋果/))
  fireEvent.click(within(details('紅蘋果')).getByRole('button', { name: '刪除' }))
  routes['DELETE /api/materials/1'] = { status: 204 }
  routes['GET /api/materials?page=1'] = pageOf([])
  fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

  await screen.findByText('已刪除「紅蘋果」')
  await waitFor(() => expect(screen.getByRole('searchbox', { name: '搜尋素材名稱' })).toHaveFocus())
})

test('the confirmation for deleting a tag takes the keyboard, so Escape closes it', async () => {
  start('/materials')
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
  const { routes } = start('/materials')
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
  const { routes } = start('/materials')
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

// ---- Uploading

const picture = (name = '蘋果.png', type = 'image/png', size = 1024) => {
  const file = new File(['x'], name, { type })
  Object.defineProperty(file, 'size', { value: size })
  return file
}
const fileBox = () => screen.getByLabelText(/^(選擇|更換)圖片/)
const choose = (file: File) => fireEvent.change(fileBox(), { target: { files: [file] } })
const uploadButton = () => screen.getByRole('button', { name: '上傳到這個種類' })

test('a picture is uploaded into the tag that is open, and the teacher is shown the tag after', async () => {
  const { calls } = start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  expect(uploadButton()).toBeDisabled()

  choose(picture())
  expect(screen.getByRole('img', { name: '要上傳的圖片' })).toHaveAttribute('src', 'blob:preview')
  expect(screen.getByText('蘋果.png')).toBeInTheDocument()
  expect(screen.getByText('1 KB')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '素材名稱' })).toHaveValue('蘋果')
  fireEvent.click(screen.getByRole('checkbox', { name: '只有我能用' }))
  fireEvent.click(uploadButton())

  expect(uploads).toHaveLength(1)
  expect(uploads[0].path).toBe('/api/materials')
  expect(uploads[0].form.get('tag_id')).toBe('2')
  expect(uploads[0].form.get('name')).toBe('蘋果')
  expect(uploads[0].form.get('is_private')).toBe('true')
  expect((uploads[0].form.get('file') as File).name).toBe('蘋果.png')
  expect(uploads[0].headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
  expect(uploads[0].headers['X-CSRF-Protection']).toBe('1')

  act(() => uploads[0].progress(1, 4))
  expect(screen.getByRole('progressbar', { name: '上傳進度' })).toHaveValue(0.25)
  expect(uploadButton()).toBeDisabled()

  await act(async () => uploads[0].respond(201, { id: 9 }))
  await waitFor(() => expect(address()).toBe('/materials?tag=2'))
  expect(page().getByRole('status')).toHaveTextContent('已上傳「蘋果」')
  // The notice is about what was just done: it does not follow the teacher to another tab.
  fireEvent.click(screen.getByRole('link', { name: '生成圖片' }))
  await waitFor(() => expect(page().queryByRole('status')).toBeNull())
  fireEvent.click(screen.getByRole('link', { name: '瀏覽素材' }))
  expect(page().queryByRole('status')).toBeNull()
  expect(calls.filter((call) => call.path === '/api/tags')).toHaveLength(2)
  // Nothing asked which tag: there is nothing to pick one with.
  expect(document.querySelector('select')).toBeNull()
})

test('a file of the wrong kind or size is turned down when it is picked, and not kept', async () => {
  start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })

  choose(picture('說明.pdf', 'application/pdf'))
  expect(page().getByRole('alert')).toHaveTextContent('只接受 PNG、JPEG 或 WebP 圖片。')
  expect(uploadButton()).toBeDisabled()

  choose(picture('大圖.jpg', 'image/jpeg', 11 * 1024 * 1024))
  expect(page().getByRole('alert')).toHaveTextContent('檔案有 11.0 MB，超過 10 MB 的上限。')
  expect(screen.queryByRole('img', { name: '要上傳的圖片' })).toBeNull()

  choose(picture('小圖.webp', 'image/webp'))
  expect(page().queryByRole('alert')).toBeNull()
  expect(uploadButton()).toBeEnabled()
  expect(uploads).toHaveLength(0)
})

test('a picture can be dropped on the form, and changing it follows the name unless one was written', async () => {
  start('/materials?tag=2&tab=upload')
  await screen.findByRole('heading', { level: 2, name: '水果類' })

  fireEvent.drop(fileBox().closest('label')!, { dataTransfer: { files: [picture('香蕉.png')] } })
  const name = screen.getByRole('textbox', { name: '素材名稱' })
  expect(name).toHaveValue('香蕉')

  choose(picture('西瓜.png'))
  expect(name).toHaveValue('西瓜')

  fireEvent.change(name, { target: { value: '夏天的西瓜' } })
  choose(picture('葡萄.png'))
  expect(name).toHaveValue('夏天的西瓜')
  expect(screen.getByText('葡萄.png')).toBeInTheDocument()
})

test('an upload that fails keeps what was filled in, and trying again is the same request', async () => {
  start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  choose(picture())
  fireEvent.click(uploadButton())

  await act(async () => uploads[0].fail())
  expect(await page().findByRole('alert')).toHaveTextContent('連線失敗，請再試一次')
  expect(screen.getByText('蘋果.png')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '素材名稱' })).toHaveValue('蘋果')
  expect(address()).toBe('/materials?tag=2&tab=upload')

  // It never arrived as far as the page knows, so the server must be able to tell it is the same.
  fireEvent.click(uploadButton())
  expect(uploads[1].headers['Idempotency-Key']).toBe(uploads[0].headers['Idempotency-Key'])

  // The server answered this time, so the next one is a new request.
  await act(async () =>
    uploads[1].respond(422, {
      code: 'unsupported_file',
      message: '檔案不是可用的圖片，或內容已損毀',
    }),
  )
  expect(await page().findByRole('alert')).toHaveTextContent('檔案不是可用的圖片，或內容已損毀')
  fireEvent.click(uploadButton())
  expect(uploads[2].headers['Idempotency-Key']).not.toBe(uploads[0].headers['Idempotency-Key'])
})

test('a teacher who leaves while a picture uploads is left where they went, and told when it is done', async () => {
  start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  choose(picture())
  fireEvent.click(uploadButton())

  fireEvent.click(screen.getByRole('link', { name: '生成圖片' }))
  expect(address()).toBe('/materials?tag=2&tab=image')
  fireEvent.change(screen.getByRole('textbox', { name: '描述要生成的圖片' }), {
    target: { value: '紅蘋果' },
  })
  // Nothing else is sent while it uploads, and the form says why.
  expect(screen.getByRole('button', { name: '開始生成' })).toBeDisabled()
  expect(screen.getByText('圖片上傳中，請稍候')).toBeInTheDocument()

  await act(async () => uploads[0].respond(201, { id: 9 }))
  expect(await page().findByRole('status')).toHaveTextContent('已上傳「蘋果」')
  expect(address()).toBe('/materials?tag=2&tab=image')
  expect(screen.queryByText('圖片上傳中，請稍候')).toBeNull()
  expect(screen.getByRole('button', { name: '開始生成' })).toBeEnabled()

  fireEvent.click(within(tagList()).getByRole('link', { name: '文具' }))
  await waitFor(() => expect(page().queryByRole('status')).toBeNull())
})

test('each tag keeps what was filled in and not sent, across tags and tabs', async () => {
  start('/materials?tag=2&tab=upload')
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  choose(picture())
  fireEvent.change(screen.getByRole('textbox', { name: '素材名稱' }), {
    target: { value: '青蘋果' },
  })
  fireEvent.click(screen.getByRole('link', { name: '生成模型' }))
  fireEvent.change(screen.getByRole('textbox', { name: '描述要生成的物品' }), {
    target: { value: '一顆梨子' },
  })

  fireEvent.click(within(tagList()).getByRole('link', { name: '文具' }))
  await screen.findByRole('heading', { level: 2, name: '文具' })
  fireEvent.click(screen.getByRole('link', { name: '生成模型' }))
  expect(screen.getByRole('textbox', { name: '描述要生成的物品' })).toHaveValue('')
  fireEvent.click(screen.getByRole('link', { name: '上傳圖片' }))
  expect(screen.queryByText('蘋果.png')).toBeNull()

  fireEvent.click(within(tagList()).getByRole('link', { name: '水果類' }))
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(screen.getByRole('link', { name: '上傳圖片' }))
  expect(screen.getByText('蘋果.png')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '素材名稱' })).toHaveValue('青蘋果')
  fireEvent.click(screen.getByRole('link', { name: '生成模型' }))
  expect(screen.getByRole('textbox', { name: '描述要生成的物品' })).toHaveValue('一顆梨子')
})

// ---- Generating

const generateButton = () => screen.getByRole('button', { name: '開始生成' })
const posted = (calls: Call[]) =>
  calls.filter((call) => call.method === 'POST' && call.path === '/api/generations')
const STARTED = { status: 201, body: generation(7, 2, 'running') }

test('a picture is generated from words into the tag that is open, and its task is counted', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=image')
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  expect(screen.getByText('依描述生成一張圖片。')).toBeInTheDocument()
  expect(generateButton()).toBeDisabled()

  const prompt = screen.getByRole('textbox', { name: '描述要生成的圖片' })
  fireEvent.change(prompt, { target: { value: ' 紅蘋果 ' } })
  expect(screen.getByText('5 / 200')).toBeInTheDocument()
  routes['POST /api/generations'] = STARTED
  routes['GET /api/generations'] = { status: 200, body: { items: [generation(7, 2, 'running')] } }
  fireEvent.click(generateButton())

  expect(await page().findByRole('status')).toHaveTextContent(
    '已開始生成，完成後會出現在「生成任務」。',
  )
  expect(posted(calls)).toHaveLength(1)
  expect(posted(calls)[0].body).toEqual({
    prompt: '紅蘋果',
    tag_id: 2,
    source_material_id: null,
    output: 'image',
  })
  expect(posted(calls)[0].headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
  expect(prompt).toHaveValue('')
  expect(address()).toBe('/materials?tag=2&tab=image')
  expect(
    await screen.findByRole('link', { name: '水果類的生成任務，1 筆生成中' }),
  ).toBeInTheDocument()
  expect(document.querySelector('select')).toBeNull()
})

test('pressing twice starts one generation', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=model')
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  expect(screen.getByText('先依描述生成一張示意圖給你確認，再用它生成模型。')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: '描述要生成的物品' }), {
    target: { value: '紅蘋果' },
  })
  routes['POST /api/generations'] = STARTED
  const release = holdReply('/api/generations')
  fireEvent.click(generateButton())
  fireEvent.click(generateButton())
  fireEvent.submit(generateButton().closest('form')!)
  await act(release)

  await page().findByRole('status')
  expect(posted(calls)).toHaveLength(1)
  expect(posted(calls)[0].body).toEqual({
    prompt: '紅蘋果',
    tag_id: 2,
    source_material_id: null,
    output: 'model',
  })
})

test('a picture from another tag is changed into a new one in the tag that is open', async () => {
  const { routes, calls } = start('/materials?tag=5&tab=image', [], {
    'GET /api/materials?page=1&tag_id=5&type=image': pageOf([]),
    'GET /api/materials?page=1&type=image': pageOf([APPLE, CARROT]),
  })
  await screen.findByRole('heading', { level: 2, name: '文具' })
  fireEvent.click(screen.getByRole('button', { name: '圖片生成' }))
  expect(screen.getByText('依描述修改選的圖片，存成新的圖片；原圖不會變。')).toBeInTheDocument()

  const picker = () => screen.getByRole('region', { name: '選擇來源圖片' })
  expect(
    await within(picker()).findByText('這個種類還沒有圖片，可以改看全部圖片。'),
  ).toBeInTheDocument()
  fireEvent.click(within(picker()).getByRole('button', { name: '全部圖片' }))
  const apple = await within(picker()).findByRole('button', { name: /紅蘋果/ })
  // Which tag a picture is in is shown once pictures of every tag are listed.
  expect(apple).toHaveTextContent('紅蘋果水果類')
  fireEvent.click(apple)

  expect(screen.queryByRole('region', { name: '選擇來源圖片' })).toBeNull()
  expect(screen.getByText('來源圖片：紅蘋果')).toBeInTheDocument()
  expect(generateButton()).toBeDisabled()
  fireEvent.change(screen.getByRole('textbox', { name: '描述要怎麼修改' }), {
    target: { value: '切成兩半' },
  })
  routes['POST /api/generations'] = STARTED
  fireEvent.click(generateButton())

  await page().findByRole('status')
  expect(posted(calls)[0].body).toEqual({
    prompt: '切成兩半',
    tag_id: 5,
    source_material_id: 1,
    output: 'image',
  })
  // The picture stays chosen for the next change; another can be picked instead.
  expect(screen.getByText('來源圖片：紅蘋果')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重新選擇' }))
  expect(picker()).toBeInTheDocument()
})

test('the pictures to start from are searched once the typing stops, and never include models', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { routes, calls } = start('/materials?tag=2&tab=image', [], {
    'GET /api/materials?page=1&tag_id=2&type=image': pageOf([APPLE], 60),
  })
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(screen.getByRole('button', { name: '圖片生成' }))
  const picker = within(await screen.findByRole('region', { name: '選擇來源圖片' }))
  expect(await picker.findByText('第 1 / 2 頁')).toBeInTheDocument()

  routes['GET /api/materials?page=1&tag_id=2&type=image&q=%E8%98%8B'] = pageOf([APPLE])
  fireEvent.change(picker.getByRole('searchbox', { name: '搜尋來源圖片' }), {
    target: { value: '蘋' },
  })
  await act(() => vi.advanceTimersByTimeAsync(350))
  await waitFor(() => expect(picker.queryByText('第 1 / 2 頁')).toBeNull())

  const asked = calls.map((call) => call.path).filter((path) => path.includes('/api/materials?'))
  expect(asked.every((path) => path.includes('type=image'))).toBe(true)
})

test('a model is made straight from a picture, which needs no words', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=model', [], {
    'GET /api/materials?page=1&tag_id=2&type=image': pageOf([APPLE]),
  })
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(screen.getByRole('button', { name: '圖片生成' }))
  expect(screen.getByText('直接用選的圖片生成模型。')).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(generateButton()).toBeDisabled()

  fireEvent.click(await screen.findByRole('button', { name: /紅蘋果/ }))
  routes['POST /api/generations'] = STARTED
  fireEvent.click(generateButton())

  await page().findByRole('status')
  // The task is named after the picture, since nothing was written.
  expect(posted(calls)[0].body).toEqual({
    prompt: '紅蘋果',
    tag_id: 2,
    source_material_id: 1,
    output: 'model',
  })
  // That picture has done its part, so the next model starts from choosing one.
  expect(await screen.findByRole('region', { name: '選擇來源圖片' })).toBeInTheDocument()
})

test('generating from a picture that is open takes it to the form, already chosen', async () => {
  start('/materials?tag=2', [], {
    'GET /api/materials?page=1&tag_id=2': pageOf([APPLE]),
  })
  await shows(1)
  fireEvent.click(card(/紅蘋果/))
  fireEvent.click(within(details('紅蘋果')).getByRole('link', { name: '用這張圖生成模型' }))

  await waitFor(() => expect(address()).toBe('/materials?tag=2&tab=model'))
  expect(screen.getByRole('button', { name: '圖片生成' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('來源圖片：紅蘋果')).toBeInTheDocument()
  expect(generateButton()).toBeEnabled()
  // Only that form was filled in.
  fireEvent.click(screen.getByRole('link', { name: '生成圖片' }))
  expect(screen.getByRole('button', { name: '文字生成' })).toHaveAttribute('aria-pressed', 'true')
})

test('a generation that got no answer is sent again as the same request, until it is changed', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=image')
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  const prompt = screen.getByRole('textbox', { name: '描述要生成的圖片' })
  fireEvent.change(prompt, { target: { value: '紅蘋果' } })
  const key = (index: number) => posted(calls)[index].headers['Idempotency-Key']

  // No reply is set for it yet, which the page sees as a lost connection.
  fireEvent.click(generateButton())
  expect(await page().findByRole('alert')).toHaveTextContent('連線失敗，請再試一次')
  expect(prompt).toHaveValue('紅蘋果')

  fireEvent.click(generateButton())
  await waitFor(() => expect(posted(calls)).toHaveLength(2))
  expect(key(1)).toBe(key(0))
  await page().findByRole('alert')

  fireEvent.change(prompt, { target: { value: '青蘋果' } })
  routes['POST /api/generations'] = STARTED
  fireEvent.click(generateButton())
  await page().findByRole('status')
  expect(key(2)).not.toBe(key(0))
})

test('when generation is refused the reason is shown, and what was written stays', async () => {
  const { routes } = start('/materials?tag=2&tab=image')
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  const prompt = screen.getByRole('textbox', { name: '描述要生成的圖片' })
  fireEvent.change(prompt, { target: { value: '紅蘋果' } })
  routes['POST /api/generations'] = {
    status: 503,
    body: { code: 'generation_unavailable', message: '尚未設定生成服務，請聯絡工程師' },
  }
  fireEvent.click(generateButton())

  expect(await page().findByRole('alert')).toHaveTextContent('尚未設定生成服務，請聯絡工程師')
  expect(prompt).toHaveValue('紅蘋果')
  expect(generateButton()).toBeEnabled()
})

// ---- What the review of the forms found

test('pressing upload twice sends the picture once', async () => {
  start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  choose(picture())
  fireEvent.click(uploadButton())
  fireEvent.click(uploadButton())
  fireEvent.submit(uploadButton().closest('form')!)

  expect(uploads).toHaveLength(1)
})

test('an upload that got no answer becomes a new request once the teacher changes it', async () => {
  start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  choose(picture())
  fireEvent.click(uploadButton())
  await act(async () => uploads[0].fail())
  await page().findByRole('alert')

  // The server tells requests apart by what they hold, so the same key would be refused.
  fireEvent.change(screen.getByRole('textbox', { name: '素材名稱' }), {
    target: { value: '青蘋果' },
  })
  fireEvent.click(uploadButton())
  expect(uploads[1].headers['Idempotency-Key']).not.toBe(uploads[0].headers['Idempotency-Key'])
  await act(async () => uploads[1].fail())
  await page().findByRole('alert')

  fireEvent.click(screen.getByRole('checkbox', { name: '只有我能用' }))
  fireEvent.click(uploadButton())
  expect(uploads[2].headers['Idempotency-Key']).not.toBe(uploads[1].headers['Idempotency-Key'])
})

test("an answer that is not the server's own keeps the upload the same request", async () => {
  start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  choose(picture())
  fireEvent.click(uploadButton())

  // A proxy that gave up waiting answers with a page of its own; the picture may have arrived.
  await act(async () => uploads[0].respond(504, '<html>Gateway Timeout</html>'))
  expect(await page().findByRole('alert')).toHaveTextContent('上傳失敗，請再試一次')
  fireEvent.click(uploadButton())
  expect(uploads[1].headers['Idempotency-Key']).toBe(uploads[0].headers['Idempotency-Key'])

  // One that turned the picture away for its size says what to look at.
  await act(async () => uploads[1].respond(413, '<html>Request Entity Too Large</html>'))
  expect(await page().findByRole('alert')).toHaveTextContent('上傳失敗，請確認檔案大小後再試一次')
})

test('what is put in while a picture uploads is still there when it is done', async () => {
  start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  choose(picture())
  fireEvent.click(uploadButton())

  choose(picture('香蕉.png'))
  await act(async () => uploads[0].respond(201, { id: 9 }))
  expect(await page().findByRole('status')).toHaveTextContent('已上傳「蘋果」')

  fireEvent.click(screen.getByRole('link', { name: '上傳圖片' }))
  expect(screen.getByText('香蕉.png')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '素材名稱' })).toHaveValue('香蕉')
})

test('what is written while a generation is sent is still there when it has started', async () => {
  const { routes } = start('/materials?tag=2&tab=image')
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  const prompt = screen.getByRole('textbox', { name: '描述要生成的圖片' })
  fireEvent.change(prompt, { target: { value: '紅蘋果' } })
  routes['POST /api/generations'] = STARTED
  const release = holdReply('/api/generations')
  fireEvent.click(generateButton())
  fireEvent.change(prompt, { target: { value: '下一張：香蕉' } })
  await act(release)

  await page().findByRole('status')
  expect(prompt).toHaveValue('下一張：香蕉')
})

test('the progress of an upload is shown only in the tag it goes into', async () => {
  start('/materials?tag=2&tab=upload')
  const uploads = fakeUploads()
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  choose(picture())
  fireEvent.click(uploadButton())
  act(() => uploads[0].progress(1, 2))

  fireEvent.click(within(tagList()).getByRole('link', { name: '文具' }))
  await screen.findByRole('heading', { level: 2, name: '文具' })
  fireEvent.click(screen.getByRole('link', { name: '上傳圖片' }))
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.getByText('圖片上傳中，請稍候')).toBeInTheDocument()

  fireEvent.click(within(tagList()).getByRole('link', { name: '水果類' }))
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(screen.getByRole('link', { name: '上傳圖片' }))
  expect(screen.getByRole('progressbar', { name: '上傳進度' })).toHaveValue(0.5)

  // Back on the form it was sent from, the teacher is shown the tag once it is in.
  await act(async () => uploads[0].respond(201, { id: 9 }))
  await waitFor(() => expect(address()).toBe('/materials?tag=2'))
})

test('the keyboard follows a picture that is chosen, and the list when choosing again', async () => {
  start('/materials?tag=2&tab=image', [], {
    'GET /api/materials?page=1&tag_id=2&type=image': pageOf([APPLE]),
  })
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(screen.getByRole('button', { name: '圖片生成' }))

  fireEvent.click(await screen.findByRole('button', { name: /紅蘋果/ }))
  expect(screen.getByRole('button', { name: '重新選擇' })).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: '重新選擇' }))
  expect(screen.getByRole('region', { name: '選擇來源圖片' })).toHaveFocus()
})

test('the pictures to start from come a page at a time, and are read again after something is sent', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=image', [], {
    'GET /api/materials?page=1&tag_id=2&type=image': pageOf([APPLE], 60),
  })
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(screen.getByRole('button', { name: '圖片生成' }))
  const picker = within(await screen.findByRole('region', { name: '選擇來源圖片' }))
  await picker.findByText('第 1 / 2 頁')

  routes['GET /api/materials?page=2&tag_id=2&type=image'] = pageOf([CARROT], 60, 2)
  fireEvent.click(picker.getByRole('button', { name: '下一頁' }))
  expect(await picker.findByRole('button', { name: /胡蘿蔔/ })).toBeInTheDocument()
  expect(picker.getByText('第 2 / 2 頁')).toBeInTheDocument()

  // Renaming a tag is something sent; the list is asked for again after it.
  const before = calls.filter((call) => call.path.includes('page=2')).length
  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '重新命名' }))
  fireEvent.change(screen.getByRole('textbox', { name: '種類名稱' }), {
    target: { value: '文具類' },
  })
  routes['PATCH /api/tags/5'] = { status: 200, body: { ...TAGS[2], name: '文具類' } }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await page().findByRole('status')
  await waitFor(() =>
    expect(calls.filter((call) => call.path.includes('page=2')).length).toBe(before + 1),
  )
})

test('a picture taken to the form after a generation got no answer makes it a new request', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=model', [], {
    'GET /api/materials?page=1&tag_id=2': pageOf([APPLE]),
  })
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.change(screen.getByRole('textbox', { name: '描述要生成的物品' }), {
    target: { value: '紅蘋果' },
  })
  fireEvent.click(generateButton())
  await page().findByRole('alert')

  fireEvent.click(screen.getByRole('link', { name: '瀏覽素材' }))
  fireEvent.click(await page().findByRole('button', { name: /紅蘋果/ }))
  fireEvent.click(within(details('紅蘋果')).getByRole('link', { name: '用這張圖生成模型' }))
  routes['POST /api/generations'] = STARTED
  fireEvent.click(await screen.findByRole('button', { name: '開始生成' }))
  await page().findByRole('status')

  const keys = posted(calls).map((call) => call.headers['Idempotency-Key'])
  expect(keys).toHaveLength(2)
  expect(keys[1]).not.toBe(keys[0])
})

// ---- The tasks

const task = (id: number, status: string, extra: object = {}) => ({
  ...generation(id, 2, status),
  ...extra,
})
const taskList = () => within(screen.getByRole('region', { name: '生成任務' }))
const taskNames = () =>
  taskList()
    .getAllByRole('listitem')
    .map((item) => item.querySelector('strong')!.textContent)

test('a tag with no tasks says so, and says how long results are kept', async () => {
  start('/materials?tag=2&tab=tasks')
  await screen.findByRole('heading', { level: 2, name: '水果類' })

  expect(taskList().getByText('目前沒有生成任務')).toBeInTheDocument()
  expect(taskList().getByText('生成結果保留 24 小時，逾時自動清除')).toBeInTheDocument()
})

test('tasks are listed for their own tag, those that wait for the teacher first', async () => {
  start('/materials?tag=2&tab=tasks', [
    task(1, 'running', { prompt: '生成中的', created_at: '2026-12-15T05:00:00Z' }),
    task(2, 'ready', { prompt: '舊的結果', has_image: true, created_at: '2026-12-15T01:00:00Z' }),
    task(3, 'failed', {
      prompt: '失敗的',
      error: '生成服務忙碌',
      created_at: '2026-12-15T02:00:00Z',
    }),
    { ...task(4, 'ready', { prompt: '文具的', has_image: true }), tag_id: 5 },
  ])
  await screen.findByRole('heading', { level: 2, name: '水果類' })

  expect(taskNames()).toEqual(['失敗的', '舊的結果', '生成中的'])
  expect(taskList().getByText('生成服務忙碌')).toBeInTheDocument()
  expect(taskList().getByRole('progressbar', { name: '「生成中的」生成中' })).not.toHaveAttribute(
    'value',
  )
  expect(taskList().getByRole('img', { name: '生成的圖片「舊的結果」' })).toHaveAttribute(
    'src',
    '/api/generations/2/image',
  )
  expect(taskList().queryByText(/加入「/)).toBeNull()
})

test("every tag's tasks are listed together, each with the tag it is for", async () => {
  start('/materials?tab=tasks', [
    task(1, 'ready', { prompt: '水果的', has_image: true }),
    { ...task(4, 'running', { prompt: '文具的' }), tag_id: 5 },
  ])
  await screen.findByRole('heading', { level: 2, name: '全部素材' })

  expect(taskNames()).toEqual(['水果的', '文具的'])
  expect(taskList().getByText('加入「水果類」')).toBeInTheDocument()
  expect(taskList().getByText('加入「文具」')).toBeInTheDocument()
})

test('a result is added to the library under the name written on it, and the list empties', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=tasks', [
    task(7, 'ready', { has_image: true }),
  ])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  const name = taskList().getByRole('textbox', { name: '「紅蘋果」加入素材庫的名稱' })
  expect(name).toHaveValue('紅蘋果')
  fireEvent.change(name, { target: { value: ' 大紅蘋果 ' } })
  fireEvent.click(taskList().getByRole('checkbox', { name: '只有我能用' }))

  routes['POST /api/generations/7/confirm'] = { status: 201, body: material(9, '大紅蘋果') }
  routes['GET /api/generations'] = { status: 200, body: { items: [] } }
  fireEvent.click(taskList().getByRole('button', { name: '確認加入素材庫' }))

  expect(await page().findByRole('status')).toHaveTextContent('已將「大紅蘋果」加入素材庫')
  expect(calls.find((call) => call.path === '/api/generations/7/confirm')?.body).toEqual({
    name: '大紅蘋果',
    is_private: true,
  })
  expect(await taskList().findByText('目前沒有生成任務')).toBeInTheDocument()
  expect(address()).toBe('/materials?tag=2&tab=tasks')
  expect(screen.getByRole('region', { name: '生成任務' })).toHaveFocus()
})

test('the name and privacy written on a result are still there after going elsewhere', async () => {
  start('/materials?tag=2&tab=tasks', [task(7, 'ready', { has_image: true })])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.change(taskList().getByRole('textbox'), { target: { value: '青蘋果' } })
  fireEvent.click(taskList().getByRole('checkbox', { name: '只有我能用' }))

  fireEvent.click(within(tagList()).getByRole('link', { name: '文具' }))
  await screen.findByRole('heading', { level: 2, name: '文具' })
  fireEvent.click(within(tagList()).getByRole('link', { name: '水果類的生成任務，1 筆待處理' }))
  await screen.findByRole('heading', { level: 2, name: '水果類' })

  expect(taskList().getByRole('textbox')).toHaveValue('青蘋果')
  expect(taskList().getByRole('checkbox', { name: '只有我能用' })).toBeChecked()
})

test('a result made from a private picture is named after it and starts out private', async () => {
  start(
    '/materials?tag=2&tab=tasks',
    [
      task(7, 'ready', {
        output: 'model',
        prompt: '胡蘿蔔',
        source_material_id: 3,
        size_bytes: 2 * 1024 * 1024,
        triangles: 1200,
      }),
    ],
    { 'GET /api/materials/3': { status: 200, body: CARROT } },
  )
  await screen.findByRole('heading', { level: 2, name: '水果類' })

  await waitFor(() =>
    expect(taskList().getByRole('checkbox', { name: '只有我能用' })).toBeChecked(),
  )
  expect(taskList().getByRole('textbox')).toHaveValue('胡蘿蔔')
  expect(taskList().getByText('2.0 MB，1200 個三角面')).toBeInTheDocument()
  expect(taskList().getByRole('link', { name: '下載模型' })).toHaveAttribute(
    'href',
    '/api/generations/7/file',
  )
  expect(document.querySelector('model-viewer')).toHaveAttribute('src', '/api/generations/7/file')
})

test('a model that will not load can be asked for again', async () => {
  start('/materials?tag=2&tab=tasks', [task(7, 'ready', { output: 'model' })])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  const first = document.querySelector('model-viewer')!
  fireEvent(first, new Event('error'))

  expect(taskList().getByText('模型載入失敗')).toBeInTheDocument()
  expect(document.querySelector('model-viewer')).toBeNull()
  fireEvent.click(taskList().getByRole('button', { name: '再載入一次' }))
  expect(document.querySelector('model-viewer')).not.toBe(first)
  expect(document.querySelector('model-viewer')).toBeInTheDocument()
})

test('a picture that is approved goes on to become a model', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=tasks', [
    task(7, 'review', { output: 'model', has_image: true }),
  ])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  expect(taskList().getByRole('img', { name: '「紅蘋果」的示意圖' })).toBeInTheDocument()

  routes['POST /api/generations/7/model'] = { status: 204 }
  routes['GET /api/generations'] = {
    status: 200,
    body: { items: [task(7, 'running', { output: 'model', has_image: true })] },
  }
  fireEvent.click(taskList().getByRole('button', { name: '用這張圖生成模型' }))

  expect(await page().findByRole('status')).toHaveTextContent('已開始用這張圖生成模型')
  expect(calls.some((call) => call.path === '/api/generations/7/model')).toBe(true)
  expect(await taskList().findByRole('progressbar')).toBeInTheDocument()
})

test('a task that is running is cancelled only after being asked again', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=tasks', [task(7, 'running')])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(taskList().getByRole('button', { name: '取消' }))
  expect(taskList().getByText('確定取消這筆生成嗎？')).toBeInTheDocument()

  fireEvent.click(taskList().getByRole('button', { name: '繼續生成' }))
  expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
  expect(taskList().getByRole('button', { name: '取消' })).toHaveFocus()

  // The keyboard is on the answer that removes nothing, and Escape is that answer too.
  fireEvent.click(taskList().getByRole('button', { name: '取消' }))
  expect(taskList().getByRole('button', { name: '繼續生成' })).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(taskList().queryByText('確定取消這筆生成嗎？')).toBeNull()

  fireEvent.click(taskList().getByRole('button', { name: '取消' }))
  routes['DELETE /api/generations/7'] = { status: 204 }
  routes['GET /api/generations'] = { status: 200, body: { items: [] } }
  fireEvent.click(taskList().getByRole('button', { name: '確認取消' }))

  expect(await page().findByRole('status')).toHaveTextContent('已取消生成')
  expect(await taskList().findByText('目前沒有生成任務')).toBeInTheDocument()
})

test('a result that is removed is gone, and one that cannot be says why', async () => {
  const { routes } = start('/materials?tag=2&tab=tasks', [task(7, 'ready', { has_image: true })])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(taskList().getByRole('button', { name: '移除' }))
  fireEvent.click(taskList().getByRole('button', { name: '確認移除' }))
  // Nothing answers: the network is down.
  expect(await page().findByRole('alert')).toBeInTheDocument()
  expect(taskList().getByRole('button', { name: '確認移除' })).toBeEnabled()

  routes['DELETE /api/generations/7'] = { status: 204 }
  routes['GET /api/generations'] = { status: 200, body: { items: [] } }
  fireEvent.click(taskList().getByRole('button', { name: '確認移除' }))
  expect(await page().findByRole('status')).toHaveTextContent('已移除生成結果')
})

test('a task that failed is taken back to its form, to be sent again by the teacher', async () => {
  const { calls } = start(
    '/materials?tag=2&tab=tasks',
    [
      task(7, 'failed', {
        prompt: '切成兩半',
        source_material_id: 1,
        error: '生成服務忙碌',
      }),
    ],
    { 'GET /api/materials/1': { status: 200, body: APPLE } },
  )
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  await waitFor(() => expect(calls.some((call) => call.path === '/api/materials/1')).toBe(true))
  await act(async () => {})
  fireEvent.click(taskList().getByRole('button', { name: '再試一次' }))

  await waitFor(() => expect(address()).toBe('/materials?tag=2&tab=image'))
  expect(screen.getByRole('textbox', { name: '描述要怎麼修改' })).toHaveValue('切成兩半')
  expect(screen.getByText('來源圖片：紅蘋果')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '描述要怎麼修改' })).toHaveFocus()
  expect(posted(calls)).toHaveLength(0)
})

test('after a generation starts the form is ready for the next, with a way to its task', async () => {
  const { routes } = start('/materials?tag=2&tab=image')
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  const prompt = screen.getByRole('textbox', { name: '描述要生成的圖片' })
  fireEvent.change(prompt, { target: { value: '紅蘋果' } })
  routes['POST /api/generations'] = STARTED
  routes['GET /api/generations'] = {
    status: 200,
    body: { items: [task(7, 'running'), task(6, 'running', { prompt: '先前的' })] },
  }
  fireEvent.click(generateButton())
  await page().findByRole('status')

  expect(prompt).toHaveFocus()
  fireEvent.change(prompt, { target: { value: '下一張' } })
  const scrolled = vi.fn()
  Element.prototype.scrollIntoView = scrolled
  fireEvent.click(screen.getByRole('link', { name: '查看任務' }))
  await waitFor(() => expect(address()).toBe('/materials?tag=2&tab=tasks'))

  const shown = (await taskList().findByText('紅蘋果')).closest('li')!
  expect(shown).toHaveFocus()
  expect(scrolled.mock.contexts).toContain(shown)

  // What was being written for the next one is still in the form.
  fireEvent.click(screen.getByRole('link', { name: '生成圖片' }))
  expect(screen.getByRole('textbox', { name: '描述要生成的圖片' })).toHaveValue('下一張')
})

test('ten generations in a row each leave the teacher on the form', async () => {
  const { routes, calls } = start('/materials?tag=2&tab=image')
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  routes['POST /api/generations'] = STARTED
  const prompt = screen.getByRole('textbox', { name: '描述要生成的圖片' })
  for (let n = 1; n <= 10; n++) {
    fireEvent.change(prompt, { target: { value: `第 ${n} 張` } })
    fireEvent.click(generateButton())
    await waitFor(() => expect(posted(calls)).toHaveLength(n))
    await waitFor(() => expect(prompt).toHaveValue(''))
    await waitFor(() => expect(prompt).toBeEnabled())
  }

  expect(address()).toBe('/materials?tag=2&tab=image')
  expect(new Set(posted(calls).map((call) => call.headers['Idempotency-Key'])).size).toBe(10)
})

test('a result whose source picture cannot be read starts out private', async () => {
  // Nothing answers for the picture: whether it was private is not known.
  const { calls } = start('/materials?tag=2&tab=tasks', [
    task(7, 'ready', { output: 'model', prompt: '胡蘿蔔', source_material_id: 3 }),
    task(8, 'failed', { prompt: '切成兩半', source_material_id: 3 }),
  ])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  expect(taskList().getByRole('checkbox', { name: '只有我能用' })).toBeChecked()

  // Once it is known that it cannot be read, the task is tried again without it.
  await waitFor(() => expect(taskList().getByRole('button', { name: '再試一次' })).toBeEnabled())
  expect(taskList().getByRole('checkbox', { name: '只有我能用' })).toBeChecked()
  fireEvent.click(taskList().getByRole('button', { name: '再試一次' }))
  await waitFor(() => expect(address()).toBe('/materials?tag=2&tab=image'))
  expect(screen.getByRole('textbox', { name: '描述要生成的圖片' })).toHaveValue('切成兩半')
  expect(calls.filter((call) => call.path === '/api/materials/3')).toHaveLength(1)
})

test('a question about a task is dropped when the task has moved on', async () => {
  const { routes } = start('/materials?tag=2&tab=tasks', [task(7, 'running')])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  fireEvent.click(taskList().getByRole('button', { name: '取消' }))
  expect(taskList().getByRole('button', { name: '確認取消' })).toBeInTheDocument()

  // Something else is sent, and the tasks read after it show this one finished.
  routes['GET /api/generations'] = {
    status: 200,
    body: { items: [task(7, 'ready', { has_image: true })] },
  }
  fireEvent.click(screen.getByRole('button', { name: '文具的更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '重新命名' }))
  fireEvent.change(screen.getByRole('textbox', { name: '種類名稱' }), {
    target: { value: '文具類' },
  })
  routes['PATCH /api/tags/5'] = { status: 200, body: { ...TAGS[2], name: '文具類' } }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))

  expect(await taskList().findByRole('button', { name: '確認加入素材庫' })).toBeInTheDocument()
  expect(taskList().queryByRole('button', { name: /^確認(取消|移除)$/ })).toBeNull()
  expect(taskList().getByRole('button', { name: '移除' })).toBeInTheDocument()
})

test('a list of tasks that arrives after a newer one does not bring a removed task back', async () => {
  const { routes } = start('/materials?tag=2&tab=tasks', [
    task(4, 'failed', { prompt: '第一個' }),
    task(5, 'failed', { prompt: '第二個' }),
  ])
  await screen.findByRole('heading', { level: 2, name: '水果類' })
  routes['DELETE /api/generations/4'] = { status: 204 }
  routes['DELETE /api/generations/5'] = { status: 204 }
  const card = (prompt: string) => within(taskList().getByText(prompt).closest('li')!)

  routes['GET /api/generations'] = {
    status: 200,
    body: { items: [task(5, 'failed', { prompt: '第二個' })] },
  }
  const letGo = holdReply('/api/generations')
  fireEvent.click(card('第一個').getByRole('button', { name: '移除' }))
  fireEvent.click(card('第一個').getByRole('button', { name: '確認移除' }))
  await page().findByRole('status')

  routes['GET /api/generations'] = { status: 200, body: { items: [] } }
  fireEvent.click(card('第二個').getByRole('button', { name: '移除' }))
  await waitFor(() =>
    expect(card('第二個').getByRole('button', { name: '確認移除' })).toBeEnabled(),
  )
  fireEvent.click(card('第二個').getByRole('button', { name: '確認移除' }))
  expect(await taskList().findByText('目前沒有生成任務')).toBeInTheDocument()
  await act(letGo)

  expect(taskList().getByText('目前沒有生成任務')).toBeInTheDocument()
})
