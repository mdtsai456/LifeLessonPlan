// What the teacher is doing on the game flow page, and what a selection in the picker
// would do to the flow. Saving and conflicts are the Editor of editor.ts.

import {
  add,
  addOption,
  addToAll,
  nodeOf,
  openSlots,
  removeOption,
  startOf,
  targetOf,
  under,
} from './game-flow-model.ts'
import type { Activity, Flow, Slot } from './game-flow-model.ts'

// Where the next activity goes: at one slot, or after every branch of a choice.
export type Place = Slot | { all: string }

/**
 * What the picker is for at the moment.
 *
 *              ┌─placed─┐
 *              ▼        │        ──replace──▶ replacing ─┐
 *            adding ────┘        ──adjust───▶ adjusting ─┼─finished─▶ adding
 *                                ──word─────▶ wording  ──┘
 *
 * `adding` puts new activities at a place; `at` is null for the place the page picks
 * itself. The other three change one activity that is already there, and end only when
 * the teacher applies or cancels: nothing else on the canvas opens meanwhile.
 */
export type Mode =
  | { status: 'adding'; at: Place | null }
  | { status: 'replacing'; game: string }
  | { status: 'adjusting'; choice: string }
  | { status: 'wording'; choice: string }

export type ModeEvent =
  | { type: 'placed'; at: Place }
  | { type: 'replace'; game: string }
  | { type: 'adjust'; choice: string }
  | { type: 'word'; choice: string }
  | { type: 'finished' }

export function step(state: Mode, event: ModeEvent): Mode {
  if (state.status !== 'adding')
    return event.type === 'finished' ? { status: 'adding', at: null } : state
  switch (event.type) {
    case 'placed':
      return { status: 'adding', at: event.at }
    case 'replace':
      return { status: 'replacing', game: event.game }
    case 'adjust':
      return { status: 'adjusting', choice: event.choice }
    case 'word':
      return { status: 'wording', choice: event.choice }
    case 'finished':
      return state
  }
}

// An undo, or a removal, can take away the node a mode is about.
export function settled(mode: Mode, flow: Flow): Mode {
  const subject =
    mode.status === 'adding'
      ? mode.at && ('all' in mode.at ? mode.at.all : mode.at.source)
      : mode.status === 'replacing'
        ? mode.game
        : mode.choice
  return subject === null || nodeOf(flow, subject) ? mode : { status: 'adding', at: null }
}

export function defaultPlace(flow: Flow): Slot {
  const start = startOf(flow)
  return targetOf(flow, { source: start })
    ? (openSlots(flow, start)[0] ?? { source: start })
    : { source: start }
}

export type History = { past: Flow[]; present: Flow; future: Flow[] }

export const started = (flow: Flow): History => ({ past: [], present: flow, future: [] })

export function applied(history: History, flow: Flow): History {
  if (flow === history.present) return history
  return { past: [...history.past, history.present], present: flow, future: [] }
}

export function undone(history: History): History {
  if (history.past.length === 0) return history
  return {
    past: history.past.slice(0, -1),
    present: history.past.at(-1)!,
    future: [history.present, ...history.future],
  }
}

export function redone(history: History): History {
  if (history.future.length === 0) return history
  return {
    past: [...history.past, history.present],
    present: history.future[0],
    future: history.future.slice(1),
  }
}

// What is ticked in the picker for a new activity, and the texts of a new choice.
// `labels` holds only the option texts the teacher changed; `end` is the text of the
// option that lets the student stop, or null without one.
export type Draft = {
  kind: 'game' | 'choice'
  chosen: number[]
  prompt: string
  labels: Record<number, string>
  end: string | null
}

export function activityOf(draft: Draft, names: Map<number, string>): Activity | null {
  if (draft.kind === 'game')
    return draft.chosen.length === 1 ? { configuration_id: draft.chosen[0] } : null
  const options = [
    ...draft.chosen.map((id) => ({
      label: (draft.labels[id] ?? names.get(id) ?? '').trim(),
      configuration_id: id,
    })),
    ...(draft.end === null ? [] : [{ label: draft.end.trim() }]),
  ]
  if (draft.chosen.length === 0 || options.length < 2 || options.some((each) => !each.label))
    return null
  return { prompt: draft.prompt.trim(), options }
}

export function placed(flow: Flow, at: Place, activity: Activity, newId: () => string): Flow {
  return 'all' in at ? addToAll(flow, at.all, activity, newId) : add(flow, at, activity, newId)
}

// The options of a choice that a tick can stand for: those that lead to a game whose
// configuration no other option of the choice leads to. Configuration → option id.
export function representable(flow: Flow, choice: string): Map<number, string> {
  const found = new Map<number, string>()
  const seen = new Map<number, number>()
  for (const option of nodeOf(flow, choice)!.options!) {
    const target = nodeOf(flow, targetOf(flow, { source: choice, option_id: option.id })!)!
    if (target.type !== 'game') continue
    const id = target.configuration_id!
    seen.set(id, (seen.get(id) ?? 0) + 1)
    found.set(id, option.id)
  }
  for (const [id, count] of seen) if (count > 1) found.delete(id)
  return found
}

// The choice with a branch for each new tick and without the branches whose tick was
// cleared. `lost` lists what goes with those; `collapsed` says the choice itself went,
// because one option was left.
export function adjusted(
  flow: Flow,
  choice: string,
  chosen: number[],
  names: Map<number, string>,
  newId: () => string,
) {
  const before = representable(flow, choice)
  const cleared = [...before.keys()].filter((id) => !chosen.includes(id))
  // With every option cleared there is no choice left to make, and nothing to apply.
  if (cleared.length === nodeOf(flow, choice)!.options!.length && chosen.length === 0)
    return { flow, lost: [], collapsed: false }
  let result = flow
  for (const id of chosen)
    if (!before.has(id))
      result = addOption(result, choice, { label: names.get(id)!, configuration_id: id }, newId)
  const lost = []
  for (const [id, option] of before) {
    if (chosen.includes(id)) continue
    const label = nodeOf(flow, choice)!.options!.find((each) => each.id === option)!.label
    const { games, choices } = under(flow, targetOf(flow, { source: choice, option_id: option })!)
    lost.push({ label, games, choices })
    result = removeOption(result, choice, option)
  }
  return { flow: result, lost, collapsed: !nodeOf(result, choice) }
}
