import { useEffect, useReducer, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Cube, Hourglass, ImagesSquare, Sparkle, UploadSimple } from '@phosphor-icons/react'
import { api, ApiError, upload } from './api.ts'
import { useArrival } from './arrival.ts'
import { teacherOf, useAuth } from './auth.tsx'
import { ModelPreview } from './model-preview.tsx'
import { messageOf } from './request.ts'

type Tag = {
  id: number
  name: string
  is_system: boolean
  created_by: string | null
  material_count: number
}
type Material = {
  id: number
  tag_id: number
  type: 'image' | 'model'
  name: string
  is_private: boolean
  created_by: string
}
type Generation = {
  id: number
  prompt: string
  source_material_id: number | null
  output?: 'model' | 'image'
  has_image: boolean
  status: 'running' | 'review' | 'ready' | 'failed'
  error: string
  size_bytes: number
  triangles: number
}
type Page = { items: Material[]; total: number; page: number; page_size: number }
type Filters = { tagId: string; type: string; q: string; mine: boolean; page: number }

const NO_FILTERS: Filters = { tagId: '', type: '', q: '', mine: false, page: 1 }

/**
 * What the page is sending. The lists load on their own beside it.
 *
 *   idle ──started────────▶ working ───┐
 *    │ ▲                               ├─succeeded / failed─▶ idle
 *    │ └─loadFailed                    │
 *    └────uploadStarted───▶ uploading ─┘
 *                            ▲ └─progressed
 *
 * `idle` carries the error left by the last request or by a list that would not load.
 * While something is being sent, a list that fails to load is not reported: the lists
 * load again once it succeeds.
 */
export type Sending =
  | { status: 'idle'; error: string | null }
  | { status: 'working' }
  | { status: 'uploading'; progress: number }

export type SendingEvent =
  | { type: 'started' }
  | { type: 'uploadStarted' }
  | { type: 'progressed'; progress: number }
  | { type: 'succeeded' }
  | { type: 'failed'; error: string }
  | { type: 'loadFailed'; error: string }

/** The next state. An event that does not belong to the current state changes nothing. */
export function step(state: Sending, event: SendingEvent): Sending {
  if (state.status === 'idle') {
    if (event.type === 'started') return { status: 'working' }
    if (event.type === 'uploadStarted') return { status: 'uploading', progress: 0 }
    if (event.type === 'loadFailed') return { status: 'idle', error: event.error }
    return state
  }
  if (event.type === 'succeeded') return { status: 'idle', error: null }
  if (event.type === 'failed') return { status: 'idle', error: event.error }
  if (event.type === 'progressed' && state.status === 'uploading')
    return { status: 'uploading', progress: event.progress }
  return state
}

/**
 * One idempotency key per submission: kept across retries after a network
 * failure, and renewed once the server has answered.
 */
function useSubmissionKey() {
  const key = useRef<string | null>(null)
  return async function submit<T>(send: (key: string) => Promise<T>): Promise<T> {
    key.current ??= crypto.randomUUID()
    try {
      const result = await send(key.current)
      key.current = null
      return result
    } catch (error) {
      if (error instanceof ApiError) key.current = null
      throw error
    }
  }
}

export function MaterialsPage() {
  const me = teacherOf(useAuth().session)?.username
  const [tags, setTags] = useState<Tag[]>([])
  const [filters, setFilters] = useState(NO_FILTERS)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState<Page | null>(null)
  const [version, setVersion] = useState(0)
  const [sending, dispatch] = useReducer(step, { status: 'idle', error: null })
  const [newTag, setNewTag] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState('')
  const [uploadTag, setUploadTag] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const submitUpload = useSubmissionKey()
  const submitTag = useSubmissionKey()
  const submitGeneration = useSubmissionKey()
  const [generations, setGenerations] = useState<Generation[]>([])
  const [prompt, setPrompt] = useState('')
  const [source, setSource] = useState<Material | null>(null)
  const [generationTag, setGenerationTag] = useState('')
  const [output, setOutput] = useState<'model' | 'image'>('model')
  const promptInput = useRef<HTMLInputElement>(null)
  const [modelNames, setModelNames] = useState<Record<number, string>>({})
  const [tick, setTick] = useState(0)
  const [previewing, setPreviewing] = useState<number | null>(null)

  // `version` goes up after every change, which reloads both lists.
  useEffect(() => {
    api<{ items: Tag[] }>('/api/tags').then(
      (result) => setTags(result.items),
      (caught) => dispatch({ type: 'loadFailed', error: messageOf(caught) }),
    )
  }, [version])

  useEffect(() => {
    const query = new URLSearchParams({ page: String(filters.page) })
    if (filters.tagId) query.set('tag_id', filters.tagId)
    if (filters.type) query.set('type', filters.type)
    if (filters.q) query.set('q', filters.q)
    if (filters.mine) query.set('mine', 'true')
    api<Page>(`/api/materials?${query}`).then(setPage, (caught) =>
      dispatch({ type: 'loadFailed', error: messageOf(caught) }),
    )
  }, [filters, version])

  useEffect(() => {
    api<{ items: Generation[] }>('/api/generations').then(
      (result) => setGenerations(result.items),
      (caught) => dispatch({ type: 'loadFailed', error: messageOf(caught) }),
    )
  }, [version, tick])

  // While something is being generated, ask again every few seconds.
  const generating = generations.some((generation) => generation.status === 'running')
  useEffect(() => {
    if (!generating) return
    const timer = setInterval(() => setTick((current) => current + 1), 5000)
    return () => clearInterval(timer)
  }, [generating])

  /** Runs one request at a time, reports its error, then reloads the lists. */
  async function run(action: () => Promise<void>, start: 'started' | 'uploadStarted' = 'started') {
    if (sending.status !== 'idle') return
    dispatch({ type: start })
    try {
      await action()
      setVersion((current) => current + 1)
      dispatch({ type: 'succeeded' })
    } catch (caught) {
      dispatch({ type: 'failed', error: messageOf(caught) })
    }
  }

  function chooseFile(chosen: File | null) {
    setFile(chosen)
    if (chosen && !name) setName(chosen.name.replace(/\.[^.]+$/, ''))
  }

  function sendUpload(event: FormEvent) {
    event.preventDefault()
    if (!file) return
    run(async () => {
      const form = new FormData()
      form.set('file', file)
      form.set('tag_id', uploadTag)
      form.set('name', name)
      form.set('is_private', String(isPrivate))
      await submitUpload((key) =>
        upload('/api/materials', form, key, (progress) =>
          dispatch({ type: 'progressed', progress }),
        ),
      )
      setFile(null)
      setName('')
      setIsPrivate(false)
      if (fileInput.current) fileInput.current.value = ''
      setFilters({ ...filters, page: 1 })
    }, 'uploadStarted')
  }

  function addTag(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      await submitTag((key) =>
        api('/api/tags', { method: 'POST', body: { name: newTag }, idempotencyKey: key }),
      )
      setNewTag('')
    })
  }

  function removeTag(tag: Tag) {
    if (!window.confirm(`確定刪除種類「${tag.name}」嗎？`)) return
    run(async () => {
      await api(`/api/tags/${tag.id}`, { method: 'DELETE' })
      if (filters.tagId === String(tag.id)) setFilters({ ...filters, tagId: '', page: 1 })
    })
  }

  function rename(material: Material) {
    const next = window.prompt('新的名稱', material.name)
    if (next === null || next.trim() === '' || next === material.name) return
    run(() => api(`/api/materials/${material.id}`, { method: 'PATCH', body: { name: next } }))
  }

  function share(material: Material) {
    const sure = window.confirm(
      `把「${material.name}」改為共用嗎？\n所有老師都能看到並使用，之後不能改回只有自己能用。`,
    )
    if (!sure) return
    run(() =>
      api(`/api/materials/${material.id}`, { method: 'PATCH', body: { is_private: false } }),
    )
  }

  function remove(material: Material) {
    if (!window.confirm(`確定刪除素材「${material.name}」嗎？刪除後無法復原。`)) return
    run(() => api(`/api/materials/${material.id}`, { method: 'DELETE' }))
  }

  function pickSource(material: Material, wanted: 'model' | 'image') {
    setSource(material)
    setOutput(wanted)
    setGenerationTag(String(material.tag_id))
    promptInput.current?.focus()
  }

  function generate(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      await submitGeneration((key) =>
        api('/api/generations', {
          method: 'POST',
          body: {
            prompt,
            tag_id: Number(generationTag),
            source_material_id: source?.id ?? null,
            // The API makes a model unless told otherwise.
            ...(output === 'image' && { output }),
          },
          idempotencyKey: key,
        }),
      )
      setPrompt('')
      setSource(null)
    })
  }

  function makeModel(generation: Generation) {
    run(() => api(`/api/generations/${generation.id}/model`, { method: 'POST' }))
  }

  function confirmGeneration(event: FormEvent, generation: Generation) {
    event.preventDefault()
    run(() =>
      api(`/api/generations/${generation.id}/confirm`, {
        method: 'POST',
        body: { name: modelNames[generation.id] ?? generation.prompt.slice(0, 50) },
      }),
    )
  }

  function discard(generation: Generation) {
    run(() => api(`/api/generations/${generation.id}`, { method: 'DELETE' }))
  }

  const busy = sending.status !== 'idle'
  const error = sending.status === 'idle' ? sending.error : null
  const progress = sending.status === 'uploading' ? sending.progress : null
  const tagName = (id: number) => tags.find((tag) => tag.id === id)?.name ?? ''
  const arrival = useArrival()
  const lastPage = page ? Math.max(1, Math.ceil(page.total / page.page_size)) : 1

  return (
    <main>
      <h2>素材庫</h2>
      {error && <p role="alert">{error}</p>}

      <form onSubmit={sendUpload} className="panel">
        <h3>
          <UploadSimple weight="fill" aria-hidden />
          上傳圖片
        </h3>
        <label>
          圖片檔（PNG、JPEG、WebP，最大 10 MB）
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
            required
          />
        </label>
        <label>
          種類
          <select value={uploadTag} onChange={(event) => setUploadTag(event.target.value)} required>
            <option value="">請選擇</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          名稱
          <input value={name} onChange={(event) => setName(event.target.value)} required />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={isPrivate}
            onChange={(event) => setIsPrivate(event.target.checked)}
          />
          只有我能用
        </label>
        <button type="submit" disabled={busy}>
          上傳
        </button>
        {progress !== null && (
          <progress aria-label="上傳進度" value={progress} max={1}>
            {Math.round(progress * 100)}%
          </progress>
        )}
      </form>

      <form onSubmit={generate} className="panel">
        <h3>
          <Sparkle weight="fill" aria-hidden />
          生成模型或圖片
        </h3>
        <label>
          要生成什麼
          <select
            value={output}
            onChange={(event) => setOutput(event.target.value as 'model' | 'image')}
          >
            <option value="model">模型</option>
            <option value="image">圖片</option>
          </select>
        </label>
        <label>
          描述要生成的物品
          <input
            ref={promptInput}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="例如：紅蘋果"
            maxLength={200}
            required
          />
        </label>
        {source ? (
          <p className="row wrap">
            <span>
              {output === 'image'
                ? `依描述修改圖片「${source.name}」，存成新的圖片；原圖不會變。`
                : `用圖片「${source.name}」生成模型。`}
            </span>
            <button type="button" onClick={() => setSource(null)}>
              不用圖片
            </button>
          </p>
        ) : (
          <p>
            <small>
              {output === 'image'
                ? '不需要圖片：系統會依描述生成一張圖片。想從現有圖片修改，請在下方素材按「用這張圖生成圖片」。'
                : '不需要圖片：系統會先依描述生成一張圖片給你確認，再用它生成模型。想用現有圖片，請在下方素材按「用這張圖生成模型」。'}
            </small>
          </p>
        )}
        <label>
          {output === 'image' ? '圖片的種類' : '模型的種類'}
          <select
            value={generationTag}
            onChange={(event) => setGenerationTag(event.target.value)}
            required
          >
            <option value="">請選擇</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="primary" disabled={busy}>
          開始生成
        </button>
      </form>

      {generations.length > 0 && (
        <section className="panel" aria-label="待確認的生成結果">
          <h3>
            <Hourglass weight="fill" aria-hidden />
            待確認的生成結果
          </h3>
          <ul className="plain">
            {generations.map((generation) => (
              <li key={generation.id} className="row wrap generation">
                {generation.source_material_id !== null && generation.output !== 'image' ? (
                  <img
                    src={`/api/materials/${generation.source_material_id}/thumbnail`}
                    alt="來源圖片"
                  />
                ) : (
                  generation.has_image && (
                    <a
                      href={`/api/generations/${generation.id}/image`}
                      target="_blank"
                      rel="noreferrer"
                      title="看大圖"
                    >
                      <img src={`/api/generations/${generation.id}/image`} alt="生成的圖片" />
                    </a>
                  )
                )}
                <strong>{generation.prompt}</strong>
                {generation.status === 'running' && <span className="name running">生成中…</span>}
                {generation.status === 'review' && (
                  <span className="row wrap name">
                    <span>這張圖片可以嗎？</span>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => makeModel(generation)}
                    >
                      用這張圖生成模型
                    </button>
                  </span>
                )}
                {generation.status === 'failed' && (
                  <span className="name failed">{generation.error}</span>
                )}
                {generation.status === 'ready' && (
                  <form
                    className="row wrap name"
                    onSubmit={(event) => confirmGeneration(event, generation)}
                  >
                    {generation.output !== 'image' && (
                      <>
                        <small>
                          {generation.triangles} 個三角面，
                          {(generation.size_bytes / 1024 / 1024).toFixed(1)} MB
                        </small>
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewing(previewing === generation.id ? null : generation.id)
                          }
                        >
                          {previewing === generation.id ? '收起預覽' : '預覽模型'}
                        </button>
                        <a href={`/api/generations/${generation.id}/file`} download="model.glb">
                          下載模型
                        </a>
                        {previewing === generation.id && (
                          <ModelPreview
                            src={`/api/generations/${generation.id}/file`}
                            alt={`${generation.prompt}的模型`}
                          />
                        )}
                      </>
                    )}
                    <input
                      aria-label={generation.output === 'image' ? '圖片名稱' : '模型名稱'}
                      placeholder={generation.output === 'image' ? '圖片名稱' : '模型名稱'}
                      value={modelNames[generation.id] ?? generation.prompt.slice(0, 50)}
                      onChange={(event) =>
                        setModelNames({ ...modelNames, [generation.id]: event.target.value })
                      }
                      required
                    />
                    <button type="submit" disabled={busy}>
                      確認加入素材庫
                    </button>
                  </form>
                )}
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() => discard(generation)}
                >
                  {generation.status === 'ready' || generation.status === 'review'
                    ? '捨棄'
                    : '取消'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <details className="panel">
        <summary>管理種類</summary>
        <ul className="plain">
          {tags.map((tag) => (
            <li key={tag.id} className="row">
              <span className="name">
                {tag.name}（{tag.material_count} 個素材）
              </span>
              <small>{tag.is_system ? '系統' : tag.created_by}</small>
              {!tag.is_system && tag.created_by === me && (
                <button
                  type="button"
                  disabled={busy || tag.material_count > 0}
                  title={tag.material_count > 0 ? '底下還有素材，不能刪除' : undefined}
                  onClick={() => removeTag(tag)}
                >
                  刪除 {tag.name}
                </button>
              )}
            </li>
          ))}
        </ul>
        <form onSubmit={addTag} className="row">
          <input
            aria-label="新種類的名稱"
            placeholder="新種類的名稱"
            value={newTag}
            onChange={(event) => setNewTag(event.target.value)}
            required
          />
          <button type="submit" disabled={busy}>
            新增種類
          </button>
        </form>
      </details>

      <form
        className="row filters"
        onSubmit={(event) => {
          event.preventDefault()
          setFilters({ ...filters, q: search, page: 1 })
        }}
      >
        <select
          aria-label="依種類篩選"
          value={filters.tagId}
          onChange={(event) => setFilters({ ...filters, tagId: event.target.value, page: 1 })}
        >
          <option value="">全部種類</option>
          {tags.map((tag) => (
            <option key={tag.id} value={tag.id}>
              {tag.name}
            </option>
          ))}
        </select>
        <select
          aria-label="依類型篩選"
          value={filters.type}
          onChange={(event) => setFilters({ ...filters, type: event.target.value, page: 1 })}
        >
          <option value="">全部類型</option>
          <option value="image">圖片</option>
          <option value="model">模型</option>
        </select>
        <input
          aria-label="搜尋名稱"
          placeholder="搜尋名稱"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button type="submit">搜尋</button>
        <label className="check">
          <input
            type="checkbox"
            checked={filters.mine}
            onChange={(event) => setFilters({ ...filters, mine: event.target.checked, page: 1 })}
          />
          只看我建立的
        </label>
      </form>

      {!page ? (
        <p className="loading">載入中…</p>
      ) : page.total === 0 ? (
        <div className="empty">
          <ImagesSquare weight="fill" aria-hidden />
          <p>沒有符合的素材。</p>
          <small>可以在上方上傳圖片，或用文字生成圖片與模型。</small>
        </div>
      ) : (
        <>
          <ul className="grid" {...arrival}>
            {page.items.map((material) => (
              <li key={material.id}>
                <img
                  src={`/api/materials/${material.id}/thumbnail`}
                  alt={material.name}
                  loading="lazy"
                />
                <strong>{material.name}</strong>
                {material.type === 'model' && (
                  <span className="badge">
                    <Cube weight="fill" aria-hidden />
                    模型
                  </span>
                )}
                <small>
                  {tagName(material.tag_id)}（{material.created_by}）
                  {material.is_private && '，只有我能用'}
                </small>
                {material.type === 'image' && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => pickSource(material, 'model')}
                    >
                      用這張圖生成模型
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => pickSource(material, 'image')}
                    >
                      用這張圖生成圖片
                    </button>
                  </>
                )}
                {material.created_by === me && (
                  <div className="row">
                    <button type="button" disabled={busy} onClick={() => rename(material)}>
                      改名
                    </button>
                    {material.is_private && (
                      <button type="button" disabled={busy} onClick={() => share(material)}>
                        改為共用
                      </button>
                    )}
                    <button
                      className="danger"
                      type="button"
                      disabled={busy}
                      onClick={() => remove(material)}
                    >
                      刪除
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div className="row pages">
            <button
              type="button"
              disabled={page.page <= 1}
              onClick={() => setFilters({ ...filters, page: filters.page - 1 })}
            >
              上一頁
            </button>
            <span>
              第 {page.page} / {lastPage} 頁，共 {page.total} 個
            </span>
            <button
              type="button"
              disabled={page.page >= lastPage}
              onClick={() => setFilters({ ...filters, page: filters.page + 1 })}
            >
              下一頁
            </button>
          </div>
        </>
      )}
    </main>
  )
}
