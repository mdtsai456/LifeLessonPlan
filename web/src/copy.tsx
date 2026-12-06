import { useRef, useState } from 'react'
import { api, ApiError } from './api.ts'

export type CopyTarget = { id: number; code: string; display_name: string }
type Result = { student_id: number; ok: boolean; error?: { code: string; message: string } }

/**
 * Choose target students, send one copy request, and show what happened to each.
 * Targets that already have a game flow can be sent again to replace it.
 */
export function CopyPanel(props: {
  title: string
  path: string
  students: CopyTarget[]
  onClose: () => void
}) {
  const [chosen, setChosen] = useState<number[]>([])
  const [results, setResults] = useState<Result[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Kept across retries after a network failure, renewed once the server answers.
  const key = useRef<string | null>(null)

  async function send(targets: number[], replace: boolean) {
    setBusy(true)
    setError('')
    key.current ??= crypto.randomUUID()
    try {
      const answer = await api<{ results: Result[] }>(props.path, {
        method: 'POST',
        body: { target_student_ids: targets, ...(replace ? { replace_existing: true } : {}) },
        idempotencyKey: key.current,
      })
      key.current = null
      setResults(answer.results)
    } catch (caught) {
      if (caught instanceof ApiError) key.current = null
      setError(caught instanceof ApiError ? caught.message : '連線失敗，請再試一次')
    } finally {
      setBusy(false)
    }
  }

  const nameOf = (id: number) =>
    props.students.find((student) => student.id === id)?.display_name ?? `學生 ${id}`
  const failed = results?.filter((result) => !result.ok) ?? []
  const replaceable = failed
    .filter((result) => result.error?.code === 'game_flow_exists')
    .map((result) => result.student_id)

  return (
    <section className="panel" aria-label={props.title}>
      <h3>{props.title}</h3>
      {error && <p role="alert">{error}</p>}
      {busy ? (
        <p>複製中…</p>
      ) : results ? (
        <>
          <p role="status">
            成功 {results.length - failed.length} 位、失敗 {failed.length} 位
          </p>
          <ul className="plain">
            {failed.map((result) => (
              <li key={result.student_id}>
                {nameOf(result.student_id)}：{result.error?.message}
              </li>
            ))}
          </ul>
          {replaceable.length > 0 && (
            <button className="primary" type="button" onClick={() => send(replaceable, true)}>
              取代這 {replaceable.length} 位的既有流程
            </button>
          )}
        </>
      ) : (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={chosen.length === props.students.length}
              onChange={(event) =>
                setChosen(event.target.checked ? props.students.map((student) => student.id) : [])
              }
            />
            全選
          </label>
          {props.students.map((student) => (
            <label key={student.id} className="check">
              <input
                type="checkbox"
                checked={chosen.includes(student.id)}
                onChange={(event) =>
                  setChosen(
                    event.target.checked
                      ? [...chosen, student.id]
                      : chosen.filter((id) => id !== student.id),
                  )
                }
              />
              {student.display_name}（{student.code}）
            </label>
          ))}
          <button
            className="primary"
            type="button"
            disabled={chosen.length === 0}
            onClick={() => send(chosen, false)}
          >
            複製給 {chosen.length} 位學生
          </button>
        </>
      )}
      <button type="button" disabled={busy} onClick={props.onClose}>
        關閉
      </button>
    </section>
  )
}
