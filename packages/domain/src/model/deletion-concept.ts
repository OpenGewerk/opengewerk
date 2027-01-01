import {
  type IsoDate,
  plainInMarkdown,
  type RuleRecord,
  unfiledFileDays,
  conflictFileDays,
} from '@opengewerk/platform-domain'

import { shippedRules } from '../rules/shipped.js'
import { type ErasureKind, erasureKinds, erasureKindWords, statementDayWords } from './erasure.js'
import { retentionKinds, retentionKindWords } from './retention.js'

/**
 * The deletion concept of a business as a document (#319, as the Haustechnik
 * makes it with opengewerk-haustechnik#358): which personal data the
 * application deletes or proposes to delete, when, and how; and what it keeps,
 * for how long and why. Made from the kinds of the deletion concept (#317 to
 * #848), the package of retention periods with its sources and what the
 * business set: the months of the two kinds that count from the last contact
 * and which kinds go by themselves. Made fresh whenever it is downloaded.
 */

const yearWords: Readonly<Record<number, string>> = { 2: 'zwei', 6: 'sechs', 8: 'acht', 10: 'zehn' }

/** "8 Jahre, bis 2024 zehn": the period of a rule now, and the one before where the law changed it. */
export function retentionPeriodWords(key: string, on: IsoDate): string {
  const now = shippedRules.at(key, on)

  if (now === null) {
    return ''
  }

  const before = shippedRules
    .all()
    .filter((record: RuleRecord) => record.key === key && record.validUntil !== null)
    .filter((record) => (record.validUntil ?? '') < now.validFrom)
    .sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1))[0]
  const years = now.value === 1 ? '1 Jahr' : `${String(now.value)} Jahre`

  return before && before.value !== now.value
    ? `${years}, bis ${(before.validUntil ?? '').slice(0, 4)} ${yearWords[before.value] ?? String(before.value)}`
    : years
}

/** What the business set that the concept names. */
export interface DeletionSettings {
  /** The months after the last contact a lead and a customer fall due after. */
  readonly prospectMonths: number
  readonly customerMonths: number
  /** The kinds that go by themselves. */
  readonly automatic: readonly ErasureKind[]
}

/** For whom and when the concept is made. */
export interface DeletionMade {
  readonly business: string
  /** "am 05.11.2026 um 10:40" */
  readonly at: string
  readonly on: IsoDate
  readonly settings: DeletionSettings
}

function months(count: number): string {
  return count === 1 ? '1 Monat' : `${String(count)} Monate`
}

/** When a kind falls due, in the words of the concept. */
export function erasureWhen(kind: ErasureKind, settings: DeletionSettings): string {
  switch (kind) {
    case 'prospect':
      return `${months(settings.prospectMonths)} nach dem letzten Kontakt, wenn kein Kunde aus dem Lead geworden ist`
    case 'customer':
      return `wenn mit dem Kunden nichts mehr läuft, ${months(settings.customerMonths)} nach dem letzten Kontakt oder auf seine Anfrage; vorher gesperrt, solange Belege oder eine Gewährleistung ihn halten`
    case 'sickness':
      return 'zwölf Monate nach ihrem letzten Tag; ihre Tage in einem Monat, der an die Lohnabrechnung ging, bleiben als Lohnunterlage in dessen Lohnzeilen und gehen mit deren Jahr'
    case 'staff_year':
      // § 28f SGB IV is a reservation the business checks before it confirms,
      // not a day OpenGewerk keeps: the engine does not know when the pension
      // insurance last audited, and a kind set to go by itself does not ask.
      return settings.automatic.includes('staff_year')
        ? 'die Arbeitszeiten, die Rufbereitschaft, der Urlaub, der Urlaubsanspruch, die Übernachtungen, die ausgezahlten Überstunden und die Lohnzeilen eines Jahres, mit den Krankheitstagen darin, acht Jahre nach dessen Ende, bei einem später erfassten oder berichtigten Eintrag oder einem, der ins nächste Jahr reicht, acht Jahre nach dem Ende dieses späteren Jahres. Ob die Rentenversicherung das Jahr bis dahin geprüft hat (§ 28f Abs. 1 SGB IV), weiß der Lauf nicht; er löscht es trotzdem'
        : 'die Arbeitszeiten, die Rufbereitschaft, der Urlaub, der Urlaubsanspruch, die Übernachtungen, die ausgezahlten Überstunden und die Lohnzeilen eines Jahres, mit den Krankheitstagen darin, acht Jahre nach dessen Ende, bei einem später erfassten oder berichtigten Eintrag oder einem, der ins nächste Jahr reicht, acht Jahre nach dem Ende dieses späteren Jahres. Ein Jahr, das die Rentenversicherung noch nicht geprüft hat, bleibt bis zum Ende des Jahres nach ihrer Prüfung (§ 28f Abs. 1 SGB IV); das prüft der Betrieb, bevor er das Löschen bestätigt'
    case 'person':
      return 'die Akte einer ausgetretenen Person drei Jahre nach dem Ende ihres Austrittsjahres, sobald ihr Zugang geendet hat und keine Auszahlung von Überstunden mehr auf die Übergabe an die Lohnabrechnung wartet; stehen nach dem eingetragenen letzten Tag noch Arbeitszeiten oder Lohnzeilen, bleibt sie, bis der Tag stimmt. Der Tag direkt danach zählt dabei nicht, weil eine Schicht über Mitternacht gehen kann, und eine Auszahlung von Überstunden auch nicht'
    case 'site':
      return 'das Objekt eines gelöschten Kunden dreißig Jahre nach dem letzten unterschriebenen Protokoll oder abgeschlossenen Auftrag dort, je nachdem, was später kam'
    case 'bank_statement':
      // As at a year of the staff: the engine does not know what the tax office may still assess.
      return settings.automatic.includes('bank_statement')
        ? `ein Kontoauszug mit seiner Datei und seinen Umsätzen acht Jahre nach dem Ende des Jahres, in dem ihn die Bank erstellt hat (${statementDayWords}); die Buchungen im Journal bleiben, im Änderungsprotokoll auch die Beträge der Zuordnungen. Ob das Finanzamt eine Steuer noch festsetzen kann, für die er wichtig ist (§ 147 Abs. 3 Satz 5 AO), weiß der Lauf nicht; er löscht ihn trotzdem`
        : `ein Kontoauszug mit seiner Datei und seinen Umsätzen acht Jahre nach dem Ende des Jahres, in dem ihn die Bank erstellt hat (${statementDayWords}); die Buchungen im Journal bleiben, im Änderungsprotokoll auch die Beträge der Zuordnungen. Kann das Finanzamt eine Steuer noch festsetzen, für die er wichtig ist, bleibt er (§ 147 Abs. 3 Satz 5 AO); das prüft der Betrieb, bevor er das Löschen bestätigt`
  }
}

function cell(value: string): string {
  return plainInMarkdown(value)
}

/** The concept as Markdown, as the PDF prints it. */
export function describeDeletion(made: DeletionMade): string {
  const { settings } = made
  const kinds = erasureKinds.map(
    (kind) =>
      `| ${erasureKindWords[kind].title} | ${cell(erasureWhen(kind, settings))} | ${
        settings.automatic.includes(kind)
          ? 'von selbst, im Namen dessen, der es eingeschaltet hat'
          : 'vorgeschlagen'
      } |`,
  )
  const kept = retentionKinds.map((kind) => {
    const words = retentionKindWords[kind]

    return `| ${words.label} | ${retentionPeriodWords(words.rule, made.on)} | ${words.begins} | ${cell(shippedRules.at(words.rule, made.on)?.source ?? '')} |`
  })

  return [
    `# Löschkonzept für ${plainInMarkdown(made.business)}`,
    '',
    `- **Erzeugt:** ${made.at}`,
    '',
    '---',
    '',
    '## 1. Was dieses Dokument ist',
    '',
    'Welche personenbezogenen Daten OpenGewerk wann löscht oder zum Löschen vorschlägt, und was es wie lange aufbewahrt. Die Arten und ihre Fristen kommen aus der Anwendung, die Aufbewahrungsfristen aus ihrem Regelpaket mit Fundstelle, die Zahl der Monate und was von selbst geht aus den Einstellungen dieses Betriebs.',
    '',
    '## 2. Was gelöscht wird',
    '',
    'Ist ein Datensatz fällig, schlägt ihn der Lauf der Fristen unter „Einstellungen, Datenschutz“ vor. Wer den Betrieb führt, bestätigt das Löschen oder stellt eine Art auf automatisch; dann löscht der Lauf in seinem Namen, solange er den Betrieb führt. Gelöscht wird wirklich: was auf die Geräte reist, wird geleert und als gelöscht markiert, jeder Wert des Datensatzes im Änderungsprotokoll wird geschwärzt, und eine Zeile im Protokoll des Löschkonzepts sagt, was wann und von wem gelöscht wurde, ohne Namen.',
    '',
    '| Daten | Wann | Wie |',
    '|---|---|---|',
    ...kinds,
    '| Sitzungen | spätestens einen Tag nach ihrem Ablauf; sie läuft spätestens zwölf Stunden nach der letzten Nutzung ab, auf einem Gerät für die Arbeit ohne Netz dreißig Tage danach | von selbst |',
    '| Neue E-Mail-Adressen, die auf den Link in der Mail an sie warten | spätestens einen Tag, nachdem der Link abgelaufen ist; er gilt einen Tag | von selbst |',
    `| Hochgeladene Dateien, die nirgends abgelegt wurden oder die nichts mehr nennt | ${String(unfiledFileDays)} Tage, nachdem sie jemand zuletzt hochgeladen hat; ist niemand festgehalten, nachdem sie kamen. Für die Dateien von vor dem Update auf die Fassung mit dieser Regel beginnen sie mit ihm, wo festgehalten ist, wer sie hochgeladen hat. Ein offener Konflikt des Abgleichs hält diesen Lauf von seinem Foto ab, bis er entschieden ist, höchstens ${String(conflictFileDays)} Tage, nachdem er entstanden ist | von selbst |`,
    '',
    '## 3. Was aufbewahrt wird',
    '',
    'Solange eine Frist läuft, bleiben Belege und Nachweise auch dann, wenn die Person um das Löschen bittet (Art. 17 Abs. 3 Buchst. b und e DSGVO); ein Kunde wird bis dahin gesperrt (Art. 18 DSGVO). Eine Frist läuft nicht ab, solange die Unterlagen für Steuern von Bedeutung sind, deren Festsetzungsfrist noch läuft (§ 147 Abs. 3 Satz 5 AO).',
    '',
    '| Unterlagen | Frist | Beginnt | Fundstelle |',
    '|---|---|---|---|',
    ...kept,
    '',
    '## 4. Sicherungen',
    '',
    'Die Sicherungen der Instanz halten gelöschte Daten, bis ihre Generation ersetzt ist. Wie viele Generationen bleiben, steht in den technischen und organisatorischen Maßnahmen, Teil B. Wird eine Sicherung zurückgespielt, erscheinen Datensätze wieder, die danach gelöscht wurden; der Lauf der Fristen schlägt sie erneut vor oder löscht sie, wo ihre Art auf automatisch steht.',
    '',
  ].join('\n')
}
