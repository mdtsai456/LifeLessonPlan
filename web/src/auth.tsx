import { createContext, useContext, useEffect, useReducer, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Navigate } from 'react-router'
import { api, setUnauthenticatedHandler } from './api.ts'

type Teacher = { username: string }

/**
 * Whether a teacher is signed in.
 *
 *   checking ──checked──▶ signedIn ──expired──▶ expired
 *       └─────checked──▶ signedOut
 *
 * `expired` is a session that ran out while the teacher was working; it remembers whose it
 * was. From any state, `loggedIn` leads to `signedIn` and `loggedOut` to `signedOut`.
 */
export type Session =
  | { status: 'checking' }
  | { status: 'signedOut' }
  | { status: 'signedIn'; teacher: Teacher }
  | { status: 'expired'; teacher: Teacher }

export type SessionEvent =
  | { type: 'checked'; teacher: Teacher | null }
  | { type: 'expired' }
  | { type: 'loggedIn'; teacher: Teacher }
  | { type: 'loggedOut' }

export function step(state: Session, event: SessionEvent): Session {
  switch (event.type) {
    case 'checked':
      if (state.status !== 'checking') return state
      return event.teacher
        ? { status: 'signedIn', teacher: event.teacher }
        : { status: 'signedOut' }
    case 'expired':
      return state.status === 'signedIn' ? { status: 'expired', teacher: state.teacher } : state
    case 'loggedIn':
      return { status: 'signedIn', teacher: event.teacher }
    case 'loggedOut':
      return { status: 'signedOut' }
  }
}

export function teacherOf(session: Session): Teacher | null {
  return session.status === 'signedIn' || session.status === 'expired' ? session.teacher : null
}

type Auth = {
  session: Session
  login: (username: string, password: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<Auth | null>(null)
const SignInsContext = createContext(0)

/** How many times the teacher has signed in since the page opened; it rises after `expired`. */
export function useSignIns(): number {
  return useContext(SignInsContext)
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('useAuth must be used inside AuthProvider')
  return auth
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, dispatch] = useReducer(step, { status: 'checking' })
  const [signIns, setSignIns] = useState(0)

  useEffect(() => {
    setUnauthenticatedHandler(() => dispatch({ type: 'expired' }))
    api<Teacher>('/api/auth/me').then(
      (teacher) => dispatch({ type: 'checked', teacher }),
      () => dispatch({ type: 'checked', teacher: null }),
    )
    return () => setUnauthenticatedHandler(() => {})
  }, [])

  const auth: Auth = {
    session,
    async login(username, password) {
      const teacher = await api<Teacher>('/api/auth/login', {
        method: 'POST',
        body: { username, password },
      })
      dispatch({ type: 'loggedIn', teacher })
      setSignIns((count) => count + 1)
    },
    async logout() {
      // Out either way: a session that has already run out has nothing left to end.
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {})
      dispatch({ type: 'loggedOut' })
    },
  }

  return (
    <AuthContext.Provider value={auth}>
      <SignInsContext.Provider value={signIns}>{children}</SignInsContext.Provider>
      {session.status === 'expired' && (
        <div role="dialog" aria-modal="true" aria-labelledby="relogin-title" className="overlay">
          <div className="card">
            <h2 id="relogin-title">登入已過期，請重新登入</h2>
            <LoginForm fixedUsername={session.teacher.username} />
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
  const [form, setForm] = useState<
    { status: 'idle'; error: string | null } | { status: 'submitting' }
  >({ status: 'idle', error: null })

  async function submit(event: FormEvent) {
    event.preventDefault()
    setForm({ status: 'submitting' })
    try {
      await login(username, password)
    } catch (caught) {
      setForm({ status: 'idle', error: caught instanceof Error ? caught.message : '登入失敗' })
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
      {form.status === 'idle' && form.error && <p role="alert">{form.error}</p>}
      <button type="submit" disabled={form.status === 'submitting'}>
        登入
      </button>
    </form>
  )
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { session } = useAuth()
  if (session.status === 'checking') return null
  if (session.status === 'signedOut') return <Navigate to="/login" replace />
  return children
}
