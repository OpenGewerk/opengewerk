import {
  type IsoDate,
  isVatReturnRhythm,
  type RuleSet,
  shippedRules,
  type TenantParameterKey,
  vatReturnRhythmLabels,
  vatReturnRhythms,
  vatPeriodDays,
  vatPeriodsOf,
} from '@opengewerk/domain'
import { Button, Field, Panel, SelectField, TextArea } from '@opengewerk/platform-web'
import { centsAsInput, date, euros, parseEuros, today } from '@opengewerk/platform-web/format'
import {
  AsRead,
  missing,
  Saved,
  SettingsPage,
  SettingsState,
  SettingsText,
} from '@opengewerk/platform-web/office'
import { readAnew } from '@opengewerk/platform-web/session'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'

import { useMay } from '../../app/queries.js'
import { useToday } from '../../app/today.js'
import {
  keptAllTheSame,
  latestPeriod,
  overSeen,
  parameterHistory,
  type ParameterPeriod,
  readWhereChanged,
  type SeenSetting,
  setParameter,
  setParametersTogether,
} from '../../session/parameters.js'
import {
  proposedPrepayment,
  type VatReturnsOfYear,
  vatReturnsKey,
  vatReturnsOf,
} from '../../session/vat-returns.js'

/** The claim of section 27 (38) number 2 UStG, the transition of 2027. */
const transitionKey = 'e_invoice.transition_claimed'

/**
 * A transition the business has to claim for itself: the period of the work it
 * covers and the limit of the turnover of the year before.
 */
export interface ClaimableTransition {
  readonly from: IsoDate
  readonly until: IsoDate
  readonly limitCents: number
  readonly source: string
}

/**
 * The transitions that hang on a turnover the business states, out of the rule
 * package and not out of this file. The year, the limit and the paragraph on
 * the screen are the ones the engine judges by; should the law move the date,
 * a new record moves the screen with it.
 */
export function claimableTransitions(rules: RuleSet): readonly ClaimableTransition[] {
  return rules
    .all()
    .filter((record) => record.key === 'e_invoice.transition_turnover_limit')
    .flatMap((record) =>
      record.validUntil === null
        ? []
        : [
            {
              from: record.validFrom,
              until: record.validUntil,
              limitCents: record.value,
              source: record.source,
            },
          ],
    )
}

/** A limit of the law as it stands on a day, with the paragraph it comes from. */
export interface Limit {
  readonly cents: number
  readonly source: string
}

/** A limit out of the rule packages on a day, or nothing if none was in force. */
export function limitOn(rules: RuleSet, key: string, on: IsoDate): Limit | null {
  const record = rules.at(key, on)

  return record ? { cents: record.value, source: record.source } : null
}

/**
 * The first day an invoice has to say that the business calculates its tax on
 * the amounts received, out of the rule package `invoice`. The screen names
 * the day the engine goes by, not one written into this file.
 */
export function cashAccountingStatementFrom(rules: RuleSet): IsoDate | null {
  const starts = rules
    .all()
    .filter((record) => record.key === 'invoice.cash_accounting_statement' && record.value === 1)
    .map((record) => record.validFrom)
    .sort()

  return starts[0] ?? null
}

/** "800.000 Euro". A limit in the law is a round figure, so the cents stay out. */
function wholeEuros(cents: number): string {
  return `${new Intl.NumberFormat('de-DE').format(Math.trunc(cents / 100))} Euro`
}

/** One day on, on the ISO scale and without a time zone in sight. */
function dayAfter(on: IsoDate): IsoDate {
  const at = new Date(`${on}T00:00:00Z`)
  at.setUTCDate(at.getUTCDate() + 1)

  return at.toISOString().slice(0, 10) as IsoDate
}

/** The first day of the year a day falls in. */
function yearStart(on: IsoDate): IsoDate {
  return `${on.slice(0, 4)}-01-01` as IsoDate
}

/**
 * The day a form proposes for what goes by the calendar year: the beginning of
 * this one, or of the next where the last period began in it already.
 */
export function proposedYear(
  periods: readonly Pick<ParameterPeriod, 'validFrom'>[],
  now: IsoDate,
): IsoDate {
  const earliest = proposedFrom(periods, yearStart(now))

  return earliest === yearStart(earliest)
    ? earliest
    : (`${String(Number(earliest.slice(0, 4)) + 1)}-01-01` as IsoDate)
}

/** The day the newest period of a setting began, or nothing if it was never set. */
function latestStart(periods: readonly Pick<ParameterPeriod, 'validFrom'>[]): IsoDate | null {
  return periods.reduce<IsoDate | null>(
    (last, period) => (last === null || period.validFrom > last ? period.validFrom : last),
    null,
  )
}

/**
 * The earliest day a new period may begin: the day after the newest one did.
 * The server refuses anything earlier, because a period slipped in behind
 * another one would rewrite how the documents of those days were judged.
 */
export function earliestFrom(
  periods: readonly Pick<ParameterPeriod, 'validFrom'>[],
): IsoDate | null {
  const latest = latestStart(periods)

  return latest === null ? null : dayAfter(latest)
}

/**
 * The day a form proposes for a new period: the one wanted, or the first the
 * server takes if the wanted one lies too early.
 */
export function proposedFrom(
  periods: readonly Pick<ParameterPeriod, 'validFrom'>[],
  wanted: IsoDate,
): IsoDate {
  const earliest = earliestFrom(periods)

  return earliest === null || wanted >= earliest ? wanted : earliest
}

/**
 * The day a new period of the transition statement begins.
 *
 * The first one begins with the transition, even when it is stated later: the
 * turnover of the year before is a fact for the whole year, and an invoice for
 * work of January that is still a draft in March should be judged by it. A
 * later one begins today, or with the transition if that is still ahead, and
 * never on or before the start of the last period.
 */
export function nextStart(
  periods: readonly Pick<ParameterPeriod, 'validFrom'>[],
  transition: Pick<ClaimableTransition, 'from'>,
  now: IsoDate,
): IsoDate {
  if (latestStart(periods) === null) {
    return transition.from
  }

  return proposedFrom(periods, now > transition.from ? now : transition.from)
}

/** The period that applied on a day, if any. */
function periodOn<Period extends Pick<ParameterPeriod, 'validFrom' | 'validUntil'>>(
  periods: readonly Period[],
  on: IsoDate,
): Period | null {
  return (
    periods.find(
      (period) => period.validFrom <= on && (period.validUntil === null || period.validUntil >= on),
    ) ?? null
  )
}

/** The special prepayment entered for a year: the newest of that year, whatever is there for the next. */
function prepaymentOf(periods: readonly ParameterPeriod[], year: number): number | null {
  return (
    latestPeriod(periods.filter(({ validFrom }) => validFrom.startsWith(String(year))))?.value ??
    null
  )
}

/** What tells from when until when something holds, saved or about to be. */
type Holding = Pick<ParameterPeriod, 'validFrom' | 'validUntil' | 'value'>

/** The days of a return, whoever says which there are. */
type ReturnDays = Pick<VatReturnsOfYear['periods'][number], 'from' | 'until'>

/**
 * The returns of a year by the rhythm alone, for as long as the server's list
 * is not there: a quarter as a whole where it is one at its end.
 */
function reckonedReturns(rhythm: readonly Holding[], year: number): readonly ReturnDays[] {
  const months = vatPeriodsOf(year, 1).map(vatPeriodDays)

  return vatPeriodsOf(year, 3)
    .map(vatPeriodDays)
    .flatMap((quarter) =>
      periodOn(rhythm, quarter.until)?.value === 3
        ? [quarter]
        : months.filter(
            ({ from, until }) =>
              from >= quarter.from &&
              until <= quarter.until &&
              (periodOn(rhythm, until)?.value ?? 0) !== 0,
          ),
    )
}

/**
 * The last day of the return that sets the special prepayment of a year off:
 * the last one with the extension, a month or, after a change within the year,
 * a quarter. Nothing where no month with it is returned by itself, for only
 * those pay one, unless one is entered for the year all the same: that is set
 * off as well.
 */
function lastExtended(
  returns: readonly ReturnDays[],
  rhythm: readonly Holding[],
  extension: readonly Holding[],
  prepayment: readonly ParameterPeriod[],
  year: number,
): IsoDate | null {
  const extended = returns.filter(({ until }) => periodOn(extension, until)?.value === 1)
  const prepays = extended.some(
    ({ from, until }) =>
      from.slice(0, 7) === until.slice(0, 7) && periodOn(rhythm, until)?.value === 1,
  )

  return prepays || prepaymentOf(prepayment, year) !== null
    ? (extended.at(-1)?.until ?? null)
    : null
}

/** The returns of a year as the server lists them, or not yet. */
interface Listing {
  readonly data: VatReturnsOfYear | undefined
  readonly isError: boolean
}

/**
 * The last day of the return that sets the special prepayment of a year off,
 * by the settings as they are saved. The server's list names it, and goes by
 * the returns there are, a quarter as a whole and one handed in included. None
 * where no prepayment is paid; one entered all the same is set off as well, so
 * it stays in sight. Until the list is there, reckoned here.
 */
function setsOffOn(
  { data }: Listing,
  rhythm: readonly ParameterPeriod[],
  extension: readonly ParameterPeriod[],
  prepayment: readonly ParameterPeriod[],
  year: number,
): IsoDate | null {
  if (data === undefined) {
    return lastExtended(reckonedReturns(rhythm, year), rhythm, extension, prepayment, year)
  }

  return data.prepays || prepaymentOf(prepayment, year) !== null
    ? (data.periods.find((each) => each.setsOff)?.until ?? null)
    : null
}

/**
 * Whether a return handed in set an amount off: that one stays as it was
 * handed in. One handed in without it takes an amount after all, and its page
 * then says how to set it off by a corrected return in ELSTER.
 */
function setOffAlready({ data }: Listing): boolean {
  return data?.periods.some(({ state, setOff }) => state === 'filed' && setOff) === true
}

/**
 * Whether the special prepayment of last year can still be entered: its last
 * return may be due in the year after and sets it off, so whoever comes here
 * in January enters that one. Not behind one of a later day.
 */
function isOpen(setOffOn: IsoDate | null, prepayment: readonly ParameterPeriod[]): boolean {
  return setOffOn !== null && (latestStart(prepayment) ?? '') < setOffOn
}

/** What is entered for the extension from a later day on, where that is something else than today. */
function plannedExtension(
  periods: readonly ParameterPeriod[],
  now: IsoDate,
): ParameterPeriod | null {
  const latest = latestPeriod(periods)

  return latest !== null &&
    latest.validFrom > now &&
    (latest.value === 1) !== (periodOn(periods, now)?.value === 1)
    ? latest
    : null
}

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

const isoDay = /^\d{4}-\d{2}-\d{2}$/

/**
 * What the business states about its own taxation, because OpenGewerk cannot
 * know it from the documents.
 *
 * Three statements. Whether it uses the small business rule, which decides
 * whether a document is proposed with VAT at all. Whether the tax office
 * permitted it to calculate its VAT on what it receives, which an invoice has
 * to name from 2028 and the bookkeeping of phase 3 needs for the day the tax
 * arises. And the transition of 2027 for the e-invoice, which hangs on the
 * turnover of 2026.
 *
 * Only the owner states them; the office sees the same screen with nothing to
 * press, like the letterhead. Each one is a setting with periods, so a
 * statement begins on a day and what applied before it stays with the
 * documents of that time.
 */
export function TaxScreen() {
  const history = useQuery({ queryKey: ['parameters'], queryFn: parameterHistory })
  const mayWrite = useMay('settings.write')

  const of = (key: TenantParameterKey): readonly ParameterPeriod[] =>
    history.data?.filter((period) => period.key === key) ?? []

  return (
    <SettingsPage
      active="steuern"
      title="Steuern"
      sub="Was der Betrieb über seine eigene Besteuerung erklärt."
    >
      <SettingsText muted>
        Hier steht, was OpenGewerk nicht aus den Belegen wissen kann und der Betrieb deshalb selbst
        erklärt. Jede Erklärung gilt ab einem Tag. Was davor galt, bleibt für die Belege aus dieser
        Zeit stehen.
      </SettingsText>

      <AsRead asked={history} otherwise="Die Erklärungen kamen nicht an." locked={mayWrite}>
        {() => (
          <>
            {mayWrite ? null : (
              <p className="text-[14px] font-semibold">Erklären kann das nur der Inhaber.</p>
            )}
            <SmallBusinessSection periods={of('small_business.claimed')} mayWrite={mayWrite} />
            <CashAccountingSection periods={of('cash_accounting.permitted')} mayWrite={mayWrite} />
            <VatReturnSection
              rhythm={of('vat_return.months')}
              extension={of('vat_return.extension')}
              prepayment={of('vat_return.special_prepayment_cents')}
              mayWrite={mayWrite}
            />
            {claimableTransitions(shippedRules).map((transition) => (
              <TransitionSection
                key={transition.from}
                transition={transition}
                periods={of(transitionKey)}
                mayWrite={mayWrite}
              />
            ))}
          </>
        )}
      </AsRead>
    </SettingsPage>
  )
}

/**
 * For which months the business returns its VAT in advance (#342), and the
 * extension with its special prepayment. The tax office says the one and
 * grants the other; here the business enters both, each from a day.
 */
function VatReturnSection({
  rhythm,
  extension,
  prepayment,
  mayWrite,
}: {
  readonly rhythm: readonly ParameterPeriod[]
  readonly extension: readonly ParameterPeriod[]
  readonly prepayment: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const now = today() as IsoDate
  const latest = latestPeriod(rhythm)
  // What holds today, whatever is planned for later; that stands in the list
  // below. Before the first one, the sentence says from when that holds.
  const value = periodOn(rhythm, now) ?? latest
  const months = isVatReturnRhythm(value?.value) ? value.value : null
  const monthly = periodOn(rhythm, now)?.value === 1
  const extended = periodOn(extension, now)?.value === 1
  const planned = plannedExtension(extension, now)
  const thisYear = Number(now.slice(0, 4))
  const paid = prepaymentOf(prepayment, thisYear)
  // Whoever only reads this page is told by the same list, where they may see it.
  const listed = useMay('journal.read') || mayWrite
  // By the settings the list goes by: after a change the old list says nothing any more.
  const settings = [...rhythm, ...extension].map(({ id }) => id)
  const listings = {
    thisYear: useReturnsOf(thisYear, settings, listed),
    lastYear: useReturnsOf(thisYear - 1, settings, mayWrite),
  }
  // The special prepayment as the form has it: one entered, or one still to
  // enter where a return of the year sets it off. That one is missing is told
  // by the list alone: without it, not read yet, refused or not for this
  // person, it would be a guess.
  const takesOne = setsOffOn(listings.thisYear, rhythm, extension, prepayment, thisYear) !== null
  const stillToEnter = takesOne && listings.thisYear.data !== undefined
  // Named whether or not the extension still runs: given up in the middle of the
  // year, its last return sets the amount off all the same.
  const amount = paid !== null ? euros(paid) : stillToEnter ? 'noch nicht eingetragen' : null
  const prepaid = amount === null ? null : `Sondervorauszahlung ${String(thisYear)}: ${amount}.`
  // The form something was changed in stays until that is saved, also where the
  // list comes late and offers none, or somebody else enters an amount meanwhile.
  const [formChanged, setFormChanged] = useState(false)
  // Left open over midnight, nothing draws this anew by itself.
  const [, setSeenOn] = useState(now)

  return (
    <Panel title="Umsatzsteuer-Voranmeldung">
      <div className="flex flex-col gap-[11px]">
        <p className="text-[14px] leading-[1.5]">
          Das Finanzamt sagt, ob der Betrieb seine Umsatzsteuer jeden Monat oder jedes Quartal
          voranmeldet (§ 18 Abs. 2 UStG). Danach richten sich die Zeiträume unter „Umsatzsteuer“.
        </p>
        <p className="text-[14px] font-semibold">
          {months === null || value === null
            ? 'Noch nicht eingetragen: Unter „Umsatzsteuer“ steht bis dahin keine Voranmeldung.'
            : `${vatReturnRhythmLabels[months]}, ab dem ${date(value.validFrom)}.` +
              (months !== 0 && extended
                ? ` Mit Dauerfristverlängerung${prepaid === null ? '.' : `, ${prepaid}`}`
                : (months === 0 ? '' : ' Ohne Dauerfristverlängerung.') +
                  (prepaid === null ? '' : ` ${prepaid}`)) +
              (months === 0 || planned === null
                ? ''
                : ` Ab dem ${date(planned.validFrom)} ${planned.value === 1 ? 'mit' : 'ohne'} Dauerfristverlängerung.`)}
        </p>
        {rhythm.length < 2 ? null : (
          <ul
            aria-label="Verlauf der Voranmeldung"
            className="list-disc pl-[18px] text-[13px] leading-[1.5] text-ink-muted"
          >
            {[...rhythm]
              .sort((left, right) => left.validFrom.localeCompare(right.validFrom))
              .map((period) => (
                <li key={period.id} className="py-0.5">
                  {`Ab ${date(period.validFrom)}: ${isVatReturnRhythm(period.value) ? vatReturnRhythmLabels[period.value] : ''}`}
                </li>
              ))}
          </ul>
        )}
        {mayWrite ? (
          <>
            <RhythmForm periods={rhythm} now={now} stands={latest?.value ?? null} />
            {formChanged ||
            months === 1 ||
            months === 3 ||
            latest?.value === 1 ||
            latest?.value === 3 ||
            takesOne ||
            isOpen(
              setsOffOn(listings.lastYear, rhythm, extension, prepayment, thisYear - 1),
              prepayment,
            ) ? (
              <ExtensionForm
                monthly={monthly}
                rhythm={rhythm}
                extension={extension}
                prepayment={prepayment}
                listings={listings}
                now={now}
                onChanged={setFormChanged}
                onYearOver={() => {
                  setSeenOn(today() as IsoDate)
                }}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </Panel>
  )
}

/** The list of a year, for as long as the settings are the ones it was read for. */
function useReturnsOf(year: number, settings: readonly string[], enabled: boolean): Listing {
  const asked = useQuery({
    queryKey: [...vatReturnsKey, 'year', year, 'by', ...settings],
    queryFn: () => vatReturnsOf(year),
    enabled,
  })

  // What was read before the right to see it was taken away stays in the
  // cache, whether this device knows of that already or only the server.
  return {
    data: enabled && !missing(asked) ? asked.data : undefined,
    isError: enabled && asked.isError,
  }
}

/**
 * A form of the section that saves, and says how it went. `onRead` is told
 * whether it was kept, once the form has the settings read anew after it.
 */
function useSaving<Sent extends SeenSetting | readonly SeenSetting[]>(
  work: (sent: Sent) => Promise<unknown>,
  onRead?: (kept: boolean) => void,
) {
  const queries = useQueryClient()

  const saving = useMutation({
    mutationFn: work,
    // Also where it was refused: somebody else changed what it goes by.
    onSettled: (_answer, error, sent) => {
      void readAnew(queries, ['parameters']).then(() => {
        const anyway = error !== null && keptAllTheSame(queries, error, [sent].flat())

        // Kept, it does not say any more that it was not.
        if (anyway) {
          saving.reset()
        }

        onRead?.(error === null || anyway)
      })
      void queries.invalidateQueries({ queryKey: vatReturnsKey })
    },
  })

  return saving
}

function Trouble({ error }: { readonly error: unknown }) {
  return error === null ? null : (
    <p role="alert" className="text-body font-semibold text-conflict">
      {saidWhy(error, 'Das ließ sich nicht speichern.')}
    </p>
  )
}

function RhythmForm({
  periods,
  now,
  stands,
}: {
  readonly periods: readonly ParameterPeriod[]
  readonly now: IsoDate
  readonly stands: number | null
}) {
  const earliest = earliestFrom(periods)
  // Empty until somebody chooses, and again once that is kept: until then both
  // follow what is stored. What was refused stays, with what the server said.
  const [picked, setPicked] = useState<{ readonly months?: string; readonly from?: string }>({})
  const chosen = picked.months ?? String(stands ?? 1)
  const from = picked.from ?? proposedYear(periods, now)
  const problem = !isoDay.test(from)
    ? 'Bitte einen Tag wählen.'
    : earliest !== null && from < earliest
      ? `Frühestens ab dem ${date(earliest)}, davor gilt, was zuletzt eingetragen wurde.`
      : null
  // Until the settings are read anew: a second click would enter it once more.
  const [busy, setBusy] = useState(false)
  const saving = useSaving(
    (sent: SeenSetting) => setParameter(sent),
    (kept) => {
      setBusy(false)

      if (kept) {
        setPicked({})
      }
    },
  )

  return (
    <form
      className="flex flex-col gap-[11px]"
      onSubmit={(event) => {
        event.preventDefault()

        if (!busy && problem === null) {
          setBusy(true)
          saving.mutate(
            overSeen(periods, {
              key: 'vat_return.months',
              from: from as IsoDate,
              value: Number(chosen),
              note: null,
            }),
          )
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Voranmeldung"
          value={chosen}
          options={vatReturnRhythms.map((each) => ({
            value: String(each),
            label: vatReturnRhythmLabels[each],
          }))}
          disabled={busy}
          onChange={(months) => {
            setPicked((before) => ({ ...before, months }))
          }}
        />
        <Field
          label="Gilt ab"
          type="date"
          value={from}
          min={earliest ?? undefined}
          hint="In der Regel der 1. Januar."
          problem={problem ?? undefined}
          disabled={busy}
          onChange={(event) => {
            const day = event.target.value

            setPicked((before) => ({ ...before, from: day }))
          }}
        />
      </div>
      <div>
        <Button type="submit" disabled={busy || problem !== null}>
          Zeitraum speichern
        </Button>
      </div>
      <Trouble error={saving.error} />
    </form>
  )
}

function ExtensionForm({
  monthly,
  rhythm,
  extension,
  prepayment,
  listings,
  now,
  onChanged,
  onYearOver,
}: {
  readonly monthly: boolean
  readonly rhythm: readonly ParameterPeriod[]
  readonly extension: readonly ParameterPeriod[]
  readonly prepayment: readonly ParameterPeriod[]
  readonly listings: { readonly thisYear: Listing; readonly lastYear: Listing }
  readonly now: IsoDate
  /** Whether something here is changed, and false once it is saved. */
  readonly onChanged: (changed: boolean) => void
  /** An amount is sent for a year that is over since this was drawn: to be drawn anew. */
  readonly onYearOver: () => void
}) {
  const extended = latestPeriod(extension)?.value === 1
  const thisYear = Number(now.slice(0, 4))
  const stands = extended ? 'yes' : 'no'
  // What was chosen here, until the settings say the same. Not chosen, it goes
  // along with them: ended by somebody else, the extension is not saved anew
  // with an amount.
  const [chosen, setChosen] = useState<string | null>(null)
  const [chosenDay, setChosenDay] = useState<string | null>(null)
  // From the click until the settings are read anew nothing is changed here: it
  // would not go along, and still stand there as saved.
  const [busy, setBusy] = useState(false)

  if (chosen === stands) {
    setChosen(null)
    setChosenDay(null)
  }

  const wanted = chosen ?? stands
  const changing = (wanted === 'yes') !== extended
  const earliest = earliestFrom(extension)
  // Granted for a whole year as a rule, and given up from a month on.
  const from =
    chosenDay ??
    (wanted === 'yes'
      ? proposedFrom(extension, yearStart(now))
      : proposedFrom(extension, `${now.slice(0, 8)}01` as IsoDate))
  // The day a prepayment has to hold on, for the return of that day sets it
  // off. The list says it by the settings as saved; with a change of the
  // extension about to be saved, it is reckoned here, over the same returns,
  // for which there are does not go by the extension.
  const setOffDayOf = (of: number): IsoDate | null => {
    const listing = of === thisYear ? listings.thisYear : listings.lastYear

    return changing
      ? lastExtended(
          listing.data?.periods ?? reckonedReturns(rhythm, of),
          rhythm,
          isoDay.test(from)
            ? [
                { validFrom: from as IsoDate, validUntil: null, value: wanted === 'yes' ? 1 : 0 },
                ...extension,
              ]
            : extension,
          prepayment,
          of,
        )
      : setsOffOn(listing, rhythm, extension, prepayment, of)
  }
  const lastOpen = isOpen(setOffDayOf(thisYear - 1), prepayment)
  // Missing, the year before comes first: once this year's is saved, it can no
  // longer be. So does one to correct where this year takes none.
  const lastMissing = lastOpen && prepaymentOf(prepayment, thisYear - 1) === null
  const lastFirst =
    lastMissing || (lastOpen && setOffDayOf(thisYear) === null && !setOffAlready(listings.lastYear))
  // Once chosen or typed for, a year stays, also where the list comes late and
  // says that it takes none: said beside it, not turned to the other in silence.
  const [chosenYear, setChosenYear] = useState<number | null>(null)
  // With the year it was typed for, so that it never counts for another, and
  // with the amount it was typed over.
  const [entered, setEntered] = useState<{
    readonly year: number
    readonly text: string
    readonly over: number | null
  } | null>(null)
  // Left open over New Year, one of two years ago is none to choose any more.
  // Only what was typed for it stays in sight, an amount or not, and is not left
  // out in silence.
  const isOver = (of: number) => of < thisYear - 1
  const typedFor = (of: number) =>
    entered?.year === of &&
    entered.text.trim() !== '' &&
    (parseEuros(entered.text) ?? Number.NaN) !== prepaymentOf(prepayment, of)
  const year =
    chosenYear !== null && (!isOver(chosenYear) || typedFor(chosenYear))
      ? chosenYear
      : lastFirst
        ? thisYear - 1
        : thisYear
  const lastYearToo = lastOpen || year === thisYear - 1
  // Paid anew every year, so the one of the year before is none for this.
  const paid = prepaymentOf(prepayment, year)
  const typed = entered?.year === year ? entered.text : paid === null ? '' : centsAsInput(paid)
  const dayProblem = !changing
    ? null
    : !isoDay.test(from)
      ? 'Bitte einen Tag wählen.'
      : earliest !== null && from < earliest
        ? `Frühestens ab dem ${date(earliest)}, davor gilt, was zuletzt eingetragen wurde.`
        : null
  const listing = year === thisYear ? listings.thisYear : listings.lastYear
  const setOffOn = isOver(year) ? null : setOffDayOf(year)
  const withPrepayment = setOffOn !== null
  const prepaidFrom = proposedFrom(prepayment, `${String(year)}-01-01` as IsoDate)
  const proposal = useQuery({
    queryKey: [...vatReturnsKey, 'special-prepayment', year],
    queryFn: () => proposedPrepayment(year),
    enabled: withPrepayment,
  })
  const proposed = missing(proposal) ? undefined : proposal.data?.proposed
  const listed = listing.data?.periods
  const returned = setOffAlready(listing)
  // Nothing typed is no answer yet. A prepayment of 0 € is one.
  const cents = typed.trim() === '' ? 0 : parseEuros(typed)
  const answered = typed.trim() !== ''
  const entering = withPrepayment && answered && (cents ?? 0) !== paid
  const none = withPrepayment
    ? null
    : isOver(year)
      ? `Für ${String(year)} lässt sich keine Sondervorauszahlung mehr eintragen.`
      : `Für ${String(year)} rechnet keine Voranmeldung eine Sondervorauszahlung an.`
  // An amount typed before that was known stays in sight, and is not left out in silence.
  const leftOver = none !== null && entered?.year === year && answered
  const problem = leftOver
    ? `${none} Zum Speichern das Feld bitte leeren.`
    : withPrepayment && (cents === null || cents < 0)
      ? 'Die Sondervorauszahlung ist ein Betrag in Euro, auf dem Bescheid oder der Anmeldung für dieses Jahr.'
      : entering && prepaidFrom > setOffOn
        ? `Für ${String(year)} nicht mehr möglich: Eine spätere Sondervorauszahlung ist schon eingetragen.`
        : entering && returned
          ? `Für ${String(year)} nicht mehr möglich: Eine vermerkte Voranmeldung hat sie schon angerechnet.`
          : // Without the list nobody knows whether one was handed in already.
            entering && listed === undefined
            ? listing.isError
              ? `Die Voranmeldungen für ${String(year)} ließen sich nicht laden. Bitte die Seite neu laden.`
              : `Die Voranmeldungen für ${String(year)} werden noch geladen.`
            : null
  // Somebody else put another in meanwhile: what is typed stays, and not without a
  // word. Where it can't be saved it replaces nothing, and the field says why.
  const replaces =
    problem === null &&
    dayProblem === null &&
    entering &&
    paid !== null &&
    entered !== null &&
    entered.over !== paid
  const saving = useSaving(
    (changes: readonly SeenSetting[]) => setParametersTogether(changes),
    (kept) => {
      setBusy(false)

      // The form shows what stands. Refused, it keeps what was entered.
      if (kept) {
        setChosen(null)
        setChosenDay(null)
        setChosenYear(null)
        setEntered(null)
        onChanged(false)
      }
    },
  )

  /** What is changed, as it stands in the form at the click. */
  function changesHere(): SeenSetting[] {
    const changes: SeenSetting[] = []

    if (changing) {
      changes.push(
        overSeen(extension, {
          key: 'vat_return.extension',
          from: from as IsoDate,
          value: wanted === 'yes' ? 1 : 0,
          note: null,
        }),
      )
    }

    if (entering) {
      changes.push(
        overSeen(prepayment, {
          key: 'vat_return.special_prepayment_cents',
          from: prepaidFrom,
          value: cents ?? 0,
          note: null,
        }),
      )
    }

    return changes
  }

  return (
    <form
      className="flex flex-col gap-[11px] border-t border-row pt-[11px]"
      onChange={() => {
        onChanged(true)
      }}
      onSubmit={(event) => {
        event.preventDefault()

        if (busy || problem !== null || dayProblem !== null) {
          return
        }

        // Over since New Year came with this open: drawn anew, the field says so.
        if (entering && year < Number(today().slice(0, 4)) - 1) {
          onYearOver()
          return
        }

        const changes = changesHere()

        // Nothing to save, nothing to wait for: emptied, a field shows again what
        // stands, and why the change given up was refused says nothing any more.
        if (changes.length === 0) {
          setEntered(null)
          saving.reset()
          onChanged(false)
        } else {
          setBusy(true)
          saving.mutate(changes)
        }
      }}
    >
      <p className="text-[13px] leading-[1.5] text-ink-muted">
        Mit der Dauerfristverlängerung ist jede Voranmeldung einen Monat später fällig (§ 46 UStDV).
        Wer jeden Monat voranmeldet, zahlt dafür am Jahresanfang ein Elftel der Vorauszahlungen des
        Vorjahres; die letzte Voranmeldung des Jahres rechnet es an (§§ 47 und 48 UStDV).
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Dauerfristverlängerung"
          value={wanted}
          disabled={busy}
          options={[
            { value: 'no', label: 'Nein' },
            { value: 'yes', label: 'Ja' },
          ]}
          onChange={(next) => {
            setChosen(next)
            setChosenDay(null)
          }}
        />
        {changing ? (
          <Field
            label="Dauerfristverlängerung gilt ab"
            type="date"
            value={from}
            disabled={busy}
            min={earliest ?? undefined}
            hint={
              wanted === 'no' && monthly
                ? 'Die Voranmeldung davor rechnet die Sondervorauszahlung an.'
                : undefined
            }
            problem={dayProblem ?? undefined}
            onChange={(event) => {
              setChosenDay(event.target.value)
            }}
          />
        ) : null}
        {lastYearToo ? (
          <SelectField
            label="Vorauszahlung für das Jahr"
            value={String(year)}
            disabled={busy}
            options={[thisYear, thisYear - 1].map((each) => ({
              value: String(each),
              label: String(each),
            }))}
            hint={leftOver ? undefined : (none ?? undefined)}
            onChange={(next) => {
              setChosenYear(Number(next))
              setEntered(null)
            }}
          />
        ) : null}
        {withPrepayment || leftOver ? (
          <Field
            label={`Sondervorauszahlung ${String(year)} in Euro`}
            numeric
            inputMode="decimal"
            value={typed}
            disabled={busy}
            hint={`${
              proposed
                ? `Nach den Voranmeldungen für ${String(year - 1)}: ${euros(proposed.cents)}.`
                : 'Steht in der Anmeldung der Sondervorauszahlung (USt 1 H).'
            }${
              year === thisYear && lastMissing
                ? ` Danach lässt sich die für ${String(thisYear - 1)} nicht mehr eintragen.`
                : ''
            }`}
            problem={problem ?? undefined}
            onChange={(event) => {
              setEntered({
                year,
                text: event.target.value,
                over: entered?.year === year ? entered.over : paid,
              })
              // The list may still come, and does not turn to the other year under the hand.
              setChosenYear(year)
            }}
          />
        ) : null}
      </div>
      {replaces ? (
        <p role="status" className="text-[13px] font-semibold text-ink">
          {`Für ${String(year)} sind inzwischen ${euros(paid)} eingetragen. Speichern ersetzt sie.`}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={busy || problem !== null || dayProblem !== null}>
          Dauerfristverlängerung speichern
        </Button>
      </div>
      <Trouble error={saving.error} />
    </form>
  )
}

/** Every period of one statement, oldest first, with what it rested on. */
export function History({
  periods,
  stated,
  notStated,
}: {
  readonly periods: readonly ParameterPeriod[]
  /** What a period with the value one is called in the list. */
  readonly stated: string
  readonly notStated: string
}) {
  if (periods.length === 0) {
    return null
  }

  return (
    <div>
      <p className="mb-[3px] text-[13px] font-semibold text-ink">Verlauf</p>
      <ul className="list-disc pl-[18px] text-[13px] leading-[1.5] text-ink-muted">
        {[...periods]
          .sort((left, right) => left.validFrom.localeCompare(right.validFrom))
          .map((period) => (
            <li key={period.id} className="py-0.5">
              Ab {date(period.validFrom)}: {period.value === 1 ? stated : notStated}
              {period.note ? `. Grundlage: ${period.note}` : ''}
            </li>
          ))}
      </ul>
    </div>
  )
}

/**
 * Stating something from a day the business picks, or taking it back.
 *
 * The day is the business's to pick, unlike for the transition: a permission
 * of the tax office begins on the day its letter names, and the small business
 * rule ends on the day the turnover passes its limit. The form proposes a day
 * and holds the one the server would refuse before sending it.
 */
function PeriodForm({
  setting,
  periods,
  stated,
  proposed,
  dateLabel,
  dateHint,
  noteLabel,
  noteHint,
  button,
}: {
  readonly setting: TenantParameterKey
  readonly periods: readonly ParameterPeriod[]
  /** Whether the newest period states it, so that sending takes it back. */
  readonly stated: boolean
  readonly proposed: IsoDate
  readonly dateLabel: string
  readonly dateHint: ReactNode
  /** Asked only when something is stated. Taking it back rests on nothing. */
  readonly noteLabel: string
  readonly noteHint: string
  readonly button: string
}) {
  const queries = useQueryClient()
  // Empty until somebody picks a day, so that the proposal follows the
  // periods: after a statement is saved, the next proposal is a different day.
  const [picked, setPicked] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)

  const from = picked ?? proposed
  const earliest = earliestFrom(periods)
  const problem = !isoDay.test(from)
    ? 'Bitte einen Tag wählen.'
    : earliest !== null && from < earliest
      ? `Frühestens ab dem ${date(earliest)}, davor gilt, was zuletzt erklärt wurde.`
      : null

  const isSaved = () => {
    setTrouble(null)
    setNote('')
    setPicked(null)
    setSaved(true)
  }

  const change = useMutation({
    mutationFn: setParameter,
    onSuccess: () => {
      isSaved()

      return readAnew(queries, ['parameters'])
    },
    onError: async (error, sent) => {
      setSaved(false)
      setTrouble(saidWhy(error, 'Die Erklärung ließ sich nicht speichern.'))

      if (await readWhereChanged(queries, error, sent)) {
        isSaved()
      }
    },
  })

  return (
    <form
      className="flex flex-col gap-[11px]"
      onSubmit={(event) => {
        event.preventDefault()

        if (problem === null) {
          change.mutate(
            overSeen(periods, {
              key: setting,
              from: from as IsoDate,
              value: stated ? 0 : 1,
              note: stated || note.trim() === '' ? null : note.trim(),
            }),
          )
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={dateLabel}
          type="date"
          value={from}
          min={earliest ?? undefined}
          hint={dateHint}
          problem={problem ?? undefined}
          // Changed while it is being saved, it would be gone with what was sent.
          disabled={change.isPending}
          onChange={(event) => {
            setSaved(false)
            setPicked(event.target.value)
          }}
        />
        {stated ? null : (
          <TextArea
            label={noteLabel}
            hint={noteHint}
            value={note}
            readOnly={change.isPending}
            onChange={(event) => {
              setSaved(false)
              setNote(event.target.value)
            }}
          />
        )}
      </div>
      {/* A plain button, as on the board: a statement is one of three on the
          screen, and none of them is the one thing it is for (#223). */}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={change.isPending || problem !== null}>
          {change.isPending ? 'Einen Moment' : button}
        </Button>
        {saved ? <Saved /> : null}
      </div>
      {trouble ? (
        <p role="alert" className="text-body font-semibold text-conflict">
          {trouble}
        </p>
      ) : null}
    </form>
  )
}

/**
 * The small business rule of section 19 UStG.
 *
 * What it changes is the proposal: a document the business creates on a day
 * the rule is stated comes with the small business treatment, no VAT and the
 * note on the exemption, and an invoice of that kind need not be an
 * e-invoice. The proposal can still be changed on the draft, and nothing
 * already issued changes with it.
 */
function SmallBusinessSection({
  periods,
  mayWrite,
}: {
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const now = today() as IsoDate
  const previous = limitOn(shippedRules, 'small_business.previous_year_limit', now)
  const current = limitOn(shippedRules, 'small_business.current_year_limit', now)
  const yearBefore = String(Number(now.slice(0, 4)) - 1)
  const standing = latestPeriod(periods)
  const stated = standing?.value === 1

  return (
    <Panel title="Kleinunternehmerregelung" roomy>
      <div className="flex flex-col gap-[11px]">
        {previous && current ? (
          <SettingsText>
            Die Umsätze eines Kleinunternehmers sind steuerfrei, wenn sein Gesamtumsatz im
            vergangenen Jahr nicht über {wholeEuros(previous.cents)} lag und im laufenden Jahr{' '}
            {wholeEuros(current.cents)} nicht überschreitet ({previous.source}). Den Umsatz kennt
            OpenGewerk nicht, deshalb erklärt der Betrieb hier, ob er die Regelung nutzt.
          </SettingsText>
        ) : null}
        <SettingsText muted>
          Mit der Erklärung schlägt OpenGewerk neue Belege ohne Umsatzsteuer vor, mit dem Hinweis
          auf die Steuerbefreiung, und eine Rechnung muss keine E-Rechnung sein. Am Entwurf lässt
          sich das ändern, und was schon festgeschrieben ist, bleibt, wie es ist.
        </SettingsText>

        <SettingsState>
          {standing === null
            ? 'Nicht erklärt: neue Belege werden mit Umsatzsteuer vorgeschlagen.'
            : stated
              ? `Erklärt ab dem ${date(standing.validFrom)}: neue Belege werden ohne ` +
                'Umsatzsteuer vorgeschlagen.'
              : `Beendet ab dem ${date(standing.validFrom)}: Belege von diesem Tag an werden ` +
                'mit Umsatzsteuer vorgeschlagen.'}
        </SettingsState>

        <History periods={periods} stated="Kleinunternehmerregelung" notStated="Regelbesteuerung" />

        {mayWrite ? (
          <PeriodForm
            setting="small_business.claimed"
            periods={periods}
            stated={stated}
            proposed={proposedFrom(periods, stated ? now : yearStart(now))}
            dateLabel={stated ? 'Regelbesteuerung ab' : 'Kleinunternehmerregelung ab'}
            dateHint={
              stated
                ? `Überschreitet der Gesamtumsatz im laufenden Jahr ${
                    current ? wholeEuros(current.cents) : 'die Grenze'
                  }, gilt die Regelung schon in diesem Jahr nicht mehr. Ein Verzicht, den der ` +
                  'Betrieb dem Finanzamt erklärt, gilt ab Beginn des Kalenderjahres und bindet ' +
                  'mindestens fünf Jahre (§ 19 Abs. 3 UStG).'
                : 'Die Regelung hängt am Umsatz eines Kalenderjahres und beginnt deshalb in der ' +
                  'Regel am 1. Januar.'
            }
            noteLabel="Grundlage zur Kleinunternehmerregelung"
            noteHint={`Freiwillig, etwa der Gesamtumsatz ${yearBefore} laut Buchhaltung. Steht mit im Verlauf.`}
            button={
              stated ? 'Kleinunternehmerregelung beenden' : 'Kleinunternehmerregelung erklären'
            }
          />
        ) : null}
      </div>
    </Panel>
  )
}

/**
 * Cash accounting, section 20 UStG: the tax office permitted the business to
 * calculate its VAT on what it receives instead of on what it agreed.
 *
 * What it changes today is one statement on the invoice, from the day the rule
 * package names. The difference that matters more, the period in which the
 * tax is owed, belongs to the advance return of the bookkeeping, which reads
 * the same setting once it exists.
 */
function CashAccountingSection({
  periods,
  mayWrite,
}: {
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const now = today() as IsoDate
  const limit = limitOn(shippedRules, 'cash_accounting.previous_year_limit', now)
  const statementFrom = cashAccountingStatementFrom(shippedRules)
  const standing = latestPeriod(periods)
  const stated = standing?.value === 1

  return (
    <Panel title="Ist-Versteuerung" roomy>
      <div className="flex flex-col gap-[11px]">
        <SettingsText>
          Üblich ist die Soll-Versteuerung: die Umsatzsteuer gehört in die Voranmeldung für den
          Zeitraum, in dem die Leistung ausgeführt wurde, auch wenn der Kunde noch nicht gezahlt
          hat. Bei der Ist-Versteuerung zählt der Zeitraum, in dem das Geld eingeht.
          {limit
            ? ` Das Finanzamt gestattet sie auf Antrag, bei einem Handwerksbetrieb meist, weil der ` +
              `Gesamtumsatz im vergangenen Jahr nicht über ${wholeEuros(limit.cents)} lag ` +
              `(${limit.source}).`
            : ' Das Finanzamt gestattet sie auf Antrag (§ 20 UStG).'}{' '}
          Ob es das getan hat, weiß OpenGewerk nicht, deshalb erklärt der Betrieb es hier.
        </SettingsText>
        {statementFrom ? (
          <SettingsText muted>
            Mit der Erklärung trägt jede Rechnung außer einer nach § 19 UStG ab dem{' '}
            {date(statementFrom)} die Angabe „Versteuerung nach vereinnahmten Entgelten“, die das
            Gesetz von da an verlangt (§ 14 Abs. 4 Satz 1 Nr. 6a UStG). Das richtet sich nach dem
            Tag der Leistung: Eine Rechnung, die nach einem Wechsel zum 1. Januar Arbeit aus dem
            Dezember abrechnet, trägt noch, was im Dezember galt. Dieselbe Erklärung entscheidet,
            wann ein Umsatz unter „Umsatzsteuer“ in die Voranmeldung kommt.
          </SettingsText>
        ) : null}

        <SettingsState>
          {standing === null
            ? 'Nicht erklärt: der Betrieb versteuert nach vereinbarten Entgelten ' +
              '(Soll-Versteuerung).'
            : stated
              ? `Erklärt ab dem ${date(standing.validFrom)}: das Finanzamt hat die ` +
                'Ist-Versteuerung gestattet.'
              : `Soll-Versteuerung ab dem ${date(standing.validFrom)}.`}
        </SettingsState>

        <History periods={periods} stated="Ist-Versteuerung" notStated="Soll-Versteuerung" />

        {mayWrite ? (
          <PeriodForm
            setting="cash_accounting.permitted"
            periods={periods}
            stated={stated}
            proposed={proposedFrom(periods, stated ? now : yearStart(now))}
            dateLabel={stated ? 'Soll-Versteuerung ab' : 'Ist-Versteuerung ab'}
            dateHint={
              stated
                ? `${
                    limit
                      ? `Lag der Gesamtumsatz im vergangenen Jahr über ${wholeEuros(limit.cents)}, ` +
                        'ist die Voraussetzung nach § 20 Satz 1 Nr. 1 UStG in diesem Jahr nicht ' +
                        'mehr erfüllt. '
                      : ''
                  }Beim Wechsel dürfen Umsätze weder doppelt erfasst werden noch unversteuert ` +
                  'bleiben (§ 20 Satz 3 UStG).'
                : 'Der Tag, ab dem das Finanzamt sie gestattet hat.'
            }
            noteLabel="Grundlage zur Ist-Versteuerung"
            noteHint="Freiwillig, etwa das Schreiben des Finanzamts mit seinem Datum. Steht mit im Verlauf."
            button={stated ? 'Zur Soll-Versteuerung wechseln' : 'Ist-Versteuerung erklären'}
          />
        ) : null}
      </div>
    </Panel>
  )
}

function TransitionSection({
  transition,
  periods,
  mayWrite,
}: {
  readonly transition: ClaimableTransition
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const queries = useQueryClient()
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)

  const now = useToday()
  const year = transition.from.slice(0, 4)
  const yearBefore = String(Number(year) - 1)
  const over = now > transition.until
  // What the business states from now on is the latest period. Not the one on
  // the first day of the transition: a statement taken back before the year
  // began still covers that first day, and the screen would keep calling it
  // stated. After the transition, what counts is how it ended.
  const standing = over ? periodOn(periods, transition.until) : latestPeriod(periods)
  const claimed = standing?.value === 1
  const start = nextStart(periods, transition, now)

  const isSaved = () => {
    setTrouble(null)
    setNote('')
    setSaved(true)
  }

  const change = useMutation({
    mutationFn: setParameter,
    onSuccess: () => {
      isSaved()

      return readAnew(queries, ['parameters'])
    },
    onError: async (error, sent) => {
      setSaved(false)
      setTrouble(saidWhy(error, 'Die Erklärung ließ sich nicht speichern.'))

      if (await readWhereChanged(queries, error, sent)) {
        isSaved()
      }
    },
  })

  return (
    <Panel title={`E-Rechnung für Leistungen aus ${year}`} roomy>
      <div className="flex flex-col gap-[11px]">
        <SettingsText>
          Für eine Leistung aus {year} darf eine Rechnung an ein Unternehmen im Inland noch auf
          Papier oder, wenn der Kunde zustimmt, als PDF gehen. Dafür muss sie bis zum{' '}
          {date(transition.until)} übermittelt werden, und der Gesamtumsatz des Betriebs darf{' '}
          {yearBefore} nicht über {wholeEuros(transition.limitCents)} gelegen haben (
          {transition.source}). Den Umsatz kennt OpenGewerk nicht, deshalb erklärt ihn der Betrieb
          hier.
        </SettingsText>
        <SettingsText muted>
          Ohne Erklärung gilt die Pflicht: eine Rechnung an ein Unternehmen, der für die E-Rechnung
          eine Angabe fehlt, wird nicht festgeschrieben. Mit Erklärung wird sie trotzdem
          festgeschrieben und geht auf Papier oder, wenn der Kunde zustimmt, als PDF hinaus. Fehlt
          nichts, bekommt der Kunde die E-Rechnung so oder so.
        </SettingsText>

        <SettingsState>
          {over
            ? `Der Übergang endete am ${date(transition.until)}. ${
                claimed ? 'Zuletzt war er erklärt.' : 'Zuletzt war er nicht erklärt.'
              }`
            : standing === null
              ? `Nicht erklärt: für Leistungen aus ${year} gilt die Pflicht zur E-Rechnung.`
              : claimed
                ? `Erklärt ab dem ${date(standing.validFrom)}: der Gesamtumsatz ${yearBefore} lag ` +
                  `nicht über ${wholeEuros(transition.limitCents)}.`
                : `Zurückgenommen ab dem ${date(standing.validFrom)}: für Leistungen ab diesem ` +
                  'Tag gilt die Pflicht zur E-Rechnung.'}
        </SettingsState>

        <History periods={periods} stated="erklärt" notStated="nicht erklärt" />

        {mayWrite && !over ? (
          <form
            className="flex flex-col gap-[11px]"
            onSubmit={(event) => {
              event.preventDefault()
              change.mutate(
                overSeen(periods, {
                  key: transitionKey,
                  // The day of saving, not the one the page was opened on.
                  from: nextStart(periods, transition, today() as IsoDate),
                  value: claimed ? 0 : 1,
                  note: claimed || note.trim() === '' ? null : note.trim(),
                }),
              )
            }}
          >
            {claimed ? null : (
              <div className="grid gap-3 sm:grid-cols-2">
                <TextArea
                  label="Grundlage der Erklärung"
                  hint={`Freiwillig, etwa der Gesamtumsatz ${yearBefore} laut Buchhaltung. Steht mit im Verlauf.`}
                  value={note}
                  // Typed while it is being saved, it would be gone with what was sent.
                  readOnly={change.isPending}
                  onChange={(event) => {
                    setSaved(false)
                    setNote(event.target.value)
                  }}
                />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={change.isPending}>
                {change.isPending
                  ? 'Einen Moment'
                  : claimed
                    ? 'Erklärung zurücknehmen'
                    : 'Übergang erklären'}
              </Button>
              <p className="text-[13px] text-ink-muted">
                {claimed
                  ? `Für Leistungen ab dem ${date(start)} gilt dann wieder die Pflicht.`
                  : `Die Erklärung gilt für Leistungen ab dem ${date(start)}.`}
              </p>
              {saved ? <Saved /> : null}
            </div>
          </form>
        ) : null}

        {trouble ? (
          <p role="alert" className="text-body font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
      </div>
    </Panel>
  )
}
