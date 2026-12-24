import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common'
import { type CustomerId, type DocumentId, isAllowed } from '@opengewerk/domain'
import { Database, isUuid, pick } from '@opengewerk/platform-server'

import {
  openAmounts,
  openItems,
  paymentsOfCustomer,
  PaymentRefused,
  paymentsOf,
  recordPayment,
  recordPaymentOn,
  refundCredit,
  reversePayment,
  repayClaim,
  setOffClaim,
  setOffCredit,
  withoutRestrictedNames,
} from '../payments/payments.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** A refusal of the payments as the answer the form shows under its button. */
async function refusedAsAnswer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof PaymentRefused) {
      throw new UnprocessableEntityException(error.message)
    }

    throw error
  }
}

/**
 * What came in on an invoice (#189), seen from the invoice: its payments with
 * what it asks for, and recording one there. What is more than the invoice
 * asks for becomes the customer's credit (#327). A payment is never changed
 * or removed; a wrong one is reversed under `payments`.
 */
@Controller('documents/:documentId/payments')
export class PaymentsController {
  constructor(private readonly database: Database) {}

  @Get()
  @RequiresPermission('payment.read')
  async list(@CurrentIdentity() identity: RequestIdentity, @Param('documentId') id: string) {
    const found = isUuid(id)
      ? await this.database.forTenant(identity, (tx) => paymentsOf(tx, id as DocumentId))
      : null

    if (!found) {
      // A document that takes no payments, one that is not issued, one of
      // another business and one that is not there: the same answer for all.
      throw new NotFoundException()
    }

    return found
  }

  @Post()
  @RequiresPermission('payment.write')
  record(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('documentId') id: string,
    @Body() body: unknown,
  ) {
    if (!isUuid(id)) {
      throw new NotFoundException()
    }

    // With a cash discount the customer took (#329), checked like the rest.
    const values = pick(body, ['amountCents', 'receivedOn', 'key', 'discountCents'] as const)

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        recordPaymentOn(
          tx,
          identity.tenantId,
          id as DocumentId,
          {
            amountCents: values['amountCents'],
            receivedOn: values['receivedOn'],
            key: values['key'],
            discountCents: values['discountCents'],
          },
          todayInGermany(),
        ),
      ),
    )
  }
}

/**
 * The open items of the business (#327): what is open on every issued invoice
 * and the credits of customers, recording a payment spread over invoices,
 * setting a credit off, paying one back, and reversing a payment recorded by
 * mistake. Every write books into the journal once the business keeps one.
 */
@Controller('payments')
export class OpenPaymentsController {
  constructor(private readonly database: Database) {}

  /**
   * What is still open on every issued invoice, for the list of documents in
   * the office and its chip "Offen" (#219). A list of what each asks for and
   * what came in, so the office works out the rest the way it shows it.
   */
  @Get('open')
  @RequiresPermission('payment.read')
  open(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.forTenant(identity, (tx) => openAmounts(tx))
  }

  /** Every payment of one customer, also settled and reversed ones (#1165). */
  @Get()
  @RequiresPermission('payment.read')
  ofCustomer(
    @CurrentIdentity() identity: RequestIdentity,
    @Query('customerId') customerId: string | undefined,
  ) {
    if (customerId === undefined || !isUuid(customerId)) {
      throw new NotFoundException()
    }

    return this.database.forTenant(identity, async (tx) => {
      const rows = await paymentsOfCustomer(tx, customerId as CustomerId)

      return isAllowed(identity, 'payment.write') ? rows : withoutRestrictedNames(rows)
    })
  }

  /** The open items, of the business or of one customer. */
  @Get('open-items')
  @RequiresPermission('payment.read')
  openItems(
    @CurrentIdentity() identity: RequestIdentity,
    @Query('customerId') customerId: string | undefined,
  ) {
    if (customerId !== undefined && !isUuid(customerId)) {
      throw new NotFoundException()
    }

    // One state of the database for invoices, credits and claims (#1318).
    return this.database.readingTenant(identity, async (tx) => {
      const items = await openItems(tx, todayInGermany(), customerId as CustomerId | undefined)

      return isAllowed(identity, 'payment.write')
        ? items
        : {
            ...items,
            credits: withoutRestrictedNames(items.credits),
            claims: withoutRestrictedNames(items.claims),
          }
    })
  }

  @Post()
  @RequiresPermission('payment.write')
  record(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const values = pick(body, ['customerId', 'amountCents', 'receivedOn', 'shares', 'key'] as const)

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        recordPayment(
          tx,
          identity.tenantId,
          {
            customerId: values['customerId'],
            amountCents: values['amountCents'],
            receivedOn: values['receivedOn'],
            shares: values['shares'],
            key: values['key'],
          },
          todayInGermany(),
        ),
      ),
    )
  }

  @Post(':paymentId/set-offs')
  @RequiresPermission('payment.write')
  setOff(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ) {
    if (!isUuid(paymentId)) {
      throw new NotFoundException()
    }

    const values = pick(body, ['documentId', 'amountCents', 'on', 'key'] as const)

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        setOffCredit(
          tx,
          identity.tenantId,
          paymentId,
          {
            documentId: values['documentId'],
            amountCents: values['amountCents'],
            on: values['on'],
            key: values['key'],
          },
          todayInGermany(),
        ),
      ),
    )
  }

  /** Records what the customer paid back of a claim on him, covering it (#1318). */
  @Post(':paymentId/repayments')
  @RequiresPermission('payment.write')
  repay(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ) {
    if (!isUuid(paymentId)) {
      throw new NotFoundException()
    }

    const values = pick(body, ['amountCents', 'receivedOn', 'key'] as const)

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        repayClaim(
          tx,
          identity.tenantId,
          paymentId,
          {
            amountCents: values['amountCents'],
            receivedOn: values['receivedOn'],
            key: values['key'],
          },
          todayInGermany(),
        ),
      ),
    )
  }

  /** Sets a credit off against a claim on the customer (#1318). */
  @Post(':paymentId/claim-set-offs')
  @RequiresPermission('payment.write')
  claimSetOff(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ) {
    if (!isUuid(paymentId)) {
      throw new NotFoundException()
    }

    const values = pick(body, ['claimPaymentId', 'amountCents', 'on', 'key'] as const)

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        setOffClaim(
          tx,
          identity.tenantId,
          paymentId,
          {
            claimPaymentId: values['claimPaymentId'],
            amountCents: values['amountCents'],
            on: values['on'],
            key: values['key'],
          },
          todayInGermany(),
        ),
      ),
    )
  }

  @Post(':paymentId/refunds')
  @RequiresPermission('payment.write')
  refund(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ) {
    if (!isUuid(paymentId)) {
      throw new NotFoundException()
    }

    const values = pick(body, ['amountCents', 'on', 'key'] as const)

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        refundCredit(
          tx,
          identity.tenantId,
          paymentId,
          { amountCents: values['amountCents'], on: values['on'], key: values['key'] },
          todayInGermany(),
        ),
      ),
    )
  }

  @Post(':paymentId/reversal')
  @RequiresPermission('payment.write')
  @HttpCode(200)
  reverse(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ) {
    if (!isUuid(paymentId)) {
      throw new NotFoundException()
    }

    // The credit the person saw when they confirmed; without it, no check.
    const values =
      typeof body === 'object' && body !== null
        ? pick(body, ['creditCents', 'releasedCents'] as const)
        : {}

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        reversePayment(tx, identity.tenantId, paymentId, todayInGermany(), {
          creditCents: values['creditCents'],
          releasedCents: values['releasedCents'],
        }),
      ),
    )
  }
}
