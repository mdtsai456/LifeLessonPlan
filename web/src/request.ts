import { useEffect, useEffectEvent, useReducer } from 'react'
import { ApiError } from './api.ts'
import { useSignIns } from './auth.tsx'

/**
 * What a page that loads data and then sends requests about it can be doing.
 *
 *   loading ──loaded──▶ ready ──started──▶ working
 *      │                  ▲ ◀──succeeded────┘ │
 *      └─loadFailed─▶ unavailable   ◀──failed─┘
 *      ◀────retried──────┘
 *
 * `ready` carries at most one message: the error or the notice left by the last request.
 * `refused` puts an error there without sending anything, for input the page turns down.
 * `dismissed` takes the message away, for a page that has moved on from what it was about.
 * `retried` loads again a page that could not be loaded, once the teacher has signed in again.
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
  | { type: 'dismissed' }
  | { type: 'retried' }

export function step<Data>(state: Request<Data>, event: RequestEvent<Data>): Request<Data> {
  switch (state.status) {
    case 'loading':
      if (event.type === 'loaded') return { status: 'ready', data: event.data, message: null }
      if (event.type === 'loadFailed') return { status: 'unavailable', error: event.error }
      return state
    case 'unavailable':
      return event.type === 'retried' ? { status: 'loading' } : state
    case 'ready':
      if (event.type === 'started') return { status: 'working', data: state.data }
      if (event.type === 'refused')
        return { ...state, message: { kind: 'error', text: event.error } }
      if (event.type === 'dismissed' && state.message) return { ...state, message: null }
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

export function useRequest<Data>(load: () => Promise<Data>) {
  const [state, dispatch] = useReducer(step<Data>, { status: 'loading' })

  const signIns = useSignIns()

  const loadOnce = useEffectEvent(() => {
    load().then(
      (data) => dispatch({ type: 'loaded', data }),
      (caught) => dispatch({ type: 'loadFailed', error: messageOf(caught) }),
    )
  })

  useEffect(() => loadOnce(), [])

  // A page opened as the session ran out could not load; signing in again is its second chance.
  const retry = useEffectEvent(() => {
    if (state.status !== 'unavailable') return
    dispatch({ type: 'retried' })
    loadOnce()
  })

  useEffect(() => {
    if (signIns > 0) retry()
  }, [signIns])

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

  const dismiss = () => dispatch({ type: 'dismissed' })

  return { state, run, refuse, dismiss }
}
