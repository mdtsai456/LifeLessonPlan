import { expect, test } from 'vitest'
import {
  badgeOf,
  hrefOf,
  LIBRARY,
  nameOf,
  orderOf,
  placeOf,
  problemOf,
  tabsOf,
  tasksOf,
} from './library-model.ts'
import type { Generation, Tag } from './library-model.ts'

const tag = (id: number, name: string): Tag => ({
  id,
  name,
  is_system: id < 5,
  created_by: id < 5 ? null : 'Teacher001',
  material_count: 0,
})
const TAGS = [tag(1, '蔬菜類'), tag(2, '水果類'), tag(5, '文具')]

const generation = (id: number, tag_id: number, status: Generation['status']): Generation => ({
  id,
  tag_id,
  prompt: '紅蘋果',
  source_material_id: null,
  output: 'image',
  has_image: false,
  status,
  error: '',
  size_bytes: 0,
  triangles: 0,
  created_at: '2026-12-15T00:00:00Z',
})

const place = (query: string) => placeOf(new URLSearchParams(query), TAGS)

test('every material has two tabs and a tag has five', () => {
  expect(tabsOf(null)).toEqual(['browse', 'tasks'])
  expect(tabsOf(2)).toEqual(['browse', 'upload', 'image', 'model', 'tasks'])
})

test('the address names the tag and the tab', () => {
  expect(place('')).toEqual({ tag: null, tab: 'browse' })
  expect(place('tab=tasks')).toEqual({ tag: null, tab: 'tasks' })
  expect(place('tag=2')).toEqual({ tag: 2, tab: 'browse' })
  for (const tab of ['upload', 'image', 'model', 'tasks'])
    expect(place(`tag=5&tab=${tab}`)).toEqual({ tag: 5, tab })
})

test('an address that names nothing real falls back to the nearest place', () => {
  for (const query of ['tag=9', 'tag=abc', 'tag=', 'tag=2.5', 'tag=-2', 'tag=02x'])
    expect(place(query), query).toEqual({ tag: null, tab: 'browse' })
  expect(place('tag=9&tab=tasks')).toEqual({ tag: null, tab: 'tasks' })
  // Every material has nowhere to upload to or generate into.
  for (const tab of ['upload', 'image', 'model', 'browse', 'nothing'])
    expect(place(`tab=${tab}`), tab).toEqual({ tag: null, tab: 'browse' })
  expect(place('tag=9&tab=upload')).toEqual({ tag: null, tab: 'browse' })
  expect(place('tag=2&tab=nothing')).toEqual({ tag: 2, tab: 'browse' })
})

test('a place has one address, and reading it gives the place back', () => {
  expect(hrefOf({ tag: null, tab: 'browse' })).toBe(LIBRARY)
  expect(hrefOf({ tag: null, tab: 'tasks' })).toBe(`${LIBRARY}?tab=tasks`)
  expect(hrefOf({ tag: 2, tab: 'browse' })).toBe(`${LIBRARY}?tag=2`)
  expect(hrefOf({ tag: 2, tab: 'model' })).toBe(`${LIBRARY}?tag=2&tab=model`)

  for (const tagId of [null, 1, 2, 5])
    for (const tab of tabsOf(tagId)) {
      const at = { tag: tagId, tab }
      expect(place(hrefOf(at).slice(LIBRARY.length + 1))).toEqual(at)
    }
})

test('a tag sees only the tasks that will go into it, and every material sees them all', () => {
  const all = [generation(1, 2, 'running'), generation(2, 5, 'ready'), generation(3, 2, 'failed')]

  expect(tasksOf(all, 2).map(({ id }) => id)).toEqual([1, 3])
  expect(tasksOf(all, 5).map(({ id }) => id)).toEqual([2])
  expect(tasksOf(all, 1)).toEqual([])
  expect(tasksOf(all, null)).toBe(all)
})

test('the badge counts what waits for the teacher, and turns only when nothing does', () => {
  expect(badgeOf([])).toEqual({ kind: 'none' })
  expect(badgeOf([generation(1, 2, 'running'), generation(2, 2, 'running')])).toEqual({
    kind: 'running',
    count: 2,
  })
  expect(badgeOf([generation(1, 2, 'ready'), generation(2, 2, 'review')])).toEqual({
    kind: 'waiting',
    count: 2,
  })
  // A failed task waits for the teacher too: left out, it would look as if it were still running.
  expect(
    badgeOf([
      generation(1, 2, 'ready'),
      generation(2, 2, 'failed'),
      generation(3, 2, 'running'),
      generation(4, 2, 'running'),
      generation(5, 2, 'running'),
    ]),
  ).toEqual({ kind: 'waiting', count: 2 })
})

test('a file is turned down for its kind or its size, and for nothing else', () => {
  expect(problemOf({ type: 'image/png', size: 10 * 1024 * 1024 })).toBeNull()
  expect(problemOf({ type: 'image/webp', size: 1 })).toBeNull()
  expect(problemOf({ type: 'image/gif', size: 1 })).toBe('只接受 PNG、JPEG 或 WebP 圖片。')
  expect(problemOf({ type: 'image/jpeg', size: 10 * 1024 * 1024 + 1 })).toBe(
    '檔案有 10.0 MB，超過 10 MB 的上限。',
  )
})

test('a material is named after its file, without the ending, and no longer than a name may be', () => {
  expect(nameOf('紅蘋果.png')).toBe('紅蘋果')
  expect(nameOf('a.b.jpeg')).toBe('a.b')
  expect(nameOf('沒有副檔名')).toBe('沒有副檔名')
  expect(nameOf(`${'長'.repeat(60)}.png`)).toBe('長'.repeat(50))
})

test('tasks that wait for the teacher come first, and the newest first among equals', () => {
  const task = (id: number, status: Generation['status'], created_at: string) =>
    ({ id, status, created_at }) as Generation
  const ordered = orderOf([
    task(1, 'running', '2026-12-15T03:00:00Z'),
    task(2, 'ready', '2026-12-15T01:00:00Z'),
    task(3, 'failed', '2026-12-15T02:00:00Z'),
    task(4, 'running', '2026-12-15T04:00:00Z'),
    task(5, 'review', '2026-12-15T02:00:00Z'),
  ])
  expect(ordered.map(({ id }) => id)).toEqual([5, 3, 2, 4, 1])
})
