import { expect, test } from 'vitest'
import { step } from './request.ts'
import type { Request } from './request.ts'

const loading: Request<number> = { status: 'loading' }
const unavailable: Request<number> = { status: 'unavailable', error: '連線失敗' }
const ready: Request<number> = { status: 'ready', data: 1, message: null }
const working: Request<number> = { status: 'working', data: 1 }

test('loading ends with the data or with the reason it could not be loaded', () => {
  expect(step(loading, { type: 'loaded', data: 1 })).toEqual(ready)
  expect(step(loading, { type: 'loadFailed', error: '連線失敗' })).toEqual(unavailable)
})

test('a page that could not be loaded can be loaded again, and no other state can', () => {
  expect(step(unavailable, { type: 'retried' })).toEqual(loading)
  expect(step(loading, { type: 'retried' })).toBe(loading)
  expect(step(ready, { type: 'retried' })).toBe(ready)
  expect(step(working, { type: 'retried' })).toBe(working)
})

test('a request starts only when the page is ready, and clears the last message', () => {
  const told: Request<number> = { ...ready, message: { kind: 'notice', text: '已儲存' } }
  expect(step(told, { type: 'started' })).toEqual(working)
  expect(step(loading, { type: 'started' })).toBe(loading)
  expect(step(unavailable, { type: 'started' })).toBe(unavailable)
  expect(step(working, { type: 'started' })).toBe(working)
})

test('a request that succeeds brings the new data, and a notice when there is one', () => {
  expect(step(working, { type: 'succeeded', data: 2 })).toEqual({
    status: 'ready',
    data: 2,
    message: null,
  })
  expect(step(working, { type: 'succeeded', data: 2, notice: '已建立 2 位學生' })).toEqual({
    status: 'ready',
    data: 2,
    message: { kind: 'notice', text: '已建立 2 位學生' },
  })
})

test('a request that fails keeps the data and shows the error', () => {
  expect(step(working, { type: 'failed', error: '名稱重複' })).toEqual({
    status: 'ready',
    data: 1,
    message: { kind: 'error', text: '名稱重複' },
  })
})

test('input can be refused without a request, replacing the last message', () => {
  const told: Request<number> = { ...ready, message: { kind: 'notice', text: '已儲存' } }
  expect(step(told, { type: 'refused', error: '名稱太長' })).toEqual({
    status: 'ready',
    data: 1,
    message: { kind: 'error', text: '名稱太長' },
  })
  expect(step(working, { type: 'refused', error: '名稱太長' })).toBe(working)
})

test('a message is dismissed where there is one, and nothing else changes', () => {
  const told: Request<number> = { ...ready, message: { kind: 'notice', text: '已儲存' } }
  expect(step(told, { type: 'dismissed' })).toEqual(ready)
  expect(step(ready, { type: 'dismissed' })).toBe(ready)
  expect(step(loading, { type: 'dismissed' })).toBe(loading)
  expect(step(unavailable, { type: 'dismissed' })).toBe(unavailable)
  expect(step(working, { type: 'dismissed' })).toBe(working)
})

test('an event that does not belong to the state changes nothing', () => {
  expect(step(ready, { type: 'loaded', data: 9 })).toBe(ready)
  expect(step(ready, { type: 'loadFailed', error: '連線失敗' })).toBe(ready)
  expect(step(ready, { type: 'succeeded', data: 9 })).toBe(ready)
  expect(step(ready, { type: 'failed', error: '名稱重複' })).toBe(ready)
  expect(step(loading, { type: 'succeeded', data: 9 })).toBe(loading)
  expect(step(unavailable, { type: 'loaded', data: 9 })).toBe(unavailable)
})
