import { Shapes, UsersThree } from '@phosphor-icons/react'
import { lazy, Suspense } from 'react'
import type { ReactNode } from 'react'
import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router'
import { AuthProvider, LoginForm, RequireAuth, teacherOf, useAuth } from './auth.tsx'
import { ConfigurationEditor, ConfigurationsPage } from './configurations.tsx'
import { GAME_CARDS, GAME_NAMES } from './games.ts'
import { MaterialsPage } from './materials.tsx'
import { StudentsPage } from './students.tsx'

// The flow editor brings the largest library with it, so it is fetched when first opened.
const GameFlowPage = lazy(() =>
  import('./game-flow.tsx').then((module) => ({ default: module.GameFlowPage })),
)

function Layout({ children }: { children: ReactNode }) {
  const { session, logout } = useAuth()
  return (
    <div className="app">
      <header>
        {/* In one row there is room for the mark only. */}
        <picture>
          <source media="(max-width: 48rem)" srcSet="/itri-mark.png" />
          <img className="logo" src="/itri-logo.png" alt="工業技術研究院" />
        </picture>
        <h1>生活教案</h1>
        <nav>
          <NavLink to="/">
            <UsersThree weight="fill" aria-hidden />
            學生
          </NavLink>
          <NavLink to="/materials">
            <Shapes weight="fill" aria-hidden />
            素材庫
          </NavLink>
        </nav>
        <span>{teacherOf(session)?.username}</span>
        <button type="button" onClick={logout}>
          登出
        </button>
      </header>
      {children}
    </div>
  )
}

function LoginPage() {
  const { session } = useAuth()
  if (session.status === 'checking') return null
  if (session.status !== 'signedOut') return <Navigate to="/" replace />
  return (
    <main className="login">
      <div className="login-brand">
        <h1>生活教案</h1>
        {/* Decoration: the five games, which the form beside it does not depend on. */}
        <ul className="plain" aria-hidden>
          {GAME_CARDS.map(({ type, Icon }) => (
            <li key={type} data-game={type}>
              <Icon weight="fill" />
              {GAME_NAMES[type]}
            </li>
          ))}
        </ul>
      </div>
      <div className="login-side">
        <img className="logo" src="/itri-logo.png" alt="工業技術研究院" />
        <LoginForm />
      </div>
    </main>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/students/:studentId/configurations"
            element={
              <RequireAuth>
                <Layout>
                  <ConfigurationsPage />
                </Layout>
              </RequireAuth>
            }
          />
          <Route
            path="/students/:studentId/game-flow"
            element={
              <RequireAuth>
                <Layout>
                  <Suspense
                    fallback={
                      <main>
                        <p className="loading">載入中…</p>
                      </main>
                    }
                  >
                    <GameFlowPage />
                  </Suspense>
                </Layout>
              </RequireAuth>
            }
          />
          <Route
            path="/students/:studentId/configurations/new"
            element={
              <RequireAuth>
                <Layout>
                  <ConfigurationEditor />
                </Layout>
              </RequireAuth>
            }
          />
          <Route
            path="/configurations/:configurationId"
            element={
              <RequireAuth>
                <Layout>
                  <ConfigurationEditor />
                </Layout>
              </RequireAuth>
            }
          />
          <Route
            path="/materials"
            element={
              <RequireAuth>
                <Layout>
                  <MaterialsPage />
                </Layout>
              </RequireAuth>
            }
          />
          <Route
            path="*"
            element={
              <RequireAuth>
                <Layout>
                  <StudentsPage />
                </Layout>
              </RequireAuth>
            }
          />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}
