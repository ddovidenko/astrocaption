import { afterEach, describe, expect, it, vi } from 'vitest'
import { galleryItem } from '../pages/galleryTestItem'
import { alias, forget, idFor, knownPath, pathFor, prime, remember, snapshot, subscribe, takePrimed } from './addresses'

const ID = '0f502194-3d47-49b9-ac16-7f92712b7a93'

afterEach(forget)

describe('the memory of photo addresses (#449)', () => {
  it('gives back what it was told, in both directions', () => {
    remember(ID, '/gallery/orion-field-0f502194')
    expect(pathFor(ID)).toBe('/gallery/orion-field-0f502194')
    expect(knownPath(ID)).toBe('/gallery/orion-field-0f502194')
    expect(idFor('orion-field-0f502194')).toBe(ID)
  })

  it('links an image it was told nothing about by its id, which is its own address', () => {
    expect(pathFor(ID)).toBe(`/gallery/${ID}`)
    expect(knownPath(ID)).toBeNull()
    expect(idFor(ID)).toBe(ID)
    expect(idFor(ID.toUpperCase())).toBe(ID)
    expect(idFor('orion-field-0f502194')).toBeNull()
    expect(idFor('img-1')).toBeNull()
  })

  it('keeps an older address leading to the image after a rename', () => {
    remember(ID, '/gallery/orion-field-0f502194')
    remember(ID, '/gallery/orion-nebula-0f502194')
    expect(pathFor(ID)).toBe('/gallery/orion-nebula-0f502194')
    expect(idFor('orion-field-0f502194')).toBe(ID)
    alias('other-words-0f502194', ID)
    expect(idFor('other-words-0f502194')).toBe(ID)
  })

  it('takes nothing but a photo page for an address', () => {
    for (const path of ['', null, undefined, '/config', 'https://elsewhere.example/gallery/x', '/gallery', '/gallery/', '/gallery/a/b', '/gallery/a?x=1', '//elsewhere.example']) {
      remember(ID, path)
      expect(knownPath(ID), String(path)).toBeNull()
    }
  })

  it('says so on the console when a path that is not a photo page is dropped, and not for none at all (#475)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const none of ['', null, undefined]) remember(ID, none)
      expect(warn).not.toHaveBeenCalled()
      remember(ID, '/gallery/a/b')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(knownPath(ID)).toBeNull()
    } finally {
      warn.mockRestore()
    }
  })

  it('tells a listener of a new address, and not of one it already had', () => {
    const tell = vi.fn()
    const stop = subscribe(tell)
    const before = snapshot()
    remember(ID, '/gallery/orion-field-0f502194')
    remember(ID, '/gallery/orion-field-0f502194')
    expect(tell).toHaveBeenCalledTimes(1)
    expect(snapshot()).not.toBe(before)
    stop()
    remember(ID, '/gallery/orion-nebula-0f502194')
    expect(tell).toHaveBeenCalledTimes(1)
  })

  it('hands a kept item over once', () => {
    prime({ ...galleryItem, id: ID })
    expect(takePrimed(ID)?.id).toBe(ID)
    expect(takePrimed(ID)).toBeUndefined()
  })
})
