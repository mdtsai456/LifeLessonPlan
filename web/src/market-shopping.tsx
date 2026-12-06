import { useEffect, useState } from 'react'
import { api } from './api.ts'

// The supermarket's fixed slots; the same table as api/config.toml.
const AREAS: { id: string; name: string; slots: number; tag?: string }[] = [
  { id: 'shelf', name: '普通貨架', slots: 21 },
  { id: 'vegetable_fridge', name: '蔬菜冷藏櫃', slots: 4, tag: '蔬菜類' },
  { id: 'fruit_stand', name: '水果陳列台', slots: 8, tag: '水果類' },
  { id: 'meat_fridge', name: '肉類冷藏櫃', slots: 4, tag: '肉類' },
  { id: 'milk_fridge', name: '牛奶冷藏櫃', slots: 2, tag: '牛奶類' },
]
const MAX_STOCK = 10
const MAX_PRICE = 10000
const MAX_CONDITIONS = 10
const MAX_VALUE = 100000

const MODES = {
  order_list: 'OrderList：依序買完購物清單',
  budget: 'BudgetMode：自由購買，結帳時滿足條件',
  order_list_budget: 'OrderList + BudgetMode：先買清單，再滿足條件',
}
const TYPES = {
  product_quantity: '某個商品的數量',
  category_quantity: '某個分類的數量',
  category_subtotal: '某個分類的總額',
  total_quantity: '購物車商品總數',
  total_amount: '購物車總額',
}
const OPERATORS = { eq: '=', gte: '≥', lte: '≤' }

type Mode = keyof typeof MODES
type Condition = {
  key: number
  type: keyof typeof TYPES
  operator: keyof typeof OPERATORS
  value: string
  material: number | null
  tag: string
}
/** The editor's working copy; inputs keep what was typed, as text. */
export type Market = {
  mode: Mode
  slots: Record<string, { material: number; stock: string }>
  prices: Record<number, string>
  order: number[]
  conditions: Condition[]
}
export type MarketSettings = {
  mode: Mode
  slots: { slot_id: string; material_id: number; stock: number }[]
  prices: { material_id: number; price: number }[]
  order_list: number[]
  conditions: {
    type: keyof typeof TYPES
    operator: keyof typeof OPERATORS
    value: number
    material_id: number | null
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
  material: null,
  tag: '',
})

export const newMarket = (): Market => ({
  mode: 'order_list',
  slots: {},
  prices: {},
  order: [],
  conditions: [],
})

export const marketFrom = (settings: MarketSettings): Market => ({
  mode: settings.mode,
  slots: Object.fromEntries(
    settings.slots.map((slot) => [
      slot.slot_id,
      { material: slot.material_id, stock: String(slot.stock) },
    ]),
  ),
  prices: Object.fromEntries(
    settings.prices.map((price) => [price.material_id, String(price.price)]),
  ),
  order: settings.order_list,
  conditions: settings.conditions.map((condition) => ({
    key: nextKey++,
    type: condition.type,
    operator: condition.operator,
    value: String(condition.value),
    material: condition.material_id,
    tag: condition.tag_id === null ? '' : String(condition.tag_id),
  })),
})

const slotIds = AREAS.flatMap((area) =>
  Array.from({ length: area.slots }, (_, index) => `${area.id}-${index + 1}`),
)

/** The different products on display, in the order of their first slot. */
const products = (market: Market) => [
  ...new Set(slotIds.flatMap((id) => (market.slots[id] ? [market.slots[id].material] : []))),
]

const ordered = (market: Market) => market.mode !== 'budget'
const budgeted = (market: Market) => market.mode !== 'order_list'

/** Only what the chosen mode uses is sent; the rest stays in the editor. */
export const marketSettings = (market: Market): MarketSettings => ({
  mode: market.mode,
  slots: slotIds
    .filter((id) => market.slots[id])
    .map((id) => ({
      slot_id: id,
      material_id: market.slots[id].material,
      stock: Number(market.slots[id].stock),
    })),
  prices: budgeted(market)
    ? products(market).map((id) => ({ material_id: id, price: Number(market.prices[id]) }))
    : [],
  order_list: ordered(market) ? market.order : [],
  conditions: budgeted(market)
    ? market.conditions.map((condition) => ({
        type: condition.type,
        operator: condition.operator,
        value: Number(condition.value),
        material_id: condition.type === 'product_quantity' ? condition.material : null,
        tag_id: condition.type.startsWith('category') ? Number(condition.tag) : null,
      }))
    : [],
})

/** Why the settings cannot be saved yet, or nothing when they can. */
export function marketProblem(market: Market) {
  if (products(market).length === 0) return '超市裡至少要放一個商品'
  if (ordered(market) && market.order.length === 0) return '購物清單至少要有一項'
  if (budgeted(market)) {
    if (market.conditions.length === 0) return '至少要有一個條件'
    if (market.conditions.some((c) => c.type === 'product_quantity' && c.material === null))
      return '商品數量條件要選一個商品'
  }
  return ''
}

export const placed = (market: Market, slotId: string, material: number): Market => ({
  ...market,
  slots: { ...market.slots, [slotId]: { material, stock: market.slots[slotId]?.stock ?? '1' } },
})

/** Emptying a product's last slot also takes it off the list and out of the conditions. */
function emptied(market: Market, slotId: string): Market {
  const { [slotId]: gone, ...slots } = market.slots
  const next = { ...market, slots }
  if (products(next).includes(gone.material)) return next
  return {
    ...next,
    order: market.order.filter((id) => id !== gone.material),
    conditions: market.conditions.map((condition) =>
      condition.material === gone.material ? { ...condition, material: null } : condition,
    ),
  }
}

const Thumbnail = ({ id }: { id: number }) => <img src={`/api/materials/${id}/thumbnail`} alt="" />

export function MarketFields(props: {
  market: Market
  onChange: (market: Market) => void
  /** Asks for a model for this slot; `tag` is the only Tag the slot accepts. */
  onOpen: (slotId: string, tag?: string) => void
}) {
  const { market, onChange } = props
  const [tags, setTags] = useState<Tag[]>([])
  useEffect(() => {
    // Without the Tags the category conditions cannot be chosen; the rest still works.
    api<{ items: Tag[] }>('/api/tags').then(
      (result) => setTags(result.items),
      () => {},
    )
  }, [])

  const onSale = products(market)
  const total = (id: number) =>
    Object.values(market.slots)
      .filter((slot) => slot.material === id)
      .reduce((sum, slot) => sum + Number(slot.stock), 0)
  const change = (index: number, changed: Partial<Condition>) =>
    onChange({
      ...market,
      conditions: market.conditions.map((old, at) => (at === index ? { ...old, ...changed } : old)),
    })

  return (
    <>
      <label>
        遊戲模式
        <select
          value={market.mode}
          onChange={(event) => onChange({ ...market, mode: event.target.value as Mode })}
        >
          {Object.entries(MODES).map(([mode, label]) => (
            <option key={mode} value={mode}>
              {label}
            </option>
          ))}
        </select>
      </label>

      {AREAS.map((area) => (
        <fieldset key={area.id}>
          <legend>
            {area.name}（{area.slots} 格{area.tag ? `，只能放「${area.tag}」` : ''}）
          </legend>
          <div className="row wrap">
            {Array.from({ length: area.slots }, (_, index) => {
              const slotId = `${area.id}-${index + 1}`
              const label = `${area.name}第 ${index + 1} 格`
              const slot = market.slots[slotId]
              return slot ? (
                <div key={slotId} className="shelf">
                  <button
                    type="button"
                    className="slot"
                    aria-label={`清空${label}（素材 ${slot.material}）`}
                    title="按一下清空"
                    onClick={() => onChange(emptied(market, slotId))}
                  >
                    <Thumbnail id={slot.material} />
                  </button>
                  <label>
                    庫存
                    <input
                      aria-label={`${label}的庫存`}
                      type="number"
                      min="1"
                      max={MAX_STOCK}
                      step="1"
                      value={slot.stock}
                      onChange={(event) =>
                        onChange({
                          ...market,
                          slots: {
                            ...market.slots,
                            [slotId]: { ...slot, stock: event.target.value },
                          },
                        })
                      }
                      required
                    />
                  </label>
                </div>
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
          <legend>購物清單（{market.order.length} 項，學生要依序購買）</legend>
          <ol className="row wrap plain">
            {market.order.map((id, index) => (
              // The same product can be listed twice, so its position is the key.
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
                : '按商品加到清單最後面，同一個商品不能超過它的總庫存：'}
            </small>
          </p>
          <div className="row wrap">
            {onSale.map((id) => (
              <button
                key={id}
                type="button"
                className="slot small"
                aria-label={`把素材 ${id} 加入購物清單`}
                disabled={market.order.filter((listed) => listed === id).length >= total(id)}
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
          <ol className="plain questions">
            {market.conditions.map((condition, index) => (
              <li key={condition.key} className="row wrap">
                <select
                  aria-label={`第 ${index + 1} 個條件的對象`}
                  value={condition.type}
                  onChange={(event) =>
                    change(index, { type: event.target.value as Condition['type'] })
                  }
                >
                  {Object.entries(TYPES).map(([type, label]) => (
                    <option key={type} value={type}>
                      {label}
                    </option>
                  ))}
                </select>
                {condition.type.startsWith('category') && (
                  <select
                    aria-label={`第 ${index + 1} 個條件的分類`}
                    value={condition.tag}
                    onChange={(event) => change(index, { tag: event.target.value })}
                    required
                  >
                    <option value="">選擇分類</option>
                    {tags.map((tag) => (
                      <option key={tag.id} value={tag.id}>
                        {tag.name}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  aria-label={`第 ${index + 1} 個條件的比較`}
                  value={condition.operator}
                  onChange={(event) =>
                    change(index, { operator: event.target.value as Condition['operator'] })
                  }
                >
                  {Object.entries(OPERATORS).map(([operator, sign]) => (
                    <option key={operator} value={operator}>
                      {sign}
                    </option>
                  ))}
                </select>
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
                {condition.type === 'product_quantity' && (
                  <div className="row wrap models">
                    {onSale.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className="slot small"
                        aria-label={`第 ${index + 1} 個條件算素材 ${id}`}
                        aria-pressed={condition.material === id}
                        onClick={() => change(index, { material: id })}
                      >
                        <Thumbnail id={id} />
                      </button>
                    ))}
                  </div>
                )}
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
