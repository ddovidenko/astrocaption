import { Fragment } from 'react'
import { Link } from 'react-router'
import type { CatalogueEntry } from '../api'
import type { NightArc, SkyWindow } from '../sky'
import { detailLines } from './catalogueFormat'
import ObjectChart from './ObjectChart'
import { zoneLabelAt, type SiteClock } from './siteClock'
import SkyArc from './SkyArc'
import { arcLabel, MONTH_LETTERS, monthsLabel, neverLine, pathLine, windowLine, type ZoneLabel } from './skyFormat'

/** What the sky says about one entry from the owner's observing site (#444). */
export interface EntrySky {
  /** The window, when the entry meets the owner's rule in what is left of tonight; else null. */
  tonight: SkyWindow | null
  /** The whole night's arc of an entry that qualifies (#509): drawn over its window's lines.
   *  Left out, the card has the lines alone. */
  arc?: NightArc
  /** January first: the months it meets the rule in. Null when it never reaches the minimum
   *  altitude from the site at all. */
  months: boolean[] | null
  minAltitude: number
  /** The instant all of this was worked out for. */
  now: Date
  /** The month it is at the site, from 0, which the strip outlines; and whose clock the
   *  window's times are read on (#451). Left out, both are the device's own, as they always
   *  were: the page passes them for a site on a clock that is not the reader's. */
  thisMonth?: number
  clock?: SiteClock
  /** How far the Moon is, in whole degrees, for an entry it marks tonight (#458): bright,
   *  near and up during the window. Left out for every other entry. */
  moon?: number
}

/** The good months as a strip of twelve, January first: lit ones filled and bold, this month
 *  outlined. One image to a screen reader, which hears the months in words. */
function MonthStrip({ months, thisMonth }: { months: boolean[]; thisMonth: number }) {
  return (
    <span className="sky-months" role="img" aria-label={monthsLabel(months)}>
      {MONTH_LETTERS.map((letter, month) => (
        <span key={month} aria-hidden="true" className={[months[month] && 'lit', month === thisMonth && 'now'].filter(Boolean).join(' ') || undefined}>
          {letter}
        </span>
      ))}
    </span>
  )
}

/** One entry of a catalogue (SPEC § 5.6). Photographed: the newest picture that has it, a
 *  count when there are several, the whole card a link to `to` (the list filtered to this
 *  entry), its designation drawn over the picture. A gap: the same box with a star chart and a
 *  drawing of the kind of object in the picture's place (#509), the designation over it, and no
 *  link. A gap whose object is in one of the owner's images with its label off (#307) shows that
 *  picture dimmed, says so, and links to the image's editor, where the label is switched on.
 *  All carry the same three lines of text.
 *
 *  With `sky` (the owner, with an observing site saved; #444) every kind of card also says what
 *  the sky allows: an entry that qualifies tonight is outlined, wears a "Tonight" pill (and a
 *  "Moon 34°" one beside it when the Moon may affect it, #458) and adds
 *  its window and its path across the sky; every entry shows its good months as a strip of
 *  twelve, read to a screen reader as words, or one line when it never gets high enough. */
export default function CatalogueCard({ entry, to, sky }: { entry: CatalogueEntry; to: string; sky?: EntrySky }) {
  const tonight = sky?.tonight ?? null
  const upTonight = tonight ? ' up-tonight' : ''
  // The pills over the picture: "Tonight", and after it the Moon's for an entry it may affect
  // (#458), with how far away it is. Words apart when read as text ("Tonight Moon 34° away"),
  // by a space and a word the eye does not see. The Moon says nothing about whether the
  // entry qualifies: it is a fact for the owner to weigh.
  const pill = tonight && (
    <span className="pills">
      <span className="tonight-pill">Tonight</span>
      {sky?.moon !== undefined && (
        <>
          {' '}
          <span className="moon-pill">
            Moon {sky.moon}°<span className="visually-hidden"> away</span>
          </span>
        </>
      )}
    </span>
  )
  // Two blocks, the text every card has and what the sky adds: across a row of the grid the
  // first is as tall as the tallest of them, so the month strips sit at one height even when
  // a long name or a detail wraps onto another line (#453; the grid's rows are shared with
  // the cards in styles.css).
  // The window in the card's own words: its line, and what the arc beside it is called.
  const zoneLabel: ZoneLabel = (at) => (sky?.clock ? zoneLabelAt(sky.clock, at) : null)
  const windowWords = tonight && sky ? windowLine(tonight, sky.now, { timeZone: sky.clock?.zone }, zoneLabel) : ''
  const caption = (
    <figcaption>
      <span className="card-text">
        <span className="designation">{entry.designation}</span>
        {entry.name && <span className="common"> · {entry.name}</span>}
        {/* A space before every line (#448): each is a block to the eye, so it is not drawn, but
            a reading of the text alone (a crawler's snippet) otherwise runs them together:
            "Crab NebulaSupernova remnant". */}
        {detailLines(entry).map((line) => (
          <Fragment key={line}>
            {' '}
            <span className="detail">{line}</span>
          </Fragment>
        ))}
      </span>
      {sky && (
        <span className="card-sky">
          {/* The months first, straight after the lines every card has: they are then at one
              height across a row, whichever cards qualify tonight (#455). Tonight's two lines
              come below. */}
          {sky.months === null ? (
            <>
              {' '}
              <span className="detail sky-never">
                {/* A warning mark for the eye; the words are the line's, whole (#509). */}
                <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                  <path d="M12 4l9 16H3zM12 10v5M12 17.5v.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                </svg>
                {neverLine(sky.minAltitude)}
              </span>
            </>
          ) : (
            <MonthStrip months={sky.months} thisMonth={sky.thisMonth ?? sky.now.getMonth()} />
          )}
          {tonight && (
            <span className="sky-tonight">
              {' '}
              <span className="detail sky-window">{windowWords}</span>{' '}
              <span className="sky-path-row">
                {' '}
                <span className="detail sky-path">{pathLine(tonight)}</span>
                {sky.arc && <SkyArc arc={sky.arc} minAltitude={sky.minAltitude} now={sky.now} label={arcLabel(windowWords, sky.arc.transit, sky.now, { timeZone: sky.clock?.zone }, zoneLabel)} />}
              </span>
            </span>
          )}
        </span>
      )}
    </figcaption>
  )
  if (!entry.image && entry.unlabelled) {
    return (
      <Link className={`catalogue-entry gap label-off${upTonight}`} to={`/images/${entry.unlabelled.id}`}>
        <figure>
          <div className="catalogue-frame">
            {pill}
            <img src={entry.unlabelled.thumb_url} alt={entry.unlabelled.title} loading="lazy" />
            <span className="note">In frame, label off</span>
          </div>
          {caption}
        </figure>
      </Link>
    )
  }
  if (!entry.image) {
    return (
      <figure className={`catalogue-entry gap${upTonight}`}>
        <div className="catalogue-frame">
          {pill}
          <ObjectChart type={entry.type} />
          <span className="ghost" aria-hidden="true">
            {entry.designation}
          </span>
        </div>
        {caption}
      </figure>
    )
  }
  return (
    <Link className={`catalogue-entry${upTonight}`} to={to}>
      <figure>
        <div className="catalogue-frame">
          {pill}
          <img src={entry.image.thumb_url} alt={entry.image.title} loading="lazy" />
          {/* The number over the photo too (#509), so a row reads as a catalogue. For the eye:
              the caption says it. */}
          <span className="ghost" aria-hidden="true">
            {entry.designation}
          </span>
          {entry.photos > 1 && <span className="photos">{entry.photos} photos</span>}
        </div>
        {caption}
      </figure>
    </Link>
  )
}
