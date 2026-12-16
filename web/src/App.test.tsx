import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import App from './App.tsx'
import { fakeServer, UNAUTHENTICATED } from './test-server.ts'

const EMPTY = { status: 200, body: { items: [], max_students: 40 } }

afterEach(() => vi.unstubAllGlobals())

function fillAndSubmit(password: string, username?: string) {
  if (username) fireEvent.change(screen.getByLabelText('帳號'), { target: { value: username } })
  fireEvent.change(screen.getByLabelText('密碼'), { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: '登入' }))
}

test('a visitor who is not logged in is sent to the login page', async () => {
  fakeServer({ 'GET /api/auth/me': UNAUTHENTICATED })
  window.history.pushState({}, '', '/students')

  render(<App />)

  expect(await screen.findByLabelText('密碼')).toBeInTheDocument()
  expect(window.location.pathname).toBe('/login')
  expect(screen.queryByRole('button', { name: '登出' })).not.toBeInTheDocument()
})

test('logging in opens the app and sends the CSRF header', async () => {
  const calls = fakeServer({
    'GET /api/auth/me': UNAUTHENTICATED,
    'POST /api/auth/login': { status: 200, body: { username: 'Teacher001' } },
    'GET /api/students': EMPTY,
  })
  window.history.pushState({}, '', '/login')
  render(<App />)
  await screen.findByLabelText('密碼')

  fillAndSubmit('secret', 'Teacher001')

  expect(await screen.findByText('Teacher001')).toBeInTheDocument()
  expect(window.location.pathname).toBe('/')
  const login = calls.find((call) => call.path === '/api/auth/login')
  expect(login?.body).toEqual({ username: 'Teacher001', password: 'secret' })
  expect(login?.headers['X-CSRF-Protection']).toBe('1')
})

test('a failed login shows the message from the server and stays on the page', async () => {
  fakeServer({
    'GET /api/auth/me': UNAUTHENTICATED,
    'POST /api/auth/login': {
      status: 401,
      body: { code: 'invalid_credentials', message: '帳號或密碼錯誤' },
    },
  })
  window.history.pushState({}, '', '/login')
  render(<App />)
  await screen.findByLabelText('密碼')

  fillAndSubmit('wrong', 'Teacher001')

  expect(await screen.findByRole('alert')).toHaveTextContent('帳號或密碼錯誤')
  expect(screen.getByRole('button', { name: '登入' })).toBeEnabled()
  expect(window.location.pathname).toBe('/login')
})

test('a logged-in teacher who opens the login page goes to the app', async () => {
  fakeServer({
    'GET /api/auth/me': { status: 200, body: { username: 'Teacher001' } },
    'GET /api/students': EMPTY,
  })
  window.history.pushState({}, '', '/login')

  render(<App />)

  expect(await screen.findByRole('button', { name: '登出' })).toBeInTheDocument()
  expect(window.location.pathname).toBe('/')
})

test('logging out returns to the login page', async () => {
  const calls = fakeServer({
    'GET /api/auth/me': { status: 200, body: { username: 'Teacher001' } },
    'POST /api/auth/logout': { status: 204 },
    'GET /api/students': EMPTY,
  })
  window.history.pushState({}, '', '/')
  render(<App />)

  fireEvent.click(await screen.findByRole('button', { name: '登出' }))

  expect(await screen.findByLabelText('密碼')).toBeInTheDocument()
  expect(window.location.pathname).toBe('/login')
  expect(calls.some((call) => call.path === '/api/auth/logout')).toBe(true)
})

test('logging out of a form with unsaved changes asks first', async () => {
  const calls = fakeServer({
    'GET /api/auth/me': { status: 200, body: { username: 'Teacher001' } },
    'POST /api/auth/logout': { status: 200, body: {} },
  })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  window.history.pushState({}, '', '/students/1/configurations/new')
  render(<App />)
  fireEvent.change(await screen.findByLabelText('配置名稱'), { target: { value: '新配置' } })

  fireEvent.click(screen.getByRole('button', { name: '登出' }))

  expect(confirm).toHaveBeenCalledTimes(1)
  expect(calls.some((call) => call.path === '/api/auth/logout')).toBe(false)
  expect(screen.getByLabelText('配置名稱')).toHaveValue('新配置')
  confirm.mockRestore()
})

test('logging out after the session ran out still returns to the login page', async () => {
  fakeServer({
    'GET /api/auth/me': { status: 200, body: { username: 'Teacher001' } },
    'POST /api/auth/logout': UNAUTHENTICATED,
    'GET /api/students': EMPTY,
  })
  window.history.pushState({}, '', '/')
  render(<App />)

  fireEvent.click(await screen.findByRole('button', { name: '登出' }))

  expect(await screen.findByLabelText('密碼')).toBeInTheDocument()
  expect(window.location.pathname).toBe('/login')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
