import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { connected, GameFlowPage } from './game-flow.tsx'
import { fakeServer } from './test-server.ts'
import type { Call } from './test-server.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const PATH = '/api/students/1/game-flow'
const CONFIGURATIONS = {
  status: 200,
  body: {
    items: [
      { id: 12, name: '翻牌甲' },
      { id: 15, name: '翻牌乙' },
    ],
  },
}
const NO_FLOW = {
  status: 404,
  body: { code: 'game_flow_not_found', message: '這位學生還沒有遊戲流程' },
}
const at = { position: { x: 0, y: 0 } }
const FLOW = {
  revision: 3,
  nodes: [
    { id: 'start', type: 'start', ...at },
    { id: 'g1', type: 'game', configuration_id: 12, ...at },
    {
      id: 'c1',
      type: 'choice',
      prompt: '接下來呢？',
      options: [
        { id: 'a', label: '再玩' },
        { id: 'b', label: '結束' },
        { id: 'c', label: '休息' },
      ],
      ...at,
    },
    { id: 'g2', type: 'game', configuration_id: 15, ...at },
    { id: 'end1', type: 'end', ...at },
    { id: 'end2', type: 'end', ...at },
    { id: 'end3', type: 'end', ...at },
  ],
  edges: [
    { source: 'start', target: 'g1' },
    { source: 'g1', target: 'c1' },
    { source: 'c1', option_id: 'a', target: 'g2' },
    { source: 'c1', option_id: 'b', target: 'end1' },
    { source: 'c1', option_id: 'c', target: 'end3' },
    { source: 'g2', target: 'end2' },
  ],
}
const STUDENTS = {
  status: 200,
  body: {
    items: [
      { id: 1, code: '001', display_name: '小明' },
      { id: 2, code: '002', display_name: '小華' },
      { id: 3, code: '003', display_name: '小美' },
    ],
  },
}
const CONFLICT = { status: 409, body: { code: 'revision_conflict', message: '已被更新' } }

function start(flow: { status: number; body?: unknown } = NO_FLOW) {
  const routes: Parameters<typeof fakeServer>[0] = {
    'GET /api/students/1/configurations': CONFIGURATIONS,
    'GET /api/students': STUDENTS,
    [`GET ${PATH}`]: flow,
  }
  const calls = fakeServer(routes)
  render(
    <MemoryRouter initialEntries={['/students/1/game-flow']}>
      <Routes>
        <Route path="/students/:studentId/game-flow" element={<GameFlowPage />} />
      </Routes>
    </MemoryRouter>,
  )
  return { routes, calls }
}

const puts = (calls: Call[]) => calls.filter((call) => call.method === 'PUT')
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
type Sent = { revision: number | null; nodes: Record<string, unknown>[]; edges: object[] }

test('a new connection replaces the one already leaving the same handle', () => {
  const edges = [
    { id: '1', source: 'c1', sourceHandle: 'a', target: 'x' },
    { id: '2', source: 'c1', sourceHandle: 'b', target: 'y' },
    { id: '3', source: 'g1', target: 'c1' },
  ]
  const result = connected(edges, {
    source: 'c1',
    sourceHandle: 'a',
    target: 'z',
    targetHandle: null,
  })
  expect(result.map((edge) => `${edge.source}/${edge.sourceHandle ?? ''}→${edge.target}`)).toEqual([
    'c1/b→y',
    'g1/→c1',
    'c1/a→z',
  ])
})

test('a student without a flow starts with only the start node', async () => {
  const { routes, calls } = start()
  expect(await screen.findByText('開始')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '刪除流程' })).toBeNull()

  click('新增遊戲節點')
  expect(await screen.findByText('尚未選擇配置')).toBeTruthy()
  click('儲存')
  expect(screen.getByRole('alert').textContent).toContain('遊戲節點：還沒選擇配置')
  expect(puts(calls)).toHaveLength(0)

  fireEvent.change(screen.getByLabelText('配置'), { target: { value: '15' } })
  expect(await screen.findAllByText('翻牌乙')).toHaveLength(2) // the node and the menu
  click('新增結束節點')

  routes[`PUT ${PATH}`] = {
    status: 422,
    body: {
      code: 'invalid_game_flow',
      message: '遊戲流程不合規則',
      details: [
        { code: 'no_game_node', message: '至少要有一個遊戲節點' },
        { code: 'unreachable', message: '從開始節點走不到這個節點', node_id: 'nope' },
      ],
    },
  }
  click('儲存')
  const alert = await screen.findByRole('alert')
  expect(within(alert).getAllByRole('listitem')).toHaveLength(2)
  const sent = puts(calls)[0].body as Sent
  expect(sent.revision).toBeNull()
  expect(sent.nodes.map((node) => node.type)).toEqual(['start', 'game', 'end'])
  expect(sent.nodes[1].configuration_id).toBe(15)
  expect(sent.edges).toEqual([])
})

test('loads a saved flow and saves it back unchanged with its revision', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  expect(await screen.findByText('接下來呢？')).toBeTruthy()
  expect(screen.getByText('翻牌甲')).toBeTruthy()

  routes[`PUT ${PATH}`] = { status: 200, body: { ...FLOW, revision: 4 } }
  click('儲存')
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(puts(calls)[0].body).toEqual(FLOW)

  click('儲存')
  await waitFor(() => expect(puts(calls)).toHaveLength(2))
  expect((puts(calls)[1].body as Sent).revision).toBe(4)
})

test('a hint stands where the settings go until a node is selected', async () => {
  start()
  await screen.findByText('開始')
  expect(screen.getByText('選取一個節點來設定它')).toBeTruthy()

  click('新增選擇節點')
  await screen.findByRole('region', { name: '節點屬性' })
  expect(screen.queryByText('選取一個節點來設定它')).toBeNull()
})

test('edits a choice node: prompt, labels, add and remove options, delete the node', async () => {
  const { routes, calls } = start()
  await screen.findByText('開始')
  click('新增選擇節點')
  const panel = await screen.findByRole('region', { name: '節點屬性' })
  fireEvent.change(within(panel).getByLabelText('題目文字（選填）'), {
    target: { value: '想玩什麼？' },
  })
  fireEvent.change(within(panel).getByLabelText('選項 1'), { target: { value: '翻牌' } })
  expect(
    within(panel)
      .getAllByRole('button', { name: '刪除選項' })
      .every((button) => (button as HTMLButtonElement).disabled),
  ).toBe(true)
  fireEvent.click(within(panel).getByRole('button', { name: '新增選項' }))
  fireEvent.change(within(panel).getByLabelText('選項 3'), { target: { value: '休息' } })
  fireEvent.click(within(panel).getAllByRole('button', { name: '刪除選項' })[1])

  routes[`PUT ${PATH}`] = { status: 200, body: { ...FLOW, revision: 1 } }
  click('儲存')
  await screen.findByRole('status')
  const choice = (puts(calls)[0].body as Sent).nodes[1] as {
    prompt: string
    options: { label: string }[]
  }
  expect(choice.prompt).toBe('想玩什麼？')
  expect(choice.options.map((option) => option.label)).toEqual(['翻牌', '休息'])

  fireEvent.click(within(panel).getByRole('button', { name: '刪除這個節點' }))
  expect(screen.queryByRole('region', { name: '節點屬性' })).toBeNull()
  expect(screen.queryByText('想玩什麼？')).toBeNull()
})

test('removing an option or a node also removes its connections', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByText('接下來呢？'))
  const panel = await screen.findByRole('region', { name: '節點屬性' })
  fireEvent.click(within(panel).getAllByRole('button', { name: '刪除選項' })[2])

  routes[`PUT ${PATH}`] = { status: 200, body: { ...FLOW, revision: 4 } }
  click('儲存')
  await screen.findByRole('status')
  expect((puts(calls)[0].body as Sent).edges).toEqual(
    FLOW.edges.filter((edge) => edge.option_id !== 'c'),
  )

  fireEvent.click(within(panel).getByRole('button', { name: '刪除這個節點' }))
  click('儲存')
  await waitFor(() => expect(puts(calls)).toHaveLength(2))
  expect((puts(calls)[1].body as Sent).edges).toEqual([
    { source: 'start', target: 'g1' },
    { source: 'g2', target: 'end2' },
  ])
})

test('on a conflict the teacher can overwrite, even when the flow was deleted meanwhile', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  routes[`PUT ${PATH}`] = CONFLICT
  click('儲存')
  await screen.findByRole('alertdialog')

  routes[`GET ${PATH}`] = NO_FLOW
  routes[`PUT ${PATH}`] = { status: 200, body: { ...FLOW, revision: 1 } }
  click('以我的版本覆蓋')
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect((puts(calls)[1].body as Sent).revision).toBeNull()
})

test('on a conflict the teacher can discard and load the latest', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  routes[`PUT ${PATH}`] = CONFLICT
  click('儲存')
  await screen.findByRole('alertdialog')

  const latest = structuredClone(FLOW)
  latest.revision = 9
  ;(latest.nodes[2] as { prompt: string }).prompt = '別人的題目'
  routes[`GET ${PATH}`] = { status: 200, body: latest }
  click('放棄並載入最新版')
  expect(await screen.findByText('別人的題目')).toBeTruthy()
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(puts(calls)).toHaveLength(1)
})

test('deletes the flow after confirmation', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  click('刪除流程')
  expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)

  confirm.mockReturnValue(true)
  routes[`DELETE ${PATH}`] = { status: 204 }
  click('刪除流程')
  expect((await screen.findByRole('status')).textContent).toBe('已刪除流程')
  // React Flow draws the nodes from its own store, which it updates after the page renders.
  await waitFor(() => expect(screen.queryByText('接下來呢？')).toBeNull())
  expect(screen.queryByRole('button', { name: '刪除流程' })).toBeNull()
})

test('copies the whole set to chosen students, then replaces existing flows on request', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  click('整套複製給其他學生')
  const panel = within(screen.getByRole('region'))
  // The student whose flow this is cannot be a target.
  expect(panel.queryByLabelText(/小明/)).toBeNull()

  fireEvent.click(panel.getByLabelText('全選'))
  routes[`POST ${PATH}/copy`] = {
    status: 200,
    body: {
      results: [
        { student_id: 2, ok: true },
        {
          student_id: 3,
          ok: false,
          error: { code: 'game_flow_exists', message: '這位學生已有遊戲流程' },
        },
      ],
    },
  }
  fireEvent.click(panel.getByRole('button', { name: '複製給 2 位學生' }))

  expect((await panel.findByRole('status')).textContent).toBe('複製成功 1 位、失敗 1 位')
  expect(panel.getByText('小美：這位學生已有遊戲流程')).toBeInTheDocument()
  const posts = () => calls.filter((call) => call.method === 'POST')
  expect(posts()[0].body).toEqual({ target_student_ids: [2, 3] })

  routes[`POST ${PATH}/copy`] = {
    status: 200,
    body: { results: [{ student_id: 3, ok: true }] },
  }
  fireEvent.click(panel.getByRole('button', { name: '取代這 1 位的既有流程' }))
  await waitFor(() =>
    expect(panel.getByRole('status').textContent).toBe('複製成功 1 位、失敗 0 位'),
  )
  expect(posts()[1].body).toEqual({ target_student_ids: [3], replace_existing: true })
  expect(posts()[1].headers['Idempotency-Key']).not.toBe(posts()[0].headers['Idempotency-Key'])

  fireEvent.click(panel.getByRole('button', { name: '關閉' }))
  expect(screen.queryByRole('region')).toBeNull()
})

test('shows errors from loading and saving', async () => {
  const { routes } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  routes[`PUT ${PATH}`] = { status: 404, body: { code: 'not_found', message: '找不到這位學生' } }
  click('儲存')
  expect((await screen.findByRole('alert')).textContent).toBe('找不到這位學生')
})

test('shows an error when the page cannot be loaded', async () => {
  fakeServer({})
  render(
    <MemoryRouter initialEntries={['/students/1/game-flow']}>
      <Routes>
        <Route path="/students/:studentId/game-flow" element={<GameFlowPage />} />
      </Routes>
    </MemoryRouter>,
  )
  expect((await screen.findByRole('alert')).textContent).toBe('連線失敗，請再試一次')
})
