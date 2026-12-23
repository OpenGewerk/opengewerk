import { addDays, type IsoDate } from '@opengewerk/platform-domain'

import {
  type PayrollKind,
  payrollKindLabel,
  payrollKinds,
  type PayrollLine,
  type PayrollProgram,
} from './payroll.js'

/**
 * The files a payroll program reads a month from (#348): LODAS, after DATEV's
 * handbook of its import interface (94th edition, June 2026), Lohn und Gehalt,
 * after DATEV's description for makers of time recording systems, and a plain
 * table for everything else. Which number a kind of pay has in the program is
 * the tax firm's, and the business enters it once.
 */

/** The number each kind of pay has in the payroll program. */
export type WageTypes = Readonly<Partial<Record<PayrollKind, number>>>

export interface PayrollSettings {
  readonly program: PayrollProgram
  readonly adviserNumber: number | null
  readonly clientNumber: number | null
  readonly wageTypes: WageTypes
}

/** Somebody's month as the files hold it, with what is told later for months before. */
export interface PayrollPerson {
  readonly name: string
  readonly personnelNumber: number | null
  readonly salaried: boolean
  readonly lines: readonly PayrollLine[]
  /** The days off in any of its lines that no hours were agreed for, by `daysWithoutAgreedHours`. */
  readonly withoutAgreedHours?: readonly IsoDate[]
  readonly corrections: readonly {
    readonly month: string
    /** How the person was paid in that month, which may not be as now. */
    readonly salaried: boolean
    readonly lines: readonly PayrollLine[]
    /** What the month is now in all, for a program that wants its days anew. */
    readonly now: readonly PayrollLine[]
    /**
     * What each kind of pay was first told under for the month, with it or with
     * a later change: a difference takes back under that number, also once the
     * business numbers it anew. A kind never told has today's.
     */
    readonly wageTypes?: PayrollSettings['wageTypes']
    /**
     * The numbers the month or a change to it went out under, the oldest
     * first, for a note where they are others now. A table names no office.
     */
    readonly wentOutWith?: {
      readonly personnelNumbers: readonly number[]
      readonly offices: readonly {
        readonly adviserNumber: number
        readonly clientNumber: number
      }[]
    }
  }[]
}

export interface PayrollFile {
  readonly name: string
  readonly text: string
  /** DATEV reads the code page of Windows, a table carries its mark of UTF-8. */
  readonly encoding: 'windows-1252' | 'utf-8'
}

const amountKinds: ReadonlySet<PayrollKind> = new Set(['allowance_free', 'allowance_taxed'])
const dayKinds: ReadonlySet<PayrollKind> = new Set([
  'vacation',
  'sickness',
  'public_holiday',
  'education_leave',
])

/** The keys of Lohn und Gehalt for a day off, as its calendar wants them. */
const calendarKeys: Readonly<Partial<Record<PayrollKind, string>>> = {
  vacation: 'U',
  sickness: 'K',
  public_holiday: 'F',
}
/** Its key for a holiday in a sickness, which goes on over it (DATEV document 9222265). */
const sickOnHoliday = 'KF'

/** A number as DATEV writes it: a comma, two places, no point for thousands. */
const decimal = (value: number, places = 2): string => value.toFixed(places).replace('.', ',')
/** Hundredths of an hour, as a file writes them. */
const hundredths = (minutes: number): number => Math.round((minutes * 100) / 60)
const hours = (minutes: number): string => decimal(hundredths(minutes) / 100)
/**
 * What a difference adds to the hours that went out, as a file writes them:
 * the month now less what it was, each rounded the way it went out, so that
 * a month and all its differences add up to what it is in the end.
 */
const hoursOfChange = (nowMinutes: number, changeMinutes: number): string =>
  decimal((hundredths(nowMinutes) - hundredths(nowMinutes - changeMinutes)) / 100)
const amount = (cents: number): string => decimal(cents / 100)
const monthStart = (month: string): string => `01.${month.slice(5)}.${month.slice(0, 4)}`
const germanDay = (on: IsoDate): string => `${on.slice(8)}.${on.slice(5, 7)}.${on.slice(0, 4)}`

/** Every line ends with the line feed of Windows, the last one too. */
const textOf = (all: readonly string[]): string => all.map((each) => `${each}\r\n`).join('')

/** Why a number is no number of a kind of pay in a program, or null. */
export function wageTypeProblem(program: PayrollProgram, value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 9_999) {
    return 'Eine Lohnart ist eine Zahl von 1 bis 9999.'
  }

  return program === 'lohn_und_gehalt' && value > 5_999 && value < 8_000
    ? 'In Lohn und Gehalt liegt eine Lohnart zwischen 1 und 5999 oder zwischen 8000 und 9999.'
    : null
}

/** Why the numbers of the tax firm cannot be, as it assigns them, or null. */
export function payrollSettingsProblem(settings: PayrollSettings): string | null {
  const between = (value: number | null, from: number, to: number) =>
    value === null || (Number.isInteger(value) && value >= from && value <= to)

  if (!between(settings.adviserNumber, 1_000, 9_999_999)) {
    return 'Die Beraternummer hat vier bis sieben Stellen.'
  }

  if (!between(settings.clientNumber, 1, 99_999)) {
    return 'Die Mandantennummer liegt zwischen 1 und 99999.'
  }

  for (const value of Object.values(settings.wageTypes)) {
    const problem = wageTypeProblem(settings.program, value)

    if (problem !== null) {
      return problem
    }
  }

  return null
}

/** Whether the settings kept are the ones somebody names, which may leave anything out. */
export function samePayrollSettings(
  kept: PayrollSettings | null,
  named: Partial<PayrollSettings> | null,
): boolean {
  if (kept === null || named === null) {
    return kept === named
  }

  return (
    kept.program === named.program &&
    kept.adviserNumber === named.adviserNumber &&
    kept.clientNumber === named.clientNumber &&
    payrollKinds.every((kind) => kept.wageTypes[kind] === named.wageTypes?.[kind])
  )
}

/** Whether a line needs a number of a kind of pay: the days of a salary do not. */
function needsWageType(salaried: boolean, kind: PayrollKind): boolean {
  return !(salaried && dayKinds.has(kind))
}

/**
 * From this number on LODAS keeps what is paid beside the wages, the net pay, each
 * number with its own meaning: 9979 is the allowance for meals free of tax. Its kinds
 * of pay end before (DATEV, documents 9244013 and 5303223).
 */
const firstNetNumber = 9_000

/** The kinds of pay of a correction: those told for its month before, and today's for the rest. */
const typesOf = (
  settings: PayrollSettings,
  correction: PayrollPerson['corrections'][number],
): PayrollSettings['wageTypes'] => ({ ...settings.wageTypes, ...correction.wageTypes })

/**
 * What a file has of somebody: a month under today's numbers, a correction under
 * those of its month. One sum of a kind, as the files write it, so that two
 * shares that cancel each other out leave none.
 */
function sumsOut(settings: PayrollSettings, person: PayrollPerson) {
  return [
    { ...person, month: null, types: settings.wageTypes },
    ...person.corrections.map((correction) => ({
      month: correction.month,
      salaried: correction.salaried,
      types: typesOf(settings, correction),
      // Where a day off changed, Lohn und Gehalt takes all the days of the month
      // anew, and none that is no day off any more.
      lines:
        settings.program === 'lohn_und_gehalt' &&
        correction.lines.some((own) => calendarKeys[own.kind] !== undefined)
          ? [
              ...correction.lines.filter((own) => calendarKeys[own.kind] === undefined),
              ...correction.now.filter((own) => calendarKeys[own.kind] !== undefined),
            ]
          : correction.lines,
    })),
  ].flatMap(({ month, salaried, types, lines }) =>
    sumsOf(lines).map((sum) => ({
      /** The month before that a correction is for. */
      month,
      kind: sum.kind,
      halfDays: sum.halfDays,
      wageType: types[sum.kind],
      /** Whether it goes out under a number: nothing does that comes to nothing. */
      numbered: needsWageType(salaried, sum.kind) && (sum.minutes !== 0 || sum.cents !== 0),
    })),
  )
}

/** What goes out under a number of a kind of pay. */
const writtenLines = (settings: PayrollSettings, people: readonly PayrollPerson[]) =>
  people.flatMap((person) => sumsOut(settings, person).filter((sum) => sum.numbered))

/**
 * Whether the file names somebody at all, by the number of the person. Beside
 * what is paid it is days: LODAS takes how many were leave or a sickness, and
 * Lohn und Gehalt each day off with its key, one nobody works as well.
 */
const isNamed = (settings: PayrollSettings, person: PayrollPerson): boolean =>
  sumsOut(settings, person).some(
    (sum) =>
      sum.numbered ||
      (settings.program === 'lodas'
        ? lodasDays[sum.kind] !== undefined && sum.halfDays !== 0
        : calendarKeys[sum.kind] !== undefined),
  )

/**
 * The numbers that stand for hours and for an amount in what goes out. LODAS tells of
 * each value which of the two it is. In Lohn und Gehalt the kind of pay is one of
 * them, and what shares its number would be booked as the other.
 */
function mixedNumbers(settings: PayrollSettings, people: readonly PayrollPerson[]) {
  if (settings.program !== 'lohn_und_gehalt') {
    return []
  }

  const written = writtenLines(settings, people)
  const both = (kinds: readonly PayrollKind[]) =>
    new Set(kinds.map((kind) => amountKinds.has(kind))).size > 1

  return [...new Set(written.flatMap((each) => each.wageType ?? []))]
    .toSorted((left, right) => left - right)
    .flatMap((wageType) => {
      const kinds = payrollKinds.filter((kind) =>
        written.some((each) => each.kind === kind && each.wageType === wageType),
      )

      return both(kinds)
        ? [
            {
              sentence: `Lohnart ${String(wageType)} steht für Stunden und für einen Betrag: ${kinds.map((kind) => payrollKindLabel[kind]).join('; ')}. In Lohn und Gehalt geht nur eines von beiden.`,
              /** Whether today's numbers are the same, and not one a month before went out under. */
              today: both(kinds.filter((kind) => settings.wageTypes[kind] === wageType)),
              /** The months before with something under it that has another number today. */
              months: [
                ...new Set(
                  written.flatMap(({ month, ...each }) =>
                    month !== null &&
                    each.wageType === wageType &&
                    settings.wageTypes[each.kind] !== wageType
                      ? [month]
                      : [],
                  ),
                ),
              ].toSorted(),
            },
          ]
        : []
    })
}

/** What is missing before a month can go out to the program, as sentences. */
export function payrollGaps(
  settings: PayrollSettings | null,
  people: readonly PayrollPerson[],
): string[] {
  if (settings === null) {
    return ['Das Lohnprogramm ist noch nicht eingestellt.']
  }

  if (settings.program === 'csv') {
    return []
  }

  const gaps: string[] = []
  const unnumbered = people.filter(
    (person) => person.personnelNumber === null && isNamed(settings, person),
  )
  const written = writtenLines(settings, people)
  const without = payrollKinds.filter((kind) =>
    written.some((each) => each.kind === kind && each.wageType === undefined),
  )
  // Net pay is an amount: hours under its number are none the program could book. No month
  // goes out with any there, so that no correction has one (`kindsWithNumber`), and another
  // number in the settings lets the month go out.
  const hoursAsNet = payrollKinds.filter(
    (kind) =>
      settings.program === 'lodas' &&
      !amountKinds.has(kind) &&
      written.some((each) => each.kind === kind && (each.wageType ?? 0) >= firstNetNumber),
  )
  // Only what the settings can take apart holds a month back: the number of a correction stays.
  const mixed = mixedNumbers(settings, people).filter((each) => each.today)

  const numbers = [
    ...(settings.adviserNumber === null ? ['Beraternummer'] : []),
    ...(settings.clientNumber === null ? ['Mandantennummer'] : []),
  ]

  if (numbers.length > 0) {
    gaps.push(`${numbers.length > 1 ? 'Es fehlen' : 'Es fehlt die'} ${numbers.join(' und ')}.`)
  }

  if (unnumbered.length > 0) {
    gaps.push(`Ohne Personalnummer: ${unnumbered.map((person) => person.name).join(', ')}.`)
  }

  if (without.length > 0) {
    gaps.push(`Ohne Lohnart: ${without.map((kind) => payrollKindLabel[kind]).join(', ')}.`)
  }

  if (hoursAsNet.length > 0) {
    gaps.push(
      `Eine Nummer ab 9000 ist in LODAS ein Netto-Bezug und nimmt keine Stunden. Bitte eine andere Lohnart eintragen für: ${hoursAsNet.map((kind) => payrollKindLabel[kind]).join(', ')}.`,
    )
  }

  return [...gaps, ...mixed.map((each) => each.sentence)]
}

/**
 * The days a correction for Lohn und Gehalt leaves without any absence. Its
 * calendar takes a day with a key and never without one, so that nothing in
 * the file says such a day is an ordinary one again.
 */
function clearedDays({
  lines,
  now,
}: Pick<PayrollPerson['corrections'][number], 'lines' | 'now'>): readonly IsoDate[] {
  const daysOf = (own: readonly PayrollLine[]) =>
    own.flatMap((each) =>
      each.on !== null && calendarKeys[each.kind] !== undefined ? [each.on] : [],
    )
  const standing = new Set(daysOf(now))

  return [...new Set(daysOf(lines))].filter((day) => !standing.has(day)).toSorted()
}

/** Days in words, those that follow each other as a span. */
function spansOf(days: readonly IsoDate[]): string {
  const spans: { from: IsoDate; to: IsoDate }[] = []

  for (const day of days) {
    const last = spans.at(-1)

    if (last !== undefined && addDays(last.to, 1) === day) {
      last.to = day
    } else {
      spans.push({ from: day, to: day })
    }
  }

  return spans
    .map(({ from, to }) =>
      from === to ? germanDay(from) : `${germanDay(from)} bis ${germanDay(to)}`,
    )
    .join(', ')
}

/**
 * What somebody has to tell the payroll, because no file can. For every
 * program: days off without agreed hours, and a number that changed. For
 * DATEV: a kind of pay has one share there, whoever it is for, and the file
 * says of hours under it only how many. And a day that is none off any more,
 * for Lohn und Gehalt.
 */
export function payrollNotes(
  settings: PayrollSettings | null,
  people: readonly PayrollPerson[],
): string[] {
  if (settings === null) {
    return []
  }

  // Told under today's numbers: where they were others then, somebody says so.
  const shown = (month: string) => `${month.slice(5)}/${month.slice(0, 4)}`
  const renumbered = people.flatMap((person) =>
    person.corrections.flatMap((correction) => {
      const then = [...new Set(correction.wentOutWith?.personnelNumbers)].filter(
        (each) => each !== person.personnelNumber,
      )

      return then.length === 0
        ? []
        : [
            `Für ${shown(correction.month)} ging ${person.name} schon unter ${then.length === 1 ? 'der Personalnummer' : 'den Personalnummern'} ${then.join(' und ')} hinaus, heute gilt ${person.personnelNumber === null ? 'keine' : String(person.personnelNumber)}. Der Nachtrag steht unter der heutigen, bitte der Kanzlei dazu sagen.`,
          ]
    }),
  )

  const unagreed = people.flatMap(({ name, withoutAgreedHours = [] }) =>
    withoutAgreedHours.length === 0
      ? []
      : [
          `Für ${name} ist an diesen Tagen keine Arbeitszeit vereinbart: ${spansOf(withoutAgreedHours)}. Urlaub, Krankheit und Feiertage gehen dafür ohne Stunden hinaus. Bitte die Arbeitszeit bei „Mitarbeiter“ eintragen oder der Kanzlei die Stunden sagen.`,
        ],
  )

  // A table names every line with its share and its number, the rest is for DATEV.
  if (settings.program === 'csv') {
    return [...unagreed, ...renumbered]
  }

  const cleared =
    settings.program !== 'lohn_und_gehalt'
      ? []
      : people.flatMap((person) => {
          const days = person.corrections.flatMap(clearedDays)

          return days.length === 0
            ? []
            : [
                `${person.name} hat an diesen Tagen nicht mehr Urlaub, Krankheit oder Feiertag: ${days.map(germanDay).join(', ')}. Die Datei kann einen Tag im Kalender von Lohn und Gehalt nicht leeren, bitte der Kanzlei dazu sagen.`,
              ]
        })
  // Lines under one number go into one sum in the program: the month under
  // today's numbers, a correction under those told for its month before.
  const together = new Map<string, PayrollLine[]>()
  const put = (
    types: PayrollSettings['wageTypes'],
    { salaried, lines }: Pick<PayrollPerson, 'salaried' | 'lines'>,
  ) => {
    for (const each of lines) {
      // A day of a salary goes out as one, under no number.
      if (needsWageType(salaried, each.kind) && (each.minutes !== 0 || each.cents !== 0)) {
        const number = types[each.kind]
        const key = number === undefined ? each.kind : String(number)
        const own = together.get(key) ?? []

        own.push(each)
        together.set(key, own)
      }
    }
  }

  for (const person of people) {
    put(settings.wageTypes, person)

    for (const correction of person.corrections) {
      put(typesOf(settings, correction), correction)
    }
  }

  const percents = (values: ReadonlySet<number | null>) =>
    [...values]
      .toSorted((left, right) => (left ?? -1) - (right ?? -1))
      .map((each) =>
        each === null ? 'ohne Zuschlag' : `${String(each / 100).replace('.', ',')} %`,
      )
      .join(', ')
  const shared = [...together.values()].flatMap((own) => {
    const named = payrollKinds.filter((kind) => own.some((each) => each.kind === kind))
    const label = `${named.map((kind) => payrollKindLabel[kind]).join(' und ')} ${named.length > 1 ? 'stehen' : 'steht'}`
    // The hours of the work have no share, and are no supplement of nothing.
    const rates = new Set(own.map((each) => each.basisPoints))
    const free = new Set(
      own.flatMap((each) => (each.basisPoints === null ? [] : [each.taxFreeBasisPoints ?? 0])),
    )

    return [
      ...(rates.size < 2
        ? []
        : [
            `${label} mit mehreren Sätzen darin (${percents(rates)}). Die Datei nennt je Lohnart nur die Stunden, bitte der Kanzlei dazu sagen.`,
          ]),
      ...(free.size < 2
        ? []
        : [
            `${label} mit verschiedenen steuerfreien Anteilen darin (${percents(free)}). Die Datei nennt je Lohnart nur die Stunden, bitte der Kanzlei dazu sagen.`,
          ]),
      ...(named.includes('allowance_free') && named.includes('allowance_taxed')
        ? [
            'Die steuerfreie und die steuerpflichtige Auslöse stehen unter derselben Lohnart darin. Die Datei nennt je Lohnart nur den Betrag, bitte der Kanzlei dazu sagen.',
          ]
        : []),
    ]
  })

  // Of all the people of a month together: a change went out only for whom it was about.
  const moved = new Map<string, Set<string>>()

  for (const { month, wentOutWith } of people.flatMap((person) => person.corrections)) {
    for (const { adviserNumber, clientNumber } of wentOutWith?.offices ?? []) {
      if (adviserNumber !== settings.adviserNumber || clientNumber !== settings.clientNumber) {
        moved.set(
          month,
          (moved.get(month) ?? new Set()).add(
            `an Beraternummer ${String(adviserNumber)} und Mandantennummer ${String(clientNumber)}`,
          ),
        )
      }
    }
  }

  const mixed = mixedNumbers(settings, people).flatMap((each) =>
    each.today
      ? []
      : [
          `${each.sentence} Nachträge für ${each.months.map(shown).join(', ')} behalten die Lohnart von damals, bitte der Kanzlei dazu sagen.`,
        ],
  )

  return [
    ...unagreed,
    ...shared,
    ...mixed,
    ...cleared,
    ...renumbered,
    ...[...moved.entries()]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(
        ([month, offices]) =>
          `${shown(month)} ging ${[...offices].join(' sowie ')}. Sein Nachtrag steht unter den heutigen Nummern, bitte der Kanzlei dazu sagen.`,
      ),
  ]
}

/** The minutes of a kind in lines, for the hours a difference adds. */
const minutesOf = (lines: readonly PayrollLine[], kind: PayrollKind): number =>
  lines.reduce((sum, each) => (each.kind === kind ? sum + each.minutes : sum), 0)

/** Whether two lines are the same one of a month, a difference to it included. */
const sameLine = (left: PayrollLine, right: PayrollLine): boolean =>
  left.kind === right.kind &&
  left.on === right.on &&
  left.basisPoints === right.basisPoints &&
  left.taxFreeBasisPoints === right.taxFreeBasisPoints

/** The sum of each kind, for a program that takes a month in one number each. */
function sumsOf(lines: readonly PayrollLine[]): readonly PayrollLine[] {
  return payrollKinds.flatMap((kind) => {
    const own = lines.filter((each) => each.kind === kind)

    return own.length === 0
      ? []
      : [
          {
            kind,
            on: null,
            basisPoints: null,
            taxFreeBasisPoints: null,
            minutes: own.reduce((sum, each) => sum + each.minutes, 0),
            halfDays: own.reduce((sum, each) => sum + each.halfDays, 0),
            cents: own.reduce((sum, each) => sum + each.cents, 0),
            count: 1,
          },
        ]
  })
}

/**
 * The kinds a file booked under a number for what it told of somebody. Those for
 * DATEV have none on a day without hours, and LODAS none for a leave that only
 * moved. Lohn und Gehalt names such a leave with all days off of the month, whose
 * last file stands for them, so that no number has to be kept for it either. A
 * table has each line with its number.
 */
export function kindsWithNumber(
  program: PayrollProgram,
  lines: readonly PayrollLine[],
): readonly PayrollKind[] {
  return sumsOf(lines)
    .filter((sum) => program === 'csv' || sum.minutes !== 0 || sum.cents !== 0)
    .map((sum) => sum.kind)
}

/** The files of a month. Nothing is missing any more, `payrollGaps` was asked before. */
export function payrollFiles(
  settings: PayrollSettings,
  month: string,
  people: readonly PayrollPerson[],
): PayrollFile[] {
  // Those for DATEV name nobody but by number, and a number stays as it went
  // out. By the names, a month fetched again would differ once one changed.
  const byNumber = people.toSorted(
    (left, right) => (left.personnelNumber ?? 0) - (right.personnelNumber ?? 0),
  )

  switch (settings.program) {
    case 'lodas':
      return [lodasFile(settings, month, byNumber)]
    case 'lohn_und_gehalt':
      return wageAndSalaryFiles(settings, month, byNumber)
    case 'csv':
      return [tableFile(settings, month, people)]
  }
}

/** The keys of LODAS for days: those of leave taken and of a sickness. */
const lodasDays: Readonly<Partial<Record<PayrollKind, number>>> = { vacation: 71, sickness: 72 }

function lodasFile(
  settings: PayrollSettings,
  month: string,
  people: readonly PayrollPerson[],
): PayrollFile {
  // Key 1 is hours and 2 an amount, each with a kind of pay; 3 is an amount of net pay.
  const valuesOf = (
    person: PayrollPerson,
    { salaried, lines }: Pick<PayrollPerson, 'salaried' | 'lines'>,
    now?: readonly PayrollLine[],
    types: PayrollSettings['wageTypes'] = settings.wageTypes,
  ) =>
    sumsOf(lines).flatMap((sum) => {
      const number = String(person.personnelNumber)
      const wageType = String(types[sum.kind] ?? '')
      const days = lodasDays[sum.kind]
      const told =
        now === undefined
          ? hours(sum.minutes)
          : hoursOfChange(minutesOf(now, sum.kind), sum.minutes)

      return [
        ...(sum.minutes !== 0 && needsWageType(salaried, sum.kind)
          ? [`${number};${wageType};1;${told};`]
          : []),
        ...(sum.cents === 0
          ? []
          : [
              `${number};${wageType};${Number(wageType) >= firstNetNumber ? '3' : '2'};${amount(sum.cents)};`,
            ]),
        ...(days === undefined || sum.halfDays === 0
          ? []
          : [`${number};;${String(days)};${decimal(sum.halfDays / 2, 1)};`]),
      ]
    })
  const values = people.flatMap((person) =>
    valuesOf(person, person).map((each) => `1;${monthStart(month)};${each}`),
  )
  const later = people.flatMap((person) =>
    person.corrections.flatMap((correction) =>
      valuesOf(person, correction, correction.now, typesOf(settings, correction)).map(
        (each) => `2;${monthStart(month)};${monthStart(correction.month)};${each}`,
      ),
    ),
  )
  const fields = 'pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;'

  return {
    name: `LODAS_${String(settings.clientNumber)}_${month}.txt`,
    encoding: 'windows-1252',
    text: textOf([
      '[Allgemein]',
      'Ziel=LODAS',
      'Version_SST=1.0',
      `BeraterNr=${String(settings.adviserNumber)}`,
      `MandantenNr=${String(settings.clientNumber)}`,
      'Feldtrennzeichen=;',
      'Zahlenkomma=,',
      'Datumsformat=TT.MM.JJJJ',
      '',
      '[Satzbeschreibung]',
      `1;u_lod_bwd_buchung_standard;abrechnung_zeitraum#bwd;${fields}`,
      ...(later.length === 0
        ? []
        : [`2;u_lod_bwd_buchung_nachber;abrechnung_zeitraum#bwd;nb_datum_mm#bwd;${fields}`]),
      '',
      '[Bewegungsdaten]',
      ...values,
      ...later,
      '',
      '[Hinweisdaten]',
      `Bewegungsdaten ${month} aus OpenGewerk`,
    ]),
  }
}

/** The fields of a record, in the order of DATEV's own example. */
const recordFields = [
  'Personalnummer',
  'Kalendertag',
  'Ausfallschlüssel',
  'Lohnartennummer',
  'Stundenanzahl',
  'Tagesanzahl',
  'Wert',
  'Abweichender Faktor',
  'Abweichende Lohnveränderung',
  'Kostenstellennummer',
  'Kostenträger',
  'Bemerkung',
] as const

function wageAndSalaryFiles(
  settings: PayrollSettings,
  month: string,
  people: readonly PayrollPerson[],
): PayrollFile[] {
  const record = (...values: readonly string[]) =>
    recordFields.map((_, index) => values[index] ?? '').join(';')
  const monthly = (
    person: PayrollPerson,
    salaried: boolean,
    own: readonly PayrollLine[],
    now?: readonly PayrollLine[],
    types: PayrollSettings['wageTypes'] = settings.wageTypes,
  ) =>
    sumsOf(
      own.filter(
        (each) => calendarKeys[each.kind] === undefined && needsWageType(salaried, each.kind),
      ),
    )
      // Two shares of one kind that cancel each other out change nothing in its sum.
      .filter((sum) => (amountKinds.has(sum.kind) ? sum.cents : sum.minutes) !== 0)
      .map((sum) =>
        record(
          String(person.personnelNumber),
          '',
          '',
          String(types[sum.kind]),
          '',
          '',
          amountKinds.has(sum.kind)
            ? amount(sum.cents)
            : now === undefined
              ? hours(sum.minutes)
              : hoursOfChange(minutesOf(now, sum.kind), sum.minutes),
        ),
      )
  const calendar = (
    person: PayrollPerson,
    salaried: boolean,
    own: readonly PayrollLine[],
    types: PayrollSettings['wageTypes'] = settings.wageTypes,
  ) => {
    const daysOf = (kind: PayrollKind) =>
      new Set(own.flatMap((each) => (each.kind === kind ? [each.on] : [])))
    const [sick, holidays] = [daysOf('sickness'), daysOf('public_holiday')]

    return own
      .filter((each) => each.on !== null && calendarKeys[each.kind] !== undefined)
      .filter((each) => each.kind !== 'sickness' || !holidays.has(each.on))
      .toSorted((left, right) => String(left.on).localeCompare(String(right.on)))
      .map((each) =>
        record(
          String(person.personnelNumber),
          String(Number(String(each.on).slice(8))),
          each.kind === 'public_holiday' && sick.has(each.on)
            ? sickOnHoliday
            : (calendarKeys[each.kind] ?? ''),
          // A day nobody works, in the middle of a sickness, has its key alone; one
          // without agreed hours names how much of it is off, and pays nothing.
          ...(each.halfDays === 0
            ? []
            : each.minutes === 0
              ? ['', '', decimal(each.halfDays / 2)]
              : [
                  needsWageType(salaried, each.kind) ? String(types[each.kind]) : '',
                  hours(each.minutes),
                  decimal(each.halfDays / 2),
                ]),
        ),
      )
  }
  const file = (of: string, suffix: string, records: readonly string[]): PayrollFile => ({
    name: `LohnUndGehalt_${String(settings.clientNumber)}_${of}${suffix}.txt`,
    encoding: 'windows-1252',
    text: textOf([
      `${String(settings.adviserNumber)};${String(settings.clientNumber)};${of.slice(5)}/${of.slice(0, 4)}`,
      ...records,
    ]),
  })
  const months = [
    ...new Set(people.flatMap((person) => person.corrections.map((each) => each.month))),
  ].toSorted()

  return [
    file(
      month,
      '',
      people.flatMap((person) => [
        ...calendar(person, person.salaried, person.lines),
        ...monthly(person, person.salaried, person.lines),
      ]),
    ),
    // A month before has a file of its own: its sums as a difference, and
    // where a day off changed, all the days of the person anew.
    ...months.map((before) =>
      file(
        before,
        '_Nachtrag',
        people.flatMap((person) =>
          person.corrections
            .filter((each) => each.month === before)
            .flatMap((each) => [
              ...(each.lines.some((own) => calendarKeys[own.kind] !== undefined)
                ? calendar(person, each.salaried, each.now, typesOf(settings, each))
                : []),
              ...monthly(person, each.salaried, each.lines, each.now, typesOf(settings, each)),
            ]),
        ),
      ),
    ),
    {
      name: 'OpenGewerk.ini',
      encoding: 'windows-1252',
      text: textOf([
        '[Allgemein]',
        `Feldanzahl = ${String(recordFields.length)}`,
        'Feldtrennzeichen = Strichpunkt',
        'Satztrennzeichen = Enter/Return',
        'Anderes Trennzeichen =',
        'Zahlenkomma = ,',
        'Datumstrennzeichen = /',
        '[Feldinhalt]',
        ...recordFields.map((field, index) => `Feld${String(index + 1)} = ${field}`),
      ]),
    },
  ]
}

/** A field of a table, quoted where it has to be. */
function cell(text: string): string {
  return /[";\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function tableFile(
  settings: PayrollSettings,
  month: string,
  people: readonly PayrollPerson[],
): PayrollFile {
  const day = (on: IsoDate | null) => (on === null ? '' : germanDay(on))
  const row = (
    person: PayrollPerson,
    of: string,
    each: PayrollLine,
    now?: readonly PayrollLine[],
    types: PayrollSettings['wageTypes'] = settings.wageTypes,
  ) =>
    [
      String(person.personnelNumber ?? ''),
      // A name somebody typed is never read as a formula.
      /^[=+@\t\r-]/.test(person.name) ? `'${person.name}` : person.name,
      `${of.slice(5)}/${of.slice(0, 4)}`,
      // A day without work in the middle of a sickness has no number to go by.
      of === month
        ? ''
        : each.count < 0 && each.minutes === 0 && each.halfDays === 0 && each.cents === 0
          ? 'Nachtrag, entfällt'
          : 'Nachtrag',
      String(types[each.kind] ?? ''),
      payrollKindLabel[each.kind],
      day(each.on),
      each.minutes === 0
        ? ''
        : now === undefined
          ? hours(each.minutes)
          : hoursOfChange(now.find((other) => sameLine(other, each))?.minutes ?? 0, each.minutes),
      each.halfDays === 0 ? '' : decimal(each.halfDays / 2, 1),
      each.cents === 0 ? '' : amount(each.cents),
      each.basisPoints === null ? '' : decimal(each.basisPoints / 100),
      each.taxFreeBasisPoints === null ? '' : decimal(each.taxFreeBasisPoints / 100),
    ]
      .map(cell)
      .join(';')
  return {
    name: `Lohn_${month}.csv`,
    encoding: 'utf-8',
    text: textOf([
      'Personalnummer;Name;Monat;Nachtrag;Lohnart;Bezeichnung;Tag;Stunden;Tage;Betrag in Euro;Zuschlag in Prozent;Steuerfrei in Prozent',
      ...people.flatMap((person) => [
        ...person.lines.map((each) => row(person, month, each)),
        ...person.corrections.flatMap((correction) =>
          correction.lines.map((each) =>
            row(person, correction.month, each, correction.now, typesOf(settings, correction)),
          ),
        ),
      ]),
    ]),
  }
}
