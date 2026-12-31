import type { ConfigOut, ConfigUpdate, Equipment, ObserverSite, StyleOverrides, WatermarkCorner, WatermarkSize } from '../api'
import { overridesFromStyleForm, type StyleForm } from '../style/styleForm'

/** True when two override sets carry the same fields and values, whatever their key order.
 *  Values are primitives (string, number, boolean), so one level of comparison is enough. */
export function sameOverrides(a: StyleOverrides, b: StyleOverrides): boolean {
  const set = (o: StyleOverrides) => Object.entries(o).filter(([, v]) => v !== undefined)
  const ea = set(a)
  const eb = new Map(set(b))
  return ea.length === eb.size && ea.every(([k, v]) => eb.has(k) && eb.get(k) === v)
}

/** One observing site as the form holds it (#451): what is typed, with '' for a site on
 *  this device's clock. `key` is the page's own name for the line, never sent and never
 *  changed: a site not saved yet has an id that follows its name as it is typed, so whatever
 *  must find the site again later (which one is open, a device location on its way) knows it
 *  by its key. A site that was saved when the page loaded has its id for a key; one added
 *  since keeps the key it was added with, saved or not. */
export interface SiteDraft {
  key: string
  id: string
  name: string
  latitude: string
  longitude: string
  timeZone: string
  /** Visitors may be shown this site's coordinates (#510). */
  publicCoordinates: boolean
}

/** One telescope as the form holds it (#510): what is typed. `key` is the page's own name
 *  for the line, as a site's is. */
export interface EquipmentDraft {
  key: string
  id: string
  name: string
  description: string
}

/** The limits on the list, as the server checks them. */
export const MAX_SITES = 20
export const MAX_SITE_NAME = 40
/** And on the telescopes (#510); a telescope's name is as long as a site's. */
export const MAX_EQUIPMENT = 20
export const MAX_EQUIPMENT_DESCRIPTION = 300

let made = 0
/** A key for a site added on the page: unlike any id (an id has no colon) and any other key. */
export function newSiteKey(): string {
  made += 1
  return `new:${made}`
}

/** The saved sites as the form holds them. A site that is on the page already (`onPage`,
 *  found by its id) keeps the key it has there: after a save or a Discard it is the same
 *  line, still open if it was. One that is not takes its id for a key, unless a line that is
 *  kept already has that key (the list was changed from another tab meanwhile): no two lines
 *  ever share one. */
export function draftsOf(config: ConfigOut, onPage: readonly SiteDraft[] = []): SiteDraft[] {
  const kept = new Map<string, string>() // id → the key its line has on the page
  for (const site of config.observer_sites) {
    const key = onPage.find((draft) => draft.id === site.id)?.key
    if (key !== undefined) kept.set(site.id, key)
  }
  const held = new Set(kept.values())
  return config.observer_sites.map((site) => ({
    key: kept.get(site.id) ?? (held.has(site.id) ? newSiteKey() : site.id),
    id: site.id,
    name: site.name,
    latitude: String(site.latitude),
    longitude: String(site.longitude),
    timeZone: site.time_zone ?? '',
    publicCoordinates: site.public_coordinates === true,
  }))
}

/** The saved telescopes as the form holds them (#510), each keeping the key its line has on
 *  the page, by the rule `draftsOf` keeps a site's. */
export function equipmentDraftsOf(config: ConfigOut, onPage: readonly EquipmentDraft[] = []): EquipmentDraft[] {
  const kept = new Map<string, string>()
  for (const item of config.equipment) {
    const key = onPage.find((draft) => draft.id === item.id)?.key
    if (key !== undefined) kept.set(item.id, key)
  }
  const held = new Set(kept.values())
  return config.equipment.map((item) => ({
    key: kept.get(item.id) ?? (held.has(item.id) ? newSiteKey() : item.id),
    id: item.id,
    name: item.name,
    description: item.description,
  }))
}

/** An id for a site added under `name`: its letters and digits, lower case, joined by
 *  hyphens, at most 32 characters, "site" where the name has none of them, and numbered
 *  until it is not one of `taken`. What the address bar and the default refer to. A
 *  telescope's id is made the same way (#510), with "telescope" for a name that has none. */
export function newSiteId(name: string, taken: readonly string[], fallback = 'site'): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32)
      .replace(/-+$/, '') || fallback
  if (!taken.includes(base)) return base
  for (let n = 2; ; n += 1) {
    const end = `-${n}`
    const id = base.slice(0, 32 - end.length) + end
    if (!taken.includes(id)) return id
  }
}

/** A typed coordinate as the number it is, or null for text that is not one: blank,
 *  letters, or too large to be finite. */
const coordinate = (typed: string) => {
  const value = typed.trim() === '' ? NaN : Number(typed)
  return Number.isFinite(value) ? value + 0 : null // + 0: "-0" is 0
}

/** Whether two lists hold the same sites in the same order: field by field, so neither the
 *  order the server writes a site's fields in nor a field this page does not know matters. */
function sameSites(a: readonly ObserverSite[], b: readonly ObserverSite[]): boolean {
  return (
    a.length === b.length &&
    a.every((site, i) => {
      const other = b[i]!
      return (
        site.id === other.id &&
        site.name === other.name &&
        site.latitude === other.latitude &&
        site.longitude === other.longitude &&
        site.time_zone === other.time_zone &&
        (site.public_coordinates === true) === (other.public_coordinates === true)
      )
    })
  )
}

/** A site's name as names are told apart: trimmed, and without regard to case as the server
 *  has it (Python's casefold). Lower case, then upper and lower again, which is where ß and
 *  ẞ become ss ("Straße", "STRASSE" and "STRAẞE" are one name); but never through a dotless
 *  ı, which upper case would turn into the I of an i ("Kır" and "Kir" are two). */
export const foldedName = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .split('ı')
    .map((part) => part.toUpperCase().toLowerCase())
    .join('ı')

/** The sites as a save would store them, or null while any coordinate is not a number. */
function sitesToStore(drafts: SiteDraft[]): ObserverSite[] | null {
  const sites: ObserverSite[] = []
  for (const draft of drafts) {
    const latitude = coordinate(draft.latitude)
    const longitude = coordinate(draft.longitude)
    if (latitude === null || longitude === null) return null
    sites.push({ id: draft.id, name: draft.name.trim(), latitude, longitude, time_zone: draft.timeZone || null, public_coordinates: draft.publicCoordinates })
  }
  return sites
}

/** The telescopes as a save would store them (#510): names trimmed, descriptions as one
 *  line. Null while a name is blank or repeats another's. */
export function equipmentToStore(drafts: readonly EquipmentDraft[]): Equipment[] | null {
  const names = new Set<string>()
  const items: Equipment[] = []
  for (const draft of drafts) {
    const name = draft.name.trim()
    const folded = foldedName(name)
    if (name === '' || names.has(folded)) return null
    names.add(folded)
    items.push({ id: draft.id, name, description: oneLine(draft.description) })
  }
  return items
}

function sameEquipment(a: readonly Equipment[], b: readonly Equipment[]): boolean {
  return a.length === b.length && a.every((item, i) => item.id === b[i]!.id && item.name === b[i]!.name && item.description === oneLine(b[i]!.description))
}

/** Everything the config page lets the owner edit, as the form holds it. */
export interface ConfigForm {
  siteTitle: string
  siteDescription: string
  uploadMb: string
  /** `min_label_radius_percent` as typed; blank means unchanged, "0" is a value. */
  labelRadiusPercent: string
  novaKey: string
  style: StyleForm
  publicGallery: boolean
  /** Unlabelled zoom and download (#303, #437): publishes the pixels of the originals of
   *  published images, as zoom tiles and a re-encoded download. */
  publicPlainZoom: boolean
  /** The owner's mark on visitor copies (#303). */
  watermarkEnabled: boolean
  watermarkText: string
  watermarkCorner: WatermarkCorner
  /** A bundled font's file name, as the label style's. */
  watermarkFont: string
  /** Its size, a named step, and its opacity in percent (#344). */
  watermarkSize: WatermarkSize
  watermarkOpacity: number
  /** What a visitor's Catalogues pages show (#302); neither has an environment override. */
  cataloguesShowMissing: boolean
  cataloguesShowCompletion: boolean
  /** Visitors see the app's version (#384); no environment override. */
  showVersion: boolean
  /** The observing sites (#451) as typed, in their order, and the default one's id ('' with
   *  no sites); then the one rule for all of them (#444), where a blank field means
   *  unchanged. No environment override. */
  sites: SiteDraft[]
  defaultSite: string
  siteMinAltitude: string
  siteMinMinutes: string
  /** The telescopes as typed, in their order, and the default one's id ('' with none); then
   *  what visitors are shown of a photo's telescope and site (#510). No environment override. */
  equipment: EquipmentDraft[]
  equipmentDefault: string
  publicShowEquipment: boolean
  publicShowSites: boolean
  publicTitleTags: boolean
  /** The AI overview (#385). Only the key has an environment override. */
  aiEnabled: boolean
  /** A new Claude key as typed; blank means unchanged, and removing it is a separate action. */
  aiKey: string
  aiModel: string
  aiWebSearch: boolean
  aiSignedInOnly: boolean
  /** The monthly budget in dollars as typed; blank means unchanged, "0" is a value. */
  aiBudget: string
}

/** The observing site's limits (#444), as the server checks them: [least, most]. */
export const OBSERVER_LIMITS = {
  latitude: [-90, 90],
  longitude: [-180, 180],
  altitude: [0, 89],
  minutes: [1, 720],
} as const

export const MIN_AI_BUDGET_USD = 0
export const MAX_AI_BUDGET_USD = 1000

/** The site description's limit, as the server checks it (#448). */
export const MAX_SITE_DESCRIPTION = 300

/** Text as one line: every run of white space, line breaks included, is one space. */
export const oneLine = (text: string) => text.trim().split(/\s+/).join(' ')

/** How long the server will find the description (#475): the characters of its one line, an
 *  emoji or any other character outside the basic plane counted once, as Python counts. */
export const descriptionLength = (text: string) => Array.from(oneLine(text)).length

/** The partial update for a save: only what changed, never a locked field, and
 *  default_style as the whole override set (the server replaces it) only when it differs.
 *  A blank upload limit means "unchanged"; removing the key is a separate action. */
export function buildUpdate(form: ConfigForm, config: ConfigOut): ConfigUpdate {
  const locked = (field: string) => config.locked.includes(field)
  const body: ConfigUpdate = {}
  // The saved font travels with the set even when the font list did not load: dropping it
  // would silently unset the owner's font. A font that is no longer bundled earns a 422.
  const next = overridesFromStyleForm(form.style)
  if (!sameOverrides(next, config.default_style)) body.default_style = next
  const title = form.siteTitle.trim()
  // Against the saved value trimmed too: a hand-edited config.json with spaces around the title
  // is not a change the owner made (#351).
  if (!locked('site_title') && title !== config.site_title.trim()) body.site_title = title
  // As the one line the server stores (#448), so a line break or a trailing space the save
  // would fold away is not a change.
  const description = oneLine(form.siteDescription)
  if (description !== oneLine(config.site_description)) body.site_description = description
  const mb = form.uploadMb.trim()
  if (!locked('max_upload_mb') && mb !== '' && mb !== String(config.max_upload_mb)) {
    body.max_upload_mb = Number(mb)
  }
  const pct = form.labelRadiusPercent.trim()
  if (!locked('min_label_radius_percent') && pct !== '' && Number(pct) !== config.min_label_radius_percent) {
    body.min_label_radius_percent = Number(pct)
  }
  if (!locked('public_gallery_enabled') && form.publicGallery !== config.public_gallery_enabled) {
    body.public_gallery_enabled = form.publicGallery
  }
  if (!locked('public_plain_zoom') && form.publicPlainZoom !== config.public_plain_zoom) {
    body.public_plain_zoom = form.publicPlainZoom
  }
  if (form.watermarkEnabled !== config.watermark_enabled) body.watermark_enabled = form.watermarkEnabled
  const mark = form.watermarkText.trim()
  if (mark !== config.watermark_text.trim()) body.watermark_text = mark
  if (form.watermarkCorner !== config.watermark_corner) body.watermark_corner = form.watermarkCorner
  if (form.watermarkFont !== config.watermark_font) body.watermark_font = form.watermarkFont
  if (form.watermarkSize !== config.watermark_size) body.watermark_size = form.watermarkSize
  if (form.watermarkOpacity !== config.watermark_opacity) body.watermark_opacity = form.watermarkOpacity
  if (form.cataloguesShowMissing !== config.catalogues_show_missing) body.catalogues_show_missing = form.cataloguesShowMissing
  if (form.cataloguesShowCompletion !== config.catalogues_show_completion) {
    body.catalogues_show_completion = form.cataloguesShowCompletion
  }
  if (form.showVersion !== config.show_version) body.show_version = form.showVersion
  // The sites go whole, with the default, when anything about them differs (#451): the
  // server replaces the list, and a default sent alone over a list another tab has changed
  // since could name a site that is gone. Compared as they would be stored, so "0.00" over a
  // saved 0, or a space after a name, is no change. While a coordinate is not a number
  // nothing is sent (#459): a number box cannot hold such text, and the browser's own check
  // stops a blank one at the field.
  const sites = sitesToStore(form.sites)
  const defaultSite = form.sites.length > 0 ? form.defaultSite : null
  if (sites !== null && (!sameSites(sites, config.observer_sites) || defaultSite !== config.observer_default_site)) {
    body.observer_sites = sites
    body.observer_default_site = defaultSite
    // The unread sites this save removes from the file, as the panel's notice counted them
    // (#488): the server refuses the save if the file has come to hold another number since.
    if (config.observer_sites_unread > 0) body.observer_sites_unread = config.observer_sites_unread
  }
  const altitude = form.siteMinAltitude.trim()
  if (altitude !== '' && Number(altitude) !== config.observer_min_altitude) body.observer_min_altitude = Number(altitude)
  const minutes = form.siteMinMinutes.trim()
  if (minutes !== '' && Number(minutes) !== config.observer_min_minutes) body.observer_min_minutes = Number(minutes)
  // The telescopes go whole with their default, as the sites do (#510). While a name is
  // blank or repeated nothing is sent: the panel keeps that telescope open until it is right.
  const equipment = equipmentToStore(form.equipment)
  const equipmentDefault = form.equipment.length > 0 ? form.equipmentDefault : null
  if (equipment !== null && (!sameEquipment(equipment, config.equipment) || equipmentDefault !== config.equipment_default)) {
    body.equipment = equipment
    body.equipment_default = equipmentDefault
    // The unread telescopes this save removes from the file, as the sites' above (#510).
    if ((config.equipment_unread ?? 0) > 0) body.equipment_unread = config.equipment_unread
  }
  if (form.publicShowEquipment !== config.public_show_equipment) body.public_show_equipment = form.publicShowEquipment
  if (form.publicShowSites !== config.public_show_sites) body.public_show_sites = form.publicShowSites
  if (form.publicTitleTags !== config.public_title_tags) body.public_title_tags = form.publicTitleTags
  if (!locked('nova_api_key') && form.novaKey.trim()) body.nova_api_key = form.novaKey.trim()
  if (form.aiEnabled !== config.ai_overview_enabled) body.ai_overview_enabled = form.aiEnabled
  if (form.aiModel !== config.ai_overview_model) body.ai_overview_model = form.aiModel
  if (form.aiWebSearch !== config.ai_overview_web_search) body.ai_overview_web_search = form.aiWebSearch
  if (form.aiSignedInOnly !== config.ai_overview_signed_in_only) body.ai_overview_signed_in_only = form.aiSignedInOnly
  const budget = form.aiBudget.trim()
  if (budget !== '' && Number(budget) !== config.ai_overview_monthly_budget_usd) {
    body.ai_overview_monthly_budget_usd = Number(budget)
  }
  if (!locked('anthropic_api_key') && form.aiKey.trim()) body.anthropic_api_key = form.aiKey.trim()
  return body
}

/** The config page's panels, in page order. */
export const CONFIG_PANELS = ['Site', 'Watermark', 'Catalogues', 'Observing sites', 'Equipment', 'Photo details', 'AI overview', 'Solver', 'Default labels'] as const
export type ConfigPanel = (typeof CONFIG_PANELS)[number]

/** Which panel shows each field of an update. A field added to `ConfigUpdate` fails the type
 *  check here until it is placed, so the unsaved-changes bar (#348) can always name it. */
const FIELD_PANEL: Record<keyof ConfigUpdate, ConfigPanel> = {
  site_title: 'Site',
  site_description: 'Site',
  max_upload_mb: 'Site',
  public_gallery_enabled: 'Site',
  public_plain_zoom: 'Site',
  show_version: 'Site',
  watermark_enabled: 'Watermark',
  watermark_text: 'Watermark',
  watermark_corner: 'Watermark',
  watermark_font: 'Watermark',
  watermark_size: 'Watermark',
  watermark_opacity: 'Watermark',
  catalogues_show_missing: 'Catalogues',
  catalogues_show_completion: 'Catalogues',
  observer_sites: 'Observing sites',
  observer_default_site: 'Observing sites',
  observer_sites_unread: 'Observing sites',
  observer_min_altitude: 'Observing sites',
  observer_min_minutes: 'Observing sites',
  equipment: 'Equipment',
  equipment_default: 'Equipment',
  equipment_unread: 'Equipment',
  public_show_equipment: 'Photo details',
  public_show_sites: 'Photo details',
  public_title_tags: 'Photo details',
  anthropic_api_key: 'AI overview',
  ai_overview_enabled: 'AI overview',
  ai_overview_model: 'AI overview',
  ai_overview_web_search: 'AI overview',
  ai_overview_signed_in_only: 'AI overview',
  ai_overview_monthly_budget_usd: 'AI overview',
  nova_api_key: 'Solver',
  min_label_radius_percent: 'Default labels',
  default_style: 'Default labels',
}

/** The panels that hold something not saved, in page order: those a save would send
 *  something of, and Observing sites while a site there cannot be sent yet (a new one with
 *  no position, a coordinate cleared to be retyped). A saved list never holds such a site,
 *  so that is always the owner's unsaved work, along with any removal, renaming or change of
 *  default made beside it; the bar, Discard and the question on leaving must know of it
 *  (#451). Save is still stopped at the blank field by the browser. */
export function unsavedPanels(form: ConfigForm, config: ConfigOut): ConfigPanel[] {
  const touched = new Set<ConfigPanel>(changedPanels(buildUpdate(form, config)))
  if (sitesToStore(form.sites) === null) touched.add('Observing sites')
  if (equipmentToStore(form.equipment) === null) touched.add('Equipment')
  return CONFIG_PANELS.filter((panel) => touched.has(panel))
}

/** The panels a pending update touches, in page order, each once. */
export function changedPanels(update: ConfigUpdate): ConfigPanel[] {
  const touched = new Set((Object.keys(update) as (keyof ConfigUpdate)[]).map((field) => FIELD_PANEL[field]))
  return CONFIG_PANELS.filter((panel) => touched.has(panel))
}
