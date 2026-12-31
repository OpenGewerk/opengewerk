import { Button, Confirm, Field, Panel, SelectField } from '@opengewerk/platform-web'
import {
  FromBefore,
  missing,
  NoteBox,
  SettingsPage,
  SettingsText,
  UntilRead,
} from '@opengewerk/platform-web/office'
import { readAnew } from '@opengewerk/platform-web/session'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Trash2, TriangleAlert } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { sentenceOf } from '../../app/sentence-of.js'
import { useMay } from '../../app/queries.js'
import {
  invoiceMailbox,
  invoiceMailboxKey,
  type MailboxSecurity,
  type MailboxView,
  mailboxFilesKey,
  removeInvoiceMailbox,
  saveInvoiceMailbox,
} from '../../session/invoice-mailbox.js'

/** The mailbox a business has its invoices sent to (#339), set up by whoever keeps the mail settings. */

const ports: Readonly<Record<MailboxSecurity, string>> = { tls: '993', starttls: '143' }

const settingsOf = (mailbox: MailboxView | null): string =>
  mailbox === null
    ? ''
    : JSON.stringify([
        mailbox.host,
        mailbox.port,
        mailbox.security,
        mailbox.username,
        mailbox.folder,
      ])

export function InvoiceMailboxScreen() {
  const may = useMay('mail.read')
  const mayWrite = useMay('mail.write')
  const asked = useQuery({ queryKey: invoiceMailboxKey, queryFn: invoiceMailbox, enabled: may })

  return (
    <SettingsPage
      active="rechnungspostfach"
      title="Rechnungspostfach"
      sub="Ein Postfach wie rechnung@betrieb.de, aus dem OpenGewerk Rechnungen von selbst holt."
    >
      {!may ? (
        <SettingsText muted>Das Rechnungspostfach richtet der Inhaber ein.</SettingsText>
      ) : asked.data === undefined || missing(asked) ? (
        <SettingsText muted>
          {asked.isError ? sentenceOf(asked.error) : 'Wird geladen.'}
        </SettingsText>
      ) : (
        <>
          <FromBefore asked={asked} locked={mayWrite} />
          <UntilRead asked={asked}>
            <Mailbox
              // The settings and not how the last pass went: that changes by itself
              // and would take what somebody is typing.
              key={settingsOf(asked.data.mailbox)}
              mailbox={asked.data.mailbox}
              lookedAt={asked.data.lookedAt}
            />
          </UntilRead>
        </>
      )}
    </SettingsPage>
  )
}

function Mailbox({
  mailbox,
  lookedAt,
}: {
  readonly mailbox: MailboxView | null
  readonly lookedAt: string | null
}) {
  const may = useMay('mail.write')
  const queries = useQueryClient()
  const [host, setHost] = useState(mailbox?.host ?? '')
  const [security, setSecurity] = useState<MailboxSecurity>(mailbox?.security ?? 'tls')
  const [port, setPort] = useState(String(mailbox?.port ?? ports.tls))
  const [username, setUsername] = useState(mailbox?.username ?? '')
  const [password, setPassword] = useState('')
  const [folder, setFolder] = useState(mailbox?.folder ?? 'INBOX')
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function step(run: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setProblem(null)

    try {
      await run()
      setRemoving(false)
      // Locked until it is read: the fields would open again over the old settings.
      await readAnew(queries, invoiceMailboxKey, mailboxFilesKey)
    } catch (error) {
      setProblem(sentenceOf(error))
      setRemoving(false)
    } finally {
      setBusy(false)
    }
  }

  function save(event: FormEvent): void {
    event.preventDefault()
    void step(async () => {
      await saveInvoiceMailbox({
        host: host.trim(),
        port: Number(port),
        security,
        username: username.trim(),
        folder: folder.trim(),
        password: password === '' ? null : password,
      })
      setPassword('')
    })
  }

  return (
    <>
      {mailbox === null || mailbox.problem === null ? null : (
        <NoteBox tone="conflict" icon={TriangleAlert}>
          {mailbox.problem}
          {mailbox.stopped
            ? ' Von selbst versucht es OpenGewerk nicht wieder. Angaben berichtigen und speichern; lag es am Anbieter, reicht „Jetzt abholen“ bei den E-Rechnungen.'
            : ' OpenGewerk versucht es alle fünf Minuten wieder.'}
        </NoteBox>
      )}
      <Panel title="Postfach" roomy>
        <form
          className="flex flex-col gap-3"
          onSubmit={save}
          // What was refused were the settings before.
          onChange={() => {
            setProblem(null)
          }}
        >
          <SettingsText>
            Alle fünf Minuten sieht OpenGewerk nach neuen E-Mails. Eine E-Rechnung kommt zu den
            E-Rechnungen, ein einfaches PDF wartet dort auf das Erfassen. Im Postfach wird nichts
            gelöscht oder verschoben; eine E-Mail, aus der etwas übernommen wurde, gilt als gelesen.
            Geholt wird nur, was nach dem Einrichten ankommt.
          </SettingsText>
          <SettingsText muted small>
            {mailbox === null
              ? 'Noch nicht eingerichtet.'
              : lookedAt === null
                ? 'Seit dem letzten Start noch nicht nachgesehen.'
                : `Zuletzt nachgesehen: ${berlinMoment(lookedAt)}.`}
          </SettingsText>
          <div className="grid gap-3 sm:grid-cols-[1fr_160px_100px]">
            <Field
              label="Server"
              placeholder="imap.example.de"
              required
              readOnly={!may || busy}
              value={host}
              onChange={(event) => {
                setHost(event.target.value)
              }}
            />
            <SelectField
              label="Verschlüsselung"
              value={security}
              disabled={!may || busy}
              options={[
                { value: 'tls', label: 'TLS' },
                { value: 'starttls', label: 'STARTTLS' },
              ]}
              onChange={(value) => {
                const chosen = value as MailboxSecurity

                // The port goes along as long as it is the one of the other kind.
                if (port === ports[security]) {
                  setPort(ports[chosen])
                }

                setSecurity(chosen)
              }}
            />
            <Field
              label="Port"
              numeric
              inputMode="numeric"
              required
              readOnly={!may || busy}
              value={port}
              onChange={(event) => {
                setPort(event.target.value)
              }}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Benutzername"
              hint="Meist die E-Mail-Adresse des Postfachs."
              autoComplete="off"
              required
              readOnly={!may || busy}
              value={username}
              onChange={(event) => {
                setUsername(event.target.value)
              }}
            />
            <Field
              label="Passwort"
              type="password"
              autoComplete="new-password"
              hint={
                mailbox === null
                  ? 'Gmail, GMX und andere verlangen ein eigenes App-Passwort.'
                  : mailbox.password === 'set'
                    ? 'Leer lassen, dann bleibt das gespeicherte.'
                    : 'Das gespeicherte Passwort lässt sich nicht mehr öffnen. Bitte neu eingeben.'
              }
              readOnly={!may || busy}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value)
              }}
            />
          </div>
          <Field
            label="Ordner"
            hint="INBOX ist der Posteingang. Sortiert das Postfach Rechnungen in einen eigenen Ordner, steht hier dessen Name."
            readOnly={!may || busy}
            value={folder}
            onChange={(event) => {
              setFolder(event.target.value)
            }}
          />
          <SettingsText muted small>
            Microsoft 365 nimmt keine Anmeldung mit Passwort mehr an. Dort hilft eine Weiterleitung
            der Rechnungen in ein anderes Postfach.
          </SettingsText>
          {problem === null ? null : (
            <p role="alert" className="m-0 text-[13px] text-conflict">
              {problem}
            </p>
          )}
          {may ? (
            <div className="flex flex-wrap justify-end gap-2">
              {mailbox === null ? null : (
                <Button
                  icon={Trash2}
                  disabled={busy}
                  onClick={() => {
                    setRemoving(true)
                  }}
                >
                  Entfernen
                </Button>
              )}
              <Button type="submit" tone="primary" icon={Check} disabled={busy}>
                {busy ? 'Wird geprüft' : 'Prüfen und speichern'}
              </Button>
            </div>
          ) : (
            <SettingsText muted small>
              Ändern darf nur, wer die E-Mail-Einstellungen ändern darf.
            </SettingsText>
          )}
        </form>
      </Panel>
      <Confirm
        open={removing}
        title="Rechnungspostfach entfernen?"
        confirm="Entfernen"
        busy={busy}
        onCancel={() => {
          setRemoving(false)
        }}
        onConfirm={() => {
          void step(removeInvoiceMailbox)
        }}
      >
        OpenGewerk vergisst die Zugangsdaten und holt keine Rechnungen mehr. Was schon übernommen
        ist, bleibt, und im Postfach selbst ändert sich nichts.
      </Confirm>
    </>
  )
}
