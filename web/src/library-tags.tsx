import { Plus } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { Link } from 'react-router'
import { api } from './api.ts'
import { badgeOf, EVERYTHING, hrefOf, tasksOf } from './library-model.ts'
import type { Generation, Place, Send, Tag } from './library-model.ts'
import { useSubmissionKey } from './submission-key.ts'

/** How many tasks wait for the teacher, or a turning ring while the only ones left are running. */
function TaskCount({ tasks }: { tasks: Generation[] }) {
  const badge = badgeOf(tasks)
  if (badge.kind === 'none') return null
  return (
    <span className="task-badge" data-kind={badge.kind}>
      {badge.kind === 'waiting' ? badge.count : null}
    </span>
  )
}

/** The same, as a link to the tasks of one tag. */
export function TaskBadge({
  name,
  tag,
  tasks,
}: {
  name: string
  tag: number | null
  tasks: Generation[]
}) {
  const badge = badgeOf(tasks)
  if (badge.kind === 'none') return null
  const waiting = badge.kind === 'waiting'
  return (
    <Link
      className="task-badge"
      data-kind={badge.kind}
      to={hrefOf({ tag, tab: 'tasks' })}
      aria-label={`${name}的生成任務，${badge.count} 筆${waiting ? '待處理' : '生成中'}`}
    >
      {waiting ? badge.count : null}
    </Link>
  )
}

/** The one thing open in the list: the form for a new tag, or what is being done to a tag. */
type Open = null | { kind: 'add' } | { kind: 'menu' | 'rename' | 'delete'; id: number }

const ADD = 'library-add-tag'
const moreOf = (id: number) => `library-tag-more-${id}`

/**
 * The tags in the sidebar. A teacher adds one at the bottom, and renames or deletes their own
 * from the button beside it; all of it happens here, in the list.
 */
export function TagList({
  tags,
  place,
  tasks,
  me,
  working,
  error,
  send,
  go,
  refuse,
}: {
  tags: Tag[]
  place: Place
  tasks: Generation[]
  me: string | undefined
  working: boolean
  /** What the last request from this list was refused for. */
  error: string | null
  send: Send
  /** Takes the teacher to another place, along with what the page is saying. */
  go: (to: Place) => void
  refuse: (error: string) => void
}) {
  // Only a narrow screen folds the list; on a wide one it is always shown.
  const [folded, setFolded] = useState(true)
  const [open, setOpen] = useState<Open>(null)
  const [name, setName] = useState('')
  // The error belongs to what is open now only if this is what was sent.
  const [sent, setSent] = useState(false)
  const current = useRef<HTMLAnchorElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  // The button that opened what is open, to give the keyboard back to when it closes.
  const opener = useRef<string | null>(null)
  const submitTag = useSubmissionKey()
  const here = tags.find(({ id }) => id === place.tag)?.name ?? EVERYTHING

  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [place.tag, folded])

  useEffect(() => {
    if (open !== null || opener.current === null) return
    // A deleted tag takes its button with it.
    ;(document.getElementById(opener.current) ?? document.getElementById(ADD))?.focus()
    opener.current = null
  }, [open])

  function show(next: Open, text = '') {
    if (next !== null) opener.current = next.kind === 'add' ? ADD : moreOf(next.id)
    setOpen(next)
    setName(text)
    setSent(false)
  }

  function choose() {
    setFolded(true)
    // Folding hides the link that was just followed; without this the keyboard is left nowhere.
    // On a wide screen the button is not shown, and the link keeps the focus.
    toggle.current?.focus()
  }

  function typed(): string | null {
    const text = name.trim()
    if (text.length >= 1 && text.length <= 50) return text
    setSent(true)
    refuse('請填寫 1 至 50 個字的名稱。')
    return null
  }

  async function add(event: FormEvent) {
    event.preventDefault()
    const text = typed()
    if (text === null) return
    setSent(true)
    let added: Tag | undefined
    await send('tags', async () => {
      added = await submitTag((key) =>
        api<Tag>('/api/tags', { method: 'POST', body: { name: text }, idempotencyKey: key }),
      )
      return `已新增種類「${added.name}」`
    })
    if (!added) return
    show(null)
    // Only now: the address of a tag the page has not heard of yet would be put right away.
    go({ tag: added.id, tab: 'browse' })
  }

  async function rename(event: FormEvent, tag: Tag) {
    event.preventDefault()
    const text = typed()
    if (text === null) return
    if (text === tag.name) return show(null)
    setSent(true)
    let done = false
    await send('tags', async () => {
      await api(`/api/tags/${tag.id}`, { method: 'PATCH', body: { name: text } })
      done = true
      return `已將「${tag.name}」改名為「${text}」`
    })
    if (done) show(null)
  }

  async function remove(tag: Tag) {
    setSent(true)
    let done = false
    await send('tags', async () => {
      await api(`/api/tags/${tag.id}`, { method: 'DELETE' })
      done = true
      return `已刪除種類「${tag.name}」`
    })
    if (done) show(null)
  }

  /** Why a tag cannot be deleted, as far as this page already knows. */
  function keptBy(tag: Tag): string | null {
    if (tag.material_count > 0) return `種類內還有 ${tag.material_count} 個素材，無法刪除。`
    if (tasksOf(tasks, tag.id).length > 0) return '還有生成任務，請先完成或取消。'
    return null
  }

  // While a request is on its way what it was sent from stays open, so its answer has a place.
  function close() {
    if (!working) show(null)
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && open !== null) close()
  }

  const refused = sent && error ? <p role="alert">{error}</p> : null
  const nameField = (
    <input
      aria-label="種類名稱"
      placeholder="輸入種類名稱"
      value={name}
      onChange={(event) => setName(event.target.value)}
      autoFocus
    />
  )
  const cancel = (
    <button type="button" onClick={close}>
      取消
    </button>
  )

  return (
    <nav className="tags" aria-label="素材種類" data-folded={folded} onKeyDown={onKeyDown}>
      <button
        type="button"
        aria-expanded={!folded}
        aria-controls="library-tags"
        ref={toggle}
        onClick={() => setFolded(!folded)}
      >
        {folded ? '選擇種類' : '收合種類'}
        <strong>{here}</strong>
        {place.tag !== null && <TaskCount tasks={tasksOf(tasks, place.tag)} />}
      </button>
      <div id="library-tags">
        <ul className="plain">
          {tags.map((tag) => {
            const mine = !tag.is_system && tag.created_by === me
            const acting = open !== null && open.kind !== 'add' && open.id === tag.id ? open : null
            const kept = keptBy(tag)
            return (
              <li key={tag.id}>
                <div className="tag-row">
                  <Link
                    to={hrefOf({ tag: tag.id, tab: 'browse' })}
                    aria-current={tag.id === place.tag ? 'page' : undefined}
                    ref={tag.id === place.tag ? current : undefined}
                    onClick={choose}
                  >
                    {tag.name}
                  </Link>
                  <TaskBadge name={tag.name} tag={tag.id} tasks={tasksOf(tasks, tag.id)} />
                  {mine && (
                    <button
                      type="button"
                      className="more"
                      id={moreOf(tag.id)}
                      aria-label={`${tag.name}的更多操作`}
                      aria-expanded={acting !== null}
                      onClick={() => (acting ? close() : show({ kind: 'menu', id: tag.id }))}
                    >
                      ⋯
                    </button>
                  )}
                </div>
                {acting?.kind === 'menu' && (
                  <div className="tag-form">
                    <button
                      type="button"
                      onClick={() => show({ kind: 'rename', id: tag.id }, tag.name)}
                    >
                      重新命名
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => show({ kind: 'delete', id: tag.id })}
                    >
                      刪除種類
                    </button>
                  </div>
                )}
                {acting?.kind === 'rename' && (
                  <form className="tag-form" onSubmit={(event) => rename(event, tag)}>
                    {nameField}
                    <small>所有老師都會看到新名稱。</small>
                    {refused}
                    <button type="submit" disabled={working}>
                      儲存
                    </button>
                    {cancel}
                  </form>
                )}
                {acting?.kind === 'delete' && (
                  <div className="tag-form">
                    {kept ? (
                      <p>{kept}</p>
                    ) : (
                      <>
                        <p>確定刪除「{tag.name}」嗎？</p>
                        {refused}
                        <button
                          type="button"
                          className="danger"
                          disabled={working}
                          onClick={() => remove(tag)}
                        >
                          確認刪除
                        </button>
                      </>
                    )}
                    <button type="button" autoFocus onClick={close}>
                      取消
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        {open?.kind === 'add' ? (
          <form className="tag-form" onSubmit={add}>
            {nameField}
            {refused}
            <button type="submit" disabled={working}>
              新增
            </button>
            {cancel}
          </form>
        ) : (
          <button type="button" id={ADD} onClick={() => show({ kind: 'add' })}>
            <Plus weight="fill" aria-hidden />
            新增種類
          </button>
        )}
      </div>
    </nav>
  )
}
