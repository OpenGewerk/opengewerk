import type { DunningContent } from '@opengewerk/domain'
import {
  Button,
  Cell,
  Column,
  Field,
  Panel,
  SelectField,
  TablePanel,
  TextArea,
} from '@opengewerk/platform-web'
import { date, euros } from '@opengewerk/platform-web/format'
import { FromBefore, missing, NoteBox, UntilRead, useDoubts } from '@opengewerk/platform-web/office'
import {
  readAnew,
  type SaidOf,
  useFollowingDraft,
  useSaidOf,
  useStill,
} from '@opengewerk/platform-web/session'
import { isRefusedForGood, RequestRefused } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type FormEvent, useState } from 'react'

import { useMay } from '../../app/queries.js'
import {
  changeReminder,
  dunningLevels,
  type Notice,
  reminderNotice,
} from '../../session/dunning.js'

const percentages = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 })

function percent(basisPoints: number): string {
  return `${percentages.format(basisPoints / 100)} %`
}

/** That it was saved, or why it was not. */
interface Said {
  readonly problem: string | null
}

/** One state of what can be changed in a reminder from another. */
function keyOf(notice: Notice | undefined): string {
  return notice === undefined
    ? ''
    : `${String(notice.levelPosition)}|${notice.payUntil}|${notice.text}`
}

function noticeKey(documentId: string) {
  return ['dunning', 'notice', documentId] as const
}

/**
 * A reminder of the Mahnwesen (#328) in its document, as the board "Mahnung,
 * Entwurf" has it: its level, the day to pay by and its words, editable while
 * it is a draft, and under them the invoices it asks for with their default
 * interest, the fee, the flat sum and what to pay in all.
 */
export function ReminderCard({
  documentId,
  editable,
  issued,
  cancelled = false,
  cancelsId = null,
}: {
  readonly documentId: string
  /** Whether the draft may be changed here: a draft and the right to write. */
  readonly editable: boolean
  /** Whether it is issued, and so booked; a draft somebody may not change is not. */
  readonly issued: boolean
  /** Whether it is cancelled (#1261): its claim is no longer open nor booked. */
  readonly cancelled?: boolean
  /** On the cancellation of a reminder (#1261): the reminder it takes back. */
  readonly cancelsId?: string | null
}) {
  const mayRead = useMay('payment.read')
  const [busy, setBusy] = useState(false)
  const notice = useQuery({
    // Issued, it is read anew: the issuing moved its date and day to pay by.
    queryKey: [...noticeKey(documentId), issued ? 'issued' : 'draft'],
    queryFn: () => reminderNotice(documentId),
    enabled: mayRead,
  })
  const [said, say, settled, rounds] = useSaidOf<Said>(`${documentId}|${keyOf(notice.data)}`)
  const [shown, round] = useStill(notice.data, busy, rounds)

  if (!mayRead) {
    return (
      <Panel title="Mahnung">
        <p className="text-[13px] text-ink-muted">
          Was eine Mahnung fordert, sieht, wer Zahlungen sehen darf.
        </p>
      </Panel>
    )
  }

  if (notice.isPending) {
    return <p className="text-[13px] text-ink-muted">Wird geladen.</p>
  }

  if (notice.data === undefined || missing(notice)) {
    // Gone on the server, as after the deletion of its customer, it is not a
    // matter of the connection (#1262).
    const gone = notice.error instanceof RequestRefused && notice.error.status === 404

    return (
      <Panel title="Mahnung">
        <p className="text-[13px] text-ink-muted">
          {gone
            ? 'Die Mahnung gibt es auf dem Server nicht mehr, etwa weil ihr Kunde gelöscht wurde.'
            : 'Die Mahnung steht auf dem Server und lässt sich ohne Verbindung nicht anzeigen.'}
        </p>
      </Panel>
    )
  }

  if (notice.data.cancels) {
    return (
      <>
        <FromBefore asked={notice} locked={false} />
        <CancellationCards
          notice={notice.data}
          cancels={notice.data.cancels}
          cancelsId={cancelsId}
        />
      </>
    )
  }

  return (
    <>
      <FromBefore asked={notice} locked={editable} />
      {editable ? (
        <UntilRead asked={notice}>
          <ReminderForm
            // Drawn anew after a save. What somebody else sets meanwhile, the form follows.
            key={`${documentId}|${String(round)}`}
            documentId={documentId}
            notice={shown ?? notice.data}
            busy={busy}
            setBusy={setBusy}
            said={said}
            say={say}
            settled={settled}
          />
        </UntilRead>
      ) : (
        <Panel title="Kopf und Text">
          <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1.5 text-[14px]">
            <dt className="text-ink-muted">Stufe</dt>
            <dd>{notice.data.levelName}</dd>
            <dt className="text-ink-muted">Zahlen bis</dt>
            <dd>{date(notice.data.payUntil)}</dd>
            <dt className="text-ink-muted">Text</dt>
            <dd className="whitespace-pre-line">{notice.data.text}</dd>
          </dl>
        </Panel>
      )}
      {notice.data.figures ? <ReminderFigures dunning={notice.data.figures} /> : null}
      {notice.data.figures ? (
        <ClaimNote dunning={notice.data.figures} issued={issued} cancelled={cancelled} />
      ) : null}
    </>
  )
}

function ReminderForm({
  documentId,
  notice,
  busy,
  setBusy,
  said,
  say,
  settled,
}: {
  readonly documentId: string
  readonly notice: Notice
  /** These are kept by the card: the answer to a save draws this form anew. */
  readonly busy: boolean
  readonly setBusy: (busy: boolean) => void
  readonly said: Said | null
  readonly say: (said: Said | null, of?: SaidOf) => void
  readonly settled: (own: boolean) => void
}) {
  const queries = useQueryClient()
  const mayReadSettings = useMay('settings.read')
  const levels = useQuery({
    queryKey: ['dunning', 'levels'],
    queryFn: () => dunningLevels(),
    enabled: mayReadSettings,
  })
  const [draft, setDraft, , , lost] = useFollowingDraft({
    level: String(notice.levelPosition),
    payUntil: notice.payUntil as string,
    text: notice.text,
  })
  const { level, payUntil, text } = draft
  // A level asked for without an answer may stand by now, and goes out again with the next
  // save, also where it was set back to the one before (opengewerk#1522).
  const unsure = useDoubts({ level: String(notice.levelPosition) })
  const problem = said?.problem

  const choices = levels.data ?? [{ position: notice.levelPosition, name: notice.levelName }]

  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    say(null)

    // The level where it changed, or was renamed at its place; not where it
    // is gone from the levels since, which would refuse the change of the
    // day or the words as well.
    const current = choices.find((choice) => choice.position === Number(level))
    const changed =
      Number(level) !== notice.levelPosition ||
      unsure.has('level') ||
      (current !== undefined && current.name !== notice.levelName)

    try {
      const saved = await changeReminder(documentId, {
        ...(changed ? { levelPosition: Number(level) } : {}),
        payUntil: payUntil as Notice['payUntil'],
        text,
      })
      unsure.settle(['level'])
      say({ problem: null }, 'change')
      await readAnew(queries, noticeKey(documentId))

      const stands = queries.getQueryData<Notice>([...noticeKey(documentId), 'draft']) ?? notice

      // Beside what somebody else has set since, it would be said of theirs. The
      // standard words of a level go with it, so the answer names what was saved.
      settled(
        stands.levelPosition === Number(level) &&
          stands.payUntil === payUntil &&
          stands.text === (saved.text ?? text),
      )
    } catch (error) {
      lost(error, draft)

      if (changed && !isRefusedForGood(error)) {
        unsure.add({ level })
      }

      say({
        problem:
          error instanceof RequestRefused && error.message
            ? error.message
            : 'Das ging gerade nicht. Bitte noch einmal versuchen.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="Kopf und Text">
      <form onSubmit={(event) => void save(event)}>
        {/* Held while a save runs: the answer draws the form anew, and what was
            typed meanwhile would be gone. */}
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <div className="grid gap-3 sm:grid-cols-[220px_180px]">
            <SelectField
              label="Stufe"
              value={level}
              options={choices.map((choice) => ({
                value: String(choice.position),
                label: choice.name,
              }))}
              onChange={(value) => {
                say(null)
                setDraft((before) => ({ ...before, level: value }))
              }}
            />
            <Field
              label="Zahlen bis"
              name="payUntil"
              type="date"
              value={payUntil}
              onChange={(event) => {
                say(null)
                const { value } = event.target

                setDraft((before) => ({ ...before, payUntil: value }))
              }}
            />
          </div>
          <TextArea
            label="Text"
            name="text"
            value={text}
            maxLength={2000}
            onChange={(event) => {
              say(null)
              const { value } = event.target

              setDraft((before) => ({ ...before, text: value }))
            }}
            hint="Steht über den gemahnten Rechnungen."
          />
          {problem ? (
            <p role="alert" className="text-[13px] font-semibold text-conflict">
              {problem}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button tone="primary" type="submit" disabled={busy}>
              Speichern
            </Button>
            {said !== null && !problem ? (
              <span className="text-[13px] text-done">Gespeichert.</span>
            ) : null}
          </div>
        </fieldset>
      </form>
    </Panel>
  )
}

/** The invoices a reminder asks for and what it asks for on top, as the PDF prints them. */
function ReminderFigures({ dunning }: { readonly dunning: DunningContent }) {
  const owed = dunning.invoices.reduce((sum, invoice) => sum + invoice.openCents, 0)
  const row = (label: string, cents: number, strong = false, sub?: string) => (
    <div
      className={`flex justify-between gap-4 ${strong ? 'border-t border-line pt-1.5 text-[16px] font-bold' : 'text-ink-muted'}`}
    >
      <span>
        {label}
        {sub ? <span className="block text-[12px]">{sub}</span> : null}
      </span>
      <span className="numeric shrink-0">{euros(cents)}</span>
    </div>
  )

  return (
    <TablePanel
      title={dunning.invoices.length === 1 ? 'Gemahnte Rechnung' : 'Gemahnte Rechnungen'}
      caption="Gemahnte Rechnungen"
      note={
        <div className="ml-auto flex w-full max-w-[420px] flex-col gap-1.5 text-[13px]">
          {row(
            dunning.invoices.length === 1 ? 'Offen aus der Rechnung' : 'Offen aus den Rechnungen',
            owed,
          )}
          {dunning.feeCents > 0 ? row('Mahngebühr', dunning.feeCents) : null}
          {dunning.interestCents > 0 ? row('Verzugszinsen', dunning.interestCents) : null}
          {dunning.flatSumCents > 0
            ? row('Pauschale nach § 288 Abs. 5 BGB', dunning.flatSumCents)
            : null}
          {row('Zu zahlen', dunning.openCents, true)}
        </div>
      }
      cards={dunning.invoices.map((invoice) => ({
        key: invoice.number,
        title: invoice.number,
        sub: `fällig ${date(invoice.dueOn)}, ${invoice.defaultSince === null ? 'im Verzug mit dieser Mahnung' : `im Verzug seit ${date(invoice.defaultSince)}`}`,
        right: <span className="numeric font-semibold">{euros(invoice.openCents)}</span>,
      }))}
    >
      <thead>
        <tr>
          <Column className="w-[124px]">Rechnung</Column>
          <Column className="w-[92px]">Fällig</Column>
          <Column>Im Verzug seit</Column>
          <Column numeric className="w-[96px]">
            Offen
          </Column>
          <Column numeric className="w-[150px]">
            Zinsen
          </Column>
        </tr>
      </thead>
      <tbody>
        {dunning.invoices.map((invoice) => (
          <tr key={invoice.number}>
            <Cell className="font-semibold">{invoice.number}</Cell>
            <Cell>{date(invoice.dueOn)}</Cell>
            <Cell>
              {invoice.defaultSince === null ? 'mit dieser Mahnung' : date(invoice.defaultSince)}
            </Cell>
            <Cell numeric className="font-semibold">
              {euros(invoice.openCents)}
            </Cell>
            <Cell numeric>
              {invoice.interestCents === 0 ? '' : euros(invoice.interestCents)}
              {invoice.interestDays > 0 ? (
                <span className="block text-[12px] text-ink-faint">
                  {`${String(invoice.interestDays)} Tage` +
                    (invoice.basisPoints === 0 ? '' : ` zu ${percent(invoice.basisPoints)}`)}
                </span>
              ) : null}
            </Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

/** What the reminder asks for on top is a claim of its own, as the board says under it. */
function ClaimNote({
  dunning,
  issued,
  cancelled,
}: {
  readonly dunning: DunningContent
  readonly issued: boolean
  readonly cancelled: boolean
}) {
  const claim = dunning.feeCents + dunning.interestCents + dunning.flatSumCents

  if (claim === 0) {
    return null
  }

  // Taken back by its cancellation (#1261), its claim is neither open nor booked.
  if (cancelled) {
    return (
      <NoteBox tone="neutral">
        {`Was diese Mahnung über die Rechnungen hinaus verlangt hat, zusammen ${euros(claim)}, hat ihr ` +
          'Storno zurückgenommen: Es steht nicht mehr in den offenen Posten, und die Buchung ist storniert.'}
      </NoteBox>
    )
  }

  return (
    <NoteBox tone="neutral">
      {`Was diese Mahnung über die Rechnungen hinaus verlangt, zusammen ${euros(claim)}, ist eine eigene Forderung ohne Umsatzsteuer: ` +
        (issued
          ? 'Sie steht in den offenen Posten und ist mit dem Festschreiben gebucht.'
          : 'Sie kommt mit dem Festschreiben in die offenen Posten und wird dabei gebucht.')}
    </NoteBox>
  )
}

/**
 * The cancellation of a reminder (#1261), as the board "Storno einer Mahnung"
 * has it: the reminder it takes back, the interest and the flat sum it asked
 * for on each invoice with the minus sign, and what is taken back in all.
 */
function CancellationCards({
  notice,
  cancels,
  cancelsId,
}: {
  readonly notice: Notice
  readonly cancels: NonNullable<Notice['cancels']>
  readonly cancelsId: string | null
}) {
  const dunning = notice.figures
  const row = (label: string, cents: number, strong = false) => (
    <div
      className={`flex justify-between gap-4 ${strong ? 'border-t border-line pt-1.5 text-[16px] font-bold' : 'text-ink-muted'}`}
    >
      <span>{label}</span>
      <span className="numeric shrink-0">{euros(cents)}</span>
    </div>
  )
  const named = `Mahnung ${cancels.number}`

  return (
    <>
      <Panel title="Storniert">
        <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1.5 text-[14px]">
          <dt className="text-ink-muted">Storniert</dt>
          <dd>
            {cancelsId ? (
              <Link
                to={`/belege/${cancelsId}`}
                className="text-copper-text underline underline-offset-2"
              >
                {named}
              </Link>
            ) : (
              named
            )}
          </dd>
          <dt className="text-ink-muted">Vom</dt>
          <dd>{date(cancels.documentDate)}</dd>
          <dt className="text-ink-muted">Stufe</dt>
          <dd>{notice.levelName}</dd>
        </dl>
      </Panel>
      {dunning ? (
        <TablePanel
          title="Zurückgenommen"
          caption="Zurückgenommen"
          note={
            <div className="ml-auto flex w-full max-w-[420px] flex-col gap-1.5 text-[13px]">
              {dunning.feeCents !== 0 ? row('Mahngebühr', dunning.feeCents) : null}
              {dunning.interestCents !== 0 ? row('Verzugszinsen', dunning.interestCents) : null}
              {dunning.flatSumCents !== 0
                ? row('Pauschale nach § 288 Abs. 5 BGB', dunning.flatSumCents)
                : null}
              {row('Zurückgenommen', dunning.openCents, true)}
            </div>
          }
          cards={dunning.invoices.map((invoice) => ({
            key: invoice.number,
            title: invoice.number,
            sub: `fällig ${date(invoice.dueOn)}`,
            right: (
              <span className="numeric font-semibold">
                {euros(invoice.interestCents + invoice.flatSumCents)}
              </span>
            ),
          }))}
        >
          <thead>
            <tr>
              <Column className="w-[124px]">Rechnung</Column>
              <Column className="w-[92px]">Fällig</Column>
              <Column>Im Verzug seit</Column>
              <Column numeric className="w-[150px]">
                Zinsen
              </Column>
              <Column numeric className="w-[110px]">
                Pauschale
              </Column>
            </tr>
          </thead>
          <tbody>
            {dunning.invoices.map((invoice) => (
              <tr key={invoice.number}>
                <Cell className="font-semibold">{invoice.number}</Cell>
                <Cell>{date(invoice.dueOn)}</Cell>
                <Cell>
                  {invoice.defaultSince === null ? 'mit der Mahnung' : date(invoice.defaultSince)}
                </Cell>
                <Cell numeric>
                  {invoice.interestCents === 0 ? '' : euros(invoice.interestCents)}
                  {invoice.interestDays > 0 ? (
                    <span className="block text-[12px] text-ink-faint">
                      {`${String(invoice.interestDays)} Tage` +
                        (invoice.basisPoints === 0 ? '' : ` zu ${percent(invoice.basisPoints)}`)}
                    </span>
                  ) : null}
                </Cell>
                <Cell numeric>{invoice.flatSumCents === 0 ? '' : euros(invoice.flatSumCents)}</Cell>
              </tr>
            ))}
          </tbody>
        </TablePanel>
      ) : null}
      {dunning && dunning.openCents !== 0 ? (
        <NoteBox tone="neutral">
          {`Was die Mahnung über die Rechnungen hinaus verlangt hat, zusammen ${euros(-dunning.openCents)}, ` +
            'steht nicht mehr in den offenen Posten, und ihre Buchung ist storniert. Die Rechnung ' +
            'selbst bleibt, wie sie ist.'}
        </NoteBox>
      ) : null}
    </>
  )
}
