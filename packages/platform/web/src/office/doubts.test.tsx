import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { useDoubts } from './doubts.js'

afterEach(cleanup)

describe('a field in doubt (opengewerk#1522)', () => {
  /** In doubt after asking for `asked` while `Max` stood there, and read as each of `reads` since. */
  function after(asked: string, ...reads: string[]) {
    const { result, rerender } = renderHook(
      ({ name }: { name: string }) => useDoubts({ name, role: 'member' }),
      { initialProps: { name: 'Max' } },
    )

    act(() => {
      result.current.add({ name: asked })
    })

    for (const name of reads) {
      rerender({ name })
    }

    return result
  }

  it.each([
    ['is one until something is read', 'Mo', [], true],
    ['stays one while the same is read', 'Mo', ['Max', 'Max'], true],
    ['stays one where something else is read', 'Mo', ['Mia'], true],
    ['is none any more once what was asked for is read', 'Mo', ['Mo'], false],
    ['is none any more either where that comes after something else', 'Mo', ['Mia', 'Mo'], false],
    ['does not come back with what is read later', 'Mo', ['Mo', 'Max'], false],
    ['stays one where it was set back, as the same was read before', 'Max', ['Max'], true],
    ['is none any more once it was read as set back', 'Max', ['Mo', 'Max'], false],
  ])('%s', (_, asked, reads, doubtful) => {
    const unsure = after(asked, ...reads)

    expect(unsure.current.has('name')).toBe(doubtful)
    expect(unsure.current.has('role')).toBe(false)
  })

  it.each([
    ['is none where what was asked for was read before the answer was given up', ['Mo'], false],
    ['is none either where somebody else has set it since', ['Mo', 'Mia'], false],
    ['is one where only something else was read', ['Mia'], true],
  ])('%s', (_, reads, doubtful) => {
    const { result, rerender } = renderHook(({ name }) => useDoubts({ name }), {
      initialProps: { name: 'Max' },
    })
    // The render the save was sent in.
    const { add } = result.current

    for (const name of reads) {
      rerender({ name })
    }

    act(() => {
      add({ name: 'Mo' })
    })

    expect(result.current.has('name')).toBe(doubtful)
  })

  it('is none any more once it is settled, and the others stay', () => {
    const unsure = after('Mo')

    act(() => {
      unsure.current.add({ role: 'lead' })
      unsure.current.settle(['name'])
    })

    expect(unsure.current.has('name')).toBe(false)
    expect(unsure.current.has('role')).toBe(true)
  })
})
