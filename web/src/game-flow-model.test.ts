import { expect, test } from 'vitest'
import toml from '../../api/config.toml?raw'
import {
  add,
  addOption,
  addToAll,
  canMove,
  EMPTY,
  fromApi,
  MAX_NODES,
  move,
  openEnds,
  removeChoice,
  removeGame,
  removeOption,
  replaceConfiguration,
  setTexts,
  toApi,
  under,
} from './game-flow-model.ts'
import type { Flow } from './game-flow-model.ts'

// The rules of api/app/game_flows.py that an editing operation could break.
function problems(flow: Flow): string[] {
  const found: string[] = []
  const ids = flow.nodes.map((node) => node.id)
  if (new Set(ids).size !== ids.length) found.push('duplicate node id')
  if (flow.nodes.filter((node) => node.type === 'start').length !== 1) found.push('start count')
  if (!flow.nodes.some((node) => node.type === 'game')) found.push('no game')
  const options = flow.nodes.flatMap((node) => node.options ?? []).map((option) => option.id)
  if (new Set(options).size !== options.length) found.push('duplicate option id')
  for (const edge of flow.edges)
    if (!ids.includes(edge.source) || !ids.includes(edge.target)) found.push('unknown node')
  for (const node of flow.nodes) {
    const out = flow.edges.filter((edge) => edge.source === node.id)
    const incoming = flow.edges.filter((edge) => edge.target === node.id).length
    if (incoming !== (node.type === 'start' ? 0 : 1)) found.push(`in-degree of ${node.id}`)
    if (node.type === 'end' && out.length) found.push(`end ${node.id} goes on`)
    if (node.type === 'start' || node.type === 'game')
      if (out.length !== 1 || out[0].option_id) found.push(`out-degree of ${node.id}`)
    if (node.type === 'choice') {
      if (node.options!.length < 2) found.push(`options of ${node.id}`)
      if (out.length !== node.options!.length) found.push(`out-degree of ${node.id}`)
      for (const option of node.options!) {
        if (!option.label.trim()) found.push(`empty label in ${node.id}`)
        if (out.filter((edge) => edge.option_id === option.id).length !== 1)
          found.push(`option ${option.id}`)
      }
    }
    if (node.type === 'game' && !node.configuration_id) found.push(`no configuration ${node.id}`)
  }
  const reached = new Set(['start'])
  for (let grew = true; grew;) {
    grew = false
    for (const edge of flow.edges)
      if (reached.has(edge.source) && !reached.has(edge.target)) {
        reached.add(edge.target)
        grew = true
      }
  }
  if (reached.size !== ids.length) found.push('unreachable')
  return found
}

function counter() {
  let next = 0
  return () => `n${++next}`
}

function frozen<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(frozen)
    Object.freeze(value)
  }
  return value
}

// start → g1 → c1 ─ a 再玩 → g2 → end2
//                 ├ b 結束 → end1
//                 └ c 休息 → end3
const BASE: Flow = frozen({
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
        { id: 'c', label: '休息' },
      ],
    },
    { id: 'g2', type: 'game', configuration_id: 15 },
    { id: 'end1', type: 'end' },
    { id: 'end2', type: 'end' },
    { id: 'end3', type: 'end' },
  ],
  edges: [
    { source: 'start', target: 'g1' },
    { source: 'g1', target: 'c1' },
    { source: 'c1', option_id: 'a', target: 'g2' },
    { source: 'c1', option_id: 'b', target: 'end1' },
    { source: 'c1', option_id: 'c', target: 'end3' },
    { source: 'g2', target: 'end2' },
  ],
})

// start → A(1) → B(2) → C(3) → end
function line(): Flow {
  const id = counter()
  let flow = add(EMPTY, { source: 'start' }, { configuration_id: 1 }, id)
  flow = add(flow, { source: 'n1' }, { configuration_id: 2 }, id)
  flow = add(flow, { source: 'n3' }, { configuration_id: 3 }, id)
  return frozen(flow)
}

const node = (flow: Flow, id: string) => flow.nodes.find((each) => each.id === id)!
const next = (flow: Flow, source: string, option_id?: string) =>
  flow.edges.find((edge) => edge.source === source && edge.option_id === option_id)!.target
const order = (flow: Flow) => {
  const configurations: number[] = []
  for (let at = next(flow, 'start'); node(flow, at).type === 'game'; at = next(flow, at))
    configurations.push(node(flow, at).configuration_id!)
  return configurations
}

test('the node limit is the one in api/config.toml', () => {
  expect(toml).toContain(`game_flow_max_nodes = ${MAX_NODES}\n`)
})

test('the first game of an empty flow gets its edges and its end', () => {
  const flow = add(EMPTY, { source: 'start' }, { configuration_id: 12 }, counter())
  expect(flow.nodes).toEqual([
    { id: 'start', type: 'start' },
    { id: 'n1', type: 'game', configuration_id: 12 },
    { id: 'n2', type: 'end' },
  ])
  expect(problems(flow)).toEqual([])
  expect(next(flow, 'start')).toBe('n1')
  expect(next(flow, 'n1')).toBe('n2')
})

test('a choice in an empty flow gets an option, a game and an end per configuration', () => {
  const flow = add(
    EMPTY,
    { source: 'start' },
    {
      prompt: '今天想玩哪個遊戲？',
      options: [
        { label: '水果配對', configuration_id: 12 },
        { label: '動物配對', configuration_id: 13 },
        { label: '我想休息' },
      ],
    },
    counter(),
  )
  expect(problems(flow)).toEqual([])
  const choice = node(flow, next(flow, 'start'))
  expect(choice.prompt).toBe('今天想玩哪個遊戲？')
  expect(choice.options!.map((option) => option.label)).toEqual([
    '水果配對',
    '動物配對',
    '我想休息',
  ])
  const targets = choice.options!.map((option) => node(flow, next(flow, choice.id, option.id)))
  expect(targets.map((target) => target.configuration_id)).toEqual([12, 13, undefined])
  expect(targets[2].type).toBe('end')
  expect(node(flow, next(flow, targets[0].id)).type).toBe('end')
  expect(flow.nodes).toHaveLength(7)
})

test('a game added in the middle keeps what came after it', () => {
  const flow = add(BASE, { source: 'start' }, { configuration_id: 99 }, counter())
  expect(problems(flow)).toEqual([])
  expect(next(flow, 'start')).toBe('n1')
  expect(next(flow, 'n1')).toBe('g1')
  expect(flow.nodes).toEqual([...BASE.nodes, { id: 'n1', type: 'game', configuration_id: 99 }])
})

test('a game added after the last game goes before the end', () => {
  const flow = add(BASE, { source: 'g2' }, { configuration_id: 99 }, counter())
  expect(problems(flow)).toEqual([])
  expect(next(flow, next(flow, 'g2'))).toBe('end2')
})

test('a choice added in the middle copies what came after it into each game branch', () => {
  const flow = add(
    BASE,
    { source: 'start' },
    {
      prompt: '先玩哪個？',
      options: [
        { label: '甲', configuration_id: 1 },
        { label: '乙', configuration_id: 2 },
        { label: '不玩了' },
      ],
    },
    counter(),
  )
  expect(problems(flow)).toEqual([])
  // 7 + the choice + two games + the end of 不玩了 + a copy of g1's six nodes
  expect(flow.nodes).toHaveLength(17)
  const choice = node(flow, next(flow, 'start'))
  const [first, second, stop] = choice.options!.map((option) => next(flow, choice.id, option.id))
  expect(next(flow, first)).toBe('g1')
  expect(node(flow, stop).type).toBe('end')

  const copy = node(flow, next(flow, second))
  expect(copy.id).not.toBe('g1')
  expect(copy.configuration_id).toBe(12)
  const copiedChoice = node(flow, next(flow, copy.id))
  expect(copiedChoice.prompt).toBe('接下來呢？')
  expect(copiedChoice.options!.map((option) => option.label)).toEqual(['再玩', '結束', '休息'])
  expect(copiedChoice.options!.map((option) => option.id)).not.toContain('a')
  const again = node(flow, next(flow, copiedChoice.id, copiedChoice.options![0].id))
  expect(again.configuration_id).toBe(15)
  expect(again.id).not.toBe('g2')
})

test('adding to all branches skips the ends a student chooses', () => {
  expect(openEnds(BASE, 'c1')).toBe(1)
  const flow = addToAll(BASE, 'c1', { configuration_id: 77 }, counter())
  expect(problems(flow)).toEqual([])
  expect(flow.nodes).toHaveLength(8)
  expect(node(flow, next(flow, 'g2')).configuration_id).toBe(77)
  expect(next(flow, 'c1', 'b')).toBe('end1')
  expect(next(flow, 'c1', 'c')).toBe('end3')
})

test('adding to all branches reaches nested branches of any depth, each with its own node', () => {
  const id = counter()
  let flow = add(BASE, { source: 'g2' }, { configuration_id: 20 }, id)
  flow = add(
    flow,
    { source: 'n1' },
    {
      prompt: '',
      options: [
        { label: '甲', configuration_id: 1 },
        { label: '乙', configuration_id: 2 },
      ],
    },
    id,
  )
  expect(openEnds(flow, 'c1')).toBe(2)
  const before = flow.nodes.length
  const all = addToAll(flow, 'c1', { configuration_id: 77 }, id)
  expect(problems(all)).toEqual([])
  const added = all.nodes.filter((each) => each.configuration_id === 77)
  expect(added).toHaveLength(2)
  expect(all.nodes).toHaveLength(before + 2)

  const changed = replaceConfiguration(all, added[0].id, 78, new Map())
  expect(node(changed, added[1].id).configuration_id).toBe(77)
})

test('a choice can be added to all branches', () => {
  const flow = addToAll(
    BASE,
    'c1',
    {
      prompt: '還想玩嗎？',
      options: [{ label: '再一次', configuration_id: 15 }, { label: '不玩了' }],
    },
    counter(),
  )
  expect(problems(flow)).toEqual([])
  expect(node(flow, next(flow, 'g2')).type).toBe('choice')
})

test('replacing a configuration keeps the node and what follows it', () => {
  const flow = replaceConfiguration(BASE, 'g1', 40, new Map())
  expect(node(flow, 'g1').configuration_id).toBe(40)
  expect(flow.edges).toEqual(BASE.edges)
  expect(node(flow, 'c1')).toEqual(node(BASE, 'c1'))
})

test('replacing the first game of a branch renames its option only if the name was untouched', () => {
  const names = new Map([
    [15, '再玩'],
    [40, '早餐採買'],
  ])
  const renamed = replaceConfiguration(BASE, 'g2', 40, names)
  expect(node(renamed, 'c1').options![0]).toEqual({ id: 'a', label: '早餐採買' })

  const custom = replaceConfiguration(BASE, 'g2', 40, new Map([...names, [15, '翻牌乙']]))
  expect(node(custom, 'c1').options![0]).toEqual({ id: 'a', label: '再玩' })
})

test('a game moves within its run of games', () => {
  const flow = line()
  expect(order(flow)).toEqual([1, 2, 3])
  const down = move(flow, 'n3', 'down')
  expect(problems(down)).toEqual([])
  expect(order(down)).toEqual([1, 3, 2])
  const up = move(flow, 'n3', 'up')
  expect(problems(up)).toEqual([])
  expect(order(up)).toEqual([2, 1, 3])
  expect(canMove(flow, 'n1', 'up')).toBe(false)
  expect(canMove(flow, 'n4', 'down')).toBe(false)
  expect(move(flow, 'n1', 'up')).toBe(flow)
})

test('the first game of a branch stays first, and nothing moves across a choice', () => {
  const flow = add(BASE, { source: 'g2' }, { configuration_id: 20 }, counter())
  expect(canMove(flow, 'g2', 'down')).toBe(false)
  expect(canMove(flow, 'g2', 'up')).toBe(false)
  expect(canMove(flow, 'n1', 'up')).toBe(false)
  expect(canMove(flow, 'g1', 'down')).toBe(false)
  expect(canMove(flow, 'start', 'down')).toBe(false)
  expect(canMove(flow, 'c1', 'up')).toBe(false)
})

test('removing a game joins its neighbours', () => {
  const flow = removeGame(line(), 'n3')
  expect(problems(flow)).toEqual([])
  expect(order(flow)).toEqual([1, 3])
  const beforeChoice = removeGame(
    add(BASE, { source: 'start' }, { configuration_id: 9 }, counter()),
    'g1',
  )
  expect(problems(beforeChoice)).toEqual([])
  expect(next(beforeChoice, 'n1')).toBe('c1')
})

test('removing the last game leaves an empty flow', () => {
  const flow = add(EMPTY, { source: 'start' }, { configuration_id: 12 }, counter())
  expect(removeGame(flow, 'n1')).toEqual(EMPTY)
})

test('the first game of a branch is not removed on its own', () => {
  expect(removeGame(BASE, 'g2')).toBe(BASE)
})

test('removing an option removes its branch', () => {
  const flow = removeOption(BASE, 'c1', 'a')
  expect(problems(flow)).toEqual([])
  expect(flow.nodes.map((each) => each.id)).toEqual(['start', 'g1', 'c1', 'end1', 'end3'])
  expect(node(flow, 'c1').options!.map((option) => option.id)).toEqual(['b', 'c'])
})

test('removing an option that leaves one puts what is left in place of the choice', () => {
  const two = removeOption(BASE, 'c1', 'c')
  const game = removeOption(two, 'c1', 'b')
  expect(problems(game)).toEqual([])
  expect(game.nodes.map((each) => each.id)).toEqual(['start', 'g1', 'g2', 'end2'])
  expect(next(game, 'g1')).toBe('g2')

  const end = removeOption(two, 'c1', 'a')
  expect(problems(end)).toEqual([])
  expect(end.nodes.map((each) => each.id)).toEqual(['start', 'g1', 'end1'])
})

test('a flow left with no game is empty', () => {
  const flow = add(
    EMPTY,
    { source: 'start' },
    { prompt: '', options: [{ label: '玩', configuration_id: 1 }, { label: '不玩' }] },
    counter(),
  )
  const choice = node(flow, next(flow, 'start'))
  expect(removeOption(flow, choice.id, choice.options![0].id)).toEqual(EMPTY)
  expect(removeChoice(flow, choice.id)).toEqual(EMPTY)
})

test('removing a choice keeps one branch or none', () => {
  const kept = removeChoice(BASE, 'c1', 'a')
  expect(problems(kept)).toEqual([])
  expect(kept.nodes.map((each) => each.id)).toEqual(['start', 'g1', 'g2', 'end2'])

  const none = removeChoice(BASE, 'c1')
  expect(problems(none)).toEqual([])
  expect(none.nodes.map((each) => each.id)).toEqual(['start', 'g1', 'end2'])
})

test('an option is added to a choice with its game or its end', () => {
  const id = counter()
  const game = addOption(BASE, 'c1', { label: '買早餐', configuration_id: 30 }, id)
  expect(problems(game)).toEqual([])
  const option = node(game, 'c1').options![3]
  expect(option.label).toBe('買早餐')
  const added = node(game, next(game, 'c1', option.id))
  expect(added.configuration_id).toBe(30)
  expect(node(game, next(game, added.id)).type).toBe('end')

  const end = addOption(BASE, 'c1', { label: '回家' }, id)
  expect(problems(end)).toEqual([])
  expect(node(end, next(end, 'c1', node(end, 'c1').options![3].id)).type).toBe('end')
})

test('texts and the order of options change without touching the branches', () => {
  const flow = setTexts(BASE, 'c1', '想做什麼？', [
    { id: 'c', label: '休息一下' },
    { id: 'a', label: '再玩' },
    { id: 'b', label: '結束' },
  ])
  expect(problems(flow)).toEqual([])
  expect(node(flow, 'c1').prompt).toBe('想做什麼？')
  expect(node(flow, 'c1').options).toEqual([
    { id: 'c', label: '休息一下' },
    { id: 'a', label: '再玩' },
    { id: 'b', label: '結束' },
  ])
  expect(flow.edges).toEqual(BASE.edges)
})

test('what is under a node is counted for a confirmation', () => {
  expect(under(BASE, 'c1')).toEqual({ branches: 3, games: 1, choices: 1 })
  expect(under(BASE, 'g2')).toEqual({ branches: 0, games: 1, choices: 0 })
  expect(under(BASE, 'end1')).toEqual({ branches: 0, games: 0, choices: 0 })
})

test('twenty-four choices fill an empty flow to the limit', () => {
  const picks = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ label: `${index}`, configuration_id: 1 }))
  const full = add(EMPTY, { source: 'start' }, { prompt: '', options: picks(24) }, counter())
  expect(full.nodes).toHaveLength(MAX_NODES)
  const over = add(EMPTY, { source: 'start' }, { prompt: '', options: picks(25) }, counter())
  expect(over.nodes.length).toBeGreaterThan(MAX_NODES)
})

test('a stored flow comes back from the editor with the same nodes, edges and texts', () => {
  const stored = {
    revision: 3,
    nodes: BASE.nodes.map((each, index) => ({ ...each, position: { x: index, y: 0 } })),
    edges: BASE.edges,
  }
  const flow = fromApi(stored)
  expect(flow).toEqual(BASE)
  const positions = Object.fromEntries(stored.nodes.map((each) => [each.id, each.position]))
  expect(toApi(flow, positions)).toEqual({ nodes: stored.nodes, edges: stored.edges })
})

test('only the fields the API accepts are sent', () => {
  const dirty = {
    nodes: [
      { id: 'start', type: 'start', selected: true },
      { id: 'g', type: 'game', configuration_id: 1, color: 'purple' },
      { id: 'c', type: 'end', prompt: undefined },
    ],
    edges: [
      { source: 'start', target: 'g', id: 'x', option_id: undefined },
      { source: 'g', target: 'c' },
    ],
  } as unknown as Flow
  const at = { x: 0, y: 0 }
  expect(toApi(dirty, { start: at, g: at, c: at })).toEqual({
    nodes: [
      { id: 'start', type: 'start', position: at },
      { id: 'g', type: 'game', position: at, configuration_id: 1 },
      { id: 'c', type: 'end', position: at },
    ],
    edges: [
      { source: 'start', target: 'g' },
      { source: 'g', target: 'c' },
    ],
  })
  expect(JSON.stringify(toApi(dirty, { start: at, g: at, c: at }))).not.toContain('option_id')
})

// A flow the old editor could not draw but the API accepts: an option straight to a choice.
// start → c0 ─ x → c1 ─ p → g1 → e1
//             │       └ q → e2
//             └ y → g2 → e3
const NESTED: Flow = frozen({
  nodes: [
    { id: 'start', type: 'start' },
    {
      id: 'c0',
      type: 'choice',
      prompt: '',
      options: [
        { id: 'x', label: '玩' },
        { id: 'y', label: '買' },
      ],
    },
    {
      id: 'c1',
      type: 'choice',
      prompt: '',
      options: [
        { id: 'p', label: '配對' },
        { id: 'q', label: '休息' },
      ],
    },
    { id: 'g1', type: 'game', configuration_id: 1 },
    { id: 'g2', type: 'game', configuration_id: 2 },
    { id: 'e1', type: 'end' },
    { id: 'e2', type: 'end' },
    { id: 'e3', type: 'end' },
  ],
  edges: [
    { source: 'start', target: 'c0' },
    { source: 'c0', option_id: 'x', target: 'c1' },
    { source: 'c0', option_id: 'y', target: 'g2' },
    { source: 'c1', option_id: 'p', target: 'g1' },
    { source: 'c1', option_id: 'q', target: 'e2' },
    { source: 'g1', target: 'e1' },
    { source: 'g2', target: 'e3' },
  ],
})

test('a new choice needs two options with labels, and a game among them', () => {
  const at = { source: 'start' }
  const stop = { label: '休息' }
  const play = { label: '玩', configuration_id: 1 }
  expect(add(BASE, at, { prompt: '', options: [stop, { label: '回家' }] }, counter())).toBe(BASE)
  expect(add(BASE, at, { prompt: '', options: [play] }, counter())).toBe(BASE)
  expect(add(BASE, at, { prompt: '', options: [play, { label: ' ' }] }, counter())).toBe(BASE)
  expect(add(BASE, at, { prompt: '', options: [] }, counter())).toBe(BASE)
})

test('a choice is not added straight under an option', () => {
  const activity = {
    prompt: '',
    options: [{ label: '玩', configuration_id: 1 }, { label: '休息' }],
  }
  expect(add(BASE, { source: 'c1', option_id: 'b' }, activity, counter())).toBe(BASE)
})

test('texts are refused unless they are the same options, each with a label', () => {
  const [a, b, c] = node(BASE, 'c1').options!
  expect(setTexts(BASE, 'c1', '', [a, b])).toBe(BASE)
  expect(setTexts(BASE, 'c1', '', [a, b, { id: 'z', label: '新的' }])).toBe(BASE)
  expect(setTexts(BASE, 'c1', '', [a, b, b])).toBe(BASE)
  expect(setTexts(BASE, 'c1', '', [a, b, { ...c, label: '  ' }])).toBe(BASE)
})

test('an option straight to a choice survives the removals around it', () => {
  const outer = removeOption(NESTED, 'c0', 'y')
  expect(problems(outer)).toEqual([])
  expect(next(outer, 'start')).toBe('c1')

  const inner = removeOption(NESTED, 'c1', 'q')
  expect(problems(inner)).toEqual([])
  expect(next(inner, 'c0', 'x')).toBe('g1')

  const none = removeChoice(NESTED, 'c1')
  expect(problems(none)).toEqual([])
  expect(node(none, next(none, 'c0', 'x')).type).toBe('end')

  const kept = removeChoice(NESTED, 'c0', 'x')
  expect(problems(kept)).toEqual([])
  expect(next(kept, 'start')).toBe('c1')
})

test('an option straight to a choice is copied as it is', () => {
  const flow = add(
    NESTED,
    { source: 'start' },
    {
      prompt: '',
      options: [
        { label: '甲', configuration_id: 8 },
        { label: '乙', configuration_id: 9 },
      ],
    },
    counter(),
  )
  expect(problems(flow)).toEqual([])
  expect(flow.nodes).toHaveLength(NESTED.nodes.length * 2 + 2)
  const straight = flow.edges.filter(
    (edge) => edge.option_id && node(flow, edge.target).type === 'choice',
  )
  expect(straight).toHaveLength(2)
})

test('a choice added to all branches goes to every tail, whatever its depth', () => {
  const flow = addToAll(
    NESTED,
    'c0',
    { prompt: '還要嗎？', options: [{ label: '再一次', configuration_id: 5 }, { label: '不要' }] },
    counter(),
  )
  expect(problems(flow)).toEqual([])
  expect(node(flow, next(flow, 'g1')).prompt).toBe('還要嗎？')
  expect(node(flow, next(flow, 'g2')).prompt).toBe('還要嗎？')
  expect(next(flow, 'c1', 'q')).toBe('e2')
})

test('a start node keeps its id when the flow empties', () => {
  const flow: Flow = {
    nodes: [
      { id: 's0', type: 'start' },
      { id: 'g', type: 'game', configuration_id: 1 },
      { id: 'e', type: 'end' },
    ],
    edges: [
      { source: 's0', target: 'g' },
      { source: 'g', target: 'e' },
    ],
  }
  expect(removeGame(flow, 'g')).toEqual({ nodes: [{ id: 's0', type: 'start' }], edges: [] })
})

test('an option id on an edge that leaves no choice is dropped on loading', () => {
  const flow = fromApi({
    nodes: BASE.nodes,
    edges: BASE.edges.map((edge) => (edge.source === 'g1' ? { ...edge, option_id: 'zzz' } : edge)),
  })
  expect(flow).toEqual(BASE)
})

test('an option is sent with its id and label only', () => {
  const flow = setTexts(
    BASE,
    'c1',
    '',
    node(BASE, 'c1').options!.map((option) => ({ ...option, selected: true })),
  )
  const sent = toApi(flow, {}).nodes.find((each) => each.id === 'c1')!
  expect(sent.options).toEqual(node(BASE, 'c1').options)
})
