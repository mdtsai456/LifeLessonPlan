import { createContext, useContext, useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Navigate } from 'react-router'
import { api, setUnauthenticatedHandler } from './api.ts'

type Teacher = { username: string }

type AuthState = {
  /** undefined while the first check is running; null when not logged in. */
  teacher: Teacher | null | undefined
  /** The session ran out while the teacher was working. */
  expired: boolean
}

type Auth = AuthState & {
  login: (username: string, password: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<Auth | null>(null)

export function useAuth(): Auth {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('useAuth must be used inside AuthProvider')
  return auth
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ teacher: undefined, expired: false })

  useEffect(() => {
    setUnauthenticatedHandler(() =>
      setState((current) => (current.teacher ? { ...current, expired: true } : current)),
    )
    api<Teacher>('/api/auth/me').then(
      (teacher) => setState({ teacher, expired: false }),
      () => setState({ teacher: null, expired: false }),
    )
    return () => setUnauthenticatedHandler(() => {})
  }, [])

  const auth: Auth = {
    ...state,
    async login(username, password) {
      const teacher = await api<Teacher>('/api/auth/login', {
        method: 'POST',
        body: { username, password },
      })
      setState({ teacher, expired: false })
    },
    async logout() {
      await api('/api/auth/logout', { method: 'POST' })
      setState({ teacher: null, expired: false })
    },
  }

  return (
    <AuthContext.Provider value={auth}>
      {children}
      {state.expired && state.teacher && (
        // Shown on top of the page, which stays mounted and keeps its unsaved state.
        <div role="dialog" aria-modal="true" aria-labelledby="relogin-title" className="overlay">
          <div className="card">
            <h2 id="relogin-title">登入已過期，請重新登入</h2>
            <LoginForm fixedUsername={state.teacher.username} />
          </div>
        </div>
      )}
    </AuthContext.Provider>
  )
}

export function LoginForm({ fixedUsername }: { fixedUsername?: string }) {
  const { login } = useAuth()
  const [username, setUsername] = useState(fixedUsername ?? '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await login(username, password)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '登入失敗')
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="login-form">
      <label>
        帳號
        <input
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          readOnly={fixedUsername !== undefined}
          autoComplete="username"
          required
        />
      </label>
      <label>
        密碼
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          required
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>
        登入
      </button>
    </form>
  )
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { teacher } = useAuth()
  if (teacher === undefined) return null
  if (teacher === null) return <Navigate to="/login" replace />
  return children
}
