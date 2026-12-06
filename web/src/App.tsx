import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { AuthProvider, LoginForm, RequireAuth, useAuth } from './auth.tsx'
import { StudentsPage } from './students.tsx'

function Home() {
  const { teacher, logout } = useAuth()
  return (
    <>
      <header>
        <h1>生活教案</h1>
        <span>{teacher?.username}</span>
        <button type="button" onClick={logout}>
          登出
        </button>
      </header>
      <StudentsPage />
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
            path="*"
            element={
              <RequireAuth>
                <Home />
              </RequireAuth>
            }
          />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}
