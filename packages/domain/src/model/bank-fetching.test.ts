import { describe, expect, it } from 'vitest'

import {
  bankFetchAdvice,
  bankFetchBarred,
  type BankFetchFailure,
  bankFetchNote,
  bankFetchSentences,
} from './bank-fetching.js'

const kinds = [
  'refused',
  'approval',
  'no_camt',
  'no_account',
  'unreachable',
  'no_answer',
  'unreadable',
  'failed',
] as const satisfies readonly BankFetchFailure[]

/** In the order the sentences stand in. */
const byPlace = (one: string, other: string) => {
  const all = Object.keys(bankFetchSentences)

  return all.indexOf(one) - all.indexOf(other)
}

describe('what is said of a fetch', () => {
  it('is nothing where it went well, and its kind where it did not', () => {
    expect(bankFetchNote(false, null)).toBeNull()
    expect(kinds.map((kind) => bankFetchNote(false, kind))).toEqual(kinds)
  })

  it('is the lock first, refused only where the bank refused the login', () => {
    expect(bankFetchNote(true, 'refused')).toBe('locked')

    for (const kind of [null, ...kinds.filter((each) => each !== 'refused')]) {
      expect(bankFetchNote(true, kind)).toBe('locked_unclear')
    }
  })

  it('is that it did not work, where the kind is not known', () => {
    expect(bankFetchNote(false, 'new_one' as never)).toBe('failed')
  })

  it('bars another click where that would bring nothing', () => {
    const barred = [null, ...Object.keys(bankFetchSentences)].filter((note) =>
      bankFetchBarred(note as never),
    )

    expect(barred).toEqual(['locked', 'locked_unclear', 'no_camt'])
  })

  it('warns with whatever there is to say where the next try is the last', () => {
    const warned = Object.keys(bankFetchSentences).filter((note) =>
      bankFetchAdvice(note as never, true)?.endsWith(
        'Achtung: Kommt nach der nächsten Anmeldung keine klare Antwort, ' +
          'sperrt OpenGewerk den Abruf zur Sicherheit.',
      ),
    )

    expect(warned).toEqual(kinds.filter((kind) => kind !== 'no_camt').sort(byPlace))
    // Trying again is not all there is to do: a bank may never say that it is there.
    expect(bankFetchAdvice('unreachable', true)).toMatch(/oder lies solange einen Kontoauszug ein/)

    for (const [note, { advice }] of Object.entries(bankFetchSentences)) {
      expect(bankFetchAdvice(note as never, false)).toBe(advice)
    }
  })

  it('is another sentence for each, which speaks to one person as "du"', () => {
    const all = Object.values(bankFetchSentences)

    expect(new Set(all.map(({ said }) => said)).size).toBe(all.length)

    for (const { said, advice } of all) {
      expect(`${said} ${advice ?? ''}`).toMatch(/[Dd]ein/)
      expect(`${said} ${advice ?? ''}`).not.toMatch(/\b(sie|Ihr|Ihre|Ihnen)\b/i)
    }
  })
})
