import { type IsoDate, plainInMarkdown } from '@opengewerk/platform-domain'

import { shippedRules } from '../rules/shipped.js'
import { vatReturnRhythmLabels, isVatReturnRhythm } from '../vat-return/period.js'
import { type Permission } from './authorization.js'
import { retentionPeriodWords } from './deletion-concept.js'
import { type NumberRangeKey, numberRangeKeys } from './number-range.js'
import { type RetentionKind, retentionKindWords } from './retention.js'

/**
 * The documentation of the procedures of a business (#346, GoBD of the
 * 28.11.2019, marginals 151 to 155): how documents and bookings come about
 * here, how they are kept from being changed, who may do what and how long
 * things stay. Made from what the instance knows, so that it names only what
 * the business uses; what only the business knows it writes itself.
 *
 * The text holds no day and no number of its own. Two of them are the same as
 * long as nothing changed, which is how a new version is told from the last.
 */

/** What a business can use, each a part of the text that is left out without it. */
export const procedureUses = [
  'offers',
  'reports',
  'deliveries',
  'invoices',
  'incoming',
  'payments',
  'bank',
  'cash',
  'dunning',
  'journal',
  'time',
  'payroll',
  'mail',
  'mailbox',
] as const

export type ProcedureUse = (typeof procedureUses)[number]

const useWords: Readonly<Record<ProcedureUse, string>> = {
  offers: 'Angebote, Kostenvoranschläge und Auftragsbestätigungen',
  reports: 'Regieberichte',
  deliveries: 'Lieferscheine',
  invoices: 'Ausgangsrechnungen',
  incoming: 'Eingangsrechnungen',
  payments: 'Zahlungseingänge und offene Posten',
  bank: 'Umsätze der Bankkonten aus Kontoauszügen',
  cash: 'Kassenbuch',
  dunning: 'Mahnwesen',
  journal: 'Journal, Voranmeldung und Auswertungen',
  time: 'Arbeitszeiten',
  payroll: 'Lohnvorbereitung für die Lohnabrechnung',
  mail: 'Versand von Belegen per E-Mail',
  mailbox: 'Rechnungspostfach für Eingangsrechnungen per E-Mail',
}

/** What only the business knows, one text each, and what to write into it. */
export const procedureNoteKeys = ['paper', 'controls', 'outside', 'operation'] as const

export type ProcedureNoteKey = (typeof procedureNoteKeys)[number]

export type ProcedureNotes = Readonly<Record<ProcedureNoteKey, string | null>>

export const procedureNoteWords: Readonly<
  Record<ProcedureNoteKey, { readonly label: string; readonly hint: string }>
> = {
  paper: {
    label: 'Belege auf Papier',
    hint: 'Wie Papierbelege gesammelt, fotografiert oder gescannt und abgelegt werden, wer das macht und ob das Papier danach bleibt.',
  },
  controls: {
    label: 'Kontrollen',
    hint: 'Wer was prüft und wie oft, zum Beispiel den Kassenbestand, die offenen Posten und die Freigabe von Rechnungen.',
  },
  outside: {
    label: 'Andere Programme',
    hint: 'Was nicht in OpenGewerk geschieht, zum Beispiel Lohnabrechnung, Jahresabschluss oder eine Registrierkasse.',
  },
  operation: {
    label: 'Betrieb des Servers',
    hint: 'Wo der Server steht, wer ihn betreut und wo die Sicherungen liegen.',
  },
}

/** Who may do what with documents and books, in the words of the table. */
const guarded: readonly { readonly right: Permission; readonly label: string }[] = [
  { right: 'document.write', label: 'Belege schreiben' },
  { right: 'document.issue', label: 'Belege festschreiben' },
  { right: 'payment.write', label: 'Zahlungen und Kassenbuch erfassen' },
  { right: 'incoming_invoice.write', label: 'Eingangsrechnungen erfassen' },
  { right: 'incoming_invoice.approve', label: 'Eingangsrechnungen freigeben und stornieren' },
  { right: 'journal.write', label: 'Buchen und Monate festschreiben' },
  { right: 'settings.write', label: 'Einstellungen ändern' },
  { right: 'membership.write', label: 'Zugänge verwalten' },
  { right: 'audit.read', label: 'Änderungsprotokoll einsehen' },
  { right: 'tax_audit.manage', label: 'Daten für eine Betriebsprüfung übergeben' },
]

/** Which rights the text names, and so which of a role make a new version. */
export const procedureRights: readonly Permission[] = guarded.map(({ right }) => right)

const rangeLabels: Readonly<Record<NumberRangeKey, string>> = {
  job: 'Aufträge',
  quote: 'Angebote und Kostenvoranschläge',
  order_confirmation: 'Auftragsbestätigungen',
  delivery_note: 'Lieferscheine',
  report: 'Regieberichte',
  invoice: 'Rechnungen, Rechnungskorrekturen und Stornorechnungen',
  contract: 'Wartungsverträge',
  dunning: 'Mahnungen',
}

/** A setting that decides about tax or a document, as it applies today. */
export interface ProcedureSetting {
  readonly value: number
  readonly from: IsoDate
}

export interface ProcedureFacts {
  readonly business: string
  readonly address: string
  /** The version of the application, or null where it was built from source. */
  readonly program: string | null
  readonly uses: ReadonlySet<ProcedureUse>
  /** What goes out without a person looking at it first, because the business set it so. */
  readonly byItself: { readonly invoices: boolean; readonly dunning: boolean }
  /** "SKR03", or null while none is chosen. */
  readonly chart: string | null
  readonly settings: {
    readonly smallBusiness: ProcedureSetting | null
    readonly cashAccounting: ProcedureSetting | null
    readonly vatReturn: ProcedureSetting | null
    readonly extension: ProcedureSetting | null
    readonly paymentTerm: ProcedureSetting | null
  }
  readonly patterns: Readonly<Record<NumberRangeKey, string>>
  /** The roles somebody has. */
  readonly roles: readonly {
    readonly label: string
    readonly rights: readonly string[]
    readonly secondFactor: boolean
  }[]
  /** Null where the instance does not know about its backups. */
  readonly backup: { readonly time: string; readonly encrypted: boolean | null } | null
  readonly notes: ProcedureNotes
  readonly on: IsoDate
}

const day = (on: string): string => `${on.slice(8, 10)}.${on.slice(5, 7)}.${on.slice(0, 4)}`

const cell = (value: string): string => plainInMarkdown(value)

/** A text of the business, each line a paragraph, or that there is none. */
function written(note: string | null): string[] {
  return note === null || note.trim() === ''
    ? ['Dazu hat der Betrieb noch nichts eingetragen.']
    : note
        .split('\n')
        .filter((line) => line.trim() !== '')
        .flatMap((line) => [plainInMarkdown(line), ''])
        .slice(0, -1)
}

/**
 * "RE-{year}-{number:4}" as "RE-{Jahr}-{Nummer, 4-stellig}". An example would
 * hide which digits count and which stand there for good, and the year of
 * today would make a new version every January.
 */
const patternInWords = (pattern: string): string =>
  pattern
    .replace(/\{year\}/g, '{Jahr}')
    .replace(/\{number(?::(\d+))?\}/g, (_, digits?: string) =>
      Number(digits ?? 1) > 1 ? `{Nummer, ${String(Number(digits))}-stellig}` : '{Nummer}',
    )

/** The flows of documents, in the order a job takes. */
function flows({ uses, chart, byItself }: ProcedureFacts): string[] {
  // From the day a chart is chosen, every document is booked as it is issued.
  const books = uses.has('journal')
  const part = (use: ProcedureUse, title: string, steps: readonly (string | false)[]): string[] =>
    uses.has(use)
      ? [
          '',
          `### ${title}`,
          '',
          ...steps.filter((step) => step !== false).map((step) => `- ${step}`),
        ]
      : []

  return [
    ...part('offers', 'Angebot und Auftragsbestätigung', [
      'Das Büro schreibt sie als Entwurf. Ein Entwurf hat keine Nummer und hat den Betrieb nicht verlassen; er lässt sich ändern und löschen.',
      'Mit dem Festschreiben bekommt der Beleg seine Nummer, sein Inhalt steht dann fest.',
      'Entsteht ein Beleg aus einem anderen, nennt er ihn. So führt der Weg vom Angebot bis zur Rechnung und zurück.',
    ]),
    ...part('reports', 'Regieberichte', [
      'Der Monteur schreibt den Bericht auf der Baustelle, mit Arbeitszeit und Material. Auch das Büro kann einen anlegen.',
      'Der Kunde kann auf dem Gerät unterschreiben. Nach der Unterschrift oder dem Festschreiben ändert sich der Inhalt nicht mehr.',
      'Aus dem festgeschriebenen oder unterschriebenen Bericht entsteht ein Entwurf der Rechnung, im Büro oder, wenn der Kunde unterschrieben hat, gleich vor Ort durch den Monteur.',
    ]),
    ...part('deliveries', 'Lieferscheine', [
      'Das Büro schreibt den Lieferschein, meist aus der Auftragsbestätigung. Mit dem Festschreiben bekommt er seine Nummer, sein Inhalt steht dann fest.',
      'Wer die Ware annimmt, kann auf dem Gerät unterschreiben. Pflicht ist das nicht.',
    ]),
    ...part('invoices', 'Ausgangsrechnungen', [
      'Eine Rechnung beginnt als Entwurf, meist aus Auftrag, Regiebericht oder Wartungsvertrag. Ausstellen darf sie nur, wer Belege festschreiben darf, siehe „Zugänge und Rechte“.',
      byItself.invoices &&
        'Bei Wartungsverträgen, für die der Betrieb das so eingestellt hat, prüft das Büro die erste Rechnung als Entwurf. Die folgenden stellt OpenGewerk am fälligen Tag selbst aus, ohne dass sie jemand ansieht. Fehlt eine Angabe oder ist der letzte Zeitraum nur angebrochen, wartet auch eine spätere als Entwurf.',
      'Vor dem Ausstellen prüft OpenGewerk die Pflichtangaben nach § 14 UStG. Fehlt eine, lässt sich die Rechnung nicht ausstellen.',
      'Mit dem Ausstellen bekommt sie die nächste Rechnungsnummer. Inhalt, PDF und bei einer E-Rechnung die XML-Datei bleiben danach, wie sie sind.',
      books && 'Im selben Schritt entsteht ihre Buchung im Journal.',
      'Berichtigt wird mit einer Rechnungskorrektur oder einer Stornorechnung. Beide haben eine eigene Nummer und nennen die Rechnung, um die es geht.',
      uses.has('mail') &&
        'Verschickt wird sie per E-Mail aus OpenGewerk. Am Beleg steht, wann sie an wen ging.',
    ]),
    ...part('incoming', 'Eingangsrechnungen', [
      uses.has('mailbox') &&
        'Aus dem Rechnungspostfach holt OpenGewerk die Anhänge neuer E-Mails von selbst. Ein PDF ohne E-Rechnung wartet, bis es jemand erfasst oder als keine Rechnung weglegt. Die E-Mail selbst bleibt im Postfach.',
      'Eine E-Rechnung wird eingelesen und im Original aufbewahrt. Lieferant, Nummer, Tage und Beträge kommen aus der Datei.',
      'Eine Rechnung auf Papier wird von Hand erfasst. Ein PDF oder Foto davon lässt sich anhängen; wie der Betrieb mit dem Papier umgeht, steht unter „Belege auf Papier“.',
      'Danach wartet sie auf die Freigabe. Wer sie freigibt, prüft Leistung, Beträge und Pflichtangaben; wer ablehnt, nennt den Grund.',
      books && 'Mit der Freigabe entsteht die Buchung im Journal.',
      'Nach der Entscheidung lässt sich eine Rechnung nicht mehr ändern. War die Freigabe ein Fehler, wird die Rechnung storniert.',
    ]),
    ...part('payments', 'Zahlungen und offene Posten', [
      'Ein Zahlungseingang wird dem Kunden und seinen Rechnungen zugeordnet. Was offen bleibt, steht unter „Offene Posten“.',
      'Eine falsche Zahlung wird storniert. Zahlung und Storno bleiben beide stehen.',
    ]),
    ...part('bank', 'Bankkonto', [
      'Wer buchen darf, siehe „Zugänge und Rechte“, lädt Kontoauszüge im Format CAMT bei der Bank herunter und liest sie ein. Die Datei bleibt im Original erhalten.',
      'Überschneiden sich zwei Auszüge, erkennt OpenGewerk einen Umsatz an der Nummer der Bank. Fehlt sie, zählen Tag, Betrag, Name und Verwendungszweck.',
      'OpenGewerk schlägt je Umsatz vor, wozu er gehört, und nennt den Grund. Gebucht wird erst, wenn eine Person zustimmt.',
    ]),
    ...part('cash', 'Kassenbuch', [
      'Jede Einnahme und jede Ausgabe in bar ist eine Zeile mit fortlaufender Nummer, Tag, Betrag und dem Bestand danach.',
      'Eine Zeile ist sofort gebucht. Berichtigt wird sie mit einer eigenen Stornozeile.',
      'Der Bestand kann nach keiner Zeile unter null fallen; eine solche Zeile nimmt OpenGewerk nicht an.',
      'Bargeld, das ein Monteur beim Kunden annimmt, vermerkt er am Auftrag. Das Büro nimmt es entgegen und bucht es.',
      'Geht es ohne Rechnung um einen Kunden, steht er im eigenen Feld „Kunde“ und nicht im Text. So findet ihn eine Auskunft nach Art. 15 DSGVO. Ältere Zeilen haben dieses Feld nicht.',
      'OpenGewerk ist keine Registrierkasse. Das Kassenbuch zeichnet auf, was bar eingenommen und ausgegeben wurde.',
    ]),
    ...part('dunning', 'Mahnwesen', [
      'Ist eine Rechnung überfällig, schlägt OpenGewerk eine Zahlungserinnerung oder Mahnung nach den Stufen vor, die der Betrieb eingestellt hat.',
      byItself.dunning &&
        'Bei Kunden, für die der Betrieb „automatisch“ gewählt hat, schreibt OpenGewerk die Mahnung selbst fest und verschickt sie per E-Mail, ohne dass sie jemand ansieht.',
      'Eine Mahnung ist ein Beleg mit eigener Nummer und wird wie eine Rechnung festgeschrieben.',
    ]),
    ...part('journal', 'Journal, Voranmeldung und Auswertungen', [
      `Gebucht wird in doppelter Buchführung${chart === null ? '' : ` nach dem Kontenrahmen ${chart}`}. Rechnungen, Zahlungen und das Kassenbuch buchen von selbst; was keine Rechnung hat, bucht eine Person von Hand.`,
      'Jede Buchung hat eine Nummer, die je Jahr ohne Lücke zählt. Soll und Haben sind immer gleich.',
      'Eine Buchung aus einer Rechnung oder Zahlung nennt ihren Beleg. Eine Buchung von Hand hat Tag und Text; wo ihr Beleg liegt, steht unter „Belege auf Papier“.',
      uses.has('bank') &&
        'Wird ein Bankumsatz direkt auf ein Konto gebucht, etwa eine Gebühr, ist der eingelesene Kontoauszug sein Beleg.',
      'Eine gespeicherte Buchung ändert sich nicht mehr. Berichtigt wird mit einer Stornobuchung.',
      'Ist ein Monat fertig, wird er festgeschrieben. Danach nimmt er keine Buchung mehr an und lässt sich nicht wieder öffnen.',
      'Umsatzsteuer-Voranmeldung und BWA rechnet OpenGewerk aus dem Journal. Die Voranmeldung überträgt eine Person in ELSTER und vermerkt die Abgabe; damit sind ihre Monate festgeschrieben.',
      'Die Einnahmenüberschussrechnung zählt, was im Jahr geflossen ist: die Zahlungen von Kunden und an Lieferanten, das Kassenbuch und die Buchungen von Hand.',
      uses.has('bank') &&
        'Auch ein Bankumsatz, der direkt auf ein Konto gebucht ist, zählt dort, und zwar an dem Tag, der auf dem Kontoauszug steht. War der Monat schon festgeschrieben, steht die Buchung im Journal erst im nächsten offenen.',
    ]),
    ...part('time', 'Arbeitszeiten', [
      'Jede Person erfasst Beginn und Ende ihrer Arbeit selbst. Eine Berichtigung ist ein neuer Eintrag, der den alten nennt; der alte bleibt lesbar.',
    ]),
    ...part('payroll', 'Lohnvorbereitung', [
      'Aus Arbeitszeiten und Abwesenheiten rechnet OpenGewerk je Monat Stunden, Zuschläge und Spesen aus. Die Datei dafür geht an die Lohnabrechnung, die nicht in OpenGewerk geschieht.',
    ]),
  ]
}

function settings({ settings: set, chart }: ProcedureFacts): string[] {
  const from = (setting: ProcedureSetting | null) => (setting === null ? '' : day(setting.from))
  const rows: readonly (readonly [string, string, string] | false)[] = [
    [
      'Umsatzsteuer',
      set.smallBusiness?.value === 1
        ? 'Kleinunternehmer nach § 19 UStG, sofern die Umsatzgrenzen eingehalten sind'
        : 'Regelbesteuerung',
      from(set.smallBusiness),
    ],
    [
      'Entstehung der Umsatzsteuer',
      set.cashAccounting?.value === 1
        ? 'nach vereinnahmten Entgelten (§ 20 UStG)'
        : 'nach vereinbarten Entgelten (§ 16 UStG)',
      from(set.cashAccounting),
    ],
    set.vatReturn !== null &&
      isVatReturnRhythm(set.vatReturn.value) && [
        'Umsatzsteuer-Voranmeldung',
        vatReturnRhythmLabels[set.vatReturn.value],
        from(set.vatReturn),
      ],
    // A day of its own: it is asked for later than the returns begin.
    set.vatReturn !== null &&
      isVatReturnRhythm(set.vatReturn.value) &&
      set.extension?.value === 1 && ['Dauerfristverlängerung', 'ja', from(set.extension)],
    chart !== null && ['Kontenrahmen', chart, ''],
    set.paymentTerm !== null && [
      'Zahlungsziel',
      set.paymentTerm.value === 1 ? '1 Tag' : `${String(set.paymentTerm.value)} Tage`,
      from(set.paymentTerm),
    ],
  ]

  return [
    '| Einstellung | Wert | Gilt seit |',
    '|---|---|---|',
    ...rows
      .filter((row) => row !== false)
      .map(([label, value, since]) => `| ${label} | ${cell(value)} | ${since} |`),
  ]
}

/** The kinds of paper the business has here, with how long each stays. */
function kept({ uses, on }: ProcedureFacts): string[] {
  const kinds: readonly RetentionKind[] = [
    'books',
    'booking_vouchers',
    'business_letters',
    'other_tax_documents',
    ...(uses.has('time') ? (['minimum_wage_records', 'working_time_records'] as const) : []),
    // A month can be handed over with days of leave alone.
    ...(uses.has('time') || uses.has('payroll') ? (['payroll_records'] as const) : []),
  ]

  return kinds.map((kind) => {
    const { label, rule, begins } = retentionKindWords[kind]

    return `| ${label} | ${retentionPeriodWords(rule, on)} | ${begins} | ${cell(shippedRules.at(rule, on)?.source ?? '')} |`
  })
}

function backup({ backup: told }: ProcedureFacts): string {
  if (told === null) {
    return 'Über die Sicherung des Servers weiß OpenGewerk nichts. Wie gesichert wird, steht unter „Betrieb des Servers“.'
  }

  const sealed =
    told.encrypted === null
      ? ''
      : told.encrypted
        ? ' Die Sicherung ist verschlüsselt.'
        : ' Die Sicherung ist nicht verschlüsselt.'

  return `Datenbank und Dateien werden jede Nacht um ${told.time} Uhr gesichert, ohne dass jemand etwas tun muss.${sealed} Wann die letzte Sicherung lief, steht unter „Einstellungen“, „Sicherung“. Bleibt sie aus, warnt OpenGewerk im Büro. Beim Zurückspielen wird jede Datei gegen ihre Prüfsumme geprüft.`
}

/** The text of the documentation, without its head, its day and its number. */
export function describeProcedures(facts: ProcedureFacts): string {
  const { uses, roles, notes, patterns } = facts
  const may = guarded.map(({ right, label }) => {
    const who = roles.filter((role) => role.rights.includes(right)).map((role) => role.label)

    return `| ${label} | ${who.length === 0 ? 'niemand' : cell(who.join(', '))} |`
  })
  const second = roles.filter((role) => role.secondFactor).map((role) => role.label)
  // The counters of what the business does not use say nothing about its procedures.
  const counted = numberRangeKeys.filter(
    (key) =>
      (key !== 'invoice' || uses.has('invoices')) &&
      (key !== 'dunning' || uses.has('dunning')) &&
      (!['quote', 'order_confirmation'].includes(key) || uses.has('offers')) &&
      (key !== 'report' || uses.has('reports')) &&
      (key !== 'delivery_note' || uses.has('deliveries')),
  )

  return [
    '## 1. Allgemeine Beschreibung',
    '',
    '### Zweck',
    '',
    `Dieses Dokument beschreibt, wie ${cell(facts.business)} mit OpenGewerk Belege und Buchungen erstellt, empfängt, verarbeitet, aufbewahrt und wiederfindet. Es folgt dem Aufbau, den die GoBD für eine Verfahrensdokumentation nennen (BMF-Schreiben vom 28.11.2019, Rz. 151 bis 155).`,
    '',
    'OpenGewerk erzeugt es aus den Einstellungen des Betriebs und aus dem, was er nutzt. Die Abschnitte „Andere Programme“, „Belege auf Papier“, „Kontrollen“ und „Betrieb des Servers“ hat der Betrieb selbst geschrieben.',
    '',
    '### Betrieb',
    '',
    [facts.business, facts.address]
      .filter((line) => line.trim() !== '')
      .map(cell)
      .join(', '),
    '',
    '### Was der Betrieb mit OpenGewerk erledigt',
    '',
    ...procedureUses.filter((use) => uses.has(use)).map((use) => `- ${useWords[use]}`),
    ...(uses.size === 0 ? ['Noch nichts, was für die Buchführung zählt.'] : []),
    '',
    '### Andere Programme',
    '',
    ...written(notes.outside),
    '',
    '## 2. Anwenderdokumentation',
    '',
    'Wie jede Seite bedient wird, steht in der Hilfe von OpenGewerk. Hier stehen die Wege der Belege.',
    ...flows(facts),
    '',
    '### Belege auf Papier',
    '',
    ...written(notes.paper),
    '',
    '### Kontrollen',
    '',
    ...written(notes.controls),
    '',
    '## 3. Technische Systemdokumentation',
    '',
    '### Aufbau',
    '',
    'OpenGewerk ist eine Webanwendung auf einem eigenen Server. Sie besteht aus dem Programm, einer Datenbank (PostgreSQL) und einem Speicher für Dateien. Bedient wird sie im Browser. Auf der Baustelle arbeitet sie auch ohne Netz: Das Gerät hält, was die Person für ihre Arbeit braucht, und gleicht es ab, sobald es wieder Verbindung hat.',
    '',
    'Der Quelltext ist offen (AGPL-3.0) und zu jeder Fassung unter github.com/opengewerk/opengewerk nachzulesen.',
    '',
    '### Unveränderbarkeit',
    '',
    '- Festgeschriebene Belege, Buchungen und Zeilen im Kassenbuch lassen sich weder ändern noch löschen. Das stellt die Datenbank sicher, nicht nur die Oberfläche.',
    '- Eine Datei liegt unter der Prüfsumme ihres Inhalts (SHA-256). Eine beschädigte oder vertauschte Datei erkennt OpenGewerk und gibt sie nicht heraus.',
    '',
    '### Änderungsprotokoll',
    '',
    'Die Datenbank schreibt jede Änderung an den Daten des Betriebs mit: welches Feld, der Wert davor und danach, wer, wann und von welchem Gerät. Ein eingelesener Kontoauszug steht dort als ein Eintrag, seine Umsätze stehen unter „Bank“. Passwörter und andere Zugangsdaten stehen nicht darin. Jeder Eintrag enthält die Prüfsumme des vorigen. Wird nachträglich einer verändert oder entfernt, zeigt das die Prüfung unter „Einstellungen“, „Änderungsprotokoll“.',
    '',
    '### Nummernkreise',
    '',
    'Ein Beleg bekommt seine Nummer erst, wenn er festgeschrieben wird, ein Auftrag und ein Wartungsvertrag beim Anlegen. Keine Nummer wird zweimal vergeben, und bei den Belegen entsteht keine Lücke. Was in der Tabelle in geschweiften Klammern steht, setzt OpenGewerk ein: das Jahr und die fortlaufende Nummer. Bei „4-stellig“ füllen Nullen eine kürzere Nummer vorne auf.',
    '',
    '| Nummernkreis | Aufbau |',
    '|---|---|',
    ...counted.map((key) => `| ${rangeLabels[key]} | ${cell(patternInWords(patterns[key]))} |`),
    '',
    '## 4. Betriebsdokumentation',
    '',
    '### Betrieb des Servers',
    '',
    ...written(notes.operation),
    '',
    '### Fassung des Programms',
    '',
    facts.program === null
      ? 'OpenGewerk läuft aus dem Quelltext, ohne eine veröffentlichte Fassung.'
      : `OpenGewerk ${cell(facts.program)}. Was sich mit jeder Fassung geändert hat, steht im Änderungsprotokoll des Programms.`,
    '',
    '### Zugänge und Rechte',
    '',
    `Jede Person hat einen eigenen Zugang mit einer oder mehreren Rollen. Das Recht prüft der Server bei jedem Aufruf.${second.length === 0 ? '' : ` Einen zweiten Faktor bei der Anmeldung verlangt OpenGewerk von: ${cell(second.join(', '))}.`}`,
    '',
    '| Wer darf | Rollen |',
    '|---|---|',
    ...may,
    '',
    '### Einstellungen für Steuern und Belege',
    '',
    ...settings(facts),
    '',
    '### Datensicherung',
    '',
    backup(facts),
    '',
    '### Aufbewahrung und Löschen',
    '',
    'Belege und Buchungen bleiben mindestens so lange, wie das Gesetz es verlangt. Was OpenGewerk danach löscht oder vorschlägt, steht im Löschkonzept unter „Einstellungen“, „Datenschutz“.',
    '',
    '| Unterlagen | Frist | Beginnt | Fundstelle |',
    '|---|---|---|---|',
    ...kept(facts),
    '',
    '### Datenzugriff der Finanzverwaltung',
    '',
    '- Unmittelbarer Zugriff (Z1): Der Prüfer bekommt einen eigenen Zugang, der nur die Tage der Prüfung zeigt und nur liest. Was er ansieht, wird protokolliert.',
    '- Mittelbarer Zugriff (Z2): Eine Person des Betriebs wertet die Daten nach seinen Vorgaben aus.',
    '- Datenträgerüberlassung (Z3): Die steuerlichen Daten des Zeitraums gibt es als ZIP-Datei mit CSV-Tabellen und ihrer Beschreibung.',
    '',
    '### Fassungen dieses Dokuments',
    '',
    'OpenGewerk vergleicht dieses Dokument jeden Tag mit den Einstellungen. Hat sich etwas geändert, entsteht eine neue Fassung mit Nummer und Tag. Die alten bleiben und lassen sich nicht ändern.',
    '',
  ].join('\n')
}

/** The sections of a text, by their title. */
function sectionsOf(text: string): Map<string, string> {
  const found = new Map<string, string>()

  for (const part of text.split(/^### /m).slice(1)) {
    const end = part.indexOf('\n')

    // The next chapter begins within the last section of the one before it.
    found.set(part.slice(0, end), (part.slice(end).split(/^## /m)[0] ?? '').trim())
  }

  return found
}

/** Which sections are new, changed or gone, in the order of the text; none for the first one. */
export function changedSections(before: string | null, after: string): string[] {
  if (before === null) {
    return []
  }

  const [old, now] = [sectionsOf(before), sectionsOf(after)]

  return [
    ...[...now].filter(([title, text]) => old.get(title) !== text).map(([title]) => title),
    ...[...old.keys()].filter((title) => !now.has(title)),
  ]
}
