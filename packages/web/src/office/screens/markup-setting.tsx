import { basisPointsFrom, type IsoDate, markupLabel } from '@opengewerk/domain'
import { Button, Field, Panel } from '@opengewerk/platform-web'
import { date, today } from '@opengewerk/platform-web/format'
import {
  AsRead,
  Saved,
  SettingsHistory,
  SettingsPage,
  SettingsState,
  SettingsText,
} from '@opengewerk/platform-web/office'
import { readAnew, useFollowingDraft } from '@opengewerk/platform-web/session'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState } from 'react'

import { useMay } from '../../app/queries.js'
import { useToday } from '../../app/today.js'
import {
  latestPeriod,
  overSeen,
  parameterHistory,
  type ParameterPeriod,
  readWhereChanged,
  setParameter,
} from '../../session/parameters.js'
import { History, proposedFrom } from './taxes.js'

/** The setting this screen changes: the markup on material of the whole business (#463). */
export const markupSetting = 'material.markup_basis_points'

/** Whether that markup also comes on the metal surcharge of a cable (#462). */
export const metalSetting = 'material.markup_on_metal'

/** A markup as its field holds it. */
const asTyped = (basisPoints: number) => String(basisPoints / 100).replace('.', ',')

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

/**
 * The markup on material for the whole business (#463): what comes on an
 * article's purchase price to make its selling price, unless its supplier or
 * the article has its own. Without one no selling price comes from a purchase
 * price at all.
 *
 * Set from today on like the other settings; the selling prices that follow
 * the purchase price are worked out anew in the background from that day,
 * fixed ones stay and no document changes. Only the owner changes it; the
 * office sees it with nothing to press, as the payment term.
 */
export function MarkupSettingScreen() {
  const history = useQuery({ queryKey: ['parameters'], queryFn: parameterHistory })
  const mayWrite = useMay('settings.write')

  return (
    <SettingsPage
      active="aufschlag"
      title="Aufschlag auf Material"
      sub="Wie aus dem Einkaufspreis eines Artikels sein Verkaufspreis wird."
    >
      <AsRead asked={history} otherwise="Die Einstellungen kamen nicht an." locked={mayWrite}>
        {(periods) => (
          <>
            <MarkupSection
              periods={periods.filter((period) => period.key === markupSetting)}
              mayWrite={mayWrite}
            />
            <MetalSection
              periods={periods.filter((period) => period.key === metalSetting)}
              mayWrite={mayWrite}
            />
          </>
        )}
      </AsRead>
      <Panel title="Gut zu wissen" roomy>
        <div className="flex flex-col gap-2">
          <SettingsText>
            Ohne Aufschlag entsteht aus einem Einkaufspreis kein Verkaufspreis. Die Vorschau eines
            Imports sagt es, bevor übernommen wird.
          </SettingsText>
          <SettingsText muted>
            Einkaufspreis, Metallpreis und Aufschlag sehen Inhaber und Büro. Sie stehen nie im
            Druck, in der E-Rechnung oder auf der Baustelle.
          </SettingsText>
        </div>
      </Panel>
    </SettingsPage>
  )
}

function MarkupSection({
  periods,
  mayWrite,
}: {
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const queries = useQueryClient()
  const standing = latestPeriod(periods)
  // Untouched it shows what applies by now, also where somebody else set it meanwhile.
  const [{ typed }, setDraft, kept, saved] = useFollowingDraft({
    typed: standing === null ? '' : asTyped(standing.value),
  })
  const [trouble, setTrouble] = useState<string | null>(null)

  const from = proposedFrom(periods, useToday())
  const read = basisPointsFrom(typed)
  const problem = typed.trim() === '' || 'basisPoints' in read ? null : read.problem
  const unchanged = 'basisPoints' in read && read.basisPoints === standing?.value

  const save = useMutation({
    // Kept at once, so that it is said to be saved also where reading it anew fails.
    mutationFn: async (change: Parameters<typeof setParameter>[0]) => {
      await setParameter(change)

      return kept({ typed }, { typed: asTyped(change.value) })
    },
    onSuccess: async (nowRead) => {
      setTrouble(null)

      await readAnew(queries, ['parameters'])
      nowRead()
    },
    onError: async (error, change) => {
      setTrouble(saidWhy(error, 'Der Aufschlag ließ sich nicht speichern.'))

      if (await readWhereChanged(queries, error, change)) {
        setTrouble(null)
        // What stands is read already.
        kept({ typed }, { typed: asTyped(change.value) })()
      }
    },
  })

  return (
    <Panel title="Aufschlag auf Material" roomy>
      <div className="flex flex-col gap-3">
        <SettingsText>
          Auf den Einkaufspreis eines Artikels kommt dieser Aufschlag, und daraus entsteht sein
          Verkaufspreis. Ein Lieferant und ein Artikel können einen eigenen haben; dann gilt der
          engere, zuerst der des Artikels, dann der des Lieferanten.
        </SettingsText>

        <SettingsState>
          {standing === null
            ? 'Noch kein Aufschlag eingestellt.'
            : `${markupLabel(standing.value)} seit dem ${date(standing.validFrom)}.`}
        </SettingsState>

        {periods.length > 0 ? (
          <SettingsHistory
            items={[...periods]
              .sort((left, right) => right.validFrom.localeCompare(left.validFrom))
              .map((period) => `Ab ${date(period.validFrom)}: ${markupLabel(period.value)}`)}
          />
        ) : null}

        {mayWrite ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()

              if ('basisPoints' in read) {
                const { basisPoints } = read

                save.mutate(
                  overSeen(periods, {
                    key: markupSetting,
                    // The day of saving, not the one the page was opened on.
                    from: proposedFrom(periods, today() as IsoDate),
                    value: basisPoints,
                    note: null,
                  }),
                )
              }
            }}
          >
            <div>
              <Field
                label="Aufschlag"
                className="sm:max-w-[160px]"
                name="markup"
                inputMode="decimal"
                numeric
                required
                unit="%"
                value={typed}
                // Typed while it is being saved, it would stand there as saved.
                readOnly={save.isPending}
                onChange={(event) => {
                  setDraft({ typed: event.target.value })
                }}
                {...(problem === null ? {} : { problem })}
                hint={
                  `Gilt ab dem ${date(from)}. Die Verkaufspreise, die dem Einkaufspreis folgen, ` +
                  'rechnen sich ab dann neu; feste Verkaufspreise bleiben, und kein Beleg ändert sich.'
                }
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                tone="primary"
                icon={Check}
                disabled={save.isPending || !('basisPoints' in read) || unchanged}
              >
                {save.isPending ? 'Einen Moment' : 'Speichern'}
              </Button>
              {saved && trouble === null ? (
                <Saved>Gespeichert. Die Verkaufspreise rechnen sich im Hintergrund neu.</Saved>
              ) : null}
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

/**
 * Whether the markup also comes on the metal surcharge (#462), for the whole
 * business; a supplier and an article may say otherwise. Off until somebody
 * switches it on (decided on 28.09.2026), and switched like every other
 * setting that is on or off, from a day on.
 */
function MetalSection({
  periods,
  mayWrite,
}: {
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const queries = useQueryClient()
  const [trouble, setTrouble] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const standing = latestPeriod(periods)
  const on = standing?.value === 1
  const from = proposedFrom(periods, useToday())

  const isSaved = () => {
    setTrouble(null)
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
      setTrouble(saidWhy(error, 'Die Einstellung ließ sich nicht speichern.'))

      if (await readWhereChanged(queries, error, sent)) {
        isSaved()
      }
    },
  })

  return (
    <Panel title="Metallzuschlag" roomy>
      <div className="flex flex-col gap-3">
        <SettingsText>
          Ein Kabel trägt im Einkaufspreis sein Metall zu einer Basis. Liegt der Metallpreis des
          Lieferanten am Belegdatum darüber, kommt der Unterschied als Metallzuschlag in den
          Einzelpreis der Position. Ein Lieferant und ein Artikel können es anders halten.
        </SettingsText>

        <SettingsState>
          {on && standing !== null
            ? `An seit dem ${date(standing.validFrom)}: auch auf den Metallzuschlag kommt der Aufschlag.`
            : 'Aus: der Metallzuschlag geht ohne Aufschlag in den Einzelpreis.'}
        </SettingsState>

        <History periods={periods} stated="an" notStated="aus" />

        {mayWrite ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              disabled={change.isPending}
              onClick={() => {
                setSaved(false)
                change.mutate(
                  overSeen(periods, {
                    key: metalSetting,
                    // The day of saving, not the one the page was opened on.
                    from: proposedFrom(periods, today() as IsoDate),
                    value: on ? 0 : 1,
                    note: null,
                  }),
                )
              }}
            >
              {change.isPending ? 'Einen Moment' : on ? 'Ausschalten' : 'Einschalten'}
            </Button>
            <SettingsText muted>Gilt ab dem {date(from)} für jede neue Position.</SettingsText>
            {saved ? <Saved /> : null}
          </div>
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
