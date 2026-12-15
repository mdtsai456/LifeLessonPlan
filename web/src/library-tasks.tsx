import { Cube, Hourglass, Image, WarningCircle } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useLocation } from 'react-router'
import { api } from './api.ts'
import { NAME_MAX, orderOf, sizeOf } from './library-model.ts'
import type { Confirming, Generation, Send, Source, Tag } from './library-model.ts'
import { ModelPreview } from './model-preview.tsx'

/** What is known of the picture a task started from: enough to name it and to keep it private. */
type Origin = { name: string; is_private: boolean }

/** The pictures the tasks started from, each asked for once; null for one that cannot be read. */
function useOrigins(tasks: Generation[]) {
  const [origins, setOrigins] = useState<Record<number, Origin | null>>({})
  const asked = useRef(new Set<number>())
  const wanted = [...new Set(tasks.flatMap((task) => task.source_material_id ?? []))].join(',')

  useEffect(() => {
    for (const id of wanted ? wanted.split(',').map(Number) : []) {
      if (asked.current.has(id)) continue
      asked.current.add(id)
      api<Origin>(`/api/materials/${id}`).then(
        ({ name, is_private }) => setOrigins((all) => ({ ...all, [id]: { name, is_private } })),
        () => setOrigins((all) => ({ ...all, [id]: null })),
      )
    }
  }, [wanted])

  return origins
}

/** A model that is loaded when it comes into view, with a way out when it will not load. */
function ModelResult({ src, alt }: { src: string; alt: string }) {
  const [attempt, setAttempt] = useState(0)
  const [broken, setBroken] = useState(false)
  if (broken)
    return (
      <div className="empty">
        <WarningCircle weight="fill" aria-hidden />
        <p>模型載入失敗</p>
        <button
          type="button"
          onClick={() => {
            setBroken(false)
            setAttempt(attempt + 1)
          }}
        >
          再載入一次
        </button>
      </div>
    )
  return <ModelPreview key={attempt} src={src} alt={alt} onError={() => setBroken(true)} />
}

function Task({
  task,
  tagName,
  origin,
  confirming,
  working,
  send,
  onConfirming,
  onRetry,
  onDone,
}: {
  task: Generation
  /** The tag the result goes into, where tasks of every tag are listed together. */
  tagName: string | null
  /** The picture it started from: undefined until it is known, null when it cannot be read. */
  origin: Origin | null | undefined
  confirming: Confirming | undefined
  working: boolean
  send: Send
  onConfirming: (next: Confirming) => void
  onRetry: (task: Generation, source: Source | null) => void
  /** The task is gone from the list, or has become another kind of row. */
  onDone: () => void
}) {
  // The status the teacher was asked about. A task that has moved on meanwhile is another
  // question, so the one that was open is no longer asked.
  const [asked, setAsked] = useState<Generation['status'] | null>(null)
  const removing = asked === task.status
  const opener = useRef<HTMLButtonElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const settled = useRef(false)
  const title = `task-${task.id}-name`
  const image = `/api/generations/${task.id}/image`
  const file = `/api/generations/${task.id}/file`
  const name = confirming?.name ?? task.prompt.slice(0, NAME_MAX)
  const sourced = task.source_material_id !== null
  // What was made from a private picture starts out private too, and so does what was made
  // from a picture nothing is known of: making it public is for the teacher to choose.
  const isPrivate = confirming?.isPrivate ?? (sourced && (origin?.is_private ?? true))

  // Asking swaps the buttons, and the keyboard goes with them: to the safe answer, and back.
  useEffect(() => {
    if (!settled.current) {
      settled.current = true
      return
    }
    ;(removing ? keep : opener).current?.focus()
  }, [removing])

  async function act(action: () => Promise<string>) {
    let done = false
    await send('page', async () => {
      const notice = await action()
      done = true
      return notice
    })
    if (done) onDone()
  }

  function confirm(event: FormEvent) {
    event.preventDefault()
    const text = name.trim()
    if (text === '') return
    act(async () => {
      await api(`/api/generations/${task.id}/confirm`, {
        method: 'POST',
        body: { name: text, is_private: isPrivate },
      })
      return `已將「${text}」加入素材庫`
    })
  }

  const makeModel = () =>
    act(async () => {
      await api(`/api/generations/${task.id}/model`, { method: 'POST' })
      return '已開始用這張圖生成模型'
    })

  const remove = () =>
    act(async () => {
      await api(`/api/generations/${task.id}`, { method: 'DELETE' })
      return task.status === 'running' ? '已取消生成' : '已移除生成結果'
    })

  return (
    <li id={`task-${task.id}`} tabIndex={-1} data-status={task.status} aria-labelledby={title}>
      <div className="row wrap">
        <strong className="name" id={title}>
          {task.prompt}
        </strong>
        <span className="badge">
          {task.output === 'model' ? (
            <Cube weight="fill" aria-hidden />
          ) : (
            <Image weight="fill" aria-hidden />
          )}
          {task.output === 'model' ? '3D 模型' : '圖片'}
        </span>
        {tagName !== null && <small>加入「{tagName}」</small>}
      </div>

      {task.status === 'running' && <progress aria-label={`「${task.prompt}」生成中`} />}

      {task.status === 'failed' && (
        <p className="failed">
          <WarningCircle weight="fill" aria-hidden />
          {task.error || '生成失敗'}
        </p>
      )}

      {task.status === 'review' && (
        <>
          <img className="result" src={image} alt={`「${task.prompt}」的示意圖`} />
          <p>這張示意圖可以嗎？確認後會用它生成模型。</p>
        </>
      )}

      {task.status === 'ready' && (
        <>
          {task.output === 'image' ? (
            <img className="result" src={image} alt={`生成的圖片「${task.prompt}」`} />
          ) : (
            <>
              <ModelResult src={file} alt={`生成的模型「${task.prompt}」`} />
              <div className="row wrap">
                <small>
                  {sizeOf(task.size_bytes)}，{task.triangles} 個三角面
                </small>
                <a className="pill" href={file} download={`${name.trim() || 'model'}.glb`}>
                  下載模型
                </a>
              </div>
            </>
          )}
          <form className="row wrap" onSubmit={confirm}>
            <input
              aria-label={`「${task.prompt}」加入素材庫的名稱`}
              value={name}
              onChange={(event) => onConfirming({ ...confirming, name: event.target.value })}
              maxLength={NAME_MAX}
              required
            />
            <label className="check">
              <input
                type="checkbox"
                checked={isPrivate}
                onChange={(event) =>
                  onConfirming({ ...confirming, isPrivate: event.target.checked })
                }
              />
              只有我能用
            </label>
            <button type="submit" disabled={working || name.trim() === ''}>
              確認加入素材庫
            </button>
          </form>
        </>
      )}

      {removing ? (
        <div
          className="confirm"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setAsked(null)
          }}
        >
          <p>
            {task.status === 'running' ? '確定取消這筆生成嗎？' : '確定移除嗎？移除後無法復原。'}
          </p>
          <div className="row">
            <button type="button" className="danger" disabled={working} onClick={remove}>
              {task.status === 'running' ? '確認取消' : '確認移除'}
            </button>
            <button type="button" ref={keep} onClick={() => setAsked(null)}>
              {task.status === 'running' ? '繼續生成' : '保留'}
            </button>
          </div>
        </div>
      ) : (
        <div className="row wrap">
          {task.status === 'review' && (
            <button type="button" className="primary" disabled={working} onClick={makeModel}>
              用這張圖生成模型
            </button>
          )}
          {task.status === 'failed' && (
            <button
              type="button"
              // The form shows the picture by its name. One that can no longer be read is left
              // out, and the teacher chooses another.
              disabled={sourced && origin === undefined}
              onClick={() =>
                onRetry(
                  task,
                  task.source_material_id !== null && origin
                    ? { id: task.source_material_id, name: origin.name }
                    : null,
                )
              }
            >
              再試一次
            </button>
          )}
          <button
            type="button"
            className="danger"
            ref={opener}
            onClick={() => setAsked(task.status)}
          >
            {task.status === 'running' ? '取消' : '移除'}
          </button>
        </div>
      )}
    </li>
  )
}

/** The teacher's tasks for one tag, or for all of them: what waits for them first. */
export function Tasks({
  tasks,
  tags,
  everywhere,
  confirmings,
  working,
  send,
  onConfirming,
  onRetry,
}: {
  tasks: Generation[]
  tags: Tag[]
  /** Tasks of every tag are listed, so each says which tag it is for. */
  everywhere: boolean
  /** The names and privacy written on results and not yet confirmed. */
  confirmings: Record<number, Confirming>
  working: boolean
  send: Send
  onConfirming: (id: number, next: Confirming) => void
  onRetry: (task: Generation, source: Source | null) => void
}) {
  const origins = useOrigins(tasks)
  const section = useRef<HTMLElement>(null)
  // The task the teacher asked to be shown, when they came here from the form that started it.
  const { state } = useLocation()
  const wanted: unknown = state?.task
  const found = tasks.some(({ id }) => id === wanted)

  useEffect(() => {
    if (!found) return
    const item = document.getElementById(`task-${wanted}`)
    item?.scrollIntoView({ block: 'center' })
    item?.focus()
  }, [found, wanted])

  return (
    <section className="tasks" aria-label="生成任務" ref={section} tabIndex={-1}>
      <p className="total">生成結果保留 24 小時，逾時自動清除</p>
      {tasks.length === 0 ? (
        <div className="empty">
          <Hourglass weight="fill" aria-hidden />
          <p>目前沒有生成任務</p>
          {!everywhere && '到「生成圖片」或「生成模型」開始一筆。'}
        </div>
      ) : (
        <ul className="plain">
          {orderOf(tasks).map((task) => (
            <Task
              key={task.id}
              task={task}
              tagName={everywhere ? (tags.find(({ id }) => id === task.tag_id)?.name ?? '') : null}
              origin={
                task.source_material_id === null ? undefined : origins[task.source_material_id]
              }
              confirming={confirmings[task.id]}
              working={working}
              send={send}
              onConfirming={(next) => onConfirming(task.id, next)}
              onRetry={onRetry}
              onDone={() => section.current?.focus()}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
