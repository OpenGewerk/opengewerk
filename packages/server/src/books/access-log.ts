import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { roles } from '@opengewerk/domain'
import { Database, isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { desc, eq } from 'drizzle-orm'
import type { Request, Response } from 'express'
import { catchError, from, mergeMap, type Observable, throwError } from 'rxjs'

import { PERMISSION_METADATA } from '../api/authorization.js'
import { identityProperty, type RequestWithIdentity } from '../api/identity.js'
import { accessLog, taxFirms } from '../database/schema/index.js'

/**
 * What somebody from outside was shown (#326, Feature-Gliederung 4.13): each
 * answer of the server to a role that is written down. Written before the
 * answer leaves, so that there is none without its line; where it cannot be
 * written, nothing is shown.
 *
 * What somebody wrote is saved by then, and their name and the time are at
 * it. A line that is missing does not say it failed: they would write it again.
 */

/** Whether every role somebody has is one written down: whoever also works here is not from outside. */
export function isLogged(keys: readonly string[]): boolean {
  const known = roles as Readonly<Record<string, { readonly logged: boolean } | undefined>>

  return keys.length > 0 && keys.every((key) => known[key]?.logged === true)
}

/** The rights about nobody but oneself: their answers say nothing about the business. */
const aboutOneself: ReadonlySet<string> = new Set(['push.write'])

@Injectable()
export class AccessLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AccessLogInterceptor.name)

  constructor(
    private readonly database: Database,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp()
    const request = http.getRequest<Request & RequestWithIdentity>()
    const identity = request[identityProperty]
    const permission = this.reflector.getAllAndOverride<string | undefined>(PERMISSION_METADATA, [
      context.getHandler(),
      context.getClass(),
    ])

    if (
      !identity ||
      permission === undefined ||
      aboutOneself.has(permission) ||
      !isLogged(identity.roles)
    ) {
      return next.handle()
    }

    const path = request.originalUrl.slice(0, 500)
    const [resourceType = ''] = path.slice(1).split(/[/?]/)
    const line = (statusCode: number) =>
      this.database.forTenant(identity, (tx) =>
        tx.insert(accessLog).values({
          tenantId: identity.tenantId,
          userId: identity.userId,
          method: request.method,
          path,
          statusCode,
          resourceType,
          resourceId: Object.values(request.params).map(String).find(isUuid) ?? null,
        }),
      )
    const reads = request.method === 'GET' || request.method === 'HEAD'
    const write = async (statusCode: number) => {
      try {
        await line(statusCode)
      } catch (error) {
        if (reads) {
          throw error
        }

        // The reason is what the database said: the error itself only repeats the statement.
        const reason: unknown = error instanceof Error ? (error.cause ?? error) : error

        this.logger.error(`Ein Zugriff ließ sich nicht protokollieren: ${String(reason)}`)
      }
    }

    return next.handle().pipe(
      catchError((error: unknown) =>
        // A refusal is an answer as well, and so is a failure.
        from(write(error instanceof HttpException ? error.getStatus() : 500)).pipe(
          mergeMap(() => throwError(() => error)),
        ),
      ),
      mergeMap((answer: unknown) =>
        from(write(http.getResponse<Response>().statusCode).then(() => answer)),
      ),
    )
  }
}

export const accessLogPageSize = 100

/** The lines of the log, the newest first. */
export async function accessLogOf(tx: TenantTransaction, page: number) {
  const rows = await tx
    .select({ entry: accessLog, firm: taxFirms.name })
    .from(accessLog)
    .leftJoin(taxFirms, eq(taxFirms.id, accessLog.taxFirmId))
    .orderBy(desc(accessLog.occurredAt), desc(accessLog.id))
    .limit(accessLogPageSize + 1)
    .offset(page * accessLogPageSize)

  return { entries: rows.slice(0, accessLogPageSize), more: rows.length > accessLogPageSize }
}
