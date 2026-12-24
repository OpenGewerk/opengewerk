import {
  basisPointsFrom,
  defaultNight,
  type EmergencyKind,
  emergencyKindLabel,
  emergencyKinds,
  type IsoDate,
  markupLabel,
  type TenantParameterKey,
} from '@opengewerk/domain'
import { Button, Choice, Field, Panel } from '@opengewerk/platform-web'
import { date, euros, parseEuros, today } from '@opengewerk/platform-web/format'
import { AsRead, SettingsPage, SettingsState, SettingsText } from '@opengewerk/platform-web/office'
import { readAnew } from '@opengewerk/platform-web/session'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState } from 'react'

import { useMay } from '../../app/queries.js'
import {
  latestPeriod,
  overSeen,
  parameterHistory,
  type ParameterPeriod,
  setParameter,
} from '../../session/parameters.js'
import { proposedFrom } from './taxes.js'

/**
 * What an emergency call costs the customer extra (#293, Feature-Gliederung
 * 4.1): for the night, the weekend and public holidays a flat amount or a
 * percentage of the working time, and when the night begins and ends. Board
 * "Einstellungen, Notdienstzuschläge" of the canvas, version 125.
 *
 * Settings of the business from a day on, like the markup on material: the
 * invoice out of the report of a call takes what applied on the day of the
 * call. Saving sets the other of flat amount and percentage to nothing, from
 * the same day, so that a kind never has both.
 */

type Mode = 'flat' | 'percent'

function key(kind: EmergencyKind, mode: Mode): TenantParameterKey {
  return `emergency.${kind}_${mode === 'flat' ? 'flat_cents' : 'basis_points'}` as TenantParameterKey
}

function saidWhy(error: unknown, otherwise: string): string {
  return error instanceof RequestRefused ? error.message : otherwise
}

function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

function minuteOf(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim())

  if (!match) {
    return null
  }

  const minute = Number(match[1]) * 60 + Number(match[2])

  return Number(match[2]) < 60 && minute < 24 * 60 ? minute : null
}

function KindSection({
  kind,
  periods,
  mayWrite,
}: {
  readonly kind: EmergencyKind
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const queries = useQueryClient()
  const flat = latestPeriod(periods.filter((period) => period.key === key(kind, 'flat')))
  const percent = latestPeriod(periods.filter((period) => period.key === key(kind, 'percent')))
  const standingMode: Mode = (percent?.value ?? 0) > 0 ? 'percent' : 'flat'
  const [mode, setMode] = useState<Mode>(standingMode)
  const [typed, setTyped] = useState(
    standingMode === 'percent'
      ? String((percent?.value ?? 0) / 100).replace('.', ',')
      : flat && flat.value > 0
        ? (flat.value / 100).toFixed(2).replace('.', ',')
        : '',
  )
  const night = kind === 'night'
  const fromPeriod = latestPeriod(
    periods.filter((period) => period.key === 'emergency.night_from_minute'),
  )
  const untilPeriod = latestPeriod(
    periods.filter((period) => period.key === 'emergency.night_until_minute'),
  )
  const [nightFrom, setNightFrom] = useState(clock(fromPeriod?.value ?? defaultNight.fromMinute))
  const [nightUntil, setNightUntil] = useState(
    clock(untilPeriod?.value ?? defaultNight.untilMinute),
  )
  const [trouble, setTrouble] = useState<string | null>(null)
  // The day it applies from, as it was sent: the next change begins later.
  const [saved, setSaved] = useState<IsoDate | null>(null)
  const [working, setWorking] = useState(false)

  const relevant = periods.filter(
    (period) =>
      period.key === key(kind, 'flat') ||
      period.key === key(kind, 'percent') ||
      (night && period.key.startsWith('emergency.night_')),
  )
  const standing =
    standingMode === 'percent' && percent
      ? `${markupLabel(percent.value)} auf die Arbeitszeit seit dem ${date(percent.validFrom)}.`
      : flat && flat.value > 0
        ? `${euros(flat.value)} je Einsatz seit dem ${date(flat.validFrom)}.`
        : 'Noch kein Zuschlag eingestellt.'

  async function save() {
    setTrouble(null)
    setSaved(null)

    const amount =
      typed.trim() === ''
        ? 0
        : mode === 'flat'
          ? parseEuros(typed)
          : (() => {
              const read = basisPointsFrom(typed)

              return 'basisPoints' in read ? read.basisPoints : null
            })()

    if (amount === null) {
      setTrouble(
        mode === 'flat'
          ? 'Der Betrag ist eine Zahl in Euro, zum Beispiel 45,00.'
          : 'Der Aufschlag ist ein Prozentsatz, zum Beispiel 50.',
      )

      return
    }

    const startsAt = night ? minuteOf(nightFrom) : null
    const endsAt = night ? minuteOf(nightUntil) : null

    if (night && (startsAt === null || endsAt === null)) {
      setTrouble('Beginn und Ende der Nacht sind Uhrzeiten wie 20:00.')

      return
    }

    // The day of saving, not the one the page was opened on.
    const from = proposedFrom(relevant, today() as IsoDate)

    setWorking(true)

    try {
      const send = (sent: TenantParameterKey, value: number) =>
        setParameter(overSeen(relevant, { key: sent, from, value, note: null }))

      await send(key(kind, mode), amount)
      await send(key(kind, mode === 'flat' ? 'percent' : 'flat'), 0)

      if (night && startsAt !== null && endsAt !== null) {
        await send('emergency.night_from_minute', startsAt)
        await send('emergency.night_until_minute', endsAt)
      }

      setSaved(from)
    } catch (error) {
      setTrouble(saidWhy(error, 'Der Zuschlag ließ sich nicht speichern.'))
    } finally {
      // Also where it stopped in between: what was kept by then is not sent a
      // second time from the same day.
      await readAnew(queries, ['parameters'])
      setWorking(false)
    }
  }

  return (
    <Panel title={emergencyKindLabel[kind]} roomy>
      <div className="flex flex-col gap-3">
        <SettingsState>{standing}</SettingsState>
        {mayWrite ? (
          <>
            <Choice
              label="Art"
              value={mode}
              // Changed while it is being saved, it would stand there as saved.
              disabled={working}
              options={[
                {
                  value: 'flat',
                  label: 'Pauschale je Einsatz',
                  note: 'Eine Position mit diesem Betrag.',
                },
                {
                  value: 'percent',
                  label: 'Aufschlag auf die Arbeitszeit',
                  note: 'Ein Prozentsatz der Positionen in Stunden.',
                },
              ]}
              onChange={(value) => {
                setSaved(null)
                setMode(value)
                setTyped('')
              }}
            />
            <div className="flex flex-wrap gap-3">
              <div className="w-[200px]">
                <Field
                  label={mode === 'flat' ? 'Betrag in €' : 'Aufschlag in %'}
                  numeric
                  value={typed}
                  hint="Leer heißt kein Zuschlag."
                  readOnly={working}
                  onChange={(event) => {
                    setSaved(null)
                    setTyped(event.target.value)
                  }}
                />
              </div>
              {night ? (
                <>
                  <div className="w-[120px]">
                    <Field
                      label="Nacht von"
                      value={nightFrom}
                      readOnly={working}
                      onChange={(event) => {
                        setSaved(null)
                        setNightFrom(event.target.value)
                      }}
                    />
                  </div>
                  <div className="w-[120px]">
                    <Field
                      label="bis"
                      value={nightUntil}
                      readOnly={working}
                      onChange={(event) => {
                        setSaved(null)
                        setNightUntil(event.target.value)
                      }}
                    />
                  </div>
                </>
              ) : null}
            </div>
            {trouble ? (
              <p role="alert" className="text-[13px] font-semibold text-conflict">
                {trouble}
              </p>
            ) : null}
            {saved ? (
              <p role="status" className="text-[13px] text-done">
                {`Gespeichert, gilt ab dem ${date(saved)}.`}
              </p>
            ) : null}
            <div>
              <Button
                tone="primary"
                icon={Check}
                disabled={working}
                onClick={() => {
                  void save()
                }}
              >
                Speichern
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </Panel>
  )
}

export function EmergencySurchargesScreen() {
  const history = useQuery({ queryKey: ['parameters'], queryFn: parameterHistory })
  const mayWrite = useMay('settings.write')

  return (
    <SettingsPage
      active="notdienst"
      title="Notdienstzuschläge"
      sub="Was ein Notdiensteinsatz den Kunden zusätzlich kostet."
    >
      <Panel roomy>
        <div className="flex flex-col gap-2">
          <SettingsText>
            Ein Notdiensteinsatz ist ein Serviceeinsatz mit dem Zeitpunkt, zu dem der Kunde
            angerufen hat: angelegt in der Bereitschaft, oder im Büro so gekennzeichnet. Die
            Rechnung aus seinem Regiebericht bekommt den Zuschlag als eigene Position, an einem
            Feiertag den für Feiertage, am Wochenende den für das Wochenende, sonst nachts den für
            die Nacht.
          </SettingsText>
          <SettingsText muted>
            Was die Mitarbeiter dafür bekommen, steht unter „Lohnzuschläge“.
          </SettingsText>
        </div>
      </Panel>
      <AsRead asked={history} otherwise="Die Einstellungen kamen nicht an." locked={mayWrite}>
        {(periods) =>
          emergencyKinds.map((kind) => (
            <KindSection key={kind} kind={kind} periods={periods} mayWrite={mayWrite} />
          ))
        }
      </AsRead>
    </SettingsPage>
  )
}
