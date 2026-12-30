import { describe, expect, it } from 'vitest'
import type { ConfigOut } from '../api'
import { normalizeHex, type StyleForm } from '../style/styleForm'
import { buildUpdate, changedPanels, draftsOf, equipmentDraftsOf, equipmentToStore, newSiteId, sameOverrides, unsavedPanels, type EquipmentDraft, type SiteDraft } from './configForm'

const empty: StyleForm = {
  font_file: '',
  font_size: '',
  text_color: '',
  marker_color: '',
  leader_color: '',
  halo: '',
  halo_color: '',
  halo_width: '',
  marker_width: '',
  marker_min_radius: '',
  show_aliases: '',
  max_aliases: '',
  name_preference: '',
}

/** The AI overview's part of the form (#385), as the fixtures' saved config has it. */
const aiForm = {
  aiEnabled: false,
  aiKey: '',
  aiModel: 'claude-sonnet-5-6',
  aiWebSearch: true,
  aiSignedInOnly: false,
  aiBudget: '5',
}

describe('config form helpers', () => {
  it('names the panels a pending update touches, in page order, each once', () => {
    expect(changedPanels({})).toEqual([])
    expect(changedPanels({ watermark_text: 'x', watermark_enabled: true, site_title: 'Sky' })).toEqual(['Site', 'Watermark'])
    expect(changedPanels({ default_style: {}, nova_api_key: 'k', catalogues_show_missing: true })).toEqual([
      'Catalogues',
      'Solver',
      'Default labels',
    ])
    expect(changedPanels({ nova_api_key: 'k', ai_overview_enabled: true, anthropic_api_key: 'a' })).toEqual([
      'AI overview',
      'Solver',
    ])
  })

  it('compares override sets regardless of key order', () => {
    expect(sameOverrides({ halo: false, font_size: 30 }, { font_size: 30, halo: false })).toBe(true)
    expect(sameOverrides({}, {})).toBe(true)
    expect(sameOverrides({ halo: false }, { halo: true })).toBe(false)
    expect(sameOverrides({ halo: false }, {})).toBe(false)
    expect(sameOverrides({ font_size: 30 }, { font_size: 30, halo: false })).toBe(false)
    // An explicit undefined is the same as an absent field: neither is sent.
    expect(sameOverrides({ halo: false, font_size: undefined }, { halo: false })).toBe(true)
  })

  describe('buildUpdate', () => {
    const config: ConfigOut = {
      site_title: 'Sky',
      site_description: '',
      max_upload_mb: 60,
      public_gallery_enabled: true,
      public_plain_zoom: false,
      watermark_enabled: false,
      watermark_text: '',
      watermark_corner: 'bottom-right',
      watermark_font: 'Inter-Regular.ttf',
      watermark_size: 'medium',
      watermark_opacity: 70,
      nova_api_key_set: true,
      solve_timeout_seconds: 900,
      upload_chunk_mb: 16,
      min_label_radius_percent: 0.4,
      catalogues_show_missing: false,
      catalogues_show_completion: true,
      show_version: true,
      observer_sites: [],
      observer_default_site: null,
      observer_sites_unread: 0,
      equipment: [],
      equipment_default: null,
      public_show_equipment: false,
      public_show_sites: false,
      public_title_tags: false,
      observer_min_altitude: 30,
      observer_min_minutes: 30,
      anthropic_api_key_set: false,
      ai_overview_enabled: false,
      ai_overview_model: 'claude-sonnet-5-6',
      ai_overview_web_search: true,
      ai_overview_signed_in_only: false,
      ai_overview_monthly_budget_usd: 5,
      ai_prices_as_of: '2026-12-22',
      ai_usage: { month_spend_usd: 0, overviews_this_month: 0, average_usd: null },
      default_style: { font_file: 'Roboto-Bold.ttf' },
      style_defaults: {
        font_file: 'Inter-Regular.ttf',
        text_color: '#FFFFFF',
        marker_color: '#FFD54A',
        leader_color: '#FFD54A',
        halo: true,
        halo_color: '#000000',
        show_aliases: true,
        max_aliases: 2,
        name_preference: 'popular',
      },
      locked: [],
      locked_by: {},
    }
    const form = {
      siteTitle: 'Sky',
      siteDescription: '',
      uploadMb: '60',
      labelRadiusPercent: '0.4',
      novaKey: '',
      style: { ...empty, font_file: 'Roboto-Bold.ttf' },
      publicGallery: true,
      publicPlainZoom: false,
      watermarkEnabled: false,
      watermarkText: '',
      watermarkCorner: 'bottom-right' as const,
      watermarkFont: 'Inter-Regular.ttf',
      watermarkSize: 'medium' as const,
      watermarkOpacity: 70,
      cataloguesShowMissing: false,
      cataloguesShowCompletion: true,
      showVersion: true,
      sites: [],
      defaultSite: '',
      siteMinAltitude: '30',
      siteMinMinutes: '30',
      equipment: [],
      equipmentDefault: '',
      publicShowEquipment: false,
      publicShowSites: false,
      publicTitleTags: false,
      ...aiForm,
    }

    it('sends nothing when nothing changed', () => {
      expect(buildUpdate(form, config)).toEqual({})
    })

    it('sends only the changed scalars, trimmed, and treats a blank limit as unchanged', () => {
      expect(buildUpdate({ ...form, siteTitle: '  New sky ', uploadMb: '' }, config)).toEqual({ site_title: 'New sky' })
      expect(buildUpdate({ ...form, uploadMb: '12' }, config)).toEqual({ max_upload_mb: 12 })
    })

    // #448: stored as one line, so white space the server would fold is not a change.
    it('sends the site description as one line, only when that line differs', () => {
      expect(buildUpdate({ ...form, siteDescription: ' Deep sky\n from  Texas ' }, config)).toEqual({ site_description: 'Deep sky from Texas' })
      const saved = { ...config, site_description: 'Deep sky from Texas' }
      expect(buildUpdate({ ...form, siteDescription: 'Deep sky\nfrom Texas ' }, saved)).toEqual({})
      expect(buildUpdate({ ...form, siteDescription: '  \n ' }, saved)).toEqual({ site_description: '' })
      expect(changedPanels({ site_description: 'x' })).toEqual(['Site'])
    })

    it('sends the label threshold as a number, 0 included, and a blank one as unchanged (#211)', () => {
      expect(buildUpdate({ ...form, labelRadiusPercent: '1.5' }, config)).toEqual({ min_label_radius_percent: 1.5 })
      expect(buildUpdate({ ...form, labelRadiusPercent: '0' }, config)).toEqual({ min_label_radius_percent: 0 })
      expect(buildUpdate({ ...form, labelRadiusPercent: '' }, config)).toEqual({})
      expect(buildUpdate({ ...form, labelRadiusPercent: '0.4' }, config)).toEqual({})
      const locked = {
        ...config,
        locked: ['min_label_radius_percent'],
        locked_by: { min_label_radius_percent: 'ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT' },
      }
      expect(buildUpdate({ ...form, labelRadiusPercent: '2' }, locked)).toEqual({})
    })

    it('never sends a locked field', () => {
      const locked = {
        ...config,
        locked: ['site_title', 'max_upload_mb', 'nova_api_key'],
        locked_by: { site_title: 'ASTROCAPTION_SITE_TITLE', max_upload_mb: 'ASTROCAPTION_MAX_UPLOAD_MB', nova_api_key: 'NOVA_API_KEY' },
      }
      expect(buildUpdate({ ...form, siteTitle: 'Other', uploadMb: '9', novaKey: 'abc' }, locked)).toEqual({})
    })

    it('stores colours in the six-digit form the server accepts', () => {
      expect(normalizeHex('#fff')).toBe('#ffffff')
      expect(normalizeHex('AbC')).toBe('#AAbbCC')
      expect(normalizeHex(' #ff8800 ')).toBe('#ff8800')
      expect(normalizeHex('red')).toBe('red') // left for the server's plain 422
      expect(buildUpdate({ ...form, style: { ...form.style, text_color: '#fff' } }, config)).toEqual({
        default_style: { font_file: 'Roboto-Bold.ttf', text_color: '#ffffff' },
      })
    })

    it('sends a typed key trimmed and never an empty one', () => {
      expect(buildUpdate({ ...form, novaKey: ' abc ' }, config)).toEqual({ nova_api_key: 'abc' })
      expect(buildUpdate({ ...form, novaKey: '   ' }, config)).toEqual({})
    })

    it('sends each AI overview setting only when it differs from what is saved (#385)', () => {
      expect(buildUpdate({ ...form, aiEnabled: true }, config)).toEqual({ ai_overview_enabled: true })
      expect(buildUpdate({ ...form, aiModel: 'claude-opus-5-6' }, config)).toEqual({ ai_overview_model: 'claude-opus-5-6' })
      expect(buildUpdate({ ...form, aiWebSearch: false }, config)).toEqual({ ai_overview_web_search: false })
      expect(buildUpdate({ ...form, aiSignedInOnly: true }, config)).toEqual({ ai_overview_signed_in_only: true })
    })

    it('sends the AI budget as a number, 0 included, and a blank or equal one as unchanged (#385)', () => {
      expect(buildUpdate({ ...form, aiBudget: '7.5' }, config)).toEqual({ ai_overview_monthly_budget_usd: 7.5 })
      expect(buildUpdate({ ...form, aiBudget: '0' }, config)).toEqual({ ai_overview_monthly_budget_usd: 0 })
      expect(buildUpdate({ ...form, aiBudget: '' }, config)).toEqual({})
      expect(buildUpdate({ ...form, aiBudget: '5.00' }, config)).toEqual({})
    })

    it('sends a typed Claude key trimmed, never an empty one, never a locked one (#385)', () => {
      expect(buildUpdate({ ...form, aiKey: '  sk-x  ' }, config)).toEqual({ anthropic_api_key: 'sk-x' })
      expect(buildUpdate({ ...form, aiKey: '  ' }, config)).toEqual({})
      const locked = { ...config, locked: ['anthropic_api_key'], locked_by: { anthropic_api_key: 'ANTHROPIC_API_KEY' } }
      expect(buildUpdate({ ...form, aiKey: 'sk-x' }, locked)).toEqual({})
    })

    it('sends default_style as the whole set only when it differs, keeping the stored font', () => {
      const changed = buildUpdate({ ...form, style: { ...form.style, text_color: '#ff8800' } }, config)
      expect(changed).toEqual({ default_style: { font_file: 'Roboto-Bold.ttf', text_color: '#ff8800' } })
    })

    describe('the observing sites (#451)', () => {
      const home = { id: 'home', name: 'Home', latitude: 47.37, longitude: 8.54, time_zone: null, public_coordinates: false }
      const namibia = { id: 'namibia', name: 'Namibia', latitude: -23.24, longitude: 16.36, time_zone: 'Africa/Windhoek', public_coordinates: false }
      const set = { ...config, observer_sites: [home, namibia], observer_default_site: 'home' }
      const typed = { ...form, sites: draftsOf(set), defaultSite: 'home' }

      it('holds a saved site as it is typed: numbers as text, no zone as blank', () => {
        // A saved site's key, which the page knows it by and never sends, is its id.
        expect(draftsOf(set)).toEqual([
          { key: 'home', id: 'home', name: 'Home', latitude: '47.37', longitude: '8.54', timeZone: '', publicCoordinates: false },
          { key: 'namibia', id: 'namibia', name: 'Namibia', latitude: '-23.24', longitude: '16.36', timeZone: 'Africa/Windhoek', publicCoordinates: false },
        ])
        // Put back after a save or a Discard, a site keeps the key it had on the page: it is
        // the same line, open or not, whatever id the save gave it.
        const onPage = [{ ...draftsOf(set)[1]!, key: 'new:7' }]
        expect(draftsOf(set, onPage).map((site) => site.key)).toEqual(['home', 'new:7'])
        // No two lines share a key, even when one on the page holds the key that another's
        // id would give it (a list changed from another tab meanwhile).
        const odd = [{ ...draftsOf(set)[1]!, key: 'home' }]
        const keys = draftsOf(set, odd).map((site) => site.key)
        expect(keys[1]).toBe('home')
        expect(keys[0]).not.toBe('home')
        expect(keys[0]).toMatch(/^new:/)
        expect(draftsOf(config)).toEqual([])
        expect(draftsOf({ ...config, observer_sites: [{ ...home, latitude: 0, longitude: 0 }] })[0]).toMatchObject({ latitude: '0', longitude: '0' })
      })

      it('sends nothing for sites that are as they were saved, however they are typed', () => {
        expect(buildUpdate(typed, set)).toEqual({})
        const spaced = typed.sites.map((s) => ({ ...s, name: `  ${s.name} `, latitude: ` ${s.latitude}0 ` }))
        expect(buildUpdate({ ...typed, sites: spaced }, set)).toEqual({})
        const at0 = { ...config, observer_sites: [{ ...home, latitude: 0, longitude: 0 }], observer_default_site: 'home' }
        expect(buildUpdate({ ...form, sites: [{ key: 'home', id: 'home', name: 'Home', latitude: '0.00', longitude: '-0', timeZone: '', publicCoordinates: false }], defaultSite: 'home' }, at0)).toEqual({})
      })

      it('compares the sites field by field, not by how the server happens to write them', () => {
        // The same sites with their fields in another order, and one the form does not know.
        const shuffled = set.observer_sites.map((site) => ({ time_zone: site.time_zone, longitude: site.longitude, name: site.name, extra: 1, latitude: site.latitude, id: site.id }))
        expect(buildUpdate(typed, { ...set, observer_sites: shuffled })).toEqual({})
        expect(buildUpdate({ ...typed, sites: [...typed.sites].reverse() }, set)).toMatchObject({ observer_default_site: 'home' }) // order is a difference
      })

      it('sends the whole list and the default when anything about them changes', () => {
        const both = (sites: unknown[], observer_default_site: string | null) => ({ observer_sites: sites, observer_default_site })
        const edit = (index: number, over: Partial<SiteDraft>) => typed.sites.map((s, i) => (i === index ? { ...s, ...over } : s))
        expect(buildUpdate({ ...typed, sites: edit(1, { name: ' Gamsberg ' }) }, set)).toEqual(both([home, { ...namibia, name: 'Gamsberg' }], 'home'))
        expect(buildUpdate({ ...typed, sites: edit(0, { longitude: '9' }) }, set)).toEqual(both([{ ...home, longitude: 9 }, namibia], 'home'))
        expect(buildUpdate({ ...typed, sites: edit(0, { timeZone: 'Europe/Zurich' }) }, set)).toEqual(both([{ ...home, time_zone: 'Europe/Zurich' }, namibia], 'home'))
        expect(buildUpdate({ ...typed, sites: edit(1, { timeZone: '', publicCoordinates: false }) }, set)).toEqual(both([home, { ...namibia, time_zone: null }], 'home'))
        // The default alone is a change, and goes with the list.
        expect(buildUpdate({ ...typed, defaultSite: 'namibia' }, set)).toEqual(both([home, namibia], 'namibia'))
        // One removed.
        expect(buildUpdate({ ...typed, sites: [typed.sites[1]!], defaultSite: 'namibia' }, set)).toEqual(both([namibia], 'namibia'))
        // A first site.
        expect(buildUpdate({ ...form, sites: [{ key: 'home', id: 'home', name: 'Home', latitude: '0', longitude: '0', timeZone: '', publicCoordinates: false }], defaultSite: 'home' }, config)).toEqual(
          both([{ ...home, latitude: 0, longitude: 0 }], 'home'),
        )
      })

      it('sends an empty list and no default when the last site is removed', () => {
        expect(buildUpdate({ ...typed, sites: [], defaultSite: '' }, set)).toEqual({ observer_sites: [], observer_default_site: null })
        expect(buildUpdate({ ...form, sites: [], defaultSite: '' }, config)).toEqual({})
      })

      it('never sends a coordinate that is not a number (#459)', () => {
        for (const bad of ['abc', '1e999', '-', '']) {
          expect(buildUpdate({ ...typed, sites: typed.sites.map((s, i) => (i === 1 ? { ...s, latitude: bad } : s)) }, set)).toEqual({})
          expect(buildUpdate({ ...typed, sites: typed.sites.map((s, i) => (i === 0 ? { ...s, longitude: bad } : s)) }, set)).toEqual({})
        }
      })

      it('counts sites that cannot be sent yet as unsaved, with whatever else is pending in the panel', () => {
        // Nothing typed: nothing unsaved.
        expect(unsavedPanels(typed, set)).toEqual([])
        expect(unsavedPanels({ ...typed, siteTitle: 'New sky' }, set)).toEqual(['Site'])
        // A new site with no position yet: Save would send nothing for the sites, and the
        // browser stops it at the blank field; but the owner has unsaved work in the panel.
        const added = [...typed.sites, { key: 'new:1', id: 'new-site', name: 'Namibia 2', latitude: '', longitude: '', timeZone: '', publicCoordinates: false }]
        expect(buildUpdate({ ...typed, sites: added }, set)).toEqual({})
        expect(unsavedPanels({ ...typed, sites: added }, set)).toEqual(['Observing sites'])
        // A removal, then a new site: the removal is not forgotten.
        expect(unsavedPanels({ ...typed, sites: [typed.sites[0]!, added[2]!] }, set)).toEqual(['Observing sites'])
        // A saved site's latitude cleared to be retyped.
        const cleared = typed.sites.map((s, i) => (i === 0 ? { ...s, latitude: '' } : s))
        expect(unsavedPanels({ ...typed, sites: cleared }, set)).toEqual(['Observing sites'])
        expect(unsavedPanels({ ...typed, sites: cleared, siteTitle: 'New sky' }, set)).toEqual(['Site', 'Observing sites'])
        // A new first site on a fresh install.
        expect(unsavedPanels({ ...form, sites: [added[2]!], defaultSite: 'new-site' }, config)).toEqual(['Observing sites'])
      })

      it('reads a blank rule field as unchanged', () => {
        expect(buildUpdate({ ...form, siteMinAltitude: '', siteMinMinutes: ' ' }, config)).toEqual({})
        expect(buildUpdate({ ...form, siteMinAltitude: '70', siteMinMinutes: '60' }, config)).toEqual({
          observer_min_altitude: 70,
          observer_min_minutes: 60,
        })
        expect(buildUpdate({ ...form, siteMinAltitude: '0' }, config)).toEqual({ observer_min_altitude: 0 })
      })

      it('names the Observing sites panel, after Catalogues', () => {
        expect(changedPanels({ observer_sites: [], catalogues_show_missing: true, ai_overview_enabled: true })).toEqual([
          'Catalogues',
          'Observing sites',
          'AI overview',
        ])
        expect(changedPanels({ observer_default_site: 'home' })).toEqual(['Observing sites'])
        expect(changedPanels({ observer_min_minutes: 60 })).toEqual(['Observing sites'])
      })

      it('makes an id from the name a site is added under, never one that is taken', () => {
        expect(newSiteId('Dark site', [])).toBe('dark-site')
        expect(newSiteId('  Namibia (Gamsberg)!  ', [])).toBe('namibia-gamsberg')
        expect(newSiteId('Namibia', ['namibia'])).toBe('namibia-2')
        expect(newSiteId('Namibia', ['namibia', 'namibia-2'])).toBe('namibia-3')
        expect(newSiteId('日本', [])).toBe('site')
        expect(newSiteId('', ['site'])).toBe('site-2')
        const long = newSiteId('x'.repeat(60), [])
        expect(long).toBe('x'.repeat(32))
        const next = newSiteId('x'.repeat(60), [long])
        expect(next).toHaveLength(32)
        expect(next).not.toBe(long)
        expect(next).toMatch(/^[a-z0-9-]{1,32}$/)
      })
    })

    describe('telescopes, the coordinates tick and what visitors see (#510)', () => {
      const s30 = { id: 's30', name: 'Seestar S30', description: 'ZWO smart scope' }
      const s50 = { id: 's50', name: 'Seestar S50 Pro', description: '' }
      const set = { ...config, equipment: [s30, s50], equipment_default: 's30' }
      const typed = { ...form, equipment: equipmentDraftsOf(set), equipmentDefault: 's30' }
      const edit = (index: number, over: Partial<EquipmentDraft>) => typed.equipment.map((e, i) => (i === index ? { ...e, ...over } : e))

      it('sends nothing of them for a form that is as it was saved', () => {
        expect(buildUpdate(form, config)).toEqual({})
        expect(buildUpdate(typed, set)).toEqual({})
        // As the server stores them: a name trimmed, a description as one line.
        expect(buildUpdate({ ...typed, equipment: edit(0, { name: ' Seestar S30 ', description: 'ZWO  smart\nscope ' }) }, set)).toEqual({})
      })

      it('sends the unread count the page showed with a save of the telescopes, and only then', () => {
        const first: EquipmentDraft = { key: 'new:1', id: 'seestar-s30', name: 'Seestar S30', description: '' }
        const unread = { ...config, equipment_unread: 2 }
        expect(buildUpdate({ ...form, equipment: [first], equipmentDefault: 'seestar-s30' }, unread).equipment_unread).toBe(2)
        expect(buildUpdate({ ...form, siteTitle: 'Other' }, unread)).toEqual({ site_title: 'Other' })
        expect('equipment_unread' in buildUpdate({ ...form, equipment: [first], equipmentDefault: 'seestar-s30' }, config)).toBe(false)
      })

      it('sends the list whole with its default when a telescope is added, changed or removed', () => {
        const first: EquipmentDraft = { key: 'new:1', id: 'seestar-s30', name: 'Seestar S30', description: '' }
        expect(buildUpdate({ ...form, equipment: [first], equipmentDefault: 'seestar-s30' }, config)).toEqual({
          equipment: [{ id: 'seestar-s30', name: 'Seestar S30', description: '' }],
          equipment_default: 'seestar-s30',
        })
        expect(buildUpdate({ ...typed, equipment: edit(1, { description: 'Dual-band\n  filter' }) }, set)).toEqual({
          equipment: [s30, { ...s50, description: 'Dual-band filter' }],
          equipment_default: 's30',
        })
        expect(buildUpdate({ ...typed, equipment: [typed.equipment[1]!], equipmentDefault: 's50' }, set)).toEqual({ equipment: [s50], equipment_default: 's50' })
        expect(buildUpdate({ ...typed, equipment: [], equipmentDefault: '' }, set)).toEqual({ equipment: [], equipment_default: null })
        // The default alone still travels with the list, as the sites' does.
        expect(buildUpdate({ ...typed, equipmentDefault: 's50' }, set)).toEqual({ equipment: [s30, s50], equipment_default: 's50' })
      })

      it('holds back a list with a blank or repeated name, and counts it as unsaved Equipment work', () => {
        expect(equipmentToStore(edit(1, { name: '  ' }))).toBeNull()
        expect(equipmentToStore(edit(1, { name: 'SEESTAR s30' }))).toBeNull()
        expect(equipmentToStore(typed.equipment)).toEqual([s30, s50])
        const blank = { ...typed, equipment: edit(1, { name: '' }) }
        expect(buildUpdate(blank, set)).toEqual({})
        expect(unsavedPanels(blank, set)).toEqual(['Equipment'])
        expect(unsavedPanels(typed, set)).toEqual([])
      })

      it('keeps the key a telescope has on the page, and gives a saved one its id', () => {
        expect(equipmentDraftsOf(set).map((e) => e.key)).toEqual(['s30', 's50'])
        const onPage: EquipmentDraft[] = [{ key: 'new:9', id: 's50', name: 'x', description: '' }]
        expect(equipmentDraftsOf(set, onPage).map((e) => e.key)).toEqual(['s30', 'new:9'])
      })

      it('names a telescope with no letters "telescope"', () => {
        expect(newSiteId('日本', [], 'telescope')).toBe('telescope')
        expect(newSiteId('', ['telescope'], 'telescope')).toBe('telescope-2')
        expect(newSiteId('Seestar S50 Pro', [], 'telescope')).toBe('seestar-s50-pro')
      })

      it('sends the sites, every one with its tick, when only a tick changed', () => {
        const home = { id: 'home', name: 'Home', latitude: 47.37, longitude: 8.54, time_zone: null, public_coordinates: false }
        const park = { id: 'park', name: 'Park', latitude: 1, longitude: 2, time_zone: null, public_coordinates: false }
        const sited = { ...config, observer_sites: [home, park], observer_default_site: 'home' }
        const drafts = draftsOf(sited)
        expect(drafts.map((d) => d.publicCoordinates)).toEqual([false, false])
        const ticked = drafts.map((d, i) => (i === 1 ? { ...d, publicCoordinates: true } : d))
        expect(buildUpdate({ ...form, sites: ticked, defaultSite: 'home' }, sited)).toEqual({
          observer_sites: [home, { ...park, public_coordinates: true }],
          observer_default_site: 'home',
        })
        // A config from a server that does not send the tick reads as not ticked.
        const old = { id: 'home', name: 'Home', latitude: 47.37, longitude: 8.54, time_zone: null }
        expect(draftsOf({ ...config, observer_sites: [old] })[0]!.publicCoordinates).toBe(false)
      })

      it('sends each switch only when it differs', () => {
        expect(buildUpdate({ ...form, publicShowEquipment: true }, config)).toEqual({ public_show_equipment: true })
        expect(buildUpdate({ ...form, publicShowSites: true, publicTitleTags: true }, config)).toEqual({ public_show_sites: true, public_title_tags: true })
        const on = { ...config, public_show_equipment: true, public_show_sites: true, public_title_tags: true }
        expect(buildUpdate({ ...form, publicShowEquipment: true, publicShowSites: true, publicTitleTags: true }, on)).toEqual({})
        expect(buildUpdate({ ...form, publicTitleTags: true }, on)).toEqual({ public_show_equipment: false, public_show_sites: false })
      })

      it('names the Equipment and Photo details panels, after Observing sites', () => {
        expect(changedPanels({ equipment: [], observer_sites: [], public_title_tags: true, ai_overview_enabled: true })).toEqual([
          'Observing sites',
          'Equipment',
          'Photo details',
          'AI overview',
        ])
        expect(changedPanels({ equipment_default: 's30' })).toEqual(['Equipment'])
        expect(changedPanels({ public_show_equipment: true, public_show_sites: false })).toEqual(['Photo details'])
      })
    })
  })

  describe('buildUpdate public gallery', () => {
    const config: ConfigOut = {
      site_title: 'Sky',
      site_description: '',
      max_upload_mb: 60,
      public_gallery_enabled: true,
      public_plain_zoom: false,
      watermark_enabled: false,
      watermark_text: '',
      watermark_corner: 'bottom-right',
      watermark_font: 'Inter-Regular.ttf',
      watermark_size: 'medium',
      watermark_opacity: 70,
      nova_api_key_set: true,
      solve_timeout_seconds: 900,
      upload_chunk_mb: 16,
      min_label_radius_percent: 0.4,
      catalogues_show_missing: false,
      catalogues_show_completion: true,
      show_version: true,
      observer_sites: [],
      observer_default_site: null,
      observer_sites_unread: 0,
      equipment: [],
      equipment_default: null,
      public_show_equipment: false,
      public_show_sites: false,
      public_title_tags: false,
      observer_min_altitude: 30,
      observer_min_minutes: 30,
      anthropic_api_key_set: false,
      ai_overview_enabled: false,
      ai_overview_model: 'claude-sonnet-5-6',
      ai_overview_web_search: true,
      ai_overview_signed_in_only: false,
      ai_overview_monthly_budget_usd: 5,
      ai_prices_as_of: '2026-12-22',
      ai_usage: { month_spend_usd: 0, overviews_this_month: 0, average_usd: null },
      default_style: { font_file: 'Roboto-Bold.ttf' },
      style_defaults: {
        font_file: 'Inter-Regular.ttf',
        text_color: '#FFFFFF',
        marker_color: '#FFD54A',
        leader_color: '#FFD54A',
        halo: true,
        halo_color: '#000000',
        show_aliases: true,
        max_aliases: 2,
        name_preference: 'popular',
      },
      locked: [],
      locked_by: {},
    }
    const form = {
      siteTitle: 'Sky',
      siteDescription: '',
      uploadMb: '60',
      labelRadiusPercent: '0.4',
      novaKey: '',
      style: { ...empty, font_file: 'Roboto-Bold.ttf' },
      publicGallery: true,
      publicPlainZoom: false,
      watermarkEnabled: false,
      watermarkText: '',
      watermarkCorner: 'bottom-right' as const,
      watermarkFont: 'Inter-Regular.ttf',
      watermarkSize: 'medium' as const,
      watermarkOpacity: 70,
      cataloguesShowMissing: false,
      cataloguesShowCompletion: true,
      showVersion: true,
      sites: [],
      defaultSite: '',
      siteMinAltitude: '30',
      siteMinMinutes: '30',
      equipment: [],
      equipmentDefault: '',
      publicShowEquipment: false,
      publicShowSites: false,
      publicTitleTags: false,
      ...aiForm,
    }

    it('sends the flag only when it changed', () => {
      expect(buildUpdate(form, config)).not.toHaveProperty('public_gallery_enabled')
      expect(buildUpdate({ ...form, publicGallery: false }, config).public_gallery_enabled).toBe(false)
    })

    it('sends a Catalogues switch only when it changed (#302)', () => {
      expect(buildUpdate(form, config)).toEqual({})
      expect(buildUpdate({ ...form, cataloguesShowMissing: true }, config)).toEqual({ catalogues_show_missing: true })
      expect(buildUpdate({ ...form, cataloguesShowCompletion: false }, config)).toEqual({ catalogues_show_completion: false })
    })

    it('sends the version switch only when it changed, and files it under Site (#384)', () => {
      expect(buildUpdate(form, config)).not.toHaveProperty('show_version')
      const update = buildUpdate({ ...form, showVersion: false }, config)
      expect(update).toEqual({ show_version: false })
      expect(changedPanels(update)).toEqual(['Site'])
    })

    it('sends the unlabelled-zoom switch only when it changed, and never when the environment sets it (#303)', () => {
      expect(buildUpdate(form, config)).not.toHaveProperty('public_plain_zoom')
      expect(buildUpdate({ ...form, publicPlainZoom: true }, config)).toEqual({ public_plain_zoom: true })
      const locked = { ...config, locked: ['public_plain_zoom'], locked_by: { public_plain_zoom: 'ASTROCAPTION_PUBLIC_PLAIN_ZOOM' } }
      expect(buildUpdate({ ...form, publicPlainZoom: true }, locked)).toEqual({})
    })

    it('sends each watermark setting only when it changed, the text trimmed (#303)', () => {
      expect(buildUpdate(form, config)).toEqual({})
      expect(buildUpdate({ ...form, watermarkText: '  sky.example ' }, config)).toEqual({ watermark_text: 'sky.example' })
      expect(buildUpdate({ ...form, watermarkEnabled: true, watermarkCorner: 'top-left' }, config)).toEqual({
        watermark_enabled: true,
        watermark_corner: 'top-left',
      })
      expect(buildUpdate({ ...form, watermarkFont: 'Ubuntu-Bold.ttf' }, config)).toEqual({ watermark_font: 'Ubuntu-Bold.ttf' })
      // Its size and its opacity (#344), each sent only when it differs.
      expect(buildUpdate({ ...form, watermarkSize: 'large' }, config)).toEqual({ watermark_size: 'large' })
      expect(buildUpdate({ ...form, watermarkOpacity: 45 }, config)).toEqual({ watermark_opacity: 45 })
      expect(buildUpdate({ ...form, watermarkSize: 'medium', watermarkOpacity: 70 }, config)).toEqual({})
      const on = { ...config, watermark_enabled: true, watermark_text: 'sky' }
      expect(buildUpdate({ ...form, watermarkEnabled: true, watermarkText: 'sky ' }, on)).toEqual({})
      expect(buildUpdate({ ...form, watermarkEnabled: false, watermarkText: '' }, on)).toEqual({
        watermark_enabled: false,
        watermark_text: '',
      })
    })

    it('never sends a locked flag', () => {
      const locked = {
        ...config,
        locked: ['public_gallery_enabled'],
        locked_by: { public_gallery_enabled: 'ASTROCAPTION_PUBLIC_GALLERY' },
      }
      expect(buildUpdate({ ...form, publicGallery: false }, locked)).not.toHaveProperty('public_gallery_enabled')
    })
  })
})
