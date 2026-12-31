import {
  defaultPaymentTermDays,
  type IsoDate,
  paymentTermLabel,
  paymentTermProblem,
} from '@opengewerk/domain'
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
import { appliesSince } from './applies-since.js'
import { proposedFrom } from './taxes.js'
import { TransferCodeSection, transferCodeSetting } from './transfer-code-setting.js'

/** The setting this screen changes: the payment term of every document without its own. */
export const paymentTermSetting = 'invoice.payment_term_days'

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

/**
 * The payment term the business had set on a day, or the default before it
 * set any. The same reading the server does for a document of that date.
 */
export function paymentTermOn(periods: readonly ParameterPeriod[], on: string): number {
  const period = periods.find(
    (candidate) =>
      candidate.key === paymentTermSetting &&
      candidate.validFrom <= on &&
      (candidate.validUntil === null || candidate.validUntil >= on),
  )

  return period?.value ?? defaultPaymentTermDays
}

/**
 * What a days field holds, as a number, or the sentence why it is none. Empty
 * is a problem here; on a document it means the setting applies, and the head
 * of the document asks before it comes this far.
 */
export function daysFrom(input: string): { readonly days: number } | { readonly problem: string } {
  const typed = input.trim()
  const days = typed === '' ? Number.NaN : Number(typed)
  const problem = paymentTermProblem(days)

  return problem === null ? { days } : { problem }
}

/**
 * How many days a customer has to pay, for every document of this business
 * that does not state a term of its own.
 *
 * Set from a day onwards like the other settings, and never for a day in the
 * past: a document reads the term of its own date, so what was written before
 * the change keeps the term it was written under. A quote, an estimate and an
 * order confirmation print the days, an invoice the day payment is due.
 *
 * Only the owner changes it; the office sees it with nothing to press, like
 * the letterhead.
 */
export function PaymentTermScreen() {
  const history = useQuery({ queryKey: ['parameters'], queryFn: parameterHistory })
  const mayWrite = useMay('settings.write')

  return (
    <SettingsPage
      active="zahlungsziel"
      title="Zahlungsziel"
      sub="Wie viel Zeit Kunden zum Bezahlen haben."
    >
      <AsRead asked={history} otherwise="Die Einstellungen kamen nicht an." locked={mayWrite}>
        {(periods) => (
          <>
            <PaymentTermSection
              periods={periods.filter((period) => period.key === paymentTermSetting)}
              mayWrite={mayWrite}
            />
            <TransferCodeSection
              periods={periods.filter((period) => period.key === transferCodeSetting)}
              mayWrite={mayWrite}
            />
          </>
        )}
      </AsRead>
    </SettingsPage>
  )
}

function PaymentTermSection({
  periods,
  mayWrite,
}: {
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const queries = useQueryClient()
  const standing = latestPeriod(periods)
  const current = standing?.value ?? defaultPaymentTermDays
  // Untouched it shows what applies by now, also where somebody else set it meanwhile.
  const [{ typed }, setDraft, kept, saved, lost] = useFollowingDraft({ typed: String(current) })
  const [trouble, setTrouble] = useState<string | null>(null)

  const now = useToday()
  const from = proposedFrom(periods, now)
  const read = daysFrom(typed)
  const problem = 'problem' in read ? read.problem : null
  const unchanged = 'days' in read && read.days === current

  const save = useMutation({
    // Kept at once, so that it is said to be saved also where reading it anew fails.
    mutationFn: async (change: Parameters<typeof setParameter>[0]) => {
      await setParameter(change).catch((error: unknown) => {
        lost(error, { typed })
        throw error
      })

      return kept({ typed }, { typed: String(change.value) })
    },
    onSuccess: async (nowRead) => {
      setTrouble(null)

      await readAnew(queries, ['parameters'])
      nowRead()
    },
    onError: async (error, change) => {
      setTrouble(saidWhy(error, 'Das Zahlungsziel ließ sich nicht speichern.'))

      if (await readWhereChanged(queries, error, change)) {
        setTrouble(null)
        // What stands is read already.
        kept({ typed }, { typed: String(change.value) })()
      }
    },
  })

  return (
    <Panel title="Vorgabe für jeden Beleg" roomy>
      <div className="flex flex-col gap-3">
        <SettingsText>
          So viele Tage nach dem Rechnungsdatum hat ein Kunde Zeit zu zahlen. Eine Rechnung nennt
          daraus den Tag, bis zu dem sie bezahlt sein soll; Angebot, Kostenvoranschlag und
          Auftragsbestätigung nennen die Tage. Ein einzelner Beleg kann in seinem Kopf ein eigenes
          Zahlungsziel haben, das dann auch für die Belege gilt, die aus ihm entstehen.
        </SettingsText>

        <SettingsState>
          {standing === null
            ? `${paymentTermLabel(current)}, die Vorgabe von OpenGewerk.`
            : `${paymentTermLabel(current)} ${appliesSince(standing, now)}.`}
        </SettingsState>

        <SettingsHistory
          items={[...periods]
            .sort((left, right) => left.validFrom.localeCompare(right.validFrom))
            .map((period) => `Ab ${date(period.validFrom)}: ${paymentTermLabel(period.value)}`)}
        />

        {mayWrite ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()

              if ('days' in read) {
                const { days } = read

                save.mutate(
                  overSeen(periods, {
                    key: paymentTermSetting,
                    // The day of saving, not the one the page was opened on.
                    from: proposedFrom(periods, today() as IsoDate),
                    value: days,
                    note: null,
                  }),
                )
              }
            }}
          >
            <div>
              <Field
                label="Tage"
                className="sm:max-w-[160px]"
                name="paymentTermDays"
                inputMode="numeric"
                numeric
                required
                value={typed}
                // Typed while it is being saved, it would stand there as saved.
                readOnly={save.isPending}
                onChange={(event) => {
                  setDraft({ typed: event.target.value })
                }}
                {...(problem === null ? {} : { problem })}
                hint={
                  `Gilt ab dem ${date(from)} für jeden Beleg dieses Datums oder später, der kein ` +
                  'eigenes Zahlungsziel hat. 0 heißt sofort zahlbar.'
                }
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                tone="primary"
                icon={Check}
                disabled={save.isPending || problem !== null || unchanged}
              >
                {save.isPending ? 'Einen Moment' : 'Speichern'}
              </Button>
              {saved && trouble === null ? (
                <Saved>
                  Gespeichert. Belege, die vorher datiert sind, behalten ihr Zahlungsziel.
                </Saved>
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
