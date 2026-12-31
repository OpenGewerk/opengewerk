import { createHash } from 'node:crypto'

import { HttpException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common'
import { fileNotChecked, largestFileBytes, type TenantId } from '@opengewerk/domain'
import {
  Database,
  everyTenant,
  fileRowFor,
  type RepeatingJob,
  scannerWaitMs,
  type SecretKey,
  startRepeating,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, eq, inArray, lt, or } from 'drizzle-orm'

import type { RequestIdentity } from '../api/identity.js'
import { IncomingFiles } from '../api/incoming-file.js'
import { acceptInvoice } from '../api/read-or-refuse.js'
import {
  incomingInvoices,
  invoiceMailboxes,
  mailboxFiles,
  mailboxMails,
} from '../database/schema/index.js'
import { isPdf } from '../purchase/is-pdf.js'
import { UnreadableInvoice } from '../purchase/invoice-xml.js'
import { type InvoiceToKeep, type ReadingBudget, readingBudget } from '../purchase/read-received.js'
import { keepReceivedInvoice } from '../purchase/received-invoices.js'
import { todayInGermany } from '../today.js'
import {
  type FoundMail,
  MailboxRefused,
  type MailboxSession,
  MailboxUnreachable,
  largestMailBytes,
  type OpenMailbox,
} from './client.js'
import { type MailFile, readMail, UnreadableMail } from './read-mail.js'
import { keptConnection, type MailboxRow } from './settings.js'

/** What the mailboxes need from the instance: the key their login is sealed with, and a way in. */
export interface InvoiceMailboxContext {
  readonly key: SecretKey
  readonly open: OpenMailbox
  /** Shorter in a test. */
  readonly answerWithinMs?: number
}

/** The context under which a module hands it in, null on an instance that fetches nothing. */
export const INVOICE_MAILBOX = Symbol('InvoiceMailbox')

/** How many mails one pass reads, so that a full mailbox holds up no other business. */
export const mostMailsPerPass = 20

/** How many files of one mail are taken in; a delivery of invoices has a handful. */
export const mostFilesPerMail = 50

/** How long a pass goes on to the next mail: the other businesses wait behind it. */
const passMs = 180_000

/**
 * How often a mail is tried that fails by itself before the next ones go on:
 * an hour's worth of passes, those somebody asked for not counted.
 */
export const triesPerMail = 12

/** The same for one whose files keep the scanner for minutes: nobody else of the business gets to it then. */
export const triesPerSlowMail = 3

/** How many of the mails behind one are asked for in a pass before the server is taken for the one that fails. */
const mostAskedInstead = 3

/** How long the files of one mail are read: fifty honest ones take a while on a small server. */
const mailReadMs = 120_000

/** How long the mails behind one are asked for before that is no answer. */
const askedInsteadMs = 60_000

/** How many files of one mail are named that were not kept; the others are counted. */
const mostRefusalsNamed = 5

/** How long the files of one mail are looked at before the next one of them is left for another try. */
const mailScanMs = 300_000

/** How long a mailbox that stopped is left alone after somebody asked for a pass. */
const askedAgainMs = 300_000

/** How far back a folder is read whose mails the server numbered anew. */
const daysReadAgain = 14

/**
 * How long a mail is remembered as dealt with. One of the days read again
 * came before it was, and the day begins elsewhere at some servers.
 */
const daysRemembered = daysReadAgain + 2

/** How long somebody who asked for a pass waits for its end: many a proxy gives up after a minute. */
const answerWithinMs = 45_000

/** What a pass took in, and how often it left something out and says why. */
interface Counts {
  readonly invoices: number
  readonly files: number
  readonly refused: number
}

/** What somebody who asked for a pass is told. */
export type MailboxPass =
  | ({ readonly state: 'read' } & Counts)
  | { readonly state: 'none' | 'busy' | 'stopped' | 'running' }
  | { readonly state: 'failed'; readonly problem: string }

/** A mail of a pass, and whether it was there when the server numbered its mails anew. */
type MailToTake = FoundMail & { readonly again: boolean }

/** The checksum of a mail once it was fetched, also for whoever only tells of it afterwards. */
interface Fetched {
  sha256: string | null
}

type KeptFile = Awaited<ReturnType<IncomingFiles['fromMail']>>

/** A file of a mail, after the scanner and a look at it. */
type Taken =
  | {
      readonly kind: 'kept'
      readonly name: string
      readonly mediaType: string
      readonly sha256: string
      readonly blob: KeptFile['blob']
      /** The e-invoice in it, or null for a PDF somebody enters by hand. */
      readonly read: InvoiceToKeep | null
    }
  | { readonly kind: 'refused'; readonly name: string; readonly problem: string }

/** The server listed the mail and does not hand it over, which may lie at this one mail. */
class MailNotHandedOver extends MailboxUnreachable {}

/** The settings were changed while the mailbox was read: what was read so far stays, the rest waits. */
class MailboxChanged extends Error {}

/**
 * Fetches the invoices of the businesses out of their mailboxes (#339). An
 * e-invoice goes where one somebody takes in by hand goes, a PDF without one
 * waits to be entered, and a mail without either is left alone, unread.
 *
 * The mail itself is not kept: one that only carries a file is the envelope
 * of it (GoBD). Nothing is ever deleted or moved in the mailbox; a mail
 * something was taken from is marked as read.
 */
@Injectable()
export class InvoiceMailboxes {
  private readonly busy = new Set<TenantId>()
  private readonly looked = new Map<TenantId, Date>()
  private readonly failures = new Map<string, number>()
  private readonly retried = new Map<TenantId, number>()
  private readonly begun = new Set<Promise<unknown>>()
  private ending = false

  constructor(
    private readonly database: Database,
    private readonly files: IncomingFiles,
    @Inject(INVOICE_MAILBOX) private readonly context: InvoiceMailboxContext | null,
  ) {}

  /** When this process last got through the mailbox of a business. */
  lastLookedAt(tenantId: TenantId): Date | null {
    return this.looked.get(tenantId) ?? null
  }

  /**
   * Begins no further mail, because the server is shutting down: whoever stops
   * it waits for the one that is being taken in, and not for every mailbox.
   */
  end(): void {
    this.ending = true
  }

  /** Once the passes somebody asked for are through, also those nobody waits for any more. */
  async settled(): Promise<void> {
    await Promise.allSettled(this.begun)
  }

  /** Whether the mailbox of a business is being read right now. */
  reads(tenantId: TenantId): boolean {
    return this.busy.has(tenantId)
  }

  /**
   * A pass for somebody who waits for it, and not for longer than a proxy
   * does (#1502): it goes on by itself then, and what it takes in stands in
   * the list as with any other.
   */
  async passFor(tenantId: TenantId): Promise<MailboxPass> {
    const pass = this.pass(tenantId, true)
    const ended = pass.then(
      () => undefined,
      () => undefined,
    )

    this.begun.add(ended)
    void ended.then(() => this.begun.delete(ended))

    let timer: NodeJS.Timeout | undefined
    let left = false

    pass.catch((error: unknown) => {
      if (left) {
        console.error(`Das Rechnungspostfach des Betriebs ${tenantId} ist nicht gelesen.`, error)
      }
    })

    try {
      return await Promise.race([
        pass,
        new Promise<MailboxPass>((resolve) => {
          timer = setTimeout(() => {
            left = true
            resolve({ state: 'running' })
          }, this.context?.answerWithinMs ?? answerWithinMs)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  /** One pass over every business; one whose mailbox fails holds up no other. */
  async passOverAll(): Promise<void> {
    for (const tenantId of await everyTenant(this.database)) {
      if (this.ending) {
        return
      }

      try {
        await this.pass(tenantId, false)
      } catch (error) {
        console.error(`Das Rechnungspostfach des Betriebs ${tenantId} ist nicht gelesen.`, error)
      }
    }
  }

  /** Reads what came since the last pass. `asked` by a person, also where it stopped by itself. */
  async pass(tenantId: TenantId, asked: boolean): Promise<MailboxPass> {
    const { context } = this

    if (context === null) {
      return { state: 'none' }
    }

    if (this.busy.has(tenantId)) {
      return { state: 'busy' }
    }

    this.busy.add(tenantId)

    try {
      const kept = await this.inTenant(tenantId, (tx) => keptConnection(tx, tenantId, context.key))

      if (kept === null) {
        return { state: 'none' }
      }

      if (kept.row.stopped && !(asked && this.mayRetry(tenantId))) {
        return { state: 'stopped' }
      }

      if (kept.connection === null) {
        return await this.failed(
          tenantId,
          kept.row,
          'Das Passwort lässt sich nicht mehr öffnen, weil sich der Schlüssel der Instanz geändert hat. Bitte neu eingeben.',
          true,
        )
      }

      let session: MailboxSession

      try {
        session = await context.open(kept.connection)
      } catch (error) {
        return await this.gaveUp(tenantId, kept.row, error)
      }

      try {
        const { connection } = kept
        const found = await this.read(tenantId, kept.row, session, asked, () =>
          context.open(connection),
        )

        this.looked.set(tenantId, new Date())

        return { state: 'read', ...found }
      } catch (error) {
        return await this.gaveUp(tenantId, kept.row, error)
      } finally {
        await session.close()
      }
    } finally {
      this.busy.delete(tenantId)
    }
  }

  /** Whether a refused login is tried once more: too often, and the provider locks the mailbox. */
  private mayRetry(tenantId: TenantId): boolean {
    const now = Date.now()

    if (now - (this.retried.get(tenantId) ?? 0) < askedAgainMs) {
      return false
    }

    this.retried.set(tenantId, now)

    return true
  }

  private async read(
    tenantId: TenantId,
    row: MailboxRow,
    session: MailboxSession,
    asked: boolean,
    openAnew: () => Promise<MailboxSession>,
  ): Promise<Counts> {
    const { last, againTo } =
      row.uidValidity === session.uidValidity
        ? { last: row.lastUid, againTo: row.againTo }
        : await this.beginAnew(tenantId, row, session)
    let [invoices, files, refused] = [0, 0, 0]
    const until = performance.now() + passMs

    const mails = (await session.after(last)).map((mail) => ({
      ...mail,
      again: mail.uid <= againTo,
    }))

    for (const [place, mail] of mails.slice(0, mostMailsPerPass).entries()) {
      if (this.ending || performance.now() > until) {
        break
      }

      const behind = mails.slice(place + 1)
      const taken = await this.takeInTime(tenantId, row, session, mail, asked, (round) => {
        // The next ones each time: those right behind it may be as broken.
        const from = (round * mostAskedInstead) % Math.max(1, behind.length)

        return handsOverAny(openAnew, behind.slice(from, from + mostAskedInstead))
      })

      invoices += taken.invoices
      files += taken.files
      refused += taken.refused
    }

    if (row.problem !== null) {
      await this.inTenant(tenantId, (tx) =>
        tx
          .update(invoiceMailboxes)
          .set({ problem: null, stopped: false, updatedAt: new Date() })
          .where(stillThe(row)),
      )
    }

    return { invoices, files, refused }
  }

  /**
   * Where to go on once the server numbered the mails anew, as after a move
   * to another one: the numbers kept say nothing any more. The mails of the
   * last two weeks are read again, and those among them that were dealt with
   * before are passed over.
   */
  private async beginAnew(
    tenantId: TenantId,
    row: MailboxRow,
    session: MailboxSession,
  ): Promise<{ readonly last: number; readonly againTo: number }> {
    const day = new Date()

    day.setUTCDate(day.getUTCDate() - daysReadAgain)

    const [first] = await session.since(day)
    const againTo = session.uidNext - 1
    const last = (first?.uid ?? session.uidNext) - 1

    const marked = await this.inTenant(tenantId, (tx) =>
      tx
        .update(invoiceMailboxes)
        .set({ uidValidity: session.uidValidity, lastUid: last, againTo, updatedAt: new Date() })
        .where(stillThe(row))
        .returning({ id: invoiceMailboxes.id }),
    )

    if (marked.length === 0) {
      throw new MailboxChanged()
    }

    return { last, againTo }
  }

  /**
   * Takes one mail in. One that fails by itself, and not because the server,
   * the scanner or the room is away, is tried a while and then told instead:
   * no mail holds up the invoices behind it for good.
   */
  private async takeInTime(
    tenantId: TenantId,
    row: MailboxRow,
    session: MailboxSession,
    mail: MailToTake,
    asked: boolean,
    othersCome: (round: number) => Promise<boolean>,
  ): Promise<Counts> {
    const key = `${row.id}:${String(row.revision)}:${session.uidValidity}:${String(mail.uid)}`

    const fetched: Fetched = { sha256: null }

    try {
      const taken = await this.takeMail(tenantId, row, session, mail, null, fetched)

      this.failures.delete(key)

      return taken
    } catch (error) {
      if (asked || !mayBeTheMail(error)) {
        throw error
      }

      const times = (this.failures.get(key) ?? 0) + 1

      if (
        times < (error instanceof SlowMail ? triesPerSlowMail : triesPerMail) ||
        // A server that hands over none is the one that fails, and where no
        // other mail waits nothing is held up.
        (error instanceof MailNotHandedOver && !(await othersCome(times - triesPerMail)))
      ) {
        this.failures.set(key, times)

        throw error
      }

      const told = await this.takeMail(
        tenantId,
        row,
        session,
        mail,
        'Die E-Mail ließ sich auch nach mehreren Versuchen nicht übernehmen. Sie liegt im Postfach.',
        fetched,
      )

      this.failures.delete(key)

      return told
    }
  }

  /**
   * Takes the files of one mail in, in one transaction with the mark that it
   * was read, or only says `givenUp` about it.
   */
  private async takeMail(
    tenantId: TenantId,
    row: MailboxRow,
    session: MailboxSession,
    mail: MailToTake,
    givenUp: string | null,
    fetched: Fetched,
  ): Promise<Counts> {
    // Only what is read again: a mail somebody laid into the folder once more
    // is one they want to have read.
    const passedOver = async (sha256: string) =>
      mail.again && (await this.passedOver(tenantId, row, session, mail, sha256))
    const nothing = { invoices: 0, files: 0, refused: 0 }
    let toldBefore = false

    const taken: Taken[] = []
    let problem =
      givenUp ??
      (mail.size > largestMailBytes
        ? 'Die E-Mail ist zu groß und wurde nicht geholt. Sie liegt ungelesen im Postfach.'
        : null)
    const source =
      problem === null
        ? await session.source(mail.uid).catch(async (error: unknown) => {
            // Told before that the server does not hand it over: no hour of tries once more.
            if (error instanceof MailboxUnreachable && (await passedOver(checksumOf(mail, null)))) {
              toldBefore = true

              return null
            }

            throw error instanceof MailboxUnreachable ? new MailNotHandedOver(error.message) : error
          })
        : null

    if (toldBefore) {
      return nothing
    }

    if (source !== null) {
      fetched.sha256 = checksumOf(mail, source)
    }

    // By its bytes wherever there are any: two mails may well have the same
    // size and the same moment, and one of them an invoice nobody saw yet.
    const sha256 = fetched.sha256 ?? checksumOf(mail, null)

    if (givenUp === null && (await passedOver(sha256))) {
      return nothing
    }

    const read =
      source === null
        ? null
        : await readMail(source, tenantId).catch((error: unknown) => {
            if (!(error instanceof UnreadableMail)) {
              throw error
            }

            problem = 'Die E-Mail ließ sich nicht lesen. Sie liegt ungelesen im Postfach.'

            return null
          })
    const found = read?.files ?? []
    // For all of its files together: packed, fifty of the largest fit into a small mail.
    const budget = readingBudget(mailReadMs)
    const begun = performance.now()

    for (const file of found.slice(0, mostFilesPerMail)) {
      if (performance.now() - begun > mailScanMs) {
        throw new SlowMail('Die Dateien einer E-Mail zu prüfen dauert zu lange.')
      }

      taken.push(await this.takeFile(tenantId, file, read?.address ?? 'unbekannt', budget))
    }

    const refusals = taken.filter((each) => each.kind === 'refused')

    if (refusals.length > mostRefusalsNamed) {
      const unnamed = new Set<Taken>(refusals.slice(mostRefusalsNamed))

      taken.splice(0, taken.length, ...taken.filter((each) => !unnamed.has(each)), {
        kind: 'refused',
        name: 'Weitere Dateien',
        problem:
          unnamed.size === 1
            ? 'Aus derselben E-Mail wurde eine weitere Datei nicht gespeichert. Sie liegt im Postfach.'
            : `Aus derselben E-Mail wurden ${String(unnamed.size)} weitere Dateien nicht gespeichert. Sie liegen im Postfach.`,
      })
    }

    if (found.length > mostFilesPerMail || read?.tooMany === true) {
      taken.push({
        kind: 'refused',
        name: 'Weitere Anhänge',
        problem: `Aus einer E-Mail kommen höchstens ${String(mostFilesPerMail)} Dateien. Die übrigen liegen im Postfach.`,
      })
    }

    if (read?.leftOut === true) {
      taken.push({
        kind: 'refused',
        name: 'Weitergeleitete E-Mail',
        problem:
          'Eine angehängte E-Mail ließ sich nicht lesen. Sie ist beschädigt oder steckt zu tief in anderen E-Mails und liegt im Postfach.',
      })
    }

    if (read?.sealed === true) {
      taken.push({
        kind: 'refused',
        name: 'Verpackter Anhang',
        problem:
          'Ein Teil der E-Mail ist verschlüsselt oder so verpackt, dass OpenGewerk ihn nicht öffnet. Er liegt im Postfach.',
      })
    }

    if (problem !== null) {
      taken.push({ kind: 'refused', name: 'E-Mail', problem })
    }

    const said = {
      sender: read?.sender ?? null,
      subject: read?.subject ?? null,
      receivedOn: todayInGermany(mail.arrivedAt),
    }
    const counts = await this.inTenant(tenantId, async (tx) => {
      let invoiceId: string | null = null
      let [invoices, files] = [0, 0]

      for (const each of taken) {
        if (each.kind === 'kept' && each.read !== null) {
          await fileRowFor(tx, tenantId, each.blob, each.mediaType)

          const kept = await keepReceivedInvoice(tx, tenantId, each, each.read)

          invoiceId ??= kept.id
          invoices += kept.already ? 0 : 1
        }
      }

      for (const each of taken) {
        files += await this.keepForSomebody(tx, tenantId, each, invoiceId, said)
      }

      if (taken.length > 0) {
        await remember(tx, tenantId, sha256)
      }

      await moveOn(tx, row, session, mail)

      return { invoices, files, refused: taken.filter(({ kind }) => kind === 'refused').length }
    })

    if (taken.some((each) => each.kind === 'kept')) {
      // Where the server does not let it, the mail is taken in all the same.
      await session.markRead(mail.uid).catch(() => undefined)
    }

    return counts
  }

  /** Goes on behind a mail that was dealt with before the server numbered it anew, if it was. */
  private passedOver(
    tenantId: TenantId,
    row: MailboxRow,
    session: MailboxSession,
    mail: FoundMail,
    sha256: string,
  ): Promise<boolean> {
    return this.inTenant(tenantId, async (tx) => {
      const [known] = await tx
        .select({ id: mailboxMails.id })
        .from(mailboxMails)
        .where(eq(mailboxMails.mailSha256, sha256))

      if (known !== undefined) {
        await moveOn(tx, row, session, mail)
      }

      return known !== undefined
    })
  }

  /**
   * Writes what somebody has to look at: a PDF to enter, or why a file was not
   * kept. Answers how many files wait to be entered now.
   */
  private async keepForSomebody(
    tx: TenantTransaction,
    tenantId: TenantId,
    taken: Taken,
    receivedInvoiceId: string | null,
    said: {
      readonly sender: string | null
      readonly subject: string | null
      readonly receivedOn: string
    },
  ): Promise<number> {
    if (taken.kind === 'refused') {
      await tx
        .insert(mailboxFiles)
        .values({ tenantId, fileName: taken.name, problem: taken.problem, ...said })

      return 0
    }

    if (taken.read !== null || (await enteredAlready(tx, taken.sha256))) {
      return 0
    }

    await fileRowFor(tx, tenantId, taken.blob, taken.mediaType)

    const written = await tx
      .insert(mailboxFiles)
      .values({
        tenantId,
        fileName: taken.name,
        fileSha256: taken.sha256,
        receivedInvoiceId: receivedInvoiceId as never,
        ...said,
      })
      .onConflictDoNothing({ target: [mailboxFiles.tenantId, mailboxFiles.fileSha256] })
      .returning({ id: mailboxFiles.id })

    return written.length
  }

  /**
   * One file of a mail. Refused for good is told beside the others; refused
   * for now, because the scanner does not answer or the room is full, ends
   * the pass before the mail counts as read, and the next one tries again.
   */
  private async takeFile(
    tenantId: TenantId,
    file: MailFile,
    sender: string,
    budget: ReadingBudget,
  ): Promise<Taken> {
    const { name } = file

    if (file.bytes.byteLength > largestFileBytes) {
      return { kind: 'refused', name, problem: 'Die Datei ist zu groß und nicht gespeichert.' }
    }

    if (file.bytes.byteLength === 0) {
      return { kind: 'refused', name, problem: 'Die Datei ist leer.' }
    }

    if (file.kind === 'pdf' && !isPdf(file.bytes)) {
      return {
        kind: 'refused',
        name,
        problem: 'Die Datei ist kein lesbares PDF und nicht gespeichert.',
      }
    }

    const begun = performance.now()
    let scanned = false

    try {
      const kept = await this.files.fromMail(
        mailIdentity(tenantId),
        {
          bytes: file.bytes,
          name,
          mediaType: file.kind === 'pdf' ? 'application/pdf' : 'application/xml',
          sender: `E-Mail von ${sender}`,
        },
        async ({ bytes }, scanToo): Promise<InvoiceToKeep | null> => {
          scanned = true

          try {
            return await acceptInvoice(bytes, tenantId, scanToo, budget)
          } catch (error) {
            // A PDF without an invoice inside is one to enter by hand.
            if (error instanceof UnreadableInvoice && file.kind === 'pdf') {
              return null
            }

            throw error
          }
        },
      )

      return {
        kind: 'kept',
        name: kept.file.name,
        mediaType: kept.file.mediaType,
        sha256: kept.file.sha256,
        blob: kept.blob,
        read: kept.accepted,
      }
    } catch (error) {
      if (
        error instanceof UnreadableInvoice ||
        (error instanceof HttpException && error.getStatus() === 422)
      ) {
        return { kind: 'refused', name, problem: error.message }
      }

      // The file and the papers in it share one time. Used up once the
      // scanner was through with the file, it is their doing, whatever the
      // last of them was refused with; before that it may be the scanner.
      if (
        scanned &&
        error instanceof ServiceUnavailableException &&
        performance.now() - begun >= scannerWaitMs
      ) {
        throw new SlowMail(error.message)
      }

      throw error
    }
  }

  /** Says at the mailbox what went wrong, and stops where only new settings help. */
  private async gaveUp(tenantId: TenantId, row: MailboxRow, error: unknown): Promise<MailboxPass> {
    if (error instanceof MailboxChanged) {
      return { state: 'busy' }
    }

    if (error instanceof MailboxRefused || error instanceof MailboxUnreachable) {
      return this.failed(tenantId, row, error.message, error instanceof MailboxRefused)
    }

    // The scanner or the room for files: said as whoever uploads one reads it.
    if (error instanceof HttpException) {
      return this.failed(tenantId, row, error.message, false)
    }

    console.error(`Das Rechnungspostfach des Betriebs ${tenantId} ist nicht gelesen.`, error)

    return this.failed(
      tenantId,
      row,
      'Beim Übernehmen einer E-Mail ist auf dieser Instanz ein Fehler aufgetreten.',
      false,
    )
  }

  private async failed(
    tenantId: TenantId,
    row: MailboxRow,
    problem: string,
    stopped: boolean,
  ): Promise<MailboxPass> {
    // Written once and not with every pass: each change is a line in the log.
    if (row.problem !== problem || row.stopped !== stopped) {
      await this.inTenant(tenantId, (tx) =>
        tx
          .update(invoiceMailboxes)
          .set({ problem, stopped, updatedAt: new Date() })
          .where(stillThe(row)),
      )
    }

    return { state: 'failed', problem }
  }

  private inTenant<Result>(
    tenantId: TenantId,
    work: (tx: TenantTransaction) => Promise<Result>,
  ): Promise<Result> {
    return this.database.forTenant({ tenantId, reason: 'invoice-mailbox' }, work)
  }
}

/** The settings a pass began with: what it writes back is of them and of no later ones. */
function stillThe(row: MailboxRow) {
  return and(eq(invoiceMailboxes.id, row.id), eq(invoiceMailboxes.revision, row.revision))
}

/**
 * Marks a mail as read. Only while the mailbox is the one that was opened:
 * saved anew meanwhile, its numbers are of another folder.
 */
async function moveOn(
  tx: TenantTransaction,
  row: MailboxRow,
  session: MailboxSession,
  mail: FoundMail,
): Promise<void> {
  const marked = await tx
    .update(invoiceMailboxes)
    .set({ lastUid: mail.uid, updatedAt: new Date() })
    .where(and(stillThe(row), eq(invoiceMailboxes.uidValidity, session.uidValidity)))
    .returning({ id: invoiceMailboxes.id })

  if (marked.length === 0) {
    throw new MailboxChanged()
  }
}

/**
 * What a mail is known by whatever number it has: all of its bytes, and not
 * the Message-ID, which a program may write the same into each of its mails.
 * One that was not fetched has its size and the moment it came.
 */
function checksumOf(mail: FoundMail, source: Uint8Array | null): string {
  return createHash('sha256')
    .update(source ?? `not fetched:${String(mail.size)}:${mail.arrivedAt.toISOString()}`)
    .digest('hex')
}

/** Remembers a mail as dealt with, and forgets those too old to be read again. */
async function remember(tx: TenantTransaction, tenantId: TenantId, sha256: string): Promise<void> {
  const before = new Date()

  before.setUTCDate(before.getUTCDate() - daysRemembered)

  // With the mail itself, if it was laid into the folder once more: it is as
  // old as the last time.
  await tx
    .delete(mailboxMails)
    .where(or(lt(mailboxMails.createdAt, before), eq(mailboxMails.mailSha256, sha256)))
  await tx.insert(mailboxMails).values({ tenantId, mailSha256: sha256 })
}

/**
 * Whether the server hands over any of these mails, on a line of its own: the
 * one before may be broken. One that lets everybody wait does not: the
 * businesses behind this one wait as well, and its line is ended.
 */
export async function handsOverAny(
  open: () => Promise<MailboxSession>,
  mails: readonly FoundMail[],
  ms = askedInsteadMs,
): Promise<boolean> {
  const late = new AbortController()
  const timer = setTimeout(() => {
    late.abort()
  }, ms)

  try {
    return await Promise.race([
      askedForAny(open, mails, late.signal),
      new Promise<boolean>((resolve) => {
        late.signal.addEventListener('abort', () => {
          resolve(false)
        })
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function askedForAny(
  open: () => Promise<MailboxSession>,
  mails: readonly FoundMail[],
  late: AbortSignal,
): Promise<boolean> {
  for (const mail of mails) {
    if (late.aborted) {
      return false
    }

    let session: MailboxSession | null = null

    try {
      session = await open()
      late.addEventListener('abort', session.end)

      if (
        !late.aborted &&
        mail.size <= largestMailBytes &&
        (await session.source(mail.uid)) !== null
      ) {
        return true
      }
    } catch {
      // Asked for the next one, which is as good a proof.
    } finally {
      // Without taking leave: a server that does not answer that would keep the
      // answer back until it is too late for it.
      session?.end()
    }
  }

  return false
}

/** A mail whose files the scanner did not get through in the time there is. */
class SlowMail extends ServiceUnavailableException {}

/** Whether a failure may lie at the mail itself: the next one is then no better off waiting. */
function mayBeTheMail(error: unknown): boolean {
  if (error instanceof SlowMail) {
    return true
  }

  if (error instanceof HttpException) {
    const said = error.getResponse()

    // The scanner answered, and not for this file. One that is away, or a
    // full store, is the same for every mail.
    return typeof said === 'object' && 'code' in said && said.code === fileNotChecked
  }

  // A reader the kernel took away is among them: a mail may fill the container
  // each time, and would hold up the mailbox for good. One that could not be
  // started has the error of the system as its cause, and is not.
  return (
    error instanceof MailNotHandedOver ||
    !(
      error instanceof MailboxChanged ||
      error instanceof MailboxRefused ||
      error instanceof MailboxUnreachable ||
      liesAtTheInstance(error)
    )
  )
}

/**
 * Whether the machine or the database failed, by the code of either: a full
 * disk, a store that cannot be written, a database that is away. That is the
 * same for every mail, and none may be passed over for it.
 */
function liesAtTheInstance(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }

  const { code } = error as { code?: unknown }

  return (
    'syscall' in error ||
    // Connection, resources, shutdown and system errors of PostgreSQL. A
    // statement that took too long (57014) may well lie at the mail.
    (typeof code === 'string' && /^(?:08...|53...|57P..|58...)$/.test(code)) ||
    liesAtTheInstance(error.cause)
  )
}

/**
 * Nobody's account: what came by mail was sent by somebody outside. One for
 * each business, as how much an account may bring in an hour is counted by it.
 */
function mailIdentity(tenantId: TenantId): RequestIdentity {
  return {
    userId: `invoice-mailbox:${tenantId}`,
    tenantId,
    roles: [],
    rights: [],
    reason: 'incoming_invoice.write',
  } as unknown as RequestIdentity
}

/** Whether a file hangs on an incoming invoice already, and so came before. */
async function enteredAlready(tx: TenantTransaction, sha256: string): Promise<boolean> {
  const [there] = await tx
    .select({ id: incomingInvoices.id })
    .from(incomingInvoices)
    .where(
      and(
        eq(incomingInvoices.fileSha256, sha256),
        inArray(incomingInvoices.state, ['entered', 'approved']),
      ),
    )
    .limit(1)

  return there !== undefined
}

export function startInvoiceMailboxWorker(
  mailboxes: InvoiceMailboxes,
  intervalMs = 300_000,
): RepeatingJob {
  const job = startRepeating({
    run: () => mailboxes.passOverAll(),
    intervalMs,
    firstAfterMs: 30_000,
    failure: 'Die Rechnungspostfächer ließen sich nicht lesen.',
  })

  return {
    stop: async () => {
      mailboxes.end()
      await Promise.all([job.stop(), mailboxes.settled()])
    },
  }
}
