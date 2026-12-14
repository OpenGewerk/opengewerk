import {
  type Database,
  type InfectedFileHandler,
  leadsItsTenant,
} from '@opengewerk/platform-server'
import { authUsers, memberships } from '@opengewerk/platform-server/schema'
import { and, eq, isNull, like, sql } from 'drizzle-orm'

import { tasks } from '../database/schema/tasks.js'
import { todayInGermany } from '../today.js'

/** The title of the task a refused file leaves for whoever leads the business. */
export const infectedFileTaskTitle = 'Datei mit Schadsoftware abgewiesen'

/** A size as the office reads it, in kB or MB. */
function sizeInWords(bytes: number): string {
  return bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`
    : `${Math.max(1, Math.round(bytes / 1_000)).toLocaleString('de-DE')} kB`
}

/**
 * Tells whoever leads the business of a file the virus scanner refused (#340):
 * a task for each owner who still works there, due today, naming who sent it,
 * what the scanner found and the checksum to recognise it by. Once per file
 * and owner, however many devices send the same bytes.
 */
export function infectedFileTasks(database: Database): InfectedFileHandler {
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

    await database.forTenant(identity, async (tx) => {
      // One at a time per file, so that two devices sending the same bytes at
      // once leave one task each and not two.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`infected:${file.sha256}`}, 0))`,
      )
      const today = todayInGermany()
      const leads = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, identity.tenantId),
            leadsItsTenant(),
            isNull(memberships.blockedAt),
            sql`(${memberships.lastDay} is null or ${memberships.lastDay} >= ${today})`,
          ),
        )
      const notes =
        `${sender?.name ?? 'Jemand'} wollte am ${today.split('-').reverse().join('.')} eine Datei ` +
        `hochladen (${file.mediaType}, ${sizeInWords(file.sizeBytes)}), in der der Virenscanner ` +
        `Schadsoftware gefunden hat: ${file.signature}. Sie ist nicht gespeichert. Das Gerät, ` +
        `von dem sie kam, gehört geprüft.\n\nPrüfsumme: ${file.sha256}`

      for (const lead of leads) {
        const [open] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.tenantId, identity.tenantId),
              eq(tasks.assigneeUserId, lead.userId),
              eq(tasks.title, infectedFileTaskTitle),
              like(tasks.notes, `%Prüfsumme: ${file.sha256}`),
              isNull(tasks.deletedAt),
            ),
          )
          .limit(1)

        if (!open) {
          await tx.insert(tasks).values({
            tenantId: identity.tenantId,
            title: infectedFileTaskTitle,
            notes,
            dueOn: today,
            assigneeUserId: lead.userId,
          })
        }
      }
    })
  }
}
