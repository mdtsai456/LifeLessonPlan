// What the material library shows where: its addresses, and which tasks count for which tag.

export type Tag = {
  id: number
  name: string
  is_system: boolean
  created_by: string | null
  material_count: number
}

export type Generation = {
  id: number
  tag_id: number
  prompt: string
  source_material_id: number | null
  output: 'model' | 'image'
  has_image: boolean
  status: 'running' | 'review' | 'ready' | 'failed'
  error: string
  size_bytes: number
  triangles: number
  created_at: string
}

/** What every material together is called, where a tag's name would be. */
export const EVERYTHING = '全部素材'

/**
 * Sends one request for the page, which sends one at a time. `from` says where a refusal is
 * shown: beside the tags, or over the page. The action returns the notice to show when it worked.
 */
export type Send = (from: 'tags' | 'page', action: () => Promise<string>) => Promise<void>

/** Where the library is served. No page links here until it replaces `/materials`. */
export const LIBRARY = '/materials-next'

export type Tab = 'browse' | 'upload' | 'image' | 'model' | 'tasks'

/** `tag: null` is every material: there is nothing to upload to or generate into there. */
export type Place = { tag: number | null; tab: Tab }

export function tabsOf(tag: number | null): Tab[] {
  return tag === null ? ['browse', 'tasks'] : ['browse', 'upload', 'image', 'model', 'tasks']
}

/** An address that names a tag or a tab that is not there gives the nearest place that is. */
export function placeOf(search: URLSearchParams, tags: Tag[]): Place {
  const named = search.get('tag') ?? ''
  const tag = /^\d+$/.test(named) && tags.some(({ id }) => String(id) === named) ? +named : null
  const tab = tabsOf(tag).find((each) => each === search.get('tab')) ?? 'browse'
  return { tag, tab }
}

export function hrefOf({ tag, tab }: Place): string {
  const query = new URLSearchParams()
  if (tag !== null) query.set('tag', String(tag))
  if (tab !== 'browse') query.set('tab', tab)
  // Not `query.size`: Safari before 17 does not have it.
  const text = query.toString()
  return text ? `${LIBRARY}?${text}` : LIBRARY
}

export function tasksOf(generations: Generation[], tag: number | null): Generation[] {
  return tag === null ? generations : generations.filter((each) => each.tag_id === tag)
}

/**
 * What the sidebar shows beside a tag: how many tasks wait for the teacher, or, when none
 * does, that some are still running.
 */
export type Badge =
  { kind: 'none' } | { kind: 'running'; count: number } | { kind: 'waiting'; count: number }

export function badgeOf(generations: Generation[]): Badge {
  const running = generations.filter(({ status }) => status === 'running').length
  const waiting = generations.length - running
  if (waiting) return { kind: 'waiting', count: waiting }
  return running ? { kind: 'running', count: running } : { kind: 'none' }
}
