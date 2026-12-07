import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router'
import { Student as StudentIcon, UsersThree } from '@phosphor-icons/react'
import { api, ApiError } from './api.ts'
import { useArrival } from './arrival.ts'

type Student = { id: number; code: string; display_name: string }
type Listing = { items: Student[]; max_students: number }

const MAX_NAME_LENGTH = 50

function messageOf(error: unknown) {
  return error instanceof ApiError ? error.message : '連線失敗，請再試一次'
}

export function StudentsPage() {
  const [listing, setListing] = useState<Listing | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null)
  // One key per submission: kept across retries after a network failure so the
  // server creates the student only once, and renewed once the server answers.
  const createKey = useRef<string | null>(null)
  const [pasted, setPasted] = useState('')
  const [notice, setNotice] = useState('')
  const pasteKey = useRef<string | null>(null)
  const arrival = useArrival()

  useEffect(() => {
    api<Listing>('/api/students').then(setListing, (caught) => setError(messageOf(caught)))
  }, [])

  /** Runs one request at a time and reports its error; returns whether it succeeded. */
  async function run(action: () => Promise<void>) {
    if (busy) return false
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      return true
    } catch (caught) {
      setError(messageOf(caught))
      return false
    } finally {
      setBusy(false)
    }
  }

  if (!listing)
    return <main>{error ? <p role="alert">{error}</p> : <p className="loading">載入中…</p>}</main>

  const { items, max_students } = listing
  const setItems = (next: Student[]) => setListing({ items: next, max_students })
  const full = items.length >= max_students

  function create(event: FormEvent) {
    event.preventDefault()
    run(async () => {
      createKey.current ??= crypto.randomUUID()
      try {
        const student = await api<Student>('/api/students', {
          method: 'POST',
          body: { display_name: newName },
          idempotencyKey: createKey.current,
        })
        createKey.current = null
        setItems([...items, student])
        setNewName('')
      } catch (caught) {
        if (caught instanceof ApiError) createKey.current = null
        throw caught
      }
    })
  }

  const pastedNames = pasted
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')

  function createMany(event: FormEvent) {
    event.preventDefault()
    const tooLong = pastedNames.findIndex((name) => name.length > MAX_NAME_LENGTH)
    if (tooLong !== -1) {
      setNotice('')
      setError(`第 ${tooLong + 1} 個名稱超過 ${MAX_NAME_LENGTH} 個字：${pastedNames[tooLong]}`)
      return
    }
    run(async () => {
      pasteKey.current ??= crypto.randomUUID()
      try {
        const created = await api<{ items: Student[] }>('/api/students/batch', {
          method: 'POST',
          body: { display_names: pastedNames },
          idempotencyKey: pasteKey.current,
        })
        pasteKey.current = null
        setItems([...items, ...created.items])
        setPasted('')
        setNotice(`已建立 ${created.items.length} 位學生`)
      } catch (caught) {
        if (caught instanceof ApiError) pasteKey.current = null
        throw caught
      }
    })
  }

  function rename(event: FormEvent) {
    event.preventDefault()
    if (!editing) return
    run(async () => {
      const student = await api<Student>(`/api/students/${editing.id}`, {
        method: 'PATCH',
        body: { display_name: editing.name },
      })
      setItems(items.map((item) => (item.id === student.id ? student : item)))
      setEditing(null)
    })
  }

  function remove(student: Student) {
    const sure = window.confirm(
      `確定刪除「${student.display_name}」（${student.code}）嗎？\n這位學生的遊戲配置與流程會一併刪除，代碼不會再使用。`,
    )
    if (!sure) return
    run(async () => {
      await api(`/api/students/${student.id}`, { method: 'DELETE' })
      setItems(items.filter((item) => item.id !== student.id))
    })
  }

  return (
    <main>
      <h2>
        學生（{items.length} / {max_students}）
      </h2>
      <form onSubmit={create} className="row">
        <input
          aria-label="新學生的顯示名稱"
          placeholder="顯示名稱"
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          disabled={full}
          required
        />
        <button type="submit" disabled={busy || full}>
          新增學生
        </button>
      </form>
      <details>
        <summary>貼上名單</summary>
        <form onSubmit={createMany}>
          <textarea
            aria-label="名單，一行一個顯示名稱"
            placeholder="一行一個顯示名稱"
            rows={6}
            value={pasted}
            onChange={(event) => setPasted(event.target.value)}
          />
          <button type="submit" disabled={busy || pastedNames.length === 0}>
            建立 {pastedNames.length} 位學生
          </button>
        </form>
      </details>
      {full && <p>已達人數上限，刪除學生後才能新增。</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {items.length === 0 && (
        <p className="empty">
          <UsersThree weight="fill" aria-hidden />
          還沒有學生。在上方輸入名稱新增一位，或用「貼上名單」一次建立全班。
        </p>
      )}
      <ul className="students" {...arrival}>
        {items.map((student) => (
          <li key={student.id}>
            {editing?.id === student.id ? (
              <form onSubmit={rename} className="row">
                <input
                  aria-label={`${student.code} 的顯示名稱`}
                  value={editing.name}
                  onChange={(event) => setEditing({ id: student.id, name: event.target.value })}
                  autoFocus
                  required
                />
                <button className="primary" type="submit" disabled={busy}>
                  儲存
                </button>
                <button type="button" onClick={() => setEditing(null)}>
                  取消
                </button>
              </form>
            ) : (
              <div className="row">
                <span className="avatar">
                  <StudentIcon weight="fill" aria-hidden />
                </span>
                <span className="name">{student.display_name}</span>
                <code>{student.code}</code>
                <Link to={`/students/${student.id}/configurations`}>遊戲配置</Link>
                <Link to={`/students/${student.id}/game-flow`}>遊戲流程</Link>
                <button
                  type="button"
                  onClick={() => setEditing({ id: student.id, name: student.display_name })}
                >
                  改名
                </button>
                <button
                  className="danger"
                  type="button"
                  disabled={busy}
                  onClick={() => remove(student)}
                >
                  刪除
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </main>
  )
}
