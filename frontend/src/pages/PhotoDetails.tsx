import { useEffect, useEffectEvent, useId, useRef } from 'react'
import type { GalleryItem } from '../api'
import { coordinatesText } from './coordinates'

/** Which of a photo's two details has its popover open. */
export type OpenDetail = 'equipment' | 'site' | null

type Tags = Pick<GalleryItem, 'equipment' | 'site'>

/** The telescope and the site of a photo, on the line under its title (#510). A name with
 *  something behind it (the owner's words about the telescope, the position of a site the
 *  owner ticked) is a button that opens it in a small popover; otherwise it is plain text.
 *
 *  Which popover is open is the page's to hold: Escape there closes it before it means
 *  anything else, and a step to another photo closes it too. A press anywhere outside closes
 *  it from here, read in the capture phase: the picture's own pointer handling keeps a press
 *  on it from ever arriving as a mousedown. */
export function PhotoDetails({ item, open, onOpen }: { item: Tags; open: OpenDetail; onOpen: (next: OpenDetail) => void }) {
  const root = useRef<HTMLSpanElement>(null)
  const id = useId()
  const { equipment, site } = item
  const description = equipment?.description || null
  const position =
    site && site.latitude != null && site.longitude != null ? coordinatesText(site.latitude, site.longitude) : null
  // Only what this photo has can be open: the one before it may have had more.
  const shown: OpenDetail = (open === 'equipment' && description) || (open === 'site' && position) ? open : null

  const pressed = useEffectEvent((e: PointerEvent) => {
    if (root.current && e.target instanceof Node && !root.current.contains(e.target)) onOpen(null)
  })
  useEffect(() => {
    if (shown === null) return
    document.addEventListener('pointerdown', pressed, true)
    return () => document.removeEventListener('pointerdown', pressed, true)
  }, [shown])

  if (!equipment && !site) return null

  const tag = (which: 'equipment' | 'site', name: string, body: string | null, label: string) => {
    if (body === null) {
      return (
        <span className="viewer-tag" key={which}>
          <span>{name}</span>
        </span>
      )
    }
    const isOpen = shown === which
    return (
      <span className="viewer-tag" key={which}>
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={isOpen ? `${id}-${which}` : undefined}
          onClick={() => onOpen(isOpen ? null : which)}
        >
          {name}
        </button>
        {isOpen && (
          <span className="viewer-popover" id={`${id}-${which}`} role="dialog" aria-label={label}>
            {body}
          </span>
        )}
      </span>
    )
  }

  return (
    <span className="viewer-tags" ref={root}>
      {equipment && tag('equipment', equipment.name, description, `About ${equipment.name}`)}
      {site && tag('site', site.name, position, `Where ${site.name} is`)}
    </span>
  )
}
