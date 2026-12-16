import { useState } from 'react'
import { Link } from 'react-router'
import { GAME_CARDS, GAME_ICONS, GAME_NAMES } from './games.ts'

export type Summary = {
  id: number
  name: string
  game_type: string
  needs_dialogue?: boolean
}

const RANK = new Map(GAME_CARDS.map(({ type }, index) => [type, index]))

// The student's configurations as cards: one to tick, or several. The search and the
// filter only hide cards; what is ticked stays ticked. One still missing dialogue cannot be
// ticked, but one already in the flow can be taken out.
export function Picker(props: {
  configurations: Summary[]
  many: boolean
  chosen: number[]
  onChoose: (chosen: number[]) => void
  manage: string
}) {
  const [query, setQuery] = useState('')
  const [game, setGame] = useState<string | null>(null)

  if (props.configurations.length === 0)
    return (
      <div className="empty">
        <p>這位學生還沒有遊戲配置</p>
        <Link to={props.manage}>先去建立遊戲配置</Link>
      </div>
    )

  const wanted = query.trim().toLowerCase()
  const shown = props.configurations
    .filter((item) => !game || item.game_type === game)
    .filter((item) => `${item.name}\n${GAME_NAMES[item.game_type]}`.toLowerCase().includes(wanted))
    .sort((a, b) => RANK.get(a.game_type)! - RANK.get(b.game_type)! || a.id - b.id)

  function toggle(id: number, checked: boolean) {
    if (!props.many) props.onChoose([id])
    else
      props.onChoose(checked ? [...props.chosen, id] : props.chosen.filter((each) => each !== id))
  }

  return (
    <>
      <input
        type="search"
        aria-label="搜尋遊戲或配置名稱"
        placeholder="搜尋遊戲或配置名稱"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="config-filter" role="group" aria-label="遊戲種類">
        <button type="button" aria-pressed={game === null} onClick={() => setGame(null)}>
          全部
        </button>
        {GAME_CARDS.map(({ type }) => (
          <button
            key={type}
            type="button"
            aria-pressed={game === type}
            onClick={() => setGame(type)}
          >
            {GAME_NAMES[type]}
          </button>
        ))}
      </div>
      <div className="config-cards" role={props.many ? 'group' : 'radiogroup'} aria-label="配置">
        {shown.map((item) => {
          const Icon = GAME_ICONS[item.game_type]
          return (
            <label key={item.id} className="config-card">
              <input
                type={props.many ? 'checkbox' : 'radio'}
                name="configuration"
                checked={props.chosen.includes(item.id)}
                disabled={item.needs_dialogue && !props.chosen.includes(item.id)}
                onChange={(event) => toggle(item.id, event.target.checked)}
              />
              <Icon weight="fill" aria-hidden />
              <span>
                <strong>{item.name}</strong>
                <small>{GAME_NAMES[item.game_type]}</small>
                {item.needs_dialogue && <small>缺對話，補齊後才能加入</small>}
              </span>
            </label>
          )
        })}
      </div>
      {shown.length === 0 && (
        <p className="config-none">找不到符合的配置，換個關鍵字或分類試試。</p>
      )}
      {props.many && props.chosen.length > 0 && (
        <p className="row config-count">
          已選 {props.chosen.length} 個
          <button type="button" className="danger" onClick={() => props.onChoose([])}>
            清除
          </button>
        </p>
      )}
    </>
  )
}
