import { useEffect, useId, useRef, useState } from 'react'
import type { CatalogueEntry } from '../api'
import { horizontal, nightArc, nightCurve, precess, tonight, verdictTonight } from '../sky'
import AltitudeChart from './AltitudeChart'
import type { SkySettings } from './catalogueSky'
import { entryMoon, moonNight } from './moonTonight'
import { siteClock, zoneLabelAt } from './siteClock'
import { meridianWords, monthsLabel, moonDetailLine, nowLine, pathLine, reasonLine, windowLine, windowTimes } from './skyFormat'

/** How often the open dialog reads the clock: the "now" reading is to the minute. */
export const SKY_DIALOG_TICK_MS = 60_000

/** One catalogue object's night from the owner's site (#444, SPEC § 5.6): its altitude curve,
 *  where it is at this minute, the window in which it qualifies or the reason it does not, and
 *  its good months in words. For a site on a clock that is not the reader's (#451) the chart's
 *  hours are the site's and the window is given on both clocks. Everything shown is worked out
 *  from one reading of the clock,
 *  taken on opening, each minute while the tab is in view, and on coming back to it; after dawn
 *  the night drawn is the next one.
 *
 *  A dialog in the page over a dimmed window, as the leave question is: Close has the focus
 *  on opening, Tab stays on it, Escape and a press outside close, and on closing the focus goes
 *  back to what had it (the card's chart button), if that is still there. */
// The chart's place says the sky does not get dark only when there is no night; a night whose
// curve cannot be drawn (none is, today) leaves the place empty and says nothing untrue (#457).
export default function SkyDialog({
  entry,
  settings,
  months,
  onClose,
}: {
  entry: CatalogueEntry
  settings: SkySettings
  /** The entry's good months, January first. The dialog is not opened for "never from here". */
  months: boolean[]
  onClose: () => void
}) {
  const headingId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  const [now, setNow] = useState(() => new Date())

  // Declared before the focus moves in, so it sees where the focus was.
  useEffect(() => {
    const from = document.activeElement
    // Without scrolling: Close is at the foot, and in a window too short to hold the dialog
    // the browser would scroll the heading and the chart out of sight to show it.
    closeRef.current?.focus({ preventScroll: true })
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus()
    }
  }, [])

  useEffect(() => {
    const read = () => {
      if (document.visibilityState === 'visible') setNow(new Date())
    }
    const tick = window.setInterval(read, SKY_DIALOG_TICK_MS)
    document.addEventListener('visibilitychange', read)
    return () => {
      window.clearInterval(tick)
      document.removeEventListener('visibilitychange', read)
    }
  }, [])

  // The latest `onClose` for the one document-level listener (callers pass a fresh arrow each render).
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current()
      else if (e.key === 'Tab') {
        // One thing to focus: Tab stays on it, and brings the focus back in from anywhere else.
        // And into view (#457): in a window so short that the dialog scrolls inside, Close
        // can be below the fold, and the key that reaches for it should show it.
        e.preventDefault()
        closeRef.current?.focus({ preventScroll: true })
        closeRef.current?.scrollIntoView?.({ block: 'nearest' })
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const { site, rule } = settings
  const night = tonight(site, now)
  const verdict = verdictTonight(entry.ra, entry.dec, site, rule, night, now)
  const ofDate = precess(entry.ra, entry.dec, now)
  const where = horizontal(ofDate.ra, ofDate.dec, site, now)
  const points = night ? nightCurve(entry.ra, entry.dec, site, night) : []
  // Whose clock (#451): the site's, where it is not the reader's. Worked out here, from the
  // dialog's own reading of the time, so it follows a daylight-saving change while it is open.
  const clock = siteClock(settings.timeZone, now)
  const there = { timeZone: clock.zone }
  // The chart's name and the one-clock line: the site's times, with its letters when they are
  // not the reader's. Under the chart, a site on another clock gets both, the site's first.
  const summary = verdict.window ? windowLine(verdict.window, now, there, (at) => zoneLabelAt(clock, at)) : reasonLine(verdict.reason, rule)
  // With no window there is no time to hang the letters on, so a note names them: both sets,
  // on the night the site's clock changes under the chart.
  const lettersOf = (n: { start: Date; end: Date }) => {
    const first = zoneLabelAt(clock, n.start)
    const last = zoneLabelAt(clock, n.end)
    return first === last ? first : `${first}, then ${last}`
  }
  // The Moon tonight, and how far it is from this object (#458): for every object, also one
  // the page does not mark, so that the owner can judge. On the dialog's own reading of the
  // clock, as the window is; a time in it is the site's, with its letters, and is not given
  // twice.
  const moon = night === null ? null : moonNight(site, night, now)
  const apart = moon === null ? null : entryMoon(entry.ra, entry.dec, site, moon, verdict.window, now)
  const moonSays = moon !== null && apart !== null ? moonDetailLine(moon, apart.separation, clock) : null
  // The meridian crossing (#509), as the card's arc has it: within the object's window over
  // the whole night, so it is still named, as past, once it is behind. Only beside a window
  // that is left, since it is said on the path's line (and there, not in the chart's name:
  // the line is text a screen reader reads next).
  const transit = night !== null && verdict.window ? nightArc(entry.ra, entry.dec, site, rule.minAltitude, night, verdict.window).transit : null
  const meridian = transit === null ? null : meridianWords(transit, now, there, (at) => zoneLabelAt(clock, at))
  const clockNote =
    clock.label === null ? clock.note : verdict.window === null && night !== null ? `The chart's hours are the site's (${lettersOf(night)}).` : null
  // In three pieces: the two clocks, and the peak as one of its own, which the browser check
  // looks for on a phone held sideways (#498).
  const bothClocks =
    verdict.window && clock.label !== null ? (
      <>
        <span>{windowTimes(verdict.window, now, there)} at the site</span> · <span>{windowTimes(verdict.window, now)} for you</span>
        <span className="sky-peak"> · peak {verdict.window.peak}°</span>
      </>
    ) : null

  return (
    <div
      className="leave-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="panel sky-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <h2 id={headingId}>
          {entry.designation}
          {entry.name && ` · ${entry.name}`}
        </h2>
        {night === null ? (
          <p className="sky-no-night">The sky does not get dark tonight.</p>
        ) : (
          <AltitudeChart
            points={points}
            minAltitude={rule.minAltitude}
            window={verdict.window}
            now={now}
            zone={clock.zone}
            nowAltitude={where.altitude}
            transit={transit}
            // One sentence after another: a reason ends in its own full stop.
            label={`Altitude of ${entry.designation} tonight. ${summary}${moonSays ? `${summary.endsWith('.') ? '' : '.'} ${moonSays}` : ''}`}
          />
        )}
        <p className="sky-now">{nowLine(where)}</p>
        {verdict.window ? (
          <>
            <p className="sky-window">{bothClocks ?? summary}</p>
            <p className="sky-path">
              <span className="sky-compass">{pathLine(verdict.window)}</span>
              {meridian && <span className="sky-meridian"> · {meridian}</span>}
            </p>
          </>
        ) : (
          <p className="sky-reason">{summary}</p>
        )}
        {moonSays !== null && <p className="sky-moon">{moonSays}</p>}
        {/* Whose clock, where the lines above do not already say: times on the reader's own
            for a site whose zone the browser does not know; and the chart's hours on the
            site's when there is no window to print on both. The page's own line is behind
            the dialog. Left out on a phone held sideways, where there is no room for it. */}
        {clockNote !== null && <p className="sky-clock-note">{clockNote}</p>}
        <p className="sky-best">{monthsLabel(months)}</p>
        <div className="actions">
          <button ref={closeRef} type="button" className="secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
