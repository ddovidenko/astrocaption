import { useCallback, useEffect, useId, useState } from 'react'
import {
  MAX_LABEL_RADIUS_PERCENT,
  MAX_UPLOAD_MB,
  MIN_LABEL_RADIUS_PERCENT,
  MIN_UPLOAD_MB,
  WATERMARK_CORNERS,
  api,
  pageError,
  type ConfigOut,
  type FontOut,
  type HealthOut,
  type WatermarkCorner,
} from '../api'
import StyleForm from '../style/StyleForm'
import { styleFormFromOverrides, type StyleForm as StyleFormValues } from '../style/styleForm'
import { buildUpdate } from './configForm'
import WatermarkSample from './WatermarkSample'
import { NOVA_COPIES_NOTE } from './novaNote'

const HEADER_NOT_REFRESHED = 'Saved, but the page header could not be refreshed; reload to see the new title.'

const CORNER_LABELS: Record<WatermarkCorner, string> = {
  'top-left': 'Top left',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
}

export default function ConfigPage({ refreshHealth }: { refreshHealth: () => Promise<HealthOut | null> }) {
  const [config, setConfig] = useState<ConfigOut | null>(null)
  const [fonts, setFonts] = useState<FontOut[] | null>(null) // null: the font list did not load
  const [siteTitle, setSiteTitle] = useState('')
  const [uploadMb, setUploadMb] = useState('')
  const [labelRadiusPercent, setLabelRadiusPercent] = useState('')
  const [novaKey, setNovaKey] = useState('')
  const [publicGallery, setPublicGallery] = useState(true)
  const [publicPlainZoom, setPublicPlainZoom] = useState(false)
  const [watermarkEnabled, setWatermarkEnabled] = useState(false)
  const [watermarkText, setWatermarkText] = useState('')
  const [watermarkCorner, setWatermarkCorner] = useState<WatermarkCorner>('bottom-right')
  const [watermarkFont, setWatermarkFont] = useState('')
  const [cataloguesShowMissing, setCataloguesShowMissing] = useState(false)
  const [cataloguesShowCompletion, setCataloguesShowCompletion] = useState(true)
  const [style, setStyle] = useState<StyleFormValues>(styleFormFromOverrides({}))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const novaNoteId = useId()
  const watermarkTextId = useId()
  const watermarkCornerId = useId()
  const watermarkFontId = useId()

  /** Apply a config from the server, loaded or just saved, to every piece of form state. */
  const adopt = useCallback((fresh: ConfigOut) => {
    setConfig(fresh)
    setSiteTitle(fresh.site_title)
    setUploadMb(String(fresh.max_upload_mb))
    setLabelRadiusPercent(String(fresh.min_label_radius_percent))
    setPublicGallery(fresh.public_gallery_enabled)
    setPublicPlainZoom(fresh.public_plain_zoom)
    setWatermarkEnabled(fresh.watermark_enabled)
    setWatermarkText(fresh.watermark_text)
    setWatermarkCorner(fresh.watermark_corner)
    setWatermarkFont(fresh.watermark_font)
    setCataloguesShowMissing(fresh.catalogues_show_missing)
    setCataloguesShowCompletion(fresh.catalogues_show_completion)
    setStyle(styleFormFromOverrides(fresh.default_style))
    setNovaKey('')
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

  if (!config) return error ? <p className="error">{error}</p> : <p className="meta">Loading…</p>

  const locked = (field: string) => config.locked.includes(field)
  const lockedNote = (field: string) => `Set by ${config.locked_by[field] ?? 'the environment'}`
  const edit = <T,>(set: (value: T) => void, value: T) => {
    setSaved(null) // any edit makes "Saved." stale
    set(value)
  }
  const setField = <K extends keyof StyleFormValues>(key: K, value: StyleFormValues[K]) =>
    edit((v: StyleFormValues[K]) => setStyle((s) => ({ ...s, [key]: v })), value)

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!config) return
    setBusy(true)
    setError(null)
    setSaved(null)
    const body = buildUpdate(
      {
        siteTitle,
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
        cataloguesShowMissing,
        cataloguesShowCompletion,
      },
      config,
    )
    try {
      adopt(await api.updateConfig(body))
      const health = await refreshHealth() // the header title follows site_title
      setSaved(health ? 'Saved.' : HEADER_NOT_REFRESHED)
    } catch (err) {
      setError(pageError(err))
    } finally {
      setBusy(false)
    }
  }

  /** Removing the key is its own action, done at once: nothing to stage, nothing to explain.
   *  Only the key changes, so the owner's unsaved edits elsewhere on the page stay put. */
  async function removeKey() {
    setBusy(true)
    setError(null)
    setSaved(null)
    try {
      setConfig(await api.updateConfig({ nova_api_key: null }))
      setNovaKey('')
      setSaved('Key removed.')
    } catch (err) {
      setError(pageError(err))
    } finally {
      setBusy(false)
    }
  }

  const d = config.style_defaults

  return (
    <form className="config" onSubmit={save}>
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
            Unlabelled zoom
          </span>
          <span className="field-note">
            Let visitors zoom the unlabelled photo at full resolution. Anyone can then copy it.
            {locked('public_plain_zoom') && <> · {lockedNote('public_plain_zoom')}</>}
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
        <WatermarkSample text={watermarkText} corner={watermarkCorner} font={watermarkFont} />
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
                onChange={(e) => edit(setNovaKey, e.target.value)}
              />
            </label>
            {config.nova_api_key_set && (
              <button type="button" className="secondary" disabled={busy} onClick={() => void removeKey()}>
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
        <div className="row2">
          <label className="field">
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
        </div>
        <StyleForm mode="overrides" values={style} defaults={d} fonts={fonts} onChange={setField}>
          <p className="field-note">
            Applies to newly solved images. Blank fields keep the built-in defaults; the four sizes then scale with each image.
            The preview draws the text near its real size, smaller when it would not fit, and every width in proportion to it.
          </p>
        </StyleForm>
      </section>

      <div className="actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
        {saved && <span className="meta">{saved}</span>}
        {error && <span className="error">{error}</span>}
      </div>
    </form>
  )
}
