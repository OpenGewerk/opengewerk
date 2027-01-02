import { type FederalState, federalStates, ruleScopeNames } from '@opengewerk/domain'
import { Button, Cell, Column, Panel, SelectField, TablePanel } from '@opengewerk/platform-web'
import { date, today } from '@opengewerk/platform-web/format'
import {
  FromBefore,
  missing,
  Saved,
  SettingsPage,
  SettingsText,
} from '@opengewerk/platform-web/office'
import { readAnew, readWhereLost, useSaidOf } from '@opengewerk/platform-web/session'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState } from 'react'

import { useMay } from '../../app/queries.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  absencesKey,
  holidaySettings,
  holidaysKey,
  type HolidayView,
  setHolidaySettings,
} from '../../session/absences.js'

/**
 * The public holidays of the business (#288, Feature-Gliederung 4.4): the
 * state it is in, the local holidays it switches on, and the holidays of the
 * year with where the law says them. Boards "Feiertage, Baden-Württemberg"
 * and "Feiertage, Bayern mit örtlichen" of the canvas, version 95. Only
 * whoever sets the settings changes them; the office reads them.
 */

const weekday = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']

/** A source without the date and the gazette of its law, which the title of the cell keeps. */
function shortSource(source: string): string {
  return source.split(' (')[0] ?? source
}

function weekdayOf(on: string): string {
  return weekday[new Date(`${on}T00:00:00Z`).getUTCDay()] ?? ''
}

export function HolidaysScreen() {
  const year = Number(today().slice(0, 4))
  const mayWrite = useMay('settings.write')
  const queries = useQueryClient()
  const [look, setLook] = useState<FederalState | null>(null)
  const [local, setLocal] = useState<readonly string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const view = useQuery({
    queryKey: [...holidaysKey, year, look],
    queryFn: () => holidaySettings(year, look ?? undefined),
  })
  const data = missing(view) ? undefined : view.data
  // The state chosen stands there at once, its holidays as soon as they are read.
  const shown = look ?? data?.shown ?? null
  const chosen = local ?? (data && data.state === shown ? data.local : [])
  const [saved, say, settled] = useSaidOf<true>(JSON.stringify([data?.state, data?.local]))
  const unchanged = data === undefined || (data.state === shown && local === null)

  /**
   * Shows the state of the business again, whoever sets it from now on. What was read
   * without one looked at is from before the save, and would stand there again. `now`
   * says the same where it is the state looked at. Where somebody else has set another
   * one since, that is read first; and if that fails, the page says so.
   */
  async function followAgain(now: HolidayView | undefined) {
    if (look === null) {
      return
    }

    const queryKey = [...holidaysKey, year, null]

    if (now?.state === look) {
      queries.setQueryData<HolidayView>(queryKey, now)
    } else {
      try {
        await queries.fetchQuery({
          queryKey,
          queryFn: () => holidaySettings(year),
          staleTime: 0,
        })
      } catch {
        queries.removeQueries({ queryKey, exact: true })
      }
    }

    setLook(null)
  }

  async function save() {
    if (shown === null) {
      return
    }

    setBusy(true)

    try {
      await setHolidaySettings(shown, chosen)
      setProblem(null)
      say(true, 'change')
      await readAnew(queries, holidaysKey, absencesKey)

      const now = queries.getQueryData<HolidayView>([...holidaysKey, year, look])

      setLocal(null)
      settled(now?.state === shown && now.local.toSorted().join() === chosen.toSorted().join())
      await followAgain(now)
    } catch (error) {
      say(null)
      setProblem(
        error instanceof RequestRefused
          ? error.message
          : 'Die Feiertage ließen sich nicht speichern.',
      )
      void readWhereLost(queries, error, holidaysKey, absencesKey)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsPage
      active="feiertage"
      title="Feiertage"
      sub="Nach welchen Feiertagen Urlaub, Zeitkonto und Lohn zählen."
    >
      {data ? <FromBefore asked={view} locked={mayWrite} /> : null}
      <Panel title="Bundesland" roomy>
        <div className="flex flex-col gap-3">
          <SettingsText>
            Nach dem Bundesland zählen Urlaub, Zeitkonto und Lohn die gesetzlichen Feiertage.
          </SettingsText>
          <div className="sm:max-w-[280px]">
            <SelectField
              label="Bundesland"
              value={shown ?? ''}
              disabled={!mayWrite || busy}
              options={[
                ...(shown === null ? [{ value: '', label: 'Noch keins gewählt' }] : []),
                ...[...federalStates]
                  .sort((one, other) =>
                    ruleScopeNames[one].localeCompare(ruleScopeNames[other], 'de'),
                  )
                  .map((state) => ({ value: state, label: ruleScopeNames[state] })),
              ]}
              onChange={(value) => {
                say(null)
                setLocal(null)
                setLook(value === '' ? null : (value as FederalState))
              }}
            />
          </div>
          {data === undefined ? (
            <>
              <SettingsText muted>
                {view.isError ? sentenceOf(view.error) : 'Wird geladen.'}
              </SettingsText>
              {/* It stays while it asks again: whoever goes by the keyboard is still on it. */}
              {view.errorUpdateCount > 0 ? (
                <div>
                  <Button size="small" onClick={() => void view.refetch()}>
                    Noch einmal laden
                  </Button>
                </div>
              ) : null}
            </>
          ) : shown === null ? (
            <SettingsText muted>
              Ohne Bundesland zählt OpenGewerk keine Feiertage, und jeder Werktag der Arbeitszeit
              ist ein Urlaubstag.
            </SettingsText>
          ) : null}
        </div>
      </Panel>
      {data && shown !== null ? (
        <Panel title="Örtliche Feiertage" roomy>
          <div className="flex flex-col gap-2.5">
            {data.options.length === 0 ? (
              <SettingsText muted>
                {`In ${ruleScopeNames[shown]} gibt es keine Feiertage, die nur in einzelnen Gemeinden gelten.`}
              </SettingsText>
            ) : (
              <>
                <SettingsText muted>
                  Sie gelten nur dort, wo das Gesetz es sagt. Zuschalten, wenn der Betrieb dort
                  arbeitet.
                </SettingsText>
                {data.options.map((option) => (
                  <label
                    key={option.key}
                    className="flex items-start gap-2.5 py-1 text-[14px] leading-[1.4]"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      disabled={!mayWrite || busy || view.isError}
                      checked={chosen.includes(option.key)}
                      onChange={(event) => {
                        say(null)
                        setLocal(
                          event.target.checked
                            ? [...chosen, option.key]
                            : chosen.filter((key) => key !== option.key),
                        )
                      }}
                    />
                    <span>
                      {option.on === null
                        ? option.name
                        : `${option.name}, ${date(option.on).slice(0, 6)}`}
                      <span className="block text-[13px] text-ink-muted">
                        {option.where.charAt(0).toUpperCase() + option.where.slice(1)}
                      </span>
                    </span>
                  </label>
                ))}
              </>
            )}
          </div>
        </Panel>
      ) : null}
      {mayWrite && shown !== null ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            tone="primary"
            icon={Check}
            disabled={unchanged || busy || view.isError}
            onClick={() => void save()}
          >
            Speichern
          </Button>
          {saved ? (
            <Saved>Gespeichert. Urlaub und Zeitkonto zählen ab jetzt mit diesen Feiertagen.</Saved>
          ) : null}
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="m-0 text-body font-semibold text-conflict">
          {problem}
        </p>
      ) : null}
      {data && shown !== null ? (
        <TablePanel
          caption={`Feiertage ${String(year)} in ${ruleScopeNames[shown]}`}
          cards={data.holidays.map((holiday) => ({
            key: holiday.key,
            title: `${date(holiday.on)}, ${holiday.name}`,
            sub: shortSource(holiday.source),
          }))}
          note="Aus dem Regelpaket „Feiertage“, je Land nach seinem Feiertagsgesetz. Fällt ein Feiertag auf einen Arbeitstag, zählt er nicht als Urlaub."
        >
          <thead>
            <tr>
              <Column className="w-[100px]">Tag</Column>
              <Column className="w-[40px]">
                <span className="sr-only">Wochentag</span>
              </Column>
              <Column>Feiertag</Column>
              <Column className="w-[300px]">Fundstelle</Column>
            </tr>
          </thead>
          <tbody>
            {data.holidays.map((holiday) => (
              <tr key={holiday.key}>
                <Cell>{date(holiday.on)}</Cell>
                <Cell className="text-ink-muted">{weekdayOf(holiday.on)}</Cell>
                <Cell className="font-medium">{holiday.name}</Cell>
                <Cell className="text-ink-muted">
                  <span title={holiday.source}>{shortSource(holiday.source)}</span>
                </Cell>
              </tr>
            ))}
          </tbody>
        </TablePanel>
      ) : null}
    </SettingsPage>
  )
}
