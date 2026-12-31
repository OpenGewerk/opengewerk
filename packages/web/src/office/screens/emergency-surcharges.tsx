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
import { readAnew, useSaidOf } from '@opengewerk/platform-web/session'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState } from 'react'

import { useMay } from '../../app/queries.js'
import { useToday } from '../../app/today.js'
import {
  keptAllTheSame,
  latestPeriod,
  overSeen,
  parameterHistory,
  type ParameterPeriod,
  setParametersTogether,
} from '../../session/parameters.js'
import { appliesSince } from './applies-since.js'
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
  const standingAmount =
    standingMode === 'percent'
      ? String((percent?.value ?? 0) / 100).replace('.', ',')
      : flat && flat.value > 0
        ? (flat.value / 100).toFixed(2).replace('.', ',')
        : ''
  // Only what is typed here: the rest shows what applies, also once somebody else
  // has changed it, and is not written over with what was there before (#1370).
  // The way goes with the amount, which would mean something else the other way.
  const [own, setOwn] = useState<{ readonly mode: Mode; readonly typed: string } | null>(null)
  const { mode, typed } = own ?? { mode: standingMode, typed: standingAmount }
  const night = kind === 'night'
  const fromPeriod = latestPeriod(
    periods.filter((period) => period.key === 'emergency.night_from_minute'),
  )
  const untilPeriod = latestPeriod(
    periods.filter((period) => period.key === 'emergency.night_until_minute'),
  )
  const standingFrom = clock(fromPeriod?.value ?? defaultNight.fromMinute)
  const standingUntil = clock(untilPeriod?.value ?? defaultNight.untilMinute)
  const [ownFrom, setOwnFrom] = useState<string | null>(null)
  const [ownUntil, setOwnUntil] = useState<string | null>(null)
  const nightFrom = ownFrom ?? standingFrom
  const nightUntil = ownUntil ?? standingUntil
  const [trouble, setTrouble] = useState<string | null>(null)
  const [working, setWorking] = useState(false)

  const relevant = periods.filter(
    (period) =>
      period.key === key(kind, 'flat') ||
      period.key === key(kind, 'percent') ||
      (night && period.key.startsWith('emergency.night_')),
  )
  // The day it applies from, as it was sent: the next change begins later. Said of
  // what stands here, and not beside what somebody else has set since.
  const [saved, say, settled] = useSaidOf<IsoDate>(
    JSON.stringify(
      [flat, percent, ...(night ? [fromPeriod, untilPeriod] : [])].map((period) => period?.id),
    ),
  )
  const now = useToday()
  const standing =
    standingMode === 'percent' && percent
      ? `${markupLabel(percent.value)} auf die Arbeitszeit ${appliesSince(percent, now)}.`
      : flat && flat.value > 0
        ? `${euros(flat.value)} je Einsatz ${appliesSince(flat, now)}.`
        : 'Noch kein Zuschlag eingestellt.'

  async function save() {
    setTrouble(null)
    say(null)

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

    let kept = false
    let refused: unknown = null

    setWorking(true)

    const setting = (sent: TenantParameterKey, value: number) =>
      overSeen(relevant, { key: sent, from, value, note: null })
    // All of it or nothing: one way kept without the other gone would charge both.
    const settings = [
      setting(key(kind, mode), amount),
      setting(key(kind, mode === 'flat' ? 'percent' : 'flat'), 0),
      ...(startsAt !== null && endsAt !== null
        ? [
            setting('emergency.night_from_minute', startsAt),
            setting('emergency.night_until_minute', endsAt),
          ]
        : []),
    ]

    try {
      await setParametersTogether(settings)

      kept = true
      say(from, 'change')
    } catch (error) {
      refused = error
      setTrouble(saidWhy(error, 'Der Zuschlag ließ sich nicht speichern.'))
    } finally {
      // Also where it failed: somebody else may have set it, and an answer that
      // was lost on its way does not say whether it was kept.
      await readAnew(queries, ['parameters'])

      if (!kept && keptAllTheSame(queries, refused, settings)) {
        kept = true
        setTrouble(null)
        say(from, 'change')
      }

      // What applies now is what was typed. Refused, it stays, beside what applies.
      if (kept) {
        setOwn(null)
        setOwnFrom(null)
        setOwnUntil(null)

        const read = queries.getQueryData<readonly ParameterPeriod[]>(['parameters']) ?? periods

        settled(
          settings.every(({ key: sent, value }) => {
            const now = latestPeriod(read.filter((period) => period.key === sent))

            return now === null ? value === 0 : now.value === value && now.validFrom === from
          }),
        )
      }

      setWorking(false)
    }
  }

  return (
    <Panel title={emergencyKindLabel[kind]} roomy>
      <div className="flex flex-col gap-3">
        <SettingsState>
          {night
            ? `${standing} Als Nacht gilt ${standingFrom} bis ${standingUntil} Uhr.`
            : standing}
        </SettingsState>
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
                say(null)
                setOwn({ mode: value, typed: '' })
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
                    say(null)
                    setOwn({ mode, typed: event.target.value })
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
                        say(null)
                        setOwnFrom(event.target.value)
                      }}
                    />
                  </div>
                  <div className="w-[120px]">
                    <Field
                      label="bis"
                      value={nightUntil}
                      readOnly={working}
                      onChange={(event) => {
                        say(null)
                        setOwnUntil(event.target.value)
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
