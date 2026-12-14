import type { IsoDate, StoreId, Synced } from '@opengewerk/platform-domain'

import type { DocumentTotals } from '../rules/invoice.js'
import type { PaymentTermContent, PaymentTermContentV16 } from './document-content.js'
import type { RecurringTakenOver } from './maintenance-contract.js'
import type {
  CustomerId,
  DocumentId,
  InstallationId,
  JobId,
  MaintenanceContractId,
  SiteId,
} from './identifier.js'

/**
 * The document types of section 4.2. Estimate and quote are separate on
 * purpose: a Kostenanschlag under section 649 BGB is an estimate the business
 * does not stand behind, and exceeding it substantially obliges it to tell the
 * customer before going on, while a quote is an offer at its prices. The
 * concept cited section 650 up to v2.5, which is where the Kostenanschlag
 * stood before the reform of 2018.
 */
export const documentKinds = [
  'cost_estimate',
  'quote',
  'order_confirmation',
  'delivery_note',
  /** Regiebericht, signed by the customer on site. */
  'time_and_material_report',
  /** Abschlagsrechnung, cumulative: total progress less what was billed. */
  'progress_invoice',
  'partial_invoice',
  'final_invoice',
  /**
   * Rechnungskorrektur, a correction of part of an issued invoice and not a
   * deletion (#330). Not "Gutschrift": in the VAT act that is the bill the
   * customer writes (section 14 (2) sentence 2 UStG).
   */
  'credit_note',
  'cancellation_invoice',
  /** Dauerrechnung for maintenance contracts. */
  'recurring_invoice',
  /**
   * Mahnung (#328): asks for the open amount of overdue invoices again, and
   * for the fee, the default interest and the flat sum of section 288 (5) BGB
   * on top, which are a claim of its own without VAT (decided by Moritz on
   * 10.12.2026). Payments go to it as to an invoice.
   */
  'dunning_notice',
  /**
   * Storno einer Mahnung (#1261): takes back what a reminder asked for on top
   * of its invoices, with its booking, the way a cancellation invoice takes
   * back an invoice. Made in one step out of the reminder and nothing else.
   */
  'dunning_cancellation',
] as const

export type DocumentKind = (typeof documentKinds)[number]

/**
 * The kinds a customer signs on site: the report (#73) and the delivery note,
 * which its recipient may sign and need not (#299, Feature-Gliederung v2.40).
 * Signing fixes a document without a number, which every other kind gets only
 * by being issued (`document.issue`), so a signature on any other kind would
 * fix it past that right.
 */
export const signableKinds: readonly DocumentKind[] = ['time_and_material_report', 'delivery_note']

/**
 * Whether a document can be signed: a draft of a signable kind. A report
 * continues no chain: it is never made out of another document
 * (`successorKinds`), and a draft that names a predecessor but had its kind
 * changed to a report is a link of that chain all the same. A delivery note
 * is made out of its order confirmation and signed only as one: a draft of
 * another kind changed to a delivery note would otherwise be fixed by a
 * signature past `document.issue`. That the predecessor is an order
 * confirmation the server checks where it knows it (`signatureRefusal`), and
 * the trigger that signs holds the same.
 */
export function isSignable(document: {
  readonly kind: DocumentKind
  readonly predecessorDocumentId: string | null
}): boolean {
  if (document.kind === 'delivery_note') {
    return document.predecessorDocumentId !== null
  }

  return signableKinds.includes(document.kind) && document.predecessorDocumentId === null
}

/**
 * The kinds that are an invoice in the sense of section 14 UStG, and only
 * these have to carry its mandatory details. A quote or a delivery note is
 * business correspondence, not a claim for payment, and nobody deducts input
 * tax from one.
 *
 * The correcting kinds are in the list. A cancellation or a credit note goes
 * to the same recipient and ends up in the same books as the invoice it
 * corrects.
 */
export const invoiceKinds = [
  'progress_invoice',
  'partial_invoice',
  'final_invoice',
  'credit_note',
  'cancellation_invoice',
  'recurring_invoice',
] as const satisfies readonly DocumentKind[]

export function isInvoice(kind: DocumentKind): boolean {
  return (invoiceKinds as readonly DocumentKind[]).includes(kind)
}

/**
 * Which document may follow which, the chain of section 1.4 one link at a
 * time.
 *
 * An invoice follows whatever the work was agreed or recorded on: the quote,
 * the estimate, the order confirmation, the report. A progress invoice is
 * followed by the next one or by the final invoice, and that is how the
 * cumulative billing of section 4.2 is chained: each of them deducts what the
 * progress invoices before it in the chain billed.
 *
 * The report leads to the final invoice and to nothing else. It records work
 * that is done, and a progress invoice is for work that is still going on.
 *
 * The cancellation is not in the table. It is not written, it is made in one
 * step out of the invoice it cancels, and it has a route of its own. A kind
 * that is not in this table cannot be made from another one at all, which is
 * the point of writing it down: a chain that anything can be attached to is
 * not a chain.
 */
export const successorKinds: Readonly<Partial<Record<DocumentKind, readonly DocumentKind[]>>> = {
  quote: ['order_confirmation', 'progress_invoice', 'final_invoice'],
  cost_estimate: ['order_confirmation', 'progress_invoice', 'final_invoice'],
  order_confirmation: ['progress_invoice', 'final_invoice', 'delivery_note'],
  time_and_material_report: ['final_invoice'],
  // One delivery note to an order confirmation, as a link of the chain (#299),
  // and the invoice out of it.
  delivery_note: ['final_invoice'],
  progress_invoice: ['progress_invoice', 'final_invoice'],
}

/** The kinds that may follow a document of this kind. */
export function successorsOf(kind: DocumentKind): readonly DocumentKind[] {
  return successorKinds[kind] ?? []
}

/**
 * Whether a document that names another as its predecessor continues that
 * document's chain (#129).
 *
 * A chain does not branch. A document has at most one successor that counts,
 * and the next one is made out of the last link. Otherwise a final invoice
 * made out of the quote would bill again what a progress invoice made out of
 * the same quote had billed already, because the deductions follow a
 * document's own chain upwards and never sideways; and one quote could have
 * two order confirmations.
 *
 * What has left the chain does not count. A cancelled invoice frees its
 * predecessor for the invoice that replaces it, and a cancellation or a
 * credit note names the invoice it corrects without being a link after it, as
 * the cancellation of a reminder names its reminder (#1261). A
 * deleted draft does not count either; that is left to whoever reads the
 * rows, because a deleted record is not in front of the office at all.
 */
export function continuesChain(successor: {
  readonly kind: DocumentKind
  readonly status: DocumentStatus
}): boolean {
  return (
    successor.kind !== 'cancellation_invoice' &&
    successor.kind !== 'credit_note' &&
    successor.kind !== 'dunning_cancellation' &&
    successor.status !== 'cancelled'
  )
}

/**
 * The kinds that take off what the progress invoices before them in the chain
 * billed: the next progress invoice and the final invoice.
 *
 * Section 4.2 wants the progress invoice cumulative, the total progress less
 * what was billed so far, and section 14 (5) UStG wants the same of the final
 * invoice. Written down once, because the server gathers the deductions for
 * exactly these kinds and the screens show them for exactly these.
 */
export const deductingKinds: readonly DocumentKind[] = ['progress_invoice', 'final_invoice']

export function deducts(kind: DocumentKind): boolean {
  return deductingKinds.includes(kind)
}

/**
 * Whether a document closes a row of progress invoices (#132): a final
 * invoice with at least one of them among its deductions. Only such an
 * invoice is a "Schlussrechnung". Without a progress invoice before it, it is
 * simply a "Rechnung"; printing "Schlussrechnung" on every one made each look
 * like the end of a row of progress invoices the customer never got.
 *
 * Asked of the deductions, which an issued invoice keeps in its frozen state,
 * so that it keeps its heading however its chain goes on. A progress invoice
 * nothing came in for still counts: the invoice closes the row all the same.
 */
export function closesProgressInvoices(document: {
  readonly kind: DocumentKind
  readonly deductions: readonly unknown[]
}): boolean {
  return document.kind === 'final_invoice' && document.deductions.length > 0
}

/**
 * The invoices a cancellation can be made out of. Not the two correcting
 * kinds: a cancellation of a cancellation would bring back an invoice that is
 * in the books as cancelled, and whoever wants to bill that work again writes
 * a new invoice, which says so.
 */
export const cancellableKinds: readonly DocumentKind[] = [
  'progress_invoice',
  'partial_invoice',
  'final_invoice',
  'recurring_invoice',
]

export function isCancellable(kind: DocumentKind): boolean {
  return cancellableKinds.includes(kind)
}

/**
 * The kind of the document that cancels an issued one of this kind, or null
 * where none does. An invoice is cancelled by a cancellation invoice; a
 * reminder of the Mahnwesen by a cancellation of its own (#1261), which is no
 * invoice, names no supply and asks for no tax, and takes its number from the
 * reminders.
 */
export function cancelledBy(
  kind: DocumentKind,
): 'cancellation_invoice' | 'dunning_cancellation' | null {
  if (isCancellable(kind)) {
    return 'cancellation_invoice'
  }

  return kind === 'dunning_notice' ? 'dunning_cancellation' : null
}

/**
 * The kinds that record what was done rather than what it costs, and are
 * printed without prices and totals.
 *
 * The report of #73 is the case. It is written on site, where nobody prices
 * anything, and signed for its hours and materials; the prices come with the
 * invoice made out of it. A report printed with a column of zero euros would
 * say something nobody meant.
 *
 * And the delivery note (#299): it says what was delivered, and its recipient
 * is not always who pays. Its lines keep the prices of the order confirmation
 * they come from, unseen, for the invoice made out of it (`repricedFrom`).
 */
export const unpricedKinds: readonly DocumentKind[] = ['time_and_material_report', 'delivery_note']

export function showsPrices(kind: DocumentKind): boolean {
  return !unpricedKinds.includes(kind)
}

/**
 * Whether a successor prices its lines anew from their articles, at its own
 * date (#296): out of a report, which was written on site without prices. A
 * delivery note keeps the prices its order confirmation agreed, unshown, and
 * the invoice out of it charges those.
 */
export function repricedFrom(kind: DocumentKind): boolean {
  return kind === 'time_and_material_report'
}

/**
 * A document is a draft until it is issued. From then on it is fixed: nothing
 * is deleted, a mistake is corrected by a cancellation or a credit note. That
 * is leading decision 4, GoBD by design.
 *
 * `signed` sits between the two, for a document a customer signs on site: the
 * report of #73. From the signature on it no longer changes, because the
 * customer signed exactly this; it has no number yet, because issuing is the
 * office's step and not the technician's. The office issues it later, and
 * that is the only step left to it.
 *
 * Enforced, not merely described. The number comes out of a counter under a
 * row lock, a trigger in the database refuses every later change to an issued
 * document, and the sync rules keep the three fields that make up the issuing
 * out of a device's reach. What is left here is the vocabulary those rules
 * are written in.
 */
export const documentStatuses = ['draft', 'signed', 'issued', 'cancelled'] as const

export type DocumentStatus = (typeof documentStatuses)[number]

/**
 * Whether somebody may delete a document (#786): only a draft, never a fixed
 * or signed one, which leading decision 4 cancels instead; one's own with the
 * right to write documents, somebody else's only with `document.delete`.
 * Deleting marks it, and the change log keeps who did it and when (GoBD, Rz.
 * 59 and 110).
 */
export function mayDeleteDraft(
  document: { readonly status: DocumentStatus; readonly createdBy: string | null },
  userId: string | null,
  holds: (right: 'document.write' | 'document.delete') => boolean,
): boolean {
  if (document.status !== 'draft' || !holds('document.write')) {
    return false
  }

  return holds('document.delete') || (userId !== null && document.createdBy === userId)
}

/** Why a draft is not somebody's to delete, as the server and the screens say it. */
export const notOwnDraft =
  'Diesen Entwurf hat jemand anderes angelegt. Ihn löscht nur, wer Entwürfe anderer löschen darf.'

/**
 * Why a document can no longer be changed, in the words the office reads, or
 * null while it is a draft and can.
 *
 * One sentence for the server's refusal and for the notice on the screen, so
 * that the two never say different things. The way forward depends on the
 * kind: an invoice is in the books and is corrected by a cancellation or a
 * credit note, while a quote that went out is simply followed by a new one,
 * because nothing was booked on it.
 */
export function whyFixed(document: {
  readonly kind: DocumentKind
  readonly status: DocumentStatus
}): string | null {
  switch (document.status) {
    case 'draft':
      return null
    case 'signed':
      return (
        'Der Beleg ist unterschrieben und wird nicht mehr geändert: unterschrieben wurde genau ' +
        'dieser Stand. Soll sich etwas ändern, entsteht dafür ein neuer Beleg.'
      )
    case 'cancelled':
      // A reminder is taken back by a cancellation of its own (#1261).
      if (document.kind === 'dunning_notice') {
        return (
          'Die Mahnung ist storniert und wird nicht mehr geändert. Das Storno hebt sie auf, beide ' +
          'bleiben in den Büchern. Im Mahnwesen zählt sie nicht mehr, weder als Stufe noch für den ' +
          'Verzug.'
        )
      }

      return (
        'Der Beleg ist storniert und wird nicht mehr geändert. Die Stornorechnung hebt ihn auf, ' +
        'beide bleiben in den Büchern.'
      )
    case 'issued':
      if (document.kind === 'dunning_notice') {
        return (
          'Die Mahnung ist festgeschrieben und wird nicht mehr geändert. Zurückgenommen wird sie ' +
          'durch ein Storno.'
        )
      }

      if (document.kind === 'dunning_cancellation') {
        return (
          'Das Storno ist festgeschrieben und wird nicht mehr geändert. Es nimmt die Mahnung ' +
          'zurück, die es nennt; ist wieder eine Mahnung nötig, entsteht dafür eine neue.'
        )
      }

      if (document.kind === 'cancellation_invoice') {
        return (
          'Die Stornorechnung ist festgeschrieben und wird nicht mehr geändert. Soll die Leistung ' +
          'wieder berechnet werden, entsteht dafür eine neue Rechnung.'
        )
      }

      // A Rechnungskorrektur (#330) belongs to the invoice it corrects.
      if (document.kind === 'credit_note') {
        return (
          'Die Rechnungskorrektur ist festgeschrieben und wird nicht mehr geändert. Sie gehört zur ' +
          'Rechnung, die sie korrigiert, und ist kein Glied der Belegkette: Die Kette geht hinter ' +
          'der Rechnung weiter.'
        )
      }

      return isInvoice(document.kind)
        ? 'Die Rechnung ist festgeschrieben und wird nicht mehr geändert. Korrigiert wird sie ' +
            'durch eine Stornorechnung oder eine Rechnungskorrektur.'
        : 'Der Beleg ist festgeschrieben und wird nicht mehr geändert: so, wie er ' +
            'festgeschrieben wurde, liegt er beim Kunden. Soll sich etwas ändern, entsteht dafür ein ' +
            'neuer Beleg.'
  }
}

/**
 * How a document is taxed. Three cases, and two of them show no tax at all.
 *
 * It is stored on the document rather than worked out on reading, and that is
 * the same decision as the one behind a stored line total. The treatment
 * follows from the customer and from what the business claims for itself, and
 * both of those change. An invoice that was issued under section 19 has to go
 * on saying so after the business grows out of it; asking the customer record
 * today would rewrite last year's invoice.
 *
 * `standard` is the default. Both others have to be chosen, because both are
 * a statement about the law that somebody is answerable for.
 */
export const taxTreatments = [
  /** VAT is shown on the document. */
  'standard',
  /** Small business under section 19 UStG, no VAT. */
  'small_business',
  /** Construction work under section 13b UStG, the recipient owes the tax. */
  'reverse_charge',
] as const

export type TaxTreatment = (typeof taxTreatments)[number]

/**
 * The sentence a document has to carry when it shows no tax.
 *
 * German, because it is printed and read by a person, and required by law in
 * both cases: section 14a (5) UStG for the reverse charge, and for the small
 * business section 34a sentence 1 number 5 UStDV, which since 2025 asks for a
 * note that the exemption for small businesses applies. The sentence uses the
 * words of that provision; the one before it said no VAT was charged under
 * section 19, which named the paragraph but not the exemption it now is.
 *
 * Plainer words would do as well. Section 14.7a (1) sentence 4 of the VAT
 * application decree, added by the letter of the finance ministry of
 * 18.03.2025, accepts a colloquial note such as "steuerfreier
 * Kleinunternehmer" as long as it names the exemption unambiguously, and (2)
 * sentence 2 asks for the note on a small amount invoice too. Keeping to the
 * wording of the provision is the careful choice, not the only one; checked
 * on 26.09.2026 in issue #31.
 *
 * Not in a rule package, although they are legal wordings. The packages hold
 * numbers with a unit and a period of validity, and `RuleRecord.value` is a
 * number; a sentence has no unit and nothing to add up. Should a wording ever
 * need a validity period of its own, the engine needs a text valued record
 * first, and that is a larger change than a text belongs in.
 */
export const taxNotes: Readonly<Record<TaxTreatment, string | null>> = {
  standard: null,
  small_business:
    'Für diese Leistungen gilt die Steuerbefreiung für Kleinunternehmer nach § 19 UStG.',
  reverse_charge: 'Steuerschuldnerschaft des Leistungsempfängers gemäß § 13b UStG.',
}

/**
 * The sentence an invoice to a private person has to carry, section 14 (4)
 * number 9 UStG: whoever receives work on a building for themselves must keep
 * the invoice for two years, and has to be told so on it.
 *
 * Written as a general statement rather than addressed to "you, the private
 * customer". The administration accepts a general note, and a trade business
 * cannot know whether a customer it recorded as private uses the work for a
 * business after all; a sentence that holds in both cases is right in both.
 * The same reasoning as for `taxNotes` keeps it here and not in a package.
 */
export const retentionNote =
  'Wer diese Leistung als Privatperson bezieht, ist gesetzlich verpflichtet, die Rechnung ' +
  'zwei Jahre lang aufzubewahren (§ 14b Abs. 1 Satz 5 UStG).'

/**
 * The sentence an invoice to a consumer carries so that the customer falls
 * into default 30 days after the due day and the receipt of the invoice even
 * without a reminder: towards a consumer only where the invoice points it out
 * in particular (section 286 (3) sentence 1 BGB). Decided by Moritz on
 * 07.12.2026 (#328). Kept as it is: a reminder reads whether an invoice
 * carried it by this very sentence.
 */
export const consumerDefaultNote =
  'Zahlen Sie als Verbraucher nicht, kommen Sie spätestens 30 Tage nach Fälligkeit und Zugang ' +
  'dieser Rechnung in Verzug, auch ohne Mahnung (§ 286 Abs. 3 BGB).'

/** The kinds of invoice that ask a customer for money, and so may make him late (#328). */
export const claimingInvoiceKinds = [
  'progress_invoice',
  'partial_invoice',
  'final_invoice',
  'recurring_invoice',
] as const satisfies readonly DocumentKind[]

/**
 * The statement an invoice carries from 2028 when the business calculates its
 * VAT on the amounts it received, section 14 (4) sentence 1 number 6a UStG.
 * The words are the ones the law puts in quotation marks. The customer needs
 * them: from the same day, the input tax on such an invoice may only be
 * deducted once it has been paid.
 *
 * From when it is required hangs on a date and lives in the rule package
 * `invoice`; the wording lives here, for the reason given at `taxNotes`.
 */
export const cashAccountingNote = 'Versteuerung nach vereinnahmten Entgelten.'

/**
 * What the customer declares for the zero rate of section 12 (3) UStG. The
 * business has to show that its conditions are met, and section 12.18 (6)
 * UStAE (BMF, 27.02.2023) lets a declaration of the customer do: that they run
 * the plant, and that either the building qualifies or the plant has at most
 * 30 kW (peak) in the Marktstammdatenregister. It may be part of the contract,
 * so a quote or an order confirmation with a line at the zero rate carries it,
 * and the customer gives it with the contract (#1025). The same sentence holds
 * for a storage, an essential component or a spare part delivered later, which
 * the administration counts the same way.
 *
 * The building is said in the words of section 12 (3) number 1 UStG, because
 * "a qualifying building" tells a customer nothing. The same reasoning as for
 * `taxNotes` keeps the wording here and not in a package.
 */
const zeroRatePlant =
  'und dass ' +
  'sie sich entweder auf oder in der Nähe einer Wohnung oder eines öffentlichen oder anderen ' +
  'Gebäudes befindet, das für dem Gemeinwohl dienende Tätigkeiten genutzt wird, oder ihre ' +
  'installierte Bruttoleistung laut Marktstammdatenregister nicht mehr als 30 kW (peak) beträgt ' +
  'oder betragen wird (§ 12 Abs. 3 UStG).'

const zeroRateDeclared = `dass er Betreiber der Photovoltaikanlage ist, zu der die Positionen mit 0 % gehören, ${zeroRatePlant}`

export const zeroRateDeclarations: Readonly<Partial<Record<DocumentKind, string>>> = {
  quote: `Mit der Annahme dieses Angebots erklärt der Kunde, ${zeroRateDeclared}`,
  order_confirmation: `Mit seinem Auftrag erklärt der Kunde, ${zeroRateDeclared}`,
}

/**
 * The declaration on a report (#1046), for a job taken without a quote or an
 * order confirmation, such as an inverter or a storage replaced on a call:
 * the customer gives it with the signature on site. The report shows no rates,
 * which the office sets with the invoice, so it speaks of the lines that end
 * up at the zero rate.
 */
export const reportZeroRateDeclaration = `Mit seiner Unterschrift erklärt der Kunde, dass er Betreiber der Photovoltaikanlage ist, zu der die Positionen dieses Berichts gehören, die zum Nullsteuersatz abgerechnet werden, ${zeroRatePlant}`

/**
 * Whether a report carries the declaration (#1046): one of a job on a PV
 * system or a storage. The kind of the installation stands for the plant, as
 * nobody on site picks a rate. The tax treatment does not count: a report
 * written on a device has none until the server proposes one on its arrival,
 * and a device and the server have to agree on the page the customer signs
 * (the review). Under section 19 or a reverse charge no line ends up at the
 * zero rate, and the sentence speaks of those lines alone. Every other kind
 * takes it with the contract, see `zeroRateDeclarations`.
 */
export function reportZeroRateDeclarationOf(
  kind: DocumentKind,
  installationKind: string | null,
): string | null {
  return kind === 'time_and_material_report' &&
    (installationKind === 'pv_system' || installationKind === 'battery')
    ? reportZeroRateDeclaration
    : null
}

export interface Document extends Synced {
  readonly id: DocumentId
  readonly customerId: CustomerId
  readonly jobId: JobId | null
  readonly siteId: SiteId | null
  readonly installationId: InstallationId | null
  /**
   * The document this one follows in the chain: quote, order confirmation,
   * delivery note, invoice. Lets the quantity comparison walk the chain
   * instead of guessing from dates.
   */
  readonly predecessorDocumentId: DocumentId | null
  readonly kind: DocumentKind
  readonly status: DocumentStatus
  /** Null while the document is a draft, assigned when it is issued. */
  readonly number: string | null
  readonly documentDate: IsoDate
  /**
   * When the work was done, section 14 (4) number 6 UStG. Not the document
   * date: an invoice written on the first of the month is usually for work in
   * the month before, and a tax audit reads the two as different statements.
   *
   * A period rather than a day, because work on a building takes weeks.
   * `serviceUntil` stays empty for a single day. Both are empty until somebody
   * enters them, and an invoice that needs them cannot be issued without them.
   */
  readonly serviceFrom: IsoDate | null
  readonly serviceUntil: IsoDate | null
  /**
   * The day of the supply apart from the period (#1037): on a recurring
   * invoice of a contract whose flat price pays for its maintenances, the day
   * of the maintenance the period pays for, and on its cancellation the same.
   * Its rate is that day's. Written by the server alone; null for every other
   * document.
   */
  readonly supplyOn: IsoDate | null
  /**
   * What a recurring invoice took from its contract and its customer (#1037),
   * so that its draft hears of a change there and not of one made in it.
   * Written by the server alone; null for every other document and for a
   * recurring invoice laid out before the field.
   */
  readonly takenOver: RecurringTakenOver | null
  /**
   * The maintenance contract a recurring invoice bills a period of (#295),
   * written by the server when the deadline makes it; one per contract and
   * start of a period. Null for every other document.
   */
  readonly maintenanceContractId: MaintenanceContractId | null
  /**
   * The recurring invoice whose period after the end of its contract an
   * invoice bills again (#1239), once a Rechnungskorrektur took it back and the
   * end moved later. Written by the server alone; null for every other
   * document.
   */
  readonly rebilledInvoiceId: DocumentId | null
  /**
   * Whether the server keeps the line of the emergency surcharge in step with
   * the call of the job (#1097): set on the invoice out of a report and on a
   * collective invoice, taken away once the line or a surcharge on the draft
   * is the office's. Written by the server alone.
   */
  readonly followsCall: boolean
  /** When it was fixed. Null while it is a draft. */
  readonly issuedAt: Date | null
  /**
   * The account that fixed it, set by the server with `issuedAt` (#249). Null
   * while it is a draft, and for a document fixed before anybody kept it.
   */
  readonly issuedBy: string | null
  /**
   * The totals it froze when it was issued (#1035), the ones of its snapshot,
   * which the database copies here so that a device shows them too. Null for
   * a draft and a signed report, whose totals are worked out from the lines.
   */
  readonly issuedTotals: DocumentTotals | null
  /**
   * The payment term it froze when it was issued (#329), with its cash
   * discount, copied here by the database like the totals. One frozen before
   * version 17 has no list of discounts. Null for a draft and for a kind that
   * states no term.
   */
  readonly issuedPaymentTerm: PaymentTermContent | PaymentTermContentV16 | null
  /**
   * The account that made it (#786), set by the server, never by a device.
   * Null for a document made before anybody kept it and not found in the
   * change log either.
   */
  readonly createdBy: string | null
  /**
   * Where the material of a report comes from (#298): a store or a vehicle,
   * chosen for each report. When the customer signs, every line of an article
   * the store can keep is booked out of it, once. Null on any other document
   * and on a report that takes nothing out of a store.
   */
  readonly storeId: StoreId | null
  readonly subject: string | null
  /**
   * The paragraph above the lines and the one below them. Free text, usually
   * taken from a text snippet and adapted: "Vielen Dank für Ihre Anfrage" and
   * "Wir freuen uns auf Ihren Auftrag". Printed as written, line breaks kept.
   */
  readonly introText: string | null
  readonly closingText: string | null
  /**
   * How this document is taxed, decided when it is written and frozen when it
   * is issued. `treatmentFor` works out what it should be from the customer
   * and the tenant's own parameters; this column is where that answer is kept.
   */
  readonly taxTreatment: TaxTreatment
  /**
   * The payment term of this one document, in days, when it differs from the
   * business's setting. Null means the setting applies, as it stood on the
   * document's date, and that is the common case: a column that copied the
   * setting into every document would make a change to it apply to none of
   * the drafts already written.
   *
   * Only kinds that state a term use it, see `statesPaymentTerm`. The
   * documents made out of this one carry it along, because a term the
   * customer agreed on in the quote is the term of the invoice as well.
   */
  readonly paymentTermDays: number | null
  /**
   * The cash discount of this one document (#329), in hundredths of a
   * percent and days: both null for its customer's, both zero for none
   * although the customer has one. See `cashDiscountOf`.
   */
  readonly cashDiscountHundredths: number | null
  readonly cashDiscountDays: number | null
  /**
   * The fields the business gives its reports (#78), filled in on site: the
   * version of the business's definition the report was started with, and
   * the values as JSON text, read with `readFormValues`. Both null on every
   * other kind and on a report started while the business had no fields.
   */
  readonly fieldsVersion: number | null
  readonly fieldValues: string | null
}

/**
 * What is wrong with a service period, as a sentence, or null when nothing is.
 *
 * The rule the check `documents_service_period` holds in the database: a last
 * day needs a first, and does not come before it. One function for the form,
 * which asks before anything is queued, and for the sync, which judges the
 * document as it would stand afterwards. Empty means not entered, the way a
 * date field hands over nothing; a day is compared by its first ten
 * characters, so a timestamp and a date for the same day are the same day.
 */
export function servicePeriodProblem(from: unknown, until: unknown): string | null {
  const first = asDay(from)
  const last = asDay(until)

  if (last === null) {
    return null
  }

  if (first === null) {
    return 'Ein letzter Tag der Leistung braucht einen ersten.'
  }

  return last < first ? 'Der letzte Tag der Leistung liegt vor dem ersten.' : null
}

function asDay(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value.slice(0, 10) : null
}

/**
 * The most characters the texts of a document hold: the subject a line, the
 * texts before and after the lines a letter each. The check
 * `documents_texts_fit` holds the same, for the same reason as `lineLimits`.
 */
export const documentTextLimits = {
  subject: 500,
  introText: 30_000,
  closingText: 30_000,
} as const

const documentTextNames: Readonly<Record<keyof typeof documentTextLimits, string>> = {
  subject: 'Der Betreff',
  introText: 'Der Text vor den Positionen',
  closingText: 'Der Text nach den Positionen',
}

/** What is wrong with a text of a document, or null; a text left out is nothing wrong. */
export function documentTextProblem(
  field: keyof typeof documentTextLimits,
  value: unknown,
): string | null {
  if (typeof value !== 'string' || [...value].length <= documentTextLimits[field]) {
    return null
  }

  return `${documentTextNames[field]} hat höchstens ${documentTextLimits[field].toLocaleString('de-DE')} Zeichen.`
}
