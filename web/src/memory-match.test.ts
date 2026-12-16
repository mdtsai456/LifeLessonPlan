import { parse } from 'smol-toml'
import { expect, test } from 'vitest'
import toml from '../../api/config.toml?raw'
import { MEMORY_MATCH } from './configurations.tsx'

test('the numbers of pictures are the ones in api/config.toml', () => {
  expect(MEMORY_MATCH).toEqual(parse(toml).memory_match)
})
