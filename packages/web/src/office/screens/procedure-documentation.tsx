import { type ProcedureNoteKey, procedureNoteKeys, procedureNoteWords } from '@opengewerk/domain'
import { Button, Cell, Column, Panel, TablePanel, TextArea } from '@opengewerk/platform-web'
import {
  FromBefore,
  missing,
  SettingsPage,
  SettingsText,
  UntilRead,
} from '@opengewerk/platform-web/office'
import { readAnew } from '@opengewerk/platform-web/session'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Download, RefreshCw } from 'lucide-react'
import { useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { useMay } from '../../app/queries.js'
import { sentenceOf } from '../../app/sentence-of.js'
import { saveFile } from '../../app/save-file.js'
import {
  compareProcedures,
  keepProcedureNotes,
  type ProcedureDocumentation,
  procedurePdf,
  procedures,
  proceduresKey,
  type ProcedureVersion,
} from '../../session/procedures.js'

/**
 * The documentation of the procedures (#346): its versions, each as a PDF,
 * and the four texts only the business can write.
 */

function changedWords(version: ProcedureVersion): string {
  return version.number === 1 ? 'Erste Fassung' : version.changed.join(', ')
}

export function ProcedureDocumentationScreen() {
  const mayWrite = useMay('settings.write')
  const asked = useQuery({ queryKey: proceduresKey, queryFn: procedures })

  return (
    <SettingsPage
      active="verfahrensdokumentation"
      title="Verfahrensdokumentation"
      sub="Wie der Betrieb Belege und Buchungen macht, aufbewahrt und schützt. Das Finanzamt fragt bei einer Prüfung danach."
    >
      {asked.data === undefined || missing(asked) ? (
        <SettingsText muted>
          {asked.isError ? sentenceOf(asked.error) : 'Wird geladen.'}
        </SettingsText>
      ) : (
        <>
          <FromBefore asked={asked} locked={mayWrite} />
          <Versions versions={asked.data.versions} />
          <UntilRead asked={asked}>
            <Notes kept={asked.data} />
          </UntilRead>
        </>
      )}
    </SettingsPage>
  )
}

function Versions({ versions }: { readonly versions: readonly ProcedureVersion[] }) {
  const may = useMay('settings.write')
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ readonly text: string; readonly problem: boolean } | null>(
    null,
  )

  async function step(run: () => Promise<string | null>): Promise<void> {
    setBusy(true)
    setSaid(null)

    try {
      const text = await run()

      setSaid(text === null ? null : { text, problem: false })
    } catch (error) {
      setSaid({ text: sentenceOf(error), problem: true })
    } finally {
      setBusy(false)
    }
  }

  const pdf = (version: ProcedureVersion) => (
    <Button
      size="small"
      icon={Download}
      disabled={busy}
      aria-label={`Fassung ${String(version.number)} als PDF herunterladen`}
      onClick={() => {
        void step(async () => {
          saveFile(
            await procedurePdf(version.id),
            `Verfahrensdokumentation Fassung ${String(version.number)}.pdf`,
          )

          return null
        })
      }}
    >
      PDF
    </Button>
  )

  return (
    <>
      <Panel
        title="Fassungen"
        roomy
        action={
          may ? (
            <Button
              size="small"
              icon={RefreshCw}
              disabled={busy}
              onClick={() => {
                void step(async () => {
                  const { number } = await compareProcedures()

                  await queries.invalidateQueries({ queryKey: proceduresKey })

                  return number === null
                    ? 'Seit der letzten Fassung hat sich nichts geändert.'
                    : `Fassung ${String(number)} ist da.`
                })
              }}
            >
              Jetzt abgleichen
            </Button>
          ) : null
        }
      >
        <div className="flex flex-col gap-2">
          <SettingsText>
            OpenGewerk schreibt sie aus den Einstellungen, den Rollen und dem, was der Betrieb
            nutzt. Jeden Tag vergleicht es den Text mit der letzten Fassung; hat sich etwas
            geändert, kommt eine neue dazu. Die alten bleiben, denn eine Prüfung fragt, wie es
            damals war.
          </SettingsText>
          {versions.length === 0 ? (
            <SettingsText muted>
              Noch gibt es keine Fassung. Die erste entsteht heute von selbst oder mit „Jetzt
              abgleichen“.
            </SettingsText>
          ) : null}
          {said === null ? null : (
            <p
              role={said.problem ? 'alert' : 'status'}
              className={`m-0 text-[13px] ${said.problem ? 'text-conflict' : 'text-ink-muted'}`}
            >
              {said.text}
            </p>
          )}
        </div>
      </Panel>
      {versions.length === 0 ? null : (
        <TablePanel
          caption="Fassungen der Verfahrensdokumentation"
          cards={versions.map((version) => ({
            key: version.id,
            title: `Fassung ${String(version.number)}, ${berlinMoment(version.createdAt)}`,
            sub: [
              changedWords(version),
              version.program === null ? '' : `OpenGewerk ${version.program}`,
            ]
              .filter((part) => part !== '')
              .join(' · '),
            actions: pdf(version),
          }))}
        >
          <thead>
            <tr>
              <Column numeric>Fassung</Column>
              <Column>Vom</Column>
              <Column>Was sich geändert hat</Column>
              <Column>OpenGewerk</Column>
              <Column>
                <span className="sr-only">PDF</span>
              </Column>
            </tr>
          </thead>
          <tbody>
            {versions.map((version) => (
              <tr key={version.id}>
                <Cell numeric>{String(version.number)}</Cell>
                <Cell>{berlinMoment(version.createdAt)}</Cell>
                <Cell>{changedWords(version)}</Cell>
                <Cell>{version.program ?? 'aus dem Quelltext'}</Cell>
                <Cell>{pdf(version)}</Cell>
              </tr>
            ))}
          </tbody>
        </TablePanel>
      )}
    </>
  )
}

function Notes({ kept }: { readonly kept: ProcedureDocumentation }) {
  const may = useMay('settings.write')
  const queries = useQueryClient()
  // Only what was typed here: the other texts show and stay what the server
  // has, also when somebody else changes them meanwhile.
  const [typed, setTyped] = useState<Partial<Record<ProcedureNoteKey, string>>>({})
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ readonly text: string; readonly problem: boolean } | null>(
    null,
  )
  const open = procedureNoteKeys.filter((key) => kept.notes[key] === null)

  return (
    <Panel title="Was nur der Betrieb weiß" roomy>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          setBusy(true)
          setSaid(null)
          keepProcedureNotes(typed)
            // Locked until they are read: the fields would open again over the old texts.
            .then(() => readAnew(queries, proceduresKey))
            .then(() => {
              setTyped({})
              setSaid({ text: 'Gespeichert.', problem: false })
            })
            .catch((error: unknown) => {
              setSaid({ text: sentenceOf(error), problem: true })
            })
            .finally(() => {
              setBusy(false)
            })
        }}
      >
        <SettingsText>
          {open.length === 0
            ? 'Alle vier Texte stehen in der Dokumentation.'
            : `Ohne diese Texte ist die Dokumentation unvollständig. Es fehlt noch: ${open
                .map((key) => procedureNoteWords[key].label)
                .join(', ')}.`}{' '}
          Besser Rollen nennen als Namen: Dann stimmt der Text auch, wenn jemand geht.
        </SettingsText>
        {procedureNoteKeys.map((key) => (
          <TextArea
            key={key}
            label={procedureNoteWords[key].label}
            rows={3}
            // Typed while it is saved, a word would be neither sent nor kept.
            readOnly={!may || busy}
            value={typed[key] ?? kept.notes[key] ?? ''}
            hint={procedureNoteWords[key].hint}
            onChange={(event) => {
              setTyped({ ...typed, [key]: event.target.value })
            }}
          />
        ))}
        {said === null ? null : (
          <p
            role={said.problem ? 'alert' : 'status'}
            className={`m-0 text-[13px] ${said.problem ? 'text-conflict' : 'text-ink-muted'}`}
          >
            {said.text}
          </p>
        )}
        {may ? (
          <div className="flex justify-end">
            <Button type="submit" tone="primary" icon={Check} disabled={busy}>
              Speichern
            </Button>
          </div>
        ) : (
          <SettingsText muted small>
            Ändern darf nur, wer Einstellungen ändern darf.
          </SettingsText>
        )}
      </form>
    </Panel>
  )
}
