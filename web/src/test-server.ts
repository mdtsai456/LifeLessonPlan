import { vi } from 'vitest'

type Reply = { status: number; body?: unknown }
type Call = { method: string; path: string; headers: Record<string, string>; body: unknown }

/**
 * Replaces fetch with a fake server. `routes` maps "METHOD /path" to a reply
 * and can be changed during a test. Returns the list of calls made so far.
 */
export function fakeServer(routes: Record<string, Reply>): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    calls.push({
      method,
      path,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    })
    const reply = routes[`${method} ${path}`]
    if (!reply) throw new Error(`No fake reply for ${method} ${path}`)
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
    })
  })
  return calls
}

export const UNAUTHENTICATED: Reply = {
  status: 401,
  body: { code: 'unauthenticated', message: '尚未登入，或登入已過期' },
}
