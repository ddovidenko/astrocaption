import { useEffect, useState } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router'
import { api, CATALOGUE_KEYS, pageError, type CatalogueDetail, type CatalogueKey, type CatalogueSummary, type HealthOut } from '../api'
import Chip from '../Chip'
import CatalogueCard from './CatalogueCard'
import { countLabel, percent } from './catalogueFormat'

/** The grid's three views, in chip order. */
const SHOW_LABELS = { all: 'All', photographed: 'Photographed', missing: 'Missing' }
type Show = keyof typeof SHOW_LABELS

function showOf(value: string | null): Show {
  return value !== null && value in SHOW_LABELS ? (value as Show) : 'all'
}

/** The Catalogues section (SPEC § 5.6): a tile per catalogue with its completion, and every
 *  entry of the chosen one in catalogue order, a photo where one exists and a gap where none
 *  does. One page for both audiences, as the gallery is: signed in it reads the owner's routes
 *  (every solved image), signed out the public ones (published images, and only what the two
 *  Config switches allow). The URL is the page's only state: the catalogue is the path
 *  (`/catalogues` is Messier) and the All / Photographed / Missing choice is `?show=`. A
 *  visitor with the gallery switched off gets the gallery's own notice and no request. */
export default function CataloguesPage({ health }: { health: HealthOut }) {
  const owner = health.authenticated
  const enabled = owner || health.public_gallery_enabled
  const { key: param } = useParams()
  const key = (param ?? CATALOGUE_KEYS[0]) as CatalogueKey
  const known = CATALOGUE_KEYS.includes(key)
  const [params, setParams] = useSearchParams()
  // Each answer is kept with what it answers, so a late one for the catalogue just left is
  // simply not the current one. A failure is dropped by the next good answer to the same
  // question, and Try again asks both again. A 401 that ends the session sets no error: the
  // shell is already on its way to the sign-in page (`pageError`).
  const [attempt, setAttempt] = useState(0)
  const [tiles, setTiles] = useState<CatalogueSummary[] | null>(null)
  const [tilesError, setTilesError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<{ key: CatalogueKey; detail: CatalogueDetail } | null>(null)
  const [detailError, setDetailError] = useState<{ key: CatalogueKey; message: string } | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    api
      .catalogues(owner)
      .then((list) => {
        if (cancelled) return
        setTiles(list)
        setTilesError(null)
      })
      .catch((err: unknown) => {
        if (!cancelled) setTilesError(pageError(err))
      })
    return () => {
      cancelled = true
    }
  }, [enabled, owner, attempt])

  useEffect(() => {
    if (!enabled || !known) return
    let cancelled = false
    api
      .catalogue(key, owner)
      .then((detail) => {
        if (cancelled) return
        setLoaded({ key, detail })
        setDetailError(null)
      })
      .catch((err: unknown) => {
        const message = cancelled ? null : pageError(err)
        if (message !== null) setDetailError({ key, message })
      })
    return () => {
      cancelled = true
    }
  }, [enabled, known, key, owner, attempt])

  const detail = loaded?.key === key ? loaded.detail : null
  const siteTitle = health.site_title
  const title = detail?.title
  useEffect(() => {
    if (!title) return
    document.title = `${title} catalogue · ${siteTitle}`
    return () => {
      document.title = siteTitle
    }
  }, [title, siteTitle])

  if (!enabled) {
    return (
      <section className="gallery-off">
        <p className="meta">Nothing to see here yet.</p>
      </section>
    )
  }
  if (!known) return <Navigate to="/catalogues" replace />

  const error = (detailError?.key === key ? detailError.message : null) ?? tilesError
  if (error) {
    return (
      <p className="error">
        {error}{' '}
        <button
          className="secondary"
          onClick={() => {
            setTilesError(null)
            setDetailError(null)
            setAttempt((n) => n + 1)
          }}
        >
          Try again
        </button>
      </p>
    )
  }

  // The chips are drawn whenever gaps are in the response: always for the owner, for a visitor
  // only while the owner shows missing entries. Without them the URL's choice does not apply.
  const chips = owner || detail?.show_missing === true
  const show = chips ? showOf(params.get('show')) : 'all'
  const search = show === 'all' ? '' : `?show=${show}`
  const choose = (next: Show) => {
    const out = new URLSearchParams(params)
    if (next === 'all') out.delete('show')
    else out.set('show', next)
    setParams(out, { replace: true })
  }
  const list = owner ? '/' : '/gallery'
  const shown = detail?.entries.filter((e) => show === 'all' || (show === 'photographed') === (e.image !== null)) ?? []

  return (
    <>
      {tiles && (
        <nav className="catalogues" aria-label="Catalogues">
          {tiles.map((t) => (
            <Link key={t.key} className="catalogue" to={`/catalogues/${t.key}${search}`} aria-current={t.key === key ? 'page' : undefined}>
              <span className="catalogue-top">
                <span className="catalogue-name">{t.title}</span>
                {t.total !== null && <span className="catalogue-pct">{percent(t.photographed, t.total)}%</span>}
              </span>
              {t.total !== null && (
                <span className="bar">
                  <span style={{ width: `${percent(t.photographed, t.total)}%` }} />
                </span>
              )}
              <span className="catalogue-count">{countLabel(t.photographed, t.total)}</span>
            </Link>
          ))}
        </nav>
      )}
      {detail === null ? (
        <p className="meta">Loading…</p>
      ) : (
        <>
          <div className="section-head">
            <h2>
              {detail.title} <span className="count">· {countLabel(detail.photographed, detail.total)}</span>
            </h2>
            {chips && (
              <div className="chips" role="group" aria-label="Show">
                {(Object.entries(SHOW_LABELS) as [Show, string][]).map(([value, text]) => (
                  <Chip key={value} pressed={show === value} onClick={() => choose(value)}>
                    {text}
                  </Chip>
                ))}
              </div>
            )}
          </div>
          {shown.length === 0 ? (
            <p className="gallery-empty">{show === 'missing' ? 'Every entry is photographed.' : 'Nothing photographed yet.'}</p>
          ) : (
            <section className="catalogue-grid" aria-label={detail.title}>
              {shown.map((entry) => (
                <CatalogueCard
                  key={entry.designation}
                  entry={entry}
                  to={`${list}?${new URLSearchParams({ entry: `${key}:${entry.designation}` })}`}
                />
              ))}
            </section>
          )}
        </>
      )}
    </>
  )
}
