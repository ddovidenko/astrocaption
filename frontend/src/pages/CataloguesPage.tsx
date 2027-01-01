import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router'
import { api, CATALOGUE_KEYS, pageError, type CatalogueDetail, type CatalogueKey, type CatalogueSummary, type ConfigOut, type HealthOut } from '../api'
import Chip from '../Chip'
import { moonPhases } from '../sky'
import CatalogueCard from './CatalogueCard'
import { countLabel, percent } from './catalogueFormat'
import { arcsOf, monthsOf, moonOf, skySettings, SKY_TICK_MS, tonightOf } from './catalogueSky'
import { siteClock, wallClock } from './siteClock'
import MoonGlyph from './MoonGlyph'
import { moonAhead, moonLine, moonPhaseWord, moonSince } from './skyFormat'
import SkyDialog from './SkyDialog'
import { usePageTitle } from '../usePageTitle'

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
 *  visitor with the gallery switched off gets the gallery's own notice and no request.
 *
 *  The owner with an observing site saved (#444) also sees what the sky allows from it: the
 *  page reads the config for the site and the rule, works the catalogue's months out once and
 *  tonight's windows each time it reads the clock (every five minutes while it is in view, and
 *  on coming back to it), and a Tonight chip (`?tonight=1`) narrows whichever view is chosen.
 *  Beside each card that can get high enough is a small button that opens its altitude chart
 *  (`SkyDialog`); it is the card's neighbour in a cell, never inside the card's link.
 *  None of it is the page's main business: a config that cannot be read leaves the grid as it
 *  always was, and a visitor's page never asks. */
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
  // The owner's settings: not read yet, read, or the last read failed. One value, so that a
  // failed re-read cannot leave an old site applied beside the line that says it is not.
  const [config, setConfig] = useState<ConfigOut | 'failed' | null>(null)
  // The settings alone can be asked for again (#453): the catalogue itself was read.
  const [configAttempt, setConfigAttempt] = useState(0)
  // While that asking is under way. The line that offers it stays, with its button: taken
  // away, the button would take the keyboard's focus with it, and a read that never answers
  // would leave nothing on the page to say that Tonight is not applied.
  const [retrying, setRetrying] = useState(false)
  const retryButton = useRef<HTMLButtonElement>(null)
  const tonightChip = useRef<HTMLButtonElement>(null)
  const shownChip = useRef<HTMLButtonElement>(null)
  const sitePicker = useRef<HTMLSelectElement>(null)
  const restoreRetryFocus = useRef(false)
  // What was read, or could not be, belongs to the session it was read in (#453): signed out
  // and in again on this page, the last session's failure is not said of this one's read.
  const [session, setSession] = useState(owner)
  if (session !== owner) {
    setSession(owner)
    setConfig(null)
    setRetrying(false)
  }
  const [now, setNow] = useState(() => new Date())
  // The entry whose altitude chart is open, with the catalogue it was opened in: another
  // catalogue's page has no such dialog.
  const [chartFor, setChartFor] = useState<{ key: CatalogueKey; designation: string } | null>(null)

  useEffect(() => {
    if (!owner) return
    let cancelled = false
    api
      .config()
      .then((fresh) => {
        if (cancelled) return
        restoreRetryFocus.current = retryButton.current !== null && document.activeElement === retryButton.current
        setRetrying(false)
        setConfig(fresh)
        // With the settings, in one step (#453): they may arrive long after the page was
        // opened (a load that failed, and Try again hours later), and the first frame drawn
        // from them must not be of the hour it was opened at.
        setNow(new Date())
      })
      // Without the site the page is the one it always was, and says nothing: the sky is an
      // extra. The one thing it must not do in silence is ignore a Tonight filter the URL asks
      // for; that case has a line of its own below. A lost session is the shell's to handle.
      .catch((err: unknown) => {
        if (cancelled) return
        setRetrying(false)
        if (pageError(err) !== null) setConfig('failed')
      })
    return () => {
      cancelled = true
    }
  }, [owner, attempt, configAttempt])

  // Only hand focus over if removing the retry button left the page body focused. It goes to
  // what the line was about: the Tonight chip for a Tonight the address asked for, else the
  // site picker; and where neither is on the page (no site saved, one site), to the next
  // control there is, so that the keyboard is never left at the top of the page.
  const wantsTonight = params.get('tonight') === '1'
  useLayoutEffect(() => {
    if (!restoreRetryFocus.current) return
    restoreRetryFocus.current = false
    if (document.activeElement !== document.body) return
    const first = wantsTonight ? tonightChip.current : sitePicker.current
    ;(first ?? tonightChip.current ?? sitePicker.current ?? shownChip.current)?.focus()
    // Read at the moment the settings arrive, not followed: the address changing is no retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config])

  // Which of the owner's sites the page plans for (#451): the one the address names, or the
  // default. A way of looking, not a setting: it is never saved.
  const siteParam = params.get('site') || null // an empty one asks for nothing
  const settings = useMemo(() => (owner && config !== 'failed' ? skySettings(config, siteParam) : null), [owner, config, siteParam])
  // The clock is read only while there is something to work out from it, and only in view.
  // Not here at the start: it was read as the settings were adopted, above.
  // It runs for as long as there are settings, whichever site they are for: a tick that
  // started again with each change of site would never come round for a reader who switches.
  const ticking = settings !== null
  useEffect(() => {
    if (!ticking) return
    const read = () => {
      if (document.visibilityState === 'visible') setNow(new Date())
    }
    const tick = window.setInterval(read, SKY_TICK_MS)
    document.addEventListener('visibilitychange', read)
    return () => {
      window.clearInterval(tick)
      document.removeEventListener('visibilitychange', read)
    }
  }, [ticking])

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
  const entries = detail?.entries
  // Whose clock the page's times are read on, and what month and year it is there: the
  // site's, where it has a zone of its own that the browser knows.
  const timeZone = settings?.timeZone ?? null
  const clock = useMemo(() => siteClock(timeZone, now), [timeZone, now])
  const there = useMemo(() => wallClock(clock.zone, now), [clock, now])
  const year = there.year
  const thisMonth = there.month
  const months = useMemo(() => (settings && entries ? monthsOf(entries, settings, year) : null), [settings, entries, year])
  const upTonight = useMemo(() => (settings && entries ? tonightOf(entries, settings, now) : null), [settings, entries, now])
  const arcs = useMemo(() => (settings && entries && upTonight ? arcsOf(entries, settings, now, upTonight) : null), [settings, entries, now, upTonight])
  // Tonight's Moon at the site, and the entries it may affect (#458). Said, never applied:
  // what qualifies tonight is `upTonight`, which knows nothing of it.
  const moon = useMemo(() => (settings && entries && upTonight ? moonOf(entries, settings, now, upTonight) : null), [settings, entries, now, upTonight])
  // Where the Moon is in its month, at the instant its lit part is read at (the middle of what
  // is left of tonight): a full Moon that falls in the coming night is tonight's, not
  // tomorrow's, and the word never contradicts the percentage beside it.
  const phases = useMemo(() => (moon !== null ? moonPhases(moon.night.at) : null), [moon])
  const [sinceShown, setSinceShown] = useState(false)
  const siteTitle = health.site_title
  usePageTitle(detail ? `${detail.title} catalogue` : null, siteTitle)

  const error = (detailError?.key === key ? detailError.message : null) ?? tilesError
  // The chart is of an entry of this catalogue, whether or not the grid's filters still show
  // it. A chart that cannot be shown (another catalogue, a failed load, the settings gone) is
  // closed, not hidden: it must not open by itself when what it needs comes back.
  const charted = chartFor?.key === key ? (entries?.find((e) => e.designation === chartFor.designation) ?? null) : null
  const chartedMonths = charted ? (months?.get(charted.designation) ?? null) : null
  const chart = enabled && known && !error && settings && charted && chartedMonths ? { entry: charted, months: chartedMonths, settings } : null
  // Adjusted while rendering, as React asks for state that follows other state: no effect, and
  // no frame in which the page thinks a chart is open that it is not showing.
  if (chartFor !== null && chart === null) setChartFor(null)

  if (!enabled) {
    return (
      <section className="gallery-off">
        <p className="meta">Nothing to see here yet.</p>
      </section>
    )
  }
  if (!known) return <Navigate to="/catalogues" replace />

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
  // Tonight narrows whichever of the three is chosen. Without a site it is neither drawn nor
  // applied, and the URL's parameter is left as it came.
  // Tonight: what the URL asks for, and whether it can be answered. It is applied once this
  // catalogue's windows are worked out; it is known to mean nothing for a visitor and for an
  // owner whose settings are in and hold no site.
  const askedTonight = params.get('tonight') === '1'
  const onlyTonight = upTonight !== null && askedTonight
  const noSite = !owner || (config !== null && config !== 'failed' && settings === null)
  // What the tiles carry on. Tonight goes with them from the moment the URL asks for it, not
  // only once it is applied: a tile pressed while the page is still loading must not drop it.
  const carried = new URLSearchParams()
  if (show !== 'all') carried.set('show', show)
  if (askedTonight && !noSite) carried.set('tonight', '1')
  // The site goes with them as it came, on the same terms: it means nothing without sites.
  if (siteParam !== null && !noSite) carried.set('site', siteParam)
  // Through the string, not `.size`, which older browsers lack.
  const query = carried.toString()
  const search = query ? `?${query}` : ''
  /** One of the page's choices into the URL, or out of it. */
  const setParam = (name: string, value: string | null) => {
    const out = new URLSearchParams(params)
    if (value === null) out.delete(name)
    else out.set(name, value)
    setParams(out, { replace: true })
  }
  const choose = (next: Show) => setParam('show', next === 'all' ? null : next)
  const toggleTonight = () => setParam('tonight', onlyTonight ? null : '1')
  // The picker is for an owner with more than one site. The default is the address without
  // the parameter.
  const sites = owner && config !== null && config !== 'failed' && settings !== null ? config.observer_sites : []
  const defaultSite = config !== null && config !== 'failed' ? config.observer_default_site : null
  // Choosing a site is asking about its night now, so the clock is read with the choice.
  const planFor = (id: string) => {
    setNow(new Date())
    setParam('site', id === defaultSite ? null : id)
  }
  const list = owner ? '/' : '/gallery'
  const shown =
    detail?.entries.filter(
      (e) => (show === 'all' || (show === 'photographed') === (e.image !== null)) && (!onlyTonight || upTonight.has(e.designation)),
    ) ?? []
  const nothing = onlyTonight ? 'Nothing qualifies tonight.' : show === 'missing' ? 'Every entry is photographed.' : 'Nothing photographed yet.'

  return (
    <>
      {tiles && (
        <nav className="catalogues" aria-label="Catalogues">
          {tiles.map((t) => (
            <Link key={t.key} className="catalogue" to={`/catalogues/${t.key}${search}`} aria-current={t.key === key ? 'page' : undefined}>
              {/* Spaces the eye never sees (the tile lays its pieces out itself): without them a
                  reading of the text alone joins the name, the percentage and the count (#474). */}
              <span className="catalogue-top">
                <span className="catalogue-name">{t.title}</span>
                {t.total !== null && (
                  <>
                    {' '}
                    <span className="catalogue-pct">{percent(t.photographed, t.total)}% complete</span>
                  </>
                )}
              </span>{' '}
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
                {/* One of the three is on, so they are drawn as one control (#509); Tonight
                    narrows whichever it is, so it stays a pill of its own beside them. */}
                <span className="segmented">
                  {(Object.entries(SHOW_LABELS) as [Show, string][]).map(([value, text]) => (
                    <Chip key={value} ref={show === value ? shownChip : undefined} pressed={show === value} onClick={() => choose(value)}>
                      {text}
                    </Chip>
                  ))}
                </span>
                {upTonight !== null && (
                  <Chip ref={tonightChip} className="tonight-chip" pressed={onlyTonight} onClick={toggleTonight}>
                    Tonight
                  </Chip>
                )}
              </div>
            )}
          </div>
          {/* Where the page plans for and tonight's Moon, in one banner (#509): each zone is
              there only when it has something to say, and with neither there is no banner. */}
          {settings !== null && (sites.length > 1 || clock.note !== null || (moon !== null && phases !== null)) && (
            <div className="planning-banner">
            {/* The picker, for more than one site; and whose clock the times are on, when it is
                not simply the reader's, which one site can need said as much as several. */}
            {settings !== null && (sites.length > 1 || clock.note !== null) && (
              <p className="planning">
                {sites.length > 1 && (
                  <label>
                    <span className="planning-label">Planning for</span>{' '}
                    <svg className="planning-pin" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                      <path d="M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                      <circle cx="12" cy="9.5" r="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
                    </svg>
                    <select ref={sitePicker} value={settings.siteId} onChange={(e) => planFor(e.target.value)}>
                      {sites.map((site) => (
                        <option key={site.id} value={site.id}>
                          {site.name}
                        </option>
                      ))}
                    </select>{' '}
                  </label>
                )}
                {/* Always in the line, empty or not: a screen reader announces words put into a
                    region it already knows, not a region that arrives full. */}
                <span className="planning-note" aria-live="polite">
                  {clock.note}
                </span>
              </p>
            )}
            {moon !== null && settings !== null && phases !== null && (
              // Announced when it changes (#501): another site is another Moon line, as it is
              // another clock sentence above. Only the words that changed are read.
              <p className="moon-line" aria-live="polite">
                {/* The line is a button: pressed, it adds how long since the last new and full
                    Moons (a mouse also has them on hover). The drawn Moon is for the eye; the
                    words say the same. */}
                <button
                  type="button"
                  className="moon-more"
                  aria-expanded={sinceShown}
                  // For a mouse, on hover; not while the same words are on the page.
                  title={sinceShown ? undefined : moonSince(phases, moon.night.at, now)}
                  onClick={() => setSinceShown((shown) => !shown)}
                >
                  {/* The drawn Moon and the words it belongs to stay together: on a narrow
                      window the words wrap beside it, and it is never left on a line alone. The
                      dot ends the first part, so that a part that wraps onto the next line does
                      not begin with one. */}
                  <span className="moon-now">
                    <MoonGlyph lit={moon.night.lit} waxing={phases.waxing} south={settings.site.latitude < 0} />
                    <span>{moonLine(moon.night, clock, moonPhaseWord(phases, moon.night.at))} · </span>
                  </span>
                  <span className="moon-ahead">{moonAhead(phases, moon.night.at)}</span>
                </button>
                {/* A space the eye never sees (#448): read as text, the two do not run together. */}
                {sinceShown && (
                  <>
                    {' '}
                    <span className="moon-since">{moonSince(phases, moon.night.at, now)}</span>
                  </>
                )}
              </p>
            )}
            </div>
          )}
          {owner && config === 'failed' && (askedTonight || siteParam !== null) && (
            <p className="meta" aria-live="polite" aria-atomic="true">
              {/* What the address asks for and cannot have: never dropped in silence. Spoken
                  whole when its button changes, so a retry that fails again is heard as the
                  line it is; the button is `aria-disabled`, never `disabled`, while the
                  settings are read, and keeps the focus it was pressed with (#389). */}
              {askedTonight && siteParam !== null
                ? 'Tonight and the site in the address are not applied'
                : askedTonight
                  ? 'Tonight is not applied'
                  : 'The site in the address is not applied'}
              : your settings could not be read.{' '}
              <button
                ref={retryButton}
                className="secondary"
                aria-disabled={retrying}
                onClick={() => {
                  if (retrying) return
                  setRetrying(true)
                  setConfigAttempt((n) => n + 1)
                }}
              >
                {retrying ? 'Trying again…' : 'Try again'}
              </button>
            </p>
          )}
          {shown.length === 0 ? (
            <p className="gallery-empty">{nothing}</p>
          ) : (
            <section className="catalogue-grid" aria-label={detail.title}>
              {shown.map((entry) => {
                const to = `${list}?${new URLSearchParams({ entry: `${key}:${entry.designation}` })}`
                // Without a site the grid's children are the cards themselves, as they always were.
                if (!(settings && months && upTonight)) return <CatalogueCard key={entry.designation} entry={entry} to={to} />
                const entryMonths = months.get(entry.designation) ?? null
                return (
                  <div key={entry.designation} className="catalogue-cell">
                    <CatalogueCard
                      entry={entry}
                      to={to}
                      sky={{
                        tonight: upTonight.get(entry.designation) ?? null,
                        arc: arcs?.get(entry.designation),
                        months: entryMonths,
                        minAltitude: settings.rule.minAltitude,
                        now,
                        thisMonth,
                        clock,
                        moon: moon?.marks.get(entry.designation),
                      }}
                    />
                    {entryMonths !== null && (
                      <button
                        type="button"
                        className="sky-chart-button"
                        aria-label={`Altitude chart for ${entry.designation}`}
                        title="Altitude chart"
                        onClick={() => setChartFor({ key, designation: entry.designation })}
                      >
                        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                          <path d="M1.5 13.5h13M2 10.5c2.6 0 3.2-7 6-7s3.4 7 6 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                    )}
                  </div>
                )
              })}
            </section>
          )}
          {chart && <SkyDialog entry={chart.entry} settings={chart.settings} months={chart.months} onClose={() => setChartFor(null)} />}
        </>
      )}
    </>
  )
}
