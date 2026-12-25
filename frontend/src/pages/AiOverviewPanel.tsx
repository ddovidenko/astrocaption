import { useEffect, useId, useRef, useState } from 'react'
import { api, pageError, type AiMissingOut, type AiModelOut, type ConfigOut } from '../api'
import ConfirmInline from '../ConfirmInline'
import { dayLabel } from '../day'
import { missingLine, modelPrice, needsExportLine, usageLine, usd } from './aiOverviewFormat'
import { MAX_AI_BUDGET_USD, MIN_AI_BUDGET_USD } from './configForm'

/** The panel's part of the config form, as the page holds it. */
export interface AiValues {
  enabled: boolean
  /** A new key as typed; blank leaves the saved one. */
  key: string
  model: string
  webSearch: boolean
  signedInOnly: boolean
  /** Dollars as typed. */
  budget: string
}

const WHEN_NOTE =
  'Saving this writes nothing by itself. From then on a photo gets its overview when you publish it; photos already ' +
  'published wait until you ask for them, further down this panel.'
const SENDS_NOTE = "To write one, the photo's annotated preview and its label list are sent to Anthropic."
const NEEDS_KEY_NOTE = 'It stays off until a key is saved.'
const SEARCH_NOTE =
  'Up to 4 searches on trusted sites, $0.04, plus the cost of what Claude reads. In our trial this raised the cost ' +
  'of an overview from about $0.03 to about $0.28 with Sonnet 5.6.'
const NO_SEARCH_NOTE = 'This model cannot search the web; overviews will be written without it.'
const OWNER_ONLY_NOTE = 'Visitors see no AI overview; they are still written, for you.'
const BUDGET_NOTE = "Nothing new is written once the month's cost reaches this. 0 writes nothing."
const NO_LIST_NOTE = 'The model list appears once a key is saved.'
const WAITS_NOTE = 'Those the budget does not reach this month wait for the next.'
const SAVE_FIRST_NOTE = 'Save or discard the changes to this panel first.'
const QUEUED_NOTE = 'They are written one at a time; the Images page shows each as it lands.'

/** The config page's AI overview panel (#385, SPEC § 5). The settings are the page's: they
 *  are saved by its one Save. What the panel loads for itself is read-only (the key's models,
 *  the queue's notice, how many photos lack an overview), and it loads it again whenever the
 *  page adopts a config from the server. Writing the missing overviews is an action of its own,
 *  done at once, as Remove key is. */
export default function AiOverviewPanel({
  config,
  values,
  onChange,
  busy,
  unsaved,
  onRemoveKey,
  keyFieldRef,
  removeButtonRef,
}: {
  config: ConfigOut
  values: AiValues
  onChange: <K extends keyof AiValues>(field: K, value: AiValues[K]) => void
  /** A save or a key removal is in flight. */
  busy: boolean
  /** The panel holds a change that is not saved yet. */
  unsaved: boolean
  onRemoveKey: () => void
  keyFieldRef: React.Ref<HTMLInputElement>
  removeButtonRef: React.Ref<HTMLButtonElement>
}) {
  const [loadedModels, setModels] = useState<AiModelOut[] | null>(null)
  const [loadedModelsError, setModelsError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loadedMissing, setMissing] = useState<AiMissingOut | null>(null)
  /** The config under which the write-all question was opened: a question never outlives it. */
  const [askedUnder, setAskedUnder] = useState<ConfigOut | null>(null)
  const [writing, setWriting] = useState(false)
  const [written, setWritten] = useState<string | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  /** Set while a write-all request is out: a second click must not send a second one. */
  const sending = useRef(false)
  /** Where the write-all's outcome is said, and whether the focus is owed to it. */
  const result = useRef<HTMLParagraphElement>(null)
  const focusResult = useRef(false)
  const modelNoteId = useId()

  const keySet = config.anthropic_api_key_set
  const isOn = config.ai_overview_enabled && keySet
  const keyLocked = config.locked.includes('anthropic_api_key')
  // What was loaded counts only while its condition holds: a list from a key since removed,
  // or a count from before the feature was switched off, is not shown.
  const models = keySet ? loadedModels : null
  const modelsError = keySet ? loadedModelsError : null
  const missing = isOn ? loadedMissing : null
  // What gets written follows the saved settings (the model, web search), and so does the cost
  // named here: while the panel shows something else, writing them all is held.
  // A question open when the panel is edited, or when another config arrives, is withdrawn for
  // good: it has to be asked for again, under what is then saved.
  if (askedUnder !== null && (unsaved || askedUnder !== config)) setAskedUnder(null)
  const asking = askedUnder === config && !unsaved

  // What the server knows that the form does not. Keyed on the config object: the page adopts
  // a new one after every save and every key removal, which is when any of this may have changed.
  useEffect(() => {
    let stale = false
    api.aiStatus().then(
      (status) => !stale && setNotice(status.notice),
      () => !stale && setNotice(null), // a nicety: the panel says nothing rather than guess
    )
    if (keySet) {
      api.aiModels().then(
        (list) => {
          if (stale) return
          setModels(list)
          setModelsError(null)
        },
        (err: unknown) => {
          if (stale) return
          setModels(null)
          setModelsError(pageError(err))
        },
      )
    }
    if (isOn) {
      api.aiMissing().then(
        (out) => !stale && setMissing(out),
        () => !stale && setMissing(null),
      )
    }
    return () => {
      stale = true
    }
  }, [config, keySet, isOn])

  async function writeAll() {
    if (sending.current) return
    sending.current = true
    setWriting(true)
    setWritten(null)
    setWriteError(null)
    try {
      const { queued } = await api.writeAiMissing()
      setWritten(`Queued ${queued}. ${QUEUED_NOTE}`)
      setMissing(await api.aiMissing().catch(() => null))
    } catch (err) {
      setWriteError(pageError(err))
    } finally {
      sending.current = false
      setWriting(false)
      setAskedUnder(null)
      focusResult.current = true
    }
  }

  // The question's buttons leave with the answer, and the whole offer with the last photo: a
  // focus they held would fall to the page. It goes to what was said instead.
  useEffect(() => {
    if (!focusResult.current || writing) return
    focusResult.current = false
    const at = document.activeElement
    if (!at || at === document.body) result.current?.focus()
  }, [writing, written, writeError])

  const listed = models?.find((m) => m.id === values.model)
  const keyTyped = values.key.trim() !== ''

  return (
    <section className="panel">
      <h2>AI overview</h2>
      {notice && <p className="error ai-notice">{notice}</p>}
      <label className="field checkbox ai-first">
        <span>
          <input type="checkbox" checked={values.enabled} onChange={(e) => onChange('enabled', e.target.checked)} />{' '}
          Write AI overviews
        </span>
        <span className="field-note">{WHEN_NOTE}</span>
        <span className="field-note">{SENDS_NOTE}</span>
        {values.enabled && !keySet && !keyTyped && <span className="field-note">{NEEDS_KEY_NOTE}</span>}
      </label>

      <p className="status-line ai-key-status">
        <span className={`dot ${keySet ? 'ok' : ''}`} aria-hidden="true" />
        Claude API key {keySet ? 'set' : 'not set'}
        {keyLocked && (
          <span className="field-note"> · Set by {config.locked_by.anthropic_api_key ?? 'the environment'}</span>
        )}
      </p>
      {!keyLocked && (
        <div className="row2 row2-action">
          <label className="field">
            <span className="field-label">{keySet ? 'Replace Claude key' : 'Claude key'}</span>
            <input
              type="text"
              value={values.key}
              autoComplete="off"
              placeholder="Paste a key from the Claude Console"
              ref={keyFieldRef}
              onChange={(e) => onChange('key', e.target.value)}
            />
          </label>
          {keySet && (
            <button type="button" className="secondary" ref={removeButtonRef} aria-disabled={busy} onClick={onRemoveKey}>
              Remove Claude key
            </button>
          )}
        </div>
      )}

      <label className="field ai-model">
        <span className="field-label">Model</span>
        <select value={values.model} aria-describedby={modelNoteId} onChange={(e) => onChange('model', e.target.value)}>
          {!listed && (
            <option value={values.model}>{models ? `${values.model} (not in your key's list)` : values.model}</option>
          )}
          {models?.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {modelPrice(m)}
            </option>
          ))}
        </select>
      </label>
      {/* Outside the label, so that the field's name stays "Model" whatever the note says. */}
      <p className="field-note ai-model-note" id={modelNoteId}>
        {keySet ? modelsError : NO_LIST_NOTE}
      </p>

      <label className="field checkbox">
        <span>
          <input type="checkbox" checked={values.webSearch} onChange={(e) => onChange('webSearch', e.target.checked)} />{' '}
          Search the web for sources
        </span>
        <span className="field-note">{SEARCH_NOTE}</span>
        {listed && !listed.web_search && <span className="field-note">{NO_SEARCH_NOTE}</span>}
      </label>
      <label className="field checkbox">
        <span>
          <input
            type="checkbox"
            checked={values.signedInOnly}
            onChange={(e) => onChange('signedInOnly', e.target.checked)}
          />{' '}
          Hide overviews from visitors
        </span>
        <span className="field-note">{OWNER_ONLY_NOTE}</span>
      </label>

      <label className="field half-input ai-budget">
        <span className="field-label">Monthly budget (US dollars)</span>
        <input
          type="number"
          required
          min={MIN_AI_BUDGET_USD}
          max={MAX_AI_BUDGET_USD}
          step="any"
          value={values.budget}
          onChange={(e) => onChange('budget', e.target.value)}
        />
        <span className="field-note">{BUDGET_NOTE}</span>
      </label>
      <div className="field-note ai-usage">
        <p>{usageLine(config.ai_usage, config.ai_overview_monthly_budget_usd)}</p>
        <p>Prices as of {dayLabel(config.ai_prices_as_of)}.</p>
      </div>

      {missing !== null && (missing.count > 0 || missing.needs_export > 0) && (
        <div className="ai-missing">
          {missing.count > 0 && (
            <>
              <p>{missingLine(missing)}</p>
              {asking ? (
                <ConfirmInline
                  question={`Write ${missing.count} ${missing.count === 1 ? 'overview' : 'overviews'} for about ${usd(missing.estimated_usd)}?`}
                  confirmLabel="Write them"
                  onConfirm={() => void writeAll()}
                  onCancel={() => setAskedUnder(null)}
                  disabled={writing || busy}
                />
              ) : (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || unsaved}
                  onClick={() => {
                    setWritten(null)
                    setWriteError(null)
                    setAskedUnder(config)
                  }}
                >
                  Write overviews for all published photos
                </button>
              )}
              <p className="field-note">{unsaved ? SAVE_FIRST_NOTE : WAITS_NOTE}</p>
            </>
          )}
          {missing.needs_export > 0 && <p className="field-note ai-needs-export">{needsExportLine(missing)}</p>}
        </div>
      )}
      {/* In the page before it has anything to say, so that a screen reader announces it (#351).
          A live region by attribute: the page's one `status` role is the unsaved-changes bar's. */}
      <p className={`ai-result ${writeError ? 'error' : 'field-note'}`} aria-live="polite" tabIndex={-1} ref={result}>
        {writeError ?? written}
      </p>
    </section>
  )
}
