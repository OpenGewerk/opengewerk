import {
  addDays,
  berlinClock,
  berlinInstant,
  type DeadlineRegistry,
  type IsoDate,
  type PushEntry,
  pushEntries,
  type PushOccasion,
  pushOccasionWords,
  type TenantId,
} from '@opengewerk/domain'
import type { Database, PushDraft, PushRules } from '@opengewerk/platform-server'
import { and, eq } from 'drizzle-orm'

import { decisionNews, openRequest } from '../absences/leave-news.js'
import { stillNews } from '../appointments/appointments.js'
import { deadlineKinds } from '../deadlines/registry.js'
import { infectedFileMarks } from '../database/schema/index.js'
import { pushes } from '../push/outbox.js'
import { tellingDeadline, withinTellingLimits } from './telling-limits.js'
import {
  atWorkToday,
  causeOf,
  deadlineStillDue,
  leadOf,
  type Notification,
  taskStillDue,
} from './notify.js'
import {
  appointmentPush,
  deadlineDuePush,
  infectedFilePush,
  leaveDecisionPush,
  leaveRequestPush,
  taskDuePush,
  testPush,
} from './templates.js'

/**
 * The second channel of the notifications (#284): push messages to the
 * devices of the people in a business, beside the mail of `notify`.
 *
 * The same notifications, raised by the same functions, and decided the same
 * way: `taskStillDue` and `deadlineStillDue` say whether there is still
 * something to tell and whom, for mail and push alike. What differs is only
 * where the message goes and how little it may say. A module never writes a
 * push message itself, as it never writes a mail. Writing, one message per
 * device, and sending are the foundation's (`pushStore`, ADR 0010).
 */

/** Where a tap leads, on a device that works in the office and on one on site. */
const links: Readonly<Record<PushOccasion | 'test', Readonly<Record<PushEntry, string>>>> = {
  task_due: { office: '/aufgaben', site: '/m/' },
  deadline_due: { office: '/fristen', site: '/m/' },
  appointment: { office: '/plantafel', site: '/m/termine' },
  // A request is decided in the office; whoever asked reads the decision where they asked.
  leave_request: { office: '/abwesenheiten', site: '/m/' },
  leave_decision: { office: '/m/urlaub', site: '/m/urlaub' },
  // The task of a refused file is in the office, where whoever leads the business keeps it.
  infected_file: { office: '/aufgaben', site: '/m/' },
  test: { office: '/konto', site: '/m/' },
}

/**
 * What this application says about push to the routes of the foundation: a
 * device works in the office or on site, the occasions in the words of
 * "Konto", and the test message.
 */
export const pushRules: PushRules<PushEntry, PushOccasion> = {
  store: pushes,
  entries: pushEntries,
  entryRefused: 'Ein Gerät arbeitet im Büro ("office") oder auf der Baustelle ("site").',
  occasions: pushOccasionWords,
  test: { text: testPush(), urls: links.test },
}

/** What a push message needs besides its cause: the moment, and the kinds of deadline. */
export interface PushNotifyContext {
  readonly now: Date
  readonly deadlineKinds?: DeadlineRegistry
}

function hoursAfter(now: Date, hours: number): Date {
  return new Date(now.getTime() + hours * 3_600_000)
}

/** The end of the day in Berlin that `now` falls on, a day of a clock change included. */
export function endOfDay(now: Date): Date {
  return endOfBerlinDay(berlinClock(now).day)
}

/** The end of a day in Berlin, a day of a clock change included. */
export function endOfBerlinDay(day: IsoDate): Date {
  return berlinInstant(addDays(day, 1), 0)
}

/** Writes the message of a draft, one per signed in device of its person. */
function writePush(
  database: Database,
  tenantId: TenantId,
  draft: PushDraft<PushEntry, PushOccasion>,
  now: Date,
): Promise<readonly string[]> {
  return pushes.write(database, tenantId, draft, now)
}

/** A notification of one kind, as the writer of that kind receives it. */
type Of<Kind extends Notification['kind']> = Extract<Notification, { readonly kind: Kind }>

/**
 * The push messages of a task due today, one for every device of its person,
 * or none. Only the notifications about somebody who works in the business
 * have a writer here; a message to a customer goes by mail.
 */
export async function pushTaskDue(
  database: Database,
  tenantId: TenantId,
  notification: Of<'task_due'>,
  context: PushNotifyContext,
): Promise<readonly string[]> {
  const actor = { tenantId, reason: 'notification' }
  const task = await database.forTenant(actor, (tx) => taskStillDue(tx, tenantId, notification))

  if (!task) {
    return []
  }

  return writePush(
    database,
    tenantId,
    {
      kind: 'task_due',
      cause: causeOf(notification),
      userId: task.assignee,
      text: taskDuePush(),
      urls: links.task_due,
      // A task due today is worth a message until the day is over.
      expiresAt: endOfDay(context.now),
    },
    context.now,
  )
}

/** The push messages of a deadline that reminds, to the person who answers for it, or none. */
export async function pushDeadlineDue(
  database: Database,
  tenantId: TenantId,
  notification: Of<'deadline_due'>,
  context: PushNotifyContext,
): Promise<readonly string[]> {
  const actor = { tenantId, reason: 'notification' }
  const registry = context.deadlineKinds ?? deadlineKinds
  const due = await database.forTenant(actor, (tx) =>
    deadlineStillDue(tx, tenantId, notification, registry, 'push'),
  )

  if (!due) {
    return []
  }

  return writePush(
    database,
    tenantId,
    {
      kind: 'deadline_due',
      cause: causeOf(notification),
      userId: due.recipient,
      text: deadlineDuePush({ kind: due.kind.title, dueOn: due.deadline.dueOn }),
      urls: links.deadline_due,
      // A reminder comes its lead before the day; a day late it still helps.
      expiresAt: hoursAfter(context.now, 24),
    },
    context.now,
  )
}

/**
 * The push messages of an appointment that is news to a person on it (#290),
 * or none: written only if it is still news when the route raises it, and
 * naming the next time of the appointment.
 */
export async function pushAppointment(
  database: Database,
  tenantId: TenantId,
  notification: Of<'appointment'>,
  context: PushNotifyContext,
): Promise<readonly string[]> {
  const actor = { tenantId, reason: 'notification' }
  const news = await database.forTenant(actor, (tx) =>
    stillNews(tx, tenantId, notification, context.now),
  )

  if (!news) {
    return []
  }

  return writePush(
    database,
    tenantId,
    {
      kind: 'appointment',
      cause: causeOf(notification),
      userId: news.userId,
      text: appointmentPush({ change: notification.change, startsAt: news.startsAt }),
      urls: links.appointment,
      // A day late it still tells somebody where to go, or not to go.
      expiresAt: hoursAfter(context.now, 24),
    },
    context.now,
  )
}

/**
 * A request for leave (#806), to everybody who keeps absences, or to nobody
 * where it was withdrawn or decided before the message was written.
 */
export async function pushLeaveRequest(
  database: Database,
  tenantId: TenantId,
  notification: Of<'leave_request'>,
  context: PushNotifyContext,
): Promise<readonly string[]> {
  const actor = { tenantId, reason: 'notification' }
  const open = await database.forTenant(actor, (tx) =>
    openRequest(tx, notification.absenceId, context.now),
  )

  if (!open) {
    return []
  }

  const written: string[] = []

  for (const userId of open.recipients) {
    written.push(
      ...(await writePush(
        database,
        tenantId,
        {
          kind: 'leave_request',
          cause: causeOf(notification),
          userId,
          text: leaveRequestPush(open.news),
          urls: links.leave_request,
          // A request waits for a decision for days; three of them it is worth a message.
          expiresAt: hoursAfter(context.now, 72),
        },
        context.now,
      )),
    )
  }

  return written
}

/** The decision about a request (#806), to whoever asked, while it stands. */
export async function pushLeaveDecision(
  database: Database,
  tenantId: TenantId,
  notification: Of<'leave_decision'>,
  context: PushNotifyContext,
): Promise<readonly string[]> {
  const actor = { tenantId, reason: 'notification' }
  const decided = await database.forTenant(actor, (tx) =>
    decisionNews(tx, notification.absenceId, notification.decision, context.now),
  )

  if (!decided) {
    return []
  }

  return writePush(
    database,
    tenantId,
    {
      kind: 'leave_decision',
      cause: causeOf(notification),
      userId: decided.userId,
      text: leaveDecisionPush({ decision: notification.decision, span: decided.news }),
      urls: links.leave_decision,
      expiresAt: hoursAfter(context.now, 72),
    },
    context.now,
  )
}

/**
 * The push of a refused file (#1299), to one who leads the business, while
 * the person does; it goes stale at the end of the day. Once per person and
 * day, whatever devices come and go: a mark of the day is written in the
 * transaction that writes the messages, and a mark already there writes
 * none. That transaction asks first whether the person still leads, with
 * the membership held, as the mail does (CodeRabbit on #1302).
 */
export async function pushInfectedFile(
  database: Database,
  tenantId: TenantId,
  notification: Of<'infected_file'>,
  context: PushNotifyContext,
): Promise<readonly string[]> {
  // It holds for the day of the finding it names, as its cause and its mark
  // do, and a finding of a day that is over rings no device (CodeRabbit).
  const expiresAt = endOfBerlinDay(notification.day)

  if (expiresAt.getTime() <= context.now.getTime()) {
    return []
  }

  // One deadline over every wait of the push, the membership and the write
  // locks of the business (CodeRabbit on #1302).
  const deadline = tellingDeadline()
  let lastDay: string | null = null

  return writePush(
    database,
    tenantId,
    {
      kind: 'infected_file',
      cause: causeOf(notification),
      userId: notification.userId,
      text: infectedFilePush(),
      urls: links.infected_file,
      expiresAt,
      // The foundation holds its own reads and its writing to the deadline too.
      until: new Date(deadline.at),
      // A mark of the day already there writes nothing, read before any lock;
      // then the membership held ahead of the write locks of the tenant, in
      // the order shutting somebody out takes them (security review of #1302).
      before: async (tx) => {
        // First in the transaction that writes, so that its locks and the
        // messages keep to the limits of telling a finding.
        await withinTellingLimits(tx, deadline)

        const [told] = await tx
          .select({ id: infectedFileMarks.id })
          .from(infectedFileMarks)
          .where(
            and(
              eq(infectedFileMarks.userId, notification.userId),
              eq(infectedFileMarks.day, notification.day),
            ),
          )
          .limit(1)

        if (told !== undefined) {
          return false
        }

        // What is left for the membership, after the read of the mark.
        await withinTellingLimits(tx, deadline)
        const lead = await leadOf(tx, tenantId, notification.userId)

        if (lead === null || !atWorkToday(lead.lastDay)) {
          return false
        }

        lastDay = lead.lastDay
        // What is left for the write locks of the business that come next.
        await withinTellingLimits(tx, deadline)

        return true
      },
      within: async (tx) => {
        await withinTellingLimits(tx, deadline)

        // The write locks may have been waited for past midnight: the last
        // day, and the day of the finding, are asked again behind them.
        if (!atWorkToday(lastDay) || Date.now() >= expiresAt.getTime()) {
          return false
        }

        const marked = await tx
          .insert(infectedFileMarks)
          .values({ tenantId, userId: notification.userId, day: notification.day })
          .onConflictDoNothing()
          .returning({ id: infectedFileMarks.id })

        // What is left for the messages the foundation writes next.
        await withinTellingLimits(tx, deadline)

        return marked.length > 0
      },
    },
    context.now,
  )
}
