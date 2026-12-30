import {
  type AuditColumn,
  type AuditTable,
  auditTables,
  type AuditValue,
  type IsoDate,
  taxAuditFindLength,
  taxAuditPageSize,
  taxAuditProblem,
} from '@opengewerk/domain'
import {
  Button,
  Cell,
  Column,
  Confirm,
  Dialog,
  DialogActions,
  Field,
  Panel,
  SelectField,
  Status,
  TablePanel,
  useBand,
} from '@opengewerk/platform-web'
import { date, euros, today } from '@opengewerk/platform-web/format'
import {
  Empty,
  FromBefore,
  missing,
  NoteBox,
  PageHead,
  Screen,
} from '@opengewerk/platform-web/office'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Download, Plus } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { useMay } from '../../app/queries.js'
import { saveFile } from '../../app/save-file.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  auditData,
  auditDataKey,
  closeTaxAudit,
  type OpenAudit,
  openAudits,
  setUpTaxAudit,
  type TaxAudit,
  taxAuditFiles,
  taxAudits,
  taxAuditsKey,
} from '../../session/tax-audits.js'

/**
 * The audit of the tax office (#345): set up, handed over and ended by
 * whoever keeps the books, and read by the auditor in the application.
 */

const period = (audit: OpenAudit) => `${date(audit.from)} bis ${date(audit.until)}`

function standOf(audit: TaxAudit) {
  return audit.closedAt !== null ? (
    <Status tone="neutral">Beendet</Status>
  ) : audit.openUntil < today() ? (
    <Status tone="neutral">Zugang abgelaufen</Status>
  ) : (
    <Status tone="waiting">{`Zugang bis ${date(audit.openUntil)}`}</Status>
  )
}

export function TaxAuditsScreen() {
  const may = useMay('tax_audit.manage')
  const queries = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [ending, setEnding] = useState<TaxAudit | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const asked = useQuery({ queryKey: taxAuditsKey, queryFn: taxAudits, enabled: may })

  async function step(run: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setProblem(null)

    try {
      await run()
    } catch (error) {
      setProblem(sentenceOf(error))
    } finally {
      setBusy(false)
      void queries.invalidateQueries({ queryKey: taxAuditsKey })
    }
  }

  return (
    <Screen>
      <PageHead
        title="Betriebsprüfung"
        sub="Was das Finanzamt bei einer Außenprüfung sehen darf: der Zeitraum, der Zugang und die Daten"
        actions={
          may ? (
            <Button
              tone="primary"
              icon={Plus}
              onClick={() => {
                setAdding(true)
              }}
            >
              Prüfung anlegen
            </Button>
          ) : null
        }
      />
      {!may ? (
        <Empty>Betriebsprüfungen sehen Inhaber und Buchhaltung.</Empty>
      ) : asked.data === undefined || missing(asked) ? (
        asked.isError ? (
          <Empty>{sentenceOf(asked.error)}</Empty>
        ) : (
          <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
        )
      ) : (
        <>
          <FromBefore asked={asked} />
          <NoteBox>
            „Daten herunterladen“ macht eine ZIP-Datei mit allen steuerlichen Daten des Zeitraums
            und ihrer Beschreibung, wie Prüfprogramme sie einlesen. Will der Prüfer selbst in
            OpenGewerk lesen, bekommt er unter „Einstellungen“, „Zugänge“ einen Zugang mit der Rolle
            Betriebsprüfung. Er sieht dann nur die offenen Prüfungen hier.
          </NoteBox>
          {problem === null ? null : (
            <p role="alert" className="m-0 text-body font-semibold text-conflict">
              {problem}
            </p>
          )}
          {asked.data.length === 0 ? (
            <Empty>Es ist noch keine Betriebsprüfung angelegt.</Empty>
          ) : (
            asked.data.map((audit) => (
              <Panel key={audit.id} title={period(audit)}>
                <div className="flex flex-wrap items-center gap-2.5">
                  {standOf(audit)}
                  <span className="text-[13px] text-ink-muted">
                    {audit.exportedAt === null
                      ? 'Daten noch nicht abgerufen'
                      : `Daten zuletzt abgerufen: ${berlinMoment(audit.exportedAt)}`}
                  </span>
                  <span className="grow" />
                  <Button
                    icon={Download}
                    disabled={busy}
                    aria-label={`Daten herunterladen, ${period(audit)}`}
                    onClick={() => {
                      void step(async () => {
                        saveFile(await taxAuditFiles(audit.id), 'Betriebsprüfung.zip')
                      })
                    }}
                  >
                    Daten herunterladen
                  </Button>
                  {audit.closedAt === null && audit.openUntil >= today() ? (
                    <Button
                      disabled={busy}
                      aria-label={`Zugang beenden, ${period(audit)}`}
                      onClick={() => {
                        setEnding(audit)
                      }}
                    >
                      Zugang beenden
                    </Button>
                  ) : null}
                </div>
              </Panel>
            ))
          )}
        </>
      )}
      <Confirm
        open={ending !== null}
        title="Zugang beenden?"
        confirm="Beenden"
        busy={busy}
        onCancel={() => {
          setEnding(null)
        }}
        onConfirm={() => {
          if (ending !== null) {
            void step(() => closeTaxAudit(ending.id)).then(() => {
              setEnding(null)
            })
          }
        }}
      >
        Der Prüfer sieht danach nichts mehr von dieser Prüfung. Die Daten lassen sich weiter
        herunterladen.
      </Confirm>
      {adding ? (
        <NewAudit
          onClose={() => {
            setAdding(false)
            void queries.invalidateQueries({ queryKey: taxAuditsKey })
          }}
        />
      ) : null}
    </Screen>
  )
}

/** The days of the audit: proposed are those of the year that is over. */
function NewAudit({ onClose }: { readonly onClose: () => void }) {
  const last = String(Number(today().slice(0, 4)) - 1)
  const [from, setFrom] = useState(`${last}-01-01`)
  const [until, setUntil] = useState(`${last}-12-31`)
  const [openUntil, setOpenUntil] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()

    const wrong = taxAuditProblem({ from, until, openUntil }, today() as IsoDate)

    if (wrong !== null) {
      setProblem(wrong)

      return
    }

    setBusy(true)

    try {
      await setUpTaxAudit({ from, until, openUntil })
      onClose()
    } catch (error) {
      setProblem(sentenceOf(error))
      setBusy(false)
    }
  }

  return (
    <Dialog title="Betriebsprüfung anlegen" width={520} onClose={busy ? () => undefined : onClose}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <p className="m-0 text-[14px] leading-normal">
          Der Zeitraum steht in der Prüfungsanordnung.
        </p>
        <fieldset
          disabled={busy}
          className="m-0 grid min-w-0 grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2"
        >
          <Field
            label="Prüfungszeitraum von"
            type="date"
            starred
            value={from}
            onChange={(event) => {
              setFrom(event.target.value)
              setProblem(null)
            }}
          />
          <Field
            label="Prüfungszeitraum bis"
            type="date"
            starred
            value={until}
            onChange={(event) => {
              setUntil(event.target.value)
              setProblem(null)
            }}
          />
          <Field
            label="Zugang für den Prüfer bis"
            type="date"
            starred
            hint="Danach sieht er nichts mehr."
            min={today()}
            value={openUntil}
            onChange={(event) => {
              setOpenUntil(event.target.value)
              setProblem(null)
            }}
          />
        </fieldset>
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
            Anlegen
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

function shown(value: AuditValue | undefined, column: AuditColumn): string {
  if (value === null || value === undefined) {
    return ''
  }

  switch (column.kind) {
    case 'amount':
      return euros(Number(value))
    case 'date':
      return date(String(value) as IsoDate)
    default:
      return String(value)
  }
}

/** The auditor's own screen: the tables of an open audit, to search and to sort. */
export function AuditDataScreen() {
  const may = useMay('tax_audit.read')
  const [chosen, setChosen] = useState<string | null>(null)
  const asked = useQuery({ queryKey: auditDataKey, queryFn: openAudits, enabled: may })
  const audit = asked.data?.find((each) => each.id === chosen) ?? asked.data?.[0]

  return (
    <Screen>
      <PageHead
        title="Prüfungsdaten"
        {...(audit === undefined || missing(asked)
          ? {}
          : { sub: `Zeitraum ${period(audit)}, Zugang bis ${date(audit.openUntil)}` })}
      />
      {!may ? (
        <Empty>Diese Seite ist für die Rolle Betriebsprüfung.</Empty>
      ) : asked.data === undefined || missing(asked) ? (
        asked.isError ? (
          <Empty>{sentenceOf(asked.error)}</Empty>
        ) : (
          <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
        )
      ) : audit === undefined ? (
        <>
          <FromBefore asked={asked} />
          <Empty>
            Gerade ist keine Prüfung offen. Den Zugang öffnet der Betrieb unter „Betriebsprüfung“.
          </Empty>
        </>
      ) : (
        <>
          <FromBefore asked={asked} />
          {asked.data.length < 2 ? null : (
            <div className="max-w-[320px]">
              <SelectField
                label="Prüfungszeitraum"
                value={audit.id}
                options={asked.data.map((each) => ({ value: each.id, label: period(each) }))}
                onChange={setChosen}
              />
            </div>
          )}
          <Tables key={audit.id} audit={audit} />
        </>
      )}
    </Screen>
  )
}

function Tables({ audit }: { readonly audit: OpenAudit }) {
  const [table, setTable] = useState<AuditTable>(auditTables[0] as AuditTable)
  // Asked for as a whole: each search reads the table and is written down.
  const [typed, setTyped] = useState('')
  const [find, setFind] = useState('')
  const [sort, setSort] = useState<string | null>(null)
  const [down, setDown] = useState(false)
  const [page, setPage] = useState(0)
  // On a phone the rows are cards, which have no heads to click on.
  const asCards = useBand() === 'S'
  const question = { table: table.key, find, sort, down, page }
  const asked = useQuery({
    queryKey: [...auditDataKey, audit.id, question],
    queryFn: () => auditData(audit.id, question),
  })
  const rows = asked.data?.rows ?? []
  const total = asked.data?.total ?? 0
  const sortBy = (key: string) => {
    setDown(sort === key && !down)
    setSort(key)
    setPage(0)
  }

  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full max-w-[320px]">
          <SelectField
            label="Tabelle"
            value={table.key}
            options={auditTables.map((each) => ({ value: each.key, label: each.title }))}
            onChange={(key) => {
              setTable(auditTables.find((each) => each.key === key) ?? table)
              setSort(null)
              setDown(false)
              setPage(0)
            }}
          />
        </div>
        <form
          className="flex w-full max-w-[420px] items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()

            const wanted = typed.trim()

            // The same search once more, after one that failed.
            if (wanted === find && page === 0) {
              void asked.refetch()
            }

            setFind(wanted)
            setPage(0)
          }}
        >
          <Field
            label="Suchen nach"
            maxLength={taxAuditFindLength}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value)
            }}
          />
          <Button type="submit">Suchen</Button>
        </form>
        {asCards ? (
          <div className="flex w-full items-end gap-2">
            <div className="min-w-0 grow">
              <SelectField
                label="Sortieren nach"
                value={sort ?? ''}
                options={[
                  { value: '', label: 'Reihenfolge der Tabelle' },
                  ...table.columns.map((column) => ({ value: column.key, label: column.label })),
                ]}
                onChange={(key) => {
                  setSort(key === '' ? null : key)
                  setDown(false)
                  setPage(0)
                }}
              />
            </div>
            {sort === null ? null : (
              <Button
                icon={down ? ArrowDown : ArrowUp}
                onClick={() => {
                  sortBy(sort)
                }}
              >
                {down ? 'Absteigend' : 'Aufsteigend'}
              </Button>
            )}
          </div>
        ) : null}
      </div>
      <p className="m-0 text-[13px] text-ink-muted">{table.about}</p>
      {missing(asked) ? (
        <Empty>{sentenceOf(asked.error)}</Empty>
      ) : (
        <>
          <FromBefore asked={asked} />
          <TablePanel
            caption={table.title}
            cards={rows.map((row, index) => ({
              key: String(index),
              title: shown(row[table.columns[0]?.key ?? ''], table.columns[0] as AuditColumn),
              sub: table.columns
                .slice(1)
                .filter((column) => shown(row[column.key], column) !== '')
                .map((column) => `${column.label}: ${shown(row[column.key], column)}`)
                .join(' · '),
            }))}
          >
            <thead>
              <tr>
                {table.columns.map((column) => (
                  <Column
                    key={column.key}
                    numeric={column.kind === 'amount'}
                    {...(sort === column.key
                      ? { 'aria-sort': down ? 'descending' : 'ascending' }
                      : {})}
                  >
                    <button
                      type="button"
                      className="inline-flex items-center gap-1"
                      aria-label={`Nach ${column.label} sortieren`}
                      onClick={() => {
                        sortBy(column.key)
                      }}
                    >
                      {column.label}
                      {sort !== column.key ? null : down ? (
                        <ArrowDown size={12} aria-hidden />
                      ) : (
                        <ArrowUp size={12} aria-hidden />
                      )}
                    </button>
                  </Column>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>
                  {table.columns.map((column) => (
                    <Cell key={column.key} numeric={column.kind === 'amount'}>
                      {shown(row[column.key], column)}
                    </Cell>
                  ))}
                </tr>
              ))}
            </tbody>
          </TablePanel>
        </>
      )}
      {/* The page before stays within reach of one that failed. */}
      {missing(asked) && page === 0 ? null : (
        <div className="flex flex-wrap items-center gap-2.5 text-[13px] text-ink-muted">
          <Button
            size="small"
            disabled={page === 0}
            onClick={() => {
              setPage(page - 1)
            }}
          >
            Zurück
          </Button>
          <span aria-live="polite">
            {missing(asked)
              ? null
              : asked.isPending
                ? 'Wird geladen.'
                : total === 0
                  ? 'Keine Zeile'
                  : `${String(page * taxAuditPageSize + 1)} bis ${String(Math.min(total, (page + 1) * taxAuditPageSize))} von ${String(total)}`}
          </span>
          <Button
            size="small"
            disabled={(page + 1) * taxAuditPageSize >= total}
            onClick={() => {
              setPage(page + 1)
            }}
          >
            Weiter
          </Button>
        </div>
      )}
    </>
  )
}
