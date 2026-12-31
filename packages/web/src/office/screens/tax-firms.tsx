import {
  taxFirmProblem,
  type TaxFirmScope,
  taxFirmScopes,
  taxFirmScopeWords,
} from '@opengewerk/domain'
import {
  Button,
  Confirm,
  CopyButton,
  Dialog,
  DialogActions,
  Field,
  Panel,
  Status,
} from '@opengewerk/platform-web'
import {
  FromBefore,
  missing,
  NoteBox,
  SettingsPage,
  SettingsText,
} from '@opengewerk/platform-web/office'
import { isRefusedForGood } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Pencil, Plus, Unplug } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { useMay } from '../../app/queries.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  changeTaxFirmScopes,
  cutTaxFirm,
  inviteTaxFirm,
  type TaxFirm,
  type TaxFirmInvitation,
  taxFirms,
  taxFirmsKey,
} from '../../session/tax-firms.js'

/**
 * The tax firms that read along from their own hub (#351): invited with a
 * code, changed in what they may see, and cut.
 */

function standOf(firm: TaxFirm) {
  switch (firm.state) {
    case 'invited':
      return <Status tone="waiting">{`Eingeladen bis ${berlinMoment(firm.invitedUntil)}`}</Status>
    case 'lapsed':
      return <Status tone="neutral">Einladung abgelaufen</Status>
    case 'connected':
      return <Status tone="done">Verbunden</Status>
    case 'idle':
      return <Status tone="neutral">Nach 90 Tagen ohne Verbindung abgelaufen</Status>
    case 'ended':
      return (
        <Status tone={firm.endedBecause === 'copied' ? 'conflict' : 'neutral'}>
          {firm.endedBecause === 'copied' ? 'Gesperrt' : 'Getrennt'}
        </Status>
      )
  }
}

export function TaxFirmsScreen() {
  const may = useMay('tax_firm.manage')
  const queries = useQueryClient()
  const asked = useQuery({ queryKey: taxFirmsKey, queryFn: taxFirms, enabled: may })
  const [inviting, setInviting] = useState(false)
  const [changing, setChanging] = useState<TaxFirm | null>(null)
  const [cutting, setCutting] = useState<TaxFirm | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const again = () => queries.invalidateQueries({ queryKey: taxFirmsKey })

  async function cut(firm: TaxFirm): Promise<void> {
    setBusy(true)
    setProblem(null)

    try {
      await cutTaxFirm(firm.id)
    } catch (error) {
      setProblem(sentenceOf(error))
    } finally {
      setBusy(false)
      setCutting(null)
      void again()
    }
  }

  return (
    <SettingsPage
      active="steuerberater"
      title="Steuerberater"
      sub="Kanzleien, die mit OpenGewerk Kanzlei arbeiten und die Buchhaltung dieses Betriebs lesen dürfen."
    >
      {!may ? (
        <SettingsText muted>Kanzleien verbindet der Inhaber.</SettingsText>
      ) : asked.data === undefined || missing(asked) ? (
        <div className="flex flex-col items-start gap-3">
          <SettingsText muted>
            {asked.isError ? sentenceOf(asked.error) : 'Wird geladen.'}
          </SettingsText>
          {/* It stays while it asks again: whoever goes by the keyboard is still on it. */}
          {asked.errorUpdateCount > 0 && !isRefusedForGood(asked.error) ? (
            <Button size="small" onClick={() => void asked.refetch()}>
              Noch einmal laden
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <FromBefore asked={asked} />
          <Panel title="Kanzlei verbinden" roomy>
            <div className="flex flex-col items-start gap-3">
              <SettingsText>
                Die Kanzlei kommt mit einem Code herein, und der Betrieb legt fest, was sie sehen
                darf. Sie liest nur und ändert nichts. Was sie abruft, steht im{' '}
                <Link
                  to="/einstellungen/zugriffe"
                  className="text-copper-text underline underline-offset-2"
                >
                  Zugriffsprotokoll
                </Link>
                . Arbeitet die Kanzlei ohne OpenGewerk Kanzlei, bekommt sie unter{' '}
                <Link
                  to="/einstellungen/zugaenge"
                  className="text-copper-text underline underline-offset-2"
                >
                  Zugänge
                </Link>{' '}
                einen eigenen Zugang mit der Rolle Steuerberater.
              </SettingsText>
              <Button
                tone="primary"
                icon={Plus}
                onClick={() => {
                  setInviting(true)
                }}
              >
                Kanzlei einladen
              </Button>
            </div>
          </Panel>
          {problem === null ? null : (
            <p role="alert" className="m-0 text-[14px] text-conflict">
              {problem}
            </p>
          )}
          {asked.data.map((firm) => (
            <Panel key={firm.id} title={firm.name} roomy>
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  {standOf(firm)}
                  <span className="text-[13px] text-ink-muted">
                    {firm.lastAccessAt === null
                      ? 'Noch nichts abgerufen'
                      : `Zuletzt abgerufen: ${berlinMoment(firm.lastAccessAt)}`}
                  </span>
                </div>
                {firm.endedBecause === 'copied' ? (
                  <NoteBox tone="conflict">
                    Ein verbrauchter Code oder Zugangsschlüssel dieser Kanzlei kam noch einmal. Das
                    deutet auf eine Kopie hin, deshalb ist die Verbindung gesperrt. Sprich mit der
                    Kanzlei und lade sie danach neu ein.
                  </NoteBox>
                ) : null}
                <SettingsText>
                  {`Darf sehen: ${firm.scopes.map((scope) => taxFirmScopeWords[scope].label).join(', ')}`}
                </SettingsText>
                {firm.state === 'ended' ? null : (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="small"
                      icon={Pencil}
                      disabled={busy}
                      aria-label={`Freigaben ändern, ${firm.name}`}
                      onClick={() => {
                        setChanging(firm)
                      }}
                    >
                      Freigaben ändern
                    </Button>
                    <Button
                      size="small"
                      icon={Unplug}
                      disabled={busy}
                      aria-label={`${firm.connectedAt === null ? 'Einladung zurücknehmen' : 'Trennen'}, ${firm.name}`}
                      onClick={() => {
                        setCutting(firm)
                      }}
                    >
                      {firm.connectedAt === null ? 'Einladung zurücknehmen' : 'Trennen'}
                    </Button>
                  </div>
                )}
              </div>
            </Panel>
          ))}
        </>
      )}
      <Confirm
        open={cutting !== null}
        title={cutting?.connectedAt === null ? 'Einladung zurücknehmen?' : 'Kanzlei trennen?'}
        confirm={cutting?.connectedAt === null ? 'Zurücknehmen' : 'Trennen'}
        busy={busy}
        onCancel={() => {
          setCutting(null)
        }}
        onConfirm={() => {
          if (cutting !== null) {
            void cut(cutting)
          }
        }}
      >
        {cutting?.connectedAt === null
          ? 'Der Code gilt danach nicht mehr.'
          : 'Die Kanzlei sieht ab sofort nichts mehr. Für eine neue Verbindung braucht sie einen neuen Code.'}
      </Confirm>
      {inviting ? (
        <Invite
          onClose={() => {
            setInviting(false)
            void again()
          }}
        />
      ) : null}
      {changing === null ? null : (
        <Scopes
          firm={changing}
          onClose={() => {
            setChanging(null)
            void again()
          }}
        />
      )}
    </SettingsPage>
  )
}

/** What a firm may see, each with a sentence about it. */
function ScopeChoice({
  chosen,
  disabled,
  onChange,
}: {
  readonly chosen: readonly TaxFirmScope[]
  /** While what was chosen is on its way: another choice would go nowhere. */
  readonly disabled: boolean
  readonly onChange: (scopes: readonly TaxFirmScope[]) => void
}) {
  return (
    <fieldset disabled={disabled} className="m-0 flex flex-col gap-2.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[13px] font-semibold">Was die Kanzlei sehen darf</legend>
      {taxFirmScopes.map((scope) => (
        <label key={scope} className="flex items-start gap-2.5 text-[14px]">
          <input
            type="checkbox"
            className="mt-1"
            checked={chosen.includes(scope)}
            onChange={(event) => {
              onChange(
                taxFirmScopes.filter((each) =>
                  each === scope ? event.target.checked : chosen.includes(each),
                ),
              )
            }}
          />
          <span>
            <span className="block font-semibold">{taxFirmScopeWords[scope].label}</span>
            <span className="block text-[13px] text-ink-muted">
              {taxFirmScopeWords[scope].about}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

function Invite({ onClose }: { readonly onClose: () => void }) {
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<readonly TaxFirmScope[]>(taxFirmScopes)
  const [made, setMade] = useState<TaxFirmInvitation | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()

    const wrong = taxFirmProblem(name, scopes)

    if (wrong !== null) {
      setProblem(wrong)

      return
    }

    setBusy(true)
    setProblem(null)

    try {
      setMade(await inviteTaxFirm(name.trim(), scopes))
    } catch (error) {
      setProblem(sentenceOf(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title="Kanzlei einladen" width={520} onClose={busy ? () => undefined : onClose}>
      {made === null ? (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            void submit(event)
          }}
        >
          <Field
            label="Name der Kanzlei"
            starred
            readOnly={busy}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setProblem(null)
            }}
          />
          <ScopeChoice
            chosen={scopes}
            disabled={busy}
            onChange={(next) => {
              setScopes(next)
              setProblem(null)
            }}
          />
          {problem === null ? null : (
            <p role="alert" className="m-0 text-body font-semibold text-conflict">
              {problem}
            </p>
          )}
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>
              Abbrechen
            </Button>
            <Button type="submit" tone="primary" disabled={busy}>
              Code erzeugen
            </Button>
          </DialogActions>
        </form>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="m-0 text-[14px] leading-normal">
            {`Gib Code und Adresse an ${name.trim()} weiter. Der Code gilt einmal und bis ${berlinMoment(made.until)}. Er wird nur jetzt angezeigt.`}
          </p>
          <Shown label="Einladungscode" value={made.code} />
          <Shown label="Adresse" value={made.address} />
          <DialogActions>
            <Button tone="primary" onClick={onClose}>
              Fertig
            </Button>
          </DialogActions>
        </div>
      )}
    </Dialog>
  )
}

/** A value somebody hands on, with a button that copies it. */
function Shown({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] font-semibold">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        <output
          aria-label={label}
          className="grow rounded-[6px] border border-line bg-surface-sunken px-3 py-2 font-mono text-[14px] [overflow-wrap:anywhere]"
        >
          {value}
        </output>
        <CopyButton size="small" text={value} aria-label={`${label} kopieren`}>
          Kopieren
        </CopyButton>
      </div>
    </div>
  )
}

function Scopes({ firm, onClose }: { readonly firm: TaxFirm; readonly onClose: () => void }) {
  const [scopes, setScopes] = useState<readonly TaxFirmScope[]>(firm.scopes)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()

    const wrong = taxFirmProblem(firm.name, scopes)

    if (wrong !== null) {
      setProblem(`${wrong} Soll die Kanzlei nichts mehr sehen, trenne sie.`)

      return
    }

    setBusy(true)
    setProblem(null)

    try {
      await changeTaxFirmScopes(firm.id, scopes)
      onClose()
    } catch (error) {
      setProblem(sentenceOf(error))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={`Freigaben für ${firm.name}`}
      width={520}
      onClose={busy ? () => undefined : onClose}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <ScopeChoice
          chosen={scopes}
          disabled={busy}
          onChange={(next) => {
            setScopes(next)
            setProblem(null)
          }}
        />
        <p className="m-0 text-[13px] text-ink-muted">Die Änderung gilt sofort.</p>
        {problem === null ? null : (
          <p role="alert" className="m-0 text-body font-semibold text-conflict">
            {problem}
          </p>
        )}
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button type="submit" tone="primary" disabled={busy}>
            Speichern
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
