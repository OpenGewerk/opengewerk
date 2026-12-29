import type { IncomingMessage, ServerResponse } from 'node:http'

import { HttpException, HttpStatus, type OnModuleDestroy } from '@nestjs/common'
import { type TenantId, unattendedHeader } from '@opengewerk/platform-domain'

import type { FoundIdentity, IdentitySource } from '../api/identity.js'
import type { Database } from '../database/database.js'
import { auditChains } from '../database/schema/audit.js'
import { syncSequences } from '../database/schema/sync.js'

/**
 * How far a tenant has got (opengewerk#1460): the last numbers of the sync and
 * of the log, which between them every change of a record moves on. One that
 * does not travel is in the log alone, and one an application keeps out of its
 * log travels all the same. Two rows by their key. Compared and never read:
 * another mark says that something changed, and neither what nor whether the
 * person may see it.
 */
export function markOf(database: Database, tenantId: TenantId): Promise<string> {
  return database.forTenant({ tenantId }, async (tx) => {
    const [synced] = await tx.select({ at: syncSequences.nextValue }).from(syncSequences)
    const [logged] = await tx.select({ at: auditChains.nextSequence }).from(auditChains)

    return `${String(synced?.at ?? 0)}.${String(logged?.at ?? 0)}`
  })
}

/** How the lines are kept, in milliseconds and in number. */
export interface LineKeeping {
  /** How often the mark of a tenant is read while a page of it listens. */
  readonly looksEvery: number
  /** How often a line says its mark again: that it still stands, and whether it still may. */
  readonly speaksEvery: number
  /** How many lines one account holds at a time. */
  readonly mostPerAccount: number
}

/**
 * The foundation's numbers. A line speaks well within the minute after which
 * a proxy gives up on a silent one. The number is far above the windows
 * somebody has in view at once, and keeps one account from taking the
 * connections of the instance.
 */
export const lineKeeping: LineKeeping = {
  looksEvery: 1_000,
  speaksEvery: 25_000,
  mostPerAccount: 20,
}

interface Line {
  readonly identity: FoundIdentity
  readonly request: IncomingMessage
  readonly response: ServerResponse
  spokenAt: number
}

interface Listening {
  readonly lines: Set<Line>
  mark: string
  timer: ReturnType<typeof setTimeout> | undefined
}

/**
 * The lines the open pages of a tenant hold, over which the server says at
 * once that something changed (opengewerk#1460). A page whose line does not come
 * through asks `GET /sync/mark` instead.
 *
 * The mark is read once a second for each tenant somebody listens in, however
 * many pages that are, and not told by the database: that finds a change
 * whichever process made it, and costs less than a page asking by itself.
 *
 * A line outlives the request that opened it, and the guard only sees that
 * one. Who holds it is therefore asked again before every word: a session
 * that ended, an account that was blocked or a switch to another tenant ends
 * the line. None of that is a use of the session (`unattendedHeader`).
 */
export class ChangeLines implements OnModuleDestroy {
  private readonly tenants = new Map<TenantId, Listening>()
  /** Set once the server closes, which a line opened after it would keep from closing. */
  private closing = false

  constructor(
    private readonly database: Database,
    private readonly identities: IdentitySource,
    private readonly keeping: LineKeeping = lineKeeping,
  ) {}

  /** How many lines stand, for whoever wants to know how busy the instance is, and for the tests. */
  get open(): number {
    return [...this.tenants.values()].reduce((sum, { lines }) => sum + lines.size, 0)
  }

  /** Opens a line for the page that asks and says the mark as it stands. */
  async listen(
    identity: FoundIdentity,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const mark = await markOf(this.database, identity.tenantId)

    if (this.closing) {
      throw new HttpException('Der Server startet gerade neu.', HttpStatus.SERVICE_UNAVAILABLE)
    }

    if (this.heldBy(identity.userId) >= this.keeping.mostPerAccount) {
      throw new HttpException(
        'Es sind zu viele Fenster zugleich offen. Neues erscheint hier trotzdem, nur etwas später.',
        HttpStatus.TOO_MANY_REQUESTS,
      )
    }

    // Gone while the mark was read: nothing would ever take the line off.
    if (response.destroyed) {
      return
    }

    response.writeHead(HttpStatus.OK, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      // What nginx reads to hand each word on at once instead of collecting them.
      'X-Accel-Buffering': 'no',
    })

    // Asked for the head alone, as every route of a `GET` answers a `HEAD` too:
    // to a proxy the answer is complete, and it would hand the connection to the
    // next question, which would wait behind a line that nobody reads.
    if (request.method === 'HEAD') {
      response.end()

      return
    }

    const line: Line = { identity, request, response, spokenAt: 0 }
    const listening = this.tenants.get(identity.tenantId) ?? {
      lines: new Set<Line>(),
      mark,
      timer: undefined,
    }

    listening.lines.add(line)
    this.tenants.set(identity.tenantId, listening)
    response.once('close', () => {
      this.takeOff(line)
    })
    this.say(line, mark)

    if (listening.timer === undefined) {
      this.lookLater(identity.tenantId, listening)
    }
  }

  /** Ends every line, so that the server can close. */
  onModuleDestroy(): void {
    this.closing = true

    for (const { lines } of [...this.tenants.values()]) {
      for (const line of [...lines]) {
        this.end(line)
      }
    }
  }

  private heldBy(userId: string): number {
    return [...this.tenants.values()]
      .flatMap(({ lines }) => [...lines])
      .filter((line) => line.identity.userId === userId).length
  }

  private lookLater(tenantId: TenantId, listening: Listening): void {
    listening.timer = setTimeout(() => {
      void this.look(tenantId, listening)
    }, this.keeping.looksEvery)
    listening.timer.unref()
  }

  private async look(tenantId: TenantId, listening: Listening): Promise<void> {
    try {
      const mark = await markOf(this.database, tenantId)
      const changed = mark !== listening.mark

      listening.mark = mark

      const due = [...listening.lines].filter(
        (line) => changed || Date.now() - line.spokenAt >= this.keeping.speaksEvery,
      )

      await Promise.all(due.map((line) => this.sayIfStillAllowed(line, mark)))
    } catch {
      // The database does not answer. The pages ask by themselves from here on
      // and come back with a line of their own once it does.
      for (const line of [...listening.lines]) {
        this.end(line)
      }
    }

    if (listening.lines.size > 0) {
      this.lookLater(tenantId, listening)
    }
  }

  private async sayIfStillAllowed(line: Line, mark: string): Promise<void> {
    const headers = { ...line.request.headers, [unattendedHeader]: '1' }
    const found = await this.identities.identify({ headers }).catch(() => null)

    if (found?.userId === line.identity.userId && found.tenantId === line.identity.tenantId) {
      this.say(line, mark)
    } else {
      this.end(line)
    }
  }

  private say(line: Line, mark: string): void {
    if (line.response.destroyed) {
      return
    }

    // Nobody reads at the other end: what is written would pile up here.
    if (line.response.writableNeedDrain) {
      line.response.destroy()

      return
    }

    line.spokenAt = Date.now()
    line.response.write(`data: ${mark}\n\n`)
  }

  private end(line: Line): void {
    this.takeOff(line)
    line.response.end()
  }

  private takeOff(line: Line): void {
    const { tenantId } = line.identity
    const listening = this.tenants.get(tenantId)

    if (listening?.lines.delete(line) && listening.lines.size === 0) {
      clearTimeout(listening.timer)
      this.tenants.delete(tenantId)
    }
  }
}
