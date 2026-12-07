import { Broom, Cards, PersonSimpleRun, ShoppingCart, SoccerBall } from '@phosphor-icons/react'

export const GAME_NAMES: Record<string, string> = {
  memory_match: '記憶配對',
  decision_parkour: '決策跑酷',
  sort_arena: '分類競技場',
  pair_vacuum: '配對吸塵',
  market_shopping: '超市購物',
}

// The five games in the order they are offered, each with its icon and what it is.
export const GAME_CARDS = [
  { type: 'memory_match', Icon: Cards, hint: '記住位置，翻出相同的一對' },
  { type: 'decision_parkour', Icon: PersonSimpleRun, hint: '邊跑邊選左、中、右跑道' },
  { type: 'sort_arena', Icon: SoccerBall, hint: '把物品踢進正確的球門' },
  { type: 'pair_vacuum', Icon: Broom, hint: '用吸塵器吸起成對的物品' },
  { type: 'market_shopping', Icon: ShoppingCart, hint: '依清單和預算採買' },
]

export const GAME_ICONS = Object.fromEntries(GAME_CARDS.map(({ type, Icon }) => [type, Icon]))
