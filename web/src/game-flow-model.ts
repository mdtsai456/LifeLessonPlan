// The game flow as the editor holds it, and every change a teacher can make to it.
// Given a flow the API accepts and the ids of nodes of the right type, each function
// returns another such flow, or the same flow when the change does not apply. The one
// rule they leave to the page is MAX_NODES: the page counts the result before it
// applies it, so that it can say by how much it is over.
// Positions are not kept here: game-flow-layout.ts computes them.

export type Option = { id: string; label: string }
export type FlowNode = {
  id: string
  type: string
  configuration_id?: number
  prompt?: string
  options?: Option[]
}
export type FlowEdge = { source: string; target: string; option_id?: string }
export type Flow = { nodes: FlowNode[]; edges: FlowEdge[] }

// Where something hangs: after a start or game node, or under one option of a choice.
export type Slot = { source: string; option_id?: string }
// An option of a new choice. Without a configuration it lets the student stop.
export type Pick = { label: string; configuration_id?: number }
export type Activity = { configuration_id: number } | { prompt: string; options: Pick[] }
export type Position = { x: number; y: number }

export const MAX_NODES = 50

export const EMPTY: Flow = { nodes: [{ id: 'start', type: 'start' }], edges: [] }

export function fromApi(stored: {
  nodes: (FlowNode & { position?: Position })[]
  edges: FlowEdge[]
}): Flow {
  return {
    nodes: stored.nodes.map((node) => {
      const rest = { ...node }
      delete rest.position
      return rest
    }),
    // Only an edge that leaves a choice belongs to an option.
    edges: stored.edges.map(({ source, target, option_id }) => ({
      source,
      target,
      ...(option_id && nodeOf(stored, source)?.type === 'choice' ? { option_id } : {}),
    })),
  }
}

export function toApi(flow: Flow, positions: Record<string, Position>) {
  return {
    nodes: flow.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      position: positions[node.id],
      ...(node.type === 'game' ? { configuration_id: node.configuration_id } : {}),
      ...(node.type === 'choice'
        ? {
            prompt: node.prompt ?? '',
            options: node.options!.map(({ id, label }) => ({ id, label })),
          }
        : {}),
    })),
    edges: flow.edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      ...(edge.option_id ? { option_id: edge.option_id } : {}),
    })),
  }
}

export const nodeOf = (flow: Flow, id: string) => flow.nodes.find((node) => node.id === id)
const leaving = (slot: Slot) => (edge: FlowEdge) =>
  edge.source === slot.source && edge.option_id === slot.option_id
export const targetOf = (flow: Flow, slot: Slot) => flow.edges.find(leaving(slot))?.target
export const slotOf = (flow: Flow, id: string): Slot | undefined => {
  const edge = flow.edges.find((each) => each.target === id)
  return edge && { source: edge.source, ...(edge.option_id ? { option_id: edge.option_id } : {}) }
}

// What follows a node directly: one node, or one per option in the options' order.
export function childrenOf(flow: Flow, id: string): string[] {
  const node = nodeOf(flow, id)!
  const slots: Slot[] =
    node.type === 'choice'
      ? node.options!.map((option) => ({ source: id, option_id: option.id }))
      : [{ source: id }]
  return slots.flatMap((slot) => targetOf(flow, slot) ?? [])
}

// The node and everything after it, parents before children.
export function subtree(flow: Flow, root: string): string[] {
  return [root, ...childrenOf(flow, root).flatMap((child) => subtree(flow, child))]
}

function point(flow: Flow, slot: Slot, target: string): Flow {
  return {
    nodes: flow.nodes,
    edges: [...flow.edges.filter((edge) => !leaving(slot)(edge)), { ...slot, target }],
  }
}

function without(flow: Flow, ids: string[]): Flow {
  const gone = new Set(ids)
  return {
    nodes: flow.nodes.filter((node) => !gone.has(node.id)),
    edges: flow.edges.filter((edge) => !gone.has(edge.source) && !gone.has(edge.target)),
  }
}

// A flow whose start leads to no game has nothing worth keeping.
function tidy(flow: Flow): Flow {
  if (flow.nodes.some((node) => node.type === 'game')) return flow
  return { nodes: flow.nodes.filter((node) => node.type === 'start'), edges: [] }
}

function copyOf(flow: Flow, root: string, newId: () => string): Flow & { root: string } {
  const ids = new Map<string, string>()
  const renamed = (id: string) => ids.get(id) ?? ids.set(id, newId()).get(id)!
  const members = new Set(subtree(flow, root))
  return {
    root: renamed(root),
    nodes: flow.nodes
      .filter((node) => members.has(node.id))
      .map((node) => ({
        ...node,
        id: renamed(node.id),
        ...(node.options
          ? { options: node.options.map((option) => ({ ...option, id: renamed(option.id) })) }
          : {}),
      })),
    edges: flow.edges
      .filter((edge) => members.has(edge.source))
      .map((edge) => ({
        source: renamed(edge.source),
        target: renamed(edge.target),
        ...(edge.option_id ? { option_id: renamed(edge.option_id) } : {}),
      })),
  }
}

// Puts the activity at the slot. What hung there before follows the new game; for a
// choice it follows the first game branch and a copy of it follows each other one.
// A choice needs two options with labels, a game among them, and does not go
// straight under an option of another choice.
export function add(flow: Flow, slot: Slot, activity: Activity, newId: () => string): Flow {
  if (
    'options' in activity &&
    (slot.option_id ||
      activity.options.length < 2 ||
      !activity.options.some((pick) => pick.configuration_id) ||
      activity.options.some((pick) => !pick.label.trim()))
  )
    return flow
  const nodes = [...flow.nodes]
  const edges = flow.edges.filter((edge) => !leaving(slot)(edge))
  const before = targetOf(flow, slot)
  let used = false
  const end = () => {
    const id = newId()
    nodes.push({ id, type: 'end' })
    return id
  }
  const follows = () => {
    if (!before) return end()
    if (!used) {
      used = true
      return before
    }
    const copy = copyOf(flow, before, newId)
    nodes.push(...copy.nodes)
    edges.push(...copy.edges)
    return copy.root
  }
  const game = (configuration_id: number) => {
    const id = newId()
    nodes.push({ id, type: 'game', configuration_id })
    edges.push({ source: id, target: follows() })
    return id
  }

  if ('configuration_id' in activity) {
    edges.push({ ...slot, target: game(activity.configuration_id) })
    return { nodes, edges }
  }
  const choice = newId()
  const options = activity.options.map((pick) => ({ id: newId(), label: pick.label }))
  nodes.push({ id: choice, type: 'choice', prompt: activity.prompt, options })
  edges.push({ ...slot, target: choice })
  activity.options.forEach((pick, index) => {
    const target = pick.configuration_id ? game(pick.configuration_id) : end()
    edges.push({ source: choice, option_id: options[index].id, target })
  })
  return { nodes, edges }
}

export const startOf = (flow: Flow) => flow.nodes.find((node) => node.type === 'start')!.id

// The ends under a node that follow a game. An end an option points at is the
// student's own choice to stop, and nothing is added before it.
export function openSlots(flow: Flow, root: string): Slot[] {
  return subtree(flow, root)
    .filter((id) => nodeOf(flow, id)!.type === 'end')
    .map((id) => slotOf(flow, id)!)
    .filter((slot) => !slot.option_id)
}

export const openEnds = (flow: Flow, choice: string) => openSlots(flow, choice).length

export function addToAll(
  flow: Flow,
  choice: string,
  activity: Activity,
  newId: () => string,
): Flow {
  return openSlots(flow, choice).reduce((result, slot) => add(result, slot, activity, newId), flow)
}

// The option keeps a label the teacher wrote. One that is still the old
// configuration's name follows the new configuration.
export function replaceConfiguration(
  flow: Flow,
  game: string,
  configuration_id: number,
  names: Map<number, string>,
): Flow {
  const before = nodeOf(flow, game)!.configuration_id!
  const slot = slotOf(flow, game)!
  const name = names.get(configuration_id)
  return {
    nodes: flow.nodes.map((node) => {
      if (node.id === game) return { ...node, configuration_id }
      if (node.id !== slot.source || !node.options || !name) return node
      return {
        ...node,
        options: node.options.map((option) =>
          option.id === slot.option_id && option.label === names.get(before)
            ? { ...option, label: name }
            : option,
        ),
      }
    }),
    edges: flow.edges,
  }
}

// The game above (up) or below (down) that this game may change places with.
function neighbour(flow: Flow, id: string, direction: 'up' | 'down'): string | undefined {
  if (nodeOf(flow, id)?.type !== 'game') return undefined
  const slot = slotOf(flow, id)!
  if (slot.option_id) return undefined
  if (direction === 'down') {
    const below = targetOf(flow, { source: id })!
    return nodeOf(flow, below)!.type === 'game' ? below : undefined
  }
  const above = nodeOf(flow, slot.source)!
  return above.type === 'game' && !slotOf(flow, above.id)!.option_id ? above.id : undefined
}

export const canMove = (flow: Flow, game: string, direction: 'up' | 'down') =>
  neighbour(flow, game, direction) !== undefined

export function move(flow: Flow, game: string, direction: 'up' | 'down'): Flow {
  const other = neighbour(flow, game, direction)
  if (!other) return flow
  const [upper, lower] = direction === 'up' ? [other, game] : [game, other]
  const after = targetOf(flow, { source: lower })!
  let result = point(flow, slotOf(flow, upper)!, lower)
  result = point(result, { source: lower }, upper)
  return point(result, { source: upper }, after)
}

export function removeGame(flow: Flow, game: string): Flow {
  const slot = slotOf(flow, game)!
  if (slot.option_id) return flow
  const after = targetOf(flow, { source: game })!
  return tidy(point(without(flow, [game]), slot, after))
}

export function addOption(flow: Flow, choice: string, pick: Pick, newId: () => string): Flow {
  const option = { id: newId(), label: pick.label }
  const target = newId()
  const nodes = flow.nodes.map((node) =>
    node.id === choice ? { ...node, options: [...node.options!, option] } : node,
  )
  const edges = [...flow.edges, { source: choice, option_id: option.id, target }]
  if (!pick.configuration_id) return { nodes: [...nodes, { id: target, type: 'end' }], edges }
  const end = newId()
  return {
    nodes: [
      ...nodes,
      { id: target, type: 'game', configuration_id: pick.configuration_id },
      { id: end, type: 'end' },
    ],
    edges: [...edges, { source: target, target: end }],
  }
}

// Removes the option and its branch. A choice left with one option is replaced by
// what is under that option.
export function removeOption(flow: Flow, choice: string, option: string): Flow {
  const left = nodeOf(flow, choice)!.options!.filter((each) => each.id !== option)
  if (left.length === 1) return removeChoice(flow, choice, left[0].id)
  const branch = subtree(flow, targetOf(flow, { source: choice, option_id: option })!)
  const result = without(flow, branch)
  return tidy({
    nodes: result.nodes.map((node) => (node.id === choice ? { ...node, options: left } : node)),
    edges: result.edges,
  })
}

// Replaces the choice by the branch under `keep`, or by an end when none is kept.
export function removeChoice(flow: Flow, choice: string, keep?: string): Flow {
  const all = subtree(flow, choice)
  const kept = keep
    ? subtree(flow, targetOf(flow, { source: choice, option_id: keep })!)
    : [all.find((id) => nodeOf(flow, id)!.type === 'end')!]
  const slot = slotOf(flow, choice)!
  const result = without(
    flow,
    all.filter((id) => !kept.includes(id)),
  )
  return tidy(point(result, slot, kept[0]))
}

// The options are the choice's own, in the order and with the labels they should have.
export function setTexts(flow: Flow, choice: string, prompt: string, options: Option[]): Flow {
  const own = nodeOf(flow, choice)!.options!.map((option) => option.id)
  const given = new Set(options.map((option) => option.id))
  if (
    options.length !== own.length ||
    !own.every((id) => given.has(id)) ||
    options.some((option) => !option.label.trim())
  )
    return flow
  return {
    nodes: flow.nodes.map((node) => (node.id === choice ? { ...node, prompt, options } : node)),
    edges: flow.edges,
  }
}

// What a removal would take away: the node itself and everything after it.
export function under(flow: Flow, root: string) {
  const nodes = subtree(flow, root).map((id) => nodeOf(flow, id)!)
  return {
    branches: nodeOf(flow, root)!.options?.length ?? 0,
    games: nodes.filter((node) => node.type === 'game').length,
    choices: nodes.filter((node) => node.type === 'choice').length,
  }
}
