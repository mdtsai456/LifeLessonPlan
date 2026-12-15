// Where each node of a game flow is drawn. A position is the top-left corner of a
// box NODE_WIDTH wide; the page gives every node that width.

import { childrenOf } from './game-flow-model.ts'
import type { Flow, Position } from './game-flow-model.ts'

export const NODE_WIDTH = 200
export const COLUMN_GAP = 40
export const ROW = 110
// Room under a choice for the labels of its options.
const LABELS = 40
export const INDENT = 40

const startOf = (flow: Flow) => flow.nodes.find((node) => node.type === 'start')!.id
const isChoice = (flow: Flow, id: string) =>
  flow.nodes.find((node) => node.id === id)!.type === 'choice'

// A tree that reads downwards: a choice is centred over its branches, which stand
// side by side in the order of the options.
export function treeLayout(flow: Flow): Record<string, Position> {
  const at: Record<string, Position> = {}
  const widths = new Map<string, number>()
  const width = (id: string): number => {
    if (!widths.has(id)) {
      const children = childrenOf(flow, id).map(width)
      const total = children.reduce((sum, each) => sum + each, 0)
      widths.set(id, Math.max(NODE_WIDTH, total + COLUMN_GAP * (children.length - 1)))
    }
    return widths.get(id)!
  }
  const place = (id: string, left: number, y: number) => {
    at[id] = { x: left + (width(id) - NODE_WIDTH) / 2, y }
    const below = y + ROW + (isChoice(flow, id) ? LABELS : 0)
    for (const child of childrenOf(flow, id)) {
      place(child, left, below)
      left += width(child) + COLUMN_GAP
    }
  }
  place(startOf(flow), 0, 0)
  return at
}

// One node per row, the branches of a choice indented under it. It grows wider
// only with choices inside choices, so it fits a narrow canvas.
export function outlineLayout(flow: Flow): Record<string, Position> {
  const at: Record<string, Position> = {}
  let y = 0
  const place = (id: string, depth: number) => {
    at[id] = { x: depth * INDENT, y }
    y += ROW
    const choice = isChoice(flow, id)
    for (const child of childrenOf(flow, id)) {
      if (choice) y += LABELS
      place(child, choice ? depth + 1 : depth)
    }
  }
  place(startOf(flow), 0)
  return at
}
