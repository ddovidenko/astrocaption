// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { OverviewBlock, OverviewSource, OverviewSpan } from '../api'
import OverviewText from './OverviewText'

afterEach(cleanup)

const p = (...spans: OverviewSpan[]): OverviewBlock => ({ type: 'paragraph', spans, items: [] })

function draw(blocks: OverviewBlock[], sources: OverviewSource[] = [], writtenAt: string | null = '2026-12-23T16:20:00Z') {
  return render(<OverviewText blocks={blocks} sources={sources} writtenAt={writtenAt} />)
}

describe('OverviewText (#385)', () => {
  it('draws headings, paragraphs and lists as text', () => {
    draw([
      { type: 'heading', spans: [{ text: 'The Pleiades' }], items: [] },
      p({ text: 'An open cluster in Taurus.' }),
      { type: 'list', spans: [], items: [[{ text: 'Alcyone' }], [{ text: 'Merope' }]] },
    ])
    expect(screen.getByRole('heading', { level: 3, name: 'The Pleiades' })).toBeTruthy()
    expect(screen.getByText('An open cluster in Taurus.').tagName).toBe('P')
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Alcyone', 'Merope'])
  })

  it('bold and italic spans are strong and em', () => {
    draw([p({ text: 'M 45', strong: true }, { text: ' is ' }, { text: 'close', em: true })])
    expect(screen.getByText('M 45').tagName).toBe('STRONG')
    expect(screen.getByText('close').tagName).toBe('EM')
  })

  it('a link opens in a new tab with noopener noreferrer', () => {
    draw([p({ text: 'Wikipedia', href: 'https://en.wikipedia.org/wiki/Pleiades' })])
    const link = screen.getByRole('link', { name: 'Wikipedia' })
    expect(link.getAttribute('href')).toBe('https://en.wikipedia.org/wiki/Pleiades')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it.each(['javascript:alert(1)', 'http://example.org', '//example.org', 'data:text/html,x'])(
    'a span whose href is %s is plain text',
    (href) => {
      draw([p({ text: 'a source', href })])
      expect(screen.getByText('a source')).toBeTruthy()
      expect(screen.queryByRole('link')).toBeNull()
    },
  )

  it('text that looks like HTML is shown as text', () => {
    const { container } = draw([p({ text: '<img src=x onerror=alert(1)> <b>bold</b>' })])
    expect(screen.getByText('<img src=x onerror=alert(1)> <b>bold</b>')).toBeTruthy()
    expect(container.querySelector('img, b')).toBeNull()
  })

  it('a citation is a superscript link to its source; without one it is plain', () => {
    const { container } = draw([
      p({ text: 'About 440 light-years away.' }, { text: '1', cite: 1, href: 'https://science.nasa.gov/m45' }, { text: '2', cite: 2 }),
    ])
    const cite = screen.getByRole('link', { name: 'Source 1' })
    expect(cite.closest('sup')).toBeTruthy()
    expect(cite.getAttribute('target')).toBe('_blank')
    const sups = [...container.querySelectorAll('sup')]
    expect(sups.map((s) => s.textContent)).toEqual(['1', '2'])
    expect(sups[1]?.querySelector('a')).toBeNull()
  })

  it('sources are listed by number; none means no Sources heading', () => {
    const { unmount } = draw(
      [p({ text: 'Text.' })],
      [
        { n: 1, url: 'https://science.nasa.gov/m45', title: 'NASA: Messier 45' },
        { n: 3, url: 'https://en.wikipedia.org/wiki/Pleiades', title: 'Pleiades' },
      ],
    )
    const list = screen.getByRole('list', { name: 'Sources' })
    const items = within(list).getAllByRole('listitem')
    expect(items.map((li) => (li as HTMLLIElement).value)).toEqual([1, 3])
    expect(within(list).getByRole('link', { name: 'NASA: Messier 45' }).getAttribute('rel')).toBe('noopener noreferrer')
    unmount()
    draw([p({ text: 'Text.' })], [])
    expect(screen.queryByText('Sources')).toBeNull()
  })

  it('a source that is not https is listed without a link', () => {
    draw([p({ text: 'Text.' })], [{ n: 1, url: 'http://example.org', title: 'Example' }])
    expect(screen.getByText('Example')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('the footer says it was written by AI and on which day', () => {
    const { unmount } = draw([p({ text: 'Text.' })])
    expect(screen.getByText('Written by AI. It may contain mistakes.')).toBeTruthy()
    expect(screen.getByText('Written 23 Dec 2026')).toBeTruthy()
    unmount()
    draw([p({ text: 'Text.' })], [], null)
    expect(screen.getByText('Written by AI. It may contain mistakes.')).toBeTruthy()
    expect(screen.queryByText(/^Written \d/)).toBeNull()
  })
})
