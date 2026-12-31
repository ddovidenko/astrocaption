import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { straysNote } from './straysNote'
import { foldedName, MAX_SITE_NAME, MAX_SITES, newSiteId, newSiteKey, OBSERVER_LIMITS, type SiteDraft } from './configForm'
import RemoveUsed from './RemoveUsed'
import { deviceTimeZone, timeZoneOptions } from './timeZones'

/** What the page can ask of the panel. */
export interface SitesPanelHandle {
  /** Give up on a device location still on its way (and one that is held): the page was put
   *  back to what is saved, and an answer after that is not wanted (#446). */
  abandon(): void
}

const LEAD_NOTE =
  'Where you observe from. The Catalogues page uses the site you pick there to show what can be photographed. ' +
  'Visitors see none of it unless you switch it on under Photo details.'
/** What the panel says of sites config.json holds that the server did not read (#488): an
 *  entry that is not a site, one past the cap, old coordinates beside the list. Only a hand
 *  edit of the file gets here. The list a save sends replaces the stored one, so they go with
 *  the next save of the sites: said before it happens, by count alone. */
function unreadNote(count: number): string {
  return count === 1
    ? '1 site in config.json was not read and is not shown. Saving a change to the sites will remove it from the file. The server log says why.'
    : `${count} sites in config.json were not read and are not shown. Saving a change to the sites will remove them from the file. The server log says why.`
}
const NO_GEOLOCATION = 'This browser does not offer a location here.'
const REFUSED = 'Location access was refused. Enter the coordinates by hand.'
const FAILED = 'Could not get a location. Enter the coordinates by hand.'
const SAME_NAME = 'Another site has this name.'
/** GeolocationPositionError.PERMISSION_DENIED. */
const PERMISSION_DENIED = 1
/** How long the button waits for the device. The browser's own timeout does not run while its
 *  permission question is open, and a question dismissed unanswered is never answered at all. */
export const LOCATE_GIVE_UP_MS = 20_000

/** A typed coordinate as the line shows it: two decimals, a true minus; as typed while it is
 *  not a number. */
function shown(typed: string): string {
  const value = typed.trim() === '' ? NaN : Number(typed)
  return Number.isFinite(value) ? value.toFixed(2).replace('-', '−') : typed
}

/** The config page's Observing sites panel (#451, SPEC § 8). The sites, the default and the
 *  rule are the page's: they are saved by its one Save. Each site is a line (name, the default
 *  marked, coordinates, its clock); Edit opens that site's fields under its line, one site at
 *  a time, and Done (on the line, and again under the fields) shuts them. Which is open is the panel's own business, not the form's.
 *
 *  A site with something wrong (a blank or repeated name, half a position, a number out of
 *  range) cannot be closed: its fields are then on the page, where the browser's own check
 *  can stop a save and point at the one that is wrong. A new site is such a site until it
 *  has a position.
 *
 *  The device's location fills the site that was open when it was asked for, rounded to two
 *  decimals (about a kilometre: enough for the sky, and no more of the owner's address than
 *  that is kept), even if that site has been closed since; a site removed meanwhile takes the
 *  request with it. The browser's permission question can stay open across another action
 *  (#446): an answer that arrives while a save runs is held, the button still waiting, and
 *  reaches the page through `onLate` once the save has finished, as an unsaved change that is
 *  not the owner's edit of that moment. A Discard abandons the request, through `abandon()`.
 *
 *  Nothing here is ever `disabled`: a button that cannot be used is `aria-disabled` and does
 *  nothing, so the browser never takes the focus from a control that was just pressed (#389). */
export default function ObservingSitesPanel({
  sites,
  defaultSite,
  savedIds,
  unread,
  strays = 0,
  use = {},
  rule,
  onSites,
  onRule,
  onLate,
  busy,
  ref,
}: {
  sites: SiteDraft[]
  defaultSite: string
  /** The ids of the sites as they are saved. A site with one of them keeps it for good: it is
   *  what a bookmark of the Catalogues page names. A site not saved yet takes its id from its
   *  name as that is typed, so it is saved as "namibia", not as the "new-site" it was added
   *  as; and no site is given the id of a saved one, even one removed and not yet saved so. */
  savedIds: readonly string[]
  /** How many sites config.json holds that the server could not read (#488); 0 as a rule. */
  unread: number
  /** Photos whose site this list does not hold: a save of the list clears it from them. */
  strays?: number
  /** How many photos carry each saved site, by id (#510): removing one of them asks first. */
  use?: Readonly<Record<string, number>>
  rule: { minAltitude: string; minMinutes: string }
  /** An edit of the owner's: the whole list as it now is, and the default's id ('' with none). */
  onSites: (sites: SiteDraft[], defaultSite: string) => void
  onRule: (field: 'minAltitude' | 'minMinutes', value: string) => void
  /** A device location that was held through a save, now that the save has finished: for the
   *  site with this key. */
  onLate: (siteKey: string, latitude: string, longitude: string) => void
  busy: boolean
  ref?: Ref<SitesPanelHandle>
}) {
  /** The key of the site whose fields are showing. One that is no longer in the list (it was
   *  removed, or the page was put back to what is saved) reads as none. Sites are known here
   *  by their keys throughout, never by their ids: a new site's id changes as it is named. */
  const [openKey, setOpenKey] = useState<string | null>(null)
  const open = sites.find((site) => site.key === openKey) ?? null
  /** The site a device location is being asked for, and what the last asking said, of which site. */
  const [locating, setLocating] = useState<string | null>(null)
  const [message, setMessage] = useState<{ of: string; text: string } | null>(null)
  /** A location that arrived during a save, kept until the save has finished. */
  const [held, setHeld] = useState<{ of: string; latitude: string; longitude: string } | null>(null)
  const giveUp = useRef<number | undefined>(undefined)
  /** The request whose answer still counts. One that was given up on, or that the panel has
   *  outlived, answers late into nothing. */
  const current = useRef(0)
  const fields = useRef<HTMLDivElement>(null)
  const nameBox = useRef<HTMLInputElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  /** Each site's Edit / Done button on its line, by the site's key. */
  const lineButtons = useRef(new Map<string, HTMLButtonElement>())
  /** What to do once the next draw is on the page: the focus follows a site added, removed,
   *  or closed by the Done under its fields (which leaves the page with them). */
  const after = useRef<'select-name' | 'focus-add' | { line: string } | null>(null)
  // The latest list and save state, for an answer that arrives long after it was asked for.
  const latest = useRef({ sites, defaultSite, busy })
  useEffect(() => {
    latest.current = { sites, defaultSite, busy }
  })

  // The zones are some four hundred, each named through Intl: listed when a site is first opened.
  const anyOpen = open !== null
  const zones = useMemo(() => (anyOpen ? timeZoneOptions(new Date()) : []), [anyOpen])
  const zoneOptions = open && open.timeZone && !zones.some((zone) => zone.value === open.timeZone) ? [{ value: open.timeZone, label: open.timeZone }, ...zones] : zones

  // A name another site has is the open site's to change. Said at its field, by the browser.
  const sameName = open !== null && sites.some((site) => site.key !== open.key && foldedName(site.name) === foldedName(open.name))
  const blankName = open !== null && open.name.trim() === ''
  useEffect(() => {
    nameBox.current?.setCustomValidity(sameName ? SAME_NAME : blankName ? 'Give the site a name.' : '')
  })

  useEffect(() => {
    if (after.current === 'select-name') {
      nameBox.current?.focus()
      nameBox.current?.select()
    } else if (after.current === 'focus-add') {
      addButton.current?.focus()
    } else if (after.current !== null) {
      lineButtons.current.get(after.current.line)?.focus()
    }
    after.current = null
  })

  useEffect(() => {
    if (busy || held === null) return
    // After the save's own answer has been put on the page, not in the same breath.
    const timer = window.setTimeout(() => {
      if (latest.current.sites.some((site) => site.key === held.of)) onLate(held.of, held.latitude, held.longitude)
      setHeld(null)
      setLocating(null)
    }, 0)
    return () => window.clearTimeout(timer)
    // `onLate` is the page's and new on every draw; only the save ending or a location
    // arriving is a reason to act.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, held])

  /** End whatever asking is under way: its answer, if one comes, goes nowhere. */
  const forget = () => {
    current.current += 1
    window.clearTimeout(giveUp.current)
    setHeld(null)
    setLocating(null)
  }
  useImperativeHandle(
    ref,
    () => ({
      abandon() {
        forget()
        setMessage(null)
      },
    }),
    [],
  )
  useEffect(
    () => () => {
      window.clearTimeout(giveUp.current)
      current.current += 1
    },
    [],
  )

  /** Whether the open site can be left: every field of it is one the browser accepts. A field
   *  that is not is shown, in the browser's own words. */
  const settled = () => {
    const wrong = [...(fields.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select') ?? [])].find((el) => !el.checkValidity())
    wrong?.reportValidity()
    return wrong === undefined
  }

  const change = (key: string, over: Partial<Omit<SiteDraft, 'key' | 'id'>>) => {
    if (('latitude' in over || 'longitude' in over) && message?.of === key) setMessage(null) // done by hand (#459)
    const site = sites.find((one) => one.key === key)
    if (!site) return
    // A site not saved yet is known to the Catalogues address by its name: its id follows
    // what is typed, and the default follows the id.
    let id = site.id
    if (over.name !== undefined && !savedIds.includes(site.id)) {
      const others = sites.filter((one) => one.key !== key).map((one) => one.id)
      id = newSiteId(over.name, [...others, ...savedIds])
    }
    onSites(
      sites.map((one) => (one.key === key ? { ...one, ...over, id } : one)),
      defaultSite === site.id ? id : defaultSite,
    )
  }

  /** Open the site, or shut it if it is the open one (`fromFoot`: by the Done under its
   *  fields). What the last asking said of a site was read while it was open: it goes when
   *  the site is left, and is not said again under the list. */
  const toggle = (key: string, fromFoot = false) => {
    if (open !== null && !settled()) return
    if (open !== null && message?.of === open.key) setMessage(null)
    setOpenKey(open?.key === key ? null : key)
    if (fromFoot) after.current = { line: key }
  }

  const add = () => {
    if (busy || sites.length >= MAX_SITES) return
    if (open !== null && !settled()) return
    const key = newSiteKey()
    const id = newSiteId('New site', [...sites.map((site) => site.id), ...savedIds])
    onSites([...sites, { key, id, name: 'New site', latitude: '', longitude: '', timeZone: '', publicCoordinates: false }], sites.length === 0 ? id : defaultSite)
    setOpenKey(key)
    after.current = 'select-name'
  }

  const remove = (key: string) => {
    if (busy) return
    if (locating === key || held?.of === key) forget()
    if (message?.of === key) setMessage(null)
    const gone = sites.find((site) => site.key === key)
    const left = sites.filter((site) => site.key !== key)
    onSites(left, gone?.id === defaultSite ? (left[0]?.id ?? '') : defaultSite)
    setOpenKey(null)
    after.current = 'focus-add'
  }

  const makeDefault = (id: string) => {
    if (busy) return
    onSites(sites, id)
  }

  const locate = (key: string) => {
    if (busy || locating !== null) return
    // On a page not served securely a browser refuses without asking anyone; say what is true.
    const geolocation = window.isSecureContext === false ? undefined : navigator.geolocation
    if (!geolocation) {
      setMessage({ of: key, text: NO_GEOLOCATION })
      return
    }
    const mine = ++current.current
    /** Ends this request's wait; false when it is no longer the one being waited for.
     *  With `stillWaiting` the button goes on saying so: the answer is being held. */
    const done = (stillWaiting = false) => {
      if (current.current !== mine) return false
      current.current += 1
      window.clearTimeout(giveUp.current)
      if (!stillWaiting) setLocating(null)
      return true
    }
    setLocating(key)
    setMessage(null)
    giveUp.current = window.setTimeout(() => {
      if (done()) setMessage({ of: key, text: FAILED })
    }, LOCATE_GIVE_UP_MS)
    geolocation.getCurrentPosition(
      ({ coords }) => {
        const now = latest.current
        if (!done(now.busy)) return
        // Through a number, so a west or south value that rounds to nothing reads "0.00", not "-0.00".
        const rounded = (degrees: number) => (Math.round(degrees * 100) / 100 + 0).toFixed(2)
        const found = { latitude: rounded(coords.latitude), longitude: rounded(coords.longitude) }
        if (now.busy) {
          setHeld({ of: key, ...found }) // a save is running: after it (#446)
          return
        }
        if (!now.sites.some((site) => site.key === key)) return // removed since
        onSites(
          now.sites.map((site) => (site.key === key ? { ...site, ...found } : site)),
          now.defaultSite,
        )
      },
      (error) => {
        if (!done()) return
        setMessage({ of: key, text: error.code === PERMISSION_DENIED ? REFUSED : FAILED })
      },
      { timeout: 10_000, maximumAge: 600_000 },
    )
  }

  const full = sites.length >= MAX_SITES
  // One location is asked for at a time. Another site's button says whose it is waiting for;
  // and what the asking said of a site that is not open (it was closed meanwhile) is said
  // under the list, by that site's name, not kept for whenever it is next opened.
  const waitingFor = locating === null ? null : (sites.find((site) => site.key === locating) ?? null)
  const elsewhere = message !== null && message.of !== open?.key ? sites.find((site) => site.key === message.of) : undefined

  return (
    <section className="panel">
      <h2>Observing sites</h2>
      <p className="field-note panel-lead">{LEAD_NOTE}</p>
      {unread > 0 && <p className="notice site-unread">{unreadNote(unread)}</p>}
      {strays > 0 && <p className="notice site-unread">{straysNote(strays, 'site')}</p>}
      {sites.length === 0 ? (
        <p className="field-note site-none">No site yet.</p>
      ) : (
        <ul className="site-list">
          {sites.map((site) => {
            const isOpen = open?.key === site.key
            return (
              <li key={site.key}>
                <div className="site-line">
                  <span className="site-name">{site.name}</span>{' '}
                  {site.id === defaultSite && (
                    <>
                      <span className="site-default">Default</span>{' '}
                    </>
                  )}
                  <span className="site-where">
                    {shown(site.latitude)}, {shown(site.longitude)} · {site.timeZone || "this device's clock"}
                    {site.publicCoordinates && ' · coordinates public'}
                  </span>{' '}
                  <button
                    type="button"
                    className="secondary"
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? 'Done editing' : 'Edit'} ${site.name}`}
                    ref={(el) => {
                      if (el) lineButtons.current.set(site.key, el)
                      else lineButtons.current.delete(site.key)
                    }}
                    onClick={() => toggle(site.key)}
                  >
                    {isOpen ? 'Done' : 'Edit'}
                  </button>
                </div>
                {isOpen && (
                  <div className="site-fields" ref={fields}>
                    <label className="field">
                      <span className="field-label">Name</span>
                      <input ref={nameBox} type="text" required maxLength={MAX_SITE_NAME} value={site.name} onChange={(e) => change(site.key, { name: e.target.value })} />
                    </label>
                    <div className="row2">
                      <label className="field">
                        <span className="field-label">Latitude</span>
                        <input
                          type="number"
                          required
                          min={OBSERVER_LIMITS.latitude[0]}
                          max={OBSERVER_LIMITS.latitude[1]}
                          step="any"
                          value={site.latitude}
                          onChange={(e) => change(site.key, { latitude: e.target.value })}
                        />
                        <span className="field-note">Degrees, −90 to 90. South is negative.</span>
                      </label>
                      <label className="field">
                        <span className="field-label">Longitude</span>
                        <input
                          type="number"
                          required
                          min={OBSERVER_LIMITS.longitude[0]}
                          max={OBSERVER_LIMITS.longitude[1]}
                          step="any"
                          value={site.longitude}
                          onChange={(e) => change(site.key, { longitude: e.target.value })}
                        />
                        <span className="field-note">Degrees, −180 to 180. West is negative.</span>
                      </label>
                    </div>
                    <label className="field">
                      <span className="field-label">Time zone</span>
                      <select value={site.timeZone} onChange={(e) => change(site.key, { timeZone: e.target.value })}>
                        <option value="">This device's clock ({deviceTimeZone()})</option>
                        {zoneOptions.map((zone) => (
                          <option key={zone.value} value={zone.value}>
                            {zone.label}
                          </option>
                        ))}
                      </select>
                      <span className="field-note">Whose clock this site's times are read on.</span>
                    </label>
                    {/* Whether a visitor may be shown where this is (#510): this site's alone. */}
                    <label className="field checkbox">
                      <span>
                        <input type="checkbox" checked={site.publicCoordinates} onChange={(e) => change(site.key, { publicCoordinates: e.target.checked })} /> Visitors
                        may see the coordinates
                      </span>
                      <span className="field-note">Only on photos taken here, and only while site names are shown. Leave it off for a home address.</span>
                    </label>
                    <div className="actions">
                      {/* Where the typing ends, the way on: the same as Done on the line above.
                          It shuts the site; saving is the page's Save changes, as for every panel. */}
                      <button type="button" className="secondary" onClick={() => toggle(site.key, true)}>
                        Done
                      </button>
                      <button type="button" className="secondary" aria-disabled={busy || locating !== null} onClick={() => locate(site.key)}>
                        {locating === site.key ? 'Locating…' : waitingFor ? `Locating ${waitingFor.name}…` : "Use this device's location"}
                      </button>
                      {site.id !== defaultSite && (
                        <button type="button" className="secondary" aria-disabled={busy} onClick={() => makeDefault(site.id)}>
                          Make default
                        </button>
                      )}
                      <RemoveUsed
                        noun="site"
                        count={savedIds.includes(site.id) ? (use[site.id] ?? 0) : 0}
                        busy={busy}
                        onRemove={() => remove(site.key)}
                      />
                      {/* Spoken when it changes, but not a second role="status": the page's one status region is the unsaved-changes bar (#351). */}
                      <span className="field-note site-message" aria-live="polite">
                        {message?.of === site.key ? message.text : ''}
                      </span>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <p className="field-note site-elsewhere" aria-live="polite">
        {elsewhere ? `${elsewhere.name}: ${message!.text}` : ''}
      </p>
      <div className="actions site-add">
        <button ref={addButton} type="button" className="secondary" aria-disabled={busy || full} onClick={add}>
          + Add a site
        </button>
        {full && <span className="field-note">At most {MAX_SITES} sites.</span>}
      </div>
      <h3 className="site-rule-heading">What counts, at every site</h3>
      <div className="row2">
        <label className="field">
          <span className="field-label">Minimum altitude</span>
          <input
            type="number"
            required
            min={OBSERVER_LIMITS.altitude[0]}
            max={OBSERVER_LIMITS.altitude[1]}
            step="1"
            value={rule.minAltitude}
            onChange={(e) => onRule('minAltitude', e.target.value)}
          />
          <span className="field-note">Degrees above the horizon, 0 to 89.</span>
        </label>
        <label className="field">
          <span className="field-label">Minimum time above it</span>
          <input
            type="number"
            required
            min={OBSERVER_LIMITS.minutes[0]}
            max={OBSERVER_LIMITS.minutes[1]}
            step="1"
            value={rule.minMinutes}
            onChange={(e) => onRule('minMinutes', e.target.value)}
          />
          <span className="field-note">Minutes, 1 to 720.</span>
        </label>
      </div>
    </section>
  )
}
