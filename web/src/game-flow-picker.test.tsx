import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { Picker } from './game-flow-picker.tsx'
import type { Summary } from './game-flow-picker.tsx'

const CONFIGURATIONS: Summary[] = [
  { id: 3, name: '早餐採買', game_type: 'market_shopping' },
  { id: 2, name: '動物配對', game_type: 'memory_match' },
  { id: 1, name: '水果配對', game_type: 'memory_match' },
  { id: 4, name: '過馬路', game_type: 'decision_parkour' },
]

function Shown(props: { many: boolean; configurations?: Summary[]; chosen?: number[] }) {
  const [chosen, setChosen] = useState<number[]>(props.chosen ?? [])
  return (
    <MemoryRouter>
      <Picker
        configurations={props.configurations ?? CONFIGURATIONS}
        many={props.many}
        chosen={chosen}
        onChoose={setChosen}
        manage="/students/1/configurations"
      />
      <output>{chosen.join(',')}</output>
    </MemoryRouter>
  )
}

const chosen = () => screen.getByRole('status').textContent
const names = () => screen.getAllByRole('strong').map((each) => each.textContent)

test('one configuration is picked at a time when a single game is wanted', () => {
  render(<Shown many={false} />)
  expect(screen.getAllByRole('radio')).toHaveLength(4)
  expect(document.querySelector('select')).toBeNull()
  fireEvent.click(screen.getByLabelText(/水果配對/))
  fireEvent.click(screen.getByLabelText(/過馬路/))
  expect(chosen()).toBe('4')
  expect(screen.queryByText(/已選/)).toBeNull()
})

test('several are picked when the student chooses, and cleared one by one or all at once', () => {
  render(<Shown many />)
  fireEvent.click(screen.getByLabelText(/水果配對/))
  fireEvent.click(screen.getByLabelText(/早餐採買/))
  fireEvent.click(screen.getByLabelText(/過馬路/))
  expect(chosen()).toBe('1,3,4')
  expect(screen.getByText(/已選 3 個/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText(/早餐採買/))
  expect(chosen()).toBe('1,4')
  fireEvent.click(screen.getByRole('button', { name: '清除' }))
  expect(chosen()).toBe('')
})

test('the cards are in the order of the games, each with the name of its game', () => {
  render(<Shown many />)
  expect(names()).toEqual(['水果配對', '動物配對', '過馬路', '早餐採買'])
  expect(screen.getByLabelText(/過馬路/).closest('label')!.textContent).toBe('過馬路決策跑酷')
})

test('searching and filtering hide cards without losing what is ticked', () => {
  render(<Shown many />)
  fireEvent.click(screen.getByLabelText(/水果配對/))
  fireEvent.change(screen.getByLabelText('搜尋遊戲或配置名稱'), { target: { value: '跑酷' } })
  expect(names()).toEqual(['過馬路'])
  fireEvent.click(screen.getByLabelText(/過馬路/))
  fireEvent.change(screen.getByLabelText('搜尋遊戲或配置名稱'), { target: { value: '沒有這個' } })
  expect(screen.getByText('找不到符合的配置，換個關鍵字或分類試試。')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('搜尋遊戲或配置名稱'), { target: { value: '' } })

  fireEvent.click(screen.getByRole('button', { name: '超市購物' }))
  expect(names()).toEqual(['早餐採買'])
  expect(chosen()).toBe('1,4')
  fireEvent.click(screen.getByRole('button', { name: '全部' }))
  expect(screen.getByLabelText(/水果配對/)).toBeChecked()
  expect(screen.getByLabelText(/過馬路/)).toBeChecked()
})

test('with no configuration there is a way to go and make one', () => {
  render(<Shown many configurations={[]} />)
  expect(screen.getByRole('link', { name: '先去建立遊戲配置' }).getAttribute('href')).toBe(
    '/students/1/configurations',
  )
})

test('a configuration still missing dialogue cannot be picked, and says why', () => {
  render(
    <Shown
      many
      configurations={[
        ...CONFIGURATIONS,
        { id: 5, name: '舊關卡', game_type: 'sort_arena', needs_dialogue: true },
      ]}
    />,
  )
  const old = screen.getByLabelText(/舊關卡/) as HTMLInputElement
  expect(old.disabled).toBe(true)
  expect(old.closest('label')).toHaveTextContent('缺對話，補齊後才能加入')
  expect((screen.getByLabelText(/水果配對/) as HTMLInputElement).disabled).toBe(false)
})

test('one missing dialogue that is already in the flow can still be taken out', () => {
  const old = { id: 5, name: '舊關卡', game_type: 'sort_arena', needs_dialogue: true }
  render(<Shown many configurations={[...CONFIGURATIONS, old]} chosen={[5]} />)
  fireEvent.click(screen.getByLabelText(/舊關卡/))
  expect(chosen()).toBe('')
  expect((screen.getByLabelText(/舊關卡/) as HTMLInputElement).disabled).toBe(true)
})
