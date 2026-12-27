import { addDays, hoursText, type IsoDate, supplementLabels } from '@opengewerk/domain'
import {
  Button,
  Cell,
  Column,
  Field,
  Panel,
  SelectField,
  TablePanel,
} from '@opengewerk/platform-web'
import { date, euros, today } from '@opengewerk/platform-web/format'
import { Empty, NoteBox, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { useMay } from '../../app/queries.js'
import { payrollKey } from '../../session/payroll.js'
import {
  type PersonWages,
  setNightAway,
  type WageMonth,
  wageMonth,
  wagesKey,
} from '../../session/wages.js'
import { FromBefore, missing } from '../from-before.js'
import { monthLabel, PayrollPanel } from './payroll-panel.js'
import { sentenceOf } from './received-invoices.js'

/**
 * What a month brings beside the wage (#347, Feature-Gliederung 4.4): for
 * each person the supplements and the days away, as the recorded time gives
 * them, for whoever does the payroll. The nights away are entered here, for
 * no entry says them. Board "Lohnvorbereitung" of the canvas.
 */

const percent = (basisPoints: number): string => `${(basisPoints / 100).toLocaleString('de-DE')} %`

function shifted(month: string, by: number): string {
  const [year = 0, number = 1] = month.split('-').map(Number)

  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7)
}

export function WagesScreen() {
  const mayRead = useMay('time.read')
  // The month that is over: it is the one the payroll asks for.
  const [month, setMonth] = useState(() => shifted(today().slice(0, 7), -1))
  const asked = useQuery({
    queryKey: [...wagesKey, month],
    queryFn: () => wageMonth(month),
    enabled: mayRead,
  })
  const to = (by: -1 | 1) => (
    <Button
      size="small"
      icon={by < 0 ? ChevronLeft : ChevronRight}
      onClick={() => {
        setMonth(shifted(month, by))
      }}
    >
      {monthLabel(shifted(month, by))}
    </Button>
  )

  return (
    <Screen>
      <PageHead
        title="Lohnvorbereitung"
        sub="Zuschläge und Tage auswärts, aus der Zeiterfassung"
        actions={
          mayRead ? (
            <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label="Monat">
              {to(-1)}
              <strong className="text-[15px]" aria-live="polite">
                {monthLabel(month)}
              </strong>
              {to(1)}
            </div>
          ) : null
        }
      />
      {!mayRead ? (
        <Empty>Die Lohnvorbereitung kommt aus den Arbeitszeiten aller Mitarbeiter.</Empty>
      ) : asked.data === undefined || missing(asked) ? (
        asked.isError ? (
          <Empty>{sentenceOf(asked.error)}</Empty>
        ) : (
          <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
        )
      ) : (
        <>
          <FromBefore asked={asked} />
          <Month key={month} view={asked.data} />
        </>
      )}
    </Screen>
  )
}

function Month({ view }: { readonly view: WageMonth }) {
  const mayWrite = useMay('absence.write')
  const shown = view.people.filter(anythingOf)
  const quiet = view.people.filter((person) => !anythingOf(person))

  // Who left or has no access is in no list of the time, and still goes to the payroll.
  if (view.people.length === 0) {
    return (
      <>
        <Empty>
          Noch keine Mitarbeiterakte mit einem Zugang. Angelegt werden sie unter „Mitarbeiter“.
        </Empty>
        {mayWrite ? <PayrollPanel month={view.month} /> : null}
      </>
    )
  }

  return (
    <>
      {view.policySet ? null : (
        <NoteBox tone="neutral">
          Der Betrieb hat noch keine Zuschläge und keine Auslöse eingestellt. Das geht unter{' '}
          <Link to="/einstellungen/lohnzuschlaege">Einstellungen, Lohnzuschläge</Link>.
        </NoteBox>
      )}
      {view.state !== null ? null : (
        <NoteBox tone="waiting">
          Ohne Bundesland des Betriebs zählt ein Feiertag nur an Objekten, deren Bundesland
          OpenGewerk kennt. Es wird unter{' '}
          <Link to="/einstellungen/feiertage">Einstellungen, Feiertage</Link> gewählt.
        </NoteBox>
      )}
      {shown.map((person) => (
        <Person key={person.personId} person={person} />
      ))}
      {quiet.length === 0 ? null : (
        <p className="m-0 text-[13px] text-ink-muted">
          {`Ohne Einträge in diesem Monat: ${quiet.map((person) => person.name).join(', ')}.`}
        </p>
      )}
      {mayWrite ? <EnterNights people={view.people} month={view.month} /> : null}
      {mayWrite ? <PayrollPanel month={view.month} /> : null}
    </>
  )
}

/** Whether the month brings anything for somebody; who has nothing is named in one line. */
function anythingOf(person: PersonWages): boolean {
  return (
    person.workMinutes + person.travelMinutes > 0 ||
    person.supplements.length + person.daysAway.length + person.nights.length > 0
  )
}

function Person({ person }: { readonly person: PersonWages }) {
  const paid = person.daysAway.reduce((sum, each) => sum + each.paidCents, 0)
  const free = person.daysAway.reduce((sum, each) => sum + each.taxFreeCents, 0)
  const allowance = person.daysAway.reduce((sum, each) => sum + each.allowanceCents, 0)

  return (
    <section aria-label={person.name} className="flex flex-col gap-3">
      <h2 className="m-0 text-[17px] font-semibold">{person.name}</h2>
      <p className="m-0 text-[13px] text-ink-muted">
        {`Arbeit ${hoursText(person.workMinutes)}, Fahrt ${hoursText(person.travelMinutes)}`}
      </p>
      {person.supplements.length === 0 ? null : (
        <TablePanel
          caption={`Zuschläge, ${person.name}`}
          cards={person.supplements.map((row) => ({
            key: [row.kind, row.basisPoints, row.taxFreeBasisPoints].join(' '),
            title: supplementLabels[row.kind],
            sub: `${percent(row.basisPoints)}, steuerfrei bis ${percent(row.taxFreeBasisPoints)}`,
            right: <span className="numeric">{hoursText(row.minutes)}</span>,
          }))}
        >
          <thead>
            <tr>
              <Column>Zuschlag</Column>
              <Column numeric>Stunden</Column>
              <Column numeric>Satz</Column>
              <Column numeric>Steuerfrei bis</Column>
            </tr>
          </thead>
          <tbody>
            {person.supplements.map((row) => (
              <tr key={[row.kind, row.basisPoints, row.taxFreeBasisPoints].join(' ')}>
                <Cell>{supplementLabels[row.kind]}</Cell>
                <Cell numeric>{hoursText(row.minutes)}</Cell>
                <Cell numeric>{percent(row.basisPoints)}</Cell>
                <Cell numeric>{percent(row.taxFreeBasisPoints)}</Cell>
              </tr>
            ))}
          </tbody>
        </TablePanel>
      )}
      {person.daysAway.length === 0 ? null : (
        <TablePanel
          caption={`Tage auswärts, ${person.name}`}
          note={
            `Verpflegung steuerfrei bis ${euros(allowance)}` +
            (paid === 0 ? '' : `; Auslöse ${euros(paid)}, davon steuerfrei ${euros(free)}`)
          }
          cards={person.daysAway.map((each) => ({
            key: each.on,
            title: date(each.on),
            sub:
              `${stayOf(each)}${each.abroad ? ', im Ausland' : each.limited ? ', Dreimonatsfrist vorbei' : ''}` +
              (each.withoutJob ? ', ohne Auftrag' : '') +
              (each.paidCents === 0
                ? ''
                : `; Auslöse ${euros(each.paidCents)}, davon steuerfrei ${euros(each.taxFreeCents)}`),
            right: <span className="numeric">{`Verpflegung ${euros(each.allowanceCents)}`}</span>,
          }))}
        >
          <thead>
            <tr>
              <Column>Tag</Column>
              <Column>Auswärts</Column>
              <Column numeric>Verpflegung</Column>
              <Column numeric>Auslöse</Column>
              <Column numeric>davon steuerfrei</Column>
            </tr>
          </thead>
          <tbody>
            {person.daysAway.map((each) => (
              <tr key={each.on}>
                <Cell>{date(each.on)}</Cell>
                <Cell>
                  {stayOf(each)}
                  {each.abroad || each.limited || each.withoutJob ? (
                    <span className="block text-[12px] text-ink-faint">
                      {each.abroad
                        ? 'Im Ausland, eigene Pauschale in der Lohnabrechnung'
                        : each.limited
                          ? 'Länger als drei Monate am selben Ort'
                          : 'Ohne Auftrag, deshalb keine Auslöse'}
                    </span>
                  ) : null}
                </Cell>
                <Cell numeric>{euros(each.allowanceCents)}</Cell>
                <Cell numeric>{euros(each.paidCents)}</Cell>
                <Cell numeric>{euros(each.taxFreeCents)}</Cell>
              </tr>
            ))}
          </tbody>
        </TablePanel>
      )}
      {person.nights.length === 0 ? null : <Nights person={person} />}
    </section>
  )
}

function stayOf(each: PersonWages['daysAway'][number]): string {
  return each.stay === 'whole'
    ? 'ganzer Tag, zwei Übernachtungen'
    : each.stay === 'edge'
      ? 'An- oder Abreise mit Übernachtung'
      : hoursText(each.minutes)
}

/** Nights entered for somebody, or taken out again. */
interface NightChange {
  readonly personId: string
  readonly nights: readonly IsoDate[]
  readonly away: boolean
}

/**
 * Changes nights of somebody one after the other, and says what went wrong,
 * unless the month read anew shows that it arrived and only the answer got lost.
 * Of nights the page does not show, the month they are in is asked.
 */
function useNights(
  people: readonly PersonWages[],
  isShown: (night: IsoDate) => boolean = () => true,
) {
  const queries = useQueryClient()
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // What failed, until the month read anew says the same.
  const [failed, setFailed] = useState<NightChange | null>(null)
  const stands = ({ personId, nights, away }: NightChange) => {
    const entered = people.find((each) => each.personId === personId)?.nights ?? []

    return nights.every((night) => entered.includes(night) === away)
  }

  const standsElsewhere = async ({ personId, nights, away }: NightChange) => {
    const months = [...new Set(nights.map((night) => night.slice(0, 7)))]
    const entered = (await Promise.all(months.map((each) => wageMonth(each)))).flatMap(
      (each) => each.people.find((other) => other.personId === personId)?.nights ?? [],
    )

    return nights.every((night) => entered.includes(night) === away)
  }

  if (failed !== null && stands(failed)) {
    setFailed(null)
    setProblem(null)
  }

  async function change(personId: string, nights: readonly IsoDate[], away: boolean) {
    const wanted = { personId, nights, away }
    const already = stands(wanted)

    setBusy(true)
    setProblem(null)
    setFailed(null)

    try {
      for (const night of nights) {
        await setNightAway(personId, night, away)
      }

      return true
    } catch (error) {
      setProblem(sentenceOf(error))

      const others = nights.filter((night) => !isShown(night))
      const there = await standsElsewhere({ ...wanted, nights: others }).catch(() => false)

      setFailed(already || !there ? null : { ...wanted, nights: nights.filter(isShown) })

      return false
    } finally {
      setBusy(false)
      void queries.invalidateQueries({ queryKey: wagesKey }).catch(() => undefined)
      // A night changes the allowance, and with it what goes to the payroll.
      void queries.invalidateQueries({ queryKey: payrollKey }).catch(() => undefined)
    }
  }

  const say = (why: string | null) => {
    setProblem(why)
    setFailed(null)
  }

  return { busy, problem, say, change }
}

function Problem({ text }: { readonly text: string | null }) {
  return text === null ? null : (
    <p role="alert" className="m-0 mt-2 text-[13px] font-semibold text-conflict">
      {text}
    </p>
  )
}

/** The nights somebody spent away, each to take out again. */
function Nights({ person }: { readonly person: PersonWages }) {
  const mayWrite = useMay('absence.write')
  const { busy, problem, change } = useNights([person])

  return (
    <div>
      <ul
        className="m-0 flex list-none flex-wrap items-center gap-2 p-0"
        aria-label={`Übernachtungen, ${person.name}`}
      >
        <li className="text-[13px] text-ink-muted" aria-hidden>
          Übernachtungen
        </li>
        {person.nights.map((night) => (
          <li
            key={night}
            className={`flex min-h-control items-center rounded-control border border-line pl-2 text-[13px] ${mayWrite ? '' : 'pr-2'}`}
          >
            {`${date(night).slice(0, 6)} auf ${date(addDays(night, 1)).slice(0, 6)}`}
            {mayWrite ? (
              <button
                type="button"
                disabled={busy}
                className="flex size-control cursor-pointer items-center justify-center text-ink-muted"
                aria-label={`Übernachtung vom ${date(night)} entfernen`}
                onClick={() => void change(person.personId, [night], false)}
              >
                <X size={14} aria-hidden />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      <Problem text={problem} />
    </div>
  )
}

const isoDay = /^\d{4}-\d{2}-\d{2}$/

/**
 * The nights from an arrival to a departure as typed, at most one more than a
 * month has. Null where one of the days is none: empty, or with a year of six
 * digits, which a browser takes and nothing can reckon with.
 */
export function nightsBetween(from: string, until: string): readonly IsoDate[] | null {
  if (!isoDay.test(from) || !isoDay.test(until)) {
    return null
  }

  const nights: IsoDate[] = []

  for (let on = from as IsoDate; on < until && nights.length <= 31; on = addDays(on, 1)) {
    nights.push(on)
  }

  return nights
}

/** Where the nights just entered stand that the page does not show. */
function elsewhereOf(nights: readonly IsoDate[]): string | null {
  const others = nights.map((night) => night.slice(0, 7))

  return others.length === 0
    ? null
    : `Eingetragen, auch ${[...new Set(others)]
        .map((other) => {
          const count = others.filter((each) => each === other).length

          return `${count === 1 ? 'eine Nacht' : `${String(count)} Nächte`} im ${monthLabel(other)}`
        })
        .join(' und ')}.`
}

/** Enters the nights of a job away: the office knows them, the recorded time does not. */
function EnterNights({
  people,
  month,
}: {
  readonly people: readonly PersonWages[]
  readonly month: string
}) {
  // The night before the first belongs to the first as well.
  const earliest = addDays(`${month}-01` as IsoDate, -1)
  const isShown = (night: IsoDate) => night >= earliest && night.slice(0, 7) <= month
  const { busy, problem, say, change } = useNights(people, isShown)
  const [person, setPerson] = useState('')
  const [from, setFrom] = useState('')
  const [until, setUntil] = useState('')
  const [entered, setEntered] = useState<string | null>(null)

  async function add(event: FormEvent) {
    event.preventDefault()
    setEntered(null)

    const nights = nightsBetween(from, until)

    if (person === '') {
      say('Bitte wählen, wer auswärts übernachtet hat.')
    } else if (nights === null) {
      say('Bitte den Tag der Anreise und den der Abreise eintragen.')
    } else if (nights.length === 0) {
      say('Die Abreise muss nach der Anreise liegen.')
    } else if (nights.length > 31) {
      say('Höchstens ein Monat auf einmal.')
    } else if (!nights.some(isShown)) {
      // They would be entered, and stand nowhere on this page.
      say(`Diese Nächte liegen nicht im ${monthLabel(month)}. Bitte den Monat wechseln.`)
    } else if (!busy && (await change(person, nights, true))) {
      setFrom('')
      setUntil('')
      setEntered(elsewhereOf(nights.filter((night) => !isShown(night))))
    }
  }

  const typed = (set: (value: string) => void) => (value: string) => {
    set(value)
    say(null)
    setEntered(null)
  }

  return (
    <Panel title="Übernachtung auswärts eintragen">
      <form
        noValidate
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => void add(event)}
      >
        <div className="w-full max-w-[260px]">
          <SelectField
            label="Person"
            value={person}
            options={[
              { value: '', label: 'Bitte wählen' },
              ...people.map((each) => ({ value: each.personId, label: each.name })),
            ]}
            disabled={busy}
            onChange={typed(setPerson)}
          />
        </div>
        <Field
          label="Anreise"
          type="date"
          value={from}
          disabled={busy}
          onChange={(event) => {
            typed(setFrom)(event.target.value)
          }}
        />
        <Field
          label="Abreise"
          type="date"
          value={until}
          disabled={busy}
          onChange={(event) => {
            typed(setUntil)(event.target.value)
          }}
        />
        <Button type="submit" icon={Plus} disabled={busy}>
          Eintragen
        </Button>
      </form>
      <Problem text={problem} />
      {entered === null ? null : (
        <p role="status" className="m-0 mt-2 text-[13px] text-done">
          {entered}
        </p>
      )}
    </Panel>
  )
}
