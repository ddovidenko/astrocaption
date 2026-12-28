import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { OBSERVER_LIMITS } from './configForm'

/** What the page can ask of the panel. */
export interface SitePanelHandle {
  /** Give up on a device location still on its way (and one that is held): the page was put
   *  back to what is saved, and an answer after that is not wanted (#446). */
  abandon(): void
}

/** The panel's part of the config form, as the page holds it: all as typed. */
export interface SiteValues {
  latitude: string
  longitude: string
  minAltitude: string
  minMinutes: string
}

const LEAD_NOTE =
  'Where you observe from, and how high for how long an object must be to count. The Catalogues page uses this to ' +
  'show what can be photographed. Visitors never see any of it.'
const NO_GEOLOCATION = 'This browser does not offer a location here.'
const REFUSED = 'Location access was refused. Enter the coordinates by hand.'
const FAILED = 'Could not get a location. Enter the coordinates by hand.'
/** GeolocationPositionError.PERMISSION_DENIED. */
const PERMISSION_DENIED = 1
/** How long the button waits for the device. The browser's own timeout does not run while its
 *  permission question is open, and a question dismissed unanswered is never answered at all. */
export const LOCATE_GIVE_UP_MS = 20_000

/** The config page's Observing site panel (#444, SPEC § 8). The four values are the page's:
 *  they are saved by its one Save. A site is both coordinates or neither, so each is required
 *  once the other is typed, and the page's own check stops a half-entered one. The device's
 *  location is rounded to two decimals, about a kilometre: enough for the sky, and no more of
 *  the owner's address than that is kept.
 *
 *  The browser's permission question can stay open across another action (#446). A location
 *  that arrives while a save runs is held, the button still waiting, and fills the fields
 *  once the save has finished, as an unsaved change: put in under the save it would be wiped
 *  by what the save brings back, with nothing said. It reaches the page through `onLate`
 *  and not `onChange`: it is not the owner's edit of that moment, and must not clear what the
 *  save has just said (why it failed, for one). A Discard abandons the request with the rest
 *  of what was not saved, through `abandon()`; the fields themselves stay, and the focus the
 *  page hands back to one of them with them (#351).
 *
 *  Nothing here is ever `disabled`: the fields stay as the page's others do during a save, and
 *  a button that cannot be used is `aria-disabled` and does nothing, so the browser never takes
 *  the focus from a control that was just pressed (#389). */
export default function ObservingSitePanel({
  values,
  onChange,
  onLate,
  busy,
  ref,
}: {
  values: SiteValues
  onChange: (field: keyof SiteValues, value: string) => void
  /** A device location that was held through a save, now that the save has finished. */
  onLate: (latitude: string, longitude: string) => void
  busy: boolean
  ref?: Ref<SitePanelHandle>
}) {
  const [locating, setLocating] = useState(false)
  const [message, setMessage] = useState('')
  const giveUp = useRef<number | undefined>(undefined)
  /** The request whose answer still counts. One that was given up on, or that the panel has
   *  outlived, answers late into nothing: it must not overwrite what was typed since, nor end
   *  the wait of the request that followed it. */
  const current = useRef(0)
  /** A location that arrived during a save, kept until the save has finished. */
  const [held, setHeld] = useState<{ latitude: string; longitude: string } | null>(null)
  const saving = useRef(busy)
  useEffect(() => {
    saving.current = busy
  }, [busy])
  useEffect(() => {
    if (busy || held === null) return
    // After the save's own answer has been put on the page, not in the same breath.
    const timer = window.setTimeout(() => {
      onLate(held.latitude, held.longitude)
      setHeld(null)
      setLocating(false)
    }, 0)
    return () => window.clearTimeout(timer)
    // `onLate` is the page's and new on every draw; only the save ending or a location
    // arriving is a reason to act.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, held])
  const noSite = values.latitude.trim() === '' && values.longitude.trim() === ''
  useImperativeHandle(
    ref,
    () => ({
      abandon() {
        current.current += 1 // whatever is on its way answers into nothing
        window.clearTimeout(giveUp.current)
        setHeld(null)
        setLocating(false)
        setMessage('')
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

  /** The owner's own edit of a coordinate. What the last attempt at a device location said
   *  ("Enter the coordinates by hand.") has been done, so it goes (#459). */
  const edit = (field: 'latitude' | 'longitude', value: string) => {
    setMessage('')
    onChange(field, value)
  }

  const locate = () => {
    if (busy || locating) return
    // On a page not served securely a browser refuses without asking anyone; say what is true.
    const geolocation = window.isSecureContext === false ? undefined : navigator.geolocation
    if (!geolocation) {
      setMessage(NO_GEOLOCATION)
      return
    }
    const mine = ++current.current
    /** Ends this request's wait; false when it is no longer the one being waited for.
     *  With `stillWaiting` the button goes on saying so: the answer is being held. */
    const done = (stillWaiting = false) => {
      if (current.current !== mine) return false
      current.current += 1
      window.clearTimeout(giveUp.current)
      if (!stillWaiting) setLocating(false)
      return true
    }
    setLocating(true)
    setMessage('')
    giveUp.current = window.setTimeout(() => {
      if (done()) setMessage(FAILED)
    }, LOCATE_GIVE_UP_MS)
    geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!done(saving.current)) return
        // Through a number, so a west or south value that rounds to nothing reads "0.00", not "-0.00".
        const rounded = (degrees: number) => (Math.round(degrees * 100) / 100 + 0).toFixed(2)
        const found = { latitude: rounded(coords.latitude), longitude: rounded(coords.longitude) }
        if (saving.current) {
          setHeld(found) // a save is running: after it (#446)
          return
        }
        onChange('latitude', found.latitude)
        onChange('longitude', found.longitude)
      },
      (error) => {
        if (!done()) return
        setMessage(error.code === PERMISSION_DENIED ? REFUSED : FAILED)
      },
      { timeout: 10_000, maximumAge: 600_000 },
    )
  }

  return (
    <section className="panel">
      <h2>Observing site</h2>
      <p className="field-note panel-lead">{LEAD_NOTE}</p>
      <div className="row2">
        <label className="field">
          <span className="field-label">Latitude</span>
          <input
            type="number"
            min={OBSERVER_LIMITS.latitude[0]}
            max={OBSERVER_LIMITS.latitude[1]}
            step="any"
            required={!noSite}
            value={values.latitude}
            onChange={(e) => edit('latitude', e.target.value)}
          />
          <span className="field-note">Degrees, −90 to 90. South is negative.</span>
        </label>
        <label className="field">
          <span className="field-label">Longitude</span>
          <input
            type="number"
            min={OBSERVER_LIMITS.longitude[0]}
            max={OBSERVER_LIMITS.longitude[1]}
            step="any"
            required={!noSite}
            value={values.longitude}
            onChange={(e) => edit('longitude', e.target.value)}
          />
          <span className="field-note">Degrees, −180 to 180. West is negative.</span>
        </label>
      </div>
      <div className="actions">
        <button type="button" className="secondary" aria-disabled={busy || locating} onClick={locate}>
          {locating ? 'Locating…' : "Use this device's location"}
        </button>
        <button
          type="button"
          className="secondary"
          aria-disabled={busy || noSite}
          onClick={() => {
            if (busy || noSite) return
            edit('latitude', '')
            edit('longitude', '')
          }}
        >
          Clear
        </button>
        {/* Spoken when it changes, but not a second role="status": the page's one status region is the unsaved-changes bar (#351). */}
        <span className="field-note site-message" aria-live="polite">
          {message}
        </span>
      </div>
      <div className="row2 site-rule">
        <label className="field">
          <span className="field-label">Minimum altitude</span>
          <input
            type="number"
            required
            min={OBSERVER_LIMITS.altitude[0]}
            max={OBSERVER_LIMITS.altitude[1]}
            step="1"
            value={values.minAltitude}
            onChange={(e) => onChange('minAltitude', e.target.value)}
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
            value={values.minMinutes}
            onChange={(e) => onChange('minMinutes', e.target.value)}
          />
          <span className="field-note">Minutes, 1 to 720.</span>
        </label>
      </div>
    </section>
  )
}
