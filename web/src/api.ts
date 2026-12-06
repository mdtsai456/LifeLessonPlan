export class ApiError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

let onUnauthenticated = () => {}

/** Called whenever the server says the session is missing or expired. */
export function setUnauthenticatedHandler(handler: () => void) {
  onUnauthenticated = handler
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; idempotencyKey?: string } = {},
): Promise<T> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> =
    method === 'GET' ? {} : { 'X-CSRF-Protection': '1', 'Content-Type': 'application/json' }
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey
  const response = await fetch(path, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  if (response.status === 204) return undefined as T
  const data = await response.json()
  if (!response.ok) {
    if (data.code === 'unauthenticated') onUnauthenticated()
    throw new ApiError(response.status, data.code, data.message)
  }
  return data
}
