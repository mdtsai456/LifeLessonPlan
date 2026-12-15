import { Broom, Cards, PersonSimpleRun, ShoppingCart, SoccerBall } from '@phosphor-icons/react'

export const GAME_NAMES: Record<string, string> = {
  memory_match: '記憶配對',
  decision_parkour: '決策跑酷',
  sort_arena: '分類競技場',
  pair_vacuum: '配對吸塵',
  market_shopping: '超市購物',
}

export const GAME_CARDS = [
  { type: 'memory_match', Icon: Cards },
  { type: 'decision_parkour', Icon: PersonSimpleRun },
  { type: 'sort_arena', Icon: SoccerBall },
  { type: 'pair_vacuum', Icon: Broom },
  { type: 'market_shopping', Icon: ShoppingCart },
]

export const GAME_ICONS = Object.fromEntries(GAME_CARDS.map(({ type, Icon }) => [type, Icon]))
