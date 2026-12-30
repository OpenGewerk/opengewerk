import {
  type DocumentContent,
  documentContent,
  type IsoDate,
  type IssuerContent,
  type LineContent,
  lineNetCents,
  shippedRules,
  type TaxTreatment,
} from '@opengewerk/domain'

/**
 * The document the settings show a letter paper on before it is used (#1411):
 * an invoice with the real letterhead of the business and everything else
 * made up. It exists nowhere but in the PDF of the preview, takes no number
 * and is never kept. Its tax is treated as on a real one to such a customer,
 * so that a small business sees no VAT it may not charge.
 *
 * It has enough lines for a second page whatever room the letter paper leaves
 * at the top, because how the following pages look is half the question. And
 * it calls itself a sample in its number and in its subject, so that nobody
 * takes a printed one for an invoice.
 */
export function sampleDocument(
  issuer: IssuerContent,
  on: IsoDate,
  taxTreatment: TaxTreatment,
): DocumentContent {
  return documentContent(shippedRules, {
    document: {
      kind: 'final_invoice',
      number: 'MUSTER',
      documentDate: on,
      serviceFrom: on,
      serviceUntil: on,
      subject: 'Musterbeleg zur Vorschau des Briefpapiers, keine echte Rechnung',
      introText: 'So stehen neue Belege auf dem Briefpapier. Kunde und Positionen sind erfunden.',
      closingText: null,
      taxTreatment,
    },
    lines: Array.from({ length: lineCount }, (_, index) => sampleLine(index)),
    issuer,
    recipient: {
      name: 'Familie Mustermann',
      street: 'Musterstraße',
      houseNumber: '1',
      postalCode: '12345',
      city: 'Musterstadt',
      country: 'DE',
      isBusiness: false,
      email: null,
      vatId: null,
      buyerReference: null,
    },
    site: null,
    signature: null,
    cashAccounting: false,
    deductions: [],
    paymentTermDays: 14,
    instructions: [],
    jobNumber: null,
    delivers: null,
  })
}

/** Some forty lines: a first page holds about seventeen of them. */
const lineCount = 40

const work = [
  { designation: 'Steckdose setzen', unit: 'piece', quantityMilli: 4000, unitPriceCents: 3850 },
  { designation: 'Leitung verlegen', unit: 'metre', quantityMilli: 25_000, unitPriceCents: 420 },
  { designation: 'Montage und Prüfung', unit: 'hour', quantityMilli: 1500, unitPriceCents: 6800 },
  { designation: 'Leuchte anschließen', unit: 'piece', quantityMilli: 2000, unitPriceCents: 2950 },
] as const

function sampleLine(index: number): LineContent {
  const { designation, unit, quantityMilli, unitPriceCents } = work[index % work.length] ?? work[0]

  return {
    kind: 'item',
    position: index + 1,
    designation: `${designation}, Raum ${String(Math.floor(index / work.length) + 1)}`,
    description: null,
    quantityMilli,
    unit,
    unitPriceCents,
    priceBase: 1,
    vatRate: 'standard',
    netCents: lineNetCents({ quantityMilli, unitPriceCents, priceBase: 1 }),
    durability: null,
  }
}
