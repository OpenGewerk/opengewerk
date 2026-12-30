import { defaultSmtpPorts, smtpSecurities, type SmtpSecurity } from '@opengewerk/platform-domain'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, RefreshCw } from 'lucide-react'
import type { ComponentType } from 'react'

import { Button } from '../components/button.js'
import { Confirm } from '../components/confirm.js'
import { Field, SelectField, TextArea } from '../components/field.js'
import { Panel } from '../components/panel.js'
import { moment } from '../format.js'
import {
  checkMailServer,
  type MailServer,
  type MailServerCheck,
  type MailServerInput,
  mailServer,
  mailStatus,
  removeMailServer,
  type SavedMailServer,
  saveMailServer,
} from '../session/mail.js'
import { useAskedAbout } from '../session/asked-about.js'
import { useFollowingDraft } from '../session/following-draft.js'
import { readAnew } from '../session/read-anew.js'
import { type SaidOf, useSaidOf, useStill } from '../session/said-of.js'
import { RequestRefused } from '../sync/transport.js'
import { AsRead } from './from-before.js'
import { connectionOf, type MailConnection, SetMeanwhile } from './mail-connection.js'
import { Saved, SettingsText } from './settings.js'

const mailServerKey = ['mail-server'] as const

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

const securityLabels: Readonly<Record<SmtpSecurity, string>> = {
  starttls: 'STARTTLS, Port 587 (üblich)',
  tls: 'TLS, Port 465',
  none: 'Keine, nur für einen Mailserver im eigenen Netz',
}

/**
 * What only an application can say about the mail server of a tenant
 * (ADR 0010): what it sends through it, where the name of the sender comes
 * from, and what a signature may hold.
 */
export interface MailServerWords {
  /** What goes out through this mail server: the first sentence of the card. */
  readonly what: string
  /** Under the address messages go out from: where the name in front of it comes from. */
  readonly senderName: string
  readonly signature: {
    readonly placeholder: string
    readonly hint: string
    /** What is wrong with a signature as typed, a placeholder nobody knows for one. */
    readonly problem: (template: string) => string | undefined
    /**
     * How the signature reads under a message, one case each, drawn with
     * `SignaturePreviews`. A component, because what a signature prints an
     * application reads from its own settings.
     */
    readonly Previews: ComponentType<{ readonly template: string | null }>
  }
}

/** What an application says to whoever may not see the mail server itself. */
export interface MailStatusWords {
  /** The tenant sends mail, from this address. */
  readonly set: (from: string) => string
  /** The tenant has no mail server and sends none. */
  readonly missing: string
}

/** A sentence under the form, about what just happened. */
interface Said {
  readonly tone: 'status' | 'alert'
  readonly text: string
}

/**
 * What a server that answered took. A login is named only where there was one:
 * a relay without a login took the connection and nothing else.
 */
function saidOfCheck(check: MailServerCheck, withLogin: boolean): Said {
  if (check.outcome !== 'ready') {
    return { tone: 'alert', text: check.reason }
  }

  return {
    tone: 'status',
    text: withLogin
      ? 'Der Mailserver hat geantwortet und die Anmeldung angenommen.'
      : 'Der Mailserver hat geantwortet, die Verbindung funktioniert.',
  }
}

/**
 * What saving did. Saved with a server that took the settings is the good
 * case; saved with one that did not is the connection that was already kept,
 * saved for its signature while the server is down, and it says so.
 */
function saidOfSaving(saved: SavedMailServer): Said {
  return saved.check.outcome === 'ready'
    ? {
        tone: 'status',
        text:
          saved.server.username === null
            ? 'Gespeichert. Die Verbindung zum Mailserver funktioniert.'
            : 'Gespeichert. Die Verbindung zum Mailserver funktioniert, die Anmeldung wurde ' +
              'angenommen.',
      }
    : {
        tone: 'alert',
        text: `Gespeichert, aber der Mailserver lässt sich gerade nicht erreichen: ${saved.check.reason}`,
      }
}

/** Whether the tenant sends mail, for whoever may not see the server itself. */
export function MailStatusSection({ words }: { readonly words: MailStatusWords }) {
  const status = useQuery({ queryKey: ['mail-status'], queryFn: mailStatus })

  return (
    <Panel title="Mailserver" roomy>
      {status.isPending ? (
        <SettingsText muted>Wird geladen.</SettingsText>
      ) : status.isError ? (
        <SettingsText muted>
          {saidWhy(status.error, 'Die Angaben zum Versand kamen nicht an.')}
        </SettingsText>
      ) : status.data.configured && status.data.from !== null ? (
        <SettingsText>{words.set(status.data.from)}</SettingsText>
      ) : (
        <SettingsText>{words.missing}</SettingsText>
      )}
    </Panel>
  )
}

/**
 * What tells one stored mail server from another, for the form that reads
 * once what it begins with: everything it shows, and when the password was
 * set, which is all a new password changes. Not when the row last changed:
 * no answer says that (opengewerk-haustechnik#157).
 */
function keyOf(stored: MailServer | null): string {
  return stored === null
    ? 'neu'
    : JSON.stringify([
        stored.host,
        stored.port,
        stored.security,
        stored.username,
        stored.fromAddress,
        stored.signature,
        stored.password,
        stored.passwordSetAt,
      ])
}

/**
 * The mail server of the tenant, for whoever may read it, which an
 * application gives to few: the login to a mailbox is a way of writing in the
 * tenant's name to anybody. The form is remounted after every save, so that
 * it shows what the server now keeps; what happened stays above it, here.
 */
export function MailServerSection({
  mayWrite,
  words,
}: {
  readonly mayWrite: boolean
  readonly words: MailServerWords
}) {
  const stored = useQuery({ queryKey: mailServerKey, queryFn: mailServer })
  const [said, say, settled, rounds] = useSaidOf<Said>(keyOf(stored.data ?? null))
  const saving = useIsMutating({ mutationKey: mailServerKey }) > 0
  const [server, round] = useStill(stored.data ?? null, saving, rounds)

  return (
    <Panel title="Mailserver" roomy>
      <div className="flex flex-col gap-3">
        <SettingsText>
          {`${words.what} Die Angaben stehen beim E-Mail-Anbieter, meist unter „SMTP“ oder „Postausgangsserver“.`}
        </SettingsText>

        <AsRead
          asked={stored}
          otherwise="Die Angaben zum Mailserver kamen nicht an."
          locked={mayWrite}
        >
          {() => (
            <MailServerForm
              key={round}
              stored={server}
              mayWrite={mayWrite}
              words={words}
              saving={saving}
              onSaid={say}
              onSettled={settled}
            />
          )}
        </AsRead>

        {said?.tone === 'status' ? <Saved>{said.text}</Saved> : null}
        {said?.tone === 'alert' ? (
          <p role="alert" className="text-[13px] font-semibold text-conflict">
            {said.text}
          </p>
        ) : null}
      </div>
    </Panel>
  )
}

function MailServerForm({
  stored,
  mayWrite,
  words,
  saving,
  onSaid,
  onSettled,
}: {
  readonly stored: MailServer | null
  readonly mayWrite: boolean
  readonly words: MailServerWords
  /** Whether something is saved, removed or checked, also from a form that is gone. */
  readonly saving: boolean
  readonly onSaid: (said: Said | null, of?: SaidOf) => void
  /** The change is read. */
  readonly onSettled: (own: boolean) => void
}) {
  const queries = useQueryClient()

  const stands = connectionOf(stored)
  const [draft, setDraft, , , lost] = useFollowingDraft({
    connection: stands,
    signature: stored?.signature ?? '',
  })
  const { connection, signature } = draft
  const { host, security, port, username, password, fromAddress } = connection
  const change = (fields: Partial<MailConnection>) => {
    setDraft((before) => ({ ...before, connection: { ...before.connection, ...fields } }))
  }

  const template = signature.trim() === '' ? null : signature
  const signatureProblem = words.signature.problem(signature)
  const Previews = words.signature.Previews

  function input(): MailServerInput {
    return {
      host,
      port: port.trim() === '' ? null : Number(port),
      security,
      username: username.trim() === '' ? null : username,
      // Sent only when typed: an empty field keeps the password there is.
      ...(password === '' ? {} : { password }),
      fromAddress,
      signature: template,
    }
  }

  // The form stays held until it is there, and is drawn anew with it. What was
  // saved is not said beside what somebody else has set since.
  const refresh = async (saved: MailServer | null) => {
    await readAnew(queries, mailServerKey, ['mail-status'])
    onSettled(
      keyOf(queries.getQueryData<MailServer | null>(mailServerKey) ?? null) === keyOf(saved),
    )
  }

  const save = useMutation({
    mutationKey: mailServerKey,
    mutationFn: () => saveMailServer(input()),
    onSuccess: (saved) => {
      onSaid(saidOfSaving(saved), 'change')

      return refresh(saved.server)
    },
    onError: (error) => {
      lost(error, draft)
      onSaid({ tone: 'alert', text: saidWhy(error, 'Die Angaben ließen sich nicht speichern.') })
    },
  })

  const check = useMutation({
    mutationKey: mailServerKey,
    // Says it as of when it was asked, not of what somebody else has set since.
    mutationFn: (_say: typeof onSaid) => checkMailServer(input()),
    onSuccess: (result, say) => {
      say(saidOfCheck(result, username.trim() !== ''), 'sent')
    },
    onError: (error, say) => {
      say({ tone: 'alert', text: saidWhy(error, 'Die Prüfung kam nicht zustande.') }, 'sent')
    },
  })

  const [asking, setAsking] = useAskedAbout(keyOf(stored))
  const remove = useMutation({
    mutationKey: mailServerKey,
    mutationFn: removeMailServer,
    onSuccess: () => {
      setAsking(false)
      onSaid(
        {
          tone: 'status',
          text:
            'Der Mailserver ist entfernt, samt Anmeldung. E-Mails, die noch warteten, gehen nicht ' +
            'mehr hinaus.',
        },
        'change',
      )

      return refresh(null)
    },
    onError: (error) => {
      setAsking(false)
      onSaid({ tone: 'alert', text: saidWhy(error, 'Der Mailserver ließ sich nicht entfernen.') })
    },
  })

  const working = saving

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSaid(null)
        save.mutate()
      }}
    >
      <fieldset disabled={!mayWrite} className="flex min-w-0 flex-col gap-3">
        <SetMeanwhile typed={connection} stands={stands} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1.3fr)_minmax(0,0.8fr)]">
          <div className="min-w-0 sm:col-span-2 lg:col-span-1">
            <Field
              readOnly={working}
              label="Server"
              name="host"
              autoComplete="off"
              required
              value={host}
              onChange={(event) => {
                change({ host: event.target.value })
              }}
              hint="Etwa smtp.ionos.de, ohne smtp:// davor und ohne Port."
            />
          </div>
          <SelectField
            disabled={working}
            label="Verschlüsselung"
            value={security}
            options={smtpSecurities.map((value) => ({ value, label: securityLabels[value] }))}
            onChange={(value) => {
              // A port that was only the one that went with the old choice
              // follows the new one, instead of staying 587 under TLS.
              if (port === String(defaultSmtpPorts[security])) {
                change({ port: '' })
              }

              change({ security: value as SmtpSecurity })
            }}
          />
          <Field
            readOnly={working}
            label="Port"
            name="port"
            inputMode="numeric"
            numeric
            value={port}
            placeholder={String(defaultSmtpPorts[security])}
            onChange={(event) => {
              change({ port: event.target.value })
            }}
            hint="Leer lassen für den Port, der zur Verschlüsselung gehört."
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field
            readOnly={working}
            label="Benutzername"
            name="username"
            autoComplete="off"
            value={username}
            onChange={(event) => {
              change({ username: event.target.value })
            }}
            hint="Meist die E-Mail-Adresse des Postfachs. Leer für einen Mailserver ohne Anmeldung."
          />
          <Field
            label="Passwort"
            name="password"
            type="password"
            autoComplete="new-password"
            value={password}
            disabled={username.trim() === '' || working}
            onChange={(event) => {
              change({ password: event.target.value })
            }}
            problem={
              stored?.password === 'unreadable'
                ? 'Das gespeicherte Passwort lässt sich nicht mehr lesen, weil SESSION_SECRET der ' +
                  'Instanz getauscht wurde. Bitte neu eingeben; bis dahin geht keine E-Mail hinaus.'
                : undefined
            }
            hint={
              stored?.password === 'set'
                ? `Gespeichert${stored.passwordSetAt ? ` am ${moment(stored.passwordSetAt)}` : ''}. ` +
                  'Leer lassen, um es zu behalten.'
                : 'Wird verschlüsselt gespeichert und nie wieder angezeigt.'
            }
          />
          <div className="min-w-0 sm:col-span-2 lg:col-span-1">
            <Field
              readOnly={working}
              label="Absenderadresse"
              name="fromAddress"
              type="email"
              autoComplete="off"
              required
              value={fromAddress}
              onChange={(event) => {
                change({ fromAddress: event.target.value })
              }}
              hint={`Von dieser Adresse gehen die E-Mails hinaus. ${words.senderName}`}
            />
          </div>
        </div>
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <TextArea
            readOnly={working}
            label="Signatur"
            name="signature"
            rows={4}
            value={signature}
            placeholder={words.signature.placeholder}
            onChange={(event) => {
              const typed = event.target.value

              setDraft((before) => ({ ...before, signature: typed }))
            }}
            problem={signatureProblem}
            hint={words.signature.hint}
          />
          <Previews template={template} />
        </div>
      </fieldset>

      {mayWrite ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            tone="primary"
            icon={Check}
            disabled={working || signatureProblem !== undefined}
          >
            {save.isPending ? 'Wird geprüft' : 'Speichern'}
          </Button>
          <Button
            type="button"
            icon={RefreshCw}
            disabled={working}
            onClick={() => {
              onSaid(null)
              check.mutate(onSaid)
            }}
          >
            {check.isPending ? 'Wird geprüft' : 'Verbindung prüfen'}
          </Button>
          {stored ? (
            <Button
              type="button"
              tone="danger"
              disabled={working}
              onClick={() => {
                onSaid(null)
                setAsking(true)
              }}
            >
              Mailserver entfernen
            </Button>
          ) : null}
          <Confirm
            open={asking}
            title="Mailserver entfernen?"
            confirm="Entfernen"
            busy={remove.isPending}
            onConfirm={() => {
              remove.mutate()
            }}
            onCancel={() => {
              setAsking(false)
            }}
          >
            Die Anmeldung beim Mailserver wird gelöscht. E-Mails, die noch warten, gehen danach
            nicht mehr hinaus, bis wieder ein Mailserver eingetragen ist.
          </Confirm>
        </div>
      ) : null}
    </form>
  )
}

/** One case of a signature: who sent the message, and how the signature reads under it. */
export interface SignatureCase {
  readonly title: string
  readonly text: string
}

/**
 * How a signature reads under a message, one case beside the other. For the
 * component an application hands in as `Previews`.
 */
export function SignaturePreviews({ cases }: { readonly cases: readonly SignatureCase[] }) {
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {cases.map((one) => (
        <figure key={one.title} className="flex min-w-0 flex-col gap-1">
          <figcaption className="text-[12px] font-semibold text-ink-faint">{one.title}</figcaption>
          <pre className="rounded-[4px] border border-line bg-ground px-3 py-2.5 font-sans text-[13px] leading-[1.45] whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
            {`-- \n${one.text}`}
          </pre>
        </figure>
      ))}
    </div>
  )
}
