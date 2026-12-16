import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useLeaving } from './leaving.ts'

afterEach(() => {
  vi.restoreAllMocks()
  held.mockClear()
})

const QUESTION = '確定要離開嗎？'
// Whether the guard held the click back; jsdom cannot follow a link, so the click ends here.
const held = vi.fn((event: MouseEvent) => {
  const stopped = event.defaultPrevented
  event.preventDefault()
  return stopped
})

function Page(props: { dirty: boolean; onLogout: () => void }) {
  useLeaving(props.dirty, QUESTION)
  return (
    <>
      <a href="/elsewhere" onClick={(event) => held(event.nativeEvent)}>
        別處
      </a>
      <button type="button" data-leaves onClick={props.onLogout}>
        登出
      </button>
    </>
  )
}

test('signing out with unsaved changes asks first, and does not sign out when refused', () => {
  const logout = vi.fn()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const { rerender } = render(<Page dirty onLogout={logout} />)

  fireEvent.click(screen.getByRole('button', { name: '登出' }))
  expect(confirm).toHaveBeenCalledWith(QUESTION)
  expect(logout).not.toHaveBeenCalled()

  confirm.mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: '登出' }))
  expect(logout).toHaveBeenCalledTimes(1)

  rerender(<Page dirty={false} onLogout={logout} />)
  fireEvent.click(screen.getByRole('button', { name: '登出' }))
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(logout).toHaveBeenCalledTimes(2)
})

test('a link opened elsewhere does not ask: the page stays', () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  render(<Page dirty onLogout={() => {}} />)
  const link = screen.getByRole('link', { name: '別處' })

  for (const how of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }])
    fireEvent.click(link, how)
  expect(confirm).not.toHaveBeenCalled()
  expect(held.mock.results.map((result) => result.value)).toEqual([false, false, false, false])

  fireEvent.click(link)
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(held.mock.results.at(-1)!.value).toBe(true)
})
