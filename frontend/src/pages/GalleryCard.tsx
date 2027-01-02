import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { GalleryItem } from '../api'
import { entryDesignation } from './listQuery'

/** The gallery's hover-to-reveal picture (SPEC § 5.5): `plain` underneath, `annotated` on top,
 *  faded in while a mouse hovers. The reveal is a mouse's alone: a finger cannot hover, so a tap
 *  follows the link to the viewer at once (#386), where the labels are a switch. Both bitmaps
 *  keep the same box, so the swap never reflows the grid. `frame` picks the box's aspect ratio: `'image'`
 *  (the default) uses the item's own width/height so the box
 *  matches the picture; `'uniform'` (used by the grid) leaves no inline aspect ratio and lets the
 *  CSS give every card the same box, with a portrait picture letterboxed inside on the black
 *  background rather than making its card taller than its neighbours. */
export default function GalleryCard({
  item,
  plain,
  annotated,
  to,
  frame = 'image',
  edit,
  children,
}: {
  item: GalleryItem
  plain: string
  annotated: string
  to: string
  frame?: 'uniform' | 'image'
  /** The photo's editor, for the owner alone (#535): a pencil over the picture's corner. */
  edit?: string
  children?: ReactNode
}) {
  const [revealed, setRevealed] = useState(false)

  const onPointerEnter = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') setRevealed(true)
  }
  const onPointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') setRevealed(false)
  }

  // The card is not one link (#535): the picture and its words open the photo, each chip
  // lists the photos of its object, and the owner's pencil opens the editor.
  const entries = item.entries ?? []
  const more = entries.length - CHIPS
  return (
    <article className="gallery-card">
      <Link className="gallery-link" to={to} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
        <figure className="gallery-picture">
          <div className="gallery-frame" style={frame === 'image' ? { aspectRatio: `${item.width} / ${item.height}` } : undefined}>
            <img src={plain} alt={item.title} loading="lazy" />
            <img
              className={revealed ? 'overlay revealed' : 'overlay'}
              src={annotated}
              alt={`${item.title}, annotated`}
              loading="lazy"
            />
          </div>
          {children && <figcaption>{children}</figcaption>}
        </figure>
      </Link>
      {edit && (
        <Link className="card-edit" to={edit} aria-label={`Edit ${item.title}`} title="Edit">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Link>
      )}
      {entries.length > 0 && (
        <ul className="card-chips" aria-label="Objects in this photo">
          {entries.slice(0, CHIPS).map((entry) => (
            <li key={entry}>
              <Link className="card-chip" to={`/gallery?${new URLSearchParams({ entry }).toString()}`}>
                {entryDesignation(entry)}
              </Link>
            </li>
          ))}
          {more > 0 && (
            <li className="card-chip-more" title={entries.slice(CHIPS).map(entryDesignation).join(', ')}>
              +{more}
              <span className="visually-hidden"> more</span>
            </li>
          )}
        </ul>
      )}
    </article>
  )
}

/** How many of a photo's objects a card names before "+N". */
const CHIPS = 3
