import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { Cards } from '@phosphor-icons/react'
import { api, ApiError } from './api.ts'
import { useArrival } from './arrival.ts'
import { GAME_CARDS, GAME_ICONS, GAME_NAMES } from './games.ts'
import { CopyPanel } from './copy.tsx'
import { newQuestion, ParkourFields } from './decision-parkour.tsx'
import type { Question, Slot } from './decision-parkour.tsx'
import { ArenaFields, newCategory } from './sort-arena.tsx'
import type { Category } from './sort-arena.tsx'
import { VacuumFields, vacuumProblem } from './pair-vacuum.tsx'
import {
  MarketFields,
  marketFrom,
  marketProblem,
  marketSettings,
  newMarket,
  placed,
} from './market-shopping.tsx'
import type { MarketSettings } from './market-shopping.tsx'

type Student = { id: number; code: string; display_name: string }
type Summary = {
  id: number
  game_type: string
  name: string
  revision: number
}
type MemoryMatch = {
  memory_seconds?: number
  pair_material_ids: number[]
  distractor_material_ids: number[]
}
type DecisionParkour = {
  theme: string
  speed: number
  questions: { correct_material_id: number; distractor_material_ids: number[] }[]
}
type SortArena = { categories: { name: string; material_ids: number[] }[] }
type Configuration = {
  id: number
  student_id: number
  game_type?: string
  name: string
  revision: number
  opening_dialogue: string[]
  ending_dialogue: string[]
  settings: MemoryMatch | DecisionParkour | SortArena | MarketSettings
}
type Material = { id: number; name: string; created_by: string }
type MaterialPage = {
  items: Material[]
  total: number
  page: number
  page_size: number
}
type Tag = { id: number; name: string }

const MAX_LINES = 20
const MAX_LINE_LENGTH = 200

function messageOf(error: unknown) {
  return error instanceof ApiError ? error.message : '連線失敗，請再試一次'
}

export function ConfigurationsPage() {
  const studentId = Number(useParams().studentId)
  const [students, setStudents] = useState<Student[]>([])
  const [items, setItems] = useState<Summary[] | null>(null)
  const [copying, setCopying] = useState<Summary | null>(null)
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

  function remove(item: Summary) {
    if (!window.confirm(`確定刪除配置「${item.name}」嗎？刪除後無法復原。`)) return
    run(() => api(`/api/configurations/${item.id}`, { method: 'DELETE' }))
  }

  const student = students.find((candidate) => candidate.id === studentId)
  const arrival = useArrival()

  return (
    <main>
      <p>
        <Link to="/">← 學生列表</Link>
      </p>
      <h2>{student ? `${student.display_name} 的遊戲配置` : '遊戲配置'}</h2>
      {error && <p role="alert">{error}</p>}
      <nav className="games" aria-label="新增配置">
        {GAME_CARDS.map(({ type, Icon, hint }) => (
          <Link
            key={type}
            className="game"
            data-game={type}
            to={`/students/${studentId}/configurations/new?game=${type}`}
            aria-label={`新增${GAME_NAMES[type]}配置`}
          >
            <Icon weight="fill" aria-hidden />
            <strong>{GAME_NAMES[type]}</strong>
            <small>{hint}</small>
          </Link>
        ))}
      </nav>
      {!items ? (
        !error && <p className="loading">載入中…</p>
      ) : items.length === 0 ? (
        <div className="empty">
          <Cards weight="fill" aria-hidden />
          <p>還沒有配置。</p>
          <small>從上面選一個遊戲開始。</small>
        </div>
      ) : (
        <ul className="students" {...arrival}>
          {items.map((item) => (
            <li key={item.id} className="row wrap" data-game={item.game_type}>
              <GameChip type={item.game_type} />
              <span className="name">
                {item.name}
                <br />
                <small>{GAME_NAMES[item.game_type] ?? item.game_type}</small>
              </span>
              <Link to={`/configurations/${item.id}`}>編輯</Link>
              <button type="button" onClick={() => setCopying(item)}>
                複製
              </button>
              <button className="danger" type="button" disabled={busy} onClick={() => remove(item)}>
                刪除
              </button>
            </li>
          ))}
        </ul>
      )}
      {copying && (
        <CopyPanel
          key={copying.id}
          title={`把「${copying.name}」複製給`}
          path={`/api/configurations/${copying.id}/copy`}
          students={students}
          onClose={() => {
            setCopying(null)
            setVersion((current) => current + 1)
          }}
        />
      )}
    </main>
  )
}

/** The game's icon on a square of the game's colour; takes the colour from `data-game` above it. */
function GameChip({ type }: { type: string }) {
  const Icon = GAME_ICONS[type]
  return <span className="chip">{Icon && <Icon weight="fill" aria-hidden />}</span>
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
          <button
            className="danger"
            type="button"
            onClick={() => onChange(lines.filter((_, at) => at !== index))}
          >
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
  type: 'image' | 'model'
  /** When given, only materials with this Tag are offered. */
  tag?: string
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
      type: props.type,
    })
    const only = props.tag ? tags.find((tag) => tag.name === props.tag)?.id : tagId
    if (props.tag && !only) return // wait for the Tags to learn the id
    if (only) query.set('tag_id', String(only))
    if (q) query.set('q', q)
    api<MaterialPage>(`/api/materials?${query}`).then(setPage, (caught) =>
      setError(messageOf(caught)),
    )
  }, [pageNumber, tagId, q, props.type, props.tag, tags])

  const lastPage = page ? Math.max(1, Math.ceil(page.total / page.page_size)) : 1

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={props.type === 'image' ? '選擇圖片素材' : '選擇模型素材'}
      className="overlay"
    >
      <div className="card wide">
        <div className="row wrap">
          {props.tag ? (
            <span>只顯示「{props.tag}」</span>
          ) : (
            <select
              aria-label="依種類篩選"
              value={tagId}
              onChange={(event) => {
                setTagId(event.target.value)
                setPageNumber(1)
              }}
            >
              <option value="">全部種類</option>
              {tags.map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
            </select>
          )}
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
          <p className="loading">載入中…</p>
        ) : page.total === 0 ? (
          <p className="empty">
            {props.type === 'image'
              ? '沒有符合的圖片。請先到素材庫上傳。'
              : '沒有符合的模型。請先到素材庫生成。'}
          </p>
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
  const asked = useSearchParams()[0].get('game') ?? ''
  const [gameType, setGameType] = useState(asked in GAME_NAMES ? asked : 'memory_match')
  const parkour = gameType === 'decision_parkour'
  const arena = gameType === 'sort_arena'
  const vacuum = gameType === 'pair_vacuum'
  const shopping = gameType === 'market_shopping'
  const [market, setMarket] = useState(newMarket)
  const [vacuumPairs, setVacuumPairs] = useState<number[]>([])
  const [vacuumDistractors, setVacuumDistractors] = useState<number[]>([])
  const [categories, setCategories] = useState<Category[]>(() => [
    newCategory(),
    newCategory(),
    newCategory(),
  ])
  const [theme, setTheme] = useState('')
  const [speed, setSpeed] = useState('1')
  const [questions, setQuestions] = useState<Question[]>(() => [
    newQuestion(),
    newQuestion(),
    newQuestion(),
  ])
  const [name, setName] = useState('')
  const [seconds, setSeconds] = useState('5')
  const [pairs, setPairs] = useState<Slot[]>([null, null, null])
  const [distractors, setDistractors] = useState<Slot[]>([null, null, null])
  const [opening, setOpening] = useState<string[]>([])
  const [ending, setEnding] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  // `group` is a question's position in DecisionParkour and a category's in SortArena.
  // MarketShopping names the slot being filled, and the Tag it is limited to, instead.
  const [picking, setPicking] = useState<{
    group: 'pairs' | 'distractors' | number
    index: number
    slot?: string
    tag?: string
  } | null>(null)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const createKey = useRef<string | null>(null)

  function show(configuration: Configuration) {
    setStudentId(configuration.student_id)
    setName(configuration.name)
    const settings = configuration.settings
    if ('slots' in settings) {
      setGameType('market_shopping')
      setMarket(marketFrom(settings))
    } else if ('categories' in settings) {
      setGameType('sort_arena')
      setCategories(
        settings.categories.map((category) => newCategory(category.name, category.material_ids)),
      )
    } else if ('questions' in settings) {
      setGameType('decision_parkour')
      setTheme(settings.theme)
      setSpeed(String(settings.speed))
      setQuestions(
        settings.questions.map((question) =>
          newQuestion([question.correct_material_id, ...question.distractor_material_ids]),
        ),
      )
    } else if (configuration.game_type === 'pair_vacuum') {
      // Told apart by the game's name because its settings have MemoryMatch's two lists.
      setGameType('pair_vacuum')
      setVacuumPairs(settings.pair_material_ids)
      setVacuumDistractors(settings.distractor_material_ids)
    } else {
      setSeconds(String(settings.memory_seconds))
      setPairs(settings.pair_material_ids)
      setDistractors(settings.distractor_material_ids)
    }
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
    settings: shopping
      ? marketSettings(market)
      : vacuum
        ? { pair_material_ids: vacuumPairs, distractor_material_ids: vacuumDistractors }
        : arena
          ? {
              categories: categories.map((category) => ({
                name: category.name,
                material_ids: category.materials,
              })),
            }
          : parkour
            ? {
                theme,
                speed: Number(speed),
                questions: questions.map(({ materials }) => ({
                  correct_material_id: materials[0],
                  distractor_material_ids: materials.slice(1),
                })),
              }
            : {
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
    if (shopping && marketProblem(market)) {
      setError(marketProblem(market))
      return
    }
    if (vacuum && vacuumProblem(vacuumPairs, vacuumDistractors)) {
      setError(vacuumProblem(vacuumPairs, vacuumDistractors))
      return
    }
    if (arena && categories.some((category) => category.materials.length === 0)) {
      setError('每個分類至少要有一個模型')
      return
    }
    if (parkour && questions.some((question) => question.materials.includes(null))) {
      setError('每一題的三個模型都要選好才能儲存')
      return
    }
    if (!parkour && !arena && !vacuum && !shopping && [...pairs, ...distractors].includes(null)) {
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
          body: { ...content(), game_type: gameType },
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
    const { group, index: slot } = picking
    setPicking(null)
    if (picking.slot) {
      setMarket(placed(market, picking.slot, id))
      return
    }
    if (vacuum) {
      if (group === 'pairs') setVacuumPairs([...vacuumPairs, id])
      else setVacuumDistractors([...vacuumDistractors, id])
      return
    }
    if (arena) {
      setCategories(
        categories.map((category, at) =>
          at === group ? { ...category, materials: [...category.materials, id] } : category,
        ),
      )
      return
    }
    if (typeof group === 'number') {
      setQuestions(
        questions.map((question, at) =>
          at === group
            ? {
                ...question,
                materials: question.materials.map((old, i) => (i === slot ? id : old)),
              }
            : question,
        ),
      )
      return
    }
    const [slots, setSlots] = group === 'pairs' ? [pairs, setPairs] : [distractors, setDistractors]
    setSlots(slots.map((old, index) => (index === slot ? id : old)))
  }

  if (!loaded)
    return <main>{error ? <p role="alert">{error}</p> : <p className="loading">載入中…</p>}</main>

  // What the open picker may not offer: the other materials that must differ from this one.
  const pickingFrom =
    !picking || shopping // the same product may fill several slots
      ? []
      : vacuum
        ? [...vacuumPairs, ...vacuumDistractors]
        : arena
          ? categories.flatMap((category) => category.materials)
          : typeof picking.group === 'number'
            ? questions[picking.group].materials
            : [...pairs, ...distractors]
  const current =
    !picking || arena || vacuum
      ? null
      : typeof picking.group === 'number'
        ? questions[picking.group].materials[picking.index]
        : (picking.group === 'pairs' ? pairs : distractors)[picking.index]
  const taken = pickingFrom.filter((id) => id !== null && id !== current) as number[]

  return (
    <main data-game={gameType}>
      <p>
        <Link to={`/students/${studentId}/configurations`}>← 配置列表</Link>
      </p>
      <h2 className="row">
        <GameChip type={gameType} />
        <span>
          {configurationId === null ? '新增' : '編輯'}
          {GAME_NAMES[gameType]}配置
        </span>
      </h2>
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
        {shopping ? (
          <MarketFields
            market={market}
            onChange={setMarket}
            onOpen={(slot, tag) => setPicking({ group: 0, index: 0, slot, tag })}
          />
        ) : vacuum ? (
          <VacuumFields
            pairs={vacuumPairs}
            distractors={vacuumDistractors}
            onPairs={setVacuumPairs}
            onDistractors={setVacuumDistractors}
            onAdd={(group) => setPicking({ group, index: 0 })}
          />
        ) : arena ? (
          <ArenaFields
            categories={categories}
            onChange={setCategories}
            onAdd={(category) => setPicking({ group: category, index: 0 })}
          />
        ) : parkour ? (
          <ParkourFields
            theme={theme}
            speed={speed}
            questions={questions}
            onTheme={setTheme}
            onSpeed={setSpeed}
            onQuestions={setQuestions}
            onOpen={(question, slot) => setPicking({ group: question, index: slot })}
          />
        ) : (
          <>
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
          </>
        )}
        <DialogueEditor title="開場對話" lines={opening} onChange={setOpening} />
        <DialogueEditor title="結束對話" lines={ending} onChange={setEnding} />
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <button className="primary" type="submit" disabled={busy}>
          儲存
        </button>
      </form>

      {picking && (
        <MaterialPicker
          type={gameType === 'memory_match' ? 'image' : 'model'}
          tag={picking.tag}
          taken={taken}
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
                className="primary"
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
