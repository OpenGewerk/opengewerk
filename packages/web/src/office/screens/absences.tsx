import {
  type AbsenceKind,
  absenceKindLabel,
  absenceStateLabel,
  dayCount,
  type FederalState,
  federalStates,
  type IsoDate,
  ruleScopeNames,
} from '@opengewerk/domain'
import {
  Button,
  cardLink,
  Cell,
  Choice,
  Column,
  Confirm,
  Dialog,
  DialogActions,
  Field,
  IconButton,
  Panel,
  PanelLabel,
  SelectField,
  Status,
  type StatusTone,
  TablePanel,
  TextArea,
} from '@opengewerk/platform-web'
import { date, today } from '@opengewerk/platform-web/format'
import {
  Empty,
  FromBefore,
  missing,
  PageHead,
  RecordColumns,
  Screen,
  useChanges,
} from '@opengewerk/platform-web/office'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { Check, Copy, Info, Pencil, Plus, Trash2, X } from 'lucide-react'
import { type FormEvent, type ReactNode, useState } from 'react'

import {
  type AbsenceDays,
  type AbsenceOverview,
  absenceOverview,
  absencesKey,
  type AbsenceView,
  approveRequest,
  changeAbsence,
  daysForPerson,
  enterAbsence,
  personYear,
  rejectRequest,
  removeAbsence,
  type EducationLeaveTerms,
  periodText,
  type PersonYear,
  recordArbitration,
  type RequestView,
  setEntitlement,
  setWorkState,
} from '../../session/absences.js'

/**
 * Leave and sickness of the business (#288), for whoever keeps absences: the
 * open requests and the year of everybody, the year of one person with every
 * absence, and the dialogs to enter one, to keep the days of a year and to
 * turn a request down. Boards "Abwesenheiten", "Abwesenheiten einer Person",
 * "Krankheit eintragen", "Anspruch und Übertrag" and "Antrag ablehnen" of the
 * canvas, version 95; leave for further education (#1294) after the boards
 * "Abwesenheiten mit einem Antrag auf Bildungsurlaub", "Bildungsurlaub einer
 * Person", "Bildungsurlaub, anderes Land und Kleinbetrieb", "Land der Arbeit"
 * and "Bildungsurlaub eintragen" of the generator.
 */

const base = '/abwesenheiten'

function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Das hat nicht geklappt.'
}

function Problem({ children }: { readonly children: string | null }) {
  return children ? (
    <p role="alert" className="m-0 text-body font-semibold text-conflict">
      {children}
    </p>
  ) : null
}

/** The days of an absence in words, with the half days. */
export function spanText(
  absence: Pick<AbsenceView, 'firstDay' | 'lastDay' | 'startsAtNoon' | 'endsAtNoon'>,
): string {
  if (absence.firstDay === absence.lastDay) {
    const half = absence.startsAtNoon ? ', ab Mittag' : absence.endsAtNoon ? ', bis Mittag' : ''

    return `${date(absence.firstDay)}${half}`
  }

  const halves = [
    absence.startsAtNoon ? 'erster Tag ab Mittag' : null,
    absence.endsAtNoon ? 'letzter Tag bis Mittag' : null,
  ].filter(Boolean)

  return `${date(absence.firstDay)} bis ${date(absence.lastDay)}${halves.length > 0 ? `, ${halves.join(', ')}` : ''}`
}

const stateTone: Readonly<Record<AbsenceView['state'], StatusTone>> = {
  requested: 'waiting',
  approved: 'done',
  rejected: 'conflict',
}

/** What a day counts in, as the note under every list of absences says it. */
function countingNote(state: AbsenceOverview['state']): string {
  const where =
    state === null
      ? 'Ohne Bundesland zählt OpenGewerk keine Feiertage; es steht unter Einstellungen, Feiertage.'
      : `Ein Urlaubstag ist ein Arbeitstag nach der vereinbarten Arbeitszeit, der in ${ruleScopeNames[state]} kein Feiertag ist.`

  return `${where} Ein Tag, an dem jemand krank ist, zählt nicht als Urlaub (§ 9 BUrlG). Von einer Krankheit hält OpenGewerk nur, dass und wie lange, nie warum.`
}

function YearChoice({
  year,
  onChange,
}: {
  readonly year: number
  readonly onChange: (year: number) => void
}) {
  const now = Number(today().slice(0, 4))

  return (
    <div className="flex gap-1.5" role="group" aria-label="Jahr">
      {[now - 1, now, now + 1].map((which) => (
        <Button
          key={which}
          size="small"
          tone={year === which ? 'dark' : 'secondary'}
          aria-pressed={year === which}
          onClick={() => {
            onChange(which)
          }}
        >
          {String(which)}
        </Button>
      ))}
    </div>
  )
}

type Asking =
  | { readonly kind: 'enter'; readonly personId: string | null }
  | { readonly kind: 'change'; readonly absence: AbsenceView; readonly name: string }
  | { readonly kind: 'reject'; readonly absence: AbsenceView; readonly name: string }
  | { readonly kind: 'entitlement' }
  | { readonly kind: 'remove'; readonly absence: AbsenceView }
  | { readonly kind: 'state' }
  | { readonly kind: 'arbitration'; readonly absence: AbsenceView; readonly name: string }

/** Whether a request for leave for further education can still be turned down today. */
function stillRefusable(terms: EducationLeaveTerms | null): boolean {
  return terms?.answerBy === null || terms?.answerBy === undefined || today() <= terms.answerBy
}

/** The terms of a request for leave for further education, as hints under it. */
function TermsHints({
  terms,
  arbitrationAt,
}: {
  readonly terms: EducationLeaveTerms
  /** Missing from a server of the version before. */
  readonly arbitrationAt?: string | null
}) {
  const hint = (key: string, text: string, tone: string) => (
    <div key={key} className={`mt-0.5 flex items-start gap-1.5 text-[13px] ${tone}`}>
      <Info size={13} aria-hidden="true" className="mt-[3px] shrink-0" />
      <span>{text}</span>
    </div>
  )

  return (
    <>
      {arbitrationAt
        ? hint(
            'arbitration',
            `Schiedsstelle angerufen am ${date(arbitrationAt)}: Der Antrag gilt nicht von selbst als bewilligt.`,
            'text-waiting',
          )
        : null}
      {terms.answerBy !== null
        ? hint(
            'answer',
            today() <= terms.answerBy
              ? `Ablehnen bis ${date(terms.answerBy)}; danach gilt der Antrag als bewilligt.`
              : `Gilt als bewilligt: bis ${date(terms.answerBy)} kam keine Ablehnung.`,
            'text-waiting',
          )
        : null}
      {terms.late && terms.announceBy !== null
        ? hint(
            'late',
            `Spät angekündigt: anzukündigen war bis ${date(terms.announceBy)}.`,
            'text-ink-muted',
          )
        : null}
      {terms.early ? hint('early', 'Beginnt vor dem Ende der Wartezeit.', 'text-ink-muted') : null}
      <div className="mt-0.5 text-[12px] text-ink-faint">{terms.source}</div>
    </>
  )
}

/** The absences of the business for a year: the open requests first, then everybody's year. */
export function AbsencesScreen() {
  const [year, setYear] = useState(() => Number(today().slice(0, 4)))
  const overview = useQuery({
    queryKey: [...absencesKey, 'overview', year],
    queryFn: () => absenceOverview(year),
  })
  const [asking, setAsking] = useState<Asking | null>(null)
  const close = () => {
    setAsking(null)
  }

  return (
    <Screen>
      <PageHead
        title="Abwesenheiten"
        count={`Urlaub ${String(year)}`}
        actions={
          <Button
            tone="primary"
            icon={Plus}
            onClick={() => {
              setAsking({ kind: 'enter', personId: null })
            }}
          >
            Abwesenheit eintragen
          </Button>
        }
      />
      <YearChoice year={year} onChange={setYear} />
      {overview.isError ? <Empty>{problemOf(overview.error)}</Empty> : null}
      {overview.data ? (
        <>
          {overview.data.requests.length > 0 ? (
            <RequestsPanel
              requests={overview.data.requests}
              onReject={(request) => {
                setAsking({ kind: 'reject', absence: request, name: request.name })
              }}
              onArbitration={(request) => {
                setAsking({ kind: 'arbitration', absence: request, name: request.name })
              }}
            />
          ) : null}
          <OverviewTable overview={overview.data} />
        </>
      ) : null}
      {asking?.kind === 'enter' && overview.data ? (
        <AbsenceDialog
          people={overview.data.people.map((person) => ({ id: person.id, name: person.name }))}
          personId={asking.personId}
          absence={null}
          onClose={close}
        />
      ) : null}
      {asking?.kind === 'reject' ? (
        <RejectDialog absence={asking.absence} name={asking.name} onClose={close} />
      ) : null}
      {asking?.kind === 'arbitration' ? (
        <ArbitrationDialog absence={asking.absence} name={asking.name} onClose={close} />
      ) : null}
    </Screen>
  )
}

function RequestsPanel({
  requests,
  onReject,
  onArbitration,
}: {
  readonly requests: readonly RequestView[]
  readonly onReject: (request: RequestView) => void
  readonly onArbitration: (request: RequestView) => void
}) {
  const queries = useQueryClient()
  const [problem, setProblem] = useState<string | null>(null)

  async function approve(request: RequestView) {
    try {
      await approveRequest(request.id)
      setProblem(null)
      await queries.invalidateQueries({ queryKey: absencesKey })
    } catch (error) {
      setProblem(problemOf(error))
    }
  }

  return (
    <Panel title={`Anträge (${String(requests.length)})`}>
      <ul className="m-0 flex list-none flex-col p-0">
        {requests.map((request) => (
          <li
            key={request.id}
            className="flex flex-col gap-2 border-t border-row py-2.5 sm:flex-row sm:items-center sm:gap-3.5"
          >
            <div className="font-semibold sm:w-[150px] sm:shrink-0">
              <Link
                to="/abwesenheiten/$personId"
                params={{ personId: request.personId }}
                className="text-ink no-underline hover:underline"
              >
                {request.name}
              </Link>
            </div>
            <div className="min-w-0 grow">
              <div>
                <b>{absenceKindLabel[request.kind]}</b>
                {`, ${spanText(request)}`}
              </div>
              <div className="text-[13px] text-ink-muted">
                {request.kind === 'education_leave'
                  ? `${dayCount(request.leaveHalfDays ?? 0)} Arbeitstage · Bildungsurlaub${request.period ? ` ${periodText(request.period)}` : ''} danach ${dayCount(request.restAfterHalfDays)} von ${dayCount(request.entitledHalfDays ?? 0)}`
                  : `${dayCount(request.leaveHalfDays ?? 0)} Arbeitstage · Rest danach ${dayCount(request.restAfterHalfDays)}`}
              </div>
              {request.note ? (
                <div className="mt-0.5 text-[13px] text-ink-muted">{`„${request.note}“`}</div>
              ) : null}
              {request.terms ? (
                <TermsHints terms={request.terms} arbitrationAt={request.arbitrationAt} />
              ) : null}
              {request.terms?.arbitration ? (
                <div className="mt-1.5">
                  <Button
                    size="small"
                    onClick={() => {
                      onArbitration(request)
                    }}
                  >
                    Schiedsstelle angerufen
                  </Button>
                </div>
              ) : null}
              {request.alsoAway.map((away) => (
                <div
                  key={`${away.name}${away.firstDay}`}
                  className="mt-0.5 flex items-center gap-1.5 text-[13px] text-waiting"
                >
                  <Info size={13} aria-hidden="true" className="shrink-0" />
                  {away.firstDay === away.lastDay
                    ? `${away.name} ist am ${date(away.firstDay)} abwesend.`
                    : `${away.name} ist vom ${date(away.firstDay)} bis ${date(away.lastDay)} abwesend.`}
                </div>
              ))}
            </div>
            <div className="flex shrink-0 gap-2">
              {stillRefusable(request.terms) ? (
                <Button
                  icon={X}
                  onClick={() => {
                    onReject(request)
                  }}
                >
                  Ablehnen
                </Button>
              ) : null}
              <Button tone="primary" icon={Check} onClick={() => void approve(request)}>
                Freigeben
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <Problem>{problem}</Problem>
      <p className="m-0 mt-2 text-[13px] leading-[1.45] text-ink-muted">
        Wer beantragt, sieht unter „Zeiten“, „Urlaub“, wie entschieden ist, und liest dort die
        Antwort. Nach dem Tag, bis zu dem ein Bildungsurlaub abzulehnen war, lässt er sich nicht
        mehr ablehnen und steht von selbst als freigegeben da.
      </p>
    </Panel>
  )
}

function OverviewTable({ overview }: { readonly overview: AbsenceOverview }) {
  const faint = (halves: number) => (halves === 0 ? 'text-ink-faint' : undefined)

  if (overview.people.length === 0) {
    return (
      <Empty>
        Noch keine Akte. Abwesenheiten gibt es für jede Person mit einer Akte unter „Mitarbeiter“.
      </Empty>
    )
  }

  return (
    <TablePanel
      caption={`Urlaub ${String(overview.year)}, in Arbeitstagen`}
      cards={overview.people.map((person) => ({
        key: person.id,
        title: (
          <Link to="/abwesenheiten/$personId" params={{ personId: person.id }} className={cardLink}>
            {person.name}
          </Link>
        ),
        sub: (
          <>
            {`${dayCount(person.leave.approvedHalfDays)} von ${dayCount(person.leave.entitledHalfDays)}`}
            {person.leave.carriedHalfDays > 0 ? ` + ${dayCount(person.leave.carriedHalfDays)}` : ''}
            {' freigegeben'}
            {person.leave.requestedHalfDays > 0
              ? `, ${dayCount(person.leave.requestedHalfDays)} beantragt`
              : ''}
            {`, Rest ${dayCount(person.leave.restHalfDays)}`}
            {person.awayToday ? <AwayToday away={person.awayToday} /> : null}
          </>
        ),
      }))}
      note={countingNote(overview.state)}
    >
      <thead>
        <tr>
          <Column className="min-w-[200px]">Name</Column>
          <Column numeric className="w-[92px]">
            Anspruch
          </Column>
          <Column numeric className="w-[88px]">
            Übertrag
          </Column>
          <Column numeric className="w-[104px]">
            Freigegeben
          </Column>
          <Column numeric className="w-[96px]">
            Beantragt
          </Column>
          <Column numeric className="w-[70px]">
            Rest
          </Column>
          <Column numeric className="w-[70px]">
            Krank
          </Column>
        </tr>
      </thead>
      <tbody>
        {overview.people.map((person) => (
          <tr key={person.id}>
            <Cell className="font-medium">
              <Link
                to="/abwesenheiten/$personId"
                params={{ personId: person.id }}
                className="text-ink no-underline hover:underline"
              >
                {person.name}
              </Link>
              {person.awayToday ? <AwayToday away={person.awayToday} /> : null}
            </Cell>
            <Cell numeric>{dayCount(person.leave.entitledHalfDays)}</Cell>
            <Cell numeric>{dayCount(person.leave.carriedHalfDays)}</Cell>
            <Cell numeric>{dayCount(person.leave.approvedHalfDays)}</Cell>
            <Cell numeric className={faint(person.leave.requestedHalfDays)}>
              {dayCount(person.leave.requestedHalfDays)}
            </Cell>
            <Cell numeric className="font-semibold">
              {dayCount(person.leave.restHalfDays)}
            </Cell>
            <Cell numeric className={faint(person.leave.sickHalfDays)}>
              {dayCount(person.leave.sickHalfDays)}
            </Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

function AwayToday({
  away,
}: {
  readonly away: NonNullable<AbsenceOverview['people'][number]['awayToday']>
}) {
  const word =
    away.kind === 'sickness'
      ? 'Krank'
      : away.kind === 'education_leave'
        ? 'Bildungsurlaub'
        : 'Urlaub'

  return (
    <span className="ml-2 inline-block align-middle">
      <Status tone="waiting">{`${word} bis ${date(away.lastDay).slice(0, 6)}`}</Status>
    </span>
  )
}

/** The year of one person: what they are entitled to and every absence with its kind. */
export function AbsencePersonScreen() {
  const { personId } = useParams({ strict: false }) as { readonly personId: string }
  const [year, setYear] = useState(() => Number(today().slice(0, 4)))
  const found = useQuery({
    queryKey: [...absencesKey, 'person', personId, year],
    queryFn: () => personYear(personId, year),
  })
  const [asking, setAsking] = useState<Asking | null>(null)
  const close = () => {
    setAsking(null)
  }

  // What was read before stays where only this reading failed, and with it an open dialog.
  if (missing(found)) {
    return (
      <Screen>
        <PageHead title="Nicht gefunden" crumbs={[{ to: base, label: 'Abwesenheiten' }]} />
        <Empty>Diese Person gibt es nicht oder nicht mehr.</Empty>
      </Screen>
    )
  }

  const current = found.data

  return (
    <Screen>
      <PageHead
        title={current?.person.name ?? ''}
        crumbs={[
          { to: base, label: 'Abwesenheiten' },
          { to: `${base}/${personId}`, label: current?.person.name ?? '' },
        ]}
        phoneBack={{ to: base, label: 'Abwesenheiten' }}
        actions={
          current ? (
            <Button
              tone="primary"
              icon={Plus}
              onClick={() => {
                setAsking({ kind: 'enter', personId })
              }}
            >
              Abwesenheit eintragen
            </Button>
          ) : null
        }
      />
      {current ? <FromBefore asked={found} /> : null}
      {current ? (
        <RecordColumns
          sideWidth={282}
          main={
            <>
              <YearChoice year={year} onChange={setYear} />
              <AbsencesTable
                data={current}
                onChange={(absence) => {
                  setAsking({ kind: 'change', absence, name: current.person.name })
                }}
                onRemove={(absence) => {
                  setAsking({ kind: 'remove', absence })
                }}
                onReject={(absence) => {
                  setAsking({ kind: 'reject', absence, name: current.person.name })
                }}
                onArbitration={(absence) => {
                  setAsking({ kind: 'arbitration', absence, name: current.person.name })
                }}
              />
            </>
          }
          side={
            <div className="flex flex-col gap-3">
              <YearFacts
                data={current}
                onEntitlement={() => {
                  setAsking({ kind: 'entitlement' })
                }}
              />
              <EducationFacts
                data={current}
                onState={() => {
                  setAsking({ kind: 'state' })
                }}
              />
            </div>
          }
        />
      ) : null}
      {current && asking?.kind === 'enter' ? (
        <AbsenceDialog
          people={[{ id: current.person.id, name: current.person.name }]}
          personId={current.person.id}
          absence={null}
          onClose={close}
        />
      ) : null}
      {current && asking?.kind === 'change' ? (
        <AbsenceDialog
          people={[{ id: current.person.id, name: current.person.name }]}
          personId={current.person.id}
          absence={asking.absence}
          onClose={close}
        />
      ) : null}
      {current && asking?.kind === 'entitlement' ? (
        <EntitlementDialog
          personId={current.person.id}
          name={current.person.name}
          year={year}
          onClose={close}
        />
      ) : null}
      {current && asking?.kind === 'state' ? (
        <WorkStateDialog data={current} onClose={close} />
      ) : null}
      {asking?.kind === 'remove' ? <RemoveDialog absence={asking.absence} onClose={close} /> : null}
      {asking?.kind === 'reject' ? (
        <RejectDialog absence={asking.absence} name={asking.name} onClose={close} />
      ) : null}
      {asking?.kind === 'arbitration' ? (
        <ArbitrationDialog absence={asking.absence} name={asking.name} onClose={close} />
      ) : null}
    </Screen>
  )
}

function AbsencesTable({
  data,
  onChange,
  onRemove,
  onReject,
  onArbitration,
}: {
  readonly data: NonNullable<Awaited<ReturnType<typeof personYear>>>
  readonly onChange: (absence: AbsenceView) => void
  readonly onRemove: (absence: AbsenceView) => void
  readonly onReject: (absence: AbsenceView) => void
  readonly onArbitration: (absence: AbsenceView) => void
}) {
  const queries = useQueryClient()
  const [problem, setProblem] = useState<string | null>(null)

  async function approve(absence: AbsenceView) {
    try {
      await approveRequest(absence.id)
      await queries.invalidateQueries({ queryKey: absencesKey })
    } catch (error) {
      setProblem(problemOf(error))
    }
  }

  const counted = (absence: AbsenceView): ReactNode => {
    if (absence.leaveHalfDays === null || absence.kind === 'education_leave') {
      return <span className="text-ink-faint">Kein Urlaub</span>
    }

    if (absence.state === 'rejected') {
      return '0'
    }

    return absence.sickHalfDays > 0
      ? `${dayCount(absence.leaveHalfDays)}, ${dayCount(absence.sickHalfDays)} Tage krank`
      : dayCount(absence.leaveHalfDays)
  }

  const working = (absence: AbsenceView): string =>
    absence.holidays > 0
      ? `${dayCount(absence.workingHalfDays)}, ohne ${String(absence.holidays)} ${absence.holidays === 1 ? 'Feiertag' : 'Feiertage'}`
      : dayCount(absence.workingHalfDays)

  const tools = (absence: AbsenceView): ReactNode =>
    absence.state === 'requested' ? (
      <span className="mt-1.5 flex flex-wrap gap-1.5">
        {stillRefusable(absence.terms) ? (
          <Button
            size="small"
            onClick={() => {
              onReject(absence)
            }}
          >
            Ablehnen
          </Button>
        ) : null}
        <Button size="small" onClick={() => void approve(absence)}>
          Freigeben
        </Button>
        {absence.terms?.arbitration ? (
          <Button
            size="small"
            onClick={() => {
              onArbitration(absence)
            }}
          >
            Schiedsstelle angerufen
          </Button>
        ) : null}
      </span>
    ) : (
      <span className="ml-2.5 inline-flex gap-1 align-middle">
        <IconButton
          label={`${absenceKindLabel[absence.kind]} ab ${date(absence.firstDay)} ändern`}
          onClick={() => {
            onChange(absence)
          }}
        >
          <Pencil size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label={`${absenceKindLabel[absence.kind]} ab ${date(absence.firstDay)} entfernen`}
          onClick={() => {
            onRemove(absence)
          }}
        >
          <Trash2 size={15} aria-hidden="true" />
        </IconButton>
      </span>
    )

  if (data.absences.length === 0) {
    return <Empty>{`${data.person.name} hat ${String(data.year)} keine Abwesenheit.`}</Empty>
  }

  return (
    <>
      <TablePanel
        caption={`Abwesenheiten ${String(data.year)}`}
        cards={data.absences.map((absence) => ({
          key: absence.id,
          title: `${absenceKindLabel[absence.kind]}, ${spanText(absence)}`,
          sub: (
            <>
              {`${working(absence)} Arbeitstage`}
              <span className="mt-1.5 block">
                <Status tone={stateTone[absence.state]}>
                  {absenceStateLabel(absence.kind, absence.state)}
                </Status>
              </span>
              <span className="mt-1 block text-[12px]">Zählt als Urlaub: {counted(absence)}</span>
              {absence.answer ? (
                <span className="mt-1 block text-[12px]">{`„${absence.answer}“`}</span>
              ) : null}
              {absence.state === 'requested' && absence.arbitrationAt ? (
                <span className="mt-1 block text-[12px] text-ink-muted">
                  Schiedsstelle angerufen
                </span>
              ) : null}
              {absence.state === 'requested' && absence.terms?.answerBy ? (
                <span className="mt-1 block text-[12px] text-ink-muted">
                  {today() <= absence.terms.answerBy
                    ? `Ablehnen bis ${date(absence.terms.answerBy)}`
                    : 'Gilt als bewilligt'}
                </span>
              ) : null}
              {absence.state === 'requested' ? tools(absence) : null}
            </>
          ),
          actions: absence.state === 'requested' ? undefined : tools(absence),
        }))}
        note={
          data.education?.law === null || data.education === undefined
            ? countingNote(data.state)
            : `${countingNote(data.state)} Bildungsurlaub zählt nicht auf den Jahresurlaub, sondern auf den Anspruch nach dem Gesetz des Landes; ein Tag, an dem jemand krank ist, zählt auch dort nicht.`
        }
      >
        <thead>
          <tr>
            <Column className="w-[112px]">Art</Column>
            <Column className="w-[102px]">Erster Tag</Column>
            <Column className="w-[102px]">Letzter Tag</Column>
            <Column className="w-[116px]">Arbeitstage</Column>
            <Column className="w-[116px]">Zählt als Urlaub</Column>
            <Column>Stand</Column>
          </tr>
        </thead>
        <tbody>
          {data.absences.map((absence) => (
            <tr key={absence.id}>
              <Cell className="font-medium">{absenceKindLabel[absence.kind]}</Cell>
              <Cell>
                {date(absence.firstDay)}
                {absence.startsAtNoon ? (
                  <span className="block text-[12px] text-ink-muted">ab Mittag</span>
                ) : null}
              </Cell>
              <Cell>
                {date(absence.lastDay)}
                {absence.endsAtNoon ? (
                  <span className="block text-[12px] text-ink-muted">bis Mittag</span>
                ) : null}
              </Cell>
              <Cell>{working(absence)}</Cell>
              <Cell>{counted(absence)}</Cell>
              <Cell>
                <Status tone={stateTone[absence.state]}>
                  {absenceStateLabel(absence.kind, absence.state)}
                </Status>
                {absence.answer ? (
                  <span className="mt-1 block text-[12px] text-ink-muted">{`„${absence.answer}“`}</span>
                ) : null}
                {absence.state === 'requested' && absence.arbitrationAt ? (
                  <span className="mt-1 block text-[12px] text-ink-muted">
                    Schiedsstelle angerufen
                  </span>
                ) : null}
                {absence.state === 'requested' && absence.terms?.answerBy ? (
                  <span className="mt-1 block text-[12px] text-ink-muted">
                    {today() <= absence.terms.answerBy
                      ? `Ablehnen bis ${date(absence.terms.answerBy)}`
                      : 'Gilt als bewilligt'}
                  </span>
                ) : null}
                {tools(absence)}
              </Cell>
            </tr>
          ))}
        </tbody>
      </TablePanel>
      <Problem>{problem}</Problem>
    </>
  )
}

function YearFacts({
  data,
  onEntitlement,
}: {
  readonly data: NonNullable<Awaited<ReturnType<typeof personYear>>>
  readonly onEntitlement: () => void
}) {
  const days = (halves: number) => `${dayCount(halves)} ${halves === 2 ? 'Tag' : 'Tage'}`
  const facts: [string, ReactNode][] = [
    ['Anspruch', days(data.leave.entitledHalfDays)],
    ['Übertrag', `${days(data.leave.carriedHalfDays)} aus ${String(data.year - 1)}`],
    ['Freigegeben', days(data.leave.approvedHalfDays)],
    ['Beantragt', days(data.leave.requestedHalfDays)],
    ['Rest', <b key="rest">{days(data.leave.restHalfDays)}</b>],
  ]

  return (
    <Panel>
      <PanelLabel>{`Urlaub ${String(data.year)}`}</PanelLabel>
      <dl className="m-0 mt-2 grid grid-cols-[96px_1fr] gap-x-2 gap-y-[5px] text-[13px]">
        {facts.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-ink-faint">{key}</dt>
            <dd className="m-0 min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-2.5">
        <Button icon={Pencil} onClick={onEntitlement}>
          Anspruch und Übertrag
        </Button>
      </div>
      <p className="m-0 mt-2.5 text-[13px] leading-[1.45] text-ink-muted">
        {`${data.person.name} sieht die eigenen Abwesenheiten unter „Zeiten“, „Urlaub“.`}
      </p>
    </Panel>
  )
}

/**
 * The leave for further education of a person (#1294): the state whose law
 * holds, the period, what is left, the waiting time and the notice, and the
 * hint of a small employer where the law has one.
 */
function EducationFacts({
  data,
  onState,
}: {
  readonly data: PersonYear
  readonly onState: () => void
}) {
  const education = data.education

  // A server of the version before knows no leave for further education.
  if (education === undefined) {
    return null
  }

  const days = (halves: number) => `${dayCount(halves)} ${halves === 2 ? 'Tag' : 'Tage'}`
  const land =
    education.stateName === null ? (
      'Noch keines'
    ) : (
      <>
        {education.stateName}
        {education.own ? null : <span className="text-ink-muted"> (wie der Betrieb)</span>}
      </>
    )
  const law = education.law
  const facts: [string, ReactNode][] =
    law === null
      ? [['Land', land]]
      : [
          ['Land', land],
          [
            'Zeitraum',
            education.period === null
              ? 'Noch keiner, er beginnt im Jahr nach dem Eintritt'
              : law.periodYears === 1
                ? `Kalenderjahr ${periodText(education.period)}`
                : `${periodText(education.period)}`,
          ],
          ['Anspruch', days(education.entitledHalfDays)],
          ['Freigegeben', days(education.approvedHalfDays)],
          ['Beantragt', days(education.requestedHalfDays)],
          ['Rest', <b key="rest">{days(education.restHalfDays)}</b>],
          [
            'Wartezeit',
            `${String(law.waitingMonths)} Monate${
              education.waitedOn === null
                ? ''
                : today() >= education.waitedOn
                  ? `, erfüllt seit ${date(education.waitedOn)}`
                  : `, erfüllt ab ${date(education.waitedOn)}`
            }`,
          ],
          ['Ankündigen', `${String(law.noticeWeeks)} Wochen vorher`],
        ]

  return (
    <Panel>
      <PanelLabel>Bildungsurlaub</PanelLabel>
      <dl className="m-0 mt-2 grid grid-cols-[96px_1fr] gap-x-2 gap-y-[5px] text-[13px]">
        {facts.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-ink-faint">{key}</dt>
            <dd className="m-0 min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-2.5">
        <Button icon={Pencil} onClick={onState}>
          Land ändern
        </Button>
      </div>
      {law?.smallEmployer ? (
        <p className="m-0 mt-2.5 rounded-[4px] bg-surface-sunken px-2.5 py-2 text-[13px] leading-[1.45]">
          {law.smallEmployer}
        </p>
      ) : null}
      {(law?.refusals ?? []).length > 0 ? (
        <div className="mt-2.5 rounded-[4px] bg-surface-sunken px-2.5 py-2 text-[13px] leading-[1.45]">
          <p className="m-0">Ablehnen darf der Betrieb auch, wenn</p>
          <ul className="m-0 mt-1 flex list-disc flex-col gap-1 pl-4">
            {(law?.refusals ?? []).map((refusal) => (
              <li key={refusal}>{refusal}.</li>
            ))}
          </ul>
          <p className="m-0 mt-1.5 text-ink-muted">Ob das zutrifft, entscheidet der Betrieb.</p>
        </div>
      ) : null}
      {law?.note ? (
        <details className="mt-2.5 text-[13px] leading-[1.45]">
          <summary className="cursor-pointer text-ink-muted">Was das Gesetz noch sagt</summary>
          <p className="m-0 mt-1.5">{law.note}</p>
        </details>
      ) : null}
      <p className="m-0 mt-2.5 text-[12px] leading-[1.45] text-ink-faint">
        {law === null
          ? education.stateName === null
            ? 'Bildungsurlaub richtet sich nach dem Land. Wo der Betrieb ist, steht unter Einstellungen, Feiertage.'
            : education.ahead
              ? `Für ${education.stateName} kennt OpenGewerk ein Gesetz über Bildungsurlaub erst ab dem ${date(education.ahead.from)} (${education.ahead.law.source}). Für Tage ab dann lässt er sich schon vorher beantragen.`
              : `In ${education.stateName} gibt es keinen Bildungsurlaub nach einem Gesetz, das OpenGewerk kennt.`
          : `${law.source}, an der amtlichen Quelle gelesen${law.reviewed ? ' und fachlich abgenommen' : ', fachlich noch nicht abgenommen'}. Die Tage gelten für fünf Arbeitstage in der Woche und folgen der vereinbarten Arbeitszeit.`}
      </p>
    </Panel>
  )
}

/** The state a person works in, apart from the business (#1294). */
function WorkStateDialog({
  data,
  onClose,
}: {
  readonly data: PersonYear
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const [state, setState] = useState<string>(
    data.education?.own === true ? (data.education.state ?? '') : '',
  )
  const [problem, setProblem] = useState<string | null>(null)
  const business =
    data.state === null ? 'Wie der Betrieb' : `Wie der Betrieb: ${ruleScopeNames[data.state]}`

  async function save(event: FormEvent) {
    event.preventDefault()

    try {
      await setWorkState(data.person.id, state === '' ? null : (state as FederalState))
      await queries.invalidateQueries({ queryKey: absencesKey })
      onClose()
    } catch (error) {
      setProblem(problemOf(error))
    }
  }

  return (
    <Dialog title="Land der Arbeit" onClose={onClose} width={520}>
      <form className="flex flex-col gap-3" onSubmit={(event) => void save(event)}>
        <SelectField
          label={`Land, in dem ${data.person.name} arbeitet`}
          starred
          value={state}
          options={[
            { value: '', label: business },
            ...[...federalStates]
              .sort((one, other) => ruleScopeNames[one].localeCompare(ruleScopeNames[other], 'de'))
              .map((one) => ({ value: one, label: ruleScopeNames[one] })),
          ]}
          hint="Nach diesem Land richtet sich der Bildungsurlaub. Die Feiertage bleiben die des Betriebs."
          onChange={setState}
        />
        <p className="m-0 text-[13px] leading-[1.45] text-ink-muted">
          Bayern hat kein Gesetz über Bildungsurlaub; wer dort arbeitet, bekommt keinen. In Sachsen
          gibt es ihn erst ab dem 1. Januar 2027.
        </p>
        <Problem>{problem}</Problem>
        <DialogActions>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" tone="primary" icon={Check}>
            Speichern
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/** Half days from what a days field holds: "30", "27,5"; nothing for anything else. */
export function halvesFrom(typed: string): number | null {
  const text = typed.trim().replace(',', '.')

  if (!/^\d{1,3}(\.[05])?$/.test(text)) {
    return null
  }

  return Math.round(Number(text) * 2)
}

/**
 * Leave or a sickness entered by the office, or the days of one changed. A
 * sickness has no note: there is no field for one, so nothing about why can
 * be written down.
 */
function AbsenceDialog({
  people,
  personId,
  absence,
  onClose,
}: {
  readonly people: readonly { readonly id: string; readonly name: string }[]
  readonly personId: string | null
  readonly absence: AbsenceView | null
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const changes = useChanges<AbsenceDays>(absence ?? {})
  const [person, setPerson] = useState(personId ?? people[0]?.id ?? '')
  const [kind, setKind] = useState<AbsenceKind>(absence?.kind ?? 'vacation')
  const [firstDay, setFirstDay] = useState<IsoDate>(absence?.firstDay ?? today())
  const [lastDay, setLastDay] = useState<IsoDate>(absence?.lastDay ?? today())
  const [startsAtNoon, setStartsAtNoon] = useState(absence?.startsAtNoon ?? false)
  const [endsAtNoon, setEndsAtNoon] = useState(absence?.endsAtNoon ?? false)
  const [note, setNote] = useState(absence?.note ?? '')
  const [problem, setProblem] = useState<string | null>(null)
  const span = { firstDay, lastDay, startsAtNoon, endsAtNoon }
  const name = people.find((candidate) => candidate.id === person)?.name ?? ''
  const count = useQuery({
    queryKey: [...absencesKey, 'days', person, kind, span, absence?.id],
    queryFn: () => daysForPerson(person, kind, span, absence?.id),
    enabled: person !== '' && firstDay !== '' && lastDay !== '' && lastDay >= firstDay,
    retry: false,
  })

  async function save(event: FormEvent) {
    event.preventDefault()

    const days = { ...span, note: kind !== 'sickness' && note.trim() !== '' ? note.trim() : null }

    // Only what is another than when it was opened, so that nothing somebody else
    // changed since then is set back.
    const changed = changes.of(days)

    try {
      if (absence === null) {
        await enterAbsence(person, kind, days)
      } else if (changed !== null) {
        await changeAbsence(absence.id, changed)
      }

      await queries.invalidateQueries({ queryKey: absencesKey })
      onClose()
    } catch (error) {
      changes.failed(error, changed)
      setProblem(problemOf(error))
    }
  }

  const checkbox = (label: string, checked: boolean, change: (checked: boolean) => void) => (
    <label className="flex min-h-[34px] items-center gap-2 text-[14px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          change(event.target.checked)
        }}
      />
      {label}
    </label>
  )

  return (
    <Dialog
      title={absence === null ? 'Abwesenheit eintragen' : `${absenceKindLabel[kind]} ändern`}
      onClose={onClose}
      width={600}
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => void save(event)}>
        {absence === null && personId === null ? (
          <SelectField
            label="Person"
            starred
            required
            value={person}
            options={people.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
            onChange={setPerson}
          />
        ) : (
          <p className="m-0 text-[14px]">{name}</p>
        )}
        {absence === null ? (
          <Choice
            label="Art"
            value={kind}
            options={[
              {
                value: 'vacation',
                label: 'Urlaub',
                note: 'Freigegeben, sobald er eingetragen ist.',
              },
              {
                value: 'sickness',
                label: 'Krankheit',
                note: 'Nur dass und wie lange. Kein Grund, keine Bescheinigung.',
              },
              {
                value: 'education_leave',
                label: 'Bildungsurlaub',
                note: count.data?.education?.facts.stateName
                  ? `Nach dem Gesetz von ${count.data.education.facts.stateName}, freigegeben, sobald er eingetragen ist.`
                  : 'Nach dem Gesetz des Landes, freigegeben, sobald er eingetragen ist.',
              },
            ]}
            onChange={setKind}
          />
        ) : null}
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <div className="flex w-[160px] flex-col gap-1">
            <Field
              label="Erster Tag"
              type="date"
              starred
              required
              value={firstDay}
              onChange={(event) => {
                setFirstDay(event.target.value)
              }}
            />
            {checkbox('Erst ab Mittag', startsAtNoon, setStartsAtNoon)}
          </div>
          <div className="flex w-[160px] flex-col gap-1">
            <Field
              label="Letzter Tag"
              type="date"
              starred
              required
              value={lastDay}
              onChange={(event) => {
                setLastDay(event.target.value)
              }}
            />
            {checkbox('Nur bis Mittag', endsAtNoon, setEndsAtNoon)}
          </div>
        </div>
        {typeof count.data?.workingHalfDays === 'number' ? (
          <p className="m-0 rounded-[4px] bg-surface-sunken px-3 py-[9px] text-[14px]">
            <b>{`${dayCount(count.data.workingHalfDays)} Arbeitstage`}</b>
            <span className="text-ink-muted">
              {kind === 'education_leave' && count.data.education
                ? ` Bildungsurlaub, danach bleiben ${dayCount(count.data.restAfterHalfDays)} von ${dayCount(count.data.education.facts.entitledHalfDays)}${count.data.education.facts.period ? ` in ${periodText(count.data.education.facts.period)}` : ''}.`
                : ` nach der Arbeitszeit von ${name}.`}
              {count.data.holidays > 0
                ? ` ${String(count.data.holidays)} ${count.data.holidays === 1 ? 'Feiertag zählt' : 'Feiertage zählen'} nicht.`
                : ''}
            </span>
          </p>
        ) : null}
        {kind !== 'sickness' ? (
          <TextArea
            label="Notiz"
            rows={2}
            value={note}
            onChange={(event) => {
              setNote(event.target.value)
            }}
          />
        ) : (
          <p className="m-0 text-[13px] leading-[1.45] text-ink-muted">
            Für eine Krankheit gibt es kein Notizfeld: OpenGewerk hält nur, dass und wie lange
            jemand krank ist. Wer nur plant, sieht „abwesend“.
          </p>
        )}
        <Problem>{problem}</Problem>
        <DialogActions>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" tone="primary" icon={Check} disabled={person === ''}>
            {absence === null ? 'Eintragen' : 'Speichern'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

function RejectDialog({
  absence,
  name,
  onClose,
}: {
  readonly absence: AbsenceView
  readonly name: string
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const [answer, setAnswer] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  async function save(event: FormEvent) {
    event.preventDefault()

    try {
      await rejectRequest(absence.id, answer.trim())
      await queries.invalidateQueries({ queryKey: absencesKey })
      onClose()
    } catch (error) {
      setProblem(problemOf(error))
    }
  }

  return (
    <Dialog title="Antrag ablehnen" onClose={onClose} width={520}>
      <form className="flex flex-col gap-3" onSubmit={(event) => void save(event)}>
        <p className="m-0 text-[14px]">
          {`${name}, ${spanText(absence)}, ${dayCount(absence.leaveHalfDays ?? 0)} Arbeitstage.`}
        </p>
        <TextArea
          label="Antwort"
          rows={3}
          maxLength={500}
          value={answer}
          hint={`${name} liest sie unter „Zeiten“, „Urlaub“.`}
          onChange={(event) => {
            setAnswer(event.target.value)
          }}
        />
        <Problem>{problem}</Problem>
        <DialogActions>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" tone="primary" icon={X}>
            Ablehnen
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/** The days of leave of a year and what is carried over, with the rest of the year before to take over. */
function EntitlementDialog({
  personId,
  name,
  year: shown,
  onClose,
}: {
  readonly personId: string
  readonly name: string
  readonly year: number
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const [year, setYear] = useState(shown)
  const data = useQuery({
    queryKey: [...absencesKey, 'person', personId, year],
    queryFn: () => personYear(personId, year),
  })
  const [entitled, setEntitled] = useState<string | null>(null)
  const [carried, setCarried] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const leave = data.data?.leave
  const entitledText = entitled ?? (leave ? dayCount(leave.entitledHalfDays) : '')
  const carriedText = carried ?? (leave ? dayCount(leave.carriedHalfDays) : '')
  const rest = data.data?.restBefore ?? 0

  async function save(event: FormEvent) {
    event.preventDefault()

    const entitledHalfDays = halvesFrom(entitledText)
    const carriedHalfDays = halvesFrom(carriedText === '' ? '0' : carriedText)

    if (entitledHalfDays === null || carriedHalfDays === null) {
      setProblem('Ganze oder halbe Tage, etwa 30 oder 27,5.')

      return
    }

    try {
      await setEntitlement(personId, year, { entitledHalfDays, carriedHalfDays })
      await queries.invalidateQueries({ queryKey: absencesKey })
      onClose()
    } catch (error) {
      setProblem(problemOf(error))
    }
  }

  return (
    <Dialog title="Anspruch und Übertrag" onClose={onClose} width={600}>
      <form className="flex flex-col gap-3" onSubmit={(event) => void save(event)}>
        <p className="m-0 text-[14px]">{name}</p>
        <div className="w-[160px]">
          <SelectField
            label="Jahr"
            value={String(year)}
            options={[shown - 1, shown, shown + 1].map((which) => ({
              value: String(which),
              label: String(which),
            }))}
            onChange={(value) => {
              setYear(Number(value))
              setEntitled(null)
              setCarried(null)
            }}
          />
        </div>
        <div className="w-[160px]">
          <Field
            label="Anspruch"
            starred
            required
            inputMode="decimal"
            numeric
            unit="Tage"
            value={entitledText}
            hint="Ganze oder halbe Tage, nach der vereinbarten Arbeitszeit."
            onChange={(event) => {
              setEntitled(event.target.value)
            }}
          />
        </div>
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="w-[160px]">
            <Field
              label={`Übertrag aus ${String(year - 1)}`}
              inputMode="decimal"
              numeric
              unit="Tage"
              value={carriedText}
              onChange={(event) => {
                setCarried(event.target.value)
              }}
            />
          </div>
          <Button
            icon={Copy}
            onClick={() => {
              setCarried(dayCount(rest))
            }}
          >
            {`Rest übernehmen: ${dayCount(rest)} Tage`}
          </Button>
        </div>
        <p className="m-0 text-[13px] leading-[1.45] text-ink-muted">
          {`Der Rest aus ${String(year - 1)} ist heute ${dayCount(rest)} Tage. Ob und wann ein Übertrag verfällt, entscheidet der Betrieb, OpenGewerk lässt ihn nicht von selbst verfallen.`}
        </p>
        <Problem>{problem}</Problem>
        <DialogActions>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" tone="primary" icon={Check}>
            Speichern
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/**
 * The arbitration board is called for a course (#1294), after the board
 * "Schiedsstelle angerufen": the request no longer counts as granted by
 * itself, and turning it down or approving it stays open.
 */
function ArbitrationDialog({
  absence,
  name,
  onClose,
}: {
  readonly absence: AbsenceView
  readonly name: string
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function record() {
    setBusy(true)

    try {
      await recordArbitration(absence.id)
      await queries.invalidateQueries({ queryKey: absencesKey })
      onClose()
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
    }
  }

  return (
    <Confirm
      open
      title="Schiedsstelle angerufen"
      confirm="Eintragen"
      tone="primary"
      busy={busy}
      onCancel={onClose}
      onConfirm={() => void record()}
    >
      {`${name}, ${absenceKindLabel[absence.kind]} ${spanText(absence)}. Ist die Schiedsstelle angerufen, gilt der Antrag nicht von selbst als bewilligt${
        absence.terms?.answerBy
          ? `, wenn bis ${date(absence.terms.answerBy)} keine Antwort kommt`
          : ''
      } (${absence.terms?.source ?? ''}). OpenGewerk setzt die Frist aus; ablehnen und freigeben bleiben möglich. Das Änderungsprotokoll hält fest, wer es eingetragen hat.`}
      {problem ? <Problem>{problem}</Problem> : null}
    </Confirm>
  )
}

function RemoveDialog({
  absence,
  onClose,
}: {
  readonly absence: AbsenceView
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function remove() {
    setBusy(true)
    setProblem(null)

    try {
      await removeAbsence(absence.id)
      await queries.invalidateQueries({ queryKey: absencesKey })
      onClose()
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
    }
  }

  return (
    <Confirm
      open
      title={`${absenceKindLabel[absence.kind]} entfernen`}
      confirm="Entfernen"
      tone="danger"
      busy={busy}
      onCancel={onClose}
      onConfirm={() => void remove()}
    >
      {`${absenceKindLabel[absence.kind]}, ${spanText(absence)}. Das Änderungsprotokoll behält den Eintrag.`}
      {problem ? <Problem>{problem}</Problem> : null}
    </Confirm>
  )
}
