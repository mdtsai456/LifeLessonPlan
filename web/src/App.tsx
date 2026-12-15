import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { AuthProvider, LoginForm, RequireAuth, useAuth } from './auth.tsx'
import { ConfigurationEditor, ConfigurationsPage } from './configurations.tsx'
import { GAME_CARDS, GAME_NAMES } from './games.ts'
import { Layout } from './layout.tsx'
import { LibraryPage } from './library.tsx'
import { LIBRARY } from './library-model.ts'
import { MaterialsPage } from './materials.tsx'
import { StudentsPage } from './students.tsx'

const GameFlowPage = lazy(() =>
  import('./game-flow.tsx').then((module) => ({ default: module.GameFlowPage })),
)

function LoginPage() {
  const { session } = useAuth()
  if (session.status === 'checking') return null
  if (session.status !== 'signedOut') return <Navigate to="/" replace />
  return (
    <main className="login">
      <div className="login-brand">
        <h1>生活教案</h1>
        <ul className="plain" aria-hidden>
          {GAME_CARDS.map(({ type, Icon }) => (
            <li key={type} data-game={type}>
              <Icon weight="fill" aria-hidden />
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
            path={LIBRARY}
            element={
              <RequireAuth>
                <LibraryPage />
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
