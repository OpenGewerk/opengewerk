import {
  defaultSmtpPorts,
  type InstanceMailServerState,
  type InstanceMailServerView,
  smtpSecurities,
  type SmtpSecurity,
} from '@opengewerk/platform-domain'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, RefreshCw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import { useInstanceSentences } from '../application.js'
import { Button } from '../components/button.js'
import { Confirm } from '../components/confirm.js'
import { Field, SelectField } from '../components/field.js'
import { Panel } from '../components/panel.js'
import { date } from '../format.js'
import { connectionOf, type MailConnection, SetMeanwhile } from '../office/mail-connection.js'
import { FromBefore, missing, UntilRead } from '../office/from-before.js'
import { Reconfirmation } from '../office/passkeys.js'
import { SettingsText } from '../office/settings.js'
import {
  checkInstanceMailServer,
  type InstanceMailServerCheck,
  type InstanceMailServerInput,
  instanceMailServer,
  removeInstanceMailServer,
  saveInstanceMailServer,
} from '../session/instance.js'
import { useAskedAbout } from '../session/asked-about.js'
import { useFollowingDraft } from '../session/following-draft.js'
import { readAnew } from '../session/read-anew.js'
import { type SaidOf, useSaidOf, useStill } from '../session/said-of.js'
import { RequestRefused } from '../sync/transport.js'

const mailServerKey = ['instance-mail-server'] as const

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

const securityLabels: Readonly<Record<SmtpSecurity, string>> = {
  starttls: 'STARTTLS, Port 587 (üblich)',
  tls: 'TLS, Port 465',
  none: 'Keine, nur für einen Mailserver im eigenen Netz',
}

/** A sentence under the form, about what just happened. */
interface Said {
  readonly tone: 'status' | 'alert'
  readonly text: string
}

/** What a server that answered took. A login is named only where there was one. */
function saidOfCheck(check: InstanceMailServerCheck, withLogin: boolean): Said {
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
 * What saving did. Saved with a server that did not answer is the connection
 * that was already kept, and it says so.
 */
function saidOfSaving(saved: {
  readonly server: InstanceMailServerView
  readonly check: InstanceMailServerCheck
}): Said {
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

/** What asks for the confirmation with the password before it goes out. */
type Change = 'save' | 'remove'

/**
 * The mail server of the instance (opengewerk-haustechnik#81),
 * `instance_mail()` of the canvas: what goes to an account, the link to a new
 * password and the notice of a new passkey, goes out through it and through
 * the mail server of no tenant, because an account belongs to the instance.
 * Why that is so, and what is missing without it, the application says in its
 * word for a tenant.
 *
 * Saving and removing it ask for the confirmation with the password and the
 * code from the app first, as changing one's own address does
 * (opengewerk-haustechnik#360): whoever sets this server up could read the
 * links to new passwords there. That every tenant learns of a change is the
 * server's.
 */
export function InstanceMailServer() {
  const sentences = useInstanceSentences().settings
  const state = useQuery({ queryKey: mailServerKey, queryFn: instanceMailServer })
  const [said, say, settled, rounds] = useSaidOf<Said>(keyOf(state.data?.server ?? null))
  const saving = useIsMutating({ mutationKey: mailServerKey }) > 0
  // Which change waits for the confirmation with the password, if one does. The form
  // stands still from then on: drawn anew, it would take the question away.
  const [confirming, setConfirming] = useState<Change | null>(null)

  // The question is gone with the form, and does not come back with the next one.
  if (confirming !== null && (missing(state) || state.data?.sends === false)) {
    setConfirming(null)
  }

  const [server, round] = useStill(
    state.data?.server ?? null,
    saving || confirming !== null,
    rounds,
  )

  return (
    <Panel title="Mailserver der Instanz" roomy>
      <div className="flex flex-col gap-3">
        <SettingsText muted>{sentences.accountMail}</SettingsText>
        {state.data === undefined || missing(state) ? (
          <SettingsText muted>
            {state.isError
              ? saidWhy(state.error, 'Der Mailserver der Instanz kam nicht an.')
              : 'Wird geladen.'}
          </SettingsText>
        ) : !state.data.sends ? (
          <SettingsText muted>
            Diese Instanz verschickt keine E-Mails, sie ist geschlossen oder ohne Versand gestartet.
            Ein Mailserver lässt sich hier erst eintragen, wenn sie E-Mails verschickt.
          </SettingsText>
        ) : (
          <>
            <FromBefore asked={state} locked />
            {state.data.server === null ? (
              <div
                role="note"
                className="flex items-start gap-2 rounded-[5px] border border-line bg-surface-sunken px-3 py-2.5 text-[13px] leading-[1.45]"
              >
                <TriangleAlert
                  size={16}
                  strokeWidth={2.2}
                  aria-hidden="true"
                  className="mt-px shrink-0 text-ink-muted"
                />
                <span>{sentences.accountMailMissing}</span>
              </div>
            ) : null}
            <UntilRead asked={state}>
              <MailServerForm
                // Drawn anew after a change made here. What somebody else sets meanwhile, the form follows.
                key={round}
                stored={server}
                saving={saving}
                confirming={confirming}
                onConfirming={setConfirming}
                onSaid={say}
                onSettled={settled}
              />
            </UntilRead>
            {said ? (
              <p
                role={said.tone}
                className={
                  said.tone === 'alert'
                    ? 'text-[13px] font-semibold text-conflict'
                    : 'flex items-center gap-2 text-[13px] text-done'
                }
              >
                {said.tone === 'status' ? (
                  <Check size={15} strokeWidth={2.4} aria-hidden="true" className="shrink-0" />
                ) : null}
                {said.text}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Panel>
  )
}

/** What tells one stored mail server from another: everything the form shows, and when the password was set. */
function keyOf(stored: InstanceMailServerView | null): string {
  return stored === null
    ? 'none'
    : JSON.stringify([
        stored.host,
        stored.port,
        stored.security,
        stored.username,
        stored.fromAddress,
        stored.password,
        stored.passwordSetAt,
      ])
}

function MailServerForm({
  stored,
  saving,
  confirming,
  onConfirming,
  onSaid,
  onSettled,
}: {
  readonly stored: InstanceMailServerView | null
  /** Whether something is saved, removed or checked, also from a form that is gone. */
  readonly saving: boolean
  readonly confirming: Change | null
  readonly onConfirming: (change: Change | null) => void
  readonly onSaid: (said: Said | null, of?: SaidOf) => void
  /** The change is read. */
  readonly onSettled: (own: boolean) => void
}) {
  const queries = useQueryClient()
  const stands = connectionOf(stored)
  const [draft, setDraft, , , lost] = useFollowingDraft({
    connection: stands,
  })
  const { connection } = draft
  const { host, security, port, username, password, fromAddress } = connection
  const change = (fields: Partial<MailConnection>) => {
    setDraft((before) => ({ ...before, connection: { ...before.connection, ...fields } }))
  }
  const [asking, setAsking] = useAskedAbout(keyOf(stored))

  function input(): InstanceMailServerInput {
    return {
      host,
      port: port.trim() === '' ? null : Number(port),
      security,
      username: username.trim() === '' ? null : username,
      // Sent only when typed: an empty field keeps the password there is.
      ...(password === '' ? {} : { password }),
      fromAddress,
    }
  }

  // The form stays held until it is there. What was saved is not said beside
  // what somebody else has set since.
  const refresh = async (saved: InstanceMailServerView | null) => {
    await readAnew(queries, mailServerKey)

    const stands = queries.getQueryData<InstanceMailServerState>(mailServerKey)

    onSettled(keyOf(stands?.server ?? null) === keyOf(saved))
  }

  const save = useMutation({
    mutationKey: mailServerKey,
    mutationFn: () => saveInstanceMailServer(input()),
    onSuccess: (saved) => {
      onSaid(saidOfSaving(saved), 'change')
      change({ password: '' })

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
    mutationFn: (_say: typeof onSaid) => checkInstanceMailServer(input()),
    onSuccess: (result, say) => {
      say(saidOfCheck(result, username.trim() !== ''), 'sent')
    },
    onError: (error, say) => {
      say({ tone: 'alert', text: saidWhy(error, 'Die Prüfung kam nicht zustande.') }, 'sent')
    },
  })
  const remove = useMutation({
    mutationKey: mailServerKey,
    mutationFn: removeInstanceMailServer,
    onSuccess: () => {
      setAsking(false)
      onSaid({ tone: 'status', text: 'Der Mailserver ist entfernt, samt Anmeldung.' }, 'change')

      return refresh(null)
    },
    onError: (error) => {
      setAsking(false)
      onSaid({ tone: 'alert', text: saidWhy(error, 'Der Mailserver ließ sich nicht entfernen.') })
    },
  })
  const working = saving || confirming !== null

  return (
    <div className="flex flex-col gap-3">
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          onSaid(null)
          onConfirming('save')
        }}
      >
        <SetMeanwhile typed={connection} stands={stands} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1.3fr)_minmax(0,0.8fr)]">
          <div className="min-w-0 sm:col-span-2 lg:col-span-1">
            <Field
              readOnly={working}
              label="Server"
              name="host"
              autoComplete="off"
              value={host}
              onChange={(event) => {
                change({ host: event.target.value })
              }}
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
            hint="Leer für den Port der Verschlüsselung."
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
          />
          <Field
            readOnly={working}
            label="Passwort"
            name="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => {
              change({ password: event.target.value })
            }}
            {...(stored?.password === 'unreadable'
              ? {
                  problem:
                    'Das gespeicherte Passwort lässt sich nicht mehr lesen. Es muss neu eingegeben werden.',
                }
              : stored?.password === 'set' && stored.passwordSetAt
                ? {
                    hint: `Gespeichert am ${date(stored.passwordSetAt)}. Leer lassen, um es zu behalten.`,
                  }
                : {})}
          />
          <Field
            readOnly={working}
            label="Absenderadresse"
            name="fromAddress"
            type="email"
            autoComplete="off"
            value={fromAddress}
            onChange={(event) => {
              change({ fromAddress: event.target.value })
            }}
            hint="Davor steht der Name der Anwendung."
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" tone="primary" icon={Check} disabled={working}>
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
          <span className="self-center text-[12px] text-ink-muted">
            Mit erneuter Bestätigung durch Passwort und Code.
          </span>
          <Confirm
            open={asking}
            title="Mailserver entfernen?"
            confirm="Entfernen"
            busy={remove.isPending}
            onConfirm={() => {
              setAsking(false)
              onConfirming('remove')
            }}
            onCancel={() => {
              setAsking(false)
            }}
          >
            Die Anmeldung beim Mailserver wird gelöscht. Danach geht keine E-Mail mehr an ein Konto,
            auch kein Link zu einem neuen Passwort, bis wieder ein Mailserver eingetragen ist.
          </Confirm>
        </div>
      </form>
      {confirming ? (
        <section
          aria-label="Mailserver der Instanz bestätigen"
          className="rounded-[5px] border border-line bg-surface-sunken p-3"
        >
          <Reconfirmation
            narrow
            onConfirmed={() => {
              const change = confirming

              onConfirming(null)

              if (change === 'save') {
                save.mutate()
              } else {
                remove.mutate()
              }
            }}
            onCancel={() => {
              onConfirming(null)
            }}
          />
        </section>
      ) : null}
    </div>
  )
}
