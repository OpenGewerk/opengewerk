import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  UnprocessableEntityException,
} from '@nestjs/common'
import {
  currentContent,
  type CustomerId,
  type DocumentId,
  documentKindLabel,
  isAllowed,
  type IsoDate,
  RuleError,
  shippedRules,
} from '@opengewerk/domain'
import { Database, isUuid } from '@opengewerk/platform-server'
import { and, eq, isNull } from 'drizzle-orm'

import {
  customerDunning,
  documents,
  documentSnapshots,
  dunningNoticeInvoices,
  dunningNotices,
} from '../database/schema/index.js'
import {
  draftReminder,
  dunningContentOf,
  DunningRefused,
  holdInvoice,
  levelsOf,
  levelsProblem,
  proposalsOn,
  saveLevels,
  setCustomerDunning,
  standardText,
  type DunningLevel,
} from '../dunning/dunning.js'
import { customerRestricted } from '../privacy/customer-erasure.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

async function refusedAsAnswer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof DunningRefused) {
      throw new UnprocessableEntityException(error.message)
    }

    throw error
  }
}

const isoDay = /^\d{4}-\d{2}-\d{2}$/

/** A day of the calendar: 2026-11-31 and 2026-13-01 match the pattern and are none. */
function isCalendarDay(day: string): boolean {
  const at = Date.parse(`${day}T00:00:00Z`)

  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === day
}

/**
 * The Mahnwesen of the office (#328): its levels, the proposals of the day,
 * reminders written from them, invoices held back and customers not dunned.
 * A reminder is issued, printed and mailed on the routes of every document.
 */
@Controller('dunning')
export class DunningController {
  constructor(private readonly database: Database) {}

  @Get('levels')
  @RequiresPermission('settings.read')
  levels(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.forTenant(identity, (tx) => levelsOf(tx))
  }

  @Put('levels')
  @RequiresPermission('settings.write')
  async saveLevels(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const levels = (body as { levels?: unknown } | null)?.levels
    const problem = levelsProblem(levels)

    if (problem !== null) {
      throw new UnprocessableEntityException(problem)
    }

    return this.database.forTenant(identity, async (tx) => {
      await saveLevels(tx, identity.tenantId, levels as Omit<DunningLevel, 'position'>[])

      return levelsOf(tx)
    })
  }

  @Get('proposals')
  @RequiresPermission('payment.read')
  proposals(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.forTenant(identity, (tx) =>
      proposalsOn(tx, shippedRules, todayInGermany()),
    )
  }

  @Post('notices')
  @RequiresPermission('document.write')
  write(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    // A reminder states what is open of the invoices: for whoever may read payments.
    if (!isAllowed(identity, 'payment.read')) {
      throw new ForbiddenException()
    }

    const invoiceIds = (body as { invoiceIds?: unknown } | null)?.invoiceIds

    if (
      !Array.isArray(invoiceIds) ||
      !invoiceIds.every((id) => typeof id === 'string' && isUuid(id))
    ) {
      throw new UnprocessableEntityException('Eine Mahnung nennt die Rechnungen, die sie mahnt.')
    }

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, async (tx) => ({
        id: await draftReminder(
          tx,
          { tenantId: identity.tenantId, userId: identity.userId },
          [...new Set(invoiceIds as DocumentId[])],
          todayInGermany(),
        ),
      })),
    )
  }

  @Get('notices/:id')
  @RequiresPermission('payment.read')
  notice(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    if (!isUuid(id)) {
      throw new NotFoundException()
    }

    return this.database.forTenant(identity, async (tx) => {
      const [document] = await tx
        .select({
          kind: documents.kind,
          predecessorDocumentId: documents.predecessorDocumentId,
          customerId: documents.customerId,
          documentDate: documents.documentDate,
          status: documents.status,
          content: documentSnapshots.content,
        })
        .from(documents)
        .leftJoin(documentSnapshots, eq(documentSnapshots.documentId, documents.id))
        .where(and(eq(documents.id, id as never), isNull(documents.deletedAt)))

      // A draft deleted since is gone with its notice.
      if (
        document === undefined ||
        (document.kind !== 'dunning_notice' && document.kind !== 'dunning_cancellation')
      ) {
        throw new NotFoundException()
      }

      // Not out yet, it is a draft like any other: of the documents, and not
      // for whoever only reads the books (#326). Nor is one that is out to a
      // customer restricted since, whose name its text may hold.
      if (
        !isAllowed(identity, 'document.read') &&
        (document.status === 'draft' || (await customerRestricted(tx, document.customerId)))
      ) {
        throw new NotFoundException()
      }

      // The cancellation of a reminder (#1261) shows the head of the reminder
      // it takes back and its own figures, which turn round the claim.
      const noticeOf =
        document.kind === 'dunning_cancellation' ? document.predecessorDocumentId : id

      const [notice] =
        noticeOf === null
          ? []
          : await tx
              .select()
              .from(dunningNotices)
              .where(eq(dunningNotices.documentId, noticeOf as never))

      if (notice === undefined) {
        throw new NotFoundException()
      }

      const invoices = await tx
        .select({ invoiceId: dunningNoticeInvoices.invoiceId })
        .from(dunningNoticeInvoices)
        .where(eq(dunningNoticeInvoices.documentId, noticeOf as never))
      const frozen = document.content === null ? null : currentContent(document.content as never)
      // An issued reminder says what it froze; a draft what it asks for as it
      // stands, worked out as it will be frozen.
      const figures =
        document.status !== 'draft' && frozen !== null
          ? { dunning: frozen.dunning }
          : await dunningContentOf(tx, shippedRules, {
              id,
              customerId: document.customerId,
              documentDate: document.documentDate as IsoDate,
            }).catch((error: unknown) => {
              // The rules lack the rate it needs: its figures are not known
              // yet, and issuing says why.
              if (error instanceof RuleError) {
                return null
              }

              throw error
            })

      return {
        levelPosition: notice.levelPosition,
        levelName: notice.levelName,
        payUntil: notice.payUntil,
        text: notice.text,
        invoiceIds: invoices.map((row) => row.invoiceId),
        figures: figures?.dunning ?? null,
        // The reminder a cancellation takes back, as it names it.
        cancels:
          document.kind === 'dunning_cancellation' && frozen?.corrects
            ? { number: frozen.corrects.number, documentDate: frozen.corrects.documentDate }
            : null,
      }
    })
  }

  @Patch('notices/:id')
  @RequiresPermission('document.write')
  change(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    // As at writing one: a reminder states what is open of the invoices.
    if (!isAllowed(identity, 'payment.read')) {
      throw new ForbiddenException()
    }

    if (!isUuid(id)) {
      throw new NotFoundException()
    }

    const values = (body ?? {}) as Partial<Record<'levelPosition' | 'payUntil' | 'text', unknown>>

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, async (tx) => {
        const [document] = await tx
          .select({ status: documents.status, documentDate: documents.documentDate })
          .from(documents)
          .where(
            and(
              eq(documents.id, id as never),
              eq(documents.kind, 'dunning_notice'),
              isNull(documents.deletedAt),
            ),
          )
          // The lock the issuing takes: a change waits for it and then finds the reminder fixed.
          .for('update')

        if (document === undefined) {
          throw new NotFoundException()
        }

        if (document.status !== 'draft') {
          throw new DunningRefused(
            `Eine festgeschriebene ${documentKindLabel.dunning_notice} wird nicht geändert.`,
          )
        }

        const change: Partial<typeof dunningNotices.$inferInsert> = {}

        if (values.levelPosition !== undefined) {
          const level = (await levelsOf(tx)).find((each) => each.position === values.levelPosition)

          if (level === undefined) {
            throw new DunningRefused('Diese Mahnstufe gibt es nicht.')
          }

          change.levelPosition = level.position
          change.levelName = level.name
        }

        if (values.payUntil !== undefined) {
          if (
            typeof values.payUntil !== 'string' ||
            !isoDay.test(values.payUntil) ||
            !isCalendarDay(values.payUntil) ||
            values.payUntil <= (document.documentDate as IsoDate)
          ) {
            throw new DunningRefused('Der Tag, bis zu dem zu zahlen ist, liegt nach der Mahnung.')
          }

          change.payUntil = values.payUntil
        }

        if (values.text !== undefined) {
          if (typeof values.text !== 'string' || values.text.length > 2000) {
            throw new DunningRefused('Der Text einer Mahnung hat höchstens 2.000 Zeichen.')
          }

          change.text = values.text
        }

        // Words still the standard ones of the level before follow the new
        // level; words the office wrote stay.
        if (change.levelPosition !== undefined) {
          const [current] = await tx
            .select({ levelPosition: dunningNotices.levelPosition, text: dunningNotices.text })
            .from(dunningNotices)
            .where(eq(dunningNotices.documentId, id as never))

          if (
            current !== undefined &&
            current.levelPosition !== change.levelPosition &&
            (change.text ?? current.text) === standardText({ position: current.levelPosition })
          ) {
            change.text = standardText({ position: change.levelPosition })
          }
        }

        if (Object.keys(change).length > 0) {
          await tx
            .update(dunningNotices)
            .set(change)
            .where(eq(dunningNotices.documentId, id as never))
        }

        return { id }
      }),
    )
  }

  @Put('holds/:invoiceId')
  @RequiresPermission('payment.write')
  hold(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Body() body: unknown,
  ) {
    const reason = (body as { reason?: unknown } | null)?.reason

    if (!isUuid(invoiceId)) {
      throw new NotFoundException()
    }

    if (typeof reason !== 'string' || reason.trim() === '' || reason.trim().length > 300) {
      throw new UnprocessableEntityException(
        'Eine Mahnsperre braucht einen Grund mit höchstens 300 Zeichen.',
      )
    }

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, async (tx) => {
        await holdInvoice(tx, identity.tenantId, invoiceId as DocumentId, reason)

        return { invoiceId, reason: reason.trim() }
      }),
    )
  }

  @Delete('holds/:invoiceId')
  @HttpCode(204)
  @RequiresPermission('payment.write')
  async release(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
  ) {
    if (!isUuid(invoiceId)) {
      throw new NotFoundException()
    }

    await this.database.forTenant(identity, (tx) =>
      holdInvoice(tx, identity.tenantId, invoiceId as DocumentId, null),
    )
  }

  @Get('customers/:customerId')
  @RequiresPermission('payment.read')
  modeOf(@CurrentIdentity() identity: RequestIdentity, @Param('customerId') customerId: string) {
    if (!isUuid(customerId)) {
      throw new NotFoundException()
    }

    return this.database.forTenant(identity, async (tx) => {
      const [row] = await tx
        .select({ mode: customerDunning.mode })
        .from(customerDunning)
        .where(eq(customerDunning.customerId, customerId as never))

      return { customerId, mode: row?.mode ?? 'proposed' }
    })
  }

  @Put('customers/:customerId')
  @RequiresPermission('payment.write')
  mode(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('customerId') customerId: string,
    @Body() body: unknown,
  ) {
    const mode = (body as { mode?: unknown } | null)?.mode

    if (!isUuid(customerId)) {
      throw new NotFoundException()
    }

    if (mode !== 'proposed' && mode !== 'automatic' && mode !== 'none') {
      throw new UnprocessableEntityException(
        'Ein Kunde wird vorgeschlagen, automatisch oder gar nicht gemahnt.',
      )
    }

    // Automatically the server issues his reminders: only for whoever may
    // issue a document, as for a contract that issues its invoices (#295).
    if (mode === 'automatic' && !isAllowed(identity, 'document.issue')) {
      throw new ForbiddenException()
    }

    return this.database.forTenant(identity, async (tx) => {
      await setCustomerDunning(tx, identity.tenantId, customerId as CustomerId, mode)

      return { customerId, mode }
    })
  }
}
