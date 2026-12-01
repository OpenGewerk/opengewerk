import type { IsoDate } from '@opengewerk/platform-domain'

/**
 * Where an issued invoice stands among the open items (#327).
 *
 * - `open`: nothing has come in on it.
 * - `partly_paid`: some of it has.
 * - `paid`: all of it has.
 * - `superseded`: a progress invoice that an issued final invoice takes off.
 *   What it billed and did not receive is asked for by that final invoice
 *   (section 14 (5) UStG), so it is open there and not here.
 * - `cancelled`: a cancellation invoice cancels it; it asks for nothing.
 */
export const openItemStates = ['open', 'partly_paid', 'paid', 'superseded', 'cancelled'] as const

export type OpenItemState = (typeof openItemStates)[number]

/** What an invoice tells the open items about itself. */
export interface OpenItemFacts {
  /** What it asks for, gross, as its frozen state says. */
  readonly billedCents: number
  /** What its allocations add up to, the reversed payments left out. */
  readonly allocatedCents: number
  /** The day it is due, from its frozen payment term, or null. */
  readonly dueOn: IsoDate | null
  readonly cancelled: boolean
  /** Whether an issued final invoice takes it off. */
  readonly superseded: boolean
}

export interface OpenItem {
  readonly state: OpenItemState
  /** What is still open, never below nothing; nothing for a cancelled or superseded one. */
  readonly openCents: number
  /** Days past its due day while something is open, else null. */
  readonly overdueDays: number | null
}

const dayMs = 24 * 60 * 60 * 1000

function daysFrom(from: IsoDate, to: IsoDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs)
}

/**
 * The open item of an invoice on a day: how much is open and whether it is
 * overdue. An invoice is open until it is paid or cancelled; one that a final
 * invoice takes off is not open any more, whatever came in on it.
 */
export function openItemOf(facts: OpenItemFacts, today: IsoDate): OpenItem {
  if (facts.cancelled) {
    return { state: 'cancelled', openCents: 0, overdueDays: null }
  }

  if (facts.superseded) {
    return { state: 'superseded', openCents: 0, overdueDays: null }
  }

  const openCents = Math.max(facts.billedCents - facts.allocatedCents, 0)
  const state: OpenItemState =
    openCents === 0 ? 'paid' : facts.allocatedCents > 0 ? 'partly_paid' : 'open'
  const overdueDays =
    openCents > 0 && facts.dueOn !== null && facts.dueOn < today
      ? daysFrom(facts.dueOn, today)
      : null

  return { state, openCents, overdueDays }
}
