import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useBlocker } from 'react-router'
import {
  MAX_LABEL_RADIUS_PERCENT,
  MAX_UPLOAD_MB,
  MIN_LABEL_RADIUS_PERCENT,
  MIN_UPLOAD_MB,
  WATERMARK_CORNERS,
  WATERMARK_OPACITY,
  WATERMARK_SIZES,
  api,
  pageError,
  type ConfigOut,
  type FontOut,
  type HealthOut,
  type WatermarkCorner,
  type WatermarkSize,
} from '../api'
import StyleForm from '../style/StyleForm'
import { styleFormFromOverrides, type StyleForm as StyleFormValues } from '../style/styleForm'
import AiOverviewPanel from './AiOverviewPanel'
import ObservingSitesPanel, { type SitesPanelHandle } from './ObservingSitesPanel'
import { buildUpdate, descriptionLength, draftsOf, equipmentDraftsOf, MAX_SITE_DESCRIPTION, unsavedPanels, type ConfigForm, type EquipmentDraft, type SiteDraft } from './configForm'
import EquipmentPanel from './EquipmentPanel'
import LeaveDialog from './LeaveDialog'
import WatermarkSample from './WatermarkSample'
import { NOVA_COPIES_NOTE } from './novaNote'

/** How long "Saved." stays in the bar before the bar leaves. */
const SAVED_NOTICE_MS = 3000
/** The two write-only keys, each removed by its own button. */
type KeyField = 'nova_api_key' | 'anthropic_api_key'

const HEADER_NOT_REFRESHED = 'Saved, but the rest of the site could not be refreshed; reload to see the new title or description.'

const SIZE_LABELS: Record<WatermarkSize, string> = {
  small: 'Small',
  medium: 'Medium',
  large: 'Large',
  xlarge: 'Extra large',
}

const CORNER_LABELS: Record<WatermarkCorner, string> = {
  'top-left': 'Top left',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
}

/** The control to hand the focus back to for an edit made, or a focus held, at `el`. A colour
 *  picker's own controls go when it closes; its swatch stays (#360). */
function standIn(el: HTMLElement): HTMLElement {
  return el.closest('.color-field')?.querySelector<HTMLElement>('.swatch') ?? el
}

export default function ConfigPage({ refreshHealth }: { refreshHealth: () => Promise<HealthOut | null> }) {
  const [config, setConfig] = useState<ConfigOut | null>(null)
  const [fonts, setFonts] = useState<FontOut[] | null>(null) // null: the font list did not load
  const [siteTitle, setSiteTitle] = useState('')
  const [siteDescription, setSiteDescription] = useState('')
  const [uploadMb, setUploadMb] = useState('')
  const [labelRadiusPercent, setLabelRadiusPercent] = useState('')
  const [novaKey, setNovaKey] = useState('')
  const [publicGallery, setPublicGallery] = useState(true)
  const [publicPlainZoom, setPublicPlainZoom] = useState(false)
  const [watermarkEnabled, setWatermarkEnabled] = useState(false)
  const [watermarkText, setWatermarkText] = useState('')
  const [watermarkCorner, setWatermarkCorner] = useState<WatermarkCorner>('bottom-right')
  const [watermarkFont, setWatermarkFont] = useState('')
  const [watermarkSize, setWatermarkSize] = useState<WatermarkSize>('medium')
  const [watermarkOpacity, setWatermarkOpacity] = useState(70)
  const [cataloguesShowMissing, setCataloguesShowMissing] = useState(false)
  const [cataloguesShowCompletion, setCataloguesShowCompletion] = useState(true)
  const [showVersion, setShowVersion] = useState(true)
  // The observing sites (#451) as typed, and the default one's id; then the one rule (#444).
  const [sites, setSites] = useState<SiteDraft[]>([])
  const [defaultSite, setDefaultSite] = useState('')
  const [siteMinAltitude, setSiteMinAltitude] = useState('')
  const [siteMinMinutes, setSiteMinMinutes] = useState('')
  // The telescopes as typed and the default one's id, then what visitors are shown (#510).
  const [equipment, setEquipment] = useState<EquipmentDraft[]>([])
  const [equipmentDefault, setEquipmentDefault] = useState('')
  const [publicShowEquipment, setPublicShowEquipment] = useState(false)
  const [publicShowSites, setPublicShowSites] = useState(false)
  const [publicTitleTags, setPublicTitleTags] = useState(false)
  const [aiEnabled, setAiEnabled] = useState(false)
  const [aiKey, setAiKey] = useState('')
  const [aiModel, setAiModel] = useState('')
  const [aiWebSearch, setAiWebSearch] = useState(true)
  const [aiSignedInOnly, setAiSignedInOnly] = useState(false)
  const [aiBudget, setAiBudget] = useState('')
  const [style, setStyle] = useState<StyleFormValues>(styleFormFromOverrides({}))
  const [busy, setBusy] = useState(false)
  const sitePanel = useRef<SitesPanelHandle>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  /** The field last edited, where the focus last was in the form outside the bar, and whether it
   *  has since moved into the bar: for handing it back when the bar's buttons leave (#351). */
  const lastEdited = useRef<HTMLElement | null>(null)
  const cameFrom = useRef<HTMLElement | null>(null)
  const focusInBar = useRef(false)
  /** The Key field and the Remove key button, and whether the button held the focus when it was
   *  pressed: it leaves once the key is gone, and the focus must not fall with it (#360). */
  const keyField = useRef<HTMLInputElement>(null)
  const removeButton = useRef<HTMLButtonElement>(null)
  const removeHadFocus = useRef(false)
  /** Whether that removal has come back. The effect that hands the focus on must not go by the
   *  `busy` of its own render alone: one left over from an earlier render can run just after the
   *  press, see no save running, and use the focus up while the button is still there. */
  const removeSettled = useRef(false)
  /** The same pair for the Claude key (#385), and which of the two keys was being removed. */
  const aiKeyField = useRef<HTMLInputElement>(null)
  const aiRemoveButton = useRef<HTMLButtonElement>(null)
  const removing = useRef<KeyField>('nova_api_key')
  /** "Stay", as the blocker of the latest render offers it: for use after an await. */
  const stay = useRef<() => void>(() => {})
  const novaNoteId = useId()
  const watermarkTextId = useId()
  const watermarkCornerId = useId()
  const watermarkFontId = useId()
  const siteDescriptionId = useId()
  const titleTagsNoteId = useId()
  const siteDescriptionBox = useRef<HTMLTextAreaElement>(null)
  // Counted as the server counts (#475), so the box has no `maxLength`: that counts an emoji
  // twice and cuts a pasted paragraph before its line breaks are folded away. One too long
  // stays in the box, says by how much, and is the browser's to stop at Save.
  const descriptionOver = descriptionLength(siteDescription) - MAX_SITE_DESCRIPTION
  useEffect(() => {
    siteDescriptionBox.current?.setCustomValidity(
      descriptionOver > 0 ? `Shorten the description by ${descriptionOver} character${descriptionOver === 1 ? '' : 's'}.` : '',
    )
  }) // every draw: the box is not there until the settings are
  const watermarkSizeId = useId()
  const watermarkOpacityId = useId()

  /** Apply a config from the server, loaded or just saved, to every piece of form state.
   *  `sent` is the sites as a save sent them: the answer carries the ids they had then, so
   *  that is what a line is matched to, not what has been typed over them since (a new
   *  site's id follows its name even while its save runs). `sentEquipment` is the same of
   *  the telescopes. */
  const adopt = useCallback((fresh: ConfigOut, sent?: readonly SiteDraft[], sentEquipment?: readonly EquipmentDraft[]) => {
    setConfig(fresh)
    setSiteTitle(fresh.site_title)
    setSiteDescription(fresh.site_description)
    setUploadMb(String(fresh.max_upload_mb))
    setLabelRadiusPercent(String(fresh.min_label_radius_percent))
    setPublicGallery(fresh.public_gallery_enabled)
    setPublicPlainZoom(fresh.public_plain_zoom)
    setWatermarkEnabled(fresh.watermark_enabled)
    setWatermarkText(fresh.watermark_text)
    setWatermarkCorner(fresh.watermark_corner)
    setWatermarkFont(fresh.watermark_font)
    setWatermarkSize(fresh.watermark_size)
    setWatermarkOpacity(fresh.watermark_opacity)
    setCataloguesShowMissing(fresh.catalogues_show_missing)
    setCataloguesShowCompletion(fresh.catalogues_show_completion)
    setShowVersion(fresh.show_version)
    setSites((onPage) => draftsOf(fresh, sent ?? onPage))
    setDefaultSite(fresh.observer_default_site ?? '')
    setSiteMinAltitude(String(fresh.observer_min_altitude))
    setSiteMinMinutes(String(fresh.observer_min_minutes))
    setEquipment((onPage) => equipmentDraftsOf(fresh, sentEquipment ?? onPage))
    setEquipmentDefault(fresh.equipment_default ?? '')
    setPublicShowEquipment(fresh.public_show_equipment)
    setPublicShowSites(fresh.public_show_sites)
    setPublicTitleTags(fresh.public_title_tags)
    setStyle(styleFormFromOverrides(fresh.default_style))
    setNovaKey('')
    setAiEnabled(fresh.ai_overview_enabled)
    setAiKey('')
    setAiModel(fresh.ai_overview_model)
    setAiWebSearch(fresh.ai_overview_web_search)
    setAiSignedInOnly(fresh.ai_overview_signed_in_only)
    setAiBudget(String(fresh.ai_overview_monthly_budget_usd))
  }, [])

  useEffect(() => {
    let cancelled = false
    // The font list is a nicety; the page is still usable (and savable) without it.
    Promise.allSettled([api.config(), api.fonts()]).then(([cfg, list]) => {
      if (cancelled) return
      if (cfg.status === 'rejected') {
        setError(pageError(cfg.reason))
        return
      }
      adopt(cfg.value)
      setFonts(list.status === 'fulfilled' ? list.value : null)
    })
    return () => {
      cancelled = true
    }
  }, [adopt])

  const form: ConfigForm = {
    siteTitle,
    siteDescription,
    uploadMb,
    labelRadiusPercent,
    novaKey,
    style,
    publicGallery,
    publicPlainZoom,
    watermarkEnabled,
    watermarkText,
    watermarkCorner,
    watermarkFont,
    watermarkSize,
    watermarkOpacity,
    cataloguesShowMissing,
    cataloguesShowCompletion,
    showVersion,
    sites,
    defaultSite,
    siteMinAltitude,
    siteMinMinutes,
    equipment,
    equipmentDefault,
    publicShowEquipment,
    publicShowSites,
    publicTitleTags,
    aiEnabled,
    aiKey,
    aiModel,
    aiWebSearch,
    aiSignedInOnly,
    aiBudget,
  }
  // Unsaved means "Save would send something" (#348): the same list Save builds its request
  // from, so the bar never misses a change Save would make. One thing more counts (#451): a
  // site that cannot be sent yet, which Save is stopped for at its blank field.
  const panels = config ? unsavedPanels(form, config) : []
  const dirty = panels.length > 0

  // "Saved." is a passing notice: it leaves, and the bar with it, on its own. Not the word
  // that the rest of the site was not refreshed (#475): it asks for a reload, so it stays
  // until it is dismissed or the owner's next edit makes it stale.
  useEffect(() => {
    if (saved === null || saved === HEADER_NOT_REFRESHED) return
    const timer = window.setTimeout(() => setSaved(null), SAVED_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [saved])

  // Closing or reloading the tab with unsaved changes gets the browser's own question.
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = '' // what older browsers ask for instead of preventDefault
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  // A navigation inside the app (a header link, Back, Forward) that would drop unsaved changes
  // is held until the owner answers. The way to the login page is never held: it is taken after
  // signing out or when the session has ended, and by then nothing can be saved.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && nextLocation.pathname !== '/login' && nextLocation.pathname !== currentLocation.pathname,
  )
  useEffect(() => {
    stay.current = () => blocker.reset?.()
  }, [blocker])

  // The question stands only while there is something to lose. Once a save has landed (the
  // question's own "Save and leave", or one already running when the owner clicked away) nothing
  // is unsaved, and the held navigation goes ahead. This is the one place that lets it through
  // after a save, so a blocker captured before the request can never be the one that is used.
  useEffect(() => {
    if (blocker.state === 'blocked' && !dirty && !busy) blocker.proceed()
  }, [blocker, dirty, busy])

  // Save changes and Discard leave once they have been used, and Dismiss with its message. The
  // focus would fall to the page body with them; it goes back to the field the owner was
  // editing. Not simply the one the focus was on last: reaching the bar by Tab passes every field
  // after the edited one. That one is the fallback, for an edit made in something that has since
  // gone (a colour picker).
  useEffect(() => {
    if (dirty || !focusInBar.current) return
    const at = document.activeElement
    if (at && at !== document.body) {
      // Still on a button that stayed, or already elsewhere. Elsewhere, the owner has taken
      // the focus themselves (a link in the site header, which no handler of the form sees):
      // it is not fetched back the next time this runs, for a notice coming or going (#475).
      if (!at.closest('.unsaved-bar')) focusInBar.current = false
      return
    }
    focusInBar.current = false
    const back = [lastEdited.current, cameFrom.current].find((el) => el?.isConnected)
    back?.focus()
    // `saved` too: Dismiss also leaves with the one saved notice that stays (#475).
  }, [dirty, error, saved])

  // Remove key leaves once the key is gone, and the focus would fall to the page body with it.
  // It goes to the Key field, or stays on the button when the removal was refused (the button
  // is `aria-disabled` while busy, never `disabled`, so the browser does not take the focus
  // off it meanwhile: #389, #418). Only a focus the button really held is handed on (a touch, or a
  // click in Safari, gives it none: moving it would raise a phone's keyboard for nothing), and
  // only if the owner has not put it somewhere else meanwhile.
  const keySet = config?.nova_api_key_set
  const aiKeySet = config?.anthropic_api_key_set
  useEffect(() => {
    if (busy || !removeSettled.current || !removeHadFocus.current) return
    removeHadFocus.current = false
    const at = document.activeElement
    if (at && at !== document.body) return
    const [button, field] = removing.current === 'nova_api_key' ? [removeButton, keyField] : [aiRemoveButton, aiKeyField]
    ;(button.current ?? field.current)?.focus()
  }, [busy, keySet, aiKeySet])

  if (!config) return error ? <p className="error">{error}</p> : <p className="meta">Loading…</p>

  const locked = (field: string) => config.locked.includes(field)
  const lockedNote = (field: string) => `Set by ${config.locked_by[field] ?? 'the environment'}`
  const edit = <T,>(set: (value: T) => void, value: T) => {
    setSaved(null) // any edit makes "Saved." stale,
    setError(null) // and the reason the last save was refused
    set(value)
  }
  const setField = <K extends keyof StyleFormValues>(key: K, value: StyleFormValues[K]) => {
    // A colour picked on the picker's surface is an edit with no change event for the form to
    // see: the focus is in the picker then, and says which swatch it belongs to (#360).
    const at = document.activeElement
    if (at instanceof HTMLElement && at.closest('.color-field')) lastEdited.current = standIn(at)
    edit((v: StyleFormValues[K]) => setStyle((s) => ({ ...s, [key]: v })), value)
  }

  /** Save what changed. Resolves true when it landed, false when it was refused (the reason
   *  is then in the bar and the owner's edits are still on the page). */
  async function saveNow(): Promise<boolean> {
    if (!config) return false
    setBusy(true)
    setError(null)
    setSaved(null)
    try {
      adopt(await api.updateConfig(buildUpdate(form, config)), form.sites, form.equipment)
      const health = await refreshHealth() // the header follows site_title, the gallery site_description
      setSaved(health ? 'Saved.' : HEADER_NOT_REFRESHED)
      return true
    } catch (err) {
      setError(pageError(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return // one save at a time: the button only looks disabled (#389)
    void saveNow()
  }

  /** The leave question's "Save and leave". A field the browser will not accept, or a save the
   *  server refused, closes the question and keeps the owner here with the reason shown (by the
   *  browser at the field, or in the bar). A save that lands leaves the form clean, and the
   *  effect above lets the navigation through. */
  async function saveAndLeave() {
    if (!formRef.current?.reportValidity()) {
      blocker.reset?.()
      return
    }
    if (!(await saveNow())) stay.current()
  }

  /** Turn one of the two "show" switches of Photo details (#510). With the last of them off
   *  there is nothing left to add to a title, so "Add them to titles" goes off with it; it
   *  does not come back by itself when one is switched on again. */
  function showDetail(set: (on: boolean) => void, on: boolean, other: boolean) {
    edit(set, on)
    if (!on && !other) setPublicTitleTags(false)
  }

  /** Back to what is saved, at once: nothing is lost that Save had not been asked to keep. */
  function discard() {
    if (busy) return // what is being saved is not put back under the save
    sitePanel.current?.abandon() // a device location still on its way is not wanted either (#446)
    adopt(config!)
    setError(null)
    setSaved(null)
  }

  /** Removing the key is its own action, done at once: nothing to stage, nothing to explain.
   *  Only the key changes, so the owner's unsaved edits elsewhere on the page stay put. */
  async function removeKey(field: KeyField) {
    if (busy) return // the buttons only look disabled while something is being saved (#418)
    const nova = field === 'nova_api_key'
    removing.current = field
    removeHadFocus.current = document.activeElement === (nova ? removeButton : aiRemoveButton).current
    removeSettled.current = false
    setBusy(true)
    setError(null)
    setSaved(null)
    try {
      setConfig(await api.updateConfig(nova ? { nova_api_key: null } : { anthropic_api_key: null }))
      ;(nova ? setNovaKey : setAiKey)('')
      setSaved('Key removed.')
    } catch (err) {
      setError(pageError(err))
    } finally {
      removeSettled.current = true
      setBusy(false)
    }
  }

  const RULE_SETTERS = { minAltitude: setSiteMinAltitude, minMinutes: setSiteMinMinutes }
  const AI_SETTERS = {
    enabled: setAiEnabled,
    key: setAiKey,
    model: setAiModel,
    webSearch: setAiWebSearch,
    signedInOnly: setAiSignedInOnly,
    budget: setAiBudget,
  }
  const d = config.style_defaults
  const barShown = dirty || busy || saved !== null || error !== null
  // An edit of the owner's own clears `saved`, so this is only ever beside a change that came
  // by itself: a device location that was held through the save (#475).
  const keptNotice = saved === HEADER_NOT_REFRESHED ? `${saved} ` : ''

  return (
    <form
      className="config"
      ref={formRef}
      onSubmit={save}
      onChange={(e) => {
        if (e.target instanceof HTMLElement) lastEdited.current = standIn(e.target)
      }}
      onFocus={(e) => {
        focusInBar.current = e.target.closest('.unsaved-bar') !== null
        if (!e.target.closest('.unsaved-bar, .leave-backdrop')) cameFrom.current = standIn(e.target)
      }}
    >
      <section className="panel">
        <h2>Site</h2>
        <div className="row2">
          <label className="field">
            <span className="field-label">Site title</span>
            <input
              type="text"
              value={siteTitle}
              required
              maxLength={200}
              disabled={locked('site_title')}
              onChange={(e) => edit(setSiteTitle, e.target.value)}
            />
            {locked('site_title') && <span className="field-note">{lockedNote('site_title')}</span>}
          </label>
          <label className="field">
            <span className="field-label">Upload limit (MB)</span>
            <input
              type="number"
              required
              min={MIN_UPLOAD_MB}
              max={MAX_UPLOAD_MB}
              value={uploadMb}
              disabled={locked('max_upload_mb')}
              onChange={(e) => edit(setUploadMb, e.target.value)}
            />
            {locked('max_upload_mb') && <span className="field-note">{lockedNote('max_upload_mb')}</span>}
          </label>
        </div>
        {/* The owner's words about the site (#448). Stored as one line, so the box wraps and a
            line break is only a space; the count is of that line (#475). */}
        <div className="field below-row">
          <label className="field-label" htmlFor={siteDescriptionId}>
            Site description
          </label>
          <textarea
            id={siteDescriptionId}
            aria-describedby={`${siteDescriptionId}-note`}
            ref={siteDescriptionBox}
            rows={4}
            value={siteDescription}
            onChange={(e) => edit(setSiteDescription, e.target.value)}
          />
          <span className="field-note field-count" id={`${siteDescriptionId}-note`}>
            <span>Shown on the gallery page, in search results and in link previews.</span>
            <span className={descriptionOver > 0 ? 'count over' : 'count'}>
              {descriptionOver > 0 ? `${descriptionOver} over` : `${-descriptionOver} left`}
            </span>
          </span>
        </div>
        <label className="field checkbox">
          <span>
            <input
              type="checkbox"
              checked={publicGallery}
              disabled={locked('public_gallery_enabled')}
              onChange={(e) => edit(setPublicGallery, e.target.checked)}
            />{' '}
            Public gallery
          </span>
          <span className="field-note">
            Show published images to visitors who are not signed in.
            {locked('public_gallery_enabled') && <> · {lockedNote('public_gallery_enabled')}</>}
          </span>
        </label>
        <label className="field checkbox">
          <span>
            <input
              type="checkbox"
              checked={publicPlainZoom}
              // Nothing is public while the gallery is off; the choice is kept for when it is.
              disabled={locked('public_plain_zoom') || !publicGallery}
              onChange={(e) => edit(setPublicPlainZoom, e.target.checked)}
            />{' '}
            Unlabelled zoom and download
          </span>
          <span className="field-note">
            Let visitors zoom the unlabelled photo at full resolution, and download it with Labels switched off.
            Anyone can then copy it.
            {locked('public_plain_zoom') && <> · {lockedNote('public_plain_zoom')}</>}
          </span>
        </label>
        <label className="field checkbox">
          <span>
            <input type="checkbox" checked={showVersion} onChange={(e) => edit(setShowVersion, e.target.checked)} /> Show
            the version to visitors
          </span>
          <span className="field-note">
            The version in the header, which links to AstroCaption on GitHub. Off, visitors are not told which version
            runs here, on the page or by the server; you still see it while signed in.
          </span>
        </label>
      </section>

      <section className="panel">
        <h2>Watermark</h2>
        <label className="field checkbox">
          <span>
            <input
              type="checkbox"
              checked={watermarkEnabled}
              onChange={(e) => edit(setWatermarkEnabled, e.target.checked)}
            />{' '}
            Watermark the pictures visitors see
          </span>
          <span className="field-note">
            Applies to the gallery's pictures, the zoom and the download, not to your own files. Saving a change
            here re-makes the pictures of every published image in the background, which can take a few minutes.
            Right after it is switched on the gallery is briefly empty; after a later change visitors see the
            previous mark until each picture is re-made.
          </span>
        </label>
        <div className="field watermark-text">
          <label className="field-label" htmlFor={watermarkTextId}>
            Watermark text
          </label>
          <input
            id={watermarkTextId}
            type="text"
            value={watermarkText}
            maxLength={80}
            placeholder="Your name or your site's address"
            onChange={(e) => edit(setWatermarkText, e.target.value)}
          />
          <button type="button" className="secondary" onClick={() => edit(setWatermarkText, window.location.host)}>
            Use this site's address
          </button>
        </div>
        <div className="row2 watermark-fields">
          <div className="field">
            <label className="field-label" htmlFor={watermarkFontId}>
              Watermark font
            </label>
            {/* The same bundled fonts, by file name, as the label style's select. */}
            <select
              id={watermarkFontId}
              value={watermarkFont}
              disabled={fonts === null}
              onChange={(e) => edit(setWatermarkFont, e.target.value)}
            >
              {!(fonts ?? []).some((f) => f.file === watermarkFont) && (
                <option value={watermarkFont}>
                  {fonts === null ? watermarkFont : `${watermarkFont} (not installed)`}
                </option>
              )}
              {(fonts ?? []).map((f) => (
                <option key={f.file} value={f.file}>
                  {f.family} {f.weight}
                </option>
              ))}
            </select>
            {fonts === null && <span className="field-note">The font list could not be loaded; the saved font is kept.</span>}
          </div>
          <div className="field">
            <label className="field-label" htmlFor={watermarkCornerId}>
              Corner
            </label>
            <select
              id={watermarkCornerId}
              value={watermarkCorner}
              onChange={(e) => edit(setWatermarkCorner, e.target.value as WatermarkCorner)}
            >
              {WATERMARK_CORNERS.map((c) => (
                <option key={c} value={c}>
                  {CORNER_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
        </div>
        {/* Its size and its opacity (#344). The size is a few named steps, like the corner;
            the opacity a slider that stops at 30%, where a mark is still a mark. */}
        <div className="row2 watermark-fields">
          <div className="field">
            <label className="field-label" htmlFor={watermarkSizeId}>
              Watermark size
            </label>
            <select id={watermarkSizeId} value={watermarkSize} onChange={(e) => edit(setWatermarkSize, e.target.value as WatermarkSize)}>
              {WATERMARK_SIZES.map((size) => (
                <option key={size} value={size}>
                  {SIZE_LABELS[size]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={watermarkOpacityId}>
              Opacity
            </label>
            <div className="range-field">
              <input
                id={watermarkOpacityId}
                type="range"
                min={WATERMARK_OPACITY.min}
                max={WATERMARK_OPACITY.max}
                step={WATERMARK_OPACITY.step}
                value={watermarkOpacity}
                aria-valuetext={`${watermarkOpacity}%`}
                onChange={(e) => edit(setWatermarkOpacity, Number(e.target.value))}
              />
              {/* For the eye only: the slider says its own value (`aria-valuetext`), and an
                  <output> here would be a second status region announcing every step. */}
              <span className="range-value" aria-hidden="true">
                {watermarkOpacity}%
              </span>
            </div>
          </div>
        </div>
        <WatermarkSample text={watermarkText} corner={watermarkCorner} font={watermarkFont} size={watermarkSize} opacity={watermarkOpacity} />
      </section>

      <section className="panel">
        <h2>Catalogues</h2>
        <label className="field checkbox">
          <span>
            <input
              type="checkbox"
              checked={cataloguesShowCompletion}
              onChange={(e) => edit(setCataloguesShowCompletion, e.target.checked)}
            />{' '}
            Show completion to visitors
          </span>
          <span className="field-note">
            Visitors see how much of each catalogue is photographed, counting published images only. Off hides the total
            and the percentage, not the count.
          </span>
        </label>
        <label className="field checkbox">
          <span>
            <input
              type="checkbox"
              checked={cataloguesShowMissing}
              onChange={(e) => edit(setCataloguesShowMissing, e.target.checked)}
            />{' '}
            Show missing entries to visitors
          </span>
          <span className="field-note">Off: visitors see only the entries that have a published photo.</span>
        </label>
      </section>

      <ObservingSitesPanel
        ref={sitePanel}
        sites={sites}
        defaultSite={defaultSite}
        savedIds={config.observer_sites.map((site) => site.id)}
        unread={config.observer_sites_unread}
        use={config.site_use}
        strays={config.site_strays}
        rule={{ minAltitude: siteMinAltitude, minMinutes: siteMinMinutes }}
        onSites={(next, nextDefault) =>
          edit((to: { sites: SiteDraft[]; defaultSite: string }) => {
            setSites(to.sites)
            setDefaultSite(to.defaultSite)
          }, { sites: next, defaultSite: nextDefault })
        }
        onRule={(field, value) => edit(RULE_SETTERS[field], value)}
        // Not through `edit`: a location held through a save is not an edit of this moment.
        // Why the save failed stays in the bar (#446), and so does the word that it landed
        // without the rest of the site being refreshed (#475); a plain "Saved." gives way to
        // the unsaved change, as the bar has room for one or the other.
        onLate={(siteKey, latitude, longitude) => setSites((now) => now.map((site) => (site.key === siteKey ? { ...site, latitude, longitude } : site)))}
        busy={busy}
      />

      <EquipmentPanel
        equipment={equipment}
        defaultId={equipmentDefault}
        savedIds={config.equipment.map((item) => item.id)}
        use={config.equipment_use}
        strays={config.equipment_strays}
        unread={config.equipment_unread}
        onChange={(next, nextDefault) =>
          edit((to: { equipment: EquipmentDraft[]; defaultId: string }) => {
            setEquipment(to.equipment)
            setEquipmentDefault(to.defaultId)
          }, { equipment: next, defaultId: nextDefault })
        }
        busy={busy}
      />

      {/* What a visitor is shown of a photo's telescope and site (#510). All off, nothing is. */}
      <section className="panel">
        <h2>Photo details</h2>
        <p className="field-note panel-lead">What visitors see about how a published photo was taken. All off, a photo’s page shows only its title.</p>
        <label className="field checkbox">
          <span>
            <input type="checkbox" checked={publicShowEquipment} onChange={(e) => showDetail(setPublicShowEquipment, e.target.checked, publicShowSites)} /> Show the telescope on
            published photos
          </span>
        </label>
        <label className="field checkbox">
          <span>
            <input type="checkbox" checked={publicShowSites} onChange={(e) => showDetail(setPublicShowSites, e.target.checked, publicShowEquipment)} /> Show the observing site’s name on
            published photos
          </span>
          <span className="field-note">Names only. Coordinates are shown only for the sites ticked under Observing sites.</span>
        </label>
        {/* Nothing to add while neither is shown: it cannot be switched on then, and goes off
            with the last of the two (`showDetail`). Not `disabled` (#389): it keeps the focus.
            One saved on with neither shown (a hand-edited file) can still be switched off. */}
        <label className="field checkbox">
          <span>
            <input
              type="checkbox"
              checked={publicTitleTags}
              aria-disabled={!(publicShowEquipment || publicShowSites || publicTitleTags)}
              aria-describedby={titleTagsNoteId}
              onChange={(e) => {
                if (!e.target.checked || publicShowEquipment || publicShowSites) edit(setPublicTitleTags, e.target.checked)
              }}
            />{' '}
            Add them to titles and addresses
          </span>
          <span className="field-note" id={titleTagsNoteId}>
            {publicShowEquipment || publicShowSites
              ? 'For example: Gamma Cygni Nebula (Seestar S30 @ Cherry Springs Park, PA).'
              : 'Switch on the telescope or the site name first.'}
          </span>
        </label>
        <p className="field-note">
          Visitors see these on the gallery, on each photo’s page and in search. A change here changes the addresses of the photos it touches; the old
          addresses lead to the new ones.
        </p>
      </section>

      <AiOverviewPanel
        config={config}
        values={{
          enabled: aiEnabled,
          key: aiKey,
          model: aiModel,
          webSearch: aiWebSearch,
          signedInOnly: aiSignedInOnly,
          budget: aiBudget,
        }}
        onChange={(field, value) => edit(AI_SETTERS[field] as (v: typeof value) => void, value)}
        busy={busy}
        unsaved={panels.includes('AI overview')}
        onRemoveKey={() => void removeKey('anthropic_api_key')}
        keyFieldRef={aiKeyField}
        removeButtonRef={aiRemoveButton}
      />

      <section className="panel">
        <h2>Solver</h2>
        <p className="status-line">
          <span className={`dot ${config.nova_api_key_set ? 'ok' : ''}`} aria-hidden="true" />
          nova.astrometry.net key {config.nova_api_key_set ? 'set' : 'not set'}
          {locked('nova_api_key') && <span className="field-note"> · {lockedNote('nova_api_key')}</span>}
        </p>
        {!locked('nova_api_key') && (
          <div className="row2 row2-action">
            <label className="field">
              <span className="field-label">{config.nova_api_key_set ? 'Replace key' : 'Key'}</span>
              <input
                type="text"
                value={novaKey}
                autoComplete="off"
                placeholder="Paste the key from your nova profile"
                aria-describedby={novaNoteId}
                ref={keyField}
                onChange={(e) => edit(setNovaKey, e.target.value)}
              />
            </label>
            {config.nova_api_key_set && (
              <button
                type="button"
                className="secondary"
                ref={removeButton}
                aria-disabled={busy}
                onClick={() => void removeKey('nova_api_key')}
              >
                Remove key
              </button>
            )}
          </div>
        )}
        <p className="field-note" id={novaNoteId}>
          {NOVA_COPIES_NOTE}
        </p>
      </section>

      <section className="panel">
        <h2>Default labels</h2>
        <label className="field half-input">
          <span className="field-label">Label objects at least this large (% of image width)</span>
          <input
            type="number"
            required
            min={MIN_LABEL_RADIUS_PERCENT}
            max={MAX_LABEL_RADIUS_PERCENT}
            step="any"
            value={labelRadiusPercent}
            disabled={locked('min_label_radius_percent')}
            onChange={(e) => edit(setLabelRadiusPercent, e.target.value)}
          />
          <span className="field-note">
            An object whose radius is at least this share of the image width starts drawn; smaller ones are listed in the
            Objects tab but off. 0 draws every object with a known size. Applies to new solves and re-solves, not to
            layouts you already have.
            {locked('min_label_radius_percent') && <> · {lockedNote('min_label_radius_percent')}</>}
          </span>
        </label>
        <StyleForm mode="overrides" values={style} defaults={d} fonts={fonts} onChange={setField}>
          <p className="field-note">
            Applies to newly solved images. Blank fields keep the built-in defaults; the four sizes then scale with each image.
          </p>
        </StyleForm>
      </section>

      {/* Inside the form, so its Save is the form's submit button (Enter in a field still saves);
          pinned to the window's foot, so it is in view wherever the page is scrolled (#348).
          Always in the page, out of sight while it has nothing to say: a screen reader announces
          words put into a status region it already knows, not a region that arrives full (#351).
          The words alone are the region, so the buttons are not read out with them. */}
      <div className={`unsaved-bar${barShown ? ' shown' : ''}${dirty ? ' pending' : ''}`}>
        <span className={`unsaved-text${error && !busy ? ' error' : ''}`} role="status">
          {busy ? 'Saving…' : (error ?? (dirty ? `${keptNotice}Unsaved changes: ${panels.join(', ')}` : saved))}
        </span>
        {dirty && (
          <>
            {/* `aria-disabled`, not `disabled`, while a save runs: a browser takes the focus
                off a button as it is disabled and leaves it on the page body, where it stays
                if the save is refused and the button comes back (#389). The presses are
                turned away in `save` and `discard`. */}
            <button type="button" className="secondary" aria-disabled={busy} onClick={discard}>
              Discard
            </button>
            <button type="submit" aria-disabled={busy}>
              Save changes
            </button>
          </>
        )}
        {!dirty && !busy && (error !== null || saved === HEADER_NOT_REFRESHED) && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setError(null)
              setSaved(null)
            }}
          >
            Dismiss
          </button>
        )}
      </div>
      {/* Its three answers are plain buttons, so none of them submits the form it sits in. */}
      {blocker.state === 'blocked' && (
        <LeaveDialog
          detail={busy ? 'Saving your changes…' : `Not saved yet: ${panels.join(', ')}.`}
          busy={busy}
          onSave={() => void saveAndLeave()}
          onLeave={() => blocker.proceed()}
          onStay={() => blocker.reset()}
        />
      )}
    </form>
  )
}
