import { useEffect, useState, useSyncExternalStore } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import { api, ApiError } from '../api'
import { alias, idFor, knownPath, prime, remember, snapshot, subscribe } from '../gallery/addresses'
import GalleryImagePage from './GalleryImagePage'

/** `/gallery/:ref` (#449): a photo's page, by its readable address
 *  (`/gallery/{its title's words}-{the start of its id}`), by an address it used to have, or
 *  by its id as before. The viewer works on the image's id, so this finds it first: at once
 *  where the app was told the address (a gallery card, a step in the viewer) or `ref` is an
 *  id; otherwise by asking the API, which reads the address's last part, and handing the
 *  viewer the item that came back. An address the API does not know goes to the viewer as it
 *  is, which says "not published" in its own words.
 *
 *  It also keeps the address bar on the photo's current address: opened by id or by older
 *  words (a link followed inside the app, where the server's redirect is not in play, or the
 *  Vite dev server), or renamed while open, the address is replaced, with the list's filter
 *  kept and no new history entry. */
export default function GalleryImageRoute({ siteTitle, owner = false }: { siteTitle: string; owner?: boolean }) {
  const { ref = '' } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  // What the API said of an address the app did not know: whose it is, or that it is nobody's.
  const [asked, setAsked] = useState<{ ref: string; id: string | null } | null>(null)
  // A new address told to the memory (by this route or by the viewer) draws this again.
  useSyncExternalStore(subscribe, snapshot)
  const known = idFor(ref)

  useEffect(() => {
    if (known !== null) return
    let cancelled = false
    api
      .galleryImage(ref)
      .then((got) => {
        if (cancelled) return
        prime(got)
        alias(ref, got.id)
        remember(got.id, got.path)
        setAsked({ ref, id: got.id })
      })
      .catch((err: unknown) => {
        // Unknown, unpublished, or the request failed: the viewer asks in its own right and
        // says which. A 404 is its to say; anything else is worth a line here too.
        if (!(err instanceof ApiError && err.status === 404)) {
          console.warn('gallery viewer: could not find whose address this is', err)
        }
        if (!cancelled) setAsked({ ref, id: null })
      })
    return () => {
      cancelled = true
    }
  }, [ref, known])

  const answered = asked?.ref === ref ? asked : null
  const id = known ?? (answered ? (answered.id ?? ref) : null)
  const path = id === null ? null : knownPath(id)

  useEffect(() => {
    if (path !== null && location.pathname !== path) {
      void navigate(`${path}${location.search}`, { replace: true })
    }
  }, [path, location.pathname, location.search, navigate])

  if (id === null) return null // a moment: the API is being asked whose address this is
  return <GalleryImagePage id={id} siteTitle={siteTitle} owner={owner} />
}
