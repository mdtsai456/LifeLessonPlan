import { vi } from 'vitest'

type Reply = { status: number; body?: unknown }
export type Call = { method: string; path: string; headers: Record<string, string>; body: unknown }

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

type Upload = {
  path: string
  headers: Record<string, string>
  form: FormData
  progress: (loaded: number, total: number) => void
  respond: (status: number, body: unknown) => void
  fail: () => void
}

/** Replaces XMLHttpRequest. Each upload waits until the test answers it. */
export function fakeUploads(): Upload[] {
  const uploads: Upload[] = []
  class FakeXhr {
    upload: { onprogress?: (event: unknown) => void } = {}
    onload?: () => void
    onerror?: () => void
    status = 0
    responseText = ''
    private path = ''
    private headers: Record<string, string> = {}
    open(_method: string, path: string) {
      this.path = path
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value
    }
    send(form: FormData) {
      uploads.push({
        path: this.path,
        headers: this.headers,
        form,
        progress: (loaded, total) =>
          this.upload.onprogress?.({ lengthComputable: true, loaded, total }),
        respond: (status, body) => {
          this.status = status
          this.responseText = typeof body === 'string' ? body : JSON.stringify(body)
          this.onload?.()
        },
        fail: () => this.onerror?.(),
      })
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return uploads
}
