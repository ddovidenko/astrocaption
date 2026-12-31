import { useEffect, useId, useRef, useState } from 'react'
import { straysNote } from './straysNote'
import RemoveUsed from './RemoveUsed'
import { descriptionLength, foldedName, MAX_EQUIPMENT, MAX_EQUIPMENT_DESCRIPTION, MAX_SITE_NAME, newSiteId, newSiteKey, type EquipmentDraft } from './configForm'

const LEAD_NOTE =
  'The telescopes you photograph with. Each photo can say which one it was taken with. ' +
  'Visitors see none of it unless you switch it on under Photo details.'
const SAME_NAME = 'Another telescope has this name.'

/** As the sites' note (#488), of telescopes: only a hand edit of the file gets here. */
function unreadNote(count: number): string {
  return count === 1
    ? '1 telescope in config.json was not read and is not shown. Saving a change to the telescopes will remove it from the file. The server log says why.'
    : `${count} telescopes in config.json were not read and are not shown. Saving a change to the telescopes will remove them from the file. The server log says why.`
}

/** The config page's Equipment panel (#510, SPEC § 8), made as the Observing sites panel is:
 *  the telescopes and the default are the page's, saved by its one Save. Each telescope is a
 *  line (model, the default marked, its description); Edit opens that telescope's fields
 *  under its line, one at a time, and Done shuts them. Which is open is the panel's own
 *  business, not the form's.
 *
 *  A telescope with something wrong (a blank or repeated name, a description too long)
 *  cannot be closed: its fields are then on the page, where the browser's own check can stop
 *  a save and point at the one that is wrong.
 *
 *  A telescope not saved yet has an id that follows its name; a saved one keeps its id
 *  through a rename, since photos refer to it.
 *
 *  Nothing here is ever `disabled`: a button that cannot be used is `aria-disabled` and does
 *  nothing, so the browser never takes the focus from a control that was just pressed (#389). */
export default function EquipmentPanel({
  equipment,
  defaultId,
  savedIds,
  use = {},
  unread = 0,
  strays = 0,
  onChange,
  busy,
}: {
  equipment: EquipmentDraft[]
  /** How many photos carry each saved telescope, by id (#510): removing one of them asks first. */
  use?: Readonly<Record<string, number>>
  /** How many telescopes config.json holds that the server could not read; 0 as a rule. */
  unread?: number
  /** Photos whose telescope this list does not hold: a save of the list clears it from them. */
  strays?: number
  /** The default telescope's id; '' with none. */
  defaultId: string
  /** The ids config.json holds: a new telescope is never given one of them, even one whose
   *  telescope was removed on this page and not yet saved. */
  savedIds: readonly string[]
  onChange: (equipment: EquipmentDraft[], defaultId: string) => void
  busy: boolean
}) {
  /** The key of the telescope whose fields are showing; one no longer in the list reads as none. */
  const [openKey, setOpenKey] = useState<string | null>(null)
  const open = equipment.find((item) => item.key === openKey) ?? null
  const fields = useRef<HTMLDivElement>(null)
  const nameBox = useRef<HTMLInputElement>(null)
  const descriptionBox = useRef<HTMLTextAreaElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const lineButtons = useRef(new Map<string, HTMLButtonElement>())
  /** What to do once the next draw is on the page: the focus follows a telescope added,
   *  removed, or closed by the Done under its fields. */
  const after = useRef<'select-name' | 'focus-add' | { line: string } | null>(null)
  const noteId = useId()

  const sameName = open !== null && equipment.some((item) => item.key !== open.key && foldedName(item.name) === foldedName(open.name))
  const blankName = open !== null && open.name.trim() === ''
  // Counted as the server counts, so the box has no `maxLength` (#475).
  const over = open === null ? 0 : descriptionLength(open.description) - MAX_EQUIPMENT_DESCRIPTION
  useEffect(() => {
    nameBox.current?.setCustomValidity(sameName ? SAME_NAME : blankName ? 'Give the telescope a name.' : '')
    descriptionBox.current?.setCustomValidity(over > 0 ? `Shorten the description by ${over} character${over === 1 ? '' : 's'}.` : '')
  })

  useEffect(() => {
    if (after.current === 'select-name') {
      nameBox.current?.focus()
      nameBox.current?.select()
    } else if (after.current === 'focus-add') {
      addButton.current?.focus()
    } else if (after.current !== null) {
      lineButtons.current.get(after.current.line)?.focus()
    }
    after.current = null
  })

  /** Whether the open telescope can be left: every field of it is one the browser accepts. */
  const settled = () => {
    const wrong = [...(fields.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea') ?? [])].find((el) => !el.checkValidity())
    wrong?.reportValidity()
    return wrong === undefined
  }

  const change = (key: string, typed: Partial<Pick<EquipmentDraft, 'name' | 'description'>>) => {
    const item = equipment.find((one) => one.key === key)
    if (!item) return
    let id = item.id
    if (typed.name !== undefined && !savedIds.includes(item.id)) {
      const others = equipment.filter((one) => one.key !== key).map((one) => one.id)
      id = newSiteId(typed.name, [...others, ...savedIds], 'telescope')
    }
    onChange(
      equipment.map((one) => (one.key === key ? { ...one, ...typed, id } : one)),
      defaultId === item.id ? id : defaultId,
    )
  }

  const toggle = (key: string, fromFoot = false) => {
    if (open !== null && !settled()) return
    setOpenKey(open?.key === key ? null : key)
    if (fromFoot) after.current = { line: key }
  }

  const full = equipment.length >= MAX_EQUIPMENT
  const add = () => {
    if (busy || full) return
    if (open !== null && !settled()) return
    const key = newSiteKey()
    const id = newSiteId('New telescope', [...equipment.map((item) => item.id), ...savedIds], 'telescope')
    onChange([...equipment, { key, id, name: 'New telescope', description: '' }], equipment.length === 0 ? id : defaultId)
    setOpenKey(key)
    after.current = 'select-name'
  }

  const remove = (key: string) => {
    if (busy) return
    const gone = equipment.find((item) => item.key === key)
    const left = equipment.filter((item) => item.key !== key)
    onChange(left, gone?.id === defaultId ? (left[0]?.id ?? '') : defaultId)
    setOpenKey(null)
    after.current = 'focus-add'
  }

  const makeDefault = (id: string) => {
    if (busy) return
    onChange(equipment, id)
  }

  return (
    <section className="panel">
      <h2>Equipment</h2>
      <p className="field-note panel-lead">{LEAD_NOTE}</p>
      {unread > 0 && <p className="notice site-unread">{unreadNote(unread)}</p>}
      {strays > 0 && <p className="notice site-unread">{straysNote(strays, 'telescope')}</p>}
      {equipment.length === 0 ? (
        <p className="field-note site-none">No telescope yet.</p>
      ) : (
        <ul className="site-list">
          {equipment.map((item) => {
            const isOpen = open?.key === item.key
            return (
              <li key={item.key}>
                {/* The model and its mark on one row, the description under them: every
                    description starts at the same edge, whatever the model's length. */}
                <div className="site-line equipment-line">
                  <span className="equipment-head">
                    <span className="site-name">{item.name}</span>{' '}
                    {item.id === defaultId && (
                      <>
                        <span className="site-default">Default</span>{' '}
                      </>
                    )}
                  </span>
                  {item.description.trim() !== '' && (
                    <>
                      <span className="equipment-about">{item.description}</span>{' '}
                    </>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? 'Done editing' : 'Edit'} ${item.name}`}
                    ref={(el) => {
                      if (el) lineButtons.current.set(item.key, el)
                      else lineButtons.current.delete(item.key)
                    }}
                    onClick={() => toggle(item.key)}
                  >
                    {isOpen ? 'Done' : 'Edit'}
                  </button>
                </div>
                {isOpen && (
                  <div className="site-fields" ref={fields}>
                    <label className="field">
                      <span className="field-label">Model</span>
                      <input ref={nameBox} type="text" required maxLength={MAX_SITE_NAME} value={item.name} onChange={(e) => change(item.key, { name: e.target.value })} />
                      <span className="field-note">The overall model, such as Seestar S50 Pro.</span>
                    </label>
                    <div className="field">
                      <label className="field-label" htmlFor={`${noteId}-box`}>
                        Description
                      </label>
                      <textarea
                        id={`${noteId}-box`}
                        aria-describedby={noteId}
                        ref={descriptionBox}
                        rows={3}
                        value={item.description}
                        onChange={(e) => change(item.key, { description: e.target.value })}
                      />
                      <span className="field-note field-count" id={noteId}>
                        <span>Accessories, camera, filters or settings. Optional.</span>
                        <span className={over > 0 ? 'count over' : 'count'}>{over > 0 ? `${over} over` : `${-over} left`}</span>
                      </span>
                    </div>
                    <div className="actions">
                      <button type="button" className="secondary" onClick={() => toggle(item.key, true)}>
                        Done
                      </button>
                      {item.id !== defaultId && (
                        <button type="button" className="secondary" aria-disabled={busy} onClick={() => makeDefault(item.id)}>
                          Make default
                        </button>
                      )}
                      <RemoveUsed
                        noun="telescope"
                        count={savedIds.includes(item.id) ? (use[item.id] ?? 0) : 0}
                        busy={busy}
                        onRemove={() => remove(item.key)}
                      />
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <div className="actions site-add">
        <button ref={addButton} type="button" className="secondary" aria-disabled={busy || full} onClick={add}>
          + Add a telescope
        </button>
        {full && <span className="field-note">At most {MAX_EQUIPMENT} telescopes.</span>}
      </div>
    </section>
  )
}
