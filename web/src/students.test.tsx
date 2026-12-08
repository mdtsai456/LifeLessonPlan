import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { StudentsPage } from './students.tsx'
import { fakeServer } from './test-server.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const student = (n: number, name = `學生${n}`) => ({
  id: n,
  code: `Teacher001Student${String(n).padStart(3, '0')}`,
  display_name: name,
})

const list = (count: number) => ({
  status: 200,
  body: { items: Array.from({ length: count }, (_, i) => student(i + 1)), max_students: 40 },
})

function typeNewName(name: string) {
  fireEvent.change(screen.getByLabelText('新學生的顯示名稱'), { target: { value: name } })
}

test('lists students with their codes and the count against the limit', async () => {
  fakeServer({ 'GET /api/students': list(2) })
  render(<StudentsPage />, { wrapper: MemoryRouter })

  expect(screen.getByText('載入中…')).toBeInTheDocument()
  expect(await screen.findByText('學生1')).toBeInTheDocument()
  expect(screen.getByText('Teacher001Student002')).toBeInTheDocument()
  expect(screen.getByRole('heading')).toHaveTextContent('學生（2 / 40）')
})

test('adding a student sends an idempotency key and shows the new student', async () => {
  const calls = fakeServer({
    'GET /api/students': list(0),
    'POST /api/students': { status: 201, body: student(1, '小明') },
  })
  render(<StudentsPage />, { wrapper: MemoryRouter })
  await screen.findByRole('heading')

  typeNewName('小明')
  fireEvent.click(screen.getByRole('button', { name: '新增學生' }))

  expect(await screen.findByText('Teacher001Student001')).toBeInTheDocument()
  expect(screen.getByLabelText('新學生的顯示名稱')).toHaveValue('')
  const post = calls.find((call) => call.method === 'POST')
  expect(post?.body).toEqual({ display_name: '小明' })
  expect(post?.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
})

test('a second click while the request is running does not send it twice', async () => {
  const calls = fakeServer({
    'GET /api/students': list(0),
    'POST /api/students': { status: 201, body: student(1, '小明') },
  })
  render(<StudentsPage />, { wrapper: MemoryRouter })
  await screen.findByRole('heading')
  typeNewName('小明')
  const form = screen.getByRole('button', { name: '新增學生' }).closest('form')!

  fireEvent.submit(form)
  fireEvent.submit(form)

  await screen.findByText('Teacher001Student001')
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
})

test('a retry after a network failure reuses the key; a new submission gets a new one', async () => {
  const routes: Parameters<typeof fakeServer>[0] = { 'GET /api/students': list(0) }
  const calls = fakeServer(routes)
  render(<StudentsPage />, { wrapper: MemoryRouter })
  await screen.findByRole('heading')
  typeNewName('小明')

  fireEvent.click(screen.getByRole('button', { name: '新增學生' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('連線失敗，請再試一次')
  expect(screen.getByLabelText('新學生的顯示名稱')).toHaveValue('小明')

  routes['POST /api/students'] = { status: 201, body: student(1, '小明') }
  fireEvent.click(screen.getByRole('button', { name: '新增學生' }))
  await screen.findByText('Teacher001Student001')

  routes['POST /api/students'] = { status: 201, body: student(2, '小華') }
  typeNewName('小華')
  fireEvent.click(screen.getByRole('button', { name: '新增學生' }))
  await screen.findByText('Teacher001Student002')

  const keys = calls
    .filter((call) => call.method === 'POST')
    .map((call) => call.headers['Idempotency-Key'])
  expect(keys).toHaveLength(3)
  expect(keys[0]).toBe(keys[1])
  expect(keys[2]).not.toBe(keys[1])
})

test('a refusal from the server is shown', async () => {
  fakeServer({
    'GET /api/students': list(1),
    'POST /api/students': {
      status: 409,
      body: { code: 'student_code_exhausted', message: '學生代碼已用完，請聯絡工程師' },
    },
  })
  render(<StudentsPage />, { wrapper: MemoryRouter })
  await screen.findByRole('heading')

  typeNewName('小明')
  fireEvent.click(screen.getByRole('button', { name: '新增學生' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('學生代碼已用完，請聯絡工程師')
})

test('at the limit all 40 are listed and adding is disabled', async () => {
  fakeServer({ 'GET /api/students': list(40) })
  render(<StudentsPage />, { wrapper: MemoryRouter })

  expect(await screen.findByText('學生40')).toBeInTheDocument()
  expect(screen.getAllByRole('listitem')).toHaveLength(40)
  expect(screen.getByRole('button', { name: '新增學生' })).toBeDisabled()
  expect(screen.getByText('已達人數上限，刪除學生後才能新增。')).toBeInTheDocument()
})

test('renaming saves the new name; cancelling leaves it alone', async () => {
  const calls = fakeServer({
    'GET /api/students': list(2),
    'PATCH /api/students/2': { status: 200, body: student(2, '新名字') },
  })
  render(<StudentsPage />, { wrapper: MemoryRouter })
  const rows = await screen.findAllByRole('listitem')

  fireEvent.click(within(rows[0]).getByRole('button', { name: '改名' }))
  fireEvent.click(within(rows[0]).getByRole('button', { name: '取消' }))
  expect(within(rows[0]).getByText('學生1')).toBeInTheDocument()

  fireEvent.click(within(rows[1]).getByRole('button', { name: '改名' }))
  fireEvent.change(screen.getByLabelText('Teacher001Student002 的顯示名稱'), {
    target: { value: '新名字' },
  })
  fireEvent.click(within(rows[1]).getByRole('button', { name: '儲存' }))

  expect(await screen.findByText('新名字')).toBeInTheDocument()
  expect(calls.at(-1)?.body).toEqual({ display_name: '新名字' })
  expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1)
})

test('deleting asks first and does nothing when declined', async () => {
  const calls = fakeServer({ 'GET /api/students': list(1) })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  render(<StudentsPage />, { wrapper: MemoryRouter })

  fireEvent.click(await screen.findByRole('button', { name: '刪除' }))

  expect(confirm.mock.calls[0][0]).toContain('學生1')
  expect(confirm.mock.calls[0][0]).toContain('Teacher001Student001')
  expect(calls).toHaveLength(1)
  expect(screen.getByText('學生1')).toBeInTheDocument()
})

test('deleting after confirming removes the student from the list', async () => {
  const calls = fakeServer({
    'GET /api/students': list(2),
    'DELETE /api/students/1': { status: 204 },
  })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  render(<StudentsPage />, { wrapper: MemoryRouter })

  fireEvent.click((await screen.findAllByRole('button', { name: '刪除' }))[0])

  await waitFor(() => expect(screen.queryByText('學生1')).not.toBeInTheDocument())
  expect(screen.getByText('學生2')).toBeInTheDocument()
  expect(screen.getByRole('heading')).toHaveTextContent('學生（1 / 40）')
  expect(calls.at(-1)?.method).toBe('DELETE')
})

test('a failure to load the list is shown', async () => {
  fakeServer({})
  render(<StudentsPage />, { wrapper: MemoryRouter })
  expect(await screen.findByRole('alert')).toHaveTextContent('連線失敗，請再試一次')
})

test('a pasted list is sent as one request without blank lines', async () => {
  const calls = fakeServer({
    'GET /api/students': list(1),
    'POST /api/students/batch': {
      status: 201,
      body: { items: [student(2, '小華'), student(3, '小美')] },
    },
  })
  render(<StudentsPage />, { wrapper: MemoryRouter })
  await screen.findByRole('heading')
  const box = screen.getByLabelText('名單，一行一個顯示名稱')
  expect(screen.getByRole('button', { name: '建立 0 位學生' })).toBeDisabled()

  fireEvent.change(box, { target: { value: ' 小華 \n\n小美\n' } })
  fireEvent.click(screen.getByRole('button', { name: '建立 2 位學生' }))

  expect(await screen.findByText('Teacher001Student003')).toBeInTheDocument()
  expect(screen.getByRole('heading')).toHaveTextContent('學生（3 / 40）')
  expect(box).toHaveValue('')
  expect(screen.getByRole('status')).toHaveTextContent('已建立 2 位學生')
  const post = calls.find((call) => call.method === 'POST')
  expect(post?.body).toEqual({ display_names: ['小華', '小美'] })
  expect(post?.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
})

test('a refused list keeps the text and shows how many still fit', async () => {
  const routes: Parameters<typeof fakeServer>[0] = { 'GET /api/students': list(39) }
  const calls = fakeServer(routes)
  render(<StudentsPage />, { wrapper: MemoryRouter })
  await screen.findByRole('heading')
  const box = screen.getByLabelText('名單，一行一個顯示名稱')
  fireEvent.change(box, { target: { value: '甲\n乙' } })
  const send = () => fireEvent.click(screen.getByRole('button', { name: '建立 2 位學生' }))

  send()
  expect(await screen.findByRole('alert')).toHaveTextContent('連線失敗，請再試一次')
  routes['POST /api/students/batch'] = {
    status: 409,
    body: { code: 'student_limit_reached', message: '每位老師最多 40 位學生，還能新增 1 位' },
  }
  send()

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('還能新增 1 位'))
  expect(box).toHaveValue('甲\n乙')
  const posts = calls.filter((call) => call.method === 'POST')
  expect(posts[1].headers['Idempotency-Key']).toBe(posts[0].headers['Idempotency-Key'])
})

test('a pasted name that is too long is pointed out without sending anything', async () => {
  const calls = fakeServer({ 'GET /api/students': list(0) })
  render(<StudentsPage />, { wrapper: MemoryRouter })
  await screen.findByRole('heading')
  fireEvent.change(screen.getByLabelText('名單，一行一個顯示名稱'), {
    target: { value: `小明\n${'字'.repeat(51)}` },
  })
  fireEvent.click(screen.getByRole('button', { name: '建立 2 位學生' }))

  expect(screen.getByRole('alert')).toHaveTextContent('第 2 個名稱超過 50 個字')
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0)
})

test('an empty class says so and how to start, until the first student is added', async () => {
  fakeServer({
    'GET /api/students': list(0),
    'POST /api/students': { status: 201, body: student(1, '小明') },
  })
  render(<StudentsPage />, { wrapper: MemoryRouter })

  expect(await screen.findByText(/還沒有學生/)).toBeInTheDocument()
  typeNewName('小明')
  fireEvent.click(screen.getByRole('button', { name: '新增學生' }))
  await screen.findByText('小明')
  expect(screen.queryByText(/還沒有學生/)).toBeNull()
})
