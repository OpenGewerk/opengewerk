import type { IsoDate, PayrollLine, PayrollProgram, PayrollSettings } from '@opengewerk/domain'
import { linkTo, request } from '@opengewerk/platform-web/sync'

/** The payroll of a month (#348), as the server works it out and keeps it. */

export interface PayrollMember {
  readonly personId: string
  readonly name: string
  readonly personnelNumber: number | null
  readonly salaried: boolean
  readonly businessIsFirstWorkplace: boolean
}

export interface PayrollSetup {
  readonly settings: PayrollSettings | null
  /** Which writing of the settings this is, and of a person: a change names the one it was made on. */
  readonly settingsVersion: number
  readonly people: readonly (PayrollMember & { readonly version: number })[]
}

export interface PayrollMonthPerson extends PayrollMember {
  /** Where the account of time stands at the end of the month, or null without one. */
  readonly balanceMinutes: number | null
  /** Where it stands by now, with what was taken off or paid out since. */
  readonly balanceNowMinutes: number | null
  readonly payoutMinutes: number
  /** Which writing of the payout this is, as with the settings. */
  readonly payoutVersion: number
  readonly lines: readonly PayrollLine[]
  readonly corrections: readonly {
    readonly month: string
    readonly lines: readonly PayrollLine[]
  }[]
}

export interface PayrollMonth {
  readonly month: string
  readonly program: PayrollProgram | null
  readonly gaps: readonly string[]
  readonly notes: readonly string[]
  readonly blocked: string | null
  /** Whether a change is told with a later month, once this one went out. */
  readonly changesTold: boolean
  readonly unfiled: readonly { readonly name: string; readonly minutes: number }[]
  /** What the month says now: a handover goes out only as it was looked at. */
  readonly version: string
  readonly exported: {
    readonly at: string
    readonly last: boolean
    /** Taken back, until when it goes out again with everything it had. */
    readonly completeUntil: IsoDate
    /** Whether overtime may still be paid out of it, as a change to it. */
    readonly payable: boolean
    readonly files: readonly string[]
  } | null
  readonly people: readonly PayrollMonthPerson[]
}

export const payrollKey = ['payroll'] as const

export function payrollSetup(): Promise<PayrollSetup> {
  return request('/payroll/settings')
}

/** With the writing the page had, so that what somebody else set meanwhile is not set back. */
export function savePayrollSettings(settings: PayrollSettings, seen: number): Promise<unknown> {
  return request('/payroll/settings', {
    method: 'PUT',
    body: JSON.stringify({ ...settings, seen }),
  })
}

/** What is not sent of a person stays as it is. */
export function savePayrollPerson(
  personId: string,
  values: Partial<Pick<PayrollMember, 'personnelNumber' | 'salaried' | 'businessIsFirstWorkplace'>>,
  seen: number,
): Promise<unknown> {
  return request(`/payroll/people/${encodeURIComponent(personId)}`, {
    method: 'PUT',
    body: JSON.stringify({ ...values, seen }),
  })
}

export function payrollMonth(month: string): Promise<PayrollMonth> {
  return request(`/payroll/months/${month}`)
}

/**
 * Pays overtime of a month out; nothing leaves all of it on the account. `shown` is
 * what the page showed: nothing set meanwhile is set over, and in a month that
 * went out meanwhile, or went out anew, nothing is changed that was meant for another.
 */
export function setPayout(
  month: string,
  personId: string,
  minutes: number,
  shown: { readonly version: number; readonly exportedAt: string | null },
): Promise<unknown> {
  return request(`/payroll/months/${month}/people/${encodeURIComponent(personId)}/payout`, {
    method: 'PUT',
    body: JSON.stringify({ minutes, seen: shown.version, exportedAt: shown.exportedAt }),
  })
}

export function exportPayroll(month: string, version: string): Promise<unknown> {
  return request(`/payroll/months/${month}/export`, {
    method: 'POST',
    body: JSON.stringify({ version }),
  })
}

export function withdrawPayroll(month: string, at: string): Promise<unknown> {
  return request(`/payroll/months/${month}/export`, {
    method: 'DELETE',
    body: JSON.stringify({ at }),
  })
}

/** Where a file of a month that went out is, a download of the handover the page shows. */
export function payrollFileAddress(month: string, name: string, at: string): string {
  return linkTo(
    `/payroll/months/${month}/files/${encodeURIComponent(name)}?at=${encodeURIComponent(at)}`,
  )
}
