import { useEffect, useId, useState } from 'react'
import { api } from './api.ts'
import { Menu } from './menu.tsx'

export const AREAS: { id: string; name: string; slots: number; tag?: string }[] = [
  { id: 'shelf', name: '普通貨架', slots: 21 },
  { id: 'vegetable_fridge', name: '蔬菜冷藏櫃', slots: 4, tag: '蔬菜類' },
  { id: 'fruit_stand', name: '水果陳列台', slots: 8, tag: '水果類' },
  { id: 'meat_fridge', name: '肉類冷藏櫃', slots: 4, tag: '肉類' },
  { id: 'milk_fridge', name: '牛奶冷藏櫃', slots: 2, tag: '牛奶類' },
]
export const MAX_ORDER = 20
export const MAX_PRICE = 10000
export const MAX_CONDITIONS = 10
export const MAX_VALUE = 100000

// The name on the button, and what the mode asks of the student.
const MODES = {
  order_list: ['照清單買', '依序買完購物清單'],
  budget: ['自由購買', '結帳時滿足條件'],
  order_list_budget: ['清單加條件', '先買完清單，再滿足條件'],
}
const TYPES = {
  category_subtotal: '某個分類的總額',
  total_amount: '購物車總額',
}
// The sign on the button, and what a screen reader calls it.
const OPERATORS = { eq: ['=', '等於'], gte: ['≥', '至少'], lte: ['≤', '至多'] }

type Mode = keyof typeof MODES
type Condition = {
  key: number
  type: keyof typeof TYPES
  operator: keyof typeof OPERATORS
  value: string
  tag: string
}
export type MarketDraft = {
  mode: Mode
  slots: Record<string, number>
  prices: Record<number, string>
  order: number[]
  conditions: Condition[]
}
export type MarketSettings = {
  mode: Mode
  slots: { slot_id: string; material_id: number }[]
  prices: { material_id: number; price: number }[]
  order_list: number[]
  conditions: {
    type: keyof typeof TYPES
    operator: keyof typeof OPERATORS
    value: number
    tag_id: number | null
  }[]
}
type Tag = { id: number; name: string }

let nextKey = 0
const newCondition = (): Condition => ({
  key: nextKey++,
  type: 'total_amount',
  operator: 'lte',
  value: '',
  tag: '',
})

export const newMarket = (): MarketDraft => ({
  mode: 'order_list',
  slots: {},
  prices: {},
  order: [],
  conditions: [],
})

export const marketFrom = (settings: MarketSettings): MarketDraft => ({
  mode: settings.mode,
  slots: Object.fromEntries(settings.slots.map((slot) => [slot.slot_id, slot.material_id])),
  prices: Object.fromEntries(
    settings.prices.map((price) => [price.material_id, String(price.price)]),
  ),
  order: settings.order_list,
  conditions: settings.conditions.map((condition) => ({
    key: nextKey++,
    type: condition.type,
    operator: condition.operator,
    value: String(condition.value),
    tag: condition.tag_id === null ? '' : String(condition.tag_id),
  })),
})

const slotIds = AREAS.flatMap((area) =>
  Array.from({ length: area.slots }, (_, index) => `${area.id}-${index + 1}`),
)

const products = (market: MarketDraft) => [
  ...new Set(slotIds.flatMap((id) => (market.slots[id] ? [market.slots[id]] : []))),
]

const ordered = (market: MarketDraft) => market.mode !== 'budget'
const budgeted = (market: MarketDraft) => market.mode !== 'order_list'

export const marketSettings = (market: MarketDraft): MarketSettings => ({
  mode: market.mode,
  slots: slotIds
    .filter((id) => market.slots[id])
    .map((id) => ({ slot_id: id, material_id: market.slots[id] })),
  prices: budgeted(market)
    ? products(market).map((id) => ({ material_id: id, price: Number(market.prices[id]) }))
    : [],
  order_list: ordered(market) ? market.order : [],
  conditions: budgeted(market)
    ? market.conditions.map((condition) => ({
        type: condition.type,
        operator: condition.operator,
        value: Number(condition.value),
        tag_id: condition.type.startsWith('category') ? Number(condition.tag) : null,
      }))
    : [],
})

export function marketProblem(market: MarketDraft) {
  if (products(market).length === 0) return '超市裡至少要放一個商品'
  if (ordered(market) && market.order.length === 0) return '購物清單至少要有一項'
  if (ordered(market) && market.order.length > MAX_ORDER) return `購物清單最多 ${MAX_ORDER} 項`
  if (budgeted(market) && market.conditions.length === 0) return '至少要有一個條件'
  const unpicked = budgeted(market)
    ? market.conditions.findIndex((each) => each.type.startsWith('category') && each.tag === '')
    : -1
  if (unpicked !== -1) return `第 ${unpicked + 1} 個條件還沒選分類`
  return null
}

export const placed = (market: MarketDraft, slotId: string, material: number): MarketDraft => ({
  ...market,
  slots: { ...market.slots, [slotId]: material },
})

function unshelved(market: MarketDraft, slotId: string): MarketDraft {
  const { [slotId]: gone, ...slots } = market.slots
  const next = { ...market, slots }
  if (products(next).includes(gone)) return next
  return { ...next, order: market.order.filter((id) => id !== gone) }
}

const Thumbnail = ({ id }: { id: number }) => <img src={`/api/materials/${id}/thumbnail`} alt="" />

export function MarketFields(props: {
  market: MarketDraft
  onChange: (market: MarketDraft) => void
  onOpen: (slotId: string, tagName?: string) => void
}) {
  const { market, onChange } = props
  const [tags, setTags] = useState<Tag[] | null>([])
  const modeHint = useId()
  useEffect(() => {
    api<{ items: Tag[] }>('/api/tags').then(
      (result) => setTags(result.items),
      () => setTags(null),
    )
  }, [])

  const onSale = products(market)
  const change = (index: number, changed: Partial<Condition>) =>
    onChange({
      ...market,
      conditions: market.conditions.map((old, at) => (at === index ? { ...old, ...changed } : old)),
    })

  return (
    <>
      <fieldset aria-describedby={modeHint}>
        <legend>遊戲模式</legend>
        <div className="segmented">
          {Object.entries(MODES).map(([mode, [name]]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={market.mode === mode}
              onClick={() => onChange({ ...market, mode: mode as Mode })}
            >
              {name}
            </button>
          ))}
        </div>
        <p id={modeHint}>{MODES[market.mode][1]}</p>
      </fieldset>

      {AREAS.map((area) => (
        <fieldset key={area.id}>
          <legend>{area.name}</legend>
          <div className="row wrap">
            {Array.from({ length: area.slots }, (_, index) => {
              const slotId = `${area.id}-${index + 1}`
              const label = `${area.name}第 ${index + 1} 格`
              const material = market.slots[slotId]
              return material ? (
                <button
                  key={slotId}
                  type="button"
                  className="slot"
                  aria-label={`清空${label}（素材 ${material}）`}
                  title="按一下清空"
                  onClick={() => onChange(unshelved(market, slotId))}
                >
                  <Thumbnail id={material} />
                </button>
              ) : (
                <button
                  key={slotId}
                  type="button"
                  className="slot"
                  aria-label={`${label}：空的`}
                  onClick={() => props.onOpen(slotId, area.tag)}
                >
                  放商品
                </button>
              )
            })}
          </div>
        </fieldset>
      ))}

      {budgeted(market) && (
        <fieldset>
          <legend>商品價格（新臺幣）</legend>
          {onSale.length === 0 && <p>先在上面的陳列區放商品。</p>}
          <div className="row wrap">
            {onSale.map((id) => (
              <div key={id} className="shelf">
                <Thumbnail id={id} />
                <label>
                  價格
                  <input
                    aria-label={`素材 ${id} 的價格`}
                    type="number"
                    min="0"
                    max={MAX_PRICE}
                    step="1"
                    value={market.prices[id] ?? ''}
                    onChange={(event) =>
                      onChange({
                        ...market,
                        prices: { ...market.prices, [id]: event.target.value },
                      })
                    }
                    required
                  />
                </label>
              </div>
            ))}
          </div>
        </fieldset>
      )}

      {ordered(market) && (
        <fieldset>
          <legend>購物清單</legend>
          <ol className="row wrap plain">
            {market.order.map((id, index) => (
              <li key={index}>
                <button
                  type="button"
                  className="slot small"
                  aria-label={`從購物清單移除第 ${index + 1} 項（素材 ${id}）`}
                  title="按一下移除"
                  onClick={() =>
                    onChange({ ...market, order: market.order.filter((_, at) => at !== index) })
                  }
                >
                  <Thumbnail id={id} />
                </button>
              </li>
            ))}
          </ol>
          <p>
            <small>
              {onSale.length === 0
                ? '先在上面的陳列區放商品。'
                : `按商品加到清單最後面，最多 ${MAX_ORDER} 項：`}
            </small>
          </p>
          <div className="row wrap">
            {onSale.map((id) => (
              <button
                key={id}
                type="button"
                className="slot small"
                aria-label={`把素材 ${id} 加入購物清單`}
                disabled={market.order.length >= MAX_ORDER}
                onClick={() => onChange({ ...market, order: [...market.order, id] })}
              >
                <Thumbnail id={id} />
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {budgeted(market) && (
        <fieldset>
          <legend>結帳條件（{market.conditions.length} 個，全部都要滿足）</legend>
          {tags === null && <p role="alert">分類載入失敗，請重新整理頁面後再試</p>}
          <ol className="plain questions">
            {market.conditions.map((condition, index) => (
              <li key={condition.key} className="row wrap">
                <div className="segmented" role="group" aria-label={`第 ${index + 1} 個條件的對象`}>
                  {Object.entries(TYPES).map(([type, label]) => (
                    <button
                      key={type}
                      type="button"
                      aria-pressed={condition.type === type}
                      onClick={() => change(index, { type: type as Condition['type'] })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {condition.type.startsWith('category') && (
                  <Menu
                    label={`第 ${index + 1} 個條件的分類`}
                    value={condition.tag}
                    options={[
                      { value: '', label: '選擇分類' },
                      ...(tags ?? []).map((tag) => ({ value: String(tag.id), label: tag.name })),
                    ]}
                    onChange={(tag) => change(index, { tag })}
                  />
                )}
                <div className="segmented" role="group" aria-label={`第 ${index + 1} 個條件的比較`}>
                  {Object.entries(OPERATORS).map(([operator, [sign, name]]) => (
                    <button
                      key={operator}
                      type="button"
                      aria-label={name}
                      aria-pressed={condition.operator === operator}
                      onClick={() => change(index, { operator: operator as Condition['operator'] })}
                    >
                      {sign}
                    </button>
                  ))}
                </div>
                <input
                  aria-label={`第 ${index + 1} 個條件的數值`}
                  type="number"
                  min="0"
                  max={MAX_VALUE}
                  step="1"
                  value={condition.value}
                  onChange={(event) => change(index, { value: event.target.value })}
                  required
                />
                <button
                  className="danger"
                  type="button"
                  aria-label={`刪除第 ${index + 1} 個條件`}
                  onClick={() =>
                    onChange({
                      ...market,
                      conditions: market.conditions.filter((_, at) => at !== index),
                    })
                  }
                >
                  刪除條件
                </button>
              </li>
            ))}
          </ol>
          <button
            type="button"
            disabled={market.conditions.length >= MAX_CONDITIONS}
            onClick={() =>
              onChange({ ...market, conditions: [...market.conditions, newCondition()] })
            }
          >
            新增條件
          </button>
        </fieldset>
      )}
    </>
  )
}
