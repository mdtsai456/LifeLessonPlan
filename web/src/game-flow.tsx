import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsOut,
  DotsThree,
  GameController,
  HandPointing,
  ListDashes,
  Plus,
} from '@phosphor-icons/react'
import { Background, Controls, ReactFlow, ReactFlowProvider, useReactFlow } from '@xyflow/react'
import type { Edge } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useEffect, useEffectEvent, useReducer, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { api, ApiError } from './api.ts'
import { CopyPanel } from './copy.tsx'
import type { CopyTarget } from './copy.tsx'
import { useEditor } from './editor.ts'
import {
  activityOf,
  adjusted,
  applied,
  defaultPlace,
  placed,
  redone,
  representable,
  settled,
  started,
  step,
  undone,
} from './game-flow-editing.ts'
import type { Draft, Place } from './game-flow-editing.ts'
import { outlineLayout, treeLayout } from './game-flow-layout.ts'
import {
  addOption,
  canMove,
  EMPTY,
  fromApi,
  MAX_NODES,
  move,
  nodeOf,
  openSlots,
  removeChoice,
  removeGame,
  removeOption,
  replaceConfiguration,
  setTexts,
  slotOf,
  startOf,
  subtree,
  targetOf,
  toApi,
  under,
} from './game-flow-model.ts'
import type { Flow, FlowNode, Option } from './game-flow-model.ts'
import { Canvas, NODE_TYPES } from './game-flow-nodes.tsx'
import type { ShownNode } from './game-flow-nodes.tsx'
import { Picker } from './game-flow-picker.tsx'
import type { Summary } from './game-flow-picker.tsx'

type Stored = Parameters<typeof fromApi>[0] & { revision: number }
type Detail = { message: string; node_id?: string }
type Confirmation = { title: string; lines: string[]; action: string; run: () => void }
type Open =
  | { kind: 'node'; id: string }
  | { kind: 'place' }
  | { kind: 'menu' }
  | { kind: 'removing'; choice: string }
  | { kind: 'unapplied' }
  | ({ kind: 'confirm' } & Confirmation)
  | null
// The texts of a choice that is already in the flow, while they are being edited.
type Texts = { prompt: string; labels: Record<string, string>; order: string[] }

const PROMPT = '今天想玩哪個遊戲？'
const STOP = '結束'
const BLANK: Draft = { kind: 'game', chosen: [], prompt: PROMPT, labels: {}, end: null }
const NARROW = '(max-width: 56rem)'
const LEAVING = '流程有還沒儲存的變更，確定要離開嗎？'
const STOPS = 'button:not(:disabled), input:not(:disabled), a[href]'

function counter() {
  let next = 0
  return () => `preview-${++next}`
}

// A layer over the page that keeps the keyboard to itself: Tab goes round inside it, and
// the focus goes back to where it was when the layer closes.
function Modal(props: { role: 'dialog' | 'alertdialog'; labelledBy: string; children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null)
  // Read while rendering: by the time an effect runs, autoFocus has already moved it.
  const [before] = useState(() => document.activeElement)
  useEffect(() => {
    const within = layer.current!
    const stops = () => [...within.querySelectorAll<HTMLElement>(STOPS)]
    if (!within.contains(document.activeElement)) stops()[0]?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const all = stops()
      if (all.length === 0) return
      const last = all[all.length - 1]
      const at = document.activeElement
      // Only at an end, or from outside, is there anything to do: the browser moves the rest.
      if (within.contains(at) && at !== (event.shiftKey ? all[0] : last)) return
      ;(event.shiftKey ? last : all[0]).focus()
      event.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [before])
  return (
    <div
      ref={layer}
      role={props.role}
      aria-modal="true"
      aria-labelledby={props.labelledBy}
      className="overlay"
    >
      {props.children}
    </div>
  )
}

function Dialog(props: { title: string; onClose: () => void; children: ReactNode }) {
  const close = useEffectEvent(props.onClose)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  return (
    <Modal role="dialog" labelledBy="flow-dialog-title">
      <div className="card flow-dialog">
        <div className="row">
          <h3 id="flow-dialog-title">{props.title}</h3>
          <button type="button" autoFocus onClick={props.onClose}>
            關閉
          </button>
        </div>
        {props.children}
      </div>
    </Modal>
  )
}

// The second history entry the page keeps for itself while it has changes.
const marked = () => Boolean(window.history.state?.flowSecond)
const keyHere = (): string | null => window.history.state?.key ?? null
const mark = () => window.history.pushState({ ...window.history.state, flowSecond: true }, '')

// A flow as text that does not depend on the order its nodes and edges are kept in.
function written(flow: Flow): string {
  const key = (edge: Flow['edges'][number]) => `${edge.source} ${edge.option_id ?? ''}`
  return JSON.stringify({
    nodes: [...flow.nodes].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...flow.edges].sort((a, b) => key(a).localeCompare(key(b))),
  })
}

export function GameFlowPage() {
  return (
    <ReactFlowProvider>
      <GameFlowEditor />
    </ReactFlowProvider>
  )
}

function GameFlowEditor() {
  const { fitView } = useReactFlow()
  const studentId = Number(useParams().studentId)
  const path = `/api/students/${studentId}/game-flow`
  const [configurations, setConfigurations] = useState<Summary[]>([])
  const [students, setStudents] = useState<CopyTarget[]>([])
  const [history, setHistory] = useState(() => started(EMPTY))
  const [saved, setSaved] = useState<Flow>(EMPTY)
  const [revision, setRevision] = useState<number | null>(null)
  const [rawMode, dispatch] = useReducer(step, { status: 'adding', at: null })
  const [draft, setDraft] = useState<Draft>(BLANK)
  const [relabel, setRelabel] = useState<string | null>(null)
  const [texts, setTextsDraft] = useState<Texts>({ prompt: '', labels: {}, order: [] })
  const [open, setOpen] = useState<Open>(null)
  const [copying, setCopying] = useState(false)
  const [tab, setTab] = useState<'pick' | 'flow'>('pick')
  const [outline, setOutline] = useState(() => window.matchMedia?.(NARROW).matches ?? false)
  const [wide, setWide] = useState(false)
  const { state, loaded, loadFailed, run } = useEditor<Detail>('loading', (caught) =>
    caught instanceof ApiError && caught.code === 'invalid_game_flow'
      ? (caught.details as Detail[])
      : null,
  )

  const flow = history.present
  const mode = settled(rawMode, flow)
  const names = new Map(configurations.map((item) => [item.id, item.name]))

  // An undo, or a removal, took away the activity being changed: the change is over.
  if (rawMode.status !== 'adding' && mode !== rawMode) {
    dispatch({ type: 'finished' })
    setDraft(BLANK)
    setRelabel(null)
  }
  const dirty = written(flow) !== written(saved)

  async function latest(): Promise<Stored | null> {
    try {
      return await api<Stored>(path)
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'game_flow_not_found') return null
      throw caught
    }
  }

  function show(stored: Stored | null) {
    const loadedFlow = stored ? fromApi(stored) : EMPTY
    setHistory(started(loadedFlow))
    setSaved(loadedFlow)
    setRevision(stored ? stored.revision : null)
    dispatch({ type: 'finished' })
    setDraft(BLANK)
  }

  // The latest flow, with the configurations as they are now: it may use one made meanwhile.
  async function reload() {
    const [list, stored] = await Promise.all([
      api<{ items: Summary[] }>(`/api/students/${studentId}/configurations`),
      latest(),
    ])
    setConfigurations(list.items)
    show(stored)
  }

  const load = useEffectEvent(() => {
    Promise.all([
      api<{ items: Summary[] }>(`/api/students/${studentId}/configurations`),
      latest(),
      api<{ items: CopyTarget[] }>('/api/students'),
    ]).then(([list, stored, studentList]) => {
      setConfigurations(list.items)
      setStudents(studentList.items)
      show(stored)
      loaded()
    }, loadFailed)
  })

  useEffect(() => {
    load()
  }, [studentId])

  // Leaving with changes that are not saved asks first.
  const leaving = useRef(false)
  useEffect(() => {
    if (!dirty) return
    const onUnload = (event: BeforeUnloadEvent) => {
      // Already answered, when the back button is what is leaving.
      if (!leaving.current) event.preventDefault()
    }
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]')
      if (!link || link.target === '_blank') return
      if (!window.confirm(LEAVING)) event.preventDefault()
    }
    window.addEventListener('beforeunload', onUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [dirty])

  // The back button cannot be refused, so the first change puts a second entry for this
  // page in the history, marked as such. One step back from it lands on this page still,
  // where it can be asked about: staying puts the entry back, leaving goes back once more.
  // `second` is the router's key for the entry the page was on before the last move in the
  // history, when that entry was the marked one.
  const second = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    // A page reloaded, or come back to, on its second entry has it already.
    if (!marked() && dirty) mark()
    if (marked()) second.current = keyHere()
  }, [dirty])
  const onMoved = useEffectEvent(() => {
    const from = second.current
    second.current = marked() ? keyHere() : undefined
    // Only the step from the second entry to the first is the page's to answer: anything
    // else went where the teacher sent it, and the router has shown it already.
    if (from === undefined || marked() || keyHere() !== from) return
    if (dirty && !window.confirm(LEAVING)) {
      mark()
      second.current = keyHere()
      return
    }
    leaving.current = true
    window.history.back()
  })
  useEffect(() => {
    const onPop = () => onMoved()
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const titleOf = (node: FlowNode) =>
    node.type === 'game'
      ? (names.get(node.configuration_id!) ?? '找不到這份配置')
      : node.type === 'choice'
        ? node.prompt || '沒有題目的選擇'
        : node.type === 'start'
          ? '開始'
          : '結束'
  const optionInto = (inFlow: Flow, id: string) => {
    const slot = slotOf(inFlow, id)
    return slot?.option_id
      ? {
          choice: slot.source,
          option: nodeOf(inFlow, slot.source)!.options!.find((each) => each.id === slot.option_id)!,
        }
      : null
  }

  const at: Place = (mode.status === 'adding' && mode.at) || defaultPlace(flow)
  const placeName = (place: Place) => {
    if ('all' in place) return `接續「${titleOf(nodeOf(flow, place.all)!)}」的所有分支`
    const source = nodeOf(flow, place.source)!
    return source.type === 'start' ? '開始之後' : `接在「${titleOf(source)}」後`
  }

  // What applying the picker would make of the flow, or null while there is nothing to apply.
  function planned(newId: () => string): Flow | null {
    if (mode.status === 'adding') {
      const activity = activityOf(draft, names)
      const next = activity && placed(flow, at, activity, newId)
      return next === flow ? null : next
    }
    if (mode.status === 'replacing') {
      let next = flow
      if (draft.chosen.length === 1)
        next = replaceConfiguration(flow, mode.game, draft.chosen[0], names)
      const into = optionInto(next, mode.game)
      if (into && relabel !== null) {
        if (!relabel.trim()) return null
        const choice = nodeOf(next, into.choice)!
        next = setTexts(
          next,
          into.choice,
          choice.prompt ?? '',
          choice.options!.map((each) =>
            each.id === into.option.id ? { ...each, label: relabel.trim() } : each,
          ),
        )
      }
      return JSON.stringify(next) === JSON.stringify(flow) ? null : next
    }
    if (mode.status === 'adjusting') {
      const next = adjusted(flow, mode.choice, draft.chosen, names, newId).flow
      return next === flow ? null : next
    }
    const choice = nodeOf(flow, mode.choice)!
    const next = setTexts(flow, mode.choice, texts.prompt.trim(), rows(choice))
    return JSON.stringify(next) === JSON.stringify(flow) ? null : next
  }

  // The options of a choice as the texts being edited have them.
  function rows(choice: FlowNode): Option[] {
    const own = choice.options!
    const ordered = [
      ...texts.order.flatMap((id) => own.find((each) => each.id === id) ?? []),
      ...own.filter((each) => !texts.order.includes(each.id)),
    ]
    return ordered.map((each) => ({
      id: each.id,
      label: (texts.labels[each.id] ?? each.label).trim(),
    }))
  }

  const preview = planned(counter())
  const over = preview !== null && preview.nodes.length > MAX_NODES
  const shownFlow = preview && !over ? preview : flow
  const positions = (outline ? outlineLayout : treeLayout)(shownFlow)

  // Two frames later: React Flow measures the canvas and the nodes at the end of the
  // frame in which they changed, after that frame's own callbacks have run.
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => fitView({ maxZoom: 1 }))
    })
    return () => cancelAnimationFrame(frame)
  }, [shownFlow.nodes.length, outline, wide, tab, fitView])

  const commit = (next: Flow) => setHistory((current) => applied(current, next))

  // The picker, which the widened canvas hides.
  function toPicker() {
    setTab('pick')
    setWide(false)
  }

  function finish() {
    dispatch({ type: 'finished' })
    setDraft({ ...BLANK, kind: draft.kind })
    setRelabel(null)
  }

  function apply(): Flow {
    const next = planned(() => crypto.randomUUID())
    if (!next || over) return flow
    commit(next)
    if (mode.status === 'adding') {
      // The next activity goes after the game just added, or after the first branch of the choice.
      if (!('all' in at)) {
        const first = nodeOf(next, targetOf(next, at)!)!
        const source =
          first.type === 'game'
            ? first.id
            : targetOf(next, { source: first.id, option_id: first.options![0].id })!
        dispatch({ type: 'placed', at: { source } })
      }
      setDraft({ ...BLANK, kind: draft.kind })
    } else finish()
    setTab('flow')
    return next
  }

  function applyAdjustment() {
    if (mode.status !== 'adjusting') return
    const { lost, collapsed } = adjusted(flow, mode.choice, draft.chosen, names, counter())
    const heavy = lost.filter((each) => each.games > 1 || each.choices > 0)
    if (heavy.length === 0 && !collapsed) {
      apply()
      return
    }
    setOpen({
      kind: 'confirm',
      title: '套用這些變更？',
      lines: [
        ...heavy.map(
          (each) =>
            `「${each.label}」這條分支的 ${each.games} 個遊戲${each.choices ? `、${each.choices} 個選擇` : ''}會一起移除。`,
        ),
        ...(collapsed ? ['只剩一個選項，所以這個選擇會拿掉，剩下的內容直接接在前面。'] : []),
        '遊戲配置本身會保留。',
      ],
      action: '套用變更',
      run: apply,
    })
  }

  function askRemoveOption(choice: string, option: string) {
    const target = targetOf(flow, { source: choice, option_id: option })!
    const inside = under(flow, target)
    const last = nodeOf(flow, choice)!.options!.length === 2
    const remove = () => commit(removeOption(flow, choice, option))
    const followed = inside.games > 1 || inside.choices > 0
    if (!followed && !last) {
      remove()
      return
    }
    setOpen({
      kind: 'confirm',
      title: '移除這條分支？',
      lines: [
        ...(followed
          ? [
              `這條分支的 ${inside.games} 個遊戲${inside.choices ? `、${inside.choices} 個選擇` : ''}會一起移除。`,
            ]
          : []),
        ...(last ? ['移除後只剩一個選項，所以這個選擇會拿掉，剩下的內容直接接在前面。'] : []),
        '遊戲配置本身會保留。',
      ],
      action: '移除此分支',
      run: remove,
    })
  }

  async function put(content: Flow, withRevision: number | null) {
    const layout = (outline ? outlineLayout : treeLayout)(content)
    const stored = await api<Stored>(path, {
      method: 'PUT',
      body: { revision: withRevision, ...toApi(content, layout) },
    })
    setRevision(stored.revision)
    setSaved(content)
    return { notice: '已儲存' }
  }

  function save() {
    if (preview) setOpen({ kind: 'unapplied' })
    else run(() => put(flow, revision))
  }

  function removeFlow() {
    run(async () => {
      await api(path, { method: 'DELETE' })
      show(null)
      return { notice: '已刪除流程' }
    })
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
  // The conflict is asked about alone: a dialog left open would be answered for a flow
  // that may be about to change.
  if (conflict && open) setOpen(null)
  const message = state.status === 'editing' ? state.message : null
  const error =
    state.status === 'conflict' ? state.error : message?.kind === 'error' ? message.text : null
  const notice = message?.kind === 'notice' ? message.text : null
  const problems = message?.kind === 'problems' ? message.problems : []
  const broken = new Set(problems.map((problem) => problem.node_id))

  const student = students.find((each) => each.id === studentId)
  const hasGame = flow.nodes.some((node) => node.type === 'game')
  const locked = mode.status !== 'adding'

  const nodes: ShownNode[] = shownFlow.nodes.map((node) => {
    const slot = slotOf(shownFlow, node.id)
    const before = slot && !slot.option_id ? nodeOf(shownFlow, slot.source)! : null
    return {
      id: node.id,
      type: node.type,
      position: positions[node.id],
      data: {
        title: titleOf(node),
        game: configurations.find((item) => item.id === node.configuration_id)?.game_type,
        label: optionInto(shownFlow, node.id)?.option.label,
        preview: !nodeOf(flow, node.id),
        broken: broken.has(node.id),
        after:
          node.type === 'end' && before?.type === 'game'
            ? {
                id: before.id,
                title: titleOf(before),
                here: !locked && 'source' in at && at.source === before.id,
              }
            : undefined,
      },
    }
  })
  const edges: Edge[] = shownFlow.edges.map((edge) => {
    const rail = outline && Boolean(edge.option_id)
    return {
      id: `${edge.source}/${edge.option_id ?? ''}`,
      source: edge.source,
      target: edge.target,
      sourceHandle: rail ? 'rail' : 'down',
      targetHandle: rail ? 'side' : 'top',
      type: 'smoothstep',
    }
  })

  const subject =
    mode.status === 'replacing'
      ? nodeOf(flow, mode.game)!
      : mode.status === 'adjusting' || mode.status === 'wording'
        ? nodeOf(flow, mode.choice)!
        : null
  const into = mode.status === 'replacing' ? optionInto(preview ?? flow, mode.game) : null
  const kept =
    mode.status === 'adjusting' || mode.status === 'wording'
      ? representable(flow, mode.choice)
      : new Map<number, string>()
  const leadsTo = (choice: string, option: string) =>
    titleOf(nodeOf(flow, targetOf(flow, { source: choice, option_id: option })!)!)
  const wording = mode.status === 'wording' ? rows(subject!) : []
  const repeated = new Set(wording.map((each) => each.label)).size < wording.length
  const copies =
    mode.status === 'adding' && preview && draft.kind === 'choice' && draft.chosen.length > 1
      ? 'all' in at
        ? null
        : targetOf(flow, at)
      : null
  const copied = copies && nodeOf(flow, copies)!.type !== 'end' ? under(flow, copies) : null

  const opened = open?.kind === 'node' ? nodeOf(flow, open.id) : undefined
  const openedInto = opened ? optionInto(flow, opened.id) : null
  const removing = open?.kind === 'removing' ? nodeOf(flow, open.choice) : undefined

  function moveRow(id: string, by: number) {
    const order = wording.map((each) => each.id)
    const from = order.indexOf(id)
    order.splice(from + by, 0, ...order.splice(from, 1))
    setTextsDraft({ ...texts, order })
  }

  return (
    <main className="flow-page">
      <p>
        <Link to="/">← 學生列表</Link>
      </p>
      <div className="row wrap flow-head">
        <h2>{student ? `${student.display_name}的遊戲流程` : '遊戲流程'}</h2>
        {dirty && <small>有還沒儲存的變更</small>}
        <button className="primary" type="button" disabled={busy || !hasGame} onClick={save}>
          儲存流程
        </button>
        <button type="button" onClick={() => setOpen({ kind: 'menu' })}>
          <DotsThree weight="fill" aria-hidden />
          更多
        </button>
      </div>
      {!hasGame && (
        <p>
          <small>
            至少要有一個遊戲才能儲存。
            {revision !== null && '若要移除整份流程，請用「更多」裡的「刪除整份流程」。'}
          </small>
        </p>
      )}
      {copying && (
        <CopyPanel
          title="把已儲存的流程連同用到的配置複製給"
          path={`${path}/copy`}
          students={students.filter((each) => each.id !== studentId)}
          onClose={() => setCopying(false)}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {problems.length > 0 && (
        <div role="alert">
          <p>流程還不能儲存：</p>
          <ul>
            {problems.map((problem, index) => {
              const node = problem.node_id && nodeOf(flow, problem.node_id)
              return (
                <li key={index}>
                  {node ? `「${titleOf(node)}」：` : ''}
                  {problem.message}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <div className="flow-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'pick'}
          onClick={() => setTab('pick')}
        >
          挑選配置
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'flow'}
          onClick={() => setTab('flow')}
        >
          流程圖{preview && !over ? '（預覽中）' : ''}
        </button>
      </div>

      <div className="flow-editor" data-tab={tab} data-wide={wide || undefined}>
        <section className="panel flow-side" aria-label="挑選配置">
          {mode.status === 'adding' && (
            <>
              <button
                type="button"
                className="flow-place"
                onClick={() => setOpen({ kind: 'place' })}
              >
                {placeName(at)}
                <small>更改位置</small>
              </button>
              <div className="flow-kinds" role="group" aria-label="加入方式">
                <button
                  type="button"
                  aria-pressed={draft.kind === 'game'}
                  onClick={() =>
                    setDraft({ ...draft, kind: 'game', chosen: draft.chosen.slice(0, 1) })
                  }
                >
                  <GameController weight="fill" aria-hidden />
                  指定遊戲
                  <small>選 1 份配置</small>
                </button>
                <button
                  type="button"
                  aria-pressed={draft.kind === 'choice'}
                  onClick={() => setDraft({ ...draft, kind: 'choice' })}
                >
                  <HandPointing weight="fill" aria-hidden />
                  讓學生選擇
                  <small>至少 2 個選項</small>
                </button>
              </div>
            </>
          )}
          {mode.status === 'replacing' && <h3>更換「{titleOf(subject!)}」的配置</h3>}
          {mode.status === 'adjusting' && (
            <>
              <h3>調整「{titleOf(subject!)}」的遊戲</h3>
              {subject!.options!.some((each) => ![...kept.values()].includes(each.id)) && (
                <div>
                  <small>這些選項不能用勾選調整，要移除請到「題目與文字」：</small>
                  <ul>
                    {subject!
                      .options!.filter((each) => ![...kept.values()].includes(each.id))
                      .map((each) => (
                        <li key={each.id}>
                          {each.label} → {leadsTo(subject!.id, each.id)}
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </>
          )}

          {mode.status !== 'wording' && (
            <Picker
              configurations={configurations}
              many={
                mode.status === 'adjusting' || (mode.status === 'adding' && draft.kind === 'choice')
              }
              chosen={draft.chosen}
              onChoose={(chosen) => setDraft({ ...draft, chosen })}
              manage={`/students/${studentId}/configurations`}
            />
          )}

          {mode.status === 'adding' && draft.kind === 'choice' && (
            <details className="flow-texts">
              <summary>題目與文字</summary>
              <label>
                題目（學生會看到，可以留空）
                <input
                  value={draft.prompt}
                  maxLength={200}
                  onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
                />
              </label>
              {draft.chosen.map((id) => (
                <label key={id}>
                  「{names.get(id)}」給學生看的文字
                  <input
                    value={draft.labels[id] ?? names.get(id) ?? ''}
                    maxLength={50}
                    onChange={(event) =>
                      setDraft({ ...draft, labels: { ...draft.labels, [id]: event.target.value } })
                    }
                  />
                </label>
              ))}
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.end !== null}
                  onChange={(event) =>
                    setDraft({ ...draft, end: event.target.checked ? STOP : null })
                  }
                />
                加一個讓學生結束的選項
              </label>
              {draft.end !== null && (
                <label>
                  結束選項給學生看的文字
                  <input
                    value={draft.end}
                    maxLength={50}
                    onChange={(event) => setDraft({ ...draft, end: event.target.value })}
                  />
                </label>
              )}
            </details>
          )}

          {into && (
            <label>
              這個選項給學生看的文字
              <input
                value={relabel ?? into.option.label}
                maxLength={50}
                onChange={(event) => setRelabel(event.target.value)}
              />
            </label>
          )}

          {mode.status === 'wording' && (
            <>
              <h3>題目與文字</h3>
              <label>
                題目（學生會看到，可以留空）
                <input
                  value={texts.prompt}
                  maxLength={200}
                  onChange={(event) => setTextsDraft({ ...texts, prompt: event.target.value })}
                />
              </label>
              {wording.map((option, index) => (
                <div key={option.id} className="flow-option-row">
                  <label>
                    選項 {index + 1}（{leadsTo(subject!.id, option.id)}）
                    <input
                      value={texts.labels[option.id] ?? option.label}
                      maxLength={50}
                      onChange={(event) =>
                        setTextsDraft({
                          ...texts,
                          labels: { ...texts.labels, [option.id]: event.target.value },
                        })
                      }
                    />
                  </label>
                  <div className="row wrap">
                    <button
                      type="button"
                      aria-label={`選項 ${index + 1} 往前`}
                      disabled={index === 0}
                      onClick={() => moveRow(option.id, -1)}
                    >
                      往前
                    </button>
                    <button
                      type="button"
                      aria-label={`選項 ${index + 1} 往後`}
                      disabled={index === wording.length - 1}
                      onClick={() => moveRow(option.id, 1)}
                    >
                      往後
                    </button>
                    {![...kept.values()].includes(option.id) && (
                      <button
                        type="button"
                        className="danger"
                        aria-label={`移除選項 ${index + 1}`}
                        onClick={() => askRemoveOption(subject!.id, option.id)}
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {repeated && <p className="flow-warning">有選項的文字相同，學生可能分不清楚。</p>}
              <button
                type="button"
                disabled={flow.nodes.length >= MAX_NODES}
                onClick={() =>
                  commit(addOption(flow, subject!.id, { label: STOP }, () => crypto.randomUUID()))
                }
              >
                <Plus weight="fill" aria-hidden />
                加一個讓學生結束的選項
              </button>
              <p>
                <small>加入或移除選項會馬上生效，不等「套用變更」；要收回請按「復原」。</small>
              </p>
              {flow.nodes.length >= MAX_NODES && (
                <p>
                  <small>
                    已經有 {flow.nodes.length} 個節點，到上限 {MAX_NODES} 個了，不能再加選項。
                  </small>
                </p>
              )}
            </>
          )}

          {over && (
            <p role="alert">
              目前有 {flow.nodes.length} 個節點，加入後會是 {preview.nodes.length} 個，超過上限{' '}
              {MAX_NODES} 個。請少選幾個，或先移除一些活動。
            </p>
          )}
          {copied && !over && (
            <p>
              <small>
                原本接在後面的 {copied.games} 個遊戲
                {copied.choices
                  ? `、${copied.choices} 個選擇`
                  : ''}會複製到每一條遊戲分支，共增加 {preview!.nodes.length - flow.nodes.length}{' '}
                個節點。
              </small>
            </p>
          )}

          {mode.status === 'adding' ? (
            <button className="primary" type="button" disabled={!preview || over} onClick={apply}>
              <Plus weight="fill" aria-hidden />
              加入流程
            </button>
          ) : (
            <div className="row wrap">
              <button
                className="primary"
                type="button"
                disabled={!preview || over}
                onClick={mode.status === 'adjusting' ? applyAdjustment : apply}
              >
                套用變更
              </button>
              <button type="button" onClick={finish}>
                取消
              </button>
            </div>
          )}
        </section>

        <section className="flow-main" aria-label="流程圖">
          <div className="row wrap flow-tools">
            <strong>流程圖</strong>
            <span className="flow-count">
              {flow.nodes.length} / {MAX_NODES}
            </span>
            <button
              type="button"
              disabled={history.past.length === 0}
              onClick={() => setHistory(undone)}
            >
              <ArrowCounterClockwise weight="fill" aria-hidden />
              復原
            </button>
            <button
              type="button"
              disabled={history.future.length === 0}
              onClick={() => setHistory(redone)}
            >
              <ArrowClockwise weight="fill" aria-hidden />
              重做
            </button>
            <button type="button" aria-pressed={outline} onClick={() => setOutline(!outline)}>
              <ListDashes weight="fill" aria-hidden />
              大綱排列
            </button>
            <button type="button" aria-pressed={wide} onClick={() => setWide(!wide)}>
              <ArrowsOut weight="fill" aria-hidden />
              放大
            </button>
            <button
              type="button"
              disabled={!targetOf(flow, { source: startOf(flow) })}
              onClick={() => commit({ nodes: [nodeOf(flow, startOf(flow))!], edges: [] })}
            >
              從頭建立
            </button>
          </div>
          <div className="flow-canvas">
            <Canvas
              value={{
                locked,
                open: (id) => setOpen({ kind: 'node', id }),
                place: (source) => {
                  dispatch({ type: 'placed', at: { source } })
                  toPicker()
                },
              }}
            >
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_TYPES}
                nodesDraggable={false}
                nodesConnectable={false}
                nodesFocusable={false}
                edgesFocusable={false}
                elementsSelectable={false}
                deleteKeyCode={null}
                minZoom={0.2}
                fitView
                fitViewOptions={{ maxZoom: 1 }}
              >
                <Background />
                <Controls position="bottom-left" showInteractive={false} />
              </ReactFlow>
            </Canvas>
          </div>
        </section>
      </div>

      {opened?.type === 'game' && (
        <Dialog title={titleOf(opened)} onClose={() => setOpen(null)}>
          <div className="flow-actions">
            <button
              type="button"
              onClick={() => {
                dispatch({ type: 'placed', at: { source: opened.id } })
                setOpen(null)
                toPicker()
              }}
            >
              在這之後加入
            </button>
            <button
              type="button"
              onClick={() => {
                dispatch({ type: 'replace', game: opened.id })
                setDraft({ ...BLANK, chosen: [opened.configuration_id!] })
                setRelabel(null)
                setOpen(null)
                toPicker()
              }}
            >
              更換配置
            </button>
            <div className="row">
              <button
                type="button"
                disabled={!canMove(flow, opened.id, 'up')}
                onClick={() => commit(move(flow, opened.id, 'up'))}
              >
                往前移
              </button>
              <button
                type="button"
                disabled={!canMove(flow, opened.id, 'down')}
                onClick={() => commit(move(flow, opened.id, 'down'))}
              >
                往後移
              </button>
            </div>
            {openedInto && (
              <p>
                <small>
                  這是選項「{openedInto.option.label}
                  」的第一個遊戲，位置固定；要換遊戲請用「更換配置」。
                </small>
              </p>
            )}
            <button
              type="button"
              className="danger"
              onClick={() => {
                setOpen(null)
                if (openedInto) askRemoveOption(openedInto.choice, openedInto.option.id)
                else commit(removeGame(flow, opened.id))
              }}
            >
              {openedInto ? '移除此分支' : '移除這個遊戲'}
            </button>
          </div>
        </Dialog>
      )}

      {opened?.type === 'choice' && (
        <Dialog title={titleOf(opened)} onClose={() => setOpen(null)}>
          <div className="flow-actions">
            <button
              type="button"
              onClick={() => {
                dispatch({ type: 'adjust', choice: opened.id })
                setDraft({
                  ...BLANK,
                  kind: 'choice',
                  chosen: [...representable(flow, opened.id).keys()],
                })
                setOpen(null)
                toPicker()
              }}
            >
              調整遊戲配置
            </button>
            <button
              type="button"
              onClick={() => {
                dispatch({ type: 'word', choice: opened.id })
                setTextsDraft({ prompt: opened.prompt ?? '', labels: {}, order: [] })
                setOpen(null)
                toPicker()
              }}
            >
              題目與文字
            </button>
            <button
              type="button"
              disabled={openSlots(flow, opened.id).length === 0}
              onClick={() => {
                dispatch({ type: 'placed', at: { all: opened.id } })
                setOpen(null)
                toPicker()
              }}
            >
              接續所有分支（{openSlots(flow, opened.id).length} 條）
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => setOpen({ kind: 'removing', choice: opened.id })}
            >
              移除這個選擇
            </button>
          </div>
        </Dialog>
      )}

      {removing && (
        <Dialog title="移除這個選擇？" onClose={() => setOpen(null)}>
          <p>
            這個選擇有 {under(flow, removing.id).branches} 條分支，裡面共有{' '}
            {under(flow, removing.id).games} 個遊戲、{under(flow, removing.id).choices - 1}{' '}
            個選擇。遊戲配置本身會保留。
          </p>
          <div className="flow-actions">
            {removing.options!.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => {
                  commit(removeChoice(flow, removing.id, option.id))
                  setOpen(null)
                }}
              >
                只保留「{option.label}」這條分支
              </button>
            ))}
            <button
              type="button"
              className="danger"
              onClick={() => {
                commit(removeChoice(flow, removing.id))
                setOpen(null)
              }}
            >
              移除所有分支
            </button>
            <button type="button" onClick={() => setOpen(null)}>
              取消
            </button>
          </div>
        </Dialog>
      )}

      {open?.kind === 'place' && (
        <Dialog title="選擇加入位置" onClose={() => setOpen(null)}>
          <div className="flow-actions">
            {subtree(flow, startOf(flow)).flatMap((id) => {
              const node = nodeOf(flow, id)!
              const branches = node.type === 'choice' ? openSlots(flow, id).length : 0
              if (node.type === 'end' || (node.type === 'choice' && branches === 0)) return []
              const place: Place = node.type === 'choice' ? { all: id } : { source: id }
              const following = node.type === 'choice' ? undefined : targetOf(flow, { source: id })
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={JSON.stringify(place) === JSON.stringify(at)}
                  onClick={() => {
                    dispatch({ type: 'placed', at: place })
                    setOpen(null)
                  }}
                >
                  {placeName(place)}
                  <small>
                    {node.type === 'choice'
                      ? `${branches} 條分支各加一個`
                      : !following || nodeOf(flow, following)!.type === 'end'
                        ? '接在最後'
                        : `插在「${titleOf(nodeOf(flow, following)!)}」之前`}
                  </small>
                </button>
              )
            })}
          </div>
        </Dialog>
      )}

      {open?.kind === 'menu' && (
        <Dialog title="流程管理" onClose={() => setOpen(null)}>
          <div className="flow-actions">
            <button
              type="button"
              disabled={revision === null}
              onClick={() => {
                setCopying(true)
                setOpen(null)
              }}
            >
              整套複製給其他學生
            </button>
            <button
              type="button"
              disabled={!dirty}
              onClick={() =>
                setOpen({
                  kind: 'confirm',
                  title: '重新載入已儲存版本？',
                  lines: ['還沒儲存的變更會全部放棄，也不能再復原。'],
                  action: '重新載入',
                  run: () => {
                    setHistory(started(saved))
                    finish()
                  },
                })
              }
            >
              重新載入已儲存版本
            </button>
            <button
              type="button"
              className="danger"
              disabled={revision === null || busy}
              onClick={() =>
                setOpen({
                  kind: 'confirm',
                  title: '刪除整份遊戲流程？',
                  lines: ['已儲存的流程會刪除，不能復原。遊戲配置不會被刪除。'],
                  action: '刪除整份流程',
                  run: removeFlow,
                })
              }
            >
              刪除整份流程
            </button>
          </div>
        </Dialog>
      )}

      {open?.kind === 'confirm' && (
        <Dialog title={open.title} onClose={() => setOpen(null)}>
          {open.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          <div className="row wrap">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setOpen(null)
                open.run()
              }}
            >
              {open.action}
            </button>
            <button type="button" onClick={() => setOpen(null)}>
              取消
            </button>
          </div>
        </Dialog>
      )}

      {open?.kind === 'unapplied' && (
        <Dialog
          title={locked ? '左邊的變更還沒套用' : '左邊挑選的內容還沒加入流程'}
          onClose={() => setOpen(null)}
        >
          <p>
            {locked
              ? '現在儲存只會存已經在流程裡的內容。要連這些變更一起存，請先按「套用變更」。'
              : '要一起加入再儲存，還是只儲存已經在流程裡的內容？'}
          </p>
          <div className="flow-actions">
            {!locked && (
              <button
                type="button"
                className="primary"
                disabled={over}
                onClick={() => {
                  setOpen(null)
                  const next = apply()
                  run(() => put(next, revision))
                }}
              >
                加入並儲存
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setOpen(null)
                run(() => put(flow, revision))
              }}
            >
              {locked ? '只儲存已套用的' : '只儲存已加入的'}
            </button>
            <button type="button" onClick={() => setOpen(null)}>
              取消
            </button>
          </div>
        </Dialog>
      )}

      {conflict && (
        <Modal role="alertdialog" labelledBy="conflict-title">
          <div className="card">
            <h3 id="conflict-title">這份流程已經在別處被修改</h3>
            <p>你看到的不是最新版。要保留哪一個版本？</p>
            <div className="row wrap">
              <button
                className="primary"
                type="button"
                disabled={busy}
                onClick={() => run(async () => put(flow, (await latest())?.revision ?? null))}
              >
                以我的版本覆蓋
              </button>
              <button type="button" disabled={busy} onClick={() => run(reload)}>
                放棄並載入最新版
              </button>
            </div>
          </div>
        </Modal>
      )}
    </main>
  )
}
