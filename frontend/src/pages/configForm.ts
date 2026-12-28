import type { ConfigOut, ConfigUpdate, StyleOverrides, WatermarkCorner, WatermarkSize } from '../api'
import { overridesFromStyleForm, type StyleForm } from '../style/styleForm'

/** True when two override sets carry the same fields and values, whatever their key order.
 *  Values are primitives (string, number, boolean), so one level of comparison is enough. */
export function sameOverrides(a: StyleOverrides, b: StyleOverrides): boolean {
  const set = (o: StyleOverrides) => Object.entries(o).filter(([, v]) => v !== undefined)
  const ea = set(a)
  const eb = new Map(set(b))
  return ea.length === eb.size && ea.every(([k, v]) => eb.has(k) && eb.get(k) === v)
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
  /** The observing site (#444), as typed. Both coordinates blank means no site; a blank rule
   *  field means unchanged. No environment override. */
  siteLatitude: string
  siteLongitude: string
  siteMinAltitude: string
  siteMinMinutes: string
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
  // A coordinate is a number or, blank, none: 0 is a place. Compared as numbers, so "0.00"
  // over a saved 0 is no change. The site goes whole when either differs: one coordinate over
  // a site another tab has changed since would save a place nobody entered. One blank beside
  // one filled goes as it is, for the server to refuse in its own words (the page's fields
  // stop it first).
  const coordinate = (typed: string) => (typed.trim() === '' ? null : Number(typed))
  const latitude = coordinate(form.siteLatitude)
  const longitude = coordinate(form.siteLongitude)
  // Text that is not a number goes nowhere (#459): as JSON it would be a null, which clears.
  // A number box cannot hold such text; this keeps that from mattering.
  const sendable = (value: number | null) => value === null || Number.isFinite(value)
  if (sendable(latitude) && sendable(longitude) && (latitude !== config.observer_latitude || longitude !== config.observer_longitude)) {
    body.observer_latitude = latitude
    body.observer_longitude = longitude
  }
  const altitude = form.siteMinAltitude.trim()
  if (altitude !== '' && Number(altitude) !== config.observer_min_altitude) body.observer_min_altitude = Number(altitude)
  const minutes = form.siteMinMinutes.trim()
  if (minutes !== '' && Number(minutes) !== config.observer_min_minutes) body.observer_min_minutes = Number(minutes)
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
export const CONFIG_PANELS = ['Site', 'Watermark', 'Catalogues', 'Observing site', 'AI overview', 'Solver', 'Default labels'] as const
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
  observer_latitude: 'Observing site',
  observer_longitude: 'Observing site',
  observer_min_altitude: 'Observing site',
  observer_min_minutes: 'Observing site',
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

/** The panels a pending update touches, in page order, each once. */
export function changedPanels(update: ConfigUpdate): ConfigPanel[] {
  const touched = new Set((Object.keys(update) as (keyof ConfigUpdate)[]).map((field) => FIELD_PANEL[field]))
  return CONFIG_PANELS.filter((panel) => touched.has(panel))
}
