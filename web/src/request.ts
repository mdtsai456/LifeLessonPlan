import { useEffect, useReducer } from 'react'
import { ApiError } from './api.ts'

/**
 * What a page that loads data and then sends requests about it can be doing.
 *
 *   loading ──loaded──▶ ready ──started──▶ working
 *      │                  ▲ ◀──succeeded────┘ │
 *      └─loadFailed─▶ unavailable   ◀──failed─┘
 *
 * `ready` carries at most one message: the error or the notice left by the last request.
 * `refused` puts an error there without sending anything, for input the page turns down.
 */
export type Request<Data> =
  | { status: 'loading' }
  | { status: 'unavailable'; error: string }
  | { status: 'ready'; data: Data; message: Message | null }
  | { status: 'working'; data: Data }

export type Message = { kind: 'error' | 'notice'; text: string }

export type RequestEvent<Data> =
  | { type: 'loaded'; data: Data }
  | { type: 'loadFailed'; error: string }
  | { type: 'started' }
  | { type: 'succeeded'; data: Data; notice?: string }
  | { type: 'failed'; error: string }
  | { type: 'refused'; error: string }

/** The next state. An event that does not belong to the current state changes nothing. */
export function step<Data>(state: Request<Data>, event: RequestEvent<Data>): Request<Data> {
  switch (state.status) {
    case 'loading':
      if (event.type === 'loaded') return { status: 'ready', data: event.data, message: null }
      if (event.type === 'loadFailed') return { status: 'unavailable', error: event.error }
      return state
    case 'unavailable':
      return state
    case 'ready':
      if (event.type === 'started') return { status: 'working', data: state.data }
      if (event.type === 'refused')
        return { ...state, message: { kind: 'error', text: event.error } }
      return state
    case 'working':
      if (event.type === 'succeeded')
        return {
          status: 'ready',
          data: event.data,
          message: event.notice ? { kind: 'notice', text: event.notice } : null,
        }
      if (event.type === 'failed')
        return {
          status: 'ready',
          data: state.data,
          message: { kind: 'error', text: event.error },
        }
      return state
  }
}

export function messageOf(error: unknown) {
  return error instanceof ApiError ? error.message : '連線失敗，請再試一次'
}

/** Loads the page's data once, then runs one request at a time. */
export function useRequest<Data>(load: () => Promise<Data>) {
  const [state, dispatch] = useReducer(step<Data>, { status: 'loading' })

  useEffect(() => {
    load().then(
      (data) => dispatch({ type: 'loaded', data }),
      (caught) => dispatch({ type: 'loadFailed', error: messageOf(caught) }),
    )
    // Loads once; the page passes a new function on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * Sends a request, one at a time. The action returns the data to show afterwards, with a
   * notice if the teacher should be told.
   */
  async function run(action: () => Promise<{ data: Data; notice?: string }>) {
    if (state.status !== 'ready') return
    dispatch({ type: 'started' })
    try {
      dispatch({ type: 'succeeded', ...(await action()) })
    } catch (caught) {
      dispatch({ type: 'failed', error: messageOf(caught) })
    }
  }

  const refuse = (error: string) => dispatch({ type: 'refused', error })

  return { state, run, refuse }
}
