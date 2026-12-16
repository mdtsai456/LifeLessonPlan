import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { add, EMPTY } from './game-flow-model.ts'
import { GameFlowPage } from './game-flow.tsx'
import { fakeServer, holdReply } from './test-server.ts'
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
      { id: 12, name: '翻牌甲', game_type: 'memory_match' },
      { id: 15, name: '翻牌乙', game_type: 'memory_match' },
      { id: 20, name: '買早餐', game_type: 'market_shopping' },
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
const side = () => within(screen.getByRole('region', { name: '挑選配置' }))
const tick = (name: RegExp) => fireEvent.click(side().getByLabelText(name))
const dialog = () => within(screen.getByRole('dialog'))
// What was sent, without the positions the page computes.
const sent = (call: Call): Sent => {
  const body = call.body as Sent
  for (const node of body.nodes)
    expect(node.position).toEqual({ x: expect.any(Number), y: expect.any(Number) })
  return { ...body, nodes: body.nodes.map((node) => ({ ...node, position: at.position })) }
}
const edgesOf = (call: Call) => (call.body as Sent).edges
const SAVED = { status: 200, body: { ...FLOW, revision: 4 } }

test('a student without a flow builds one by picking a configuration', async () => {
  const { routes, calls } = start()
  expect(await screen.findByRole('heading', { name: '小明的遊戲流程' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '儲存流程' })).toBeDisabled()
  expect(screen.getByRole('button', { name: /加入流程/ })).toBeDisabled()
  expect(document.querySelector('select')).toBeNull()

  tick(/翻牌乙/)
  click('加入流程')
  expect(screen.getByText('有還沒儲存的變更')).toBeTruthy()

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  const body = sent(puts(calls)[0])
  expect(body.revision).toBeNull()
  expect(body.nodes.map((node) => node.type)).toEqual(['start', 'game', 'end'])
  expect(body.nodes[1].configuration_id).toBe(15)
  expect(body.edges).toHaveLength(2)
  expect(screen.queryByText('有還沒儲存的變更')).toBeNull()
})

test('letting the student choose makes an option, a game and an end for each tick', async () => {
  const { routes, calls } = start()
  await screen.findByRole('heading', { name: '小明的遊戲流程' })
  fireEvent.click(screen.getByRole('button', { name: /創造分支/ }))
  tick(/翻牌甲/)
  expect(screen.getByRole('button', { name: /加入流程/ })).toBeDisabled()
  tick(/買早餐/)
  fireEvent.change(screen.getByLabelText('「買早餐」給學生看的文字'), {
    target: { value: '去買早餐' },
  })
  click('加入流程')

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  const body = sent(puts(calls)[0])
  expect(body.nodes.map((node) => node.type).sort()).toEqual(
    ['start', 'choice', 'game', 'game', 'end', 'end'].sort(),
  )
  const choice = body.nodes.find((node) => node.type === 'choice') as {
    prompt: string
    options: { label: string }[]
  }
  expect(choice.prompt).toBe('今天想玩哪個遊戲？')
  expect(choice.options.map((option) => option.label)).toEqual(['翻牌甲', '去買早餐'])
  expect(body.edges).toHaveLength(5)
})

test('loads a saved flow and saves it back unchanged with its revision', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  expect(await screen.findByText('接下來呢？')).toBeTruthy()
  expect(screen.queryByText('有還沒儲存的變更')).toBeNull()

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  expect((await screen.findByRole('status')).textContent).toBe('已儲存')
  expect(sent(puts(calls)[0])).toEqual(FLOW)

  click('儲存流程')
  await waitFor(() => expect(puts(calls)).toHaveLength(2))
  expect((puts(calls)[1].body as Sent).revision).toBe(4)
})

test('what is ticked is shown on the canvas before it is added, and saving asks about it', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  tick(/買早餐/)
  expect(await screen.findByRole('button', { name: '編輯遊戲「買早餐」' })).toBeDisabled()
  expect(screen.getByRole('tab', { name: '流程圖（預覽中）' })).toBeTruthy()

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  fireEvent.click(dialog().getByRole('button', { name: '只儲存已加入的' }))
  await screen.findByRole('status')
  expect(sent(puts(calls)[0])).toEqual(FLOW)
  expect(side().getByLabelText(/買早餐/)).toBeChecked()

  click('儲存流程')
  fireEvent.click(dialog().getByRole('button', { name: '加入並儲存' }))
  await waitFor(() => expect(puts(calls)).toHaveLength(2))
  expect((puts(calls)[1].body as Sent).nodes).toHaveLength(FLOW.nodes.length + 1)
})

test('the next activity goes where the teacher points', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  expect(screen.getByRole('button', { name: /接在「翻牌乙」後更改位置/ })).toBeTruthy()

  click('接在「翻牌乙」後更改位置')
  fireEvent.click(dialog().getByRole('button', { name: /開始之後/ }))
  tick(/買早餐/)
  click('加入流程')
  expect(screen.getByRole('button', { name: /接在「買早餐」後更改位置/ })).toBeTruthy()

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  const edges = edgesOf(puts(calls)[0]) as { source: string; target: string }[]
  const first = edges.find((edge) => edge.source === 'start')!.target
  expect(edges.find((edge) => edge.source === first)!.target).toBe('g1')
})

test('an activity is added after every branch of a choice at once', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '接續所有分支（1 條）' }))
  tick(/買早餐/)
  click('加入流程')

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  const body = sent(puts(calls)[0])
  expect(body.nodes).toHaveLength(FLOW.nodes.length + 1)
  expect(body.edges).toContainEqual({ source: 'c1', option_id: 'b', target: 'end1' })
})

test('a game gets another configuration and keeps its place', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌甲」' }))
  fireEvent.click(dialog().getByRole('button', { name: '更換配置' }))
  expect(side().getByLabelText(/翻牌甲/)).toBeChecked()
  expect(screen.getByRole('button', { name: '編輯選擇「接下來呢？」' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '套用變更' })).toBeDisabled()
  tick(/買早餐/)
  click('套用變更')

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  const body = sent(puts(calls)[0])
  expect(body.nodes[1]).toEqual({ ...FLOW.nodes[1], configuration_id: 20 })
  expect(body.edges).toEqual(FLOW.edges)
})

test('saving during a change that is not applied saves only what is in the flow', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '調整遊戲配置' }))
  tick(/翻牌乙/)
  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  expect(dialog().queryByRole('button', { name: '加入並儲存' })).toBeNull()
  fireEvent.click(dialog().getByRole('button', { name: '只儲存已套用的' }))
  await screen.findByRole('status')
  expect(sent(puts(calls)[0])).toEqual(FLOW)
  expect(screen.getByRole('button', { name: '套用變更' })).toBeEnabled()
})

test('cancelling a change leaves the flow as it was', async () => {
  start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌甲」' }))
  fireEvent.click(dialog().getByRole('button', { name: '更換配置' }))
  tick(/買早餐/)
  click('取消')
  expect(screen.queryByText('有還沒儲存的變更')).toBeNull()
  expect(screen.getByRole('button', { name: /加入流程/ })).toBeTruthy()
})

test('the first game of a branch goes with its branch, and undo brings it back', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌乙」' }))
  expect(dialog().getByRole('button', { name: '往前移' })).toBeDisabled()
  fireEvent.click(dialog().getByRole('button', { name: '移除此分支' }))

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  expect(sent(puts(calls)[0]).nodes.map((node) => node.id)).toEqual([
    'start',
    'g1',
    'c1',
    'end1',
    'end3',
  ])

  click('復原')
  click('儲存流程')
  await waitFor(() => expect(puts(calls)).toHaveLength(2))
  expect(sent(puts(calls)[1])).toEqual({ ...FLOW, revision: 4 })
  click('重做')
  expect(screen.getByText('有還沒儲存的變更')).toBeTruthy()
})

test('removing a branch that leaves one option asks first, then takes the choice away', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌乙」' }))
  fireEvent.click(dialog().getByRole('button', { name: '移除此分支' }))
  fireEvent.click(screen.getByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '題目與文字' }))
  click('移除選項 2')
  expect(dialog().getByText(/只剩一個選項/)).toBeTruthy()
  fireEvent.click(dialog().getByRole('button', { name: '移除此分支' }))

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  expect(sent(puts(calls)[0]).nodes.map((node) => node.id)).toEqual(['start', 'g1', 'end1'])
})

test('the texts and the order of options change without touching the branches', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '題目與文字' }))
  fireEvent.change(screen.getByLabelText(/^題目/), { target: { value: '想做什麼？' } })
  fireEvent.change(screen.getByRole('textbox', { name: /^選項 1/ }), { target: { value: '結束' } })
  expect(screen.getByText('有選項的文字相同，學生可能分不清楚。')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: /^選項 1/ }), { target: { value: ' ' } })
  expect(screen.getByRole('button', { name: '套用變更' })).toBeDisabled()
  fireEvent.change(screen.getByRole('textbox', { name: /^選項 1/ }), {
    target: { value: '再來一次' },
  })
  click('選項 1 往後')
  click('套用變更')

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  const body = sent(puts(calls)[0])
  expect(body.nodes[2]).toMatchObject({
    prompt: '想做什麼？',
    options: [
      { id: 'b', label: '結束' },
      { id: 'a', label: '再來一次' },
      { id: 'c', label: '休息' },
    ],
  })
  expect(body.edges).toEqual(FLOW.edges)
})

test('a choice is adjusted by ticking and clearing its games', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '調整遊戲配置' }))
  expect(side().getByLabelText(/翻牌乙/)).toBeChecked()
  expect(screen.getByText('結束 → 結束')).toBeTruthy()
  tick(/買早餐/)
  tick(/翻牌乙/)
  click('套用變更')

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  const choice = sent(puts(calls)[0]).nodes[2] as { options: { label: string }[] }
  expect(choice.options.map((option) => option.label)).toEqual(['結束', '休息', '買早餐'])
})

test('removing a choice keeps one branch or none', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '移除這個選擇' }))
  expect(dialog().getByText(/有 3 條分支，裡面共有 1 個遊戲、0 個選擇/)).toBeTruthy()
  fireEvent.click(dialog().getByRole('button', { name: '只保留「再玩」這條分支' }))

  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  expect(sent(puts(calls)[0]).nodes.map((node) => node.id)).toEqual(['start', 'g1', 'g2', 'end2'])
})

test('an addition that would pass the node limit is refused with the numbers', async () => {
  const options = Array.from({ length: 24 }, (_, index) => ({
    label: `${index}`,
    configuration_id: 12,
  }))
  let next = 0
  const full = add(EMPTY, { source: 'start' }, { prompt: '', options }, () => `n${++next}`)
  start({
    status: 200,
    body: { revision: 1, edges: full.edges, nodes: full.nodes.map((node) => ({ ...node, ...at })) },
  })
  await screen.findByText('節點 50 / 50')
  tick(/買早餐/)
  expect(screen.getByRole('alert').textContent).toContain(
    '目前有 50 個節點，加入後會是 51 個，超過上限 50 個',
  )
  expect(screen.getByRole('button', { name: /加入流程/ })).toBeDisabled()
  expect(screen.queryByRole('button', { name: '編輯遊戲「買早餐」' })).toBeNull()
})

test('starting over clears the edit only, and can be undone', async () => {
  const { calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  click('從頭建立')
  await waitFor(() => expect(screen.queryByText('接下來呢？')).toBeNull())
  expect(screen.getByRole('button', { name: '儲存流程' })).toBeDisabled()
  expect(screen.getByText(/若要移除整份流程/)).toBeTruthy()
  expect(calls.filter((call) => call.method !== 'GET')).toHaveLength(0)
  click('復原')
  expect(await screen.findByText('接下來呢？')).toBeTruthy()
})

test('leaving with unsaved changes asks first', async () => {
  start()
  await screen.findByRole('heading', { name: '小明的遊戲流程' })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  tick(/翻牌乙/)
  click('加入流程')
  fireEvent.click(screen.getByRole('link', { name: '← 學生列表' }))
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('heading', { name: '小明的遊戲流程' })).toBeTruthy()
})

test('a student with no configuration is sent to make one', async () => {
  const { routes } = start()
  routes['GET /api/students/1/configurations'] = { status: 200, body: { items: [] } }
  cleanup()
  render(
    <MemoryRouter initialEntries={['/students/1/game-flow']}>
      <Routes>
        <Route path="/students/:studentId/game-flow" element={<GameFlowPage />} />
      </Routes>
    </MemoryRouter>,
  )
  const link = await screen.findByRole('link', { name: '先去建立遊戲配置' })
  expect(link.getAttribute('href')).toBe('/students/1/configurations')
})

test('problems the server finds are listed with the node they are about', async () => {
  const { routes } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  routes[`PUT ${PATH}`] = {
    status: 422,
    body: {
      code: 'invalid_game_flow',
      message: '遊戲流程不合規則',
      details: [
        { code: 'no_game_node', message: '至少要有一個遊戲節點' },
        { code: 'configuration_not_owned', message: '這份配置不屬於這位學生', node_id: 'g1' },
      ],
    },
  }
  click('儲存流程')
  const alert = await screen.findByRole('alert')
  expect(within(alert).getAllByRole('listitem')).toHaveLength(2)
  expect(alert.textContent).toContain('「翻牌甲」：這份配置不屬於這位學生')
  // The alert is the page's own; the node is redrawn a render later.
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '編輯遊戲「翻牌甲」' }).className).toContain(
      'broken',
    ),
  )

  // The problems are about the flow as it was; a change takes them away.
  tick(/翻牌乙/)
  click('加入流程')
  await waitFor(() => {
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: '編輯遊戲「翻牌甲」' }).className).not.toContain(
      'broken',
    )
  })
})

test('on a conflict the teacher can overwrite, even when the flow was deleted meanwhile', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  routes[`PUT ${PATH}`] = CONFLICT
  click('儲存流程')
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
  tick(/買早餐/)
  click('加入流程')
  routes[`PUT ${PATH}`] = CONFLICT
  click('儲存流程')
  await screen.findByRole('alertdialog')

  const latest = structuredClone(FLOW)
  latest.revision = 9
  ;(latest.nodes[2] as { prompt: string }).prompt = '別人的題目'
  routes[`GET ${PATH}`] = { status: 200, body: latest }
  click('放棄並載入最新版')
  expect(await screen.findByText('別人的題目')).toBeTruthy()
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(puts(calls)).toHaveLength(1)
  expect(screen.getByRole('button', { name: /復原/ })).toBeDisabled()
  expect(screen.queryByText('有還沒儲存的變更')).toBeNull()
})

test('the saved version is loaded again on request, dropping the edit and its history', async () => {
  start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  click('從頭建立')
  click('更多')
  fireEvent.click(dialog().getByRole('button', { name: '重新載入已儲存版本' }))
  fireEvent.click(dialog().getByRole('button', { name: '重新載入' }))
  expect(await screen.findByText('接下來呢？')).toBeTruthy()
  expect(screen.getByRole('button', { name: /復原/ })).toBeDisabled()
})

test('deletes the flow after confirmation', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  click('更多')
  fireEvent.click(dialog().getByRole('button', { name: '刪除整份流程' }))
  fireEvent.click(dialog().getByRole('button', { name: '取消' }))
  expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)

  routes[`DELETE ${PATH}`] = { status: 204 }
  click('更多')
  fireEvent.click(dialog().getByRole('button', { name: '刪除整份流程' }))
  fireEvent.click(dialog().getByRole('button', { name: '刪除整份流程' }))
  expect((await screen.findByRole('status')).textContent).toBe('已刪除流程')
  await waitFor(() => expect(screen.queryByText('接下來呢？')).toBeNull())
  click('更多')
  expect(dialog().getByRole('button', { name: '刪除整份流程' })).toBeDisabled()
})

test('copies the whole set to chosen students, then replaces existing flows on request', async () => {
  const { routes, calls } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  click('更多')
  fireEvent.click(dialog().getByRole('button', { name: '整套複製給其他學生' }))
  const panel = within(screen.getByRole('region', { name: /複製給/ }))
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

  fireEvent.click(panel.getByRole('button', { name: '關閉' }))
  expect(screen.queryByRole('region', { name: /複製給/ })).toBeNull()
})

test('shows errors from loading and saving', async () => {
  const { routes } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  routes[`PUT ${PATH}`] = { status: 404, body: { code: 'not_found', message: '找不到這位學生' } }
  click('儲存流程')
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

test('a choice with every game unticked cannot be applied, and the page stays up', async () => {
  start()
  await screen.findByRole('heading', { name: '小明的遊戲流程' })
  fireEvent.click(screen.getByRole('button', { name: /創造分支/ }))
  tick(/翻牌甲/)
  tick(/買早餐/)
  click('加入流程')
  fireEvent.click(await screen.findByRole('button', { name: '編輯選擇「今天想玩哪個遊戲？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '調整遊戲配置' }))
  tick(/翻牌甲/)
  tick(/買早餐/)
  expect(screen.getByRole('button', { name: '套用變更' })).toBeDisabled()
})

test('when the choice being worded goes, the picker really is back to adding', async () => {
  start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌乙」' }))
  fireEvent.click(dialog().getByRole('button', { name: '移除此分支' }))
  fireEvent.click(screen.getByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '題目與文字' }))
  click('移除選項 2')
  fireEvent.click(dialog().getByRole('button', { name: '移除此分支' }))
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌甲」' }))
  fireEvent.click(dialog().getByRole('button', { name: '更換配置' }))
  expect(screen.getByRole('heading', { name: '更換「翻牌甲」的配置' })).toBeTruthy()
})

test('undoing away the game being replaced goes back to adding with nothing picked', async () => {
  start({ status: 200, body: FLOW })
  await screen.findByRole('button', { name: '編輯遊戲「翻牌乙」' })
  tick(/買早餐/)
  click('加入流程')
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「買早餐」' }))
  fireEvent.click(dialog().getByRole('button', { name: '更換配置' }))
  click('復原')
  expect(screen.getByRole('button', { name: /加入流程/ })).toBeDisabled()
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌甲」' }))
  fireEvent.click(dialog().getByRole('button', { name: '在這之後加入' }))
  expect(document.querySelector('.flow-place')!.textContent).toContain('翻牌甲')
})

test('an option to stop cannot be added to a flow that is full', async () => {
  const options = Array.from({ length: 24 }, (_, i) => ({ label: `${i}`, configuration_id: 12 }))
  let next = 0
  const full = add(EMPTY, { source: 'start' }, { prompt: '', options }, () => `n${++next}`)
  start({
    status: 200,
    body: { revision: 1, edges: full.edges, nodes: full.nodes.map((n) => ({ ...n, ...at })) },
  })
  // The count is there a render before the nodes are: React Flow takes them in an effect.
  fireEvent.click(await screen.findByRole('button', { name: /編輯選擇「沒有題目的選擇」/ }))
  expect(screen.getByText('節點 50 / 50')).toBeTruthy()
  fireEvent.click(dialog().getByRole('button', { name: '題目與文字' }))
  expect(screen.getByRole('button', { name: '加一個讓學生結束的選項' })).toBeDisabled()
  expect(screen.getByText(/已經有 50 個節點/)).toBeTruthy()
})

test('a flow moved back to what was saved has no unsaved changes', async () => {
  const { routes } = start()
  await screen.findByRole('heading', { name: '小明的遊戲流程' })
  tick(/翻牌甲/)
  click('加入流程')
  tick(/買早餐/)
  click('加入流程')
  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「買早餐」' }))
  fireEvent.click(dialog().getByRole('button', { name: '往前移' }))
  expect(screen.getByText('有還沒儲存的變更')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '編輯遊戲「買早餐」' }))
  fireEvent.click(dialog().getByRole('button', { name: '往後移' }))
  expect(screen.queryByText('有還沒儲存的變更')).toBeNull()
})

test('a new configuration cannot be applied while the option text is blank', async () => {
  start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌乙」' }))
  fireEvent.click(dialog().getByRole('button', { name: '更換配置' }))
  tick(/買早餐/)
  expect(screen.getByRole('button', { name: '套用變更' })).toBeEnabled()
  fireEvent.change(screen.getByLabelText('這個選項給學生看的文字'), { target: { value: ' ' } })
  expect(screen.getByRole('button', { name: '套用變更' })).toBeDisabled()
})

test('going to the picker from the widened canvas brings the picker back', async () => {
  start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '放大' }))
  expect(document.querySelector('.flow-editor')!.hasAttribute('data-wide')).toBe(true)
  fireEvent.click(await screen.findByRole('button', { name: '編輯遊戲「翻牌甲」' }))
  fireEvent.click(dialog().getByRole('button', { name: '更換配置' }))
  expect(document.querySelector('.flow-editor')!.hasAttribute('data-wide')).toBe(false)
})

test('loading the latest after a conflict also loads the configurations made meanwhile', async () => {
  const { routes } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  tick(/買早餐/)
  click('加入流程')
  routes[`PUT ${PATH}`] = CONFLICT
  click('儲存流程')
  await screen.findByRole('alertdialog')

  const latest = structuredClone(FLOW)
  latest.revision = 9
  ;(latest.nodes[1] as { configuration_id: number }).configuration_id = 30
  routes[`GET ${PATH}`] = { status: 200, body: latest }
  routes['GET /api/students/1/configurations'] = {
    status: 200,
    body: {
      items: [
        ...CONFIGURATIONS.body.items,
        { id: 30, name: '別處新做的', game_type: 'sort_arena' },
      ],
    },
  }
  click('放棄並載入最新版')
  expect(await screen.findByRole('button', { name: '編輯遊戲「別處新做的」' })).toBeTruthy()
  expect(side().getByLabelText(/別處新做的/)).toBeTruthy()
})

test('Tab stays inside an open dialog, and closing it gives the focus back', async () => {
  start({ status: 200, body: FLOW })
  const node = await screen.findByRole('button', { name: '編輯遊戲「翻牌甲」' })
  node.focus()
  fireEvent.click(node)
  const buttons = dialog()
    .getAllByRole<HTMLButtonElement>('button')
    .filter((each) => !each.disabled)
  const first = buttons[0]
  const last = buttons[buttons.length - 1]
  expect(document.activeElement).toBe(first)

  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(last)
  fireEvent.keyDown(last, { key: 'Tab' })
  expect(document.activeElement).toBe(first)

  // Focus that got out some other way is brought back in.
  screen.getByRole<HTMLButtonElement>('button', { name: '從頭建立' }).focus()
  fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
  expect(document.activeElement).toBe(first)

  fireEvent.keyDown(first, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(node)
})

test('a conflict that arrives while a dialog is open closes the dialog and takes the focus', async () => {
  const { routes } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  tick(/買早餐/)
  click('加入流程')
  routes[`PUT ${PATH}`] = CONFLICT
  const release = holdReply(PATH)
  click('儲存流程')
  click('更多')
  expect(screen.getByRole('dialog')).toBeTruthy()
  await act(release)
  const conflict = await screen.findByRole('alertdialog')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(conflict.contains(document.activeElement)).toBe(true)

  const buttons = within(conflict).getAllByRole('button')
  fireEvent.keyDown(buttons[buttons.length - 1], { key: 'Tab' })
  buttons[buttons.length - 1].focus()
  fireEvent.keyDown(buttons[buttons.length - 1], { key: 'Tab' })
  expect(document.activeElement).toBe(buttons[0])
})

test('after adding to every branch the next activity goes to every branch again', async () => {
  start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '接續所有分支（1 條）' }))
  tick(/買早餐/)
  click('加入流程')
  expect(document.querySelector('.flow-place')!.textContent).toContain('的所有分支')
  tick(/翻牌甲/)
  click('加入流程')
  expect(screen.getByText(`節點 ${FLOW.nodes.length + 2} / 50`)).toBeTruthy()
})

test('the wording panel says that adding and removing an option do not wait', async () => {
  start({ status: 200, body: FLOW })
  fireEvent.click(await screen.findByRole('button', { name: '編輯選擇「接下來呢？」' }))
  fireEvent.click(dialog().getByRole('button', { name: '題目與文字' }))
  expect(side().getByText(/加入或移除選項會馬上生效.*「復原」/)).toBeTruthy()
})

const popped = () => new Promise((resolve) => setTimeout(resolve, 20))

test('the back button asks before leaving unsaved changes, and staying keeps them', async () => {
  start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  const back = vi.spyOn(window.history, 'back')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  tick(/買早餐/)
  click('加入流程')

  await act(async () => {
    window.history.back()
    await popped()
  })
  expect(confirm).toHaveBeenCalledWith('流程有還沒儲存的變更，確定要離開嗎？')
  expect(back).toHaveBeenCalledTimes(1)
  expect(screen.getByText('有還沒儲存的變更')).toBeTruthy()
  expect(screen.getByRole('button', { name: /復原/ })).toBeEnabled()

  // Staying keeps the guard: the next press asks again, and a yes goes on back.
  confirm.mockReturnValue(true)
  await act(async () => {
    window.history.back()
    await popped()
  })
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(back).toHaveBeenCalledTimes(3)
})

test('the back button leaves without asking once the changes are saved', async () => {
  const { routes } = start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  const back = vi.spyOn(window.history, 'back')
  const confirm = vi.spyOn(window, 'confirm')
  tick(/買早餐/)
  click('加入流程')
  routes[`PUT ${PATH}`] = SAVED
  click('儲存流程')
  await screen.findByRole('status')

  await act(async () => {
    window.history.back()
    await popped()
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(back).toHaveBeenCalledTimes(2)
})

test('a page that was never changed leaves the history alone', async () => {
  const length = window.history.length
  start({ status: 200, body: FLOW })
  await screen.findByText('接下來呢？')
  expect(window.history.length).toBe(length)
})

// The site with the browser's own history, which is what the back button works on.
function Where() {
  const navigate = useNavigate()
  return (
    <>
      <output data-where>{useLocation().pathname}</output>
      <button type="button" onClick={(event) => navigate(event.currentTarget.value)}>
        前往
      </button>
    </>
  )
}
function site() {
  fakeServer({
    'GET /api/students/1/configurations': CONFIGURATIONS,
    'GET /api/students': STUDENTS,
    [`GET ${PATH}`]: { status: 200, body: FLOW },
  })
  return render(
    <BrowserRouter>
      <Where />
      <Routes>
        <Route path="/students/:studentId/game-flow" element={<GameFlowPage />} />
        <Route path="*" element={<p>別的頁面</p>} />
      </Routes>
    </BrowserRouter>,
  )
}
const where = () => document.querySelector('[data-where]')!.textContent
const visit = (to: string) =>
  act(async () => {
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '前往' })
    button.value = to
    button.click()
  })
const travel = (by: number) =>
  act(async () => {
    window.history.go(by)
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
async function changed(from: string[]) {
  const shown = site()
  for (const each of from) await visit(each)
  await visit('/students/1/game-flow')
  await screen.findByText('接下來呢？')
  tick(/買早餐/)
  click('加入流程')
  return shown
}

test('in the site, staying after the back button keeps the page and leaving goes one page back', async () => {
  await changed(['/a1', '/b1'])
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await travel(-1)
  expect(where()).toBe('/students/1/game-flow')
  expect(screen.getByText('有還沒儲存的變更')).toBeTruthy()

  confirm.mockReturnValue(true)
  await travel(-1)
  expect(where()).toBe('/b1')
  expect(confirm).toHaveBeenCalledTimes(2)
  // Coming forward again shows the page as saved; one step back passes both its entries.
  await travel(1)
  await travel(1)
  expect(where()).toBe('/students/1/game-flow')
  await travel(-1)
  expect(where()).toBe('/b1')
  expect(confirm).toHaveBeenCalledTimes(2)
})

test('going back several pages at once goes where it was told, and the history is left alone', async () => {
  await changed(['/a2', '/b2'])
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await travel(-2)
  expect(where()).toBe('/b2')
  expect(confirm).not.toHaveBeenCalled()
  await travel(1)
  expect(where()).toBe('/students/1/game-flow')
})

test('a page reloaded on its second history entry still asks, and leaving leaves', async () => {
  const first = await changed(['/a3', '/b3'])
  first.unmount()
  site()
  await screen.findByText('接下來呢？')
  const length = window.history.length
  tick(/買早餐/)
  click('加入流程')
  expect(window.history.length).toBe(length)

  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await travel(-1)
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(screen.getByText('有還沒儲存的變更')).toBeTruthy()
  confirm.mockReturnValue(true)
  await travel(-1)
  expect(where()).toBe('/b3')
})

test('leaving by the back button does not also set off the question for closing the tab', async () => {
  await changed(['/a4'])
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  // The page is still mounted and still has changes when the second step back starts.
  vi.spyOn(window.history, 'back').mockImplementation(() => {})
  await travel(-1)
  const leaving = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(leaving)
  expect(leaving.defaultPrevented).toBe(false)
})
