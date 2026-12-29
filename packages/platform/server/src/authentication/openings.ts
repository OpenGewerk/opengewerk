import type { TenantId } from '@opengewerk/platform-domain'

import type { Database } from '../database/database.js'
import { eachInTurn } from './each-in-turn.js'
import { databaseClock, keysNoted, leaveNote, notesOf, takeNoteAway } from './notes.js'
import { type CarriedSession, carryStretch } from './session-sweep.js'
import { waitedInVain } from './wait-at-most.js'

/**
 * A stretch of work a session is still to open in the tenant it was born with
 * (`carryStretch`). The answer does not wait for it longer than a person may,
 * and nobody would hear of it any more should it fail after that: the session
 * would work on, and the log of the tenant would not say so (opengewerk#1424).
 */
interface Opening {
  readonly session: CarriedSession
  readonly appSetUp: boolean
}

/** An opening with the key of its note, and when the session began its work. */
export interface NotedOpening extends Opening {
  readonly key: string
  readonly at: Date
}

const openingNotes = 'stretch-to-open:'

/** Notes that a session just written opens its stretch. Null where it has no tenant yet. */
export async function noteOpening(
  database: Database,
  session: CarriedSession,
  appSetUp: boolean,
): Promise<NotedOpening | null> {
  if (!session.activeTenantId) {
    return null
  }

  const { id, userId, activeTenantId, deviceId, signInMethod } = session
  const opening: Opening = {
    session: { id, userId, activeTenantId, deviceId, signInMethod },
    appSetUp,
  }
  const key = `${openingNotes}${id}`

  return database.forInstance(async (tx) => {
    const at = await databaseClock(tx)

    await leaveNote(tx, { key, value: opening, at })

    return { ...opening, key, at }
  }, userId)
}

async function open(
  database: Database,
  { key, session, appSetUp, at }: NotedOpening,
): Promise<void> {
  await carryStretch(database, session, appSetUp, at)
  await takeNoteAway(database, key)
}

/**
 * Opens it as far as that works now. The session is written either way, and
 * nobody is told otherwise because of a log that cannot be written: the note
 * stays, and the hourly pass opens it, with the time of then. Not where the
 * person has no access to the tenant any more by that time, or where the session
 * left and came back meanwhile, which opened a stretch of its own.
 */
export async function openNoted(database: Database, noted: NotedOpening | null): Promise<void> {
  if (noted === null) {
    return
  }

  await open(database, noted).catch((error: unknown) => {
    console.error(
      'Ein Arbeitsabschnitt ließ sich nicht öffnen; ' +
        'der nächste Lauf über die Sitzungen holt es nach.',
      error,
    )
  })
}

/** Which of these sessions are still to open their stretch. */
export async function sessionsToOpen(
  database: Database,
  sessions: readonly string[],
): Promise<ReadonlySet<string>> {
  const left = await keysNoted(
    database,
    sessions.map((id) => `${openingNotes}${id}`),
  )

  return new Set(sessions.filter((id) => left.has(`${openingNotes}${id}`)))
}

/**
 * Opens what is left to be opened, for the hourly pass. One in a tenant whose
 * log was waited for in vain before is not asked again, as for the stretches
 * that close (`closings.ts`).
 */
export async function finishOpenings(database: Database): Promise<void> {
  const notes = await notesOf<Opening>(database, openingNotes)
  const busy = new Map<string, unknown>()

  await eachInTurn(
    notes.map(({ key, value, at }) => async () => {
      const tenantId = value.session.activeTenantId as TenantId

      if (busy.has(tenantId)) {
        throw busy.get(tenantId)
      }

      try {
        await open(database, { ...value, key, at })
      } catch (error) {
        if (waitedInVain(error)) {
          busy.set(tenantId, error)
        }

        throw error
      }
    }),
  )
}
