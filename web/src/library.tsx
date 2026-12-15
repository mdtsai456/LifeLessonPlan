import { Cube, Hourglass, ImagesSquare, Shapes, Sparkle, UploadSimple } from '@phosphor-icons/react'
import type { Icon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { api } from './api.ts'
import { teacherOf, useAuth } from './auth.tsx'
import { Layout } from './layout.tsx'
import { Browse } from './library-browse.tsx'
import { Generate } from './library-generate.tsx'
import { EVERYTHING, hrefOf, LIBRARY, NO_DRAFT, placeOf, tabsOf, tasksOf } from './library-model.ts'
import type { Confirming, Draft, Generation, Place, Send, Tab, Tag } from './library-model.ts'
import { TagList, TaskBadge } from './library-tags.tsx'
import { Tasks } from './library-tasks.tsx'
import { Upload } from './library-upload.tsx'
import { messageOf, useRequest } from './request.ts'
import type { Message } from './request.ts'

const TABS: Record<Tab, { label: string; Icon: Icon }> = {
  browse: { label: '瀏覽素材', Icon: ImagesSquare },
  upload: { label: '上傳圖片', Icon: UploadSimple },
  image: { label: '生成圖片', Icon: Sparkle },
  model: { label: '生成模型', Icon: Cube },
  tasks: { label: '生成任務', Icon: Hourglass },
}

/** The teacher's own tasks, kept up to date while one of them is running. */
function useGenerations(reloads: number) {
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
  }, [tick, reloads])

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
  const { state, run, refuse, dismiss } = useRequest(loadTags)
  const [reloads, setReloads] = useState(0)
  const tasks = useGenerations(reloads)
  const me = teacherOf(useAuth().session)?.username
  const [search] = useSearchParams()
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const [confirmings, setConfirmings] = useState<Record<number, Confirming>>({})
  // The picture on its way: the tag it goes into and how much of it has been sent.
  const [uploaded, setUploaded] = useState<{ tag: number; fraction: number } | null>(null)
  const navigate = useNavigate()
  // Where the teacher is now, for what finishes after they may have moved on.
  const { search: asking } = useLocation()
  const whereNow = useRef(asking)
  useEffect(() => {
    whereNow.current = asking
  })
  // A message is about what was just done, so it goes when the teacher moves to another tag or
  // tab. The place is compared, not the address: an address being put right is not a move.
  // A move the page makes itself, through `go`, takes the message along: `led` is the address
  // it is on its way to, until that address is reached, whether or not it then has to be put right.
  const told = useRef<{ where: string | null; message: Message | null; led: string | null }>({
    where: null,
    message: null,
    led: null,
  })
  useEffect(() => {
    const before = told.current
    const message = state.status === 'ready' ? state.message : null
    const where =
      state.status === 'ready' || state.status === 'working'
        ? hrefOf(placeOf(search, state.data))
        : null
    const moved = where !== before.where
    const arrived = moved || LIBRARY + asking === before.led
    told.current = { where, message, led: arrived ? null : before.led }
    if (message && message === before.message && moved && before.led === null) dismiss()
  })
  const go = (to: Place) => {
    if (hrefOf(to) !== LIBRARY + whereNow.current) told.current.led = hrefOf(to)
    navigate(hrefOf(to))
  }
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

  const edit = (tag: number, change: (draft: Draft) => Draft) =>
    setDrafts((all) => ({ ...all, [tag]: change(all[tag] ?? NO_DRAFT) }))
  const asked = search.toString()
  // An address that names nothing real is put right while the page it meant is already shown.
  // Showing only the redirect would rebuild the tags, and lose the keyboard's place in them.
  const astray = hrefOf(place) !== (asked ? `${LIBRARY}?${asked}` : LIBRARY)

  const { tag, tab } = place
  const working = state.status === 'working'
  const message = state.status === 'ready' ? state.message : null
  const besideTags = message?.kind === 'error' && from === 'tags'
  const inView = tasksOf(tasks.items, place.tag)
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
          go={go}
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
            onUse={({ id, name, tag_id }, output) =>
              edit(tag_id, (draft) => ({
                ...draft,
                [output]: { ...draft[output], from: 'image', source: { id, name }, key: null },
              }))
            }
          />
        ) : tag !== null && tab === 'upload' ? (
          <Upload
            key={tag}
            tag={tag}
            draft={(drafts[tag] ?? NO_DRAFT).upload}
            edit={(change) => edit(tag, (draft) => ({ ...draft, upload: change(draft.upload) }))}
            working={working}
            uploaded={uploaded?.tag === tag ? uploaded.fraction : null}
            uploading={uploaded !== null}
            onProgress={(fraction) => setUploaded(fraction === null ? null : { tag, fraction })}
            onUploaded={() => {
              // A teacher who has gone elsewhere meanwhile is left there, with the notice.
              if (LIBRARY + whereNow.current === hrefOf({ tag, tab: 'upload' }))
                go({ tag, tab: 'browse' })
            }}
            send={send}
          />
        ) : tag !== null && (tab === 'image' || tab === 'model') ? (
          <Generate
            key={`${tag} ${tab}`}
            tag={tag}
            output={tab}
            tags={tags}
            draft={(drafts[tag] ?? NO_DRAFT)[tab]}
            edit={(change) => edit(tag, (draft) => ({ ...draft, [tab]: change(draft[tab]) }))}
            working={working}
            uploading={uploaded !== null}
            reloads={reloads}
            send={send}
          />
        ) : (
          <Tasks
            tasks={inView}
            tags={tags}
            everywhere={tag === null}
            confirmings={confirmings}
            working={working}
            send={send}
            onConfirming={(id, next) => setConfirmings((all) => ({ ...all, [id]: next }))}
            onRetry={(task, source) => {
              // Back in the form as it was asked for, in place of whatever was being written
              // there; sending it again is the teacher's to do.
              const described = !(task.output === 'model' && source !== null)
              edit(task.tag_id, (draft) => ({
                ...draft,
                [task.output]: {
                  from: source ? 'image' : 'text',
                  prompt: described ? task.prompt : '',
                  source,
                  key: null,
                },
              }))
              navigate(hrefOf({ tag: task.tag_id, tab: task.output }), { state: { filled: true } })
            }}
          />
        )}
      </main>
    </Layout>
  )
}
