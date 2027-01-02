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
import { useSaidOf } from '@opengewerk/platform-web/session'
import { isRefusedForGood, RequestRefused } from '@opengewerk/platform-web/sync'
import {
  notifyManager,
  type QueryClient,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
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
  // One change at a time on the whole screen: each answer is the whole chart,
  // and two on their way could land in either order. Counted in the cache of
  // the queries and not held by the screen, so that it outlasts leaving the
  // screen and coming back while a change is still on its way.
  const lock: Writing = { writing: useIsMutating({ mutationKey: chartWrite }) > 0 }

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
          {/* A later reading that failed, or that waits for the network, keeps
              what is on screen and its drafts, and says so until a reading goes
              through again. */}
          {view.isError || view.isPaused ? (
            <div className="flex flex-wrap items-center gap-3">
              <p role="alert" className="text-body font-semibold text-conflict">
                Der Kontenrahmen ließ sich nicht neu laden; was hier steht, kann veraltet sein.
              </p>
              {/* A choice whose answer got lost can be taken back only once it is
                  read what stands there (#1522). */}
              <Button
                size="small"
                disabled={lock.writing || view.isFetching}
                onClick={() => {
                  void view.refetch()
                }}
              >
                Noch einmal laden
              </Button>
            </div>
          ) : null}
          <ChoicePanel view={view.data} mayWrite={mayWrite} {...lock} />
          {view.data.chart === null ? null : (
            <>
              <BookedPanel view={view.data} chart={view.data.chart} />
              <OwnPanel view={view.data} mayWrite={mayWrite} {...lock} />
              {mayWrite ? <NewOwnPanel chart={view.data.chart} {...lock} /> : null}
            </>
          )}
        </>
      )}
    </SettingsPage>
  )
}

/**
 * Reads the chart again after a change the server took, rather than taking
 * the answer to it: another change, here or in another tab, may have answered
 * later and been newer, and nothing from the server says which is. When the
 * reading fails, the screen keeps what it shows, and the screen itself says
 * that it may be old for as long as reading fails; the chart stays marked as
 * stale and is read again. Changes on this screen go one at a time
 * (`Writing`). Says whether a reading came through: one that failed and one
 * that waits for the network to come back did not, and none does once the
 * cache has let the chart go.
 */
async function readAgain(queries: QueryClient): Promise<boolean> {
  const before = readings(queries)

  // A reading begun before the change may still be on its way, also one that
  // nothing on the screen waits for any longer; it would land with the chart
  // from before and pass for a later one. Called off, its answer is dropped.
  await queries.cancelQueries({ queryKey: ['chart'], exact: true })
  // Read also when the screen was left meanwhile. The reading called off may
  // have been a later one, and without one in its place what the server took
  // would stand for a choice another tab made after it.
  await queries.invalidateQueries({ queryKey: ['chart'], refetchType: 'all' })
  // In line behind the screen, which is told what was read the same way: what is
  // said of the change goes by what the screen shows.
  await new Promise<void>((resolve) => {
    notifyManager.schedule(resolve)
  })

  return readings(queries) > before
}

/**
 * How often the chart on the screen has been read: a count and not a time, so
 * that neither a clock that went back nor two readings in the same millisecond
 * can pass one reading for another.
 */
function readings(queries: QueryClient): number {
  return queries.getQueryState(['chart'])?.dataUpdateCount ?? 0
}

/** The key every change of the chart runs under, which the lock of the screen counts. */
const chartWrite = ['chart', 'write'] as const

/** The lock of the screen: whether a change is on its way. */
interface Writing {
  readonly writing: boolean
}

/**
 * Runs a change of the chart, with what follows it on the screen, as a
 * mutation under `chartWrite`, so that the lock holds until all of it is done.
 */
function useWrite(): (work: () => Promise<void>) => Promise<void> {
  return useMutation({ mutationKey: chartWrite, mutationFn: (work: () => Promise<void>) => work() })
    .mutateAsync
}

/**
 * Where the choice the server took while no reading came through after it is
 * kept: in the cache of the queries and not by the panel, so that it outlasts
 * leaving the screen and coming back, as the lock does. Not under `['chart']`,
 * which reading the chart again would read as well. The next reading that
 * comes through ends it (`keepTook`).
 */
const tookKey = ['chart-took'] as const

/** The clients whose cache already ends what the server took with every reading. */
const endingTook = new WeakSet<QueryClient>()

/**
 * Keeps what the server took, and sees to it that a reading that comes
 * through ends it: also one with the same chart as before, one of a query the
 * cache had let go meanwhile, and one that lands after the screen was left.
 * Watched on the cache of the client, for as long as the client lives, so
 * that no screen has to be open for it.
 */
function keepTook(queries: QueryClient, took: Chart | null): void {
  if (took !== null && !endingTook.has(queries)) {
    endingTook.add(queries)
    queries.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'success' &&
        event.query.queryKey.length === 1 &&
        event.query.queryKey[0] === 'chart'
      ) {
        queries.setQueryData(tookKey, null)
      }
    })
  }

  queries.setQueryData(tookKey, took)
}

function useTook(): readonly [Chart | null, (took: Chart | null) => void] {
  const queries = useQueryClient()
  const { data } = useQuery<Chart | null>({
    queryKey: tookKey,
    queryFn: () => null,
    initialData: null,
    staleTime: Infinity,
    gcTime: Infinity,
  })

  return [
    data,
    (took) => {
      keepTook(queries, took)
    },
  ]
}

function ChoicePanel({
  view,
  mayWrite,
  writing,
}: { readonly view: ChartView; readonly mayWrite: boolean } & Writing) {
  const queries = useQueryClient()
  // Only a choice somebody made here; without one the screen follows the server.
  const [draft, setDraft] = useState<Chart | null>(null)
  // A choice the server took while no reading came through after it: it
  // stands for what the server holds until a later reading speaks for it.
  // Saving it again would send what the server has, going back from it would not.
  const [took, setTook] = useTook()
  const standing = took ?? view.chart
  const picked = draft ?? standing
  const [trouble, setTrouble] = useState<string | null>(null)
  const [saved, say, settled] = useSaidOf<true>(standing ?? '')

  const save = useMutation({
    // What `onSuccess` does is part of the change: the lock holds until the chart is read again.
    mutationKey: chartWrite,
    mutationFn: (chart: Chart) => chooseChart(chart),
    onSuccess: async (_answer, chart) => {
      setTrouble(null)
      say(true, 'change')

      const through = await readAgain(queries)

      setTook(through ? null : chart)
      setDraft(null)

      // Not read, it is the one the server took.
      if (through) {
        settled(queries.getQueryData<ChartView>(['chart'])?.chart === chart)
      }
    },
    onError: async (error) => {
      say(null)
      setTrouble(saidWhy(error, 'Der Kontenrahmen ließ sich nicht speichern.'))

      // A conflict tells of a change meanwhile, such as an own account kept in
      // another tab: the screen shows it, and the choice made here stays. Without
      // an answer it may have come through all the same, and going back from it is
      // a change then (#1522).
      if (!isRefusedForGood(error) || (error instanceof RequestRefused && error.status === 409)) {
        await readAgain(queries)
      }
    },
  })

  return (
    <Panel roomy>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          say(null)

          if (picked !== null) {
            save.mutate(picked)
          }
        }}
      >
        <Choice
          label="Kontenrahmen"
          options={chartOptions}
          value={picked}
          // While a change is on its way, a newer choice would be lost when it lands.
          disabled={!mayWrite || writing}
          onChange={(value) => {
            setDraft(value)
            say(null)
          }}
        />
        <SettingsText muted small>
          Welchen Kontenrahmen der Betrieb nimmt, stimmt er am besten mit seiner Steuerkanzlei ab.
          Wechseln lässt er sich, solange nichts gebucht ist und der Betrieb keine eigenen Konten
          führt.
        </SettingsText>
        <SettingsState>
          {/* What was read, as the lists below: while no reading came through
              after a change, the screen says that it may be old. */}
          {view.chart === null
            ? 'Noch kein Kontenrahmen gewählt.'
            : `Gewählt: ${chartWords[view.chart]}.`}
        </SettingsState>
        {mayWrite ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              tone="primary"
              icon={Check}
              disabled={writing || picked === null || picked === standing}
            >
              {save.isPending ? 'Einen Moment' : 'Speichern'}
            </Button>
            {saved !== null ? <Saved>Gespeichert.</Saved> : null}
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

function OwnPanel({
  view,
  mayWrite,
  writing: busy,
}: { readonly view: ChartView; readonly mayWrite: boolean } & Writing) {
  const queries = useQueryClient()
  const [renaming, setRenaming] = useState<OwnAccountView | null>(null)
  const [name, setName] = useState('')
  const [removing, setRemoving] = useState<OwnAccountView | null>(null)
  const [trouble, setTrouble] = useState<string | null>(null)

  const write = useWrite()

  async function run(action: () => Promise<ChartView>, fallback: string): Promise<boolean> {
    let done = false

    await write(async () => {
      try {
        await action()

        setTrouble(null)
        await readAgain(queries)
        done = true
      } catch (error) {
        setTrouble(saidWhy(error, fallback))

        // Gone tells of a change meanwhile, the account removed in another
        // tab: the screen reads the chart again and no longer shows it.
        if (error instanceof RequestRefused && error.status === 404) {
          await readAgain(queries)
        } else if (!isRefusedForGood(error)) {
          // Without an answer it may have come through (#1522). Nobody waits for it:
          // without a connection the rows would stay locked until there is one.
          void readAgain(queries)
        }
      }
    })

    return done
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
        {`„${removing?.name ?? ''}“ verschwindet aus dem Kontenrahmen des Betriebs. Ist auf das Konto gebucht, bleibt es, solange die Buchungen bleiben.`}
      </Confirm>
    </>
  )
}

function NewOwnPanel({ chart, writing: busy }: { readonly chart: Chart } & Writing) {
  const queries = useQueryClient()
  const [number, setNumber] = useState('')
  const [name, setName] = useState('')
  const [trouble, setTrouble] = useState<string | null>(null)
  // The account the server took, said apart from whether the list could be
  // read again after it (#1147), until somebody types anew.
  const [created, setCreated] = useState<string | null>(null)
  // The chart the account was begun under. A number means another account in
  // the other chart, so if the chart changes while it is typed, the server
  // hears of the chart it was meant for and refuses rather than keeping it there.
  const [begunFor, setBegunFor] = useState<Chart | null>(null)

  // Emptied, the draft is gone, and the next one is begun under the chart shown then.
  // Spaces alone are empty as well, as the button to create takes them.
  function typed(nextNumber: string, nextName: string) {
    setCreated(null)
    setBegunFor((before) =>
      nextNumber.trim() === '' && nextName.trim() === '' ? null : (before ?? chart),
    )
  }

  const write = useWrite()

  async function add(event: FormEvent) {
    event.preventDefault()

    await write(async () => {
      try {
        await createOwnAccount(begunFor ?? chart, number.trim(), name)

        setTrouble(null)
        setCreated(number.trim())
        await readAgain(queries)
        setNumber('')
        setName('')
        setBegunFor(null)
      } catch (error) {
        setCreated(null)
        setTrouble(saidWhy(error, 'Das Konto ließ sich nicht anlegen.'))

        // A conflict tells of a change meanwhile, such as another chart chosen
        // in another tab: the screen shows it, and the draft keeps the chart it
        // was begun under until both fields are emptied.
        if (error instanceof RequestRefused && error.status === 409) {
          await readAgain(queries)
        } else if (!isRefusedForGood(error)) {
          // It may stand there all the same (#1522), and nobody waits for that.
          void readAgain(queries)
        }
      }
    })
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
              typed(event.target.value, name)
            }}
          />
          <Field
            label="Bezeichnung"
            name="ownAccountName"
            value={name}
            disabled={busy}
            hint="Höchstens 60 Zeichen."
            onChange={(event) => {
              setName(event.target.value)
              typed(number, event.target.value)
            }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            icon={Plus}
            disabled={busy || number.trim() === '' || name.trim() === ''}
          >
            Konto anlegen
          </Button>
          {created ? <Saved>{`Konto ${created} ist angelegt.`}</Saved> : null}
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
