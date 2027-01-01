import { describe, expect, it } from 'vitest'

import { documentKinds } from './document.js'
import { type TransferContent, transferCodeOf, transferOf, transferText } from './transfer.js'

/** What a customer states when they transfer the money (#1466), and the QR code for it (#1468). */

const number = 'RE-2026-0042'
const transfer: TransferContent = { reference: number, amountCents: 4_550, code: true }
const payee = {
  name: 'Elektro Müller & Söhne',
  iban: 'DE89 3704 0044 0532 0130 00',
  bic: null,
}

describe('what to transfer', () => {
  it('is asked for by the invoices and the reminder, and by nothing else', () => {
    const asking = documentKinds.filter((kind) => transferOf({ kind, number }, 100, true) !== null)

    expect([...asking].sort()).toEqual([
      'dunning_notice',
      'final_invoice',
      'partial_invoice',
      'progress_invoice',
      'recurring_invoice',
    ])
  })

  it('is the number and the amount of the document, where it asks for one', () => {
    const kind = 'final_invoice'

    expect(transferOf({ kind, number }, 4_550, true)).toEqual(transfer)
    expect(transferOf({ kind, number }, 4_550, false)).toEqual({ ...transfer, code: false })
    // Its progress invoices paid it all, or more.
    expect(transferOf({ kind, number }, 0, true)).toBeNull()
    expect(transferOf({ kind, number }, -4_550, true)).toBeNull()
  })

  it('is said to the customer with the number to state', () => {
    expect(transferText('final_invoice', transfer)).toBe(
      'Bitte geben Sie bei der Überweisung die Rechnungsnummer RE-2026-0042 an.',
    )
    expect(transferText('dunning_notice', { ...transfer, reference: 'MA-2026-0007' })).toBe(
      'Bitte geben Sie bei der Überweisung die Nummer MA-2026-0007 an. ' +
        'Zahlen Sie nur eine einzelne Rechnung, geben Sie deren Nummer an.',
    )
  })
})

describe('the QR code for the transfer', () => {
  it('has its eleven lines, with the empty ones in their place', () => {
    expect(transferCodeOf(transfer, payee)).toBe(
      'BCD\n002\n1\nSCT\n\nElektro Müller & Söhne\nDE89370400440532013000\nEUR45.50\n\n\nRE-2026-0042',
    )
    expect(transferCodeOf(transfer, { ...payee, bic: 'cobadeff xxx' })?.split('\n')[4]).toBe(
      'COBADEFFXXX',
    )
  })

  it('writes every amount with two digits behind the point', () => {
    const amount = (amountCents: number) =>
      transferCodeOf({ ...transfer, amountCents }, payee)?.split('\n')[7]

    expect(amount(1)).toBe('EUR0.01')
    expect(amount(100_005)).toBe('EUR1000.05')
    expect(amount(99_999_999_999)).toBe('EUR999999999.99')
    expect(amount(100_000_000_000)).toBeUndefined()
  })

  it('needs the BIC of an account outside the European Economic Area', () => {
    const swiss = { ...payee, iban: 'CH93 0076 2011 6238 5295 7' }

    expect(transferCodeOf(transfer, swiss)).toBeNull()
    expect(transferCodeOf(transfer, { ...swiss, bic: ' ' })).toBeNull()
    // One that is none counts as missing.
    for (const bic of ['POFICHBEXX', 'POFICHBEXXXX', 'POFI12BE', 'POFICHB€']) {
      expect(transferCodeOf(transfer, { ...swiss, bic })).toBeNull()
      expect(transferCodeOf(transfer, { ...payee, bic })).toBe(transferCodeOf(transfer, payee))
    }
    expect(transferCodeOf(transfer, { ...swiss, bic: 'POFICHBE' })?.split('\n')[4]).toBe('POFICHBE')
    expect(transferCodeOf(transfer, { ...swiss, bic: 'POFICHBEXXX' })?.split('\n')[4]).toBe(
      'POFICHBEXXX',
    )
    expect(transferCodeOf(transfer, { ...payee, iban: 'LI21 0881 0000 2324 013A A' })).toContain(
      'LI21088100002324013AA',
    )
  })

  it('is not there for an account outside of SEPA, also with its BIC', () => {
    const abroad = (iban: string, bic: string | null) =>
      transferCodeOf(transfer, { ...payee, iban, bic })

    // Neither the Emirates nor Turkey take part.
    expect(abroad('AE07 0331 2345 6789 0123 456', 'BOMLAEAD')).toBeNull()
    expect(abroad('TR33 0006 1005 1978 6457 8413 26', 'TCZBTR2A')).toBeNull()
    for (const [iban, bic] of [
      ['GB29 NWBK 6016 1331 9268 19', 'NWBKGB2L'],
      ['GI75 NWBK 0000 0000 7099 453', 'NWBKGIGI'],
      ['RS35 2600 0560 1001 6113 79', 'DBDBRSBG'],
    ] as const) {
      expect(abroad(iban, bic)?.split('\n')[4]).toBe(bic)
      expect(abroad(iban, null)).toBeNull()
    }
  })

  it('is not there where the business wants none or has no account', () => {
    expect(transferCodeOf({ ...transfer, code: false }, payee)).toBeNull()
    expect(transferCodeOf(transfer, { ...payee, iban: null })).toBeNull()
    expect(transferCodeOf(transfer, { ...payee, iban: '  ' })).toBeNull()
    // One that is none, from a letterhead kept before it was checked.
    expect(transferCodeOf(transfer, { ...payee, iban: 'DE' })).toBeNull()
    expect(transferCodeOf(transfer, { ...payee, iban: 'DE00 3704 0044 0532 0130 00' })).toBeNull()
    expect(transferCodeOf(transfer, { ...payee, name: ' ' })).toBeNull()
  })

  it('keeps a name to one line of seventy characters, and never half of one', () => {
    const nameIn = (name: string) => transferCodeOf(transfer, { ...payee, name })?.split('\n')[5]

    expect(nameIn('Elektro\nNord\t GmbH')).toBe('Elektro Nord GmbH')
    expect(nameIn('a'.repeat(71))).toBe('a'.repeat(70))
    expect(nameIn(`${'a'.repeat(69)}\u{1F50C}b`)).toBe(`${'a'.repeat(69)}\u{1F50C}`)
  })

  it('is not there where it would be longer than the guideline has it, counted in bytes', () => {
    const bytes = (said: string | null) =>
      said === null ? null : encodeURIComponent(said).replaceAll(/%../g, '_').length
    const said = (name: string, reference: string) =>
      bytes(transferCodeOf({ ...transfer, amountCents: 14_550, reference }, { ...payee, name }))

    // Seventy characters of two bytes, and as many of the reference as still fit.
    expect(said('ü'.repeat(70), 'R'.repeat(140))).toBe(331)
    expect(said('ü'.repeat(70), `${'R'.repeat(139)}ü`)).toBeNull()
    // Three and four bytes count as such.
    expect(said('€'.repeat(70), 'R'.repeat(70))).toBe(331)
    expect(said('€'.repeat(70), 'R'.repeat(71))).toBeNull()
    expect(said('\u{1F50C}'.repeat(50), 'R'.repeat(80))).toBe(331)
    expect(said('\u{1F50C}'.repeat(50), 'R'.repeat(81))).toBeNull()
    // And the reference has its own limit.
    expect(said('N', 'R'.repeat(141))).toBeNull()
  })
})
