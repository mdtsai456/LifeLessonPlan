import { expect, test } from 'vitest'
import {
  activityOf,
  adjusted,
  applied,
  defaultPlace,
  placed,
  redone,
  representable,
  settled,
  started,
  step,
  undone,
} from './game-flow-editing.ts'
import type { Mode, ModeEvent } from './game-flow-editing.ts'
import { EMPTY } from './game-flow-model.ts'
import type { Flow } from './game-flow-model.ts'

function counter() {
  let next = 0
  return () => `n${++next}`
}

// start → g1 → c1 ─ a → g2 → end2
//                 ├ b → end1
//                 └ c → g3 → g4 → end3
const FLOW: Flow = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'g1', type: 'game', configuration_id: 12 },
    {
      id: 'c1',
      type: 'choice',
      prompt: '接下來呢？',
      options: [
        { id: 'a', label: '再玩' },
        { id: 'b', label: '結束' },
        { id: 'c', label: '買東西' },
      ],
    },
    { id: 'g2', type: 'game', configuration_id: 15 },
    { id: 'g3', type: 'game', configuration_id: 16 },
    { id: 'g4', type: 'game', configuration_id: 12 },
    { id: 'end1', type: 'end' },
    { id: 'end2', type: 'end' },
    { id: 'end3', type: 'end' },
  ],
  edges: [
    { source: 'start', target: 'g1' },
    { source: 'g1', target: 'c1' },
    { source: 'c1', option_id: 'a', target: 'g2' },
    { source: 'c1', option_id: 'b', target: 'end1' },
    { source: 'c1', option_id: 'c', target: 'g3' },
    { source: 'g2', target: 'end2' },
    { source: 'g3', target: 'g4' },
    { source: 'g4', target: 'end3' },
  ],
}

const ADDING: Mode = { status: 'adding', at: null }
const EVENTS: ModeEvent[] = [
  { type: 'placed', at: { source: 'g1' } },
  { type: 'replace', game: 'g1' },
  { type: 'adjust', choice: 'c1' },
  { type: 'word', choice: 'c1' },
  { type: 'finished' },
]

test('adding moves to a place, or to changing one activity', () => {
  expect(step(ADDING, EVENTS[0])).toEqual({ status: 'adding', at: { source: 'g1' } })
  expect(step(ADDING, EVENTS[1])).toEqual({ status: 'replacing', game: 'g1' })
  expect(step(ADDING, EVENTS[2])).toEqual({ status: 'adjusting', choice: 'c1' })
  expect(step(ADDING, EVENTS[3])).toEqual({ status: 'wording', choice: 'c1' })
  expect(step(ADDING, EVENTS[4])).toBe(ADDING)
})

test.each<Mode>([
  { status: 'replacing', game: 'g2' },
  { status: 'adjusting', choice: 'c1' },
  { status: 'wording', choice: 'c1' },
])('$status ends only by being finished', (mode) => {
  for (const event of EVENTS.slice(0, 4)) expect(step(mode, event)).toBe(mode)
  expect(step(mode, EVENTS[4])).toEqual(ADDING)
})

test('a mode that points at a node that is gone falls back to adding', () => {
  expect(settled({ status: 'replacing', game: 'nope' }, FLOW)).toEqual(ADDING)
  expect(settled({ status: 'wording', choice: 'nope' }, FLOW)).toEqual(ADDING)
  expect(settled({ status: 'adding', at: { source: 'nope' } }, FLOW)).toEqual(ADDING)
  expect(settled({ status: 'adding', at: { all: 'nope' } }, FLOW)).toEqual(ADDING)
  const kept: Mode = { status: 'adjusting', choice: 'c1' }
  expect(settled(kept, FLOW)).toBe(kept)
})

test('the default place is the end of the first path, or the start', () => {
  expect(defaultPlace(EMPTY)).toEqual({ source: 'start' })
  expect(defaultPlace(FLOW)).toEqual({ source: 'g2' })
})

test('history steps back and forward, and a new change drops what was undone', () => {
  const one = { ...FLOW }
  const two = { ...FLOW }
  let history = started(EMPTY)
  expect(applied(history, EMPTY)).toBe(history)
  history = applied(applied(history, one), two)
  expect(history.present).toBe(two)
  history = undone(history)
  expect(history.present).toBe(one)
  expect(redone(history).present).toBe(two)
  history = applied(history, FLOW)
  expect(redone(history)).toBe(history)
  expect(undone(undone(undone(history))).present).toBe(EMPTY)
})

const NAMES = new Map([
  [12, '水果配對'],
  [15, '動物配對'],
  [16, '早餐採買'],
  [20, '過馬路'],
])
const draft = {
  kind: 'choice' as const,
  chosen: [12, 15],
  prompt: '想玩什麼？',
  labels: {},
  end: null,
}

test('a draft becomes an activity once it is complete', () => {
  expect(activityOf({ ...draft, kind: 'game', chosen: [] }, NAMES)).toBeNull()
  expect(activityOf({ ...draft, kind: 'game', chosen: [15] }, NAMES)).toEqual({
    configuration_id: 15,
  })
  expect(activityOf({ ...draft, chosen: [12] }, NAMES)).toBeNull()
  expect(activityOf({ ...draft, labels: { 15: ' ' } }, NAMES)).toBeNull()
  expect(activityOf({ ...draft, end: '' }, NAMES)).toBeNull()
  expect(
    activityOf({ ...draft, chosen: [12], labels: { 12: '找水果' }, end: '休息' }, NAMES),
  ).toEqual({
    prompt: '想玩什麼？',
    options: [{ label: '找水果', configuration_id: 12 }, { label: '休息' }],
  })
  expect(activityOf(draft, NAMES)).toEqual({
    prompt: '想玩什麼？',
    options: [
      { label: '水果配對', configuration_id: 12 },
      { label: '動物配對', configuration_id: 15 },
    ],
  })
})

test('an activity is placed at one point or after every branch', () => {
  const one = placed(FLOW, { source: 'g2' }, { configuration_id: 20 }, counter())
  expect(one.nodes).toHaveLength(FLOW.nodes.length + 1)
  const all = placed(FLOW, { all: 'c1' }, { configuration_id: 20 }, counter())
  expect(all.nodes).toHaveLength(FLOW.nodes.length + 2)
})

test('only an option whose game no other option shares can be shown as a tick', () => {
  expect(representable(FLOW, 'c1')).toEqual(
    new Map([
      [15, 'a'],
      [16, 'c'],
    ]),
  )
  const twice: Flow = {
    ...FLOW,
    nodes: FLOW.nodes.map((node) => (node.id === 'g3' ? { ...node, configuration_id: 15 } : node)),
  }
  expect(representable(twice, 'c1')).toEqual(new Map())
})

test('adjusting a choice adds the new ticks and removes the cleared ones', () => {
  const same = adjusted(FLOW, 'c1', [15, 16], NAMES, counter())
  expect(same.flow).toBe(FLOW)
  expect(same.lost).toEqual([])

  const more = adjusted(FLOW, 'c1', [15, 16, 20], NAMES, counter())
  const choice = more.flow.nodes.find((node) => node.id === 'c1')!
  expect(choice.options!.map((option) => option.label)).toEqual([
    '再玩',
    '結束',
    '買東西',
    '過馬路',
  ])
  expect(more.lost).toEqual([])

  const fewer = adjusted(FLOW, 'c1', [15], NAMES, counter())
  expect(fewer.flow.nodes.map((node) => node.id)).toEqual([
    'start',
    'g1',
    'c1',
    'g2',
    'end1',
    'end2',
  ])
  expect(fewer.lost).toEqual([{ label: '買東西', games: 2, choices: 0 }])
  expect(fewer.collapsed).toBe(false)
})

test('adjusting a choice down to one option says the choice goes', () => {
  const two = adjusted(FLOW, 'c1', [15], NAMES, counter()).flow
  const withoutEnd: Flow = {
    nodes: two.nodes
      .filter((node) => node.id !== 'end1')
      .map((node) =>
        node.id === 'c1'
          ? { ...node, options: [...node.options!, { id: 'd', label: '買' }] }
          : node,
      )
      .concat([
        { id: 'g9', type: 'game', configuration_id: 16 },
        { id: 'end9', type: 'end' },
      ]),
    edges: two.edges
      .filter((edge) => edge.option_id !== 'b')
      .concat([
        { source: 'c1', option_id: 'd', target: 'g9' },
        { source: 'g9', target: 'end9' },
      ]),
  }
  withoutEnd.nodes = withoutEnd.nodes.map((node) =>
    node.id === 'c1'
      ? { ...node, options: node.options!.filter((option) => option.id !== 'b') }
      : node,
  )
  const result = adjusted(withoutEnd, 'c1', [15], NAMES, counter())
  expect(result.collapsed).toBe(true)
  expect(result.flow.nodes.some((node) => node.id === 'c1')).toBe(false)
  expect(result.lost).toEqual([{ label: '買', games: 1, choices: 0 }])
})
