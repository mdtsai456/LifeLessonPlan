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

/** A picture a generation starts from. */
export type Source = { id: number; name: string }

/**
 * What a teacher has filled in and not yet sent. Each tag keeps its own, for as long as the page
 * is open. `key` is the Idempotency-Key of a request that was sent and not answered: sending the
 * same thing again uses it, so the server does the work once.
 */
export type UploadDraft = {
  file: File | null
  /** An address the browser made for showing the file before it is sent. */
  preview: string | null
  name: string
  isPrivate: boolean
  key: string | null
}
export type GenerateDraft = {
  from: 'text' | 'image'
  prompt: string
  source: Source | null
  key: string | null
}
export type Draft = { upload: UploadDraft; image: GenerateDraft; model: GenerateDraft }

const NOTHING_TO_GENERATE: GenerateDraft = { from: 'text', prompt: '', source: null, key: null }
export const NO_DRAFT: Draft = {
  upload: { file: null, preview: null, name: '', isPrivate: false, key: null },
  image: NOTHING_TO_GENERATE,
  model: NOTHING_TO_GENERATE,
}

export const NAME_MAX = 50
export const PROMPT_MAX = 200
const UPLOAD_MAX_BYTES = 10 * 1024 * 1024
export const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp']

export function sizeOf(bytes: number) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
}

/** Why a file cannot be uploaded, or null when it can. The server checks again. */
export function problemOf(file: { type: string; size: number }): string | null {
  if (!UPLOAD_TYPES.includes(file.type)) return '只接受 PNG、JPEG 或 WebP 圖片。'
  if (file.size > UPLOAD_MAX_BYTES) return `檔案有 ${sizeOf(file.size)}，超過 10 MB 的上限。`
  return null
}

/** The name a material gets from its file until the teacher writes another. */
export const nameOf = (fileName: string) => fileName.replace(/\.[^.]+$/, '').slice(0, NAME_MAX)

/** The name and privacy written on a result and not yet confirmed; what is absent is as offered. */
export type Confirming = { name?: string; isPrivate?: boolean }

/** Tasks in the order they are listed: those that wait for the teacher first, newest first. */
export function orderOf(generations: Generation[]): Generation[] {
  const rank = (task: Generation) => (task.status === 'running' ? 1 : 0)
  return [...generations].sort(
    (a, b) => rank(a) - rank(b) || b.created_at.localeCompare(a.created_at) || b.id - a.id,
  )
}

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
