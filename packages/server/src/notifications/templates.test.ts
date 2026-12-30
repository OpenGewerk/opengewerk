import {
  type DeductionContent,
  type DocumentContent,
  documentContent,
  type DocumentKind,
  type IssuerContent,
  shippedRules,
} from '@opengewerk/domain'
import { describe, expect, it } from 'vitest'

import { documentMessage, instanceUpdatedMessage, leaveRequestPush } from './templates.js'

/**
 * The message a document goes out with, as far as it names the document: the
 * same name its page carries (#132), so that a plain invoice is not announced
 * as a Schlussrechnung and a Schlussrechnung not as a plain invoice.
 */

const issuer: IssuerContent = {
  name: 'Elektro Nord GmbH',
  street: 'Hafenstraße',
  houseNumber: '12',
  postalCode: '20457',
  city: 'Hamburg',
  country: 'DE',
  phone: '040 1234567',
  email: 'buero@elektro-nord.example',
  website: null,
  taxNumber: '22/815/08154',
  vatId: 'DE123456789',
  iban: 'DE89370400440532013000',
  bic: 'COBADEFFXXX',
  bankName: 'Commerzbank',
  registerCourt: null,
  registerNumber: null,
  managingDirectors: null,
  logo: null,
  paper: null,
}

const earlier: DeductionContent = {
  number: 'RE-2026-0040',
  documentDate: '2026-09-01',
  taxTreatment: 'standard',
  billed: {
    netCents: 40000,
    taxCents: 7600,
    grossCents: 47600,
    byRate: [
      { rate: 'standard', basisPoints: 1900, netCents: 40000, taxCents: 7600, grossCents: 47600 },
    ],
  },
  received: null,
  receivedOn: null,
  discounted: null,
}

function message(
  kind: DocumentKind,
  deductions: readonly DeductionContent[] = [],
  over: Partial<DocumentContent> = {},
) {
  const built = documentContent(shippedRules, {
    document: {
      kind,
      number: 'RE-2026-0042',
      documentDate: '2026-09-21',
      serviceFrom: '2026-09-01',
      serviceUntil: '2026-09-15',
      subject: null,
      introText: null,
      closingText: null,
      taxTreatment: 'standard',
    },
    lines: [
      {
        kind: 'item',
        position: 1,
        designation: 'Unterverteilung setzen',
        description: null,
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 100000,
        priceBase: 1,
        vatRate: 'standard',
        netCents: 100000,
      },
    ],
    issuer,
    recipient: {
      name: 'Familie Berg',
      street: 'Lindenweg',
      houseNumber: '3',
      postalCode: '22301',
      city: 'Hamburg',
      country: 'DE',
      isBusiness: false,
      email: 'berg@example.de',
      vatId: null,
      buyerReference: null,
    },
    site: null,
    signature: null,
    cashAccounting: false,
    deductions,
    paymentTermDays: 14,
    instructions: [],
  })

  const content = { ...built, ...over }

  return documentMessage({ content, attachment: 'pdf', issuer, signature: 'Elektro Nord GmbH' })
}

describe('the message of an invoice', () => {
  it('names a plain invoice a Rechnung', () => {
    const sent = message('final_invoice')

    expect(sent.subject).toBe('Rechnung RE-2026-0042 von Elektro Nord GmbH')
    expect(sent.body).toContain('im Anhang erhalten Sie die Rechnung RE-2026-0042 vom 21.09.2026')
  })

  it('names the one that closes a row of progress invoices a Schlussrechnung', () => {
    const sent = message('final_invoice', [earlier])

    expect(sent.subject).toBe('Schlussrechnung RE-2026-0042 von Elektro Nord GmbH')
    expect(sent.body).toContain(
      'im Anhang erhalten Sie die Schlussrechnung RE-2026-0042 vom 21.09.2026',
    )
  })

  it('names a progress invoice for what it is, whatever it takes off', () => {
    const sent = message('progress_invoice', [earlier])

    expect(sent.subject).toBe('Abschlagsrechnung RE-2026-0042 von Elektro Nord GmbH')
    expect(sent.body).toContain('im Anhang erhalten Sie die Abschlagsrechnung RE-2026-0042')
  })
})

describe('the message of a reminder (#328)', () => {
  it('names it a Mahnung and states what to pay in all, the invoices with it', () => {
    const sent = message('dunning_notice', [], {
      number: 'MA-2026-0002',
      dunning: {
        levelPosition: 2,
        levelName: '1. Mahnung',
        payUntil: '2026-10-16',
        invoices: [],
        feeCents: 500,
        interestCents: 461,
        flatSumCents: 4_000,
        openCents: 119_161,
      },
    })

    // Called by its level (#1262).
    expect(sent.subject).toBe('1. Mahnung MA-2026-0002 von Elektro Nord GmbH')
    expect(sent.body).toContain('die Mahnung MA-2026-0002')
    expect(sent.body).toMatch(/über 1\.191,61\s€/)
  })
})

describe('the message of the cancellation of a reminder (#1261)', () => {
  it('names it and states no amount, which would read as a credit', () => {
    const sent = message('dunning_cancellation', [], {
      number: 'MA-2026-0003',
      dunning: {
        levelPosition: 2,
        levelName: '1. Mahnung',
        payUntil: '2026-10-16',
        invoices: [],
        feeCents: 0,
        interestCents: -480,
        flatSumCents: -4_000,
        openCents: -4_480,
      },
    })

    expect(sent.subject).toBe('Storno einer Mahnung MA-2026-0003 von Elektro Nord GmbH')
    expect(sent.body).toContain('das Storno einer Mahnung MA-2026-0003 vom 21.09.2026.')
    expect(sent.body).not.toContain('über')
  })
})

describe('the push message about leave', () => {
  it.each([
    ['2031-12-22', '2031-12-23', '22.12. bis 23.12.2031'],
    ['2031-12-27', '2032-01-04', '27.12.2031 bis 04.01.2032'],
  ])(
    'names the days from %s to %s, and both years over the turn of one',
    (firstDay, lastDay, said) => {
      expect(
        leaveRequestPush({ firstDay, lastDay, startsAtNoon: false, endsAtNoon: false }).body,
      ).toBe(said)
    },
  )
})

describe('the mail about an update of the instance (#1093)', () => {
  const facts = {
    name: 'Lea Leitung',
    version: '0.3.1',
    from: '0.3.0',
    succeeded: false,
    step: 'migration' as const,
    reason: null,
    by: 'Lea Leitung',
    startedAt: new Date('2026-11-24T02:14:00Z'),
    link: 'https://instanz.example.de',
  }

  it('says where a run stopped and what that left behind', () => {
    const text = instanceUpdatedMessage(facts)

    expect(text.subject).toBe('Die Aktualisierung von OpenGewerk auf 0.3.1 ist abgebrochen')
    expect(text.body).toContain('bei der Migration der Datenbank abgebrochen')
    expect(text.body).toContain('Die Datenbank steht auf dem Stand davor')
  })

  it('claims no state of the database for a run that went away without saying how it ended', () => {
    const text = instanceUpdatedMessage({ ...facts, reason: 'vanished' })

    expect(text.body).toContain('ohne zu sagen, wie er endete')
    expect(text.body).not.toContain('Stand davor')
  })
})
