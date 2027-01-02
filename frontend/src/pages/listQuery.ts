import { CATALOGUE_KEYS, type ListStatus, type ObjectKind, type PageQuery } from '../api'
import { KIND_LABELS } from '../editor/objectsFilter'

/** The search and filters of a list page (SPEC § 5.5, § 8). The URL is its only home: both
 *  pages read it with `readListQuery` and write it back with `writeListQuery`, so a result is
 *  linkable and a reload lands on the same list. `since` and `until` are days as the cards name them (the day taken, else the upload day in UTC; #535),
 *  `YYYY-MM-DD`, as the API and a native date input both spell them. `entry` is one catalogue
 *  entry as the API takes it, `messier:M 42`: a Catalogues card's link sets it (§ 5.6). */
export interface ListQuery {
  q: string
  status: ListStatus | null
  published: boolean | null
  kind: ObjectKind | null
  since: string | null
  until: string | null
  entry: string | null
  /** The owner's "gallery copies not ready" filter (#333): set by the Images page's notice. */
  gallery: 'not_ready' | null
}

export const EMPTY_QUERY: ListQuery = { q: '', status: null, published: null, kind: null, since: null, until: null, entry: null, gallery: null }

/** The owner's status chips, in display order; `solving` is every row the page polls. */
/** The chip of the gallery-copies filter. */
export const GALLERY_NOT_READY_LABEL = 'Gallery copies not ready'

export const STATUS_LABELS: Record<ListStatus, string> = { solving: 'Solving', failed: 'Failed', solved: 'Solved' }

function statusOf(value: string | null): ListStatus | null {
  return value !== null && value in STATUS_LABELS ? (value as ListStatus) : null
}

function publishedOf(value: string | null): boolean | null {
  return value === 'true' ? true : value === 'false' ? false : null
}

function kindOf(value: string | null): ObjectKind | null {
  return value !== null && value in KIND_LABELS ? (value as ObjectKind) : null
}

/** A day as the API takes it; anything else (a hand-edited URL, a picker's five-digit year)
 *  reads as no bound. */
const DAY = /^\d{4}-\d{2}-\d{2}$/

export function dayOf(value: string | null): string | null {
  return value !== null && DAY.test(value) ? value : null
}

/** `<catalogue>:<designation>` for one of the four catalogues; anything else reads as no
 *  filter. Whether the catalogue lists the designation is the server's to say (a 422). */
export function entryOf(value: string | null): string | null {
  const colon = value?.indexOf(':') ?? -1
  if (value === null || colon < 0) return null
  const known = (CATALOGUE_KEYS as readonly string[]).includes(value.slice(0, colon))
  return known && value.slice(colon + 1).trim() ? value : null
}

/** The designation of an `entry` value, as its chip prints it. */
export function entryDesignation(entry: string): string {
  return entry.slice(entry.indexOf(':') + 1)
}

/** The query a URL names; unknown values read as unset rather than erroring. */
export function readListQuery(params: URLSearchParams): ListQuery {
  return {
    q: (params.get('q') ?? '').trim(),
    status: statusOf(params.get('status')),
    published: publishedOf(params.get('published')),
    kind: kindOf(params.get('kind')),
    since: dayOf(params.get('since')),
    until: dayOf(params.get('until')),
    entry: entryOf(params.get('entry')),
    gallery: params.get('gallery') === 'not_ready' ? 'not_ready' : null,
  }
}

/** `params` with `query` written in and the cursor dropped: a changed filter is a new result
 *  set, and the old `before` belonged to the old one. The filter keys are removed first and
 *  re-added in one fixed order, so the same query is always the same URL whichever filter was
 *  touched first; anything else in the URL is kept. */
export function writeListQuery(params: URLSearchParams, query: ListQuery): URLSearchParams {
  const out = new URLSearchParams(params)
  out.delete('before')
  for (const [key] of entries(query)) out.delete(key)
  for (const [key, value] of entries(query)) {
    if (value !== null) out.set(key, value)
  }
  return out
}

export function isFiltered(query: ListQuery): boolean {
  return entries(query).some(([, value]) => value !== null)
}

/** The API's view of the query: only what is set. */
export function toPageQuery(query: ListQuery): PageQuery {
  const page: PageQuery = {}
  const q = query.q.trim()
  if (q) page.q = q
  if (query.status) page.status = query.status
  if (query.published !== null) page.published = query.published
  if (query.gallery) page.gallery = query.gallery
  if (query.kind) page.kind = query.kind
  if (query.since) page.since = query.since
  if (query.until) page.until = query.until
  if (query.entry) page.entry = query.entry
  return page
}

/** The Show more link: the current filters, then the cursor, so a followed link stays inside
 *  the result set (SPEC § 5.5). */
export function pageHref(query: ListQuery, before: string): string {
  const params = writeListQuery(new URLSearchParams(), query)
  params.set('before', before)
  return `?${params}`
}

/** The query as the public gallery reads it: without the owner's filters, which it has no
 *  control for and the public API does not take. A hand-typed `?status=` or `?gallery=` is then
 *  no filter at all there, and "Nothing published yet." is not "Nothing matches." (#355). */
export function publicQuery(query: ListQuery): ListQuery {
  return { ...query, status: null, published: null, gallery: null }
}

/** What a gallery link hands the viewer (`/gallery/:id`, SPEC § 5.5): the list's public
 *  filters, so that Previous, Next and Back stay inside the list the visitor came from. Empty
 *  or `?…`. Never the owner's filters, which the gallery does not read, nor the cursor:
 *  a position in the list is not part of which list it is. */
export function viewerSearch(query: ListQuery): string {
  const params = writeListQuery(new URLSearchParams(), publicQuery(query))
  return params.size ? `?${params}` : ''
}

/** The query's URL keys and string values, in URL order; null for an unset one. */
function entries(query: ListQuery): [string, string | null][] {
  const q = query.q.trim()
  return [
    ['q', q || null],
    ['status', query.status],
    ['published', query.published === null ? null : String(query.published)],
    ['gallery', query.gallery],
    ['kind', query.kind],
    ['since', query.since],
    ['until', query.until],
    ['entry', query.entry],
  ]
}
