import { describe, expect, it } from 'vitest'
import { missingLine, modelPrice, needsExportLine, usageLine, usd } from './aiOverviewFormat'

describe('AI overview wording (#385)', () => {
  it('writes money with a dollar sign and two decimals', () => {
    expect(usd(1.2)).toBe('$1.20')
    expect(usd(0)).toBe('$0.00')
    expect(usd(12.345)).toBe('$12.35')
  })

  it("names a model's price per million tokens, or says it is unknown", () => {
    const model = {
      id: 'm',
      name: 'M',
      web_search: true,
      input_usd_per_mtok: 2,
      output_usd_per_mtok: 10,
    }
    expect(modelPrice(model)).toBe('$2 in / $10 out per million tokens')
    expect(
      modelPrice({
        ...model,
        input_usd_per_mtok: 0.1,
        output_usd_per_mtok: 0.5,
      }),
    ).toBe('$0.10 in / $0.50 out per million tokens')
    expect(modelPrice({ ...model, input_usd_per_mtok: null })).toBe('price unknown')
    expect(modelPrice({ ...model, output_usd_per_mtok: null })).toBe('price unknown')
  })

  it("says what the month has cost against the budget, and each overview's average", () => {
    expect(usageLine({ month_spend_usd: 1.2, overviews_this_month: 4, average_usd: 0.3 }, 5)).toBe(
      'This month: $1.20 of $5.00, 4 overviews, about $0.30 each.',
    )
    expect(usageLine({ month_spend_usd: 0.28, overviews_this_month: 1, average_usd: 0.28 }, 5)).toBe(
      'This month: $0.28 of $5.00, 1 overview, about $0.28 each.',
    )
    expect(usageLine({ month_spend_usd: 0, overviews_this_month: 0, average_usd: null }, 5)).toBe(
      'This month: $0.00 of $5.00, no overviews yet.',
    )
    // A failed run costs too: money spent with nothing written has no average to name.
    expect(usageLine({ month_spend_usd: 0.4, overviews_this_month: 0, average_usd: null }, 5)).toBe(
      'This month: $0.40 of $5.00, no overviews yet.',
    )
  })

  it('says how many photos lack an overview and what writing them is likely to cost', () => {
    expect(missingLine({ count: 7, estimated_usd: 2, needs_export: 0 })).toBe(
      '7 published photos have no overview. Writing them will cost about $2.00.',
    )
    expect(missingLine({ count: 1, estimated_usd: 0.28, needs_export: 0 })).toBe(
      '1 published photo has no overview. Writing it will cost about $0.28.',
    )
  })

  it('says how many photos need a new export, as more when some can be written', () => {
    expect(needsExportLine({ count: 2, estimated_usd: 0.56, needs_export: 11 })).toBe(
      '11 more published photos need a new export before an overview can be written.',
    )
    expect(needsExportLine({ count: 0, estimated_usd: 0, needs_export: 1 })).toBe(
      '1 published photo needs a new export before an overview can be written.',
    )
    expect(needsExportLine({ count: 3, estimated_usd: 0.84, needs_export: 0 })).toBeNull()
  })
})
