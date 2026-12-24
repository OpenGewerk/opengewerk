import {
  balanceText,
  dayCount,
  hoursText,
  type PayrollKind,
  payrollKindLabel,
  payrollKinds,
  type PayrollLine,
} from '@opengewerk/domain'
import { Button, ButtonLink, Dialog, DialogActions, Field, Panel } from '@opengewerk/platform-web'
import { date, euros, today } from '@opengewerk/platform-web/format'
import { NoteBox } from '@opengewerk/platform-web/office'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, Download, Undo2 } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { readAnew } from '../../app/read-anew.js'
import {
  exportPayroll,
  payrollFileAddress,
  payrollKey,
  type PayrollMonth,
  payrollMonth,
  type PayrollMonthPerson,
  setPayout,
  withdrawPayroll,
} from '../../session/payroll.js'
import { FromBefore, missing } from '../from-before.js'
import { sentenceOf } from './received-invoices.js'

/**
 * The month as it goes to the payroll (#348, Feature-Gliederung 4.4): what is
 * told for each person, the overtime to pay out, and the files once the month
 * went out. What changes afterwards is told with the next month. Board
 * "Lohnvorbereitung" of the canvas.
 */

/** "November 2026", of a month as `YYYY-MM`. */
export const monthLabel = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('de-DE', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

const daysToo: ReadonlySet<PayrollKind> = new Set(['vacation', 'sickness', 'education_leave'])

/** The lines of a month in words, each kind once; a difference carries its sign. */
export function payrollTexts(lines: readonly PayrollLine[], signed = false): string[] {
  return payrollKinds.flatMap((kind) => {
    const own = lines.filter((each) => each.kind === kind)
    const sum = (of: 'minutes' | 'halfDays' | 'cents') =>
      own.reduce((total, each) => total + each[of], 0)
    const [minutes, halfDays, cents] = [sum('minutes'), sum('halfDays'), sum('cents')]
    const sign = (value: number) => (signed ? (value < 0 ? '−' : '+') : '')
    // Days of a sickness nobody works have none: told in a difference, and in a
    // month where there is nothing else to tell of the kind. A holiday nobody
    // agreed hours for is told in any case, for the files name its day.
    const nothingElse = minutes === 0 && halfDays === 0 && cents === 0
    const free = own.filter(
      (each) =>
        each.minutes === 0 &&
        each.cents === 0 &&
        (each.halfDays === 0 ? signed || nothingElse : !daysToo.has(kind)),
    )
    const freeDays = free.reduce((total, each) => total + each.count, 0)
    const parts = [
      ...(halfDays !== 0 && daysToo.has(kind)
        ? [
            `${sign(halfDays)}${dayCount(Math.abs(halfDays))} ${Math.abs(halfDays) === 2 ? 'Tag' : 'Tage'}${
              // Without agreed hours nobody knows how many they are.
              own.every((each) => each.minutes === 0) ? ' ohne Stunden' : ''
            }`,
          ]
        : []),
      ...(minutes === 0 ? [] : [signed ? balanceText(minutes) : hoursText(minutes)]),
      ...(cents === 0 ? [] : [`${sign(cents)}${euros(Math.abs(cents))}`]),
      ...(freeDays === 0
        ? []
        : [
            `${sign(freeDays)}${String(Math.abs(freeDays))} ${Math.abs(freeDays) === 1 ? 'Tag' : 'Tage'} ohne Stunden`,
          ]),
    ]

    if (parts.length > 0) {
      return [`${payrollKindLabel[kind]} ${parts.join(', ')}`]
    }

    // As much taken back as told anew: another rate, or another day.
    return signed && own.length > 0
      ? [
          `${payrollKindLabel[kind]} ${new Set(own.map((each) => `${String(each.basisPoints)} ${String(each.taxFreeBasisPoints)}`)).size > 1 ? 'zu einem anderen Satz' : 'an einem anderen Tag'}`,
        ]
      : []
  })
}

/** Minutes out of hours as typed, "12:30" or "12,5", or null. */
export function typedMinutes(text: string): number | null {
  const clock = /^(\d+):([0-5]\d)$/.exec(text.trim())

  // A number too large to say exactly is no number of hours.
  const exact = (minutes: number) => (Number.isSafeInteger(minutes) ? minutes : null)

  if (clock !== null) {
    return exact(Number(clock[1]) * 60 + Number(clock[2]))
  }

  const decimal = /^\d+(?:[,.]\d{1,2})?$/.test(text.trim())

  return decimal ? exact(Math.round(Number(text.trim().replace(',', '.')) * 60)) : null
}

export function PayrollPanel({ month }: { readonly month: string }) {
  const asked = useQuery({
    queryKey: [...payrollKey, month],
    queryFn: () => payrollMonth(month),
  })

  return (
    <section aria-labelledby="payroll" className="flex flex-col gap-3">
      <h2 id="payroll" className="m-0 text-[17px] font-semibold">
        An die Lohnabrechnung
      </h2>
      {asked.data === undefined || missing(asked) ? (
        asked.isError ? (
          <NoteBox tone="waiting">{sentenceOf(asked.error)}</NoteBox>
        ) : (
          <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
        )
      ) : (
        <>
          <FromBefore asked={asked} />
          <MonthOut key={month} view={asked.data} />
        </>
      )}
    </section>
  )
}

const toldNoMore =
  'geht nicht mehr als Nachtrag hinaus, denn der Monat ist dafür zu lange her. Das bitte der Kanzlei selbst sagen.'

/** Why the hours of somebody were not paid out, with what was to be kept. */
interface Failure {
  readonly name: string
  readonly wanted: number | null
  /** What stood when it was sent, and by which writing. */
  readonly seen: number
  readonly version: number
  /** When the month had gone out then, if it had. */
  readonly exportedAt: string | null
  readonly why: string
}

/** Whether there is a field for it: overtime on the account, or hours paid out already. */
function hasHoursToPay(person: PayrollMonthPerson): boolean {
  return (person.balanceMinutes ?? 0) > 0 || person.payoutMinutes !== 0
}

function MonthOut({ view }: { readonly view: PayrollMonth }) {
  const queries = useQueryClient()
  // What the dialog asks about, held from when it opened: a month read anew
  // meanwhile is not what was confirmed.
  const [asking, setAsking] = useState<{
    readonly action: 'export' | 'withdraw'
    readonly version: string
    readonly at: string
  } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // By the person. Kept here, for a month read anew may leave nothing to pay
  // out, or may not name the person any more, and the reason is said all the same.
  const [failures, setFailures] = useState<Readonly<Record<string, Failure>>>({})
  // The month names everybody something is paid out to, so nothing is to whom it does not name.
  const paidOutTo = (id: string) =>
    view.people.find((each) => each.personId === id)?.payoutMinutes ?? 0
  const versionOf = (id: string) =>
    view.people.find((each) => each.personId === id)?.payoutVersion ?? 0
  const { exported } = view
  const open = exported === null ? view.blocked === null : exported.payable
  const mayBePaid = (id: string) =>
    open && view.people.some((each) => each.personId === id && hasHoursToPay(each))
  // It had arrived, and only the answer got lost; or what nobody could read is
  // gone with the field, for somebody else entered hours or handed the month
  // over meanwhile, or nothing is left to pay out.
  const settled = Object.entries(failures).filter(([id, { wanted, seen, version, exportedAt }]) =>
    wanted === null
      ? paidOutTo(id) !== seen ||
        versionOf(id) !== version ||
        exportedAt !== (exported?.at ?? null) ||
        !mayBePaid(id)
      : wanted !== seen && wanted === paidOutTo(id),
  )

  if (settled.length > 0) {
    setFailures(
      Object.fromEntries(
        Object.entries(failures).filter(([id]) => !settled.some(([gone]) => gone === id)),
      ),
    )
  }

  async function go(work: () => Promise<unknown>) {
    setBusy(true)
    setProblem(null)

    try {
      await work()
      setAsking(null)
    } catch (error) {
      setProblem(sentenceOf(error))
    } finally {
      setBusy(false)
      void queries.invalidateQueries({ queryKey: payrollKey }).catch(() => undefined)
    }
  }

  return (
    <>
      {exported !== null ? (
        <NoteBox tone="neutral">
          {`Übergeben am ${date(exported.at)}. ${
            view.changesTold
              ? 'Was sich seitdem ändert, kommt als Nachtrag in den nächsten Monat.'
              : `Was sich jetzt noch ändert, ${toldNoMore}`
          }`}
        </NoteBox>
      ) : view.blocked !== null ? (
        <NoteBox tone="neutral">{view.blocked}</NoteBox>
      ) : null}
      {(exported === null ? view.blocked === null : exported.files.length === 0) &&
      view.gaps.length > 0 ? (
        <NoteBox tone="waiting">
          {`${view.gaps.join(' ')} Das steht unter `}
          <Link to="/einstellungen/lohnabrechnung">Einstellungen, Lohnabrechnung</Link>.
        </NoteBox>
      ) : null}
      {view.notes.length === 0 ? null : <NoteBox tone="waiting">{view.notes.join(' ')}</NoteBox>}
      {view.unfiled.length === 0 ? null : (
        <NoteBox tone="waiting">
          {`Nicht dabei, weil an den Tagen keine Mitarbeiterakte zu ihrem Zugang gehört: ${view.unfiled
            .map((each) => `${each.name} (${hoursText(each.minutes)})`)
            .join(', ')}. Wer Lohn bekommt, braucht eine unter `}
          <Link to="/mitarbeiter">Mitarbeiter</Link>, und die Tage liegen zwischen Eintritt und
          Austritt darin.
        </NoteBox>
      )}
      {view.people.length === 0 ? null : (
        <Panel title={monthLabel(view.month)}>
          <ul className="m-0 flex list-none flex-col p-0">
            {view.people.map((person) => (
              <PersonOut
                key={person.personId}
                person={person}
                month={view.month}
                exportedAt={exported?.at ?? null}
                open={open}
                failure={failures[person.personId]}
                onFailure={(failure) => {
                  setFailures(({ [person.personId]: _, ...others }) =>
                    failure === null ? others : { ...others, [person.personId]: failure },
                  )
                }}
              />
            ))}
          </ul>
        </Panel>
      )}
      {Object.entries(failures)
        .filter(([id]) => !view.people.some((each) => each.personId === id))
        .map(([id, { name, why }]) => (
          <p key={id} role="alert" className="m-0 text-[13px] font-semibold text-conflict">
            {`Überstunden von ${name}: ${why}`}
          </p>
        ))}
      <div className="flex flex-wrap gap-2.5">
        {exported === null ? (
          <Button
            tone="primary"
            icon={Check}
            disabled={view.blocked !== null || view.gaps.length > 0}
            onClick={() => {
              setProblem(null)
              setAsking({ action: 'export', version: view.version, at: '' })
            }}
          >
            Monat übergeben
          </Button>
        ) : (
          <>
            {exported.files.map((name) => (
              <ButtonLink
                key={name}
                href={payrollFileAddress(view.month, name, exported.at)}
                download
                icon={Download}
              >
                {name}
              </ButtonLink>
            ))}
            {exported.last ? (
              <Button
                icon={Undo2}
                onClick={() => {
                  setProblem(null)
                  setAsking({
                    action: 'withdraw',
                    version: view.version,
                    at: view.exported?.at ?? '',
                  })
                }}
              >
                Übergabe zurücknehmen
              </Button>
            ) : null}
          </>
        )}
      </div>
      {asking === null ? null : (
        <Dialog
          title={asking.action === 'export' ? 'Monat übergeben' : 'Übergabe zurücknehmen'}
          width={520}
          onClose={
            busy
              ? () => undefined
              : () => {
                  setAsking(null)
                }
          }
        >
          <p className="m-0 text-[14px] leading-normal">
            {asking.action === 'export'
              ? `${monthLabel(view.month)} wird so festgehalten, wie er jetzt ist, und die Datei für die Lohnabrechnung steht bereit. Was sich danach ändert, ${
                  view.changesTold ? 'kommt als Nachtrag in den nächsten Monat.' : toldNoMore
                }`
              : `Nur sinnvoll, solange die Datei für ${monthLabel(view.month)} noch niemand eingelesen hat. Hat die Kanzlei sie schon, bitte ihr sagen, dass sie nicht mehr gilt. Danach lässt sich der Monat neu übergeben${
                  exported === null
                    ? ''
                    : `, vollständig nur bis zum ${date(exported.completeUntil)}`
                }.`}
          </p>
          {problem === null ? null : (
            <p role="alert" className="m-0 text-body font-semibold text-conflict">
              {problem}
            </p>
          )}
          <DialogActions>
            <Button
              disabled={busy}
              onClick={() => {
                setAsking(null)
              }}
            >
              Abbrechen
            </Button>
            <Button
              tone="primary"
              icon={asking.action === 'export' ? Check : Undo2}
              disabled={busy}
              onClick={() => {
                void go(() =>
                  asking.action === 'export'
                    ? exportPayroll(view.month, asking.version)
                    : withdrawPayroll(view.month, asking.at),
                )
              }}
            >
              {asking.action === 'export' ? 'Übergeben' : 'Zurücknehmen'}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  )
}

function PersonOut({
  person,
  month,
  exportedAt,
  open,
  failure,
  onFailure,
}: {
  readonly person: PayrollMonthPerson
  readonly month: string
  readonly exportedAt: string | null
  readonly open: boolean
  readonly failure: Failure | undefined
  readonly onFailure: (failure: Failure | null) => void
}) {
  return (
    <li className="flex flex-col gap-1.5 border-t border-row py-2.5 first:border-t-0 first:pt-0 last:pb-0">
      <p className="m-0 text-[14px] font-semibold">
        {person.name}
        {person.personnelNumber === null ? null : (
          <span className="ml-2 font-normal text-ink-muted">
            {`Personalnummer ${String(person.personnelNumber)}`}
          </span>
        )}
      </p>
      {person.lines.length === 0 ? null : (
        <p className="m-0 text-[13px] leading-normal">{payrollTexts(person.lines).join(' · ')}</p>
      )}
      {person.corrections.map((correction) => (
        <p key={correction.month} className="m-0 text-[13px] leading-normal text-waiting">
          {`Nachtrag für ${monthLabel(correction.month)}: ${payrollTexts(correction.lines, true).join(' · ')}`}
        </p>
      ))}
      {open && (person.balanceMinutes !== null || person.payoutMinutes !== 0) ? (
        <Payout person={person} month={month} exportedAt={exportedAt} onFailure={onFailure} />
      ) : person.balanceMinutes === null ? null : (
        <p className="m-0 text-[13px] text-ink-muted">
          {accountText(month, person.balanceMinutes)}
        </p>
      )}
      {failure === undefined ? null : (
        <p role="alert" className="m-0 text-[13px] font-semibold text-conflict">
          {failure.why}
        </p>
      )}
    </li>
  )
}

/** The account as the month leaves it. While that runs, today is not counted before it is over. */
const accountText = (month: string, balanceMinutes: number): string =>
  `Zeitkonto ${month < today().slice(0, 7) ? 'zum Monatsende' : 'bis gestern'} ${balanceText(balanceMinutes)}`

const clock = (minutes: number): string =>
  `${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, '0')}`

const paidOutText = (minutes: number): string => (minutes === 0 ? '' : clock(minutes))

/** The overtime somebody is paid out: what is left stays on the account of time. */
function Payout({
  person,
  month,
  exportedAt,
  onFailure,
}: {
  readonly person: PayrollMonthPerson
  readonly month: string
  /** When the month went out, if it has: what is paid out goes with the next one then. */
  readonly exportedAt: string | null
  readonly onFailure: (failure: Failure | null) => void
}) {
  const queries = useQueryClient()
  const [stands, setStands] = useState({
    minutes: person.payoutMinutes,
    version: person.payoutVersion,
    exportedAt,
  })
  const [typed, setTyped] = useState(paidOutText(stands.minutes))
  const [busy, setBusy] = useState(false)
  const wanted = typed.trim() === '' ? 0 : typedMinutes(typed)

  // Kept here, or by somebody else: what stands now is shown, and the next try goes by it.
  // By its writing as well, for one set and set back meanwhile reads as before. Also where the
  // month went out or was taken back: what was typed was meant to go the other way.
  if (
    stands.minutes !== person.payoutMinutes ||
    stands.version !== person.payoutVersion ||
    stands.exportedAt !== exportedAt
  ) {
    setStands({ minutes: person.payoutMinutes, version: person.payoutVersion, exportedAt })
    setTyped(paidOutText(person.payoutMinutes))
  }

  if (!hasHoursToPay(person)) {
    return (
      <p className="m-0 text-[13px] text-ink-muted">
        {accountText(month, person.balanceMinutes ?? 0)}
      </p>
    )
  }

  const left = balanceText(person.balanceMinutes ?? 0)
  // The limit is the end of the month. What was taken off since is said, not refused.
  const lessNow =
    person.balanceNowMinutes !== null && person.balanceNowMinutes < (person.balanceMinutes ?? 0)
      ? balanceText(person.balanceNowMinutes)
      : null

  const fail = (why: string) => {
    onFailure({
      name: person.name,
      wanted,
      seen: person.payoutMinutes,
      version: person.payoutVersion,
      exportedAt,
      why,
    })
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    if (wanted === null) {
      fail('Bitte Stunden eintragen, etwa 12:30 oder 12,5.')

      return
    }

    setBusy(true)
    onFailure(null)

    try {
      await setPayout(month, person.personId, wanted, {
        version: person.payoutVersion,
        exportedAt,
      })
    } catch (error) {
      fail(sentenceOf(error))
    }

    // The field waits for the month read anew, which shows the value kept, so
    // that nothing typed in the meantime is taken over by it. After a failure as
    // well: it may have arrived, or somebody else set another one.
    await readAnew(queries, payrollKey, ['time-account'])
    setBusy(false)
  }

  return (
    <form
      noValidate
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => void save(event)}
    >
      <div className="w-[190px]">
        <Field
          label="Überstunden auszahlen"
          aria-label={`Überstunden von ${person.name} auszahlen`}
          numeric
          unit="Std."
          value={typed}
          disabled={busy}
          onChange={(event) => {
            setTyped(event.target.value)
            onFailure(null)
          }}
        />
      </div>
      <Button type="submit" size="small" disabled={busy}>
        Übernehmen
      </Button>
      <p className="m-0 text-[13px] text-ink-muted">
        {person.balanceMinutes === null
          ? 'Für diesen Monat gibt es kein Zeitkonto mehr, die Auszahlung lässt sich nur zurücknehmen.'
          : lessNow === null
            ? `Auf dem Zeitkonto bleiben ${left}`
            : `Auf dem Zeitkonto bleiben zum Monatsende ${left}, bis gestern sind es nur noch ${lessNow}`}
      </p>
    </form>
  )
}
