import { parse } from 'smol-toml'
import { expect, test } from 'vitest'
import toml from '../../api/config.toml?raw'
import { AREAS, MAX_CONDITIONS, MAX_PRICE, MAX_STOCK, MAX_VALUE } from './market-shopping.tsx'

test('the areas and limits of the supermarket are the ones in api/config.toml', () => {
  const market = parse(toml).market_shopping as Record<string, unknown>

  expect(AREAS.map(({ id, slots, tag }) => ({ id, slots, tag }))).toEqual(market.areas)
  expect({
    max_stock_per_slot: MAX_STOCK,
    max_price: MAX_PRICE,
    max_conditions: MAX_CONDITIONS,
    max_condition_value: MAX_VALUE,
  }).toEqual({
    max_stock_per_slot: market.max_stock_per_slot,
    max_price: market.max_price,
    max_conditions: market.max_conditions,
    max_condition_value: market.max_condition_value,
  })
})
