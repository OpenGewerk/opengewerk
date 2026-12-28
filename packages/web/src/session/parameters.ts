import type { IsoDate, TenantParameterKey } from '@opengewerk/domain'
import { readAnew } from '@opengewerk/platform-web/session'
import { isRefusedForGood, request, RequestRefused } from '@opengewerk/platform-web/sync'
import type { QueryClient } from '@tanstack/react-query'

/**
 * One period of a setting the business made about its own taxation.
 *
 * Read and written straight at the route, like the letterhead. It is nothing a
 * device carries into a cellar: it decides how an invoice is issued, and that
 * happens on the server.
 */
export interface ParameterPeriod {
  readonly id: string
  readonly key: TenantParameterKey
  readonly validFrom: IsoDate
  readonly validUntil: IsoDate | null
  readonly value: number
  readonly note: string | null
}

/** A new period, from a day onwards. The one before it ends the day before. */
export interface ParameterSetting {
  readonly key: TenantParameterKey
  readonly from: IsoDate
  readonly value: number
  readonly note: string | null
}

const path = '/settings/parameters'

/**
 * The newest period, which says what the business states from now on: every
 * new period begins after it. Not the one covering today, which a statement
 * made for a day still ahead would leave saying the opposite.
 */
export function latestPeriod(periods: readonly ParameterPeriod[]): ParameterPeriod | null {
  return (
    [...periods].sort((left, right) => right.validFrom.localeCompare(left.validFrom))[0] ?? null
  )
}

/** A setting as it goes out, with the newest period of it that was shown, or null for none. */
export interface SeenSetting extends ParameterSetting {
  readonly over: string | null
}

/**
 * A setting over the periods the form shows (#1370): the server refuses it
 * where somebody else has set it since. Made at the click and not when it is
 * sent: without a connection that comes later, and the form may show another
 * state by then, which nobody has answered.
 */
export function overSeen(seen: readonly ParameterPeriod[], setting: ParameterSetting): SeenSetting {
  return {
    ...setting,
    over: latestPeriod(seen.filter((period) => period.key === setting.key))?.id ?? null,
  }
}

/** Whether what was read last has each of these settings as it was sent, from that day on. */
export function standsAsSent(queries: QueryClient, sent: readonly SeenSetting[]): boolean {
  const read = queries.getQueryData<readonly ParameterPeriod[]>(['parameters']) ?? []

  return sent.every(({ key, from, value, note }) => {
    const now = latestPeriod(read.filter((period) => period.key === key))

    return now?.validFrom === from && now.value === value && now.note === note
  })
}

/**
 * Whether settings whose answer was lost were kept all the same: each of them stands
 * by now, from the day it was sent with. Asked once they are read anew. Said to have
 * failed, they would be saved again, and as that day is taken, from a later one.
 */
export function keptAllTheSame(
  queries: QueryClient,
  error: unknown,
  sent: readonly SeenSetting[],
): boolean {
  return !isRefusedForGood(error) && standsAsSent(queries, sent)
}

/**
 * Reads the settings anew where one was refused because somebody else had
 * changed it, so that the form shows what applies now before it goes out
 * again. As well where no answer came: what stands by then says whether the
 * setting was kept, which is told here. Any other refusal leaves the form as it is.
 */
export async function readWhereChanged(
  queries: QueryClient,
  error: unknown,
  sent: SeenSetting,
): Promise<boolean> {
  if (!isRefusedForGood(error) || (error instanceof RequestRefused && error.status === 409)) {
    await readAnew(queries, ['parameters'])
  }

  return keptAllTheSame(queries, error, [sent])
}

/** Every period of every setting, the newest first within each key. */
export function parameterHistory(): Promise<readonly ParameterPeriod[]> {
  return request<readonly ParameterPeriod[]>(path)
}

/**
 * Sets several that belong together, all of them or none: those of the VAT return, with no
 * return handed in between them, or what is paid on top of the wage and the surcharges of an
 * emergency call, which are never kept by half.
 */
export function setParametersTogether(
  settings: readonly SeenSetting[],
): Promise<readonly ParameterPeriod[]> {
  return request<readonly ParameterPeriod[]>(`${path}/together`, {
    method: 'POST',
    body: JSON.stringify({ settings }),
  })
}

export function setParameter(setting: SeenSetting): Promise<ParameterPeriod> {
  return request<ParameterPeriod>(path, { method: 'POST', body: JSON.stringify(setting) })
}
