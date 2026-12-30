import { addDays, isCalendarDay, type IsoDate } from '@opengewerk/domain'
import {
  incomingInvoiceProblem,
  incomingRatesOn,
  incomingTaxDay,
  type IncomingPosition,
  type IncomingTax,
  incomingTaxes,
  incomingTaxLabel,
  incomingTotals,
  type InvoiceParticular,
  invoiceParticularLabels,
  invoiceParticulars,
  type SuggestedPosition,
} from '@opengewerk/domain/incoming-invoice'
import { Button, Field, Panel, SelectField } from '@opengewerk/platform-web'
import {
  centsAsInput,
  euros,
  parseEuros,
  scaledNumber,
  today,
} from '@opengewerk/platform-web/format'
import { Empty, NoteBox, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useRecords } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { Check, TriangleAlert, X } from 'lucide-react'
import { type FormEvent, useMemo, useState } from 'react'

import { useMay } from '../../app/queries.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  changeIncomingInvoice,
  enterIncomingInvoice,
  incomingInvoice,
  incomingInvoiceForm,
  type IncomingInvoiceForm,
  incomingInvoicesKey,
  type IncomingInvoiceView,
} from '../../session/incoming-invoices.js'
import { mailboxFilesKey } from '../../session/invoice-mailbox.js'
import { incomingChanged } from './incoming-invoices.js'

/**
 * Entering and changing an invoice of a supplier (#338), after the board
 * "Eingangsrechnung erfassen": with the values of the e-invoice it came as, or
 * typed in from paper.
 */

const back = { to: '/eingangsrechnungen', label: 'Eingangsrechnungen' }

const lead =
  'Angehakt ist, was auf der Rechnung steht. Fehlt etwas, gibt es den Vorsteuerabzug erst, wenn der Lieferant es ' +
  'nachreicht (§ 14 Abs. 4 UStG).'

export function NewIncomingInvoiceScreen() {
  const { 'e-rechnung': received, postfach: mailed } = useSearch({ strict: false }) as {
    readonly 'e-rechnung'?: string
    readonly postfach?: string
  }

  return <Opening received={received ?? null} mailed={mailed ?? null} invoiceId={null} />
}

export function EditIncomingInvoiceScreen() {
  const { invoiceId = '' } = useParams({ strict: false }) as { readonly invoiceId?: string }

  return <Opening received={null} mailed={null} invoiceId={invoiceId} />
}

/** Reads what the form needs, once: a list read again behind it would change it under the hands. */
function Opening({
  received,
  mailed,
  invoiceId,
}: {
  readonly received: string | null
  /** A file that came by mail and is entered with this (#339). */
  readonly mailed: string | null
  readonly invoiceId: string | null
}) {
  const mayWrite = useMay('incoming_invoice.write')
  const once = {
    enabled: mayWrite,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  } as const
  const form = useQuery({
    queryKey: [...incomingInvoicesKey, 'form', received, mailed],
    queryFn: () => incomingInvoiceForm(received, mailed),
    ...once,
  })
  const before = useQuery({
    queryKey: [...incomingInvoicesKey, 'edited', invoiceId],
    queryFn: () => (invoiceId === null ? null : incomingInvoice(invoiceId)),
    ...once,
  })
  const failed = form.error ?? before.error

  if (mayWrite && form.data !== undefined && before.data !== undefined) {
    return <InvoiceForm start={form.data} before={before.data} />
  }

  return (
    <Screen>
      <PageHead title="Rechnung erfassen" crumbs={[back]} phoneBack={back} />
      {!mayWrite ? <Empty>Eingangsrechnungen erfasst, wer sie bearbeiten darf.</Empty> : null}
      {mayWrite && failed !== null ? <Empty>{sentenceOf(failed)}</Empty> : null}
      {mayWrite && failed === null ? (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      ) : null}
    </Screen>
  )
}

/** A part of the invoice as it is typed. */
interface Part {
  readonly key: number
  readonly account: string
  readonly tax: IncomingTax
  readonly net: string
  readonly taxed: string
  /** Whether the tax is the proposal of the form, which follows the day and the net amount. */
  readonly proposed: boolean
  readonly jobId: string
}

interface Step {
  readonly key: number
  readonly until: string
  readonly rate: string
  /** What it is reckoned on, empty for the whole invoice. */
  readonly base: string
}

/** A rate in percent as it is typed, in hundredths, or null. */
const hundredthsOf = (typed: string) => scaledNumber(typed, 2)

const rateAsInput = (hundredths: number) =>
  (hundredths / 100).toLocaleString('de-DE', { maximumFractionDigits: 2 })

/** Whether the invoice shows a tax for the part: at the two rates, and the one on imports. */
const shownTax = (tax: IncomingTax) => tax === 'standard' || tax === 'reduced' || tax === 'import'

let drawn = 0
/** A key for a line that has none of its own yet. */
const draw = () => (drawn += 1)

function partsOf(start: IncomingInvoiceForm, before: IncomingInvoiceView | null): readonly Part[] {
  const typed = (position: SuggestedPosition) => ({
    key: draw(),
    tax: position.tax,
    net: position.netCents === null ? '' : centsAsInput(position.netCents),
    // Only these show a tax; for every other there is none to type, also
    // where the suggestion leaves its amounts open, as one in another currency does.
    taxed:
      position.taxCents !== null
        ? centsAsInput(position.taxCents)
        : shownTax(position.tax)
          ? ''
          : centsAsInput(0),
    // As the invoice shows it.
    proposed: false,
  })

  if (before !== null) {
    return before.positions.map((position) => ({
      ...typed(position),
      account: position.account,
      jobId: position.jobId ?? '',
    }))
  }

  const suggested = (start.suggestion?.positions ?? []).map((position) => ({
    ...typed(position),
    account: start.proposed?.[position.tax] ?? '',
    jobId: '',
  }))

  return suggested.length > 0
    ? suggested
    : [
        {
          key: draw(),
          account: start.proposed?.standard ?? '',
          tax: 'standard',
          net: '',
          taxed: '',
          proposed: true,
          jobId: '',
        },
      ]
}

function InvoiceForm({
  start,
  before,
}: {
  readonly start: IncomingInvoiceForm
  readonly before: IncomingInvoiceView | null
}) {
  const navigate = useNavigate()
  const queries = useQueryClient()
  const jobs = useRecords('jobs')
  const { suggestion, mailed } = start
  // The count the values of the form belong to, whatever is loaded meanwhile.
  const [version] = useState(before?.version ?? 1)
  const [supplierId, setSupplierId] = useState(before?.supplierId ?? suggestion?.supplierId ?? '')
  const [number, setNumber] = useState(before?.number ?? suggestion?.number ?? '')
  const [creditNote, setCreditNote] = useState(
    before?.creditNote ?? suggestion?.creditNote ?? false,
  )
  const [issuedOn, setIssuedOn] = useState<string>(before?.issuedOn ?? suggestion?.issuedOn ?? '')
  const [suppliedOn, setSuppliedOn] = useState<string>(
    before?.suppliedOn ?? suggestion?.suppliedOn ?? '',
  )
  const [receivedOn, setReceivedOn] = useState<string>(
    () => before?.receivedOn ?? suggestion?.receivedOn ?? mailed?.receivedOn ?? today(),
  )
  const [dueOn, setDueOn] = useState<string>(before?.dueOn ?? suggestion?.dueOn ?? '')
  const [parts, setParts] = useState(() => partsOf(start, before))
  const [steps, setSteps] = useState<readonly Step[]>(() =>
    (before?.discounts ?? suggestion?.discounts ?? []).map((discount) => ({
      key: draw(),
      until: discount.until,
      rate: rateAsInput(discount.hundredths),
      base: discount.baseCents === null ? '' : centsAsInput(discount.baseCents),
    })),
  )
  const [shown, setShown] = useState<ReadonlySet<InvoiceParticular>>(
    () => new Set(before?.particulars ?? suggestion?.particulars ?? []),
  )
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // From the server and not from this device: whoever enters invoices need not
  // see the suppliers and their prices.
  const supplierOptions = start.suppliers.map(({ id, name }) => ({ value: id, label: name }))
  const jobOptions = useMemo(
    () =>
      jobs
        .filter((job) => (job['deletedAt'] ?? null) === null)
        .map((job) => ({
          value: String(job['id']),
          label: [job['number'], job['designation']]
            .filter((each) => typeof each === 'string' && each !== '')
            .join(' '),
        }))
        .sort((left, right) => right.label.localeCompare(left.label, 'de')),
    [jobs],
  )

  const change = (key: number, next: Partial<Part>) => {
    setProblem(null)
    setParts((all) => all.map((part) => (part.key === key ? { ...part, ...next } : part)))
  }
  /** The rates the server holds the invoice against: of its supply, else of its own day. */
  const ratesOf = (issued: string, supplied: string) => {
    const day = incomingTaxDay({
      issuedOn: issued as IsoDate,
      suppliedOn: supplied === '' ? null : (supplied as IsoDate),
    })

    return isCalendarDay(day) ? incomingRatesOn(day) : start.rates
  }
  const rates = ratesOf(issuedOn, suppliedOn)

  /** The tax a net amount comes to at the rate of the day, as a proposal for the field beside it. */
  const taxOn = (net: string, tax: IncomingTax, at = rates) => {
    const cents = parseEuros(net)

    return tax === 'standard' || tax === 'reduced'
      ? cents === null || at === null
        ? ''
        : centsAsInput(Math.round((cents * at[tax]) / 10_000))
      : tax === 'import'
        ? ''
        : centsAsInput(0)
  }
  /** Another day may have another rate: what the form proposed follows, what somebody typed stays. */
  const taxFollows = (issued: string, supplied: string) => {
    const at = ratesOf(issued, supplied)

    setParts((all) =>
      all.map((part) => (part.proposed ? { ...part, taxed: taxOn(part.net, part.tax, at) } : part)),
    )
  }
  const positions: readonly IncomingPosition[] = parts.map((part) => ({
    account: part.account,
    tax: part.tax,
    netCents: parseEuros(part.net) ?? Number.NaN,
    taxCents: parseEuros(part.taxed) ?? Number.NaN,
    jobId: part.jobId === '' ? null : part.jobId,
  }))
  const sums = incomingTotals(
    positions.map((each) => ({
      ...each,
      netCents: Number.isNaN(each.netCents) ? 0 : each.netCents,
      taxCents: Number.isNaN(each.taxCents) ? 0 : each.taxCents,
    })),
  )
  const to = before === null ? '/eingangsrechnungen' : `/eingangsrechnungen/${before.id}`

  async function save(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    const values = {
      supplierId,
      number,
      creditNote,
      issuedOn: issuedOn as IsoDate,
      suppliedOn: suppliedOn === '' ? null : (suppliedOn as IsoDate),
      receivedOn: receivedOn as IsoDate,
      dueOn: dueOn === '' ? null : (dueOn as IsoDate),
      discounts: steps.map((step) => ({
        until: step.until as IsoDate,
        hundredths: hundredthsOf(step.rate) ?? Number.NaN,
        baseCents: step.base.trim() === '' ? null : (parseEuros(step.base) ?? Number.NaN),
      })),
      positions,
    }
    const found =
      (supplierId === '' ? 'Bitte den Lieferanten wählen.' : null) ??
      (rates === null
        ? 'Für den Tag der Leistung kennt OpenGewerk keinen Steuersatz, er liegt zu weit zurück. Bitte das Datum prüfen.'
        : incomingInvoiceProblem(values, today() as IsoDate, rates)) ??
      (parts.some((part) => part.account === '') ? 'Zu jedem Betrag gehört ein Konto.' : null)

    setProblem(found)

    if (found !== null) {
      return
    }

    const input = {
      ...values,
      receivedInvoiceId: before?.receivedInvoiceId ?? suggestion?.receivedInvoiceId ?? null,
      ...(mailed === null ? {} : { mailboxFileId: mailed.id }),
      particulars: invoiceParticulars.filter((each) => shown.has(each)),
    }

    setBusy(true)

    try {
      const { id } =
        before === null
          ? await enterIncomingInvoice(input)
          : await changeIncomingInvoice(before.id, version, input)

      incomingChanged(queries)

      if (mailed !== null) {
        void queries.invalidateQueries({ queryKey: mailboxFilesKey })
      }

      void navigate({ to: `/eingangsrechnungen/${id}` })
    } catch (error) {
      setBusy(false)
      setProblem(sentenceOf(error))
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} noValidate className="contents">
      <Screen>
        <PageHead
          title={before === null ? 'Rechnung erfassen' : `Rechnung ${before.number} ändern`}
          crumbs={[back]}
          phoneBack={back}
          {...(suggestion !== null
            ? { sub: 'mit den Werten der E-Rechnung' }
            : mailed !== null
              ? { sub: `„${mailed.name}“ aus dem Postfach hängt danach an der Rechnung` }
              : {})}
          actions={
            <>
              <Button
                disabled={busy}
                onClick={() => {
                  void navigate({ to })
                }}
              >
                Abbrechen
              </Button>
              <Button
                type="submit"
                tone="primary"
                icon={Check}
                disabled={busy || start.chart === null}
              >
                {before === null ? 'Erfassen' : 'Speichern'}
              </Button>
            </>
          }
        />
        {(suggestion?.notes ?? []).map((note) => (
          <NoteBox key={note} tone="waiting" icon={TriangleAlert}>
            {note}
          </NoteBox>
        ))}
        {start.chart === null ? (
          <NoteBox tone="waiting" icon={TriangleAlert}>
            Der Betrieb hat noch keinen Kontenrahmen gewählt. Ohne ihn gibt es keine Konten, und
            erfassen lässt sich eine Eingangsrechnung erst danach.
          </NoteBox>
        ) : null}
        {problem === null ? null : (
          <p role="alert" className="m-0 text-body font-semibold text-conflict">
            {problem}
          </p>
        )}
        <Panel title="Rechnung">
          <div className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_260px]">
              <SelectField
                label="Lieferant"
                required
                starred
                value={supplierId}
                options={[{ value: '', label: 'Bitte wählen' }, ...supplierOptions]}
                onChange={(value) => {
                  setSupplierId(value)
                  setProblem(null)
                }}
                {...(suggestion !== null && suggestion.sellerName !== null
                  ? { hint: `Auf der Rechnung steht: ${suggestion.sellerName}` }
                  : {})}
              />
              <Field
                label="Rechnungsnummer"
                required
                starred
                value={number}
                onChange={(event) => {
                  setNumber(event.target.value)
                  setProblem(null)
                }}
              />
            </div>
            <Tick
              label="Es ist eine Gutschrift"
              checked={creditNote}
              onChange={(checked) => {
                setCreditNote(checked)
              }}
            />
          </div>
        </Panel>
        <Panel title="Tage">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Day
              label="Rechnungsdatum"
              required
              value={issuedOn}
              onChange={(value) => {
                setIssuedOn(value)
                taxFollows(value, suppliedOn)
              }}
            />
            <Day
              label="Leistung am"
              value={suppliedOn}
              onChange={(value) => {
                setSuppliedOn(value)
                taxFollows(issuedOn, value)
              }}
              hint="Bei einem Zeitraum sein letzter Tag."
            />
            <Day
              label="Eingegangen am"
              required
              value={receivedOn}
              onChange={setReceivedOn}
              hint="Ab da zählt die Vorsteuer."
            />
            <Day label="Fällig am" value={dueOn} onChange={setDueOn} />
          </div>
        </Panel>
        <Panel title="Beträge">
          <p className="m-0 mb-3 text-[13px] leading-normal text-ink-muted">
            Je Steuersatz und Konto ein Betrag. Fehlt ein Konto, legt der Betrieb es unter
            „Einstellungen“, „Kontenrahmen“ selbst an.
          </p>
          <div className="flex flex-col gap-4">
            {parts.map((part, index) => {
              const accounts = start.accounts.filter((account) => account.taxes.includes(part.tax))
              const place = parts.length === 1 ? '' : ` ${String(index + 1)}`

              return (
                <fieldset
                  key={part.key}
                  aria-label={`Betrag${place}`}
                  className="m-0 grid min-w-0 gap-3 border-0 border-b border-row p-0 pb-4 last:border-b-0 last:pb-0 sm:grid-cols-2 lg:grid-cols-[170px_minmax(0,1fr)_110px_100px_minmax(0,1fr)_auto] lg:items-start"
                >
                  <SelectField
                    label="Umsatzsteuer"
                    value={part.tax}
                    options={incomingTaxes.map((tax) => ({
                      value: tax,
                      label: incomingTaxLabel(tax, rates),
                    }))}
                    onChange={(value) => {
                      const tax = value as IncomingTax

                      change(part.key, {
                        tax,
                        account: start.proposed?.[tax] ?? part.account,
                        // The tax on imports stands alone, and nothing works it out.
                        ...(tax === 'import' ? { net: centsAsInput(0) } : {}),
                        ...(part.tax === 'import' && tax !== 'import' ? { net: '' } : {}),
                        taxed: taxOn(part.tax === 'import' ? '' : part.net, tax),
                        proposed: tax !== 'import',
                      })
                    }}
                  />
                  <SelectField
                    label="Konto"
                    required
                    starred
                    value={part.account}
                    options={[
                      { value: '', label: 'Bitte wählen' },
                      ...accounts.map((account) => ({
                        value: account.number,
                        label: `${account.number} ${account.name}`,
                      })),
                    ]}
                    onChange={(account) => {
                      change(part.key, { account })
                    }}
                    {...(part.tax === 'import'
                      ? {
                          hint: 'Nur für Kleinunternehmer, sonst ohne Wirkung.',
                        }
                      : {})}
                  />
                  <Field
                    label="Netto"
                    required
                    starred
                    numeric
                    inputMode="decimal"
                    disabled={part.tax === 'import'}
                    value={part.net}
                    onChange={(event) => {
                      change(part.key, {
                        net: event.target.value,
                        taxed: taxOn(event.target.value, part.tax),
                        proposed: true,
                      })
                    }}
                  />
                  <Field
                    label="Steuer"
                    numeric
                    inputMode="decimal"
                    disabled={!shownTax(part.tax)}
                    value={part.taxed}
                    onChange={(event) => {
                      change(part.key, { taxed: event.target.value, proposed: false })
                    }}
                  />
                  <SelectField
                    label="Auftrag"
                    value={part.jobId}
                    options={[{ value: '', label: 'ohne Auftrag' }, ...jobOptions]}
                    onChange={(jobId) => {
                      change(part.key, { jobId })
                    }}
                  />
                  {parts.length === 1 ? null : (
                    <Button
                      size="small"
                      icon={X}
                      aria-label={`Betrag${place} entfernen`}
                      className="lg:mt-6"
                      onClick={() => {
                        setParts((all) => all.filter((each) => each.key !== part.key))
                        setProblem(null)
                      }}
                    >
                      Entfernen
                    </Button>
                  )}
                </fieldset>
              )
            })}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button
                size="small"
                onClick={() => {
                  setParts((all) => [
                    ...all,
                    {
                      key: draw(),
                      account: start.proposed?.standard ?? '',
                      tax: 'standard',
                      net: '',
                      taxed: '',
                      proposed: true,
                      jobId: all.at(-1)?.jobId ?? '',
                    },
                  ])
                }}
              >
                Betrag hinzufügen
              </Button>
              <p className="numeric m-0 text-[13px] text-ink-muted" role="status">
                {`${euros(sums.netCents)} netto, ${euros(sums.taxCents)} Steuer, `}
                <strong className="text-ink">{`${euros(sums.grossCents)} brutto`}</strong>
              </p>
            </div>
          </div>
        </Panel>
        <Panel title="Skonto">
          <div className="flex flex-col items-start gap-3">
            {steps.map((step, index) => (
              <div key={step.key} className="flex flex-wrap items-end gap-3">
                <Field
                  label="Skonto bis"
                  type="date"
                  value={step.until}
                  onChange={(event) => {
                    setSteps((all) =>
                      all.map((each) =>
                        each.key === step.key ? { ...each, until: event.target.value } : each,
                      ),
                    )
                    setProblem(null)
                  }}
                />
                <Field
                  label="Satz in %"
                  numeric
                  inputMode="decimal"
                  value={step.rate}
                  onChange={(event) => {
                    setSteps((all) =>
                      all.map((each) =>
                        each.key === step.key ? { ...each, rate: event.target.value } : each,
                      ),
                    )
                    setProblem(null)
                  }}
                />
                <Field
                  label="Nur auf den Betrag"
                  numeric
                  inputMode="decimal"
                  placeholder="ganze Rechnung"
                  value={step.base}
                  onChange={(event) => {
                    setSteps((all) =>
                      all.map((each) =>
                        each.key === step.key ? { ...each, base: event.target.value } : each,
                      ),
                    )
                    setProblem(null)
                  }}
                />
                <Button
                  size="small"
                  aria-label={`Skonto ${String(index + 1)} entfernen`}
                  onClick={() => {
                    setSteps((all) => all.filter((each) => each.key !== step.key))
                  }}
                >
                  Entfernen
                </Button>
              </div>
            ))}
            <Button
              size="small"
              onClick={() => {
                setSteps((all) => [
                  ...all,
                  {
                    key: draw(),
                    until: issuedOn === '' ? '' : addDays(issuedOn as IsoDate, 10),
                    rate: '',
                    base: '',
                  },
                ])
              }}
            >
              {steps.length === 0 ? 'Skonto eintragen' : 'Weitere Stufe'}
            </Button>
          </div>
        </Panel>
        <Panel title="Pflichtangaben">
          <p className="m-0 mb-2.5 text-[13px] leading-normal text-ink-muted">
            {lead}
            {parts.some((part) => part.tax === 'import')
              ? ' Für die Einfuhrumsatzsteuer genügt der Bescheid des Zolls.'
              : ''}
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {invoiceParticulars.map((each) => (
              <Tick
                key={each}
                label={invoiceParticularLabels[each]}
                checked={shown.has(each)}
                onChange={(checked) => {
                  setShown((all) => {
                    const next = new Set(all)

                    if (checked) {
                      next.add(each)
                    } else {
                      next.delete(each)
                    }

                    return next
                  })
                }}
              />
            ))}
          </div>
        </Panel>
      </Screen>
    </form>
  )
}

function Tick({
  label,
  checked,
  onChange,
}: {
  readonly label: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <label className="flex items-start gap-2.5 text-[14px] leading-[1.4]">
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-copper-solid"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked)
        }}
      />
      {label}
    </label>
  )
}

function Day({
  label,
  value,
  onChange,
  hint,
  required = false,
}: {
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly hint?: string
  readonly required?: boolean
}) {
  return (
    <Field
      label={label}
      type="date"
      required={required}
      starred={required}
      value={value}
      onChange={(event) => {
        onChange(event.target.value)
      }}
      {...(hint === undefined ? {} : { hint })}
    />
  )
}
