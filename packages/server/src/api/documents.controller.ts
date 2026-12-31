import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Delete,
  ForbiddenException,
  NotFoundException,
  Param,
  Patch,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common'
import {
  cancellationOf,
  closesProgressInvoices,
  continuesChain,
  declinedOfferRefusal,
  currentContent,
  type CustomerId,
  type DeductionContent,
  defaultPatterns,
  type DocumentContent,
  type DocumentId,
  type DocumentKind,
  documentKinds,
  type DocumentStatus,
  documentTextProblem,
  type EInvoiceGap,
  type InstructionGap,
  isAllowed,
  isCancellable,
  isInvoice,
  type IsoDate,
  lineLimits,
  type MissingDetail,
  missingDetails,
  numberedContent,
  noInstructionChoices,
  numberFromPattern,
  numberRangeOf,
  cashDiscountProblem,
  paymentTermProblem,
  RuleError,
  shippedRules,
  reminderCancellationOf,
  repricedFrom,
  successorsOf,
  type TaxTreatment,
  whyFixed,
  mayDeleteDraft,
  notOwnDraft,
} from '@opengewerk/domain'
import {
  Database,
  databaseCode,
  pick,
  requireFields,
  requireSomething,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'

import { assignDocumentNumber } from '../database/number-ranges.js'
import {
  customers,
  documentInstructionChoices,
  documentLines,
  documents,
  offerDeclines,
  documentSnapshots,
  documentSources,
  dunningNoticeInvoices,
  numberRanges,
  paymentAllocations,
  payments,
} from '../database/schema/index.js'
import { articlePricesOn, type PriceOfDay, pricedFromArticle } from '../documents/article-prices.js'
import {
  contentAndGapsOf,
  issuerOf,
  printsTransferCode,
  withStoredPictures,
} from '../documents/content.js'
import {
  type AfterEndLine,
  afterEndLinesFor,
  endMovedFor,
  contractFlatLineFor,
  correctionAfterNotice,
} from '../contracts/invoice.js'
import { followPeriod } from '../contracts/period-day.js'
import { leftOfInvoice } from '../documents/invoice-left.js'
import {
  followCall,
  refreshSurchargeLine,
  surchargeTermsOfDocument,
} from '../service-calls/on-call.js'
import { deductionsFor, paymentsRefusalOf, showsReceivedPayments } from '../documents/deductions.js'
import { bookDocument, reverseDocumentBooking } from '../database/document-bookings.js'
import { BookingRefused } from '../database/journal.js'
import { choicesOf } from '../documents/instructions.js'
import { proposedTreatment } from '../documents/treatment.js'
import { documentTitle } from '../documents/template.js'
import {
  bookCorrection,
  keptByFinal,
  lockPaymentsOfInvoice,
  PaymentRefused,
  releaseForCorrection,
  reshareAfterCorrection,
  reversePayment,
} from '../payments/payments.js'
import { CashBookRefused, rebookCashPayment, triedCashBook } from '../cash-book/cash-book.js'
import { RequiresPermission } from './authorization.js'
import { requireReferences } from './references.js'
import { eInvoiceRefusals } from './e-invoice.controller.js'
import { requireDays } from './days.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'
import { todayInGermany, yearInGermany } from '../today.js'
import { movedTerm } from '../dunning/dunning.js'

/** What stands between a draft and its number, whatever the list it comes from. */
type Missing = MissingDetail | EInvoiceGap | InstructionGap

/**
 * What a document says, put together for issuing, and what it still lacks.
 *
 * A date the rules have nothing for is the one way this can fail on input
 * rather than on a bug: a document dated 2005 has no VAT rate and no limit
 * for a small amount in the packages, and the engine says so instead of
 * guessing. That is something the person issuing can fix, so it comes back as
 * a refusal with the sentence.
 *
 * What an invoice lacks includes, once the law requires the e-invoice of it,
 * what the e-invoice lacks. From then on a PDF alone is not a proper invoice,
 * and an invoice that could only go out as one is not issued; before then it
 * is, and the office sees on its screen what the e-invoice would still need.
 */
export async function contentForIssuing(
  tx: TenantTransaction,
  document: typeof documents.$inferSelect,
): Promise<{ content: DocumentContent; missing: readonly Missing[] }> {
  try {
    // The predecessors a successor takes off are read with a share lock, so a
    // cancellation of one of them waits for the issuing and then sees the
    // successor that builds on it.
    const { content, gaps } = await contentAndGapsOf(tx, document, shippedRules, {
      lockPredecessors: true,
      issuing: true,
    })

    return {
      content,
      missing: [
        ...missingDetails(shippedRules, content),
        ...(await eInvoiceRefusals(tx, content)),
        ...gaps,
      ],
    }
  } catch (error) {
    if (error instanceof RuleError) {
      throw new UnprocessableEntityException(error.message)
    }

    throw error
  }
}

/**
 * The progress invoices a final invoice takes off whose payments the office
 * has not confirmed (#189), by number.
 *
 * The body of an issuing carries, under `received`, what the screen showed as
 * received on each progress invoice, keyed by its number. A progress invoice
 * missing there is not confirmed, and neither is one whose amount differs from
 * what the payments add up to now: somebody recorded or reversed a payment
 * after the screen was drawn, and what goes out would not be what was checked.
 * The same holds for the cash discount granted on it (#1226, #1254), under
 * `discounted`; one missing there stands for none.
 */
function unconfirmedPayments(
  deductions: readonly DeductionContent[],
  body: unknown,
): readonly string[] {
  const received =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)['received']
      : undefined
  const discounted =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)['discounted']
      : undefined
  const keyed = (value: unknown): Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  const confirmed = keyed(received)
  const confirmedDiscount = keyed(discounted)

  return deductions
    .filter(
      (deduction) =>
        confirmed[deduction.number] !== (deduction.received?.grossCents ?? 0) ||
        (Object.hasOwn(confirmedDiscount, deduction.number)
          ? confirmedDiscount[deduction.number]
          : 0) !== (deduction.discounted?.grossCents ?? 0),
    )
    .map((deduction) => deduction.number)
}

/** The numbers of the progress invoices named in a sentence: "A", "A und B", "A, B und C". */
function listed(numbers: readonly string[]): string {
  return numbers.length < 2
    ? numbers.join('')
    : `${numbers.slice(0, -1).join(', ')} und ${numbers.at(-1) ?? ''}`
}

/** The refusal for a document that lacks mandatory details, the same for every route. */
function lacking(missing: readonly Missing[]): UnprocessableEntityException {
  // A sentence for whoever reads only `message`, and the list for a screen
  // that wants to point at each field.
  return new UnprocessableEntityException({
    statusCode: 422,
    error: 'Unprocessable Entity',
    message:
      'Der Beleg kann noch nicht festgeschrieben werden, es fehlen Pflichtangaben. ' +
      missing.map((entry) => entry.message).join(' '),
    missing,
  })
}

/**
 * The refusal for a second successor out of the same document (#129), naming
 * the one the chain goes on at. Every kind a successor can be is a feminine
 * noun, Auftragsbestätigung, Abschlagsrechnung and Rechnung, but for the
 * Lieferschein (#299), which takes the masculine articles.
 */
function branchRefusal(successor: {
  readonly kind: DocumentKind
  readonly status: DocumentStatus
  readonly number: string | null
}): string {
  const title = documentTitle(successor.kind)
  const masculine = successor.kind === 'delivery_note'
  const [some, the, it] = masculine ? ['ein', 'der', 'ihm'] : ['eine', 'die', 'ihr']

  if (successor.status === 'draft') {
    return (
      `Aus diesem Beleg ist schon ${some} ${title} entstanden, noch als Entwurf. Die Kette geht ` +
      `bei ${it} weiter und verzweigt sich nicht; soll es ein anderer Folgebeleg sein, zuerst ` +
      'den Entwurf löschen.'
    )
  }

  // Signed on site and not issued yet: fixed, without a number.
  if (successor.number === null) {
    return (
      `Aus diesem Beleg ist schon ${some} ${title} entstanden, unterschrieben und noch ohne ` +
      `Nummer. Die Kette geht bei ${it} weiter und verzweigt sich nicht.`
    )
  }

  return (
    `Aus diesem Beleg ist schon ${the} ${title} ${successor.number} entstanden. Die Kette geht bei ` +
    `${it} weiter und verzweigt sich nicht, damit keine Rechnung ein zweites Mal stellt, was eine ` +
    'andere schon gestellt hat.' +
    (isCancellable(successor.kind)
      ? ' Soll sie ersetzt werden, wird sie storniert; danach entsteht der neue Folgebeleg ' +
        'wieder aus diesem.'
      : '')
  )
}

/** The states a document is issued from: a draft, or a report the customer signed. */
const issuable: readonly DocumentStatus[] = ['draft', 'signed']

const writableFields = [
  'customerId',
  'jobId',
  'siteId',
  'installationId',
  // Not `predecessorDocumentId`. The link back is made by the route that makes
  // a successor, out of the last link of the chain and nowhere else (#129); a
  // document that could name any predecessor could branch the chain.
  'kind',
  'documentDate',
  // When the work was done. Required on most invoices, see `missingDetails`,
  // and entered by whoever writes the document, not worked out.
  'serviceFrom',
  'serviceUntil',
  'subject',
  'introText',
  'closingText',
  // Writable while the document is a draft, and refused afterwards by the
  // trigger like every other field. The proposal above is right in the common
  // case and cannot be right in all of them.
  'taxTreatment',
  // The document's own payment term, or null for its customer's or the
  // business's setting.
  'paymentTermDays',
  // The document's own cash discount (#329), both null for its customer's,
  // both zero for none.
  'cashDiscountHundredths',
  'cashDiscountDays',
  // The store a delivery note is delivered from (#299), chosen in the office.
  // A report gets its store on site; any other kind none, which the check
  // `documents_store_of_a_report` refuses.
  'storeId',
] as const

/**
 * Refuses a payment term no form of this system would send, with the sentence
 * the form shows. Null is not refused: it hands the document back to the
 * business's setting. The check in the database would refuse the rest too,
 * with a sentence written for a developer.
 */
function checkPaymentTerm(values: Partial<Record<string, unknown>>): void {
  if (values['paymentTermDays'] === undefined || values['paymentTermDays'] === null) {
    return
  }

  const problem = paymentTermProblem(values['paymentTermDays'])

  if (problem !== null) {
    throw new BadRequestException(problem)
  }
}

/**
 * Refuses a cash discount no form would send (#329), judged as the pair will
 * be stored (#1232): a change that brings one of the two fields is judged
 * with the other as the document holds it, as the sync and the route of the
 * customer do. One half set to null beside the other kept is half a discount.
 */
function checkCashDiscount(
  values: Partial<Record<string, unknown>>,
  stored: { readonly hundredths: unknown; readonly days: unknown } = {
    hundredths: null,
    days: null,
  },
): void {
  if (values['cashDiscountHundredths'] === undefined && values['cashDiscountDays'] === undefined) {
    return
  }

  const problem = cashDiscountProblem(
    values['cashDiscountHundredths'] === undefined
      ? stored.hundredths
      : values['cashDiscountHundredths'],
    values['cashDiscountDays'] === undefined ? stored.days : values['cashDiscountDays'],
  )

  if (problem !== null) {
    throw new BadRequestException(problem)
  }
}

/**
 * A document made a moment ago as it stands after what followed in the same
 * transaction: whether it follows its call and the version the line of the
 * surcharge gave it (#1097), which the row its insert returned does not know.
 */
async function asItStands(
  tx: TenantTransaction,
  created: typeof documents.$inferSelect,
): Promise<typeof documents.$inferSelect> {
  const [now] = await tx.select().from(documents).where(eq(documents.id, created.id))

  return now ?? created
}

/** Refuses a text longer than a document holds (`documentTextLimits`), as the check in the database does. */
function checkTexts(values: Partial<Record<string, unknown>>): void {
  const problem =
    documentTextProblem('subject', values['subject']) ??
    documentTextProblem('introText', values['introText']) ??
    documentTextProblem('closingText', values['closingText'])

  if (problem !== null) {
    throw new BadRequestException(problem)
  }
}

@Controller('documents')
export class DocumentsController {
  constructor(private readonly database: Database) {}

  @Get()
  @RequiresPermission('document.read')
  list(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.forTenant(identity, (tx) =>
      tx.select().from(documents).where(isNull(documents.deletedAt)),
    )
  }

  @Post()
  @RequiresPermission('document.write')
  async create(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const values = pick(body, writableFields)
    requireFields(values, ['customerId', 'kind', 'documentDate'])
    requireDays('documents', values)
    checkPaymentTerm(values)
    checkCashDiscount(values)
    checkTexts(values)

    const [created] = await this.database.forTenant(identity, async (tx) => {
      // Before the proposal, which reads the customer: one of another
      // business would be proposed for as if it were none.
      await requireReferences(tx, documents, values, true)

      return tx
        .insert(documents)
        .values({
          ...(values as typeof documents.$inferInsert),
          tenantId: identity.tenantId,
          // Whoever made it (#786), and so may delete it while it is a draft.
          createdBy: identity.userId,
          // Worked out once, here, and then it belongs to the document. Asking
          // the customer record again on reading would rewrite an invoice from
          // last year the day a customer's flag changes.
          taxTreatment:
            (values['taxTreatment'] as TaxTreatment | undefined) ??
            (await proposedTreatment(
              tx,
              values['customerId'] as CustomerId,
              values['documentDate'] as IsoDate,
            )),
        })
        .returning()
    })

    return created
  }

  @Patch(':id')
  @RequiresPermission('document.write')
  async update(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const values = pick(body, writableFields)
    requireSomething(values)
    requireDays('documents', values)
    checkPaymentTerm(values)
    checkTexts(values)

    return this.database.forTenant(identity, async (tx) => {
      await requireReferences(tx, documents, values, false)

      // The discount as it stands, under the lock the update takes anyway.
      if (
        values['cashDiscountHundredths'] !== undefined ||
        values['cashDiscountDays'] !== undefined
      ) {
        const [stored] = await tx
          .select({
            hundredths: documents.cashDiscountHundredths,
            days: documents.cashDiscountDays,
          })
          .from(documents)
          .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))
          .for('no key update')

        checkCashDiscount(values, stored)
      }

      // The period as it was, read under the lock the update takes anyway, so
      // that the day of a maintenance follows a period that moves and not one
      // that is sent again as it stands (#1037).
      const [before] =
        values['serviceFrom'] !== undefined || values['serviceUntil'] !== undefined
          ? await tx
              .select({ serviceFrom: documents.serviceFrom, serviceUntil: documents.serviceUntil })
              .from(documents)
              .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))
              // The lock the update takes anyway, and no stronger one: a key
              // share from a row that names the document, as its first PDF
              // does, must not wait on it.
              .for('no key update')
          : []

      const [updated] = await tx
        .update(documents)
        .set(values as Partial<typeof documents.$inferInsert>)
        // Only a draft can be changed. A document that has been issued is
        // corrected by a cancellation or a credit note, never edited; that is
        // leading decision 4 and it is not negotiable by a PATCH.
        .where(
          and(
            eq(documents.id, id as DocumentId),
            eq(documents.status, 'draft'),
            isNull(documents.deletedAt),
          ),
        )
        .returning()

      if (updated) {
        // A draft moved to another job has the surcharge of that call (#1087),
        // and one whose tax changes works it out with that tax.
        if (surchargeTermsOfDocument.some((field) => values[field] !== undefined)) {
          await refreshSurchargeLine(tx, updated.id)
        }

        // A recurring invoice whose period moves takes the day of the
        // maintenance that period pays for (#1037).
        if (
          before &&
          (before.serviceFrom !== updated.serviceFrom ||
            before.serviceUntil !== updated.serviceUntil)
        ) {
          return (await followPeriod(tx, updated.id)) ?? updated
        }

        return updated
      }

      // Nothing changed, and there are two very different reasons for that.
      // A document that is not there is a 404. One that is there and fixed
      // gets the sentence why, because "not found" for a quote the office is
      // looking at would send somebody searching for a fault that is none.
      const [existing] = await tx
        .select({ kind: documents.kind, status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))

      const reason = existing ? whyFixed(existing) : null

      if (reason === null) {
        throw new NotFoundException()
      }

      throw new ConflictException(reason)
    })
  }

  /**
   * Issuing a document. Its own right, and the reason the two are separate:
   * a technician writes the report on site, the office turns it into something
   * the bookkeeping is built on.
   *
   * From here the document is fixed. The number is handed out inside this
   * transaction, so a failure further down takes the number back with it and
   * leaves no hole in the sequence.
   *
   * Before the number, the mandatory details. An invoice that lacks one of
   * them is refused with a list of what is missing, each item naming the
   * paragraph, and the counter is not touched: section 4.2 wants the check
   * before the fixing, and a number spent on an invoice that then cannot go
   * out would be a hole the next tax audit asks about.
   *
   * After the number, the snapshot. What the document says is written down in
   * the same transaction, so that the PDF printed from it next week or in ten
   * years shows the customer's address of today and not of then.
   *
   * This route exists only on the server, and that is the answer to "issuing
   * works online only": there is no offline path to it. A device without a
   * network can write drafts and nothing else.
   *
   * A signed report is issued the same way. The customer's signature froze
   * what it says; issuing adds the number and the moment, and the trigger on
   * the table lets exactly that through and nothing more.
   *
   * A final invoice that takes off progress invoices is issued only once the
   * office has confirmed, for each of them, what came in (#189). It takes off
   * exactly the payments recorded, and a payment nobody recorded is money the
   * invoice asks for again; this step is where somebody looks at the list
   * before it goes out. Refused with 409 and `confirm: 'payments'`, and the
   * numbers still to confirm under `unconfirmed`.
   */
  @Post(':id/issue')
  @RequiresPermission('document.issue')
  async issue(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.database.forTenant(identity, async (tx) => {
      // The document and its whole chain upwards, locked together before
      // anything is written, in the order of their ids, the order a
      // transmission from a device locks the documents it comes to
      // (opengewerk#1094). The predecessor is fixed below and the deductions
      // read every link above it; locked one after the other, or after a
      // write, issuing could hold one the transmission waits for and wait
      // for one it holds. The links are made with each document and never
      // change (#129), so the chain is walked without a lock first. The lock
      // a transmission takes, and no stronger: a key share, as the first file
      // of a document above takes it for its reference, goes through.
      const chain: DocumentId[] = [id as DocumentId]

      for (let link: DocumentId | null = id as DocumentId; link !== null;) {
        const [found] = await tx
          .select({ predecessorDocumentId: documents.predecessorDocumentId })
          .from(documents)
          .where(eq(documents.id, link))

        // A document not to be seen yet, one being made right now, is not
        // there to issue: its chain could not be locked whole.
        if (!found && chain.length === 1) {
          throw new NotFoundException()
        }

        const next: DocumentId | null = found?.predecessorDocumentId ?? null

        link = next !== null && !chain.includes(next) ? next : null

        if (link !== null) {
          chain.push(link)
        }
      }

      await tx
        .select({ id: documents.id })
        .from(documents)
        .where(inArray(documents.id, chain))
        .orderBy(documents.id)
        .for('no key update')

      // Locked before anything is read that the snapshot freezes: a line
      // route (`no key update`), a change to the head (an update) and the
      // trigger on the lines (`for share`) wait for this row, so the snapshot
      // holds what the document says when it is issued, and a write that
      // comes later finds it fixed. Not `for update` (#1095): that would hold
      // up every check of a foreign key that points here, the first PDF of the
      // document kept meanwhile among them, which takes the chain of the log
      // first and so would wait in a circle with this transaction.
      const [existing] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))
        .for('no key update')

      if (!existing) {
        throw new NotFoundException()
      }

      if (!issuable.includes(existing.status)) {
        throw new ConflictException('Der Beleg ist schon festgeschrieben.')
      }

      // An invoice made on site out of a report the customer signed (#292)
      // finds the report without its number: the technician may make the
      // draft and may not issue. The report is issued here first, in the same
      // transaction, so that the chain is fixed from its start and the report
      // has its number before the invoice made out of it.
      if (existing.predecessorDocumentId !== null) {
        const [predecessor] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, existing.predecessorDocumentId), isNull(documents.deletedAt)))
          .for('no key update')

        if (predecessor && isSignedReport(predecessor)) {
          await fixDocument(tx, identity, predecessor)
        }
      }

      // The payments a Rechnungskorrektur may give something back to, before
      // anything is written (#330).
      if (existing.kind === 'credit_note' && existing.predecessorDocumentId !== null) {
        await lockPaymentsOfInvoice(tx, existing.predecessorDocumentId)
      }

      // One moment for the date and the issuing, so that an invoice issued
      // across midnight in Germany is not dated the day before its issue.
      // Dated before the line of the surcharge is worked out the last time:
      // without a day of work, its tax is the one of that date, as the totals'
      // is (the review of #1112).
      const issuedAt = new Date()
      const dated = await datedForIssue(tx, existing, todayInGermany(issuedAt))

      // The line of the surcharge as everything stands now, once more before
      // it is frozen (#1087): a change that raced the draft into being, or
      // one that came before its line, shows here at the latest. After the
      // locks above, in their order. A surcharge that is due and is not on
      // the draft, for want of room or for its size, is not left off in
      // silence.
      const surchargeWaits = await refreshSurchargeLine(tx, existing.id)

      if (surchargeWaits === 'no rules for the call') {
        throw new UnprocessableEntityException(
          'Der Notdienstzuschlag lässt sich nicht rechnen: Für den Tag des Anrufs kennt ' +
            'OpenGewerk keine Regeln. Den Zeitpunkt des Anrufs am Auftrag prüfen.',
        )
      }

      if (surchargeWaits === 'waits for room') {
        throw new ConflictException(
          'Für den Notdienstzuschlag ist kein Platz mehr: Ein Beleg hat höchstens ' +
            `${lineLimits.lines.toLocaleString('de-DE')} Positionen. Sobald eine entfernt ist, ` +
            'kommt er dazu, dann lässt sich der Beleg festschreiben.',
        )
      }

      if (surchargeWaits === 'too large') {
        throw new ConflictException(
          'Der Notdienstzuschlag wäre größer, als eine Position fassen kann. Die Stunden ' +
            'prüfen; stimmen sie, den Zuschlag selbst eintragen: die Zeile des Zuschlags von ' +
            'Hand ändern oder, steht keine da, eine Position „Notdienstzuschlag“ anlegen.',
        )
      }

      const { content, missing } = await contentForIssuing(tx, dated)

      if (missing.length > 0) {
        throw lacking(missing)
      }

      if (content.kind === 'credit_note') {
        await checkCorrection(tx, dated, content)
      } else {
        await checkSuccessor(tx, dated)
      }

      const unconfirmed = closesProgressInvoices(content)
        ? unconfirmedPayments(content.deductions, body)
        : []

      if (unconfirmed.length > 0) {
        throw new ConflictException({
          message:
            // Since #1254 the cash discount granted is confirmed as well (#1257).
            'Die Schlussrechnung zieht ab, was auf die Abschlagsrechnungen eingegangen ist und an ' +
            `Skonto gewährt wurde. Noch nicht bestätigt ist das für ${listed(unconfirmed)}.`,
          confirm: 'payments',
          unconfirmed,
        })
      }

      const issued = await issueWith(tx, identity, dated, content, issuedAt)

      // What the correction took off an invoice its payments had paid goes
      // back to them as the customer's credit (#330).
      if (content.kind === 'credit_note' && dated.predecessorDocumentId !== null) {
        await releaseForCorrection(tx, identity.tenantId, {
          id: dated.id,
          invoiceId: dated.predecessorDocumentId,
          on: content.documentDate,
          billed: content.billed,
        })
        // What the payments still pay goes over the rates as the invoice
        // asks after the correction (#1236).
        await reshareAfterCorrection(tx, identity.tenantId, {
          id: dated.id,
          number: issued.number,
          invoiceId: dated.predecessorDocumentId,
          on: content.documentDate,
        })
        await bookCorrection(tx, identity.tenantId, {
          id: dated.id,
          number: issued.number,
          invoiceId: dated.predecessorDocumentId,
          on: content.documentDate,
          taxTreatment: content.taxTreatment,
          billed: content.billed,
        })
      }

      return issued
    })
  }

  /**
   * The next document in the chain of section 1.4, made out of this one: an
   * order confirmation out of a quote, an invoice out of what the work was
   * agreed or recorded on, the next progress invoice out of the one before.
   * Which kind may follow which is `successorKinds` in `domain`.
   *
   * On the server and in one transaction, because it is a head and every line
   * of the predecessor. Through the outbox it would be dozens of operations
   * arriving one by one, and a connection lost halfway would leave an order
   * confirmation with half the positions of the quote it confirms.
   *
   * Only out of an issued document. What the customer accepted is the quote
   * that went out, not a draft that may still change after the confirmation
   * has been written against it.
   *
   * And only out of the last link (#129). A document that already has a
   * successor that counts gets no second one: a final invoice made out of the
   * quote next to a progress invoice made out of it would deduct nothing of
   * it, because the deductions follow a chain upwards and never sideways.
   *
   * The lines are copied and not referenced. The confirmation is a document of
   * its own: it may drop a position the customer did not order, and it is
   * frozen on its own when it is issued. The link back is the predecessor
   * reference, which is what the quantity comparison of section 1.4 walks.
   *
   * The tax treatment comes along from the predecessor rather than being
   * proposed anew. The confirmation confirms that deal, and a treatment
   * somebody chose by hand on the quote is part of it.
   *
   * The texts above and below the lines stay behind. They were written for
   * the letter the quote was, and an order confirmation that opens with
   * "thank you for your enquiry" answers a question nobody asked any more.
   *
   * The time of the work comes along where the predecessor knows it. A report
   * is written on the day of the work, so its date is the date of service of
   * the invoice made out of it, which section 14 (4) number 6 UStG asks for;
   * any other predecessor passes on the period it states, if it states one.
   */
  @Post(':id/successors')
  @RequiresPermission('document.write')
  async successor(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const values = pick(body, ['kind', 'documentDate'] as const)
    requireFields(values, ['kind'])
    requireDays('documents', values)

    if (!(documentKinds as readonly string[]).includes(String(values.kind))) {
      throw new BadRequestException(`Unbekannte Belegart: ${String(values.kind)}`)
    }

    const kind = values.kind as DocumentKind
    const documentDate = (values.documentDate as IsoDate | undefined) ?? todayInGermany()

    return this.database.forTenant(identity, async (tx) => {
      // Locked, so that two successors made at the same moment wait for each
      // other, and the second finds the first in the check below.
      const [predecessor] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))
        .for('update')

      if (!predecessor) {
        throw new NotFoundException()
      }

      if (!successorsOf(predecessor.kind).includes(kind)) {
        throw new BadRequestException(
          `Aus einem Beleg der Art ${documentTitle(predecessor.kind)} entsteht keine ` +
            `${documentTitle(kind)}.`,
        )
      }

      // A report the customer signed is fixed by the signature, and the
      // invoice out of it is made on site, as a draft (#292); the report gets
      // its number when the invoice is issued. Any other predecessor is
      // issued first.
      if (
        predecessor.status !== 'issued' &&
        !(kind === 'final_invoice' && isSignedReport(predecessor))
      ) {
        throw new ConflictException(
          predecessor.status === 'draft'
            ? 'Ein Folgebeleg entsteht aus einem festgeschriebenen Beleg, und dieser ist noch ein ' +
                'Entwurf. Erst festschreiben, dann den Folgebeleg anlegen.'
            : 'Aus einem stornierten Beleg entsteht kein Folgebeleg.',
        )
      }

      // An offer the office marked as declined gets no successor until the
      // mark is taken back (#841).
      const [declined] = await tx
        .select({ id: offerDeclines.id })
        .from(offerDeclines)
        .where(eq(offerDeclines.documentId, predecessor.id))

      if (declined) {
        throw new ConflictException(declinedOfferRefusal)
      }

      // One successor that counts, so that the chain does not branch (#129).
      // The unique index `documents_one_successor` holds the same rule behind
      // this for every other way in.
      const [later] = (
        await tx
          .select({ kind: documents.kind, status: documents.status, number: documents.number })
          .from(documents)
          .where(
            and(eq(documents.predecessorDocumentId, predecessor.id), isNull(documents.deletedAt)),
          )
      ).filter(continuesChain)

      if (later) {
        throw new ConflictException(branchRefusal(later))
      }

      // A report in a collective invoice that counts has that invoice as its
      // one successor (#135). The trigger of migration 0041 says the same for
      // every other way in.
      const [collected] = await tx
        .select({ kind: documents.kind, status: documents.status, number: documents.number })
        .from(documentSources)
        .innerJoin(documents, eq(documents.id, documentSources.documentId))
        .where(
          and(
            eq(documentSources.sourceDocumentId, predecessor.id),
            isNull(documentSources.releasedAt),
          ),
        )
        .limit(1)

      if (collected) {
        throw new ConflictException(branchRefusal(collected))
      }

      const [created] = await tx
        .insert(documents)
        .values({
          tenantId: identity.tenantId,
          createdBy: identity.userId,
          customerId: predecessor.customerId,
          jobId: predecessor.jobId,
          siteId: predecessor.siteId,
          installationId: predecessor.installationId,
          predecessorDocumentId: predecessor.id,
          kind,
          documentDate,
          subject: predecessor.subject,
          taxTreatment: predecessor.taxTreatment,
          // A term the quote stated for itself was agreed with the customer,
          // and the invoice out of it asks for the same. Without one, the
          // successor follows the setting on its own date, as it would anyway.
          paymentTermDays: predecessor.paymentTermDays,
          // The same for a cash discount of its own (#329).
          cashDiscountHundredths: predecessor.cashDiscountHundredths,
          cashDiscountDays: predecessor.cashDiscountDays,
          serviceFrom:
            predecessor.serviceFrom ??
            (predecessor.kind === 'time_and_material_report' ? predecessor.documentDate : null),
          serviceUntil: predecessor.serviceUntil,
        })
        .returning()

      if (!created) {
        throw new Error('The successor was written and is not readable afterwards.')
      }

      // The kind of contract belongs to the deal and not to the letter: the
      // order confirmation of a delivery is about a delivery as well. What is
      // switched on or off stays behind, because the successor is a different
      // kind and gets the proposal for its own.
      const { variant } = await choicesOf(tx, predecessor.id)

      if (variant !== noInstructionChoices.variant) {
        await tx
          .insert(documentInstructionChoices)
          .values({ tenantId: identity.tenantId, documentId: created.id, variant })
      }

      // The invoice out of the report of a maintenance whose contract has a
      // flat price per maintenance carries that price as its one line (#294);
      // what came on top the office adds to the draft.
      const flat =
        predecessor.kind === 'time_and_material_report'
          ? await contractFlatLineFor(tx, predecessor.jobId)
          : null

      if (flat) {
        await tx
          .insert(documentLines)
          .values({ tenantId: identity.tenantId, documentId: created.id, position: 1, ...flat })

        // An emergency call under such a contract carries its surcharge as
        // well, as the collective invoice of its job does (#1096); in percent
        // it counts the hours of the draft, of which a flat price has none.
        await followCall(tx, created.id)

        return await asItStands(tx, created)
      }

      const lines = await tx
        .select()
        .from(documentLines)
        .where(and(eq(documentLines.documentId, predecessor.id), isNull(documentLines.deletedAt)))
        .orderBy(asc(documentLines.position), asc(documentLines.id))

      // A report carries no prices. The invoice made out of it gives a line
      // taken from an article the price of the invoice's date (#296); every
      // other successor keeps the prices of its predecessor, an invoice out
      // of a delivery note those its order confirmation agreed (#299).
      const prices = !repricedFrom(predecessor.kind)
        ? new Map<string, PriceOfDay>()
        : await articlePricesOn(
            tx,
            lines.map((line) => line.articleId),
            created.documentDate,
          )

      const priced = lines.map((original) => pricedFromArticle(original, prices))

      if (priced.length > 0) {
        await tx.insert(documentLines).values(
          priced.map((line) => ({
            tenantId: identity.tenantId,
            documentId: created.id,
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
            articleId: line.articleId,
          })),
        )
      }

      // The invoice out of a report follows its call (#1097): the report of
      // an emergency call gives it the surcharge the business set for its
      // kind (#293), as the last line, and one whose job becomes an emergency
      // call later gets it then.
      if (predecessor.kind === 'time_and_material_report') {
        await followCall(tx, created.id)

        return await asItStands(tx, created)
      }

      return created
    })
  }

  /**
   * The progress invoices this document takes off, oldest first. Empty for a
   * kind that deducts nothing.
   *
   * A draft gets them out of its chain, as they stand in the snapshots of the
   * progress invoices. An issued document gets the list it froze, and that is
   * also how a cancellation shows the deductions it turns round: it has no
   * chain of its own to walk, only the mirror of its invoice.
   */
  @Get(':id/deductions')
  @RequiresPermission('document.read')
  async deductions(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    return this.database.forTenant(identity, async (tx) => {
      const [document] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))

      if (!document) {
        throw new NotFoundException()
      }

      if (showsReceivedPayments(document) && !isAllowed(identity, 'payment.read')) {
        throw new ForbiddenException(paymentsRefusalOf(document))
      }

      if (document.status === 'issued' || document.status === 'cancelled') {
        const [snapshot] = await tx
          .select({ content: documentSnapshots.content })
          .from(documentSnapshots)
          .where(eq(documentSnapshots.documentId, document.id))

        if (snapshot) {
          return currentContent(snapshot.content).deductions
        }
      }

      try {
        return await deductionsFor(tx, document)
      } catch (error) {
        if (error instanceof RuleError) {
          throw new UnprocessableEntityException(error.message)
        }

        throw error
      }
    })
  }

  /**
   * A Rechnungskorrektur of an issued invoice (#330), as a draft: the
   * customer, the job, the site, the time of the work and the treatment of
   * the tax come from the invoice, the lines the office writes, a discount or
   * lines of the invoice with the quantity taken back, their amounts with the
   * minus sign. Decided by Moritz on 09.12.2026.
   *
   * It names the invoice as its predecessor and is no link of the chain
   * (`continuesChain`, the index `documents_one_successor`): the chain goes
   * on behind the invoice, as after a cancellation, and an invoice may have
   * more than one correction. Its right is the right to write documents, as
   * for every draft; issuing it takes the right to issue.
   */
  @Post(':id/corrections')
  @RequiresPermission('document.write')
  async correction(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    // Over what a recurring invoice bills after its contract ended (#1040).
    const afterEnd =
      typeof body === 'object' &&
      body !== null &&
      (body as Record<string, unknown>)['afterEnd'] === true

    return this.database.forTenant(identity, async (tx) => {
      // A key share, as a successor reads its predecessor: the cancellation
      // of the invoice, which locks it for update, waits for this or this for
      // it, and whichever comes second sees what the first left. One over
      // the rest after the end of a contract locks it against another such
      // one as well, so that the second sees the draft of the first.
      const [invoice] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))
        .for(afterEnd ? 'no key update' : 'key share')

      if (!invoice) {
        throw new NotFoundException()
      }

      if (!isCancellable(invoice.kind)) {
        throw new BadRequestException(
          'Korrigiert wird eine Rechnung. Eine Stornorechnung oder eine Rechnungskorrektur wird ' +
            'nicht korrigiert, und ein anderer Beleg, der nicht mehr stimmt, wird durch einen neuen ersetzt.',
        )
      }

      if (invoice.status !== 'issued') {
        throw new ConflictException(
          invoice.status === 'draft'
            ? 'Ein Entwurf wird geändert, nicht korrigiert. Korrigiert wird eine festgeschriebene Rechnung.'
            : 'Eine stornierte Rechnung wird nicht mehr korrigiert.',
        )
      }

      await refuseTakenOff(tx, invoice)

      let rest: { readonly lines: readonly AfterEndLine[] } | null = null
      // The invoice the correction puts right: the one asked for, or, once
      // the end moved earlier into days an invoice billed again, that one
      // (#1244).
      let corrected: DocumentRow = invoice

      if (afterEnd) {
        await refuseWaitingAfterEnd(tx, invoice.id)

        // Once one over the rest is issued, the end may have moved earlier
        // since: then the correction takes back the difference (#1239).
        if (
          invoice.kind === 'recurring_invoice' &&
          (await correctionAfterNotice(tx, invoice.id))?.status === 'issued'
        ) {
          const moved = await movedEarlier(tx, invoice)

          rest = moved
          corrected = moved.target
        } else {
          rest = await afterEndLinesFor(tx, invoice)
        }

        if (rest === null || rest.lines.length === 0) {
          throw new ConflictException(
            'Der Vertrag dieser Rechnung endet nicht in ihrem Zeitraum. Eine Rechnungskorrektur über den Rest gibt es nur dann.',
          )
        }
      }

      const [created] = await tx
        .insert(documents)
        .values({
          tenantId: identity.tenantId,
          createdBy: identity.userId,
          customerId: corrected.customerId,
          jobId: corrected.jobId,
          siteId: corrected.siteId,
          installationId: corrected.installationId,
          predecessorDocumentId: corrected.id,
          kind: 'credit_note',
          documentDate: todayInGermany(),
          subject: corrected.subject,
          taxTreatment: corrected.taxTreatment,
          // The day of the supply of the invoice, which decides the rate of
          // the tax (section 17 (1) UStG): the day of the maintenance a
          // recurring invoice names, as a single day, since it may lie
          // outside its period; otherwise its period, or its date where it
          // names no other day.
          serviceFrom: corrected.supplyOn ?? corrected.serviceFrom ?? suppliedOn(corrected),
          serviceUntil:
            corrected.supplyOn === null && corrected.serviceFrom !== null
              ? corrected.serviceUntil
              : null,
        })
        .returning()

      if (!created) {
        throw new Error('The correction was written and is not readable afterwards.')
      }

      if (rest !== null) {
        await tx.insert(documentLines).values(
          rest.lines.map((line, index) => ({
            tenantId: identity.tenantId,
            documentId: created.id,
            position: index + 1,
            ...line,
          })),
        )
      }

      return created
    })
  }

  /**
   * An invoice over the days a Rechnungskorrektur over the rest of a
   * recurring invoice took back and the contract now runs on for (#1239):
   * after the correction was issued, the end moved later, or the notice was
   * withdrawn. Decided by Moritz on 09.12.2026: an invoice over the
   * difference, not a cancellation of the correction; what the correction,
   * its payments and its bookings did stays.
   *
   * The draft names the recurring invoice in `rebilled_invoice_id`, bills the
   * days between the old and the new end by the day, line by line with the
   * rate keys of the recurring invoice; the percentage follows its own period
   * (a limitation in the CHANGELOG). The office may change it before
   * issuing. Its right is the right to write documents, as for every draft.
   * It locks the recurring invoice as a correction over the rest does, so
   * that of two the second sees the draft of the first.
   */
  @Post(':id/rebill')
  @RequiresPermission('document.write')
  async rebill(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    return this.database.forTenant(identity, async (tx) => {
      const [invoice] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))
        .for('no key update')

      if (!invoice) {
        throw new NotFoundException()
      }

      if (invoice.status !== 'issued') {
        throw new ConflictException(
          'Nachberechnet wird eine festgeschriebene Dauerrechnung, deren Rest eine Rechnungskorrektur zurücknahm.',
        )
      }

      await refuseWaitingAfterEnd(tx, invoice.id)

      // The invoices that billed it again locked, so that a cancellation of
      // one does not pass meanwhile (#1246).
      const moved = await endMovedFor(tx, invoice, true)

      if (moved?.kind !== 'invoice') {
        throw new ConflictException(
          'Diese Rechnung ist nicht nachzuberechnen: Eine Rechnung über den Unterschied gibt es nur, wenn der Vertrag nach ' +
            'einer Rechnungskorrektur über den Rest später endet oder nicht mehr in ihrem Zeitraum.',
        )
      }

      const [created] = await tx
        .insert(documents)
        .values({
          tenantId: identity.tenantId,
          createdBy: identity.userId,
          customerId: invoice.customerId,
          jobId: invoice.jobId,
          siteId: invoice.siteId,
          installationId: invoice.installationId,
          rebilledInvoiceId: invoice.id,
          kind: 'final_invoice',
          documentDate: todayInGermany(),
          subject: invoice.subject,
          taxTreatment: invoice.taxTreatment,
          // The terms of the recurring invoice it bills again.
          paymentTermDays: invoice.paymentTermDays,
          cashDiscountHundredths: invoice.cashDiscountHundredths,
          cashDiscountDays: invoice.cashDiscountDays,
          serviceFrom: moved.from,
          serviceUntil: moved.until === moved.from ? null : moved.until,
        })
        .returning()

      if (!created) {
        throw new Error('The invoice was written and is not readable afterwards.')
      }

      await tx.insert(documentLines).values(
        moved.lines.map((line, index) => ({
          tenantId: identity.tenantId,
          documentId: created.id,
          position: index + 1,
          ...line,
        })),
      )

      return created
    })
  }

  /**
   * Cancelling an invoice, section 4.2 and leading decision 4: an issued
   * invoice is never changed and never deleted, it is cancelled by an invoice
   * of its own that turns every figure round, and both stay in the books.
   *
   * One step and one transaction, like issuing. The cancellation is made, its
   * lines are written as the mirror of the invoice's, its mandatory details
   * are checked, it gets the next number of the invoice sequence and its
   * snapshot, and the invoice becomes `cancelled`. A failure anywhere takes all
   * of it back and leaves no hole in the numbers. What it says comes out of
   * the invoice's own snapshot, see `cancellationOf`.
   *
   * Its right is the right to issue: a cancellation is a booking as much as
   * the invoice was, and a technician writes neither.
   *
   * Not while another issued invoice builds on this one. A progress invoice
   * that a later invoice deducted is part of that invoice's figures, and
   * cancelling it from under it would leave the later one deducting something
   * that no longer stands. The later one goes first.
   *
   * The transaction marks itself with `app.cancelling`, the one mark the
   * database accepts for making a document of this kind; see migration 0016.
   */
  @Post(':id/cancellation')
  @RequiresPermission('document.issue')
  async cancel(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const given = typeof body === 'object' && body !== null ? body : {}
    const reversing = 'reversing' in given ? given.reversing : undefined
    const credits = 'credits' in given ? given.credits : undefined
    const claims = 'claims' in given ? given.claims : undefined

    return this.database.forTenant(identity, (tx) =>
      cancelInvoice(tx, identity, id, { reversing, credits, claims }),
    )
  }

  /**
   * What the next number will be. The client shows it while somebody is still
   * writing the document, and it is a preview and not a promise: whoever
   * issues first takes it, and the next one moves on. It is built by the same
   * function that builds the real one, so the two cannot drift apart.
   */
  @Get('next-number/:kind')
  @RequiresPermission('document.read')
  async nextNumber(@CurrentIdentity() identity: RequestIdentity, @Param('kind') kind: string) {
    if (!(documentKinds as readonly string[]).includes(kind)) {
      throw new BadRequestException(`Unbekannte Belegart: ${kind}`)
    }

    const key = numberRangeOf(kind as DocumentKind)

    return this.database.forTenant(identity, async (tx) => {
      const [range] = await tx
        .select()
        .from(numberRanges)
        .where(and(eq(numberRanges.tenantId, identity.tenantId), eq(numberRanges.key, key)))

      const pattern = range?.pattern ?? defaultPatterns[key]
      const counter = range?.nextValue ?? 1

      return {
        preview: numberFromPattern(pattern, { counter, year: yearInGermany() }),
        pattern,
      }
    })
  }

  /**
   * Only a draft, and the database says so too. A document that has been
   * issued is cancelled, never removed, not even by marking it: that is
   * leading decision 4, and the trigger on the table refuses it whichever way
   * somebody comes. A draft of one's own goes with the right to write
   * documents, somebody else's only with `document.delete` (#786). Marked and
   * kept in the change log, as the GoBD ask of a deletion (Rz. 59 and 110).
   */
  @Delete(':id')
  @RequiresPermission('document.write')
  async remove(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    return this.database.forTenant(identity, async (tx) => {
      const [draft] = await tx
        .select({ status: documents.status, createdBy: documents.createdBy })
        .from(documents)
        .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))
        .for('update')

      if (
        draft !== undefined &&
        draft.status === 'draft' &&
        !mayDeleteDraft(draft, identity.userId, (right) => isAllowed(identity, right))
      ) {
        throw new ForbiddenException(notOwnDraft)
      }

      const [removed] = await tx
        .update(documents)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(documents.id, id as DocumentId),
            eq(documents.status, 'draft'),
            isNull(documents.deletedAt),
          ),
        )
        .returning()

      if (removed) {
        return removed
      }

      // The same two answers as a refused change: not there, or there and
      // past the point where it could be removed, with the sentence why.
      const [existing] = await tx
        .select({ kind: documents.kind, status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))

      const reason = existing ? whyFixed(existing) : null

      if (reason === null) {
        throw new NotFoundException()
      }

      throw new ConflictException(reason)
    })
  }
}

type DocumentRow = typeof documents.$inferSelect

/**
 * An invoice as it is issued: with the day of its issue as its date (#1039).
 * An invoice states the day it was issued on (§ 14 Abs. 4 Satz 1 Nr. 3 UStG),
 * and a draft keeps the date it was written with or given, which can be a
 * day before or ahead. So the date is set to today in Germany, in the
 * transaction and under the lock of the issuing, before anything is read
 * that goes by it: the payment term, the statement of cash accounting, and
 * the rate of an invoice without a day of work. A recurring invoice a lead
 * made ahead of its period is dated on that day as well: the period of
 * service on it says what it is for. A reminder (#328) is dated on the day
 * it goes out as well: its interest runs up to its date, and the day it asks
 * payment by moves with it, by as many days as its draft lay. Any other
 * document keeps its date; the duty is the invoice's, and a quote or a report
 * is dated as written.
 */
async function datedForIssue(
  tx: TenantTransaction,
  document: DocumentRow,
  today: IsoDate,
): Promise<DocumentRow> {
  // Only a draft: an invoice a customer signed in a version before 0.6.3 is
  // fixed, and issuing it is all that is left (#1039, the review).
  const reminder = document.kind === 'dunning_notice'

  if (!(isInvoice(document.kind) || reminder) || document.status !== 'draft') {
    return document
  }

  if (document.documentDate === today) {
    return document
  }

  if (reminder) {
    await movedTerm(tx, document.id as DocumentId, document.documentDate as IsoDate, today)
    // The one change of a reminder's head outside the Mahnwesen (0185).
    await tx.execute(sql`select set_config('app.dating_reminder', 'on', true)`)
  }

  const [dated] = await tx
    .update(documents)
    .set({ documentDate: today })
    .where(eq(documents.id, document.id))
    .returning()

  if (reminder) {
    await tx.execute(sql`select set_config('app.dating_reminder', '', true)`)
  }

  return dated ?? document
}

/**
 * Refuses to issue a draft whose kind no longer follows its predecessor
 * (#129): a draft keeps the link its route made, and its kind can change
 * after, a Rechnungskorrektur into a second final invoice behind the first
 * (#330), which would take off its progress invoices again. Checked here,
 * where every way to a document passes, the exchange with a device as well.
 * A cancellation is issued by its own route and never comes here.
 */
async function checkSuccessor(tx: TenantTransaction, draft: DocumentRow): Promise<void> {
  if (draft.predecessorDocumentId === null) {
    return
  }

  const [predecessor] = await tx
    .select({ kind: documents.kind })
    .from(documents)
    .where(eq(documents.id, draft.predecessorDocumentId))

  if (predecessor && !successorsOf(predecessor.kind).includes(draft.kind)) {
    throw new UnprocessableEntityException(
      `Aus einem Beleg der Art ${documentTitle(predecessor.kind)} entsteht keine ` +
        `${documentTitle(draft.kind)}.`,
    )
  }
}

/**
 * Refuses the correction of a progress invoice that a later invoice of its
 * chain takes off already (#330): the final invoice took off what it asked
 * for then, and a cumulative progress invoice what it billed. A correction now
 * would leave that taking off wrong. What does not add up any more, a
 * correction of the invoice that took it off puts right.
 */
async function refuseTakenOff(
  tx: TenantTransaction,
  invoice: Pick<DocumentRow, 'kind' | 'number'>,
): Promise<void> {
  if (invoice.kind !== 'progress_invoice' || invoice.number === null) {
    return
  }

  const { rows } = await tx.execute<{ kind: DocumentKind; number: string | null }>(sql`
    select d.kind, d.number
      from documents d
      join document_snapshots s on s.document_id = d.id
     where d.kind in ('final_invoice', 'progress_invoice') and d.status = 'issued'
       and d.deleted_at is null
       and s.content -> 'deductions' @> ${JSON.stringify([{ number: invoice.number }])}::jsonb
     limit 1`)
  const later = rows[0]

  if (later) {
    // Taking a progress invoice off, a final invoice is a Schlussrechnung.
    const named =
      `${later.kind === 'final_invoice' ? 'Schlussrechnung' : 'Abschlagsrechnung'} ${later.number ?? ''}`.trim()

    throw new ConflictException(
      `Die ${named} zieht die Abschlagsrechnung ${invoice.number} schon ab. Was nicht mehr ` +
        `stimmt, korrigiert deshalb eine Rechnungskorrektur der ${named}.`,
    )
  }
}

/**
 * What a Rechnungskorrektur has to be before it is issued (#330): a
 * correction of an invoice that is still issued and not taken off by a later
 * one, for its customer, under its treatment of the tax and with its time of
 * work, that lessens what the invoice asks for, and takes back no more than it
 * still asks for after the corrections issued before and a cash discount
 * granted, as a whole and at each rate. The invoice is locked already: the
 * route of issuing locks the chain of every draft.
 */
async function checkCorrection(
  tx: TenantTransaction,
  correction: DocumentRow,
  content: DocumentContent,
): Promise<void> {
  // Locked for no key update: two corrections of the same invoice wait for
  // each other, and so do a payment, a cancellation and the invoice that
  // takes it off, which lock it for update or share. A key share, which the
  // issue holds on its chain and a file of the invoice takes, goes through,
  // so that neither waits on the other in a circle.
  const [invoice] =
    correction.predecessorDocumentId === null
      ? []
      : await tx
          .select()
          .from(documents)
          .where(
            and(eq(documents.id, correction.predecessorDocumentId), isNull(documents.deletedAt)),
          )
          .for('no key update')

  if (!invoice || !isCancellable(invoice.kind)) {
    throw new UnprocessableEntityException(
      'Eine Rechnungskorrektur gehört zu einer Rechnung, und diese gibt es nicht mehr.',
    )
  }

  const named = `${documentTitle(invoice.kind)} ${invoice.number ?? ''}`.trim()

  if (invoice.status !== 'issued') {
    throw new ConflictException(
      `Die ${named} ist storniert. Eine stornierte Rechnung wird nicht mehr korrigiert.`,
    )
  }

  await refuseTakenOff(tx, invoice)

  // Its credit goes to the payments of the invoice's customer (#330).
  if (correction.customerId !== invoice.customerId) {
    throw new UnprocessableEntityException(
      `Die Rechnungskorrektur geht an den Kunden der ${named}, die sie korrigiert.`,
    )
  }

  if (content.taxTreatment !== invoice.taxTreatment) {
    throw new UnprocessableEntityException(
      `Die Rechnungskorrektur rechnet die Umsatzsteuer wie die ${named}, die sie korrigiert.`,
    )
  }

  // The day of the supply is the invoice's: it decides the rate of the tax,
  // and the tax is lessened as it was charged (section 17 (1) UStG).
  if ((correction.serviceUntil ?? correction.serviceFrom) !== suppliedOn(invoice)) {
    throw new UnprocessableEntityException(
      `Die Rechnungskorrektur hat den Leistungszeitraum der ${named}, die sie korrigiert.`,
    )
  }

  if (content.billed.grossCents >= 0) {
    throw new UnprocessableEntityException(
      'Eine Rechnungskorrektur mindert, was die Rechnung fordert: Ihr Gesamtbetrag ist kleiner ' +
        'als null. Die Beträge der Positionen tragen ein Minus.',
    )
  }

  // What the invoice asks for, less the corrections issued before this one,
  // each as it was frozen, and less a cash discount granted (#329), which no
  // release gives back: in all and at each rate. The correction reckoned its
  // tax against the same (#1250).
  const { asked, discount, byRate: askedAt } = await leftOfInvoice(tx, invoice.id, correction.id)
  const left = asked - discount

  if (-content.billed.grossCents > left) {
    throw new UnprocessableEntityException(
      `Die Rechnungskorrektur nimmt ${centsFormat.format(-content.billed.grossCents / 100)} zurück, die ${named} ` +
        `fordert nach ihren Korrekturen${discount > 0 ? ' und dem gewährten Skonto' : ''} aber nur noch ` +
        `${centsFormat.format(left / 100)}.`,
    )
  }

  // And at each rate no more than the invoice asks for at it: the tax of a
  // supply is lessened as it was charged (section 17 (1) UStG), and a rate
  // the invoice does not have is lessened nowhere. Net, tax and gross each.
  for (const entry of content.billed.byRate) {
    const there = askedAt.get(entry.rate) ?? { net: 0, tax: 0, gross: 0 }
    const rate = `${(entry.basisPoints / 100).toLocaleString('de-DE')} %`

    // A rate the invoice does not have is no supply it charged: neither
    // lessened nor added to there, with whatever sign.
    if (!askedAt.has(entry.rate)) {
      throw new UnprocessableEntityException(
        `Die Rechnungskorrektur rechnet Positionen zu ${rate}, die ${named} hat zu diesem Satz keine. ` +
          'Eine Korrektur bleibt bei den Steuersätzen der Rechnung.',
      )
    }

    if (-entry.grossCents > there.gross) {
      throw new UnprocessableEntityException(
        `Die Rechnungskorrektur mindert zu ${rate} ${centsFormat.format(-entry.grossCents / 100)}, die ` +
          `${named} fordert zu diesem Satz nach ihren Korrekturen aber nur noch ` +
          `${centsFormat.format(there.gross / 100)}.`,
      )
    }

    if (-entry.taxCents > there.tax || -entry.netCents > there.net) {
      throw new UnprocessableEntityException(
        `Die Rechnungskorrektur mindert zu ${rate} ${centsFormat.format(-entry.netCents / 100)} Entgelt und ` +
          `${centsFormat.format(-entry.taxCents / 100)} Umsatzsteuer, die ${named} weist zu diesem Satz nach ` +
          `ihren Korrekturen aber nur noch ${centsFormat.format(there.net / 100)} Entgelt und ` +
          `${centsFormat.format(there.tax / 100)} Umsatzsteuer aus.`,
      )
    }
  }
}

/**
 * The day of the supply of an invoice, which a Rechnungskorrektur keeps as
 * the end of its time of work (#330): the day of the maintenance a recurring
 * invoice names, the end of its period, its first day, or its date.
 */
function suppliedOn(
  invoice: Pick<DocumentRow, 'supplyOn' | 'serviceFrom' | 'serviceUntil' | 'documentDate'>,
): string {
  return invoice.supplyOn ?? invoice.serviceUntil ?? invoice.serviceFrom ?? invoice.documentDate
}

/** A report the customer signed and nobody issued yet, which a signature fixed without a number. */
function isSignedReport(document: Pick<DocumentRow, 'kind' | 'status'>): boolean {
  return document.status === 'signed' && document.kind === 'time_and_material_report'
}

/**
 * Cancels an issued invoice (#74): the cancellation invoice with every figure
 * turned round, issued at once, and the invoice cancelled, in the transaction
 * of the caller. The route of the cancellation calls it, and so does laying
 * the period of a recurring invoice out again (#1037).
 */
export async function cancelInvoice(
  tx: TenantTransaction,
  identity: RequestIdentity,
  id: string,
  /**
   * The payments whoever cancels confirmed the cancellation takes along, and
   * the credit each held when it was shown, by id.
   */
  confirmed: {
    readonly reversing?: unknown
    readonly credits?: unknown
    readonly claims?: unknown
  } = {},
): Promise<DocumentRow> {
  // A reminder of the Mahnwesen is cancelled by a cancellation of its own
  // (#1261), on the same route and with the same right. Asked before the lock
  // below: the reminder locks itself together with its invoices. A kind never
  // changes once the document is issued.
  const [peeked] = await tx
    .select({ kind: documents.kind, status: documents.status })
    .from(documents)
    .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))

  if (peeked?.kind === 'dunning_notice') {
    // A draft is refused before anything is locked: its issuing locks the
    // reminder and then its invoices, the other way round, and the two would
    // wait for each other. A reminder issued meanwhile is asked again.
    if (peeked.status === 'draft') {
      throw new ConflictException(
        'Ein Entwurf wird nicht storniert, sondern gelöscht: er steht noch in keinen Büchern.',
      )
    }

    return cancelReminder(tx, identity, id as DocumentId)
  }

  // Locked before the checks below, which guard state that others write:
  // issuing a successor reads this invoice with a share lock and a
  // payment locks it for update, so the cancellation waits for them or
  // they wait for it, and whichever comes second sees what the first left.
  const [original] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, id as DocumentId), isNull(documents.deletedAt)))
    .for('update')

  if (!original) {
    throw new NotFoundException()
  }

  if (original.kind === 'cancellation_invoice') {
    throw new BadRequestException(
      'Eine Stornorechnung wird nicht storniert. Soll die Leistung wieder berechnet werden, ' +
        'entsteht dafür eine neue Rechnung.',
    )
  }

  if (!isCancellable(original.kind)) {
    throw new BadRequestException(
      'Storniert wird nur eine Rechnung. Ein anderer Beleg, der nicht mehr gilt, wird durch ' +
        'einen neuen ersetzt.',
    )
  }

  if (original.status === 'draft') {
    throw new ConflictException(
      'Ein Entwurf wird nicht storniert, sondern gelöscht: er steht noch in keinen Büchern.',
    )
  }

  if (original.status !== 'issued') {
    throw new ConflictException('Die Rechnung ist schon storniert.')
  }

  const [later] = await tx
    .select({ kind: documents.kind, number: documents.number })
    .from(documents)
    .where(
      and(
        eq(documents.predecessorDocumentId, original.id),
        eq(documents.status, 'issued'),
        // A correction names the invoice without building on it (#330); it
        // is refused below with a sentence of its own.
        ne(documents.kind, 'credit_note'),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1)

  if (later) {
    // A final invoice that builds on this one takes it off, which is what
    // makes it a Schlussrechnung (#132).
    const title = later.kind === 'final_invoice' ? 'Schlussrechnung' : documentTitle(later.kind)

    throw new ConflictException(
      `Auf diese Rechnung baut die ${title} ${later.number ?? ''} auf. ` +
        'Erst jene stornieren, dann diese.',
    )
  }

  // An invoice that bills a recurring invoice again (#1239) after which a
  // later one was made, issued after it or waiting as a draft: the later one
  // goes first, or the days of this one would stay unbilled behind the end
  // the later one sets (#1248). Later by when it was issued, not by its
  // period, which the office may change in a draft. The route that makes the
  // later one reads this one for share, so the two wait for each other.
  if (original.rebilledInvoiceId !== null) {
    const [after] = await tx
      .select({ number: documents.number })
      .from(documents)
      .where(
        and(
          eq(documents.rebilledInvoiceId, original.rebilledInvoiceId),
          isNull(documents.deletedAt),
          ne(documents.id, original.id),
          or(
            eq(documents.status, 'draft'),
            and(
              eq(documents.status, 'issued'),
              // Compared in the database, to the microsecond it keeps.
              sql`${documents.issuedAt} > (select d.issued_at from documents d where d.id = ${original.id})`,
            ),
          ),
        ),
      )
      .limit(1)

    if (after) {
      throw new ConflictException(
        `Nach dieser Rechnung berechnet die Rechnung ${after.number ?? '(Entwurf)'} die folgenden Tage der Dauerrechnung wieder. ` +
          'Erst jene stornieren oder den Entwurf löschen, dann diese.',
      )
    }
  }

  // A correction issued on it lessened it already (#330). The cancellation
  // mirrors the whole invoice and would take that part back a second time,
  // and a correction is never cancelled: what is still wrong, another
  // correction puts right.
  const [corrected] = await tx
    .select({ number: documents.number })
    .from(documents)
    .where(
      and(
        eq(documents.predecessorDocumentId, original.id),
        eq(documents.kind, 'credit_note'),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1)

  if (corrected) {
    throw new ConflictException(
      `Zu dieser Rechnung gibt es die Rechnungskorrektur ${corrected.number ?? ''}. Eine ` +
        'korrigierte Rechnung wird nicht storniert: Was noch nicht stimmt, korrigiert eine ' +
        'weitere Rechnungskorrektur.',
    )
  }

  const onIt = await tx
    .selectDistinct({
      id: payments.id,
      receivedOn: payments.receivedOn,
      amountCents: payments.amountCents,
      account: payments.account,
    })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(and(eq(paymentAllocations.documentId, original.id), isNull(payments.reversedAt)))
    .orderBy(asc(payments.id))
  // A payment that paid a progress invoice this final invoice takes off as
  // well can go back only once the final invoice is cancelled, and the final
  // invoice only once its payments went back (#327). The cancellation takes
  // such a payment along, when whoever cancels confirms it by name and may
  // write payments; every other one goes back first, as before.
  const along = await paymentsTakenOffBy(
    tx,
    original,
    onIt.map((payment) => payment.id),
  )
  const paid = onIt.some((payment) => !along.has(payment.id))
  const bound = onIt.filter((payment) => along.has(payment.id))
  let takenAlong: Awaited<ReturnType<typeof withCredits<(typeof bound)[number]>>> = []

  if (!paid && bound.length > 0) {
    if (!isAllowed(identity, 'payment.write')) {
      throw new ForbiddenException(
        'Mit dieser Schlussrechnung gehen Zahlungen zurück. Das darf, wer Zahlungen erfassen darf.',
      )
    }

    // Everything the reversal below locks, locked now, before anything is
    // written, and without waiting: the customer, the other invoices of these payments in
    // the order of their keys, then the payments, the order in which
    // recording, setting off and paying back lock them. Locked only in the
    // reversal, after this final invoice, the number of the cancellation
    // and its first write, a payment on one of them at the same moment
    // could close a circle. Held by another, the cancellation asks to be
    // tried again.
    // A payment in cash is recorded again with lines of the cash book (#336),
    // which holds the book before it locks invoices and payments. Asked for
    // without waiting, like the rows below: this final invoice is locked
    // already, and a line of the book on it would wait for it the other way round.
    if (
      bound.some((payment) => payment.account !== 'bank') &&
      !(await triedCashBook(tx, identity.tenantId))
    ) {
      throw new ConflictException(
        'Das Kassenbuch wird gerade beschrieben. Das Storno gleich noch einmal versuchen.',
      )
    }

    await lockAlong(tx, original.id, bound)

    // Kept by another final invoice as well, a payment goes back only after
    // that one: refused now, under the lock of its progress invoices, before
    // this cancellation writes anything or waits for a cancellation of that
    // final invoice, which books on the payment too.
    for (const payment of bound) {
      const kept = await keptByFinal(tx, payment.id, original.number)

      if (kept !== null) {
        throw new UnprocessableEntityException(kept)
      }
    }

    // The credit each holds, read under the lock of the payment: the office
    // confirms exactly this, and what was set off or paid back since it was
    // asked asks again with the credit of now.
    takenAlong = await withCredits(tx, bound)

    const shownCredits =
      typeof confirmed.credits === 'object' && confirmed.credits !== null
        ? (confirmed.credits as Record<string, unknown>)
        : {}
    // The claims that open again with them (#1318): one covered since it was
    // asked, with as much released by a correction, leaves the credit as it was.
    const shownClaims =
      typeof confirmed.claims === 'object' && confirmed.claims !== null
        ? (confirmed.claims as Record<string, unknown>)
        : {}
    const named = Array.isArray(confirmed.reversing)
      ? new Set((confirmed.reversing as unknown[]).map((each) => String(each).toLowerCase()))
      : null

    if (
      named === null ||
      named.size !== takenAlong.length ||
      takenAlong.some(
        (payment) =>
          !named.has(payment.id.toLowerCase()) ||
          shownCredits[payment.id] !== payment.creditCents ||
          (shownClaims[payment.id] ?? 0) !== reopenedCents(payment),
      )
    ) {
      throw new ConflictException({
        message: takenAlongSentence(takenAlong),
        reversing: takenAlong.map((payment) => payment.id),
        credits: Object.fromEntries(takenAlong.map((payment) => [payment.id, payment.creditCents])),
        claims: Object.fromEntries(
          takenAlong.map((payment) => [payment.id, reopenedCents(payment)]),
        ),
      })
    }
  }

  if (paid) {
    // Money that came in on a cancelled invoice would count nowhere: a
    // final invoice passes a cancelled progress invoice over (#189). It
    // belongs to the invoice that replaces this one, and somebody who
    // knows moves it there, rather than the cancellation guessing. What a
    // cancellation of a paid invoice does to the tax until the money goes
    // back (section 17 UStG) comes with the correction of invoices (#330).
    throw new ConflictException(
      'Auf diese Rechnung sind Zahlungen erfasst. Eine stornierte Rechnung zählt nirgends ' +
        'mehr mit, deshalb die Zahlungen vor dem Stornieren stornieren und an der Rechnung ' +
        'erfassen, die diese ersetzt. Das Storno nimmt jede Zahlung ganz zurück, auch was sie ' +
        'an anderen Rechnungen bezahlt hat; das wird mit ihr neu erfasst.',
    )
  }

  const [snapshot] = await tx
    .select({ content: documentSnapshots.content })
    .from(documentSnapshots)
    .where(eq(documentSnapshots.documentId, original.id))

  if (!snapshot) {
    throw new UnprocessableEntityException(
      'Für diese Rechnung ist nicht festgehalten, was sie gestellt hat, deshalb lässt sich ' +
        'ihr Spiegel nicht schreiben.',
    )
  }

  // One moment for the date, the number and the issue, so that a
  // cancellation made around midnight does not carry the day before its
  // issue (#1039, the review).
  const issuedAt = new Date()
  const documentDate = todayInGermany(issuedAt)
  const content = cancellationOf(currentContent(snapshot.content), {
    number: null,
    documentDate,
    issuer: await issuerOf(tx, identity.tenantId),
  })
  // Not held back for the e-invoice, unlike an invoice: a cancellation that
  // cannot be written leaves an invoice standing that should not stand,
  // which is worse than a cancellation whose e-invoice lacks a value. It
  // names the same customer as the invoice, so on that side it lacks at
  // most what the invoice lacked, and the office sees it on its screen.
  const missing = missingDetails(shippedRules, content)

  if (missing.length > 0) {
    throw lacking(missing)
  }

  await tx.execute(sql`select set_config('app.cancelling', 'on', true)`)

  const [created] = await tx
    .insert(documents)
    .values({
      tenantId: identity.tenantId,
      createdBy: identity.userId,
      customerId: original.customerId,
      jobId: original.jobId,
      siteId: original.siteId,
      installationId: original.installationId,
      predecessorDocumentId: original.id,
      kind: 'cancellation_invoice',
      documentDate,
      serviceFrom: original.serviceFrom,
      serviceUntil: original.serviceUntil,
      // The day of the maintenance its invoice paid for (#1037).
      supplyOn: original.supplyOn,
      subject: original.subject,
      taxTreatment: original.taxTreatment,
    })
    .returning()

  if (!created) {
    throw new Error('The cancellation was written and is not readable afterwards.')
  }

  const lines = await tx
    .select()
    .from(documentLines)
    .where(and(eq(documentLines.documentId, original.id), isNull(documentLines.deletedAt)))
    .orderBy(asc(documentLines.position), asc(documentLines.id))

  if (lines.length > 0) {
    await tx.insert(documentLines).values(
      lines.map((line) => ({
        tenantId: identity.tenantId,
        documentId: created.id,
        kind: line.kind,
        position: line.position,
        designation: line.designation,
        description: line.description,
        // The mirror: the quantity turned round, the price as it was, so
        // the total comes out turned round by the same arithmetic.
        quantityMilli: -line.quantityMilli || 0,
        unit: line.unit,
        unitPriceCents: line.unitPriceCents,
        priceBase: line.priceBase,
        vatRate: line.vatRate,
        netCents: -line.netCents || 0,
      })),
    )
  }

  const number = await assignDocumentNumber(tx, identity.tenantId, 'cancellation_invoice', issuedAt)

  const [issued] = await tx
    .update(documents)
    .set({ status: 'issued', number, issuedAt, issuedBy: identity.userId, updatedAt: issuedAt })
    .where(and(eq(documents.id, created.id), eq(documents.status, 'draft')))
    .returning()

  await tx.insert(documentSnapshots).values({
    tenantId: identity.tenantId,
    documentId: created.id,
    content: await withStoredPictures(tx, identity.tenantId, { ...content, number }),
  })

  // The status and nothing else, which is exactly what the trigger on the
  // table lets through for an issued document. Checked on `issued` again:
  // two cancellations of the same invoice at the same moment would both
  // have passed the check above, and the second finds nothing to cancel
  // here and takes its own cancellation back with it.
  const [cancelled] = await tx
    .update(documents)
    .set({ status: 'cancelled', updatedAt: issuedAt })
    .where(
      and(
        eq(documents.id, original.id),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
      ),
    )
    .returning({ id: documents.id })

  if (!issued || !cancelled) {
    throw new ConflictException('Die Rechnung ist inzwischen storniert worden.')
  }

  // The booking of the invoice reversed with its cancellation (#322).
  await booked('Die Rechnung lässt sich nicht stornieren und bleibt deshalb, wie sie ist', () =>
    reverseDocumentBooking(tx, identity.tenantId, original.id, {
      id: issued.id,
      documentDate: issued.documentDate,
    }),
  )

  // Then the payments it took along, now that it takes nothing off any more.
  // One in cash is recorded again as the customer's credit, with its lines in
  // the cash book (#336): the cancellation moves no cash, which may be at the
  // bank by now.
  for (const payment of takenAlong) {
    try {
      if (payment.account === 'bank') {
        await reversePayment(tx, identity.tenantId, payment.id, documentDate)
      } else {
        await rebookCashPayment(
          tx,
          identity.tenantId,
          payment.id,
          documentDate,
          original.number ?? '',
        )
      }
    } catch (error) {
      if (error instanceof PaymentRefused || error instanceof CashBookRefused) {
        throw new UnprocessableEntityException(error.message)
      }

      throw error
    }
  }

  return withIssuedTotals(tx, issued)
}

/**
 * Cancels an issued reminder of the Mahnwesen (#1261): a cancellation of its
 * own with the next number of the reminders, that turns round what the
 * reminder asked for on top of its invoices, reverses its booking and takes
 * its claim out of the open items. The reminder is `cancelled` from then on,
 * and the Mahnwesen reads only issued ones: it no longer counts as a level
 * reached, for the default it began, or for the interest and the flat sum it
 * asked for.
 *
 * Not while a later reminder of one of its invoices stands, issued after it
 * or waiting as a draft. That one was written on what this one did, its level
 * and the interest from this one's date, and would stand on something that no
 * longer counts; it goes first, as a final invoice goes before the progress
 * invoice it takes off. Nor while payments are recorded on it: they go back
 * first, as on an invoice.
 *
 * The reminder and its invoices are locked together, in the order of their
 * keys, as recording a payment locks the documents it goes to. And with NO
 * KEY UPDATE: that waits for a payment, the issuing of a reminder and another
 * cancellation, which lock for update, and lets the check of a foreign key
 * through, such as the first file of the reminder being kept meanwhile.
 */
async function cancelReminder(
  tx: TenantTransaction,
  identity: RequestIdentity,
  id: DocumentId,
): Promise<DocumentRow> {
  // What an issued reminder names does not change any more (0185); a draft
  // is refused below whatever it names.
  const invoiceIds = (
    await tx
      .select({ invoiceId: dunningNoticeInvoices.invoiceId })
      .from(dunningNoticeInvoices)
      .where(eq(dunningNoticeInvoices.documentId, id))
  ).map((row) => row.invoiceId)

  const locked = await tx
    .select()
    .from(documents)
    .where(inArray(documents.id, [id, ...invoiceIds]))
    .orderBy(asc(documents.id))
    .for('no key update')
  const original = locked.find((row) => row.id === id && row.deletedAt === null)

  if (!original || original.kind !== 'dunning_notice') {
    throw new NotFoundException()
  }

  if (original.status === 'draft') {
    throw new ConflictException(
      'Ein Entwurf wird nicht storniert, sondern gelöscht: er steht noch in keinen Büchern.',
    )
  }

  if (original.status !== 'issued') {
    throw new ConflictException('Die Mahnung ist schon storniert.')
  }

  if (invoiceIds.length > 0) {
    // With its invoices locked, a reminder of them issued at this moment
    // waited for the cancellation, or the cancellation for it, and the second
    // sees what the first left.
    const [after] = await tx
      .select({ number: documents.number, status: documents.status })
      .from(dunningNoticeInvoices)
      .innerJoin(documents, eq(documents.id, dunningNoticeInvoices.documentId))
      .where(
        and(
          inArray(dunningNoticeInvoices.invoiceId, invoiceIds),
          ne(documents.id, original.id),
          eq(documents.kind, 'dunning_notice'),
          isNull(documents.deletedAt),
          or(
            eq(documents.status, 'draft'),
            and(
              eq(documents.status, 'issued'),
              // Compared in the database, to the microsecond it keeps.
              sql`${documents.issuedAt} > (select d.issued_at from documents d where d.id = ${original.id})`,
            ),
          ),
        ),
      )
      .limit(1)

    if (after) {
      throw new ConflictException(
        after.status === 'draft'
          ? 'Zu einer der gemahnten Rechnungen liegt der Entwurf einer weiteren Mahnung. Erst den ' +
              'Entwurf löschen, dann diese Mahnung stornieren.'
          : `Nach dieser Mahnung ist zu einer ihrer Rechnungen die Mahnung ${after.number ?? ''} ` +
              'festgeschrieben worden, und sie baut auf dieser auf. Erst jene stornieren, dann diese.',
      )
    }
  }

  const [paid] = await tx
    .select({ id: payments.id })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(and(eq(paymentAllocations.documentId, original.id), isNull(payments.reversedAt)))
    .limit(1)

  if (paid) {
    throw new ConflictException(
      'Auf diese Mahnung sind Zahlungen erfasst. Eine stornierte Mahnung zählt nirgends mehr ' +
        'mit, deshalb die Zahlungen vor dem Stornieren stornieren und dort erfassen, wohin sie ' +
        'gehören.',
    )
  }

  const [snapshot] = await tx
    .select({ content: documentSnapshots.content })
    .from(documentSnapshots)
    .where(eq(documentSnapshots.documentId, original.id))

  if (!snapshot) {
    throw new UnprocessableEntityException(
      'Für diese Mahnung ist nicht festgehalten, was sie verlangt hat, deshalb lässt sich ihr ' +
        'Storno nicht schreiben.',
    )
  }

  // One moment for the date, the number and the issue (#1039).
  const issuedAt = new Date()
  const documentDate = todayInGermany(issuedAt)
  const content = reminderCancellationOf(currentContent(snapshot.content), {
    number: null,
    documentDate,
    issuer: await issuerOf(tx, identity.tenantId),
  })

  await tx.execute(sql`select set_config('app.cancelling', 'on', true)`)

  const [created] = await tx
    .insert(documents)
    .values({
      tenantId: identity.tenantId,
      createdBy: identity.userId,
      customerId: original.customerId,
      predecessorDocumentId: original.id,
      kind: 'dunning_cancellation',
      documentDate,
      subject: original.subject,
      taxTreatment: original.taxTreatment,
    })
    .returning()

  if (!created) {
    throw new Error('The cancellation was written and is not readable afterwards.')
  }

  const number = await assignDocumentNumber(tx, identity.tenantId, 'dunning_cancellation', issuedAt)

  const [issued] = await tx
    .update(documents)
    .set({ status: 'issued', number, issuedAt, issuedBy: identity.userId, updatedAt: issuedAt })
    .where(and(eq(documents.id, created.id), eq(documents.status, 'draft')))
    .returning()

  await tx.insert(documentSnapshots).values({
    tenantId: identity.tenantId,
    documentId: created.id,
    content: await withStoredPictures(tx, identity.tenantId, { ...content, number }),
  })

  // The status and nothing else; checked on `issued` again, as for an invoice.
  const [cancelled] = await tx
    .update(documents)
    .set({ status: 'cancelled', updatedAt: issuedAt })
    .where(
      and(
        eq(documents.id, original.id),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
      ),
    )
    .returning({ id: documents.id })

  if (!issued || !cancelled) {
    throw new ConflictException('Die Mahnung ist inzwischen storniert worden.')
  }

  await booked('Die Mahnung lässt sich nicht stornieren und bleibt deshalb, wie sie ist', () =>
    reverseDocumentBooking(tx, identity.tenantId, original.id, {
      id: issued.id,
      documentDate: issued.documentDate,
    }),
  )

  return withIssuedTotals(tx, issued)
}

/**
 * Of the payments on a final invoice, those that paid a progress invoice it
 * takes off as well, by id. Empty for every other kind of invoice.
 */
async function paymentsTakenOffBy(
  tx: TenantTransaction,
  invoice: DocumentRow,
  paymentIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (invoice.kind !== 'final_invoice' || paymentIds.length === 0) {
    return new Set()
  }

  const rows = await tx.execute<{ payment_id: string }>(sql`
    select distinct a.payment_id
      from payment_allocations a
      join documents p on p.id = a.document_id
      join document_snapshots s on s.document_id = ${invoice.id}
      cross join lateral jsonb_array_elements(
        case jsonb_typeof(s.content -> 'deductions') when 'array' then s.content -> 'deductions' else '[]'::jsonb end
      ) d
     where a.payment_id in (${sql.join(
       paymentIds.map((id) => sql`${id}`),
       sql`, `,
     )})
       and p.kind = 'progress_invoice' and p.number = d ->> 'number'`)

  return new Set(rows.rows.map((row) => row.payment_id))
}

/**
 * Locks the customer of payments a cancellation takes along, their other
 * invoices, then the payments and the claims they cover, without waiting;
 * held by another, it asks to be tried again.
 */
async function lockAlong(
  tx: TenantTransaction,
  invoiceId: string,
  along: readonly { readonly id: string }[],
): Promise<void> {
  const ids = along.map((payment) => payment.id)
  const busy = (error: unknown): never => {
    throw databaseCode(error) === '55P03'
      ? new ConflictException(
          'Gleichzeitig wird an dieser Zahlung, einer ihrer Rechnungen oder dem Kunden gearbeitet. ' +
            'Bitte gleich noch einmal stornieren.',
        )
      : error
  }

  // As reversing a payment locks him (#1318). Shared, it waits for every
  // change of the customer, also of his phone number, and such a change waits
  // for the counters of the business, which this cancellation holds from its
  // first write on.
  await tx
    .select({ id: customers.id })
    .from(customers)
    .where(
      inArray(
        customers.id,
        tx
          .select({ id: payments.customerId })
          .from(payments)
          .where(inArray(payments.id, ids as never[])),
      ),
    )
    .orderBy(asc(customers.id))
    .for('share', { noWait: true })
    .catch(busy)

  const theirs = await tx
    .select({ id: paymentAllocations.documentId })
    .from(paymentAllocations)
    .where(inArray(paymentAllocations.paymentId, ids as never[]))
  const others = [
    ...new Set(theirs.flatMap((row) => (row.id !== null && row.id !== invoiceId ? [row.id] : []))),
  ]

  if (others.length > 0) {
    await tx
      .select({ id: documents.id })
      .from(documents)
      .where(inArray(documents.id, others as never[]))
      .orderBy(asc(documents.id))
      .for('update', { noWait: true })
      .catch(busy)
  }

  await tx
    .select({ id: payments.id })
    .from(payments)
    .where(inArray(payments.id, ids as never[]))
    .orderBy(asc(payments.id))
    .for('no key update', { noWait: true })
    .catch(busy)

  // The claims they cover (#1318) as well: a payment in cash covers them again
  // once it is recorded again, after the first write, while whoever records
  // money for one of them holds it and waits for the counters of the business.
  // Read under the lock of the payments, so that no set-off adds one.
  const claims = await tx
    .selectDistinct({ id: paymentAllocations.claimPaymentId })
    .from(paymentAllocations)
    .where(
      and(
        inArray(paymentAllocations.paymentId, ids as never[]),
        eq(paymentAllocations.kind, 'claim'),
      ),
    )
  const claimIds = claims.flatMap((claim) => (claim.id === null ? [] : [claim.id]))

  if (claimIds.length > 0) {
    await tx
      .select({ id: payments.id })
      .from(payments)
      .where(inArray(payments.id, claimIds))
      .orderBy(asc(payments.id))
      .for('no key update', { noWait: true })
      .catch(busy)
  }
}

/** The payments with the credit each still holds, and what of it covers a claim (#1318). */
async function withCredits<T extends { readonly id: string; readonly amountCents: number }>(
  tx: TenantTransaction,
  rows: readonly T[],
): Promise<(T & { readonly creditCents: number; readonly claimedCents: number })[]> {
  const result: (T & { readonly creditCents: number; readonly claimedCents: number })[] = []

  for (const row of rows) {
    const [taken] = await tx
      // A release gives back what a correction took off (#330).
      .select({
        cents: sql<string>`coalesce(sum(case when ${paymentAllocations.kind} = 'release' then -${paymentAllocations.amountCents} else ${paymentAllocations.amountCents} end), 0)`,
        claimed: sql<string>`coalesce(sum(${paymentAllocations.amountCents}) filter (where ${paymentAllocations.kind} = 'claim'), 0)`,
      })
      .from(paymentAllocations)
      .where(eq(paymentAllocations.paymentId, row.id as never))

    result.push({
      ...row,
      creditCents: row.amountCents - Number(taken?.cents ?? 0),
      claimedCents: Number(taken?.claimed ?? 0),
    })
  }

  return result
}

const centsFormat = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })

/**
 * What of a claim opens again with a payment a cancellation takes along: a
 * payment in cash is recorded again and covers its claims again (#1318).
 */
function reopenedCents(payment: {
  readonly claimedCents: number
  readonly account: string
}): number {
  return payment.account === 'bank' ? payment.claimedCents : 0
}

/** What the cancellation of a final invoice takes along, as the office reads it. */
function takenAlongSentence(
  along: readonly {
    readonly receivedOn: string
    readonly amountCents: number
    readonly creditCents: number
    readonly claimedCents: number
    readonly account: string
  }[],
): string {
  const each = along.map(
    (payment) =>
      `vom ${payment.receivedOn.split('-').reverse().join('.')} über ${centsFormat.format(payment.amountCents / 100)}` +
      (payment.creditCents > 0
        ? ` (davon ${centsFormat.format(payment.creditCents / 100)} Guthaben)`
        : ''),
  )
  const named =
    each.length === 1 ? (each[0] ?? '') : `${each.slice(0, -1).join(', ')} und ${each.at(-1) ?? ''}`

  // Cash is recorded again by the cancellation itself (#336); a payment to
  // the bank is recorded again by the office.
  const bank = along.some((payment) => payment.account === 'bank')
  const cash = along.some((payment) => payment.account !== 'bank')
  const claimedCents = along.reduce((sum, payment) => sum + reopenedCents(payment), 0)
  // What cash covers of a claim, it covers again once it is recorded again (#1318).
  const coveredCents = along.reduce((sum, payment) => sum + payment.claimedCents, 0) - claimedCents
  const after =
    (bank
      ? along.length === 1
        ? ' Danach die Zahlung neu erfassen.'
        : cash
          ? ' Danach die Zahlungen an die Bank neu erfassen.'
          : ' Danach die Zahlungen neu erfassen.'
      : '') +
    (claimedCents > 0
      ? ` Davon sind ${centsFormat.format(claimedCents / 100)} mit einer Forderung an den Kunden verrechnet; dieser Betrag ist danach wieder offen.`
      : '') +
    (cash
      ? ' Eine Barzahlung erfasst das Storno selbst neu, als Guthaben des Kunden, mit einer Neubuchung und einem Storno im Kassenbuch.' +
        (coveredCents > 0
          ? ` Die Forderung an den Kunden, die sie mit ${centsFormat.format(coveredCents / 100)} deckt, bleibt gedeckt.`
          : '')
      : '')

  return along.length === 1
    ? `Die Zahlung ${named} bezahlte auch eine Abschlagsrechnung, die diese Schlussrechnung ` +
        'abzieht, und lässt sich deshalb nur zusammen mit ihr stornieren. Noch einmal ' +
        `„Jetzt stornieren“ drücken, dann storniert das Storno sie mit.${after}`
    : `Die Zahlungen ${named} bezahlten auch eine Abschlagsrechnung, die diese Schlussrechnung ` +
        'abzieht, und lassen sich deshalb nur zusammen mit ihr stornieren. Noch einmal ' +
        `„Jetzt stornieren“ drücken, dann storniert das Storno sie mit.${after}`
}

/**
 * Issues a document that is locked and whose content is known: the number,
 * the moment, who issued it, and the snapshot of what it says, in the
 * transaction of the caller.
 */
export async function issueWith(
  tx: TenantTransaction,
  // Nobody for a recurring invoice the deadline engine issues by itself (#295).
  identity: Pick<RequestIdentity, 'tenantId'> & { readonly userId: string | null },
  existing: DocumentRow,
  content: DocumentContent,
  issuedAt: Date = new Date(),
): Promise<DocumentRow> {
  const number = await assignDocumentNumber(tx, identity.tenantId, existing.kind, issuedAt)

  // `deletedAt` a second time, and not out of habit. The lock above keeps
  // a deletion out since the read, and this condition still holds if the
  // lock is ever taken away: what comes out of that race cannot be
  // repaired on a running installation. The number is spent, the entry is
  // in the hash chain, and the document is fixed and out of every list at
  // the same time.
  const [issued] = await tx
    .update(documents)
    .set({ status: 'issued', number, issuedAt, issuedBy: identity.userId, updatedAt: issuedAt })
    .where(
      and(
        eq(documents.id, existing.id),
        inArray(documents.status, [...issuable]),
        isNull(documents.deletedAt),
      ),
    )
    .returning()

  if (!issued) {
    throw new NotFoundException()
  }

  const numbered = numberedContent(
    content,
    number,
    await printsTransferCode(tx, content.documentDate),
  )

  await tx.insert(documentSnapshots).values({
    tenantId: identity.tenantId,
    documentId: issued.id,
    content: await withStoredPictures(tx, identity.tenantId, numbered),
  })

  await booked('Der Beleg lässt sich nicht verbuchen und bleibt deshalb ein Entwurf', () =>
    bookDocument(tx, identity.tenantId, issued.id, numbered),
  )

  return withIssuedTotals(tx, issued)
}

/**
 * A booking in the transaction that issues or cancels a document (#322). A
 * booking the rules turn away keeps the document as it was, with what stays
 * so (`outcome`) and the sentence of the rule; that is a mistake of
 * OpenGewerk and not of the office, and the sentence says what to report.
 */
async function booked(outcome: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work()
  } catch (error) {
    if (error instanceof BookingRefused) {
      throw new ConflictException(`${outcome}: ${error.message}`)
    }

    throw error
  }
}

/**
 * The row of a document just issued, read again once its snapshot is written:
 * the trigger on the snapshot copies its totals onto the document (#1035),
 * after the update that issued it returned.
 */
async function withIssuedTotals(tx: TenantTransaction, issued: DocumentRow): Promise<DocumentRow> {
  const [current] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.tenantId, issued.tenantId), eq(documents.id, issued.id)))

  return current ?? issued
}

/**
 * Issues a signed report on the way to the invoice made out of it (#292). It
 * lacks nothing a report could lack, or the invoice is not issued either and
 * the office hears what the report lacks.
 */
async function fixDocument(
  tx: TenantTransaction,
  identity: RequestIdentity,
  report: DocumentRow,
): Promise<DocumentRow> {
  const { content, missing } = await contentForIssuing(tx, report)

  if (missing.length > 0) {
    throw lacking(missing)
  }

  return issueWith(tx, identity, report, content)
}

/**
 * A draft that puts right the rest of a recurring invoice waits (#1040,
 * #1239): a Rechnungskorrektur of it or an invoice that bills it again. The
 * office issues or deletes it before another is made, so that two never take
 * back or bill the same days.
 */
async function refuseWaitingAfterEnd(tx: TenantTransaction, invoiceId: string): Promise<void> {
  const [waiting] = await tx
    .select({ kind: documents.kind, predecessor: documents.predecessorDocumentId })
    .from(documents)
    .where(
      and(
        or(
          and(
            or(
              eq(documents.predecessorDocumentId, invoiceId as DocumentId),
              // A correction of an invoice that billed it again (#1244).
              // One of a cancelled one holds nothing: it can no longer be issued.
              sql`${documents.predecessorDocumentId} in (select id from documents
                where rebilled_invoice_id = ${invoiceId} and status = 'issued' and deleted_at is null)`,
            ),
            eq(documents.kind, 'credit_note'),
          ),
          eq(documents.rebilledInvoiceId, invoiceId as DocumentId),
        ),
        eq(documents.status, 'draft'),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1)

  if (waiting) {
    throw new ConflictException(
      waiting.kind === 'credit_note'
        ? waiting.predecessor === invoiceId
          ? 'Zu dieser Rechnung gibt es schon den Entwurf einer Rechnungskorrektur. Ihn festschreiben oder löschen, bevor eine neue entsteht.'
          : 'Zu einer Rechnung über den Unterschied dieser Rechnung gibt es schon den Entwurf einer Rechnungskorrektur. Ihn festschreiben oder löschen, bevor eine neue entsteht.'
        : 'Zu dieser Rechnung gibt es schon den Entwurf einer Rechnung über den Unterschied. Ihn festschreiben oder löschen, bevor eine neue entsteht.',
    )
  }
}

/**
 * The lines that take back more of a recurring invoice whose end moved
 * earlier after its correction over the rest (#1239), and the invoice they
 * put right: the recurring invoice, or the invoice that billed these days
 * again (#1244), locked as the recurring invoice is.
 */
async function movedEarlier(
  tx: TenantTransaction,
  invoice: DocumentRow,
): Promise<{ readonly lines: readonly AfterEndLine[]; readonly target: DocumentRow }> {
  const moved = await endMovedFor(tx, invoice, true)

  if (moved === null) {
    throw new ConflictException(
      'Den Rest nach dem Vertragsende nimmt schon eine festgeschriebene Rechnungskorrektur zurück, und das Ende ist seitdem dasselbe.',
    )
  }

  if (moved.kind === 'invoice') {
    throw new ConflictException(
      'Der Vertrag endet jetzt später, als die Rechnungskorrektur über den Rest annahm. Den Unterschied berechnet eine Rechnung über den Unterschied, keine weitere Rechnungskorrektur.',
    )
  }

  if (moved.target.id === invoice.id) {
    return { lines: moved.lines, target: invoice }
  }

  const [target] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, moved.target.id as DocumentId), isNull(documents.deletedAt)))
    .for('no key update')

  if (target?.status !== 'issued') {
    throw new ConflictException(
      'Die Rechnung, die diese Tage wieder berechnet, ist nicht mehr festgeschrieben. Den Hinweis neu laden.',
    )
  }

  return { lines: moved.lines, target }
}
