import {
  type FederalState,
  type IsoDate,
  type RecordState,
  ruleScopeNames,
} from '@opengewerk/domain'
import {
  inForce,
  monthsText,
  shippedStateLaw,
  type SiteBuildingKind,
  siteBuildingKindLabels,
  siteFederalState,
  type SmokeAlarmReadiness,
  type SmokeAlarmRooms,
  stateDutyLongestInterval,
  stateDutyOnceMore,
  type StateDutySuggestion,
  stateDutySuggestions,
  type StateLawInspector,
  stateLawInspectorLabels,
  stateLawSystemName,
} from '@opengewerk/domain/state-duty'
import {
  Button,
  Cell,
  Column,
  Confirm,
  Dialog,
  DialogActions,
  Field,
  IconButton,
  Panel,
  SelectField,
  Status,
  Table,
  useBand,
} from '@opengewerk/platform-web'
import { date, today } from '@opengewerk/platform-web/format'
import { FactList, useChanges } from '@opengewerk/platform-web/office'
import { readWhereLost } from '@opengewerk/platform-web/session'
import { maybeText, text, useRecord } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Pencil, Plus, Trash2 } from 'lucide-react'
import { type FormEvent, useId, useState } from 'react'

import { useMay } from '../../app/queries.js'
import {
  changeDuty,
  recordInspection,
  removeDuty,
  type SiteStateDutyEntry,
  stateDuties,
  takeOverDuty,
} from '../../session/state-duties.js'

/** How many suggestions the card shows before "weitere anzeigen", as the board draws it. */
const firstShown = 6

const dutiesKey = (siteId: string) => ['state-duties', siteId] as const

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

function intervalText(months: number | null): string {
  return months === null ? 'Ohne Frist' : monthsText(months)
}

/** The state and kind of a site, as its record holds them. */
export function siteLaw(site: RecordState) {
  const kind = maybeText(site, 'buildingKind')

  return {
    state: siteFederalState({
      federalState: maybeText(site, 'federalState'),
      postalCode: maybeText(site, 'postalCode'),
      country: maybeText(site, 'country') ?? 'DE',
    }),
    buildingKind: kind === null ? null : (kind as SiteBuildingKind),
  }
}

/** "Nordrhein-Westfalen · aus der Postleitzahl", or why there is none. */
export function stateFact(site: RecordState): string | null {
  const { state } = siteLaw(site)

  if (state === null) {
    return (maybeText(site, 'country') ?? 'DE') === 'DE'
      ? 'Offen, die Postleitzahl sagt es nicht'
      : null
  }

  return `${ruleScopeNames[state.state]}${state.fromPostalCode ? ' · aus der Postleitzahl' : ''}`
}

/**
 * The inspections the ordinance of the site's state asks for (#1293, after the
 * board of the site with the law of its state): what the office took over, with its next day,
 * and below it what the ordinance suggests for the kind of building, which
 * becomes a deadline only once the office takes it over. Whether an
 * installation is there and a threshold reached, the office decides; the
 * card never claims it.
 */
export function StateDutiesPanel({
  siteId,
  site,
  installations,
}: {
  readonly siteId: string
  readonly site: RecordState
  readonly installations: readonly RecordState[]
}) {
  const writes = useMay('site.write')
  const { state, buildingKind } = siteLaw(site)
  const duties = useQuery({
    queryKey: dutiesKey(siteId),
    queryFn: () => stateDuties(siteId),
    retry: false,
  })
  // Each opening is its own object, so that a dialog closes only the opening
  // that sent its request, even where the same duty is opened again.
  // A taking over keeps the state and the kind it was opened for, so that it
  // sends what it showed even when the site changes while it is open.
  const [taking, setTaking] = useState<{
    readonly suggestion: StateDutySuggestion
    readonly state: FederalState | null
    readonly buildingKind: SiteBuildingKind | null
    /** The duties of the kind the site has already, where a further installation gets one (#1304). */
    readonly beside?: readonly SiteStateDutyEntry[]
  } | null>(null)
  const [changing, setChanging] = useState<{ readonly duty: SiteStateDutyEntry } | null>(null)
  const [all, setAll] = useState(false)
  const heading = useId()
  // On a phone the duties taken over are cards, as the other tables are.
  const asCards = useBand() === 'S'

  const day = today() as IsoDate
  const taken = duties.data ?? []

  // Abroad the states ask nothing; a duty taken over before the address
  // changed still shows, with its deadline, until the office removes it.
  if ((maybeText(site, 'country') ?? 'DE') !== 'DE' && taken.length === 0 && !duties.isError) {
    return null
  }
  const suggestions =
    state === null
      ? []
      : stateDutySuggestions(shippedStateLaw.inspections, state.state, buildingKind, day, taken)
  const direct = suggestions.filter((suggestion) => !suggestion.conditional)
  const conditional = suggestions.filter((suggestion) => suggestion.conditional)
  const entries = [...new Map(suggestions.map((one) => [one.entry.key, one.entry])).values()]
  // Every entry of the state's package not yet checked by someone who practises the law.
  const unreviewed =
    state !== null &&
    inForce(shippedStateLaw.inspections, state.state, day).some((entry) => !entry.reviewed)
  const shownDirect = all ? direct : direct.slice(0, firstShown)
  const shownConditional = all
    ? conditional
    : conditional.slice(0, Math.max(0, firstShown - shownDirect.length))
  const hidden = direct.length + conditional.length - shownDirect.length - shownConditional.length
  const inspectors = [...new Set(direct.map((one) => one.system.inspector))]
  const directEntries = [...new Map(direct.map((one) => [one.entry.key, one.entry])).values()]
  const thresholds = [
    ...new Set(direct.flatMap((one) => (one.threshold === null ? [] : [one.threshold]))),
  ]
  const retention = [
    ...new Set(
      directEntries.flatMap((entry) =>
        entry.retentionYears === null ? [] : [entry.retentionYears],
      ),
    ),
  ]

  // Only once an empty list has come: a failure shows itself below, and
  // nothing shows while the list is on its way.
  if (state === null && taken.length === 0 && duties.isSuccess) {
    return (
      <Panel title="Prüfpflichten des Landes">
        <p className="m-0 text-[13px] leading-[1.45] text-ink-muted">
          Die Postleitzahl sagt nicht, in welchem Land das Objekt liegt. Wähle das Bundesland beim
          Objekt, dann zeigt OpenGewerk hier die Prüfungen, die seine Verordnung verlangt.
        </p>
      </Panel>
    )
  }

  if (taken.length === 0 && suggestions.length === 0 && !duties.isError) {
    return buildingKind === null && state !== null ? (
      <Panel title="Prüfpflichten des Landes">
        <p className="m-0 text-[13px] leading-[1.45] text-ink-muted">
          {`Ist das Objekt ein Sonderbau, nenne seine Gebäudeart beim Objekt. Dann zeigt OpenGewerk hier die Prüfungen, die die Verordnung von ${ruleScopeNames[state.state]} dafür verlangt.`}
        </p>
      </Panel>
    ) : null
  }

  /** The duties at this site of the same entry and kind of installation, this one among them. */
  const besides = (duty: SiteStateDutyEntry) =>
    taken.filter(
      (other) =>
        other.state === duty.state &&
        other.ruleKey === duty.ruleKey &&
        other.systemKind === duty.systemKind,
    )
  /** Its kind, and its installation where the site has more than one of the kind. */
  const dutyName = (duty: SiteStateDutyEntry) => {
    const kind = kindName(duty)

    return besides(duty).length > 1 && duty.installation !== null
      ? `${kind}, ${duty.installation}`
      : kind
  }
  /** Opens the dialog of a further installation, at the first duty of its kind and while one is left. */
  const further = (duty: SiteStateDutyEntry) => {
    const beside = besides(duty)
    const suggestion =
      state === null
        ? null
        : stateDutyOnceMore(shippedStateLaw.inspections, state.state, buildingKind, day, duty)

    if (
      suggestion === null ||
      beside[0] !== duty ||
      installationsLeft(installations, beside).length === 0
    ) {
      return null
    }

    return (
      <IconButton
        label={`${kindName(duty)} für eine weitere Anlage übernehmen`}
        onClick={() => {
          setTaking({ suggestion, state: state?.state ?? null, buildingKind, beside })
        }}
      >
        <Plus size={15} aria-hidden="true" />
      </IconButton>
    )
  }

  const row = (suggestion: StateDutySuggestion, index: number, last: boolean) => {
    const label = suggestionName(suggestion)
    const extra = [
      suggestion.conditional ? `Ist die Anlage bauordnungsrechtlich gefordert?` : null,
      inspectors.length > 1 || suggestion.conditional
        ? `Prüfen dürfen ${stateLawInspectorLabels[suggestion.system.inspector]}`
        : null,
      suggestion.system.recurringBySkilledPerson === true
        ? 'Die wiederkehrende Prüfung dürfen auch Sachkundige machen'
        : null,
      // The line under the card sums up the direct ones; one asked under the
      // rule for every building says it here, for whoever may only read.
      // and so does a direct one where the direct ones keep them differently long.
      (suggestion.conditional || retention.length > 1) && suggestion.entry.retentionYears !== null
        ? `Berichte ${yearsText(suggestion.entry.retentionYears)} aufbewahren`
        : null,
      suggestion.system.note ?? null,
    ].filter((part): part is string => part !== null)

    return (
      <li
        key={`${suggestion.entry.key}:${suggestion.system.kind}:${String(index)}`}
        className={`flex items-center gap-[10px] px-[14px] py-[7px] ${last ? '' : 'border-b border-row'}`}
      >
        <div className="flex min-w-0 grow flex-col gap-px">
          <span className="text-[13px]">{label}</span>
          {/* On a phone the interval goes under the name, which then has the width. */}
          {asCards ? (
            <span className="numeric text-[12px] text-ink-muted">
              {intervalText(suggestion.system.intervalMonths)}
            </span>
          ) : null}
          {extra.map((part) => (
            <span key={part} className="text-[12px] text-ink-faint">
              {part}
            </span>
          ))}
        </div>
        {asCards ? null : (
          <span className="numeric w-[64px] shrink-0 text-[13px] text-ink-muted">
            {intervalText(suggestion.system.intervalMonths)}
          </span>
        )}
        {writes ? (
          <Button
            size="small"
            icon={Plus}
            onClick={() => {
              setTaking({ suggestion, state: state?.state ?? null, buildingKind })
            }}
          >
            Übernehmen
          </Button>
        ) : null}
      </li>
    )
  }

  const intro = [
    state === null ? null : ruleScopeNames[state.state],
    buildingKind === null ? null : siteBuildingKindLabels[buildingKind],
    // Two entries can come from the same place, the risers of Bavaria do.
    ...new Set(entries.map((entry) => entry.source)),
  ].filter((part): part is string => part !== null)

  return (
    <section
      aria-labelledby={heading}
      className="flex flex-col overflow-hidden rounded-[5px] border border-line bg-surface"
    >
      <div className="flex items-center gap-[10px] border-b border-line px-[14px] py-[11px]">
        <h2
          id={heading}
          className="m-0 text-[12px] font-semibold uppercase tracking-[0.8px] text-ink-faint"
        >
          Prüfpflichten des Landes
        </h2>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-[14px] py-[11px]">
        <span className="text-[13px] text-ink-muted">{intro.join(' · ')}</span>
        <div className="grow" />
        {unreviewed ? <Status tone="waiting">Eine Frage ist noch offen</Status> : null}
      </div>

      {duties.isError ? (
        <p className="m-0 px-[14px] pt-[10px] text-[13px] text-ink-muted">
          {`Die übernommenen Prüfpflichten lassen sich gerade nicht laden. ${problemOf(duties.error)}`}
        </p>
      ) : null}

      {taken.length > 0 && asCards ? (
        <ul
          className="m-0 list-none border-b border-line p-0"
          aria-label="Übernommene Prüfpflichten des Landes"
        >
          {taken.map((duty) => (
            <li
              key={duty.id}
              className="flex items-center gap-[10px] border-b border-row px-[14px] py-[9px] last:border-b-0"
            >
              <div className="flex min-w-0 grow flex-col gap-px">
                <span className="font-medium">{kindName(duty)}</span>
                {duty.installation === null ? null : (
                  <span className="text-[12px] text-ink-faint">{duty.installation}</span>
                )}
                <span className="numeric text-[13px] text-ink-muted">
                  {`${monthsText(duty.intervalMonths)} · zuletzt ${
                    duty.lastInspectedOn === null ? 'nicht bekannt' : date(duty.lastInspectedOn)
                  } · nächste ${date(duty.dueOn)}`}
                </span>
              </div>
              {writes ? (
                <div className="flex gap-0.5">
                  {further(duty)}
                  <IconButton
                    label={`${dutyName(duty)} bearbeiten`}
                    onClick={() => {
                      setChanging({ duty })
                    }}
                  >
                    <Pencil size={15} aria-hidden="true" />
                  </IconButton>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {taken.length > 0 && !asCards ? (
        <div className="px-[14px] pt-[10px]">
          <Table caption="Übernommene Prüfpflichten des Landes">
            <thead>
              <tr>
                <Column>Übernommen</Column>
                <Column className="w-[80px]">Frist</Column>
                <Column className="w-[110px]">Letzte Prüfung</Column>
                <Column className="w-[96px] text-right">Nächste</Column>
                {writes ? <Column className="w-[84px]">{''}</Column> : null}
              </tr>
            </thead>
            <tbody>
              {taken.map((duty) => (
                <tr key={duty.id}>
                  <Cell>
                    <div className="flex flex-col gap-px">
                      <span className="font-medium">{kindName(duty)}</span>
                      {duty.installation === null ? null : (
                        <span className="text-[12px] text-ink-faint">{duty.installation}</span>
                      )}
                    </div>
                  </Cell>
                  <Cell>{monthsText(duty.intervalMonths)}</Cell>
                  <Cell className="numeric">
                    {duty.lastInspectedOn === null ? 'Nicht bekannt' : date(duty.lastInspectedOn)}
                  </Cell>
                  <Cell className="numeric text-right">{date(duty.dueOn)}</Cell>
                  {writes ? (
                    <Cell>
                      <div className="flex justify-end gap-0.5">
                        {further(duty)}
                        <IconButton
                          label={`${dutyName(duty)} bearbeiten`}
                          onClick={() => {
                            setChanging({ duty })
                          }}
                        >
                          <Pencil size={15} aria-hidden="true" />
                        </IconButton>
                      </div>
                    </Cell>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : null}

      {direct.length > 0 ? (
        <div className="flex flex-col gap-[3px] px-[14px] pt-3 pb-[6px]">
          <span className="text-[13px] font-semibold">
            Verlangt die Verordnung, wenn die Anlage vorhanden ist
          </span>
          <span className="text-[13px] text-ink-faint">
            {inspectors.length === 1 && inspectors[0] !== undefined
              ? `Prüfen dürfen ${stateLawInspectorLabels[inspectors[0]]}. Ob eine Anlage vorhanden ist, entscheidest du.`
              : 'Ob eine Anlage vorhanden ist, entscheidest du.'}
          </span>
          {thresholds.length > 0 ? (
            <span className="text-[13px] text-ink-faint">
              {`Die Verordnung sagt dazu: ${thresholds.join('; ')}. Ob das auf das Objekt zutrifft, entscheidest du.`}
            </span>
          ) : null}
        </div>
      ) : null}
      {shownDirect.length > 0 ? (
        <ul className="m-0 list-none p-0">
          {shownDirect.map((suggestion, index) =>
            row(suggestion, index, index === shownDirect.length - 1),
          )}
        </ul>
      ) : null}

      {shownConditional.length > 0 ? (
        <>
          <div className="flex flex-col gap-[3px] px-[14px] pt-3 pb-[6px]">
            <span className="text-[13px] font-semibold">
              Nur, wenn das Bauordnungsrecht die Anlage fordert
            </span>
            <span className="text-[13px] text-ink-faint">
              Die Verordnung gilt hier für jedes Gebäude, aber nur für Anlagen, die das
              Bauordnungsrecht verlangt. Ob das so ist, entscheidest du.
            </span>
          </div>
          <ul className="m-0 list-none p-0">
            {shownConditional.map((suggestion, index) =>
              row(suggestion, index, index === shownConditional.length - 1),
            )}
          </ul>
        </>
      ) : null}

      {hidden > 0 ? (
        <div className="border-t border-row px-[14px] py-2">
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent p-0 text-[13px] text-copper-text underline underline-offset-2"
            onClick={() => {
              setAll(true)
            }}
          >
            {`${String(hidden)} weitere Anlagen der Verordnung anzeigen`}
          </button>
        </div>
      ) : null}

      <div className="border-t border-line px-[14px] py-[9px] text-[13px] text-ink-muted">
        {`${
          retention.length === 1 && retention[0] !== undefined
            ? `Die Berichte der wiederkehrenden Prüfungen bewahrt der Betreiber ${yearsText(retention[0])} auf. `
            : ''
        }Eine übernommene Prüfung wird zur Frist und erinnert wie jede andere.`}
      </div>

      {/* A dialog closes only itself: an answer that comes late leaves the next one open. */}
      {taking !== null ? (
        <TakeOverDialog
          siteId={siteId}
          state={taking.state}
          buildingKind={taking.buildingKind}
          suggestion={taking.suggestion}
          installations={installations}
          beside={taking.beside ?? []}
          onClose={() => {
            const open = taking
            setTaking((now) => (now === open ? null : now))
          }}
        />
      ) : null}
      {changing !== null ? (
        <ChangeDialog
          siteId={siteId}
          duty={changing.duty}
          installations={installations}
          onClose={() => {
            const open = changing
            setChanging((now) => (now === open ? null : now))
          }}
        />
      ) : null}
    </section>
  )
}

const yearWords: Readonly<Record<number, string>> = {
  1: 'ein Jahr',
  2: 'zwei Jahre',
  3: 'drei Jahre',
  4: 'vier Jahre',
  5: 'fünf Jahre',
  6: 'sechs Jahre',
  10: 'zehn Jahre',
}

function yearsText(years: number): string {
  return yearWords[years] ?? `${String(years)} Jahre`
}

/** How long the reports are kept, as the ordinance says, or that it says nothing. */
function retentionText(years: number | null): string {
  return years === null ? 'Nennt die Verordnung nicht' : `Berichte ${yearsText(years)}`
}

/** Who may inspect, and that skilled persons may do the recurring inspection where they may. */
function inspectorText(inspector: StateLawInspector, skilled: boolean): string {
  const who = stateLawInspectorLabels[inspector]

  return skilled && inspector !== 'skilled_person' ? `${who}; wiederkehrend auch Sachkundige` : who
}

/** What the installation of a duty taken over is called. */
function kindName(duty: SiteStateDutyEntry) {
  return stateLawSystemName(shippedStateLaw.inspections, duty.state, duty.ruleKey, duty.systemKind)
}

/** What the installation of a suggestion is called. */
function suggestionName({ entry, system }: StateDutySuggestion) {
  return stateLawSystemName(shippedStateLaw.inspections, entry.state, entry.key, system.kind)
}

/** What the ordinance adds about the installation or its inspector (#1308), if anything. */
function noteFact(note: string | null) {
  return note === null ? [] : [{ label: 'Hinweis', value: note }]
}

function installationOptions(installations: readonly RecordState[]) {
  return [
    { value: '', label: 'Keine bestimmte Anlage' },
    ...installations.map((installation) => ({
      value: String(installation['id']),
      label: text(installation, 'designation'),
    })),
  ]
}

/** The installations of a site none of these duties hangs on yet (#1304). */
function installationsLeft(
  installations: readonly RecordState[],
  duties: readonly SiteStateDutyEntry[],
): readonly RecordState[] {
  const covered = new Set(duties.map((duty) => duty.installationId as string | null))

  return installations.filter((installation) => !covered.has(String(installation['id'])))
}

/** "Schon übernommen für Lüftung Verkaufsraum.", or without an installation. */
function besideText(duties: readonly SiteStateDutyEntry[]): string {
  const named = duties.flatMap((duty) => (duty.installation === null ? [] : [duty.installation]))

  return named.length === 0
    ? 'Schon übernommen ohne bestimmte Anlage.'
    : `Schon übernommen für ${new Intl.ListFormat('de').format(named)}.`
}

/** Months as typed, or null where nothing or no whole number is. */
function typedMonths(typed: string): number | null {
  return /^\d{1,3}$/.test(typed.trim()) ? Number(typed.trim()) : null
}

function nextText(last: string, months: number | null): string {
  if (months === null) {
    return ''
  }

  if (last === '') {
    return 'Sofort'
  }

  const [year, month, day] = last.split('-').map(Number)

  if (year === undefined || month === undefined || day === undefined) {
    return ''
  }

  const counted = year * 12 + (month - 1) + months
  const targetYear = Math.floor(counted / 12)
  const targetMonth = counted - targetYear * 12
  // Set through setUTCFullYear: Date.UTC reads the years 0 to 99 as 1900 to 1999.
  const at = (inMonth: number, dayOfMonth: number) => {
    const moment = new Date(0)
    moment.setUTCFullYear(targetYear, inMonth, dayOfMonth)
    return moment
  }
  const lastDay = at(targetMonth + 1, 0).getUTCDate()

  return date(at(targetMonth, Math.min(day, lastDay)).toISOString().slice(0, 10))
}

/**
 * Taking a suggestion over (after the two boards of taking a duty over, with
 * and without an interval): the interval, who may inspect and the source as the
 * ordinance says them, optionally an installation of the site, and the day of
 * the last inspection, from which the next follows; without one it is due at
 * once. Where the ordinance names no interval, the office sets it. With
 * `beside`, the duties of the kind the site has already, it is for a further
 * installation, which then has to be named (#1304).
 */
function TakeOverDialog({
  siteId,
  state,
  buildingKind,
  suggestion,
  installations,
  beside,
  onClose,
}: {
  readonly siteId: string
  readonly state: FederalState | null
  readonly buildingKind: SiteBuildingKind | null
  readonly suggestion: StateDutySuggestion
  readonly installations: readonly RecordState[]
  readonly beside: readonly SiteStateDutyEntry[]
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const own = suggestion.system.intervalMonths === null
  const further = beside.length > 0
  const [installation, setInstallation] = useState('')
  const [last, setLast] = useState('')
  // For a further installation, the interval the office set for the one before.
  const [months, setMonths] = useState(own && beside[0] ? String(beside[0].intervalMonths) : '')
  const [problem, setProblem] = useState<string | null>(null)
  // While a request runs, nothing else is sent; a failure frees it again.
  const [busy, setBusy] = useState(false)
  const interval = own ? typedMonths(months) : suggestion.system.intervalMonths
  const label = suggestionName(suggestion)

  async function save(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    setBusy(true)

    try {
      await takeOverDuty(siteId, {
        ruleKey: suggestion.entry.key,
        systemKind: suggestion.system.kind,
        // What this dialog shows; the server refuses it once the site says otherwise.
        state: state ?? suggestion.entry.state,
        ruleValidFrom: suggestion.entry.validFrom,
        buildingKind: suggestion.conditional || buildingKind === null ? 'any' : buildingKind,
        systemNote: suggestion.system.note ?? null,
        installationId: installation === '' ? null : installation,
        lastInspectedOn: last === '' ? null : (last as IsoDate),
        intervalMonths: own ? interval : null,
        ...(further ? { further: true } : {}),
      })
      await queries.invalidateQueries({ queryKey: dutiesKey(siteId) })
      onClose()
    } catch (error) {
      setBusy(false)
      setProblem(problemOf(error))
    }
  }

  return (
    <Dialog
      title={`${further ? 'Für eine weitere Anlage übernehmen' : 'Prüfpflicht übernehmen'}: ${label}`}
      onClose={onClose}
      width={600}
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => void save(event)}>
        <FactList
          keyWidth={110}
          facts={[
            {
              label: 'Frist',
              value: own
                ? 'Nennt die Verordnung nicht'
                : intervalText(suggestion.system.intervalMonths),
            },
            {
              label: 'Prüfen dürfen',
              value: inspectorText(
                suggestion.system.inspector,
                suggestion.system.recurringBySkilledPerson === true,
              ),
            },
            ...noteFact(suggestion.system.note ?? null),
            { label: 'Aufbewahrung', value: retentionText(suggestion.entry.retentionYears) },
            { label: 'Fundstelle', value: suggestion.entry.source },
          ]}
        />
        {suggestion.conditional ? (
          <p className="m-0 text-[13px] leading-[1.45] text-ink-muted">
            Die Verordnung verlangt die Prüfung nur, wenn das Bauordnungsrecht die Anlage fordert.
            Übernimm sie, wenn das hier so ist.
          </p>
        ) : null}
        <SelectField
          label="Anlage"
          starred={further}
          value={installation}
          options={
            further
              ? [
                  { value: '', label: 'Bitte wählen' },
                  ...installationOptions(installationsLeft(installations, beside)).slice(1),
                ]
              : installationOptions(installations)
          }
          hint={
            further
              ? `${besideText(beside)} Jede Anlage hat ihre eigene letzte Prüfung.`
              : 'Wahlweise eine Anlage des Objekts, an der die Prüfung hängt.'
          }
          onChange={setInstallation}
        />
        <div className="flex flex-wrap gap-3">
          {own ? (
            <div className="w-[120px]">
              <Field
                label="Frist"
                starred
                required
                numeric
                inputMode="numeric"
                unit="Monate"
                value={months}
                hint="Die Verordnung verlangt die wiederkehrende Prüfung ohne Frist; du legst sie fest."
                onChange={(event) => {
                  setMonths(event.target.value)
                }}
              />
            </div>
          ) : null}
          <div className="w-[170px]">
            <Field
              label="Letzte Prüfung"
              type="date"
              max={today()}
              value={last}
              hint="Ohne Datum ist die Prüfung sofort fällig."
              onChange={(event) => {
                setLast(event.target.value)
              }}
            />
          </div>
          <div className="w-[170px]">
            <Field
              label="Nächste Prüfung"
              readOnly
              value={nextText(last, interval)}
              hint="Letzte Prüfung und Frist."
            />
          </div>
        </div>
        <Problem>{problem}</Problem>
        <DialogActions>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            type="submit"
            tone="primary"
            icon={Check}
            disabled={
              busy ||
              (further && installation === '') ||
              (own && (interval === null || interval < 1 || interval > stateDutyLongestInterval))
            }
          >
            Übernehmen
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/**
 * A duty taken over, changed: the day of the last inspection, which moves the
 * deadline, the installation it hangs on, and the interval where the office
 * set it. Removing it lets its deadline drop.
 */
function ChangeDialog({
  siteId,
  duty,
  installations,
  onClose,
}: {
  readonly siteId: string
  readonly duty: SiteStateDutyEntry
  readonly installations: readonly RecordState[]
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  // Only what changed in this dialog goes out, so that it writes nothing back that
  // somebody else changed since it opened.
  const changes = useChanges<Parameters<typeof changeDuty>[2]>(duty)
  const [installation, setInstallation] = useState(duty.installationId ?? '')
  const [last, setLast] = useState<string>(duty.lastInspectedOn ?? '')
  const [months, setMonths] = useState(String(duty.intervalMonths))
  const [problem, setProblem] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  // While a change or the removal runs, neither is sent again; a failure frees it.
  const [busy, setBusy] = useState(false)
  const interval = duty.intervalFromOrdinance ? duty.intervalMonths : typedMonths(months)
  const label = kindName(duty)
  const options = installationOptions(installations)
  const known = options.some((option) => option.value === installation)

  async function save(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    setBusy(true)

    const changed = changes.of({
      installationId: installation === '' ? null : installation,
      lastInspectedOn: last === '' ? null : (last as IsoDate),
      ...(duty.intervalFromOrdinance ? {} : { intervalMonths: interval }),
    })

    try {
      if (changed !== null) {
        await changeDuty(siteId, duty.id, changed)
      }

      await queries.invalidateQueries({ queryKey: dutiesKey(siteId) })
      onClose()
    } catch (error) {
      changes.failed(error, changed)
      setBusy(false)
      setProblem(problemOf(error))
      void readWhereLost(queries, error, dutiesKey(siteId))
    }
  }

  async function remove() {
    if (busy) {
      return
    }

    setBusy(true)

    try {
      await removeDuty(siteId, duty.id)
      await queries.invalidateQueries({ queryKey: dutiesKey(siteId) })
      onClose()
    } catch (error) {
      setBusy(false)
      setRemoving(false)
      setProblem(problemOf(error))
      void readWhereLost(queries, error, dutiesKey(siteId))
    }
  }

  return (
    <Dialog title={`Prüfpflicht bearbeiten: ${label}`} onClose={onClose} width={600}>
      <form className="flex flex-col gap-3" onSubmit={(event) => void save(event)}>
        <FactList
          keyWidth={110}
          facts={[
            {
              label: 'Frist',
              value: duty.intervalFromOrdinance
                ? monthsText(duty.intervalMonths)
                : 'Nennt die Verordnung nicht',
            },
            {
              label: 'Prüfen dürfen',
              value: inspectorText(duty.inspector, duty.recurringBySkilledPerson),
            },
            // As it was taken over, not as the package says it today.
            ...noteFact(duty.systemNote ?? null),
            { label: 'Aufbewahrung', value: retentionText(duty.retentionYears) },
            { label: 'Fundstelle', value: duty.source },
            { label: 'Übernommen am', value: date(duty.takenOverOn) },
          ]}
        />
        <SelectField
          label="Anlage"
          value={installation}
          options={
            known
              ? options
              : [
                  ...options,
                  { value: installation, label: duty.installation ?? 'Entfernte Anlage' },
                ]
          }
          onChange={setInstallation}
        />
        <div className="flex flex-wrap gap-3">
          {duty.intervalFromOrdinance ? null : (
            <div className="w-[120px]">
              <Field
                label="Frist"
                starred
                required
                numeric
                inputMode="numeric"
                unit="Monate"
                value={months}
                onChange={(event) => {
                  setMonths(event.target.value)
                }}
              />
            </div>
          )}
          <div className="w-[170px]">
            <Field
              label="Letzte Prüfung"
              type="date"
              max={today()}
              value={last}
              hint="Ohne Datum ist die Prüfung sofort fällig."
              onChange={(event) => {
                setLast(event.target.value)
              }}
            />
          </div>
          <div className="w-[170px]">
            <Field label="Nächste Prüfung" readOnly value={nextText(last, interval)} />
          </div>
        </div>
        <Problem>{problem}</Problem>
        <DialogActions>
          <Button
            icon={Trash2}
            disabled={busy}
            onClick={() => {
              setRemoving(true)
            }}
          >
            Entfernen
          </Button>
          <div className="grow" />
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            type="submit"
            tone="primary"
            icon={Check}
            disabled={
              busy || interval === null || interval < 1 || interval > stateDutyLongestInterval
            }
          >
            Speichern
          </Button>
        </DialogActions>
      </form>
      <Confirm
        open={removing}
        title="Prüfpflicht entfernen?"
        confirm="Entfernen"
        tone="danger"
        onConfirm={() => void remove()}
        onCancel={() => {
          setRemoving(false)
        }}
      >
        {`Die Frist zu ${label} entfällt. Im Verlauf des Objekts bleibt die Änderung stehen.`}
      </Confirm>
    </Dialog>
  )
}

/**
 * The day of an inspection just made, asked for where the list of deadlines
 * says "Erledigt" for the others (#1307, after the board "Fristen: Prüfung
 * nach Landesrecht eintragen"): it becomes the last inspection of the duty,
 * and the deadline moves to the next one.
 */
export function RecordInspectionDialog({
  siteId,
  dutyId,
  onDone,
  onClose,
}: {
  readonly siteId: string
  readonly dutyId: string
  readonly onDone: () => void
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const site = useRecord('sites', siteId)
  const customer = useRecord('customers', site ? String(site['customerId']) : undefined)
  const duties = useQuery({
    queryKey: dutiesKey(siteId),
    queryFn: () => stateDuties(siteId),
    retry: false,
    // The day that is due has to be the one of now, not of an earlier visit,
    // and then the one shown: a day somebody else recorded meanwhile would
    // pass for the one this inspection is for.
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const [on, setOn] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Not what an earlier visit left behind where the duties did not arrive this time.
  const fetched =
    duties.isFetchedAfterMount && duties.isSuccess
      ? duties.data.find((one) => String(one.id) === dutyId)
      : undefined
  const [opened, setOpened] = useState(fetched)

  // The duty as the form first showed it, whoever else reads it again.
  if (opened === undefined && fetched !== undefined) {
    setOpened(fetched)
  }

  const duty = opened ?? fetched
  const missing =
    duties.isFetchedAfterMount && !duties.isError && duty === undefined
      ? 'Diese Prüfpflicht gibt es am Objekt nicht mehr.'
      : null

  async function save(event: FormEvent) {
    event.preventDefault()

    if (busy || duty === undefined || on === '') {
      return
    }

    setBusy(true)

    try {
      await recordInspection(siteId, dutyId, { inspectedOn: on as IsoDate, dueOn: duty.dueOn })
      // Not waited for: it is recorded, and the dialog cannot be left until it closes itself.
      void queries.invalidateQueries({ queryKey: dutiesKey(siteId) })
      onDone()
      onClose()
    } catch (error) {
      setBusy(false)
      setProblem(problemOf(error))
      // It may have come through, and the list behind the dialog then says so.
      void readWhereLost(queries, error, dutiesKey(siteId), ['deadlines'])
    }
  }

  return (
    <Dialog
      title={duty === undefined ? 'Prüfung eintragen' : `Prüfung eintragen: ${kindName(duty)}`}
      // Left before its answer, a refusal would be said nowhere, and another change of the
      // same deadline could go out meanwhile (#1522).
      onClose={busy ? stay : onClose}
      width={600}
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => void save(event)}>
        {duty === undefined ? null : (
          <FactList
            keyWidth={110}
            facts={[
              {
                label: 'Objekt',
                value: [
                  site ? text(site, 'designation') : null,
                  customer ? text(customer, 'name') : null,
                ]
                  .filter((part) => part !== null)
                  .join(' · '),
              },
              ...(duty.installation === null
                ? []
                : [{ label: 'Anlage', value: duty.installation }]),
              { label: 'Frist', value: monthsText(duty.intervalMonths) },
              // Somebody else may have recorded the same one already.
              {
                label: 'Letzte Prüfung',
                value: duty.lastInspectedOn === null ? 'nicht bekannt' : date(duty.lastInspectedOn),
              },
              {
                label: 'Prüfen dürfen',
                value: inspectorText(duty.inspector, duty.recurringBySkilledPerson),
              },
              ...noteFact(duty.systemNote ?? null),
            ]}
          />
        )}
        <div className="flex flex-wrap gap-3">
          <div className="w-[170px]">
            <Field
              label="Geprüft am"
              starred
              required
              type="date"
              max={today()}
              value={on}
              hint="Wird die letzte Prüfung am Objekt."
              onChange={(event) => {
                setOn(event.target.value)
              }}
            />
          </div>
          <div className="w-[170px]">
            <Field
              label="Nächste Prüfung"
              readOnly
              value={on === '' || duty === undefined ? '' : nextText(on, duty.intervalMonths)}
              hint="Bis dahin ruht die Frist."
            />
          </div>
        </div>
        <Problem>{problem ?? (duties.isError ? problemOf(duties.error) : missing)}</Problem>
        <DialogActions>
          <Button disabled={busy} onClick={onClose}>
            Abbrechen
          </Button>
          <Button
            type="submit"
            tone="primary"
            icon={Check}
            disabled={busy || duty === undefined || on === ''}
          >
            Eintragen
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/** What leaving a dialog does while it is sending: nothing. */
function stay(): void {}

function lowerFirst(words: string): string {
  return words.charAt(0).toLowerCase() + words.slice(1)
}

const roomWords: Readonly<Record<SmokeAlarmRooms, string>> = {
  dwelling_sleeping:
    'In Wohnungen Schlafräume, Kinderzimmer und Flure, über die Rettungswege von Aufenthaltsräumen führen',
  dwelling_all_but_kitchen:
    'In Wohnungen alle Aufenthaltsräume außer der Küche und die Flure, über die Rettungswege von ihnen führen',
  sleeping_anywhere:
    'Räume, in denen bestimmungsgemäß Personen schlafen, und die Rettungswege von ihnen, in jedem Gebäude',
}

const readinessWords: Readonly<Record<SmokeAlarmReadiness, string>> = {
  occupant: 'Wer die Räume unmittelbar besitzt, meist wer dort wohnt',
  occupant_unless_owner: 'Wer die Wohnung bewohnt, es sei denn, der Eigentümer übernimmt es',
  operator_unless_owner:
    'Wer die Nutzungseinheit betreibt, es sei denn, der Eigentümer übernimmt es',
  unregulated: 'Regelt das Gesetz nicht',
}

/**
 * The smoke alarms the building code of the site's state asks for (#1293):
 * which rooms, whether rooms outside dwellings too, and who keeps them
 * working, with the paragraph it comes from.
 */
export function SmokeAlarmsPanel({ site }: { readonly site: RecordState }) {
  const { state } = siteLaw(site)

  if (state === null) {
    return null
  }

  const [rule] = inForce(shippedStateLaw.smokeAlarms, state.state, today() as IsoDate)

  if (rule === undefined) {
    return null
  }

  return (
    <Panel title={`Rauchwarnmelder in ${ruleScopeNames[state.state]}`}>
      <FactList
        keyWidth={90}
        facts={[
          { label: 'Räume', value: roomWords[rule.rooms] },
          {
            label: 'Außerhalb',
            value:
              rule.rooms === 'sleeping_anywhere' || rule.beyondDwellings
                ? (rule.beyondWhere ??
                  'Auch Räume außerhalb von Wohnungen, in denen Personen schlafen')
                : 'Keine Pflicht außerhalb von Wohnungen',
          },
          {
            label: 'Betrieb',
            value:
              rule.readinessBeyondDwellings !== null &&
              rule.readinessBeyondDwellings !== rule.readiness
                ? `${readinessWords[rule.readiness]}; außerhalb von Wohnungen: ${lowerFirst(readinessWords[rule.readinessBeyondDwellings])}`
                : readinessWords[rule.readiness],
          },
          ...(rule.retrofitUntil === null
            ? []
            : [{ label: 'Nachrüsten', value: `bis ${date(rule.retrofitUntil)}` }]),
          { label: 'Fundstelle', value: rule.source },
        ]}
      />
    </Panel>
  )
}
