import { MagnifyingGlass, Sparkle } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import { Link, useLocation } from 'react-router'
import { ApiError, api } from './api.ts'
import { lastOf, useMaterials } from './library-materials.ts'
import { hrefOf, PROMPT_MAX } from './library-model.ts'
import type { GenerateDraft, Generation, Send, Source, Tag } from './library-model.ts'

const thumbnailOf = (id: number) => `/api/materials/${id}/thumbnail`

/**
 * The pictures a generation can start from: those of the tag that is open, or of every tag.
 * Models are left out, because nothing is generated from one.
 */
function SourcePicker({
  tag,
  tags,
  reloads,
  onPick,
  section,
}: {
  tag: number
  tags: Tag[]
  reloads: number
  onPick: (source: Source) => void
  section: RefObject<HTMLElement | null>
}) {
  const [search, setSearch] = useState('')
  const [asked, setAsked] = useState({ everywhere: false, q: '', page: 1 })
  const { page, error } = useMaterials(
    {
      tag: asked.everywhere ? null : tag,
      type: 'image',
      q: asked.q,
      mine: false,
      page: asked.page,
    },
    reloads,
    (last) => setAsked({ ...asked, page: last }),
  )

  // Searching waits until the typing has stopped for a moment.
  useEffect(() => {
    const q = search.trim()
    if (q === asked.q) return
    const timer = setTimeout(() => setAsked({ ...asked, q, page: 1 }), 300)
    return () => clearTimeout(timer)
  }, [search, asked])

  const last = page ? lastOf(page) : 1
  return (
    <section className="sources" aria-label="選擇來源圖片" ref={section} tabIndex={-1}>
      <div className="row wrap">
        <div className="segmented" role="group" aria-label="圖片範圍">
          {[false, true].map((everywhere) => (
            <button
              key={String(everywhere)}
              type="button"
              aria-pressed={asked.everywhere === everywhere}
              onClick={() => setAsked({ ...asked, everywhere, page: 1 })}
            >
              {everywhere ? '全部圖片' : '這個種類'}
            </button>
          ))}
        </div>
        <label className="search">
          <MagnifyingGlass weight="fill" aria-hidden />
          <input
            type="search"
            aria-label="搜尋來源圖片"
            placeholder="搜尋圖片名稱"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {!page ? (
        !error && <p className="loading">載入中…</p>
      ) : page.total === 0 ? (
        <p>
          {asked.q
            ? '沒有符合的圖片。'
            : asked.everywhere
              ? '還沒有圖片。'
              : '這個種類還沒有圖片，可以改看全部圖片。'}
        </p>
      ) : (
        <>
          <ul className="plain">
            {page.items.map((material) => (
              <li key={material.id}>
                <button
                  type="button"
                  className="source"
                  onClick={() => onPick({ id: material.id, name: material.name })}
                >
                  <img src={thumbnailOf(material.id)} alt="" loading="lazy" />
                  <strong>{material.name}</strong>
                  {asked.everywhere && (
                    <small>{tags.find(({ id }) => id === material.tag_id)?.name}</small>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {last > 1 && (
            <div className="row pages">
              <button
                type="button"
                disabled={page.page <= 1}
                onClick={() => setAsked({ ...asked, page: page.page - 1 })}
              >
                上一頁
              </button>
              <span>
                第 {page.page} / {last} 頁
              </span>
              <button
                type="button"
                disabled={page.page >= last}
                onClick={() => setAsked({ ...asked, page: page.page + 1 })}
              >
                下一頁
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}

const WAYS = [
  { from: 'text', label: '文字生成' },
  { from: 'image', label: '圖片生成' },
] as const

/** What each of the four ways does, said before the teacher starts one. */
const EXPLAINED = {
  image: {
    text: '依描述生成一張圖片。',
    image: '依描述修改選的圖片，存成新的圖片；原圖不會變。',
  },
  model: {
    text: '先依描述生成一張示意圖給你確認，再用它生成模型。',
    image: '直接用選的圖片生成模型。',
  },
}

/** Starts a generation whose result goes into the tag that is open. */
export function Generate({
  tag,
  output,
  tags,
  draft,
  edit,
  working,
  uploading,
  reloads,
  send,
}: {
  tag: number
  output: 'image' | 'model'
  tags: Tag[]
  draft: GenerateDraft
  edit: (change: (draft: GenerateDraft) => GenerateDraft) => void
  working: boolean
  /** A picture is on its way, which is why nothing else can be sent yet. */
  uploading: boolean
  /** Goes up whenever something was sent, so the pictures to choose from are read again. */
  reloads: number
  send: Send
}) {
  const { from, source } = draft
  // The task this form started last, so the teacher can go and look at it.
  const [started, setStarted] = useState<Generation | null>(null)
  const words = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLElement>(null)
  const reselect = useRef<HTMLButtonElement>(null)
  const settled = useRef(false)

  // Choosing a picture takes the list away, and choosing again takes the button away. The
  // keyboard follows to what took their place.
  useEffect(() => {
    if (!settled.current) {
      settled.current = true
      return
    }
    ;(source ? reselect : picker).current?.focus()
  }, [source])
  // A task that failed was put back here to be tried again: the keyboard is taken to it.
  const filled: unknown = useLocation().state?.filled
  useEffect(() => {
    if (filled) (words.current ?? reselect.current ?? picker.current)?.focus()
  }, [filled])
  // A model made from a picture needs no words; the task is named after the picture.
  const described = !(output === 'model' && from === 'image')
  const prompt = described ? draft.prompt.trim() : (source?.name.slice(0, PROMPT_MAX) ?? '')
  const ready = prompt !== '' && (from === 'text' || source !== null)

  // Whatever the teacher changes makes it another request.
  const change = (next: Partial<GenerateDraft>) =>
    edit((before) => ({ ...before, ...next, key: null }))

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready) return
    const key = draft.key ?? crypto.randomUUID()
    edit((before) => ({ ...before, key }))
    let made: Generation | undefined
    await send('page', async () => {
      try {
        made = await api<Generation>('/api/generations', {
          method: 'POST',
          body: {
            prompt,
            tag_id: tag,
            source_material_id: from === 'image' ? source?.id : null,
            output,
          },
          idempotencyKey: key,
        })
      } catch (caught) {
        // The server answered, so this request is over; one that never arrived is sent again as it was.
        if (caught instanceof ApiError)
          edit((before) => (before.key === key ? { ...before, key: null } : before))
        throw caught
      }
      // The picture a model was made from has done its part; any other is kept for the next one.
      // What the teacher wrote meanwhile is not what was sent, and stays.
      edit((before) =>
        before.key === key
          ? { ...before, prompt: '', source: described ? before.source : null, key: null }
          : before,
      )
      return '已開始生成，完成後會出現在「生成任務」。'
    })
    if (!made) return
    setStarted(made)
    // Ready for the next one. A model made from a picture has no words; the list of pictures
    // takes the keyboard there, as it does whenever it comes back.
    words.current?.focus()
  }

  return (
    <form className="panel" onSubmit={submit}>
      <div className="segmented" role="group" aria-label="生成方式">
        {WAYS.map((way) => (
          <button
            key={way.from}
            type="button"
            aria-pressed={from === way.from}
            onClick={() => change({ from: way.from })}
          >
            {way.label}
          </button>
        ))}
      </div>
      <p>{EXPLAINED[output][from]}</p>
      {from === 'image' &&
        (source ? (
          <div className="row wrap picked">
            <img src={thumbnailOf(source.id)} alt="" />
            <span className="name">來源圖片：{source.name}</span>
            <button type="button" ref={reselect} onClick={() => change({ source: null })}>
              重新選擇
            </button>
          </div>
        ) : (
          <SourcePicker
            tag={tag}
            tags={tags}
            reloads={reloads}
            onPick={(picked) => change({ source: picked })}
            section={picker}
          />
        ))}
      {described && (
        <>
          <label>
            {from === 'image'
              ? '描述要怎麼修改'
              : output === 'image'
                ? '描述要生成的圖片'
                : '描述要生成的物品'}
            <textarea
              ref={words}
              value={draft.prompt}
              onChange={(event) => change({ prompt: event.target.value })}
              placeholder={from === 'image' ? '例如：切成兩半' : '例如：紅蘋果'}
              maxLength={PROMPT_MAX}
              rows={3}
            />
          </label>
          <small className="count">
            {draft.prompt.length} / {PROMPT_MAX}
          </small>
        </>
      )}
      <button type="submit" className="primary" disabled={working || !ready}>
        <Sparkle weight="fill" aria-hidden />
        開始生成
      </button>
      {uploading && <small>圖片上傳中，請稍候</small>}
      {started && (
        <Link className="pill" to={hrefOf({ tag, tab: 'tasks' })} state={{ task: started.id }}>
          查看任務
        </Link>
      )}
    </form>
  )
}
