import { UnprocessableEntityException } from '@nestjs/common'
import {
  daysBetween,
  dunningClaimOf,
  type ArticleId,
  cashDiscountOf,
  currentContent,
  defaultPaymentTermDays,
  type DocumentContent,
  documentContent,
  type DocumentId,
  type DurabilityContent,
  type InstructionContent,
  type InstructionGap,
  type IsoDate,
  type IssuerContent,
  type LogoContent,
  type RuleSet,
  type SiteContent,
  supplyDateOf,
  takesCustomerCashDiscount,
  type TenantId,
  type VatRate,
} from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm'

import { parameterAt } from '../database/parameters.js'
import { dunningContentOf } from '../dunning/dunning.js'
import { reportFieldContent } from '../forms/report-fields.js'
import { deductionsFor } from './deductions.js'
import { instructionsFor } from './instructions.js'
import { leftOfInvoice } from './invoice-left.js'
import {
  articles,
  customers,
  documentLines,
  documents,
  documentSignatures,
  documentSnapshots,
  files,
  jobs,
  letterheads,
  sites,
  tenants,
} from '../database/schema/index.js'

type DocumentRow = typeof documents.$inferSelect

/**
 * Whether a document carries the harmonised notice on the legal guarantee
 * (#431) in its PDF. The label of a guarantee of durability goes with exactly
 * those (#433): both are owed to a consumer before a contract about goods.
 */
function carriesGuaranteeNotice(instructions: readonly InstructionContent[]): boolean {
  return instructions.some(
    (instruction) => instruction.withDocument && instruction.model?.template === 'guarantee_notice',
  )
}

/**
 * The guarantee of durability of each article the lines came from, as the
 * article states it now; the snapshot of an issued document keeps what it was
 * then. An article deleted since still answers: the line came from it.
 */
async function durabilitiesOf(
  tx: TenantTransaction,
  articleIds: readonly ArticleId[],
): Promise<ReadonlyMap<string, DurabilityContent>> {
  if (articleIds.length === 0) {
    return new Map()
  }

  const rows = await tx
    .select({
      id: articles.id,
      halfYears: articles.durabilityHalfYears,
      producer: articles.durabilityProducer,
      model: articles.durabilityModel,
    })
    .from(articles)
    .where(and(inArray(articles.id, [...articleIds]), isNotNull(articles.durabilityHalfYears)))

  return new Map(
    rows.flatMap(({ id, halfYears, producer, model }) =>
      halfYears !== null && producer !== null && model !== null
        ? [[id, { halfYears, producer, model }] as const]
        : [],
    ),
  )
}

/**
 * The content of a document as it is written, with the logo of its letterhead
 * only while the file is still stored (opengewerk#911). Written content names
 * the logo by a value, which no key holds, and a deletion keeps a file only
 * for a value it finds. Called right before the content is written, after the
 * document was changed in the same transaction: that change locked the
 * tenant's chain of the log, under which a file goes for good, so the file
 * read here stays until the content naming it is written. A logo that went in
 * between the reading of the letterhead and here is left out rather than
 * named, and the document prints without it.
 */
export async function withStoredLogo<Content extends { readonly issuer: IssuerContent }>(
  tx: TenantTransaction,
  tenantId: TenantId,
  content: Content,
): Promise<Content> {
  const logo = content.issuer.logo

  if (logo === null) {
    return content
  }

  const [stored] = await tx
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.tenantId, tenantId), eq(files.sha256, logo.sha256)))

  return stored ? content : { ...content, issuer: { ...content.issuer, logo: null } }
}

/**
 * The letterhead of a business as a document prints it.
 *
 * A business that has not filled in its letterhead still has a name, the one
 * it was set up with, and every other field stays empty. Whether that is
 * enough for the document at hand is not decided here but by
 * `missingDetails`, which says what is missing and why.
 */
export async function issuerOf(tx: TenantTransaction, tenantId: TenantId): Promise<IssuerContent> {
  const [tenant] = await tx
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
  const [letterhead] = await tx.select().from(letterheads).where(eq(letterheads.tenantId, tenantId))

  let logo: LogoContent | null = null

  if (letterhead?.logoFileId) {
    const [file] = await tx
      .select({ id: files.id, sha256: files.sha256, mediaType: files.mediaType })
      .from(files)
      .where(eq(files.id, letterhead.logoFileId))

    logo = file ? { fileId: file.id, sha256: file.sha256, mediaType: file.mediaType } : null
  }

  const companyName = letterhead?.companyName?.trim()

  return {
    name: companyName || (tenant?.name ?? ''),
    street: letterhead?.street ?? null,
    houseNumber: letterhead?.houseNumber ?? null,
    postalCode: letterhead?.postalCode ?? null,
    city: letterhead?.city ?? null,
    country: letterhead?.country ?? 'DE',
    phone: letterhead?.phone ?? null,
    email: letterhead?.email ?? null,
    website: letterhead?.website ?? null,
    taxNumber: letterhead?.taxNumber ?? null,
    vatId: letterhead?.vatId ?? null,
    iban: letterhead?.iban ?? null,
    bic: letterhead?.bic ?? null,
    bankName: letterhead?.bankName ?? null,
    registerCourt: letterhead?.registerCourt ?? null,
    registerNumber: letterhead?.registerNumber ?? null,
    managingDirectors: letterhead?.managingDirectors ?? null,
    logo,
  }
}

/**
 * Everything a document says, gathered from the five places it draws on and
 * put together by the same function in `domain` that a device would use.
 *
 * Read inside the caller's transaction, and for issuing that matters: the
 * check of the mandatory details, the number and the snapshot all see the
 * same customer and the same letterhead. A customer whose address changes in
 * between waits for the lock or comes after, and either way the invoice says
 * what was checked.
 *
 * A line that was deleted from a draft stays behind as a row with `deletedAt`
 * set, like every synced record, and is left out here.
 *
 * A progress invoice and a final invoice take off what the progress invoices
 * before them in the chain billed, read from what those froze when they were
 * issued. Every other kind deducts nothing.
 *
 * Whether the business calculated its tax on the amounts received is read on
 * the day of the work (`supplyDateOf`, #1038), as the rate is: the work of
 * December 2028 says what applied then, also on an invoice of January 2029.
 * Whether the invoice has to say so depends on its own date. The payment term
 * is read on the document's date, unless the document states its own.
 *
 * The instructions go in filled with the same letterhead the document prints,
 * and what they lack comes back beside the content, for the one caller that
 * has to refuse over it: issuing.
 *
 * A delivery note names the order confirmation it was made out of (#299), by
 * the number and the date that confirmation was issued with.
 */
export async function contentAndGapsOf(
  tx: TenantTransaction,
  document: DocumentRow,
  rules: RuleSet,
  {
    lockPredecessors = false,
    issuing = false,
  }: {
    readonly lockPredecessors?: boolean
    /**
     * Put together to be issued, by one who may issue. Only then a
     * correction reckons its tax against the cash discount granted (#1251).
     */
    readonly issuing?: boolean
  } = {},
): Promise<{ readonly content: DocumentContent; readonly gaps: readonly InstructionGap[] }> {
  const rows = await tx
    .select()
    .from(documentLines)
    .where(and(eq(documentLines.documentId, document.id), isNull(documentLines.deletedAt)))
    .orderBy(asc(documentLines.position), asc(documentLines.id))

  const [customer] = await tx.select().from(customers).where(eq(customers.id, document.customerId))

  if (!customer) {
    // The foreign key makes this impossible inside one business, so reaching
    // it means the row is out of reach, which is a bug and not a user error.
    throw new Error(`The customer of document ${document.id} is not readable.`)
  }

  // The signature, when a customer has signed. What is printed of it is the
  // name, the moment and the picture; the device information stays in the row.
  const [signature] = await tx
    .select({
      signerName: documentSignatures.signerName,
      signedAt: documentSignatures.signedAt,
      path: documentSignatures.path,
      // The declaration for the zero rate given with it (#1046).
      zeroRateDeclaration: documentSignatures.zeroRateDeclaration,
    })
    .from(documentSignatures)
    .where(eq(documentSignatures.documentId, document.id))

  let site: SiteContent | null = null

  if (document.siteId) {
    const [row] = await tx.select().from(sites).where(eq(sites.id, document.siteId))

    site = row
      ? {
          designation: row.designation,
          street: row.street,
          houseNumber: row.houseNumber,
          postalCode: row.postalCode,
          city: row.city,
          country: row.country,
        }
      : null
  }

  const issuer = await issuerOf(tx, document.tenantId)
  const instructions = await instructionsFor(tx, document, issuer, customer.isBusiness)
  const durabilities = carriesGuaranteeNotice(instructions.contents)
    ? await durabilitiesOf(
        tx,
        rows.flatMap((row) => (row.articleId ? [row.articleId] : [])),
      )
    : new Map<string, DurabilityContent>()
  // The number of the job, which the customer names on the phone (#145). A
  // deleted job still has it: the document was written for that job.
  const [job] = document.jobId
    ? await tx.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, document.jobId))
    : []

  // The order confirmation a delivery note delivers (#299), and the invoice
  // a correction corrects (#330): both are the predecessor.
  const [confirmation] =
    (document.kind === 'delivery_note' || document.kind === 'credit_note') &&
    document.predecessorDocumentId
      ? await tx
          .select({
            kind: documents.kind,
            number: documents.number,
            documentDate: documents.documentDate,
          })
          .from(documents)
          .where(eq(documents.id, document.predecessorDocumentId))
      : []

  const built = documentContent(rules, {
    document,
    lines: rows.map((row) => ({
      ...row,
      durability: (row.articleId ? durabilities.get(row.articleId) : undefined) ?? null,
    })),
    issuer,
    recipient: {
      name: customer.name,
      street: customer.street,
      houseNumber: customer.houseNumber,
      postalCode: customer.postalCode,
      city: customer.city,
      country: customer.country,
      isBusiness: customer.isBusiness,
      email: customer.email,
      vatId: customer.vatId,
      buyerReference: customer.buyerReference,
    },
    site,
    signature: signature
      ? {
          signerName: signature.signerName,
          signedAt: signature.signedAt.toISOString(),
          path: signature.path,
        }
      : null,
    zeroRateDeclaration: signature?.zeroRateDeclaration ?? null,
    // Read on the day of the work, as the rate is (#1017): a turnover stays
    // taxed the way the period it falls in is, whatever the business has
    // switched to by the time it is invoiced (#1038).
    cashAccounting:
      (await parameterAt(tx, 'cash_accounting.permitted', supplyDateOf(document)))?.value === 1,
    deductions: await deductionsFor(tx, document, { lock: lockPredecessors }),
    paymentTermDays: await paymentTermDaysOf(tx, document, customer ?? null),
    cashDiscount: cashDiscountOf(
      { hundredths: document.cashDiscountHundredths, days: document.cashDiscountDays },
      // A progress invoice offers only its own (#1226).
      customer && takesCustomerCashDiscount(document.kind)
        ? { hundredths: customer.cashDiscountHundredths, days: customer.cashDiscountDays }
        : null,
    ),
    instructions: instructions.contents,
    jobNumber: job?.number ?? null,
    // The fields the business gives its reports (#78), in the version the
    // report was filled in, as the customer read them before signing.
    reportFields: await reportFieldContent(tx, document),
    delivers:
      document.kind === 'delivery_note' &&
      confirmation?.kind === 'order_confirmation' &&
      confirmation.number !== null
        ? { number: confirmation.number, documentDate: confirmation.documentDate }
        : null,
    // What the invoice still asks for at each rate, which a correction
    // reckons its tax against (#1250).
    ...(document.kind === 'credit_note' && document.predecessorDocumentId
      ? {
          taxLeft: [
            ...(
              await leftOfInvoice(tx, document.predecessorDocumentId, document.id, {
                withDiscount: issuing,
              })
            ).byRate,
          ].map(([rate, left]) => ({
            rate: rate as VatRate,
            netCents: left.net,
            taxCents: left.tax,
          })),
        }
      : {}),
    corrects:
      document.kind === 'credit_note' && confirmation && confirmation.number !== null
        ? {
            kind: confirmation.kind,
            number: confirmation.number,
            documentDate: confirmation.documentDate as IsoDate,
          }
        : null,
  })
  // A reminder (#328) asks for its own figures: the invoices it names, its
  // fee, the default interest and the flat sum, by the new day to pay.
  const content =
    document.kind === 'dunning_notice'
      ? await asReminder(tx, rules, document, built, issuing)
      : built

  return { content, gaps: instructions.gaps }
}

async function asReminder(
  tx: TenantTransaction,
  rules: RuleSet,
  document: DocumentRow,
  built: DocumentContent,
  issuing: boolean,
): Promise<DocumentContent> {
  const found = await dunningContentOf(tx, rules, {
    id: document.id,
    customerId: document.customerId,
    documentDate: document.documentDate as IsoDate,
  })

  if (found === null) {
    return built
  }

  const { dunning, text } = found

  // A day to pay by that is not after the reminder, set around the Mahnwesen.
  if (issuing && dunning.payUntil <= (document.documentDate as IsoDate)) {
    throw new UnprocessableEntityException(
      'Der Tag, bis zu dem zu zahlen ist, liegt nicht nach dem Datum der Mahnung. Bitte unter „Zahlen bis“ einen späteren Tag eintragen.',
    )
  }

  // Paid or cancelled since the draft was written: nothing to remind of.
  if (issuing && dunning.invoices.some((invoice) => invoice.openCents <= 0)) {
    throw new UnprocessableEntityException(
      'Eine der gemahnten Rechnungen ist nicht mehr offen. Den Entwurf löschen und, wo noch etwas offen ist, eine neue Mahnung anlegen.',
    )
  }

  const claim = dunningClaimOf(dunning)

  return {
    ...built,
    dunning,
    // The words of the reminder, above what it asks for.
    introText: text.trim() === '' ? null : text,
    totals: { ...built.totals, ...claim },
    billed: claim,
    paymentTerm: {
      days: daysBetween(document.documentDate as IsoDate, dunning.payUntil),
      dueOn: dunning.payUntil,
      cashDiscounts: [],
    },
  }
}

/** Everything a document says, as `contentAndGapsOf` puts it together. */
export async function contentOf(
  tx: TenantTransaction,
  document: DocumentRow,
  rules: RuleSet,
): Promise<DocumentContent> {
  return (await contentAndGapsOf(tx, document, rules)).content
}

/**
 * The payment term that applies to a document, in days: its own when it
 * states one, else its customer's (#329), else the business's setting on the
 * document's date, else the default. Asked for every kind, and only the kinds that state a term print
 * it; reading one parameter too many costs less than a second list of kinds
 * to keep in step with `statesPaymentTerm`.
 */
export async function paymentTermDaysOf(
  tx: TenantTransaction,
  document: Pick<DocumentRow, 'paymentTermDays' | 'documentDate'>,
  customer: { readonly paymentTermDays: number | null } | null = null,
): Promise<number> {
  if (document.paymentTermDays !== null) {
    return document.paymentTermDays
  }

  if (customer !== null && customer.paymentTermDays !== null) {
    return customer.paymentTermDays
  }

  const setting = await parameterAt(tx, 'invoice.payment_term_days', document.documentDate)

  return setting?.value ?? defaultPaymentTermDays
}

/**
 * What an issued document froze when it got its number, in the shape of
 * today, or null for one issued before 0013, which froze nothing.
 *
 * Null rather than an error, because the callers say different things about
 * it: a route refuses with a sentence, a message about the document is not
 * written at all.
 */
export async function frozenContent(
  tx: TenantTransaction,
  documentId: DocumentId,
): Promise<DocumentContent | null> {
  const [snapshot] = await tx
    .select({ content: documentSnapshots.content })
    .from(documentSnapshots)
    .where(eq(documentSnapshots.documentId, documentId))

  return snapshot ? currentContent(snapshot.content) : null
}
