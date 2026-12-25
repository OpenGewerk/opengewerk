import { isCalendarDay } from '@opengewerk/domain'
import type { RecordRule } from '@opengewerk/platform-server'

/**
 * The days a form or a device writes into a record, each with what a sentence
 * calls it. PostgreSQL refuses a day the calendar does not have as well, and
 * names no field with it (#1363).
 */
const recordDays = {
  customers: {
    taxExemptionValidUntil: 'Das Ende der Freistellungsbescheinigung',
    reminderGroundOn: 'Der Tag der Grundlage für Erinnerungen',
  },
  documents: {
    documentDate: 'Das Belegdatum',
    serviceFrom: 'Der erste Tag der Leistung',
    serviceUntil: 'Der letzte Tag der Leistung',
  },
  form_records: { performedOn: 'Der Tag des Protokolls' },
  installations: {
    commissionedOn: 'Der Tag der Inbetriebnahme',
    warrantyEndsOn: 'Das Ende der Gewährleistung',
    manufacturerWarrantyEndsOn: 'Das Ende der Herstellergarantie',
  },
  tasks: { dueOn: 'Die Fälligkeit' },
} as const satisfies Readonly<Record<string, Readonly<Record<string, string>>>>

export type WithDays = keyof typeof recordDays

function dayProblem(value: unknown, name: string): string | null {
  return value === undefined || value === null || isCalendarDay(value)
    ? null
    : `${name} ist kein Tag des Kalenders.`
}

/** What is wrong with the first day of the values that is none, or null. */
export function recordDayProblem(
  entity: WithDays,
  values: Readonly<Record<string, unknown>>,
): string | null {
  for (const [field, name] of Object.entries(recordDays[entity])) {
    const problem = dayProblem(values[field], name)

    if (problem !== null) {
      return problem
    }
  }

  return null
}

/** The same of what a device sends, a rule for each day. */
export function recordDayRules(entity: WithDays): readonly RecordRule[] {
  return Object.entries(recordDays[entity]).map(([field, name]) => ({
    fields: [field],
    problem: (at) => dayProblem(at(field), name),
  }))
}
