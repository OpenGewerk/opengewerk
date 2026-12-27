import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useSaidOf } from './said-of.js'

function opened(stands: string) {
  const { result, rerender } = renderHook((now: string) => useSaidOf<string>(now), {
    initialProps: stands,
  })

  return {
    said: () => result.current[0],
    say: (said: string | null, changes?: boolean) => {
      act(() => {
        result.current[1](said, changes)
      })
    },
    settled: () => {
      act(() => {
        result.current[2]()
      })
    },
    reads: rerender,
  }
}

describe('what a form said last', () => {
  it('stands until something else is read', () => {
    const form = opened('a')

    form.say('Verbindung geht.')
    form.reads('a')
    expect(form.said()).toBe('Verbindung geht.')
    form.reads('b')
    expect(form.said()).toBeNull()
  })

  it('stays with the change of its own save, and goes with the next one', () => {
    const form = opened('a')

    form.say('Gespeichert.', true)
    expect(form.said()).toBe('Gespeichert.')
    form.reads('b')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('c')
    expect(form.said()).toBeNull()
  })

  it('goes with the first change of somebody else after a save that changed nothing', () => {
    const form = opened('a')

    form.say('Gespeichert.', true)
    form.settled()
    expect(form.said()).toBe('Gespeichert.')
    form.reads('b')
    expect(form.said()).toBeNull()
  })

  it('can be taken back', () => {
    const form = opened('a')

    form.say('Gespeichert.')
    form.say(null)
    expect(form.said()).toBeNull()
  })
})
