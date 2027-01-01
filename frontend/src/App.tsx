import { useCallback, useEffect, useState } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router'
import { api, describeError, setUnauthorizedHandler, type HealthOut } from './api'
import EditorPage from './editor/EditorPage'
import CataloguesPage from './pages/CataloguesPage'
import ConfigPage from './pages/ConfigPage'
import GalleryImageRoute from './pages/GalleryImageRoute'
import GalleryPage from './pages/GalleryPage'
import ImagesPage from './pages/ImagesPage'
import LoginPage from './pages/LoginPage'
import PasswordPanel from './pages/PasswordPanel'
import SetupPage from './pages/SetupPage'

/** Where the header's version leads (#384). */
const PROJECT_URL = 'https://github.com/ddovidenko/astrocaption'

/** The two full-window pages lay `<main>` out themselves, and styles.css puts the site header
 *  away around them (always for the gallery viewer, on a compact screen for the editor). */
function mainClass(pathname: string): string | undefined {
  if (pathname.startsWith('/images/')) return 'editor-main'
  if (/^\/gallery\/[^/]+\/?$/.test(pathname)) return 'viewer-main'
  return undefined
}

export default function App() {
  const [health, setHealth] = useState<HealthOut | null>(null)
  // Two banners with two owners (#40): `healthError` belongs to refreshHealth, which clears it
  // on the next good read, and `actionError` to logout. The images page re-reads health every
  // 3 s, so a shared message would lose a sign-out failure within one tick.
  const [healthError, setHealthError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const navigate = useNavigate()
  const { pathname } = useLocation()

  /** Re-read health and hand it back, so a caller can act on what the server actually says
   *  instead of on the state it hoped for. Null means the call failed (the banner says why). */
  const refreshHealth = useCallback(async (): Promise<HealthOut | null> => {
    try {
      const fresh = await api.health()
      setHealth(fresh)
      setHealthError(null)
      return fresh
    } catch (err) {
      setHealthError(describeError(err))
      return null
    }
  }, [])

  useEffect(() => {
    // Inlined rather than `void refreshHealth()`: react-hooks/set-state-in-effect flags the
    // call even though its setState sits behind an await (re-checked for #40).
    let cancelled = false
    api
      .health()
      .then((h) => {
        if (!cancelled) {
          setHealth(h)
          setHealthError(null)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setHealthError(describeError(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      // Ask the server what is true now rather than patching `authenticated: false` onto a
      // stale copy: config_error and setup_required may have moved on too.
      void refreshHealth()
      navigate('/login', { replace: true, state: { sessionEnded: true } })
    })
    return () => setUnauthorizedHandler(null)
  }, [navigate, refreshHealth])

  useEffect(() => {
    if (health?.site_title) document.title = health.site_title
  }, [health])

  async function logout() {
    try {
      await api.logout()
    } catch (err) {
      setActionError(`Could not sign out: ${describeError(err)}. You are still signed in.`)
      return
    }
    const fresh = await refreshHealth()
    if (fresh && !fresh.authenticated) {
      setActionError(null)
      navigate('/login', { replace: true })
    } else if (fresh) {
      setActionError('Could not sign out: the browser kept the session cookie. You are still signed in.')
    }
    // fresh === null: the health banner already says why the read failed.
  }

  return (
    <>
      <header>
        {/* Decoration beside the site's own title (#509): the icon the browser tab already shows. */}
        <img className="logo" src="/icon-192.png" alt="" width="32" height="32" />
        <h1>
          <Link to="/">{health?.site_title ?? 'AstroCaption'}</Link>
        </h1>
        {health?.version && (
          <a className="version" href={PROJECT_URL} target="_blank" rel="noopener noreferrer">
            v{health.version}
          </a>
        )}
        {health && !health.setup_required && (
          <nav>
            {health.authenticated ? (
              <>
                <NavLink to="/" end>
                  Images
                </NavLink>
                <NavLink to="/gallery">Gallery</NavLink>
                <NavLink to="/catalogues">Catalogues</NavLink>
                <NavLink to="/config">Config</NavLink>
              </>
            ) : (
              <>
                {/* A visitor's two sections exist only while the gallery is on (§ 5.6). */}
                {health.public_gallery_enabled && (
                  <>
                    <NavLink to="/gallery">Gallery</NavLink>
                    <NavLink to="/catalogues">Catalogues</NavLink>
                  </>
                )}
                <NavLink to="/login">Log in</NavLink>
              </>
            )}
          </nav>
        )}
        {/* Outside the nav so a phone can keep it on the title's row, with the four links on a
            row of their own (#317). */}
        {health && !health.setup_required && health.authenticated && (
          <button className="secondary logout" onClick={() => void logout()}>
            Log out
          </button>
        )}
      </header>
      <main className={mainClass(pathname)}>
        {(actionError ?? healthError) && (
          <p className="error">
            {actionError ?? healthError}{' '}
            {!health && (
              <button className="secondary" onClick={() => void refreshHealth()}>
                Try again
              </button>
            )}
          </p>
        )}
        {health && (
          <Routes>
            <Route path="/setup" element={<SetupPage health={health} refreshHealth={refreshHealth} />} />
            <Route path="/login" element={<LoginPage health={health} refreshHealth={refreshHealth} />} />
            <Route
              path="/"
              element={
                <Guard health={health} requireAuth={false}>
                  {health.authenticated ? (
                    <ImagesPage health={health} refreshHealth={refreshHealth} />
                  ) : (
                    <GalleryPage health={health} />
                  )}
                </Guard>
              }
            />
            <Route
              path="/gallery"
              element={
                <Guard health={health} requireAuth={false}>
                  <GalleryPage health={health} />
                </Guard>
              }
            />
            <Route
              path="/gallery/:ref"
              element={
                <Guard health={health} requireAuth={false}>
                  <GalleryImageRoute siteTitle={health.site_title} owner={health.authenticated} />
                </Guard>
              }
            />
            <Route
              path="/catalogues/:key?"
              element={
                <Guard health={health} requireAuth={false}>
                  <CataloguesPage health={health} />
                </Guard>
              }
            />
            <Route
              path="/config"
              element={
                <Guard health={health}>
                  {/* Two independent forms, side by side in `main`'s grid: a failed
                      /api/config must not take the password form down with it. */}
                  <ConfigPage refreshHealth={refreshHealth} />
                  <PasswordPanel />
                </Guard>
              }
            />
            <Route
              path="/images/:id"
              element={
                <Guard health={health}>
                  <EditorPage />
                </Guard>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        )}
      </main>
    </>
  )
}

/** Setup first, always; then sign-in, unless `requireAuth` is false (the public routes, which
 *  render for both a visitor and the signed-in owner). */
function Guard({
  health,
  requireAuth = true,
  children,
}: {
  health: HealthOut
  requireAuth?: boolean
  children: React.ReactNode
}) {
  if (health.setup_required) return <Navigate to="/setup" replace />
  if (requireAuth && !health.authenticated) return <Navigate to="/login" replace />
  return children
}
