import { useEffect, useId, useRef, useState } from 'react'
import type { CatalogueEntry } from '../api'
import { horizontal, nightArc, nightCurve, precess, tonight, verdictTonight } from '../sky'
import AltitudeChart from './AltitudeChart'
import ObjectChart from './ObjectChart'
import type { SkySettings } from './catalogueSky'
import { entryMoon, moonNight } from './moonTonight'
import { useSheetSwipe } from './sheetSwipe'
import { siteClock, zoneLabelAt } from './siteClock'
import { clockTime, durationWords, monthsLabel, moonDetailLine, nowLine, pathLine, reasonLine, windowLine, windowTimes } from './skyFormat'

/** How often the open dialog reads the clock: the "now" reading is to the minute. */
export const SKY_DIALOG_TICK_MS = 60_000

/** One catalogue object's night from the owner's site (#444, SPEC § 5.6): its altitude curve,
 *  where it is at this minute, the window in which it qualifies or the reason it does not, and
 *  its good months in words. For a site on a clock that is not the reader's (#451) the chart's
 *  hours are the site's and the window is given on both clocks. Laid out (#509) as a head
 *  (the entry's picture or its star chart, its name and what it is), three tiles (the imaging
 *  window; the meridian crossing, or the window's peak where it does not cross in it; the
 *  Moon), the chart, and a foot of the short lines beside Close; a phone held upright has it
 *  as a sheet at the foot of the window, which a swipe down closes (`useSheetSwipe`), one held
 *  sideways as lines beside the chart. Everything shown is worked out from one reading of the clock,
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
  const sheetRef = useRef<HTMLDivElement>(null)
  useSheetSwipe(sheetRef, onClose)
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
  // The meridian crossing (#509), as the card's arc has it: within the stretch the window is
  // the rest of, so it is still named, as past, once it is behind. Its tile says when and how
  // high, on the site's clock with its letters; the true crossing, so never "flip".
  const transit = night !== null && verdict.window ? nightArc(entry.ra, entry.dec, site, rule.minAltitude, night, verdict.window).transit : null
  const transitLetters = transit === null ? null : zoneLabelAt(clock, transit)
  const transitSays =
    transit === null
      ? null
      : `${Math.round(horizontal(ofDate.ra, ofDate.dec, site, transit).altitude)}° at ${clockTime(transit, there)}${transitLetters ? ` ${transitLetters}` : ''}`
  // How long the window is, from now on for one under way.
  const length = verdict.window ? `${durationWords(verdict.window.end.getTime() - Math.max(verdict.window.start.getTime(), now.getTime()))} above ${rule.minAltitude}°` : null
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
  // On one clock the same: the times, and the peak as a piece of its own. The tiles leave the
  // peak to the crossing's; the sideways phone, which has no tiles, shows it here.
  const PEAK = ' · peak '
  const oneClock = summary.includes(PEAK) ? (
    <>
      {summary.slice(0, summary.indexOf(PEAK))}
      <span className="sky-peak">{summary.slice(summary.indexOf(PEAK))}</span>
    </>
  ) : (
    summary
  )
  // The Moon's line begins with its name, which its tile's label already says.
  const moonWord = moonSays?.startsWith('Moon ') ? 'Moon ' : ''
  const about = [
    entry.type,
    entry.constellation,
    entry.magnitude === null ? null : `mag\u00a0${entry.magnitude.toFixed(1)}${entry.magnitude_band === 'B' ? '\u00a0(B)' : ''}`,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div
      className="leave-backdrop sky-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={sheetRef} className="panel sky-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <div className="sky-head">
          <span className="sky-thumb" aria-hidden="true">
            {entry.image ? <img src={entry.image.thumb_url} alt="" /> : <ObjectChart type={entry.type} />}
          </span>
          <div className="sky-title">
            <h2 id={headingId}>
              {entry.designation}
              {entry.name && ` · ${entry.name}`}
            </h2>{' '}
            {about && <p className="sky-about">{about}</p>}
          </div>{' '}
          {verdict.window && <span className="sky-pill">Visible tonight</span>}
        </div>
        <div className="sky-tiles">
          <div className="sky-tile">
            <span className="sky-tile-label">Imaging window</span>{' '}
            {verdict.window ? (
              <>
                <p className="sky-window">{bothClocks ?? oneClock}</p> <p className="sky-tile-sub sky-length">{length}</p>
              </>
            ) : (
              <p className="sky-reason">{summary}</p>
            )}
          </div>{' '}
          {verdict.window && (
            <div className="sky-tile sky-tile-transit">
              <span className="sky-tile-label">Meridian</span> <p className="sky-transit">{transitSays ?? `Peak ${verdict.window.peak}°`}</p>{' '}
              <p className="sky-tile-sub">
                {transit === null ? 'No crossing in tonight’s window' : transit.getTime() < now.getTime() ? 'Crossed the meridian' : 'Crosses the meridian'}
              </p>
            </div>
          )}{' '}
          {moonSays !== null && (
            <div className="sky-tile">
              <span className="sky-tile-label">Moon</span>{' '}
              <p className="sky-moon">
                {moonWord && <span className="sky-moon-word">{moonWord}</span>}
                {moonSays.slice(moonWord.length)}
              </p>
            </div>
          )}
        </div>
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
        <div className="sky-bottom">
          <div className="sky-foot">
            <p className="sky-now">{nowLine(where)}</p> {verdict.window && <p className="sky-path">{pathLine(verdict.window)}</p>}{' '}
            {/* Whose clock, where the lines above do not already say: times on the reader's own
                for a site whose zone the browser does not know; and the chart's hours on the
                site's when there is no window to print on both. The page's own line is behind
                the dialog. Left out on a phone held sideways, where there is no room for it. */}
            {clockNote !== null && <p className="sky-clock-note">{clockNote}</p>} <p className="sky-best">{monthsLabel(months)}</p>
          </div>
          <div className="actions">
            <button ref={closeRef} type="button" className="secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
