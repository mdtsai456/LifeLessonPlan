import { expect, test } from 'vitest'
import { step } from './copy.tsx'
import type { Copy } from './copy.tsx'

const RESULTS = [{ student_id: 2, ok: true }]
const choosing: Copy = { status: 'choosing', error: null }
const copied: Copy = { status: 'copied', results: RESULTS, error: null }
const first: Copy = { status: 'copying', results: null }
const again: Copy = { status: 'copying', results: RESULTS }

test('copying starts from the choice or from the results, and clears the last error', () => {
  expect(step({ status: 'choosing', error: '連線失敗' }, { type: 'started' })).toEqual(first)
  expect(step({ ...copied, error: '連線失敗' }, { type: 'started' })).toEqual(again)
  expect(step(first, { type: 'started' })).toBe(first)
})

test('a copy that succeeds shows what happened to each student', () => {
  const results = [{ student_id: 3, ok: true }]
  for (const copying of [first, again])
    expect(step(copying, { type: 'succeeded', results })).toEqual({
      status: 'copied',
      results,
      error: null,
    })
})

test('a copy that fails goes back to where it started, with the error', () => {
  expect(step(first, { type: 'failed', error: '連線失敗' })).toEqual({
    status: 'choosing',
    error: '連線失敗',
  })
  expect(step(again, { type: 'failed', error: '連線失敗' })).toEqual({
    status: 'copied',
    results: RESULTS,
    error: '連線失敗',
  })
})

test('an answer changes nothing unless a copy is being sent', () => {
  for (const state of [choosing, copied]) {
    expect(step(state, { type: 'succeeded', results: [] })).toBe(state)
    expect(step(state, { type: 'failed', error: '連線失敗' })).toBe(state)
  }
})
