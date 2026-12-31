import { createHash, randomUUID } from 'node:crypto'

import { HttpException, Injectable, StreamableFile } from '@nestjs/common'
import { servesContract, taxFirmContract } from '@opengewerk/domain'
import { Database, isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import type { NextFunction, Request, Response } from 'express'

import { accessLog } from '../database/schema/index.js'
import { type AskingFirm, askingFirm, logsStaleToken } from './connections.js'

/**
 * The way in for the hub of a tax firm (#351, #352): which version it was
 * built against, its token, its scopes, and the line in the access log that
 * every answer leaves before it goes out. The order is the one of the
 * contract, and so are the words of a refusal.
 */

const versionHeader = 'X-OpenGewerk-Api-Version'

/** What the routes of the contract and the guards before them answer says which version it is by. */
export function namesContract(_: Request, response: Response, next: NextFunction): void {
  response.setHeader(versionHeader, taxFirmContract)
  next()
}

/** A refusal in the form of the contract. */
export class ContractRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly parameter?: string,
  ) {
    super(message)
  }
}

/** An answer that is a file and no JSON. */
export class ContractFile {
  constructor(
    readonly bytes: Uint8Array,
    readonly mediaType: string,
    readonly sha256: string,
  ) {}
}

/** A page of a list: how many, and where it goes on. */
export interface Page {
  readonly limit: number
  readonly cursor: string | null
}

interface Answer {
  readonly status: number
  readonly body: unknown
  readonly missingScope?: string
}

export interface ContractRoute<Result> {
  /**
   * What it takes, or null where any token will do. One of the contract that
   * is not offered here is one no firm has, and its endpoint says so.
   */
  readonly scope: string | null
  /** What is asked for, as the log names it. */
  readonly resource: string
  readonly read: (firm: AskingFirm) => Promise<Result>
}

const refusal = (status: number, code: string, message: string, rest: object = {}): Answer => ({
  status,
  body: { code, message, ...rest },
})

/** A value the hub sends along for the log, or null where it is none of those the contract allows. */
function sent(request: Request, header: string, shape: RegExp): string | null {
  const value = request.header(header)

  return value !== undefined && shape.test(value) ? value : null
}

/**
 * Whether the hub has this state already. Compared here and not left to
 * Express: that finds nothing unchanged under `Cache-Control: no-cache`,
 * which `fetch` adds to every request with a condition of its own.
 */
function knows(request: Request, etag: string): boolean {
  return (request.header('if-none-match') ?? '')
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === '*' || tag === etag)
}

@Injectable()
export class TaxFirmDoor {
  constructor(private readonly database: Database) {}

  /** What a hub built for another contract is told, or null. */
  static otherContract(request: Request): Answer | null {
    const asked = request.header(versionHeader)

    return asked === undefined || servesContract(asked)
      ? null
      : refusal(
          409,
          'api_version_incompatible',
          `Diese Instanz spricht die Fassung ${taxFirmContract} des Vertrags.`,
        )
  }

  async answer<Result>(
    request: Request,
    response: Response,
    route: ContractRoute<Result>,
  ): Promise<unknown> {
    const token = /^Bearer (\S{1,200})$/i.exec(request.header('authorization') ?? '')?.[1]
    const known = token === undefined ? null : await askingFirm(this.database, token, new Date())
    const firm = known?.firm ?? null
    let answered: Answer
    let failed: unknown

    try {
      answered = await this.decide(request, route, known?.counts === true ? firm : null)
    } catch (error) {
      failed = error
      answered = refusal(500, 'internal_error', 'Auf dieser Instanz ist ein Fehler aufgetreten.')
    }

    // What a firm sees stays on no way station. The hub keeps it and asks with the ETag whether it
    // still holds, as the contract has it, so this is no `no-store`.
    response.setHeader('Cache-Control', 'private, no-cache')

    if (answered.status === 200) {
      const etag =
        answered.body instanceof ContractFile
          ? `"${answered.body.sha256.slice(0, 32)}"`
          : `"${createHash('sha256').update(JSON.stringify(answered.body)).digest('hex').slice(0, 32)}"`

      response.setHeader('ETag', etag)

      if (knows(request, etag)) {
        answered = { status: 304, body: undefined }
      }
    }

    // Every request of a firm that is known; of those refused for their token, a few an hour.
    if (firm !== null) {
      await this.note(request, route, firm, answered)
    }

    if (failed !== undefined) {
      console.error(`Eine Abfrage der Kanzlei ${firm?.id ?? ''} ist gescheitert.`, failed)
    }

    response.status(answered.status)

    // Never shown in place: what a supplier sent is nothing this server vouches for.
    return answered.body instanceof ContractFile
      ? new StreamableFile(Buffer.from(answered.body.bytes), {
          type: answered.body.mediaType,
          disposition: 'attachment',
          length: answered.body.bytes.byteLength,
        })
      : answered.body
  }

  private async decide<Result>(
    request: Request,
    route: ContractRoute<Result>,
    firm: AskingFirm | null,
  ): Promise<Answer> {
    if (firm === null) {
      return refusal(401, 'unauthenticated', 'Der Token fehlt oder gilt nicht mehr.')
    }

    const other = TaxFirmDoor.otherContract(request)

    if (other !== null) {
      return other
    }

    if (route.scope !== null && !(firm.scopes as readonly string[]).includes(route.scope)) {
      return {
        ...refusal(403, 'scope_missing', `Der Betrieb hat ${route.scope} nicht freigegeben.`, {
          scope: route.scope,
        }),
        missingScope: route.scope,
      }
    }

    try {
      return { status: 200, body: await route.read(firm) }
    } catch (error) {
      // The renderer or the store is away, or has made as much as it may for now: the same
      // request later, and no fault of it.
      if (error instanceof HttpException && [429, 503, 507].includes(error.getStatus())) {
        return refusal(503, 'temporarily_unavailable', error.message)
      }

      if (!(error instanceof ContractRefusal)) {
        throw error
      }

      return refusal(
        error.status,
        error.code,
        error.message,
        error.parameter === undefined ? {} : { parameter: error.parameter },
      )
    }
  }

  /** Reads one state of the business for an answer. */
  reading<Result>(
    firm: AskingFirm,
    work: (tx: TenantTransaction) => Promise<Result>,
  ): Promise<Result> {
    return this.database.readingTenant({ tenantId: firm.tenantId, reason: 'tax-firm' }, work)
  }

  /** Writes what the firm was answered; where it cannot be written, nothing goes out. */
  private note<Result>(
    request: Request,
    route: ContractRoute<Result>,
    firm: AskingFirm,
    answered: Answer,
  ): Promise<unknown> {
    return this.database.forTenant({ tenantId: firm.tenantId, reason: 'tax-firm' }, async (tx) => {
      if (answered.status === 401 && !(await logsStaleToken(tx, firm.id))) {
        return
      }

      await tx.insert(accessLog).values({
        tenantId: firm.tenantId,
        taxFirmId: firm.id as never,
        userReference: sent(request, 'X-OpenGewerk-User', /^[A-Za-z0-9._:-]{1,128}$/),
        requestId: sent(request, 'X-Request-Id', /^[A-Za-z0-9._:-]{8,128}$/) ?? randomUUID(),
        // The contract knows GET; Express answers a HEAD from the same route.
        method: request.method === 'HEAD' ? 'GET' : request.method,
        path: request.originalUrl.slice(0, 500),
        statusCode: answered.status,
        scope: route.scope,
        missingScope: answered.missingScope ?? null,
        resourceType: route.resource,
        resourceId: Object.values(request.params).map(String).find(isUuid) ?? null,
      })
    })
  }
}

/** A page of a list: how many, and where it goes on, from the query of the request. */
export function pageAsked(query: Readonly<Record<string, unknown>>): Page {
  const limit = query['limit'] ?? '100'

  if (typeof limit !== 'string' || !/^\d{1,3}$/.test(limit) || +limit < 1 || +limit > 500) {
    throw new ContractRefusal(400, 'parameter_invalid', 'limit liegt zwischen 1 und 500.', 'limit')
  }

  const cursor = query['cursor'] ?? null

  if (cursor !== null && (typeof cursor !== 'string' || cursor.length > 500)) {
    throw badCursor()
  }

  return { limit: Number(limit), cursor }
}

export const badCursor = () =>
  new ContractRefusal(400, 'parameter_invalid', 'Dieser Cursor ist keiner von hier.', 'cursor')
