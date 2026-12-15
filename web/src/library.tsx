import { Cube, Hourglass, ImagesSquare, Shapes, Sparkle, UploadSimple } from '@phosphor-icons/react'
import type { Icon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { api } from './api.ts'
import { teacherOf, useAuth } from './auth.tsx'
import { Layout } from './layout.tsx'
import { Browse } from './library-browse.tsx'
import { EVERYTHING, hrefOf, LIBRARY, placeOf, tabsOf, tasksOf } from './library-model.ts'
import type { Generation, Place, Send, Tab, Tag } from './library-model.ts'
import { TagList, TaskBadge } from './library-tags.tsx'
import { messageOf, useRequest } from './request.ts'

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

const loadTags = () => api<{ items: Tag[] }>('/api/tags').then(({ items }) => items)

export function LibraryPage() {
  const { state, run, refuse } = useRequest(loadTags)
  const tasks = useGenerations()
  const me = teacherOf(useAuth().session)?.username
  const [search] = useSearchParams()
  const [reloads, setReloads] = useState(0)
  // Where the last request came from, which is where its refusal is shown.
  const [from, setFrom] = useState<'tags' | 'page'>('page')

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

  // After what was sent has worked the tags are read again: their counts follow the materials.
  // Should that reading fail, what was done is still reported, over the tags as they were.
  const send: Send = (origin, action) => {
    setFrom(origin)
    return run(async () => {
      try {
        const notice = await action()
        return { data: await loadTags().catch(() => tags), notice }
      } finally {
        setReloads((before) => before + 1)
      }
    })
  }
  const place = placeOf(search, tags)
  const asked = search.toString()
  // An address that names nothing real is put right while the page it meant is already shown.
  // Showing only the redirect would rebuild the tags, and lose the keyboard's place in them.
  const astray = hrefOf(place) !== (asked ? `${LIBRARY}?${asked}` : LIBRARY)

  const working = state.status === 'working'
  const message = state.status === 'ready' ? state.message : null
  const besideTags = message?.kind === 'error' && from === 'tags'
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
      aside={
        <TagList
          tags={tags}
          place={place}
          tasks={tasks.items}
          me={me}
          working={working}
          error={besideTags ? message.text : null}
          send={send}
          refuse={(error) => {
            setFrom('tags')
            refuse(error)
          }}
        />
      }
    >
      <main>
        {astray && <Navigate to={hrefOf(place)} replace />}
        <h2>{tags.find(({ id }) => id === place.tag)?.name ?? EVERYTHING}</h2>
        <Tabs place={place} count={inView.length} />
        {message && !besideTags && (
          <p role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>
        )}
        {tasks.error && <p role="alert">{tasks.error}</p>}
        {place.tab === 'browse' ? (
          <Browse
            key={place.tag}
            place={place}
            tags={tags}
            me={me}
            working={working}
            reloads={reloads}
            send={send}
          />
        ) : (
          <div className="empty">
            <Icon weight="fill" aria-hidden />
            <p>「{label}」還在準備中</p>
            新的素材庫正在分批完成，這個分頁之後會開放。
          </div>
        )}
      </main>
    </Layout>
  )
}
