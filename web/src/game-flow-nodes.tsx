import { FlagCheckered, HandPointing, Play, Plus } from '@phosphor-icons/react'
import { Handle, Position } from '@xyflow/react'
import type { Node, NodeProps } from '@xyflow/react'
import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { GAME_ICONS, GAME_NAMES } from './games.ts'

// What the page works out for each node before it is drawn.
export type Shown = {
  title: string
  game?: string
  // The text of the option that leads here.
  label?: string
  // Part of what the picker would add, not of the flow yet.
  preview: boolean
  broken: boolean
  // For an end that follows a game: that game, and whether the next activity goes here.
  after?: { id: string; title: string; here: boolean }
}
export type ShownNode = Node<Shown>

export const Canvas = createContext<{
  locked: boolean
  open: (id: string) => void
  place: (source: string) => void
}>({ locked: true, open: () => {}, place: () => {} })

// Every node is a box of the same width, so that the layout can centre them. The two
// extra handles are for the outline, where a branch leaves the side of its choice.
function Slot(props: { data: Shown; children: ReactNode }) {
  return (
    <div className={props.data.preview ? 'flow-slot preview' : 'flow-slot'}>
      <Handle type="target" position={Position.Top} id="top" isConnectable={false} />
      <Handle type="target" position={Position.Left} id="side" isConnectable={false} />
      {props.data.label && <span className="flow-label">{props.data.label}</span>}
      {props.children}
      <Handle type="source" position={Position.Bottom} id="down" isConnectable={false} />
      <Handle
        type="source"
        position={Position.Bottom}
        id="rail"
        className="rail"
        isConnectable={false}
      />
    </div>
  )
}

function StartNode({ data }: NodeProps<ShownNode>) {
  return (
    <Slot data={data}>
      <div className="flow-node start">
        <Play weight="fill" aria-hidden />
        開始
      </div>
    </Slot>
  )
}

function GameNode({ id, data }: NodeProps<ShownNode>) {
  const { locked, open } = useContext(Canvas)
  const Icon = data.game ? GAME_ICONS[data.game] : null
  return (
    <Slot data={data}>
      <button
        type="button"
        className={data.broken ? 'flow-node game broken' : 'flow-node game'}
        data-game={data.game}
        aria-label={`編輯遊戲「${data.title}」`}
        disabled={locked || data.preview}
        onClick={() => open(id)}
      >
        {Icon && <Icon weight="fill" aria-hidden />}
        <span>
          <strong>{data.title}</strong>
          {data.game && <small>{GAME_NAMES[data.game]}</small>}
        </span>
      </button>
    </Slot>
  )
}

function ChoiceNode({ id, data }: NodeProps<ShownNode>) {
  const { locked, open } = useContext(Canvas)
  return (
    <Slot data={data}>
      <button
        type="button"
        className={data.broken ? 'flow-node choice broken' : 'flow-node choice'}
        aria-label={`編輯選擇「${data.title}」`}
        disabled={locked || data.preview}
        onClick={() => open(id)}
      >
        <HandPointing weight="fill" aria-hidden />
        <span>
          <small>讓學生選擇</small>
          <strong>{data.title}</strong>
        </span>
      </button>
    </Slot>
  )
}

function EndNode({ data }: NodeProps<ShownNode>) {
  const { locked, place } = useContext(Canvas)
  return (
    <Slot data={data}>
      <div className="flow-ending">
        <div className={data.broken ? 'flow-node end broken' : 'flow-node end'}>
          <FlagCheckered weight="fill" aria-hidden />
          結束
        </div>
        {data.after && !data.preview && (
          <button
            type="button"
            className="flow-continue"
            aria-label={`接在「${data.after.title}」後`}
            aria-pressed={data.after.here}
            disabled={locked}
            onClick={() => place(data.after!.id)}
          >
            <Plus weight="fill" aria-hidden />
            接續
          </button>
        )}
      </div>
    </Slot>
  )
}

export const NODE_TYPES = { start: StartNode, game: GameNode, choice: ChoiceNode, end: EndNode }
