import {
  type Database,
  type InfectedFileHandler,
  leadsItsTenant,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { authUsers, memberships } from '@opengewerk/platform-server/schema'
import type { IsoDate } from '@opengewerk/domain'
import { and, eq, isNull, sql } from 'drizzle-orm'

import { tasks } from '../database/schema/tasks.js'
import { tellInfectedFile } from '../notifications/infected-file.js'
import { tellingDeadline, withinTellingLimits } from '../notifications/telling-limits.js'
import { infectedFileTaskTitle } from '../notifications/templates.js'
import { todayInGermany } from '../today.js'

export { infectedFileTaskTitle }

/** What the task says first, above the files. */
const infectedFileIntro =
  'In diesen Dateien hat der Virenscanner heute Schadsoftware gefunden. Sie sind nicht ' +
  'gespeichert. Die Geräte, von denen sie kamen, gehören geprüft.'

/** How many files a task names one by one; the ones after are counted. */
export const listedFindings = 20

/** The notes of the task with one file more: a line of its own, or one more counted. */
export function withFinding(notes: string, line: string): string {
  const lines = notes.split('\n')
  const listed = lines.filter((entry) => entry.startsWith('- ')).length
  const more = /^Dazu (\d+) weitere\.$/.exec(lines.at(-1) ?? '')

  if (listed < listedFindings) {
    return `${notes}\n${line}`
  }

  return more
    ? [...lines.slice(0, -1), `Dazu ${String(Number(more[1]) + 1)} weitere.`].join('\n')
    : `${notes}\n\nDazu 1 weitere.`
}

/**
 * The line of one finding: one line whatever the name of the sender holds,
 * so that every finding counts once among the twenty.
 */
export function findingLine(
  sender: string | undefined,
  file: { signature: string; mediaType: string; sizeBytes: number; sha256: string },
): string {
  // A run of breaks of a line becomes a space; every other character stays
  // as it is. One class and no group, so that a long name costs a single pass.
  const oneLine = (text: string) => text.replace(/[\n\r\v\f\u0085\u2028\u2029]+/g, ' ')

  return (
    `- ${oneLine(sender ?? '') || 'Jemand'}: ${oneLine(file.signature)} in einer Datei ` +
    `(${file.mediaType}, ${sizeInWords(file.sizeBytes)}), Prüfsumme ${file.sha256}`
  )
}

export { infectedTellingLimits } from '../notifications/telling-limits.js'

/** A size as the office reads it, in kB or MB. */
function sizeInWords(bytes: number): string {
  return bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`
    : `${Math.max(1, Math.round(bytes / 1_000)).toLocaleString('de-DE')} kB`
}

/**
 * Tells whoever leads the business of a file the virus scanner refused (#340):
 * one task a day for each owner who still works there, which names who sent
 * each file, what the scanner found and the checksum to recognise it by, the
 * first twenty one by one and the rest as a number. A file already named is
 * not named again, however many devices send the same bytes; past the
 * twentieth, a file sent again is counted again. However many files somebody
 * sends, an owner gets one task a day.
 *
 * Told as well by mail and by push (#1299), once per owner and day: the mail
 * names the first finding of the day as the task does, the push only that
 * there is one. `origin` is where the instance is reached, for the link of
 * the mail.
 */
export function infectedFileTasks(database: Database, origin: string): InfectedFileHandler {
  return async (identity, file) => {
    // The name of an account is the instance's, read where the foundation
    // reads it.
    const [sender] = await database.forInstance(
      (tx) =>
        tx
          .select({ name: authUsers.name })
          .from(authUsers)
          .where(eq(authUsers.id, identity.userId))
          .limit(1),
      identity.userId,
    )

    // The day the mail and the push name and are told once by: the day of the
    // task, read behind the lock (security review of #1302), so that a
    // finding told past midnight is the next day's in all three.
    let toldOn = todayInGermany()
    const line = findingLine(sender?.name, file)

    // Written by the server, not by the sender: the task has no author
    // (`createdBy` stays empty, as for a deadline), which tells it from one
    // somebody made by hand with the same title.
    // Who is told, each with the finding the mail names: the first of the
    // day, as the task starts with it, whichever finding writes the mail
    // first (CodeRabbit on #1302).
    let told: readonly { readonly userId: string; readonly finding: string }[]
    let failed: { readonly error: unknown } | null = null

    // One deadline over every wait of the task, asked again before each
    // statement that may wait, a second try after midnight included
    // (CodeRabbit on #1302).
    const deadline = tellingDeadline()
    // Thrown where midnight passed while the task was written: it is taken
    // back and written again for the new day.
    const dayTurned = new Error('day turned')

    const writeTasks = () =>
      database.forTenant({ tenantId: identity.tenantId, reason: 'virus-scan' }, async (tx) => {
        await withinTellingLimits(tx, deadline)
        // One at a time per business, so that two files at once land in the
        // same task and not in two.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`infected:${identity.tenantId}`}, 0))`,
        )
        // After the lock, which may have waited past midnight: the task is
        // the one of the day it is written on, for who leads the business
        // on it (CodeRabbit on #1302).
        const today = todayInGermany()
        toldOn = today
        await withinTellingLimits(tx, deadline)
        const leads = await leadsOn(tx, identity.tenantId, today)
        const firsts = new Map<string, string>()

        for (const lead of leads) {
          await withinTellingLimits(tx, deadline)
          // Today's task, done or not: a finding after it was ticked off goes
          // into it and opens it again, so that a day keeps one task.
          const [open] = await tx
            .select({ id: tasks.id, notes: tasks.notes, status: tasks.status })
            .from(tasks)
            .where(
              and(
                eq(tasks.tenantId, identity.tenantId),
                eq(tasks.assigneeUserId, lead.userId),
                eq(tasks.title, infectedFileTaskTitle),
                eq(tasks.dueOn, today),
                isNull(tasks.createdBy),
                isNull(tasks.deletedAt),
              ),
            )
            .limit(1)

          await withinTellingLimits(tx, deadline)

          firsts.set(lead.userId, firstFindingIn(open?.notes) ?? line)

          if (!open) {
            await tx.insert(tasks).values({
              tenantId: identity.tenantId,
              title: infectedFileTaskTitle,
              notes: `${infectedFileIntro}\n\n${line}`,
              dueOn: today,
              assigneeUserId: lead.userId,
            })
          } else {
            // Named already: a line that ends in its checksum.
            const known = (open.notes ?? '')
              .split('\n')
              .some((entry) => entry.startsWith('- ') && entry.endsWith(`Prüfsumme ${file.sha256}`))

            // A file already named opens a ticked-off task again all the same,
            // since it came again; one still open is left as it is.
            if (!known || open.status === 'done') {
              await tx
                .update(tasks)
                .set({
                  notes: known ? open.notes : withFinding(open.notes ?? infectedFileIntro, line),
                  status: 'open',
                })
                .where(eq(tasks.id, open.id))
            }
          }
        }

        if (todayInGermany() !== today) {
          throw dayTurned
        }

        return leads.map((lead) => ({
          userId: lead.userId,
          finding: firsts.get(lead.userId) ?? line,
        }))
      })

    try {
      told = await writeTasks().catch((error: unknown) =>
        error === dayTurned ? writeTasks() : Promise.reject(error),
      )
    } catch (error) {
      // The task could not be written, its lock held too long perhaps: the
      // mail and the push are then all that tells of the finding.
      failed = { error }
      console.error('Die Aufgabe zu einem Fund ließ sich nicht schreiben.', error)
      // One deadline of its own: the task's may be used up by now.
      const reading = tellingDeadline()
      const readLeads = (day: IsoDate) =>
        database.forTenant({ tenantId: identity.tenantId, reason: 'virus-scan' }, async (tx) => {
          await withinTellingLimits(tx, reading)

          const leads = await leadsOn(tx, identity.tenantId, day)
          const named: { userId: string; finding: string }[] = []

          // The first finding of a task of the day there is, as the mail
          // names it on the way the task was written (CodeRabbit on #1302).
          for (const lead of leads) {
            await withinTellingLimits(tx, reading)
            const [open] = await tx
              .select({ notes: tasks.notes })
              .from(tasks)
              .where(
                and(
                  eq(tasks.tenantId, identity.tenantId),
                  eq(tasks.assigneeUserId, lead.userId),
                  eq(tasks.title, infectedFileTaskTitle),
                  eq(tasks.dueOn, day),
                  isNull(tasks.createdBy),
                  isNull(tasks.deletedAt),
                ),
              )
              .limit(1)

            named.push({ userId: lead.userId, finding: firstFindingIn(open?.notes) ?? line })
          }

          return named
        })

      toldOn = todayInGermany()
      told = await readLeads(toldOn)
        .then(async (named) => {
          // Past midnight meanwhile: read again for the new day, whose push
          // still goes out (CodeRabbit on #1302).
          const now = todayInGermany()

          if (now === toldOn) {
            return named
          }

          toldOn = now

          return readLeads(now)
        })
        .catch((error: unknown) => {
          console.error('Wer den Betrieb führt, ließ sich für die Meldung nicht lesen.', error)

          return []
        })
    }

    // After the task, outside its transaction and its lock: a mail or a push
    // that cannot be written keeps nobody's task from being written.
    for (const { userId, finding } of told) {
      await tellInfectedFile(database, identity.tenantId, { userId, day: toldOn, finding }, origin)
    }

    if (failed) {
      throw failed.error
    }
  }
}

/** The first finding a task names, its first line that starts as a finding does. */
function firstFindingIn(notes: string | null | undefined): string | null {
  return (notes ?? '').split('\n').find((entry) => entry.startsWith('- ')) ?? null
}

/** Who leads the business on a day: the owners not shut out and not past their last day. */
function leadsOn(
  tx: TenantTransaction,
  tenantId: Parameters<InfectedFileHandler>[0]['tenantId'],
  today: string,
): Promise<readonly { readonly userId: string }[]> {
  return tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        leadsItsTenant(),
        isNull(memberships.blockedAt),
        sql`(${memberships.lastDay} is null or ${memberships.lastDay} >= ${today})`,
      ),
    )
}
