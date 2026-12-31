import {
  Controller,
  Get,
  HttpException,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common'
import { isCalendarDay, taxFirmContract } from '@opengewerk/domain'
import {
  AcceptsBody,
  addressForLimits,
  bodyReads,
  Database,
  isUuid,
  type TenantTransaction,
  TRUSTED_ORIGINS,
} from '@opengewerk/platform-server'
import type { Request, Response } from 'express'

import { firmAccesses, grantToken } from '../tax-firm/connections.js'
import { FirmDocuments } from '../tax-firm/documents.js'
import {
  badCursor,
  ContractRefusal,
  type Page,
  pageAsked,
  TaxFirmDoor,
  versionHeader,
} from '../tax-firm/door.js'
import {
  accountsPage,
  balancesPage,
  dayAsked,
  journalPage,
  openItemsPage,
  periodsPage,
} from '../tax-firm/reading.js'
import { todayInGermany } from '../today.js'
import { PublicRoute } from './authorization.js'

/** How many refused tries one address has within `triesWithinMs`. */
const triesAllowed = 10
const triesWithinMs = 600_000

/** What a form for a token may weigh: a code or a token and nothing else. */
const largestForm = 4096

/** Where a list goes on, as text nobody has to read. */
const cursorOf = (at: string, id: string) => Buffer.from(`${at} ${id}`).toString('base64url')

function placeOf(cursor: string | null): { readonly at: string; readonly id: string } | null {
  if (cursor === null) {
    return null
  }

  const [at = '', id = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split(' ')

  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) ||
    !isCalendarDay(at.slice(0, 10)) ||
    Number.isNaN(Date.parse(at)) ||
    !isUuid(id)
  ) {
    throw badCursor()
  }

  return { at, id }
}

/** A record without the fields that have nothing: the contract knows no null there. */
const without = (record: object) =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null))

/** What stands behind the question mark. */
type Asked = Readonly<Record<string, unknown>>

/** The year a list is asked for, or null for all of them. */
function yearAsked(query: Asked): number | null {
  const year = query['year'] ?? null

  if (year !== null && !(typeof year === 'string' && /^20\d\d$/.test(year))) {
    throw new ContractRefusal(400, 'parameter_invalid', 'year ist ein Jahr wie 2027.', 'year')
  }

  return year === null ? null : Number(year)
}

/**
 * What the hub of a tax firm asks (#351, #352), by the contract of
 * `opengewerk-api-spec`. Public, as a calendar is: a hub has no session, and
 * what stands in for one is its token, which names the business and the
 * scopes the owner gave.
 */
@Controller('api/kanzlei/v1')
export class TaxFirmApiController {
  private readonly tries = new Map<string, readonly number[]>()
  /** The last try of an address that is still being looked up. */
  private readonly turns = new Map<string, Promise<void>>()

  constructor(
    private readonly database: Database,
    private readonly door: TaxFirmDoor,
    private readonly documents: FirmDocuments,
    @Inject(TRUSTED_ORIGINS) private readonly origins: readonly string[],
  ) {}

  /** Trades an invitation for a token, and renews one. The one route without a token. */
  @Post('token')
  @PublicRoute()
  @AcceptsBody(
    ['application/x-www-form-urlencoded'],
    'Ein Token wird mit Formulardaten angefragt, wie OAuth 2.0 es vorsieht.',
  )
  async token(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<unknown> {
    response.setHeader(versionHeader, taxFirmContract)
    response.setHeader('Cache-Control', 'no-store')

    const other = TaxFirmDoor.otherContract(request)

    if (other !== null) {
      response.status(other.status)

      return other.body
    }

    const address = addressForLimits(request)

    if (this.refusalsOf(address).length >= triesAllowed) {
      return this.tooMany(response, address)
    }

    let body: Buffer | null

    try {
      // Read for this address alone: whoever breaks off in the middle waits by themselves.
      body = await bodyReads.read(request, largestForm, { tenant: 'tax-firm', account: address })
    } catch (error) {
      if (error instanceof HttpException && Number(error.getStatus()) === 429) {
        return this.tooMany(response, address)
      }

      throw error
    }

    const form = Object.fromEntries(new URLSearchParams(body?.toString('utf8') ?? ''))

    return this.inTurn(address, async () => {
      // Looked up again: others from this address may have been refused meanwhile.
      const refusals = this.refusalsOf(address)

      if (refusals.length >= triesAllowed) {
        return this.tooMany(response, address)
      }

      const granted = await grantToken(this.database, form, new Date())

      if ('error' in granted) {
        this.refuse(address, [...refusals, Date.now()])
        response.status(400)
      } else {
        response.status(200)
      }

      return granted
    })
  }

  /**
   * One try of an address after the other: many at the same moment would all
   * be looked up before the first of them counts as refused.
   */
  private async inTurn<Result>(address: string, work: () => Promise<Result>): Promise<Result> {
    const mine = (this.turns.get(address) ?? Promise.resolve()).then(work)
    const done = mine.then(
      () => undefined,
      () => undefined,
    )

    this.turns.set(address, done)

    try {
      return await mine
    } finally {
      if (this.turns.get(address) === done) {
        this.turns.delete(address)
      }
    }
  }

  /** When this address was refused lately, the oldest first. */
  private refusalsOf(address: string): readonly number[] {
    const now = Date.now()

    return (this.tries.get(address) ?? []).filter((at) => now - at < triesWithinMs)
  }

  private tooMany(response: Response, address: string) {
    const [oldest] = this.refusalsOf(address)
    const seconds = oldest === undefined ? 120 : (oldest + triesWithinMs - Date.now()) / 1000

    response.setHeader('Retry-After', String(Math.max(1, Math.ceil(seconds))))
    response.status(429)

    return {
      code: 'too_many_attempts',
      message: 'Zu viele Versuche. In ein paar Minuten geht es wieder.',
    }
  }

  /** What the firm itself was shown: the same lines the business sees. */
  @Get('access-log')
  @PublicRoute()
  accessLog(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    return this.door.answer(request, response, {
      scope: null,
      resource: 'access-log',
      read: async (firm) => {
        const { limit, cursor } = pageAsked(query)
        const before = placeOf(cursor)
        const rows = await this.door.reading(firm, (tx) =>
          firmAccesses(tx, firm.id, limit + 1, before),
        )
        const shown = rows.slice(0, limit)
        const last = shown.at(-1)

        return {
          items: shown.map((row) =>
            without({
              id: row.id,
              occurred_at: row.at,
              method: row.method,
              path: row.path,
              status_code: row.statusCode,
              scope: row.scope,
              missing_scope: row.missingScope,
              resource_type: row.resourceType,
              resource_id: row.resourceId,
              firm_name: firm.name,
              user_reference: row.userReference,
              request_id: row.requestId,
            }),
          ),
          next_cursor:
            rows.length > limit && last !== undefined ? cursorOf(last.at, last.id) : null,
        }
      },
    })
  }

  @Get('journal')
  @PublicRoute()
  journal(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Asked,
  ): Promise<unknown> {
    return this.list(request, response, 'read:ledger', 'journal', query, () => {
      const [from, to] = [dayAsked(query, 'from'), dayAsked(query, 'to')]

      return (tx, page) => journalPage(tx, from, to, page)
    })
  }

  @Get('accounts')
  @PublicRoute()
  accounts(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Asked,
  ): Promise<unknown> {
    return this.list(
      request,
      response,
      'read:ledger',
      'accounts',
      query,
      () => (tx, page) => accountsPage(tx, todayInGermany(), page),
    )
  }

  @Get('balances')
  @PublicRoute()
  balances(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Asked,
  ): Promise<unknown> {
    return this.list(request, response, 'read:ledger', 'balances', query, () => {
      const on = dayAsked(query, 'as_of')

      return (tx, page) => balancesPage(tx, on, page)
    })
  }

  @Get('open-items')
  @PublicRoute()
  openItems(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Asked,
  ): Promise<unknown> {
    return this.list(request, response, 'read:ledger', 'open-items', query, () => {
      const on = query['as_of'] === undefined ? todayInGermany() : dayAsked(query, 'as_of')

      return (tx, page) => openItemsPage(tx, on, page)
    })
  }

  @Get('periods')
  @PublicRoute()
  periods(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Query() query: Asked,
  ): Promise<unknown> {
    return this.list(request, response, 'read:periods', 'periods', query, () => {
      const year = yearAsked(query)

      return (tx, page) => periodsPage(tx, todayInGermany(), year, page)
    })
  }

  @Get('documents/:id')
  @PublicRoute()
  document(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
  ): Promise<unknown> {
    return this.door.answer(request, response, {
      scope: 'read:documents',
      resource: 'document',
      read: (firm) => this.documents.document(firm, id, `${this.origins[0] ?? ''}/api/kanzlei/v1`),
    })
  }

  /** A file of a document, at the address the document names. */
  @Get('documents/:id/files/:sha256')
  @PublicRoute()
  file(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
    @Param('sha256') sha256: string,
  ): Promise<unknown> {
    return this.door.answer(request, response, {
      scope: 'read:documents',
      resource: 'document',
      read: (firm) => this.documents.file(firm, id, sha256),
    })
  }

  // What the contract knows beyond reading comes with phase 3b. Until then no
  // business can give the scope for it, which is what a hub is told: that the
  // scope is missing, and not that there is no such thing.

  @Get('inquiries')
  @PublicRoute()
  inquiries(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.notYet(request, response, 'write:comments', 'inquiries')
  }

  @Post('inquiries')
  @PublicRoute()
  ask(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.notYet(request, response, 'write:comments', 'inquiries')
  }

  @Get('proposals')
  @PublicRoute()
  proposals(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.notYet(request, response, 'write:proposals', 'proposals')
  }

  @Post('proposals')
  @PublicRoute()
  propose(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.notYet(request, response, 'write:proposals', 'proposals')
  }

  @Put('coa-profile')
  @PublicRoute()
  profile(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.notYet(request, response, 'write:coa', 'coa-profile')
  }

  @Post('audit-export')
  @PublicRoute()
  audit(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.notYet(request, response, 'export:audit', 'audit-export')
  }

  private notYet(request: Request, response: Response, scope: string, resource: string) {
    return this.door.answer(request, response, {
      scope,
      resource,
      read: () => Promise.reject(new Error(`No firm can have ${scope}`)),
    })
  }

  /** A list of the contract: its parameters first, then one page in one state of the business. */
  private list(
    request: Request,
    response: Response,
    scope: string,
    resource: string,
    query: Asked,
    asked: () => (
      tx: TenantTransaction,
      page: Page,
    ) => Promise<{ readonly items: readonly object[]; readonly next_cursor: string | null }>,
  ): Promise<unknown> {
    return this.door.answer(request, response, {
      scope,
      resource,
      read: async (firm) => {
        const [page, read] = [pageAsked(query), asked()]
        const { items, next_cursor: next } = await this.door.reading(firm, (tx) => read(tx, page))

        return {
          items: items.map((item) =>
            Object.fromEntries(
              Object.entries(without(item)).map(([key, value]) => [
                key,
                key === 'vat_return' ? without(value as object) : value,
              ]),
            ),
          ),
          next_cursor: next,
        }
      },
    })
  }

  /** Keeps the refusals of an address, and forgets the addresses that have none left. */
  private refuse(address: string, refusals: readonly number[]): void {
    this.tries.set(address, refusals)

    if (this.tries.size > 1000) {
      for (const each of this.tries.keys()) {
        if (this.refusalsOf(each).length === 0) {
          this.tries.delete(each)
        }
      }
    }
  }
}
