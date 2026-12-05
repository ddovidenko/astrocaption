import { Link } from 'react-router'
import type { CatalogueEntry } from '../api'
import { detailLines } from './catalogueFormat'

/** One entry of a catalogue (SPEC § 5.6). Photographed: the newest picture that has it, a
 *  count when there are several, the whole card a link to `to` (the list filtered to this
 *  entry). A gap: the same box, empty, with the designation where the picture would be and no
 *  link. Both carry the same three lines of text. */
export default function CatalogueCard({ entry, to }: { entry: CatalogueEntry; to: string }) {
  const caption = (
    <figcaption>
      <span className="designation">{entry.designation}</span>
      {entry.name && <span className="common"> · {entry.name}</span>}
      {detailLines(entry).map((line) => (
        <span className="detail" key={line}>
          {line}
        </span>
      ))}
    </figcaption>
  )
  if (!entry.image) {
    return (
      <figure className="catalogue-entry gap">
        <div className="catalogue-frame">
          <span className="ghost" aria-hidden="true">
            {entry.designation}
          </span>
        </div>
        {caption}
      </figure>
    )
  }
  return (
    <Link className="catalogue-entry" to={to}>
      <figure>
        <div className="catalogue-frame">
          <img src={entry.image.thumb_url} alt={entry.image.title} loading="lazy" />
          {entry.photos > 1 && <span className="photos">{entry.photos} photos</span>}
        </div>
        {caption}
      </figure>
    </Link>
  )
}
