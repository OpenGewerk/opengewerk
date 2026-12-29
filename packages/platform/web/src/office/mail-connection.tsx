import { defaultSmtpPorts, type SmtpSecurity } from '@opengewerk/platform-domain'
import { useState } from 'react'

import { SettingsText } from './settings.js'

/** What both views of a stored mail server say of its connection. */
interface StoredConnection {
  readonly host: string
  readonly port: number
  readonly security: SmtpSecurity
  readonly username: string | null
  readonly fromAddress: string
}

/** The connection to a mail server as a form holds it: text as typed. */
export interface MailConnection {
  readonly host: string
  readonly security: SmtpSecurity
  readonly port: string
  readonly username: string
  readonly password: string
  readonly fromAddress: string
}

/**
 * The connection as it is stored. The password never comes back, so its field
 * begins empty.
 *
 * To a form it is one field of its draft and not six: a password typed for one
 * server beside the address of another, which somebody else has set meanwhile,
 * would be sent there with the next check (opengewerk#1460).
 */
export function connectionOf(stored: StoredConnection | null): MailConnection {
  return {
    host: stored?.host ?? '',
    security: stored?.security ?? 'starttls',
    port: stored && stored.port !== defaultSmtpPorts[stored.security] ? String(stored.port) : '',
    username: stored?.username ?? '',
    password: '',
    fromAddress: stored?.fromAddress ?? '',
  }
}

/** A connection as the server would keep it, but for the password, which nobody reads back. */
function asKept({ host, security, port, username, fromAddress }: MailConnection): MailConnection {
  return {
    host: host.trim(),
    security,
    port:
      port.trim() === '' || Number(port) === defaultSmtpPorts[security] ? '' : String(Number(port)),
    username: username.trim(),
    password: '',
    fromAddress: fromAddress.trim(),
  }
}

/**
 * Says that somebody else has set another server since this one was typed in
 * here. What was typed stays as a whole, and saving it takes theirs away.
 */
export function SetMeanwhile({
  typed,
  stands,
}: {
  readonly typed: MailConnection
  readonly stands: MailConnection
}) {
  const now = JSON.stringify(stands)
  // Theirs is not told from one's own that was stored and whose answer got lost:
  // the password alone is no other server, as nobody ever reads it back.
  const same = JSON.stringify(asKept(typed)) === now
  /** What stood there when nothing else was typed yet. */
  const [before, setBefore] = useState(now)

  if (same && before !== now) {
    setBefore(now)
  }

  return same || before === now ? null : (
    <div role="status">
      <SettingsText muted>
        Jemand anderes hat den Mailserver inzwischen geändert. Hier stehen noch die eigenen Angaben,
        und Speichern ersetzt damit den neuen Stand.
      </SettingsText>
    </div>
  )
}
