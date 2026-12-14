import { UnprocessableEntityException } from '@nestjs/common'
import { type DocumentId, type IsoDate, shippedRules, type TenantId } from '@opengewerk/domain'
import type { Database, TenantTransaction } from '@opengewerk/platform-server'
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'

import { contentForIssuing, issueWith } from '../api/documents.controller.js'
import { customerDunning, customers, documents } from '../database/schema/index.js'
import { todayInGermany } from '../today.js'
import { DunningRefused, draftReminder, proposalsOn } from './dunning.js'

/**
 * The reminders of the customers dunned by themselves (#328, "automatisch je
 * Kunde"): every proposal of such a customer is written and issued, one
 * reminder per customer and level, by nobody, as the deadline engine issues
 * the recurring invoice of a contract (#295). The mail goes out with the
 * next round of notifications (`remindersToSend`).
 *
 * An invoice that has a draft reminder already is left to the office, which
 * is working on it; so is one whose reminder lacks something to be issued: it
 * stays a draft, which the office sees among the documents, and is not
 * written again the next minute. Each reminder is written in a transaction of
 * its own, so that one the rules refuse does not hold back the others.
 *
 * What it issued, the number of reminders.
 */
export async function remindByThemselves(
  database: Database,
  tenantId: TenantId,
  now: Date,
): Promise<number> {
  const today = todayInGermany(now)
  const actor = { tenantId, reason: 'dunning.automatic' }
  const groups = [...(await database.forTenant(actor, (tx) => dueGroups(tx, today))).entries()]

  let issued = 0

  for (const [key, invoiceIds] of groups) {
    // Written first and on its own: a reminder that cannot be issued stays a
    // draft, and the next pass leaves its invoices to the office.
    const id = await database
      .forTenant(actor, async (tx) => {
        // Under the lock the office's reminder takes as well, asked again: a
        // reminder issued or drafted since, or a payment, takes the invoice out.
        await tx
          .select({ id: documents.id })
          .from(documents)
          .where(inArray(documents.id, invoiceIds as never[]))
          .for('update')

        // Due still, for this customer at this level, in whichever part.
        const level = key.slice(0, key.lastIndexOf(':') + 1)
        const still = [...(await dueGroups(tx, today, key.slice(0, key.indexOf(':')))).entries()]
          .filter(([other]) => other.startsWith(level))
          .flatMap(([, ids]) => ids)

        if (invoiceIds.some((invoiceId) => !still.includes(invoiceId))) {
          return null
        }

        return draftReminder(tx, { tenantId, userId: null }, invoiceIds, today)
      })
      // Refused, the transaction is rolled back whole: changed since the
      // proposal was read, paid, held back, reminded.
      .catch((error: unknown) => {
        if (error instanceof DunningRefused) {
          return null
        }

        throw error
      })

    if (id === null) {
      continue
    }

    try {
      issued += (await issueDraft(database, actor, id, now)) ? 1 : 0
    } catch (error) {
      console.error(
        `Die Mahnung ${id} des Betriebs ${tenantId} ließ sich nicht festschreiben.`,
        error,
      )
    }
  }

  return issued
}

/** Issues the draft of a reminder written by itself; whether it did. */
async function issueDraft(
  database: Database,
  actor: { readonly tenantId: TenantId; readonly reason: string },
  id: DocumentId,
  now: Date,
): Promise<boolean> {
  return database.forTenant(actor, async (tx) => {
    const [locked] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
      .for('update')

    if (!locked || locked.status !== 'draft') {
      return false
    }

    // The office may have taken the customer back into its own hands since,
    // or his address gone: then the reminder stays a draft for the office.
    const [way] = await tx
      .select({ mode: customerDunning.mode, email: customers.email })
      .from(customerDunning)
      .innerJoin(customers, eq(customers.id, customerDunning.customerId))
      .where(eq(customerDunning.customerId, locked.customerId as never))
      // Held until it is issued: a change of the address or of the way waits.
      .for('update')

    if (way?.mode !== 'automatic' || way.email === null) {
      return false
    }

    let ready: Awaited<ReturnType<typeof contentForIssuing>>

    try {
      ready = await contentForIssuing(tx, locked)
    } catch (error) {
      // A rule with nothing for the day: the reminder waits as a draft.
      if (error instanceof UnprocessableEntityException) {
        return false
      }

      throw error
    }

    if (ready.missing.length > 0) {
      return false
    }

    await issueWith(tx, { tenantId: actor.tenantId, userId: null }, locked, ready.content, now)

    return true
  })
}

/**
 * The reminders due by themselves on a day, by customer and level: the
 * proposals of the customers dunned by themselves, without the invoices that
 * have a draft reminder the office is at work on.
 */
async function dueGroups(
  tx: TenantTransaction,
  today: IsoDate,
  /** Only this customer, for the check under the lock. */
  only?: string,
): Promise<Map<string, DocumentId[]>> {
  const automatic = new Set(
    (
      await tx
        .select({ customerId: customerDunning.customerId })
        .from(customerDunning)
        // Only with an address: a reminder of one without would go nowhere,
        // and the next level would follow all the same.
        .innerJoin(customers, eq(customers.id, customerDunning.customerId))
        .where(
          and(
            eq(customerDunning.mode, 'automatic'),
            isNotNull(customers.email),
            isNull(customers.deletedAt),
          ),
        )
    )
      .map((row) => row.customerId as string)
      .filter((customerId) => only === undefined || customerId === only),
  )

  if (automatic.size === 0) {
    return new Map()
  }

  const wanted = (await proposalsOn(tx, shippedRules, today, automatic)).proposed.filter(
    (proposal) => automatic.has(proposal.invoice.customerId),
  )

  if (wanted.length === 0) {
    return new Map()
  }

  const byCustomerAndLevel = new Map<string, DocumentId[]>()

  for (const proposal of wanted) {
    // The office is at work on it, the rules lack the rate it needs, or the
    // last reminder written by itself never went out: then it did not reach
    // the customer, and the next level is the office's to decide.
    if (proposal.draftId !== null || proposal.claimCents === null || proposal.lastUnsent) {
      continue
    }

    // A reminder names fifty invoices at most (`draftReminder`): more of one
    // customer at one level go into the next one.
    const level = `${proposal.invoice.customerId}:${String(proposal.level.position)}`
    let part = 0

    while ((byCustomerAndLevel.get(`${level}:${String(part)}`)?.length ?? 0) >= 50) {
      part += 1
    }

    const key = `${level}:${String(part)}`

    byCustomerAndLevel.set(key, [
      ...(byCustomerAndLevel.get(key) ?? []),
      proposal.invoice.documentId as DocumentId,
    ])
  }

  return byCustomerAndLevel
}
