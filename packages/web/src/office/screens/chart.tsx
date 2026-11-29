import type { Chart } from '@opengewerk/domain'
import {
  Button,
  Cell,
  Choice,
  Column,
  Confirm,
  Field,
  Panel,
  type TableCard,
  TablePanel,
} from '@opengewerk/platform-web'
import { Saved, SettingsPage, SettingsState, SettingsText } from '@opengewerk/platform-web/office'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Plus } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { useMay } from '../../app/queries.js'
import {
  chartOfAccounts,
  type ChartView,
  chooseChart,
  createOwnAccount,
  type OwnAccountView,
  removeOwnAccount,
  renameOwnAccount,
} from '../../session/chart.js'

const chartWords: Readonly<Record<Chart, string>> = { skr03: 'SKR03', skr04: 'SKR04' }

const chartOptions = [
  {
    value: 'skr03',
    label: 'SKR03',
    note: 'Die Konten nach dem Ablauf im Betrieb: Erlöse in Klasse 8, Aufwand in den Klassen 3 und 4.',
  },
  {
    value: 'skr04',
    label: 'SKR04',
    note: 'Die Konten nach dem Jahresabschluss: Erlöse in Klasse 4, Aufwand in den Klassen 5 und 6.',
  },
] as const

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

/** A position, or a faint "keine" where the account has none in that report. */
function Place({ text }: { readonly text: string | null }) {
  return text === null ? <span className="text-ink-faint">keine</span> : <>{text}</>
}

function placesOf(account: { euer: string | null; vat?: string | null; bwa: string | null }) {
  return [
    `EÜR: ${account.euer ?? 'keine'}`,
    ...(account.vat === undefined ? [] : [`Voranmeldung: ${account.vat ?? 'keine'}`]),
    `BWA: ${account.bwa ?? 'keine'}`,
  ].join(' · ')
}

/**
 * The chart of accounts of the business (#320): SKR03 or SKR04, the accounts
 * OpenGewerk books in it with their place in the reports, and the business's
 * own accounts.
 *
 * Whoever answers for the business chooses and keeps accounts; the office
 * sees it all with nothing to press, like the taxes.
 */
export function ChartScreen() {
  // No business in the key: changing the business loads the page anew
  // (`location.assign` in the platform's `office/tenants.tsx`), and with it
  // a new cache, as for every screen of the office.
  const view = useQuery({ queryKey: ['chart'], queryFn: chartOfAccounts })
  const mayWrite = useMay('settings.write')

  return (
    <SettingsPage
      active="kontenrahmen"
      title="Kontenrahmen"
      sub="In welchem Kontenrahmen der Betrieb bucht, und seine eigenen Konten."
    >
      <SettingsText muted small>
        Der Kontenrahmen ist das Verzeichnis der Konten, auf die die Buchhaltung bucht. OpenGewerk
        bucht in den Standardkontenrahmen von DATEV, damit die Steuerkanzlei die Buchungen ohne
        Umschlüsseln übernimmt.
      </SettingsText>
      {view.data === undefined ? (
        <SettingsText muted>
          {view.isError ? saidWhy(view.error, 'Der Kontenrahmen kam nicht an.') : 'Wird geladen.'}
        </SettingsText>
      ) : (
        <>
          {/* A later reading that failed keeps what is on screen and its drafts. */}
          {view.isError ? (
            <SettingsText muted small>
              {saidWhy(view.error, 'Der Kontenrahmen ließ sich nicht neu laden.')}
            </SettingsText>
          ) : null}
          <ChoicePanel view={view.data} mayWrite={mayWrite} />
          {view.data.chart === null ? null : (
            <>
              <BookedPanel view={view.data} chart={view.data.chart} />
              <OwnPanel view={view.data} mayWrite={mayWrite} />
              {mayWrite ? <NewOwnPanel /> : null}
            </>
          )}
        </>
      )}
    </SettingsPage>
  )
}

function ChoicePanel({ view, mayWrite }: { readonly view: ChartView; readonly mayWrite: boolean }) {
  const queries = useQueryClient()
  // Only a choice somebody made here; without one the screen follows the server.
  const [draft, setDraft] = useState<Chart | null>(null)
  // A chart the server took while reading it again failed, with the reading it
  // stands against: until the next reading, the server holds this one, not
  // the one the screen read before.
  const [confirmed, setConfirmed] = useState<{ chart: Chart; readAt: number } | null>(null)
  const readAt = queries.getQueryState(['chart'])?.dataUpdatedAt ?? 0
  const current = confirmed !== null && confirmed.readAt === readAt ? confirmed.chart : view.chart
  const picked = draft ?? current
  const [trouble, setTrouble] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const save = useMutation({
    mutationFn: (chart: Chart) => chooseChart(chart),
    onSuccess: async (_answer, chart) => {
      setTrouble(null)
      // Read again rather than take this answer: another change may have
      // answered later and been newer.
      await queries.invalidateQueries({ queryKey: ['chart'] })

      // The choice stays on the screen until the chart is read again; a
      // reading that failed would show the chart from before as the saved one.
      const state = queries.getQueryState(['chart'])

      if (state?.status === 'success') {
        setDraft(null)
        setConfirmed(null)
        setSaved(true)
      } else {
        setConfirmed({ chart, readAt: state?.dataUpdatedAt ?? 0 })
        setTrouble('Der Kontenrahmen ist gespeichert, ließ sich aber nicht neu laden.')
      }
    },
    onError: (error) => {
      setSaved(false)
      setTrouble(saidWhy(error, 'Der Kontenrahmen ließ sich nicht speichern.'))
    },
  })

  return (
    <Panel roomy>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          setSaved(false)

          if (picked !== null) {
            save.mutate(picked)
          }
        }}
      >
        <Choice
          label="Kontenrahmen"
          options={chartOptions}
          value={picked}
          // While a choice is on its way, a newer one would be lost when it lands.
          disabled={!mayWrite || save.isPending}
          onChange={(value) => {
            setDraft(value)
            setSaved(false)
          }}
        />
        <SettingsText muted small>
          Welchen Kontenrahmen der Betrieb nimmt, stimmt er am besten mit seiner Steuerkanzlei ab.
          Wechseln lässt er sich, solange nichts gebucht ist und der Betrieb keine eigenen Konten
          führt.
        </SettingsText>
        <SettingsState>
          {current === null
            ? 'Noch kein Kontenrahmen gewählt.'
            : `Gewählt: ${chartWords[current]}.`}
        </SettingsState>
        {mayWrite ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              tone="primary"
              icon={Check}
              disabled={save.isPending || picked === null || picked === current}
            >
              {save.isPending ? 'Einen Moment' : 'Speichern'}
            </Button>
            {saved ? <Saved>Gespeichert.</Saved> : null}
          </div>
        ) : null}
        {trouble ? (
          <p role="alert" className="text-body font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
      </form>
    </Panel>
  )
}

function BookedPanel({ view, chart }: { readonly view: ChartView; readonly chart: Chart }) {
  const cards: TableCard[] = view.accounts.map((account) => ({
    key: account.number,
    title: `${account.number} ${account.name}`,
    sub: placesOf(account),
  }))

  return (
    <TablePanel
      title="Konten, die OpenGewerk bebucht"
      caption="Konten, die OpenGewerk bebucht"
      cards={cards}
      note={
        `Nummern und Bezeichnungen aus dem DATEV-Kontenrahmen ${chartWords[chart].replace('SKR', 'SKR ')} ` +
        'für 2026. Wohin ein Konto in EÜR und BWA gehört, ergibt sich aus seinem Nummernbereich, ' +
        'in der Voranmeldung aus seiner Steuerautomatik.'
      }
    >
      <thead>
        <tr>
          <Column className="w-[64px]">Konto</Column>
          <Column>Bezeichnung</Column>
          <Column className="w-[190px]">EÜR</Column>
          <Column className="w-[170px]">Voranmeldung</Column>
          <Column className="w-[130px]">BWA</Column>
        </tr>
      </thead>
      <tbody>
        {view.accounts.map((account) => (
          <tr key={account.number}>
            <Cell className="numeric font-semibold">{account.number}</Cell>
            <Cell>{account.name}</Cell>
            <Cell>
              <Place text={account.euer} />
            </Cell>
            <Cell>
              <Place text={account.vat} />
            </Cell>
            <Cell>
              <Place text={account.bwa} />
            </Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

function OwnPanel({ view, mayWrite }: { readonly view: ChartView; readonly mayWrite: boolean }) {
  const queries = useQueryClient()
  const [renaming, setRenaming] = useState<OwnAccountView | null>(null)
  const [name, setName] = useState('')
  const [removing, setRemoving] = useState<OwnAccountView | null>(null)
  const [trouble, setTrouble] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function run(action: () => Promise<ChartView>, fallback: string): Promise<boolean> {
    setBusy(true)

    try {
      await action()
      await queries.invalidateQueries({ queryKey: ['chart'] })
      setTrouble(null)

      return true
    } catch (error) {
      setTrouble(saidWhy(error, fallback))

      return false
    } finally {
      setBusy(false)
    }
  }

  function actions(account: OwnAccountView) {
    if (!mayWrite) {
      return null
    }

    if (renaming?.id === account.id) {
      return (
        <form
          className="flex flex-wrap items-end justify-end gap-1.5"
          onSubmit={(event) => {
            event.preventDefault()
            void run(
              () => renameOwnAccount(account.id, name),
              'Das Konto ließ sich nicht umbenennen.',
            ).then((done) => {
              // The draft is locked while the answer is on its way; the
              // check keeps another row's edit open all the same.
              if (done) {
                setRenaming((current) => (current?.id === account.id ? null : current))
              }
            })
          }}
        >
          <Field
            label={`Neue Bezeichnung für ${account.number}`}
            value={name}
            maxLength={60}
            disabled={busy}
            onChange={(event) => {
              setName(event.target.value)
            }}
            className="w-[220px] max-sm:w-full"
          />
          <Button type="submit" size="small" tone="primary" disabled={busy}>
            Speichern
          </Button>
          <Button
            type="button"
            size="small"
            disabled={busy}
            onClick={() => {
              setRenaming(null)
            }}
          >
            Abbrechen
          </Button>
        </form>
      )
    }

    return (
      <span className="flex justify-end gap-1.5">
        <Button
          size="small"
          disabled={busy}
          onClick={() => {
            setRenaming(account)
            setName(account.name)
          }}
        >
          Umbenennen
        </Button>
        <Button
          size="small"
          disabled={busy}
          onClick={() => {
            setRemoving(account)
          }}
        >
          Entfernen
        </Button>
      </span>
    )
  }

  const cards: TableCard[] = view.own.map((account) => ({
    key: account.id,
    title: `${account.number} ${account.name}`,
    sub: placesOf(account),
    actions: actions(account),
  }))

  return (
    <>
      <TablePanel
        title="Eigene Konten"
        caption="Eigene Konten"
        cards={cards}
        cardsEmpty="Noch kein eigenes Konto."
        note={
          trouble ? (
            <span role="alert" className="font-semibold text-conflict">
              {trouble}
            </span>
          ) : undefined
        }
      >
        <thead>
          <tr>
            <Column className="w-[64px]">Konto</Column>
            <Column>Bezeichnung</Column>
            <Column className="w-[190px]">EÜR</Column>
            <Column className="w-[170px]">Voranmeldung</Column>
            <Column className="w-[130px]">BWA</Column>
            <Column className="w-[210px] text-right">
              <span className="sr-only">Ändern</span>
            </Column>
          </tr>
        </thead>
        <tbody>
          {view.own.length === 0 ? (
            <tr>
              <Cell colSpan={6} className="text-ink-muted">
                Noch kein eigenes Konto.
              </Cell>
            </tr>
          ) : (
            view.own.map((account) => (
              <tr key={account.id}>
                <Cell className="numeric font-semibold">{account.number}</Cell>
                <Cell>{account.name}</Cell>
                <Cell>
                  <Place text={account.euer} />
                </Cell>
                <Cell>
                  <Place text={account.vat} />
                </Cell>
                <Cell>
                  <Place text={account.bwa} />
                </Cell>
                <Cell className="text-right">{actions(account)}</Cell>
              </tr>
            ))
          )}
        </tbody>
      </TablePanel>
      <Confirm
        open={removing !== null}
        title={removing ? `Konto ${removing.number} entfernen?` : 'Konto entfernen?'}
        confirm="Entfernen"
        busy={busy}
        onConfirm={() => {
          if (removing) {
            void run(
              () => removeOwnAccount(removing.id),
              'Das Konto ließ sich nicht entfernen.',
            ).then(() => {
              setRemoving(null)
            })
          }
        }}
        onCancel={() => {
          setRemoving(null)
        }}
      >
        {`„${removing?.name ?? ''}“ verschwindet aus dem Kontenrahmen des Betriebs. Gebucht ist auf eigenen Konten noch nichts.`}
      </Confirm>
    </>
  )
}

function NewOwnPanel() {
  const queries = useQueryClient()
  const [number, setNumber] = useState('')
  const [name, setName] = useState('')
  const [trouble, setTrouble] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function add(event: FormEvent) {
    event.preventDefault()
    setBusy(true)

    try {
      await createOwnAccount(number.trim(), name)
      await queries.invalidateQueries({ queryKey: ['chart'] })
      setTrouble(null)
      setNumber('')
      setName('')
    } catch (error) {
      setTrouble(saidWhy(error, 'Das Konto ließ sich nicht anlegen.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="Eigenes Konto anlegen" roomy>
      <form className="flex flex-col gap-3" onSubmit={(event) => void add(event)}>
        <SettingsText muted small>
          Weitere Konten legt der Betrieb selbst an, unter einer Nummer, die OpenGewerk nicht
          bebucht. Wohin ein eigenes Konto in EÜR und BWA gehört, ergibt sich aus dem Bereich seiner
          Nummer, in der Voranmeldung aus der Steuerautomatik von DATEV, wo es eine gibt.
        </SettingsText>
        <div className="grid gap-3 sm:grid-cols-[160px_minmax(0,1fr)]">
          <Field
            label="Kontonummer"
            name="ownAccountNumber"
            inputMode="numeric"
            numeric
            maxLength={4}
            placeholder="4986"
            value={number}
            disabled={busy}
            hint="Vier Ziffern."
            onChange={(event) => {
              setNumber(event.target.value)
            }}
          />
          <Field
            label="Bezeichnung"
            name="ownAccountName"
            maxLength={60}
            value={name}
            disabled={busy}
            hint="Höchstens 60 Zeichen."
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        </div>
        <div>
          <Button
            type="submit"
            icon={Plus}
            disabled={busy || number.trim() === '' || name.trim() === ''}
          >
            Konto anlegen
          </Button>
        </div>
        {trouble ? (
          <p role="alert" className="text-body font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
      </form>
    </Panel>
  )
}
