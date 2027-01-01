import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** The palette (#509) is the `:root` block of the stylesheet, and nowhere else. */
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const rootBlock = /:root\s*\{[^}]*\}/.exec(css)?.[0] ?? ''

const TOKENS: Record<string, string> = {
  '--bg': '#0A0E1A',
  '--panel': '#141A2E',
  '--panel-glass': 'rgba(20, 26, 46, 0.85)',
  '--border': '#2A3554',
  '--border-strong': '#3A4870',
  '--text': '#F4F7FC',
  '--muted': '#9AA7BD',
  '--accent': '#F5B83D',
  '--accent-ink': '#1A1204',
  '--cyan': '#6EC8F0',
  '--cyan-12': 'rgba(110, 200, 240, 0.12)',
  '--cyan-35': 'rgba(110, 200, 240, 0.35)',
  '--well': '#1B2440',
  '--moon': 'var(--cyan)',
  '--accent-06': 'rgba(245, 184, 61, 0.06)',
  '--accent-12': 'rgba(245, 184, 61, 0.12)',
  '--accent-18': 'rgba(245, 184, 61, 0.18)',
  '--accent-35': 'rgba(245, 184, 61, 0.35)',
}

/** WCAG relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const channel = (at: number): number => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(a: string, b: string): number {
  const one = luminance(a)
  const other = luminance(b)
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
}

describe('the palette', () => {
  it.each(Object.entries(TOKENS))('%s is %s', (name, value) => {
    expect(rootBlock).toContain(`${name}: ${value};`)
  })

  it('names the accent in one place', () => {
    expect(css).not.toMatch(/255,\s*213,\s*74/)
    expect(css.match(/#ffd54a|#F5B83D/gi)).toHaveLength(1)
    // The tints are the accent at an opacity, written out beside it.
    expect(css.replace(rootBlock, '')).not.toMatch(/245,\s*184,\s*61/)
  })

  it('computes no colour in CSS, which the browsers INSTALL.md promises could not', () => {
    expect(css).not.toMatch(/color-mix\(|rgb\(from /)
  })

  it.each([
    ['--text', '--bg'],
    ['--text', '--panel'],
    ['--muted', '--bg'],
    ['--muted', '--panel'],
    ['--accent', '--bg'],
    ['--accent', '--panel'],
    ['--cyan', '--panel'],
    ['--accent-ink', '--accent'],
    ['--bg', '--cyan'],
    ['--muted', '--well'],
  ])('%s reads on %s', (text, ground) => {
    expect(contrast(TOKENS[text] ?? '', TOKENS[ground] ?? '')).toBeGreaterThanOrEqual(4.5)
  })
})
