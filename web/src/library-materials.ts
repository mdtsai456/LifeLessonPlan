import { useEffect, useEffectEvent, useState } from 'react'
import { api } from './api.ts'
import { messageOf } from './request.ts'

export type Material = {
  id: number
  tag_id: number
  type: 'image' | 'model'
  name: string
  is_private: boolean
  created_by: string
  size_bytes: number
}
export type Page = { items: Material[]; total: number; page: number; page_size: number }
export type Kind = '' | 'image' | 'model'
export type Query = { tag: number | null; type: Kind; q: string; mine: boolean; page: number }

export const lastOf = (page: Page) => Math.max(1, Math.ceil(page.total / page.page_size))

/**
 * One page of the materials that match. It is read again whenever what is asked for changes or
 * `reloads` goes up, and an answer to an earlier question is dropped. `back` is told the last
 * page when the one asked for is past it, as after deleting the only material on the last page.
 */
export function useMaterials(
  { tag, type, q, mine, page }: Query,
  reloads: number,
  back: (last: number) => void,
) {
  const [found, setFound] = useState<{ page: Page | null; error: string | null }>({
    page: null,
    error: null,
  })
  const goBack = useEffectEvent(back)

  useEffect(() => {
    let current = true
    const query = new URLSearchParams({ page: String(page) })
    if (tag !== null) query.set('tag_id', String(tag))
    if (type) query.set('type', type)
    if (q) query.set('q', q)
    if (mine) query.set('mine', 'true')
    api<Page>(`/api/materials?${query}`).then(
      (answer) => {
        if (!current) return
        if (page > lastOf(answer)) goBack(lastOf(answer))
        else setFound({ page: answer, error: null })
      },
      (caught) => {
        if (current) setFound((before) => ({ ...before, error: messageOf(caught) }))
      },
    )
    return () => {
      current = false
    }
  }, [tag, type, q, mine, page, reloads])

  return found
}
