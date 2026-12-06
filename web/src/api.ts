export class ApiError extends Error {
  status: number
  code: string

  details: unknown[]

  constructor(status: number, code: string, message: string, details: unknown[] = []) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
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
    throw new ApiError(response.status, data.code, data.message, data.details)
  }
  return data
}

/** POST a form with a file. Uses XMLHttpRequest because fetch cannot report upload progress. */
export function upload<T>(
  path: string,
  form: FormData,
  idempotencyKey: string,
  onProgress: (fraction: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', path)
    xhr.setRequestHeader('X-CSRF-Protection', '1')
    xhr.setRequestHeader('Idempotency-Key', idempotencyKey)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    xhr.onerror = () => reject(new TypeError('Network error'))
    xhr.onload = () => {
      let data
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        // Not from our API, for example a proxy refusing an oversized request.
        reject(new ApiError(xhr.status, 'unknown', '上傳失敗，請確認檔案大小後再試一次'))
        return
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data)
        return
      }
      if (data.code === 'unauthenticated') onUnauthenticated()
      reject(new ApiError(xhr.status, data.code, data.message))
    }
    xhr.send(form)
  })
}
