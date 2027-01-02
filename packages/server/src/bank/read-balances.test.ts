import { describe, expect, it } from 'vitest'

import { balancesFit } from './read-balances.js'
import { type CamtEntry, camtStatement } from './test-camt.js'

const iban = 'DE02120300000000202051'
const entries: readonly CamtEntry[] = [
  { on: '2026-12-20', cents: 11_900, name: 'Berg' },
  { on: '2026-12-21', cents: -1_290 },
  // Announced and not booked: it is in no balance yet.
  { on: '2026-12-22', cents: 5_000, status: 'PDNG' },
]
const fits = (text: string) => balancesFit(Buffer.from(text, 'utf8'))
const statement = (openingCents: number, closingCents: number, change = {}) =>
  camtStatement(iban, entries, {
    report: true,
    balances: { openingCents, closingCents },
    ...change,
  })

describe('the balances of a statement', () => {
  it('fit where the booked transactions lead from one to the other', () => {
    expect(fits(statement(10_000, 20_610))).toBe(true)
    expect(fits(statement(-15_000, -4_390, { version: 2, report: false }))).toBe(true)
  })

  it('do not fit where a cent is missing', () => {
    expect(fits(statement(10_000, 20_609))).toBe(false)
    expect(fits(statement(10_000, 25_610))).toBe(false)
  })

  it('take the last closing where there is no opening', () => {
    expect(fits(statement(10_000, 20_610).replace('OPBD', 'PRCD'))).toBe(true)
    expect(fits(statement(10_000, 20_609).replace('OPBD', 'PRCD'))).toBe(false)
  })

  it('do not fit in a long statement either, as long as one may be read in', () => {
    const many = Array.from({ length: 20_000 }, () => ({ on: '2026-12-20', cents: 100 }))
    const long = (closingCents: number) =>
      fits(camtStatement(iban, many, { balances: { openingCents: 0, closingCents } }))

    expect(long(2_000_000)).toBe(true)
    expect(long(1_999_900)).toBe(false)
  }, 30_000)

  it('say nothing where one is missing, in between or in another currency', () => {
    const wrong = statement(10_000, 1)

    expect(fits(wrong)).toBe(false)
    expect(fits(camtStatement(iban, entries))).toBeNull()
    expect(fits(wrong.replace('OPBD', 'XXXX'))).toBeNull()
    expect(fits(wrong.replace('CLBD', 'CLAV'))).toBeNull()
    expect(
      fits(
        wrong.replace(
          '</Bal>',
          `</Bal>${wrong.match(/<Bal>.*?<\/Bal>/)?.[0]?.replace('OPBD', 'ITBD') ?? ''}`,
        ),
      ),
    ).toBeNull()
    expect(fits(wrong.replace(/(<Bal>.*?)EUR/, '$1USD'))).toBeNull()
  })

  it('say nothing where there is more than one before or after, as with one for each day', () => {
    const first = statement(10_000, 20_610)
    const [before = '', after = ''] = first.match(/<Bal>.*?<\/Bal>/gs) ?? []

    expect([before, after]).toEqual([
      expect.stringContaining('OPBD'),
      expect.stringContaining('CLBD'),
    ])
    expect(fits(first.replace(after, after + before + after))).toBeNull()
    expect(fits(first.replace(before, before + before))).toBeNull()
    expect(
      fits(
        statement(10_000, 1).replace(/<Bal>(?:(?!<Bal>).)*?CLBD.*?<\/Bal>/s, (text) => text + text),
      ),
    ).toBeNull()
  })

  it('say nothing about what is no statement', () => {
    expect(fits('no XML')).toBeNull()
    expect(fits('<html/>')).toBeNull()
  })
})
