import { describe, expect, it } from 'vitest'
import { EMPTY_QUERY, entryOf, isFiltered, pageHref, publicQuery, readListQuery, toPageQuery, viewerSearch, writeListQuery } from './listQuery'

describe('readListQuery', () => {
  it('reads every filter from the URL and trims the text', () => {
    const q = readListQuery(new URLSearchParams('q=%20veil%20&status=failed&published=true&kind=nebula&since=2026-10-01&until=2026-10-31'))
    expect(q).toEqual({ q: 'veil', status: 'failed', published: true, kind: 'nebula', since: '2026-10-01', until: '2026-10-31', entry: null, gallery: null })
  })

  it('reads an empty URL as the empty query and ignores unknown values', () => {
    expect(readListQuery(new URLSearchParams(''))).toEqual(EMPTY_QUERY)
    expect(readListQuery(new URLSearchParams('status=weird&published=maybe&kind=planet&since=yesterday&until=2026-1-1'))).toEqual(EMPTY_QUERY)
  })
})

describe('writeListQuery', () => {
  it('sets the filters, drops before and keeps unrelated params', () => {
    const out = writeListQuery(new URLSearchParams('before=img-7&other=1'), { ...EMPTY_QUERY, q: 'm 27', status: 'solved', published: false })
    expect(out.toString()).toBe('other=1&q=m+27&status=solved&published=false')
  })

  it('spells every filter in one fixed order', () => {
    const out = writeListQuery(new URLSearchParams('until=2026-10-31&kind=galaxy'), { ...EMPTY_QUERY, kind: 'galaxy', since: '2026-10-01', until: '2026-10-31' })
    expect(out.toString()).toBe('kind=galaxy&since=2026-10-01&until=2026-10-31')
  })

  it('writes the same query as the same URL whichever filter was touched first', () => {
    const out = writeListQuery(new URLSearchParams('status=solved'), { ...EMPTY_QUERY, q: 'm 27', status: 'solved' })
    expect(out.toString()).toBe('q=m+27&status=solved')
  })

  it('removes the keys of unset filters', () => {
    const out = writeListQuery(new URLSearchParams('q=x&status=failed&published=true'), EMPTY_QUERY)
    expect(out.toString()).toBe('')
  })
})

describe('toPageQuery', () => {
  it('omits everything unset, including a blank q', () => {
    expect(toPageQuery(EMPTY_QUERY)).toEqual({})
    expect(toPageQuery({ ...EMPTY_QUERY, q: '  ' })).toEqual({})
    expect(toPageQuery({ q: 'veil', status: 'solving', published: true, kind: 'star', since: '2026-10-01', until: null, entry: null, gallery: null })).toEqual({
      q: 'veil',
      status: 'solving',
      published: true,
      kind: 'star',
      since: '2026-10-01',
    })
  })
})

describe('isFiltered', () => {
  it('is true when any filter is set', () => {
    expect(isFiltered(EMPTY_QUERY)).toBe(false)
    expect(isFiltered({ ...EMPTY_QUERY, q: ' ' })).toBe(false)
    expect(isFiltered({ ...EMPTY_QUERY, published: false })).toBe(true)
    expect(isFiltered({ ...EMPTY_QUERY, until: '2026-10-31' })).toBe(true)
  })
})

describe('publicQuery', () => {
  it("drops the owner's filters and keeps the rest", () => {
    const query = readListQuery(new URLSearchParams('q=veil&status=failed&published=true&gallery=not_ready&kind=nebula'))
    expect(publicQuery(query)).toEqual({ ...query, status: null, published: null, gallery: null })
    expect(isFiltered(publicQuery(readListQuery(new URLSearchParams('status=failed&gallery=not_ready'))))).toBe(false)
  })
})

describe('viewerSearch', () => {
  it('is empty for an unfiltered list', () => {
    expect(viewerSearch(EMPTY_QUERY)).toBe('')
  })

  it("carries the public filters and never the owner's", () => {
    const search = viewerSearch({ q: ' M 42 ', status: 'failed', published: false, kind: 'galaxy', since: '2026-01-02', until: '2026-03-04', entry: 'messier:M 42', gallery: 'not_ready' })
    expect(search.startsWith('?')).toBe(true)
    expect([...new URLSearchParams(search)]).toEqual([
      ['q', 'M 42'],
      ['kind', 'galaxy'],
      ['since', '2026-01-02'],
      ['until', '2026-03-04'],
      ['entry', 'messier:M 42'],
    ])
  })
})

describe('pageHref', () => {
  it('carries the filters before the cursor, spelled as the address bar spells them', () => {
    expect(pageHref(EMPTY_QUERY, 'img 9')).toBe('?before=img+9')
    expect(pageHref({ ...EMPTY_QUERY, q: 'm 27', status: 'failed', kind: 'nebula' }, 'img-9')).toBe('?q=m+27&status=failed&kind=nebula&before=img-9')
  })
})

describe('the entry filter (#302)', () => {
  it('reads a catalogue entry from the URL', () => {
    expect(readListQuery(new URLSearchParams('entry=messier:M 42')).entry).toBe('messier:M 42')
    expect(readListQuery(new URLSearchParams('entry=sharpless%3ASh2-155')).entry).toBe('sharpless:Sh2-155')
  })

  it('reads anything that is not one of the four catalogues with a designation as no filter', () => {
    for (const value of ['nope:M 42', 'messier:', 'messier:  ', 'messier', 'messiers', 'barnard1', ':M 42', '']) expect(entryOf(value)).toBeNull()
    expect(entryOf(null)).toBeNull()
    expect(readListQuery(new URLSearchParams('entry=nope:M 42'))).toEqual(EMPTY_QUERY)
  })

  it('round-trips through the URL, last among the filters and before the cursor', () => {
    const query = { ...EMPTY_QUERY, kind: 'nebula' as const, entry: 'sharpless:Sh2-155' }
    const params = writeListQuery(new URLSearchParams('entry=messier:M 1&before=x'), query)
    expect(params.toString()).toBe('kind=nebula&entry=sharpless%3ASh2-155')
    expect(readListQuery(params)).toEqual(query)
    expect(pageHref(query, 'img-9')).toBe('?kind=nebula&entry=sharpless%3ASh2-155&before=img-9')
    expect(writeListQuery(params, EMPTY_QUERY).toString()).toBe('')
  })

  it('counts as a filter and reaches the API', () => {
    const query = { ...EMPTY_QUERY, entry: 'messier:M 42' }
    expect(isFiltered(query)).toBe(true)
    expect(toPageQuery(query)).toEqual({ entry: 'messier:M 42' })
  })
})

describe('the gallery-copies filter (#333)', () => {
  it('is read from the URL, and anything but not_ready reads as unset', () => {
    expect(readListQuery(new URLSearchParams('gallery=not_ready')).gallery).toBe('not_ready')
    expect(readListQuery(new URLSearchParams('gallery=anything'))).toEqual(EMPTY_QUERY)
  })

  it('is written after published, drops the cursor, counts as a filter and reaches the API', () => {
    const query = { ...EMPTY_QUERY, published: true, kind: 'galaxy' as const, gallery: 'not_ready' as const }
    expect(writeListQuery(new URLSearchParams('before=img-7'), query).toString()).toBe('published=true&gallery=not_ready&kind=galaxy')
    expect(isFiltered({ ...EMPTY_QUERY, gallery: 'not_ready' })).toBe(true)
    expect(toPageQuery({ ...EMPTY_QUERY, gallery: 'not_ready' })).toEqual({ gallery: 'not_ready' })
    expect(toPageQuery(EMPTY_QUERY)).toEqual({})
  })
})
