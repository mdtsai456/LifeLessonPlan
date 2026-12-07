import {
  addEdge,
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react'
import type { Connection, Edge, Node, NodeProps } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { CursorClick } from '@phosphor-icons/react'
import { createContext, useContext, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { api, ApiError } from './api.ts'
import { CopyPanel } from './copy.tsx'
import type { CopyTarget } from './copy.tsx'

type Option = { id: string; label: string }
type NodeData = { configuration_id?: number | null; prompt?: string; options?: Option[] }
type FlowNode = Node<NodeData>
type ApiNode = {
  id: string
  type: string
  position: { x: number; y: number }
  configuration_id?: number
  prompt?: string
  options?: Option[]
}
type ApiEdge = { source: string; target: string; option_id?: string }
type ApiFlow = { revision: number; nodes: ApiNode[]; edges: ApiEdge[] }
type Summary = { id: number; name: string; game_type?: string }
type Detail = { code: string; message: string; node_id?: string }

const TYPE_NAMES: Record<string, string> = {
  start: '開始',
  game: '遊戲',
  choice: '選擇',
  end: '結束',
}

const Editor = createContext<{ configurations: Summary[]; broken: Set<string> }>({
  configurations: [],
  broken: new Set(),
})

function messageOf(error: unknown) {
  return error instanceof ApiError ? error.message : '連線失敗，請再試一次'
}

function Box(props: NodeProps<FlowNode> & { children?: React.ReactNode; game?: string }) {
  const { broken } = useContext(Editor)
  const classes = ['flow-node', props.type, broken.has(props.id) ? 'broken' : '']
  return (
    <div className={classes.join(' ')} data-game={props.game}>
      {props.type !== 'start' && <Handle type="target" position={Position.Top} />}
      <strong>{TYPE_NAMES[props.type]}</strong>
      {props.children}
      {(props.type === 'start' || props.type === 'game') && (
        <Handle type="source" position={Position.Bottom} />
      )}
    </div>
  )
}

function GameBox(props: NodeProps<FlowNode>) {
  const { configurations } = useContext(Editor)
  const chosen = configurations.find((item) => item.id === props.data.configuration_id)
  return (
    // A game node takes the colour of the game its configuration is for.
    <Box {...props} game={chosen?.game_type}>
      <div>{chosen ? chosen.name : '尚未選擇配置'}</div>
    </Box>
  )
}

function ChoiceBox(props: NodeProps<FlowNode>) {
  return (
    <Box {...props}>
      {props.data.prompt && <div>{props.data.prompt}</div>}
      <div className="flow-options">
        {props.data.options!.map((option) => (
          <span key={option.id} className="flow-option">
            {option.label || '（未命名）'}
            <Handle type="source" position={Position.Bottom} id={option.id} />
          </span>
        ))}
      </div>
    </Box>
  )
}

const NODE_TYPES = { start: Box, game: GameBox, choice: ChoiceBox, end: Box }

/** A new connection replaces whatever already left the same handle: one way out per handle. */
export function connected(edges: Edge[], connection: Connection): Edge[] {
  const others = edges.filter(
    (edge) =>
      edge.source !== connection.source ||
      (edge.sourceHandle ?? null) !== (connection.sourceHandle ?? null),
  )
  return addEdge(connection, others)
}

const START: FlowNode = {
  id: 'start',
  type: 'start',
  position: { x: 200, y: 20 },
  data: {},
  deletable: false,
}

function fromApi(flow: ApiFlow): { nodes: FlowNode[]; edges: Edge[] } {
  return {
    nodes: flow.nodes.map(({ id, type, position, ...data }) => ({
      id,
      type,
      position,
      data,
      deletable: type !== 'start',
    })),
    edges: flow.edges.map((edge) => ({
      id: `${edge.source}/${edge.option_id ?? ''}`,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.option_id ?? null,
    })),
  }
}

function toApi(nodes: FlowNode[], edges: Edge[]) {
  return {
    nodes: nodes.map((node) => ({
      id: node.id,
      type: node.type,
      position: node.position,
      ...node.data,
    })),
    edges: edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle ? { option_id: edge.sourceHandle } : {}),
    })),
  }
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
  const [copying, setCopying] = useState(false)
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])
  const [revision, setRevision] = useState<number | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [problems, setProblems] = useState<Detail[]>([])
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  /** The saved flow, or null when the student has none. */
  async function latest(): Promise<ApiFlow | null> {
    try {
      return await api<ApiFlow>(path)
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'game_flow_not_found') return null
      throw caught
    }
  }

  function show(flow: ApiFlow | null) {
    const { nodes, edges } = flow ? fromApi(flow) : { nodes: [START], edges: [] }
    setNodes(nodes)
    setEdges(edges)
    setRevision(flow ? flow.revision : null)
    setProblems([])
  }

  useEffect(() => {
    Promise.all([
      api<{ items: Summary[] }>(`/api/students/${studentId}/configurations`),
      latest(),
      api<{ items: CopyTarget[] }>('/api/students'),
    ]).then(
      ([list, flow, studentList]) => {
        setConfigurations(list.items)
        setStudents(studentList.items)
        show(flow)
        setLoaded(true)
      },
      (caught) => setError(messageOf(caught)),
    )
    // Runs once per student; latest and show only use that student's path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId])

  // Keep the whole flow in view as nodes come and go.
  useEffect(() => {
    fitView({ maxZoom: 1 })
  }, [nodes.length, fitView])

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'revision_conflict') setConflict(true)
      else if (caught instanceof ApiError && caught.code === 'invalid_game_flow')
        setProblems(caught.details as Detail[])
      else setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  async function put(withRevision: number | null) {
    const saved = await api<ApiFlow>(path, {
      method: 'PUT',
      body: { revision: withRevision, ...toApi(nodes, edges) },
    })
    setRevision(saved.revision)
    setConflict(false)
    setProblems([])
    setNotice('已儲存')
  }

  function save() {
    const unset = nodes.filter((node) => node.type === 'game' && !node.data.configuration_id)
    if (unset.length > 0) {
      setNotice('')
      setProblems(
        unset.map((node) => ({
          code: 'no_configuration',
          message: '還沒選擇配置',
          node_id: node.id,
        })),
      )
      return
    }
    run(() => put(revision))
  }

  function removeFlow() {
    if (!window.confirm('確定刪除整份遊戲流程嗎？配置不會被刪除。')) return
    run(async () => {
      await api(path, { method: 'DELETE' })
      show(null)
      setNotice('已刪除流程')
    })
  }

  function add(type: 'game' | 'choice' | 'end') {
    const data: NodeData =
      type === 'game'
        ? { configuration_id: null }
        : type === 'choice'
          ? {
              prompt: '',
              options: [
                { id: crypto.randomUUID(), label: '選項一' },
                { id: crypto.randomUUID(), label: '選項二' },
              ],
            }
          : {}
    const node: FlowNode = {
      id: crypto.randomUUID(),
      type,
      // Below everything else, shifted sideways so that lines between nodes stay apart.
      position: {
        x: 200 + ((nodes.length % 3) - 1) * 180,
        y: Math.max(...nodes.map((old) => old.position.y)) + 120,
      },
      data,
      selected: true,
    }
    setNodes([...nodes.map((old) => ({ ...old, selected: false })), node])
  }

  const selected = nodes.find((node) => node.selected)

  function change(data: NodeData) {
    setNodes(
      nodes.map((node) =>
        node.id === selected!.id ? { ...node, data: { ...node.data, ...data } } : node,
      ),
    )
  }

  function removeSelected() {
    setNodes(nodes.filter((node) => node.id !== selected!.id))
    setEdges(edges.filter((edge) => edge.source !== selected!.id && edge.target !== selected!.id))
  }

  function removeOption(optionId: string) {
    change({ options: selected!.data.options!.filter((option) => option.id !== optionId) })
    setEdges(edges.filter((edge) => edge.sourceHandle !== optionId))
  }

  const describe = (nodeId?: string) => {
    const node = nodes.find((candidate) => candidate.id === nodeId)
    return node ? `${TYPE_NAMES[node.type!]}節點：` : ''
  }

  if (!loaded)
    return <main>{error ? <p role="alert">{error}</p> : <p className="loading">載入中…</p>}</main>

  return (
    <main className="flow-page">
      <p>
        <Link to="/">← 學生列表</Link>
      </p>
      <h2>遊戲流程</h2>
      <div className="row wrap">
        <button type="button" onClick={() => add('game')}>
          新增遊戲節點
        </button>
        <button type="button" onClick={() => add('choice')}>
          新增選擇節點
        </button>
        <button type="button" onClick={() => add('end')}>
          新增結束節點
        </button>
        <button className="primary" type="button" disabled={busy} onClick={save}>
          儲存
        </button>
        {revision !== null && (
          <button className="danger" type="button" disabled={busy} onClick={removeFlow}>
            刪除流程
          </button>
        )}
        {revision !== null && (
          <button type="button" onClick={() => setCopying(true)}>
            整套複製給其他學生
          </button>
        )}
      </div>
      {copying && (
        <CopyPanel
          title="把已儲存的流程連同用到的配置複製給"
          path={`${path}/copy`}
          students={students.filter((student) => student.id !== studentId)}
          onClose={() => setCopying(false)}
        />
      )}
      <p>
        <small>
          拖曳節點下緣的圓點到另一個節點即可連線，也可以先點一個圓點再點另一個。選取節點或連線後按
          Backspace 可刪除。
        </small>
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {problems.length > 0 && (
        <div role="alert">
          <p>流程還不能儲存：</p>
          <ul>
            {problems.map((problem, index) => (
              <li key={index}>
                {describe(problem.node_id)}
                {problem.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flow-editor">
        <div className="flow-canvas">
          <Editor
            value={{
              configurations,
              broken: new Set(problems.map((problem) => problem.node_id ?? '')),
            }}
          >
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={(connection) => setEdges((current) => connected(current, connection))}
              fitView
              fitViewOptions={{ maxZoom: 1 }}
            >
              <Background />
              <Controls />
            </ReactFlow>
          </Editor>
        </div>

        {selected && selected.type !== 'start' ? (
          <section className="panel" aria-label="節點屬性">
            <h3>{TYPE_NAMES[selected.type!]}節點</h3>
            {selected.type === 'game' && (
              <label>
                配置
                <select
                  value={selected.data.configuration_id ?? ''}
                  onChange={(event) =>
                    change({ configuration_id: Number(event.target.value) || null })
                  }
                >
                  <option value="">請選擇</option>
                  {configurations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {selected.type === 'choice' && (
              <>
                <label>
                  題目文字（選填）
                  <input
                    value={selected.data.prompt}
                    maxLength={200}
                    onChange={(event) => change({ prompt: event.target.value })}
                  />
                </label>
                {selected.data.options!.map((option, index) => (
                  <div key={option.id} className="row">
                    <input
                      aria-label={`選項 ${index + 1}`}
                      value={option.label}
                      maxLength={50}
                      onChange={(event) =>
                        change({
                          options: selected.data.options!.map((old) =>
                            old.id === option.id ? { ...old, label: event.target.value } : old,
                          ),
                        })
                      }
                    />
                    <button
                      className="danger"
                      type="button"
                      disabled={selected.data.options!.length <= 2}
                      onClick={() => removeOption(option.id)}
                    >
                      刪除選項
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    change({
                      options: [...selected.data.options!, { id: crypto.randomUUID(), label: '' }],
                    })
                  }
                >
                  新增選項
                </button>
              </>
            )}
            <button className="danger" type="button" onClick={removeSelected}>
              刪除這個節點
            </button>
          </section>
        ) : (
          <p className="empty">
            <CursorClick weight="fill" aria-hidden />
            選取一個節點來設定它
          </p>
        )}
      </div>

      {conflict && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="conflict-title"
          className="overlay"
        >
          <div className="card">
            <h3 id="conflict-title">這份流程已經在別處被修改</h3>
            <p>你看到的不是最新版。要保留哪一個版本？</p>
            <div className="row wrap">
              <button
                className="primary"
                type="button"
                disabled={busy}
                onClick={() => run(async () => put((await latest())?.revision ?? null))}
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
