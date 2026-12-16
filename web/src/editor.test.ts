import { expect, test } from 'vitest'
import { step } from './editor.ts'
import type { Editor, EditorEvent } from './editor.ts'

const loading: Editor = { status: 'loading' }
const unavailable: Editor = { status: 'unavailable', error: '連線失敗' }
const editing: Editor = { status: 'editing', message: null }
const saving: Editor = { status: 'saving' }
const conflict: Editor = { status: 'conflict', error: null }
const resolving: Editor = { status: 'resolving' }

const error = (text: string): Editor => ({ status: 'editing', message: { kind: 'error', text } })
const notice = (text: string): Editor => ({ status: 'editing', message: { kind: 'notice', text } })

test('loading ends with the editor open or with the reason it could not be loaded', () => {
  expect(step(loading, { type: 'loaded' })).toEqual(editing)
  expect(step(loading, { type: 'loadFailed', error: '連線失敗' })).toEqual(unavailable)
})

test('an editor that could not be loaded can be loaded again', () => {
  expect(step(unavailable, { type: 'retried' })).toEqual(loading)
})

test('saving starts from the editor and clears the last message', () => {
  expect(step(notice('已儲存'), { type: 'started' })).toEqual(saving)
  expect(step(error('名稱重複'), { type: 'started' })).toEqual(saving)
})

test('content the page turns down is refused without saving, replacing the last message', () => {
  expect(step(notice('已儲存'), { type: 'refused', error: '九張圖片都要選好' })).toEqual(
    error('九張圖片都要選好'),
  )
})

test('a change to the content takes the error away, and leaves a notice', () => {
  expect(step(error('名稱重複'), { type: 'edited' })).toEqual(editing)
  const said = notice('已儲存')
  expect(step(said, { type: 'edited' })).toBe(said)
  expect(step(editing, { type: 'edited' })).toBe(editing)
  const open: Editor = { status: 'conflict', error: '連線失敗' }
  expect(step(open, { type: 'edited' })).toBe(open)
})

test('a save ends with a notice, with nothing to say, or with its error', () => {
  expect(step(saving, { type: 'succeeded', notice: '已儲存' })).toEqual(notice('已儲存'))
  expect(step(saving, { type: 'succeeded' })).toEqual(editing)
  expect(step(saving, { type: 'failed', error: '名稱重複' })).toEqual(error('名稱重複'))
})

test('a save the server turns down as out of date opens the conflict', () => {
  expect(step(saving, { type: 'conflicted' })).toEqual(conflict)
})

test('a choice in the conflict is sent, and clears the last error there', () => {
  expect(step({ status: 'conflict', error: '連線失敗' }, { type: 'started' })).toEqual(resolving)
})

test('a choice that succeeds closes the conflict', () => {
  expect(step(resolving, { type: 'succeeded', notice: '已儲存' })).toEqual(notice('已儲存'))
  expect(step(resolving, { type: 'succeeded' })).toEqual(editing)
})

test('a choice that fails keeps the conflict open', () => {
  expect(step(resolving, { type: 'failed', error: '連線失敗' })).toEqual({
    status: 'conflict',
    error: '連線失敗',
  })
  expect(step(resolving, { type: 'conflicted' })).toEqual(conflict)
})

test('an event that does not belong to the state changes nothing', () => {
  const events: EditorEvent[] = [
    { type: 'loaded' },
    { type: 'loadFailed', error: '連線失敗' },
    { type: 'started' },
    { type: 'refused', error: '名稱太長' },
    { type: 'succeeded' },
    { type: 'failed', error: '名稱重複' },
    { type: 'conflicted' },
    { type: 'retried' },
    { type: 'edited' },
  ]
  const accepted: Record<Editor['status'], EditorEvent['type'][]> = {
    loading: ['loaded', 'loadFailed'],
    unavailable: ['retried'],
    editing: ['started', 'refused'],
    saving: ['succeeded', 'failed', 'conflicted'],
    conflict: ['started'],
    resolving: ['succeeded', 'failed', 'conflicted'],
  }
  for (const state of [loading, unavailable, editing, saving, conflict, resolving])
    for (const event of events)
      if (!accepted[state.status].includes(event.type)) expect(step(state, event)).toBe(state)
})

type Problem = { message: string }
const PROBLEMS: Problem[] = [{ message: '還沒選擇配置' }]
const listed: Editor<Problem> = {
  status: 'editing',
  message: { kind: 'problems', problems: PROBLEMS },
}

test('content can be refused, or a save can fail, with a list of problems', () => {
  expect(step<Problem>(notice('已儲存'), { type: 'refused', problems: PROBLEMS })).toEqual(listed)
  expect(step<Problem>(saving, { type: 'failed', problems: PROBLEMS })).toEqual(listed)
})

test('a choice in the conflict that fails with problems goes back to the editor to fix them', () => {
  expect(step<Problem>(resolving, { type: 'failed', problems: PROBLEMS })).toEqual(listed)
})

test('the next save, or a change to the content, clears the problems', () => {
  expect(step<Problem>(listed, { type: 'started' })).toEqual(saving)
  expect(step<Problem>(listed, { type: 'edited' })).toEqual(editing)
})
