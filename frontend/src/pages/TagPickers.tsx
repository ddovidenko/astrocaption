import type { Equipment, ImageTags, ObserverSite } from '../api'

/** `value` with an id Config does not hold read as none: what the pickers show, and so
 *  what an upload must send. */
export function knownTags(equipment: readonly Equipment[], sites: readonly ObserverSite[], value: ImageTags): ImageTags {
  return {
    equipment_id: equipment.some((e) => e.id === value.equipment_id) ? value.equipment_id : null,
    site_id: sites.some((s) => s.id === value.site_id) ? value.site_id : null,
  }
}

/** The two pickers of a photo's telescope and site (#510): on the upload form and on each
 *  Images card. Each is there only while Config holds entries for it; "none" comes first, and
 *  an id Config no longer holds shows as none. A change gives the one id that was changed,
 *  never the other: the page may hold an old or unreadable value of it, and that must not be
 *  written over a change made elsewhere. */
export function TagPickers({
  equipment,
  sites,
  value,
  onChange,
  disabled = false,
  className = 'tag-pickers',
}: {
  equipment: readonly Equipment[]
  sites: readonly ObserverSite[]
  value: ImageTags
  onChange: (next: Partial<ImageTags>) => void
  disabled?: boolean
  className?: string
}) {
  if (equipment.length === 0 && sites.length === 0) return null
  const { equipment_id: scope, site_id: site } = knownTags(equipment, sites, value)
  return (
    <div className={className}>
      {equipment.length > 0 && (
        <select
          aria-label="Telescope"
          className={scope === null ? 'none' : undefined}
          value={scope ?? ''}
          disabled={disabled}
          onChange={(e) => onChange({ equipment_id: e.target.value || null })}
        >
          <option value="">No telescope</option>
          {equipment.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </select>
      )}
      {sites.length > 0 && (
        <select
          aria-label="Site"
          className={site === null ? 'none' : undefined}
          value={site ?? ''}
          disabled={disabled}
          onChange={(e) => onChange({ site_id: e.target.value || null })}
        >
          <option value="">No site</option>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}
