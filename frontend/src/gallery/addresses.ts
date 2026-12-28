import type { GalleryItem } from '../api'

/** A photo's page address (#449) is the server's to make: `/gallery/{its title's words}-{the
 *  start of its id}`, sent as each item's `path`. Nothing here builds or parses one. This is
 *  only a memory of the addresses the app has been told, in both directions, so that a link
 *  can be written for an image whose item is at hand, and an address the visitor arrives at
 *  from inside the app opens without first asking whose it is.
 *
 *  An address that was never told (a cold load, a link from before a rename) is asked of the
 *  API, which reads its last part; an image whose address was never told is linked by its id,
 *  which the server and the route both accept and then replace with the address. */

const PAGE = /^\/gallery\/[^/?#]+$/
/** An image id as the server makes them. It is its own address's last part, the old way. */
const WHOLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const paths = new Map<string, string>() // id → its current address
const ids = new Map<string, string>() // an address's last part, current or older → id
const ready = new Map<string, GalleryItem>() // an item read while finding out whose an address is
const listeners = new Set<() => void>()
let version = 0

/** `path` is where the image `id` lives. Anything but a photo page's address is ignored: a
 *  path from a response is never somewhere else the app could be sent. An older address of
 *  the same image keeps leading to it. */
export function remember(id: string, path: string | null | undefined): void {
  if (!path || paths.get(id) === path) return
  if (!PAGE.test(path)) {
    // The server only ever sends a photo page here: this is a regression there, worth a line.
    console.warn('gallery: ignoring an address that is not a photo page')
    return
  }
  paths.set(id, path)
  ids.set(path.slice('/gallery/'.length), id)
  told()
}

function told(): void {
  version += 1
  for (const tell of listeners) tell()
}

/** `ref`, the last part of an address the visitor is at, turned out to be the image `id`. */
export function alias(ref: string, id: string): void {
  if (ids.get(ref) === id) return
  ids.set(ref, id)
  told()
}

/** Where the image lives: its address, or its id's page while no address is known. */
export function pathFor(id: string): string {
  return paths.get(id) ?? `/gallery/${id}`
}

/** The image's address when one has been told, else null. */
export function knownPath(id: string): string | null {
  return paths.get(id) ?? null
}

/** The image an address's last part names, as far as the app can tell without asking. */
export function idFor(ref: string): string | null {
  return ids.get(ref) ?? (WHOLE_ID.test(ref) ? ref.toLowerCase() : null)
}

/** Keep an item just read for the viewer about to open it, so it is not read twice. */
export function prime(item: GalleryItem): void {
  ready.set(item.id, item)
}

/** The item kept for this image, once. */
export function takePrimed(id: string): GalleryItem | undefined {
  const item = ready.get(id)
  ready.delete(id)
  return item
}

/** For `useSyncExternalStore`: a component that shows an address hears of a new one. */
export function subscribe(tell: () => void): () => void {
  listeners.add(tell)
  return () => listeners.delete(tell)
}
export const snapshot = () => version

/** Tests only: start from nothing. */
export function forget(): void {
  paths.clear()
  ids.clear()
  ready.clear()
  version += 1
}
