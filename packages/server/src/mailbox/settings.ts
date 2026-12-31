import type { TenantId } from '@opengewerk/domain'
import { isHostName, type SecretKey, type TenantTransaction } from '@opengewerk/platform-server'
import { eq, sql } from 'drizzle-orm'

import { invoiceMailboxes, mailboxMails } from '../database/schema/index.js'
import { forgetSecret, keepSecret, readSecret } from '../secrets/store.js'
import type { MailboxConnection } from './client.js'

/** The settings of the mailbox a business has its invoices sent to (#339). */

export const mailboxSecurities = ['tls', 'starttls'] as const

export type MailboxSecurity = (typeof mailboxSecurities)[number]

export const defaultMailboxPorts: Readonly<Record<MailboxSecurity, number>> = {
  tls: 993,
  starttls: 143,
}

/** What the settings screen sends; without a password the one there is stays. */
export interface MailboxInput {
  readonly host: string
  readonly port: number
  readonly security: MailboxSecurity
  readonly username: string
  readonly folder: string
  readonly password: string | null
}

/** The settings as a screen sees them, never with the password. */
export interface MailboxView extends Omit<MailboxInput, 'password'> {
  readonly password: 'set' | 'unreadable'
  readonly problem: string | null
  /** Whether it waits for somebody to look at the settings. */
  readonly stopped: boolean
}

/** Why the settings are not kept, in a sentence. */
export class MailboxInvalid extends Error {}

/** Somebody else saved or removed the mailbox while these settings were tried. */
export class MailboxSavedMeanwhile extends Error {}

function textIn(values: Readonly<Record<string, unknown>>, key: string): string {
  const value = values[key]

  return typeof value === 'string' ? value.trim() : ''
}

export function mailboxInput(body: unknown): MailboxInput {
  const values = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  const security = mailboxSecurities.find((each) => each === values['security'])
  const [host, username, named] = [
    textIn(values, 'host'),
    textIn(values, 'username'),
    textIn(values, 'folder') || 'INBOX',
  ]
  // The one name that is the same in any case (RFC 9051, section 5.1): kept in
  // one, or reading would begin anew and pass over what still waits.
  const folder = named.toUpperCase() === 'INBOX' ? 'INBOX' : named
  const password = values['password']

  if (security === undefined) {
    throw new MailboxInvalid('Die Verschlüsselung ist TLS oder STARTTLS.')
  }

  // Only where none is said: what a form could not read as a number comes as null.
  const port = values['port'] === undefined ? defaultMailboxPorts[security] : values['port']

  if (!isHostName(host)) {
    throw new MailboxInvalid(
      'Der Server ist ein Name wie imap.example.de, ohne Protokoll und Port.',
    )
  }

  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new MailboxInvalid('Der Port ist eine Zahl zwischen 1 und 65535.')
  }

  if (username === '' || username.length > 320) {
    throw new MailboxInvalid('Der Benutzername fehlt. Meist ist es die E-Mail-Adresse.')
  }

  if (folder.length > 200) {
    throw new MailboxInvalid('Der Name des Ordners ist zu lang.')
  }

  if (
    password !== undefined &&
    password !== null &&
    (typeof password !== 'string' || password.length > 500)
  ) {
    throw new MailboxInvalid('Das Passwort ist ein Text.')
  }

  return {
    host,
    port,
    security,
    username,
    folder,
    password: typeof password === 'string' && password !== '' ? password : null,
  }
}

/** One writer of the settings at a time, the first one included. */
async function settingsLock(tx: TenantTransaction, tenantId: TenantId): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-mailbox:${tenantId}`}, 0))`,
  )
}

/**
 * Many readers beside each other, and none beside a writer: the row and the
 * password are two statements. Saved between the two, the new password would
 * go to the server from before.
 */
async function settingsRead(tx: TenantTransaction, tenantId: TenantId): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended(${`invoice-mailbox:${tenantId}`}, 0))`,
  )
}

export type MailboxRow = typeof invoiceMailboxes.$inferSelect

export async function mailboxRow(tx: TenantTransaction): Promise<MailboxRow | null> {
  const [row] = await tx.select().from(invoiceMailboxes)

  return row ?? null
}

/** The settings a save began with; another save, or a removal, makes it another one. */
const stateOf = (row: MailboxRow | null): string | null =>
  row === null ? null : `${row.id}:${String(row.revision)}`

/** Whether the kept password was typed in for this server and login. */
const sameLogin = (row: MailboxRow, wanted: MailboxInput): boolean =>
  row.host.toLowerCase() === wanted.host.toLowerCase() &&
  row.port === wanted.port &&
  row.security === wanted.security &&
  row.username === wanted.username

export async function mailboxView(
  tx: TenantTransaction,
  tenantId: TenantId,
  key: SecretKey,
): Promise<MailboxView | null> {
  await settingsRead(tx, tenantId)

  const row = await mailboxRow(tx)

  if (row === null) {
    return null
  }

  const secret = await readSecret(tx, key, tenantId, 'imap_password')

  return {
    host: row.host,
    port: row.port,
    security: row.security,
    username: row.username,
    folder: row.folder,
    password: secret.state === 'readable' ? 'set' : 'unreadable',
    problem: row.problem,
    stopped: row.stopped,
  }
}

/** The kept mailbox with its password, or null where there is none or it no longer opens. */
export async function keptConnection(
  tx: TenantTransaction,
  tenantId: TenantId,
  key: SecretKey,
): Promise<{ readonly row: MailboxRow; readonly connection: MailboxConnection | null } | null> {
  await settingsRead(tx, tenantId)

  const row = await mailboxRow(tx)

  if (row === null) {
    return null
  }

  const secret = await readSecret(tx, key, tenantId, 'imap_password')

  return {
    row,
    connection:
      secret.state === 'readable'
        ? {
            host: row.host,
            port: row.port,
            security: row.security,
            username: row.username,
            folder: row.folder,
            password: secret.value,
          }
        : null,
  }
}

/**
 * The settings somebody is about to save, as a connection to try. The
 * password kept goes to the server and the login it was typed in for and to
 * no other: whoever may change the settings could otherwise have it sent to a
 * server of their own.
 */
export async function connectionToTry(
  tx: TenantTransaction,
  tenantId: TenantId,
  key: SecretKey,
  wanted: MailboxInput,
): Promise<{ readonly connection: MailboxConnection; readonly before: MailboxRow | null }> {
  const { password, ...settings } = wanted

  if (password !== null) {
    return { connection: { ...settings, password }, before: await mailboxRow(tx) }
  }

  const kept = await keptConnection(tx, tenantId, key)

  if (kept === null || kept.connection === null || !sameLogin(kept.row, wanted)) {
    throw new MailboxInvalid(
      'Das Passwort fehlt. Für einen anderen Server oder Benutzer muss es neu eingegeben werden.',
    )
  }

  return {
    connection: { ...settings, password: kept.connection.password },
    before: kept.row,
  }
}

/**
 * Keeps settings the mail server took, and where reading begins: with the
 * next mail that comes. What lies in the folder already was dealt with before
 * there was a mailbox here. The same folder goes on where it was, also over
 * another port, so that nothing is left out between the two. Where the server
 * numbers its mails anew, what was kept stays as it is as well: the next pass
 * sees the new numbering and reads the last two weeks again.
 *
 * `before` is what the settings were tried against. Changed meanwhile, they
 * are not kept: what the server took was another login.
 */
export async function keepMailbox(
  tx: TenantTransaction,
  tenantId: TenantId,
  key: SecretKey,
  wanted: MailboxInput,
  opened: { readonly uidValidity: string; readonly uidNext: number },
  before: MailboxRow | null,
): Promise<void> {
  await settingsLock(tx, tenantId)

  // Held, so that no pass that runs meanwhile moves on the number kept here.
  const [row = null] = await tx.select().from(invoiceMailboxes).for('update')

  if (stateOf(row) !== stateOf(before)) {
    throw new MailboxSavedMeanwhile(
      'Das Rechnungspostfach wurde inzwischen geändert. Bitte die Seite neu laden.',
    )
  }

  const { password, ...settings } = wanted
  const goesOn =
    row !== null &&
    row.host.toLowerCase() === wanted.host.toLowerCase() &&
    row.username === wanted.username &&
    row.folder === wanted.folder &&
    // A number that was not given out yet is of another mailbox. The one from
    // before the server was asked: a pass that ran since may be further on by
    // now, in this mailbox or in its new numbering.
    (row.uidValidity !== opened.uidValidity ||
      row.uidValidity !== before?.uidValidity ||
      before.lastUid < opened.uidNext)
  const values = {
    ...settings,
    uidValidity: goesOn ? row.uidValidity : opened.uidValidity,
    lastUid: goesOn ? row.lastUid : opened.uidNext - 1,
    againTo: goesOn ? row.againTo : 0,
    problem: null,
    stopped: false,
    revision: (row?.revision ?? 0) + 1,
    ...(password === null ? {} : { passwordSetAt: new Date() }),
  }

  if (password !== null) {
    await keepSecret(tx, key, tenantId, 'imap_password', password)
  }

  await tx
    .insert(invoiceMailboxes)
    .values({ tenantId, ...values })
    .onConflictDoUpdate({
      target: invoiceMailboxes.tenantId,
      set: { ...values, updatedAt: new Date() },
    })
}

/** Takes the mailbox away with its login; what came from it stays. */
export async function removeMailbox(tx: TenantTransaction, tenantId: TenantId): Promise<boolean> {
  await settingsLock(tx, tenantId)
  await forgetSecret(tx, tenantId, 'imap_password')
  const gone = await tx
    .delete(invoiceMailboxes)
    .where(eq(invoiceMailboxes.tenantId, tenantId))
    .returning({ id: invoiceMailboxes.id })

  // Behind the mailbox: a pass that is just taking a mail in is through by then.
  await tx.delete(mailboxMails).where(eq(mailboxMails.tenantId, tenantId))

  return gone.length > 0
}
