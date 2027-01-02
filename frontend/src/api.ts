// Typed client for the API. Mirrors backend/app/models.py.

export type SolveStatus = 'pending' | 'solving' | 'solved' | 'failed'

export interface Calibration {
  ra: number
  dec: number
  radius: number
  pixscale: number
  orientation: number
  parity: number
}

/** A published image's gallery copies (#333, SPEC § 5.5): its zoom tiles and, by the settings,
 *  its watermarked previews and download and its unlabelled tiles. `effect` is what visitors
 *  lack while the state is not `ok`. */
export type GalleryState = 'ok' | 'preparing' | 'failed'
export type GalleryEffect = 'hidden' | 'outdated' | 'no_zoom' | 'no_download' | 'no_plain_zoom'
export interface GalleryCopies {
  state: GalleryState
  effect: GalleryEffect | null
}
/** How many published images are in each of the two not-ok states. */
export interface GalleryProblems {
  failed: number
  preparing: number
}

/** How a published photo's AI overview stands, for its owner (#385). The state is the newest
 *  job's, so a photo that has a text can read `failed` or `queued` while a new one is tried. */
export interface ImageOverview {
  state: 'none' | 'queued' | 'writing' | 'ready' | 'failed'
  /** Why the newest attempt failed, as a sentence. */
  failure: string | null
  /** What a queued one waits on, as a sentence; null when it only waits its turn. */
  waiting: string | null
}

/** A photo's telescope and site (#510): ids of Config's two lists, null for none. */
export interface ImageTags {
  equipment_id: string | null
  site_id: string | null
}

/** What setting the telescope and site of every matching photo found (#510): how many
 *  match, how many change telescope or site, how many titles are shortened. `applied` is
 *  false for a dry run. */
export interface BulkTagsOut {
  matched: number
  changed: number
  trimmed: number
  applied: boolean
  /** Which photos these numbers count, as the server's own mark (#524): sent back with
   *  them, so a write that finds the same numbers over other photos is refused too. */
  seen: string
}

/** A key left out is left as each photo has it; null is none. */
export type BulkTagsChange = Partial<ImageTags> & {
  trim_titles: boolean
  dry_run: boolean
  /** The numbers the owner was shown: a write that finds others is refused (409) and
   *  changes nothing. */
  expect?: Pick<BulkTagsOut, 'matched' | 'changed' | 'trimmed' | 'seen'>
}

/** Which photos a bulk request is about (#513): the ones named by id, or every photo the
 *  list's search and filters give. */
export type BulkTargetArg = { ids: string[] } | { page: PageQuery }

/** The most photos one request may name by id. */
export const MAX_BULK_IDS = 500

/** What `POST /api/images/published` found (#513): `changed` are published or unpublished;
 *  the rest are left, by reason (`already`: in the wanted state before). */
export interface BulkPublishOut {
  matched: number
  changed: number
  skipped: { unsolved: number; unexported: number; already: number }
  applied: boolean
  /** Which photos these numbers count, as the server's own mark (#524): sent back with
   *  them, so a write that finds the same numbers over other photos is refused too. */
  seen: string
}

/** What `POST /api/images/delete` found (#513): how many of the named photos exist (and were
 *  deleted, when `applied`), and how many of those were published. */
export interface BulkDeleteOut {
  matched: number
  published: number
  applied: boolean
  /** Which photos these numbers count, as the server's own mark (#524): sent back with
   *  them, so a write that finds the same numbers over other photos is refused too. */
  seen: string
}

export interface BulkPublishCounts {
  matched: number
  changed: number
  unsolved: number
  unexported: number
  already: number
  seen: string
}

export interface BulkPublishChange {
  published: boolean
  dry_run: boolean
  /** The numbers the owner was shown: a write that finds others is refused (409). */
  expect?: BulkPublishCounts
}

export interface ImageOut {
  id: string
  title: string
  original_name: string
  created_at: string
  /** The day the photo was taken, `YYYY-MM-DD`, when its file says (#535); absent from an
   *  older server. */
  taken_on?: string | null
  updated_at: string
  width: number
  height: number
  solve_status: SolveStatus
  solve_error: string | null
  /** The failed solve timed out with a stored nova submission, so Check again can resume it. */
  check_available: boolean
  nova_submission_id: number | null
  nova_job_id: number | null
  nova_status_url: string | null
  nova_job_log_url: string | null
  calibration: Calibration | null
  published: boolean
  /** Null when nothing of the image is public (not published, the gallery off…). */
  gallery: GalleryCopies | null
  /** Null while AI overviews are off or the image is unpublished; absent from an older server. */
  overview?: ImageOverview | null
  /** Its telescope and site (#510): ids Config holds, or null. */
  equipment_id?: string | null
  site_id?: string | null
  object_count: number
  exported_at: string | null
  /** The stored document's content hash (null until a solve stores one) and the hash of the
   *  document the last export rendered (null for one made before it was recorded); `exportState`
   *  compares them (#91). */
  annotations_hash: string | null
  exported_hash: string | null
  original_format: string
  preview_url: string
  thumb_url: string
  original_url: string
  annotated_preview_url: string | null
  export_url: string | null
}

export interface HealthOut {
  status: 'ok'
  /** Null for a visitor while the owner keeps the version to themselves (#384). */
  version: string | null
  site_title: string
  /** The owner's words about the site (#448), one line; empty when there are none. */
  site_description: string
  setup_required: boolean
  authenticated: boolean
  /** False when the owner switched the public gallery off: the logged-out shell then shows
   *  only the title and a sign-in link, and never calls /api/gallery. */
  public_gallery_enabled: boolean
  config_error: string | null
  /** Field names pinned by environment variables; the setup page shows them disabled. */
  locked: string[]
}

export type NamePreference = 'popular' | 'ngc_ic'

export type LeaderMode = 'auto' | 'on' | 'off'

/** Global style of one image, in original-image pixels. Mirrors StyleConfig. */
export interface StyleConfig {
  font_file: string
  font_size: number
  text_color: string
  marker_color: string
  leader_color: string
  halo: boolean
  halo_color: string
  halo_width: number
  marker_width: number
  marker_min_radius: number
  show_aliases: boolean
  max_aliases: number
  name_preference: NamePreference
}

/** One object's call-out; `x, y` is the top-left of the text box in original pixels. Mirrors Label. */
export interface Label {
  object_id: number
  enabled: boolean
  x: number
  y: number
  font_size: number | null
  text_override: string | null
  color: string | null
  show_aliases: boolean | null
  leader: LeaderMode
  collided: boolean
  /** Kept where the owner put it: a drag pins; Reset position / Reset positions unpin. The
   *  server's placer treats a pinned label as a fixed obstacle. */
  pinned: boolean
}

export interface Annotations {
  image_id: string
  style: StyleConfig
  labels: Label[]
  version: number
  updated_at: string
  /** Set when the stored style names a font file the server no longer bundles: the server
   *  already served the default in its place, and this names the one it replaced. */
  font_fallback: string | null
  /** The stored document's identity by content, on every GET and PUT response (null on an
   *  autoarrange result, which stores nothing); `exportState` compares it with `exported_hash`. */
  content_hash: string | null
}

/** What the editor sends back: its document minus the server-owned fields. Mirrors AnnotationsUpdate. */
export type AnnotationsUpdate = Pick<Annotations, 'style' | 'labels' | 'version'>

export type ObjectKind = 'galaxy' | 'nebula' | 'cluster' | 'star' | 'other'

/** A catalogued object. `primary_name` is the server's ranking under the preference stored at
 *  fetch time (used by the plain export page); the editor ranks `catalog_names` itself with
 *  `names.ts` so a Style-tab preference change updates every name at once (#94). `kind` is the
 *  Objects-tab bucket (nova `bright`/`hd` rows are `star`; OpenNGC classifies the rest). */
export interface ObjectOut {
  id: number
  catalog_names: string[]
  primary_name: string
  type: string
  kind: ObjectKind
  x: number
  y: number
  radius: number
}

/** The owner's default_style: only the fields they chose to override. Mirrors StyleOverrides. */
export type StyleOverrides = Partial<StyleConfig>

/** Built-in values for fields with no override (sizes are per image, so not listed). */
export interface StyleDefaults {
  font_file: string
  text_color: string
  marker_color: string
  leader_color: string
  halo: boolean
  halo_color: string
  show_aliases: boolean
  max_aliases: number
  name_preference: NamePreference
}

/** A place the owner observes from (#451): degrees, north and east positive. With no time
 *  zone its times are read on the clock of the device that is looking. */
export interface ObserverSite {
  id: string
  name: string
  latitude: number
  longitude: number
  time_zone: string | null
  /** Visitors may be shown the coordinates on photos taken here (#510). The server always
   *  says; left out of a save it means no. */
  public_coordinates?: boolean
}

/** A telescope the owner photographs with (#510): its model, and the owner's words about it
 *  as one line, '' when there are none. */
export interface Equipment {
  id: string
  name: string
  description: string
}

export interface ConfigOut {
  site_title: string
  site_description: string
  max_upload_mb: number
  public_gallery_enabled: boolean
  /** Visitors may zoom the unlabelled photo at full resolution (#303) and download it (#437). */
  public_plain_zoom: boolean
  /** The owner's mark on visitor copies (#303). */
  watermark_enabled: boolean
  watermark_text: string
  watermark_corner: WatermarkCorner
  /** Its size, a named step, and its opacity in percent, 30 to 100 (#344). */
  watermark_size: WatermarkSize
  watermark_opacity: number
  /** A bundled font's file name, as saved; it may name one that is no longer bundled. */
  watermark_font: string
  nova_api_key_set: boolean
  default_style: StyleOverrides
  style_defaults: StyleDefaults
  locked: string[]
  /** Locked field -> the environment variable that pins it (never its value). */
  locked_by: Record<string, string>
  /** The worker's solve deadline; a row in `solving` for longer than this with no word is stuck (#80). */
  solve_timeout_seconds: number
  /** Files larger than this go up in chunks of this size (#166), so each request stays under a proxy's body cap. */
  upload_chunk_mb: number
  /** Objects whose radius is at least this % of the image width start enabled (#211). */
  min_label_radius_percent: number
  /** What a visitor's Catalogues pages show (#302). */
  catalogues_show_missing: boolean
  catalogues_show_completion: boolean
  /** Visitors see the app's version, in the header and in the health answer (#384). */
  show_version: boolean
  /** The owner's observing site (#444): degrees, north and east positive; both null while no
   *  site is set. And its rule: whole degrees of altitude, whole minutes above it. */
  /** The owner's observing sites in their order and the default one's id, null exactly when
   *  there are none (#451). */
  observer_sites: ObserverSite[]
  observer_default_site: string | null
  /** How many sites in config.json the server could not read (#488): they are not in the
   *  list, and a save of the sites removes them from the file. */
  observer_sites_unread: number
  observer_min_altitude: number
  observer_min_minutes: number
  /** The owner's telescopes and the default one's id (null exactly with none), then what
   *  visitors are shown of a photo's telescope and site (#510). */
  equipment: Equipment[]
  equipment_default: string | null
  /** Telescopes config.json holds that the server could not read (#510). */
  equipment_unread?: number
  /** How many photos carry each telescope and site, by id (#510); none is left out. */
  equipment_use?: Record<string, number>
  site_use?: Record<string, number>
  /** Photos whose stored telescope or site the list does not hold (#510, part 2b). */
  equipment_strays?: number
  site_strays?: number
  public_show_equipment: boolean
  public_show_sites: boolean
  public_title_tags: boolean
  /** The AI overview (#385). The Claude key is write-only: only its presence is reported. */
  anthropic_api_key_set: boolean
  ai_overview_enabled: boolean
  ai_overview_model: string
  ai_overview_web_search: boolean
  ai_overview_signed_in_only: boolean
  /** US dollars per calendar month (UTC). */
  ai_overview_monthly_budget_usd: number
  /** The date of the price table the costs are worked out from. */
  ai_prices_as_of: string
  /** This month's real spend; `average_usd` is null while no overview has been written. */
  ai_usage: { month_spend_usd: number; overviews_this_month: number; average_usd: number | null }
}

export interface UploadSessionOut {
  id: string
  chunk_bytes: number
  chunks: number
}

export const WATERMARK_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const
export type WatermarkCorner = (typeof WATERMARK_CORNERS)[number]
/** The watermark's size, as named steps (#344); `medium` is what every mark had before. */
export const WATERMARK_SIZES = ['small', 'medium', 'large', 'xlarge'] as const
export type WatermarkSize = (typeof WATERMARK_SIZES)[number]
/** The bounds of its opacity, in percent. */
export const WATERMARK_OPACITY = { min: 30, max: 100, step: 5 } as const

/** Partial: absent keeps, `nova_api_key: null` clears; `default_style` replaces the override set. */
export interface ConfigUpdate {
  site_title?: string
  /** Stored as one line; an empty one clears it (#448). */
  site_description?: string
  max_upload_mb?: number
  public_gallery_enabled?: boolean
  public_plain_zoom?: boolean
  watermark_enabled?: boolean
  watermark_text?: string
  watermark_corner?: WatermarkCorner
  watermark_font?: string
  watermark_size?: WatermarkSize
  watermark_opacity?: number
  nova_api_key?: string | null
  default_style?: StyleOverrides
  min_label_radius_percent?: number
  catalogues_show_missing?: boolean
  catalogues_show_completion?: boolean
  show_version?: boolean
  /** The observing site (#444); a null clears a coordinate, and the server wants both or neither. */
  /** The whole list, replacing what is stored; and the id of one of them (#451). */
  observer_sites?: ObserverSite[]
  observer_default_site?: string | null
  /** With `observer_sites`: the count of unread sites the page had shown (#488). */
  observer_sites_unread?: number
  observer_min_altitude?: number
  observer_min_minutes?: number
  /** The telescopes (#510): the list replaces what is stored, and goes with its default. */
  equipment?: Equipment[]
  equipment_default?: string | null
  /** With `equipment`: the count of unread telescopes the page had shown (#510). */
  equipment_unread?: number
  public_show_equipment?: boolean
  public_show_sites?: boolean
  public_title_tags?: boolean
  /** The AI overview (#385); `anthropic_api_key: null` clears the key. */
  anthropic_api_key?: string | null
  ai_overview_enabled?: boolean
  ai_overview_model?: string
  ai_overview_web_search?: boolean
  ai_overview_signed_in_only?: boolean
  ai_overview_monthly_budget_usd?: number
}

/** One Claude model the saved key can use for overviews (#385). Prices are US dollars per
 *  million tokens from the app's shipped table; null when the table does not know the model. */
export interface AiModelOut {
  id: string
  name: string
  web_search: boolean
  input_usd_per_mtok: number | null
  output_usd_per_mtok: number | null
}

/** The published photos with no overview and none on the way, and what writing them is
 *  likely to cost (#385). */
export interface AiMissingOut {
  count: number
  estimated_usd: number
  /** Published photos left out of `count`: their last export has to be made again first. */
  needs_export: number
}

export interface FontOut {
  file: string
  family: string
  weight: string
  sample: string
  /** Pillow's ascent at every allowed size, index `size - MIN_FONT_SIZE` (6..500); see editor/metrics.ts. */
  ascents: number[]
}

/** The owner-password bounds, as validate_new_password() enforces them (models.py). Mirrored
 *  here so every password input in the app states the same rule the server will apply. */
export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 1024
/** The upload limit's bounds (models.MIN_UPLOAD_MB / MAX_UPLOAD_MB), pinned by the render vectors. */
export const MIN_UPLOAD_MB = 1
export const MAX_UPLOAD_MB = 1024
/** Bounds of `min_label_radius_percent`, mirrored from `ConfigUpdate` (#211). */
export const MIN_LABEL_RADIUS_PERCENT = 0
export const MAX_LABEL_RADIUS_PERCENT = 10

export interface SetupRequest {
  password: string
  nova_api_key?: string
  site_title?: string
}

export interface ExportOut {
  export_url: string
  annotated_preview_url: string
  width: number
  height: number
  bytes: number
  exported_at: string
  exported_hash: string
  encoding: string
}

/** One page of a newest-first list (SPEC § 8). `next` is the id to send back as `before` for
 *  the page after it, null on the last page. Mirrors the server's Page model. */
export interface Page<T> {
  items: T[]
  next: string | null
}

/** Rows per page unless asked otherwise; the server clamps `limit` to 1..100. */
export const PAGE_LIMIT = 24

export type ListStatus = 'solving' | 'failed' | 'solved'

/** The longest `q` the server accepts (SPEC § 8); the search box stops there too. */
export const SEARCH_MAX_LENGTH = 200

export interface PageQuery {
  limit?: number
  before?: string | null
  /** The search box (SPEC § 8): title or any object name, case- and space-insensitive. */
  q?: string
  status?: ListStatus
  published?: boolean
  /** The owner's list narrowed to images whose gallery copies are being made or failed (#333). */
  gallery?: 'not_ready'
  /** An image with at least one object of this kind (SPEC § 8). */
  kind?: ObjectKind
  /** Upload days in UTC, `YYYY-MM-DD`, both inclusive. */
  since?: string
  until?: string
  /** Images that have this catalogue entry switched on, `messier:M 42` (SPEC § 8, #302). */
  entry?: string
}

function paged(path: string, { limit, before, q, status, published, gallery, kind, since, until, entry }: PageQuery): string {
  const params = new URLSearchParams()
  if (limit !== undefined) params.set('limit', String(limit))
  if (q) params.set('q', q)
  if (status) params.set('status', status)
  if (published !== undefined) params.set('published', String(published))
  if (gallery) params.set('gallery', gallery)
  if (kind) params.set('kind', kind)
  if (since) params.set('since', since)
  if (until) params.set('until', until)
  if (entry) params.set('entry', entry)
  if (before) params.set('before', before)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

/** The four catalogues of the Catalogues section (#302), in display order. */
export const CATALOGUE_KEYS = ['messier', 'caldwell', 'sharpless', 'barnard'] as const
export type CatalogueKey = (typeof CATALOGUE_KEYS)[number]

/** The picture on a catalogue card: the newest image that has the entry. */
export interface CatalogueImage {
  id: string
  title: string
  thumb_url: string
}

/** One catalogue's tile. `total` is null only for a visitor while completion is hidden. */
export interface CatalogueSummary {
  key: CatalogueKey
  title: string
  photographed: number
  total: number | null
}

/** One card. Numbers as the server stores them (degrees, arcminutes); the page formats. */
export interface CatalogueEntry {
  designation: string
  name: string | null
  type: string
  constellation: string | null
  ra: number
  dec: number
  size_arcmin: number | null
  magnitude: number | null
  /** 'B' when `magnitude` is a blue magnitude, shown because the source has no visual one. */
  magnitude_band: 'B' | null
  photos: number
  image: CatalogueImage | null
  /** The newest image that has the entry in frame with its label off (#307). Owner only, and
   *  only on an entry with no photo; null otherwise. */
  unlabelled: CatalogueImage | null
}

/** A catalogue with its entries. The two `show_` fields come with the public route only: the
 *  settings that shaped a visitor's response. */
export interface CatalogueDetail extends CatalogueSummary {
  entries: CatalogueEntry[]
  show_missing?: boolean
  show_completion?: boolean
}

/** One tile pyramid of a published image, for the viewer (#303). Mirrors TileSet. Level 0 is
 *  width × height and each further level half the one before; `url` is a template whose
 *  `{level}`, `{col}` and `{row}` the viewer fills in. */
export interface TileSet {
  width: number
  height: number
  tile_size: number
  levels: number
  url: string
}

/** Mirrors GalleryNeighbours. The list is newest first: `previous` is the newer image, `next`
 *  the older one. An image the filter leaves out has no place: nulls and a total of 0. */
export interface GalleryNeighbours {
  previous: string | null
  next: string | null
  /** Each neighbour's page address (#449), as its own item's `path`. */
  previous_path?: string | null
  next_path?: string | null
  /** 1 for the newest image of the list. */
  position: number | null
  total: number
}

/** One published image as the public gallery serves it. Mirrors GalleryItem. All URLs are
 *  under /api/gallery and need no session. */
export interface GalleryItem {
  id: string
  /** The image's page (#449): `/gallery/{its title's words}-{the start of its id}`. The
   *  server makes it; the app links to it and never builds one. */
  path: string
  /** The owner's title, then "(Telescope @ Site)" when the owner adds them (#510). */
  title: string
  /** The photo's telescope, while the owner shows telescopes to visitors (#510); absent from
   *  an older server. */
  equipment?: { name: string; description: string | null } | null
  /** Where it was taken, while the owner shows sites; the position only for a site the
   *  owner ticked. */
  site?: { name: string; latitude: number | null; longitude: number | null } | null
  width: number
  height: number
  created_at: string
  /** The day the photo was taken, `YYYY-MM-DD`, when its file says (#535): the day a card
   *  names, and so the day From/To select on. Absent from an older server. */
  taken_on?: string | null
  /** The catalogue entries labelled on it (#535), each as the `entry` filter takes it
   *  (`messier:M 42`), most notable first. Absent from an older server. */
  entries?: string[]
  exported_at: string
  thumb_url: string
  preview_url: string
  annotated_preview_url: string
  /** The download; null while a watermarked copy of it is still being made (#303). */
  export_url: string | null
  /** The download of the photo without labels (#437), watermarked when the gallery is; null
   *  unless the owner allows the unlabelled zoom and the copy is made, absent from an older
   *  server. */
  plain_export_url?: string | null
  /** The tile sets a visitor may zoom; null means none (yet): show the preview. */
  zoom: { annotated: TileSet | null; plain: TileSet | null }
  /** Whether this reader has an AI overview to open (#385); absent from an older server. */
  overview?: PublicOverview
}

/** What a reader may know of a photo's AI overview (#385): a text to read, a first one
 *  being written right now, or nothing for them. */
export type PublicOverview = 'ready' | 'writing' | 'none'

/** The overview as the server parsed it: the page draws this structure and nothing else. */
export interface OverviewSpan {
  text: string
  strong?: boolean
  em?: boolean
  href?: string | null
  /** A citation marker: `text` is the number, `href` the source it stands for. */
  cite?: number | null
}
export interface OverviewBlock {
  type: 'heading' | 'paragraph' | 'list'
  spans: OverviewSpan[]
  items: OverviewSpan[][]
}
export interface OverviewSource {
  n: number
  url: string
  title: string
}
export interface GalleryOverview {
  state: 'ready' | 'writing'
  blocks?: OverviewBlock[] | null
  sources?: OverviewSource[] | null
  written_at?: string | null
  model?: string | null
}

export interface SolveHints {
  focal_length_mm?: number
  pixel_size_um?: number
  scale_tolerance_pct?: number
  /** nova's downsample_factor; 2 or 4 in the form (#29). */
  downsample_factor?: number
  /** A position hint, degrees; the server wants all three or none. */
  center_ra?: number
  center_dec?: number
  radius_deg?: number
}

export class ApiError extends Error {
  readonly status: number
  /** Decided once, in `settle()`: this 401 is the shell's cue to send the user to /login. */
  readonly sessionLost: boolean
  constructor(status: number, message: string, sessionLost = false) {
    super(message)
    this.status = status
    this.sessionLost = sessionLost
  }
}

/** Extract a human-readable message from a FastAPI error body. The backend's 422 handler
 *  always answers with a plain string detail, so there is no list form to unpack. */
export function errorMessage(status: number, body: unknown, fallback?: string): string {
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as { detail: unknown }).detail
    if (typeof detail === 'string') return detail
  }
  return fallback ?? `Request failed (HTTP ${status})`
}

/** Parse a response body; a 2xx that is not JSON (e.g. the dev server answering with
 *  index.html when the API is unreachable) is an error, not a silent null. */
/** `fallbacks`: per-status sentences for bodies that carry no `detail` (a reverse proxy's own
 *  page); the API's own message always wins. */
export function parseBody(
  status: number,
  ok: boolean,
  text: string,
  sessionLost = false,
  fallbacks?: Record<number, string>,
): unknown {
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      if (ok) {
        throw new ApiError(status, 'The server returned something that is not JSON. Is the API running?')
      }
    }
  }
  if (!ok) throw new ApiError(status, errorMessage(status, body, fallbacks?.[status]), sessionLost)
  return body
}

let onUnauthorized: (() => void) | null = null

/** Called once per session-losing 401, so the shell can send the user to /login. */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn
}

/** True when `err` is the ApiError the shell's 401 handler is about to act on; callers that
 *  display page-level errors should skip setting one for it (the shell is already redirecting).
 *  It reads the flag `settle()` set, so the rule lives in exactly one place. */
export function isSessionLossError(err: unknown): boolean {
  return err instanceof ApiError && err.sessionLost
}

/** What a page prints when the request never got an answer (#336). */
export const UNREACHABLE = 'Could not reach the server. Check your connection and try again.'

/** The sentence a page may print for `err`. Only this app's own words get through: the API's
 *  `detail` (ApiError) and the errors thrown here and in the editor, which are `Error` or a
 *  subclass that keeps its name. Anything the browser made itself (a TypeError, a DOMException)
 *  carries the browser's text, so it goes to the console and the page gets the plain sentence. */
export function describeError(err: unknown): string {
  if (err instanceof Error && err.name === 'Error') return err.message
  console.error('Unexpected error:', err)
  return 'Something went wrong.'
}

/** A list page's `before` names an image that is gone (deleted, or unpublished for a visitor):
 *  the API answers 410, apart from the 422 of a malformed parameter, so the page can start
 *  over rather than show the sentence (SPEC § 8, #227). */
export function isPageGone(err: unknown): boolean {
  return err instanceof ApiError && err.status === 410
}

/** The message a page should show for `err`, or null when the shell is already redirecting
 *  because the session was lost. */
export function pageError(err: unknown): string | null {
  return isSessionLossError(err) ? null : describeError(err)
}

interface RequestOptions {
  /** A 401 means the session is gone. The login call opts out: its 401 is a wrong password. */
  sessionAware?: boolean
}

/** Turn a finished response into its parsed body, or throw the ApiError it deserves. Both
 *  transports end here, so the 401 rule lives in exactly one place: a session-aware 401 tells
 *  the shell to send the user to /login and marks the error so pages skip their own message. */
function settle<T>(
  status: number,
  text: string,
  sessionAware = true,
  fallbacks?: Record<number, string>,
): T {
  const lost = sessionAware && status === 401
  if (lost) onUnauthorized?.()
  if (status === 204) return undefined as T
  return parseBody(status, status >= 200 && status < 300, text, lost, fallbacks) as T
}

/** `fetch`, with the browser's own failure ("Failed to fetch", "NetworkError when attempting to
 *  fetch resource.") replaced by a plain sentence (#336): the raw error goes to the console and
 *  rides along as `cause`. `read` takes the body inside the same guard, since a connection that
 *  drops mid-body fails there and not in `fetch`. A caller's own abort is passed through. */
async function send<B>(url: string, init: RequestInit | undefined, read: (res: Response) => Promise<B>): Promise<[Response, B]> {
  try {
    const res = await fetch(url, init)
    return [res, await read(res)]
  } catch (err) {
    if (init?.signal?.aborted) throw err
    console.error(`Request to ${url} got no answer:`, err)
    throw new TransportError(UNREACHABLE, { cause: err })
  }
}

async function request<T>(url: string, init?: RequestInit, { sessionAware = true }: RequestOptions = {}): Promise<T> {
  const [res, text] = await send(url, init, (r) => r.text())
  return settle<T>(res.status, text, sessionAware)
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
})

export type UploadProgress = (sent: number, total: number) => void

/** A big upload over a slow line is normal; only a stall this long is a failure. */
export const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000

/** Statuses a reverse proxy in front of the app answers itself, with its own HTML page rather
 *  than this API's JSON; the generic "Request failed (HTTP n)" says nothing about what to do.
 *  Used only when the body carried no `detail` — the API's own message always wins. */
const PROXY_UPLOAD_MESSAGES: Record<number, string> = {
  413: 'The file is larger than the upload limit; the server or a reverse proxy refused it.',
  502: 'The server did not answer the upload in time. Try again.',
  504: 'The server did not answer the upload in time. Try again.',
}

/** An upload request over XMLHttpRequest — the one browser transport that reports upload
 *  progress — with the same session and error handling as `request()`: a 401 sends the shell to
 *  /login, every body goes through `parseBody`. `XHR` is injectable for tests. */
export function uploadRequest<T>(
  method: 'POST' | 'PUT',
  url: string,
  body: FormData | Blob,
  onProgress?: UploadProgress,
  XHR: typeof XMLHttpRequest = XMLHttpRequest,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(UPLOAD_CANCELLED))
      return
    }
    const xhr = new XHR()
    xhr.open(method, url)
    // Cancel (#80): the browser stops sending and fires onabort, which rejects below.
    signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.timeout = UPLOAD_TIMEOUT_MS
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded, e.total)
    }
    // A refused upload is often cut off mid-body, which the browser reports as a transport
    // error with no status at all; the size is the first thing to check when that happens.
    xhr.onerror = () => reject(new TransportError(UPLOAD_DROPPED))
    xhr.ontimeout = () =>
      reject(new TransportError('The upload timed out. Check the connection and try again.'))
    xhr.onabort = () => reject(new Error(UPLOAD_CANCELLED))
    xhr.onload = () => {
      try {
        resolve(settle<T>(xhr.status, xhr.responseText, true, PROXY_UPLOAD_MESSAGES))
      } catch (err) {
        reject(err)
      }
    }
    xhr.send(body)
  })
}

/** Multipart POST; see `uploadRequest`. */
export function uploadForm<T>(
  url: string,
  form: FormData,
  onProgress?: UploadProgress,
  XHR: typeof XMLHttpRequest = XMLHttpRequest,
  signal?: AbortSignal,
): Promise<T> {
  return uploadRequest<T>('POST', url, form, onProgress, XHR, signal)
}

export const UPLOAD_CANCELLED = 'The upload was cancelled.'
const UPLOAD_DROPPED =
  'The upload did not finish: the connection dropped, or the server refused the file' +
  ' before it was fully sent (check the size against the upload limit).'

/** The connection failed before the server answered: nothing is known about what it would have
 *  said, so a chunk that hit this is worth sending again. */
export class TransportError extends Error {}

/** How many times one chunk is sent before the upload gives up (#166). */
export const CHUNK_ATTEMPTS = 3

/** Chunked upload (#166): one session, the file in `chunk_bytes` pieces sent in order, then
 *  `finish`, which answers with the image exactly as the single-shot upload does. Progress is
 *  summed across chunks so the caller sees one bar. A chunk whose connection dropped, timed out
 *  or met a 5xx is sent again (the server replaces it); any other refusal is final. Cancel aborts
 *  the chunk in flight and drops the session; nothing is stored until `finish`. */
export async function uploadChunked(
  file: File,
  title: string,
  onProgress?: UploadProgress,
  signal?: AbortSignal,
  XHR: typeof XMLHttpRequest = XMLHttpRequest,
  tags?: ImageTags,
): Promise<ImageOut> {
  let base: string | null = null
  try {
    const session = await request<UploadSessionOut>('/api/uploads', {
      ...json('POST', { name: file.name, size: file.size, title: title.trim() || null, ...tags }),
      signal,
    })
    base = `/api/uploads/${session.id}`
    for (let n = 0; n < session.chunks; n++) {
      // A Cancel that landed between two chunks: the abort listener only fires on the request
      // in flight, so the gap has to look for itself.
      if (signal?.aborted) throw new Error(UPLOAD_CANCELLED)
      const offset = n * session.chunk_bytes
      const piece = file.slice(offset, Math.min(offset + session.chunk_bytes, file.size))
      const report = (loaded: number) => onProgress?.(offset + loaded, file.size)
      for (let attempt = 1; ; attempt++) {
        try {
          await uploadRequest<void>('PUT', `${base}/${n}`, piece, report, XHR, signal)
          break
        } catch (err) {
          if (signal?.aborted || attempt >= CHUNK_ATTEMPTS || !retryable(err)) throw err
        }
      }
    }
    onProgress?.(file.size, file.size) // every byte is out: the panel reads this as Processing…
    return await request<ImageOut>(`${base}/finish`, json('POST'))
  } catch (err) {
    if (signal?.aborted) {
      // Best effort: the server sweeps what is left after a day anyway.
      if (base) void fetch(base, { method: 'DELETE', keepalive: true }).catch(() => undefined)
      throw new Error(UPLOAD_CANCELLED, { cause: err })
    }
    throw err
  }
}

function retryable(err: unknown): boolean {
  return err instanceof TransportError || (err instanceof ApiError && err.status >= 500)
}

/** A bulk request: ids go in the body, the list's filters in the query (never its cursor or
 *  page size), and never both. */
function bulk<T extends { matched: number }>(path: string, target: BulkTargetArg, change: object): Promise<T> {
  if ('ids' in target) return counted(request<T>(path, json('POST', { ids: target.ids, ...change })))
  return counted(request<T>(paged(path, { ...target.page, limit: undefined, before: undefined }), json('POST', change)))
}

/** What a bulk route's answer says when it is a 200 with nothing in it. */
export const NO_NUMBERS = 'The server answered without any numbers.'

/** A bulk route's answer, or an error when it carries no numbers (#524): an empty or `null`
 *  body under a 200 (a proxy's doing) is no count to put a question with, and no word on
 *  whether a write went through. */
async function counted<T extends { matched: number }>(answer: Promise<T>): Promise<T> {
  const got: unknown = await answer
  if (typeof got !== 'object' || got === null || typeof (got as { matched?: unknown }).matched !== 'number') {
    throw new Error(NO_NUMBERS)
  }
  return got as T
}

export const api = {
  health: () => request<HealthOut>('/api/health'),
  setup: (body: SetupRequest) => request<void>('/api/setup', json('POST', body)),
  login: (password: string) =>
    request<void>('/api/login', json('POST', { password }), { sessionAware: false }),
  logout: () => request<void>('/api/logout', json('POST')),
  /** 403 = wrong current password (ApiError.message); a 401 here is a lost session like anywhere. */
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>('/api/password', json('POST', { current_password: currentPassword, new_password: newPassword })),
  config: () => request<ConfigOut>('/api/config'),
  fonts: () => request<FontOut[]>('/api/fonts'),
  updateConfig: (body: ConfigUpdate) => request<ConfigOut>('/api/config', json('PUT', body)),
  /** The AI overview's owner routes (#385). A 409 carries a plain sentence (ApiError.message). */
  aiModels: () => request<AiModelOut[]>('/api/ai/models'),
  aiMissing: () => request<AiMissingOut>('/api/ai/missing'),
  writeAiMissing: () => request<{ queued: number; needs_export?: number }>('/api/ai/missing', json('POST')),
  aiStatus: () => request<{ notice: string | null }>('/api/ai/status'),
  // Two owner reads made from the public viewer (#385). A session that ended there is no
  // reason to send the reader to /login: the viewer then reads like a visitor's, so their
  // 401 is an ordinary failure.
  /** How this photo's overview stands for its owner; null while the feature does not cover it. */
  ownerOverview: (id: string) =>
    request<ImageOut>(`/api/images/${id}`, undefined, { sessionAware: false }).then((image) => image.overview ?? null),
  /** What an overview has cost on average this month; null with none written yet. */
  overviewAverage: () =>
    request<ConfigOut>('/api/config', undefined, { sessionAware: false }).then((cfg) => cfg.ai_usage.average_usd),
  /** Queues an overview for a published photo; a 409 carries the reason as a sentence. */
  requestOverview: (id: string) => request<ImageOut>(`/api/images/${id}/overview`, json('POST')),
  /** The watermark as the server would stamp it, on a sample picture (#303): a JPEG. */
  async watermarkSample(text: string, corner: WatermarkCorner, font: string, size: WatermarkSize, opacity: number): Promise<Blob> {
    const [res, body] = await send<Blob | string>('/api/config/watermark-sample', json('POST', { text, corner, font, size, opacity }), (r) =>
      r.ok ? r.blob() : r.text(),
    )
    if (typeof body === 'string') return settle<never>(res.status, body) // throws, in the API's words
    return body
  },
  listImages: (page: PageQuery = {}) => request<Page<ImageOut>>(paged('/api/images', page)),
  image: (id: string) => request<ImageOut>(`/api/images/${id}`),
  /** The style an image would use with no owner overrides: the site defaults with the config's
   *  `default_style` applied. Used to preview or reset a per-image style in the Style tab. */
  imageDefaultStyle: (id: string) => request<StyleConfig>(`/api/images/${id}/default-style`),
  /** `chunkMb` is the config's `upload_chunk_mb` (null until it is known): a file larger than one
   *  chunk goes through `uploadChunked`, anything else in the one multipart request. */
  upload(
    file: File,
    title: string,
    onProgress?: UploadProgress,
    signal?: AbortSignal,
    chunkMb: number | null = null,
    /** The telescope and site (#510). Left out, the server uses Config's defaults; a null in
     *  it means none. */
    tags?: ImageTags,
  ): Promise<ImageOut> {
    if (chunkMb !== null && file.size > chunkMb * 1024 * 1024) {
      return uploadChunked(file, title, onProgress, signal, XMLHttpRequest, tags)
    }
    const form = new FormData()
    form.append('file', file)
    if (title.trim()) form.append('title', title.trim())
    if (tags) {
      // An empty field is "none"; a field left out would be the default.
      form.append('equipment_id', tags.equipment_id ?? '')
      form.append('site_id', tags.site_id ?? '')
    }
    return uploadForm<ImageOut>('/api/images', form, onProgress, XMLHttpRequest, signal)
  },
  resolve: (id: string, hints?: SolveHints) =>
    request<ImageOut>(`/api/images/${id}/solve`, json('POST', hints)),
  /** Check again (#10): resumes the stored nova job of a failed row; a 409 says why it cannot. */
  checkSolve: (id: string) => request<ImageOut>(`/api/images/${id}/check`, json('POST')),
  objects: (id: string) => request<ObjectOut[]>(`/api/images/${id}/objects`),
  annotations: (id: string) => request<Annotations>(`/api/images/${id}/annotations`),
  /** A 409 (ApiError.status) means the save was refused; show err.message: either the stored
   *  version moved (reload) or a solve is running. */
  saveAnnotations: (id: string, doc: AnnotationsUpdate) =>
    request<Annotations>(`/api/images/${id}/annotations`, json('PUT', doc)),
  /** A 409 (ApiError.status) means the save was refused; show err.message: either the stored
   *  version moved (reload) or a solve is running. `reset` unpins every label first (the Layout
   *  tab's Reset positions). */
  autoarrange: (id: string, doc: AnnotationsUpdate, reset = false) =>
    request<Annotations>(`/api/images/${id}/autoarrange`, json('POST', { ...doc, reset })),
  /** `quality` null = match the original JPEG's tables and subsampling (the default). */
  exportImage: (id: string, quality: number | null, scale: number) =>
    request<ExportOut>(`/api/images/${id}/export`, json('POST', { quality, scale })),
  deleteImage: (id: string) => request<void>(`/api/images/${id}`, { method: 'DELETE' }),
  /** 409 (ApiError.status) = the image has no export yet; show err.message. */
  setPublished: (id: string, published: boolean) =>
    request<ImageOut>(`/api/images/${id}/published`, json('PUT', { published })),
  /** 422 (ApiError.status) = empty or over 200 characters; show err.message. */
  /** The gallery copies (#333): the count behind the Images page's notice, and the retries.
   *  One image's retry answers 409 when it is not published; show err.message. */
  galleryProblems: () => request<GalleryProblems>('/api/images/gallery-problems'),
  galleryRetry: (id: string) => request<ImageOut>(`/api/images/${id}/gallery-retry`, json('POST')),
  galleryRetryAll: () => request<{ queued: number }>('/api/images/gallery-retry', json('POST')),
  rename: (id: string, title: string) => request<ImageOut>(`/api/images/${id}/title`, json('PUT', { title })),
  /** The photo's telescope, site or both (#510): only the keys sent are written. A 422 says
   *  an id is no longer in Config. */
  setTags: (id: string, tags: Partial<ImageTags>) => request<ImageOut>(`/api/images/${id}/tags`, json('PUT', tags)),
  /** The same for every photo the list's search and filters give, not only the loaded cards
   *  (#510); the page's size and cursor are not part of what matches. */
  setTagsForAll: (page: PageQuery, change: BulkTagsChange) => bulk<BulkTagsOut>('/api/images/tags', { page }, change),
  /** The same for the photos a selection names (#513). */
  setTagsFor: (target: BulkTargetArg, change: BulkTagsChange) => bulk<BulkTagsOut>('/api/images/tags', target, change),
  /** Publish or unpublish them; what cannot be published is skipped and counted. */
  setPublishedFor: (target: BulkTargetArg, change: BulkPublishChange) =>
    bulk<BulkPublishOut>('/api/images/published', target, change),
  /** Delete the photos named by id (#513): by id only, there is no "all that match" here. */
  deleteFor: (ids: string[], change: { dry_run: boolean; expect?: Pick<BulkDeleteOut, 'matched' | 'published' | 'seen'> }) =>
    bulk<BulkDeleteOut>('/api/images/delete', { ids }, change),
  // Public: no session. A 404 means unpublished, unknown, or the gallery is switched off.
  gallery: (page: PageQuery = {}) =>
    request<Page<GalleryItem>>(paged('/api/gallery', page), undefined, { sessionAware: false }),
  // An id, or the last part of a photo's address (#449), which arrives from the address bar.
  galleryImage: (id: string) => request<GalleryItem>(`/api/gallery/${encodeURIComponent(id)}`, undefined, { sessionAware: false }),
  /** A published photo's AI overview (#385); 404 when this reader has none. */
  galleryOverview: (id: string) => request<GalleryOverview>(`/api/gallery/${id}/overview`, undefined, { sessionAware: false }),
  /** Where the image stands in the gallery list `filter` gives: the viewer's Previous and Next. */
  galleryNeighbours: (id: string, filter: PageQuery = {}) =>
    request<GalleryNeighbours>(paged(`/api/gallery/${id}/neighbours`, filter), undefined, { sessionAware: false }),
  // The Catalogues section (#302): the owner's routes count every solved image, the public
  // ones published images only, and need no session.
  catalogues: (owner: boolean) =>
    owner
      ? request<CatalogueSummary[]>('/api/catalogues')
      : request<CatalogueSummary[]>('/api/gallery/catalogues', undefined, { sessionAware: false }),
  catalogue: (key: string, owner: boolean) =>
    owner
      ? request<CatalogueDetail>(`/api/catalogues/${encodeURIComponent(key)}`)
      : request<CatalogueDetail>(`/api/gallery/catalogues/${encodeURIComponent(key)}`, undefined, { sessionAware: false }),
}

export function statusLabel(status: SolveStatus): string {
  switch (status) {
    case 'pending':
      return 'Queued'
    case 'solving':
      return 'Solving…'
    case 'solved':
      return 'Solved'
    case 'failed':
      return 'Failed'
  }
}

export function isBusy(status: SolveStatus): boolean {
  return status === 'pending' || status === 'solving'
}

/** Whether the row has a stored layout to edit and export (#173), the server's own rule
 *  (`_editable_layout`): not busy, and a layout row exists. `annotations_hash` is null until
 *  the first successful solve stores a document, so a never-solved failure reads false, while
 *  a failed re-solve that kept the previous layout reads true. */
export function hasLayout(image: Pick<ImageOut, 'solve_status' | 'annotations_hash'>): boolean {
  return !isBusy(image.solve_status) && image.annotations_hash !== null
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** Arc-seconds per pixel from focal length (mm) and pixel size (µm); null when incomplete. */
export function arcsecPerPixel(focalLengthMm: number, pixelSizeUm: number): number | null {
  if (!(focalLengthMm > 0) || !(pixelSizeUm > 0)) return null
  return (206.265 * pixelSizeUm) / focalLengthMm
}
