import {
  Cube,
  Image,
  ImagesSquare,
  LockSimple,
  MagnifyingGlass,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
} from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { Link } from 'react-router'
import { api } from './api.ts'
import { useArrival } from './arrival.ts'
import { hrefOf } from './library-model.ts'
import type { Place, Send, Tag } from './library-model.ts'
import { ModelPreview } from './model-preview.tsx'
import { messageOf } from './request.ts'

type Material = {
  id: number
  tag_id: number
  type: 'image' | 'model'
  name: string
  is_private: boolean
  created_by: string
  size_bytes: number
}
type Page = { items: Material[]; total: number; page: number; page_size: number }
type Kind = '' | 'image' | 'model'
type Filters = { q: string; type: Kind; mine: boolean; page: number }

const NO_FILTERS: Filters = { q: '', type: '', mine: false, page: 1 }
const KINDS: { type: Kind; label: string }[] = [
  { type: '', label: '全部' },
  { type: 'image', label: '圖片' },
  { type: 'model', label: '3D 模型' },
]
/** How many sizes a picture can be looked at in. */
const ZOOMS = 3

function sizeOf(bytes: number) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
}

function TypeBadge({ type }: { type: Material['type'] }) {
  return (
    <span className="badge">
      {type === 'model' ? <Cube weight="fill" aria-hidden /> : <Image weight="fill" aria-hidden />}
      {type === 'model' ? '3D 模型' : '圖片'}
    </span>
  )
}

/** One material, opened under the row its card is in. Its creator can change it here. */
function Details({
  material,
  tagName,
  mine,
  working,
  send,
  onGone,
}: {
  material: Material
  tagName: string
  mine: boolean
  working: boolean
  send: Send
  /** The material was deleted, so there is nothing left to show. */
  onGone: () => void
}) {
  const [doing, setDoing] = useState<'viewing' | 'renaming' | 'sharing' | 'deleting'>('viewing')
  const [name, setName] = useState(material.name)
  const [zoom, setZoom] = useState(0)
  const file = `/api/materials/${material.id}/file`
  const section = useRef<HTMLElement>(null)
  const mounted = useRef(false)

  // Each step swaps the buttons, and the one that was pressed goes with them. The keyboard stays
  // in the details then, where Escape still works, instead of falling back to the top of the page.
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    if (!section.current?.contains(document.activeElement)) section.current?.focus()
  }, [doing])

  async function act(action: () => Promise<string>, after: () => void) {
    let done = false
    await send('page', async () => {
      const notice = await action()
      done = true
      return notice
    })
    if (done) after()
  }

  const view = () => setDoing('viewing')

  // Escape leaves the step that is open first; only from there does it close the details.
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || doing === 'viewing' || working) return
    event.stopPropagation()
    view()
  }

  function rename(event: FormEvent) {
    event.preventDefault()
    const text = name.trim()
    if (text === '' || text === material.name) return setDoing('viewing')
    act(async () => {
      await api(`/api/materials/${material.id}`, { method: 'PATCH', body: { name: text } })
      return `已將「${material.name}」改名為「${text}」`
    }, view)
  }

  const share = () =>
    act(async () => {
      await api(`/api/materials/${material.id}`, { method: 'PATCH', body: { is_private: false } })
      return `「${material.name}」已改為共用`
    }, view)

  const remove = () =>
    act(async () => {
      await api(`/api/materials/${material.id}`, { method: 'DELETE' })
      return `已刪除「${material.name}」`
    }, onGone)

  const back = (
    <button type="button" onClick={() => setDoing('viewing')}>
      取消
    </button>
  )

  return (
    <li className="details">
      <section
        aria-label={`${material.name}的素材詳情`}
        id={`material-${material.id}`}
        ref={section}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        {material.type === 'model' ? (
          <ModelPreview src={file} alt={`${material.name}的 3D 模型`} />
        ) : (
          <div className="picture">
            <div className="zoomed" data-zoom={zoom}>
              <img src={file} alt={material.name} />
            </div>
            <div className="row">
              <button type="button" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>
                <MagnifyingGlassMinus weight="fill" aria-hidden />
                縮小圖片
              </button>
              <button type="button" disabled={zoom === ZOOMS - 1} onClick={() => setZoom(zoom + 1)}>
                <MagnifyingGlassPlus weight="fill" aria-hidden />
                放大圖片
              </button>
            </div>
          </div>
        )}
        <div className="about">
          <h3>{material.name}</h3>
          <dl>
            <dt>類型</dt>
            <dd>{material.type === 'model' ? '3D 模型' : '圖片'}</dd>
            <dt>種類</dt>
            <dd>{tagName}</dd>
            <dt>建立者</dt>
            <dd>{mine ? '我' : material.created_by}</dd>
            <dt>誰能用</dt>
            <dd>{material.is_private ? '只有我能用' : '所有老師共用'}</dd>
            <dt>檔案大小</dt>
            <dd>{sizeOf(material.size_bytes)}</dd>
          </dl>
          {material.type === 'image' && (
            <div className="row wrap">
              <Link
                className="pill"
                to={hrefOf({ tag: material.tag_id, tab: 'image' })}
                state={{ source: material.id }}
              >
                用這張圖生成圖片
              </Link>
              <Link
                className="pill"
                to={hrefOf({ tag: material.tag_id, tab: 'model' })}
                state={{ source: material.id }}
              >
                用這張圖生成模型
              </Link>
            </div>
          )}
          {!mine && <small>只有建立者可以修改或刪除這個素材</small>}
          {mine && doing === 'viewing' && (
            <div className="row wrap">
              <button
                type="button"
                onClick={() => {
                  setName(material.name)
                  setDoing('renaming')
                }}
              >
                重新命名
              </button>
              {material.is_private && (
                <button type="button" onClick={() => setDoing('sharing')}>
                  改為共用
                </button>
              )}
              <button type="button" className="danger" onClick={() => setDoing('deleting')}>
                刪除
              </button>
            </div>
          )}
          {doing === 'renaming' && (
            <form className="row wrap" onSubmit={rename}>
              <input
                aria-label="素材名稱"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={50}
                autoFocus
              />
              <button type="submit" disabled={working}>
                儲存
              </button>
              {back}
            </form>
          )}
          {doing === 'sharing' && (
            <div className="confirm">
              <p>改為共用後，所有老師都能使用這個素材，之後無法再改回私人。</p>
              <div className="row">
                <button type="button" className="primary" disabled={working} onClick={share}>
                  確認共用
                </button>
                {back}
              </div>
            </div>
          )}
          {doing === 'deleting' && (
            <div className="confirm">
              <p>確定刪除「{material.name}」嗎？刪除後無法復原。</p>
              <div className="row">
                <button type="button" className="danger" disabled={working} onClick={remove}>
                  確認刪除
                </button>
                {back}
              </div>
            </div>
          )}
        </div>
      </section>
    </li>
  )
}

/** The materials of one tag, or of all of them: searched, filtered, a page at a time. */
export function Browse({
  place,
  tags,
  me,
  working,
  reloads,
  send,
}: {
  place: Place
  tags: Tag[]
  me: string | undefined
  working: boolean
  /** Goes up whenever something was sent, so the list is read again. */
  reloads: number
  send: Send
}) {
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState(NO_FILTERS)
  const [found, setFound] = useState<{ page: Page | null; error: string | null }>({
    page: null,
    error: null,
  })
  const [opened, setOpened] = useState<number | null>(null)
  const arrival = useArrival()
  const searchBox = useRef<HTMLInputElement>(null)

  // A new page or another filter shows other cards, so what was open closes.
  function show(next: Filters) {
    setFilters(next)
    setOpened(null)
  }

  // Searching waits until the typing has stopped for a moment.
  useEffect(() => {
    const q = search.trim()
    if (q === filters.q) return
    const timer = setTimeout(() => {
      setFilters({ ...filters, q, page: 1 })
      setOpened(null)
    }, 300)
    return () => clearTimeout(timer)
  }, [search, filters])

  useEffect(() => {
    let current = true
    const query = new URLSearchParams({ page: String(filters.page) })
    if (place.tag !== null) query.set('tag_id', String(place.tag))
    if (filters.type) query.set('type', filters.type)
    if (filters.q) query.set('q', filters.q)
    if (filters.mine) query.set('mine', 'true')
    api<Page>(`/api/materials?${query}`).then(
      (page) => {
        if (!current) return
        // Deleting the only material on the last page leaves the teacher past the end.
        const last = Math.max(1, Math.ceil(page.total / page.page_size))
        if (filters.page > last) setFilters({ ...filters, page: last })
        else setFound({ page, error: null })
      },
      (caught) => {
        if (current) setFound((before) => ({ ...before, error: messageOf(caught) }))
      },
    )
    return () => {
      current = false
    }
  }, [filters, place.tag, reloads])

  // The details went with the material, so the keyboard goes to what is always there.
  function gone() {
    setOpened(null)
    searchBox.current?.focus()
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || opened === null) return
    setOpened(null)
    document.getElementById(`material-card-${opened}`)?.focus()
  }

  const { page } = found
  const filtered = filters.q !== '' || filters.type !== '' || filters.mine
  const last = page ? Math.max(1, Math.ceil(page.total / page.page_size)) : 1
  const tagName = (id: number) => tags.find((tag) => tag.id === id)?.name ?? ''

  return (
    <>
      <div className="row wrap browse-tools">
        <label className="search">
          <MagnifyingGlass weight="fill" aria-hidden />
          <input
            type="search"
            ref={searchBox}
            aria-label={place.tag === null ? '搜尋素材名稱' : '搜尋此種類的素材'}
            placeholder={place.tag === null ? '搜尋素材名稱' : '搜尋此種類的素材'}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <div className="segmented" role="group" aria-label="素材類型">
          {KINDS.map(({ type, label }) => (
            <button
              key={type}
              type="button"
              aria-pressed={filters.type === type}
              onClick={() => show({ ...filters, type, page: 1 })}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={filters.mine}
            onChange={(event) => show({ ...filters, mine: event.target.checked, page: 1 })}
          />
          只看我建立的
        </label>
      </div>
      {found.error && <p role="alert">{found.error}</p>}
      {!page ? (
        !found.error && <p className="loading">載入中…</p>
      ) : page.total === 0 ? (
        <div className="empty">
          <ImagesSquare weight="fill" aria-hidden />
          {filtered ? (
            <>
              <p>沒有符合的素材</p>
              <button
                type="button"
                onClick={() => {
                  setSearch('')
                  show(NO_FILTERS)
                }}
              >
                清除篩選
              </button>
            </>
          ) : place.tag === null ? (
            <p>還沒有素材</p>
          ) : (
            <>
              <p>這個種類還沒有素材</p>
              <Link to={hrefOf({ tag: place.tag, tab: 'upload' })}>上傳第一張圖片</Link>
            </>
          )}
        </div>
      ) : (
        <>
          <p className="total">共 {page.total} 個素材</p>
          <ul className="materials" onKeyDown={onKeyDown} {...arrival}>
            {page.items.map((material) => {
              const mine = material.created_by === me
              const open = material.id === opened
              return [
                <li key={material.id}>
                  <button
                    type="button"
                    className="material"
                    id={`material-card-${material.id}`}
                    aria-expanded={open}
                    aria-controls={open ? `material-${material.id}` : undefined}
                    onClick={() => setOpened(open ? null : material.id)}
                  >
                    <img src={`/api/materials/${material.id}/thumbnail`} alt="" loading="lazy" />
                    <span className="row wrap">
                      <TypeBadge type={material.type} />
                      {material.is_private && (
                        <span className="badge">
                          <LockSimple weight="fill" aria-hidden />
                          僅自己
                        </span>
                      )}
                    </span>
                    <strong>{material.name}</strong>
                    <small>
                      {place.tag === null && `${tagName(material.tag_id)} · `}
                      {mine ? '我建立的' : material.created_by}
                    </small>
                  </button>
                </li>,
                open && (
                  <Details
                    key={`details-${material.id}`}
                    material={material}
                    tagName={tagName(material.tag_id)}
                    mine={mine}
                    onGone={gone}
                    working={working}
                    send={send}
                  />
                ),
              ]
            })}
          </ul>
          <div className="row pages">
            <button
              type="button"
              disabled={page.page <= 1}
              onClick={() => show({ ...filters, page: page.page - 1 })}
            >
              上一頁
            </button>
            <span>
              第 {page.page} / {last} 頁
            </span>
            <button
              type="button"
              disabled={page.page >= last}
              onClick={() => show({ ...filters, page: page.page + 1 })}
            >
              下一頁
            </button>
          </div>
        </>
      )}
    </>
  )
}
