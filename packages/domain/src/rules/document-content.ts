import type { Document, DocumentKind } from '../model/document.js'
import {
  claimingInvoiceKinds,
  consumerDefaultNote,
  cashAccountingNote,
  isInvoice,
  retentionNote,
  showsPrices,
  taxNotes,
  zeroRateDeclarations,
} from '../model/document.js'
import type {
  CorrectionContent,
  DeductionContent,
  DeliveredContent,
  DocumentContent,
  DocumentContentV2,
  DocumentContentV3,
  DocumentContentV4,
  DocumentContentV5,
  DocumentContentV6,
  DocumentContentV7,
  DocumentContentV8,
  DocumentContentV9,
  DocumentContentV10,
  DocumentContentV11,
  DocumentContentV12,
  DocumentContentV13,
  DocumentContentV14,
  DocumentContentV15,
  DocumentContentV16,
  DocumentContentV17,
  DocumentContentV18,
  DocumentContentV19,
  DocumentContentV20,
  DurabilityContent,
  InstructionContent,
  IssuerContent,
  LineContent,
  LineContentV14,
  RecipientContent,
  ReportFieldContent,
  SignatureContent,
  SiteContent,
  StoredDocumentContent,
} from '../model/document-content.js'
import { documentContentVersion } from '../model/document-content.js'
import type { DocumentLine } from '../model/document-line.js'
import { billedAfter, billedOf, correctionTotals, type RateLeft, totalsFor } from './invoice.js'
import type { CashDiscountTerm } from '../model/payment-term.js'
import { transferOf } from '../model/transfer.js'
import { paymentTermOf } from './payment.js'
import type { IsoDate, RuleSet } from '@opengewerk/platform-domain'

/** What a document is put together from. Gathering it is the caller's work. */
export interface ContentSources {
  readonly document: Pick<
    Document,
    | 'kind'
    | 'number'
    | 'documentDate'
    | 'serviceFrom'
    | 'serviceUntil'
    | 'subject'
    | 'introText'
    | 'closingText'
    | 'taxTreatment'
  > & {
    /** The day of the maintenance a recurring invoice names (#1037); none where it is left out. */
    readonly supplyOn?: IsoDate | null
  }
  readonly lines: readonly (Pick<DocumentLine, keyof LineContentV14> & {
    /** The guarantee of durability of the line's article (#433), where the document carries one. */
    readonly durability?: DurabilityContent | null
  })[]
  readonly issuer: IssuerContent
  readonly recipient: RecipientContent
  readonly site: SiteContent | null
  readonly signature: SignatureContent | null
  /**
   * Whether the business calculated its VAT on the amounts it received, on the
   * day of the work (`supplyDateOf`, #1038): a tenant parameter, read by the
   * caller like everything else here. Whether the document has to say so is
   * decided below, from the rules of the document's date, since the duty to
   * say it hangs on when the invoice is issued.
   */
  readonly cashAccounting: boolean
  /**
   * The progress invoices of the chain this document takes off, oldest first,
   * as their snapshots state them. Gathered by the caller, because finding them
   * means walking the chain and reading what was frozen, and empty for every
   * kind that deducts nothing.
   */
  readonly deductions: readonly DeductionContent[]
  /**
   * The payment term that applies, in days: the document's own, or else the
   * business's setting on the document's date, or else the default. Worked
   * out by the caller, which reads the setting; whether the document states
   * it, and as which day, is decided below.
   */
  readonly paymentTermDays: number
  /**
   * The cash discount that applies (#329): the document's own, or else its
   * customer's, as `cashDiscountOf` picks it; null when there is none. One
   * that does not fit the term is left off here (`cashDiscountWithinTerm`).
   */
  readonly cashDiscount?: CashDiscountTerm | null
  /**
   * The instructions that go with the document, their words filled in. Put
   * together by the caller with `documentInstructions`, which needs the
   * business's instructions and what the office chose on the document, and
   * which also says what is missing for them.
   */
  readonly instructions: readonly InstructionContent[]
  /**
   * The number of the document's job, when it has one with a number (#145).
   * Left out, it is none: most callers put together a document without a job.
   */
  readonly jobNumber?: string | null
  /**
   * The fields of a report as `reportFieldLines` writes them (#78). Left out,
   * there are none, as for every kind but a report.
   */
  readonly reportFields?: readonly ReportFieldContent[]
  /**
   * The order confirmation a delivery note was made out of (#299). Left out,
   * it is none, as for every kind but a delivery note.
   */
  readonly delivers?: DeliveredContent | null
  /**
   * The declaration for the zero rate the customer gave with the signature
   * under a report (#1046), as the signature keeps it. Left out, there is
   * none, as for every report signed without one and every other kind.
   */
  readonly zeroRateDeclaration?: string | null
  /**
   * The invoice a Rechnungskorrektur corrects (#330), as it names it. Left
   * out, it is none, as for every kind but a correction; a cancellation is
   * mirrored out of its invoice instead, see `cancellationOf`.
   */
  readonly corrects?: CorrectionContent | null
  /**
   * What the invoice a Rechnungskorrektur corrects still asks for at each
   * rate, net and tax, before this one (#1250): its tax is then reckoned
   * against it, see `correctionTotals`. Left out, the lines reckon it, as for
   * every other kind.
   */
  readonly taxLeft?: readonly RateLeft[]
}

/**
 * The sentences a document has to carry, in the order they are printed.
 *
 * The tax note first, because it explains the totals right above it: an
 * invoice without tax has to say why, and the paragraph named in the sentence
 * is what makes it valid. On a quote it says the same thing for the same
 * reason, so it is not limited to invoices.
 *
 * The statement on cash accounting right after it, when the caller has
 * worked out that the invoice needs one: it says something about the tax as
 * well, namely when the business pays it.
 *
 * The note on keeping the invoice only where section 14 (4) number 9 UStG asks
 * for it: an invoice, taxed as usual, to somebody who is not a business. Under
 * section 19 there is no taxable supply for the obligation to hang on, and a
 * reverse charge only ever goes to a business.
 *
 * The declaration for the zero rate where the customer agrees to lines at it,
 * on a quote and an order confirmation (#1025). `zeroRated` says whether the
 * totals have a group at 0 percent, which only a document taxed as usual has:
 * under section 19 or a reverse charge no rate is applied at all. On a report
 * the one the customer signed (#1046), which the signature keeps: whether a
 * report carries it is decided before it is signed, see
 * `reportZeroRateDeclarationOf`.
 */
export function printedNotes(document: {
  readonly kind: Document['kind']
  readonly taxTreatment: Document['taxTreatment']
  readonly recipientIsBusiness: boolean
  readonly statesCashAccounting: boolean
  readonly zeroRated: boolean
  readonly signedDeclaration?: string | null
}): readonly string[] {
  const notes: string[] = []
  const taxNote = taxNotes[document.taxTreatment]

  // Only where there are figures for it to explain. A report without prices
  // that says no VAT is charged answers a question it never raised.
  if (taxNote && showsPrices(document.kind)) {
    notes.push(taxNote)
  }

  const declaration = zeroRateDeclarations[document.kind]

  if (declaration && document.zeroRated) {
    notes.push(declaration)
  }

  if (document.signedDeclaration) {
    notes.push(document.signedDeclaration)
  }

  if (document.statesCashAccounting) {
    notes.push(cashAccountingNote)
  }

  if (
    isInvoice(document.kind) &&
    document.taxTreatment === 'standard' &&
    !document.recipientIsBusiness
  ) {
    notes.push(retentionNote)
  }

  if (
    (claimingInvoiceKinds as readonly DocumentKind[]).includes(document.kind) &&
    !document.recipientIsBusiness
  ) {
    notes.push(consumerDefaultNote)
  }

  return notes
}

/**
 * Puts a document together from its parts, the way it will be printed.
 *
 * Pure, and that is what lets the same function serve two moments: the check
 * before a document is issued, and the record written when it is. A device
 * could run it as well and would come to the same answer, because the rules
 * go in by hand and nothing here asks what today is.
 *
 * The lines are copied field by field rather than passed through. A row from
 * the database carries its tenant, its sync columns and its id, and none of
 * those belong in a record that is meant to say what the customer was sent.
 */
export function documentContent(rules: RuleSet, sources: ContentSources): DocumentContent {
  const { document } = sources

  // Sorted here as well, although the caller usually asks for them in order.
  // A stable sort keeps two lines that share a position in the order they came.
  const lines: LineContent[] = [...sources.lines]
    .sort((left, right) => left.position - right.position)
    .map((line) => ({
      kind: line.kind,
      position: line.position,
      designation: line.designation,
      description: line.description,
      quantityMilli: line.quantityMilli,
      unit: line.unit,
      unitPriceCents: line.unitPriceCents,
      priceBase: line.priceBase,
      vatRate: line.vatRate,
      netCents: line.netCents,
      durability: line.durability ?? null,
    }))

  const lineTotals = totalsFor(rules, lines, document)
  // A correction takes back the tax that is left, not a cent more (#1250).
  const totals =
    document.kind === 'credit_note' && sources.taxLeft !== undefined
      ? correctionTotals(
          rules,
          lineTotals,
          sources.taxLeft,
          document.supplyOn ??
            document.serviceUntil ??
            document.serviceFrom ??
            document.documentDate,
        )
      : lineTotals
  const billed = billedAfter(totals, sources.deductions, document.taxTreatment)

  // From 2028 an invoice says that the business pays its tax on what it
  // receives, because the customer may only deduct it once it is paid.
  // Number 6a of section 14 (4) UStG asks it of the business that reckons its
  // tax that way, not of the invoice that shows tax, and an invoice under
  // section 13b needs every detail of section 14 (4) but the tax amount
  // (section 14a (5)): so every invoice of such a business carries it (#1018).
  // A small business reckons no tax at all, and its invoice follows section
  // 34a UStDV, which has no such detail.
  const statesCashAccounting =
    sources.cashAccounting &&
    isInvoice(document.kind) &&
    document.taxTreatment !== 'small_business' &&
    rules.valueAt('invoice.cash_accounting_statement', 'flag', document.documentDate) === 1

  return {
    version: documentContentVersion,
    kind: document.kind,
    number: document.number,
    documentDate: document.documentDate,
    serviceFrom: document.serviceFrom,
    serviceUntil: document.serviceUntil,
    supplyOn: document.supplyOn ?? null,
    // A reminder's figures come from its own builder (#328), never from lines.
    dunning: null,
    subject: document.subject,
    introText: document.introText,
    closingText: document.closingText,
    taxTreatment: document.taxTreatment,
    issuer: sources.issuer,
    recipient: sources.recipient,
    site: sources.site,
    lines,
    totals,
    notes: printedNotes({
      kind: document.kind,
      taxTreatment: document.taxTreatment,
      recipientIsBusiness: sources.recipient.isBusiness,
      statesCashAccounting,
      zeroRated: totals.byRate.some((entry) => entry.rate === 'zero'),
      signedDeclaration: sources.zeroRateDeclaration ?? null,
    }),
    signature: sources.signature,
    deductions: sources.deductions,
    billed,
    // A correction names the invoice it corrects (#330). A cancellation is
    // not put together here but mirrored out of its invoice: see
    // `cancellationOf`.
    corrects: document.kind === 'credit_note' ? (sources.corrects ?? null) : null,
    paymentTerm: paymentTermOf(
      document.kind,
      sources.paymentTermDays,
      document.documentDate,
      billed,
      sources.cashDiscount ?? null,
    ),
    instructions: sources.instructions,
    jobNumber: sources.jobNumber ?? null,
    reportFields: sources.reportFields ?? [],
    delivers: sources.delivers ?? null,
    // Only the issuing has a number to state, see `numberedContent`.
    transfer: null,
  }
}

/**
 * A stored snapshot in the shape of today, whatever shape it was written in.
 *
 * The snapshot itself is never rewritten, that is the point of it. What
 * changes is how it is read, one version at a time: a record from version 1
 * had no titles and no texts, so every line of it is a position and both texts
 * are empty; a record from version 2 had no signature; a record from version 3
 * deducted nothing and billed its totals; a record from version 4 cancelled
 * nothing; a record from version 5 kept nothing of the recipient that only an
 * e-invoice needs; a record from version 6 stated no payment term; a record
 * from version 7 carried no instructions; a record from version 8 named no
 * job number; a record from version 9 took off what its progress invoices
 * billed; a report from version 10 had no fields of the business; a delivery
 * note from version 13 named no order confirmation; a payment term from
 * version 16 offered no cash discount; a record from version 20 said nothing
 * about the transfer. That is exactly what each of them said when it was
 * printed. The figures, the addresses and the notes are carried over as they
 * are.
 *
 * Version 5 is lifted with empty values and not with those of the customer
 * today. An e-invoice made out of such a record lacks them and says so, which
 * is better than one that carries an e-mail address the customer did not have
 * when the invoice went out. Version 6 is lifted the same way, without a term:
 * its paper named none, and a due date made up today would be a claim the
 * customer never read.
 */
export function currentContent(stored: StoredDocumentContent): DocumentContent {
  switch (stored.version) {
    case documentContentVersion:
      return stored
    case 20:
      return { ...stored, version: documentContentVersion, transfer: null }
    case 19: {
      const twentieth: DocumentContentV20 = {
        ...stored,
        version: 20,
        issuer: { ...stored.issuer, paper: null },
      }

      return currentContent(twentieth)
    }
    case 18: {
      const nineteenth: DocumentContentV19 = { ...stored, version: 19, dunning: null }

      return currentContent(nineteenth)
    }
    case 17: {
      const eighteenth: DocumentContentV18 = {
        ...stored,
        version: 18,
        deductions: stored.deductions.map((deduction) => ({ ...deduction, discounted: null })),
      }

      return currentContent(eighteenth)
    }
    case 16: {
      const seventeenth: DocumentContentV17 = {
        ...stored,
        version: 17,
        paymentTerm:
          stored.paymentTerm === null ? null : { ...stored.paymentTerm, cashDiscounts: [] },
      }

      return currentContent(seventeenth)
    }
    case 15: {
      const sixteenth: DocumentContentV16 = { ...stored, version: 16, supplyOn: null }

      return currentContent(sixteenth)
    }
    case 14: {
      const fifteenth: DocumentContentV15 = {
        ...stored,
        version: 15,
        lines: stored.lines.map((line) => ({ ...line, durability: null })),
      }

      return currentContent(fifteenth)
    }
    case 13: {
      const fourteenth: DocumentContentV14 = { ...stored, version: 14, delivers: null }

      return currentContent(fourteenth)
    }
    case 12: {
      const thirteenth: DocumentContentV13 = {
        ...stored,
        version: 13,
        lines: stored.lines.map((line) => ({ ...line, priceBase: 1 as const })),
      }

      return currentContent(thirteenth)
    }
    case 11: {
      const twelfth: DocumentContentV12 = {
        ...stored,
        version: 12,
        instructions: stored.instructions.map((instruction) => ({ ...instruction, graphic: null })),
      }

      return currentContent(twelfth)
    }
    case 10: {
      const eleventh: DocumentContentV11 = { ...stored, version: 11, reportFields: [] }

      return currentContent(eleventh)
    }
    case 9: {
      const tenth: DocumentContentV10 = {
        ...stored,
        version: 10,
        deductions: stored.deductions.map((deduction) => ({
          ...deduction,
          received: null,
          receivedOn: null,
        })),
      }

      return currentContent(tenth)
    }
    case 8: {
      const ninth: DocumentContentV9 = { ...stored, version: 9, jobNumber: null }

      return currentContent(ninth)
    }
    case 7: {
      const eighth: DocumentContentV8 = { ...stored, version: 8, instructions: [] }

      return currentContent(eighth)
    }
    case 6: {
      const seventh: DocumentContentV7 = { ...stored, version: 7, paymentTerm: null }

      return currentContent(seventh)
    }
    case 5: {
      const sixth: DocumentContentV6 = {
        ...stored,
        version: 6,
        recipient: { ...stored.recipient, email: null, vatId: null, buyerReference: null },
      }

      return currentContent(sixth)
    }
    case 4: {
      const fifth: DocumentContentV5 = { ...stored, version: 5, corrects: null }

      return currentContent(fifth)
    }
    case 3: {
      const fourth: DocumentContentV4 = {
        ...stored,
        version: 4,
        deductions: [],
        billed: billedOf(stored.totals),
      }

      return currentContent(fourth)
    }
    case 2: {
      const third: DocumentContentV3 = { ...stored, version: 3, signature: null }

      return currentContent(third)
    }
    case 1: {
      const second: DocumentContentV2 = {
        ...stored,
        version: 2,
        introText: null,
        closingText: null,
        lines: stored.lines.map((line) => ({ ...line, kind: 'item' as const })),
      }

      return currentContent(second)
    }
  }
}

/**
 * The content of a document as it is issued: with its number, and with what
 * the customer states when they transfer the money (#1466), which needs that
 * number. A reminder asks for the invoices it names as well as for its own
 * claim, and is paid by its number for all of it.
 */
export function numberedContent(
  content: DocumentContent,
  number: string,
  /** Whether the business prints the QR code (#1468) on the documents of that day. */
  transferCode: boolean,
): DocumentContent {
  return {
    ...content,
    number,
    transfer: transferOf(
      { kind: content.kind, number },
      content.dunning?.openCents ?? content.billed.grossCents,
      transferCode,
    ),
  }
}
