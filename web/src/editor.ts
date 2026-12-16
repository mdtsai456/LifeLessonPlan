import { useCallback, useEffect, useEffectEvent, useReducer } from 'react'
import { ApiError } from './api.ts'
import { useSignIns } from './auth.tsx'
import { messageOf } from './request.ts'
import type { Message } from './request.ts'

/**
 * What an editor of content that has a revision can be doing. It holds no content: the page
 * keeps what is being edited, and the revision, itself.
 *
 *   loading ──loaded──▶ editing ──started──▶ saving ──conflicted──▶ conflict ──started──▶ resolving
 *      │                 ▲  ▲ ◀─succeeded / failed─┘                  ▲ ◀─failed / conflicted─┘ │
 *      └─loadFailed─▶    │  └──────────────────────succeeded────────────────────────────────────┘
 *        unavailable     └─refused / edited
 *
 * `editing` carries at most one message: the error, the notice or the list of problems left
 * by the last save. `refused` puts an error or problems there without saving, for content
 * the page turns down. `edited` takes the error or the problems away: the content they were
 * about has changed. A notice stays.
 * `conflict` is the choice between the teacher's version and the latest one; it stays open,
 * with the error, when the choice could not be carried out. A choice that fails with
 * problems goes back to `editing`, where they can be fixed.
 * `retried` takes `unavailable` back to `loading` once the teacher has signed in again; the page
 * loads when `retries` changes.
 */
export type Editor<Problem = never> =
  | { status: 'loading' }
  | { status: 'unavailable'; error: string }
  | { status: 'editing'; message: Message | Problems<Problem> | null }
  | { status: 'saving' }
  | { status: 'conflict'; error: string | null }
  | { status: 'resolving' }

type Problems<Problem> = { kind: 'problems'; problems: Problem[] }

type Reason<Problem> = { error: string } | { problems: Problem[] }

export type EditorEvent<Problem = never> =
  | { type: 'loaded' }
  | { type: 'loadFailed'; error: string }
  | { type: 'started' }
  | ({ type: 'refused' } & Reason<Problem>)
  | { type: 'succeeded'; notice?: string }
  | ({ type: 'failed' } & Reason<Problem>)
  | { type: 'conflicted' }
  | { type: 'retried' }
  | { type: 'edited' }

function told<Problem>(reason: Reason<Problem>): Editor<Problem> {
  return {
    status: 'editing',
    message:
      'problems' in reason
        ? { kind: 'problems', problems: reason.problems }
        : { kind: 'error', text: reason.error },
  }
}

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
      return event.type === 'retried' ? { status: 'loading' } : state
    case 'editing':
      if (event.type === 'started') return { status: 'saving' }
      if (event.type === 'refused') return told(event)
      if (event.type === 'edited' && state.message && state.message.kind !== 'notice')
        return { status: 'editing', message: null }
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

export function useEditor<Problem = never>(
  initial: 'loading' | 'editing',
  problemsOf?: (caught: unknown) => Problem[] | null,
) {
  const [state, dispatch] = useReducer(
    step<Problem>,
    initial === 'loading' ? { status: 'loading' } : { status: 'editing', message: null },
  )

  const loaded = useCallback(() => dispatch({ type: 'loaded' }), [])
  const loadFailed = useCallback(
    (caught: unknown) => dispatch({ type: 'loadFailed', error: messageOf(caught) }),
    [],
  )
  const refuse = (reason: Reason<Problem>) => dispatch({ type: 'refused', ...reason })
  const edited = useCallback(() => dispatch({ type: 'edited' }), [])

  // A page opened as the session ran out could not load; signing in again is its second chance.
  const signIns = useSignIns()
  const [retries, retriedOnce] = useReducer((count: number) => count + 1, 0)
  const retry = useEffectEvent(() => {
    if (state.status !== 'unavailable') return
    dispatch({ type: 'retried' })
    retriedOnce()
  })
  useEffect(() => {
    if (signIns > 0) retry()
  }, [signIns])

  async function run(action: () => Promise<{ notice?: string } | void>) {
    if (state.status !== 'editing' && state.status !== 'conflict') return
    dispatch({ type: 'started' })
    try {
      dispatch({ type: 'succeeded', ...(await action()) })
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

  return { state, loaded, loadFailed, refuse, edited, run, retries }
}
