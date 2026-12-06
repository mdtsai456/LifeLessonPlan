import type { ReactNode } from 'react'
import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router'
import { AuthProvider, LoginForm, RequireAuth, useAuth } from './auth.tsx'
import { MaterialsPage } from './materials.tsx'
import { StudentsPage } from './students.tsx'

function Layout({ children }: { children: ReactNode }) {
  const { teacher, logout } = useAuth()
  return (
    <>
      <header>
        <h1>生活教案</h1>
        <nav>
          <NavLink to="/">學生</NavLink>
          <NavLink to="/materials">素材庫</NavLink>
        </nav>
        <span>{teacher?.username}</span>
        <button type="button" onClick={logout}>
          登出
        </button>
      </header>
      {children}
    </>
  )
}

function LoginPage() {
  const { teacher } = useAuth()
  if (teacher === undefined) return null
  if (teacher) return <Navigate to="/" replace />
  return (
    <main className="card">
      <h1>生活教案</h1>
      <LoginForm />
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
