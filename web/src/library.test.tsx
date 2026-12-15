import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuthProvider } from './auth.tsx'
import { LibraryPage } from './library.tsx'
import { fakeServer } from './test-server.ts'

beforeEach(() => {
  // jsdom has no layout, so it has nothing to scroll.
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const TAGS = [
  { id: 1, name: '蔬菜類', is_system: true, created_by: null, material_count: 0 },
  { id: 2, name: '水果類', is_system: true, created_by: null, material_count: 2 },
  { id: 5, name: '文具', is_system: false, created_by: 'Teacher001', material_count: 0 },
]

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

const address = () => screen.getByRole('status').textContent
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
  expect(address()).toBe('/materials-next')
  expect(screen.queryByRole('alert')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '上一頁' }))
  expect(address()).toBe('/')
})

test('an address written another way is rewritten the one way', async () => {
  start('/materials-next?tab=tasks&x=1&tag=2')

  expect(await screen.findByRole('heading', { level: 2, name: '水果類' })).toBeInTheDocument()
  expect(address()).toBe('/materials-next?tag=2&tab=tasks')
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
