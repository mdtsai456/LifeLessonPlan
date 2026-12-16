import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { Menu } from './menu.tsx'

const OPTIONS = [
  { value: '', label: '全部種類' },
  { value: '1', label: '水果類' },
  { value: '2', label: '蔬菜類' },
]

function show(value = '') {
  const onChange = vi.fn()
  render(
    <>
      <Menu label="依種類篩選" value={value} options={OPTIONS} onChange={onChange} />
      <button type="button">別處</button>
    </>,
  )
  return { onChange, button: screen.getByRole('button', { name: /^依種類篩選/ }) }
}
const list = () => screen.queryByRole('listbox', { name: '依種類篩選' })
const active = () => document.getElementById(list()!.getAttribute('aria-activedescendant')!)

test('the button says what is chosen, and opens the list for a click on one of it', () => {
  const { onChange, button } = show('1')
  expect(button.textContent).toBe('水果類')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(list()).toBeNull()

  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    '全部種類',
    '水果類',
    '蔬菜類',
  ])
  expect(screen.getByRole('option', { selected: true }).textContent).toBe('水果類')

  fireEvent.click(screen.getByRole('option', { name: '蔬菜類' }))
  expect(onChange).toHaveBeenCalledWith('2')
  expect(list()).toBeNull()
  expect(document.activeElement).toBe(button)
})

test('the arrow keys move through the list, and Enter takes the one they are on', () => {
  const { onChange, button } = show()
  fireEvent.keyDown(button, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(list())
  expect(active()!.textContent).toBe('全部種類')

  fireEvent.keyDown(list()!, { key: 'ArrowUp' })
  expect(active()!.textContent).toBe('全部種類')
  fireEvent.keyDown(list()!, { key: 'ArrowDown' })
  fireEvent.keyDown(list()!, { key: 'ArrowDown' })
  fireEvent.keyDown(list()!, { key: 'ArrowDown' })
  expect(active()!.textContent).toBe('蔬菜類')
  fireEvent.keyDown(list()!, { key: 'ArrowUp' })
  fireEvent.keyDown(list()!, { key: 'Enter' })

  expect(onChange).toHaveBeenCalledWith('1')
  expect(list()).toBeNull()
})

test('Escape closes the list without choosing', () => {
  const { onChange, button } = show()
  fireEvent.click(button)

  fireEvent.keyDown(list()!, { key: 'Escape' })

  expect(list()).toBeNull()
  expect(onChange).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(button)
})

test('a value that is not in the list reads as the first option', () => {
  const { button } = show('9')
  expect(button.textContent).toBe('全部種類')
  expect(button.getAttribute('aria-label')).toBe('依種類篩選：全部種類')
})

test('pressing the button does not take the focus from the open list', () => {
  const { button } = show()
  fireEvent.click(button)
  expect(fireEvent.mouseDown(button)).toBe(false)
  fireEvent.click(button)
  expect(list()).toBeNull()
})

test('going somewhere else closes the list', () => {
  const { onChange, button } = show()
  fireEvent.click(button)

  fireEvent.blur(list()!, { relatedTarget: screen.getByRole('button', { name: '別處' }) })

  expect(list()).toBeNull()
  expect(onChange).not.toHaveBeenCalled()
})
