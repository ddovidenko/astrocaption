// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, type AiModelOut, type ConfigOut } from '../api'
import AiOverviewPanel, { type AiValues } from './AiOverviewPanel'

// The config page's AI overview panel (#385): its fields, the key's model list, the queue's
// notice, and writing the overviews that are missing. Nothing here reaches Anthropic.
vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return {
    ...real,
    api: {
      ...real.api,
      aiModels: vi.fn(),
      aiMissing: vi.fn(),
      writeAiMissing: vi.fn(),
      aiStatus: vi.fn(),
    },
  }
})

const config = {
  anthropic_api_key_set: false,
  ai_overview_enabled: false,
  ai_overview_model: 'claude-sonnet-5-6',
  ai_overview_web_search: true,
  ai_overview_signed_in_only: false,
  ai_overview_monthly_budget_usd: 5,
  ai_prices_as_of: '2026-12-22',
  ai_usage: { month_spend_usd: 1.2, overviews_this_month: 4, average_usd: 0.3 },
  locked: [] as string[],
  locked_by: {} as Record<string, string>,
} as ConfigOut

const values: AiValues = {
  enabled: false,
  key: '',
  model: 'claude-sonnet-5-6',
  webSearch: true,
  signedInOnly: false,
  budget: '5',
}

const SONNET: AiModelOut = {
  id: 'claude-sonnet-5-6',
  name: 'Claude Sonnet 5.6',
  web_search: true,
  input_usd_per_mtok: 2,
  output_usd_per_mtok: 10,
}
const NEW: AiModelOut = {
  id: 'claude-new-9',
  name: 'Claude New 9',
  web_search: false,
  input_usd_per_mtok: null,
  output_usd_per_mtok: null,
}

type Over = { config?: Partial<ConfigOut>; values?: Partial<AiValues>; busy?: boolean; unsaved?: boolean }

function show(over: Over = {}) {
  const onChange = vi.fn()
  const onRemoveKey = vi.fn()
  const props = (c: ConfigOut, now: Over = over) => ({
    config: c,
    values: { ...values, ...now.values },
    onChange,
    busy: now.busy ?? false,
    unsaved: now.unsaved ?? false,
    onRemoveKey,
    keyFieldRef: createRef<HTMLInputElement>(),
    removeButtonRef: createRef<HTMLButtonElement>(),
  })
  const first = { ...config, ...over.config }
  const view = render(<AiOverviewPanel {...props(first)} />)
  return {
    onChange,
    onRemoveKey,
    /** As after a save: the same settings in a new config object. */
    saved: (next: Partial<ConfigOut> = {}) => view.rerender(<AiOverviewPanel {...props({ ...first, ...next })} />),
    /** The same config object, with the page in another state (a save in flight, an edit pending). */
    now: (state: Over) => view.rerender(<AiOverviewPanel {...props(first, { ...over, ...state })} />),
  }
}

const withKey = { anthropic_api_key_set: true }
const on = { anthropic_api_key_set: true, ai_overview_enabled: true }

beforeEach(() => {
  vi.mocked(api.aiModels).mockResolvedValue([SONNET, NEW])
  vi.mocked(api.aiStatus).mockResolvedValue({ notice: null })
  vi.mocked(api.aiMissing).mockResolvedValue({ count: 0, estimated_usd: 0, needs_export: 0 })
  vi.mocked(api.writeAiMissing).mockResolvedValue({ queued: 0 })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('the AI overview panel: its fields', () => {
  it('shows each setting and reports an edit by its field', () => {
    const { onChange } = show()
    expect(screen.getByRole('heading', { name: 'AI overview' })).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/^\s*Write AI overviews/))
    expect(onChange).toHaveBeenLastCalledWith('enabled', true)
    fireEvent.change(screen.getByLabelText('Claude key'), {
      target: { value: 'sk-x' },
    })
    expect(onChange).toHaveBeenLastCalledWith('key', 'sk-x')
    fireEvent.click(screen.getByLabelText(/Search the web/))
    expect(onChange).toHaveBeenLastCalledWith('webSearch', false)
    fireEvent.click(screen.getByLabelText(/Hide overviews from visitors/))
    expect(onChange).toHaveBeenLastCalledWith('signedInOnly', true)
    const budget = screen.getByLabelText(/Monthly budget/) as HTMLInputElement
    expect([budget.value, budget.min, budget.max, budget.required]).toEqual(['5', '0', '1000', true])
    // A budget set by hand in config.json (3.333) must not make the browser refuse every save.
    expect(budget.step).toBe('any')
    fireEvent.change(budget, { target: { value: '7.5' } })
    expect(onChange).toHaveBeenLastCalledWith('budget', '7.5')
  })

  it('says what is sent to Anthropic, what the month has cost, and how old the prices are', () => {
    show()
    expect(
      screen.getByText("To write one, the photo's annotated preview and its label list are sent to Anthropic."),
    ).toBeTruthy()
    expect(
      screen.getByText(
        /^Saving this writes nothing by itself\. From then on a photo gets its overview when you publish it/,
      ),
    ).toBeTruthy()
    expect(screen.getByText('This month: $1.20 of $5.00, 4 overviews, about $0.30 each.')).toBeTruthy()
    expect(screen.getByText('Prices as of 22 Dec 2026.')).toBeTruthy()
  })

  it('offers Replace key and Remove key once a key is saved, and neither before', () => {
    const none = show()
    expect(screen.getByText(/Claude API key not set/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Remove Claude key' })).toBeNull()
    expect(none.onRemoveKey).not.toHaveBeenCalled()
    cleanup()
    const set = show({ config: withKey })
    expect(screen.getByText(/Claude API key set/)).toBeTruthy()
    expect(screen.getByLabelText('Replace Claude key')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Claude key' }))
    expect(set.onRemoveKey).toHaveBeenCalledTimes(1)
  })

  it('shows a key the environment pins as set, with the variable, and no field for it', () => {
    show({
      config: {
        ...withKey,
        locked: ['anthropic_api_key'],
        locked_by: { anthropic_api_key: 'ANTHROPIC_API_KEY' },
      },
    })
    expect(screen.getByText(/Set by ANTHROPIC_API_KEY/)).toBeTruthy()
    expect(screen.queryByLabelText('Replace Claude key')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove Claude key' })).toBeNull()
  })

  it('says it stays off while switched on with no key, until one is typed', () => {
    show({ values: { enabled: true } })
    expect(screen.getByText('It stays off until a key is saved.')).toBeTruthy()
    cleanup()
    show({ values: { enabled: true, key: 'sk-x' } })
    expect(screen.queryByText('It stays off until a key is saved.')).toBeNull()
    cleanup()
    show({ config: withKey, values: { enabled: true } })
    expect(screen.queryByText('It stays off until a key is saved.')).toBeNull()
  })

  it('holds its buttons while a save is in flight', () => {
    show({ config: withKey, busy: true })
    // It only looks disabled (the page turns the press away): a button that is really
    // disabled loses the keyboard's focus to the page body (#389, #418).
    const remove = screen.getByRole('button', { name: 'Remove Claude key' }) as HTMLButtonElement
    expect([remove.disabled, remove.getAttribute('aria-disabled')]).toEqual([false, 'true'])
  })
})

describe("the AI overview panel: the key's models and the queue's notice", () => {
  const options = () => within(screen.getByLabelText('Model')).getAllByRole('option') as HTMLOptionElement[]

  it('lists the models of a saved key with their prices, the saved one selected', async () => {
    const { onChange } = show({ config: withKey })
    await waitFor(() => expect(options()).toHaveLength(2))
    expect(options().map((o) => o.textContent)).toEqual([
      'Claude Sonnet 5.6 · $2 in / $10 out per million tokens',
      'Claude New 9 · price unknown',
    ])
    expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('claude-sonnet-5-6')
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'claude-new-9' },
    })
    expect(onChange).toHaveBeenLastCalledWith('model', 'claude-new-9')
  })

  it("keeps a saved model the key's list no longer offers, and says so", async () => {
    show({ config: withKey, values: { model: 'claude-old-1' } })
    await waitFor(() => expect(options()).toHaveLength(3))
    expect(options()[0]?.textContent).toBe("claude-old-1 (not in your key's list)")
    expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('claude-old-1')
  })

  it('asks for no list without a key: the saved model alone, and why', async () => {
    show()
    await waitFor(() => expect(api.aiStatus).toHaveBeenCalled())
    expect(api.aiModels).not.toHaveBeenCalled()
    expect(options().map((o) => o.value)).toEqual(['claude-sonnet-5-6'])
    expect(screen.getByText('The model list appears once a key is saved.')).toBeTruthy()
  })

  it('keeps working when the list cannot be had, and gives the reason once', async () => {
    vi.mocked(api.aiModels).mockRejectedValue(new ApiError(409, 'Anthropic refused the Claude API key.'))
    show({ config: withKey })
    expect(await screen.findByText('Anthropic refused the Claude API key.')).toBeTruthy()
    expect(options().map((o) => o.value)).toEqual(['claude-sonnet-5-6'])
  })

  it('says so when the chosen model cannot search the web', async () => {
    show({ config: withKey, values: { model: 'claude-new-9' } })
    expect(await screen.findByText(/This model cannot search the web/)).toBeTruthy()
    cleanup()
    show({ config: withKey })
    await waitFor(() => expect(options()).toHaveLength(2))
    expect(screen.queryByText(/This model cannot search the web/)).toBeNull()
  })

  it("shows the queue's notice, and nothing when there is none or it cannot be read", async () => {
    vi.mocked(api.aiStatus).mockResolvedValue({
      notice: 'The Claude API account has no credits left.',
    })
    show()
    const notice = await screen.findByText('The Claude API account has no credits left.')
    expect(notice.className).toContain('error')
    cleanup()
    vi.mocked(api.aiStatus).mockRejectedValue(new Error('offline'))
    show()
    await waitFor(() => expect(api.aiStatus).toHaveBeenCalledTimes(2))
    expect(document.querySelector('.ai-notice')).toBeNull()
  })

  it('loads again after a save, and a late answer to the earlier load is dropped', async () => {
    let first!: (list: AiModelOut[]) => void
    vi.mocked(api.aiModels)
      .mockImplementationOnce(() => new Promise((resolve) => (first = resolve)))
      .mockResolvedValueOnce([SONNET])
    const view = show({ config: withKey })
    await waitFor(() => expect(api.aiModels).toHaveBeenCalledTimes(1))
    view.saved()
    await waitFor(() => expect(options().map((o) => o.value)).toEqual(['claude-sonnet-5-6']))
    expect(options()[0]?.textContent).toContain('Claude Sonnet 5.6')
    await act(async () => first([NEW, SONNET]))
    expect(options()).toHaveLength(1)
  })
})

describe('the AI overview panel: writing those that are missing', () => {
  const button = () =>
    screen.queryByRole('button', {
      name: 'Write overviews for all published photos',
    })

  it('does not ask while the feature is off or has no key', async () => {
    show({ config: withKey })
    await waitFor(() => expect(api.aiStatus).toHaveBeenCalled())
    cleanup()
    show({ config: { ai_overview_enabled: true } })
    await waitFor(() => expect(api.aiStatus).toHaveBeenCalledTimes(2))
    expect(api.aiMissing).not.toHaveBeenCalled()
    expect(button()).toBeNull()
  })

  it('offers nothing when no photo lacks one', async () => {
    show({ config: on })
    await waitFor(() => expect(api.aiMissing).toHaveBeenCalled())
    expect(button()).toBeNull()
  })

  it('names the count and the cost, asks first, and writes them once', async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({ count: 7, estimated_usd: 2, needs_export: 0 })
    let land!: (out: { queued: number }) => void
    vi.mocked(api.writeAiMissing).mockImplementation(() => new Promise((resolve) => (land = resolve)))
    show({ config: on })
    expect(
      await screen.findByText('7 published photos have no overview. Writing them will cost about $2.00.'),
    ).toBeTruthy()
    expect(screen.getByText('Those the budget does not reach this month wait for the next.')).toBeTruthy()
    fireEvent.click(button()!)
    expect(screen.getByText('Write 7 overviews for about $2.00?')).toBeTruthy()
    expect(api.writeAiMissing).not.toHaveBeenCalled()
    const confirm = screen.getByRole('button', { name: 'Write them' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(api.writeAiMissing).toHaveBeenCalledTimes(1)
    vi.mocked(api.aiMissing).mockResolvedValue({ count: 0, estimated_usd: 0, needs_export: 0 })
    land({ queued: 7 })
    expect(await screen.findByText(/^Queued 7\. They are written one at a time/)).toBeTruthy()
    await waitFor(() => expect(api.aiMissing).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(button()).toBeNull())
  })

  it('says how many photos need a new export first, with or without any that can be written', async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({ count: 2, estimated_usd: 0.56, needs_export: 11 })
    show({ config: on })
    expect(
      await screen.findByText('11 more published photos need a new export before an overview can be written.'),
    ).toBeTruthy()
    expect(button()).toBeTruthy()
    cleanup()
    vi.mocked(api.aiMissing).mockResolvedValue({ count: 0, estimated_usd: 0, needs_export: 1 })
    show({ config: on })
    expect(
      await screen.findByText('1 published photo needs a new export before an overview can be written.'),
    ).toBeTruthy()
    expect(button()).toBeNull()
    expect(screen.queryByText('Those the budget does not reach this month wait for the next.')).toBeNull()
  })

  it('writes nothing when the question is cancelled', async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({
      count: 1,
      estimated_usd: 0.28,
      needs_export: 0,
    })
    show({ config: on })
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Write overviews for all published photos',
      }),
    )
    expect(screen.getByText('Write 1 overview for about $0.28?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.writeAiMissing).not.toHaveBeenCalled()
    expect(button()).toBeTruthy()
  })

  it('has its status region in the page before there is anything to say, and speaks through it', async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({ count: 7, estimated_usd: 2, needs_export: 0 })
    vi.mocked(api.writeAiMissing).mockResolvedValue({ queued: 7 })
    show({ config: on })
    const status = document.querySelector('.ai-result') as HTMLElement
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.textContent).toBe('')
    fireEvent.click(await screen.findByRole('button', { name: 'Write overviews for all published photos' }))
    const confirm = screen.getByRole('button', { name: 'Write them' })
    confirm.focus()
    fireEvent.click(confirm)
    await waitFor(() => expect(status.textContent).toMatch(/^Queued 7\./))
    // The button that held the focus is gone: the focus goes to what was said, not to the page.
    await waitFor(() => expect(document.activeElement).toBe(status))
  })

  it('is held while the panel has unsaved changes: what is written follows what is saved', async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({ count: 7, estimated_usd: 2, needs_export: 0 })
    const view = show({ config: on })
    fireEvent.click(await screen.findByRole('button', { name: 'Write overviews for all published photos' }))
    expect(screen.getByRole('button', { name: 'Write them' })).toBeTruthy()
    view.now({ unsaved: true }) // the owner picks another model, say, with the question open
    expect(screen.queryByRole('button', { name: 'Write them' })).toBeNull()
    expect((button() as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Save or discard the changes to this panel first.')).toBeTruthy()
    view.now({ unsaved: false })
    expect((button() as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText('Save or discard the changes to this panel first.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Write them' })).toBeNull() // and it has to be asked for again
    expect(api.writeAiMissing).not.toHaveBeenCalled()
  })

  it('cannot be confirmed while a save is in flight', async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({ count: 7, estimated_usd: 2, needs_export: 0 })
    const view = show({ config: on })
    fireEvent.click(await screen.findByRole('button', { name: 'Write overviews for all published photos' }))
    view.now({ busy: true })
    const confirm = screen.getByRole('button', { name: 'Write them' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(api.writeAiMissing).not.toHaveBeenCalled()
  })

  it('a question left open does not come back with the next config', async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({ count: 7, estimated_usd: 2, needs_export: 0 })
    const view = show({ config: on })
    fireEvent.click(await screen.findByRole('button', { name: 'Write overviews for all published photos' }))
    view.saved({ ai_overview_enabled: false }) // switched off and saved: the section goes
    await waitFor(() => expect(button()).toBeNull())
    view.saved({ ai_overview_enabled: true })
    expect(await screen.findByRole('button', { name: 'Write overviews for all published photos' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Write them' })).toBeNull()
  })

  it("gives the server's sentence when it refuses", async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({
      count: 2,
      estimated_usd: 0.56,
      needs_export: 0,
    })
    vi.mocked(api.writeAiMissing).mockRejectedValue(new ApiError(409, "This month's AI overview budget is spent."))
    show({ config: on })
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Write overviews for all published photos',
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Write them' }))
    const refusal = await screen.findByText("This month's AI overview budget is spent.")
    expect(refusal.getAttribute('aria-live')).toBe('polite')
    expect(refusal.className).toContain('error')
  })

  it('cannot be started while a save is in flight', async () => {
    vi.mocked(api.aiMissing).mockResolvedValue({
      count: 2,
      estimated_usd: 0.56,
      needs_export: 0,
    })
    show({ config: on, busy: true })
    const write = (await screen.findByRole('button', {
      name: 'Write overviews for all published photos',
    })) as HTMLButtonElement
    expect(write.disabled).toBe(true)
  })
})
