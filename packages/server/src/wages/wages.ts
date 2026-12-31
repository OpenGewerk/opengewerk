import {
  addDays,
  type AwayDay,
  awayDaysOf,
  berlinDay,
  businessVisitsOf,
  countedOnce,
  effectiveEntries,
  type HolidaySetting,
  isCalendarDay,
  type IsoDate,
  minutesOfPiece,
  type PersonId,
  shippedRules,
  type SiteVisit,
  type SupplementRow,
  supplementsOf,
  type TenantId,
  type TenantParameterKey,
  type WageEntry,
  type WagePolicy,
} from '@opengewerk/domain'
import { siteFederalState } from '@opengewerk/domain/state-duty'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm'

import { holidaySettingOf, feastsOf } from '../absences/absences.js'
import { parameterHistory } from '../database/parameters.js'
import {
  jobs,
  nightsAway,
  payrollLines,
  payrollPeople,
  people,
  sites,
  timeEntries,
} from '../database/schema/index.js'

/**
 * A month of wages as far as OpenGewerk knows it (#347, Feature-Gliederung
 * 4.4): what each person recorded, the supplements on it and the days away.
 * How it is worked out is in `domain`; here it meets the recorded time, the
 * holidays and what the business pays. No wage is in it, because none is kept.
 */

/** Something the request cannot have, with the sentence that says why. */
export class WagesRefused extends Error {}

/** One person in a month of wages. */
export interface PersonWages {
  readonly personId: string
  readonly name: string
  readonly workMinutes: number
  readonly travelMinutes: number
  readonly supplements: readonly SupplementRow[]
  readonly daysAway: readonly AwayDay[]
  /** Whether the business is the first place of work, as the days away were counted with it. */
  readonly businessIsFirstWorkplace: boolean
  /** The nights away entered, each by the day it began, from the one before the month on. */
  readonly nights: readonly IsoDate[]
}

export interface WageMonth {
  readonly month: string
  /** Whether the business pays anything on top, at the end of the month. */
  readonly policySet: boolean
  /** Where its holidays are from, or null: without it no day is one. */
  readonly state: HolidaySetting['state'] | null
  readonly people: readonly PersonWages[]
}

/** The first and the last day of a month, `YYYY-MM`, or a refusal. */
export function daysOfMonth(month: string): { readonly from: IsoDate; readonly to: IsoDate } {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new WagesRefused('Ein Monat ist Jahr und Monat, etwa 2026-10.')
  }

  // The rules on supplements and meals begin here, and nothing counts a month without them.
  if (month < '2020-01') {
    throw new WagesRefused('Vor Januar 2020 rechnet OpenGewerk keine Löhne.')
  }

  const from = `${month}-01` as IsoDate
  const [year = 0, number = 1] = month.split('-').map(Number)

  return { from, to: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) as IsoDate }
}

/** What the business pays on each day, out of its settings with their periods. */
async function policiesOf(tx: TenantTransaction): Promise<(on: IsoDate) => WagePolicy> {
  const rows = (await parameterHistory(tx)).filter((row) => row.key.startsWith('wage.'))
  const known = new Map<IsoDate, WagePolicy>()

  return (on) => {
    const found = known.get(on)

    if (found !== undefined) {
      return found
    }

    const at = (key: TenantParameterKey, otherwise = 0) =>
      rows.find(
        (row) =>
          row.key === key &&
          row.validFrom <= on &&
          (row.validUntil === null || row.validUntil >= on),
      )?.value ?? otherwise
    const night = at('wage.night_basis_points')
    const holiday = at('wage.holiday_basis_points')
    const policy: WagePolicy = {
      nightBasisPoints: night,
      // Nothing of its own, never set or emptied, is what the night and the holiday pay.
      nightLateBasisPoints: at('wage.night_late_basis_points') || night,
      sundayBasisPoints: at('wage.sunday_basis_points'),
      holidayBasisPoints: holiday,
      highHolidayBasisPoints: at('wage.high_holiday_basis_points') || holiday,
      emergencyBasisPoints: at('wage.emergency_basis_points'),
      nightFrom: at(
        'wage.night_from_minute',
        shippedRules.valueAt('wage.night_from', 'minutes', on),
      ),
      nightUntil: at(
        'wage.night_until_minute',
        shippedRules.valueAt('wage.night_until', 'minutes', on),
      ),
      onlyHighest: at('wage.only_highest') === 1,
      eves: at('wage.eves') === 1,
      awayDayCents: at('wage.away_day_cents'),
      awayNightCents: at('wage.away_night_cents'),
    }

    known.set(on, policy)

    return policy
  }
}

/**
 * The days each account was at each site, out of the entries that count, and
 * those at the business: work without a job, for whoever has no first place of
 * work and is away there, too.
 */
async function visitsOf(
  tx: TenantTransaction,
  userIds: readonly string[],
  days: { readonly from: IsoDate; readonly to: IsoDate },
): Promise<ReadonlyMap<string, readonly SiteVisit[]>> {
  // Also for who was nowhere, so that a later month does not read them again.
  const found = new Map<string, SiteVisit[]>(userIds.map((id) => [id, []]))

  if (userIds.length === 0) {
    return found
  }

  const restart = Math.max(
    ...[days.from, days.to].map((on) =>
      Number(shippedRules.valueAt('wage.meal_restart', 'days', on)),
    ),
  )
  // Whoever was at a place that long before one of the days is still in its three months. The
  // days themselves begin up to a week before the first, with its nights and entries.
  const looked = addDays(days.from, -(restart + 12))
  const { rows } = await tx.execute<{
    user_id: string
    site_id: string
    on: IsoDate
    abroad: boolean
    until: number
  }>(sql`
    with worked as (
      select t.user_id, j.site_id, s.country <> 'DE' as abroad,
             t.ended_at as until,
             (t.started_at at time zone 'Europe/Berlin')::date as first,
             ((t.ended_at - interval '1 microsecond') at time zone 'Europe/Berlin')::date as last
        from time_entries t
        join jobs j on j.tenant_id = t.tenant_id and j.id = t.job_id
        join sites s on s.tenant_id = j.tenant_id and s.id = j.site_id
       where t.user_id in (${sql.join(
         userIds.map((id) => sql`${id}`),
         sql`, `,
       )})
         and not t.withdrawn and t.deleted_at is null
         -- Not "no break": of that the planner expects a single row where only work was recorded,
         -- and then goes through all the jobs and sites for each entry.
         and t.kind in ('work', 'travel')
         -- To the end of the week the last month ends in: its days there count together.
         and t.started_at < ${days.to}::date + 8
         and not exists (select 1 from time_entries c
                          where c.tenant_id = t.tenant_id and c.corrects_entry_id = t.id)
       -- The days are worked out once for an entry, not again wherever they are asked for.
       offset 0
    ), visits as (
      -- Every day somebody worked there, a shift past midnight on both of its days: the three
      -- days in a week count the days of work at the place. An entry has 24 hours at most, and
      -- with those of the spring change it is on three days; \`generate_series\` took most of
      -- the time over the entries of years.
      select user_id, site_id, abroad, first + n as "on",
             extract(epoch from max(until))::float8 as until
        from worked
        join (values (0), (1), (2)) as days (n) on first + n <= last
       group by user_id, site_id, abroad, first + n
    ), gaps as (
      select *, "on" - lag("on") over (partition by user_id, site_id order by "on") as gap
        from visits
    ), runs as (
      -- What counts for the three months begins after the last longer time without the place
      -- (section 9 (4a) sentence 7 EStG), or with the first day there where there was none; a
      -- place nobody was at since is not asked about.
      select *, max("on") over at_site as left_on,
             max("on") filter (where "on" <= ${looked}::date and gap > ${restart}) over at_site as begun,
             -- Over nights entered somebody stays where they were last, however long ago that is.
             max("on") filter (where "on" <= ${looked}::date) over (partition by user_id) as last_before
        from gaps
      window at_site as (partition by user_id, site_id)
    )
    select user_id, site_id, "on"::text as "on", abroad, until
      from runs
     where left_on >= least(last_before, ${looked}::date) and (begun is null or "on" >= begun)`)

  for (const row of rows) {
    const visits = found.get(row.user_id) ?? []

    visits.push({ siteId: row.site_id, on: row.on, abroad: row.abroad, until: row.until })
    found.set(row.user_id, visits)
  }

  for (const [userId, entries] of await entriesWithoutFirstWorkplace(tx, userIds, days.to)) {
    found.set(userId, [...(found.get(userId) ?? []), ...businessVisitsOf(entries)])
  }

  return found
}

/**
 * The entries that count of those of these accounts whose first place of work
 * is not the business, now or in a month that went out: only they need the
 * days there. Read as they are and counted in `domain`, with the same rule as
 * the month itself, instead of asking the database for what overlaps what: that
 * grew with the square of the entries.
 */
async function entriesWithoutFirstWorkplace(
  tx: TenantTransaction,
  userIds: readonly string[],
  until: IsoDate,
) {
  const found = new Map<string, Parameters<typeof businessVisitsOf>[0][number][]>()

  for (const { userId, ...entry } of await tx
    .select({
      userId: timeEntries.userId,
      id: timeEntries.id,
      kind: timeEntries.kind,
      jobId: timeEntries.jobId,
      startedAt: timeEntries.startedAt,
      endedAt: timeEntries.endedAt,
    })
    .from(timeEntries)
    .where(
      and(
        inArray(
          timeEntries.userId,
          tx
            .select({ userId: sql<string>`${people.userId}` })
            .from(people)
            .leftJoin(payrollPeople, eq(payrollPeople.personId, people.id))
            .where(
              and(
                inArray(people.userId, [...userIds]),
                or(
                  eq(payrollPeople.businessIsFirstWorkplace, false),
                  sql`exists (select 1 from payroll_lines l where l.tenant_id = ${people.tenantId}
                                 and l.person_id = ${people.id} and not l.business_is_first_workplace)`,
                ),
              ),
            ),
        ),
        ne(timeEntries.kind, 'break'),
        eq(timeEntries.withdrawn, false),
        isNull(timeEntries.deletedAt),
        lt(timeEntries.startedAt, sql`${until}::date + 8`),
        sql`not exists (select 1 from time_entries c
                         where c.tenant_id = ${timeEntries.tenantId} and c.corrects_entry_id = ${timeEntries.id})`,
      ),
    )) {
    const own = found.get(userId) ?? []

    own.push(entry)
    found.set(userId, own)
  }

  return found
}

/** The visits of everybody to the sites, read once for many months. */
export type WageVisits = ReadonlyMap<string, readonly SiteVisit[]>

/** All the visits the months between two days look at. */
export async function wageVisits(
  tx: TenantTransaction,
  from: IsoDate,
  to: IsoDate,
): Promise<WageVisits> {
  const accounts = await tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(isNull(people.deletedAt), isNotNull(people.userId)))

  return visitsOf(
    tx,
    accounts.flatMap((each) => (each.userId === null ? [] : [each.userId])),
    { from, to },
  )
}

/**
 * The nights away of these people, over the days their entries are read for.
 * Those before go back to the first of a row that runs into them, however long
 * it is: over nights without an entry somebody is still where they were last.
 */
async function nightsOf(
  tx: TenantTransaction,
  personIds: readonly string[],
  days: { readonly from: IsoDate; readonly to: IsoDate },
): Promise<ReadonlyMap<string, readonly IsoDate[]>> {
  const found = new Map<string, IsoDate[]>()

  if (personIds.length === 0) {
    return found
  }

  const { rows } = await tx.execute<{ person_id: string; night_of: IsoDate }>(sql`
    with rows_begun as (
      select n.person_id, max(n.night_of) as on_day
        from nights_away n
       where n.person_id in (${sql.join(
         personIds.map((id) => sql`${id}`),
         sql`, `,
       )})
         and n.deleted_at is null and n.night_of <= ${days.from}::date
         and not exists (select 1 from nights_away b
                          where b.tenant_id = n.tenant_id and b.person_id = n.person_id
                            and b.deleted_at is null and b.night_of = n.night_of - 1)
       group by n.person_id
    )
    select n.person_id, n.night_of::text as night_of
      from nights_away n
      left join rows_begun r on r.person_id = n.person_id
     where n.person_id in (${sql.join(
       personIds.map((id) => sql`${id}`),
       sql`, `,
     )})
       and n.deleted_at is null
       and n.night_of between coalesce(r.on_day, ${days.from}::date) and ${days.to}::date
     order by n.night_of`)

  for (const row of rows) {
    const own = found.get(row.person_id) ?? []

    own.push(row.night_of)
    found.set(row.person_id, own)
  }

  return found
}

/** The month for everybody with a file and an account, by name. */
export async function wageMonth(
  tx: TenantTransaction,
  month: string,
  /** Read once for several months; a month only looks at the days up to it. */
  known?: WageVisits,
): Promise<WageMonth> {
  const days = daysOfMonth(month)
  const somebody = (
    await tx
      .select({
        id: people.id,
        name: people.name,
        userId: people.userId,
        joinedOn: people.joinedOn,
        leftOn: people.leftOn,
        businessIsFirstWorkplace: payrollPeople.businessIsFirstWorkplace,
      })
      .from(people)
      .leftJoin(payrollPeople, eq(payrollPeople.personId, people.id))
      .where(and(isNull(people.deletedAt), isNotNull(people.userId)))
      .orderBy(asc(people.name), asc(people.id))
  )
    // Who left the day before is still looked at: the last shift may go past midnight, and
    // the way home from the last night away is a day of this month.
    .filter((person) => person.leftOn === null || person.leftOn >= addDays(days.from, -1))
  const userIds = somebody.flatMap((person) => (person.userId === null ? [] : [person.userId]))
  // A month that went out keeps whether the business was the first place of
  // work then, as it keeps the salary: its first line tells (#348).
  const kept = new Map<string, boolean>()

  for (const row of await tx
    .select({ personId: payrollLines.personId, at: payrollLines.businessIsFirstWorkplace })
    .from(payrollLines)
    .where(eq(payrollLines.forMonth, days.from))
    .orderBy(asc(payrollLines.id))) {
    if (!kept.has(row.personId)) {
      kept.set(row.personId, row.at)
    }
  }
  const setting = await holidaySettingOf(tx)
  const policyOn = await policiesOf(tx)
  const entries = new Map<string, WageEntry[]>()
  // The holidays of the sites in another state than the business, without the
  // local ones, which nobody set there.
  const elsewhere = new Map<string, (on: IsoDate) => boolean>()

  // A week more on both sides: a night over the turn of the month, and a
  // correction that moved an entry into it. A shift over midnight counts for one of
  // its days by what the days beside it have, and where shift follows shift by what
  // those beside them have: both months have to come to the same answer.
  for (const row of userIds.length === 0
    ? []
    : await tx
        .select({
          userId: timeEntries.userId,
          id: timeEntries.id,
          kind: timeEntries.kind,
          startedAt: timeEntries.startedAt,
          endedAt: timeEntries.endedAt,
          correctsEntryId: timeEntries.correctsEntryId,
          withdrawn: timeEntries.withdrawn,
          jobId: timeEntries.jobId,
          siteId: jobs.siteId,
          emergencyAt: jobs.emergencyAt,
          federalState: sites.federalState,
          postalCode: sites.postalCode,
          country: sites.country,
          corrected: sql<boolean>`exists (select 1 from time_entries c where c.tenant_id = ${timeEntries.tenantId} and c.corrects_entry_id = ${timeEntries.id})`,
        })
        .from(timeEntries)
        .leftJoin(jobs, eq(jobs.id, timeEntries.jobId))
        .leftJoin(sites, eq(sites.id, jobs.siteId))
        .where(
          and(
            inArray(timeEntries.userId, userIds),
            isNull(timeEntries.deletedAt),
            gte(timeEntries.startedAt, sql`${addDays(days.from, -7)}::date`),
            lt(timeEntries.startedAt, sql`${addDays(days.to, 7)}::date`),
          ),
        )) {
    const { userId, emergencyAt, corrected, federalState, postalCode, country, ...entry } = row

    if (entry.siteId !== null) {
      const there = siteFederalState({ federalState, postalCode, country })?.state

      if (there !== undefined && there !== setting?.state) {
        elsewhere.set(entry.siteId, feastsOf({ state: there, local: [] }))
      }
    }

    if (!corrected) {
      const own = entries.get(userId) ?? []

      own.push({
        ...entry,
        abroad: country !== null && country !== 'DE',
        emergency: emergencyAt !== null,
      })
      entries.set(userId, own)
    }
  }

  // Read once for several months; an account linked meanwhile is read anew.
  const missing = known === undefined ? userIds : userIds.filter((each) => !known.has(each))
  const visits = new Map([
    ...(known ?? []),
    ...(missing.length === 0 ? [] : await visitsOf(tx, missing, days)),
  ])
  const nights = await nightsOf(
    tx,
    somebody.map((person) => person.id),
    { from: addDays(days.from, -7), to: addDays(days.to, 7) },
  )

  const last = policyOn(days.to)
  const atHome = feastsOf(setting)
  const left = new Set(
    somebody.flatMap(({ id, leftOn }) => (leftOn !== null && leftOn < days.from ? [id] : [])),
  )

  return {
    month,
    policySet: Object.entries(last).some(
      ([key, value]) =>
        !key.startsWith('nightFrom') &&
        !key.startsWith('nightUntil') &&
        // Which of several counts pays nothing by itself.
        typeof value === 'number' &&
        value > 0,
    ),
    state: setting?.state ?? null,
    people: somebody
      .map((person) => {
        // Only what was worked for the business: the account of time ends with the
        // last day too, and `timeWithoutFile` names the rest. By the day it began.
        const employedOn = (on: IsoDate) =>
          (person.joinedOn === null || on >= person.joinedOn) &&
          (person.leftOn === null || on <= person.leftOn)
        const own = (entries.get(person.userId ?? '') ?? []).filter((entry) =>
          employedOn(berlinDay(entry.startedAt)),
        )
        const away = nights.get(person.id) ?? []
        // Not said yet, the business is: the careful answer for what stays free of tax.
        const atBusiness = kept.get(person.id) ?? person.businessIsFirstWorkplace ?? true
        const pieces = countedOnce(effectiveEntries(own))
        const minutesOf = (kind: 'work' | 'travel') =>
          pieces
            .filter(({ entry }) => entry.kind === kind)
            .reduce((sum, piece) => {
              const on = berlinDay(piece.entry.startedAt)

              return on < days.from || on > days.to ? sum : sum + minutesOfPiece(piece)
            }, 0)

        return {
          personId: person.id,
          name: person.name,
          workMinutes: minutesOf('work'),
          travelMinutes: minutesOf('travel'),
          supplements: supplementsOf(own, days, policyOn, shippedRules, (on, entry) =>
            (elsewhere.get(entry.siteId ?? '') ?? atHome)(on),
          ),
          daysAway: awayDaysOf(
            own,
            new Set(away.filter(employedOn)),
            visits.get(person.userId ?? '') ?? [],
            days,
            policyOn,
            shippedRules,
            atBusiness,
          ),
          businessIsFirstWorkplace: atBusiness,
          nights: away.filter((night) => night >= addDays(days.from, -1) && night <= days.to),
        }
      })
      // Gone before the month, somebody is in it only with what their last day left to it.
      .filter(
        (person) =>
          !left.has(person.personId) || person.supplements.length > 0 || person.daysAway.length > 0,
      ),
  }
}

/** Enters a night away, or takes it out again. Twice the same is the same. */
export async function setNightAway(
  tx: TenantTransaction,
  tenantId: TenantId,
  personId: string,
  nightOf: unknown,
  away: boolean,
  today: IsoDate,
): Promise<void> {
  if (!isCalendarDay(nightOf)) {
    throw new WagesRefused('Die Nacht ist kein Datum.')
  }

  // From the year before to the next one: a mistyped year would come into one
  // that was deleted long ago and could not be deleted again.
  if (away && Math.abs(Number(nightOf.slice(0, 4)) - Number(today.slice(0, 4))) > 1) {
    throw new WagesRefused(
      'Eine Übernachtung lässt sich nur vom letzten bis zum nächsten Jahr eintragen.',
    )
  }

  const [person] = isUuid(personId)
    ? await tx
        .select({
          id: people.id,
          joinedOn: people.joinedOn,
          leftOn: people.leftOn,
          userId: people.userId,
        })
        .from(people)
        .where(and(eq(people.id, personId as PersonId), isNull(people.deletedAt)))
        // Against the deletion of the file, which would leave the night behind.
        .for('share')
    : []

  if (!person) {
    throw new WagesRefused('Diese Person gibt es hier nicht.')
  }

  if (away && person.joinedOn !== null && nightOf < person.joinedOn) {
    throw new WagesRefused('In dieser Nacht war die Person noch nicht eingetreten.')
  }

  if (away && person.leftOn !== null && nightOf > person.leftOn) {
    throw new WagesRefused('In dieser Nacht war die Person schon ausgetreten.')
  }

  // The month reads only files with an access, as their time is theirs; a
  // night of one without would count nowhere, or alone as a day away.
  if (away && person.userId === null) {
    throw new WagesRefused(
      'Eine Übernachtung gibt es nur für eine Akte mit Zugang, denn nur sie hat Zeiten.',
    )
  }

  if (away) {
    await tx
      .insert(nightsAway)
      .values({ tenantId, personId: person.id, nightOf })
      .onConflictDoNothing()
  } else {
    await tx
      .delete(nightsAway)
      .where(and(eq(nightsAway.personId, person.id), eq(nightsAway.nightOf, nightOf)))
  }
}
