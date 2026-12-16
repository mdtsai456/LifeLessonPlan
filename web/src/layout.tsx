import { Shapes, UsersThree } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import { NavLink } from 'react-router'
import { teacherOf, useAuth } from './auth.tsx'

/**
 * The sidebar every signed-in page shares. The material library puts its own entry in place of
 * the link to it (`library`), and its tags under the menu (`aside`).
 */
export function Layout({
  children,
  library,
  aside,
}: {
  children: ReactNode
  library?: ReactNode
  aside?: ReactNode
}) {
  const { session, logout } = useAuth()
  return (
    <div className="app">
      <header className={aside ? 'with-tags' : undefined}>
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
          {library ?? (
            <NavLink to="/materials">
              <Shapes weight="fill" aria-hidden />
              素材庫
            </NavLink>
          )}
        </nav>
        {aside}
        <span>{teacherOf(session)?.username}</span>
        {/* `data-leaves`: a page with unsaved changes asks before this goes on (leaving.ts). */}
        <button type="button" data-leaves onClick={logout}>
          登出
        </button>
      </header>
      {children}
    </div>
  )
}
