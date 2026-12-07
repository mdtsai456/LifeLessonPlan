import { useReducer } from 'react'
import { ApiError } from './api.ts'
import { messageOf } from './request.ts'
import type { Message } from './request.ts'

/**
 * What an editor of content that has a revision can be doing. It holds no content: the page
 * keeps what is being edited, and the revision, itself.
 *
 *   loading ──loaded──▶ editing ──started──▶ saving ──conflicted──▶ conflict ──started──▶ resolving
 *      │                 ▲  ▲ ◀─succeeded / failed─┘                  ▲ ◀─failed / conflicted─┘ │
 *      └─loadFailed─▶    │  └──────────────────────succeeded────────────────────────────────────┘
 *        unavailable     └─refused
 *
 * `editing` carries at most one message: the error, the notice or the list of problems left
 * by the last save. `refused` puts an error or problems there without saving, for content
 * the page turns down.
 * `conflict` is the choice between the teacher's version and the latest one; it stays open,
 * with the error, when the choice could not be carried out. A choice that fails with
 * problems goes back to `editing`, where they can be fixed.
 */
export type Editor<Problem = never> =
  | { status: 'loading' }
  | { status: 'unavailable'; error: string }
  | { status: 'editing'; message: Message | Problems<Problem> | null }
  | { status: 'saving' }
  | { status: 'conflict'; error: string | null }
  | { status: 'resolving' }

type Problems<Problem> = { kind: 'problems'; problems: Problem[] }

/** Why content was not saved: one error, or a list of problems. */
type Reason<Problem> = { error: string } | { problems: Problem[] }

export type EditorEvent<Problem = never> =
  | { type: 'loaded' }
  | { type: 'loadFailed'; error: string }
  | { type: 'started' }
  | ({ type: 'refused' } & Reason<Problem>)
  | { type: 'succeeded'; notice?: string }
  | ({ type: 'failed' } & Reason<Problem>)
  | { type: 'conflicted' }

function told<Problem>(reason: Reason<Problem>): Editor<Problem> {
  return {
    status: 'editing',
    message:
      'problems' in reason
        ? { kind: 'problems', problems: reason.problems }
        : { kind: 'error', text: reason.error },
  }
}

/** The next state. An event that does not belong to the current state changes nothing. */
export function step<Problem = never>(
  state: Editor<Problem>,
  event: EditorEvent<Problem>,
): Editor<Problem> {
  switch (state.status) {
    case 'loading':
      if (event.type === 'loaded') return { status: 'editing', message: null }
      if (event.type === 'loadFailed') return { status: 'unavailable', error: event.error }
      return state
    case 'unavailable':
      return state
    case 'editing':
      if (event.type === 'started') return { status: 'saving' }
      if (event.type === 'refused') return told(event)
      return state
    case 'conflict':
      if (event.type === 'started') return { status: 'resolving' }
      return state
    case 'saving':
    case 'resolving':
      if (event.type === 'succeeded')
        return {
          status: 'editing',
          message: event.notice ? { kind: 'notice', text: event.notice } : null,
        }
      if (event.type === 'conflicted') return { status: 'conflict', error: null }
      if (event.type === 'failed')
        return state.status === 'saving' || 'problems' in event
          ? told(event)
          : { status: 'conflict', error: event.error }
      return state
  }
}

/**
 * Runs the editor's requests one at a time. The page loads its content and says when.
 * `problemsOf` picks the list of problems out of a failure that has one.
 */
export function useEditor<Problem = never>(
  initial: 'loading' | 'editing',
  problemsOf?: (caught: unknown) => Problem[] | null,
) {
  const [state, dispatch] = useReducer(
    step<Problem>,
    initial === 'loading' ? { status: 'loading' } : { status: 'editing', message: null },
  )

  /**
   * Sends a save, or a choice made in the conflict. The action returns a notice if the teacher
   * should be told. A save the server turns down as out of date opens the conflict.
   */
  async function run(action: () => Promise<string | void>) {
    if (state.status !== 'editing' && state.status !== 'conflict') return
    dispatch({ type: 'started' })
    try {
      dispatch({ type: 'succeeded', notice: (await action()) || undefined })
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'revision_conflict') {
        dispatch({ type: 'conflicted' })
        return
      }
      const problems = problemsOf?.(caught)
      dispatch(
        problems ? { type: 'failed', problems } : { type: 'failed', error: messageOf(caught) },
      )
    }
  }

  return { state, dispatch, run }
}
