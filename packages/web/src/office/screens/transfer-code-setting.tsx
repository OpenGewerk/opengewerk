import type { IsoDate } from '@opengewerk/domain'
import { Button, Panel } from '@opengewerk/platform-web'
import { date, today } from '@opengewerk/platform-web/format'
import { Saved, SettingsState, SettingsText } from '@opengewerk/platform-web/office'

import { useToday } from '../../app/today.js'
import { latestPeriod, overSeen, type ParameterPeriod } from '../../session/parameters.js'
import { appliesSince } from './applies-since.js'
import { useSettingSave } from './setting-save.js'
import { History, proposedFrom } from './taxes.js'

/** The setting of this section: whether invoices and reminders carry the QR code (#1468). */
export const transferCodeSetting = 'invoice.transfer_code'

/**
 * Whether the invoices and reminders of the business carry the QR code that
 * fills in the transfer. It is on until somebody switches it off: it needs
 * nothing but the IBAN of the letterhead, and a business that never comes to
 * this screen has it as well. A document reads the setting of its own date.
 */
export function TransferCodeSection({
  periods,
  mayWrite,
}: {
  readonly periods: readonly ParameterPeriod[]
  readonly mayWrite: boolean
}) {
  const standing = latestPeriod(periods)
  const on = standing?.value !== 0
  const now = useToday()
  const from = proposedFrom(periods, now)

  const {
    save: change,
    saved,
    trouble,
    unsay,
  } = useSettingSave(periods, 'Die Einstellung ließ sich nicht speichern.')

  return (
    <Panel title="QR-Code zum Überweisen" roomy>
      <div className="flex flex-col gap-[11px]">
        <SettingsText>
          Auf jeder Rechnung und jeder Mahnung, zu der noch etwas zu zahlen ist, steht neben dem
          Zahlungsziel ein QR-Code. Der Kunde scannt ihn mit der App seiner Bank, und Empfänger,
          IBAN, Betrag und Nummer sind schon eingetragen. Ohne IBAN im Briefkopf gibt es keinen
          Code, und zu einer IBAN außerhalb des Europäischen Wirtschaftsraums, etwa aus der Schweiz,
          gehört auch die BIC. Nimmt das Land nicht am SEPA-Raum teil, gibt es keinen Code.
        </SettingsText>

        <SettingsState>
          {standing === null
            ? 'An, die Vorgabe von OpenGewerk.'
            : `${on ? 'An' : 'Aus'} ${appliesSince(standing, now)}.`}
        </SettingsState>

        <History periods={periods} stated="an" notStated="aus" />

        {mayWrite ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              disabled={change.isPending}
              onClick={() => {
                unsay()
                change.mutate(
                  overSeen(periods, {
                    key: transferCodeSetting,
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
            <SettingsText muted>
              Gilt für Belege ab dem {date(from)}. Was festgeschrieben ist, bleibt, wie es ist.
            </SettingsText>
            {saved ? <Saved /> : null}
          </div>
        ) : null}

        {trouble ? (
          <p role="alert" className="text-[13px] font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
      </div>
    </Panel>
  )
}
