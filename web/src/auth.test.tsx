import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from './api.ts'
import { AuthProvider, step } from './auth.tsx'
import type { Session } from './auth.tsx'
import { fakeServer, UNAUTHENTICATED } from './test-server.ts'

afterEach(() => vi.unstubAllGlobals())

/** A page with unsaved input, standing in for the editors of later issues. */
function Editor() {
  const [text, setText] = useState('')
  const [saved, setSaved] = useState(false)
  return (
    <>
      <label>
        內容
        <input value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <button
        type="button"
        onClick={() =>
          api('/api/save', { method: 'POST', body: { text } }).then(
            () => setSaved(true),
            () => {},
          )
        }
      >
        儲存
      </button>
      {saved && <p>已儲存</p>}
    </>
  )
}

test('when the session expires, logging in again keeps the unsaved edits', async () => {
  const routes = {
    'GET /api/auth/me': { status: 200, body: { username: 'Teacher001' } },
    'POST /api/save': UNAUTHENTICATED,
    'POST /api/auth/login': { status: 200, body: { username: 'Teacher001' } },
  }
  const calls = fakeServer(routes)
  render(
    <AuthProvider>
      <Editor />
    </AuthProvider>,
  )
  await waitFor(() => expect(calls).toHaveLength(1))
  fireEvent.change(screen.getByLabelText('內容'), { target: { value: '還沒存的內容' } })

  fireEvent.click(screen.getByRole('button', { name: '儲存' }))

  const dialog = await screen.findByRole('dialog', { name: '登入已過期，請重新登入' })
  expect(dialog).toBeInTheDocument()
  expect(screen.getByLabelText('帳號')).toHaveValue('Teacher001')
  expect(screen.getByLabelText('帳號')).toHaveAttribute('readonly')
  expect(screen.getByLabelText('內容')).toHaveValue('還沒存的內容')

  fireEvent.change(screen.getByLabelText('密碼'), { target: { value: 'secret' } })
  fireEvent.click(screen.getByRole('button', { name: '登入' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByLabelText('內容')).toHaveValue('還沒存的內容')

  routes['POST /api/save'] = { status: 200, body: {} }
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(await screen.findByText('已儲存')).toBeInTheDocument()
  expect(calls.at(-1)?.body).toEqual({ text: '還沒存的內容' })
})

test('a wrong password in the re-login dialog keeps the dialog and the edits', async () => {
  fakeServer({
    'GET /api/auth/me': { status: 200, body: { username: 'Teacher001' } },
    'POST /api/save': UNAUTHENTICATED,
    'POST /api/auth/login': {
      status: 401,
      body: { code: 'invalid_credentials', message: '帳號或密碼錯誤' },
    },
  })
  render(
    <AuthProvider>
      <Editor />
    </AuthProvider>,
  )
  fireEvent.change(await screen.findByLabelText('內容'), { target: { value: '草稿' } })
  await waitFor(() => expect(screen.getByLabelText('內容')).toHaveValue('草稿'))
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await screen.findByRole('dialog')

  fireEvent.change(screen.getByLabelText('密碼'), { target: { value: 'wrong' } })
  fireEvent.click(screen.getByRole('button', { name: '登入' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('帳號或密碼錯誤')
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(screen.getByLabelText('內容')).toHaveValue('草稿')
})

const TEACHER = { username: 'Teacher001' }
const checking: Session = { status: 'checking' }
const signedOut: Session = { status: 'signedOut' }
const signedIn: Session = { status: 'signedIn', teacher: TEACHER }
const expired: Session = { status: 'expired', teacher: TEACHER }
const everywhere = [checking, signedOut, signedIn, expired]

test('the first check ends signed in or signed out, and only counts once', () => {
  expect(step(checking, { type: 'checked', teacher: TEACHER })).toEqual(signedIn)
  expect(step(checking, { type: 'checked', teacher: null })).toEqual(signedOut)
  for (const session of [signedOut, signedIn, expired])
    expect(step(session, { type: 'checked', teacher: null })).toBe(session)
})

test('only a signed-in session can expire, and it remembers whose it was', () => {
  expect(step(signedIn, { type: 'expired' })).toEqual(expired)
  for (const session of [checking, signedOut, expired])
    expect(step(session, { type: 'expired' })).toBe(session)
})

test('logging in signs the teacher in from anywhere, and logging out signs them out', () => {
  for (const session of everywhere) {
    expect(step(session, { type: 'loggedIn', teacher: TEACHER })).toEqual(signedIn)
    expect(step(session, { type: 'loggedOut' })).toEqual(signedOut)
  }
})
