import type { BilledAmount, DocumentTotals } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import type { Address } from './address.js'
import type { DocumentKind, TaxTreatment } from './document.js'
import type { LineKind, LineUnit, PriceBase } from './document-line.js'
import type { FileId, IsoDate, TenantId } from '@opengewerk/platform-domain'
import type { DocumentId, DocumentSnapshotId } from './identifier.js'
import type { InstructionTemplate, WithdrawalVariant } from './instruction.js'
import type { LetterPaperLayout } from './letterhead.js'
import type { TransferContent } from './transfer.js'

/**
 * Everything a document says, in one record, as it stood when it was issued.
 *
 * The reason it exists is time. A document draws on five places: its own head,
 * its lines, the customer, the site and the business's letterhead, and four of
 * those keep changing after the invoice has gone out. A customer moves, the
 * business changes its bank, a site is renamed. Asked again a year later, those
 * places describe a document nobody ever sent. So the moment a document is
 * issued, what it says is written down once, here, and nothing afterwards
 * reads the five places again for it.
 *
 * It is also what the check of the mandatory details looks at, and that order
 * is the point: the details are checked on exactly the record that gets
 * printed, not on a query that might have been assembled a little differently.
 *
 * Plain data and nothing else, so it can be stored as it is and read back by
 * a later version. `version` says which shape a stored record has, and
 * `currentContent` brings an older one up to the present shape before anybody
 * prints it, so the template only ever knows one.
 *
 * Version 2 added the titles among the lines and the two texts around them,
 * version 3 the signature, version 4 the progress invoices a document deducts
 * and the amount it bills after them, version 5 the invoice a cancellation
 * cancels, version 6 what an e-invoice needs to know about the recipient,
 * version 7 the payment term, version 8 the instructions that went with it,
 * version 9 the number of the job it belongs to, version 10 what came in on
 * the progress invoices it takes off, version 11 the fields a business gives
 * its reports, version 12 the graphic an instruction is printed as, version 13
 * how many units the price of a line is for, version 14 the order confirmation
 * a delivery note delivers, version 15 the guarantee of durability of a line,
 * version 16 the day of the supply apart from the period (#1037), version 17
 * the cash discount of the payment term (#329), version 18 the cash discount
 * granted on a progress invoice that a final invoice takes off (#1226),
 * version 19 a reminder of the Mahnwesen with what it asks for (#328), version
 * 20 the letter paper it is printed on (#1411), version 21 what to state when
 * the money is transferred (#1466).
 */
export const documentContentVersion = 21

export interface LogoContent {
  readonly fileId: FileId
  readonly sha256: string
  readonly mediaType: string
}

/**
 * The letter paper a document is printed on (#1411): the picture behind its
 * pages by its hash, and how the document is laid out on it. Frozen with the
 * document, so that one printed for the first time a year later still comes
 * out on the paper of its day.
 */
export interface LetterPaperContent {
  readonly fileId: FileId
  readonly sha256: string
  readonly mediaType: string
  readonly layout: LetterPaperLayout
}

/** The business a document comes from, out of its letterhead. */
export interface IssuerContent extends Address {
  readonly name: string
  readonly phone: string | null
  readonly email: string | null
  readonly website: string | null
  readonly taxNumber: string | null
  readonly vatId: string | null
  readonly iban: string | null
  readonly bic: string | null
  readonly bankName: string | null
  readonly registerCourt: string | null
  readonly registerNumber: string | null
  readonly managingDirectors: string | null
  readonly logo: LogoContent | null
  /** Null for a business without an active letter paper, and in every record before version 20. */
  readonly paper: LetterPaperContent | null
}

/** The business as every version before 20 froze it, without a letter paper. */
export type IssuerContentV19 = Omit<IssuerContent, 'paper'>

/** Who a document is addressed to. */
export interface RecipientContent extends Address {
  readonly name: string
  /**
   * A business for VAT purposes. Carried along because it decides one of the
   * printed sentences, and on reading a year later it has to be the answer of
   * the day the invoice was written. It also decides whether the invoice goes
   * out as an e-invoice, see `formatFor`.
   */
  readonly isBusiness: boolean
  /**
   * The three things an e-invoice says about its recipient that the paper
   * does not: where it is sent electronically, the VAT identification number
   * a reverse charge names, and the reference the buyer wants to find it by,
   * for a public authority its Leitweg-ID. Frozen with the rest, so that the
   * e-invoice made a year later is the one that could have gone out that day.
   * Null in every record written before version 6.
   */
  readonly email: string | null
  readonly vatId: string | null
  readonly buyerReference: string | null
}

/** The building the work was done on, when the document names one. */
export interface SiteContent extends Address {
  readonly designation: string
}

export interface LineContent {
  readonly kind: LineKind
  readonly position: number
  readonly designation: string
  readonly description: string | null
  readonly quantityMilli: number
  readonly unit: LineUnit
  /** The price of `priceBase` units. */
  readonly unitPriceCents: number
  /** One on every line of a document issued before version 13. */
  readonly priceBase: PriceBase
  readonly vatRate: VatRate
  readonly netCents: number
  /**
   * The guarantee of durability of the article the line came from (#433), as
   * it stood when the document was issued, on a document that carries the
   * notice on the legal guarantee; otherwise null. Its label is printed after
   * the document, one per good.
   */
  readonly durability: DurabilityContent | null
}

/** A guarantee of durability as its label prints it (#433). */
export interface DurabilityContent {
  readonly halfYears: number
  readonly producer: string
  readonly model: string
}

/** A line as every version before 15 wrote it, without a guarantee of durability. */
export type LineContentV14 = Omit<LineContent, 'durability'>

/**
 * The signature on a document, as far as it is printed: who, when, and the
 * picture. The device information stays with the signature itself and is not
 * printed; it answers a question somebody asks later, not one the customer
 * has.
 */
export interface SignatureContent {
  readonly signerName: string
  /** The moment, as an ISO string, the way JSON keeps it. */
  readonly signedAt: string
  readonly path: string
}

/**
 * A progress invoice an invoice takes off, as it was printed: its number and
 * date, so the customer can find it, and what it billed, net and tax per rate.
 *
 * The figures are copied out of that invoice's own snapshot and never worked
 * out again. That is what section 14 (5) UStG asks for, and it is what makes
 * the chain add up: see `billedAfter`.
 */
export interface DeductionContent {
  readonly number: string
  readonly documentDate: IsoDate
  readonly taxTreatment: TaxTreatment
  /** What the progress invoice billed, less what its Rechnungskorrekturen took back (#330). */
  readonly billed: BilledAmount
  /**
   * What came in on the progress invoice by the time the final invoice was
   * issued, split into net and tax like the invoice (#189), and taken off in
   * place of `billed`. Null on a progress invoice, which takes off what the
   * ones before it billed, and on every final invoice issued before version 10.
   */
  readonly received: BilledAmount | null
  /** The day the last payment came in; null when nothing did, or `received` is null. */
  readonly receivedOn: IsoDate | null
  /**
   * The cash discount granted on the progress invoice (#1226), split like it,
   * which the final invoice takes off beside what came in: the customer
   * does not pay it after all (decided by Moritz on 10.12.2026). Null where
   * none was granted, and on every document issued before version 18.
   */
  readonly discounted: BilledAmount | null
}

/** A deduction as versions 10 to 17 froze it: no cash discount granted yet. */
export type DeductionContentV17 = Omit<DeductionContent, 'discounted'>

/** A deduction as versions 4 to 9 froze it: what was billed, and nothing of what came in. */
export type DeductionContentV9 = Omit<DeductionContentV17, 'received' | 'receivedOn'>

/**
 * The invoice a cancellation cancels, as far as the cancellation names it:
 * what it was, its number and its date. Printed at the top of the
 * cancellation, because a cancellation that does not say which invoice it
 * takes back takes back nothing a reader can find.
 */
export interface CorrectionContent {
  readonly kind: DocumentKind
  readonly number: string
  readonly documentDate: IsoDate
}

/**
 * The order confirmation a delivery note delivers, as the delivery note names
 * it: its number and its date (#299). Printed at the top, because the person
 * who receives the goods checks them against what was ordered.
 */
export interface DeliveredContent {
  readonly number: string
  readonly documentDate: IsoDate
}

/**
 * The payment term a document states, as it was printed.
 *
 * The days are the ones that applied: the document's own, or else the
 * business's setting on the document's date. An invoice adds the day payment
 * is due, counted from its date, and that day is what an e-invoice carries and
 * what the dunning of phase 3 will read; worked out again later, it would move
 * with every correction to the setting.
 */
export interface PaymentTermContent {
  /** Days after the document date. Zero is payable at once. */
  readonly days: number
  /**
   * The day the amount is due, on a document that asks for payment. Null on a
   * quote, an estimate or an order confirmation, which state the term of an
   * invoice that has no date yet.
   */
  readonly dueOn: IsoDate | null
  /**
   * The cash discounts the document offers (#329), at most one for now; empty
   * when it offers none. Kept with the document like the due day, so that the
   * payment that comes in is judged by what the customer read.
   */
  readonly cashDiscounts: readonly CashDiscountContent[]
}

/**
 * A cash discount as a document printed it (#329). On an invoice with the
 * last day it may be taken, the amount it takes off what the invoice asks
 * for, and what is left to pay then; on a quote, an estimate or an order
 * confirmation only rate and days, since the invoice they speak of has no
 * date and no amount yet.
 */
export interface CashDiscountContent {
  /** Hundredths of a percent: 200 is two per cent. */
  readonly hundredths: number
  /** Days after the document date. */
  readonly days: number
  /** Document date plus the days, on an invoice. */
  readonly until: IsoDate | null
  /** What the discount takes off the amount the invoice asks for. */
  readonly amountCents: number | null
  /** What the customer pays when taking it. */
  readonly payableCents: number | null
}

/** A payment term as version 16 and earlier froze it: without a cash discount. */
export type PaymentTermContentV16 = Omit<PaymentTermContent, 'cashDiscounts'>

/**
 * The shipped model an instruction follows, as far as a record of what went
 * out has to say: which one, which version of the law, and whether the
 * business changed its words. Whether a document carried the model or
 * something that only looks like it is a question somebody asks when a
 * customer withdraws a year later.
 */
export interface InstructionModelContent {
  readonly template: InstructionTemplate
  /** The version in force on the date of the document. */
  readonly validFrom: IsoDate
  readonly source: string
  /** The business had changed the words; the model's safe harbour does not cover them. */
  readonly changed: boolean
}

/**
 * An instruction as it went out with a document, in the words the customer
 * got, every placeholder filled in.
 *
 * The words are kept whole and not as a reference to the instruction or to
 * the package. Both change: the business edits its instructions, and the law
 * edits the model. What the customer was told is what the customer was told,
 * and the customer portal of phase 5 shows it from here.
 */
export interface InstructionContent {
  readonly title: string
  /** The words as printed, in the markup `instructionBlocks` reads. */
  readonly text: string
  /**
   * Printed in the document's PDF after the document, and so in its mail as
   * well; otherwise a sheet of its own, printed when it is needed.
   */
  readonly withDocument: boolean
  /** The shipped model it is or was changed from, or null for one the business wrote. */
  readonly model: InstructionModelContent | null
  /** The kind of contract its words were filled in for. */
  readonly variant: WithdrawalVariant
  /**
   * The shipped graphic printed instead of the words, by the name its file
   * ships under, or null for an instruction printed as text. Only the
   * harmonised notice on the legal guarantee has one (#431): the law
   * prescribes the page itself, and the words are its description. Kept as
   * a name and not as the file, because the file never changes under its
   * name; a new version of the notice ships under a new one.
   */
  readonly graphic: string | null
}

export interface DocumentContent {
  readonly version: typeof documentContentVersion
  readonly kind: DocumentKind
  /** Null only for a draft that is being looked at before it is issued. */
  readonly number: string | null
  readonly documentDate: IsoDate
  readonly serviceFrom: IsoDate | null
  readonly serviceUntil: IsoDate | null
  readonly subject: string | null
  /** The paragraph above the lines. */
  readonly introText: string | null
  /** The paragraph at the end, after the totals and the notes. */
  readonly closingText: string | null
  readonly taxTreatment: TaxTreatment
  readonly issuer: IssuerContent
  readonly recipient: RecipientContent
  readonly site: SiteContent | null
  /** In the order they are printed, which is the order of their position. */
  readonly lines: readonly LineContent[]
  /**
   * Stored with the rest rather than worked out again when the document is
   * read. They follow from the lines and the rules of the document date, and
   * they are the figures the customer saw; a correction to a rule package
   * later must not change a document that has already gone out.
   */
  readonly totals: DocumentTotals
  /** The sentences under the totals, each one required by some paragraph. */
  readonly notes: readonly string[]
  /** Null for every document nobody signed, which is nearly all of them. */
  readonly signature: SignatureContent | null
  /**
   * The earlier progress invoices of the chain that this one takes off, oldest
   * first. Empty for every document that deducts nothing.
   */
  readonly deductions: readonly DeductionContent[]
  /**
   * What this document asks to be paid: the totals less the deductions. The
   * same figures as the totals whenever nothing is deducted.
   */
  readonly billed: BilledAmount
  /**
   * The invoice this one cancels or corrects. Null for everything but a
   * cancellation and a Rechnungskorrektur (#330).
   */
  readonly corrects: CorrectionContent | null
  /**
   * When the customer has to pay. Null for every kind that states no term, see
   * `statesPaymentTerm`, and for an invoice that asks for nothing because the
   * progress invoices before it billed all of it.
   */
  readonly paymentTerm: PaymentTermContent | null
  /**
   * The instructions that went with the document, in the order they are
   * printed. Empty for every document that carried none, and for every
   * document issued before version 8.
   */
  readonly instructions: readonly InstructionContent[]
  /**
   * The number of the job the document belongs to (#145), the one the
   * customer names on the phone. Null for a document without a job, for one
   * whose job was created before jobs had numbers, and for every document
   * issued before version 9.
   */
  readonly jobNumber: string | null
  /**
   * The fields the business gives its reports (#78), as the customer read and
   * signed them: the label and the value as text, the empty ones left out.
   * Empty for every other kind, for a report without fields and for every
   * document issued before version 11.
   */
  readonly reportFields: readonly ReportFieldContent[]
  /**
   * The order confirmation a delivery note was made out of (#299). Null for
   * every other kind, and for every document issued before version 14.
   */
  readonly delivers: DeliveredContent | null
  /**
   * The day of the supply, where it is not the end of the period of service
   * (#1037): on a recurring invoice of a contract whose flat price pays for
   * its maintenances, the day of the maintenance the period pays for. Its
   * rate is that day's, and the document names it beside the period. Null
   * for every other document, and for every document issued before
   * version 16.
   */
  readonly supplyOn: IsoDate | null
  /**
   * What a reminder (#328) asks for: its level and term, the invoices with
   * their default interest, the fee and the flat sum. Null for every other
   * kind and for every document issued before version 19.
   */
  readonly dunning: DunningContent | null
  /**
   * What to state when the money is transferred (#1466). Null for a document
   * that asks for none, for a draft and for every document issued before
   * version 21, whose paper said nothing about it.
   */
  readonly transfer: TransferContent | null
}

/** One invoice a reminder asks for, with what its default costs (#328). */
export interface DunnedInvoiceContent {
  readonly number: string
  readonly documentDate: IsoDate
  readonly dueOn: IsoDate
  /** What is open of it on the day of the reminder. */
  readonly openCents: number
  /** The day its default began, null while it is not in default. */
  readonly defaultSince: IsoDate | null
  /** The reminder or the 30 days that began it, as the reminder says it. */
  readonly defaultBy: string | null
  readonly interestDays: number
  /** Base rate plus premium of the last part, in basis points. */
  readonly basisPoints: number
  readonly interestCents: number
  /** The flat sum of section 288 (5) BGB asked for on it, once per claim. */
  readonly flatSumCents: number
}

/** A reminder of the Mahnwesen (#328), as it went out. */
export interface DunningContent {
  readonly levelPosition: number
  readonly levelName: string
  /** The new day by which to pay. */
  readonly payUntil: IsoDate
  readonly invoices: readonly DunnedInvoiceContent[]
  readonly feeCents: number
  readonly interestCents: number
  /** The flat sum of section 288 (5) BGB, towards a business once per claim. */
  readonly flatSumCents: number
  /** What the invoices still ask for and what the reminder asks for on top. */
  readonly openCents: number
}

/** One field of a report as it is printed: "Anfahrt", "25 km". */
export interface ReportFieldContent {
  readonly label: string
  readonly text: string
}

/** The twentieth shape, from #1411: the letter paper, and nothing about the transfer yet. */
export interface DocumentContentV20 extends Omit<DocumentContent, 'version' | 'transfer'> {
  readonly version: 20
}

/** The nineteenth shape, from #328: reminders of the Mahnwesen, and no letter paper yet. */
export interface DocumentContentV19 extends Omit<DocumentContentV20, 'version' | 'issuer'> {
  readonly version: 19
  readonly issuer: IssuerContentV19
}

/** The eighteenth shape, from #1226: no reminders of the Mahnwesen yet. */
export interface DocumentContentV18 extends Omit<DocumentContentV19, 'version' | 'dunning'> {
  readonly version: 18
}

/** The seventeenth shape, from #329: the cash discount of the payment term, none granted on a deduction yet. */
export interface DocumentContentV17 extends Omit<DocumentContentV18, 'version' | 'deductions'> {
  readonly version: 17
  readonly deductions: readonly DeductionContentV17[]
}

/** The sixteenth shape, from #1037: the day of the supply, and no cash discount yet. */
export interface DocumentContentV16 extends Omit<DocumentContentV17, 'version' | 'paymentTerm'> {
  readonly version: 16
  readonly paymentTerm: PaymentTermContentV16 | null
}

/** The fifteenth shape: every line may carry a guarantee of durability, and no day of the supply apart from the period yet. */
export interface DocumentContentV15 extends Omit<DocumentContentV16, 'version' | 'supplyOn'> {
  readonly version: 15
}

/** The fourteenth shape, from #299: a delivery note names its confirmation, and no line a guarantee of durability yet. */
export interface DocumentContentV14 extends Omit<DocumentContentV15, 'version' | 'lines'> {
  readonly version: 14
  readonly lines: readonly LineContentV14[]
}

/** The thirteenth shape, from #456: the price unit, and no delivery note naming its confirmation yet. */
export interface DocumentContentV13 extends Omit<DocumentContentV14, 'version' | 'delivers'> {
  readonly version: 13
}

/** The twelfth shape, from #431: the graphic of an instruction, and every price for one unit. */
export interface DocumentContentV12 extends Omit<DocumentContentV13, 'version' | 'lines'> {
  readonly version: 12
  readonly lines: readonly Omit<LineContentV14, 'priceBase'>[]
}

/** The eleventh shape, from #78: the report fields, and instructions printed as text only. */
export interface DocumentContentV11 extends Omit<DocumentContentV12, 'version' | 'instructions'> {
  readonly version: 11
  readonly instructions: readonly Omit<InstructionContent, 'graphic'>[]
}

/** The tenth shape, from #189: what came in on the progress invoices, and no report fields yet. */
export interface DocumentContentV10 extends Omit<DocumentContentV11, 'version' | 'reportFields'> {
  readonly version: 10
}

/** The ninth shape, from #145: the job number, and deductions of what was billed only. */
export interface DocumentContentV9 extends Omit<DocumentContentV10, 'version' | 'deductions'> {
  readonly version: 9
  readonly deductions: readonly DeductionContentV9[]
}

/** The eighth shape, from #110: the instructions, and no job number yet. */
export interface DocumentContentV8 extends Omit<DocumentContentV9, 'version' | 'jobNumber'> {
  readonly version: 8
}

/** The seventh shape, from #106: the payment term, and no instructions yet. */
export interface DocumentContentV7 extends Omit<DocumentContentV8, 'version' | 'instructions'> {
  readonly version: 7
}

/** The sixth shape, from #75: the e-invoice details of the recipient, no payment term yet. */
export interface DocumentContentV6 extends Omit<DocumentContentV7, 'version' | 'paymentTerm'> {
  readonly version: 6
}

/** The fifth shape, from #74: the cancellation, and a recipient without e-invoice details. */
export interface DocumentContentV5 extends Omit<DocumentContentV6, 'version' | 'recipient'> {
  readonly version: 5
  readonly recipient: Omit<RecipientContent, 'email' | 'vatId' | 'buyerReference'>
}

/** The fourth shape, from #74: deductions and the billed amount, no cancellation yet. */
export interface DocumentContentV4 extends Omit<DocumentContentV5, 'version' | 'corrects'> {
  readonly version: 4
}

/** The third shape, from #73: the signature, and nothing deducted yet. */
export interface DocumentContentV3 extends Omit<
  DocumentContentV4,
  'version' | 'deductions' | 'billed'
> {
  readonly version: 3
}

/** The second shape, from #72: titles and texts, and no signature yet. */
export interface DocumentContentV2 extends Omit<DocumentContentV3, 'version' | 'signature'> {
  readonly version: 2
}

/**
 * The first shape, from #71: no titles among the lines and no texts around
 * them. Records in it exist on every installation that issued a document
 * before version 2, and they are never rewritten, only read.
 */
export interface DocumentContentV1 extends Omit<
  DocumentContentV2,
  'version' | 'introText' | 'closingText' | 'lines'
> {
  readonly version: 1
  readonly lines: readonly Omit<LineContentV14, 'kind' | 'priceBase'>[]
}

/** Any shape a snapshot may have been written in. */
export type StoredDocumentContent =
  | DocumentContent
  | DocumentContentV19
  | DocumentContentV20
  | DocumentContentV18
  | DocumentContentV17
  | DocumentContentV16
  | DocumentContentV15
  | DocumentContentV14
  | DocumentContentV13
  | DocumentContentV12
  | DocumentContentV11
  | DocumentContentV10
  | DocumentContentV9
  | DocumentContentV8
  | DocumentContentV7
  | DocumentContentV6
  | DocumentContentV5
  | DocumentContentV4
  | DocumentContentV3
  | DocumentContentV2
  | DocumentContentV1

/**
 * The content of a document, written once, when it is issued.
 *
 * No `updatedAt`, because there is no update. The application may insert a
 * row and read it and nothing else, and a trigger refuses a change from any
 * other role too: a record of what was sent that can be edited afterwards is
 * a draft with a longer name.
 */
export interface DocumentSnapshot {
  readonly id: DocumentSnapshotId
  readonly tenantId: TenantId
  readonly documentId: DocumentId
  readonly content: StoredDocumentContent
  readonly createdAt: Date
}
