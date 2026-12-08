import { useRef } from 'react'
import { ApiError } from './api.ts'

const serverAnswered = (error: unknown) => error instanceof ApiError

export function useSubmissionKey() {
  const key = useRef<string | null>(null)
  return async function submit<T>(send: (key: string) => Promise<T>): Promise<T> {
    key.current ??= crypto.randomUUID()
    try {
      const result = await send(key.current)
      key.current = null
      return result
    } catch (error) {
      if (serverAnswered(error)) key.current = null
      throw error
    }
  }
}
