import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { RequestRefused } from '../sync/transport.js'
import { useFollowingDraft } from './following-draft.js'

/** The draft of a form over a record that others may change at the same time (opengewerk#1365). */

interface Program {
  readonly name: string
  readonly sponsor: string
  readonly note?: string
}

const before: Program = { name: 'Nord', sponsor: 'Bund' }

function opened(stands: Program) {
  const { result, rerender } = renderHook(({ now, sending }) => useFollowingDraft(now, sending), {
    initialProps: { now: stands, sending: false },
  })

  return {
    draft: () => result.current[0],
    saved: () => result.current[3],
    type: (fields: Partial<Program>) => {
      act(() => {
        result.current[1]((current) => ({ ...current, ...fields }))
      })
    },
    /** What the answer to a save sent right now does, once it is there. */
    sent: () => {
      const [draft, , kept] = result.current

      return (saved: Program) => {
        let nowRead = () => {}

        act(() => {
          nowRead = kept(draft, saved)
        })

        return () => {
          act(nowRead)
        }
      }
    },
    /** That the save of what stands there now fails, once that is known. */
    fails: () => {
      const [draft, , , , lost] = result.current

      return (error: unknown) => {
        act(() => {
          lost(error, draft)
        })
      }
    },
    readAgain: (now: Program, sending = false) => {
      rerender({ now, sending })
    },
  }
}

describe('a draft over a record that is read again', () => {
  it('follows what nobody typed, and keeps what was typed', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain({ name: 'West', sponsor: 'Land' })
    expect(form.draft()).toEqual({ name: 'Süd', sponsor: 'Land' })
  })

  it('keeps what was typed into a field the record says nothing of, and drops what it no longer says', () => {
    const typed = opened(before)

    typed.type({ note: 'Bis März' })
    typed.readAgain({ name: 'West', sponsor: 'Bund' })
    expect(typed.draft()).toEqual({ name: 'West', sponsor: 'Bund', note: 'Bis März' })

    const untouched = opened({ ...before, note: 'Bis März' })

    untouched.readAgain(before)
    expect('note' in untouched.draft()).toBe(false)
  })

  it('is what was saved, also where the answer names the fields in another order', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    const nowRead = form.sent()({ sponsor: 'Bund', name: 'Süd' })

    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    nowRead()
    expect(form.saved()).toBe(true)
  })

  it('is what was saved, wherever the record names the field it did not have before', () => {
    const form = opened(before)

    form.type({ note: 'Bis März' })

    const nowRead = form.sent()({ name: 'Nord', note: 'Bis März', sponsor: 'Bund' })

    form.readAgain({ name: 'Nord', note: 'Bis März', sponsor: 'Bund' })
    nowRead()
    expect(form.saved()).toBe(true)
  })

  it('shows what was saved until the record is read again, and what was typed on', () => {
    const form = opened(before)

    form.type({ name: ' Süd ' })
    const answered = form.sent()

    form.type({ sponsor: 'Stadt' })
    answered({ name: 'Süd', sponsor: 'Bund' })
    expect(form.draft()).toEqual({ name: 'Süd', sponsor: 'Stadt' })
    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    expect(form.draft()).toEqual({ name: 'Süd', sponsor: 'Stadt' })
  })

  it('keeps what was set back while the save was on its way, also where its result is read first', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    const answered = form.sent()

    form.type({ name: 'Nord' })
    form.readAgain({ name: 'Süd', sponsor: 'Land' }, true)
    expect(form.draft()).toEqual(before)
    answered({ name: 'Süd', sponsor: 'Bund' })
    form.readAgain({ name: 'Süd', sponsor: 'Land' })
    // What a colleague changed beside it is not lost, only later.
    expect(form.draft()).toEqual({ name: 'Nord', sponsor: 'Land' })
    expect(form.saved()).toBe(false)
  })

  it('goes on following a field once a colleague has set just what was typed in it', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    expect(form.draft().name).toBe('Süd')
    form.readAgain({ name: 'West', sponsor: 'Bund' })
    expect(form.draft().name).toBe('West')
  })

  it('shows the old value where a colleague has set it again after the save that was waited for', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    const answered = form.sent()

    form.readAgain({ name: 'Süd', sponsor: 'Bund' }, true)
    answered({ name: 'Süd', sponsor: 'Bund' })
    form.readAgain(before, true)
    form.readAgain(before)
    expect(form.draft()).toEqual(before)
    expect(form.saved()).toBe(false)
  })

  it('shows what a colleague changed after the save, read before its answer was there', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    const answered = form.sent()

    form.readAgain({ name: 'West', sponsor: 'Bund' })
    // At once, as the answer went into what is read, where a newer state stayed.
    answered({ name: 'Süd', sponsor: 'Bund' })()
    expect(form.draft()).toEqual({ name: 'West', sponsor: 'Bund' })
  })

  it('shows what was saved over a state read before the answer, until the record is read anew', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    const answered = form.sent()

    // Set by a colleague before the save, and read during it.
    form.readAgain({ name: 'West', sponsor: 'Land' })
    const nowRead = answered({ name: 'Süd', sponsor: 'Bund' })

    expect(form.draft()).toEqual({ name: 'Süd', sponsor: 'Bund' })
    expect(form.saved()).toBe(true)
    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    nowRead()
    expect(form.draft()).toEqual({ name: 'Süd', sponsor: 'Bund' })
    expect(form.saved()).toBe(true)
  })

  it.each([
    ['read before that', { name: 'West', sponsor: 'Land' }, 'Nord'],
    // What the save did to the record, whose answer alone was lost.
    ['the save itself, whose answer was lost', { name: 'Süd', sponsor: 'Bund' }, 'Nord'],
  ])('keeps what was set back while a save was on its way that failed, over %s', (_, now, name) => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    form.type({ name: 'Nord' })
    form.readAgain(now, true)
    form.readAgain(now)
    expect(form.draft()).toEqual({ ...now, name })
    expect(form.saved()).toBe(false)
  })

  it('keeps what was set back during a save that failed, also where nothing is read until later', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    form.type({ name: 'Nord' })
    // Saved all the same, and the answer was lost.
    form.readAgain(before)
    form.readAgain({ name: 'Süd', sponsor: 'Land' })
    expect(form.draft()).toEqual({ name: 'Nord', sponsor: 'Land' })

    // Gone through once, it is like any other field.
    form.readAgain(before)
    form.readAgain({ name: 'West', sponsor: 'Bund' })
    expect(form.draft().name).toBe('West')
  })

  it('keeps what was set back during a save that failed, also where another field is read first', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    form.type({ name: 'Nord' })
    // Read before the save, which then came through, and its answer was lost.
    form.readAgain({ name: 'Nord', sponsor: 'Land' }, true)
    form.readAgain({ name: 'Nord', sponsor: 'Land' })
    expect(form.draft()).toEqual({ name: 'Nord', sponsor: 'Land' })
    form.readAgain({ name: 'Nord', sponsor: 'Kreis' })
    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    expect(form.draft()).toEqual({ name: 'Nord', sponsor: 'Bund' })
  })

  it('follows what was typed on during a save that came through, once that is taken back', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    const answered = form.sent()

    form.type({ name: 'Süd!' })
    const nowRead = answered({ name: 'Süd', sponsor: 'Bund' })

    // Taken back while the record is still being read anew.
    form.type({ name: 'Süd' })
    form.readAgain({ name: 'Süd', sponsor: 'Bund' }, true)
    nowRead()
    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    expect(form.draft().name).toBe('Süd')
    form.readAgain({ name: 'West', sponsor: 'Bund' })
    expect(form.draft().name).toBe('West')
  })

  it('keeps what was set back during a save that failed, also after one that came through', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    // Over by the time the answer is there.
    form.sent()({ name: 'Süd', sponsor: 'Bund' })
    form.type({ name: 'Ost' })
    form.readAgain(before, true)
    form.type({ name: 'Süd' })
    form.readAgain(before)
    form.readAgain({ name: 'Ost', sponsor: 'Bund' })
    expect(form.draft().name).toBe('Süd')
  })

  it('follows what was set back once somebody types what stands there by now', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    form.type({ name: 'Nord' })
    form.readAgain(before)
    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    form.type({ name: 'Süd' })
    form.readAgain({ name: 'Ost', sponsor: 'Bund' })
    expect(form.draft().name).toBe('Ost')
  })

  it('leaves out what was taken out during a save that failed, where the save came through', () => {
    const { result, rerender } = renderHook(
      ({ now, sending }: { now: Program; sending: boolean }) => useFollowingDraft(now, sending),
      { initialProps: { now: before, sending: false } },
    )
    const draftIs = (draft: Program) => {
      act(() => {
        result.current[1](draft)
      })
    }

    draftIs({ ...before, note: 'Bis März' })
    rerender({ now: before, sending: true })
    // The field itself goes, not only what it says.
    draftIs(before)
    rerender({ now: before, sending: false })
    rerender({ now: { ...before, note: 'Bis März' }, sending: false })
    expect(result.current[0]).toEqual(before)
  })

  it('follows what was typed over once set back, where a colleague has set just that', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    form.type({ name: 'Nord' })
    form.readAgain(before)
    form.type({ name: 'West' })
    form.readAgain({ name: 'West', sponsor: 'Bund' })
    form.readAgain({ name: 'Ost', sponsor: 'Bund' })
    expect(form.draft().name).toBe('Ost')
  })

  it('follows what was set back during a save that failed, once another save has kept it', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    form.type({ name: 'Nord' })
    form.readAgain(before)
    // Sent as it stood there before, so nothing else is read after it.
    form.sent()(before)
    form.readAgain({ name: 'West', sponsor: 'Bund' })
    expect(form.draft().name).toBe('West')
  })

  it('follows again what was set back only after a save had failed', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    form.readAgain(before, true)
    form.readAgain(before)
    form.type({ name: 'Nord' })
    form.readAgain({ name: 'West', sponsor: 'Land' })
    expect(form.draft()).toEqual({ name: 'West', sponsor: 'Land' })
  })

  describe('after a save whose answer got lost', () => {
    const gone = new TypeError('Failed to fetch')

    it.each([
      ['set back only then', false],
      ['set back while it was on its way', true],
    ])('keeps what was %s', (_, before_) => {
      const form = opened(before)

      form.type({ name: 'Süd' })

      const lost = form.fails()

      if (before_) {
        form.type({ name: 'Nord' })
      }

      lost(gone)

      if (!before_) {
        form.type({ name: 'Nord' })
      }

      // It came through all the same.
      form.readAgain({ name: 'Süd', sponsor: 'Land' })
      expect(form.draft()).toEqual({ name: 'Nord', sponsor: 'Land' })
    })

    it('keeps it also where another field is read first, and no longer once it is gone through', () => {
      const form = opened(before)

      form.type({ name: 'Süd' })
      form.fails()(new RequestRefused(503, 'Gerade nicht.'))
      form.type({ name: 'Nord' })
      form.readAgain({ name: 'Nord', sponsor: 'Land' })
      form.readAgain({ name: 'Süd', sponsor: 'Land' })
      expect(form.draft().name).toBe('Nord')
      form.readAgain({ name: 'Nord', sponsor: 'Land' })
      form.readAgain({ name: 'West', sponsor: 'Land' })
      expect(form.draft().name).toBe('West')
    })

    it('keeps it where it was set back only after another field was read', () => {
      const form = opened(before)

      form.type({ name: 'Süd' })
      form.fails()(gone)
      form.readAgain({ name: 'Nord', sponsor: 'Land' })
      form.type({ name: 'Nord' })
      form.readAgain({ name: 'Süd', sponsor: 'Land' })
      expect(form.draft().name).toBe('Nord')
    })

    it.each(['West', 'Nord'])(
      'follows what was read since, also where the answer is given up only then: %s',
      (since) => {
        const form = opened(before)

        form.type({ name: 'Süd' })

        const lost = form.fails()

        form.readAgain({ name: 'Süd', sponsor: 'Bund' })
        form.readAgain({ name: since, sponsor: 'Bund' })
        lost(gone)
        form.readAgain({ name: 'Ost', sponsor: 'Bund' })
        expect(form.draft().name).toBe('Ost')
      },
    )

    it('keeps what a colleague had set meanwhile, typed again after it', () => {
      const form = opened(before)

      form.type({ name: 'Süd' })

      const lost = form.fails()

      form.readAgain({ name: 'West', sponsor: 'Bund' })
      lost(gone)
      form.type({ name: 'West' })
      // The save came after that of the colleague.
      form.readAgain({ name: 'Süd', sponsor: 'Bund' })
      expect(form.draft().name).toBe('West')
    })

    it.each([
      ['before', true],
      ['after', false],
    ])(
      'keeps what was set back %s another field was read, and that before it is known',
      (_, first) => {
        const form = opened(before)

        form.type({ name: 'Süd' })

        const lost = form.fails()
        const steps = [
          () => {
            form.type({ name: 'Nord' })
          },
          () => {
            form.readAgain({ name: 'Nord', sponsor: 'Land' })
          },
        ]

        for (const step of first ? steps : steps.toReversed()) {
          step()
        }

        lost(gone)
        form.readAgain({ name: 'Süd', sponsor: 'Land' })
        expect(form.draft().name).toBe('Nord')
      },
    )

    it('goes on following what was set back before it was sent', () => {
      const form = opened(before)

      form.type({ name: 'Süd' })
      form.type({ name: 'Nord', sponsor: 'Land' })
      form.fails()(gone)
      form.readAgain({ name: 'West', sponsor: 'Bund' })
      expect(form.draft()).toEqual({ name: 'West', sponsor: 'Land' })
    })

    it('follows again what was read as sent, before or after that', () => {
      const [early, late] = [opened(before), opened(before)]

      early.type({ name: 'Süd' })

      const lost = early.fails()

      early.readAgain({ name: 'Süd', sponsor: 'Bund' })
      lost(gone)
      late.type({ name: 'Süd' })
      late.fails()(gone)
      late.readAgain({ name: 'Süd', sponsor: 'Bund' })

      for (const form of [early, late]) {
        form.readAgain({ name: 'West', sponsor: 'Bund' })
        expect(form.draft().name).toBe('West')
      }
    })

    it.each([
      ['as it was read', []],
      ['as a colleague has set it since', ['Kiel']],
    ])('follows again what was read as sent, typed over and set back: %s', (_, since) => {
      const form = opened(before)

      form.type({ name: 'Süd' })

      const lost = form.fails()

      for (const name of ['Süd', ...since]) {
        form.readAgain({ name, sponsor: 'Bund' })
      }

      const stands = form.draft().name

      form.type({ name: 'West' })
      lost(gone)
      form.type({ name: stands })
      form.readAgain({ name: 'Ost', sponsor: 'Bund' })
      expect(form.draft().name).toBe('Ost')
    })

    it('goes on following what somebody else changed while it was on its way', () => {
      const form = opened(before)

      form.type({ name: 'Süd' })

      const lost = form.fails()

      form.readAgain({ name: 'Nord', sponsor: 'Land' })
      lost(gone)
      form.readAgain({ name: 'Nord', sponsor: 'Kreis' })
      expect(form.draft()).toEqual({ name: 'Süd', sponsor: 'Kreis' })
    })

    it('goes on following what was not in it, and all of it where it was refused', () => {
      const [other, refused] = [opened(before), opened(before)]

      other.type({ name: 'Süd' })
      other.fails()(gone)
      refused.type({ name: 'Süd' })
      refused.fails()(new RequestRefused(400, 'So nicht.'))
      refused.type({ name: 'Nord' })

      for (const form of [other, refused]) {
        form.readAgain({ name: 'West', sponsor: 'Land' })
      }

      expect(other.draft()).toEqual({ name: 'Süd', sponsor: 'Land' })
      expect(refused.draft()).toEqual({ name: 'West', sponsor: 'Land' })
    })
  })

  it('is saved from the answer on, until something else is typed or stands there', () => {
    const form = opened(before)

    expect(form.saved()).toBe(false)
    form.type({ name: 'Süd' })
    const answered = form.sent()

    expect(form.saved()).toBe(false)
    answered({ name: 'Süd', sponsor: 'Bund' })
    expect(form.saved()).toBe(true)
    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    expect(form.saved()).toBe(true)
    form.type({ name: 'Süd 2' })
    expect(form.saved()).toBe(false)

    form.type({ name: 'Süd' })
    form.readAgain({ name: 'West', sponsor: 'Bund' })
    expect(form.draft()).toEqual({ name: 'West', sponsor: 'Bund' })
    expect(form.saved()).toBe(false)
  })

  it('is not saved where a colleague had already set something else when the answer came', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    const answered = form.sent()

    form.readAgain({ name: 'West', sponsor: 'Bund' })
    answered({ name: 'Süd', sponsor: 'Bund' })()
    expect(form.saved()).toBe(false)
  })

  it('shows the old value again where a colleague set it back before it was read anew', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    const nowRead = form.sent()({ name: 'Süd', sponsor: 'Bund' })

    form.readAgain({ ...before })
    expect(form.draft().name).toBe('Süd')
    form.type({ sponsor: 'Stadt' })
    nowRead()
    expect(form.draft()).toEqual({ name: 'Nord', sponsor: 'Stadt' })
    expect(form.saved()).toBe(false)
  })

  it('stays as saved once that was read anew, and follows from there', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    const nowRead = form.sent()({ name: 'Süd', sponsor: 'Bund' })

    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    nowRead()
    expect(form.draft()).toEqual({ name: 'Süd', sponsor: 'Bund' })
    expect(form.saved()).toBe(true)
    form.readAgain(before)
    expect(form.draft()).toEqual(before)
    expect(form.saved()).toBe(false)
  })

  it('does not take a state read during the save for something typed here', () => {
    const form = opened(before)

    form.type({ name: 'Süd' })
    const answered = form.sent()

    // Read before the save, which then took the sponsor back.
    form.readAgain({ name: 'Nord', sponsor: 'Land' })
    answered({ name: 'Süd', sponsor: 'Bund' })
    form.readAgain({ name: 'Süd', sponsor: 'Bund' })
    expect(form.draft()).toEqual({ name: 'Süd', sponsor: 'Bund' })
  })
})
