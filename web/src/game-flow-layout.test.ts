import { expect, test } from 'vitest'
import {
  COLUMN_GAP,
  INDENT,
  NODE_WIDTH,
  outlineLayout,
  ROW,
  treeLayout,
} from './game-flow-layout.ts'
import { add, EMPTY, toApi } from './game-flow-model.ts'
import type { Flow } from './game-flow-model.ts'

function counter() {
  let next = 0
  return () => `n${++next}`
}

const picks = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ label: `${index}`, configuration_id: index + 1 }))

// start → n1 → n3 choice ─ n7 game → n2 end
//                         ├ n8 game → n9 end
//                         └ n10 end
function branched(): Flow {
  const id = counter()
  const flow = add(EMPTY, { source: 'start' }, { configuration_id: 1 }, id)
  return add(flow, { source: 'n1' }, { prompt: '', options: [...picks(2), { label: '休息' }] }, id)
}

// A choice of `width` games, and under its first game a choice of two more.
function nested(width: number): Flow {
  const id = counter()
  const flow = add(EMPTY, { source: 'start' }, { prompt: '', options: picks(width) }, id)
  const first = flow.edges.find((edge) => edge.option_id)!.target
  return add(flow, { source: first }, { prompt: '', options: picks(2) }, id)
}

test.each([treeLayout, outlineLayout])('%o places every node, and an empty flow too', (layout) => {
  expect(layout(EMPTY)).toEqual({ start: { x: 0, y: 0 } })
  const flow = nested(3)
  expect(Object.keys(layout(flow)).sort()).toEqual(flow.nodes.map((node) => node.id).sort())
})

test('a line of games runs straight down', () => {
  const id = counter()
  let flow = add(EMPTY, { source: 'start' }, { configuration_id: 1 }, id)
  flow = add(flow, { source: 'n1' }, { configuration_id: 2 }, id)
  const at = treeLayout(flow)
  expect(new Set(Object.values(at).map((each) => each.x)).size).toBe(1)
  expect(['start', 'n1', 'n3', 'n2'].map((each) => at[each].y)).toEqual([0, ROW, 2 * ROW, 3 * ROW])
})

test('a choice sits over the middle of its branches, in the order of its options', () => {
  const at = treeLayout(branched())
  expect(at.n7.x).toBeLessThan(at.n8.x)
  expect(at.n8.x).toBeLessThan(at.n10.x)
  expect(at.n3.x).toBe((at.n7.x + at.n10.x) / 2)
  expect(at.n1.x).toBe(at.n3.x)
  expect(at.n7.y).toBe(at.n8.y)
  expect(at.n7.y - at.n3.y).toBeGreaterThan(ROW)
  expect(at.n2.x).toBe(at.n7.x)
})

test.each([2, 5, 12])('no two nodes of a nested tree with %i branches overlap', (width) => {
  const flow = nested(width)
  const at = Object.values(treeLayout(flow))
  expect(Math.min(...at.map((each) => each.x))).toBe(0)
  for (const one of at)
    for (const other of at)
      if (one !== other && one.y === other.y)
        expect(Math.abs(one.x - other.x)).toBeGreaterThanOrEqual(NODE_WIDTH + COLUMN_GAP)
  for (const edge of flow.edges) {
    const [from, to] = [treeLayout(flow)[edge.source], treeLayout(flow)[edge.target]]
    expect(to.y - from.y).toBeGreaterThanOrEqual(ROW)
  }
})

test('the outline gives each node its own row, parents first', () => {
  const flow = branched()
  const at = outlineLayout(flow)
  const rows = ['start', 'n1', 'n3', 'n7', 'n2', 'n8', 'n9', 'n10'].map((each) => at[each].y)
  expect(rows).toEqual([...rows].sort((a, b) => a - b))
  expect(new Set(rows).size).toBe(rows.length)
  expect(at.n1.x).toBe(0)
  expect(at.n3.x).toBe(0)
  expect([at.n7.x, at.n2.x, at.n8.x, at.n10.x]).toEqual([INDENT, INDENT, INDENT, INDENT])
})

test('the outline is no wider with more branches, only with deeper ones', () => {
  const widest = (flow: Flow) =>
    Math.max(...Object.values(outlineLayout(flow)).map((each) => each.x))
  expect(widest(nested(12))).toBe(widest(nested(2)))
  expect(widest(nested(2))).toBe(2 * INDENT)
})

// An option straight to a choice, and a start node with another id: the API accepts both.
const STORED: Flow = {
  nodes: [
    { id: 's0', type: 'start' },
    { id: 'c0', type: 'choice', options: ['x', 'y'].map((id) => ({ id, label: id })) },
    { id: 'c1', type: 'choice', options: ['p', 'q'].map((id) => ({ id, label: id })) },
    { id: 'g1', type: 'game', configuration_id: 1 },
    { id: 'e1', type: 'end' },
    { id: 'e2', type: 'end' },
    { id: 'e3', type: 'end' },
  ],
  edges: [
    { source: 's0', target: 'c0' },
    { source: 'c0', option_id: 'x', target: 'c1' },
    { source: 'c0', option_id: 'y', target: 'e3' },
    { source: 'c1', option_id: 'p', target: 'g1' },
    { source: 'c1', option_id: 'q', target: 'e2' },
    { source: 'g1', target: 'e1' },
  ],
}

test.each([treeLayout, outlineLayout])(
  '%o gives every node of a stored flow a position to save',
  (layout) => {
    const sent = toApi(STORED, layout(STORED))
    for (const node of sent.nodes)
      expect(node.position).toEqual({ x: expect.any(Number), y: expect.any(Number) })
    const places = sent.nodes.map((node) => `${node.position.x},${node.position.y}`)
    expect(new Set(places).size).toBe(places.length)
  },
)
