import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { api } from './api.ts'
import { useArrival } from './arrival.ts'
import { GAME_CARDS, GAME_ICONS, GAME_NAMES } from './games.ts'
import { CopyPanel } from './copy.tsx'
import {
  materialsOf,
  newQuestion,
  ParkourFields,
  QUESTIONS,
  withMaterial,
} from './decision-parkour.tsx'
import type { Question, Slot } from './decision-parkour.tsx'
import { ArenaFields, GOALS, newCategory } from './sort-arena.tsx'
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
import { messageOf, useRequest } from './request.ts'
import { useEditor } from './editor.ts'
import { useLeaving } from './leaving.ts'
import { useSubmissionKey } from './submission-key.ts'

type Student = { id: number; code: string; display_name: string }
type Summary = { id: number; game_type: string; name: string; needs_dialogue?: boolean }
type PairVacuum = { pair_material_ids: number[]; distractor_material_ids: number[] }
type MemoryMatch = PairVacuum & { memory_seconds: number }
type DecisionParkour = {
  theme: string
  speed: number
  questions: { correct_material_id: number; distractor_material_ids: number[] }[]
}
type SortArena = { categories: { name: string; material_ids: number[] }[] }
type Configuration = {
  student_id: number
  name: string
  revision: number
  opening_dialogue: Said[]
  ending_dialogue: Said[]
} & (
  | { game_type: 'memory_match'; settings: MemoryMatch }
  | { game_type: 'pair_vacuum'; settings: PairVacuum }
  | { game_type: 'decision_parkour'; settings: DecisionParkour }
  | { game_type: 'sort_arena'; settings: SortArena }
  | { game_type: 'market_shopping'; settings: MarketSettings }
)
type Picking =
  | { game: 'market_shopping'; slot: string; tagName?: string }
  | { game: 'pair_vacuum'; group: 'pairs' | 'distractors' }
  | { game: 'sort_arena'; category: number }
  | { game: 'decision_parkour'; question: number; slot: number }
  | { game: 'memory_match'; group: 'pairs' | 'distractors'; index: number }
const LEAVING = '配置有還沒儲存的變更，確定要離開嗎？'
const SPEAKERS = [
  ['teacher', '老師'],
  ['father', '爸爸'],
  ['mother', '媽媽'],
] as const
type Speaker = (typeof SPEAKERS)[number][0]
type Said = { speaker: string; text: string }
/** A line saved when a student could speak has no speaker until the teacher picks one. */
type Line = { key: number; speaker: Speaker | null; text: string }
let nextLine = 0
const newLine = (said: Said): Line => ({
  key: nextLine++,
  speaker: SPEAKERS.find(([speaker]) => speaker === said.speaker)?.[0] ?? null,
  text: said.text,
})
type Material = { id: number; name: string; tag_id: number }
type MaterialPage = {
  items: Material[]
  total: number
  page_size: number
}
type Tag = { id: number; name: string }

/** How many pictures a memory match has; the same numbers as api/config.toml. */
export const MEMORY_MATCH = { correct: 4, distractors: 5 }
const slotsOf = (count: number, ids: number[] = []): Slot[] =>
  Array.from({ length: count }, (_, at) => ids[at] ?? null)

const MAX_LINES = 20
const MAX_LINE_LENGTH = 200

export function ConfigurationsPage() {
  const studentId = Number(useParams().studentId)
  const [copying, setCopying] = useState<Summary | null>(null)

  async function load() {
    const [studentList, list] = await Promise.all([
      api<{ items: Student[] }>('/api/students'),
      api<{ items: Summary[] }>(`/api/students/${studentId}/configurations`),
    ])
    return { students: studentList.items, items: list.items }
  }
  const { state, run } = useRequest(load)
  const reload = async () => ({ data: await load() })

  function remove(item: Summary) {
    if (!window.confirm(`確定刪除配置「${item.name}」嗎？刪除後無法復原。`)) return
    run(async () => {
      await api(`/api/configurations/${item.id}`, { method: 'DELETE' })
      return reload()
    })
  }

  const busy = state.status === 'working'
  const error =
    state.status === 'unavailable'
      ? state.error
      : state.status === 'ready'
        ? state.message?.text
        : null
  const data = state.status === 'ready' || state.status === 'working' ? state.data : null
  const students = data?.students ?? []
  const items = data?.items ?? null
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
        <small>新增配置</small>
        {GAME_CARDS.map(({ type, Icon }) => (
          <Link
            key={type}
            className="game"
            to={`/students/${studentId}/configurations/new?game=${type}`}
            aria-label={`新增${GAME_NAMES[type]}配置`}
          >
            <Icon weight="fill" aria-hidden />
            {GAME_NAMES[type]}
          </Link>
        ))}
      </nav>
      {!items ? (
        !error && <p className="loading">載入中…</p>
      ) : items.length === 0 ? (
        <p className="empty">還沒有配置。從上面選一個遊戲開始。</p>
      ) : (
        <ul className="students" {...arrival}>
          {items.map((item) => (
            <li key={item.id} className="row wrap">
              <GameChip type={item.game_type} />
              <span className="name">
                {item.name}
                <br />
                <small>
                  {GAME_NAMES[item.game_type] ?? item.game_type}
                  {item.needs_dialogue && '・缺對話，補齊後才能加入遊戲流程'}
                </small>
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
            run(reload)
          }}
        />
      )}
    </main>
  )
}

function GameChip({ type }: { type: string }) {
  const Icon = GAME_ICONS[type]
  return <span className="chip">{Icon && <Icon weight="fill" aria-hidden />}</span>
}

function DialogueEditor(props: {
  title: string
  lines: Line[]
  onChange: (lines: Line[]) => void
}) {
  const { title, lines, onChange } = props
  const move = (from: number, to: number) => {
    const next = [...lines]
    next.splice(to, 0, ...next.splice(from, 1))
    onChange(next)
  }
  return (
    <fieldset className="panel">
      <legend>
        {title}（{lines.length} 句）
      </legend>
      {lines.length === 0 && <p>至少要有一句。</p>}
      {lines.map((line, index) => (
        <div key={line.key} className="row wrap">
          <div className="segmented" role="group" aria-label={`${title}第 ${index + 1} 句誰說`}>
            {SPEAKERS.map(([speaker, label]) => (
              <button
                key={speaker}
                type="button"
                aria-pressed={line.speaker === speaker}
                onClick={() =>
                  onChange(lines.map((old) => (old === line ? { ...line, speaker } : old)))
                }
              >
                {label}
              </button>
            ))}
          </div>
          <textarea
            aria-label={`${title}第 ${index + 1} 句`}
            value={line.text}
            maxLength={MAX_LINE_LENGTH}
            rows={2}
            onChange={(event) =>
              onChange(
                lines.map((old) => (old === line ? { ...line, text: event.target.value } : old)),
              )
            }
          />
          <span className="row">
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
              onClick={() => onChange(lines.filter((old) => old !== line))}
            >
              刪除
            </button>
          </span>
        </div>
      ))}
      <button
        type="button"
        disabled={lines.length >= MAX_LINES}
        onClick={() =>
          // Whoever said the last line goes on speaking, so one speaker needs no picking.
          onChange([...lines, newLine({ speaker: lines.at(-1)?.speaker ?? 'teacher', text: '' })])
        }
      >
        新增一句
      </button>
    </fieldset>
  )
}

function MaterialPicker(props: {
  type: 'image' | 'model'
  tagName?: string
  tagId?: number
  excludedTagId?: number
  taken: number[]
  onPick: (id: number, tagId: number) => void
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
    const only =
      props.tagId ?? (props.tagName ? tags.find((tag) => tag.name === props.tagName)?.id : tagId)
    if (props.tagName && !only) return
    if (only) query.set('tag_id', String(only))
    if (props.excludedTagId !== undefined) query.set('exclude_tag_id', String(props.excludedTagId))
    if (q) query.set('q', q)
    let current = true
    api<MaterialPage>(`/api/materials?${query}`).then(
      (result) => {
        if (current) setPage(result)
      },
      (caught) => {
        if (current) setError(messageOf(caught))
      },
    )
    return () => {
      current = false
    }
  }, [pageNumber, tagId, q, props.type, props.tagName, props.tagId, props.excludedTagId, tags])

  const onlyName = props.tagName ?? tags.find((tag) => tag.id === props.tagId)?.name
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
          {props.tagName || props.tagId !== undefined ? (
            onlyName && <span>只顯示「{onlyName}」</span>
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
              {tags
                .filter((tag) => tag.id !== props.excludedTagId)
                .map((tag) => (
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
            {page.items.map((material) => {
              const taken = props.taken.includes(material.id)
              return (
                <li key={material.id}>
                  <button
                    type="button"
                    className="pick"
                    disabled={taken}
                    onClick={() => props.onPick(material.id, material.tag_id)}
                  >
                    <img src={`/api/materials/${material.id}/thumbnail`} alt="" loading="lazy" />
                    {material.name}
                    {taken && '（已選用）'}
                  </button>
                </li>
              )
            })}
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
  onClear: () => void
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
        <button type="button" aria-label={`清除${props.label}圖片`} onClick={props.onClear}>
          清除
        </button>
      </div>
    </fieldset>
  )
}

/** The configuration and, for a memory match, the tag of each picture it uses. */
async function read(id: number): Promise<[Configuration, Record<number, number>]> {
  const configuration = await api<Configuration>(`/api/configurations/${id}`)
  if (configuration.game_type !== 'memory_match') return [configuration, {}]
  const { pair_material_ids, distractor_material_ids } = configuration.settings
  const materials = await Promise.all(
    [...pair_material_ids, ...distractor_material_ids].map((material) =>
      api<Material>(`/api/materials/${material}`),
    ),
  )
  return [configuration, Object.fromEntries(materials.map(({ id, tag_id }) => [id, tag_id]))]
}

export function ConfigurationEditor() {
  const params = useParams()
  const navigate = useNavigate()
  const configurationId = params.configurationId ? Number(params.configurationId) : null
  const [studentId, setStudentId] = useState(params.studentId ? Number(params.studentId) : null)
  const { state, loaded, loadFailed, refuse, edited, run, retries } = useEditor(
    configurationId === null ? 'editing' : 'loading',
  )
  const asked = useSearchParams()[0].get('game') ?? ''
  const [gameType, setGameType] = useState(asked in GAME_NAMES ? asked : 'memory_match')
  const parkour = gameType === 'decision_parkour'
  const arena = gameType === 'sort_arena'
  const vacuum = gameType === 'pair_vacuum'
  const shopping = gameType === 'market_shopping'
  const [market, setMarket] = useState(newMarket)
  const [vacuumPairs, setVacuumPairs] = useState<number[]>([])
  const [vacuumDistractors, setVacuumDistractors] = useState<number[]>([])
  const [categories, setCategories] = useState<Category[]>(() =>
    Array.from({ length: GOALS }, () => newCategory()),
  )
  const [theme, setTheme] = useState('')
  const [speed, setSpeed] = useState('1')
  const [questions, setQuestions] = useState<Question[]>(() =>
    Array.from({ length: QUESTIONS }, () => newQuestion()),
  )
  const [name, setName] = useState('')
  const [seconds, setSeconds] = useState('5')
  const [pairs, setPairs] = useState<Slot[]>(() => slotsOf(MEMORY_MATCH.correct))
  const [distractors, setDistractors] = useState<Slot[]>(() => slotsOf(MEMORY_MATCH.distractors))
  const [tagOf, setTagOf] = useState<Record<number, number>>({})
  const [opening, setOpening] = useState<Line[]>([])
  const [ending, setEnding] = useState<Line[]>([])
  const [revision, setRevision] = useState(0)
  // What was last loaded or saved, as text; null until the form shows it.
  const [saved, setSaved] = useState<string | null>(null)
  const [picking, setPicking] = useState<Picking | null>(null)
  const submitCreate = useSubmissionKey()

  function show([configuration, tags]: Awaited<ReturnType<typeof read>>) {
    setTagOf(tags)
    setStudentId(configuration.student_id)
    setName(configuration.name)
    setGameType(configuration.game_type)
    switch (configuration.game_type) {
      case 'market_shopping':
        setMarket(marketFrom(configuration.settings))
        break
      case 'sort_arena':
        setCategories(
          configuration.settings.categories.map((category) =>
            newCategory(category.name, category.material_ids),
          ),
        )
        break
      case 'decision_parkour':
        setTheme(configuration.settings.theme)
        setSpeed(String(configuration.settings.speed))
        setQuestions(
          configuration.settings.questions.map((question) =>
            newQuestion(question.correct_material_id, question.distractor_material_ids),
          ),
        )
        break
      case 'pair_vacuum':
        setVacuumPairs(configuration.settings.pair_material_ids)
        setVacuumDistractors(configuration.settings.distractor_material_ids)
        break
      case 'memory_match':
        setSeconds(String(configuration.settings.memory_seconds))
        setPairs(slotsOf(MEMORY_MATCH.correct, configuration.settings.pair_material_ids))
        setDistractors(
          slotsOf(MEMORY_MATCH.distractors, configuration.settings.distractor_material_ids),
        )
    }
    setOpening(configuration.opening_dialogue.map((said) => newLine(said)))
    setEnding(configuration.ending_dialogue.map((said) => newLine(said)))
    setRevision(configuration.revision)
    setSaved(null)
  }

  useEffect(() => {
    if (configurationId === null) return
    read(configurationId).then((read) => {
      show(read)
      loaded()
    }, loadFailed)
  }, [configurationId, loaded, loadFailed, retries])

  const content = () => ({
    name,
    opening_dialogue: opening.map(({ speaker, text }) => ({ speaker, text })),
    ending_dialogue: ending.map(({ speaker, text }) => ({ speaker, text })),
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
                questions: questions.map((question) => ({
                  correct_material_id: question.correct,
                  distractor_material_ids: question.distractors,
                })),
              }
            : {
                memory_seconds: Number(seconds),
                pair_material_ids: pairs,
                distractor_material_ids: distractors,
              },
  })

  async function put(withRevision: number) {
    const stored = await api<Configuration>(`/api/configurations/${configurationId}`, {
      method: 'PUT',
      body: { ...content(), revision: withRevision },
    })
    setRevision(stored.revision)
    setSaved(written)
    return { notice: '已儲存' }
  }

  const written = JSON.stringify(content())
  if (saved === null && state.status === 'editing') setSaved(written)
  const dirty = saved !== null && written !== saved
  useLeaving(dirty, LEAVING)
  // What the last save was turned down for is about content that has now changed. Said while
  // rendering the change: an effect would run after a save pressed right behind it.
  const [seen, setSeen] = useState(written)
  if (seen !== written) {
    setSeen(written)
    edited()
  }

  function problem() {
    if (shopping) return marketProblem(market)
    if (vacuum) return vacuumProblem(vacuumPairs, vacuumDistractors)
    if (arena)
      return categories.some((category) => category.materials.length === 0)
        ? '每個分類至少要有一個模型'
        : null
    if (parkour)
      return questions.some((question) => materialsOf(question).includes(null))
        ? '每一題的三個模型都要選好才能儲存'
        : null
    if ([...pairs, ...distractors].includes(null)) return '九張圖片都要選好才能儲存'
    if (tagsOf(pairs).length > 1) return '四張正確圖片必須是同一個種類'
    return tagsOf(distractors).includes(tagsOf(pairs)[0])
      ? '干擾圖片不能和正確圖片同一個種類'
      : null
  }

  function tagsOf(slots: Slot[]) {
    return [...new Set(slots.filter((id) => id !== null).map((id) => tagOf[id]))]
  }

  // The tag the pictures share, or undefined when there are none or they differ.
  function sharedTag(slots: Slot[]) {
    const tags = tagsOf(slots)
    return tags.length === 1 ? tags[0] : undefined
  }

  function dialogueProblem() {
    if (opening.length === 0) return '開場對話至少要有一句'
    if (ending.length === 0) return '結束對話至少要有一句'
    // Not left to the browser: its message would not say which dialogue the line is in.
    const blank = (lines: Line[]) => lines.some((line) => line.text.trim() === '')
    if (blank(opening)) return '開場對話有空白的句子，請填寫或刪除'
    if (blank(ending)) return '結束對話有空白的句子，請填寫或刪除'
    for (const [title, lines] of [
      ['開場對話', opening],
      ['結束對話', ending],
    ] as const) {
      const unsaid = lines.findIndex((line) => line.speaker === null)
      if (unsaid !== -1) return `${title}第 ${unsaid + 1} 句還沒選誰說`
    }
    return null
  }

  function save(event: FormEvent) {
    event.preventDefault()
    const error = problem() ?? dialogueProblem()
    if (error) {
      refuse({ error })
      return
    }
    run(async () => {
      if (configurationId !== null) return put(revision)
      await submitCreate((key) =>
        api(`/api/students/${studentId}/configurations`, {
          method: 'POST',
          body: { ...content(), game_type: gameType },
          idempotencyKey: key,
        }),
      )
      navigate(`/students/${studentId}/configurations`)
    })
  }

  const latest = () => api<Configuration>(`/api/configurations/${configurationId}`)

  function pick(id: number, tagId: number) {
    if (!picking) return
    setPicking(null)
    setTagOf({ ...tagOf, [id]: tagId })
    switch (picking.game) {
      case 'market_shopping':
        setMarket(placed(market, picking.slot, id))
        break
      case 'pair_vacuum':
        if (picking.group === 'pairs') setVacuumPairs([...vacuumPairs, id])
        else setVacuumDistractors([...vacuumDistractors, id])
        break
      case 'sort_arena':
        setCategories(
          categories.map((category, at) =>
            at === picking.category
              ? { ...category, materials: [...category.materials, id] }
              : category,
          ),
        )
        break
      case 'decision_parkour':
        setQuestions(
          questions.map((question, at) =>
            at === picking.question ? withMaterial(question, picking.slot, id) : question,
          ),
        )
        break
      case 'memory_match': {
        const [slots, setSlots] =
          picking.group === 'pairs' ? [pairs, setPairs] : [distractors, setDistractors]
        setSlots(slots.map((old, at) => (at === picking.index ? id : old)))
      }
    }
  }

  function alreadyUsed(picking: Picking): number[] {
    const others = (all: Slot[], current: Slot) =>
      all.filter((id): id is number => id !== null && id !== current)
    switch (picking.game) {
      case 'market_shopping':
        return []
      case 'pair_vacuum':
        return [...vacuumPairs, ...vacuumDistractors]
      case 'sort_arena':
        return categories.flatMap((category) => category.materials)
      case 'decision_parkour': {
        const all = materialsOf(questions[picking.question])
        return others(all, all[picking.slot])
      }
      case 'memory_match':
        return others(
          [...pairs, ...distractors],
          (picking.group === 'pairs' ? pairs : distractors)[picking.index],
        )
    }
  }

  if (state.status === 'loading')
    return (
      <main>
        <p className="loading">載入中…</p>
      </main>
    )
  if (state.status === 'unavailable')
    return (
      <main>
        <p role="alert">{state.error}</p>
      </main>
    )

  const busy = state.status === 'saving' || state.status === 'resolving'
  const conflict = state.status === 'conflict' || state.status === 'resolving'
  const message = state.status === 'editing' ? state.message : null
  const error =
    state.status === 'conflict' ? state.error : message?.kind === 'error' ? message.text : null
  const notice = message?.kind === 'notice' ? message.text : null

  return (
    <main>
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
            onOpen={(slot, tagName) => setPicking({ game: 'market_shopping', slot, tagName })}
          />
        ) : vacuum ? (
          <VacuumFields
            pairs={vacuumPairs}
            distractors={vacuumDistractors}
            onPairs={setVacuumPairs}
            onDistractors={setVacuumDistractors}
            onAdd={(group) => setPicking({ game: 'pair_vacuum', group })}
          />
        ) : arena ? (
          <ArenaFields
            categories={categories}
            onChange={setCategories}
            onAdd={(category) => setPicking({ game: 'sort_arena', category })}
          />
        ) : parkour ? (
          <ParkourFields
            theme={theme}
            speed={speed}
            questions={questions}
            onTheme={setTheme}
            onSpeed={setSpeed}
            onQuestions={setQuestions}
            onOpen={(question, slot) => setPicking({ game: 'decision_parkour', question, slot })}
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
              title="四張正確圖片（要同一個種類）"
              label="正確"
              slots={pairs}
              onOpen={(index) => setPicking({ game: 'memory_match', group: 'pairs', index })}
              onClear={() => setPairs(slotsOf(MEMORY_MATCH.correct))}
            />
            <Slots
              title="五張干擾圖片（不能和正確圖片同種類）"
              label="干擾"
              slots={distractors}
              onOpen={(index) => setPicking({ game: 'memory_match', group: 'distractors', index })}
              onClear={() => setDistractors(slotsOf(MEMORY_MATCH.distractors))}
            />
          </>
        )}
        <DialogueEditor title="開場對話" lines={opening} onChange={setOpening} />
        <DialogueEditor title="結束對話" lines={ending} onChange={setEnding} />
        {error && <p role="alert">{error}</p>}
        {notice && !dirty && <p role="status">{notice}</p>}
        {dirty && <small>有還沒儲存的變更</small>}
        <button className="primary" type="submit" disabled={busy}>
          儲存
        </button>
      </form>

      {picking && (
        <MaterialPicker
          type={gameType === 'memory_match' ? 'image' : 'model'}
          tagName={picking.game === 'market_shopping' ? picking.tagName : undefined}
          tagId={
            picking.game === 'memory_match' && picking.group === 'pairs'
              ? sharedTag(pairs.filter((_, at) => at !== picking.index))
              : undefined
          }
          excludedTagId={
            picking.game === 'memory_match' && picking.group === 'distractors'
              ? sharedTag(pairs)
              : undefined
          }
          taken={alreadyUsed(picking)}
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
                    if (configurationId !== null) show(await read(configurationId))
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
