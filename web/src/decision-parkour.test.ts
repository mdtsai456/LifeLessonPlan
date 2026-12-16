import { parse } from 'smol-toml'
import { expect, test } from 'vitest'
import toml from '../../api/config.toml?raw'
import { QUESTIONS } from './decision-parkour.tsx'

test('the number of questions is the one in api/config.toml', () => {
  expect(QUESTIONS).toBe((parse(toml).decision_parkour as Record<string, unknown>).questions)
})
