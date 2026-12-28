import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { type SaidOf, useSaidOf } from './said-of.js'

function opened(stands: string) {
  const { result, rerender } = renderHook((now: string) => useSaidOf<string>(now), {
    initialProps: stands,
  })

  return {
    said: () => result.current[0],
    /** The answer to something sent now, which may come after other things were read. */
    sent: () => {
      const say = result.current[1]

      return (said: string | null, of?: SaidOf) => {
        act(() => {
          say(said, of)
        })
      }
    },
    settled: (own?: boolean) => {
      act(() => {
        result.current[2](own)
      })
    },
    rounds: () => result.current[3],
    reads: rerender,
    /** That the change is read comes to be drawn together with what was read. */
    settledWith: (now: string) => {
      act(() => {
        result.current[2]()
        rerender(now)
      })
    },
  }
}

describe('what a form said last', () => {
  it('stands until something else is read', () => {
    const form = opened('a')

    form.sent()('Verbindung geht.', 'sent')
    form.reads('a')
    expect(form.said()).toBe('Verbindung geht.')
    form.reads('b')
    expect(form.said()).toBeNull()
  })

  it('stays with the change of its own save, and goes with the next one', () => {
    const form = opened('a')

    form.sent()('Gespeichert.', 'change')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('b')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('c')
    expect(form.said()).toBeNull()
  })

  it('stays with the change of its own save, also where both are drawn at once', () => {
    const form = opened('a')

    form.sent()('Gespeichert.', 'change')
    form.settledWith('b')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('c')
    expect(form.said()).toBeNull()
  })

  it('goes where somebody else has saved since, also where that looks as if nothing was read', () => {
    const form = opened('a')

    form.sent()('Gespeichert.', 'change')
    expect(form.rounds()).toBe(0)
    form.settled(false)
    expect(form.said()).toBeNull()
    // What begins with what stands is drawn anew by it.
    expect(form.rounds()).toBe(1)
  })

  it('goes with the first change of somebody else after a save that changed nothing', () => {
    const form = opened('a')

    form.sent()('Gespeichert.', 'change')
    form.settled()
    expect(form.said()).toBe('Gespeichert.')
    form.reads('b')
    expect(form.said()).toBeNull()
  })

  it('leaves what is said of the state by now, where the answer to a check comes too late', () => {
    const form = opened('a')
    const checked = form.sent()

    form.reads('b')
    form.sent()('Gespeichert.')
    checked('Verbindung geht.', 'sent')
    expect(form.said()).toBe('Gespeichert.')
  })

  it('leaves it also where both answers come at once', () => {
    const { result, rerender } = renderHook((now: string) => useSaidOf<string>(now), {
      initialProps: 'a',
    })
    const checked = result.current[1]

    rerender('b')
    act(() => {
      result.current[1]('Gespeichert.')
      checked('Verbindung geht.', 'sent')
    })
    expect(result.current[0]).toBe('Gespeichert.')
  })

  it('is said also where something else was read before the answer', () => {
    const form = opened('a')
    const refused = form.sent()

    form.reads('b')
    refused('Abgelehnt.')
    expect(form.said()).toBe('Abgelehnt.')
    form.reads('c')
    expect(form.said()).toBeNull()

    const saved = form.sent()

    form.reads('d')
    saved('Gespeichert.', 'change')
    form.reads('e')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('f')
    expect(form.said()).toBeNull()
  })

  it('is not said of a check of what no longer stands there', () => {
    const form = opened('a')
    const checked = form.sent()

    form.reads('b')
    checked('Verbindung geht.', 'sent')
    expect(form.said()).toBeNull()
  })

  it('can be taken back', () => {
    const form = opened('a')

    form.sent()('Gespeichert.')
    form.sent()(null)
    expect(form.said()).toBeNull()
  })
})
