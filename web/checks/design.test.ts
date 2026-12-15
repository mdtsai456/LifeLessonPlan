// The rules of docs/design.md that can be read off the stylesheet and the sources.
// Run from web/, as every npm script is.
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const design = read('../docs/design.md')
const html = read('index.html')
const pages = readdirSync('src')
  .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.'))
  .map((name) => [name, read(`src/${name}`)])

// Read as text: importing games.ts would load every icon, which takes most of a minute.
const GAME_NAMES = Object.fromEntries(
  [
    .../GAME_NAMES[^{]*\{([^}]*)\}/.exec(read('src/games.ts'))![1].matchAll(/(\w+): '([^']+)'/g),
  ].map(([, type, name]) => [type, name]),
)

// Vitest empties stylesheets that are imported, so this one is read from the disk.
const css = read('src/index.css').replace(/\/\*[\s\S]*?\*\//g, '')
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color)a?\(/i
const NAMED = /(?:^|[\s,(])(?:white|black|red|green|blue|gray|grey|orange|yellow|purple|pink)\b/i

/** Every `property: value` in the stylesheet, with the selector of the rule it is in. */
function declarations() {
  const found: { selector: string; property: string; value: string }[] = []
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    for (const [, property, value] of body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g))
      found.push({ selector: selector.trim(), property, value: value.trim() })
  return found
}

const all = declarations()
const variables = new Map(
  all.filter(({ selector }) => selector === ':root').map((each) => [each.property, each.value]),
)

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(text: string, background: string) {
  const full = (hex: string) => (hex.length === 4 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex)
  const [light, dark] = [luminance(full(text)), luminance(full(background))].sort((a, b) => b - a)
  return (light + 0.05) / (dark + 0.05)
}

test('there is one stylesheet, and no fonts are downloaded', () => {
  expect(
    readdirSync('src', { recursive: true }).filter((name) => /\.s?css$/.test(String(name))),
  ).toEqual(['index.css'])
  expect(css).not.toMatch(/@font-face|@import/)
  expect(html).not.toMatch(/rel="(stylesheet|preconnect|preload)"/)
})

test('a colour is written once, as a variable, and rules use the variable', () => {
  const literal = all.filter(
    ({ property, value }) =>
      !property.startsWith('--') && (COLOUR.test(value) || NAMED.test(value)),
  )
  expect(literal).toEqual([])
  // Nor is one mixed where it is used, or named in a variable.
  expect(
    all.filter(({ selector, value }) => selector !== ':root' && /color-mix/.test(value)),
  ).toEqual([])
  expect(
    all.filter(({ property, value }) => property.startsWith('--') && NAMED.test(value)),
  ).toEqual([])
})

test('every variable a rule uses is defined', () => {
  const defined = new Set(
    all.filter((each) => each.property.startsWith('--')).map((each) => each.property),
  )
  const used = [...css.matchAll(/var\((--[\w-]+)/g)].map(([, name]) => name)
  expect(used.filter((name) => !defined.has(name))).toEqual([])
})

test('docs/design.md says what every colour variable is for, and names none that is gone', () => {
  const colours = all
    .filter(({ property, value }) => property.startsWith('--') && COLOUR.test(value))
    .map((each) => each.property)
  const documented = [...design.matchAll(/`(--[\w-]+)`/g)].map(([, name]) => name)
  const defined = new Set(all.map((each) => each.property))

  expect(colours.filter((name) => !documented.includes(name))).toEqual([])
  expect(documented.filter((name) => !defined.has(name))).toEqual([])
})

test('there are six colours, and no game has one of its own', () => {
  const colours = all.filter(
    ({ property, value }) => property.startsWith('--') && COLOUR.test(value),
  )
  expect(colours.map((each) => each.property)).toEqual([
    '--bg',
    '--ink',
    '--muted',
    '--line',
    '--brand',
    '--danger',
  ])
  expect(css).not.toMatch(/data-game/)
  expect(css).not.toMatch(/gradient/)
})

test('the scale has the values docs/design.md gives', () => {
  const px = (name: string) => parseFloat(variables.get(name)!) * 16
  expect([1, 2, 3, 4, 5, 6, 7].map((step) => px(`--s${step}`))).toEqual([4, 8, 12, 16, 24, 32, 48])
  expect(['s', 'm', 'l', 'xl'].map((step) => px(`--t-${step}`))).toEqual([14, 16, 20, 28])
  expect(px('--radius')).toBe(8)
})

test('spacing, type sizes, weights and corners come from the scale', () => {
  const SPACE = /^(0|auto|var\(--s[1-7]\)|calc\(-1 \* var\(--s[1-7]\)\))$/
  const spacing = all
    .filter(({ property }) =>
      /^(scroll-)?(padding|margin)(-|$)|^(row-|column-|grid-)?gap$/.test(property),
    )
    .filter(
      ({ value }) => !(value.match(/calc\([^)]*\)\)|\S+/g) ?? []).every((part) => SPACE.test(part)),
    )
  expect(spacing).toEqual([])

  const rules = all.filter(({ property }) => !property.startsWith('--'))
  const others = (property: string, allowed: RegExp) =>
    rules.filter((each) => each.property === property && !allowed.test(each.value))
  expect(others('font-size', /^var\(--t-(s|m|l|xl)\)$/)).toEqual([])
  expect(others('font-weight', /^(400|700)$/)).toEqual([])
  expect(others('font', /^inherit$/)).toEqual([])
  expect(
    rules.filter(
      ({ property, value }) =>
        /radius$/.test(property) && !/^(0|50%|var\(--radius\)( var\(--radius\) 0 0)?)$/.test(value),
    ),
  ).toEqual([])
})

test('text meets WCAG AA against the backgrounds it is put on', () => {
  const hex = (name: string) => variables.get(name)!
  // The tint is the brand colour mixed into the background; the same sum is done here.
  expect(variables.get('--tint')).toBe('color-mix(in srgb, var(--brand) 8%, var(--bg))')
  const full = (colour: string) =>
    colour.length === 4 ? colour.replace(/[0-9a-f]/gi, '$&$&') : colour
  const channel = (colour: string, at: number) => parseInt(full(colour).slice(at, at + 2), 16)
  const tint = `#${[1, 3, 5]
    .map((at) => Math.round(channel(hex('--brand'), at) * 0.08 + channel(hex('--bg'), at) * 0.92))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`

  const failing = [
    ['--ink', hex('--bg')],
    ['--ink', tint],
    ['--muted', hex('--bg')],
    ['--muted', tint],
    ['--brand', hex('--bg')],
    ['--brand', tint],
    ['--danger', hex('--bg')],
    ['--danger', tint],
    ['--bg', hex('--brand')],
    ['--bg', hex('--ink')],
  ]
    .map(([text, background]) => ({ text, background, ratio: contrast(hex(text), background) }))
    .filter(({ ratio }) => ratio < 4.5)
  expect(failing).toEqual([])
})

test('white text sits only on the brand colour or on the ink colour', () => {
  const rules = new Map<string, Map<string, string>>()
  for (const { selector, property, value } of all)
    rules.set(selector, (rules.get(selector) ?? new Map()).set(property, value))

  const elsewhere = [...rules]
    .filter(([, rule]) => rule.get('color') === 'var(--bg)')
    .filter(([, rule]) => !/var\(--(brand|ink)\)/.test(rule.get('background') ?? 'inherited'))
    .map(([selector]) => selector)
  expect(elsewhere).toEqual([])
})

test('a rule that removes the focus outline draws a ring in its place', () => {
  const bare = all
    .filter(({ property, value }) => property === 'outline' && /^(none|0)\b/.test(value))
    .filter(
      ({ selector }) =>
        !all.some((each) => each.selector === selector && each.property === 'box-shadow'),
    )
  expect(bare).toEqual([])
})

test('transitions take their time and curve from the variables', () => {
  const others = all
    .filter(({ property }) => property === 'transition')
    .flatMap(({ value }) => value.split(','))
    .filter((part) => !/var\(--fast\) var\(--ease\)/.test(part))
  expect(others).toEqual([])
})

test('a list has arrived within 0.2 seconds', () => {
  const arriving = all.filter(({ selector }) => selector.startsWith('[data-arriving]'))
  const seconds = (property: string) =>
    arriving
      .filter((each) => each.property === property)
      .map(({ value }) => Number(/([\d.]+)s/.exec(value)![1]))
  expect(
    Math.max(...seconds('animation')) + Math.max(...seconds('animation-delay')),
  ).toBeLessThanOrEqual(0.2)
})

test('movement stops for people who ask for less of it', () => {
  const [, reduced] = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?\n)\}/.exec(css)!
  expect(reduced).toMatch(/transition-duration: 0s !important/)
  expect(reduced).toMatch(/animation-duration: 0s !important/)

  // Nothing moves on hover or press, so there is nothing more to stop.
  const moving = all.filter(
    ({ selector, property }) => property === 'transform' && /:(hover|active|focus)/.test(selector),
  )
  expect(moving).toEqual([])
})

test('there is no dark mode', () => {
  expect(css).not.toMatch(/prefers-color-scheme/)
})

test('the names of the games are written in games.ts only', () => {
  const names = new RegExp(Object.values(GAME_NAMES).join('|'))
  const copies = pages.filter(([path, text]) => path !== 'games.ts' && names.test(text))
  expect(copies.map(([path]) => path)).toEqual([])
})

test('the logo is always shown the same way', () => {
  const logos = pages.flatMap(([, text]) => text.match(/<img[^>]*>/g) ?? [])
  expect(logos.length).toBeGreaterThan(0)
  for (const logo of logos.filter((tag) => /itri-/.test(tag)))
    expect(logo).toMatch(/className="logo" src="\/itri-(logo|mark)\.png" alt="工業技術研究院"/)
})
