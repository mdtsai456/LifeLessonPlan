import { Cube, Hourglass, ImagesSquare, Shapes, Sparkle, UploadSimple } from '@phosphor-icons/react'
import type { Icon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { api } from './api.ts'
import { Layout } from './layout.tsx'
import { badgeOf, hrefOf, LIBRARY, placeOf, tabsOf, tasksOf } from './library-model.ts'
import type { Generation, Place, Tab, Tag } from './library-model.ts'
import { messageOf, useRequest } from './request.ts'

const EVERYTHING = '全部素材'

const TABS: Record<Tab, { label: string; Icon: Icon }> = {
  browse: { label: '瀏覽素材', Icon: ImagesSquare },
  upload: { label: '上傳圖片', Icon: UploadSimple },
  image: { label: '生成圖片', Icon: Sparkle },
  model: { label: '生成模型', Icon: Cube },
  tasks: { label: '生成任務', Icon: Hourglass },
}

/** The teacher's own tasks, kept up to date while one of them is running. */
function useGenerations() {
  const [tasks, setTasks] = useState<{ items: Generation[]; error: string | null }>({
    items: [],
    error: null,
  })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let current = true
    api<{ items: Generation[] }>('/api/generations').then(
      (result) => {
        if (current) setTasks({ items: result.items, error: null })
      },
      (caught) => {
        if (current) setTasks((before) => ({ ...before, error: messageOf(caught) }))
      },
    )
    return () => {
      current = false
    }
  }, [tick])

  // Asked again five seconds after each answer, so a slow answer is never thrown away for the
  // next one. A list that would not load is asked for again too.
  const again = tasks.error !== null || tasks.items.some(({ status }) => status === 'running')
  useEffect(() => {
    if (!again) return
    const timer = setTimeout(() => setTick((before) => before + 1), 5000)
    return () => clearTimeout(timer)
  }, [again, tasks])

  return tasks
}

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
function TaskBadge({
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

function TagList({ tags, place, tasks }: { tags: Tag[]; place: Place; tasks: Generation[] }) {
  // Only a narrow screen folds the list; on a wide one it is always shown.
  const [open, setOpen] = useState(false)
  const current = useRef<HTMLAnchorElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const name = tags.find(({ id }) => id === place.tag)?.name ?? EVERYTHING

  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [place.tag, open])

  function choose() {
    setOpen(false)
    // Folding hides the link that was just followed; without this the keyboard is left nowhere.
    // On a wide screen the button is not shown, and the link keeps the focus.
    toggle.current?.focus()
  }

  return (
    <nav className="tags" aria-label="素材種類" data-open={open}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="library-tags"
        ref={toggle}
        onClick={() => setOpen(!open)}
      >
        {open ? '收合種類' : '選擇種類'}
        <strong>{name}</strong>
        {place.tag !== null && <TaskCount tasks={tasksOf(tasks, place.tag)} />}
      </button>
      <ul className="plain" id="library-tags">
        {tags.map((tag) => (
          <li key={tag.id}>
            <Link
              to={hrefOf({ tag: tag.id, tab: 'browse' })}
              aria-current={tag.id === place.tag ? 'page' : undefined}
              ref={tag.id === place.tag ? current : undefined}
              onClick={choose}
            >
              {tag.name}
            </Link>
            <TaskBadge name={tag.name} tag={tag.id} tasks={tasksOf(tasks, tag.id)} />
          </li>
        ))}
      </ul>
    </nav>
  )
}

function Tabs({ place, count }: { place: Place; count: number }) {
  const current = useRef<HTMLAnchorElement>(null)

  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [place.tab])

  return (
    <nav className="tabs" aria-label="素材庫功能">
      {tabsOf(place.tag).map((tab) => {
        const { label, Icon } = TABS[tab]
        return (
          <Link
            key={tab}
            to={hrefOf({ tag: place.tag, tab })}
            aria-current={tab === place.tab ? 'page' : undefined}
            ref={tab === place.tab ? current : undefined}
          >
            <Icon weight="fill" aria-hidden />
            {label}
            {tab === 'tasks' && count > 0 && <span className="badge">{count}</span>}
          </Link>
        )
      })}
    </nav>
  )
}

/** `current` is 'page' on every material's own list, and 'true' on its tasks, one tab away. */
function LibraryLink({ current, tasks }: { current?: 'page' | 'true'; tasks: Generation[] }) {
  return (
    <div className="entry">
      <Link className="active" to={LIBRARY} aria-current={current}>
        <Shapes weight="fill" aria-hidden />
        素材庫
      </Link>
      <TaskBadge name={EVERYTHING} tag={null} tasks={tasks} />
    </div>
  )
}

export function LibraryPage() {
  const { state } = useRequest(() => api<{ items: Tag[] }>('/api/tags').then(({ items }) => items))
  const tasks = useGenerations()
  const [search] = useSearchParams()

  if (state.status === 'loading' || state.status === 'unavailable')
    return (
      <Layout library={<LibraryLink tasks={[]} />}>
        <main>
          <h2>素材庫</h2>
          {state.status === 'loading' ? (
            <p className="loading">載入中…</p>
          ) : (
            <p role="alert">{state.error}</p>
          )}
        </main>
      </Layout>
    )

  const tags = state.data
  const place = placeOf(search, tags)
  const asked = search.toString()
  if (hrefOf(place) !== (asked ? `${LIBRARY}?${asked}` : LIBRARY))
    return <Navigate to={hrefOf(place)} replace />

  const inView = tasksOf(tasks.items, place.tag)
  const { label, Icon } = TABS[place.tab]
  return (
    <Layout
      library={
        <LibraryLink
          current={place.tag !== null ? undefined : place.tab === 'browse' ? 'page' : 'true'}
          tasks={tasks.items}
        />
      }
      aside={<TagList tags={tags} place={place} tasks={tasks.items} />}
    >
      <main>
        <h2>{tags.find(({ id }) => id === place.tag)?.name ?? EVERYTHING}</h2>
        <Tabs place={place} count={inView.length} />
        {tasks.error && <p role="alert">{tasks.error}</p>}
        <div className="empty">
          <Icon weight="fill" aria-hidden />
          <p>「{label}」還在準備中</p>
          新的素材庫正在分批完成，這個分頁之後會開放。
        </div>
      </main>
    </Layout>
  )
}
