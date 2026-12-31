import {
  type ColumnMapping,
  fieldsWithoutColumn,
  type ImportKind,
  importKinds,
  importKindWords,
  suggestedMapping,
  tableColumns,
  type TableFile,
} from '@opengewerk/domain'
import { Button, Cell, Column, Panel, SelectField, TablePanel } from '@opengewerk/platform-web'
import {
  ColumnsPanel,
  SettingsPage,
  SettingsText,
  Steps,
  TableFilePanel,
} from '@opengewerk/platform-web/office'
import { useRights } from '@opengewerk/platform-web/session'
import { RequestRefused, useSync } from '@opengewerk/platform-web/sync'
import { Check, ChevronDown, Download, Eye } from 'lucide-react'
import { useRef, useState } from 'react'

import { saveFile } from '../../app/save-file.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  dataExport,
  planDataImport,
  readImportFile,
  type ShownRow,
  takeDataImport,
  type TableFormat,
} from '../../session/data-import.js'

/**
 * Master data from a table and into one (#349): the file, its columns, what
 * every row would become, and only then the step that writes.
 */

const steps = ['Datei', 'Spalten', 'Vorschau', 'Fertig'] as const

/** How many rows the preview shows at first, and with every press of "Weitere zeigen". */
const shownAtOnce = 200

const counted = (count: number, kind: ImportKind) =>
  `${count.toLocaleString('de-DE')} ${count === 1 ? importKindWords[kind].one : importKindWords[kind].many}`

export function DataImportScreen() {
  const rights = useRights()
  const readable = importKinds.filter((kind) => rights.includes(importKindWords[kind].read))
  const writable = importKinds.filter((kind) =>
    importKindWords[kind].write.every((right) => rights.includes(right)),
  )

  return (
    <SettingsPage
      active="import"
      title="Import und Export"
      sub="Kunden, Objekte, Anlagen und Artikel aus einer Tabelle übernehmen oder als Tabelle mitnehmen."
    >
      {writable.length === 0 ? null : <Import kinds={writable} />}
      <Export kinds={readable} />
    </SettingsPage>
  )
}

function Export({ kinds }: { readonly kinds: readonly ImportKind[] }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function take(kind: ImportKind, format: TableFormat): Promise<void> {
    setBusy(true)
    setProblem(null)

    try {
      saveFile(await dataExport(kind, format), `${importKindWords[kind].title}.${format}`)
    } catch (error) {
      setProblem(sentenceOf(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="Mitnehmen" roomy>
      <div className="flex flex-col gap-3">
        <SettingsText>
          Jede Liste gibt es als Excel-Datei und als CSV. Beide lassen sich hier wieder einlesen.
        </SettingsText>
        {kinds.map((kind) => (
          <div key={kind} className="flex flex-wrap items-center gap-2">
            <span className="min-w-[160px] grow font-semibold">{importKindWords[kind].title}</span>
            {(['xlsx', 'csv'] as const).map((format) => (
              <Button
                key={format}
                size="small"
                icon={Download}
                disabled={busy}
                aria-label={`${importKindWords[kind].title} als ${format === 'xlsx' ? 'Excel-Datei' : 'CSV'} herunterladen`}
                onClick={() => {
                  void take(kind, format)
                }}
              >
                {format === 'xlsx' ? 'Excel' : 'CSV'}
              </Button>
            ))}
          </div>
        ))}
        {problem === null ? null : (
          <p role="alert" className="m-0 text-[13px] text-conflict">
            {problem}
          </p>
        )}
      </div>
    </Panel>
  )
}

const unsure =
  'Der Server hat nicht bestätigt, dass etwas gespeichert ist. Vielleicht ist alles schon übernommen: Eine neue Vorschau zeigt, was schon da ist.'

function Import({ kinds }: { readonly kinds: readonly ImportKind[] }) {
  const client = useSync()
  const [kind, setKind] = useState<ImportKind>(kinds[0] ?? 'customers')
  const [file, setFile] = useState<TableFile | null>(null)
  const [at, setAt] = useState(0)
  const [mapping, setMapping] = useState<ColumnMapping>({})
  const [rows, setRows] = useState<readonly ShownRow[] | null>(null)
  const [still, setStill] = useState<ReadonlySet<number>>(new Set())
  const [done, setDone] = useState<{ readonly taken: number; readonly left: number } | null>(null)
  const [busy, setBusy] = useState(false)
  // While the rows are being written, the choice stays the one they are written by.
  const [writing, setWriting] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // Counts what was chosen, so that an answer to the choice before is told from one to this.
  const choice = useRef(0)
  const { fields } = importKindWords[kind]
  const sheet = file?.sheets[at]
  const ready = sheet !== undefined && fieldsWithoutColumn(mapping, fields).length === 0

  /** Another file, sheet, kind or column: what was shown of the rows says nothing any more. */
  function begin(next: {
    readonly kind?: ImportKind
    readonly file?: TableFile
    readonly at?: number
  }) {
    const chosen = (next.file ?? file)?.sheets[next.at ?? (next.file ? 0 : at)]
    const wanted = importKindWords[next.kind ?? kind].fields

    setKind(next.kind ?? kind)
    setFile(next.file ?? file)
    setAt(next.at ?? (next.file ? 0 : at))
    choose(chosen === undefined ? {} : suggestedMapping(tableColumns(chosen), wanted))
  }

  function choose(next: ColumnMapping) {
    choice.current += 1
    setMapping(next)
    setRows(null)
    setStill(new Set())
    setDone(null)
    setProblem(null)
  }

  async function step(run: () => Promise<void>): Promise<void> {
    setBusy(true)
    setProblem(null)

    try {
      await run()
    } catch (error) {
      setProblem(sentenceOf(error))
    } finally {
      setBusy(false)
    }
  }

  const fresh = rows?.filter((row) => row.state === 'new').length ?? 0
  const count = fresh + still.size

  return (
    <>
      <Steps
        label="Schritte der Übernahme"
        names={steps}
        current={done !== null ? 3 : rows !== null ? 2 : file !== null ? 1 : 0}
      />
      <Panel title="Übernehmen" roomy>
        <div className="flex flex-col gap-3">
          <SettingsText>
            Die erste Zeile der Tabelle nennt die Spalten. Bei einem Umzug in dieser Reihenfolge:
            Kunden, Objekte, Ansprechpartner, Anlagen. Vor dem Übernehmen zeigt eine Vorschau, was
            aus jeder Zeile wird.
          </SettingsText>
          <div className="max-w-[320px]">
            <SelectField
              label="Was steht in der Tabelle?"
              value={kind}
              disabled={busy}
              options={kinds.map((each) => ({ value: each, label: importKindWords[each].title }))}
              onChange={(value) => {
                begin({ kind: value as ImportKind })
              }}
            />
          </div>
        </div>
      </Panel>
      <TableFilePanel
        file={file}
        sheet={at}
        busy={busy}
        locked={writing}
        problem={file === null ? problem : null}
        onSheet={(index) => {
          begin({ at: index })
        }}
        onFile={(picked) => {
          void step(async () => {
            begin({ file: await readImportFile(picked) })
          })
        }}
      />
      {sheet === undefined ? null : (
        <ColumnsPanel
          sheet={sheet}
          fields={fields}
          mapping={mapping}
          onChange={choose}
          locked={writing}
        />
      )}
      {sheet === undefined || rows !== null ? null : (
        <div className="flex justify-end">
          <Button
            tone="primary"
            icon={Eye}
            disabled={busy || !ready}
            onClick={() => {
              void step(async () => {
                const asked = choice.current

                try {
                  const planned = await planDataImport({ kind, sheet, mapping })

                  if (asked === choice.current) {
                    setRows(planned)
                  }
                } catch (error) {
                  // Neither rows nor a refusal of what is not chosen any more.
                  if (asked === choice.current) {
                    throw error
                  }
                }
              })
            }}
          >
            {busy ? 'Wird geprüft' : 'Vorschau'}
          </Button>
        </div>
      )}
      {rows === null ? null : (
        <Preview
          kind={kind}
          rows={rows}
          still={still}
          locked={busy || done !== null}
          onStill={(line, wanted) => {
            const next = new Set(still)

            if (wanted) {
              next.add(line)
            } else {
              next.delete(line)
            }

            setStill(next)
          }}
        />
      )}
      {file === null || problem === null ? null : (
        <p role="alert" className="m-0 text-[14px] text-conflict">
          {problem}
        </p>
      )}
      {done !== null ? (
        <p role="status" className="m-0 font-semibold">
          {`${counted(done.taken, kind)} übernommen.${done.left === 0 ? '' : ` ${done.left.toLocaleString('de-DE')} ${done.left === 1 ? 'Zeile blieb' : 'Zeilen blieben'} außen vor.`}`}
        </p>
      ) : rows !== null && sheet !== undefined ? (
        <div className="flex justify-end">
          <Button
            tone="primary"
            icon={Check}
            disabled={busy || count === 0}
            onClick={() => {
              setWriting(true)
              void step(async () => {
                try {
                  setDone(await takeDataImport({ kind, sheet, mapping, still: [...still] }))
                } catch (error) {
                  if (error instanceof RequestRefused && error.status < 500) {
                    throw error
                  }

                  // No answer of the server: it may have written. A second
                  // click would write the doubles somebody wanted once more.
                  choose(mapping)
                  setProblem(unsure)
                }

                // The lists of the office are read from this device.
                void client.synchronise().catch(() => undefined)
              }).finally(() => {
                setWriting(false)
              })
            }}
          >
            {busy ? 'Wird übernommen' : `${counted(count, kind)} übernehmen`}
          </Button>
        </div>
      ) : null}
    </>
  )
}

function Preview({
  kind,
  rows,
  still,
  locked,
  onStill,
}: {
  readonly kind: ImportKind
  readonly rows: readonly ShownRow[]
  readonly still: ReadonlySet<number>
  readonly locked: boolean
  readonly onStill: (line: number, wanted: boolean) => void
}) {
  const [most, setMost] = useState(shownAtOnce)
  const told = rows.filter((row) => row.state !== 'new')
  const shown = told.slice(0, most)
  const doubles = told.filter((row) => row.state === 'double').length
  const choice = (row: ShownRow) =>
    row.mayStill ? (
      <label className="inline-flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          disabled={locked}
          checked={still.has(row.line)}
          onChange={(event) => {
            onStill(row.line, event.target.checked)
          }}
        />
        Trotzdem übernehmen
        <span className="sr-only">{` (Zeile ${String(row.line)})`}</span>
      </label>
    ) : (
      <span className="text-[13px] text-ink-faint">Bleibt außen vor</span>
    )

  return (
    <TablePanel
      title="Vorschau"
      caption="Zeilen, die nicht einfach übernommen werden"
      note={
        <span role="status">
          {`Neu: ${counted(rows.length - told.length, kind)}. Wohl schon da: ${String(doubles)}. Nicht übernehmbar: ${String(told.length - doubles)}.`}
          {told.length > shown.length
            ? ` Gezeigt sind die ersten ${String(shown.length)} Zeilen mit einem Hinweis.`
            : ''}
        </span>
      }
      action={
        told.length > shown.length ? (
          <Button
            size="small"
            icon={ChevronDown}
            onClick={() => {
              setMost(most + shownAtOnce)
            }}
          >
            Weitere zeigen
          </Button>
        ) : null
      }
      cards={shown.map((row) => ({
        key: String(row.line),
        title: `Zeile ${String(row.line)}: ${row.name === '' ? 'ohne Namen' : row.name}`,
        sub: row.reason,
        actions: choice(row),
      }))}
      cardsEmpty={null}
    >
      {shown.length === 0 ? null : (
        <>
          <thead>
            <tr>
              <Column numeric className="w-[70px]">
                Zeile
              </Column>
              <Column className="w-[220px]">Name</Column>
              <Column>Hinweis</Column>
              <Column className="w-[200px]">Was geschieht</Column>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.line}>
                <Cell numeric>{String(row.line)}</Cell>
                <Cell className="font-semibold [overflow-wrap:anywhere]">
                  {row.name === '' ? <span className="text-ink-faint">ohne</span> : row.name}
                </Cell>
                <Cell className="[overflow-wrap:anywhere]">{row.reason}</Cell>
                <Cell>{choice(row)}</Cell>
              </tr>
            ))}
          </tbody>
        </>
      )}
    </TablePanel>
  )
}
