import {
  accessDay,
  accessPurposes,
  accessRecipients,
  accessRightsText,
  accessSource,
  accessStorage,
  accessSubjectLabel,
  auditLanguage,
  auditVocabulary,
  type ErasureRequestChannel,
  erasureRequestChannelPhrase,
  type IsoDate,
  type PersonalSubject,
  valueWords,
} from '@opengewerk/domain'
import { type PrintJob, present, text } from '@opengewerk/platform-server'

import { momentText } from '../forms/defect-report.js'
import { type GridParty, sheetHead, sheetJob } from '../forms/grid-documents.js'
import { type AccessReport, type ReportRow } from './access-report.js'
import {
  cleanName,
  droppedAtPartEnd,
  droppedPart,
  maxEntries,
  nameMaker,
  type ZipEntry,
  ZipTooLargeError,
} from './zip.js'

/**
 * The answer to a request for access (#318) as the person gets it, one ZIP:
 *
 * - `Auskunft.pdf`, to read (Art. 15 DSGVO): what the law asks besides the
 *   data (purposes, recipients, how long, rights, source), then every table
 *   with its rows in the words of the change log, what the person did on
 *   records of others, the change log of their rows and the list of files.
 * - `daten.json`, to carry over (Art. 20): the same rows with every column
 *   but the withheld ones, as the database holds them.
 * - `dateien/`, the stored files.
 * - `fehlende Dateien/`, only when the store lost one: a note in its place.
 */

/** Everything the answer is made of. */
export interface AccessAnswer {
  readonly keeper: GridParty
  readonly name: string
  readonly request: { readonly receivedOn: IsoDate; readonly channel: ErasureRequestChannel }
  readonly on: IsoDate
  readonly createdAt: string
  readonly report: AccessReport
  /** The names of the accounts the report names, by id. */
  readonly names: ReadonlyMap<string, string>
  readonly gridOperators: readonly string[]
  /** The recipients the record of the processing names for what concerns the person (#319). */
  readonly recipients: readonly string[]
  /**
   * The account of somebody of the staff, as the instance keeps it: its name
   * and address. Its sign-ins, passkeys and second factor the instance keeps
   * for every business the account works in, and they are not this
   * business's to give out.
   */
  readonly account: { readonly name: string; readonly email: string } | null
}

const language = auditLanguage(auditVocabulary)

/** The two files of the answer itself, first in the archive. */
const answerNames = ['Auskunft.pdf', 'daten.json'] as const

/**
 * The UTF-8 bytes of the name of a file the answer keeps for its path
 * (opengewerk#916): the sync lets a name of 100 000 characters through, and
 * ext4 and macOS hold at most 255 bytes for one part of a path. With the
 * extension of its media type (5 bytes at most) and a " (65535)" that makes
 * it unique (8), a part stays below that.
 */
const nameBytes = 200

/** What `extensionOf` takes for an extension at the end of a name. */
const extensionAtEnd = /\.[a-z0-9]{2,5}$/i

const utf8 = new TextEncoder()

/** The UTF-8 bytes of one character; a half of one is written as three, as U+FFFD. */
function bytesOf(character: string): number {
  const point = character.codePointAt(0) ?? 0

  return point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4
}

/**
 * A cleaned name cut to `nameBytes` by whole characters, so that no half of
 * one is left, and cleaned again: its extension of two to five letters or
 * digits kept, "Angebot …x.pdf" and
 * not "Angebot …x.pd", which would pass for one of its own. Where the name
 * had none, the cut makes none either: "Begehung 12.05.2026" cut after "12.05"
 * would pass for a file of the kind ".05", and the one of its media type
 * would not come behind it; and "a.bc.05" loses both, not only ".05". The
 * stem is cleaned before the extension comes back, so that a cut behind a
 * space leaves no " .pdf".
 */
function cut(name: string): string {
  if (utf8.encode(name).length <= nameBytes) {
    return name
  }

  const extension = extensionAtEnd.exec(name)?.[0] ?? ''
  let room = nameBytes - extension.length
  let kept = ''

  for (const character of name) {
    const size = bytesOf(character)

    if (size > room) {
      break
    }

    kept += character
    room -= size
  }

  let stem = cleanName(kept)

  // Each round takes three characters at least, of no more than 200.
  while (extension === '' && extensionAtEnd.test(stem)) {
    stem = cleanName(stem.replace(extensionAtEnd, ''))
  }

  return `${stem}${extension}`
}

/** The folder of the stored files: every path `filePaths` gives is one name in it. */
const filesFolder = 'dateien'

/**
 * The folder of the notes on files the store lost (opengewerk#916), beside
 * the one of the files. A note inside that one could have the name of a stored
 * file, "Bericht.pdf (fehlt).txt", and the archive would then name that file
 * otherwise than the PDF and `daten.json` do; here no stored file can lie.
 */
const missingFolder = 'fehlende Dateien'

/**
 * Where a file of the report lies in the archive, as the archive names it
 * (opengewerk#913): made unique the way `zipPieces` does, after the two files
 * of the answer, so that two files of the same name stand in the PDF and in
 * `daten.json` under the two names they have in the ZIP, "scan.pdf" and
 * "scan (2).pdf", and not twice under the first. The archive gets these
 * names and leaves them as they are. Worked out once for a report, whose
 * files do not change: the PDF, `daten.json` and the entries of the archive
 * each ask, and making names unique as every code page reads them is the
 * dearest part of an answer (opengewerk#922).
 */
export function filePaths(report: AccessReport): readonly string[] {
  const known = pathsOfReports.get(report)

  if (known !== undefined) {
    return known
  }

  const working = pathsOf(report)
  let step = working.next()

  while (step.done !== true) {
    step = working.next()
  }
  pathsOfReports.set(report, step.value)

  return step.value
}

/**
 * Works out the paths of a report's files as `filePaths` does and keeps them
 * for it, a batch at a time, giving way to other requests between batches
 * (opengewerk#922): for many files that takes long, and `filePaths` would
 * hold the server for it at once.
 */
export async function prepareFilePaths(report: AccessReport): Promise<void> {
  if (pathsOfReports.has(report)) {
    return
  }

  const working = pathsOf(report)
  let step = working.next()

  while (step.done !== true) {
    await new Promise((resolve) => setImmediate(resolve))
    step = working.next()
  }
  pathsOfReports.set(report, step.value)
}

/** The paths `filePaths` has worked out, by report. */
const pathsOfReports = new WeakMap<AccessReport, readonly string[]>()

/** How many paths `pathsOf` works out at most between two pauses. */
const pathsAtATime = 256

/** How many milliseconds `pathsOf` works at most between two pauses. */
const pauseAfter = 16

/** How much of a raw name `pathsOf` cleans, from its start and its end. */
const rawStart = 1000
const rawEnd = 32

/**
 * A raw name with no more than its first 1000 and 32 more UTF-16 units from
 * its end (opengewerk#929). The path keeps 200 bytes of it, the end brings
 * the extension; cleaning all of a name of 100 000 characters cost the server
 * tens of milliseconds for each file. The 32 are taken before what cleaning
 * drops at the end, and only that: slashes, white space and dots as they
 * stand (`droppedAtPartEnd`), and whole last parts it reads as nothing
 * (`droppedPart`), so that "Bericht.docx" and 40 spaces, or parts of dots
 * with marks, keep ".docx", and "Bericht.docx" with a wide dot behind it
 * keeps none, as when the whole name is cleaned. At most 1000 units are
 * skipped: a name that ends in more of that loses its extension, not the
 * server's time. Where something is left out between the start and the end,
 * a "_" stands for it: the two make no character of two halves, and an end
 * that cleaning drops whole leaves no extension of the start behind
 * ("Bericht.docx", 1000 letters and 2000 spaces has none, as it has none
 * cleaned whole). An end right behind the start goes on without one.
 */
function bounded(name: string): string {
  if (name.length <= rawStart + rawEnd) {
    return name
  }

  const backslash = String.fromCharCode(0x5c)
  // At most 1000 skipped, whatever the length of the name.
  const floor = name.length - rawStart
  let end = name.length

  while (end > floor) {
    const last = name.charAt(end - 1)

    if (last === '/' || last === backslash || droppedAtPartEnd(last)) {
      end -= 1
    } else {
      // The slash before the last part, looked for no further than the floor.
      let separator = end - 1

      while (
        separator >= floor &&
        name.charAt(separator) !== '/' &&
        name.charAt(separator) !== backslash
      ) {
        separator -= 1
      }

      if (separator < floor || !droppedPart(name.slice(separator + 1, end))) {
        break
      }
      end = separator
    }
  }

  // What is left fits whole: no seam. Otherwise something lies between the
  // start and the end, and "_" stands for it.
  return end <= rawStart + rawEnd
    ? name.slice(0, end)
    : `${name.slice(0, rawStart)}_${name.slice(end - rawEnd, end)}`
}

/**
 * The paths of a report's files, pausing after each batch of 256 or after
 * 16 ms of work, whichever comes first (opengewerk#929). A report with
 * more files than the archive holds beside the two of the answer is refused
 * before any work (opengewerk#922); `zipPieces` would refuse it only once all
 * names were made.
 */
function* pathsOf(report: AccessReport): Generator<undefined, readonly string[]> {
  if (report.files.length + answerNames.length > maxEntries) {
    throw new ZipTooLargeError('Das Archiv hätte mehr als 65 535 Dateien.')
  }

  const unique = nameMaker()
  const paths: string[] = []
  let since = performance.now()

  for (const name of answerNames) {
    unique(name)
  }

  for (const file of report.files) {
    // Cleaned and cut before it goes into the folder and before its
    // extension (opengewerk#916): a name of only dots or slashes would leave
    // "dateien" itself as the path, beside the folder and not in it, or
    // "dateien/...", and a PDF called ".." would be "...pdf". Whether the
    // name has an extension of its own is asked before the cut. Its folders
    // become part of the name (opengewerk#919): "a" and "a/b.pdf" would make
    // "a" a file and a folder at once, and the archive could not be unpacked.
    const cleaned = cleanName(bounded(file.name)).replaceAll('/', '_')

    paths.push(unique(`${filesFolder}/${cut(cleaned)}${extensionOf(file.mediaType, cleaned)}`))

    if (paths.length % pathsAtATime === 0 || performance.now() - since > pauseAfter) {
      yield
      since = performance.now()
    }
  }

  return paths
}

function extensionOf(mediaType: string, name: string): string {
  const known: Readonly<Record<string, string>> = {
    'application/pdf': '.pdf',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/heic': '.heic',
    'image/heif': '.heif',
    'application/xml': '.xml',
    'text/xml': '.xml',
  }

  return extensionAtEnd.test(name) ? '' : (known[mediaType] ?? '')
}

const isoMoment = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
const isoDate = /^\d{4}-\d{2}-\d{2}$/

/** Columns that say nothing to the person on paper; the JSON keeps them. */
const technical = new Set([
  'id',
  'version',
  'change_sequence',
  'device_id',
  'sequence',
  'hash',
  'previous_hash',
])

/** A value of a row as the PDF prints it, or null where it prints nothing. */
function shown(
  table: string,
  column: string,
  value: unknown,
  names: AccessAnswer['names'],
): string | null {
  if (value === null || value === undefined || value === '') {
    return null
  }

  if (language.isPersonField(column) || /(^|_)user_id$/.test(column) || /_by$/.test(column)) {
    return typeof value === 'string' ? (names.get(value) ?? 'Jemand aus dem Betrieb') : null
  }

  if (/(^|_)path$/.test(column) || column === 'signature_path') {
    return 'Unterschrift vorhanden'
  }

  const word = typeof value === 'string' ? valueWords[table]?.[column]?.[value] : undefined

  if (word !== undefined) {
    return word
  }

  if (typeof value === 'boolean') {
    return value ? 'Ja' : 'Nein'
  }

  if (typeof value === 'number' && column.endsWith('_cents')) {
    return `${(value / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })} €`
  }

  if (typeof value === 'string' && isoMoment.test(value)) {
    return momentText(new Date(value))
  }

  if (typeof value === 'string' && isoDate.test(value)) {
    return accessDay(value as IsoDate)
  }

  const said = typeof value === 'string' ? value : JSON.stringify(value)

  return said.length > 1500 ? `${said.slice(0, 1500)} …` : said
}

/** The columns of a row the PDF prints, with their words. */
function facts(table: string, row: ReportRow, names: AccessAnswer['names']): [string, string][] {
  return Object.entries(row).flatMap(([column, value]) => {
    if (technical.has(column) || (column.endsWith('_id') && !/(^|_)user_id$/.test(column))) {
      return []
    }

    const label =
      language.fieldName(table, column) ?? (column === 'created_at' ? 'Angelegt am' : null)
    const said =
      label === null || language.isSecret(table, column) ? null : shown(table, column, value, names)

    return label === null || said === null ? [] : [[label, said] as [string, string]]
  })
}

const answerStyle = `
.entry { padding: 1.2mm 0; border-top: 0.3pt solid #d5d9de; break-inside: avoid; }
.entry table th { width: 52mm; font-size: 8.5pt; font-weight: 400; color: #5b6573; border: 0; padding: 0.4mm 2mm 0.4mm 0; vertical-align: top; }
.entry table td { border: 0; padding: 0.4mm 0; overflow-wrap: anywhere; }
.log td, .log th { font-size: 8pt; }
.log td { overflow-wrap: anywhere; }
.muted { color: #5b6573; }
`

function section(title: string, body: string): string {
  return `<h2>${text(title)}</h2>\n${body}`
}

function paragraph(value: string): string {
  return `<p>${text(value)}</p>`
}

/** The PDF of the answer, portrait A4. */
export function accessPrintJob(answer: AccessAnswer): Required<Omit<PrintJob, 'size'>> {
  const { report, names } = answer
  const subject: PersonalSubject = report.subject
  const asked = `Anfrage vom ${accessDay(answer.request.receivedOn)} ${erasureRequestChannelPhrase[answer.request.channel]}`
  const mails = report.tables.get('mail_outbox')?.length ?? 0
  const paths = filePaths(report)
  const intro = `<div class="box"><div class="box-title">Was diese Auskunft enthält</div>${text(
    `Sie haben am ${accessDay(answer.request.receivedOn)} gefragt, welche Daten ${answer.keeper.name} über Sie gespeichert hat. Hier steht alles, was der Betrieb zu Ihnen als ${accessSubjectLabel[subject]} führt, Stand ${accessDay(answer.on)}. Dieselben Daten liegen im ZIP als daten.json zum Übertragen in eine andere Anwendung (Art. 20 DSGVO)${paths.length === 0 ? '' : `, die gespeicherten Dateien im Ordner dateien. Kann der Betrieb eine davon nicht mehr lesen, liegt an ihrer Stelle ein Hinweis im Ordner „${missingFolder}“`}.`,
  )}</div>`

  const tables = [...report.tables.entries()]
    .map(([table, rows]) =>
      section(
        `${language.tableLabel(table)} (${String(rows.length)})`,
        rows
          .map((row) => {
            const lines = facts(table, row, names)

            return lines.length === 0
              ? ''
              : `<div class="entry"><table><tbody>${lines
                  .map(
                    ([label, value]) => `<tr><th>${text(label)}</th><td>${text(value)}</td></tr>`,
                  )
                  .join('')}</tbody></table></div>`
          })
          .join(''),
      ),
    )
    .join('\n')

  const counted = new Map<string, { count: number; first: string | null; last: string | null }>()

  for (const action of report.actions) {
    const entry = counted.get(action.table) ?? { count: 0, first: null, last: null }

    counted.set(action.table, {
      count: entry.count + 1,
      first: entry.first ?? action.at,
      last: action.at ?? entry.last,
    })
  }

  const actions =
    counted.size === 0
      ? ''
      : section(
          'Was Sie im Betrieb getan haben',
          `${paragraph('An Datensätzen, die nicht Ihre sind, nennt der Betrieb Sie als den, der etwas angelegt, geändert oder bekommen hat. Ihr Inhalt gehört anderen; hier steht, woran und wann. Jeder einzelne Vorgang steht in daten.json.')}
<table class="log"><thead><tr><th>Woran</th><th>Wie oft</th><th>Zeitraum</th></tr></thead><tbody>${[
            ...counted.entries(),
          ]
            .map(
              ([table, entry]) =>
                `<tr><td>${text(language.tableLabel(table))}</td><td>${String(entry.count)}</td><td>${text(
                  [entry.first, entry.last]
                    .filter(present)
                    .map((at) => momentText(new Date(at)).slice(0, 10))
                    .filter((value, index, all) => all.indexOf(value) === index)
                    .join(' bis '),
                )}</td></tr>`,
            )
            .join('')}</tbody></table>`,
        )

  const changes =
    report.changes.length === 0
      ? ''
      : section(
          `Änderungsprotokoll (${String(report.changes.length)})`,
          `<table class="log"><thead><tr><th>Wann</th><th>Was</th><th>Vorher</th><th>Nachher</th><th>Von</th></tr></thead><tbody>${report.changes
            .map((change) => {
              const value = (said: string | null) =>
                said === null ? '' : (shown(change.table, change.field, said, names) ?? '')

              return `<tr><td>${text(momentText(new Date(change.at)))}</td><td>${text(
                language.fieldLabel(change.table, change.field),
              )}</td><td>${text(value(change.before))}</td><td>${text(value(change.after))}</td><td>${text(
                change.by === null ? '' : (names.get(change.by) ?? 'Jemand aus dem Betrieb'),
              )}</td></tr>`
            })
            .join('')}</tbody></table>`,
        )

  const files =
    report.files.length === 0
      ? ''
      : section(
          `Dateien (${String(report.files.length)})`,
          `<table class="log"><thead><tr><th>Datei im ZIP</th><th>Art</th></tr></thead><tbody>${report.files
            .map(
              (file, index) =>
                `<tr><td>${text(paths[index] ?? file.name)}</td><td>${text(file.mediaType)}</td></tr>`,
            )
            .join('')}</tbody></table>`,
        )

  const body = `${sheetHead('Auskunft nach Art. 15 DSGVO', [answer.name, asked], answer.keeper)}
${intro}
${section('Zwecke und Rechtsgrundlagen', paragraph(accessPurposes[subject]))}
${section('Empfänger', paragraph(accessRecipients(answer.gridOperators, mails, answer.recipients)))}
${section('Wie lange die Daten bleiben', paragraph(accessStorage[subject]))}
${section('Ihre Rechte', paragraph(accessRightsText))}
${section('Herkunft', paragraph(accessSource[subject]))}
${
  answer.account === null
    ? ''
    : section(
        'Zugang',
        `<div class="entry"><table><tbody><tr><th>Name</th><td>${text(answer.account.name)}</td></tr><tr><th>E-Mail-Adresse</th><td>${text(answer.account.email)}</td></tr></tbody></table></div>${paragraph('Wann und von welchem Gerät Sie sich angemeldet haben, führt die Instanz, auf der die Anwendung läuft, für alle Betriebe, in denen Sie arbeiten. Die Anmeldungen in diesem Betrieb stehen unten.')}`,
      )
}
${tables}
${actions}
${changes}
${files}`

  return sheetJob(
    `Auskunft, ${answer.name}`,
    body,
    `Auskunft nach Art. 15 DSGVO, ${answer.name}, ${accessDay(answer.on)}`,
    answerStyle,
  )
}

/** The same data, to carry over (Art. 20 DSGVO): every column but the withheld ones. */
export function accessJson(answer: AccessAnswer): string {
  const { report } = answer
  const paths = filePaths(report)

  return JSON.stringify(
    {
      format: 'opengewerk.access-report',
      version: 1,
      createdAt: answer.createdAt,
      business: answer.keeper.name,
      request: { receivedOn: answer.request.receivedOn, channel: answer.request.channel },
      subject: { kind: report.subject, id: report.subjectId, name: answer.name },
      account: answer.account,
      accounts: report.accounts.map((id) => ({ id, name: answer.names.get(id) ?? null })),
      tables: Object.fromEntries(report.tables),
      actions: report.actions,
      changes: report.changes,
      files: report.files.map((file, index) => ({ ...file, path: paths[index] })),
    },
    null,
    2,
  )
}

/** The name of a note, in a folder of the path of its file. */
const noteName = 'fehlt.txt'

/**
 * Where the note on a file the store lost lies: in the folder of the notes,
 * in a folder of the path the file has in the folder of the files,
 * "fehlende Dateien/Bericht.pdf/fehlt.txt". Every path is one name in the
 * folder of the files and the paths are unique, and so are the notes; no note
 * is the folder of another. With ".txt" behind its path, the note of "a" would
 * have been "a.txt", the folder of the note of "a.txt/b".
 */
function missingNote(path: string): string {
  return `${missingFolder}/${path.slice(filesFolder.length + 1)}/${noteName}`
}

/**
 * What goes into the archive, in order: the PDF, the JSON and the files, each
 * read when its turn comes. A file the store no longer has, or has damaged,
 * becomes a line of text in the folder of the notes, so that the answer still
 * comes and says what is missing.
 */
export function accessEntries(
  answer: AccessAnswer,
  pdf: Uint8Array,
  read: (sha256: string) => Promise<Uint8Array>,
): ZipEntry[] {
  const encoder = new TextEncoder()
  const paths = filePaths(answer.report)

  return [
    { name: answerNames[0], bytes: () => Promise.resolve(pdf) },
    { name: answerNames[1], bytes: () => Promise.resolve(encoder.encode(accessJson(answer))) },
    ...answer.report.files.map((file, index) => {
      const path = paths[index] ?? `${filesFolder}/${file.name}`

      return {
        name: path,
        bytes: async () => {
          try {
            return await read(file.sha256)
          } catch {
            return {
              name: missingNote(path),
              bytes: encoder.encode(
                `Diese Datei (${file.name}) ist im Dateispeicher des Betriebs nicht mehr lesbar. Ihr Fingerabdruck: ${file.sha256}.\n`,
              ),
            }
          }
        },
      }
    }),
  ]
}
