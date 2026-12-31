import {
  type DueErasure,
  type Erasure,
  type ErasureAutomation,
  type ErasureKind,
  erasureKinds,
  erasureKindWords,
  erasureRequestSentence,
  type ErasureRequestView,
  type IsoDate,
  mostErasuresAtOnce,
  retentionKinds,
  retentionKindWords,
  retentionPeriodWords,
  shippedRules,
  statementDayWords,
} from '@opengewerk/domain'
import {
  Button,
  Cell,
  cardLink,
  Column,
  Confirm,
  Panel,
  Status,
  type TableCard,
  TablePanel,
} from '@opengewerk/platform-web'
import { date, moment, today } from '@opengewerk/platform-web/format'
import {
  AsRead,
  missing,
  NoteBox,
  SettingsPage,
  SettingsText,
  UntilRead,
} from '@opengewerk/platform-web/office'
import { readAnew, useRights } from '@opengewerk/platform-web/session'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Lock, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { byAuthor, useAuthorName } from '../../app/defects.js'
import {
  erase,
  finishErasures,
  type HeldFile,
  type PrivacyOverview,
  privacyKey,
  privacyOverviewKey,
  privacyOverview,
  restrictOnRequest,
  switchAutomation,
} from '../../session/privacy.js'
import { AccessSection } from './access-requests.js'
import { holdsSentence } from './customer-privacy.js'
import { DocumentCards } from './privacy-documents.js'

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

const numberWords = [
  'null',
  'ein',
  'zwei',
  'drei',
  'vier',
  'fünf',
  'sechs',
  'sieben',
  'acht',
  'neun',
  'zehn',
  'elf',
  'zwölf',
]

/** "Zwei", "Zwölf", "13": a count at the start of a question. */
function countWord(count: number): string {
  const word = numberWords[count] ?? String(count)

  return word.charAt(0).toUpperCase() + word.slice(1)
}

const kindCounted: Readonly<Record<ErasureKind, readonly [string, string]>> = {
  prospect: ['einen Lead', 'Leads'],
  customer: ['einen Kunden', 'Kunden'],
  sickness: ['eine Krankheit', 'Krankheiten'],
  staff_year: ['ein Jahr', 'Jahre'],
  person: ['eine Akte', 'Akten'],
  site: ['ein Objekt', 'Objekte'],
  bank_statement: ['einen Kontoauszug', 'Kontoauszüge'],
}

/**
 * The question before deleting, by kind: "Zwei Leads löschen?", "Einen
 * Kunden löschen?", "Zwei Leads und einen Kunden löschen?", "Eine Krankheit,
 * ein Jahr und eine Akte löschen?".
 */
export function erasureQuestion(counts: Partial<Readonly<Record<ErasureKind, number>>>): string {
  const parts = erasureKinds.flatMap((kind) => {
    const count = counts[kind] ?? 0
    const [one, many] = kindCounted[kind]

    return count === 0 ? [] : [count === 1 ? one : `${countWord(count).toLowerCase()} ${many}`]
  })
  const said =
    parts.length < 2
      ? parts.join('')
      : `${parts.slice(0, -1).join(', ')} und ${parts[parts.length - 1] ?? ''}`

  return `${said.charAt(0).toUpperCase()}${said.slice(1)} löschen?`
}

/** Who goes, by name while there are few: "Sandra Brenner und Markus Lehmann gehen endgültig." */
export function whoGoes(names: readonly string[]): string {
  if (names.length === 1) {
    return `${names[0] ?? ''} geht endgültig.`
  }

  if (names.length <= 3) {
    return `${names.slice(0, -1).join(', ')} und ${names[names.length - 1] ?? ''} gehen endgültig.`
  }

  return `Die ${String(names.length)} Ausgewählten gehen endgültig.`
}

/** What goes with a customer and what stays (#845), before it goes. */
export const withCustomer =
  'Mit einem Kunden gehen seine Ansprechpartner, sein Verlauf, seine Aufträge, Belege und Dateien; Objekte und Anlagen bleiben ohne seine Daten.'

/** What goes with a year of a person (#846), before it goes. */
export const withYear =
  'Mit einem Jahr gehen die Arbeitszeiten, die Rufbereitschaft, der Urlaub, der Urlaubsanspruch, die Übernachtungen, die ausgezahlten Überstunden und die Lohnzeilen dieses Jahres, auch die Krankheitstage darin. Lohnunterlagen eines Jahres, das die Rentenversicherung noch nicht geprüft hat, bleiben bis zum Ende des Jahres nach ihrer Prüfung (§ 28f Abs. 1 SGB IV).'

/** What goes with the file of somebody who left (#846), and what stays a while. */
export const withPerson =
  'Mit einer Akte gehen die vereinbarte Arbeitszeit, die Qualifikationen mit ihren Zertifikaten, die Angaben für die Lohnabrechnung mit der Personalnummer und der Zugang; werden von der Person noch Arbeitszeiten oder andere Lohnunterlagen aufbewahrt, bleibt ihr Name, bis das letzte Jahr geht.'

/** What goes with the site of a deleted customer (#848), and what stays of it. */
export const withSite =
  'Mit einem Objekt gehen seine Anlagen samt Struktur, die Geräte, Protokolle, Etiketten, Mängel, Zugänge, Dateien und Fristen; Aufträge und Belege dort bleiben als leere Hülle.'

/** What goes with a bank statement (#1331), and what stays. */
export const withStatement =
  'Mit einem Kontoauszug gehen seine Datei und seine Umsätze mit Name, IBAN und Verwendungszweck; die Buchungen im Journal bleiben, im Änderungsprotokoll auch, welcher Betrag welcher Zahlung oder Buchung zugeordnet war. Kann das Finanzamt eine Steuer noch festsetzen, für die er wichtig ist, muss er bleiben (§ 147 Abs. 3 Satz 5 AO), etwa als Nachweis für eine Anschaffung, die noch abgeschrieben wird.'

/** What stays of whatever went: a line without a name. */
const protocolSentence =
  'Die Werte im Änderungsprotokoll werden geschwärzt; was bleibt, ist eine Zeile unter „Gelöscht“, wann und von wem, ohne Namen.'

/**
 * The deletion concept in the office (#317), as the boards "Datenschutz"
 * draw it: the requests for access on top (#318), what is due with a
 * confirmation before it goes, the kinds that go by themselves, what went,
 * and how long papers are kept. Whoever reads the
 * settings sees it; deleting and switching are offered to whoever leads the
 * business, which the server says and checks again.
 */
export function PrivacyScreen() {
  const overview = useQuery({ queryKey: privacyOverviewKey, queryFn: privacyOverview })
  const shown = missing(overview) ? undefined : overview.data

  return (
    <SettingsPage
      active="datenschutz"
      title="Datenschutz"
      sub="Was nach dem Löschkonzept fällig ist, was gelöscht wurde und wie lange Unterlagen bleiben."
    >
      {/* Above everything, as the board draws it (#1171). */}
      {shown ? <UnfinishedNote overview={shown} asked={overview} /> : null}
      <AccessSection />
      <AsRead
        asked={overview}
        otherwise="Der Datenschutz kam nicht an."
        locked={shown?.leads === true}
      >
        {(read) => (
          <>
            <RequestsSection overview={read} />
            <DueSection overview={read} />
            <AutomaticSection overview={read} />
            <ErasedSection erasures={read.erasures} />
          </>
        )}
      </AsRead>
      <RetentionSection />
      <DocumentCards />
    </SettingsPage>
  )
}

/** A number of things and its noun, in one and in many. */
function counted(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${String(count)} ${many}`
}

/** What deletions left, each with its number and only what there is, or that there was nothing. */
function remainsOf(mails: number, records: number, ofMails = ''): string {
  const parts = [
    ...(mails > 0 || records === 0 ? [`${counted(mails, 'Mail', 'Mails')}${ofMails}`] : []),
    ...(records > 0 ? [`${counted(records, 'Rest', 'Reste')} im Änderungsprotokoll`] : []),
  ]

  return parts.join(' und ')
}

/**
 * Deletions that left something naming what they deleted, a mail (#1171,
 * opengewerk#1214) or a record removed by hand that the log still tells of:
 * whoever leads now blacks out what is left in their own name, and the log
 * names them. Shown only while there is any, and held as long as nobody knows
 * how much there is by now: what goes here does not come back.
 */
function UnfinishedNote({
  overview,
  asked,
}: {
  readonly overview: PrivacyOverview
  readonly asked: Pick<UseQueryResult, 'isError'>
}) {
  const queries = useQueryClient()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  // What the last try said, and whether it failed: only a failure is a warning.
  const [said, setSaid] = useState<{ readonly text: string; readonly failed: boolean } | null>(null)
  // The leads deleted by hand stand together in one, each of them a deletion.
  const erasures = overview.unfinished.reduce(
    (sum, entry) => sum + (entry.kind === 'prospect' ? entry.records : 1),
    0,
  )
  const mails = overview.unfinished.reduce((sum, entry) => sum + entry.mails, 0)
  const records = overview.unfinished.reduce((sum, entry) => sum + entry.records, 0)

  const finish = async () => {
    setBusy(true)
    // What the last try said goes, a refusal included: this one says its own.
    setSaid(null)

    try {
      const done = await finishErasures({ mails: mails > 0, records: records > 0 })

      setSaid({ text: `${remainsOf(done.emptied, done.records)} geschwärzt.`, failed: false })
    } catch (error) {
      setSaid({
        text: saidWhy(
          error,
          'Ob die Reste geschwärzt sind, ließ sich nicht bestätigen. Der Hinweis zeigt, was noch da ist.',
        ),
        failed: true,
      })
    } finally {
      setAsking(false)
      await readAnew(queries, privacyOverviewKey, privacyKey)
      setBusy(false)
    }
  }

  if (erasures === 0) {
    return said ? <SettingsText>{said.text}</SettingsText> : null
  }

  return (
    <UntilRead asked={asked}>
      <NoteBox
        tone="waiting"
        icon={Lock}
        action={
          overview.leads ? (
            <Button
              tone="primary"
              disabled={busy}
              onClick={() => {
                setAsking(true)
              }}
            >
              Reste schwärzen
            </Button>
          ) : null
        }
      >
        {`${counted(erasures, 'Löschung', 'Löschungen')} von früher ${erasures === 1 ? 'ist' : 'sind'} nicht vollständig: ` +
          `${remainsOf(mails, records, ' im Postausgang')} ` +
          `${mails + records === 1 ? 'nennt' : 'nennen'} noch, wen sie gelöscht ${erasures === 1 ? 'hat' : 'haben'}. ` +
          (overview.leads
            ? 'Schwärze die Reste in deinem Namen; das Protokoll nennt dich.'
            : 'Schwärzen kann, wer den Betrieb führt.')}
      </NoteBox>
      {said?.failed ? (
        <p role="alert" className="text-body font-semibold text-conflict">
          {said.text}
        </p>
      ) : said ? (
        <SettingsText>{said.text}</SettingsText>
      ) : null}
      <Confirm
        open={asking}
        title={`Reste von ${counted(erasures, 'Löschung', 'Löschungen')} schwärzen?`}
        confirm="Jetzt schwärzen"
        busy={busy}
        onConfirm={() => {
          void finish()
        }}
        onCancel={() => {
          setAsking(false)
        }}
      >
        {(mails === 0
          ? ''
          : `${mails === 1 ? 'Die Mail wird' : `Die ${String(mails)} Mails werden`} geleert, und eine, die noch ` +
            'wartet, geht nicht mehr hinaus. ') +
          // Of the log only what is left of them, not all of it.
          `${
            mails === 0
              ? 'Die Reste'
              : records === 0
                ? 'Ihre Werte'
                : 'Ihre Werte und die übrigen Reste'
          } im Änderungsprotokoll werden in deinem Namen geschwärzt. Das lässt sich nicht zurücknehmen.`}
      </Confirm>
    </UntilRead>
  )
}

function DueSection({ overview }: { readonly overview: PrivacyOverview }) {
  if (overview.due === null) {
    return (
      <Panel title="Zum Löschen fällig" roomy>
        <SettingsText muted>
          Was zum Löschen fällig ist, sieht, wer Leads sehen, Kunden ändern, Objekte sehen,
          Abwesenheiten pflegen oder Akten lesen darf.
        </SettingsText>
      </Panel>
    )
  }

  return (
    <>
      <DueTable due={overview.due} leads={overview.leads} />
      <HeldFiles held={overview.held} />
    </>
  )
}

/** The files that are due and stay, with what to do about it (#1381); nothing while there is none. */
function HeldFiles({ held }: { readonly held: readonly HeldFile[] }) {
  return held.length === 0 ? null : (
    <Panel title="Fällige Akten, die noch bleiben" roomy>
      <ul className="flex flex-col gap-3">
        {held.map((file) => (
          <li key={file.personId} className="flex flex-col gap-px">
            <span>{file.name}</span>
            <span className="text-[12px] text-ink-faint">{file.detail}</span>
            {file.reasons.map((reason) => (
              <span key={reason} className="text-[13px]">
                {reason}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function DueTable({
  due,
  leads,
}: {
  readonly due: readonly DueErasure[]
  readonly leads: boolean
}) {
  const queries = useQueryClient()
  const [unselected, setUnselected] = useState<ReadonlySet<string>>(new Set())
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const chosen = due.filter((entry) => !unselected.has(entry.recordId))
  const note = `Ein Lead, der nie Kunde wurde, kommt nach dem letzten Kontakt hierher, vorgegeben nach zwölf Monaten; ein Kunde, wenn mit ihm nichts mehr läuft, vorgegeben drei Jahre nach dem letzten Kontakt, oder auf seine Löschanfrage. Die Dauer steht unter Fristen bei „Lead löschen“ und „Kunde löschen“. Eine Krankheit kommt zwölf Monate nach ihrem letzten Tag, Arbeitszeiten, Rufbereitschaft und Urlaub eines Jahres acht Jahre nach dessen Ende, bei einem später erfassten oder berichtigten Eintrag oder einem, der ins nächste Jahr reicht, acht Jahre nach dem Ende dieses späteren Jahres, und die Akte einer Person drei Jahre nach dem Ende ihres Austrittsjahres, sobald ihr Zugang geendet hat und nach ihrem letzten Tag keine Arbeit mehr eingetragen ist. Das Objekt eines gelöschten Kunden kommt dreißig Jahre nach dem letzten unterschriebenen Protokoll oder Auftrag dort, je nachdem, was später kam. Ein Kontoauszug kommt acht Jahre nach dem Ende des Jahres, in dem ihn die Bank erstellt hat (${statementDayWords}), mit seinen Umsätzen und seiner Datei; die Buchungen bleiben.`
  const counts = Object.fromEntries(
    erasureKinds.map((kind) => [kind, chosen.filter((entry) => entry.kind === kind).length]),
  ) as Readonly<Record<ErasureKind, number>>

  const toggle = (entry: DueErasure, on: boolean) => {
    setUnselected((before) => {
      const next = new Set(before)

      if (on) {
        next.delete(entry.recordId)
      } else {
        next.add(entry.recordId)
      }

      return next
    })
  }

  const confirm = async () => {
    setBusy(true)
    setProblem(null)

    // What went before something was refused. Each request goes all or
    // nothing, and of a kind with more than one goes what was sent before.
    const gone = new Map<ErasureKind, number>()

    try {
      // One kind after the other, in as many requests as the server takes at
      // once: the bank statements of a year fall due on one day (#1331).
      for (const kind of erasureKinds) {
        const ids = chosen.filter((entry) => entry.kind === kind).map((entry) => entry.recordId)

        for (let from = 0; from < ids.length; from += mostErasuresAtOnce) {
          const now = ids.slice(from, from + mostErasuresAtOnce)

          await erase(kind, now)
          gone.set(kind, from + now.length)
        }
      }

      setAsking(false)
      setUnselected(new Set())
      await queries.invalidateQueries({ queryKey: privacyKey })
      await queries.invalidateQueries({ queryKey: ['prospects'] })
    } catch (error) {
      setAsking(false)

      // A refusal says itself why. Without an answer nothing is known of the
      // kind that failed: the server may have written it and lost the line
      // back, so the words neither say it went nor that it did not.
      const said = saidWhy(
        error,
        gone.size === 0
          ? 'Ob das Löschen durchging, ließ sich nicht bestätigen. Die Liste zeigt, was noch da ist.'
          : 'Ob der Rest gelöscht ist, ließ sich nicht bestätigen. Die Liste zeigt, was noch da ist.',
      )

      setProblem(
        gone.size === 0
          ? said
          : `${said} Davor gelöscht: ${[...gone]
              .map(([kind, went]) =>
                went === counts[kind]
                  ? erasureKindWords[kind].title
                  : `${erasureKindWords[kind].title} (${String(went)} von ${String(counts[kind])})`,
              )
              .join('; ')}.`,
      )
      // The list read again, whatever went: the kinds before are gone, and
      // the server may say that whether one is still due is for the list.
      await queries.invalidateQueries({ queryKey: privacyKey })
      await queries.invalidateQueries({ queryKey: ['prospects'] })
    } finally {
      setBusy(false)
    }
  }

  if (due.length === 0) {
    return (
      <Panel title="Zum Löschen fällig" roomy>
        <div className="flex flex-col gap-2">
          {/* A refusal stays in view also once the list read again is empty. */}
          {problem ? (
            <span role="alert" className="block text-conflict">
              {problem}
            </span>
          ) : null}
          <SettingsText>Nichts ist zum Löschen fällig.</SettingsText>
          <SettingsText muted small>
            {note}
          </SettingsText>
        </div>
      </Panel>
    )
  }

  return (
    <>
      <TablePanel
        title="Zum Löschen fällig"
        caption="Zum Löschen fällig"
        action={
          leads ? (
            <Button
              tone="danger"
              size="small"
              icon={Trash2}
              disabled={chosen.length === 0}
              onClick={() => {
                setAsking(true)
              }}
            >
              Ausgewählte löschen
            </Button>
          ) : null
        }
        note={
          <>
            {problem ? (
              <span role="alert" className="mb-1 block text-conflict">
                {problem}
              </span>
            ) : null}
            {note}
          </>
        }
      >
        <thead>
          <tr>
            {leads ? (
              <Column className="w-[40px]">
                <span className="sr-only">Auswahl</span>
              </Column>
            ) : null}
            <Column className="w-[90px]">Art</Column>
            <Column>Was</Column>
            <Column className="w-[110px] text-right">Fällig seit</Column>
          </tr>
        </thead>
        <tbody>
          {due.map((entry) => (
            <tr key={entry.recordId}>
              {leads ? (
                <Cell>
                  <input
                    type="checkbox"
                    aria-label={`${entry.name} auswählen`}
                    className="size-4 accent-copper-solid"
                    checked={!unselected.has(entry.recordId)}
                    onChange={(event) => {
                      toggle(entry, event.target.checked)
                    }}
                  />
                </Cell>
              ) : null}
              <Cell>{erasureKindWords[entry.kind].one}</Cell>
              <Cell>
                <span className="flex flex-col gap-px">
                  <span>{entry.name}</span>
                  <span className="text-[12px] text-ink-faint">{entry.detail}</span>
                </span>
              </Cell>
              <Cell className="text-right">{date(entry.dueOn)}</Cell>
            </tr>
          ))}
        </tbody>
      </TablePanel>
      <Confirm
        open={asking}
        title={erasureQuestion(counts)}
        confirm="Endgültig löschen"
        busy={busy}
        onConfirm={() => {
          void confirm()
        }}
        onCancel={() => {
          setAsking(false)
        }}
      >
        {[
          whoGoes(chosen.map((entry) => entry.name)),
          counts.customer > 0 ? withCustomer : null,
          counts.staff_year > 0 ? withYear : null,
          counts.person > 0 ? withPerson : null,
          counts.site > 0 ? withSite : null,
          counts.bank_statement > 0 ? withStatement : null,
          counts.bank_statement > 0
            ? protocolSentence.replace('Die Werte', 'Die übrigen Werte')
            : protocolSentence,
        ]
          .filter((part) => part !== null)
          .join(' ')}
      </Confirm>
    </>
  )
}

const automaticWords: Readonly<Record<ErasureKind, string>> = {
  prospect:
    'Eingeschaltet löscht der Lauf jeden fälligen Lead von selbst, im Namen dessen, der es eingeschaltet hat, und schwärzt seine Werte im Änderungsprotokoll. Führt diese Person den Betrieb nicht mehr, schlägt der Lauf wieder nur vor.',
  customer:
    'Eingeschaltet löscht der Lauf jeden fälligen Kunden von selbst, wie die Leads; die auf eine Löschanfrage eingeschlossen.',
  sickness:
    'Eingeschaltet löscht der Lauf jede Krankheit zwölf Monate nach ihrem letzten Tag von selbst. Danach zählt ein Tag darin, der in einem Urlaub lag, wieder als Urlaub. Die Krankheitstage in den Lohnzeilen eines Monats, der an die Lohnabrechnung ging, bleiben als Lohnunterlage und gehen erst mit dem Jahr dieses Monats, frühestens acht Jahre nach dem Ende dieses Jahres.',
  staff_year:
    'Eingeschaltet löscht der Lauf die Arbeitszeiten, die Rufbereitschaft, den Urlaub, den Urlaubsanspruch, die Übernachtungen, die ausgezahlten Überstunden und die Lohnzeilen eines Jahres von selbst, sobald sie als Lohnunterlage nicht mehr aufzubewahren sind. Ob die Rentenversicherung das Jahr bis dahin geprüft hat (§ 28f Abs. 1 SGB IV), weiß der Lauf nicht.',
  person:
    'Eingeschaltet löscht der Lauf die Akte einer ausgetretenen Person von selbst, mit ihrer Arbeitszeit, ihren Qualifikationen und ihrem Zugang.',
  site: 'Eingeschaltet löscht der Lauf das Objekt eines gelöschten Kunden dreißig Jahre nach dem letzten unterschriebenen Protokoll oder abgeschlossenen Auftrag dort, je nachdem, was später kam, von selbst, mit seinen Anlagen, Geräten, Protokollen, Mängeln und Dateien.',
  bank_statement: `Eingeschaltet löscht der Lauf jeden Kontoauszug mit seinen Umsätzen acht Jahre nach dem Ende des Jahres, in dem ihn die Bank erstellt hat (${statementDayWords}), von selbst. Ob das Finanzamt eine Steuer noch festsetzen kann, für die er wichtig ist (§ 147 Abs. 3 Satz 5 AO), weiß der Lauf nicht.`,
}

/**
 * The requests for deletion that run (#845), as the boards "Datenschutz"
 * draw them: each with what holds its customer and the answer it can get
 * today, restricting or deleting, offered to whoever leads the business.
 */
function RequestsSection({ overview }: { readonly overview: PrivacyOverview }) {
  const queries = useQueryClient()
  const [asking, setAsking] = useState<{
    readonly view: ErasureRequestView
    readonly answer: 'erase' | 'restrict'
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const note =
    'Erfasst wird eine Löschanfrage in der Kundenakte. Gelöscht wird ein Kunde, mit dem nichts mehr läuft; halten ihn noch Belege oder eine Gewährleistung, wird er gesperrt: Er verschwindet aus Listen und Auswahlen und von jedem Gerät und bekommt keine E-Mail mehr. Mit dem Ende der letzten Frist steht er unter „Zum Löschen fällig“.'

  if (overview.requests === null) {
    return (
      <Panel title="Löschanfragen" roomy>
        <SettingsText muted>Löschanfragen sieht, wer Kunden ändern darf.</SettingsText>
      </Panel>
    )
  }

  if (overview.requests.length === 0) {
    return (
      <Panel title="Löschanfragen" roomy>
        <div className="flex flex-col gap-2">
          <SettingsText>Keine Löschanfrage offen.</SettingsText>
          <SettingsText muted small>
            {note}
          </SettingsText>
        </div>
      </Panel>
    )
  }

  const answer = async () => {
    if (asking === null) {
      return
    }

    setBusy(true)
    setProblem(null)

    try {
      if (asking.answer === 'erase') {
        await erase('customer', [asking.view.request.customerId])
      } else {
        await restrictOnRequest(asking.view.request.id)
      }

      await queries.invalidateQueries({ queryKey: privacyKey })
    } catch (error) {
      setProblem(saidWhy(error, 'Die Antwort ging nicht durch. Nichts wurde geändert.'))
    } finally {
      setBusy(false)
      setAsking(null)
    }
  }

  const due = (view: ErasureRequestView) =>
    view.request.status === 'restricted'
      ? view.dueOn === null
        ? 'Noch offen'
        : `Löschen ab ${date(view.dueOn)}`
      : `Antwort bis ${date(view.request.answerDueOn)}`
  const waits = (view: ErasureRequestView) =>
    view.holds.some((hold) => hold.kind === 'open_job')
      ? 'Erst nach dem Auftrag'
      : view.holds.some((hold) => hold.kind === 'running_contract')
        ? 'Erst nach dem Vertrag'
        : view.holds.some((hold) => hold.kind === 'open_credit')
          ? 'Erst nach dem Guthaben'
          : view.holds.some((hold) => hold.kind === 'cash_with_technician')
            ? 'Erst nach dem Bargeld'
            : 'Erst nach der Forderung'
  const actionOf = (view: ErasureRequestView) => {
    if (!overview.leads || view.request.status !== 'open') {
      return null
    }

    if (view.answer === 'erase') {
      return (
        <Button
          tone="danger"
          size="small"
          icon={Trash2}
          onClick={() => {
            setAsking({ view, answer: 'erase' })
          }}
        >
          Löschen
        </Button>
      )
    }

    if (view.answer === 'restrict') {
      return (
        <Button
          size="small"
          icon={Lock}
          onClick={() => {
            setAsking({ view, answer: 'restrict' })
          }}
        >
          Sperren
        </Button>
      )
    }

    return <span className="text-ink-faint">{waits(view)}</span>
  }

  const nameOf = (view: ErasureRequestView, className?: string) =>
    view.request.status === 'restricted' ? (
      <span>{view.customerName}</span>
    ) : (
      <Link
        to="/kunden/$customerId"
        params={{ customerId: view.request.customerId }}
        className={className ?? 'text-copper-text underline underline-offset-2'}
      >
        {view.customerName}
      </Link>
    )
  const statusOf = (view: ErasureRequestView) => (
    <Status tone={view.request.status === 'restricted' ? 'locked' : 'waiting'}>
      {view.request.status === 'restricted' ? 'Gesperrt' : 'Offen'}
    </Status>
  )
  // On a phone a box for each request, as every table there (#845, found with #318).
  const cards: TableCard[] = overview.requests.map((view) => ({
    key: view.request.id,
    title: nameOf(view, cardLink),
    sub: `${erasureRequestSentence(view.request)} · ${holdsSentence(view)} · ${due(view)}`,
    right: statusOf(view),
    actions: actionOf(view),
  }))

  return (
    <>
      <TablePanel
        title="Löschanfragen"
        caption="Löschanfragen"
        cards={cards}
        note={
          <>
            {problem ? (
              <span role="alert" className="mb-1 block text-conflict">
                {problem}
              </span>
            ) : null}
            {note}
          </>
        }
      >
        <thead>
          <tr>
            <Column>Kunde</Column>
            <Column className="w-[110px]">Stand</Column>
            <Column className="w-[160px]">Fällig</Column>
            <Column className="w-[160px] text-right">
              <span className="sr-only">Antwort</span>
            </Column>
          </tr>
        </thead>
        <tbody>
          {overview.requests.map((view) => (
            <tr key={view.request.id}>
              <Cell>
                <span className="flex flex-col gap-px">
                  {nameOf(view)}
                  <span className="text-[12px] text-ink-faint">
                    {`${erasureRequestSentence(view.request)} · ${holdsSentence(view)}`}
                  </span>
                </span>
              </Cell>
              <Cell>{statusOf(view)}</Cell>
              <Cell>{due(view)}</Cell>
              <Cell className="text-right">{actionOf(view)}</Cell>
            </tr>
          ))}
        </tbody>
      </TablePanel>
      <Confirm
        open={asking !== null}
        title={
          asking === null
            ? ''
            : `${asking.view.customerName} ${asking.answer === 'erase' ? 'löschen' : 'sperren'}?`
        }
        confirm={asking?.answer === 'restrict' ? 'Sperren' : 'Endgültig löschen'}
        tone={asking?.answer === 'restrict' ? 'primary' : 'danger'}
        busy={busy}
        onConfirm={() => {
          void answer()
        }}
        onCancel={() => {
          setAsking(null)
        }}
      >
        {asking === null
          ? null
          : asking.answer === 'erase'
            ? `${asking.view.customerName} geht endgültig, die Löschanfrage ist damit erledigt. ${withCustomer} ${protocolSentence}`
            : `${holdsSentence(asking.view)} Bis dahin verschwindet ${asking.view.customerName} aus Listen und Auswahlen und von jedem Gerät und bekommt keine E-Mail mehr. Danach steht der Kunde unter „Zum Löschen fällig“.`}
      </Confirm>
    </>
  )
}

function AutomaticSection({ overview }: { readonly overview: PrivacyOverview }) {
  const rights = useRights()
  const queries = useQueryClient()
  const nameOf = useAuthorName()
  const [busy, setBusy] = useState<ErasureKind | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const flip = async (kind: ErasureKind, on: boolean) => {
    setBusy(kind)
    setProblem(null)

    try {
      await switchAutomation(kind, on)
      await readAnew(queries, privacyOverviewKey, privacyKey)
    } catch (error) {
      setProblem(saidWhy(error, 'Das Umstellen ging nicht durch.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Panel title="Automatisch löschen" roomy>
      <div className="flex flex-col gap-3">
        {erasureKinds.map((kind) => {
          const automation: ErasureAutomation | undefined = overview.automations.find(
            (entry) => entry.kind === kind,
          )

          return (
            <div key={kind} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-[14px] font-semibold">{erasureKindWords[kind].title}</span>
                <Status tone={automation ? 'done' : 'neutral'}>{automation ? 'An' : 'Aus'}</Status>
                <div className="grow" />
                {/* Switched on only by whoever leads and may see the kind, as the server
                    asks; switched off by whoever leads, which stops it. */}
                {overview.leads &&
                (automation !== undefined || rights.includes(erasureKindWords[kind].read)) ? (
                  <Button
                    size="small"
                    disabled={busy !== null}
                    onClick={() => {
                      void flip(kind, automation === undefined)
                    }}
                  >
                    {automation ? 'Ausschalten' : 'Einschalten'}
                  </Button>
                ) : null}
              </div>
              {automation ? (
                <SettingsText small>
                  Eingeschaltet {byAuthor(nameOf(automation.enabledBy))} am{' '}
                  {date(automation.enabledAt)}.
                </SettingsText>
              ) : null}
              <SettingsText muted small>
                {automaticWords[kind]}
              </SettingsText>
            </div>
          )
        })}
        {problem ? (
          <p role="alert" className="m-0 text-[13px] text-conflict">
            {problem}
          </p>
        ) : null}
      </div>
    </Panel>
  )
}

function ErasedSection({ erasures }: { readonly erasures: readonly Erasure[] }) {
  const nameOf = useAuthorName()
  const note =
    'Eine Zeile hier nennt keinen Namen. Die Werte im Änderungsprotokoll sind geschwärzt, die Kette bleibt ganz.'
  const by = (entry: Erasure) =>
    entry.automatic ? `Von selbst, für ${nameOf(entry.erasedBy)}` : nameOf(entry.erasedBy)

  if (erasures.length === 0) {
    return (
      <Panel title="Gelöscht" roomy>
        <SettingsText muted>Noch nichts gelöscht.</SettingsText>
      </Panel>
    )
  }

  return (
    <TablePanel
      title="Gelöscht"
      caption="Gelöscht"
      note={note}
      cards={erasures.map((entry) => ({
        key: entry.id,
        title: entry.label,
        sub: `${moment(entry.erasedAt)} · ${by(entry)}`,
      }))}
    >
      <thead>
        <tr>
          <Column className="w-[150px]">Wann</Column>
          <Column className="w-[90px]">Art</Column>
          <Column>Was</Column>
          <Column className="w-[150px]">Von</Column>
        </tr>
      </thead>
      <tbody>
        {erasures.map((entry) => (
          <tr key={entry.id}>
            <Cell>{moment(entry.erasedAt)}</Cell>
            <Cell>{erasureKindWords[entry.kind].one}</Cell>
            <Cell>{entry.label}</Cell>
            <Cell>{by(entry)}</Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

function RetentionSection() {
  const day = today() as IsoDate
  const rows = retentionKinds.map((kind) => {
    const words = retentionKindWords[kind]

    return {
      kind,
      label: words.label,
      period: retentionPeriodWords(words.rule, day),
      starts: words.begins,
      source: shippedRules.at(words.rule, day)?.source ?? '',
    }
  })

  return (
    <TablePanel
      title="Aufbewahrungsfristen"
      caption="Aufbewahrungsfristen"
      note="Eine Frist läuft nicht ab, solange die Unterlagen für Steuern von Bedeutung sind, deren Festsetzungsfrist noch läuft (§ 147 Abs. 3 Satz 5 AO). Deshalb schlägt der Löschlauf vor, und wer den Betrieb führt, bestätigt. Rechnungen, Rechnungskorrekturen, Stornos und Regieberichte eines Kunden zählen als Buchungsbelege, seine übrigen Belege als Geschäftsbriefe. Urlaub und Urlaubsanspruch eines Jahres bleiben so lange wie die Arbeitszeiten desselben Jahres. Lohnunterlagen eines Jahres, das die Rentenversicherung noch nicht geprüft hat, bleiben bis zum Ende des Jahres nach ihrer Prüfung (§ 28f Abs. 1 SGB IV)."
      cards={rows.map((row) => ({
        key: row.kind,
        title: row.label,
        sub: `${row.period} · ${row.starts} · ${row.source}`,
      }))}
    >
      <thead>
        <tr>
          <Column>Unterlagen</Column>
          <Column className="w-[150px]">Frist</Column>
          <Column className="w-[140px]">Beginnt</Column>
          <Column className="w-[270px]">Fundstelle</Column>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.kind}>
            <Cell>{row.label}</Cell>
            <Cell>{row.period}</Cell>
            <Cell>{row.starts}</Cell>
            <Cell className="text-ink-muted">{row.source}</Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}
