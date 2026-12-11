import { vi } from 'vitest'

type Reply = { status: number; body?: unknown }
export type Call = { method: string; path: string; headers: Record<string, string>; body: unknown }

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

/**
 * Holds back the reply to the next request for one path until the returned function is called.
 * The reply is what the server said when asked, as a slow network would deliver it. Call it after
 * fakeServer, and call the function inside act: it returns once the page has had the reply.
 */
export function holdReply(path: string): () => Promise<void> {
  const answer = globalThis.fetch
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let waiting = true
  vi.stubGlobal('fetch', async (requested: string, init?: RequestInit) => {
    const reply = answer(requested, init)
    if (requested === path && waiting) {
      waiting = false
      await held
    }
    return reply
  })
  return async () => {
    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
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
