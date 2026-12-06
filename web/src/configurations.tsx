import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, ApiError } from './api.ts'

type Student = { id: number; code: string; display_name: string }
type Summary = {
  id: number
  game_type: string
  name: string
  revision: number
}
type Configuration = {
  id: number
  student_id: number
  name: string
  revision: number
  opening_dialogue: string[]
  ending_dialogue: string[]
  settings: {
    memory_seconds: number
    pair_material_ids: number[]
    distractor_material_ids: number[]
  }
}
type Material = { id: number; name: string; created_by: string }
type MaterialPage = {
  items: Material[]
  total: number
  page: number
  page_size: number
}
type Tag = { id: number; name: string }
type Slot = number | null

const GAME_NAMES: Record<string, string> = {
  memory_match: 'MemoryMatch 記憶翻牌',
}
const MAX_LINES = 20
const MAX_LINE_LENGTH = 200

function messageOf(error: unknown) {
  return error instanceof ApiError ? error.message : '連線失敗，請再試一次'
}

export function ConfigurationsPage() {
  const studentId = Number(useParams().studentId)
  const [students, setStudents] = useState<Student[]>([])
  const [items, setItems] = useState<Summary[] | null>(null)
  const [targets, setTargets] = useState<Record<number, string>>({})
  const [version, setVersion] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    Promise.all([
      api<{ items: Student[] }>('/api/students'),
      api<{ items: Summary[] }>(`/api/students/${studentId}/configurations`),
    ]).then(
      ([studentList, list]) => {
        setStudents(studentList.items)
        setItems(list.items)
      },
      (caught) => setError(messageOf(caught)),
    )
  }, [studentId, version])

  async function run(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      setVersion((current) => current + 1)
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  function copy(item: Summary) {
    const target = Number(targets[item.id] ?? studentId)
    run(() =>
      api(`/api/configurations/${item.id}/copy`, {
        method: 'POST',
        body: { target_student_ids: [target] },
        idempotencyKey: crypto.randomUUID(),
      }),
    )
  }

  function remove(item: Summary) {
    if (!window.confirm(`確定刪除配置「${item.name}」嗎？刪除後無法復原。`)) return
    run(() => api(`/api/configurations/${item.id}`, { method: 'DELETE' }))
  }

  const student = students.find((candidate) => candidate.id === studentId)

  return (
    <main>
      <p>
        <Link to="/">← 學生列表</Link>
      </p>
      <h2>{student ? `${student.display_name} 的遊戲配置` : '遊戲配置'}</h2>
      {error && <p role="alert">{error}</p>}
      <p>
        <Link to={`/students/${studentId}/configurations/new`}>新增 MemoryMatch 配置</Link>
      </p>
      {!items ? (
        !error && <p>載入中…</p>
      ) : items.length === 0 ? (
        <p>還沒有配置。</p>
      ) : (
        <ul className="students">
          {items.map((item) => (
            <li key={item.id} className="row wrap">
              <span className="name">
                {item.name}
                <br />
                <small>{GAME_NAMES[item.game_type] ?? item.game_type}</small>
              </span>
              <Link to={`/configurations/${item.id}`}>編輯</Link>
              <select
                aria-label={`把「${item.name}」複製給`}
                value={targets[item.id] ?? String(studentId)}
                onChange={(event) => setTargets({ ...targets, [item.id]: event.target.value })}
              >
                {students.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.display_name}
                  </option>
                ))}
              </select>
              <button type="button" disabled={busy} onClick={() => copy(item)}>
                複製
              </button>
              <button type="button" disabled={busy} onClick={() => remove(item)}>
                刪除
              </button>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}

function DialogueEditor(props: {
  title: string
  lines: string[]
  onChange: (lines: string[]) => void
}) {
  const { title, lines, onChange } = props
  const move = (from: number, to: number) => {
    const next = [...lines]
    next.splice(to, 0, ...next.splice(from, 1))
    onChange(next)
  }
  return (
    <details className="panel">
      <summary>
        {title}（{lines.length} 句）
      </summary>
      {lines.length === 0 && <p>沒有句子時，遊戲會跳過這段對話。</p>}
      {lines.map((line, index) => (
        // Lines have no identity of their own, so their position is the key.
        <div key={index} className="row wrap">
          <textarea
            aria-label={`${title}第 ${index + 1} 句`}
            value={line}
            maxLength={MAX_LINE_LENGTH}
            rows={2}
            onChange={(event) =>
              onChange(lines.map((old, at) => (at === index ? event.target.value : old)))
            }
            required
          />
          <button type="button" disabled={index === 0} onClick={() => move(index, index - 1)}>
            上移
          </button>
          <button
            type="button"
            disabled={index === lines.length - 1}
            onClick={() => move(index, index + 1)}
          >
            下移
          </button>
          <button type="button" onClick={() => onChange(lines.filter((_, at) => at !== index))}>
            刪除
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={lines.length >= MAX_LINES}
        onClick={() => onChange([...lines, ''])}
      >
        新增一句
      </button>
    </details>
  )
}

function MaterialPicker(props: {
  taken: number[]
  onPick: (id: number) => void
  onClose: () => void
}) {
  const [tags, setTags] = useState<Tag[]>([])
  const [tagId, setTagId] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [pageNumber, setPageNumber] = useState(1)
  const [page, setPage] = useState<MaterialPage | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api<{ items: Tag[] }>('/api/tags').then(
      (result) => setTags(result.items),
      (caught) => setError(messageOf(caught)),
    )
  }, [])

  useEffect(() => {
    const query = new URLSearchParams({
      page: String(pageNumber),
      type: 'image',
    })
    if (tagId) query.set('tag_id', tagId)
    if (q) query.set('q', q)
    api<MaterialPage>(`/api/materials?${query}`).then(setPage, (caught) =>
      setError(messageOf(caught)),
    )
  }, [pageNumber, tagId, q])

  const lastPage = page ? Math.max(1, Math.ceil(page.total / page.page_size)) : 1

  return (
    <div role="dialog" aria-modal="true" aria-label="選擇圖片素材" className="overlay">
      <div className="card wide">
        <div className="row wrap">
          <select
            aria-label="依 Tag 篩選"
            value={tagId}
            onChange={(event) => {
              setTagId(event.target.value)
              setPageNumber(1)
            }}
          >
            <option value="">全部 Tag</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </select>
          <input
            aria-label="搜尋名稱"
            placeholder="搜尋名稱"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <button
            type="button"
            onClick={() => {
              setQ(search)
              setPageNumber(1)
            }}
          >
            搜尋
          </button>
          <button type="button" onClick={props.onClose}>
            取消
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {!page ? (
          <p>載入中…</p>
        ) : page.total === 0 ? (
          <p>沒有符合的圖片。請先到素材庫上傳。</p>
        ) : (
          <ul className="grid">
            {page.items.map((material) => (
              <li key={material.id}>
                <button
                  type="button"
                  className="pick"
                  disabled={props.taken.includes(material.id)}
                  onClick={() => props.onPick(material.id)}
                >
                  <img src={`/api/materials/${material.id}/thumbnail`} alt="" loading="lazy" />
                  {material.name}
                  {props.taken.includes(material.id) && '（已選用）'}
                </button>
              </li>
            ))}
          </ul>
        )}
        {page && lastPage > 1 && (
          <div className="row">
            <button
              type="button"
              disabled={pageNumber <= 1}
              onClick={() => setPageNumber(pageNumber - 1)}
            >
              上一頁
            </button>
            <span>
              第 {pageNumber} / {lastPage} 頁
            </span>
            <button
              type="button"
              disabled={pageNumber >= lastPage}
              onClick={() => setPageNumber(pageNumber + 1)}
            >
              下一頁
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function Slots(props: {
  title: string
  label: string
  slots: Slot[]
  onOpen: (index: number) => void
}) {
  return (
    <fieldset>
      <legend>{props.title}</legend>
      <div className="row wrap">
        {props.slots.map((id, index) => (
          <button
            key={index}
            type="button"
            className="slot"
            aria-label={`${props.label} ${index + 1}：${id === null ? '尚未選擇' : `素材 ${id}`}`}
            onClick={() => props.onOpen(index)}
          >
            {id === null ? '選擇圖片' : <img src={`/api/materials/${id}/thumbnail`} alt="" />}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

export function ConfigurationEditor() {
  const params = useParams()
  const navigate = useNavigate()
  const configurationId = params.configurationId ? Number(params.configurationId) : null
  const [studentId, setStudentId] = useState(params.studentId ? Number(params.studentId) : null)
  const [loaded, setLoaded] = useState(configurationId === null)
  const [name, setName] = useState('')
  const [seconds, setSeconds] = useState('5')
  const [pairs, setPairs] = useState<Slot[]>([null, null, null])
  const [distractors, setDistractors] = useState<Slot[]>([null, null, null])
  const [opening, setOpening] = useState<string[]>([])
  const [ending, setEnding] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const [picking, setPicking] = useState<{
    group: 'pairs' | 'distractors'
    index: number
  } | null>(null)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const createKey = useRef<string | null>(null)

  function show(configuration: Configuration) {
    setStudentId(configuration.student_id)
    setName(configuration.name)
    setSeconds(String(configuration.settings.memory_seconds))
    setPairs(configuration.settings.pair_material_ids)
    setDistractors(configuration.settings.distractor_material_ids)
    setOpening(configuration.opening_dialogue)
    setEnding(configuration.ending_dialogue)
    setRevision(configuration.revision)
    setLoaded(true)
  }

  useEffect(() => {
    if (configurationId === null) return
    api<Configuration>(`/api/configurations/${configurationId}`).then(show, (caught) =>
      setError(messageOf(caught)),
    )
  }, [configurationId])

  const content = () => ({
    name,
    opening_dialogue: opening,
    ending_dialogue: ending,
    settings: {
      memory_seconds: Number(seconds),
      pair_material_ids: pairs,
      distractor_material_ids: distractors,
    },
  })

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'revision_conflict') setConflict(true)
      else setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  async function put(withRevision: number) {
    const saved = await api<Configuration>(`/api/configurations/${configurationId}`, {
      method: 'PUT',
      body: { ...content(), revision: withRevision },
    })
    setRevision(saved.revision)
    setConflict(false)
    setNotice('已儲存')
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if ([...pairs, ...distractors].includes(null)) {
      setError('六張圖片都要選好才能儲存')
      return
    }
    run(async () => {
      if (configurationId !== null) {
        await put(revision)
        return
      }
      createKey.current ??= crypto.randomUUID()
      try {
        await api(`/api/students/${studentId}/configurations`, {
          method: 'POST',
          body: { ...content(), game_type: 'memory_match' },
          idempotencyKey: createKey.current,
        })
      } catch (caught) {
        if (caught instanceof ApiError) createKey.current = null
        throw caught
      }
      navigate(`/students/${studentId}/configurations`)
    })
  }

  const latest = () => api<Configuration>(`/api/configurations/${configurationId}`)

  function pick(id: number) {
    if (!picking) return
    const [slots, setSlots] =
      picking.group === 'pairs' ? [pairs, setPairs] : [distractors, setDistractors]
    setSlots(slots.map((old, index) => (index === picking.index ? id : old)))
    setPicking(null)
  }

  if (!loaded) return <main>{error ? <p role="alert">{error}</p> : <p>載入中…</p>}</main>

  const taken = [...pairs, ...distractors].filter((id) => id !== null)

  return (
    <main>
      <p>
        <Link to={`/students/${studentId}/configurations`}>← 配置列表</Link>
      </p>
      <h2>{configurationId === null ? '新增' : '編輯'} MemoryMatch 配置</h2>
      <form onSubmit={save} className="panel">
        <label>
          配置名稱
          <input
            value={name}
            maxLength={50}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </label>
        <label>
          記憶時間（秒）
          <input
            type="number"
            min="0.1"
            step="0.1"
            value={seconds}
            onChange={(event) => setSeconds(event.target.value)}
            required
          />
        </label>
        <Slots
          title="三組配對（每張圖會出現兩次）"
          label="配對"
          slots={pairs}
          onOpen={(index) => setPicking({ group: 'pairs', index })}
        />
        <Slots
          title="三張干擾圖片"
          label="干擾"
          slots={distractors}
          onOpen={(index) => setPicking({ group: 'distractors', index })}
        />
        <DialogueEditor title="開場對話" lines={opening} onChange={setOpening} />
        <DialogueEditor title="結束對話" lines={ending} onChange={setEnding} />
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <button type="submit" disabled={busy}>
          儲存
        </button>
      </form>

      {picking && (
        <MaterialPicker
          taken={taken.filter(
            (id) => id !== (picking.group === 'pairs' ? pairs : distractors)[picking.index],
          )}
          onPick={pick}
          onClose={() => setPicking(null)}
        />
      )}

      {conflict && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="conflict-title"
          className="overlay"
        >
          <div className="card">
            <h3 id="conflict-title">這份配置已經在別處被修改</h3>
            <p>你看到的不是最新版。要保留哪一個版本？</p>
            <div className="row wrap">
              <button
                type="button"
                disabled={busy}
                onClick={() => run(async () => put((await latest()).revision))}
              >
                以我的版本覆蓋
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    show(await latest())
                    setConflict(false)
                  })
                }
              >
                放棄並載入最新版
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
