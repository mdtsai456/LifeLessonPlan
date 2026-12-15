// What the Markdown files say about the code is still true.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (path: string) => readFileSync(`../${path}`, 'utf8')
const documents = [
  'CLAUDE.md',
  'README.md',
  ...readdirSync('../docs')
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
]

test('every file a document points to exists', () => {
  const missing = documents.flatMap((document) =>
    [...read(document).matchAll(/`((?:web|api|docs|app)\/[\w./-]+)`/g)]
      .map(([, path]) => (path.startsWith('app/') ? `api/${path}` : path))
      .filter((path) => !existsSync(`../${path}`))
      .map((path) => `${document}: ${path}`),
  )
  expect(missing).toEqual([])
})

test('every npm script the README names exists', () => {
  const scripts = Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).scripts)
  const named = [...read('README.md').matchAll(/npm (?:run )?([\w:]+)/g)].map(([, name]) => name)
  expect(named.filter((name) => name !== 'install' && !scripts.includes(name))).toEqual([])
})

test('the table of state machines lists each one, with the states it has', () => {
  const rows = [
    ...read('docs/state-machines.md').matchAll(
      /^\| `(\w+)[^|]*\| `web\/(src\/[\w.-]+)` \|[^|]*\|(.*)\|$/gm,
    ),
  ].map(([, type, file, states]) => ({
    type,
    file,
    states: [...states.matchAll(/`(\w+)`/g)].map(([, state]) => state).sort(),
  }))

  const machines = readdirSync('src')
    .filter((name) => !name.includes('.test.'))
    .map((name) => `src/${name}`)
    .filter((file) => /^(export )?function step\b/m.test(readFileSync(file, 'utf8')))
  expect(rows.map(({ file }) => file).sort()).toEqual(expect.arrayContaining(machines))

  for (const { type, file, states } of rows) {
    const source = readFileSync(file, 'utf8')
    const [, union] = new RegExp(`^(?:export )?type ${type}\\b[^=]*=([\\s\\S]*?)\\n\\n`, 'm').exec(
      source,
    )!
    const declared = [...union.matchAll(/status: '(\w+)'/g)].map(([, state]) => state).sort()
    expect({ type, states }).toEqual({ type, states: declared })
    expect(existsSync(file.replace(/\.(tsx?)$/, '.test.$1'))).toBe(true)
  }
})
