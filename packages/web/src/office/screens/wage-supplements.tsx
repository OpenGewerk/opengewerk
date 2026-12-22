import {
  addDays,
  basisPointsFrom,
  type IsoDate,
  shippedRules,
  type TenantParameterKey,
  tenantParameterUnits,
} from '@opengewerk/domain'
import { Button, Field, Panel } from '@opengewerk/platform-web'
import { centsAsInput, date, euros, parseEuros, today } from '@opengewerk/platform-web/format'
import { SettingsPage, SettingsText } from '@opengewerk/platform-web/office'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { useMay } from '../../app/queries.js'
import { type ParameterPeriod, parameterHistory, setParameter } from '../../session/parameters.js'
import { payrollKey } from '../../session/payroll.js'
import { wagesKey } from '../../session/wages.js'
import { latestPeriod, proposedFrom } from './taxes.js'

/**
 * What the business pays on top of the wage (#347): supplements in percent,
 * when its night is, and what a day away brings. Settings from a day on, so
 * that a month that is over keeps what applied then. Board "Einstellungen,
 * Lohnzuschläge" of the canvas.
 */

/** Each with the rule its limit comes from, and what else there is to say. */
const supplements = [
  ['wage.night_basis_points', 'Nacht', 'wage.tax_free_night', '.'],
  [
    'wage.night_late_basis_points',
    'Nacht, 0 bis 4 Uhr',
    'wage.tax_free_night_late',
    ', wenn die Arbeit vor Mitternacht begann. Leer: wie Nacht.',
  ],
  [
    'wage.sunday_basis_points',
    'Sonntag',
    'wage.tax_free_sunday',
    '. Gilt mindestens auch an einem Feiertag, der auf einen Sonntag fällt.',
  ],
  [
    'wage.holiday_basis_points',
    'Feiertag',
    'wage.tax_free_holiday',
    '. Mit dem Häkchen unten auch am 31. Dezember ab 14 Uhr.',
  ],
  [
    'wage.high_holiday_basis_points',
    'Weihnachten und 1. Mai',
    'wage.tax_free_high_holiday',
    '. Leer: wie Feiertag. Mit dem Häkchen unten auch am 24. Dezember ab 14 Uhr.',
  ],
  ['wage.emergency_basis_points', 'Notdiensteinsatz', null, 'Immer steuerpflichtig.'],
] as const satisfies readonly (readonly [TenantParameterKey, string, string | null, string])[]

/** What the law says today, for the sentences beside the fields. */
const ruleOf = (key: string, unit: 'basis_points' | 'cents') =>
  Number(shippedRules.valueAt(key, unit, today() as IsoDate))

const hintOf = (rule: string | null, rest: string) =>
  rule === null ? rest : `Steuerfrei bis ${String(ruleOf(rule, 'basis_points') / 100)} %${rest}`

const hours = [
  ['wage.night_from_minute', 'Nacht von', 'wage.night_from'],
  ['wage.night_until_minute', 'bis', 'wage.night_until'],
] as const

const days = [
  [
    'wage.away_day_cents',
    'Auslöse ohne Übernachtung, je Tag in Euro',
    'Für jeden Tag mit mehr als acht Stunden auswärts.',
  ],
  [
    'wage.away_night_cents',
    'Auslöse mit Übernachtung, je Tag in Euro',
    'Für jeden Tag vor oder nach einer Nacht auswärts.',
  ],
] as const

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`

/** The minute the night of the law begins or ends with, for the two settings that have one. */
function lawOf(key: TenantParameterKey): number | null {
  const rule = hours.find(([each]) => each === key)?.[2]

  return rule === undefined
    ? null
    : Number(shippedRules.valueAt(rule, 'minutes', today() as IsoDate))
}

/** What somebody typed for a setting, in its unit; nothing typed is null, and wrong is undefined. */
function valueOf(key: TenantParameterKey, typed: string): number | null | undefined {
  const text = typed.trim()

  if (text === '') {
    return null
  }

  switch (tenantParameterUnits[key]) {
    case 'basis_points': {
      const read = basisPointsFrom(text)

      return 'basisPoints' in read ? read.basisPoints : undefined
    }
    case 'cents':
      return parseEuros(text) ?? undefined
    default: {
      const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text)

      return match === null ? undefined : Number(match[1]) * 60 + Number(match[2])
    }
  }
}

function shown(key: TenantParameterKey, value: number | undefined): string {
  const unit = tenantParameterUnits[key]

  // Nothing is paid where there is nothing or it was emptied.
  if (value === undefined || (value === 0 && unit !== 'minutes')) {
    return ''
  }

  return unit === 'minutes'
    ? clock(value)
    : unit === 'cents'
      ? centsAsInput(value)
      : String(value / 100).replace('.', ',')
}

function Form({
  periods,
  mayWrite,
}: {
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const queries = useQueryClient()
  const own = periods.filter((period) => period.key.startsWith('wage.'))
  const standing = (key: TenantParameterKey) =>
    latestPeriod(own.filter((period) => period.key === key))?.value
  // The first time it holds for the month that is over, whose wages are due now.
  const month = `${today().slice(0, 7)}-01` as IsoDate
  const from = proposedFrom(
    own,
    own.length === 0 ? (`${addDays(month, -1).slice(0, 7)}-01` as IsoDate) : month,
  )
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries([
      ...supplements.map(([key]) => [key, shown(key, standing(key))]),
      ...hours.map(([key]) => [key, shown(key, standing(key) ?? lawOf(key) ?? undefined)]),
      ...days.map(([key]) => [key, shown(key, standing(key))]),
    ]),
  )
  const [highest, setHighest] = useState(standing('wage.only_highest') === 1)
  const [eves, setEves] = useState(standing('wage.eves') === 1)
  const [trouble, setTrouble] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Broken off halfway, the rest is from the same day on as what is kept already.
  const [begun, setBegun] = useState<IsoDate | null>(null)

  async function save(event: FormEvent) {
    event.preventDefault()
    setTrouble(null)
    setSaved(null)

    const wanted: [TenantParameterKey, number][] = []

    for (const [key, label] of [...supplements, ...hours, ...days]) {
      const value = valueOf(key, typed[key] ?? '')

      if (value === undefined) {
        setTrouble(
          `„${label}“ lässt sich so nicht lesen. Ein Satz ist zum Beispiel 25, eine Uhrzeit 22:00, ein Betrag 14,00.`,
        )

        return
      }

      // Emptied, one that stood is nothing from now on; never set, it stays so.
      if (value !== null || standing(key) !== undefined) {
        wanted.push([key, value ?? lawOf(key) ?? 0])
      }
    }

    if (highest !== (standing('wage.only_highest') === 1)) {
      wanted.push(['wage.only_highest', highest ? 1 : 0])
    }

    if (eves !== (standing('wage.eves') === 1)) {
      wanted.push(['wage.eves', eves ? 1 : 0])
    }

    const since = begun ?? from

    setBusy(true)
    setBegun(since)

    try {
      for (const [key, value] of wanted) {
        const before = standing(key)

        // What applies already is not written again, nor the night of the law.
        if (value !== before && !(before === undefined && value === lawOf(key))) {
          await setParameter({ key, from: since, value, note: null })
        }
      }

      setBegun(null)
      setSaved(`Gespeichert, gilt ab dem ${date(since)}.`)
    } catch (error) {
      // Broken off again: a value kept already may have been typed anew, and
      // two from the same day are refused. The next one is from its own day on.
      if (begun !== null) {
        setBegun(null)
      }

      setTrouble(error instanceof RequestRefused ? error.message : 'Das ließ sich nicht speichern.')
    } finally {
      // Saving again waits for the history read anew, so that what was kept
      // already is not sent a second time from the same day.
      await Promise.all([
        queries.invalidateQueries({ queryKey: ['parameters'] }),
        queries.invalidateQueries({ queryKey: wagesKey }),
        queries.invalidateQueries({ queryKey: payrollKey }),
      ]).catch(() => undefined)
      setBusy(false)
    }
  }

  const field = (key: TenantParameterKey, label: string, hint?: string) => (
    <Field
      key={key}
      label={label}
      numeric
      // What is typed while it is being saved would not be, and still stand there as saved.
      disabled={!mayWrite || busy}
      value={typed[key] ?? ''}
      {...(hint === undefined ? {} : { hint })}
      onChange={(event) => {
        setTyped((all) => ({ ...all, [key]: event.target.value }))
      }}
    />
  )

  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void save(event)}>
      <Panel title="Zuschläge in Prozent" roomy>
        <div className="grid gap-3 sm:grid-cols-2">
          {supplements.map(([key, label, rule, rest]) => field(key, label, hintOf(rule, rest)))}
        </div>
        <div className="mt-3 grid max-w-[320px] grid-cols-2 gap-3">
          {hours.map(([key, label]) => field(key, label))}
        </div>
        <label className="mt-3 flex items-start gap-2.5 text-[14px] leading-[1.4]">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-copper-solid"
            disabled={!mayWrite || busy}
            checked={highest}
            onChange={(event) => {
              setHighest(event.target.checked)
            }}
          />
          Treffen mehrere Zuschläge zusammen, zählt nur der höchste
        </label>
        <label className="mt-2.5 flex items-start gap-2.5 text-[14px] leading-[1.4]">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-copper-solid"
            disabled={!mayWrite || busy}
            checked={eves}
            onChange={(event) => {
              setEves(event.target.checked)
            }}
          />
          Am 24. Dezember ab 14 Uhr wie an Weihnachten und am 31. Dezember ab 14 Uhr wie an einem
          Feiertag
        </label>
      </Panel>
      <Panel title="Auslöse" roomy>
        <div className="grid gap-3 sm:grid-cols-2">
          {days.map(([key, label, hint]) => field(key, label, hint))}
        </div>
        <div className="mt-3">
          <SettingsText muted>
            {`Steuerfrei bleibt davon die Pauschale für Verpflegung: ${euros(ruleOf('wage.meal_part_day', 'cents'))} am Tag mit mehr als acht Stunden auswärts und am An- und Abreisetag, ${euros(ruleOf('wage.meal_full_day', 'cents'))} an einem ganzen Tag dazwischen.`}
          </SettingsText>
        </div>
      </Panel>
      {trouble === null ? null : (
        <p role="alert" className="m-0 text-[13px] font-semibold text-conflict">
          {trouble}
        </p>
      )}
      {saved === null ? null : (
        <p role="status" className="m-0 text-[13px] text-done">
          {saved}
        </p>
      )}
      {mayWrite ? (
        <div>
          <Button type="submit" tone="primary" icon={Check} disabled={busy}>
            Speichern
          </Button>
        </div>
      ) : null}
    </form>
  )
}

export function WageSupplementsScreen() {
  const history = useQuery({ queryKey: ['parameters'], queryFn: parameterHistory })
  const mayWrite = useMay('settings.write')

  return (
    <SettingsPage
      active="lohnzuschlaege"
      title="Lohnzuschläge"
      sub="Was der Betrieb seinen Mitarbeitern zum Lohn dazu zahlt."
    >
      <SettingsText>
        Nacht, Sonntag, Feiertag, Notdienst und Auslöse, so wie es der Arbeits- oder Tarifvertrag
        sagt. Daraus rechnet „Lohnvorbereitung“ für jeden Monat die Stunden und Tage. Ein leeres
        Feld heißt kein Zuschlag.
      </SettingsText>
      {history.isPending ? (
        <SettingsText muted>Wird geladen.</SettingsText>
      ) : history.isError ? (
        <SettingsText muted>Die Einstellungen kamen nicht an.</SettingsText>
      ) : (
        <Form periods={history.data} mayWrite={mayWrite} />
      )}
    </SettingsPage>
  )
}
