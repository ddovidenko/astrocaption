import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { GalleryItem } from '../api'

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
  children,
}: {
  item: GalleryItem
  plain: string
  annotated: string
  to: string
  frame?: 'uniform' | 'image'
  children?: ReactNode
}) {
  const [revealed, setRevealed] = useState(false)

  const onPointerEnter = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') setRevealed(true)
  }
  const onPointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') setRevealed(false)
  }

  return (
    <Link className="gallery-card" to={to} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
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
  )
}
