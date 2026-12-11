import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { AuthProvider } from './auth.tsx'
import { MaterialsPage, step } from './materials.tsx'
import type { Sending } from './materials.tsx'
import { fakeServer, fakeUploads, holdReply } from './test-server.ts'

// The real viewer needs WebGL, which the test environment does not have.
vi.mock('@google/model-viewer', () => ({}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const TAGS = [
  { id: 1, name: '蔬菜類', is_system: true, created_by: null, material_count: 0 },
  { id: 2, name: '水果類', is_system: true, created_by: null, material_count: 2 },
  { id: 5, name: '文具', is_system: false, created_by: 'Teacher001', material_count: 0 },
  { id: 6, name: '玩具', is_system: false, created_by: 'Teacher001', material_count: 1 },
  { id: 7, name: '別人的', is_system: false, created_by: 'Teacher002', material_count: 0 },
]

const material = (id: number, name: string, extra: object = {}) => ({
  id,
  tag_id: 2,
  type: 'image',
  name,
  is_private: false,
  created_by: 'Teacher001',
  ...extra,
})

const pageOf = (items: object[], total = items.length, page = 1) => ({
  status: 200,
  body: { items, total, page, page_size: 50 },
})

function start(materials = pageOf([material(1, '蘋果')]), generations: object[] = []) {
  const routes: Parameters<typeof fakeServer>[0] = {
    'GET /api/auth/me': { status: 200, body: { username: 'Teacher001' } },
    'GET /api/tags': { status: 200, body: { items: TAGS } },
    'GET /api/generations': { status: 200, body: { items: generations } },
    'GET /api/materials?page=1': materials,
  }
  const calls = fakeServer(routes)
  render(
    <AuthProvider>
      <MaterialsPage />
    </AuthProvider>,
  )
  return { routes, calls }
}

const paths = (calls: { method: string; path: string }[]) =>
  calls.map((call) => `${call.method} ${call.path}`)

test('shows thumbnails with name, tag and creator, and marks private ones', async () => {
  start(
    pageOf([
      material(1, '蘋果'),
      material(2, '香蕉', { created_by: 'Teacher002' }),
      material(3, '芭樂', { is_private: true }),
    ]),
  )

  const image = await screen.findByRole('img', { name: '蘋果' })
  expect(image).toHaveAttribute('src', '/api/materials/1/thumbnail')
  const cards = screen.getAllByRole('listitem').filter((item) => within(item).queryByRole('img'))
  await waitFor(() => expect(cards[0]).toHaveTextContent('水果類（Teacher001）'))
  expect(cards[1]).toHaveTextContent('水果類（Teacher002）')
  expect(cards[2]).toHaveTextContent('只有我能用')
})

test('only the creator gets rename, share and delete buttons', async () => {
  start(
    pageOf([
      material(1, '蘋果'),
      material(2, '香蕉', { created_by: 'Teacher002' }),
      material(3, '芭樂', { is_private: true }),
    ]),
  )
  await screen.findByRole('img', { name: '蘋果' })
  const card = (name: string) => screen.getByRole('img', { name }).closest('li')!

  await waitFor(() =>
    expect(within(card('蘋果')).getByRole('button', { name: '改名' })).toBeVisible(),
  )
  expect(within(card('蘋果')).queryByRole('button', { name: '改為共用' })).toBeNull()
  expect(within(card('香蕉')).queryByRole('button', { name: /改名|改為共用|刪除/ })).toBeNull()
  expect(within(card('芭樂')).getByRole('button', { name: '改為共用' })).toBeVisible()
})

test('filters, search and paging ask the server for the matching page', async () => {
  const { routes, calls } = start(pageOf([material(1, '蘋果')], 120))
  await screen.findByRole('img', { name: '蘋果' })
  expect(screen.getByText('第 1 / 3 頁，共 120 個')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '上一頁' })).toBeDisabled()

  routes['GET /api/materials?page=2'] = pageOf([material(2, '香蕉')], 120, 2)
  fireEvent.click(screen.getByRole('button', { name: '下一頁' }))
  await screen.findByRole('img', { name: '香蕉' })

  routes['GET /api/materials?page=1&tag_id=2'] = pageOf([])
  fireEvent.change(screen.getByLabelText('依種類篩選'), { target: { value: '2' } })
  expect(await screen.findByText('沒有符合的素材。')).toBeInTheDocument()

  routes['GET /api/materials?page=1&tag_id=2&q=%E8%98%8B'] = pageOf([])
  fireEvent.change(screen.getByLabelText('搜尋名稱'), { target: { value: '蘋' } })
  fireEvent.click(screen.getByRole('button', { name: '搜尋' }))

  routes['GET /api/materials?page=1&tag_id=2&q=%E8%98%8B&mine=true'] = pageOf([])
  fireEvent.click(screen.getByLabelText('只看我建立的'))

  routes['GET /api/materials?page=1&tag_id=2&type=image&q=%E8%98%8B&mine=true'] = pageOf([])
  fireEvent.change(screen.getByLabelText('依類型篩選'), { target: { value: 'image' } })

  await waitFor(() =>
    expect(paths(calls).at(-1)).toBe(
      'GET /api/materials?page=1&tag_id=2&type=image&q=%E8%98%8B&mine=true',
    ),
  )
})

test('a list that arrives after a newer filter was chosen is ignored', async () => {
  const { routes } = start()
  await screen.findByRole('img', { name: '蘋果' })
  routes['GET /api/materials?page=1&tag_id=1'] = pageOf([material(4, '高麗菜', { tag_id: 1 })])
  routes['GET /api/materials?page=1&tag_id=2'] = pageOf([material(2, '香蕉')])
  const letGo = holdReply('/api/materials?page=1&tag_id=1')

  fireEvent.change(screen.getByLabelText('依種類篩選'), { target: { value: '1' } })
  fireEvent.change(screen.getByLabelText('依種類篩選'), { target: { value: '2' } })
  await screen.findByRole('img', { name: '香蕉' })
  await act(letGo)

  expect(screen.getByRole('img', { name: '香蕉' })).toBeInTheDocument()
  expect(screen.queryByRole('img', { name: '高麗菜' })).toBeNull()
})

test('deleting the only material on the last page goes back to the new last page', async () => {
  const { routes } = start(pageOf([material(1, '蘋果')], 51))
  await screen.findByRole('img', { name: '蘋果' })
  routes['GET /api/materials?page=2'] = pageOf([material(3, '芭樂')], 51, 2)
  fireEvent.click(screen.getByRole('button', { name: '下一頁' }))
  await screen.findByText('第 2 / 2 頁，共 51 個')

  routes['DELETE /api/materials/3'] = { status: 204 }
  routes['GET /api/materials?page=2'] = pageOf([], 50, 2)
  routes['GET /api/materials?page=1'] = pageOf([material(1, '蘋果')], 50)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await waitFor(() => expect(screen.getByRole('button', { name: '刪除' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '刪除' }))

  expect(await screen.findByText('第 1 / 1 頁，共 50 個')).toBeInTheDocument()
  expect(screen.getByRole('img', { name: '蘋果' })).toBeInTheDocument()
})

test('uploading shows progress, sends the form once and reloads the list', async () => {
  const uploads = fakeUploads()
  const { routes, calls } = start(pageOf([]))
  await screen.findByText('沒有符合的素材。')
  const file = new File(['pixels'], '紅蘋果.png', { type: 'image/png' })

  fireEvent.change(screen.getByLabelText(/圖片檔/), { target: { files: [file] } })
  expect(screen.getByLabelText('名稱')).toHaveValue('紅蘋果')
  fireEvent.change(screen.getByLabelText('種類'), { target: { value: '2' } })
  fireEvent.click(screen.getByLabelText('只有我能用'))
  const form = screen.getByRole('button', { name: '上傳' }).closest('form')!
  fireEvent.submit(form)
  fireEvent.submit(form)

  await waitFor(() => expect(uploads).toHaveLength(1))
  expect(screen.getByRole('button', { name: '上傳' })).toBeDisabled()
  act(() => uploads[0].progress(30, 60))
  expect(screen.getByLabelText('上傳進度')).toHaveValue(0.5)

  routes['GET /api/materials?page=1'] = pageOf([material(9, '紅蘋果', { is_private: true })])
  act(() => uploads[0].respond(201, material(9, '紅蘋果')))

  expect(await screen.findByRole('img', { name: '紅蘋果' })).toBeInTheDocument()
  expect(screen.queryByLabelText('上傳進度')).toBeNull()
  expect(screen.getByLabelText('名稱')).toHaveValue('')
  expect(uploads).toHaveLength(1)
  const sent = uploads[0]
  expect(sent.path).toBe('/api/materials')
  expect(sent.headers['X-CSRF-Protection']).toBe('1')
  expect(sent.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
  expect(sent.form.get('file')).toBe(file)
  expect(Object.fromEntries([...sent.form].filter(([key]) => key !== 'file'))).toEqual({
    tag_id: '2',
    name: '紅蘋果',
    is_private: 'true',
  })
  expect(paths(calls).filter((path) => path === 'GET /api/tags')).toHaveLength(2)
})

test('a rejected upload shows the reason; a network failure keeps the key for the retry', async () => {
  const uploads = fakeUploads()
  start(pageOf([]))
  await screen.findByText('沒有符合的素材。')
  fireEvent.change(screen.getByLabelText(/圖片檔/), {
    target: { files: [new File(['x'], 'a.png')] },
  })
  fireEvent.change(screen.getByLabelText('種類'), { target: { value: '1' } })
  // submit() skips jsdom's form validation, which does not see files set by a test.
  const send = () => fireEvent.submit(screen.getByRole('button', { name: '上傳' }).closest('form')!)

  send()
  await waitFor(() => expect(uploads).toHaveLength(1))
  act(() => uploads[0].fail())
  expect(await screen.findByRole('alert')).toHaveTextContent('連線失敗，請再試一次')

  send()
  await waitFor(() => expect(uploads).toHaveLength(2))
  act(() => uploads[1].respond(413, { code: 'file_too_large', message: '檔案超過 10 MB 的上限' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('檔案超過 10 MB 的上限')

  send()
  await waitFor(() => expect(uploads).toHaveLength(3))
  act(() => uploads[2].respond(413, '<html>Request Entity Too Large</html>'))
  expect(await screen.findByRole('alert')).toHaveTextContent('上傳失敗，請確認檔案大小後再試一次')

  send()
  await waitFor(() => expect(uploads).toHaveLength(4))
  act(() => uploads[3].respond(502, '<html>Bad Gateway</html>'))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('上傳失敗，請再試一次'))

  const keys = uploads.map((upload) => upload.headers['Idempotency-Key'])
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).not.toBe(keys[1])
})

test('rename, share and delete ask first and then call the API', async () => {
  const { routes, calls } = start(pageOf([material(3, '芭樂', { is_private: true })]))
  routes['PATCH /api/materials/3'] = { status: 200, body: material(3, '芭樂') }
  routes['DELETE /api/materials/3'] = { status: 204 }
  const prompt = vi.spyOn(window, 'prompt')
  const confirm = vi.spyOn(window, 'confirm')
  const click = async (name: string) => {
    await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name }))
  }
  await screen.findByRole('img', { name: '芭樂' })

  prompt.mockReturnValueOnce(null).mockReturnValueOnce('芭樂').mockReturnValueOnce('紅心芭樂')
  await click('改名')
  await click('改名')
  await click('改名')
  const patches = () => calls.filter((call) => call.method === 'PATCH')
  await waitFor(() => expect(patches().at(-1)?.body).toEqual({ name: '紅心芭樂' }))

  confirm.mockReturnValueOnce(false).mockReturnValueOnce(true)
  await click('改為共用')
  await click('改為共用')
  await waitFor(() => expect(patches().at(-1)?.body).toEqual({ is_private: false }))
  expect(confirm.mock.calls[0][0]).toContain('不能改回')

  confirm.mockReturnValueOnce(false).mockReturnValueOnce(true)
  await click('刪除')
  await click('刪除')
  await waitFor(() => expect(paths(calls)).toContain('DELETE /api/materials/3'))

  expect(paths(calls).filter((path) => !path.startsWith('GET'))).toEqual([
    'PATCH /api/materials/3',
    'PATCH /api/materials/3',
    'DELETE /api/materials/3',
  ])
})

test('tags: add one, and delete only my own empty tags after confirming', async () => {
  const { routes, calls } = start()
  routes['POST /api/tags'] = { status: 201, body: {} }
  routes['DELETE /api/tags/5'] = { status: 204 }
  const confirm = vi.spyOn(window, 'confirm')
  await screen.findByText('文具（0 個素材）')

  expect(screen.getByRole('button', { name: '刪除 文具' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: '刪除 玩具' })).toBeNull()
  expect(screen.getByText('還有素材，不能刪除')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '刪除 別人的' })).toBeNull()
  expect(screen.queryByRole('button', { name: '刪除 水果類' })).toBeNull()

  fireEvent.change(screen.getByLabelText('新種類的名稱'), { target: { value: '餐具' } })
  fireEvent.click(screen.getByRole('button', { name: '新增種類' }))
  await waitFor(() => expect(screen.getByLabelText('新種類的名稱')).toHaveValue(''))
  const post = calls.find((call) => call.method === 'POST')
  expect(post?.body).toEqual({ name: '餐具' })
  expect(post?.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)

  confirm.mockReturnValueOnce(false).mockReturnValueOnce(true)
  fireEvent.click(screen.getByRole('button', { name: '刪除 文具' }))
  expect(paths(calls)).not.toContain('DELETE /api/tags/5')
  fireEvent.click(screen.getByRole('button', { name: '刪除 文具' }))
  await waitFor(() => expect(paths(calls)).toContain('DELETE /api/tags/5'))
})

test('a refusal from the server is shown', async () => {
  const { routes } = start()
  routes['POST /api/tags'] = {
    status: 409,
    body: { code: 'tag_name_taken', message: '已經有名為「文具」的種類' },
  }
  await screen.findByText('文具（0 個素材）')

  fireEvent.change(screen.getByLabelText('新種類的名稱'), { target: { value: '文具' } })
  fireEvent.click(screen.getByRole('button', { name: '新增種類' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('已經有名為「文具」的種類')
})

const generation = (id: number, status: string, extra: object = {}) => ({
  id,
  prompt: '紅蘋果',
  source_material_id: 1,
  has_image: false,
  status,
  error: '',
  size_bytes: 0,
  triangles: 0,
  ...extra,
})
const generationsOf = (...items: object[]) => ({ status: 200, body: { items } })

test('generates a model from a picture, follows it, and confirms it with a name', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { routes, calls } = start(
    pageOf([material(1, '蘋果'), material(2, '蘋果模型', { type: 'model' })]),
  )
  await screen.findByText('蘋果')
  expect(screen.getAllByRole('button', { name: '用這張圖生成模型' })).toHaveLength(1)
  expect(screen.queryByRole('region', { name: '待確認的生成結果' })).toBeNull()

  routes['POST /api/generations'] = { status: 201, body: generation(9, 'running') }
  routes['GET /api/generations'] = generationsOf(generation(9, 'running'))
  fireEvent.click(screen.getByRole('button', { name: '用這張圖生成模型' }))
  expect(screen.getByText('用圖片「蘋果」生成模型。')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('描述要生成的物品'), { target: { value: '紅蘋果' } })
  fireEvent.click(screen.getByRole('button', { name: '開始生成' }))
  const pending = within(await screen.findByRole('region', { name: '待確認的生成結果' }))
  expect(pending.getByText('生成中…')).toBeInTheDocument()
  const post = calls.find((call) => call.method === 'POST')
  expect(post?.body).toEqual({
    prompt: '紅蘋果',
    source_material_id: 1,
    tag_id: 2,
    output: 'model',
  })
  expect(post?.headers['Idempotency-Key']).toBeTruthy()

  routes['GET /api/generations'] = generationsOf(
    generation(9, 'ready', { size_bytes: 2621440, triangles: 1234 }),
  )
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(await pending.findByText('1234 個三角面，2.5 MB')).toBeInTheDocument()
  expect(pending.getByRole('link', { name: '下載模型' })).toHaveAttribute(
    'href',
    '/api/generations/9/file',
  )
  fireEvent.click(pending.getByRole('button', { name: '預覽模型' }))
  expect(document.querySelector('model-viewer')).toHaveAttribute('src', '/api/generations/9/file')
  fireEvent.click(pending.getByRole('button', { name: '收起預覽' }))
  expect(document.querySelector('model-viewer')).toBeNull()

  routes['POST /api/generations/9/confirm'] = { status: 201, body: material(3, '蘋果模型') }
  routes['GET /api/generations'] = generationsOf()
  expect(pending.getByLabelText('模型名稱')).toHaveValue('紅蘋果')
  fireEvent.change(pending.getByLabelText('模型名稱'), { target: { value: '蘋果模型' } })
  fireEvent.click(pending.getByRole('button', { name: '確認加入素材庫' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: '待確認的生成結果' })).toBeNull())
  expect(calls.find((call) => call.path === '/api/generations/9/confirm')?.body).toEqual({
    name: '蘋果模型',
  })
  vi.useRealTimers()
})

test('a failed generation shows why and can be removed', async () => {
  const { routes, calls } = start(undefined, [
    generation(4, 'failed', { error: '生成的模型不符合素材規格：25000 個三角面，超過 20000 個' }),
  ])
  routes['DELETE /api/generations/4'] = { status: 204 }
  const pending = within(await screen.findByRole('region', { name: '待確認的生成結果' }))
  expect(pending.getByText(/25000 個三角面/)).toBeInTheDocument()

  routes['GET /api/generations'] = generationsOf()
  fireEvent.click(pending.getByRole('button', { name: '取消' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: '待確認的生成結果' })).toBeNull())
  expect(paths(calls)).toContain('DELETE /api/generations/4')
})

test('a pending list that arrives after a newer one does not bring a removed row back', async () => {
  const { routes } = start(undefined, [
    generation(4, 'failed', { error: '第一個失敗' }),
    generation(5, 'failed', { error: '第二個失敗' }),
  ])
  routes['DELETE /api/generations/4'] = { status: 204 }
  routes['DELETE /api/generations/5'] = { status: 204 }
  const pending = within(await screen.findByRole('region', { name: '待確認的生成結果' }))
  const cancel = (error: string) =>
    within(pending.getByText(error).closest('li')!).getByRole('button', { name: '取消' })

  routes['GET /api/generations'] = generationsOf(generation(5, 'failed', { error: '第二個失敗' }))
  const letGo = holdReply('/api/generations')
  fireEvent.click(cancel('第一個失敗'))
  await waitFor(() => expect(cancel('第二個失敗')).toBeEnabled())
  routes['GET /api/generations'] = generationsOf()
  fireEvent.click(cancel('第二個失敗'))
  await waitFor(() => expect(screen.queryByRole('region', { name: '待確認的生成結果' })).toBeNull())
  await act(letGo)

  expect(screen.queryByRole('region', { name: '待確認的生成結果' })).toBeNull()
})

test('generates from a description alone: the picture is reviewed before the model', async () => {
  const { routes, calls } = start()
  await screen.findByText('文具（0 個素材）')
  routes['POST /api/generations'] = { status: 201, body: generation(7, 'running') }
  const fromText = { source_material_id: null }
  routes['GET /api/generations'] = generationsOf(
    generation(7, 'review', { ...fromText, has_image: true }),
  )

  fireEvent.change(screen.getByLabelText('描述要生成的物品'), { target: { value: '紅蘋果' } })
  fireEvent.change(screen.getByLabelText('模型的種類'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: '開始生成' }))
  const pending = within(await screen.findByRole('region', { name: '待確認的生成結果' }))
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
    prompt: '紅蘋果',
    source_material_id: null,
    tag_id: 2,
    output: 'model',
  })
  expect(pending.getByAltText('生成的圖片')).toHaveAttribute('src', '/api/generations/7/image')
  expect(screen.getByLabelText('描述要生成的物品')).toHaveValue('')

  routes['POST /api/generations/7/model'] = { status: 204 }
  routes['GET /api/generations'] = generationsOf(generation(7, 'running', fromText))
  fireEvent.click(pending.getByRole('button', { name: '用這張圖生成模型' }))
  expect(await pending.findByText('生成中…')).toBeInTheDocument()
  expect(paths(calls)).toContain('POST /api/generations/7/model')
})

test('generates a picture from text, and one from a picture in the library', async () => {
  const { routes, calls } = start()
  await screen.findByText('文具（0 個素材）')
  const picture = { output: 'image', source_material_id: null }
  routes['POST /api/generations'] = { status: 201, body: generation(8, 'running', picture) }
  routes['GET /api/generations'] = generationsOf(
    generation(8, 'ready', { ...picture, has_image: true, size_bytes: 1024 }),
  )

  fireEvent.click(screen.getByRole('radio', { name: '圖片' }))
  fireEvent.change(screen.getByLabelText('描述要生成的物品'), { target: { value: '戴帽子的貓' } })
  fireEvent.change(screen.getByLabelText('圖片的種類'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: '開始生成' }))
  const pending = within(await screen.findByRole('region', { name: '待確認的生成結果' }))
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
    prompt: '戴帽子的貓',
    source_material_id: null,
    tag_id: 2,
    output: 'image',
  })
  expect(pending.getByAltText('生成的圖片')).toHaveAttribute('src', '/api/generations/8/image')
  expect(pending.queryByRole('button', { name: '預覽模型' })).toBeNull()
  expect(pending.queryByRole('button', { name: '用這張圖生成模型' })).toBeNull()
  routes['POST /api/generations/8/confirm'] = { status: 201, body: material(4, '貓') }
  routes['GET /api/generations'] = generationsOf()
  fireEvent.change(pending.getByLabelText('圖片名稱'), { target: { value: '貓' } })
  fireEvent.click(pending.getByRole('button', { name: '確認加入素材庫' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: '待確認的生成結果' })).toBeNull())
  expect(calls.find((call) => call.path === '/api/generations/8/confirm')?.body).toEqual({
    name: '貓',
  })

  fireEvent.click(screen.getByRole('button', { name: '用這張圖生成圖片' }))
  expect(screen.getByText('依描述修改圖片「蘋果」，存成新的圖片；原圖不會變。')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('描述要生成的物品'), { target: { value: '變成綠色' } })
  fireEvent.click(screen.getByRole('button', { name: '開始生成' }))
  await waitFor(() =>
    expect(
      calls.filter((call) => call.path === '/api/generations' && call.method === 'POST'),
    ).toHaveLength(2),
  )
  expect(calls.filter((call) => call.method === 'POST').at(-1)?.body).toEqual({
    prompt: '變成綠色',
    source_material_id: 1,
    tag_id: 2,
    output: 'image',
  })
})

const idle: Sending = { status: 'idle', error: null }
const working: Sending = { status: 'working' }
const uploading: Sending = { status: 'uploading', progress: 0 }

test('a request starts only when nothing is being sent, and clears the last error', () => {
  const failed: Sending = { status: 'idle', error: '名稱重複' }
  expect(step(failed, { type: 'started' })).toEqual(working)
  expect(step(failed, { type: 'uploadStarted' })).toEqual(uploading)
  expect(step(working, { type: 'started' })).toBe(working)
  expect(step(working, { type: 'uploadStarted' })).toBe(working)
  expect(step(uploading, { type: 'started' })).toBe(uploading)
  expect(step(uploading, { type: 'uploadStarted' })).toBe(uploading)
})

test('only an upload has progress', () => {
  expect(step(uploading, { type: 'progressed', progress: 0.5 })).toEqual({
    status: 'uploading',
    progress: 0.5,
  })
  expect(step(working, { type: 'progressed', progress: 0.5 })).toBe(working)
  expect(step(idle, { type: 'progressed', progress: 0.5 })).toBe(idle)
})

test('a request or an upload ends with nothing to say or with its error', () => {
  for (const sending of [working, uploading]) {
    expect(step(sending, { type: 'succeeded' })).toEqual(idle)
    expect(step(sending, { type: 'failed', error: '名稱重複' })).toEqual({
      status: 'idle',
      error: '名稱重複',
    })
  }
  expect(step(idle, { type: 'succeeded' })).toBe(idle)
  expect(step(idle, { type: 'failed', error: '名稱重複' })).toBe(idle)
})

test('a list that fails to load says so only when nothing is being sent', () => {
  expect(step(idle, { type: 'loadFailed', error: '連線失敗' })).toEqual({
    status: 'idle',
    error: '連線失敗',
  })
  expect(step(working, { type: 'loadFailed', error: '連線失敗' })).toBe(working)
  expect(step(uploading, { type: 'loadFailed', error: '連線失敗' })).toBe(uploading)
})
