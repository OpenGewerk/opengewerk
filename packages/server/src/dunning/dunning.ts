import {
  addDays,
  claimingInvoiceKinds,
  consumerDefaultNote,
  type CustomerId,
  currentContent,
  type DocumentContent,
  type DocumentId,
  type DunnedInvoiceFacts,
  type DunningContent,
  dunningOf,
  type IsoDate,
  RuleError,
  type RuleSet,
  type TenantId,
} from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'

import {
  customerDunning,
  customers,
  documents,
  documentSnapshots,
  dunningHolds,
  dunningLevels,
  dunningNoticeInvoices,
  dunningNotices,
  mailOutbox,
} from '../database/schema/index.js'
import { type OpenInvoice, openItems } from '../payments/payments.js'
import { todayInGermany } from '../today.js'

/**
 * The Mahnwesen of #328 on the server: the levels of a business, the invoices
 * held back, the customers not dunned, the proposals and the reminders
 * themselves. Decisions of Moritz on 07.12. and 10.12.2026 are in the domain
 * (`rules/dunning.ts`); here are the facts they need.
 *
 * Own decisions, named in the pull request:
 * - The receipt of an invoice is the day OpenGewerk sent it by mail; one that
 *   went out another way has no known receipt, and its default begins with
 *   the first reminder only.
 * - The receipt of a reminder is the day it was sent by mail, else the day it
 *   was issued: it is the business's own letter, written to go out that day.
 * - A reminder itself is not dunned; the proposals take invoices only.
 */

/** A level of the Mahnwesen as the office sets it. */
export interface DunningLevel {
  readonly position: number
  readonly name: string
  readonly afterDays: number
  readonly termDays: number
  readonly feeConsumerCents: number
}

/**
 * The levels a business starts with until it saves its own: a reminder five
 * days after the due day, then two Mahnungen fourteen days apart, each with a
 * week to pay. No fee anywhere: towards a consumer there is no default
 * (decided by Moritz on 10.12.2026), and the business enters its own.
 */
export const startingLevels: readonly DunningLevel[] = [
  {
    position: 1,
    name: 'Zahlungserinnerung',
    afterDays: 5,
    termDays: 7,
    feeConsumerCents: 0,
  },
  {
    position: 2,
    name: '1. Mahnung',
    afterDays: 14,
    termDays: 7,
    feeConsumerCents: 0,
  },
  {
    position: 3,
    name: '2. Mahnung',
    afterDays: 14,
    termDays: 7,
    feeConsumerCents: 0,
  },
]

/** The levels of the business, in order, or the starting ones while it saved none. */
export async function levelsOf(tx: TenantTransaction): Promise<readonly DunningLevel[]> {
  const rows = await tx
    .select({
      position: dunningLevels.position,
      name: dunningLevels.name,
      afterDays: dunningLevels.afterDays,
      termDays: dunningLevels.termDays,
      feeConsumerCents: dunningLevels.feeConsumerCents,
    })
    .from(dunningLevels)
    .orderBy(asc(dunningLevels.position))

  return rows.length === 0 ? startingLevels : rows
}

const largestFeeCents = 100_000

/** What is wrong with levels the office wants to save, or null. */
export function levelsProblem(levels: unknown): string | null {
  if (!Array.isArray(levels) || levels.length === 0 || levels.length > 10) {
    return 'Es braucht eine bis zehn Mahnstufen.'
  }

  for (const [index, level] of (levels as unknown[]).entries()) {
    const position = index + 1

    if (typeof level !== 'object' || level === null) {
      return `Stufe ${String(position)} fehlt.`
    }

    const each = level as Partial<Record<keyof DunningLevel, unknown>>

    if (typeof each.name !== 'string' || each.name.trim() === '' || each.name.trim().length > 60) {
      return `Stufe ${String(position)} braucht einen Namen mit höchstens 60 Zeichen.`
    }

    for (const [key, low, high, what] of [
      ['afterDays', 0, 365, 'Abstand in Tagen'],
      ['termDays', 1, 365, 'neue Frist in Tagen'],
      ['feeConsumerCents', 0, largestFeeCents, 'Gebühr gegenüber Verbrauchern'],
    ] as const) {
      const value = each[key]

      if (typeof value !== 'number' || !Number.isInteger(value) || value < low || value > high) {
        return `Stufe ${String(position)}: ${what} fehlt oder liegt außerhalb des Erlaubten.`
      }
    }
  }

  return null
}

/** Saves the levels of the business as given, in their order. */
export async function saveLevels(
  tx: TenantTransaction,
  tenantId: TenantId,
  levels: readonly Omit<DunningLevel, 'position'>[],
): Promise<void> {
  await tx.delete(dunningLevels)
  await tx.insert(dunningLevels).values(
    levels.map((level, index) => ({
      tenantId,
      position: index + 1,
      name: level.name.trim(),
      afterDays: level.afterDays,
      termDays: level.termDays,
      feeConsumerCents: level.feeConsumerCents,
    })),
  )
}

/** What happened to an invoice in earlier reminders. */
interface Reminded {
  /** The highest level a reminder of it was issued at, 0 for none. */
  readonly level: number
  /** The name that level had on that reminder, null for none. */
  readonly name: string | null
  /** The day the last reminder of it reached the customer. */
  readonly lastOn: IsoDate | null
  /** The day the first one did. */
  readonly firstOn: IsoDate | null
  readonly flatSumAsked: boolean
  /** The date of the last reminder of it, up to which that one asked for interest. */
  readonly lastIssuedOn: IsoDate | null
  /** The day the last reminder of it asked payment by: the next level waits past it. */
  readonly lastPayUntil: IsoDate | null
  /** Whether the last reminder of it was written by itself and has not gone out by mail. */
  readonly lastUnsent: boolean
}

function dayOf(at: Date): IsoDate {
  return todayInGermany(at)
}

/**
 * The day each document reached its customer, as far as OpenGewerk knows:
 * the first mail with it that went out.
 */
async function mailedOn(
  tx: TenantTransaction,
  documentIds: readonly string[],
): Promise<Map<string, IsoDate>> {
  const found = new Map<string, IsoDate>()

  if (documentIds.length === 0) {
    return found
  }

  const rows = await tx
    .select({ documentId: mailOutbox.documentId, sentAt: mailOutbox.sentAt })
    .from(mailOutbox)
    .where(
      and(
        inArray(mailOutbox.documentId, [...documentIds] as never[]),
        eq(mailOutbox.kind, 'document'),
        eq(mailOutbox.status, 'sent'),
      ),
    )

  for (const row of rows) {
    if (row.documentId === null || row.sentAt === null) {
      continue
    }

    const day = dayOf(row.sentAt)
    const before = found.get(row.documentId)

    if (before === undefined || day < before) {
      found.set(row.documentId, day)
    }
  }

  return found
}

/** The issued reminders of each of these invoices, by invoice. */
async function remindersOf(
  tx: TenantTransaction,
  invoiceIds: readonly string[],
  except?: string,
): Promise<Map<string, Reminded>> {
  const found = new Map<string, Reminded>()

  if (invoiceIds.length === 0) {
    return found
  }

  const rows = await tx
    .select({
      noticeId: documents.id,
      invoiceId: dunningNoticeInvoices.invoiceId,
      documentDate: documents.documentDate,
      issuedBy: documents.issuedBy,
      content: documentSnapshots.content,
    })
    .from(dunningNoticeInvoices)
    .innerJoin(documents, eq(documents.id, dunningNoticeInvoices.documentId))
    .innerJoin(documentSnapshots, eq(documentSnapshots.documentId, documents.id))
    .where(
      and(
        inArray(dunningNoticeInvoices.invoiceId, [...invoiceIds] as never[]),
        eq(documents.kind, 'dunning_notice'),
        eq(documents.status, 'issued'),
      ),
    )
  const mailed = await mailedOn(
    tx,
    rows.map((row) => row.noticeId as string),
  )

  const numbers = new Map(
    (
      await tx
        .select({ id: documents.id, number: documents.number })
        .from(documents)
        .where(inArray(documents.id, [...invoiceIds] as never[]))
    ).map((row) => [row.id as string, row.number]),
  )

  for (const row of rows) {
    if (row.noticeId === except) {
      continue
    }

    const content = currentContent(row.content as never)
    const dunning = content.dunning
    const reached = mailed.get(row.noticeId as string) ?? (row.documentDate as IsoDate)
    const before = found.get(row.invoiceId as string)
    const invoiceNumber = numbers.get(row.invoiceId as string) ?? null
    const askedHere =
      dunning?.invoices.some((each) => each.number === invoiceNumber && each.flatSumCents > 0) ??
      false

    found.set(row.invoiceId as string, {
      level: Math.max(before?.level ?? 0, dunning?.levelPosition ?? 0),
      name:
        (dunning?.levelPosition ?? 0) > (before?.level ?? 0)
          ? (dunning?.levelName ?? null)
          : (before?.name ?? null),
      lastOn: before?.lastOn != null && before.lastOn > reached ? before.lastOn : reached,
      firstOn: before?.firstOn != null && before.firstOn < reached ? before.firstOn : reached,
      flatSumAsked: (before?.flatSumAsked ?? false) || askedHere,
      ...(before?.lastIssuedOn != null && before.lastIssuedOn > (row.documentDate as IsoDate)
        ? {
            lastIssuedOn: before.lastIssuedOn,
            lastPayUntil: before.lastPayUntil,
            lastUnsent: before.lastUnsent,
          }
        : {
            lastIssuedOn: row.documentDate as IsoDate,
            lastPayUntil: dunning?.payUntil ?? null,
            lastUnsent: row.issuedBy === null && !mailed.has(row.noticeId as string),
          }),
    })
  }

  return found
}

/** An overdue invoice proposed for its next level. */
export interface Proposal {
  readonly invoice: OpenInvoice
  readonly level: DunningLevel
  /** The level an earlier reminder of it reached, 0 for none. */
  readonly reachedLevel: number
  /** The name of that level, null for none. */
  readonly reachedName: string | null
  readonly lastRemindedOn: IsoDate | null
  /**
   * What a reminder of it would ask for on top of the invoice: fee, interest,
   * flat sum. Null while the rules lack something for it, the base rate of a
   * new half year above all: then it is not known yet, and issuing refuses.
   */
  readonly claimCents: number | null
  /** The draft of a reminder of it the office is at work on, to open rather than write again. */
  readonly draftId: string | null
  /**
   * Whether its last reminder was written by itself and never went out by
   * mail: the office looks at it, nothing follows it by itself.
   */
  readonly lastUnsent: boolean
}

/** An overdue invoice held back from dunning. */
export interface Held {
  readonly invoice: OpenInvoice
  readonly reason: string
}

/**
 * The proposals of the Mahnwesen on a day (#328): each overdue invoice whose
 * next level is due, unless it is held back or its customer is not dunned;
 * and apart from them the overdue invoices held back. A level is due so many
 * days after the due day of the invoice, the next so many days after the last
 * reminder reached the customer. An invoice past the last level is proposed no
 * more.
 */
export async function proposalsOn(
  tx: TenantTransaction,
  rules: RuleSet,
  today: IsoDate,
  /** Only the invoices of these customers, for the reminders written by themselves. */
  customerIds?: ReadonlySet<string>,
): Promise<{ readonly proposed: readonly Proposal[]; readonly held: readonly Held[] }> {
  const overdue = (await openItems(tx, today)).invoices.filter(
    (invoice) =>
      (customerIds === undefined || customerIds.has(invoice.customerId)) &&
      (claimingInvoiceKinds as readonly string[]).includes(invoice.kind) &&
      invoice.overdueDays !== null &&
      invoice.dueOn !== null,
  )
  const ids = overdue.map((invoice) => invoice.documentId as string)
  const holds = new Map(
    (ids.length === 0
      ? []
      : await tx
          .select({ documentId: dunningHolds.documentId, reason: dunningHolds.reason })
          .from(dunningHolds)
          .where(inArray(dunningHolds.documentId, [...ids] as never[]))
    ).map((row) => [row.documentId as string, row.reason]),
  )
  const notDunned = new Set(
    (
      await tx
        .select({ customerId: customerDunning.customerId })
        .from(customerDunning)
        .where(eq(customerDunning.mode, 'none'))
    ).map((row) => row.customerId as string),
  )
  const levels = await levelsOf(tx)
  const reminded = await remindersOf(tx, ids)
  const proposed: Proposal[] = []
  const held: Held[] = []

  for (const invoice of overdue) {
    const reason = holds.get(invoice.documentId)

    if (reason !== undefined) {
      held.push({ invoice, reason })
      continue
    }

    if (notDunned.has(invoice.customerId)) {
      continue
    }

    const before = reminded.get(invoice.documentId)
    const level = levels.find((each) => each.position === (before?.level ?? 0) + 1)

    if (level === undefined || invoice.dueOn === null) {
      continue
    }

    const from = before?.lastOn ?? invoice.dueOn

    // Due so many days after the last reminder reached the customer, and not
    // before the day it gave him to pay has passed.
    if (
      addDays(from, level.afterDays) > today ||
      (before?.lastPayUntil != null && before.lastPayUntil >= today)
    ) {
      continue
    }

    proposed.push({
      invoice,
      level,
      reachedLevel: before?.level ?? 0,
      // As the reminder named it, whatever the level is called today.
      reachedName: before?.name ?? null,
      lastRemindedOn: before?.lastOn ?? null,
      claimCents: 0,
      draftId: null,
      lastUnsent: before?.lastUnsent ?? false,
    })
  }

  // What a reminder of each would ask for on top, worked out as it will be.
  const business = new Map(
    (proposed.length === 0
      ? []
      : await tx
          .select({ id: customers.id, isBusiness: customers.isBusiness })
          .from(customers)
          .where(
            inArray(customers.id, [
              ...new Set(proposed.map((each) => each.invoice.customerId)),
            ] as never[]),
          )
    ).map((row) => [row.id as string, row.isBusiness]),
  )
  // The facts of all proposed invoices of a customer in one reading.
  const factsByInvoice = new Map<string, DunnedInvoiceFacts>()

  for (const customerId of new Set(proposed.map((each) => each.invoice.customerId))) {
    const ids = proposed
      .filter((each) => each.invoice.customerId === customerId)
      .map((each) => each.invoice.documentId)
    const facts = await factsOf(tx, ids, customerId as CustomerId, today)

    for (const fact of facts) {
      const invoice = proposed.find(
        (each) => each.invoice.customerId === customerId && each.invoice.number === fact.number,
      )

      if (invoice !== undefined) {
        factsByInvoice.set(invoice.invoice.documentId, fact)
      }
    }
  }

  const priced = await Promise.all(
    proposed.map(async (each) => {
      const fact = factsByInvoice.get(each.invoice.documentId)
      const facts = fact === undefined ? [] : [fact]

      try {
        const dunning = dunningOf(rules, {
          level: each.level,
          on: today,
          payUntil: addDays(today, each.level.termDays),
          debtor: business.get(each.invoice.customerId) === true ? 'business' : 'consumer',
          invoices: facts,
        })

        return {
          ...each,
          claimCents: dunning.feeCents + dunning.interestCents + dunning.flatSumCents,
        }
      } catch (error) {
        if (error instanceof RuleError) {
          return { ...each, claimCents: null }
        }

        throw error
      }
    }),
  )

  const drafts = await draftsOf(
    tx,
    priced.map((each) => each.invoice.documentId),
  )

  return {
    proposed: priced.map((each) => ({
      ...each,
      draftId: drafts.get(each.invoice.documentId) ?? null,
    })),
    held,
  }
}

/** The open draft of a reminder of each of these invoices, by invoice. */
export async function draftsOf(
  tx: TenantTransaction,
  invoiceIds: readonly string[],
): Promise<Map<string, string>> {
  if (invoiceIds.length === 0) {
    return new Map()
  }

  return new Map(
    (
      await tx
        .select({ invoiceId: dunningNoticeInvoices.invoiceId, documentId: documents.id })
        .from(dunningNoticeInvoices)
        .innerJoin(documents, eq(documents.id, dunningNoticeInvoices.documentId))
        .where(
          and(
            inArray(dunningNoticeInvoices.invoiceId, [...invoiceIds] as never[]),
            eq(documents.status, 'draft'),
            isNull(documents.deletedAt),
          ),
        )
    ).map((row) => [row.invoiceId as string, row.documentId as string]),
  )
}

/** What is refused about a reminder the office wants to write, or null. */
export class DunningRefused extends Error {}

/**
 * Writes the draft of a reminder of these invoices of one customer (#328), at
 * the next level of the one that is furthest, due by the term of that level.
 */
export async function draftReminder(
  tx: TenantTransaction,
  // Nobody for a reminder written by itself (`remindByThemselves`).
  identity: { readonly tenantId: TenantId; readonly userId: string | null },
  invoiceIds: readonly DocumentId[],
  today: IsoDate,
): Promise<DocumentId> {
  if (invoiceIds.length === 0 || invoiceIds.length > 50) {
    throw new DunningRefused('Eine Mahnung nennt eine bis fünfzig Rechnungen.')
  }

  // Locked, so that a reminder written by itself and one the office writes
  // for the same invoice wait for each other (`remindByThemselves`).
  await tx
    .select({ id: documents.id })
    .from(documents)
    .where(inArray(documents.id, [...invoiceIds] as never[]))
    .for('update')

  const open = (await openItems(tx, today)).invoices.filter((invoice) =>
    invoiceIds.includes(invoice.documentId),
  )

  if (
    open.length !== new Set(invoiceIds).size ||
    open.some(
      (invoice) =>
        !(claimingInvoiceKinds as readonly string[]).includes(invoice.kind) ||
        invoice.overdueDays === null,
    )
  ) {
    throw new DunningRefused('Gemahnt wird nur eine Rechnung, die überfällig ist.')
  }

  const customerIds = new Set(open.map((invoice) => invoice.customerId))

  if (customerIds.size !== 1) {
    throw new DunningRefused('Eine Mahnung geht an einen Kunden.')
  }

  // One draft at a time: a second would ask for the same level again.
  if ((await draftsOf(tx, invoiceIds)).size > 0) {
    throw new DunningRefused(
      'Zu dieser Rechnung gibt es schon den Entwurf einer Mahnung. Diesen festschreiben oder löschen.',
    )
  }

  const held = await tx
    .select({ documentId: dunningHolds.documentId })
    .from(dunningHolds)
    .where(inArray(dunningHolds.documentId, [...invoiceIds] as never[]))

  if (held.length > 0) {
    throw new DunningRefused('Eine Rechnung mit Mahnsperre wird nicht gemahnt.')
  }

  const levels = await levelsOf(tx)
  const reminded = await remindersOf(tx, invoiceIds)
  const furthest = Math.max(0, ...invoiceIds.map((id) => reminded.get(id)?.level ?? 0))
  const level = levels.find((each) => each.position === furthest + 1) ?? levels[levels.length - 1]

  if (level === undefined) {
    throw new DunningRefused('Es gibt keine Mahnstufe.')
  }

  const customerId = [...customerIds][0] as CustomerId
  const [created] = await tx
    .insert(documents)
    .values({
      tenantId: identity.tenantId,
      createdBy: identity.userId,
      customerId,
      kind: 'dunning_notice',
      documentDate: today,
      // No VAT on a fee and default interest: the claim has no rate at all,
      // whatever the taxation of its customer (dunningClaimOf).
      taxTreatment: 'standard',
    })
    .returning({ id: documents.id })

  if (created === undefined) {
    throw new DunningRefused('Die Mahnung ließ sich nicht anlegen.')
  }

  await tx.insert(dunningNotices).values({
    tenantId: identity.tenantId,
    documentId: created.id,
    levelPosition: level.position,
    levelName: level.name,
    payUntil: addDays(today, level.termDays),
    text: standardText(level),
  })
  await tx.insert(dunningNoticeInvoices).values(
    invoiceIds.map((invoiceId) => ({
      tenantId: identity.tenantId,
      documentId: created.id,
      invoiceId,
    })),
  )

  return created.id as DocumentId
}

/**
 * Moves the day a reminder asks payment by along with its date, when the
 * draft is issued on a later day than it was written on (#328): its term
 * stays as many days as the office gave it.
 */
export async function movedTerm(
  tx: TenantTransaction,
  documentId: DocumentId,
  from: IsoDate,
  to: IsoDate,
): Promise<void> {
  const days = Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  )

  await tx
    .update(dunningNotices)
    .set({ payUntil: sql`${dunningNotices.payUntil} + ${days}::integer` })
    .where(eq(dunningNotices.documentId, documentId))
}

/** The words a reminder starts with at a level, which the office may change. */
export function standardText(level: Pick<DunningLevel, 'position'>): string {
  return level.position === 1
    ? 'Sicher ist es Ihnen entgangen: Zu unserer Rechnung konnten wir bisher keinen Zahlungseingang feststellen. Bitte überweisen Sie den offenen Betrag bis zum genannten Tag.'
    : 'Leider konnten wir zu unserer Rechnung bisher keinen Zahlungseingang feststellen. Bitte überweisen Sie den Betrag bis zum genannten Tag.'
}

/**
 * What a reminder on a day needs to know of each of these invoices of one
 * customer: its due day, the receipt of it, whether it pointed out the 30
 * days, what is open, and what earlier reminders did, those of `except` left
 * out. An invoice that cannot be read or has no due day is left out.
 */
async function factsOf(
  tx: TenantTransaction,
  invoiceIds: readonly string[],
  customerId: CustomerId,
  on: IsoDate,
  except?: string,
): Promise<DunnedInvoiceFacts[]> {
  const open = new Map(
    (await openItems(tx, on, customerId)).invoices.map((invoice) => [
      invoice.documentId as string,
      invoice,
    ]),
  )
  const snapshots = new Map(
    (invoiceIds.length === 0
      ? []
      : await tx
          .select({ documentId: documentSnapshots.documentId, content: documentSnapshots.content })
          .from(documentSnapshots)
          .where(inArray(documentSnapshots.documentId, [...invoiceIds] as never[]))
    ).map((row) => [row.documentId as string, currentContent(row.content as never)]),
  )
  const mailed = await mailedOn(tx, invoiceIds)
  const reminded = await remindersOf(tx, invoiceIds, except)
  const facts: DunnedInvoiceFacts[] = []

  for (const invoiceId of invoiceIds) {
    const content: DocumentContent | undefined = snapshots.get(invoiceId)
    const item = open.get(invoiceId)
    const dueOn = content?.paymentTerm?.dueOn ?? item?.dueOn ?? null

    if (content === undefined || content.number === null || dueOn === null) {
      continue
    }

    facts.push({
      number: content.number,
      documentDate: content.documentDate,
      dueOn,
      receivedOn: mailed.get(invoiceId) ?? null,
      notedThirtyDays: content.notes.includes(consumerDefaultNote),
      firstReminderOn: reminded.get(invoiceId)?.firstOn ?? null,
      openCents: item?.openCents ?? 0,
      flatSumAskedBefore: reminded.get(invoiceId)?.flatSumAsked ?? false,
      interestAskedUntil: reminded.get(invoiceId)?.lastIssuedOn ?? null,
    })
  }

  return facts
}

/**
 * What a reminder asks for, as its content says it (#328): put together on
 * every reading of its draft and frozen when it is issued. The invoices it
 * names with what is open of them on its date and what their default costs.
 */
export async function dunningContentOf(
  tx: TenantTransaction,
  rules: RuleSet,
  document: { readonly id: string; readonly customerId: string; readonly documentDate: IsoDate },
  /** For issuing: the invoices locked, and why the reminder may not go out, if it may not. */
  issuing = false,
): Promise<{
  readonly dunning: DunningContent
  readonly text: string
  readonly refusal: string | null
} | null> {
  const [notice] = await tx
    .select()
    .from(dunningNotices)
    .where(eq(dunningNotices.documentId, document.id as never))

  if (notice === undefined) {
    return null
  }

  const invoiceIds = (
    await tx
      .select({ invoiceId: dunningNoticeInvoices.invoiceId })
      .from(dunningNoticeInvoices)
      .where(eq(dunningNoticeInvoices.documentId, document.id as never))
  ).map((row) => row.invoiceId as string)

  // A payment, a hold or another reminder of them waits for the issuing, and
  // the issuing for them: what it freezes is what holds.
  if (issuing && invoiceIds.length > 0) {
    await tx
      .select({ id: documents.id })
      .from(documents)
      .where(inArray(documents.id, invoiceIds as never[]))
      .for('update')
  }

  const [customer] = await tx
    .select({ isBusiness: customers.isBusiness })
    .from(customers)
    .where(eq(customers.id, document.customerId as never))
  const facts = await factsOf(
    tx,
    invoiceIds,
    document.customerId as CustomerId,
    document.documentDate,
    document.id,
  )

  const levels = await levelsOf(tx)
  // The level the draft was written at, as long as it is still that one: a
  // level renumbered since lends it neither its fee nor its name.
  const level = levels.find(
    (each) => each.position === notice.levelPosition && each.name === notice.levelName,
  ) ?? {
    position: notice.levelPosition,
    name: notice.levelName,
    afterDays: 0,
    termDays: 0,
    feeConsumerCents: 0,
  }

  const dunning = dunningOf(rules, {
    level: { ...level, name: notice.levelName },
    on: document.documentDate,
    payUntil: notice.payUntil as IsoDate,
    debtor: customer?.isBusiness === true ? 'business' : 'consumer',
    invoices: facts,
  })

  return {
    dunning,
    text: notice.text,
    refusal: issuing ? await issueRefusalOf(tx, invoiceIds, dunning) : null,
  }
}

/**
 * Why a reminder may not be issued as its draft stands, or null: something
 * changed since it was written. An invoice paid, cancelled or gone, one held
 * back since. No other reminder of them can be written while this draft
 * stands (`draftReminder`), and its date and its day to pay by move only
 * together (`movedTerm`, 0185).
 */
async function issueRefusalOf(
  tx: TenantTransaction,
  invoiceIds: readonly string[],
  dunning: DunningContent,
): Promise<string | null> {
  if (
    invoiceIds.length === 0 ||
    dunning.invoices.length !== invoiceIds.length ||
    dunning.invoices.some((invoice) => invoice.openCents <= 0)
  ) {
    return 'Eine der gemahnten Rechnungen ist nicht mehr offen. Den Entwurf löschen und, wo noch etwas offen ist, eine neue Mahnung anlegen.'
  }

  const held = await tx
    .select({ documentId: dunningHolds.documentId })
    .from(dunningHolds)
    .where(inArray(dunningHolds.documentId, [...invoiceIds] as never[]))

  if (held.length > 0) {
    return 'Eine der gemahnten Rechnungen hat inzwischen eine Mahnsperre. Den Entwurf löschen oder die Sperre aufheben.'
  }

  return null
}

/** Whether a customer is dunned (#328). */
export async function setCustomerDunning(
  tx: TenantTransaction,
  tenantId: TenantId,
  customerId: CustomerId,
  mode: 'proposed' | 'automatic' | 'none',
): Promise<void> {
  await tx
    .insert(customerDunning)
    .values({ tenantId, customerId, mode })
    .onConflictDoUpdate({
      target: [customerDunning.tenantId, customerDunning.customerId],
      set: { mode },
    })
}

/** Holds an issued invoice back from dunning, with why, or lets it go again (#328). */
export async function holdInvoice(
  tx: TenantTransaction,
  tenantId: TenantId,
  invoiceId: DocumentId,
  reason: string | null,
): Promise<void> {
  if (reason === null) {
    await tx.delete(dunningHolds).where(eq(dunningHolds.documentId, invoiceId))

    return
  }

  const [invoice] = await tx
    .select({ kind: documents.kind, status: documents.status })
    .from(documents)
    .where(and(eq(documents.id, invoiceId), isNull(documents.deletedAt)))

  if (
    invoice === undefined ||
    invoice.status !== 'issued' ||
    !(claimingInvoiceKinds as readonly string[]).includes(invoice.kind)
  ) {
    throw new DunningRefused('Eine Mahnsperre gibt es nur an einer festgeschriebenen Rechnung.')
  }

  await tx
    .insert(dunningHolds)
    .values({ tenantId, documentId: invoiceId, reason: reason.trim() })
    .onConflictDoUpdate({
      target: [dunningHolds.tenantId, dunningHolds.documentId],
      set: { reason: reason.trim() },
    })
}
