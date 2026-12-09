import {
  type IsoDate,
  type RecordState,
  type RecurringChange,
  type TaxTreatment,
  taxTreatmentLabel,
} from '@opengewerk/domain'
import { Button } from '@opengewerk/platform-web'
import { date, euros, percent } from '@opengewerk/platform-web/format'
import { NoteBox } from '@opengewerk/platform-web/office'
import {
  useBinnedRecords,
  useRecord,
  useRelated,
  useSync,
  useSyncStatus,
} from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Check, Plus, RotateCcw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import { documentStatusOf } from '../../app/labels.js'
import { useMay } from '../../app/queries.js'
import {
  type AfterEnd,
  makeCorrection,
  recurringCheck,
  refreshRecurring,
  renewRecurring,
} from '../../session/documents.js'
import { StepPanel, StepText } from './document-frame.js'
import { reasonOf } from './document-steps.js'

function treatment(value: string): string {
  return taxTreatmentLabel[value as TaxTreatment] ?? value
}

function rateDayText(day: IsoDate | null): string {
  return day === null ? 'vom Ende des Zeitraums' : `vom Tag der Wartung am ${date(day)}`
}

/**
 * One sentence per value that differs, in the words of the board
 * "Dauerrechnung im Entwurf". Said against what the draft took, which is true
 * of a draft laid out again too: its contract may have changed before it.
 */
function draftSentence(changes: readonly RecurringChange[]): string {
  const fromContract = changes.some(
    (change) => change.field === 'flatCents' || change.field === 'supplyOn',
  )
  const fromTreatment = changes.some((change) => change.field === 'taxTreatment')
  const lead =
    fromContract && fromTreatment
      ? 'Vertrag und Kunde nennen heute andere Werte, als dieser Entwurf übernommen hat.'
      : fromContract
        ? 'Der Vertrag nennt heute andere Werte, als dieser Entwurf übernommen hat.'
        : 'Für den Kunden gilt heute ein anderer Steuerfall, als dieser Entwurf übernommen hat.'
  const parts = changes.flatMap((change): string[] => {
    switch (change.field) {
      case 'flatCents':
        return change.now === null
          ? []
          : [`Pauschale: ${euros(change.now)} statt ${euros(change.was ?? 0)}.`]
      case 'supplyOn':
        return [`Steuersatz: ${rateDayText(change.now)} statt ${rateDayText(change.was)}.`]
      case 'taxTreatment':
        return [`Steuerfall: ${treatment(change.now)} statt ${treatment(change.was)}.`]
      default:
        return []
    }
  })

  return [lead, ...parts].join(' ')
}

/** The sentence of the board "Dauerrechnung festgeschrieben, ihr Steuersatz hat sich geändert". */
function issuedSentence(changes: readonly RecurringChange[]): string {
  const rates = changes.flatMap((change) => (change.field === 'rate' ? [change] : []))
  const first = rates[0]

  if (first === undefined) {
    return ''
  }

  const stated = rates.map((change) => percent(change.was)).join(' und ')
  const now = rates.map((change) => percent(change.now)).join(' und ')

  return (
    `Diese Rechnung weist ${stated} Umsatzsteuer aus. Für ihren Tag der Leistung, den ` +
    `${date(first.supplyOn)}, gelten nach dieser Fassung ${now}. Bis sie berichtigt ist, ` +
    'stimmt die ausgewiesene Steuer nicht.'
  )
}

/**
 * What has changed for a recurring invoice since it was made (#1037,
 * Feature-Gliederung 3.5), above its frame: in a draft the values it took
 * from its contract and customer, with the button that takes over today's;
 * at an issued invoice a rate the running version knows otherwise for its
 * day of supply. That one is cancelled and laid out again from the head of
 * the page (`RenewPanel`), as any issued one of a contract can be (#1130).
 * Asked of the server, which knows the contract; without a connection there
 * is nothing to say.
 */
export function RecurringNotice({ document }: { readonly document: RecordState }) {
  const documentId = String(document['id'])
  const status = documentStatusOf(document)
  const { online, lastSyncedAt } = useSyncStatus()
  const client = useSync()
  const queries = useQueryClient()
  const writes = useMay('document.write')
  // A correction over the rest made on the server and not yet on this
  // device (#1040). Held here, so that it outlasts the notice going while
  // the connection is away.
  const [madeId, setMadeId] = useState<string | undefined>(undefined)
  // Once the exchange brings it, also deleted elsewhere meanwhile, it is
  // here, and what is said of it and the button follow what it is.
  const madeHere = useRecord('documents', madeId)
  const madeBinned = useBinnedRecords('documents').some((row) => row['id'] === madeId)
  const madeAfterEnd = madeId !== undefined && madeHere === null && !madeBinned
  const [working, setWorking] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  // The version of the draft that took over on the server while this device
  // still holds it: the screen says so until the exchange brings the new one.
  const [takenAt, setTakenAt] = useState<unknown>(null)
  const waiting = takenAt !== null && takenAt === document['version']
  const asked = status === 'draft' || status === 'issued'
  const check = useQuery({
    // Asked again after every exchange too: the contract or the customer may
    // have changed meanwhile, which the version of the document does not show.
    queryKey: ['recurring-check', documentId, document['version'], lastSyncedAt?.getTime() ?? null],
    queryFn: () => recurringCheck(documentId),
    enabled: online && asked,
    // What the server said stays while it is asked again after an exchange,
    // so that the notices do not go and come back, and what a step at them
    // set (a correction made and not yet here) is not lost.
    placeholderData: (previous) => previous,
  })
  const changes = check.data?.changes ?? []
  // An issued invoice whose contract ended within its period (#1040).
  const afterEnd = status === 'issued' && online ? (check.data?.afterEnd ?? null) : null
  // A draft of a correction of this invoice waits: the button opens it, and
  // the server makes no second one over the rest until it is issued or gone.
  const waitingDraft = useRelated('documents', 'predecessorDocumentId', documentId).find(
    (row) => row['kind'] === 'credit_note' && row['status'] === 'draft' && row['deletedAt'] == null,
  )
  // Said also without a connection, when the notice itself is gone.
  const madeNote =
    madeAfterEnd && !waitingDraft ? (
      <p role="status" className="text-body text-ink-muted">
        Die Rechnungskorrektur ist angelegt. Sobald der Abgleich sie auf dieses Gerät gebracht hat,
        öffnet der Hinweis sie.
      </p>
    ) : null
  const endNote =
    afterEnd || madeNote ? (
      <div className="flex flex-col gap-2">
        {afterEnd ? (
          <AfterEndNotice
            documentId={documentId}
            serviceUntil={document['serviceUntil']}
            afterEnd={afterEnd}
            writes={writes}
            made={madeAfterEnd}
            waiting={waitingDraft}
            onMade={(id) => {
              setMadeId(id)
            }}
          />
        ) : null}
        {madeNote}
      </div>
    ) : null

  // Without a connection neither button can act, and what the server said
  // may be out of date: nothing to say until it is back. What a step that
  // went through on the server said stays, also then.
  const alert = trouble ? (
    <p role="alert" className="text-body font-semibold text-conflict">
      {trouble}
    </p>
  ) : null

  if (!online || !asked || changes.length === 0) {
    if (endNote) {
      return (
        <div className="flex flex-col gap-2">
          {endNote}
          {alert}
        </div>
      )
    }

    if (alert) {
      return alert
    }

    return waiting ? (
      <p role="status" className="text-body text-ink-muted">
        Die neuen Werte sind übernommen. Der Entwurf zeigt sie, sobald der Abgleich sie gebracht
        hat.
      </p>
    ) : null
  }

  async function takeOver() {
    const before = document['version']

    setWorking(true)
    setTrouble(null)

    try {
      await refreshRecurring(documentId)
    } catch (error) {
      setTrouble(
        reasonOf(error, 'Keine Verbindung. Neue Werte übernimmt der Entwurf mit Verbindung.'),
      )
      setWorking(false)

      return
    }

    try {
      // Taken over on the server; the exchange brings it here, and one that
      // fails now brings it with the next. An exchange that fails does not
      // throw, it leaves the draft as it was.
      await client.synchronise().catch(() => undefined)

      if (client.get('documents', documentId)?.['version'] === before) {
        setTakenAt(before)
      }

      await queries.invalidateQueries({ queryKey: ['recurring-check', documentId] })
    } catch (error) {
      setTrouble(
        reasonOf(error, 'Keine Verbindung. Neue Werte übernimmt der Entwurf mit Verbindung.'),
      )
    } finally {
      setWorking(false)
    }
  }

  if (status === 'draft') {
    return (
      <div className="flex flex-col gap-2">
        <div role="status">
          <NoteBox
            tone="waiting"
            action={
              writes ? (
                <Button
                  tone="primary"
                  icon={Check}
                  disabled={working}
                  onClick={() => void takeOver()}
                >
                  {working ? 'Wird übernommen' : 'Neue Werte übernehmen'}
                </Button>
              ) : null
            }
          >
            {draftSentence(changes)}
          </NoteBox>
        </div>
        {alert}
      </div>
    )
  }

  const sentence = issuedSentence(changes)

  if (sentence === '') {
    return endNote
  }

  return (
    <div className="flex flex-col gap-2">
      {endNote}
      <div role="status">
        <NoteBox tone="conflict" icon={TriangleAlert}>
          {sentence}
        </NoteBox>
      </div>
      {alert}
    </div>
  )
}

/**
 * The notice at an issued recurring invoice whose contract ended within its
 * period (#1040, the boards "Dauerrechnung, der Vertrag endet vorher"): what
 * stays billed by the day, and the Rechnungskorrektur over the rest, made as
 * a draft with that line, whose amount the office may change.
 */
function AfterEndNotice({
  documentId,
  serviceUntil,
  afterEnd,
  writes,
  made,
  waiting,
  onMade,
}: {
  readonly documentId: string
  readonly serviceUntil: unknown
  readonly afterEnd: AfterEnd
  readonly writes: boolean
  /** Made on the server and not yet here: no second one, and the button to open it comes with the exchange. */
  readonly made: boolean
  /** The draft of a correction of the invoice that waits, if one does. */
  readonly waiting: RecordState | undefined
  readonly onMade: (id: string) => void
}) {
  const client = useSync()
  const navigate = useNavigate()
  const [working, setWorking] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  async function correct() {
    setWorking(true)
    setTrouble(null)

    try {
      const created = await makeCorrection(documentId, { afterEnd: true })
      const id = String(created['id'])

      onMade(id)
      // An exchange that fails does not throw; it leaves the device as it was.
      await client.synchronise().catch(() => undefined)

      if (client.get('documents', id)) {
        await navigate({ to: `/belege/${id}` })
      }
    } catch (error) {
      setTrouble(
        reasonOf(error, 'Keine Verbindung. Eine Rechnungskorrektur entsteht mit Verbindung.'),
      )
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div role="status">
        <NoteBox
          tone="waiting"
          icon={TriangleAlert}
          action={
            waiting ? (
              <Button
                tone="primary"
                onClick={() => void navigate({ to: `/belege/${String(waiting['id'])}` })}
              >
                Entwurf der Rechnungskorrektur öffnen
              </Button>
            ) : writes && !made ? (
              <Button tone="primary" icon={Plus} disabled={working} onClick={() => void correct()}>
                Rechnungskorrektur über den Rest
              </Button>
            ) : null
          }
        >
          {`Der Vertrag endet am ${date(afterEnd.endsOn)}, diese Rechnung berechnet den Zeitraum bis ${date(serviceUntil)}. ` +
            `Anteilig nach Tagen bleiben ${String(afterEnd.keptDays)} von ${String(afterEnd.allDays)} Tagen berechnet, ` +
            `${euros(afterEnd.keptCents)} netto. Die Rechnungskorrektur nimmt den Rest zurück, ${euros(afterEnd.backCents)} netto; ` +
            'den Betrag kann das Büro vor dem Festschreiben ändern.' +
            ((afterEnd.earlierCents ?? 0) > 0
              ? ` Frühere Rechnungskorrekturen über ${euros(afterEnd.earlierCents ?? 0)} netto sind nicht eingerechnet; ob sie anteilig zählen, entscheidet das Büro am Betrag des Entwurfs.`
              : '')}
        </NoteBox>
      </div>
      {trouble ? (
        <p role="alert" className="text-body font-semibold text-conflict">
          {trouble}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Cancels an issued recurring invoice of a contract and lays its period out
 * again as a draft (#1037), opened from the head of the page at every one of
 * them, whatever changed or did not (#1130). The server gives the
 * cancellation its number, so the step waits for a connection.
 *
 * `open` says whether the invoice may still be laid out again. Once the
 * server has done it, the sentence and the way to the new draft stay even
 * when the exchange brings the invoice back cancelled.
 */
export function RenewPanel({
  document,
  open,
  onClose,
}: {
  readonly document: RecordState
  readonly open: boolean
  readonly onClose: () => void
}) {
  const documentId = String(document['id'])
  const client = useSync()
  const navigate = useNavigate()
  const [working, setWorking] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  // The new draft of a period laid out again, kept for when a later exchange
  // brings it here: the screen then offers the way to it.
  const [renewedId, setRenewedId] = useState<string | null>(null)
  const renewedHere = useRecord('documents', renewedId ?? undefined)
  const alert = trouble ? (
    <p role="alert" className="text-body font-semibold text-conflict">
      {trouble}
      {renewedHere && renewedId ? (
        <>
          {' '}
          <Link to={`/belege/${renewedId}`} className="text-copper-text underline">
            Zum neuen Entwurf
          </Link>
        </>
      ) : null}
    </p>
  ) : null

  async function renew() {
    setWorking(true)
    setTrouble(null)

    let renewed: RecordState

    try {
      renewed = (await renewRecurring(documentId)).renewed
    } catch (error) {
      setTrouble(
        reasonOf(
          error,
          'Keine Verbindung. Storniert wird mit Verbindung, weil der Server dabei die nächste ' +
            'Rechnungsnummer vergibt.',
        ),
      )
      setWorking(false)

      return
    }

    // Done on the server. The screen moves on to the new draft once the
    // exchange has brought it here; until then it stays and says so. An
    // exchange that fails does not throw, it leaves the draft away.
    const created = String(renewed['id'])

    await client.synchronise().catch(() => undefined)
    setWorking(false)

    if (client.get('documents', created) === null) {
      // The step stays open as the sentence and the way to the new draft.
      setRenewedId(created)
      setTrouble(
        'Storniert und neu angelegt. Den neuen Entwurf bringt der Abgleich, sobald er wieder ' +
          'durchgeht.',
      )

      return
    }

    await navigate({ to: `/belege/${created}` })
  }

  if (renewedId !== null) {
    return alert
  }

  if (!open) {
    return null
  }

  return (
    <StepPanel
      title="Stornieren und neu anlegen"
      icon={RotateCcw}
      tone="danger"
      actions={
        <>
          <Button tone="danger" disabled={working} onClick={() => void renew()}>
            {working ? 'Wird storniert' : 'Jetzt stornieren und neu anlegen'}
          </Button>
          <Button disabled={working} onClick={onClose}>
            Abbrechen
          </Button>
        </>
      }
      after={alert}
    >
      <StepText>
        Stornieren schreibt eine Stornorechnung mit der nächsten Rechnungsnummer, die jeden Betrag
        dieser Rechnung mit umgekehrtem Vorzeichen wiederholt. Danach entsteht die Dauerrechnung für
        denselben Zeitraum neu als Entwurf, mit allem, was an dieser Rechnung steht, und dem Tag der
        Leistung nach dem Vertrag von heute. Was Vertrag und Kunde heute anders nennen, sagt danach
        der Hinweis im Entwurf. Prüfe sie und schreibe sie fest; der Kunde bekommt sie wie jede
        Rechnung.
      </StepText>
    </StepPanel>
  )
}
