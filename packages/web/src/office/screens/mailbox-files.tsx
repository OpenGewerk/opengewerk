import { Button, Cell, Column, Confirm, TablePanel, useButtonLook } from '@opengewerk/platform-web'
import { date } from '@opengewerk/platform-web/format'
import { FromBefore, missing, NoteBox } from '@opengewerk/platform-web/office'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Download, Inbox, Pencil, Trash2, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import { sentenceOf } from '../../app/sentence-of.js'
import { useMay } from '../../app/queries.js'
import { saveFile } from '../../app/save-file.js'
import {
  type MailboxFile,
  mailboxFileOf,
  mailboxFiles,
  mailboxFilesKey,
  type MailboxPass,
  putMailboxFileAway,
  readMailboxNow,
} from '../../session/invoice-mailbox.js'
import { receivedInvoicesKey } from '../../session/received-invoices.js'

/**
 * What came by mail and waits for somebody (#339), above the list of the
 * e-invoices: a PDF to enter, or a file that was not kept, with the reason.
 * Nothing of it shows for a business without a mailbox and without files.
 */

const counted = (count: number, one: string, many: string) =>
  count === 1 ? one : `${String(count)} ${many}`

function wordsOf(pass: MailboxPass): string {
  switch (pass.state) {
    case 'read': {
      const taken = [
        ...(pass.invoices > 0 ? [counted(pass.invoices, 'eine E-Rechnung', 'E-Rechnungen')] : []),
        ...(pass.files > 0 ? [counted(pass.files, 'eine Datei', 'Dateien')] : []),
      ].join(' und ')

      if (pass.refused === 0) {
        return taken === '' ? 'Keine neue Rechnung im Postfach.' : `Übernommen: ${taken}.`
      }

      return taken === ''
        ? 'Übernommen wurde nichts. Der Grund steht in der Liste.'
        : `Übernommen: ${taken}. Nicht alles ließ sich übernehmen, der Grund steht in der Liste.`
    }
    case 'busy':
      return 'Das Postfach wird gerade schon gelesen.'
    case 'failed':
      return pass.problem
    case 'stopped':
      return 'Das Postfach ist angehalten, und der letzte Versuch ist noch keine fünf Minuten her. Danach lässt sich ein neuer starten.'
    case 'none':
      return 'Das Postfach ist nicht eingerichtet.'
  }
}

export function MailboxFiles() {
  const mayWrite = useMay('incoming_invoice.write')
  const queries = useQueryClient()
  const look = useButtonLook('secondary', 'small')
  const asked = useQuery({ queryKey: mailboxFilesKey, queryFn: mailboxFiles })
  const [busy, setBusy] = useState(false)
  const [told, setTold] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [away, setAway] = useState<MailboxFile | null>(null)

  if (asked.data === undefined ? asked.isError : missing(asked)) {
    return (
      <NoteBox
        tone="conflict"
        icon={TriangleAlert}
        action={
          <Button
            size="small"
            disabled={asked.isFetching}
            onClick={() => {
              void asked.refetch()
            }}
          >
            Noch einmal laden
          </Button>
        }
      >
        {`Was im Rechnungspostfach wartet, ließ sich nicht laden. ${sentenceOf(asked.error)}`}
      </NoteBox>
    )
  }

  if (asked.data === undefined || (asked.data.mailbox === null && asked.data.files.length === 0)) {
    return null
  }

  const { mailbox, files, more } = asked.data

  async function step(run: () => Promise<string | null>): Promise<void> {
    setBusy(true)
    setTold(null)
    setProblem(null)

    try {
      setTold(await run())
    } catch (error) {
      setProblem(sentenceOf(error))
    } finally {
      setBusy(false)
      setAway(null)
      await Promise.all([
        queries.invalidateQueries({ queryKey: mailboxFilesKey }),
        queries.invalidateQueries({ queryKey: receivedInvoicesKey }),
      ])
    }
  }

  const from = (file: MailboxFile) =>
    [file.sender ?? 'ohne Absender', file.subject].filter((part) => part !== null).join(', ')
  const beside = (file: MailboxFile) =>
    file.receivedInvoiceId === null ? null : (
      <Link
        to="/e-rechnungen/$invoiceId"
        params={{ invoiceId: file.receivedInvoiceId }}
        className="relative text-copper-text underline underline-offset-2"
      >
        {`Kam mit E-Rechnung ${file.invoiceNumber ?? 'ohne Nummer'}`}
      </Link>
    )
  const actions = (file: MailboxFile) => (
    <span className="flex flex-wrap justify-end gap-2">
      {file.problem === null ? (
        <>
          <Button
            size="small"
            icon={Download}
            disabled={busy}
            aria-label={`${file.fileName} öffnen`}
            onClick={() => {
              void step(async () => {
                saveFile(await mailboxFileOf(file.id), file.fileName)

                return null
              })
            }}
          >
            Öffnen
          </Button>
          {mayWrite ? (
            <Link
              to="/eingangsrechnungen/neu"
              search={{ postfach: file.id } as never}
              aria-label={`${file.fileName} als Eingangsrechnung erfassen`}
              className={look}
            >
              <Pencil size={14} aria-hidden="true" className="shrink-0" />
              Erfassen
            </Link>
          ) : null}
        </>
      ) : null}
      {mayWrite ? (
        <Button
          size="small"
          icon={Trash2}
          disabled={busy}
          aria-label={`${file.fileName} weglegen`}
          onClick={() => {
            setAway(file)
          }}
        >
          Weglegen
        </Button>
      ) : null}
    </span>
  )

  return (
    <>
      <FromBefore asked={asked} />
      {mailbox?.problem == null ? null : (
        <NoteBox
          tone="conflict"
          icon={TriangleAlert}
          action={
            <Link
              to="/einstellungen/rechnungspostfach"
              className="text-copper-text underline underline-offset-2"
            >
              Zum Postfach
            </Link>
          }
        >
          {`Aus dem Rechnungspostfach kommt gerade nichts: ${mailbox.problem}`}
        </NoteBox>
      )}
      <TablePanel
        title="Aus dem Postfach"
        caption="Dateien aus dem Rechnungspostfach"
        action={
          mayWrite && mailbox !== null ? (
            <Button
              size="small"
              icon={Inbox}
              disabled={busy}
              onClick={() => {
                void step(async () => wordsOf(await readMailboxNow()))
              }}
            >
              Jetzt abholen
            </Button>
          ) : null
        }
        note={
          <span role="status" className="block">
            {told ??
              (files.length === 0
                ? 'Keine Datei wartet. E-Rechnungen aus dem Postfach stehen unten in der Liste.'
                : files.every((file) => file.problem === null)
                  ? 'Diese Dateien kamen per E-Mail und sind keine E-Rechnung. Erfassen oder weglegen.'
                  : 'Das kam per E-Mail und braucht noch jemanden. Wo etwas nicht übernommen wurde, steht der Grund dabei.')}
            {more ? ` Gezeigt sind die neuesten ${String(files.length)}, weitere warten.` : ''}
          </span>
        }
        cards={files.map((file) => ({
          key: file.id,
          title: file.fileName,
          sub: (
            <>
              {`${date(file.receivedOn)}, ${from(file)}`}
              {file.problem === null ? null : (
                <span className="mt-1 block text-conflict">{file.problem}</span>
              )}
              <span className="mt-1 block empty:hidden">{beside(file)}</span>
            </>
          ),
          actions: actions(file),
        }))}
        cardsEmpty={null}
      >
        {files.length === 0 ? null : (
          <>
            <thead>
              <tr>
                <Column className="w-[90px]">Eingang</Column>
                <Column>Datei</Column>
                <Column>Von</Column>
                <Column className="w-[310px]">
                  <span className="sr-only">Was damit geschieht</span>
                </Column>
              </tr>
            </thead>
            <tbody>
              {files.map((file) => (
                <tr key={file.id}>
                  <Cell>{date(file.receivedOn)}</Cell>
                  <Cell className="[overflow-wrap:anywhere]">
                    <span className="font-semibold">{file.fileName}</span>
                    {file.problem === null ? null : (
                      <span className="mt-0.5 block text-[12px] text-conflict">{file.problem}</span>
                    )}
                    <span className="mt-0.5 block text-[12px] empty:hidden">{beside(file)}</span>
                  </Cell>
                  <Cell className="[overflow-wrap:anywhere]">{from(file)}</Cell>
                  <Cell>{actions(file)}</Cell>
                </tr>
              ))}
            </tbody>
          </>
        )}
      </TablePanel>
      {problem === null ? null : (
        <p role="alert" className="m-0 text-[13px] text-conflict">
          {problem}
        </p>
      )}
      <Confirm
        open={away !== null}
        title="Datei weglegen?"
        confirm="Weglegen"
        busy={busy}
        onCancel={() => {
          setAway(null)
        }}
        onConfirm={() => {
          if (away !== null) {
            void step(async () => {
              await putMailboxFileAway(away.id)

              return null
            })
          }
        }}
      >
        {away?.problem === null
          ? `„${away.fileName}“ wird in OpenGewerk gelöscht. Das ist richtig, wenn es keine Rechnung ist. Die E-Mail bleibt im Postfach.`
          : 'Der Hinweis verschwindet. Die E-Mail bleibt im Postfach.'}
      </Confirm>
    </>
  )
}
