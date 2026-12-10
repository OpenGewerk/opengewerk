import type { IsoDate, RecordState } from '@opengewerk/domain'
import {
  addDays,
  carriesDueDate,
  cashDiscountHundredthsFrom,
  cashDiscountNotice,
  cashDiscountOf,
  cashDiscountProblem,
  isInvoice,
  largestCashDiscountHundredths,
  longPaymentTermNotice,
  offersCashDiscount,
  takesCustomerCashDiscount,
  paymentTermLabel,
  percentText,
  servicePeriodProblem,
  shippedRules,
  statesPaymentTerm,
  taxTreatments,
} from '@opengewerk/domain'
import { Button, Field, Panel, SelectField, TextArea } from '@opengewerk/platform-web'
import { date } from '@opengewerk/platform-web/format'
import { FactList, NoteBox } from '@opengewerk/platform-web/office'
import type { Fact } from '@opengewerk/platform-web/office'
import {
  asTextOrNull,
  maybeText,
  refusalFor,
  text,
  useRecord,
  useRecords,
  useSync,
} from '@opengewerk/platform-web/sync'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check } from 'lucide-react'
import { useId, useState } from 'react'
import type { FormEvent } from 'react'

import { issuedTotalsOf } from '../../app/issued-totals.js'
import {
  documentKindLabel,
  documentKindOf,
  taxTreatmentLabel,
  taxTreatmentOf,
} from '../../app/labels.js'
import { useMay } from '../../app/queries.js'
import { parameterHistory } from '../../session/parameters.js'
import { daysFrom, paymentTermOn } from './payment-term.js'
import { SnippetPicker, withSnippet } from './snippet-picker.js'

/** The payment term the document states for itself, or null when the setting applies. */
function ownTerm(document: RecordState): number | null {
  const value = document['paymentTermDays']

  return typeof value === 'number' ? value : null
}

/** The payment term of the customer (#329), or null when it has none of its own. */
function customerTerm(customer: RecordState | null): number | null {
  const value = customer?.['paymentTermDays']

  return typeof value === 'number' ? value : null
}

/**
 * The payment term a document shows, and where it comes from: its own, its
 * customer's (#329), or the business's setting on its date. The setting is
 * only known to whoever may read the settings; everybody else learns that it
 * applies, not what it says.
 */
function termFact(own: number | null, customer: number | null, setting: number | null): string {
  if (own !== null) {
    return `${paymentTermLabel(own)}, nur für diesen Beleg`
  }

  if (customer !== null) {
    return `${paymentTermLabel(customer)}, vom Kunden`
  }

  return setting === null
    ? 'aus den Einstellungen'
    : `${paymentTermLabel(setting)}, aus den Einstellungen`
}

/** A cash discount stored as two numbers, or null where either is missing. */
function discountOf(
  record: RecordState | null,
): { readonly hundredths: number; readonly days: number } | null {
  const hundredths = record?.['cashDiscountHundredths']
  const days = record?.['cashDiscountDays']

  return typeof hundredths === 'number' && typeof days === 'number' ? { hundredths, days } : null
}

/**
 * The cash discount a document shows (#329), and where it comes from: its
 * own, none of its own, or its customer's; null where there is none to show.
 */
function discountFact(document: RecordState, customer: RecordState | null): string | null {
  const own = discountOf(document)
  const theirs = discountOf(customer)
  const phrase = (discount: { readonly hundredths: number; readonly days: number }) =>
    `${percentText(discount.hundredths)} % in ${paymentTermLabel(discount.days)}`

  if (own !== null) {
    return own.hundredths === 0
      ? 'kein Skonto, nur für diesen Beleg'
      : `${phrase(own)}, nur für diesen Beleg`
  }

  return theirs === null ? null : `${phrase(theirs)}, vom Kunden`
}

/**
 * The payment term an issued document froze (#329), as the database copied it
 * from its snapshot, or null for a draft, for a kind without a term, and for
 * a document this device pulled before the copy came. One frozen before
 * version 17 offered no discount. The sync carries a value of JSON as text,
 * as it does the frozen totals.
 */
function frozenTerm(document: RecordState): {
  readonly days: number
  readonly dueOn: IsoDate | null
  readonly cashDiscounts: readonly {
    readonly hundredths: number
    readonly days: number
    readonly until: IsoDate | null
  }[]
} | null {
  const carried = document['issuedPaymentTerm']
  let value: unknown = carried

  if (typeof carried === 'string') {
    try {
      value = JSON.parse(carried) as unknown
    } catch {
      return null
    }
  }

  if (typeof value !== 'object' || value === null) {
    return null
  }

  const term = value as Record<string, unknown>
  const discounts = Array.isArray(term['cashDiscounts']) ? term['cashDiscounts'] : []

  if (typeof term['days'] !== 'number') {
    return null
  }

  return {
    days: term['days'],
    dueOn: typeof term['dueOn'] === 'string' ? (term['dueOn'] as IsoDate) : null,
    cashDiscounts: discounts.flatMap((entry: unknown) => {
      const discount = (entry ?? {}) as Record<string, unknown>

      return typeof discount['hundredths'] === 'number' && typeof discount['days'] === 'number'
        ? [
            {
              hundredths: discount['hundredths'],
              days: discount['days'],
              until: typeof discount['until'] === 'string' ? (discount['until'] as IsoDate) : null,
            },
          ]
        : []
    }),
  }
}

/**
 * Where the term an issued document froze came from, as far as can be told
 * today: its own, or else the customer's or the setting when one of them
 * still says the same; otherwise the days alone.
 */
function frozenTermFact(
  days: number,
  own: number | null,
  customer: number | null,
  setting: number | null,
): string {
  // Its own, as long as it still says what went out: a change of this
  // device not sent yet may lie over the document issued elsewhere.
  if (own !== null) {
    return own === days ? termFact(own, null, null) : paymentTermLabel(days)
  }

  if (customer !== null && customer === days) {
    return termFact(null, customer, null)
  }

  if (customer === null && setting !== null && setting === days) {
    return termFact(null, null, setting)
  }

  return paymentTermLabel(days)
}

/**
 * The cash discount an issued document froze (#329), in the words of its
 * head, or null where it offered none.
 */
function frozenDiscountFact(
  discounts: readonly {
    readonly hundredths: number
    readonly days: number
    readonly until: IsoDate | null
  }[],
  own: boolean,
): string | null {
  const [discount] = discounts

  if (discount === undefined) {
    return null
  }

  const when =
    discount.until === null
      ? `in ${paymentTermLabel(discount.days)}`
      : `bis ${date(discount.until)}`

  return `${percentText(discount.hundredths)} % ${when}${own ? ', nur für diesen Beleg' : ''}`
}

/** The discount that applies to a document, own or the customer's, as `cashDiscountOf` picks it. */
function appliedDiscount(document: RecordState, customer: RecordState | null) {
  const own = discountOf(document)

  return cashDiscountOf(
    { hundredths: own?.hundredths ?? null, days: own?.days ?? null },
    discountOf(customer),
  )
}

/**
 * The notice of section 271a BGB for a term of this many days on this
 * document (#149), or null. Asked of the customer the document is for: the
 * paragraph covers a business and not a consumer.
 */
function termNotice(
  document: RecordState,
  customer: RecordState | null,
  days: number | null,
): string | null {
  if (days === null) {
    return null
  }

  return longPaymentTermNotice(shippedRules, {
    days,
    on: text(document, 'documentDate') as IsoDate,
    recipientIsBusiness: customer?.['isBusiness'] === true,
  })
}

/**
 * When the work was done, the way an invoice prints it: one day, or a period
 * from the first day to the last. Empty while nobody has entered it.
 */
function servicePeriod(document: RecordState): string {
  const from = maybeText(document, 'serviceFrom')
  const until = maybeText(document, 'serviceUntil')

  if (from === null) {
    return ''
  }

  return until === null || until === from ? date(from) : `${date(from)} bis ${date(until)}`
}

/** The business's payment term on the document's date, when this person may read it. */
function useSetting(document: RecordState): number | null {
  const statesTerm = statesPaymentTerm(documentKindOf(document))
  const readsSettings = useMay('settings.read')
  const history = useQuery({
    queryKey: ['parameters'],
    queryFn: parameterHistory,
    enabled: statesTerm && readsSettings,
  })

  return history.data ? paymentTermOn(history.data, text(document, 'documentDate')) : null
}

/**
 * "Kopf und Texte": what a document is about, when it was written, how it is
 * taxed, the payment term and the texts around its lines. An invoice adds
 * when the work was done, section 14 (4) number 6 UStG; a final invoice is not
 * issued without it.
 *
 * On a draft it is the form of the board "Angebot, Entwurf", open from the
 * start, with "Abbrechen" and "Speichern" in the head of the card. On a fixed
 * document it is the facts of "Schlussrechnung, festgeschrieben", with the
 * day payment is due where the document states one.
 */
export function HeaderCard({
  document,
  editable,
  billedCents,
}: {
  readonly document: RecordState
  readonly editable: boolean
  /** What the document asks for after its deductions, for the day it is due; null if unknown. */
  readonly billedCents: number | null
}) {
  const setting = useSetting(document)
  const customer = useRecord('customers', String(document['customerId']))

  return editable ? (
    <HeaderForm document={document} customer={customer} setting={setting} />
  ) : (
    <HeaderFacts
      document={document}
      customer={customer}
      setting={setting}
      billedCents={billedCents}
    />
  )
}

function HeaderFacts({
  document,
  customer,
  setting,
  billedCents,
}: {
  readonly document: RecordState
  readonly customer: RecordState | null
  readonly setting: number | null
  readonly billedCents: number | null
}) {
  const kind = documentKindOf(document)
  const statesTerm = statesPaymentTerm(kind)
  const own = ownTerm(document)
  // An issued document shows what it went out with (#329); a draft what
  // would apply to it today. One whose frozen totals came but no term went
  // out without one, an invoice for nothing, and offers no discount either,
  // whatever its customer has since.
  const frozen = document['status'] === 'draft' ? null : frozenTerm(document)
  const wentOutWithout =
    frozen === null && document['status'] !== 'draft' && issuedTotalsOf(document) !== null
  // One that went out without a term states none now either.
  const days = wentOutWithout ? null : (frozen?.days ?? own ?? customerTerm(customer) ?? setting)
  const notice = statesTerm ? termNotice(document, customer, days) : null
  // A progress invoice offers only its own discount, not its customer's (#1226).
  const discountCustomer = takesCustomerCashDiscount(kind) ? customer : null
  const discount =
    frozen !== null
      ? frozenDiscountFact(frozen.cashDiscounts, discountOf(document) !== null)
      : // Only a draft takes the discount it would have today: an issued
        // document without a frozen term never shows its customer's.
        document['status'] === 'draft' && offersCashDiscount(kind) && !wentOutWithout
        ? discountFact(document, discountCustomer)
        : null
  const discountNotice =
    frozen === null && discount !== null && days !== null
      ? cashDiscountNotice(appliedDiscount(document, discountCustomer), days)
      : null
  // An invoice that asks for nothing states no day, as `paymentTermOf` has it.
  const dueOn =
    frozen !== null
      ? frozen.dueOn
      : carriesDueDate(kind) && days !== null && billedCents !== null && billedCents > 0
        ? addDays(text(document, 'documentDate') as IsoDate, days)
        : null
  const intro = maybeText(document, 'introText')
  const closing = maybeText(document, 'closingText')

  const corrected = useRecord(
    'documents',
    kind === 'credit_note'
      ? (maybeText(document, 'predecessorDocumentId') ?? undefined)
      : undefined,
  )
  const facts: Fact[] = [
    { label: 'Betreff', value: text(document, 'subject') },
    { label: 'Belegdatum', value: date(document['documentDate']) },
    // The invoice a Rechnungskorrektur corrects (#330), as the board has it.
    ...(corrected
      ? [
          {
            label: 'Korrigiert',
            value: (
              <Link
                to={`/belege/${String(corrected['id'])}`}
                className="text-copper-text underline underline-offset-2"
              >
                {`${documentKindLabel[documentKindOf(corrected)]} ${text(corrected, 'number')} vom ${date(corrected['documentDate'])}`}
              </Link>
            ),
          },
        ]
      : []),
    ...(isInvoice(kind) ? [{ label: 'Leistungszeitraum', value: servicePeriod(document) }] : []),
    // The maintenance the period of a recurring invoice pays for (#1037).
    ...(maybeText(document, 'supplyOn')
      ? [{ label: 'Tag der Leistung', value: `${date(document['supplyOn'])}, Wartung` }]
      : []),
    { label: 'Umsatzsteuer', value: taxTreatmentLabel[taxTreatmentOf(document)] },
    ...(statesTerm
      ? [
          {
            label: 'Zahlungsziel',
            value: (
              <>
                {frozen !== null
                  ? frozenTermFact(frozen.days, own, customerTerm(customer), setting)
                  : wentOutWithout
                    ? 'keins'
                    : termFact(own, customerTerm(customer), setting)}
                {notice ? (
                  <span role="note" className="block font-semibold">
                    {notice}
                  </span>
                ) : null}
              </>
            ),
          },
        ]
      : []),
    // The cash discount (#329), where the document or its customer has one.
    ...(discount !== null
      ? [
          {
            label: 'Skonto',
            value: (
              <>
                {discount}
                {discountNotice ? (
                  <span role="note" className="block font-semibold">
                    {discountNotice}
                  </span>
                ) : null}
              </>
            ),
          },
        ]
      : []),
    ...(dueOn ? [{ label: 'Fällig', value: date(dueOn) }] : []),
    // The texts only where there are any: the board lists none, and a row
    // saying "nicht angegeben" twice under every quote says nothing.
    ...(intro
      ? [
          {
            label: 'Text über den Positionen',
            value: <span className="whitespace-pre-line">{intro}</span>,
          },
        ]
      : []),
    ...(closing
      ? [
          {
            label: 'Text unter den Positionen',
            value: <span className="whitespace-pre-line">{closing}</span>,
          },
        ]
      : []),
  ]

  return (
    <Panel title="Kopf und Texte">
      <FactList facts={facts} keyWidth={130} />
    </Panel>
  )
}

const treatmentOptions = taxTreatments.map((treatment) => ({
  value: treatment,
  label: taxTreatmentLabel[treatment],
}))

/** The fields of the head as typed, strings all of them, the way the form holds them. */
interface HeadValues {
  readonly subject: string
  readonly documentDate: string
  readonly serviceFrom: string
  readonly serviceUntil: string
  readonly taxTreatment: string
  readonly term: string
  /** The document's own cash discount (#329), empty for its customer's. */
  readonly discountPercent: string
  readonly discountDays: string
  readonly introText: string
  readonly closingText: string
  /** Where a delivery note is delivered from (#299); empty for none. */
  readonly storeId: string
}

function storedValues(document: RecordState): HeadValues {
  const own = ownTerm(document)

  return {
    subject: text(document, 'subject'),
    documentDate: text(document, 'documentDate'),
    serviceFrom: text(document, 'serviceFrom'),
    serviceUntil: text(document, 'serviceUntil'),
    taxTreatment: taxTreatmentOf(document),
    term: own === null ? '' : String(own),
    discountPercent:
      typeof document['cashDiscountHundredths'] === 'number'
        ? String(document['cashDiscountHundredths'] / 100).replace('.', ',')
        : '',
    discountDays:
      typeof document['cashDiscountDays'] === 'number' ? String(document['cashDiscountDays']) : '',
    introText: text(document, 'introText'),
    closingText: text(document, 'closingText'),
    storeId: maybeText(document, 'storeId') ?? '',
  }
}

/**
 * "Material aus" of a delivery note (#299, board "Lieferschein: Entwurf aus der
 * Auftragsbestätigung"): the store or vehicle it is delivered from. Booked out
 * of it once the delivery note is fixed, by the signature of its recipient or
 * by issuing it. No store, no booking.
 */
function useStoreOptions(): readonly { readonly value: string; readonly label: string }[] {
  const stores = useRecords('stores')

  return [
    { value: '', label: 'Aus keinem Lager' },
    ...[...stores]
      .filter((store) => store['deletedAt'] == null)
      .sort((left, right) => text(left, 'name').localeCompare(text(right, 'name'), 'de'))
      .map((store) => ({ value: String(store['id']), label: text(store, 'name') })),
  ]
}

/**
 * The head of a draft, open as a form from the start.
 *
 * It holds only what somebody changed. Every other field shows what is
 * stored, so a change that comes in from another device while nobody types
 * shows here at once, and saving never writes back a value that was only
 * displayed. "Abbrechen" drops the changes, and both buttons wait while
 * there are none.
 */
function HeaderForm({
  document,
  customer,
  setting,
}: {
  readonly document: RecordState
  /** The customer the document is for, whose kind decides the notice of #149. */
  readonly customer: RecordState | null
  /** The business's payment term on the document's date, when it can be read. */
  readonly setting: number | null
}) {
  const client = useSync()
  const formId = useId()
  const [edits, setEdits] = useState<Partial<HeadValues>>({})
  const [working, setWorking] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  const stored = storedValues(document)
  const values: HeadValues = { ...stored, ...edits }
  const changed = (Object.keys(edits) as (keyof HeadValues)[]).some(
    (field) => edits[field] !== stored[field],
  )
  const kind = documentKindOf(document)
  const invoice = isInvoice(kind)
  // An invoice over the difference of a recurring invoice (#1239): its period is the server's.
  const rebill = maybeText(document, 'rebilledInvoiceId') !== null
  const statesTerm = statesPaymentTerm(kind)
  const delivery = kind === 'delivery_note'
  const storeOptions = useStoreOptions()

  function set(field: keyof HeadValues) {
    return (value: string) => {
      setEdits((before) => ({ ...before, [field]: value }))
    }
  }

  // Empty is not a mistake here, it hands the document back to its customer's
  // term or the setting.
  const termRead = values.term.trim() === '' ? null : daysFrom(values.term)
  const termProblem = termRead !== null && 'problem' in termRead ? termRead.problem : null
  const termAsTyped =
    termRead === null
      ? (customerTerm(customer) ?? setting)
      : 'days' in termRead
        ? termRead.days
        : null
  // The document's own cash discount (#329): both empty for its customer's,
  // both zero for none; judged as the server judges it.
  const offersDiscount = offersCashDiscount(kind)
  const discountHundredths = cashDiscountHundredthsFrom(values.discountPercent)
  const discountDays =
    values.discountDays.trim() === ''
      ? null
      : /^\d+$/u.test(values.discountDays.trim())
        ? Number(values.discountDays.trim())
        : Number.NaN
  const discountProblem = offersDiscount
    ? cashDiscountProblem(discountHundredths, discountDays)
    : null
  // The rate is the field to mend when it is missing or out of range, as at
  // the customer; otherwise the days.
  const discountRateWrong =
    discountHundredths === null ||
    !Number.isInteger(discountHundredths) ||
    discountHundredths <= 0 ||
    discountHundredths > largestCashDiscountHundredths
  const notice = statesTerm
    ? termNotice({ ...document, documentDate: values.documentDate }, customer, termAsTyped)
    : null
  // A discount longer than the term goes out without it (#329): said while
  // typing, not first in the facts after saving.
  const discountNotice =
    offersDiscount && discountProblem === null && termAsTyped !== null
      ? cashDiscountNotice(
          cashDiscountOf(
            { hundredths: discountHundredths, days: discountDays },
            // A progress invoice offers only its own (#1226).
            takesCustomerCashDiscount(kind) ? discountOf(customer) : null,
          ),
          termAsTyped,
        )
      : null
  // The period as it is sent: a last day without a first is dropped below,
  // so it is no mistake here either.
  const periodProblem = invoice
    ? servicePeriodProblem(
        values.serviceFrom,
        values.serviceFrom.trim() === '' ? null : values.serviceUntil,
      )
    : null

  async function save(event: FormEvent) {
    event.preventDefault()

    // The server would refuse either with the same sentence; said here, it
    // never reaches the outbox, where a refusal would hold up everything
    // behind it. A service period that ended before it began did, until #118.
    const problem = periodProblem ?? termProblem ?? discountProblem

    if (problem !== null) {
      setTrouble(problem)

      return
    }

    setWorking(true)
    setTrouble(null)

    try {
      const saved = await client.update('documents', String(document['id']), {
        subject: asTextOrNull(values.subject),
        documentDate: values.documentDate,
        // Only on an invoice, and there as entered: the first day alone is a
        // single day of work, and a last day without a first is not a period.
        ...(invoice
          ? {
              serviceFrom: asTextOrNull(values.serviceFrom),
              serviceUntil:
                asTextOrNull(values.serviceFrom) === null
                  ? null
                  : asTextOrNull(values.serviceUntil),
            }
          : {}),
        taxTreatment: values.taxTreatment,
        ...(statesTerm
          ? { paymentTermDays: termRead !== null && 'days' in termRead ? termRead.days : null }
          : {}),
        ...(offersDiscount
          ? { cashDiscountHundredths: discountHundredths, cashDiscountDays: discountDays }
          : {}),
        introText: asTextOrNull(values.introText),
        closingText: asTextOrNull(values.closingText),
        ...(delivery ? { storeId: asTextOrNull(values.storeId) } : {}),
      })

      if (saved.outcome === 'queued') {
        setEdits({})
      } else {
        setTrouble(refusalFor(saved))
      }
    } finally {
      setWorking(false)
    }
  }

  const shownSetting = setting === null ? '' : `, ${paymentTermLabel(setting)}`
  // A customer with a term of its own (#329) hands it to the empty field.
  const theirs = customerTerm(customer)
  const termHint =
    theirs === null
      ? `Leer lassen für das Zahlungsziel aus den Einstellungen${shownSetting}. 0 heißt sofort zahlbar.`
      : `Leer lassen für das Zahlungsziel des Kunden, ${paymentTermLabel(theirs)}. 0 heißt sofort zahlbar.`
  const termPlaceholder = theirs ?? setting

  return (
    <Panel
      title="Kopf und Texte"
      action={
        <span className="flex gap-1.5">
          <Button
            size="small"
            disabled={working || !changed}
            onClick={() => {
              setEdits({})
              setTrouble(null)
            }}
          >
            Abbrechen
          </Button>
          <Button
            size="small"
            icon={Check}
            type="submit"
            form={formId}
            disabled={working || !changed}
          >
            {working ? 'Wird gespeichert' : 'Speichern'}
          </Button>
        </span>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void save(event)
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.3fr)]">
          <Field
            label="Betreff"
            value={values.subject}
            onChange={(event) => {
              set('subject')(event.target.value)
            }}
          />
          <Field
            label={delivery ? 'Lieferdatum' : 'Belegdatum'}
            type="date"
            required
            value={values.documentDate}
            onChange={(event) => {
              set('documentDate')(event.target.value)
            }}
          />
          {/* A delivery note has no prices (#299): its treatment comes from
              the confirmation and goes on to the invoice out of it. */}
          {delivery ? null : (
            <SelectField
              label="Umsatzsteuer"
              value={values.taxTreatment}
              options={treatmentOptions}
              disabled={kind === 'credit_note'}
              hint={
                kind === 'credit_note'
                  ? 'Wie in der Rechnung, die sie korrigiert.'
                  : 'Beim Anlegen aus dem Kunden und den Angaben des Betriebs vorgeschlagen.'
              }
              onChange={set('taxTreatment')}
            />
          )}
          {statesTerm ? (
            <Field
              label="Zahlungsziel in Tagen"
              name="paymentTermDays"
              inputMode="numeric"
              numeric
              placeholder={termPlaceholder === null ? undefined : String(termPlaceholder)}
              value={values.term}
              onChange={(event) => {
                set('term')(event.target.value)
              }}
              {...(termProblem === null ? {} : { problem: termProblem })}
              hint={termHint}
            />
          ) : null}
          {offersDiscount ? (
            // Under the term, in its two columns, as the board draws it (#329).
            <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2 lg:col-start-3">
              <Field
                label="Skonto in %"
                name="cashDiscountPercent"
                inputMode="decimal"
                numeric
                placeholder="kein"
                value={values.discountPercent}
                onChange={(event) => {
                  set('discountPercent')(event.target.value)
                }}
                {...(discountProblem === null || !discountRateWrong
                  ? {}
                  : { problem: discountProblem })}
                hint={
                  takesCustomerCashDiscount(kind)
                    ? 'Leer lassen für das Skonto des Kunden. 0 in beiden Feldern heißt kein Skonto.'
                    : 'Eine Abschlagsrechnung nennt Skonto nur, wenn es hier steht; das Skonto des Kunden gilt für sie nicht.'
                }
              />
              <Field
                label="Skontofrist in Tagen"
                name="cashDiscountDays"
                inputMode="numeric"
                numeric
                placeholder="kein"
                value={values.discountDays}
                onChange={(event) => {
                  set('discountDays')(event.target.value)
                }}
                {...(discountProblem === null || discountRateWrong
                  ? {}
                  : { problem: discountProblem })}
                hint="Endet spätestens mit dem Zahlungsziel."
              />
            </div>
          ) : null}
          {delivery ? (
            <SelectField
              label="Material aus"
              value={values.storeId}
              options={storeOptions}
              hint="Ist der Lieferschein festgeschrieben, wird das Material dort abgebucht."
              onChange={set('storeId')}
            />
          ) : null}
          {invoice ? (
            <>
              <Field
                label="Leistung von"
                type="date"
                // A Rechnungskorrektur has the time of the work of its invoice
                // (#330), an invoice over the difference the days it bills (#1249).
                disabled={kind === 'credit_note' || rebill}
                hint="Der Tag der Arbeit, bei mehreren Tagen der erste."
                value={values.serviceFrom}
                onChange={(event) => {
                  set('serviceFrom')(event.target.value)
                }}
              />
              <Field
                label="Leistung bis"
                type="date"
                // A Rechnungskorrektur has the time of the work of its invoice (#330).
                disabled={kind === 'credit_note' || rebill}
                hint="Leer lassen, wenn es ein einziger Tag war."
                value={values.serviceUntil}
                onChange={(event) => {
                  set('serviceUntil')(event.target.value)
                }}
                {...(periodProblem === null ? {} : { problem: periodProblem })}
              />
              {rebill ? (
                <p className="text-[13px] leading-[1.4] text-ink-muted sm:col-span-2">
                  Den Zeitraum legt OpenGewerk nach dem geänderten Vertragsende fest. Für andere
                  Tage den Entwurf löschen und an der Dauerrechnung neu anlegen.
                </p>
              ) : null}
              {/* The day its tax is of (#1037), written by the server alone: shown, not entered. */}
              {maybeText(document, 'supplyOn') ? (
                <p className="text-[13px] leading-[1.4] text-ink-muted sm:col-span-2">
                  {`Tag der Leistung: ${date(document['supplyOn'])}, Wartung. Nach ihm richtet sich die Umsatzsteuer, und er geht mit dem Leistungszeitraum.`}
                </p>
              ) : null}
            </>
          ) : null}
        </div>

        {notice ? (
          <div role="note">
            <NoteBox tone="waiting">{notice}</NoteBox>
          </div>
        ) : null}
        {discountNotice ? (
          <div role="note">
            <NoteBox tone="waiting">{discountNotice}</NoteBox>
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <TextArea
              label="Text über den Positionen"
              value={values.introText}
              onChange={(event) => {
                set('introText')(event.target.value)
              }}
            />
            <SnippetPicker
              purpose="intro"
              label="Textbaustein für oben"
              onPick={(snippet) => {
                set('introText')(withSnippet(values.introText, snippet))
              }}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <TextArea
              label="Text unter den Positionen"
              value={values.closingText}
              onChange={(event) => {
                set('closingText')(event.target.value)
              }}
            />
            <SnippetPicker
              purpose="closing"
              label="Textbaustein für unten"
              onPick={(snippet) => {
                set('closingText')(withSnippet(values.closingText, snippet))
              }}
            />
          </div>
        </div>

        {trouble ? (
          <p role="alert" className="text-body font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
      </form>
    </Panel>
  )
}
